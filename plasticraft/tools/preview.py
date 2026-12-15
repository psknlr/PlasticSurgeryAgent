"""R7 aesthetic preview tools.

``preview.region`` proposes the outline a clinician confirms (or adjusts) before anything is
generated, with the protected features and parameter limits that go with it.
``preview.generate`` needs that confirmation; it produces seeded variants that change only
parameters inside the region and carry a visible synthetic label. The emulated generator has a
realistic failure mode: with some seeds it leaks a small change outside the mask.
``preview.review`` is the independent check that catches it (protected landmarks must not move)
before anything is displayed.
"""

from __future__ import annotations

from ..geometry import dist
from ..schema import REF, obj
from ..synthetic import faces
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

PATIENT_TEXT = ("This preview shows a possible change in the selected area. It cannot predict your surgical result "
                "or show recovery, breathing function or satisfaction. Switch back to the original to see what changed.")
VISIBLE_LABEL = "SYNTHETIC PREVIEW · not a prediction"
REGION_PARAMS = {"nose": {"alar_width", "tip_y", "tip_dev", "nostril_asym", "sn_y"}}
PROTECTED_TOLERANCE_PX = 0.25
IMAGE_SIZE = (600, 760)  # frontal photographs, pixels
# Features that no outline for this region may cover, and points it must contain to do its job.
PROTECTED = {"nose": ["br_R", "br_L", "ps_R", "pi_R", "ps_L", "pi_L", "en_R", "en_L", "ex_R", "ex_L",
                      "ls", "sto", "li", "ch_R", "ch_L", "gn"]}
REQUIRED = {"nose": ["prn", "al_R", "al_L", "sn"]}
PROTECTED_NAMES = {"br": "brow", "ps": "upper eyelid", "pi": "lower eyelid", "en": "inner eye corner",
                   "ex": "outer eye corner", "ls": "upper lip", "sto": "mouth", "li": "lower lip",
                   "ch": "mouth corner", "gn": "chin", "prn": "nasal tip", "al": "ala", "sn": "subnasale"}
# Largest change the generator may make to each parameter (pixels at the photograph's scale).
PARAMETER_LIMITS = {"nose": {"alar_width": {"min": -6.0, "max": 0.0}, "tip_y": {"min": -4.0, "max": 0.0},
                             "tip_dev": {"min": None, "max": 0.0, "note": "towards the midline only"}}}


def nose_mask(lm: dict) -> list[list[float]]:
    n_, al_r, al_l, sn = lm["n"], lm["al_R"], lm["al_L"], lm["sn"]
    return [[n_[0] - 24, n_[1] - 8], [n_[0] + 24, n_[1] - 8], [al_l[0] + 12, al_l[1] - 26], [al_l[0] + 12, sn[1] + 9],
            [al_r[0] - 12, sn[1] + 9], [al_r[0] - 12, al_r[1] - 26]]


def _inside(p, poly) -> bool:
    x, y = p
    inside = False
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def feature_name(lm_name: str) -> str:
    base, _, side = lm_name.partition("_")
    name = PROTECTED_NAMES.get(base, lm_name)
    return f"{name} ({'right' if side == 'R' else 'left'})" if side in ("R", "L") else name


def check_outline(polygon: list, lm: dict, region: str) -> dict:
    """Which protected features an outline covers and which required points it leaves out."""
    covered = [k for k in PROTECTED.get(region, []) if k in lm and _inside(lm[k], polygon)]
    missing = [k for k in REQUIRED.get(region, []) if k in lm and not _inside(lm[k], polygon)]
    return {"covers_protected": covered, "misses_required": missing, "ok": not covered and not missing}


def valid_polygon(poly) -> bool:
    w, h = IMAGE_SIZE
    return (isinstance(poly, list) and 3 <= len(poly) <= 24
            and all(isinstance(p, (list, tuple)) and len(p) == 2 and all(isinstance(c, (int, float)) for c in p)
                    and 0 <= p[0] <= w and 0 <= p[1] <= h for p in poly))


def _frontal(ctx: ToolContext, ref: str) -> dict:
    rec = ctx.record(ref, kinds=["photo"])
    if rec.get("view") != "frontal" or (rec.get("payload") or {}).get("renderer") != "frontal":
        raise ToolInputError("unsupported_view", "previews are available for frontal photographs only")
    return rec


def preview_region(ctx: ToolContext, inputs: dict) -> dict:
    ref, region = inputs["artifact_ref"], inputs["region"]
    rec = _frontal(ctx, ref)
    lm = faces.frontal_landmarks(dict(rec["payload"].get("params") or {}))
    return {"ref": ref, "region": region, "polygon": nose_mask(lm), "image_size": list(IMAGE_SIZE),
            "protected": [{"landmark": k, "name": feature_name(k), "point": lm[k]} for k in PROTECTED[region] if k in lm],
            "required": [{"landmark": k, "name": feature_name(k), "point": lm[k]} for k in REQUIRED[region] if k in lm],
            "parameter_limits": PARAMETER_LIMITS[region],
            "note": "Proposed outline. A clinician confirms it or drags its corners; it may not cover protected "
                    "features and must contain the nasal tip, both alae and the subnasale."}


def confirmed_mask(ctx: ToolContext, ref: str, lm: dict) -> list:
    poly = (ctx.regions.get(ref) or {}).get("polygon")
    return [list(map(float, p)) for p in poly] if valid_polygon(poly) else nose_mask(lm)


def preview_generate(ctx: ToolContext, inputs: dict) -> dict:
    ref = inputs["artifact_ref"]
    rec = _frontal(ctx, ref)
    region = ctx.regions.get(ref)
    if not region or region.get("region") != inputs["region"]:
        raise ToolInputError("region_unconfirmed", "a clinician must confirm the preview region first")
    base = dict(rec["payload"].get("params") or {})
    lm = faces.frontal_landmarks(base)
    mask = confirmed_mask(ctx, ref, lm)
    check = check_outline(mask, lm, inputs["region"])
    if not check["ok"]:  # defence in depth: the pipeline re-asks before it gets here
        raise ToolInputError("region_invalid", "the confirmed outline covers protected features or misses the nose")
    full = {**faces.FRONTAL_DEFAULTS, **base}
    variants = []
    n_variants = int(inputs.get("variants", 3))
    for k in range(n_variants):
        seed = int(inputs.get("seed", 7)) * 100 + k
        rng = ctx.rng("preview", ref, seed)
        scale = {"subtle": 0.6, "moderate": 1.0}[inputs.get("intensity", "subtle")]
        delta = {"alar_width": round(-scale * rng.uniform(2.0, 6.0), 2),
                 "tip_y": round(-scale * rng.uniform(1.0, 4.0), 2),
                 "tip_dev": round(-full["tip_dev"] * rng.uniform(0.5, 1.0), 2)}
        # Emulated generator failure mode: with three or more variants, the last one leaks outside the confirmed
        # region (the mouth widens), so the independent pixel-protection review has a real defect to catch.
        if n_variants >= 3 and k == n_variants - 1:
            delta["mouth_w"] = round(rng.uniform(1.5, 3.0), 2)
        params = {**base, **{p: round(full[p] + d, 2) for p, d in delta.items()}}
        variants.append({"variant_id": f"PV-{ref}-{seed}", "seed": seed, "params": params, "delta": delta,
                         "label": VISIBLE_LABEL, "content_label": "generated_preview"})
    return {"ref": ref, "region": {"name": inputs["region"], "polygon": mask,
                                   "adjusted": valid_polygon(region.get("polygon")),
                                   "confirmed_by": region.get("confirmed_by")},
            "variants": variants, "patient_text": PATIENT_TEXT, "visible_label": VISIBLE_LABEL,
            "label": "generated_preview"}


def preview_review(ctx: ToolContext, inputs: dict) -> dict:
    ref = inputs["artifact_ref"]
    rec = ctx.record(ref, kinds=["photo"])
    base = dict(rec["payload"].get("params") or {})
    lm0 = faces.frontal_landmarks(base)
    mask = confirmed_mask(ctx, ref, lm0)
    fixed = set(PROTECTED.get(inputs.get("region", "nose"), []))
    reviews = []
    for v in inputs["variants"]:
        reasons = []
        lm1 = faces.frontal_landmarks(v["params"])
        # Everything outside the confirmed outline is protected, and so are the named features in all cases.
        protected = [k for k, p in lm0.items() if not _inside(p, mask) or k in fixed]
        moved = {k: round(dist(lm0[k], lm1[k]), 3) for k in protected if dist(lm0[k], lm1[k]) > PROTECTED_TOLERANCE_PX}
        if moved:
            reasons.append("protected landmarks moved: " + ", ".join(sorted(moved)))
        allowed = REGION_PARAMS.get(inputs.get("region", "nose"), set())
        actual = {key for key in set(v["params"]) | set(base)
                  if v["params"].get(key, faces.FRONTAL_DEFAULTS.get(key)) != base.get(key, faces.FRONTAL_DEFAULTS.get(key))}
        extra = sorted((set(v.get("delta", {})) | actual) - allowed)
        if extra:
            reasons.append("parameters outside the region were modified: " + ", ".join(extra))
        if v.get("label") != VISIBLE_LABEL:
            reasons.append("visible synthetic label missing")
        reviews.append({"variant_id": v["variant_id"], "approved": not reasons, "reasons": reasons,
                        "protected_max_dev_px": max(moved.values()) if moved else 0.0,
                        "protected_landmarks_checked": len(protected)})
    return {"ref": ref, "reviews": reviews, "approved_count": sum(r["approved"] for r in reviews),
            "reviewer": "landmark and parameter check; serving additionally clips to the confirmed polygon"}


def _preview_self_test() -> None:
    rec = {"ref": "SYN-T-PV", "kind": "photo", "view": "frontal", "payload": {"renderer": "frontal", "params": {}}}
    ctx = make_test_context([rec], events=[{"type": "region_confirm", "actor": "U-TEST",
                                            "payload": {"ref": "SYN-T-PV", "region": "nose"}}])
    gen = preview_generate(ctx, {"artifact_ref": "SYN-T-PV", "region": "nose", "variants": 3, "seed": 7})
    rev = preview_review(ctx, {"artifact_ref": "SYN-T-PV", "region": "nose", "variants": gen["variants"]})
    leaked = [v["variant_id"] for v in gen["variants"] if "mouth_w" in v["delta"]]
    rejected = [r["variant_id"] for r in rev["reviews"] if not r["approved"]]
    assert leaked and set(leaked) == set(rejected), (leaked, rejected)
    try:
        preview_generate(make_test_context([rec]), {"artifact_ref": "SYN-T-PV", "region": "nose"})
        raise AssertionError("generation without a confirmed region must fail")
    except ToolInputError:
        pass
    prop = preview_region(ctx, {"artifact_ref": "SYN-T-PV", "region": "nose"})
    lm = faces.frontal_landmarks({})
    assert check_outline(prop["polygon"], lm, "nose")["ok"]
    widened = [list(p) for p in prop["polygon"]]
    widened[3][1] += 70  # drag the lower corners down over the mouth
    widened[4][1] += 70
    assert check_outline(widened, lm, "nose")["covers_protected"], "an outline over the mouth must be refused"


def specs() -> list[ToolSpec]:
    variant = obj({"variant_id": {"type": "string"}, "seed": {"type": "integer"}, "params": {"type": "object"},
                   "delta": {"type": "object"}, "label": {"type": "string"}, "content_label": {"const": "generated_preview"}},
                  ["variant_id", "params", "label"])
    return [
        ToolSpec(name="preview.region", version="0.1.1", routes=["R7"],
                 description="Propose the outline, protected features and parameter limits a clinician confirms "
                             "before any preview is generated.",
                 func=preview_region,
                 input_schema=obj({"artifact_ref": REF, "region": {"enum": list(REGION_PARAMS)}}, ["artifact_ref", "region"]),
                 output_schema=obj({"ref": REF, "region": {"type": "string"}, "polygon": {"type": "array", "minItems": 3},
                                    "image_size": {"type": "array"}, "protected": {"type": "array"},
                                    "required": {"type": "array"}, "parameter_limits": {"type": "object"},
                                    "note": {"type": "string"}}, ["ref", "region", "polygon", "protected"]),
                 permitted_uses=["aesthetic_preview"], artifact_kinds=["photo"], output_label="administrative",
                 self_test=_preview_self_test),
        ToolSpec(name="preview.generate", version="0.7.0", routes=["R7"],
                 description="Generate labeled, seeded preview variants inside a clinician-confirmed region.",
                 func=preview_generate,
                 input_schema=obj({"artifact_ref": REF, "region": {"enum": list(REGION_PARAMS)},
                                   "variants": {"type": "integer", "minimum": 1, "maximum": 4},
                                   "seed": {"type": "integer"}, "intensity": {"enum": ["subtle", "moderate"]}},
                                  ["artifact_ref", "region"]),
                 output_schema=obj({"ref": REF, "region": {"type": "object"}, "variants": {"type": "array", "items": variant},
                                    "patient_text": {"type": "string"}, "visible_label": {"type": "string"},
                                    "label": {"const": "generated_preview"}}, ["variants", "label", "patient_text"]),
                 permitted_uses=["aesthetic_preview"], artifact_kinds=["photo"], output_label="generated_preview",
                 self_test=_preview_self_test, gpu_seconds=9.0,
                 stop_conditions=["region unconfirmed -> NEED_INPUT", "risk flag -> cancel and suppress"]),
        ToolSpec(name="preview.review", version="0.8.0", routes=["R7"],
                 description="Independent check: protected pixels unchanged, label present, no measurement claims.",
                 func=preview_review,
                 input_schema=obj({"artifact_ref": REF, "region": {"enum": list(REGION_PARAMS)},
                                   "variants": {"type": "array", "items": variant, "minItems": 1}},
                                  ["artifact_ref", "variants"]),
                 output_schema=obj({"ref": REF, "reviews": {"type": "array"}, "approved_count": {"type": "integer"},
                                    "reviewer": {"type": "string"}}, ["reviews", "approved_count"]),
                 permitted_uses=["aesthetic_preview"], artifact_kinds=["photo"], output_label="administrative",
                 self_test=_preview_self_test),
    ]
