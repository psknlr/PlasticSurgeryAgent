"""Knowledge graph built from reviewed source passages.

Edges carry their source passage, conditions and review status, using the design's
relation types: assesses, applies_to, excludes, supports, conflicts_with, supersedes. The
independent reviewer uses ``assessors`` and ``conflicts`` to decide whether a claim about a
concept (e.g. nasal function) is supported by the kind of evidence it cites (e.g. a photo).
"""

from __future__ import annotations

from typing import Any, Optional

from .corpus import ALL_STATIC

RELATIONS = ("assesses", "applies_to", "excludes", "supports", "conflicts_with", "supersedes")

# Evidence-type vocabulary the reviewer maps tool outputs and records onto.
EVIDENCE_TYPES = {
    "photo": "photograph", "rhino.measure": "photograph", "rhino.align": "photograph",
    "questionnaire:SCHNOS": "schnos_o", "doppler": "doppler_sound_classification",
    "observation:flap_check": "clinical_examination", "wound.measure": "percent_area_reduction",
    "wound.compare": "percent_area_reduction",
}


class KnowledgeGraph:
    def __init__(self, passages: Optional[list[dict]] = None):
        self.edges: list[dict[str, Any]] = []
        for p in passages if passages is not None else ALL_STATIC:
            for (src, rel, dst, cond) in p.get("kg", []):
                if rel not in RELATIONS:
                    raise ValueError(f"unknown relation {rel}")
                self.edges.append({"source": src, "relation": rel, "target": dst, "conditions": cond,
                                   "passage_id": p["passage_id"], "doc_id": p["doc_id"],
                                   "review_status": p.get("review_status", "reviewed")})
            if p.get("supersedes"):
                self.edges.append({"source": p["passage_id"], "relation": "supersedes", "target": p["supersedes"],
                                   "conditions": "", "passage_id": p["passage_id"], "doc_id": p["doc_id"],
                                   "review_status": p.get("review_status", "reviewed")})

    def query(self, concept: str, relations: Optional[list[str]] = None, depth: int = 1) -> dict[str, Any]:
        seen = {concept}
        frontier = {concept}
        found: list[dict] = []
        for _ in range(max(1, depth)):
            nxt = set()
            for e in self.edges:
                if relations and e["relation"] not in relations:
                    continue
                if e["source"] in frontier or e["target"] in frontier:
                    if e not in found:
                        found.append(e)
                    for n in (e["source"], e["target"]):
                        if n not in seen:
                            seen.add(n)
                            nxt.add(n)
            frontier = nxt
        return {"concept": concept, "edges": found, "nodes": sorted(seen)}

    def assessors(self, concept: str) -> set[str]:
        return {e["source"] for e in self.edges if e["relation"] == "assesses" and e["target"] == concept
                and e["review_status"] == "reviewed"}

    def conflicts(self, evidence_type: str, concept: str) -> Optional[dict]:
        for e in self.edges:
            if e["relation"] == "conflicts_with" and e["source"] == evidence_type and e["target"] == concept:
                return e
        return None

    def to_graph(self) -> dict[str, Any]:
        nodes = sorted({e["source"] for e in self.edges} | {e["target"] for e in self.edges})
        return {"nodes": [{"id": n} for n in nodes], "edges": self.edges}
