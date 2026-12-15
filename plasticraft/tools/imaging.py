"""R1 imaging tools: photo quality checks, landmarks, measurements and rigid alignment.

Landmark detection is emulated from each synthetic photograph's ground truth with seeded
noise and two independent annotation passes, so repeat-annotation error is real and every
derived measure carries a Monte Carlo standard deviation. Rules follow the design:

* without a scale reference only angles and ratios are reported (no millimetres);
* all facial views require known unmirrored orientation. A profile also requires the side;
* alignment uses stable anatomy only, and a change smaller than the combined measurement
  noise is reported as "within measurement noise", not as a change.
"""

from __future__ import annotations

import math
from typing import Any, Callable

from ..geometry import angle_at, apply_fit, dist, polygon_area, rigid_fit_2d
from ..schema import REF, REF_LIST, obj
from ..synthetic import faces
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

NUM = {"type": "number"}
NUM_OR_NULL = {"type": ["number", "null"]}
STR = {"type": "string"}
POINT = {"type": "array", "items": NUM, "minItems": 2, "maxItems": 2}
CLIN = ["preop_review", "followup"]

BLUR_LIMIT = 0.25
EXPOSURE_LIMIT = 1.0
CAPTURE_TOLERANCE = 0.10

RETAKE_TEXT = {
    "blur": "Retake with the camera steadied and focus locked on the region; the scale must be sharp.",
    "exposure": "Retake under standard clinic lighting with the flash on; avoid backlight and shadows.",
    "no_scale_wound": "Place the L-shaped ruler beside the wound in the same plane, not covering its edge.",
    "no_scale_face": "Include the adhesive scale in the same plane as the region of interest.",
    "view_unlabeled": "Record the view (frontal, lateral, basal) when uploading.",
}


# ----------------------------------------------------------------------------------------
# photo.qc
# ----------------------------------------------------------------------------------------

def _orientation(ctx: ToolContext, rec: dict) -> dict[str, Any]:
    m = rec.get("meta") or {}
    conf = ctx.confirmations.get(rec["ref"], {})
    if rec.get("view") != "lateral":
        mirror = "no" if m.get("mirrored") is False else "yes" if m.get("mirrored") is True else "unknown"
        facial = rec.get("view") in ("frontal", "basal")
        return {"side": None, "mirrored": mirror, "confirmed": not facial or mirror == "no",
                "source": "capture metadata" if facial else "not applicable"}
    side = conf.get("side") if conf else m.get("side_label")
    side = side if side in ("left", "right") else None
    raw = conf.get("mirrored") if conf else m.get("mirrored")
    mirror = "no" if raw is False or raw == "no" else "yes" if raw is True or raw == "yes" else "unknown"
    # The demo has no validated mirror correction. Keep the measurements withheld until reacquired.
    return {"side": side, "mirrored": mirror, "confirmed": side is not None and mirror == "no",
            "source": f"clinician answer ({conf.get('confirmed_by')})" if conf else "capture metadata"}


def pair_issues(view: str, a: dict, b: dict) -> list[str]:
    issues = []
    if not a.get("usable", True) or not b.get("usable", True):
        issues.append("unusable photograph")
    if view in ("frontal", "basal") and not all(i["orientation"]["confirmed"] for i in (a, b)):
        issues.append("supply unmirrored facial views")
    if view == "lateral":
        x, y = a["orientation"], b["orientation"]
        if not (x["confirmed"] and y["confirmed"]):
            issues.append("confirm sides and supply unmirrored views")
        elif x["side"] != y["side"]:
            issues.append("opposite lateral views")
    for key in ("focal_length_mm", "distance_cm"):
        u, v = a["capture"].get(key), b["capture"].get(key)
        if not all(type(x) in (int, float) and math.isfinite(x) and x > 0 for x in (u, v)):
            issues.append(f"missing or invalid {key}")
        elif abs(u - v) / max(u, v) > CAPTURE_TOLERANCE:
            issues.append(f"{key} differs by more than {int(CAPTURE_TOLERANCE * 100)}%")
    return issues


def _recorded_scale(ctx: ToolContext, rec: dict):
    """A recorded in-plane calibration, never an inferred scale or synthetic detector confidence."""
    meta = rec.get("meta") or {}
    value = meta.get("px_per_mm")
    # The original synthetic fixtures define their drawn rulers in the image plane.
    coplanar = meta.get("coplanar", ctx.case.get("synthetic", False))
    if (meta.get("has_scale") is True and coplanar is True and
            type(value) in (int, float) and math.isfinite(value) and value > 0):
        return value
    return None


def photo_qc(ctx: ToolContext, inputs: dict) -> dict:
    items, questions = [], []
    by_view: dict[str, list[dict]] = {}
    for ref in inputs["artifact_refs"]:
        rec = ctx.record(ref, kinds=["photo"])
        m = rec.get("meta") or {}
        issues: list[dict] = []
        retake: list[str] = []
        view = rec.get("view")
        if not view:
            issues.append({"code": "view_unlabeled", "severity": "retake", "message": "View not recorded."})
            retake.append(RETAKE_TEXT["view_unlabeled"])
        if (m.get("blur") or 0) > BLUR_LIMIT:
            issues.append({"code": "blur", "severity": "retake", "message": f"Blur index {m['blur']:.2f} > {BLUR_LIMIT}."})
            retake.append(RETAKE_TEXT["blur"])
        if abs(m.get("exposure_ev") or 0) > EXPOSURE_LIMIT:
            issues.append({"code": "exposure", "severity": "retake",
                           "message": f"Exposure off by {m['exposure_ev']:+.1f} EV."})
            retake.append(RETAKE_TEXT["exposure"])
        value = _recorded_scale(ctx, rec)
        scale = {"present": value is not None, "px_per_mm": value, "confidence": None,
                 "method": "recorded in-plane calibration" if value else "no verified in-plane calibration"}
        if value is None:
            if inputs.get("require_scale") or view == "wound":
                key = "no_scale_wound" if view == "wound" else "no_scale_face"
                issues.append({"code": "no_scale", "severity": "limits",
                               "message": "No scale reference: physical lengths and areas are withheld."})
                retake.append(RETAKE_TEXT[key])
        orient = _orientation(ctx, rec)
        if view in ("frontal", "basal") and not orient["confirmed"]:
            issues.append({"code": "mirror_unverified", "severity": "retake",
                           "message": "Mirrored image or mirror state unknown."})
            retake.append("Supply an unmirrored image with orientation recorded at capture.")
        if view == "lateral" and not orient["confirmed"]:
            issues.append({"code": "orientation_unknown", "severity": "blocks_measures",
                           "message": "Unconfirmed or mirrored profile. Supply an unmirrored view with side recorded."})
            questions.append({"gap_id": f"GAP-MIRROR-{ref}", "ref": ref, "text": "Was the side photo mirrored?",
                              "options": ["Not mirrored, right side", "Not mirrored, left side", "Mirrored", "Unsure"],
                              "blocks": ["side-view measures"], "priority": 1})
        usable = not any(i["severity"] == "retake" for i in issues)
        item = {"ref": ref, "view": view, "phase": rec.get("phase"), "usable": usable, "issues": issues,
                "retake": retake, "scale": scale, "orientation": orient,
                "capture": {"focal_length_mm": m.get("focal_length_mm"), "distance_cm": m.get("distance_cm"),
                            "device": m.get("device")}}
        items.append(item)
        by_view.setdefault(view or "?", []).append(item)
    pairs = []
    if inputs.get("compare_pairs", True):
        for view, its in by_view.items():
            pre = [i for i in its if i["phase"] == "pre"]
            post = [i for i in its if i["phase"] == "post"]
            for a in pre:
                for b in post:
                    issues = pair_issues(view, a, b)
                    pairs.append({"view": view, "pre": a["ref"], "post": b["ref"], "consistent": not issues,
                                  "issues": issues})
    return {"items": items, "pairs": pairs, "questions": questions}


def _qc_self_test() -> None:
    recs = [
        {"ref": "SYN-T-P1", "kind": "photo", "view": "lateral", "phase": "post",
         "meta": {"has_scale": False, "blur": 0.05, "exposure_ev": 0, "side_label": None, "mirrored": None}},
        {"ref": "SYN-T-P2", "kind": "photo", "view": "wound", "phase": "post",
         "meta": {"has_scale": False, "blur": 0.40, "exposure_ev": 0}},
    ]
    out = photo_qc(make_test_context(recs), {"artifact_refs": ["SYN-T-P1", "SYN-T-P2"]})
    codes = {i["ref"]: {x["code"] for x in i["issues"]} for i in out["items"]}
    assert "orientation_unknown" in codes["SYN-T-P1"], codes
    assert {"blur", "no_scale"} <= codes["SYN-T-P2"], codes
    assert out["questions"] and out["questions"][0]["text"] == "Was the side photo mirrored?"
    assert out["items"][1]["usable"] is False


# ----------------------------------------------------------------------------------------
# rhino.landmarks
# ----------------------------------------------------------------------------------------

FRONTAL_SIGMA = {"n": 1.7, "prn": 1.4, "sn": 1.1, "gn": 1.6}
PROFILE_SIGMA = {"prn": 1.5, "c": 1.3, "sn": 1.2, "rh": 1.4, "g": 1.4, "ac": 1.5, "n": 1.3, "tr": 2.0, "me": 1.6}
BASE_SIGMA_PX = 0.9
FRONTAL_KEYS = ["en_R", "en_L", "ex_R", "ex_L", "n", "prn", "sn", "al_R", "al_L", "ch_R", "ch_L", "ls", "li", "gn",
                "br_R", "br_L"]
PROFILE_KEYS = ["tr", "g", "n", "rh", "prn", "c", "sn", "ac", "ls", "sto", "li", "sl", "pg", "me"]
BASAL_KEYS = ["prn", "sn", "al_R", "al_L", "c_top", "c_base"]


def _truth(rec: dict) -> tuple[dict[str, tuple[float, float]], dict[str, list[tuple[float, float]]]]:
    p = rec.get("payload") or {}
    r = p.get("renderer")
    if r == "frontal":
        lm = faces.frontal_landmarks(p.get("params"))
        return {k: lm[k] for k in FRONTAL_KEYS}, {}
    if r == "profile":
        pp = p.get("params") or {}
        lm = faces.profile_landmarks(pp.get("overrides"), pp.get("hump", 0.0))
        if (rec.get("meta") or {}).get("mirrored"):
            lm = {k: (faces.W - x, y) for k, (x, y) in lm.items()}
        return {k: lm[k] for k in PROFILE_KEYS}, {}
    if r == "basal":
        geo = faces.basal_geometry(p.get("params"))
        return {k: geo["landmarks"][k] for k in BASAL_KEYS}, {"nostril_R": geo["nostril_R"], "nostril_L": geo["nostril_L"]}
    raise ToolInputError("unsupported_view", f"{rec['ref']}: no facial landmarks for renderer {r}")


def rhino_landmarks(ctx: ToolContext, inputs: dict) -> dict:
    sets = []
    for ref in inputs["artifact_refs"]:
        rec = ctx.record(ref, kinds=["photo"])
        if rec.get("view") not in ("frontal", "lateral", "basal"):
            raise ToolInputError("unsupported_view", f"{ref}: view {rec.get('view')} is not a nasal view")
        truth, contours = _truth(rec)
        sig = PROFILE_SIGMA if rec["view"] == "lateral" else FRONTAL_SIGMA
        passes = []
        for k in range(2):
            rng = ctx.rng("landmarks", ref, k, ctx.record_digest(ref))
            passes.append({name: (x + rng.gauss(0, BASE_SIGMA_PX * sig.get(name, 1.0)),
                                  y + rng.gauss(0, BASE_SIGMA_PX * sig.get(name, 1.0))) for name, (x, y) in truth.items()})
        final, rep, sd = {}, {}, {}
        for name in truth:
            a, b = passes[0][name], passes[1][name]
            final[name] = [round((a[0] + b[0]) / 2, 2), round((a[1] + b[1]) / 2, 2)]
            rep[name] = round(dist(a, b), 3)
            sd[name] = round(min(3.0, max(0.4, rep[name] / 1.77)) / math.sqrt(2), 3)
        edited = []
        for name, xy in ctx.landmark_edits.get(ref, {}).items():
            if name in final:
                final[name] = [round(xy[0], 2), round(xy[1], 2)]
                sd[name] = 0.5
                edited.append(name)
        cont_out = {}
        for cname, pts in contours.items():
            rng = ctx.rng("contour", ref, cname)
            cont_out[cname] = [[round(x + rng.gauss(0, 0.6), 2), round(y + rng.gauss(0, 0.6), 2)] for x, y in pts]
        orient = _orientation(ctx, rec)
        sets.append({"ref": ref, "view": rec["view"], "phase": rec.get("phase"), "landmarks": final,
                     "repeat_error_px": rep, "sd_px": sd,
                     "repeat_error_mean_px": round(sum(rep.values()) / len(rep), 3), "edited": sorted(edited),
                     "contours": cont_out, "orientation": orient,
                     "image_size": [faces.W, faces.H], "method": "two-pass annotation (emulated detector)"})
    return {"sets": sets}


def _landmarks_self_test() -> None:
    rec = {"ref": "SYN-T-F1", "kind": "photo", "view": "frontal", "phase": "pre",
           "meta": {"has_scale": True, "px_per_mm": 3.0, "mirrored": False},
           "payload": {"renderer": "frontal", "params": {}}}
    out = rhino_landmarks(make_test_context([rec]), {"artifact_refs": ["SYN-T-F1"]})
    s = out["sets"][0]
    truth = faces.frontal_landmarks({})
    err = max(dist(s["landmarks"][k], truth[k]) for k in FRONTAL_KEYS)
    assert err < 8.0, f"landmark error {err:.2f}px too large"
    assert s["repeat_error_mean_px"] > 0


# ----------------------------------------------------------------------------------------
# rhino.measure
# ----------------------------------------------------------------------------------------

def _perp_signed(p, a, b) -> float:
    """Signed distance of p from line a->b (positive to the left of the direction a->b in image coords)."""
    ax, ay = b[0] - a[0], b[1] - a[1]
    L = math.hypot(ax, ay)
    return ((p[0] - a[0]) * ay - (p[1] - a[1]) * ax) / L


def _midline_offset(L) -> float:
    """Signed horizontal offset of the tip from the facial midline (perpendicular bisector of en_R-en_L)."""
    mid = ((L["en_R"][0] + L["en_L"][0]) / 2, (L["en_R"][1] + L["en_L"][1]) / 2)
    ex, ey = L["en_L"][0] - L["en_R"][0], L["en_L"][1] - L["en_R"][1]
    n = math.hypot(ex, ey)
    return ((L["prn"][0] - mid[0]) * ex + (L["prn"][1] - mid[1]) * ey) / n


def _nostril_asym(C) -> float:
    a, b = polygon_area(C["nostril_R"]), polygon_area(C["nostril_L"])
    return abs(a - b) / (a + b)


def _columella_dev(L) -> float:
    ax, ay = L["al_L"][0] - L["al_R"][0], L["al_L"][1] - L["al_R"][1]
    cx, cy = L["c_top"][0] - L["c_base"][0], L["c_top"][1] - L["c_base"][1]
    # angle between the columella axis and the perpendicular to the alar base line
    px, py = ay, -ax
    if px * cx + py * cy < 0:
        px, py = -px, -py
    return math.degrees(math.atan2(px * cy - py * cx, px * cx + py * cy))


MEASURES: dict[str, dict[str, tuple[str, list[str], str, Callable]]] = {
    "frontal": {
        "alar_width": ("length", ["al_R", "al_L"], "mm", lambda L, C: dist(L["al_R"], L["al_L"])),
        "intercanthal_width": ("length", ["en_R", "en_L"], "mm", lambda L, C: dist(L["en_R"], L["en_L"])),
        "alar_intercanthal_ratio": ("ratio", ["al_R", "al_L", "en_R", "en_L"], "ratio",
                                    lambda L, C: dist(L["al_R"], L["al_L"]) / dist(L["en_R"], L["en_L"])),
        "tip_deviation_ratio": ("ratio", ["prn", "en_R", "en_L"], "ratio",
                                lambda L, C: _midline_offset(L) / dist(L["en_R"], L["en_L"])),
    },
    "lateral": {
        "nasolabial_angle": ("angle", ["c", "sn", "ls"], "deg", lambda L, C: angle_at(L["sn"], L["c"], L["ls"])),
        "nasofrontal_angle": ("angle", ["g", "n", "rh"], "deg", lambda L, C: angle_at(L["n"], L["g"], L["rh"])),
        "goode_ratio": ("ratio", ["ac", "prn", "n"], "ratio",
                        lambda L, C: abs(_perp_signed(L["prn"], L["n"], L["ac"])) / dist(L["n"], L["prn"])),
        "dorsal_hump_ratio": ("ratio", ["n", "rh", "prn"], "ratio",
                              lambda L, C: _perp_signed(L["rh"], L["n"], L["prn"]) / dist(L["n"], L["prn"])),
        "dorsal_hump_height": ("length", ["n", "rh", "prn"], "mm",
                               lambda L, C: _perp_signed(L["rh"], L["n"], L["prn"])),
    },
    "basal": {
        "nostril_area_asymmetry": ("ratio", ["nostril_R", "nostril_L"], "ratio", lambda L, C: _nostril_asym(C)),
        "columella_deviation": ("angle", ["c_top", "c_base", "al_R", "al_L"], "deg", lambda L, C: _columella_dev(L)),
        "tip_projection_ratio": ("ratio", ["prn", "al_R", "al_L"], "ratio",
                                 lambda L, C: abs(_perp_signed(L["prn"], L["al_R"], L["al_L"])) / dist(L["al_R"], L["al_L"])),
    },
}

MC_DRAWS = 300


def _valid_points(points, meta: dict) -> bool:
    """Test only the points used by a metric, so one bad annotation need not suppress other metrics."""
    size = (meta.get("width", faces.W), meta.get("height", faces.H))
    return all(p is not None and len(p) == 2 and
               all(type(x) in (float, int) and 0 <= x < n for x, n in zip(p, size)) for p in points)


def _supported(name, deps, L, C, meta):
    if name == "nostril_area_asymmetry":
        return all(k in C and _valid_points(C[k], meta) and polygon_area(C[k]) > 0 for k in deps)
    points = [L.get(k) for k in deps]
    return _valid_points(points, meta) and len(set(points)) == len(deps)


def rhino_measure(ctx: ToolContext, inputs: dict) -> dict:
    scales = inputs.get("scales") or {}
    measures = []
    for s in inputs["sets"]:
        ref, view = s["ref"], s["view"]
        rec = ctx.record(ref, kinds=["photo"])
        L = {k: tuple(v) for k, v in s["landmarks"].items()}
        C = {k: [tuple(p) for p in v] for k, v in (s.get("contours") or {}).items()}
        sd = s.get("sd_px") or {}
        px_per_mm = scales.get(ref)
        orient = _orientation(ctx, rec)
        source_scale = _recorded_scale(ctx, rec)
        for name, (kind, deps, unit, fn) in MEASURES.get(view, {}).items():
            mid = f"M-{ref}-{name}"
            row: dict[str, Any] = {"measure_id": mid, "ref": ref, "view": view, "phase": s.get("phase"), "name": name,
                                   "kind": kind, "unit": unit if kind != "length" else "mm", "value": None, "sd": None,
                                   "withheld": False, "withheld_reason": None, "landmarks": deps,
                                   "edited_inputs": sorted(set(deps) & set(s.get("edited") or [])),
                                   "method": "atan2 angle" if kind == "angle" else ("shoelace" if "nostril" in name else "euclidean")}
            if name == "goode_ratio":
                row["method"] = "perpendicular from prn to the n–ac line / n–prn length"
            if (view != rec.get("view") or not orient["confirmed"]
                    or s.get("orientation", {}).get("confirmed") is False):
                row.update(withheld=True, withheld_reason="view, side or unmirrored orientation not confirmed")
                measures.append(row)
                continue
            if kind == "length" and (source_scale is None or type(px_per_mm) not in (int, float)
                                     or px_per_mm != source_scale):
                row.update(withheld=True, withheld_reason="no matching in-plane scale reference")
                measures.append(row)
                continue
            if not _supported(name, deps, L, C, rec.get("meta") or {}):
                row.update(withheld=True, withheld_reason="missing, coincident or out-of-frame landmarks or invalid contour")
                measures.append(row)
                continue
            value = fn(L, C)
            rng = ctx.rng("mc", ref, name)
            draws = []
            for _ in range(MC_DRAWS):
                Lp = {k: (x + rng.gauss(0, sd.get(k, 0.6)), y + rng.gauss(0, sd.get(k, 0.6))) for k, (x, y) in L.items()}
                Cp = {k: [(x + rng.gauss(0, 0.6), y + rng.gauss(0, 0.6)) for x, y in pts] for k, pts in C.items()}
                draws.append(fn(Lp, Cp))
            m = sum(draws) / len(draws)
            sdv = math.sqrt(sum((d - m) ** 2 for d in draws) / (len(draws) - 1))
            if kind == "length":
                value, sdv = value / px_per_mm, sdv / px_per_mm
            row.update(value=round(value, 4), sd=round(sdv, 4))
            measures.append(row)
    return {"measures": measures, "mc_draws": MC_DRAWS}


def _measure_self_test() -> None:
    L = {"c": (452.0, 452.0), "sn": (418.0, 464.0), "ls": (430.0, 514.0), "g": (402.0, 262.0), "n": (392.0, 305.0),
         "rh": (426.0, 362.0), "prn": (472.0, 428.0), "ac": (396.0, 450.0)}
    rec = {"ref": "SYN-T-L1", "kind": "photo", "view": "lateral", "phase": "pre",
           "meta": {"side_label": "right", "mirrored": False}}
    s = {"ref": "SYN-T-L1", "view": "lateral", "phase": "pre", "landmarks": {k: list(v) for k, v in L.items()},
         "sd_px": {k: 0.5 for k in L}, "orientation": {"confirmed": True}}
    out = rhino_measure(make_test_context([rec]), {"sets": [s], "scales": {}})
    by = {m["name"]: m for m in out["measures"]}
    expect = math.degrees(math.acos(((34 * 12) + (-12 * 50)) / (math.hypot(34, 12) * math.hypot(12, 50))))
    assert abs(by["nasolabial_angle"]["value"] - expect) < 1e-3, by["nasolabial_angle"]
    assert by["dorsal_hump_height"]["withheld"] is True
    s2 = dict(s, orientation={"confirmed": False})
    out2 = rhino_measure(make_test_context([rec]), {"sets": [s2], "scales": {}})
    assert all(m["withheld"] for m in out2["measures"])


# ----------------------------------------------------------------------------------------
# rhino.align
# ----------------------------------------------------------------------------------------

STABLE = {"frontal": ["en_R", "en_L", "ex_R", "ex_L"], "lateral": ["tr", "g", "me"]}
ALIGN_RMSD_LIMIT = 2.5  # px after similarity fit on stable anatomy


def rhino_align(ctx: ToolContext, inputs: dict) -> dict:
    sets = {s["ref"]: s for s in inputs["sets"]}
    measures = inputs.get("measures") or []
    by_ref: dict[str, dict[str, dict]] = {}
    for m in measures:
        by_ref.setdefault(m["ref"], {})[m["name"]] = m
    alignments, changes = [], []
    for pair in inputs["pairs"]:
        view, pre, post = pair["view"], pair["pre_ref"], pair["post_ref"]
        records = [ctx.record(r, kinds=["photo"]) for r in (pre, post)]
        issues = pair_issues(view, *[{"orientation": _orientation(ctx, r), "capture": r.get("meta") or {}}
                                      for r in records])
        if any(r.get("view") != view for r in records):
            issues.append("inconsistent view labels")
        a, b = sets.get(pre), sets.get(post)
        if pre == post or any(r.get("phase") != phase for r, phase in zip(records, ("pre", "post"))):
            issues.append("expected distinct pre- and postoperative records")
        if a and b and view in STABLE:
            for landmark_set, record in zip((a, b), records):
                anchors = [landmark_set["landmarks"].get(key) for key in STABLE[view]]
                if (not _valid_points(anchors, record.get("meta") or {})
                        or len(set(map(tuple, anchors))) != len(anchors)):
                    issues.append("missing, coincident or out-of-frame registration landmarks")
                    break
        al: dict[str, Any] = {"view": view, "pre_ref": pre, "post_ref": post, "status": "aligned", "fit": None,
                              "rmsd_px": None, "quality": None, "stable_landmarks": STABLE.get(view, [])}
        if a is None or b is None:
            al.update(status="missing_landmarks")
        elif issues:
            al.update(status="blocked", reason="; ".join(issues))
        elif view in STABLE:
            keys = [k for k in STABLE[view] if k in a["landmarks"] and k in b["landmarks"]]
            src = [tuple(b["landmarks"][k]) for k in keys]
            dst = [tuple(a["landmarks"][k]) for k in keys]
            fit = rigid_fit_2d(src, dst, allow_scale=True)
            moved = apply_fit([tuple(v) for v in b["landmarks"].values()], fit)
            al.update(fit={k: round(v, 5) for k, v in fit.items()}, rmsd_px=round(fit["rmsd"], 3),
                      quality="good" if fit["rmsd"] <= ALIGN_RMSD_LIMIT else "poor",
                      post_landmarks_in_pre_frame={k: [round(x, 2), round(y, 2)] for k, (x, y) in
                                                   zip(b["landmarks"].keys(), moved)})
        else:
            al.update(status="ratios_only", reason="basal views are compared with scale-free ratios only")
        alignments.append(al)
        if al["status"] in ("missing_landmarks", "blocked") or (al.get("quality") == "poor"):
            continue
        for name, mpre in by_ref.get(pre, {}).items():
            mpost = by_ref.get(post, {}).get(name)
            if not mpost or mpre["withheld"] or mpost["withheld"]:
                continue
            delta = mpost["value"] - mpre["value"]
            thr = 2 * math.sqrt((mpre["sd"] or 0) ** 2 + (mpost["sd"] or 0) ** 2)
            changes.append({"name": name, "view": view, "pre_ref": pre, "post_ref": post, "unit": mpre["unit"],
                            "pre": mpre["value"], "post": mpost["value"], "delta": round(delta, 4),
                            "noise_threshold": round(thr, 4), "detectable": abs(delta) > thr,
                            "note": "exceeds combined measurement noise" if abs(delta) > thr
                            else "within measurement noise: not reported as a change"})
    return {"alignments": alignments, "changes": changes}


def _align_self_test() -> None:
    base = faces.frontal_landmarks({})
    th = math.radians(2.0)
    moved = {k: (math.cos(th) * x - math.sin(th) * y + 5, math.sin(th) * x + math.cos(th) * y - 3) for k, (x, y) in base.items()}
    recs = [{"ref": "SYN-T-A", "kind": "photo", "view": "frontal"}, {"ref": "SYN-T-B", "kind": "photo", "view": "frontal"}]
    for rec, phase in zip(recs, ("pre", "post")):
        rec["phase"] = phase
        rec["meta"] = {"focal_length_mm": 100, "distance_cm": 150, "mirrored": False}
    sets = [{"ref": "SYN-T-A", "view": "frontal", "landmarks": {k: list(v) for k, v in base.items()}},
            {"ref": "SYN-T-B", "view": "frontal", "landmarks": {k: list(v) for k, v in moved.items()}}]
    out = rhino_align(make_test_context(recs), {"pairs": [{"view": "frontal", "pre_ref": "SYN-T-A", "post_ref": "SYN-T-B"}],
                                                 "sets": sets, "measures": []})
    assert out["alignments"][0]["rmsd_px"] < 1e-6, out["alignments"][0]
    assert abs(out["alignments"][0]["fit"]["theta"] + th) < 1e-4, out["alignments"][0]["fit"]


# ----------------------------------------------------------------------------------------
# specs
# ----------------------------------------------------------------------------------------

_SET = obj({"ref": REF, "view": STR, "phase": {"type": ["string", "null"]},
            "landmarks": {"type": "object", "additionalProperties": POINT}, "sd_px": {"type": "object"},
            "repeat_error_px": {"type": "object"}, "repeat_error_mean_px": NUM, "edited": {"type": "array"},
            "contours": {"type": "object"}, "orientation": {"type": "object"}, "image_size": {"type": "array"},
            "method": STR}, ["ref", "view", "landmarks"])
_MEASURE = obj({"measure_id": STR, "ref": REF, "view": STR, "phase": {"type": ["string", "null"]}, "name": STR,
                "kind": STR, "unit": STR, "value": NUM_OR_NULL, "sd": NUM_OR_NULL, "withheld": {"type": "boolean"},
                "withheld_reason": {"type": ["string", "null"]}, "landmarks": {"type": "array"},
                "edited_inputs": {"type": "array"}, "method": STR}, ["measure_id", "ref", "name", "value", "withheld"])


def specs() -> list[ToolSpec]:
    return [
        ToolSpec(
            name="photo.qc", version="1.4.0", routes=["R1", "R2", "R7"],
            description="Check view, sharpness, exposure, scale reference, side and mirroring; pair consistency; "
                        "precise retake instructions; the 1-2 questions that unblock measurement.",
            func=photo_qc,
            input_schema=obj({"artifact_refs": REF_LIST, "require_scale": {"type": "boolean"},
                              "compare_pairs": {"type": "boolean"}}, ["artifact_refs"]),
            output_schema=obj({"items": {"type": "array", "items": obj({
                "ref": REF, "view": {"type": ["string", "null"]}, "phase": {"type": ["string", "null"]},
                "usable": {"type": "boolean"}, "issues": {"type": "array"}, "retake": {"type": "array"},
                "scale": {"type": "object"}, "orientation": {"type": "object"}, "capture": {"type": "object"}},
                ["ref", "usable", "issues", "scale"])},
                "pairs": {"type": "array"}, "questions": {"type": "array", "maxItems": 24}}, ["items", "pairs", "questions"]),
            permitted_uses=CLIN + ["aesthetic_preview"], artifact_kinds=["photo"], output_label="measured",
            self_test=_qc_self_test, gpu_seconds=0.4,
            stop_conditions=["unusable image -> RETAKE with precise instructions",
                             "side or mirroring unknown -> NEED_INPUT (one question)"]),
        ToolSpec(
            name="rhino.landmarks", version="2.1.1", routes=["R1"],
            description="Detect facial and nasal landmarks (frontal, lateral, basal) with two annotation passes and "
                        "per-landmark repeat error; clinician edits override detections.",
            func=rhino_landmarks, input_schema=obj({"artifact_refs": REF_LIST}, ["artifact_refs"]),
            output_schema=obj({"sets": {"type": "array", "items": _SET}}, ["sets"]),
            permitted_uses=CLIN, artifact_kinds=["photo"], output_label="model_interpretation",
            self_test=_landmarks_self_test, gpu_seconds=1.8,
            stop_conditions=["repeat error above limit -> REVIEW_REQUIRED"]),
        ToolSpec(
            name="rhino.measure", version="2.1.0", routes=["R1"],
            description="Nasolabial and nasofrontal angles, Goode and hump ratios, alar/intercanthal ratio, tip "
                        "deviation, nostril asymmetry; millimetres only with a scale; Monte Carlo SD per measure.",
            func=rhino_measure,
            input_schema=obj({"sets": {"type": "array", "items": _SET, "minItems": 1},
                              "scales": {"type": "object", "additionalProperties": NUM_OR_NULL}}, ["sets"]),
            output_schema=obj({"measures": {"type": "array", "items": _MEASURE}, "mc_draws": {"type": "integer"}},
                              ["measures"]),
            permitted_uses=CLIN, artifact_kinds=["photo"], output_label="measured", self_test=_measure_self_test,
            gpu_seconds=0.1, stop_conditions=["no scale -> lengths withheld", "orientation unknown -> side view withheld"]),
        ToolSpec(
            name="rhino.align", version="1.6.0", routes=["R1"],
            description="Similarity alignment of matched views on stable anatomy; pre/post differences compared "
                        "with combined measurement noise.",
            func=rhino_align,
            input_schema=obj({"pairs": {"type": "array", "minItems": 1, "items": obj(
                {"view": STR, "pre_ref": REF, "post_ref": REF}, ["view", "pre_ref", "post_ref"])},
                "sets": {"type": "array", "items": _SET}, "measures": {"type": "array", "items": _MEASURE}},
                ["pairs", "sets"]),
            output_schema=obj({"alignments": {"type": "array"}, "changes": {"type": "array"}}, ["alignments", "changes"]),
            permitted_uses=CLIN, artifact_kinds=["photo"], output_label="measured", self_test=_align_self_test,
            gpu_seconds=0.2, stop_conditions=["poor alignment -> REVIEW_REQUIRED"]),
    ]
