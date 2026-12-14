"""R6 knowledge tools: evidence search, exception search, knowledge-graph lookup, staged tutoring.

R6 receives an abstract, de-identified question and no patient assets (minimum necessary
data). Retrieved text is data: passages with instruction-like content are flagged and
excluded. The tutor releases only the stage requested, records gaps, cites the passage it
used and allows one retry before showing the key points.
"""

from __future__ import annotations

from typing import Any, Optional

from ..retrieval import KnowledgeBase, KnowledgeGraph, SearchScope
from ..retrieval.corpus import TEACHING_STAGES
from ..schema import obj
from .context import ToolContext, make_test_context
from .registry import ToolInputError, ToolSpec

STR = {"type": "string"}
INDEXES = ["literature", "policy", "approved_cases", "teaching"]
R6_PURPOSES = ["preop_review", "followup", "teaching", "research", "patient_education"]
DEFAULT_INDEXES = {"teaching": ["teaching", "literature", "approved_cases"],
                   "patient_education": ["literature", "policy"]}


def _scope(ctx: ToolContext, inputs: dict) -> SearchScope:
    idx = inputs.get("indexes") or DEFAULT_INDEXES.get(ctx.purpose, ["literature", "policy", "approved_cases"])
    return SearchScope(tenant_id=ctx.tenant_id, purpose=ctx.purpose, as_of=ctx.as_of, indexes=idx,
                       case_ref=ctx.case.get("case_ref"), lang=inputs.get("lang"),
                       min_quality=inputs.get("min_quality"))


def make_specs(kb: KnowledgeBase, kg: KnowledgeGraph) -> list[ToolSpec]:
    def evidence_search(ctx: ToolContext, inputs: dict) -> dict:
        res = kb.search(inputs["query"], _scope(ctx, inputs), claim_key=inputs.get("claim_key"),
                        procedure=inputs.get("procedure"), max_rewrites=int(inputs.get("max_rewrites", 2)),
                        top_n=int(inputs.get("top_n", 6)))
        return res

    def evidence_exceptions(ctx: ToolContext, inputs: dict) -> dict:
        return kb.exceptions(inputs["query"], _scope(ctx, {**inputs, "lang": None}), claim_key=inputs.get("claim_key"),
                             procedure=inputs.get("procedure"))

    def kg_query(ctx: ToolContext, inputs: dict) -> dict:
        res = kg.query(inputs["concept"], inputs.get("relations"), int(inputs.get("depth", 1)))
        res["assessed_by"] = sorted(kg.assessors(inputs["concept"]))
        return res

    def tutor_stage(ctx: ToolContext, inputs: dict) -> dict:
        case = inputs["case_ref"]
        stages = TEACHING_STAGES.get(case)
        if not stages:
            raise ToolInputError("not_teaching_case", f"{case} is not an approved teaching case")
        st = int(inputs["stage"])
        done = set(int(s) for s in inputs.get("completed_stages", []))
        gaps = []
        if st not in stages:
            raise ToolInputError("unknown_stage", f"stage {st} does not exist")
        if st > 1 and (st - 1) not in done:
            gaps.append({"type": "stage_order", "message": f"Stage {st - 1} must be completed before stage {st}."})
            return {"case_ref": case, "stage": st, "released": False, "material": None, "citations": [],
                    "task": None, "feedback": None, "retry_allowed": False, "gaps": gaps}
        spec = stages[st]
        p = kb.by_id.get(spec["passage"])
        if not p:
            raise ToolInputError("material_missing", "approved teaching material unavailable")
        out: dict[str, Any] = {"case_ref": case, "stage": st, "released": True, "material": p["text"],
                               "section": p["section"], "citations": [{"passage_id": p["passage_id"],
                                                                       "locator": f"{p['doc_id']} · {p['section']}"}],
                               "task": spec["task"], "feedback": None, "retry_allowed": False, "gaps": gaps}
        attempt: Optional[str] = inputs.get("attempt")
        if attempt:
            text = attempt.lower()
            hit = {k: any(w in text for w in words) for k, words in spec["key_points"].items()}
            missed = [k for k, ok in hit.items() if not ok]
            n = int(inputs.get("attempt_no", 1))
            out["feedback"] = {"covered": [k for k, ok in hit.items() if ok], "missed": missed,
                               "complete": not missed, "attempt_no": n}
            if missed and n < 2:
                out["retry_allowed"] = True
                out["feedback"]["hint"] = "Reconsider: " + "; ".join(missed) + ". Re-read the cited material."
            elif missed:
                out["feedback"]["key_points"] = list(spec["key_points"])
                out["gaps"].append({"type": "learning_gap", "missed": missed,
                                    "message": "Recorded for the supervisor's feedback."})
        return out

    def _search_self_test() -> None:
        ctx = make_test_context([], case={"case_ref": "SYN-08", "tenant_id": "SYN-LAB"}, purpose="research")
        res = evidence_search(ctx, {"query": "tranexamic acid bleeding rhinoplasty", "claim_key": "txa.reduces_bleeding"})
        assert any(i["passage_id"] == "LIT-001-R" for i in res["supporting"]), res["supporting"]
        assert not any(e["passage_id"] == "POL-OTHER-001" for e in res["supporting"] + res["contrary"])
        exc = evidence_exceptions(ctx, {"query": "tranexamic acid rhinoplasty", "claim_key": "txa.reduces_bleeding"})
        assert any(i["passage_id"] in ("LIT-001-S", "POL-TXA-008") for i in exc["contrary"]), exc

    def _exceptions_self_test() -> None:
        ctx = make_test_context([], case={"case_ref": "SYN-08", "tenant_id": "SYN-LAB"}, purpose="research")
        exc = evidence_exceptions(ctx, {"query": "tranexamic acid rhinoplasty", "claim_key": "txa.reduces_bleeding"})
        ids = {i["passage_id"] for i in exc["contrary"]}
        assert {"LIT-001-S", "POL-TXA-008"} <= ids, ids
        # Sharing only the procedure does not make a passage a caution about the drug.
        assert not any(i.startswith("APP-") for i in ids), ids

    def _kg_self_test() -> None:
        ctx = make_test_context([], case={"case_ref": "SYN-08", "tenant_id": "SYN-LAB"}, purpose="research")
        res = kg_query(ctx, {"concept": "nasal_function"})
        assert {"schnos_o", "rhinomanometry"} <= set(res["assessed_by"]), res["assessed_by"]
        assert all(e.get("passage_id") for e in res["edges"]), "every relation cites its source passage"
        assert any(e["source"] == "photograph" and e["relation"] == "conflicts_with" for e in res["edges"]), res["edges"]

    def _tutor_self_test() -> None:
        ctx = make_test_context([], case={"case_ref": "SYN-09", "tenant_id": "SYN-LAB"}, purpose="teaching")
        r = tutor_stage(ctx, {"case_ref": "SYN-09", "stage": 2, "completed_stages": []})
        assert r["released"] is False and r["gaps"]
        r = tutor_stage(ctx, {"case_ref": "SYN-09", "stage": 2, "completed_stages": [1], "attempt": "the scar",
                              "attempt_no": 1})
        assert r["retry_allowed"] and r["feedback"]["missed"]

    q = {"type": "string", "minLength": 3, "maxLength": 600}
    idx = {"type": "array", "items": {"enum": INDEXES}, "minItems": 1, "uniqueItems": True}
    item = {"type": "array"}
    return [
        ToolSpec(name="evidence.search", version="2.0.0", routes=["R6"],
                 description="Pre-filtered hybrid retrieval (BM25 + vectors, RRF k=60, rerank top 20, 6 complementary "
                             "excerpts) with rewrite fallback; supporting, contrary and missing evidence.",
                 func=evidence_search,
                 input_schema=obj({"query": q, "indexes": idx, "claim_key": STR, "procedure": STR, "lang": {"enum": ["en", "zh"]},
                                   "max_rewrites": {"type": "integer", "minimum": 0, "maximum": 2},
                                   "top_n": {"type": "integer", "minimum": 1, "maximum": 6},
                                   "min_quality": {"enum": ["systematic_review", "guideline", "cohort"]}}, ["query"]),
                 output_schema=obj({"query": STR, "final_query": STR, "rewrites": item, "attempts": item, "supporting": item,
                                    "contrary": item, "insufficient": item, "missing": item, "excluded": item,
                                    "untrusted": item, "stats": {"type": "object"}},
                                   ["supporting", "contrary", "missing", "rewrites", "untrusted"]),
                 permitted_uses=R6_PURPOSES, artifact_kinds=[], output_label="literature", self_test=_search_self_test,
                 stop_conditions=["insufficient after two rewrites -> report missing evidence"]),
        ToolSpec(name="evidence.exceptions", version="2.0.2", routes=["R6"],
                 description="Separate search for exceptions, contraindications and contrary findings on high-impact "
                             "claims.",
                 func=evidence_exceptions,
                 input_schema=obj({"query": q, "indexes": idx, "claim_key": STR, "procedure": STR}, ["query"]),
                 output_schema=obj({"query": STR, "contrary": item, "searched": {"type": "integer"}}, ["contrary"]),
                 permitted_uses=R6_PURPOSES, artifact_kinds=[], output_label="literature", self_test=_exceptions_self_test),
        ToolSpec(name="kg.query", version="1.0.1", routes=["R6"],
                 description="Knowledge-graph neighbourhood of a concept with relation, conditions and source passage.",
                 func=kg_query,
                 input_schema=obj({"concept": {"type": "string", "pattern": "^[a-z0-9_]{2,60}$"},
                                   "relations": {"type": "array", "items": {"enum": list(("assesses", "applies_to", "excludes",
                                                                                          "supports", "conflicts_with",
                                                                                          "supersedes"))}},
                                   "depth": {"type": "integer", "minimum": 1, "maximum": 2}}, ["concept"]),
                 output_schema=obj({"concept": STR, "edges": item, "nodes": item, "assessed_by": item}, ["edges", "nodes"]),
                 permitted_uses=R6_PURPOSES, artifact_kinds=[], output_label="literature", self_test=_kg_self_test),
        ToolSpec(name="tutor.stage", version="1.1.1", routes=["R6"],
                 description="Staged teaching: release only the requested stage, cite it, give feedback with one retry, "
                             "record gaps.",
                 func=tutor_stage,
                 input_schema=obj({"case_ref": {"type": "string", "pattern": "^SYN-[0-9]{2}$"},
                                   "stage": {"type": "integer", "minimum": 1, "maximum": 5},
                                   "completed_stages": {"type": "array", "items": {"type": "integer"}},
                                   "attempt": {"type": "string", "maxLength": 2000},
                                   "attempt_no": {"type": "integer", "minimum": 1, "maximum": 2}}, ["case_ref", "stage"]),
                 output_schema=obj({"case_ref": STR, "stage": {"type": "integer"}, "released": {"type": "boolean"},
                                    "material": {"type": ["string", "null"]}, "section": STR, "citations": item,
                                    "task": {"type": ["string", "null"]}, "feedback": {"type": ["object", "null"]},
                                    "retry_allowed": {"type": "boolean"}, "gaps": item}, ["released", "gaps"]),
                 permitted_uses=["teaching"], artifact_kinds=[], output_label="literature", self_test=_tutor_self_test),
    ]


def specs(knowledge: Any = None) -> list[ToolSpec]:
    kb, kg = (knowledge or (KnowledgeBase(), KnowledgeGraph()))
    tools = make_specs(kb, kg)
    if knowledge and not kb.passages:
        # Run software self-tests against isolated fixtures, never seed them into the active index.
        tests = {s.name: s.self_test for s in make_specs(KnowledgeBase(), KnowledgeGraph())}
        for spec in tools:
            spec.self_test = tests[spec.name]
    return tools
