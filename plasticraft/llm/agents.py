"""Model-backed planner and draft model.

Both wrap a :class:`~plasticraft.llm.base.JSONProvider`. The planner sees only the de-identified
planning view; the draft model sees coded claim summaries. Their outputs carry no authority: the
policy service validates every proposal (invalid ones are replaced by the rule planner and the
repair is counted), and the independent reviewer checks every interpretation.
"""

from __future__ import annotations

import json
import os
from typing import Any, Optional

from ..agents.drafting import coerce_llm_interpretations, summarize_for_prompt
from ..agents.planner import PROPOSAL_SCHEMA, RulePlanner
from ..schema import is_valid
from .base import JSONProvider, LLMError, LLMUnavailable, LLMFormatError

PLANNER_SYSTEM = """You are the planning component of PlastiCraft, a clinical workflow for plastic and \
reconstructive surgery. For one case you propose the single next action; a server-side policy service \
validates it and may reject it, so propose only what the facts allow.

Actions:
- delegate: start work on routes listed in "runnable" (at most "max_branches", one branch per route). \
Give each branch a one-sentence objective.
- ask: ask one or two questions. Each must address an open gap whose "asked" is false; reuse the gap's text. \
Ask retake requests before other questions.
- verify_and_submit: only when "ready_to_submit" is true.
- narrow: when nothing useful remains, conclude with what is supported.
- stop: hand the case to a clinician.

Prefer delegating runnable routes over asking. Never invent routes, gaps or findings. Each decision costs one \
round of the budget shown. Leave unused arrays empty and keep the rationale to one sentence."""

DRAFT_SYSTEM = """You help draft a clinician-facing review for plastic and reconstructive surgery. You receive \
verified findings with their identifiers and sources. Write at most three short interpretive statements that \
connect findings a clinician would want linked. Cite only the sources listed on the findings you use. Do not \
recommend treatment, grade function or predict outcomes. An independent reviewer checks every statement \
against the frozen inputs before anything is shown."""

DRAFT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "interpretations": {"type": "array", "items": {
            "type": "object",
            "properties": {"route": {"type": "string"}, "text": {"type": "string"},
                           "sources": {"type": "array", "items": {"type": "string"}},
                           "concepts": {"type": "array", "items": {"type": "string"}},
                           "critical": {"type": "boolean"}},
            "required": ["route", "text", "sources", "concepts", "critical"], "additionalProperties": False}},
    },
    "required": ["interpretations"],
    "additionalProperties": False,
}

PLANNER_VIEW_KEYS = ("state", "purpose", "routes", "runnable", "open_gaps", "waiting", "ready_to_submit",
                     "budget", "max_branches", "branches")


class LLMPlanner:
    def __init__(self, provider: JSONProvider, effort: str = "medium"):
        self.provider = provider
        self.effort = effort
        self.name = f"llm:{provider.name}"
        self.last_error: Optional[str] = None

    def propose(self, view: dict[str, Any]) -> dict[str, Any]:
        facts = {k: view.get(k) for k in PLANNER_VIEW_KEYS}
        facts["open_gaps"] = [{k: g.get(k) for k in ("gap_id", "type", "text", "route", "blocking", "asked")}
                              for g in view.get("open_gaps", [])]
        gaps = {}
        if self.provider.external:
            for i, gap in enumerate(facts["open_gaps"]):
                alias = f"G{i}"
                gaps[alias] = (gap["gap_id"], gap["text"])
                gap.update(gap_id=alias, text=gap["type"])
            facts["budget"] = {k: facts["budget"].get(k) for k in ("used", "limits")}
        try:
            out = self.provider.complete_json(system=PLANNER_SYSTEM, user=json.dumps(facts, ensure_ascii=False),
                                              schema=PROPOSAL_SCHEMA, effort=self.effort, max_tokens=8000)
        except LLMError as exc:
            self.last_error = f"{type(exc).__name__}: {exc}"
            raise
        if not is_valid(out, PROPOSAL_SCHEMA):
            raise LLMFormatError("planner output violates the proposal schema")
        for q in out["questions"]:
            if q["gap_id"] in gaps:
                q["gap_id"], q["text"] = gaps[q["gap_id"]]
        out.setdefault("branches", [])
        out.setdefault("questions", [])
        out.setdefault("rationale", "")
        return out


class LLMDraftModel:
    def __init__(self, provider: JSONProvider, effort: str = "medium"):
        self.provider = provider
        self.effort = effort
        self.name = f"llm-draft:{provider.name}"

    def interpret(self, *, run: dict, claims: list[dict], records: dict[str, dict]) -> list[dict]:
        if not claims:
            return []
        known = {s for c in claims for s in c.get("sources", [])}
        payload = {"purpose": run["purpose"], "routes": run["routes"], "findings": summarize_for_prompt(claims)}
        aliases = {}
        if self.provider.external:
            aliases = {f"S{i}": ref for i, ref in enumerate(sorted(known))}
            keys = {ref: alias for alias, ref in aliases.items()}
            payload["findings"] = [
                {"claim_id": f"C{i}", "route": c["route"], "kind": c["kind"], "label": c["label"],
                 "value": c["value"] if type(c.get("value")) in (float, int) else None,
                 "sources": [keys[s] for s in c["sources"][:6]]} for i, c in enumerate(claims[:40])]
        out = self.provider.complete_json(system=DRAFT_SYSTEM, user=json.dumps(payload, ensure_ascii=False),
                                          schema=DRAFT_SCHEMA, effort=self.effort, max_tokens=8000)
        if not is_valid(out, DRAFT_SCHEMA) or len(out["interpretations"]) > 3:
            raise LLMFormatError("invalid interpretations")
        for item in out["interpretations"]:
            if self.provider.external:
                item["sources"] = [aliases.get(s, "unresolved") for s in item["sources"]]
            if item["route"] not in run["routes"] or not item["sources"] or not set(item["sources"]) <= known:
                raise LLMFormatError("interpretation outside the current evidence")
        return coerce_llm_interpretations(out["interpretations"], run, known)


class ScriptedProvider:
    """Deterministic provider for tests and demonstrations: returns queued outputs in order."""

    external = False

    def __init__(self, outputs: list[Any], name: str = "scripted"):
        self.outputs = list(outputs)
        self.name = name
        self.calls: list[dict[str, Any]] = []

    def complete_json(self, *, system: str, user: str, schema: dict[str, Any], effort: str = "medium",
                      max_tokens: int = 8000) -> dict[str, Any]:
        self.calls.append({"system": system[:60], "user": json.loads(user), "effort": effort})
        if not self.outputs:
            raise LLMUnavailable("script exhausted")
        nxt = self.outputs.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def make_provider(kind: str) -> JSONProvider:
    if kind == "claude":
        from .claude import ClaudeProvider
        return ClaudeProvider()
    if kind == "local":
        from .local import LocalChatProvider
        return LocalChatProvider()
    raise LLMUnavailable(f"unknown provider '{kind}'")


def make_planner(kind: Optional[str] = None) -> tuple[Any, str]:
    """Planner by name (rules | claude | local). Falls back to the rules with a recorded reason."""
    kind = (kind or os.environ.get("PLASTICRAFT_PLANNER") or "rules").lower()
    if kind == "rules":
        return RulePlanner(), "rule planner (offline, deterministic)"
    try:
        return LLMPlanner(make_provider(kind)), f"{kind} planner; proposals validated by policy"
    except LLMError as exc:
        return RulePlanner(), f"{kind} planner unavailable ({exc}); using the rule planner"


def make_draft_model(kind: Optional[str] = None) -> tuple[Any, str]:
    from ..agents.drafting import OfflineDraftModel
    kind = (kind or os.environ.get("PLASTICRAFT_DRAFT_MODEL") or "offline").lower()
    if kind == "offline":
        return OfflineDraftModel(), "offline draft model"
    try:
        return LLMDraftModel(make_provider(kind)), f"{kind} draft model; every statement independently reviewed"
    except LLMError as exc:
        return OfflineDraftModel(), f"{kind} draft model unavailable ({exc}); using the offline draft model"
