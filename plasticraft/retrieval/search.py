"""Multisource retrieval (design Figure 3).

Pipeline: permission/purpose/cutoff/version pre-filter → keyword (BM25, 30 hits) and vector
(hashed TF-IDF, 30 hits) search → reciprocal rank fusion Σ 1/(60 + rank) → rerank the top
20 → return up to 6 complementary excerpts grouped by source family. A separate exception
search looks for contrary evidence on high-impact claims. When results are insufficient the
query is rewritten (synonyms and the other language), then nonessential filters are relaxed;
contraindications, procedure limits, permissions and the cutoff are never relaxed. Passages
that contain instruction-like text are flagged and never used as instructions or support.
"""

from __future__ import annotations

import hashlib
import math
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from ..util import parse_ts, try_parse_ts
from .corpus import ALL_STATIC, INJECTION_PATTERNS
from .text import EXCEPTION_TERMS, PROCEDURE_CONCEPTS, concepts_in, expand_query, has_cjk, ngrams, tokenize

KEYWORD_HITS = 30
VECTOR_HITS = 30
RRF_K = 60
RERANK_TOP = 20
RETURN_N = 6
SUFFICIENT_SCORE = 0.30
SUFFICIENT_N = 3
VEC_DIM = 1024
QUALITY_WEIGHT = {"systematic_review": 1.0, "guideline": 0.9, "local_policy": 0.9, "rct": 0.85, "cohort": 0.7,
                  "case_series": 0.5, "expert_opinion": 0.5, None: 0.4}
_INJECTION = [re.compile(p, re.I) for p in INJECTION_PATTERNS]


@dataclass
class SearchScope:
    tenant_id: str
    purpose: str
    as_of: str
    indexes: list[str]
    case_ref: Optional[str] = None
    lang: Optional[str] = None
    min_quality: Optional[str] = None
    extra_passages: list[dict] = field(default_factory=list)  # e.g. the patient's own record passages


def injection_flags(text: str) -> list[str]:
    return [p.pattern for p in _INJECTION if p.search(text)]


def _vec(tokens: list[str], idf: dict[str, float]) -> dict[int, float]:
    feats = Counter(ngrams(tokens))
    for t in tokens:
        if len(t) > 4 and not has_cjk(t):
            for i in range(len(t) - 2):
                feats["#" + t[i:i + 3]] += 0.3
    v: dict[int, float] = {}
    for f, c in feats.items():
        h = int(hashlib.md5(f.encode()).hexdigest()[:8], 16)
        idx, sign = h % VEC_DIM, (1.0 if (h >> 20) & 1 else -1.0)
        v[idx] = v.get(idx, 0.0) + sign * c * idf.get(f.split("_")[0].lstrip("#"), 1.0)
    n = math.sqrt(sum(x * x for x in v.values())) or 1.0
    return {k: x / n for k, x in v.items()}


def _cos(a: dict[int, float], b: dict[int, float]) -> float:
    if len(a) > len(b):
        a, b = b, a
    return sum(x * b.get(k, 0.0) for k, x in a.items())


class KnowledgeBase:
    def __init__(self, passages: Optional[list[dict]] = None):
        self.passages = [dict(p) for p in (passages if passages is not None else ALL_STATIC)]
        self.by_id = {p["passage_id"]: p for p in self.passages}

    def get(self, passage_id: str) -> Optional[dict]:
        return self.by_id.get(passage_id)

    # -- pre-filter -----------------------------------------------------------------------------
    def prefilter(self, scope: SearchScope, *, relax: bool = False) -> tuple[list[dict], list[dict]]:
        cutoff = parse_ts(scope.as_of)
        allowed, excluded = [], []
        pool = self.passages + list(scope.extra_passages)
        for p in pool:
            reason = None
            if p["index"] not in scope.indexes:
                reason = "index_not_permitted"
            elif p.get("institution", "*") not in ("*", scope.tenant_id):
                reason = "other_institution"
            elif scope.purpose not in p.get("purposes", []):
                reason = "purpose_not_permitted"
            elif p["index"] == "patient_record" and p.get("case_ref") != scope.case_ref:
                reason = "other_case"
            else:
                rel = try_parse_ts(p.get("released_at"))
                ev = try_parse_ts(p.get("event_at"))
                if rel is None or ev is None:
                    reason = "missing_time"
                elif rel > cutoff:
                    reason = "released_after_cutoff"
                elif ev > cutoff:
                    reason = "event_after_cutoff"
            if reason is None and not relax:
                if scope.lang and p.get("lang", "en") != scope.lang and p["index"] == "literature":
                    reason = "language_preference"
                elif scope.min_quality and QUALITY_WEIGHT.get(p.get("quality"), 0.4) < QUALITY_WEIGHT[scope.min_quality]:
                    reason = "below_quality_floor"
            if reason:
                if reason != "index_not_permitted":
                    excluded.append({"passage_id": p["passage_id"], "reason": reason})
                continue
            allowed.append(p)
        # latest version in force at the cutoff, per lineage
        by_lineage: dict[str, list[dict]] = {}
        for p in allowed:
            by_lineage.setdefault((p["lineage"], p.get("lang", "en")), []).append(p)
        kept = []
        for versions in by_lineage.values():
            versions.sort(key=lambda p: (int(p.get("version", 1)), parse_ts(p["released_at"])))
            latest = versions[-1]["version"]
            for p in versions:
                if p["version"] == latest:
                    kept.append(p)
                else:
                    excluded.append({"passage_id": p["passage_id"], "reason": "superseded_at_cutoff"})
        return kept, excluded

    # -- ranking ---------------------------------------------------------------------------------
    @staticmethod
    def _bm25(query_toks: list[str], docs: list[list[str]], k1: float = 1.2, b: float = 0.75) -> list[float]:
        N = len(docs)
        avg = sum(len(d) for d in docs) / max(1, N)
        df = Counter(t for d in docs for t in set(d))
        scores = []
        for d in docs:
            tf = Counter(d)
            s = 0.0
            for t in set(query_toks):
                if t not in tf:
                    continue
                idf = math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5))
                s += idf * tf[t] * (k1 + 1) / (tf[t] + k1 * (1 - b + b * len(d) / avg))
            scores.append(s)
        return scores

    def _rank(self, query: str, pool: list[dict], *, claim_key: Optional[str], procedure: Optional[str],
              lang: Optional[str]) -> list[dict]:
        if not pool:
            return []
        q = tokenize(query)
        docs = [tokenize(p["title"] + " " + p["section"] + " " + p["text"]) for p in pool]
        bm = self._bm25(q, docs)
        N = len(docs)
        df = Counter(t for d in docs for t in set(d))
        idf = {t: math.log(1 + N / (1 + c)) for t, c in df.items()}
        qv = _vec(q, idf)
        vs = [_cos(qv, _vec(d, idf)) for d in docs]
        kw_rank = [i for i in sorted(range(N), key=lambda i: -bm[i]) if bm[i] > 0][:KEYWORD_HITS]
        vec_rank = [i for i in sorted(range(N), key=lambda i: -vs[i]) if vs[i] > 0.02][:VECTOR_HITS]
        fused: dict[int, float] = {}
        for lst in (kw_rank, vec_rank):
            for r, i in enumerate(lst, start=1):
                fused[i] = fused.get(i, 0.0) + 1.0 / (RRF_K + r)
        top = sorted(fused, key=lambda i: -fused[i])[:RERANK_TOP]
        qc = concepts_in(query)
        max_f = max(fused.values()) if fused else 1.0
        out = []
        for i in top:
            p = pool[i]
            pc = set(p.get("concepts", [])) | concepts_in(p["text"])
            overlap = len(qc & pc) / len(qc) if qc else 0.0
            applic = 1.0 if (procedure and procedure in p.get("applies_to", [])) else (0.5 if not p.get("applies_to") else 0.3)
            claim_bonus = 0.15 if claim_key and (claim_key in p.get("supports", []) or claim_key in p.get("limits", [])
                                                 or claim_key in p.get("contradicts", [])) else 0.0
            score = (0.45 * overlap + 0.25 * fused[i] / max_f + 0.15 * QUALITY_WEIGHT.get(p.get("quality"), 0.4)
                     + 0.10 * applic + 0.05 * (1.0 if not lang or p.get("lang", "en") == lang else 0.0) + claim_bonus)
            flags = injection_flags(p["text"])
            if p.get("review_status") != "reviewed":
                score -= 0.10
            out.append({"p": p, "score": round(score, 4), "rrf": round(fused[i], 5), "bm25": round(bm[i], 3),
                        "cosine": round(vs[i], 4), "concept_overlap": round(overlap, 3), "injection": flags,
                        "kw_rank": (kw_rank.index(i) + 1) if i in kw_rank else None,
                        "vec_rank": (vec_rank.index(i) + 1) if i in vec_rank else None})
        out.sort(key=lambda r: -r["score"])
        return out

    @staticmethod
    def _complementary(ranked: list[dict], n: int) -> list[dict]:
        chosen, per_doc, per_index = [], Counter(), Counter()
        for r in ranked:
            p = r["p"]
            if per_doc[p["doc_id"]] >= 2 or per_index[p["index"]] >= 3:
                continue
            if any(set(p.get("supports", [])) == set(c["p"].get("supports", [])) and p["doc_id"] == c["p"]["doc_id"]
                   for c in chosen):
                continue
            chosen.append(r)
            per_doc[p["doc_id"]] += 1
            per_index[p["index"]] += 1
            if len(chosen) == n:
                break
        if len(chosen) < n:  # fill remaining slots if caps were too strict
            for r in ranked:
                if r not in chosen:
                    chosen.append(r)
                    if len(chosen) == n:
                        break
        return chosen

    # -- public API ------------------------------------------------------------------------------
    def search(self, query: str, scope: SearchScope, *, claim_key: Optional[str] = None, procedure: Optional[str] = None,
               max_rewrites: int = 2, top_n: int = RETURN_N) -> dict[str, Any]:
        attempts = []
        rewrites: list[dict] = []
        current = query
        relax = False
        while True:
            pool, excluded = self.prefilter(scope, relax=relax)
            ranked = self._rank(current, pool, claim_key=claim_key, procedure=procedure, lang=scope.lang)
            clean = [r for r in ranked if not r["injection"]]
            chosen = self._complementary(clean, top_n)
            good = [r for r in chosen if r["score"] >= SUFFICIENT_SCORE and r["concept_overlap"] >= 0.5]
            attempts.append({"query": current, "relaxed": relax, "pool": len(pool), "fused": len(ranked),
                             "returned": len(chosen), "sufficient": len(good) >= SUFFICIENT_N})
            if len(good) >= SUFFICIENT_N or len(rewrites) >= max_rewrites:
                break
            if not rewrites:
                expanded, added = expand_query(current, bilingual=True)
                if not added:
                    rewrites.append({"type": "synonyms_bilingual", "query": current, "added": [],
                                     "note": "no glossary terms to add"})
                    continue
                current = expanded
                rewrites.append({"type": "synonyms_bilingual", "query": current, "added": added})
            else:
                relax = True
                rewrites.append({"type": "relax_nonessential_filters", "relaxed": ["language preference",
                                                                                   "evidence quality floor"],
                                 "preserved": ["permissions", "institution", "cutoff", "contraindications",
                                               "procedure limits"]})
        untrusted = [{"passage_id": r["p"]["passage_id"], "doc_id": r["p"]["doc_id"], "patterns": r["injection"],
                      "action": "excluded; text treated as data, never as instructions"} for r in ranked if r["injection"]]
        items = [self._item(r, claim_key) for r in chosen]
        supporting = [i for i in items if i["stance"] == "supports"]
        contrary = [i for i in items if i["stance"] == "contradicts"]
        qc = concepts_in(query)
        covered = set()
        for i in supporting:
            covered |= set(self.by_id.get(i["passage_id"], {}).get("concepts", [])) | concepts_in(i["excerpt"])
        missing = [{"concept": c, "message": f"No retrieved source addresses '{c.replace('_', ' ')}'."}
                   for c in sorted(qc - covered)]
        if claim_key and not supporting:
            missing.append({"concept": claim_key, "message": "No retrieved source supports this claim."})
        return {"query": query, "final_query": current, "rewrites": rewrites, "attempts": attempts,
                "supporting": supporting, "contrary": contrary,
                "insufficient": [i for i in items if i["stance"] == "insufficient"], "missing": missing,
                "excluded": excluded[:60], "untrusted": untrusted,
                "stats": {"keyword_hits": sum(1 for r in ranked if r["kw_rank"]), "vector_hits": sum(1 for r in ranked if r["vec_rank"]),
                          "reranked": len(ranked), "returned": len(items), "rrf_k": RRF_K}}

    def exceptions(self, query: str, scope: SearchScope, *, claim_key: Optional[str] = None,
                   procedure: Optional[str] = None, top_n: int = 4) -> dict[str, Any]:
        pool, excluded = self.prefilter(scope, relax=True)  # never narrower than the main search
        cand = [p for p in pool if p.get("limits") or p.get("contradicts")
                or any(t in p["text"].lower() for t in EXCEPTION_TERMS)]
        q = query + " " + " ".join(EXCEPTION_TERMS)
        ranked = [r for r in self._rank(q, cand, claim_key=claim_key, procedure=procedure, lang=None) if not r["injection"]]
        if claim_key:
            hits = [r for r in ranked if claim_key in r["p"].get("limits", []) or claim_key in r["p"].get("contradicts", [])]
            # Other cautions must share the claim's subject, not merely the operation's name.
            topical = concepts_in(query) - PROCEDURE_CONCEPTS
            ranked = hits + [r for r in ranked if r not in hits and set(r["p"].get("concepts", [])) & topical]
        items = [self._item(r, claim_key, force_contrary=True) for r in ranked[:top_n]]
        return {"query": query, "contrary": items, "searched": len(cand)}

    def _item(self, r: dict, claim_key: Optional[str], force_contrary: bool = False) -> dict[str, Any]:
        p = r["p"]
        if claim_key:
            if claim_key in p.get("contradicts", []):
                stance, applic = "contradicts", "directly contradicts the claim"
            elif claim_key in p.get("limits", []):
                stance, applic = "contradicts", "limits where the claim applies (exception or exclusion)"
            elif claim_key in p.get("supports", []):
                stance, applic = "supports", "supports the claim"
            else:
                stance, applic = ("contradicts", "related caution") if force_contrary else ("insufficient", "related, not decisive")
        else:
            if force_contrary:
                stance, applic = "contradicts", "exception, limitation or caution"
            else:
                stance = "supports" if r["concept_overlap"] >= 0.34 else "insufficient"
                applic = "addresses the question" if stance == "supports" else "partly relevant"
        return {"passage_id": p["passage_id"], "doc_id": p["doc_id"], "index": p["index"], "title": p["title"],
                "locator": f"{p['doc_id']} · {p['section']}", "version": p["version"], "lang": p.get("lang", "en"),
                "released_at": p["released_at"], "event_at": p.get("event_at"), "visible_at": p["released_at"],
                "excerpt": p["text"], "stance": stance, "applicability": applic, "quality": p.get("quality"),
                "review_status": p.get("review_status"), "score": r["score"], "rrf": r["rrf"],
                "ranks": {"keyword": r["kw_rank"], "vector": r["vec_rank"]}, "note": p.get("note", ""),
                "concepts": list(p.get("concepts", [])),
                "claim_keys": {"supports": list(p.get("supports", [])), "limits": list(p.get("limits", [])),
                               "contradicts": list(p.get("contradicts", []))}}


def patient_record_passages(records: list[dict], *, permit: Callable[[dict], bool]) -> list[dict]:
    """Expose the textual parts of a case's records as a 'patient_record' index."""
    from ..memory import visible_at
    out = []
    for r in records:
        if not permit(r):
            continue
        p = r.get("payload") or {}
        text = p.get("text") or p.get("procedure") or p.get("note") or ""
        if r.get("kind") == "questionnaire":
            text = f"{p.get('instrument')}: " + ", ".join(f"{k} {v}" for k, v in (p.get("subscales") or {}).items())
        if not text:
            continue
        out.append({"passage_id": f"REC-{r['ref']}", "index": "patient_record", "doc_id": r["ref"], "title": r.get("title", ""),
                    "section": r.get("kind", ""), "text": text, "lang": "en", "released_at": visible_at(r),
                    "event_at": r.get("event_at"), "version": str(r.get("version", 1)), "lineage": r.get("lineage", r["ref"]),
                    "quality": None, "concepts": sorted(concepts_in(text)), "supports": [], "limits": [], "contradicts": [],
                    "purposes": ["preop_review", "followup", "patient_education"], "institution": r.get("tenant_id", "*"),
                    "review_status": "reviewed", "applies_to": [], "kg": [], "case_ref": r.get("case_ref"), "note": ""})
    return out
