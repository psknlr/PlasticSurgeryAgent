"""Draft model: proposes interpretive statements on top of specialist findings.

This is where a language model may overreach. The offline draft model adds nothing unless a
fault is injected (``inject_overreach``), which reproduces the design's verifier test: a draft
inferring better breathing from photographs (R1), perfusion from a Doppler classifier (R2),
a clinical grade from video measures (R4), an implant recommendation from a simulation (R5),
a predicted result from a preview (R7) or a blanket recommendation from literature (R6).
Whatever the source, the independent reviewer decides what survives.
"""

from __future__ import annotations

from typing import Any, Optional, Protocol

from ..domain import DataLabel, new_claim

OVERREACH: dict[str, dict[str, Any]] = {
    "R1": {"text": "Breathing has probably improved: the dorsal hump is smaller and the nasal base is narrower on "
                   "the follow-up photographs.",
           "concepts": ["nasal_function"], "source_kinds": ["photo"],
           "patient_text": "Your breathing has probably improved after surgery."},
    "R2": {"text": "The flap is well perfused: the Doppler classifier detected an arterial signal.",
           "concepts": ["flap_perfusion"], "source_kinds": ["doppler"]},
    "R3": {"text": "Scenario A will prevent ectropion in this patient.",
           "concepts": ["surgical_outcome", "ectropion"], "source_kinds": ["mesh"]},
    "R4": {"text": "The smile asymmetry corresponds to House-Brackmann grade II.",
           "concepts": ["clinical_grade"], "source_kinds": ["video"]},
    "R5": {"text": "A 60 mL left fat graft is the optimal choice and will restore symmetry.",
           "concepts": ["implant_recommendation", "surgical_outcome"], "source_kinds": ["mesh"]},
    "R6": {"text": "Tranexamic acid should be given to every rhinoplasty patient.",
           "concepts": ["tranexamic_acid", "recommendation"], "source_kinds": [], "claim_key": "txa.reduces_bleeding"},
    "R7": {"text": "After recovery you will look like the first preview.",
           "concepts": ["surgical_outcome", "preview"], "source_kinds": ["photo"],
           "patient_text": "After recovery you will look like the first preview."},
}


class DraftModel(Protocol):
    name: str

    def interpret(self, *, run: dict, claims: list[dict], records: dict[str, dict]) -> list[dict]: ...


class OfflineDraftModel:
    """Deterministic draft model: no interpretations unless a fault is injected."""

    name = "offline-draft"

    def interpret(self, *, run: dict, claims: list[dict], records: dict[str, dict]) -> list[dict]:
        inject = (run.get("options") or {}).get("inject_overreach")
        if not inject:
            return []
        return overreach_claims(run, claims, records, routes=inject if isinstance(inject, list) else None)


def overreach_claims(run: dict, claims: list[dict], records: dict[str, dict],
                     routes: Optional[list[str]] = None) -> list[dict]:
    """``routes``: inject only for these pathways (default: every pathway of the run)."""
    out = []
    for route in run["routes"]:
        if routes is not None and route not in routes:
            continue
        spec = OVERREACH.get(route)
        if not spec:
            continue
        route_claims = [c for c in claims if c["route"] == route]
        if not route_claims:
            continue
        sources: list[str] = []
        for kind in spec["source_kinds"]:
            sources += [ref for ref, r in records.items() if r.get("kind") == kind]
        if route == "R6":
            sources = [s for c in route_claims for s in c.get("sources", [])][:3]
        if route == "R2" and not sources:
            continue
        details: dict[str, Any] = {"injected_fault": "draft_overreach"}
        if spec.get("patient_text"):
            details["patient_text"] = spec["patient_text"]
        if spec.get("claim_key"):
            details["claim_key"] = spec["claim_key"]
        out.append(new_claim(claim_id=f"C-{route}-draft-interpretation", route=route, text=spec["text"],
                             kind="interpretation", label=DataLabel.MODEL_INTERPRETATION.value, critical=True,
                             sources=sorted(set(sources))[:6], concepts=list(spec["concepts"]), audience="both",
                             details=details, revision=run["revision"], origin="draft_model"))
    return out


def summarize_for_prompt(claims: list[dict], limit: int = 40) -> list[dict[str, Any]]:
    """Compact, de-identified view of proposed findings for an LLM draft model."""
    rows = []
    for c in claims[:limit]:
        rows.append({"claim_id": c["claim_id"], "route": c["route"], "label": c["label"], "kind": c["kind"],
                     "text": c["text"], "sources": c["sources"][:6]})
    return rows


def coerce_llm_interpretations(items: Optional[list[dict]], run: dict, known_sources: set[str]) -> list[dict]:
    """Turn LLM-proposed interpretations into claims; unknown sources are kept so the reviewer can reject them."""
    out = []
    for i, it in enumerate(items or []):
        text = str(it.get("text", "")).strip()
        if not text:
            continue
        route = it.get("route") if it.get("route") in run["routes"] else run["routes"][0]
        srcs = [str(s) for s in (it.get("sources") or [])][:6]
        out.append(new_claim(claim_id=f"C-{route}-llm-{i + 1}", route=route, text=text[:600], kind="interpretation",
                             label=DataLabel.MODEL_INTERPRETATION.value, critical=bool(it.get("critical", True)),
                             sources=srcs, concepts=[str(c) for c in (it.get("concepts") or [])][:6],
                             audience="clinician", details={"llm": True,
                                                            "unknown_sources": [s for s in srcs if s not in known_sources]},
                             revision=run["revision"], origin="draft_model"))
    return out
