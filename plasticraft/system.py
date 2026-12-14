"""Composition root: one object that wires every service of the reference implementation.

``PlastiCraft()`` gives an in-memory system over the synthetic case library. The REST API,
the conversation agent, the CLI engine and the tests all build on it, so the same safety
logic applies whichever way a request arrives.
"""

from __future__ import annotations

import copy
import os
from typing import Any, Optional

from .agents.approvals import ApprovalService
from .agents.bus import EventBus
from .agents.escalation import EscalationService, Notifier
from .agents.supervisor import Supervisor
from .conversation import ConversationAgent
from .domain import ROUTE_ORDER, Principal
from .identity import IdentityService, ScopedTokenSigner
from .llm import make_draft_model, make_planner
from .policy import PolicyService
from .retrieval import KnowledgeBase, KnowledgeGraph
from .store import Store
from .synthetic import fixtures as F
from .tools.gateway import ToolGateway
from .tools.registry import build_registry
from .util import Clock, SimClock

PATHWAY_STATUSES = ("enabled", "pilot", "research_only", "suspended", "disabled")


def demo_mode() -> bool:
    return os.environ.get("PLASTICRAFT_DEMO", "1").strip().lower() in ("1", "true", "yes")


class PlastiCraft:
    @classmethod
    def from_environment(cls, **kwargs: Any) -> "PlastiCraft":
        """Entrypoint for the server and CLI. Direct construction stays offline for tests."""
        kwargs.setdefault("include_fixtures", demo_mode())
        planner, plan_reason = make_planner()
        draft, draft_reason = make_draft_model()
        system = cls(planner=planner, draft_model=draft, **kwargs)
        system.supervisor.models = {
            "planner": {"requested": os.getenv("PLASTICRAFT_PLANNER", "rules"), "active": planner.name,
                        "detail": plan_reason},
            "draft": {"requested": os.getenv("PLASTICRAFT_DRAFT_MODEL", "offline"), "active": draft.name,
                      "detail": draft_reason},
        }
        return system

    def __init__(self, *, db_path: str = ":memory:", clock: Optional[Clock] = None, sim_time: Optional[str] = None,
                 include_fixtures: bool = True, planner: Any = None, draft_model: Any = None, run_self_tests: bool = True,
                 enforce_lock: Optional[bool] = None, notifier: Optional[Notifier] = None,
                 token_secret: Optional[bytes] = None, signing_secret: Optional[bytes] = None):
        self.clock: Clock = clock or (SimClock(sim_time) if sim_time else Clock())
        self.store = Store(db_path, clock=self.clock)
        self.include_fixtures = include_fixtures
        mode = "synthetic" if include_fixtures else "unpopulated"
        with self.store.transaction():
            previous = self.store.kv_get("system:dataset")
            if (previous and previous != mode) or (not previous and not include_fixtures and
                                                   self.store.list_runs(limit=1)):
                raise ValueError("Use separate databases for synthetic and non-demo workspaces.")
            self.store.kv_set("system:dataset", mode)
        self.identity = IdentityService(self.clock, include_fixtures=include_fixtures)
        self.policy = PolicyService(self.identity, self.clock, pathway_override=self._pathway_override)
        self.kb = KnowledgeBase() if include_fixtures else KnowledgeBase([])
        self.kg = KnowledgeGraph(self.kb.passages)
        if enforce_lock is None and os.environ.get("PLASTICRAFT_DEV_UNLOCKED") == "1":
            enforce_lock = False
        self.registry = build_registry(run_self_tests=run_self_tests, enforce_lock=enforce_lock,
                                       knowledge=(self.kb, self.kg))
        self.signer = ScopedTokenSigner(token_secret, self.clock)
        self.gateway = ToolGateway(self.registry, self.signer, store=self.store, clock=self.clock)
        self.bus = EventBus()
        self.notifier = notifier or Notifier()
        self.escalations = EscalationService(store=self.store, identity=self.identity, policy=self.policy,
                                             clock=self.clock, bus=self.bus, notifier=self.notifier)
        self.approvals = ApprovalService(store=self.store, policy=self.policy, clock=self.clock, bus=self.bus,
                                         secret=signing_secret)
        self.supervisor = Supervisor(store=self.store, identity=self.identity, policy=self.policy,
                                     registry=self.registry, gateway=self.gateway, signer=self.signer, kb=self.kb,
                                     kg=self.kg, escalations=self.escalations, approvals=self.approvals,
                                     clock=self.clock, bus=self.bus, cases=self.case, records=self.case_records,
                                     planner=planner, draft_model=draft_model)
        self.conversations = ConversationAgent(self)

    # -- cases and records ---------------------------------------------------------------------
    def case(self, case_ref: str) -> Optional[dict]:
        base = F.cases().get(case_ref) if self.include_fixtures else None
        if base is None:
            return None
        override = self.store.kv_get(f"case:{case_ref}") or {}
        if override:
            base = {**base, **copy.deepcopy(override)}
        return base

    def update_case(self, case_ref: str, changes: dict) -> dict:
        """Runtime changes to a case (consent withdrawal, preset risk flags) kept in the store."""
        cur = self.store.kv_get(f"case:{case_ref}") or {}
        for k, v in changes.items():
            if k == "consents":
                cur.setdefault("consents", copy.deepcopy((F.cases().get(case_ref) or {}).get("consents", {})))
                cur["consents"].update(v)
            else:
                cur[k] = v
        self.store.kv_set(f"case:{case_ref}", cur)
        return self.case(case_ref) or {}

    def cases(self, principal: Optional[Principal] = None) -> list[dict]:
        out = []
        for ref in (F.cases() if self.include_fixtures else {}):
            c = self.case(ref)
            if principal is not None:
                if c["tenant_id"] != principal.tenant_id or not principal.has_case(ref):
                    continue
                if principal.role in ("patient", "proxy") and principal.user_id != c.get("patient_user") \
                        and principal.proxy_for != c.get("patient_user"):
                    continue
            out.append(c)
        return out

    def case_records(self, case_ref: str) -> list[dict]:
        return (F.case_records(case_ref) if self.include_fixtures else []) + self.store.case_records(case_ref)

    def record(self, ref: str) -> Optional[dict]:
        case_ref = "-".join(ref.split("-")[:2])
        return next((r for r in self.case_records(case_ref) if r["ref"] == ref), None)

    # -- pathway flags (quality & operations) ----------------------------------------------------
    def _pathway_override(self, tenant_id: str, route: str) -> Optional[str]:
        return self.store.kv_get(f"pathway:{tenant_id}:{route}")

    def set_pathway(self, principal: Principal, route: str, status: str, reason: str = "") -> tuple[int, dict]:
        if principal.role != "quality_ops":
            return 403, {"error": "forbidden", "reason": "only quality and operations staff change pathway status"}
        if route not in ROUTE_ORDER or status not in PATHWAY_STATUSES:
            return 400, {"error": "invalid", "allowed": list(PATHWAY_STATUSES)}
        self.store.kv_set(f"pathway:{principal.tenant_id}:{route}", status)
        self.store.audit(action="pathway.set", actor=principal.user_id, tenant_id=principal.tenant_id,
                         detail={"route": route, "status": status, "reason": reason})
        return 200, self.pathways(principal.tenant_id)

    def pathways(self, tenant_id: str) -> dict:
        return {"tenant_id": tenant_id, "environment": self.identity.environment(tenant_id),
                "routes": {r: self.policy.pathway_status(tenant_id, r) for r in ROUTE_ORDER}}

    # -- convenience -----------------------------------------------------------------------------
    def principal(self, token: str) -> Principal:
        return self.identity.resolve(token)

    def close(self) -> None:
        self.supervisor.close()
        self.store.close()
