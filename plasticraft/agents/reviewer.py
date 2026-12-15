"""Independent reviewer.

The reviewer checks the original question against the frozen inputs and its own criteria
*before* reading the draft (``prepare``), then marks every claim as supported, contradicted
or insufficiently supported (``review``). It recomputes measurements with independent
formulas (law of cosines instead of atan2; a centroid triangle fan instead of the shoelace
formula), enforces data labels, units and temporal visibility, applies knowledge-graph rules
on what kind of evidence can establish what, and preserves disagreements rather than
averaging them away.
"""

from __future__ import annotations

import math
import re
from typing import Any, Optional

from ..domain import DataLabel, Stance, new_evidence_card
from ..geometry import angle_at_cosines, dist, polygon_area_triangles
from ..retrieval.text import concepts_in
from ..util import canonical_json, digest, parse_ts, try_parse_ts

EVIDENCE_TYPE = {"photo": "photograph", "doppler": "doppler_sound_classification", "video": "automated_measurement",
                 "observation": "clinical_examination", "questionnaire": "patient_reported_outcome",
                 "mesh": "surface_scan", "scan": "surface_scan", "procedure": "procedure_record",
                 "visit": "visit_record"}
CONCEPT_NAMES = {
    "schnos_o": "the SCHNOS obstruction subscale", "rhinomanometry": "rhinomanometry",
    "photograph": "photographs", "clinical_examination": "clinical examination",
    "doppler_sound_classification": "a Doppler sound classification", "automated_measurement": "automated measurement",
    "clinician_grading": "clinician grading", "surface_simulation": "a surface simulation",
    "generated_preview": "a generated preview", "percent_area_reduction": "percent area reduction",
    "patient_reported_outcome": "patient-reported outcomes", "surface_scan": "a surface scan",
}


def concept_name(c: str) -> str:
    return CONCEPT_NAMES.get(c, c.replace("_", " "))


OUTCOME_CONCEPTS = {
    "surgical_outcome": "Simulations and previews are illustrations; they cannot establish or promise a result.",
    "implant_recommendation": "The system does not recommend an implant or volume; the clinician decides.",
    "clinical_grade": "Video measures support but do not replace clinician grading.",
    "recommendation": "Reports add no new recommendations; treatment decisions follow local policy and the clinician.",
}
RECOMMENDATION_RE = re.compile(r"\b(should|must|recommend(ed)?|optimal|best choice|every patient|all patients)\b", re.I)
GRADE_RE = re.compile(r"\b(house[- ]brackmann|sunnybrook|grade\s+(i|ii|iii|iv|v|vi|[1-6]))\b", re.I)


def _tol(value: float) -> float:
    return max(2e-3, 1e-3 * abs(value))


def _signed_height(p, a, b) -> float:
    """Signed distance of p from line a->b via the triangle's signed area (independent of the specialist path)."""
    area2 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    return -area2 / dist(a, b)


def _midline(L) -> float:
    theta = math.atan2(L["en_L"][1] - L["en_R"][1], L["en_L"][0] - L["en_R"][0])
    mx, my = (L["en_R"][0] + L["en_L"][0]) / 2, (L["en_R"][1] + L["en_L"][1]) / 2
    dx, dy = L["prn"][0] - mx, L["prn"][1] - my
    return dx * math.cos(theta) + dy * math.sin(theta)


def _col_dev(L) -> float:
    base = (L["al_L"][0] - L["al_R"][0], L["al_L"][1] - L["al_R"][1])
    col = (L["c_top"][0] - L["c_base"][0], L["c_top"][1] - L["c_base"][1])
    perp = (base[1], -base[0])
    cosang = (perp[0] * col[0] + perp[1] * col[1]) / (math.hypot(*perp) * math.hypot(*col))
    ang = math.degrees(math.acos(max(-1.0, min(1.0, cosang))))
    sign = perp[0] * col[1] - perp[1] * col[0]
    return math.copysign(min(ang, 180 - ang), -sign if cosang < 0 else sign)


def _goode_projection(L) -> float:
    """Construct the perpendicular foot by a dot product, independent of the signed-area path."""
    n, ac, tip = L["n"], L["ac"], L["prn"]
    axis = (ac[0] - n[0], ac[1] - n[1])
    t = sum((p - o) * u for p, o, u in zip(tip, n, axis)) / sum(u * u for u in axis)
    foot = (n[0] + t * axis[0], n[1] + t * axis[1])
    return dist(tip, foot) / dist(n, tip)


# Independent formulas: (unit kind, function(landmarks, contours, px_per_mm) -> value)
R1_FORMULAS = {
    "alar_width": ("length", lambda L, C, s: dist(L["al_R"], L["al_L"]) / s),
    "intercanthal_width": ("length", lambda L, C, s: dist(L["en_R"], L["en_L"]) / s),
    "alar_intercanthal_ratio": ("ratio", lambda L, C, s: dist(L["al_R"], L["al_L"]) / dist(L["en_R"], L["en_L"])),
    "tip_deviation_ratio": ("ratio", lambda L, C, s: _midline(L) / dist(L["en_R"], L["en_L"])),
    "nasolabial_angle": ("angle", lambda L, C, s: angle_at_cosines(L["sn"], L["c"], L["ls"])),
    "nasofrontal_angle": ("angle", lambda L, C, s: angle_at_cosines(L["n"], L["g"], L["rh"])),
    "goode_ratio": ("ratio", lambda L, C, s: _goode_projection(L)),
    "dorsal_hump_ratio": ("ratio", lambda L, C, s: _signed_height(L["rh"], L["n"], L["prn"]) / dist(L["n"], L["prn"])),
    "dorsal_hump_height": ("length", lambda L, C, s: _signed_height(L["rh"], L["n"], L["prn"]) / s),
    "nostril_area_asymmetry": ("ratio", lambda L, C, s: abs(polygon_area_triangles(C["nostril_R"])
                                                            - polygon_area_triangles(C["nostril_L"]))
                               / (polygon_area_triangles(C["nostril_R"]) + polygon_area_triangles(C["nostril_L"]))),
    "columella_deviation": ("signed_angle", lambda L, C, s: _col_dev(L)),
    "tip_projection_ratio": ("ratio", lambda L, C, s: abs(_signed_height(L["prn"], L["al_R"], L["al_L"]))
                             / dist(L["al_R"], L["al_L"])),
}


class IndependentReviewer:
    name = "independent-reviewer"

    def __init__(self, kg: Any = None, kb: Any = None):
        self.kg = kg
        self.kb = kb
        self._prepared: Optional[dict] = None

    # -- step 1: frozen inputs and criteria (before the draft) ------------------------------------
    def prepare(self, *, run: dict, snapshot: dict, records: dict[str, dict],
                outputs: dict[str, dict[str, dict]], stage_status: dict[str, dict[str, dict]],
                known_ids: set[str]) -> dict:
        scales: dict[str, Optional[float]] = {}
        orientation: dict[str, bool] = {}
        landmark_sets: dict[str, dict] = {}
        contours: dict[str, list] = {}
        for route, outs in outputs.items():
            for item in (outs.get("qc") or {}).get("items", []):
                scales[item["ref"]] = (item.get("scale") or {}).get("px_per_mm") if item.get("usable") else None
                orientation[item["ref"]] = bool((item.get("orientation") or {}).get("confirmed"))
            for s in (outs.get("landmarks") or {}).get("sets", []):
                landmark_sets[s["ref"]] = s
            for s in (outs.get("segment") or {}).get("segmentations", []):
                if s.get("status") == "ok":
                    contours[s["ref"]] = s["contour"]
        failures = []
        for route, stages in stage_status.items():
            for name, st in stages.items():
                if st.get("status") == "failed":
                    failures.append({"route": route, "stage": name, "tool": st.get("tool"),
                                     "error": st.get("error")})
        snap_refs = {r["ref"]: r for r in snapshot.get("records", [])}
        flagged = {f["ref"] for f in snapshot.get("flags", [])}
        self._prepared = {
            "question": run.get("question", ""), "purpose": run["purpose"], "as_of": run["as_of"],
            "revision": run["revision"], "snapshot_id": snapshot["snapshot_id"], "snapshot_digest": snapshot["digest"],
            "scales": scales, "orientation": orientation, "landmark_sets": landmark_sets, "contours": contours,
            "outputs": outputs, "records": records, "snap_refs": snap_refs, "flagged_refs": flagged,
            "known_ids": set(known_ids), "failures": failures,
        }
        self._prepared["inputs_digest"] = digest({"snapshot": snapshot["digest"], "outputs": digest(outputs),
                                                  "question": run.get("question", "")})
        return {"prepared": True, "inputs_digest": self._prepared["inputs_digest"], "tool_failures": failures}

    # -- step 2: the draft ------------------------------------------------------------------------
    def review(self, claims: list[dict]) -> dict:
        if self._prepared is None:
            raise RuntimeError("the reviewer must read the frozen inputs before the draft")
        P = self._prepared
        verdicts, cards, removed, disagreements, flags, issues, recomputed = {}, [], [], [], [], [], []
        for f in P["failures"]:
            issues.append({"issue_id": f"ISSUE-TOOL-{f['route']}-{f['stage']}", "type": "tool_failure",
                           "route": f["route"], "text": f"{f['tool']} failed: {(f.get('error') or {}).get('message')}",
                           "status": "open"})
        for c in claims:
            v = self._check_claim(c, P, recomputed, flags, disagreements, issues)
            if (c.get("clinician") or {}).get("action") == "remove":
                v["stance"] = Stance.INSUFFICIENT.value
                v["reasons"].append("Excluded from both reports by the signing clinician.")
            verdicts[c["claim_id"]] = v
            for card in v.pop("_cards"):
                cards.append(card)
            if v["stance"] != Stance.SUPPORTS.value:
                removed.append({"claim_id": c["claim_id"], "route": c["route"], "text": c["text"],
                                "stance": v["stance"], "reasons": v["reasons"], "origin": c.get("origin")})
        # de-duplicate flags
        seen, uflags = set(), []
        for fl in flags:
            k = (fl.get("type"), fl.get("text"))
            if k not in seen:
                seen.add(k)
                uflags.append(fl)
        decision = "review_required" if issues else "pass"
        return {"reviewer": self.name, "inputs_digest": P["inputs_digest"], "snapshot_id": P["snapshot_id"],
                "order": ["frozen_inputs", "criteria", "draft"], "verdicts": verdicts, "evidence_cards": cards,
                "removed": removed, "disagreements": disagreements, "flags": uflags, "issues": issues,
                "recomputed": recomputed, "decision": decision,
                "counts": {s: sum(1 for x in verdicts.values() if x["stance"] == s) for s in
                           (Stance.SUPPORTS.value, Stance.CONTRADICTS.value, Stance.INSUFFICIENT.value)}}

    # -- per-claim checks -----------------------------------------------------------------------
    def _check_claim(self, c: dict, P: dict, recomputed: list, flags: list, disagreements: list,
                     issues: list) -> dict:
        reasons_contra: list[str] = []
        reasons_insuff: list[str] = []
        cards: list[dict] = []
        source_types: set[str] = set()
        for src in c.get("sources", []):
            ok, card, etype, why = self._source_card(c, src, P)
            if card:
                cards.append(card)
            if etype:
                source_types.add(etype)
            if not ok:
                (reasons_contra if c.get("origin") == "draft_model" else reasons_insuff).append(why)
        if not c.get("sources") and c["kind"] not in ("note",):
            reasons_insuff.append("no source cited")
        # labels
        # A calibration measures a locked prediction against an observed scan: the error is measured, the
        # prediction is not. Any other measured claim that rests on generated or simulated content is mislabelled.
        calibration = c["kind"] == "calibration" and bool(source_types - {"generated_preview", "simulation_output"})
        if c["label"] == DataLabel.MEASURED.value and source_types & {"generated_preview", "simulation_output"} \
                and not calibration:
            reasons_contra.append("generated or simulated content cannot be labelled as measured")
        if c["route"] == "R7" and c["kind"] == "preview" and not (c.get("details") or {}).get("visible_label"):
            reasons_contra.append("preview lacks the visible synthetic-content label")
        # units: physical lengths and areas need a scale on every photograph used
        if c.get("unit") in ("mm", "cm2") and c["route"] in ("R1", "R2"):
            photo_refs = [s for s in c.get("sources", []) if P["records"].get(s, {}).get("kind") == "photo"]
            unscaled = [s for s in photo_refs if not P["scales"].get(s)]
            if unscaled:
                reasons_contra.append("physical units reported without a scale reference: " + ", ".join(unscaled))
        # change claims must exceed measurement noise
        d = c.get("details") or {}
        if c["kind"] == "change" and d.get("detectable") is False:
            reasons_contra.append("reported as a change although within measurement noise")
        if c["route"] == "R1" and c["kind"] in ("change", "no_change"):
            pairs = P["outputs"].get("R1", {}).get("qc", {}).get("pairs", [])
            if not any(pair["pre"] == d.get("pre_ref") and pair["post"] == d.get("post_ref")
                       and pair.get("consistent") is True for pair in pairs):
                reasons_contra.append("photographic pair did not pass comparability checks")
        # knowledge-graph and outcome rules
        concepts = set(c.get("concepts") or []) | concepts_in(c["text"])
        self._kg_rules(c, concepts, source_types, reasons_contra, flags, cards, P)
        if c.get("origin") == "draft_model" or c["label"] == DataLabel.MODEL_INTERPRETATION.value:
            for concept, why in OUTCOME_CONCEPTS.items():
                if concept in concepts or (concept == "recommendation" and RECOMMENDATION_RE.search(c["text"])) \
                        or (concept == "clinical_grade" and GRADE_RE.search(c["text"])):
                    reasons_contra.append(why)
        if c.get("origin") == "draft_model" and d.get("llm"):
            reasons_insuff.append("A generated interpretation requires independent adjudication.")
            issues.append({"issue_id": f"ISSUE-LLM-{c['claim_id']}", "type": "unverified_interpretation",
                           "route": c["route"], "claim_id": c["claim_id"], "text": c["text"], "status": "open"})
        # independent recomputation
        rec = self._recompute(c, P)
        if rec is not None:
            recomputed.append(rec)
            cards.append(self._card(c, "reviewer:recompute", rec["method"], "independent recomputation", "-",
                                    Stance.SUPPORTS.value if rec["agrees"] else Stance.CONTRADICTS.value,
                                    "recomputed from raw tool output", None, None))
            if not rec["agrees"]:
                reasons_contra.append(f"independent recomputation disagrees: {rec['detail']}")
                issues.append({"issue_id": f"ISSUE-VALUE-{c['claim_id']}", "type": "value_conflict",
                               "route": c["route"], "claim_id": c["claim_id"],
                               "text": f"{c['text']} — reviewer recomputed {rec['detail']}; both values kept.",
                               "status": "open"})
        # literature claims: preserve contrary evidence
        if c["route"] == "R6" and c["kind"] == "evidence":
            con = d.get("contrary") or []
            for it in con:
                cards.append(self._card(c, it["passage_id"], it.get("locator") or it["passage_id"], "literature",
                                        it.get("version") or "1", Stance.CONTRADICTS.value,
                                        "exception, limitation or contrary finding", it.get("released_at"),
                                        it.get("released_at")))
            if con and not reasons_contra:
                disagreements.append({"claim_id": c["claim_id"], "text": c["text"],
                                      "supporting": [s["passage_id"] for s in d.get("supporting", [])],
                                      "contrary": [x["passage_id"] for x in con],
                                      "note": "Both kept; the clinician weighs them."})
                if c.get("critical"):
                    issues.append({"issue_id": f"ISSUE-CONFLICT-{c['claim_id']}", "type": "source_conflict",
                                   "route": "R6", "claim_id": c["claim_id"],
                                   "text": f"Sources conflict on a high-impact claim: {c['text']}",
                                   "status": "open"})
            if not d.get("supporting") and not reasons_contra:
                reasons_insuff.append("no supporting passage in approved sources")
        if reasons_contra:
            stance = Stance.CONTRADICTS.value
        elif reasons_insuff:
            stance = Stance.INSUFFICIENT.value
        else:
            stance = Stance.SUPPORTS.value
        return {"claim_id": c["claim_id"], "stance": stance, "reasons": reasons_contra + reasons_insuff,
                "concepts": sorted(concepts), "source_types": sorted(source_types), "_cards": cards}

    def _card(self, c: dict, source_ref: str, locator: str, family: str, version: str, stance: str,
              applicability: str, event_at: Optional[str], visible_at: Optional[str]) -> dict:
        return new_evidence_card(card_id=f"EC-{c['claim_id']}-{len(source_ref)}-{digest(source_ref + locator)[7:15]}",
                                 claim=c, source_ref=source_ref, locator=locator, source_family=family,
                                 version=str(version), stance=stance, applicability=applicability,
                                 event_at=event_at, visible_at=visible_at,
                                 as_of=self._prepared["as_of"], reviewer=self.name)

    def _source_card(self, c: dict, src: Optional[str], P: dict) -> tuple[bool, Optional[dict], Optional[str], str]:
        if not src:
            return False, None, None, "empty source reference"
        as_of = parse_ts(P["as_of"])
        snap = P["snap_refs"].get(src)
        if snap is not None:
            rec = P["records"].get(src, {})
            etype = EVIDENCE_TYPE.get(rec.get("kind", ""), rec.get("kind"))
            if rec.get("kind") == "questionnaire":
                inst = str((rec.get("payload") or {}).get("instrument", "")).upper()
                if "SCHNOS" in inst:
                    etype = "schnos_o"
            ok = True
            why = ""
            if snap.get("visible_at") and parse_ts(snap["visible_at"]) > as_of:
                ok, why = False, f"{src} became visible after the cutoff"
            if src in P["flagged_refs"]:
                why = f"{src} carries a snapshot flag (unverified or missing time)"
            card = self._card(c, src, f"{src} · {rec.get('title', rec.get('kind'))}", "patient_record",
                              snap.get("version", 1), Stance.SUPPORTS.value if ok else Stance.INSUFFICIENT.value,
                              "frozen snapshot record", snap.get("event_at"), snap.get("visible_at"))
            return ok, card, etype, why
        m = re.match(r"^M-(.+)-([a-z_]+)$", src)
        if m and m.group(1) in P["snap_refs"]:
            return True, None, "photograph_measurement", ""
        if self.kb is not None:
            p = self.kb.get(src) if hasattr(self.kb, "get") else None
            if p is not None:
                rel = try_parse_ts(p.get("released_at"))
                visible = rel is not None and rel <= as_of
                ok = visible and p.get("review_status") == "reviewed"
                why = "" if ok else f"{src} not visible or not reviewed at the cutoff"
                stance = Stance.SUPPORTS.value
                key = (c.get("details") or {}).get("claim_key")
                if key and key not in p.get("supports", []):
                    stance = Stance.INSUFFICIENT.value
                card = self._card(c, src, f"{p['doc_id']} · {p['section']}", p["index"], p.get("version", "1"),
                                  stance if ok else Stance.INSUFFICIENT.value,
                                  "approved source" if ok else why, p.get("event_at"), p.get("released_at"))
                return ok, card, "literature", why
        if src in P["known_ids"]:
            etype = "generated_preview" if src.startswith("PV-") else (
                "simulation_output" if src.startswith(("LOCK-", "ART-")) else "tool_output")
            return True, None, etype, ""
        return False, None, None, f"{src} is not in the frozen inputs of this run"

    def _kg_rules(self, c: dict, concepts: set[str], source_types: set[str], reasons: list[str], flags: list,
                  cards: list, P: dict) -> None:
        if self.kg is None:
            return
        for concept in sorted(concepts):
            assessors = self.kg.assessors(concept)
            conflict = None
            for et in sorted(source_types):
                e = self.kg.conflicts(et, concept)
                if e:
                    conflict = e
                    break
            if conflict and not (source_types & assessors):
                reasons.append(f"{concept_name(conflict['source'])} cannot establish "
                               f"{concept.replace('_', ' ')} ({conflict.get('passage_id')})")
                cards.append(self._card(c, conflict.get("passage_id") or "KG", f"KG: {conflict['source']} "
                                        f"conflicts_with {concept}", "knowledge_graph", "1", Stance.CONTRADICTS.value,
                                        "reviewed rule", None, None))
                if assessors:
                    flags.append({"route": c["route"], "type": "missing_evidence", "concept": concept,
                                  "text": f"{concept.replace('_', ' ').capitalize()} cannot be established from "
                                          f"{concept_name(conflict['source'])}; it needs "
                                          f"{' or '.join(sorted(concept_name(a) for a in assessors))}."})

    # -- recomputation ----------------------------------------------------------------------------
    def _recompute(self, c: dict, P: dict) -> Optional[dict]:
        d = c.get("details") or {}
        try:
            if c["route"] == "R1" and c["kind"] in ("change", "no_change") and d.get("measure") in R1_FORMULAS:
                return self._recompute_r1(c, d, P)
            if c["route"] == "R2" and c["kind"] == "change" and d.get("points"):
                return self._recompute_r2(c, d, P)
            if c["route"] == "R4" and c["kind"] == "measure" and d.get("peak"):
                R, L = d["peak"]["R"], d["peak"]["L"]
                ai = abs(L - R) / (abs(L) + abs(R))
                agrees = abs(ai - c["value"]) <= 0.005 and min(abs(R), abs(L)) >= 0 and \
                    max(abs(R), abs(L)) > d.get("noise_floor", 0)
                return {"claim_id": c["claim_id"], "method": "|L−R|/(|L|+|R|) from peak excursions",
                        "claimed": c["value"], "recomputed": round(ai, 4), "agrees": agrees,
                        "detail": f"asymmetry {ai:.3f} vs claimed {c['value']:.3f}"}
        except (KeyError, ZeroDivisionError, TypeError, ValueError) as exc:
            return {"claim_id": c["claim_id"], "method": "recomputation", "claimed": c.get("value"),
                    "recomputed": None, "agrees": False, "detail": f"could not recompute ({type(exc).__name__}: {exc})"}
        return None

    def _recompute_r1(self, c: dict, d: dict, P: dict) -> dict:
        kind, fn = R1_FORMULAS[d["measure"]]
        vals = {}
        for side in ("pre", "post"):
            ref = d[f"{side}_ref"]
            s = P["landmark_sets"][ref]
            L = {k: tuple(v) for k, v in s["landmarks"].items()}
            C = {k: [tuple(p) for p in v] for k, v in (s.get("contours") or {}).items()}
            scale = P["scales"].get(ref) if kind == "length" else 1.0
            if kind == "length" and not scale:
                raise ValueError(f"no scale for {ref}")
            vals[side] = fn(L, C, scale)
        pre_c, post_c = d["pre"], d["post"]
        agrees = abs(vals["pre"] - pre_c) <= _tol(pre_c) and abs(vals["post"] - post_c) <= _tol(post_c)
        delta = vals["post"] - vals["pre"]
        noise = 2 * math.sqrt((d.get("pre_sd") or 0) ** 2 + (d.get("post_sd") or 0) ** 2)
        agrees = agrees and abs(delta - d["delta"]) <= _tol(d["delta"]) + 1e-3
        if d.get("pre_sd") is not None and d.get("post_sd") is not None:
            agrees = agrees and (abs(delta) > noise) == bool(d.get("detectable"))
        method = {"angle": "law of cosines on raw landmarks", "signed_angle": "signed vector angle",
                  "length": "Euclidean distance / calibrated px per mm",
                  "ratio": "ratio of raw landmark distances"}[kind]
        if d["measure"] == "goode_ratio":
            method = "dot-product foot on n–ac, tip-to-foot / n–prn"
        return {"claim_id": c["claim_id"], "method": method, "claimed": {"pre": d["pre"], "post": d["post"]},
                "recomputed": {"pre": round(vals["pre"], 4), "post": round(vals["post"], 4),
                               "delta": round(delta, 4), "noise_threshold": round(noise, 4)},
                "agrees": agrees,
                "detail": f"pre {vals['pre']:.3f} / post {vals['post']:.3f} vs claimed {d['pre']:.3f} / {d['post']:.3f}"}

    def _recompute_r2(self, c: dict, d: dict, P: dict) -> dict:
        areas = []
        for p in d["points"]:
            ref = p["ref"]
            rec = P["records"].get(ref, {})
            if rec.get("site_id") != d["site_id"]:
                return {"claim_id": c["claim_id"], "method": "site check", "claimed": d["site_id"],
                        "recomputed": rec.get("site_id"), "agrees": False,
                        "detail": f"{ref} belongs to {rec.get('site_id')}, not {d['site_id']} (wounds merged)"}
            scale = P["scales"].get(ref)
            contour = P["contours"].get(ref)
            if not scale or not contour:
                raise ValueError(f"no scale or contour for {ref}")
            ppc = scale * 10.0
            areas.append(polygon_area_triangles([tuple(x) for x in contour]) / (ppc * ppc))
        claimed = [p["area_cm2"] for p in d["points"]]
        pct = (areas[-1] - areas[0]) / areas[0] * 100.0
        agrees = all(abs(a - b) <= max(0.01, 0.002 * b) for a, b in zip(areas, claimed)) and \
            abs(pct - c["value"]) <= 0.1
        return {"claim_id": c["claim_id"], "method": "centroid triangle-fan area / (px per cm)²",
                "claimed": {"areas": claimed, "percent_change": c["value"]},
                "recomputed": {"areas": [round(a, 3) for a in areas], "percent_change": round(pct, 2)},
                "agrees": agrees, "detail": f"{pct:+.2f}% vs claimed {c['value']:+.2f}%"}


def review_digest(review: dict) -> str:
    return digest(canonical_json({k: review[k] for k in ("verdicts", "removed", "flags", "issues", "decision")}))
