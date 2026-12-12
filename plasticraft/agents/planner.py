"""Planners propose the next action; the policy service decides.

Each decision is one round. A planner sees a compact, de-identified view of the case state
(pending routes, open gaps, budget) and proposes one of: delegate (≤ 3 branches), ask (one or
two questions tied to known gaps), verify_and_submit, narrow or stop. Invalid proposals are
rejected by :meth:`PolicyService.validate_proposal` and replaced by the rule planner's
proposal, and the repair is recorded.
"""

from __future__ import annotations

from typing import Any, Protocol

from ..domain import ROUTES

ACTIONS = ["delegate", "ask", "verify_and_submit", "narrow", "stop"]

PROPOSAL_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ACTIONS},
        "branches": {"type": "array", "items": {
            "type": "object", "properties": {"route": {"type": "string"}, "objective": {"type": "string"}},
            "required": ["route", "objective"], "additionalProperties": False}},
        "questions": {"type": "array", "items": {
            "type": "object", "properties": {"gap_id": {"type": "string"}, "text": {"type": "string"}},
            "required": ["gap_id", "text"], "additionalProperties": False}},
        "rationale": {"type": "string"},
    },
    "required": ["action", "branches", "questions", "rationale"],
    "additionalProperties": False,
}


class Planner(Protocol):
    name: str

    def propose(self, view: dict[str, Any]) -> dict[str, Any]: ...


class RulePlanner:
    """Deterministic planner used offline and as the fallback for model proposals."""

    name = "rules"

    def propose(self, view: dict[str, Any]) -> dict[str, Any]:
        runnable = view.get("runnable", [])
        gaps = view.get("open_gaps", [])
        if runnable:
            branches = [{"route": r, "objective": objective(r, view)} for r in runnable[:view.get("max_branches", 3)]]
            return {"action": "delegate", "branches": branches, "questions": [],
                    "rationale": "Routes have pending work whose inputs are available."}
        retakes = [g for g in gaps if g["type"] == "retake" and not g["asked"]]
        if retakes:
            return {"action": "ask", "branches": [], "questions": [{"gap_id": g["gap_id"], "text": g["text"]}
                                                                   for g in retakes[:2]],
                    "rationale": "An image needed for the current assessment is unusable."}
        unasked = [g for g in gaps if not g["asked"] and g["type"] != "retake"]
        if unasked:
            unasked.sort(key=lambda g: (not g.get("blocking"), g["gap_id"]))
            first = unasked[0]["type"]
            rationale = {
                "region_confirm": "A clinician must confirm the region before any preview is generated.",
                "trainee_attempt": "The trainee's attempt is needed before the next stage is released.",
            }.get(first, "A short answer would unblock or correct affected measurements.")
            return {"action": "ask", "branches": [], "questions": [{"gap_id": g["gap_id"], "text": g["text"]}
                                                                   for g in unasked[:2]],
                    "rationale": rationale}
        if view.get("ready_to_submit"):
            return {"action": "verify_and_submit", "branches": [], "questions": [],
                    "rationale": "All branches finished; verify and submit for clinician review."}
        return {"action": "narrow", "branches": [], "questions": [],
                "rationale": "No useful action remains; narrow the conclusion to what is supported."}


def objective(route: str, view: dict[str, Any]) -> str:
    r = ROUTES[route]
    return (f"{r['agent']}: {r['review']}. Return result references, error estimates and limits; stop if a "
            f"dependency is missing. Do not: {r['prevent'].lower()}.")
