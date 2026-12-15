"""Local research replay on authorized, coded data. No network, persistence or clinical write-back.

Run python -m plasticraft.study study.json. Relative media paths resolve beneath the study file.
Image work requires the optional study extra. Only supplied annotations are measured.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import date
import hashlib
import json
import math
from pathlib import Path
from statistics import mean

from .risk import detect_language, guidance_for, highest_severity, scan_text
from .tools.imaging import MEASURES
from .tools.wounds import questionnaire_score
from .tools.context import make_test_context
from .util import parse_ts

QUESTIONS = {
    "goal": "您最希望改善哪里？",
    "expectations": "您希望术后有什么变化？",
    "breathing": "平时有哪一侧鼻子不通气吗？",
    "revision": "以前做过鼻部手术吗？",
    "prior_material": "之前用过哪些植入材料？",
    "complications": "之前的手术有什么并发症吗？",
    "sleep_apnea": "是否诊断过睡眠呼吸暂停，或有人发现您睡觉时呼吸停顿？",
    "bleeding_history": "您是否有凝血异常或以往手术出血不易止住的情况？",
    "nasal_decongestant": "是否长期使用收缩鼻黏膜血管的通鼻喷剂？",
    "medical_history": "还有哪些长期疾病？",
    "medication": "最近在用哪些药物？",
    "psychosocial": "外观上的困扰对生活有哪些影响？",
    "body_image_history": "以前是否因反复担心外貌问题接受过心理评估或治疗？",
}
FEATURES = ("procedure", "site", "revision", "breathing", "prior_material", "age_band")


def intake(history: dict, message: str = "") -> dict:
    """Return at most two unanswered prompts. No automatic eligibility decisions."""
    # Keep assertions isolated. An old filler history must not upgrade unrelated current pain.
    entries = [message] + [v for v in history.values() if isinstance(v, str)]
    hits = [h for entry in entries for h in scan_text(entry)]
    if hits:
        language = detect_language(message or " ".join(entries))
        return {"action": "human_review", "flags": sorted({h.category for h in hits}), "questions": [],
                "severity": highest_severity(hits), "guidance": guidance_for(hits, language)}

    def unanswered(value):
        return value is None or (isinstance(value, str) and value.strip().lower() in ("", "unknown", "不清楚", "不详"))

    missing = [key for key in QUESTIONS if unanswered(history.get(key))
               and not (key in ("prior_material", "complications") and history.get("revision") is False)]
    return {"action": "ask" if missing else "clinician_review",
            "questions": [{"field": k, "text": QUESTIONS[k]} for k in missing[:2]], "missing": missing}


def similar(index: dict, candidates: list[dict], as_of: str) -> list[dict]:
    """Research-only, categorical overlap on preoperative fields. Outcomes never influence rank."""
    cutoff = parse_ts(as_of)
    if not all(index.get(k) for k in ("patient", "tenant", "procedure", "site")):
        raise ValueError("coded patient, tenant, procedure and site required")
    if parse_ts(index["available_at"]) > cutoff:
        raise ValueError("index features are unavailable at cutoff")
    out = []
    for c in candidates:
        if (not c.get("patient") or c["patient"] == index["patient"] or c.get("tenant") != index["tenant"]
                or not c.get("case_id") or c.get("consent") != "granted" or c.get("approved") is not True
                or c.get("procedure") != index["procedure"] or c.get("site") != index["site"]
                or not c.get("available_at") or parse_ts(c["available_at"]) > cutoff):
            continue
        shared = [k for k in FEATURES if index.get(k) not in (None, "", "unknown") and
                  c.get(k) not in (None, "", "unknown") and c[k] == index[k]]
        out.append({"case_id": c["case_id"], "matched": shared,
                    "similarity": round(len(shared) / len(FEATURES), 3),
                    "outcome": c.get("outcome") if c.get("outcome_at") and
                    parse_ts(c["outcome_at"]) <= cutoff else None})
    return sorted(out, key=lambda r: (-r["similarity"], r["case_id"]))[:5]


def anniversary(d: date) -> date:
    try:
        return d.replace(year=d.year + 1)
    except ValueError:  # 29 February
        return d.replace(year=d.year + 1, day=28)


def followup(procedure: str, visits: list[dict], as_of: str) -> dict:
    cutoff = parse_ts(as_of)
    surgery = parse_ts(procedure)
    due = anniversary(surgery.date())
    if surgery > cutoff:
        raise ValueError("procedure occurs after cutoff")
    timeline = []
    for i, v in enumerate(visits):
        when = parse_ts(v["at"]).astimezone(surgery.tzinfo)
        if when > cutoff or parse_ts(v["available_at"]) > cutoff:
            continue
        row = {"at": v["at"], "phase": "pre" if when < surgery else
               "12m+" if when.date() >= due else "interim"}
        for key in ("appearance_satisfaction", "function_satisfaction", "complication", "revision"):
            row[key] = v.get(key)
        if "schnos" in v:
            ref = f"STUDY-Q{i}"
            rec = {"kind": "questionnaire", "event_at": v["at"], "ref": ref,
                   "payload": {"instrument": "SCHNOS", "items": [{"score": s} for s in v["schnos"]]}}
            scored = questionnaire_score(make_test_context([rec]), {"artifact_refs": [ref]})
            row["schnos"] = scored["scores"][0]["subscales"] if scored["scores"] else None
            row["missing"] = scored["missing"]
        # Licensed instruments are imported as already scored domains. No proprietary items or scoring tables.
        row["reported_domains"] = []
        for prom in v.get("reported_domains", []):
            if (prom.get("instrument") not in ("FACE-Q", "BREAST-Q", "SCAR-Q")
                    or not all(prom.get(k) for k in ("domain", "version", "direction", "source"))
                    or type(prom.get("score")) not in (int, float) or not math.isfinite(prom["score"])):
                raise ValueError("incomplete externally scored questionnaire domain")
            row["reported_domains"].append({k: prom[k] for k in
                                            ("instrument", "version", "domain", "direction", "source", "score")})
        timeline.append(row)
    missing = [k for k in ("appearance_satisfaction", "function_satisfaction")
               if not any(v["phase"] == "12m+" and v[k] not in (None, "", "unknown") for v in timeline)]
    return {"anniversary": due.isoformat(), "due": cutoff.astimezone(surgery.tzinfo).date() >= due, "missing_12m": missing,
            "visits": sorted(timeline, key=lambda r: parse_ts(r["at"]))}


def _image(root, name):
    from PIL import Image
    path = (root / name).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError("media outside the study folder")
    with Image.open(path) as im:
        if im.getexif().get(274, 1) != 1:
            raise ValueError("normalize orientation of the source and annotations first")
        if im.width * im.height > 24_000_000 or min(im.size) < 3:
            raise ValueError("unsupported study image size")
        return im.convert("L")


def _point(p, size):
    if not (isinstance(p, (list, tuple)) and len(p) == 2
            and all(type(v) in (int, float) and 0 <= v < n for v, n in zip(p, size))):
        raise ValueError("invalid or out-of-image annotation")
    return tuple(p)


def _mask(root, name, size):
    mask = _image(root, name)
    if mask.size != size or sum(mask.histogram()[1:255]) or not mask.getbbox():
        raise ValueError("expected a nonempty, aligned 0/255 mask")
    return mask


def photograph(root: Path, row: dict) -> dict:
    """Extract pixel QC diagnostics, measure reviewed mask/points and compare to an independent reference."""
    from PIL import ImageChops, ImageFilter, ImageStat
    image = _image(root, row["image"])
    width, height = image.size
    hist = image.histogram()
    edge = image.filter(ImageFilter.FIND_EDGES).crop((1, 1, width - 1, height - 1))
    out = {"id": row["id"], "size": image.size, "pixels_sha256": hashlib.sha256(image.tobytes()).hexdigest(),
           "clipped_fraction": (hist[0] + hist[255]) / (width * height),
           "edge_rms": ImageStat.Stat(edge).rms[0], "view": row["view"], "px_per_mm": None}
    if row.get("qc_accepted") is not True or image.getextrema()[0] == image.getextrema()[1]:
        return {**out, "status": "retake"}
    ruler = row.get("scale") or {}
    if ruler.get("coplanar") is True:
        a, b = (_point(ruler[k], image.size) for k in ("start", "end"))
        if not (type(ruler.get("mm")) in (int, float) and 0 < ruler["mm"] < math.inf and math.dist(a, b) > 0):
            raise ValueError("invalid ruler endpoints or interval")
        out["px_per_mm"] = math.dist(a, b) / ruler["mm"]
        mm_per_px = ruler["mm"] / math.dist(a, b)
        cm2_per_px = (mm_per_px / 10) * (mm_per_px / 10)
        if not (math.isfinite(out["px_per_mm"]) and 0 < cm2_per_px * width * height < math.inf):
            raise ValueError("invalid physical scale")
    ppmm = out["px_per_mm"]
    if row["view"] == "wound":
        if not row.get("site") or not row.get("mask_source"):
            raise ValueError("wound site and mask provenance required")
        mask = _mask(root, row["mask"], image.size)
        count = mask.histogram()[255]
        out.update(site=row["site"], area_px=count, area_cm2=count * cm2_per_px if ppmm else None,
                   status="measured" if ppmm else "contour_only", mask_source=row["mask_source"])
        if row.get("reference_mask"):
            reference = _mask(root, row["reference_mask"], image.size)
            n = reference.histogram()[255]
            intersection = ImageChops.darker(mask, reference).histogram()[255]
            out.update(dice=2 * intersection / (count + n),
                       area_error_cm2=abs(count - n) * cm2_per_px if ppmm else None)
        return out
    if row["view"] not in MEASURES or row.get("mirrored") is not False or (
            row["view"] == "lateral" and row.get("side") not in ("right", "left")):
        return {**out, "status": "withheld_orientation"}
    rats = row.get("raters", [])
    if len(rats) != 2 or not all(r.get("id") for r in rats) or rats[0]["id"] == rats[1]["id"]:
        raise ValueError("two distinct rater IDs and annotations required")
    marks = [{k: _point(v, image.size) for k, v in r["landmarks"].items()} for r in rats]
    shared = sorted(marks[0].keys() & marks[1].keys())
    if not shared:
        raise ValueError("no paired landmarks")
    out["mean_disagreement_px"] = mean(math.dist(marks[0][k], marks[1][k]) for k in shared)
    out["measures"] = {}
    for key, (kind, deps, unit, fn) in MEASURES[row["view"]].items():
        # Nasal contours are polygons, never an inferred pair of point annotations.
        if key == "nostril_area_asymmetry" or not set(deps) <= set(shared) or (kind == "length" and not ppmm):
            continue
        if any(len({lm[k] for k in deps}) != len(deps) for lm in marks):
            continue
        values = [fn(lm, {}) / (ppmm if kind == "length" else 1) for lm in marks]
        out["measures"][key] = {"unit": unit, "by_rater": values, "absolute_difference": abs(values[0]-values[1])}
    out["status"] = "annotated" if out["measures"] else "insufficient_landmarks"
    return out


def evaluate(study: dict, root: Path) -> dict:
    if study.get("approved_for_research") is not True:
        raise ValueError("study manifest must confirm research authorization")
    cutoff = study["as_of"]
    when = parse_ts(cutoff)
    result = {"use": "offline research only", "as_of": cutoff,
              "intake": intake(study.get("history", {}), study.get("message", ""))}
    if result["intake"]["action"] == "human_review":
        return result
    # A manifest describes one subject. Never merge sites across people or centres.
    index = study.get("index") or {}
    rows = [*study.get("photos", []), *study.get("visits", [])]
    for key in ("patient", "tenant"):
        code = study.get(key) or index.get(key)
        if not isinstance(code, str) or not code.strip() or any(
                r.get(key, code) != code for r in (index, *rows)):
            raise ValueError(f"missing or inconsistent {key} code")
    photo_ids = [row["id"] for row in study.get("photos", [])]
    if not all(photo_ids) or len(set(photo_ids)) != len(photo_ids):
        raise ValueError("missing or repeated photograph identifier")
    if "index" in study:
        result["similar"] = similar(study["index"], study.get("candidates", []), cutoff)
    if "procedure_at" in study:
        result["followup"] = followup(study["procedure_at"], study.get("visits", []), cutoff)
    sites = defaultdict(list)
    result["photographs"] = []
    for row in sorted(study.get("photos", []), key=lambda x: parse_ts(x["at"])):
        if max(parse_ts(row["at"]), parse_ts(row["available_at"])) > when:
            continue
        obs = photograph(root, row)
        result["photographs"].append({**obs, "at": row["at"], "available_at": row["available_at"]})
        if row["view"] == "wound" and row.get("site"):
            sites[row["site"]].append((row["at"], obs))
    result["wounds"] = []
    for site, series in sites.items():
        first, last = series[0], series[-1]
        a, b = first[1].get("area_cm2"), last[1].get("area_cm2")
        times = [parse_ts(pair[0]) for pair in series]
        comparable = len(set(times)) == len(times) and times[-1] > times[0]
        change = (b / a - 1) * 100 if a and b and comparable else None
        result["wounds"].append({"site": site, "baseline": first[1]["id"], "latest": last[1]["id"],
                                 "projected_area_change_pct": change})
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    path = parser.parse_args().manifest.resolve()
    print(json.dumps(evaluate(json.loads(path.read_text(encoding="utf-8")), path.parent),
                     allow_nan=False, ensure_ascii=False, indent=2))
