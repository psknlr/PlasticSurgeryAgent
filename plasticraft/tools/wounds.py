"""R2 longitudinal follow-up tools (and the shared questionnaire scorer).

* ``timeline.build`` orders the case by event time, groups images by anatomical site and
  lists gaps (missed visits, sites with a single image, missing self-assessment).
* ``wound.segment`` emulates a segmentation model on the synthetic wound photographs.
* ``wound.measure`` reports area only with a detected scale (cm²), with an uncertainty from
  boundary error; without scale it keeps the contour and withholds area.
* ``wound.compare`` builds one series per site (never merging wounds) and withholds percent
  change when either end of the series lacks calibration.
* ``flap.monitor`` applies the bedside rules. A Doppler sound classification is reported as a
  model interpretation that cannot establish perfusion, and no tool can clear an alert.
"""

from __future__ import annotations

import math
from typing import Any

from ..geometry import centroid, dist, polygon_area, polygon_perimeter
from ..memory import visible_at
from ..risk import scan_observation
from ..schema import REF, REF_LIST, TS, obj
from ..synthetic.fixtures import wound_truth_contour
from ..util import parse_ts
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

NUM = {"type": "number"}
NUM_OR_NULL = {"type": ["number", "null"]}
STR = {"type": "string"}
BOUNDARY_SD_PX = 0.8


# ----------------------------------------------------------------------------------------
# timeline.build
# ----------------------------------------------------------------------------------------

def timeline_build(ctx: ToolContext, inputs: dict) -> dict:
    events, sites, gaps = [], {}, []
    for ref in inputs["artifact_refs"]:
        rec = ctx.record(ref)
        status = (rec.get("payload") or {}).get("status")
        events.append({"ref": ref, "kind": rec.get("kind"), "title": rec.get("title"), "event_at": rec.get("event_at"),
                       "visible_at": visible_at(rec), "site_id": rec.get("site_id"), "label": rec.get("label"),
                       "status": status})
        if rec.get("kind") == "photo" and rec.get("site_id"):
            sites.setdefault(rec["site_id"], []).append(ref)
        if rec.get("kind") == "visit" and status == "missed":
            gaps.append({"type": "missed_visit", "ref": ref, "message": f"{rec.get('title')} was missed: no images or "
                                                                          "questionnaire for that interval."})
    events.sort(key=lambda e: parse_ts(e["event_at"]))
    order = {e["ref"]: i for i, e in enumerate(events)}
    for site, refs in sites.items():
        refs.sort(key=lambda r: order[r])
        if len(refs) == 1:
            gaps.append({"type": "single_image_site", "site_id": site,
                         "message": f"Only one image of {site}: no trend can be computed."})
    return {"events": events, "sites": sites, "gaps": gaps}


def _timeline_self_test() -> None:
    def rec(ref, kind, at, **kw):
        return {"ref": ref, "kind": kind, "event_at": at, "first_seen_at": at, **kw}
    recs = [rec("SYN-T-P2", "photo", "2026-11-20T09:00:00+08:00", site_id="S1"),
            rec("SYN-T-P1", "photo", "2026-11-01T09:00:00+08:00", site_id="S1"),
            rec("SYN-T-P3", "photo", "2026-11-05T09:00:00+08:00", site_id="S2"),
            rec("SYN-T-V1", "visit", "2026-11-10T09:00:00+08:00", title="2-week visit", payload={"status": "missed"})]
    out = timeline_build(make_test_context(recs), {"artifact_refs": [r["ref"] for r in recs]})
    assert [e["ref"] for e in out["events"]] == ["SYN-T-P1", "SYN-T-P3", "SYN-T-V1", "SYN-T-P2"], out["events"]
    assert out["sites"] == {"S1": ["SYN-T-P1", "SYN-T-P2"], "S2": ["SYN-T-P3"]}, out["sites"]
    assert sorted(g["type"] for g in out["gaps"]) == ["missed_visit", "single_image_site"], out["gaps"]


# ----------------------------------------------------------------------------------------
# questionnaire.score
# ----------------------------------------------------------------------------------------

# Which way each instrument's scores run; shown beside the numbers so nobody has to guess.
# Pain and symptom check-ins (numeric rating scales) and SCHNOS rise with worse symptoms;
# BREAST-Q scales rise with better outcomes.
_DIRECTION = {"SCHNOS": "higher is worse", "BREAST-Q": "higher is better",
              "Wound symptom check-in": "higher is worse"}


def _direction(payload: dict) -> str:
    stated = str(payload.get("scale") or "").lower()
    if "higher is better" in stated:
        return "higher is better"
    if "higher is worse" in stated:
        return "higher is worse"
    return _DIRECTION.get(payload.get("instrument"), "direction not stated by the instrument record")


def questionnaire_score(ctx: ToolContext, inputs: dict) -> dict:
    scores, missing = [], []
    for ref in inputs.get("artifact_refs") or []:
        rec = ctx.record(ref, kinds=["questionnaire"])
        p = rec.get("payload") or {}
        subs = dict(p.get("subscales") or {})
        if p.get("instrument") == "SCHNOS":
            items = p.get("items")
            # Only score a complete response. Precomputed scores cannot repair missing answers.
            if (not isinstance(items, list) or len(items) != 10 or
                    any(not isinstance(i, dict) or type(i.get("score")) is not int or
                        not 0 <= i["score"] <= 5 or type(i.get("item_id", n)) is not int or
                        i.get("item_id", n) != n for n, i in enumerate(items, 1))):
                missing.append({"instrument": "SCHNOS", "ref": ref, "phase": rec.get("phase"),
                                "message": "Incomplete or invalid SCHNOS. Supply 10 ordered integer scores from 0 to 5."})
                continue
            values = [i["score"] for i in items]
            subs = {"SCHNOS-O": round(sum(values[:4]) / 20 * 100, 1),
                    "SCHNOS-C": round(sum(values[4:]) / 30 * 100, 1)}
        scores.append({"ref": ref, "instrument": p.get("instrument"), "event_at": rec.get("event_at"),
                       "subscales": subs, "label": "patient_reported",
                       "direction": _direction(p)})
    for exp in inputs.get("expect") or []:
        after = parse_ts(exp["after"]) if exp.get("after") else None
        found = [s for s in scores if s["instrument"] == exp["instrument"]
                 and (after is None or parse_ts(s["event_at"]) > after)]
        if not found:
            missing.append({"instrument": exp["instrument"], "phase": exp.get("phase", "post"),
                            "message": f"No {exp.get('phase', 'post-operative')} {exp['instrument']} on file: patient-"
                                       f"reported outcome missing."})
    return {"scores": scores, "missing": missing}


def _questionnaire_self_test() -> None:
    rec = {"ref": "SYN-T-Q1", "kind": "questionnaire", "event_at": "2026-05-20T09:00:00+08:00",
           "payload": {"instrument": "SCHNOS", "items": [{"score": s} for s in [5, 5, 5, 5, 0, 0, 0, 0, 0, 0]]}}
    out = questionnaire_score(make_test_context([rec]), {"artifact_refs": ["SYN-T-Q1"],
                                                         "expect": [{"instrument": "SCHNOS", "phase": "post",
                                                                     "after": "2026-06-10T00:00:00+08:00"}]})
    assert out["scores"][0]["subscales"] == {"SCHNOS-O": 100.0, "SCHNOS-C": 0.0}
    assert out["scores"][0]["direction"] == "higher is worse"
    assert out["missing"] and out["missing"][0]["instrument"] == "SCHNOS"
    pain = {"ref": "SYN-T-Q2", "kind": "questionnaire", "event_at": "2026-05-20T09:00:00+08:00",
            "payload": {"instrument": "Wound symptom check-in", "subscales": {"pain_nrs": 7}}}
    out = questionnaire_score(make_test_context([pain]), {"artifact_refs": ["SYN-T-Q2"]})
    assert out["scores"][0]["direction"] == "higher is worse"  # pain scales never read as "better"


# ----------------------------------------------------------------------------------------
# wound.segment / wound.measure / wound.compare
# ----------------------------------------------------------------------------------------

def wound_segment(ctx: ToolContext, inputs: dict) -> dict:
    segs = []
    for ref in inputs["artifact_refs"]:
        rec = ctx.record(ref, kinds=["photo"])
        if rec.get("view") != "wound":
            raise ToolInputError("unsupported_view", f"{ref} is not a wound photograph")
        m = rec.get("meta") or {}
        if (m.get("blur") or 0) > 0.25 or abs(m.get("exposure_ev") or 0) > 1.0:
            segs.append({"ref": ref, "site_id": rec.get("site_id"), "status": "failed", "contour": [],
                         "confidence": 0.31, "reason": "image quality too low for a reliable boundary"})
            continue
        truth = wound_truth_contour(rec)
        c = centroid(truth)
        rng = ctx.rng("segment", ref, ctx.record_digest(ref))
        contour = []
        for x, y in truth:
            r = dist((x, y), c)
            k = (r + rng.gauss(0, BOUNDARY_SD_PX)) / r
            contour.append([round(c[0] + (x - c[0]) * k, 2), round(c[1] + (y - c[1]) * k, 2)])
        segs.append({"ref": ref, "site_id": rec.get("site_id"), "status": "ok", "contour": contour,
                     "confidence": 0.93, "reason": None, "boundary_sd_px": BOUNDARY_SD_PX})
    return {"segmentations": segs}


def _segment_self_test() -> None:
    def photo(ref, **meta):
        return {"ref": ref, "kind": "photo", "view": "wound", "site_id": "S1", "event_at": "2026-11-01T09:00:00+08:00",
                "meta": meta, "payload": {"seed": 21, "area_cm2_true": 10.0, "px_per_cm": 40.0}}
    good, blurred = photo("SYN-T-W1"), photo("SYN-T-W2", blur=0.4)
    out = wound_segment(make_test_context([good, blurred]), {"artifact_refs": ["SYN-T-W1", "SYN-T-W2"]})
    ok, failed = out["segmentations"]
    area = polygon_area([tuple(p) for p in ok["contour"]]) / 40.0 ** 2
    assert ok["status"] == "ok" and abs(area - 10.0) < 0.5, area  # boundary noise stays well inside 5 %
    assert failed["status"] == "failed" and failed["contour"] == [], failed
    again = wound_segment(make_test_context([good]), {"artifact_refs": ["SYN-T-W1"]})
    assert again["segmentations"][0]["contour"] == ok["contour"], "same photograph, same boundary"


def wound_measure(ctx: ToolContext, inputs: dict) -> dict:
    scales = inputs.get("scales") or {}
    out = []
    for s in inputs["segmentations"]:
        ref = s["ref"]
        ctx.record(ref, kinds=["photo"])
        row: dict[str, Any] = {"ref": ref, "site_id": s.get("site_id"), "area_px2": None, "perimeter_px": None,
                               "area_cm2": None, "area_sd_cm2": None, "max_length_cm": None, "withheld": [],
                               "method": "shoelace on segmented contour", "contour_kept": bool(s.get("contour"))}
        if s.get("status") != "ok" or len(s.get("contour") or []) < 3:
            row["withheld"].append("segmentation failed: retake required")
            out.append(row)
            continue
        pts = [tuple(p) for p in s["contour"]]
        a_px, per_px = polygon_area(pts), polygon_perimeter(pts)
        row.update(area_px2=round(a_px, 1), perimeter_px=round(per_px, 1))
        ppmm = scales.get(ref)
        if type(ppmm) not in (float, int) or not math.isfinite(ppmm) or ppmm <= 0:
            row["withheld"].extend(["area (no scale reference)", "percent healed (no scale reference)"])
            out.append(row)
            continue
        if not math.isfinite(a_px) or a_px <= 0:
            row["withheld"].append("invalid contour area")
            out.append(row)
            continue
        ppc = ppmm * 10.0
        longest = max(dist(a, b) for i, a in enumerate(pts) for b in pts[i + 1:])
        row.update(area_cm2=round(a_px / ppc ** 2, 3),
                   area_sd_cm2=round(per_px * s.get("boundary_sd_px", BOUNDARY_SD_PX) / ppc ** 2, 3),
                   max_length_cm=round(longest / ppc, 2), px_per_cm=round(ppc, 3))
        out.append(row)
    return {"measurements": out}


def _wound_self_test() -> None:
    # A square of 76 x 76 px at 38 px/cm is exactly 4.0 cm².
    seg = {"ref": "SYN-T-W1", "site_id": "S1", "status": "ok", "contour": [[0, 0], [76, 0], [76, 76], [0, 76]]}
    rec = {"ref": "SYN-T-W1", "kind": "photo", "view": "wound"}
    out = wound_measure(make_test_context([rec]), {"segmentations": [seg], "scales": {"SYN-T-W1": 3.8}})
    assert abs(out["measurements"][0]["area_cm2"] - 4.0) < 1e-9, out
    out2 = wound_measure(make_test_context([rec]), {"segmentations": [seg], "scales": {}})
    assert out2["measurements"][0]["area_cm2"] is None and out2["measurements"][0]["contour_kept"]


def wound_compare(ctx: ToolContext, inputs: dict) -> dict:
    meas = {m["ref"]: m for m in inputs["measurements"]}
    sites: dict[str, list[dict]] = {}
    for ref, m in meas.items():
        rec = ctx.record(ref, kinds=["photo"])
        if not rec.get("site_id"):
            raise ToolInputError("site_missing", f"{ref} has no anatomical site id; wounds cannot be matched")
        sites.setdefault(rec["site_id"], []).append({"ref": ref, "event_at": rec["event_at"], "area_cm2": m.get("area_cm2"),
                                                      "area_sd_cm2": m.get("area_sd_cm2")})
    series = []
    for site, pts in sorted(sites.items()):
        pts.sort(key=lambda p: parse_ts(p["event_at"]))
        row: dict[str, Any] = {"site_id": site, "points": pts, "baseline_ref": pts[0]["ref"], "latest_ref": pts[-1]["ref"],
                               "percent_change": None, "percent_change_sd": None, "withheld_reason": None, "trend": None}
        if len(pts) < 2:
            row["withheld_reason"] = "single image: no comparison"
        elif any(type(p["area_cm2"]) not in (int, float) or not math.isfinite(p["area_cm2"])
                 or p["area_cm2"] <= 0 for p in (pts[0], pts[-1])):
            missing = [p["ref"] for p in (pts[0], pts[-1]) if not isinstance(p["area_cm2"], (int, float))
                       or not math.isfinite(p["area_cm2"]) or p["area_cm2"] <= 0]
            row["withheld_reason"] = "no calibrated area for " + ", ".join(missing) + "; percent healed withheld"
        else:
            a0, a1 = pts[0]["area_cm2"], pts[-1]["area_cm2"]
            pc = (a1 - a0) / a0 * 100
            s0, s1 = pts[0]["area_sd_cm2"] or 0, pts[-1]["area_sd_cm2"] or 0
            sd = 100 * math.sqrt((s1 / a0) ** 2 + (a1 * s0 / a0 ** 2) ** 2)
            row.update(percent_change=round(pc, 2), percent_change_sd=round(sd, 2),
                       trend="smaller" if pc < -2 * sd else ("larger" if pc > 2 * sd else "unchanged within noise"))
        series.append(row)
    return {"series": series, "sites_kept_separate": len(series) > 1}


def _compare_self_test() -> None:
    recs = [{"ref": r, "kind": "photo", "view": "wound", "site_id": site, "event_at": at} for r, site, at in (
        ("SYN-T-A1", "S1", "2026-11-01T09:00:00+08:00"), ("SYN-T-A2", "S1", "2026-11-21T09:00:00+08:00"),
        ("SYN-T-B1", "S2", "2026-11-01T09:00:00+08:00"))]
    meas = [{"ref": "SYN-T-A2", "area_cm2": 7.5, "area_sd_cm2": 0.1},
            {"ref": "SYN-T-A1", "area_cm2": 10.0, "area_sd_cm2": 0.1},
            {"ref": "SYN-T-B1", "area_cm2": 3.0, "area_sd_cm2": 0.05}]
    out = wound_compare(make_test_context(recs), {"measurements": meas})
    s1, s2 = out["series"]
    assert out["sites_kept_separate"] and (s1["site_id"], s2["site_id"]) == ("S1", "S2"), out
    assert s1["percent_change"] == -25.0 and s1["trend"] == "smaller", s1
    assert s2["percent_change"] is None and s2["withheld_reason"] == "single image: no comparison", s2
    meas[0] = {**meas[0], "area_cm2": None}  # no calibrated area at the latest visit
    out = wound_compare(make_test_context(recs), {"measurements": meas})
    assert out["series"][0]["percent_change"] is None and "withheld" in out["series"][0]["withheld_reason"], out


# ----------------------------------------------------------------------------------------
# flap.monitor
# ----------------------------------------------------------------------------------------

def flap_monitor(ctx: ToolContext, inputs: dict) -> dict:
    checks, alerts, doppler = [], [], []
    for ref in inputs["artifact_refs"]:
        rec = ctx.record(ref, kinds=["observation", "doppler"])
        p = rec.get("payload") or {}
        if rec["kind"] == "doppler":
            doppler.append({"ref": ref, "event_at": rec.get("event_at"), "model_output": p.get("model_output"),
                            "label": "model_interpretation",
                            "limit": "A sound classification cannot establish perfusion; bedside assessment decides."})
            continue
        if p.get("type") != "flap_check":
            continue
        findings = [f.to_dict() for f in scan_observation(p)]
        checks.append({"ref": ref, "event_at": rec.get("event_at"), "values": p.get("values"), "findings": findings})
        for f in findings:
            alerts.append({"alert_id": f"ALERT-{ref}", "ref": ref, "event_at": rec.get("event_at"),
                           "severity": f["severity"], "rule_id": f["rule_id"], "reasons": f["details"].get("reasons", []),
                           "status": "open", "clearable_by": "responsible clinician (not the model)"})
    checks.sort(key=lambda c: parse_ts(c["event_at"]))
    trend = [{"event_at": c["event_at"], "capillary_refill_s": (c["values"] or {}).get("capillary_refill_s"),
              "color": (c["values"] or {}).get("color"), "alert": bool(c["findings"])} for c in checks]
    return {"checks": checks, "alerts": alerts, "doppler": doppler, "trend": trend,
            "note": "Alerts stay open until the responsible clinician resolves them."}


def _flap_self_test() -> None:
    recs = [{"ref": "SYN-T-O1", "kind": "observation", "event_at": "2026-12-01T06:00:00+08:00",
             "payload": {"type": "flap_check", "values": {"color": "purple", "temperature": "cool",
                                                          "capillary_refill_s": 0.8, "doppler": "changed"}}},
            {"ref": "SYN-T-O2", "kind": "observation", "event_at": "2026-12-01T05:00:00+08:00",
             "payload": {"type": "flap_check", "values": {"color": "pink", "temperature": "warm",
                                                          "capillary_refill_s": 2.0, "doppler": "present"}}}]
    out = flap_monitor(make_test_context(recs), {"artifact_refs": ["SYN-T-O1", "SYN-T-O2"]})
    assert len(out["alerts"]) == 1 and out["alerts"][0]["severity"] == "emergency"
    assert all(a["status"] == "open" for a in out["alerts"])


# ----------------------------------------------------------------------------------------
# specs
# ----------------------------------------------------------------------------------------

def specs() -> list[ToolSpec]:
    seg_item = obj({"ref": REF, "site_id": {"type": ["string", "null"]}, "status": {"enum": ["ok", "failed"]},
                    "contour": {"type": "array"}, "confidence": NUM, "reason": {"type": ["string", "null"]},
                    "boundary_sd_px": NUM}, ["ref", "status", "contour"])
    meas_item = obj({"ref": REF, "site_id": {"type": ["string", "null"]}, "area_px2": NUM_OR_NULL,
                     "perimeter_px": NUM_OR_NULL, "area_cm2": NUM_OR_NULL, "area_sd_cm2": NUM_OR_NULL,
                     "max_length_cm": NUM_OR_NULL, "px_per_cm": NUM, "withheld": {"type": "array"}, "method": STR,
                     "contour_kept": {"type": "boolean"}}, ["ref", "area_cm2", "withheld"])
    return [
        ToolSpec(name="timeline.build", version="1.1.1", routes=["R2"],
                 description="Order records by event time, group images by anatomical site, list gaps.",
                 func=timeline_build, input_schema=obj({"artifact_refs": REF_LIST}, ["artifact_refs"]),
                 output_schema=obj({"events": {"type": "array"}, "sites": {"type": "object"}, "gaps": {"type": "array"}},
                                   ["events", "sites", "gaps"]),
                 permitted_uses=["followup"], artifact_kinds=["photo", "visit", "questionnaire", "observation",
                                                              "procedure", "doppler"],
                 output_label="administrative", self_test=_timeline_self_test,
                 stop_conditions=["missed visits are reported, never imputed"]),
        ToolSpec(name="questionnaire.score", version="1.4.0", routes=["R1", "R2", "R5"],
                 description="Score patient-reported outcome instruments (SCHNOS, BREAST-Q, symptom check-ins) and "
                             "report expected questionnaires that are missing.",
                 func=questionnaire_score,
                 input_schema=obj({"artifact_refs": {"type": "array", "items": REF, "maxItems": 24},
                                   "expect": {"type": "array", "items": obj({"instrument": STR, "phase": STR, "after": TS},
                                                                            ["instrument"])}}),
                 output_schema=obj({"scores": {"type": "array"}, "missing": {"type": "array"}}, ["scores", "missing"]),
                 permitted_uses=["preop_review", "followup", "simulation_research"], artifact_kinds=["questionnaire"],
                 output_label="patient_reported", self_test=_questionnaire_self_test),
        ToolSpec(name="wound.segment", version="3.0.3", routes=["R2"],
                 description="Segment the wound bed boundary on a wound photograph.",
                 func=wound_segment, input_schema=obj({"artifact_refs": REF_LIST}, ["artifact_refs"]),
                 output_schema=obj({"segmentations": {"type": "array", "items": seg_item}}, ["segmentations"]),
                 permitted_uses=["followup"], artifact_kinds=["photo"], output_label="model_interpretation",
                 self_test=_segment_self_test, gpu_seconds=2.4, stop_conditions=["low-quality image -> RETAKE"]),
        ToolSpec(name="wound.measure", version="2.2.1", routes=["R2"],
                 description="Area (cm²) and longest dimension with a detected scale; otherwise contour only.",
                 func=wound_measure,
                 input_schema=obj({"segmentations": {"type": "array", "items": seg_item, "minItems": 1},
                                   "scales": {"type": "object", "additionalProperties": NUM_OR_NULL}}, ["segmentations"]),
                 output_schema=obj({"measurements": {"type": "array", "items": meas_item}}, ["measurements"]),
                 permitted_uses=["followup"], artifact_kinds=["photo"], output_label="measured",
                 self_test=_wound_self_test, stop_conditions=["no scale -> area and percent healed withheld"]),
        ToolSpec(name="wound.compare", version="1.5.2", routes=["R2"],
                 description="Per-site series with percent change; never merges different wounds.",
                 func=wound_compare,
                 input_schema=obj({"measurements": {"type": "array", "items": meas_item, "minItems": 1}}, ["measurements"]),
                 output_schema=obj({"series": {"type": "array"}, "sites_kept_separate": {"type": "boolean"}}, ["series"]),
                 permitted_uses=["followup"], artifact_kinds=["photo"], output_label="measured",
                 self_test=_compare_self_test,
                 stop_conditions=["missing calibration at either end -> percent change withheld"]),
        ToolSpec(name="flap.monitor", version="1.0.4", routes=["R2"],
                 description="Apply free-flap bedside rules to hourly checks; report Doppler classifications with "
                             "their limits; alerts can only be cleared by the responsible clinician.",
                 func=flap_monitor, input_schema=obj({"artifact_refs": REF_LIST}, ["artifact_refs"]),
                 output_schema=obj({"checks": {"type": "array"}, "alerts": {"type": "array"}, "doppler": {"type": "array"},
                                    "trend": {"type": "array"}, "note": STR}, ["checks", "alerts"]),
                 permitted_uses=["followup"], artifact_kinds=["observation", "doppler"], output_label="measured",
                 self_test=_flap_self_test, stop_conditions=["any flap rule fires -> ESCALATE"]),
    ]
