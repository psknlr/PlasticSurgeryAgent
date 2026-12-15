"""Report writer: clinician and patient versions from verified material only.

The writer adds no new facts or recommendations. Clinician drafts show supported findings
with their labels, uncertainty and limits, what the reviewer removed and why, preserved
disagreements and flags. Patient drafts include confirmed changes only, in plain language,
with the approved limitation sentences for each pathway; they await the clinician's signature.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from ..domain import ROUTES, DataLabel, Stance
from ..retrieval.text import concepts_in
from ..util import digest

LABEL_NAMES = {
    DataLabel.MEASURED.value: "Measured", DataLabel.PATIENT_REPORTED.value: "Patient-reported",
    DataLabel.MODEL_INTERPRETATION.value: "Model interpretation", DataLabel.SIMULATION.value: "Simulation",
    DataLabel.GENERATED_PREVIEW.value: "Generated preview", DataLabel.SIGNED_OPINION.value: "Signed opinion",
    DataLabel.LITERATURE.value: "Literature", DataLabel.ADMINISTRATIVE.value: "Administrative",
}

# Approved limitation sentences (boilerplate reviewed by the clinical safety group; synthetic).
PATIENT_LIMITS = {
    "R1": "Photographs show the shape of your nose. They cannot show how well you breathe; your care team may ask "
          "you to complete a short breathing questionnaire.",
    "R2": "Measurements from photographs need a ruler in the picture. Your care team checks the wound in person "
          "when needed.",
    "R4": "Video measurements describe movement. Your clinician makes the clinical assessment.",
    "R6": "This information comes from approved sources and does not replace advice from your care team.",
    "R7": "This preview shows a possible change in the selected area. It cannot predict your surgical result or "
          "show recovery, breathing function or satisfaction. Switch back to the original to see what changed.",
}
PATIENT_ROUTES = {"R1", "R2", "R4", "R6", "R7"}
ALWAYS_LIMITS = {"R1", "R6", "R7"}
PATIENT_PURPOSES = {"followup", "patient_education", "aesthetic_preview", "preop_review"}


class ReportWriter:
    name = "report-writer"

    def write(self, *, run: dict, case: dict, claims: list[dict], review: dict, findings: dict[str, dict]) -> dict:
        verdicts = review["verdicts"]
        supported = [c for c in claims if verdicts.get(c["claim_id"], {}).get("stance") == Stance.SUPPORTS.value]
        clinician = self._clinician(run, case, supported, review, findings)
        patient = self._patient(run, case, supported) if self._patient_applicable(run, case) else None
        draft = {"clinician": clinician, "patient": patient, "writer": self.name,
                 "claims_used": [c["claim_id"] for c in supported],
                 "revision": run["revision"], "snapshot_id": run["snapshot"]["snapshot_id"],
                 "snapshot_digest": run["snapshot"]["digest"]}
        draft["digest"] = digest({k: draft[k] for k in ("clinician", "patient", "claims_used", "revision",
                                                       "snapshot_digest")})
        return draft

    # -- clinician ---------------------------------------------------------------------------------
    def _clinician(self, run: dict, case: dict, supported: list[dict], review: dict,
                   findings: dict[str, dict]) -> dict:
        sections = []
        cards_by_claim: dict[str, int] = {}
        for card in review.get("evidence_cards", []):
            cards_by_claim[card["claim_id"]] = cards_by_claim.get(card["claim_id"], 0) + 1
        for route in run["routes"]:
            f = findings.get(route) or {}
            route_claims = [c for c in supported if c["route"] == route]
            items = [{"claim_id": c["claim_id"], "text": c["text"], "label": c["label"],
                      "label_name": LABEL_NAMES.get(c["label"], c["label"]), "kind": c["kind"],
                      "critical": c.get("critical", False), "sources": c["sources"],
                      "evidence_cards": cards_by_claim.get(c["claim_id"], 0),
                      "clinician_note": (c.get("clinician") or {}).get("note"),
                      "edited_by_clinician": bool((c.get("clinician") or {}).get("edited"))}
                     for c in route_claims]
            sections.append({
                "route": route, "heading": f"{route} · {ROUTES[route]['name']} ({ROUTES[route]['agent']})",
                "findings": [i for i in items if i["kind"] not in ("no_change",)],
                "within_noise": [i for i in items if i["kind"] == "no_change"],
                "limits": [l["text"] for l in f.get("limits", [])],
            })
        removed = [{"claim_id": r["claim_id"], "text": r["text"], "stance": r["stance"], "reasons": r["reasons"],
                    "origin": r.get("origin")} for r in review.get("removed", [])]
        flags = list(review.get("flags", []))
        for route in run["routes"]:
            flags += [fl for fl in (findings.get(route) or {}).get("flags", []) if fl not in flags]
        return {
            "audience": "clinician",
            "title": f"{case.get('title', case['case_ref'])} — clinician report",
            "case_ref": case["case_ref"], "purpose": run["purpose"], "as_of": run["as_of"],
            "revision": run["revision"], "snapshot_id": run["snapshot"]["snapshot_id"],
            "sections": sections, "removed_by_reviewer": removed,
            "disagreements": review.get("disagreements", []), "flags": flags,
            "issues": review.get("issues", []),
            "status": "draft — not released; requires clinician signature",
        }

    # -- patient ------------------------------------------------------------------------------------
    def _patient_applicable(self, run: dict, case: dict) -> bool:
        return bool(case.get("patient_user")) and run["purpose"] in PATIENT_PURPOSES and \
            any(r in PATIENT_ROUTES for r in run["routes"])

    def _patient(self, run: dict, case: dict, supported: list[dict]) -> dict:
        paragraphs: list[dict] = []
        used: list[str] = []
        for c in supported:
            d = c.get("details") or {}
            if c.get("audience") not in ("both", "patient"):
                continue
            if c["kind"] in ("change", "evidence") and d.get("patient_text"):
                paragraphs.append({"claim_id": c["claim_id"], "route": c["route"], "text": d["patient_text"]})
                used.append(c["claim_id"])
        # Previews that passed the independent pixel-protection review are shown together, each with its
        # visible label; the R7 limit sentence (always included) says what they cannot show.
        previews = [c for c in supported if c["kind"] == "preview" and c.get("audience") in ("both", "patient")]
        if previews:
            n = len(previews)
            region = (previews[0].get("details") or {}).get("region") or "selected"
            paragraphs.append({"claim_id": previews[0]["claim_id"], "claim_ids": [c["claim_id"] for c in previews],
                               "route": "R7", "previews": [((c.get("details") or {}).get("variant") or {}).get(
                                   "variant_id") for c in previews],
                               "text": f"Your care team prepared {n} labelled preview image{'s' if n != 1 else ''} "
                                       f"of a possible change to the {region} area."})
            used += [c["claim_id"] for c in previews]
        routes = [r for r in run["routes"] if r in PATIENT_ROUTES]
        contributing = {p["route"] for p in paragraphs}
        # Pathway limits apply where that pathway contributed; the R1, R6 and R7 sentences always apply.
        limits = [{"route": r, "text": PATIENT_LIMITS[r]} for r in routes
                  if r in PATIENT_LIMITS and (r in contributing or r in ALWAYS_LIMITS)]
        intro = ("Your care team asked our review system to prepare a summary. A clinician checks and signs it "
                 "before you see it.")
        if not paragraphs:
            body_note = "No confirmed changes are reported in this summary."
        else:
            body_note = "Confirmed findings:"
        doc = {"audience": "patient", "language": case.get("language", "en"), "intro": intro,
               "body_note": body_note, "paragraphs": paragraphs, "limits": limits, "claims_used": used,
               "status": "draft — awaiting clinician signature"}
        allowed = [p["text"] for p in paragraphs] + [l["text"] for l in limits] + [intro, body_note]
        doc["no_new_facts"] = check_no_new_facts(render_patient_text(doc), allowed)
        return doc


def render_patient_text(doc: Optional[dict]) -> str:
    if not doc:
        return ""
    lines = [doc["intro"], "", doc["body_note"]]
    lines += [f"• {p['text']}" for p in doc["paragraphs"]]
    if doc["limits"]:
        lines += ["", "Please note:"] + [f"• {l['text']}" for l in doc["limits"]]
    return "\n".join(lines)


def render_clinician_text(doc: dict) -> str:
    out = [doc["title"], f"Snapshot {doc['snapshot_id']} · as of {doc['as_of']} · revision {doc['revision']}", ""]
    for s in doc["sections"]:
        out.append(s["heading"])
        for i in s["findings"]:
            out.append(f"  [{i['label_name']}] {i['text']}")
            if i.get("clinician_note"):
                note = i["clinician_note"]
                out.append(f"  Clinician annotation by {note['by']}: {note['text']} ({note['reason']})")
        for i in s["within_noise"]:
            out.append(f"  [within noise] {i['text']}")
        for l in s["limits"]:
            out.append(f"  ! {l}")
        out.append("")
    if doc["removed_by_reviewer"]:
        out.append("Removed by the independent reviewer")
        for r in doc["removed_by_reviewer"]:
            out.append(f"  ✗ {r['text']} — {'; '.join(r['reasons'])}")
        out.append("")
    if doc["flags"]:
        out.append("Flags for the clinician")
        for f in doc["flags"]:
            out.append(f"  ⚑ {f.get('text')}")
    return "\n".join(out)


_NUM = re.compile(r"(?<![A-Za-z0-9-])[-+−]?\d+(?:\.\d+)?")


def check_no_new_facts(text: str, allowed_texts: list[str]) -> dict[str, Any]:
    """Every number and clinical concept in ``text`` must come from the allowed (verified) texts."""
    allowed_blob = " ".join(allowed_texts)
    allowed_nums = {n.replace("−", "-").lstrip("+") for n in _NUM.findall(allowed_blob)}
    nums = {n.replace("−", "-").lstrip("+") for n in _NUM.findall(text)}
    new_nums = sorted(n for n in nums if n not in allowed_nums and n.lstrip("-") not in allowed_nums)
    new_concepts = sorted(concepts_in(text) - concepts_in(allowed_blob))
    return {"ok": not new_nums and not new_concepts, "new_numbers": new_nums, "new_concepts": new_concepts}
