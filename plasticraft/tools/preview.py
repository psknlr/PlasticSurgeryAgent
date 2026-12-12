"""R7 aesthetic preview tools.

``preview.generate`` needs a region the clinician confirmed; it produces seeded variants that
change only parameters inside that region and carry a visible synthetic label. The emulated
generator has a realistic failure mode: with some seeds it leaks a small change outside the
mask. ``preview.review`` is the independent check that catches it (protected pixels must not
move) before anything is displayed.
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


def preview_generate(ctx: ToolContext, inputs: dict) -> dict:
    ref = inputs["artifact_ref"]
    rec = ctx.record(ref, kinds=["photo"])
    if rec.get("view") != "frontal" or (rec.get("payload") or {}).get("renderer") != "frontal":
        raise ToolInputError("unsupported_view", "previews are available for frontal photographs only")
    region = ctx.regions.get(ref)
    if not region or region.get("region") != inputs["region"]:
        raise ToolInputError("region_unconfirmed", "a clinician must confirm the preview region first")
    base = dict(rec["payload"].get("params") or {})
    lm = faces.frontal_landmarks(base)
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
    return {"ref": ref, "region": {"name": inputs["region"], "polygon": nose_mask(lm),
                                   "confirmed_by": region.get("confirmed_by")},
            "variants": variants, "patient_text": PATIENT_TEXT, "visible_label": VISIBLE_LABEL,
            "label": "generated_preview"}


def preview_review(ctx: ToolContext, inputs: dict) -> dict:
    ref = inputs["artifact_ref"]
    rec = ctx.record(ref, kinds=["photo"])
    base = dict(rec["payload"].get("params") or {})
    lm0 = faces.frontal_landmarks(base)
    mask = nose_mask(lm0)
    reviews = []
    for v in inputs["variants"]:
        reasons = []
        lm1 = faces.frontal_landmarks(v["params"])
        protected = [k for k, p in lm0.items() if not _inside(p, mask)]
        moved = {k: round(dist(lm0[k], lm1[k]), 3) for k in protected if dist(lm0[k], lm1[k]) > PROTECTED_TOLERANCE_PX}
        if moved:
            reasons.append("pixels outside the confirmed region changed: " + ", ".join(sorted(moved)))
        allowed = REGION_PARAMS.get(inputs.get("region", "nose"), set())
        extra = sorted(set(v.get("delta", {})) - allowed)
        if extra:
            reasons.append("parameters outside the region were modified: " + ", ".join(extra))
        if v.get("label") != VISIBLE_LABEL:
            reasons.append("visible synthetic label missing")
        reviews.append({"variant_id": v["variant_id"], "approved": not reasons, "reasons": reasons,
                        "protected_max_dev_px": max(moved.values()) if moved else 0.0,
                        "protected_landmarks_checked": len(protected)})
    return {"ref": ref, "reviews": reviews, "approved_count": sum(r["approved"] for r in reviews),
            "reviewer": "independent pixel-protection check"}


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


def specs() -> list[ToolSpec]:
    variant = obj({"variant_id": {"type": "string"}, "seed": {"type": "integer"}, "params": {"type": "object"},
                   "delta": {"type": "object"}, "label": {"type": "string"}, "content_label": {"const": "generated_preview"}},
                  ["variant_id", "params", "label"])
    return [
        ToolSpec(name="preview.generate", version="0.6.0", routes=["R7"],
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
        ToolSpec(name="preview.review", version="0.6.0", routes=["R7"],
                 description="Independent check: protected pixels unchanged, label present, no measurement claims.",
                 func=preview_review,
                 input_schema=obj({"artifact_ref": REF, "region": {"enum": list(REGION_PARAMS)},
                                   "variants": {"type": "array", "items": variant, "minItems": 1}},
                                  ["artifact_ref", "variants"]),
                 output_schema=obj({"ref": REF, "reviews": {"type": "array"}, "approved_count": {"type": "integer"},
                                    "reviewer": {"type": "string"}}, ["reviews", "approved_count"]),
                 permitted_uses=["aesthetic_preview"], artifact_kinds=["photo"], output_label="administrative"),
    ]
