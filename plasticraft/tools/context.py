"""Execution context handed to tools by the gateway.

A tool sees only the records of the frozen snapshot that its task was granted, plus the
clinician confirmations recorded as run events (orientation answers, landmark edits,
confirmed preview regions). Randomness used to emulate detectors is seeded from the run,
the record digest and the tool version, so a replay produces the same numbers.
"""

from __future__ import annotations

import random
from typing import Any, Callable, Iterable, Optional

from ..util import digest, sha256_hex
from .registry import ToolInputError


class ToolContext:
    def __init__(self, *, run_id: str, revision: int, as_of: str, case: dict, records: dict[str, dict],
                 snapshot_digest: str = "", events: Optional[list[dict]] = None,
                 put_artifact: Optional[Callable[[str, Any], str]] = None,
                 get_artifact: Optional[Callable[[str], Any]] = None, tool_version: str = "",
                 prior: Optional[dict] = None, now: Optional[Callable[[], str]] = None, purpose: str = "",
                 tenant_id: str = "", route: str = ""):
        self.run_id = run_id
        self.revision = revision
        self.as_of = as_of
        self.case = case
        self._records = records
        self.snapshot_digest = snapshot_digest
        self.events = events or []
        self._put = put_artifact
        self._get = get_artifact
        self.tool_version = tool_version
        self.prior = prior or {}
        self.now: Callable[[], str] = now or (lambda: as_of)
        self.purpose = purpose
        self.tenant_id = tenant_id or case.get("tenant_id", "")
        self.route = route
        self.confirmations: dict[str, dict] = {}
        self.landmark_edits: dict[str, dict[str, list[float]]] = {}
        self.regions: dict[str, dict] = {}
        for ev in self.events:
            p = ev.get("payload") or {}
            ref = p.get("ref")
            if ev.get("type") == "answer" and ref:
                self.confirmations[ref] = dict(p.get("value") or {})
                self.confirmations[ref]["confirmed_by"] = ev.get("actor")
            elif ev.get("type") == "landmark_edit" and ref:
                for name, xy in (p.get("landmarks") or {}).items():
                    self.landmark_edits.setdefault(ref, {})[name] = [float(xy[0]), float(xy[1])]
            elif ev.get("type") == "region_confirm" and ref:
                self.regions[ref] = {"region": p.get("region"), "confirmed_by": ev.get("actor"),
                                     "polygon": p.get("polygon")}

    # records ---------------------------------------------------------------------------------
    def record(self, ref: str, kinds: Optional[Iterable[str]] = None) -> dict:
        rec = self._records.get(ref)
        if rec is None:
            raise ToolInputError("artifact_unavailable", f"{ref} is not in this task's snapshot grant")
        if kinds is not None and rec.get("kind") not in set(kinds):
            raise ToolInputError("wrong_kind", f"{ref} is a {rec.get('kind')} record")
        return rec

    def records_of(self, kind: str) -> list[dict]:
        return [r for r in self._records.values() if r.get("kind") == kind]

    @property
    def refs(self) -> list[str]:
        return list(self._records)

    def record_digest(self, ref: str) -> str:
        return digest(self.record(ref))

    # determinism -----------------------------------------------------------------------------
    def rng(self, *parts: Any) -> random.Random:
        # The consent/orientation gates changed, the synthetic annotation noise did not.
        # Preserve paired before/after comparisons against the locked demonstration cohort.
        namespace = {"photo.qc@1.3.0": "photo.qc@1.2.0",
                     "rhino.landmarks@2.1.1": "rhino.landmarks@2.1.0"}.get(self.tool_version, self.tool_version)
        seed = sha256_hex("|".join(str(p) for p in (namespace, *parts)))
        return random.Random(int(seed[:16], 16))

    # large outputs -----------------------------------------------------------------------------
    def put_artifact(self, kind: str, data: Any) -> Optional[str]:
        if self._put is None:
            return None
        return self._put(kind, data)

    def get_artifact(self, artifact_id: str) -> Any:
        if self._get is None:
            return None
        return self._get(artifact_id)


def make_test_context(records: list[dict], **kw: Any) -> ToolContext:
    """Context for self-tests and unit tests (no store)."""
    store: dict[str, Any] = {}

    def put(kind: str, data: Any) -> str:
        aid = f"ART-TEST-{len(store) + 1}"
        store[aid] = {"kind": kind, "data": data}
        return aid

    return ToolContext(run_id=kw.pop("run_id", "RUN-SELFTEST"), revision=kw.pop("revision", 1),
                       as_of=kw.pop("as_of", "2026-12-01T10:00:00+08:00"), case=kw.pop("case", {"case_ref": "SYN-T"}),
                       records={r["ref"]: r for r in records}, put_artifact=put,
                       get_artifact=lambda a: store.get(a, {}).get("data"), **kw)
