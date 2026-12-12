"""Budget accounting and no-progress detection (design page 4).

* Each decision about what to do next counts as one round; tool calls are counted
  separately (three parallel requests are three calls).
* Defaults: six rounds, 12 tool calls and two query rewrites per task; up to three
  concurrent branches and one level of delegation. All branches share the budget.
* Waiting for sign-off uses no rounds. Urgent escalation is always available.
* The same action (name + normalized inputs + evidence version + tool version) recurring
  without new information stops the loop and displays the gap.
"""

from __future__ import annotations

import threading
from typing import Any, Optional

from .domain import DEFAULT_LIMITS, BudgetLimits
from .util import canonical_json, sha256_hex


def normalize_inputs(inputs: Any) -> Any:
    """Order-insensitive normalisation for hashing (lists of refs are sorted)."""
    if isinstance(inputs, dict):
        return {k: normalize_inputs(v) for k, v in sorted(inputs.items())
                if k not in ("token", "request_id", "trace")}
    if isinstance(inputs, list):
        items = [normalize_inputs(v) for v in inputs]
        try:
            return sorted(items, key=canonical_json)
        except TypeError:  # pragma: no cover
            return items
    if isinstance(inputs, str):
        return " ".join(inputs.split()).lower() if len(inputs) < 400 else inputs
    if isinstance(inputs, float):
        return round(inputs, 6)
    return inputs


def action_hash(action: str, inputs: Any, evidence_version: str, tool_version: str = "") -> str:
    body = {"action": action, "inputs": normalize_inputs(inputs),
            "evidence_version": evidence_version, "tool_version": tool_version}
    return sha256_hex(canonical_json(body))[:24]


class BudgetExceeded(Exception):
    def __init__(self, kind: str, used: int, limit: int):
        super().__init__(f"{kind} budget exhausted ({used}/{limit})")
        self.kind, self.used, self.limit = kind, used, limit


class BudgetLedger:
    """Shared, thread-safe ledger stored inside the run record (``run['budget']``)."""

    def __init__(self, state: dict[str, Any]):
        self.state = state
        self._lock = threading.Lock()

    @classmethod
    def fresh(cls, limits: Optional[BudgetLimits] = None) -> dict[str, Any]:
        limits = limits or DEFAULT_LIMITS
        return {"limits": limits.to_dict(),
                "used": {"rounds": 0, "calls": 0, "rewrites": 0, "repairs": 0},
                "action_hashes": [], "exhausted": None, "history": []}

    @property
    def limits(self) -> dict[str, int]:
        return self.state["limits"]

    @property
    def used(self) -> dict[str, int]:
        return self.state["used"]

    def remaining(self) -> dict[str, int]:
        return {"rounds": self.limits["max_rounds"] - self.used["rounds"],
                "calls": self.limits["max_calls"] - self.used["calls"],
                "rewrites": self.limits["max_rewrites"] - self.used["rewrites"]}

    def _charge(self, kind: str, limit_key: str, n: int, note: str) -> None:
        with self._lock:
            used = self.used[kind]
            limit = self.limits[limit_key]
            if used + n > limit:
                self.state["exhausted"] = kind
                raise BudgetExceeded(kind, used, limit)
            self.used[kind] = used + n
            self.state["history"].append({"kind": kind, "n": n, "note": note,
                                          "after": self.used[kind]})

    def charge_round(self, note: str = "") -> None:
        self._charge("rounds", "max_rounds", 1, note)

    def charge_calls(self, n: int = 1, note: str = "") -> None:
        self._charge("calls", "max_calls", n, note)

    def charge_rewrite(self, note: str = "") -> None:
        self._charge("rewrites", "max_rewrites", 1, note)

    def can_round(self) -> bool:
        return self.used["rounds"] < self.limits["max_rounds"]

    def can_call(self, n: int = 1) -> bool:
        return self.used["calls"] + n <= self.limits["max_calls"]

    def can_rewrite(self) -> bool:
        return self.used["rewrites"] < self.limits["max_rewrites"]

    def note_repair(self) -> int:
        with self._lock:
            self.used["repairs"] = self.used.get("repairs", 0) + 1
            return self.used["repairs"]

    def seen_before(self, h: str) -> bool:
        with self._lock:
            return h in self.state["action_hashes"]

    def remember(self, h: str) -> bool:
        """Record an action hash. Returns False if it was already present (no progress)."""
        with self._lock:
            if h in self.state["action_hashes"]:
                return False
            self.state["action_hashes"].append(h)
            return True

    def rescope(self, *, extra_rounds: int = 0, extra_calls: int = 0, extra_rewrites: int = 0) -> None:
        """Authorized staff can extend limits after BUDGET_STOP."""
        with self._lock:
            self.limits["max_rounds"] += max(0, extra_rounds)
            self.limits["max_calls"] += max(0, extra_calls)
            self.limits["max_rewrites"] += max(0, extra_rewrites)
            self.state["exhausted"] = None
            self.state["history"].append({"kind": "rescope", "rounds": extra_rounds,
                                          "calls": extra_calls, "rewrites": extra_rewrites})

    def summary(self) -> dict[str, Any]:
        return {"limits": dict(self.limits), "used": dict(self.used),
                "remaining": self.remaining(), "exhausted": self.state.get("exhausted")}


def worker_slots(jobs_per_minute: float, gpu_seconds_per_job: float, utilization: float) -> int:
    """Illustrative capacity estimate (page 20): 6 x 12 / (60 x 0.60) = 2 worker slots."""
    import math
    if not 0 < utilization <= 1:
        raise ValueError("utilization must be in (0, 1]")
    return math.ceil(jobs_per_minute * gpu_seconds_per_job / (60.0 * utilization) - 1e-9)
