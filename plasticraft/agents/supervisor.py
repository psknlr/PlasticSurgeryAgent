"""Case supervisor: the agent loop of Figure 2.

Check case → plan → delegate → check raw results → verify & merge → seek new evidence | pause
for input | submit for review (bind the draft to its snapshot) | stop automation.

Only the supervisor updates the case state. The planner proposes; the policy service decides.
Each decision is one round; parallel tool requests count separately; all branches share the
budget; waiting for input or sign-off uses no rounds; urgent escalation interrupts any step.
Work is checkpointed after each material action; tool results that arrive for a superseded
revision are quarantined rather than merged.
"""

from __future__ import annotations

import copy
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any, Callable, Optional

from ..budget import BudgetExceeded, BudgetLedger, action_hash
from ..domain import (DEFAULT_LIMITS, DEFAULT_SESSION_LIMITS, ROUTES, STATE_INFO, BudgetLimits, ClaimStatus,
                      Principal, Role, RunState, SessionLimits)
from ..identity import strip_claimed_privileges
from ..memory import build_snapshot
from ..policy import ROUTE_ARTIFACT_KINDS
from ..risk import RiskFinding, detect_language, guidance_for, preset_flag, scan_observation, scan_text
from ..tools import preview as preview_tools
from ..tools.context import ToolContext
from ..tools.gateway import referenced_artifacts
from ..util import digest, fmt_ts, parse_ts, try_parse_ts
from .drafting import OfflineDraftModel
from .pipelines import BranchView, stages_for
from .planner import RulePlanner
from .reviewer import IndependentReviewer
from .specialists import findings_for
from .writer import ReportWriter

S = RunState
ALLOWED: dict[str, set[str]] = {
    "CREATED": {"RUNNING", "BLOCKED_AUTH", "ESCALATE", "CANCELLED"},
    "RUNNING": {"RUNNING", "NEED_INPUT", "RETAKE", "ESCALATE", "BUDGET_STOP", "REVIEW_REQUIRED",
                "PENDING_APPROVAL", "BLOCKED_AUTH", "CANCELLED"},
    "NEED_INPUT": {"RUNNING", "ESCALATE", "CANCELLED", "BLOCKED_AUTH"},
    "RETAKE": {"RUNNING", "ESCALATE", "CANCELLED", "BLOCKED_AUTH"},
    "BUDGET_STOP": {"RUNNING", "ESCALATE", "CANCELLED", "BLOCKED_AUTH"},
    "REVIEW_REQUIRED": {"PENDING_APPROVAL", "RUNNING", "ESCALATE", "CANCELLED", "BLOCKED_AUTH"},
    "PENDING_APPROVAL": {"RELEASED", "REJECTED", "RUNNING", "ESCALATE", "CANCELLED", "BLOCKED_AUTH"},
    "ESCALATE": {"CANCELLED"},
    "BLOCKED_AUTH": {"RUNNING", "CANCELLED"},
    "RELEASED": set(), "REJECTED": set(), "CANCELLED": set(),
}
INPUT_EVENTS = {"answer", "landmark_edit", "region_confirm", "data", "observation", "trainee_action"}
RISK_GAP_TYPES = {"retake"}
ID_PATTERN = re.compile(r"^(ART-|LOCK-|PV-|ALERT-|M-|RES-)")


class TransitionError(Exception):
    pass


def deidentify(text: str, case: dict) -> str:
    """Abstract question for R6: drop case references, dates, ages and names before retrieval."""
    t = text or ""
    t = re.sub(r"\bSYN-\d{2,}(-[A-Z0-9-]+)?\b", "[case]", t)
    t = re.sub(r"\b\d{4}-\d{2}-\d{2}(T[\d:+.-]+)?\b", "[date]", t)
    t = re.sub(r"\b\d{1,3}[- ]year[- ]old\b", "adult", t, flags=re.I)
    t = re.sub(r"\b(Mr|Mrs|Ms|Dr)\.? [A-Z][a-z]+\b", "[name]", t)
    return re.sub(r"\s+", " ", t).strip()


class Supervisor:
    def __init__(self, *, store: Any, identity: Any, policy: Any, registry: Any, gateway: Any, signer: Any,
                 kb: Any, kg: Any, escalations: Any, approvals: Any, clock: Any, bus: Any,
                 cases: Callable[[str], Optional[dict]], records: Callable[[str], list[dict]],
                 planner: Any = None, draft_model: Any = None, writer: Optional[ReportWriter] = None,
                 limits: BudgetLimits = DEFAULT_LIMITS, session_limits: SessionLimits = DEFAULT_SESSION_LIMITS):
        self.store, self.identity, self.policy = store, identity, policy
        self.registry, self.gateway, self.signer = registry, gateway, signer
        self.kb, self.kg = kb, kg
        self.escalations, self.approvals = escalations, approvals
        self.clock, self.bus = clock, bus
        self.cases, self.records_for = cases, records
        self.rule_planner = RulePlanner()
        self.planner = planner or self.rule_planner
        self.draft_model = draft_model or OfflineDraftModel()
        self.models = {"planner": {"active": self.planner.name}, "draft": {"active": self.draft_model.name}}
        self.writer = writer or ReportWriter()
        self.limits, self.session_limits = limits, session_limits
        self.approvals.redraft = self._redraft
        self.escalations.on_resolved = self.on_escalation_resolved
        self._pool = ThreadPoolExecutor(max_workers=limits.max_branches, thread_name_prefix="branch")

    # =========================================================================================
    # run creation
    # =========================================================================================
    def close(self) -> None:
        self._pool.shutdown(wait=True, cancel_futures=True)

    def create_run(self, principal: Principal, body: dict, *, idempotency_key: Optional[str] = None,
                   advance: bool = True) -> tuple[int, dict]:
        with self.store.case_lock(principal.tenant_id, str((body or {}).get("case_ref") or "")):
            status, result = self._create(principal, body, idempotency_key=idempotency_key)
        if advance and status == 201 and result["run"]["state"] == S.RUNNING.value:
            result["run"] = self.public(self.advance(result["run"]["run_id"]))
        return status, result

    def _create(self, principal: Principal, body: dict, *, idempotency_key: Optional[str]) -> tuple[int, dict]:
        body, stripped = strip_claimed_privileges(dict(body or {}))
        key = idempotency_key or body.get("idempotency_key")
        idem_scope = f"run:{principal.tenant_id}:{principal.user_id}:{key}" if key else None
        if idem_scope:
            prior = self.store.idem_get(idem_scope)
            if prior:
                run = self.store.get_run(prior["run_id"])
                return 200, {"run": self.public(run), "idempotent_replay": True}
        case_ref = str(body.get("case_ref") or "")
        case = self.cases(case_ref)
        now = self.clock.now_str()
        purpose = body.get("purpose") or (case or {}).get("default_purpose") or ""
        routes = list(body.get("routes") or ([case["default_route"]] if case else []))
        as_of = body.get("as_of") or now
        options = dict(body.get("options") or {})
        text = " ".join(x for x in (body.get("message"), body.get("question")) if x)
        lang = body.get("lang") or (detect_language(text) if text else (case or {}).get("language", "en"))
        n = self.store.next_counter(f"run:{case_ref or 'NA'}")
        run_id = body.get("run_id") if re.match(r"^RUN-[A-Za-z0-9-]{3,60}$", str(body.get("run_id") or "")) \
            else f"RUN-{case_ref or 'NA'}-{n:03d}"
        if self.store.get_run(run_id):
            run_id = f"{run_id}-{n:03d}"
        run: dict[str, Any] = {
            "run_id": run_id, "tenant_id": principal.tenant_id, "case_ref": case_ref, "purpose": purpose,
            "requested_routes": routes, "routes": [], "denied_routes": {}, "created_by": principal.user_id,
            "creator_role": principal.role, "created_at": now, "as_of": as_of, "question": body.get("question", ""),
            "question_deidentified": deidentify(body.get("question", ""), case or {}),
            "message": body.get("message", ""), "lang": lang, "options": options,
            "state": S.CREATED.value, "state_reason": "", "revision": 1, "snapshot": None,
            "budget": BudgetLedger.fresh(self._limits_from(options)), "branches": {}, "tasks": {}, "gaps": {},
            "findings": {}, "claims": [], "review": None, "draft": None, "decisions": [], "escalations": [],
            "issues": [], "quarantine": [], "rounds": [], "trace": [], "history": [], "events_applied": [],
            "models": copy.deepcopy(self.models), "stripped_claims": stripped, "guidance": None, "stats": {"tool_calls": 0}, "tool_calls": [],
        }
        # 1. access to the case (identity, institution, grant, ownership)
        reason = self._access_problem(principal, case)
        findings = self._triage(case, body, text)
        if reason:
            run["state"] = S.BLOCKED_AUTH.value
            run["state_reason"] = reason
            if findings:  # guidance first, even when the request itself cannot proceed
                run["guidance"] = guidance_for(findings, lang)
            self._persist_new(run, idem_scope, "run.blocked", principal, {"reason": reason})
            return 403, {"run": self.public(run), "error": "blocked_auth", "reason": reason}
        # 2. triage before any other work: risk statements or preset flags escalate with zero tool calls
        if findings:
            run["routes"] = [r for r in routes if r in ROUTES]
            for r in run["routes"]:  # queued work is cancelled before it starts
                run["branches"][r] = {"route": r, "agent": ROUTES[r]["agent"], "status": "pending", "stages": {},
                                      "task_id": None, "note": ""}
            run["snapshot"] = self._snapshot(run, principal, case)
            self._escalate(run, findings, source="intake triage", lang=lang)
            self._persist_new(run, idem_scope, "run.escalated", principal,
                              {"rules": [f.rule_id for f in findings]})
            return 201, {"run": self.public(run), "guidance": run["guidance"]}
        active = self.escalations.for_case(principal.tenant_id, case_ref)
        if active:   # routine work waits for the alert; the refusal is on the record
            self.store.audit(action="run.refused", actor=principal.user_id, tenant_id=principal.tenant_id,
                             case_ref=case_ref, detail={"error": "active_escalation",
                                                       "escalation_id": active.get("escalation_id")})
            return 409, {"error": "active_escalation", "guidance": active["guidance"]}
        # 3. purpose, consent, role and pathway deployment
        session = self._session_problem(principal, case_ref)
        if session:
            return 429, {"error": "session_limit", "reason": session}
        decision = self.policy.authorize_run(principal, case, purpose, routes, as_of)
        run["denied_routes"] = decision.denied_routes
        run["policy"] = decision.to_dict()
        if not decision.allowed:
            run["state"] = S.BLOCKED_AUTH.value
            run["state_reason"] = "; ".join(decision.reasons)
            self._persist_new(run, idem_scope, "run.blocked", principal, decision.to_dict())
            return 403, {"run": self.public(run), "error": "blocked_auth", "reason": run["state_reason"]}
        run["routes"] = decision.effective_routes
        run["pathway_status"] = {r: self.policy.pathway_status(principal.tenant_id, r) for r in run["routes"]}
        # 4. freeze the snapshot and set up one branch per route
        run["snapshot"] = self._snapshot(run, principal, case)
        for r in run["routes"]:
            run["branches"][r] = {"route": r, "agent": ROUTES[r]["agent"], "status": "pending", "stages": {},
                                  "task_id": None, "note": ""}
        self._transition(run, S.RUNNING, "authorized; snapshot frozen")
        self._trace(run, "check_case", f"authorized for {purpose}; routes {', '.join(run['routes'])}"
                    + (f"; denied {run['denied_routes']}" if run["denied_routes"] else ""))
        self._persist_new(run, idem_scope, "run.created", principal,
                          {"routes": run["routes"], "denied": run["denied_routes"],
                           "snapshot": run["snapshot"]["snapshot_id"]})
        return 201, {"run": self.public(run)}

    def _limits_from(self, options: dict) -> BudgetLimits:
        b = options.get("budget") or {}
        base = self.limits
        return BudgetLimits(max_rounds=int(b.get("max_rounds", base.max_rounds)),
                            max_calls=int(b.get("max_calls", base.max_calls)),
                            max_rewrites=int(b.get("max_rewrites", base.max_rewrites)),
                            max_branches=min(3, int(b.get("max_branches", base.max_branches))),
                            max_depth=1)

    def _access_problem(self, principal: Principal, case: Optional[dict]) -> Optional[str]:
        if not principal.verified:
            return "identity not verified"
        if not self.identity.is_active(principal.user_id):
            return "authorization lapsed or revoked"
        if case is None or case.get("tenant_id") != principal.tenant_id:
            return "case not found or not accessible"
        if not principal.has_case(case["case_ref"]):
            return "no grant for this case"
        if principal.role == Role.PATIENT.value and case.get("patient_user") != principal.user_id:
            return "patients may only access their own case"
        if principal.role == Role.PROXY.value and principal.proxy_for != case.get("patient_user"):
            return "proxy authority does not cover this patient"
        return None

    def _session_problem(self, principal: Principal, case_ref: str) -> Optional[str]:
        since = fmt_ts(self.clock.now() - timedelta(days=1))
        if self.store.count_runs(case_ref, since) >= self.session_limits.max_runs_per_case_per_day:
            return f"more than {self.session_limits.max_runs_per_case_per_day} runs for this case in 24 h"
        return None

    def _triage(self, case: Optional[dict], body: dict, text: str) -> list[RiskFinding]:
        findings = scan_text(text, source="request") if text else []
        opts = body.get("options") or {}
        if opts.get("preset_risk_flag"):
            findings.append(preset_flag("request", str(opts.get("preset_risk_flag"))))
        for flag in (case or {}).get("risk_flags") or []:
            findings.append(preset_flag("case", str(flag)))
        return findings

    def _snapshot(self, run: dict, principal: Principal, case: Optional[dict]) -> dict:
        if case is None:
            return {"snapshot_id": f"SNAP-{run['run_id']}-r{run['revision']}", "records": [], "excluded": [],
                    "flags": [], "digest": digest([]), "as_of": run["as_of"], "revision": run["revision"]}
        recs = self.records_for(case["case_ref"])
        return build_snapshot(run_id=run["run_id"], revision=run["revision"], as_of=run["as_of"], records=recs,
                              permit=lambda r: self.policy.record_permitted(principal, case, r, run["purpose"]),
                              tenant_id=principal.tenant_id, record_digest=digest)

    def _persist_new(self, run: dict, idem_scope: Optional[str], action: str, principal: Principal,
                     detail: dict) -> None:
        with self.store.transaction():
            self.store.insert_run(run, idem_scope)
            if idem_scope:
                self.store.idem_put(idem_scope, "run", {"run_id": run["run_id"]})
            self.store.audit(action=action, actor=principal.user_id, tenant_id=principal.tenant_id,
                             run_id=run["run_id"], case_ref=run["case_ref"], detail=detail)
            self.store.checkpoint(run, "created")
        self._publish(run, "run.created")

    # =========================================================================================
    # the loop
    # =========================================================================================
    def advance(self, run_id: str, *, max_rounds: Optional[int] = None) -> dict:
        rounds = 0
        while True:
            self.escalations.tick()
            with self.store.run_lock(run_id):
                run = self.store.get_run(run_id)
                if run is None:
                    raise KeyError(run_id)
                if run["state"] == S.CREATED.value:
                    self._transition(run, S.RUNNING, "start")
                if run["state"] != S.RUNNING.value:
                    return run
                case = self.cases(run["case_ref"])
                if self.escalations.for_case(run["tenant_id"], run["case_ref"]):
                    self._transition(run, S.CANCELLED, "open alert on this case; start fresh after resolution")
                    self._save(run, "cancelled")
                    return run
                # Check case: re-verify access before every round; block immediately if it lapsed.
                d = self.policy.recheck(run, case)
                if not d.allowed:
                    self._block(run, "; ".join(d.reasons))
                    self._save(run, "blocked")
                    return run
                lost = [r for r in run["routes"] if r not in d.effective_routes]
                for r in lost:
                    run["branches"][r]["status"] = "cancelled"
                    run["branches"][r]["note"] = "route no longer permitted"
                if max_rounds is not None and rounds >= max_rounds:
                    self._save(run, "paused")
                    return run
                view = self._planning_view(run)
                if view["waiting"]:
                    self._pause_for_input(run, view)
                    self._save(run, "pause")
                    return run
                ledger = BudgetLedger(run["budget"])
                if not ledger.can_round():
                    self._budget_stop(run, "round limit reached")
                    self._save(run, "budget_stop")
                    return run
                ledger.charge_round(note=f"round {len(run['rounds']) + 1}")
                proposal, repair = self._propose(run, view)
                rnd = {"n": len(run["rounds"]) + 1, "at": self.clock.now_str(),
                       "planner": self.rule_planner.name if repair else self.planner.name,
                       "proposal": proposal, "repair": repair, "action": proposal["action"], "calls": 0}
                run["rounds"].append(rnd)
                self._trace(run, "plan", f"round {rnd['n']}: {proposal['action']} — {proposal.get('rationale', '')}",
                            round_no=rnd["n"])
                action = proposal["action"]
                if action == "delegate":
                    routes = [b["route"] for b in proposal["branches"]]
                    h = action_hash("delegate", {"routes": sorted(routes),
                                                 "stages": {r: sorted((k, v.get("status")) for k, v in
                                                                      run["branches"][r]["stages"].items())
                                                            for r in routes}},
                                    f"{run['snapshot']['digest']}:r{run['revision']}", self.planner.name)
                    if not ledger.remember(h):
                        self._budget_stop(run, "the same action recurred without new information")
                        self._save(run, "no_progress")
                        return run
                    jobs = [self._prepare_branch(run, r, proposal["branches"][i].get("objective", ""))
                            for i, r in enumerate(routes)]
                    self._trace(run, "delegate", "; ".join(f"{j['route']} ({ROUTES[j['route']]['agent']}) "
                                                          f"task {j['task']['task_id']}" for j in jobs),
                                round_no=rnd["n"])
                    self._save(run, "delegate")
                elif action == "ask":
                    self._ask(run, proposal, rnd)
                    self._save(run, "ask")
                    return run
                elif action == "verify_and_submit":
                    self._verify_and_submit(run, case)
                    self._save(run, "submit")
                    return run
                elif action == "narrow":
                    if any(self._route_claims(run, r) for r in run["routes"]):
                        self._trace(run, "verify_merge", "narrowing the conclusion to supported findings")
                        self._verify_and_submit(run, case)
                    else:
                        self._budget_stop(run, "no useful action remains; human review requested")
                    self._save(run, "narrow")
                    return run
                else:
                    self._budget_stop(run, f"planner stopped automation: {proposal.get('rationale', '')}")
                    self._save(run, "stop")
                    return run
            # Delegate: branches run in parallel outside the run lock (≤ 3, one level, shared budget).
            ledger = BudgetLedger(copy.deepcopy(run["budget"]))
            futures = [self._pool.submit(self._execute_branch, job, ledger) for job in jobs]
            results = [f.result() for f in futures]
            with self.store.run_lock(run_id):
                fresh = self.store.get_run(run_id)
                self._merge(fresh, jobs, results, ledger)
                self._save(fresh, "check_results")
                if fresh["state"] != S.RUNNING.value:
                    return fresh
            rounds += 1

    # -- planning ---------------------------------------------------------------------------------
    def _planning_view(self, run: dict) -> dict:
        open_gaps = [g for g in run["gaps"].values() if g["status"] in ("open", "asked")]
        blocked_routes = {g["route"] for g in open_gaps if g.get("blocking")}
        runnable = [r for r in run["routes"] if run["branches"][r]["status"] in ("pending", "stale")
                    and r not in blocked_routes]
        unasked = [g for g in open_gaps if g["status"] == "open"]
        asked = [g for g in open_gaps if g["status"] == "asked"]
        active = [r for r in run["routes"] if run["branches"][r]["status"] not in ("cancelled",)]
        finished = all(run["branches"][r]["status"] in ("done", "failed", "budget", "no_progress", "cancelled",
                                                        "waiting")
                       for r in active)
        return {
            "state": run["state"], "purpose": run["purpose"], "routes": run["routes"], "runnable": runnable,
            "open_gaps": [{"gap_id": g["gap_id"], "type": g["type"], "text": g["text"], "route": g["route"],
                           "blocking": g.get("blocking", False), "asked": g["status"] == "asked"}
                          for g in open_gaps],
            "waiting": not runnable and bool(asked) and not unasked,
            "ready_to_submit": not runnable and not open_gaps and finished and bool(active),
            "budget": BudgetLedger(run["budget"]).summary(), "max_branches": run["budget"]["limits"]["max_branches"],
            "branches": {r: run["branches"][r]["status"] for r in run["routes"]},
        }

    def _propose(self, run: dict, view: dict) -> tuple[dict, Optional[dict]]:
        repair = None
        failure = None
        try:
            proposal = self.planner.propose(view)
        except Exception as exc:  # noqa: BLE001 - a failing planner must not stop the safety logic
            failure = type(exc).__name__
            proposal = {"action": "invalid", "rationale": f"planner error: {failure}"}
        ok, why = self._validate(run, view, proposal)
        if not ok:
            fallback = self.rule_planner.propose(view)
            ok2, why2 = self._validate(run, view, fallback)
            repair = {"rejected": proposal, "reason": why, "fallback_valid": ok2}
            run["models"]["planner"].setdefault("fallbacks", []).append({
                "active": self.rule_planner.name if ok2 else "stop", "reason": failure or why,
                "revision": run["revision"], "at": self.clock.now_str()})
            BudgetLedger(run["budget"]).note_repair()
            self.store.audit(action="planner.rejected", actor="system:policy", tenant_id=run["tenant_id"],
                             run_id=run["run_id"], detail={"reason": why, "planner": self.planner.name})
            proposal = fallback if ok2 else {"action": "stop", "branches": [], "questions": [],
                                             "rationale": f"no valid action ({why2})"}
        return proposal, repair

    def _validate(self, run: dict, view: dict, proposal: dict) -> tuple[bool, str]:
        if not isinstance(proposal, dict):
            return False, "proposal is not an object"
        for key in ("branches", "questions"):
            if not isinstance(proposal.get(key, []), list) or any(not isinstance(x, dict) for x in proposal.get(key, [])):
                return False, f"invalid {key}"
        return self.policy.validate_proposal(
            proposal, run=run, pending_routes=view["runnable"],
            open_gaps={g["gap_id"]: g for g in view["open_gaps"]},
            asked={g["gap_id"] for g in view["open_gaps"] if g["asked"]},
            ready_to_submit=view["ready_to_submit"], max_branches=view["max_branches"])

    # -- tasks and branches ----------------------------------------------------------------------
    def _creator(self, run: dict) -> Principal:
        p = self.identity.user(run["created_by"])
        if p is None:
            raise PermissionError("creator unknown")
        return p

    def _ensure_task(self, run: dict, route: str, objective: str = "") -> tuple[dict, dict]:
        task_id = f"TASK-{run['run_id']}-{route}-r{run['revision']}"
        token = self.store.kv_get(f"token:{task_id}")
        task = run["tasks"].get(task_id)
        if task and token:
            return task, token
        case = self.cases(run["case_ref"]) or {}
        kinds = ROUTE_ARTIFACT_KINDS.get(route, set())
        candidate_refs = [r["ref"] for r in run["snapshot"]["records"] if r.get("kind") in kinds]
        grants = self.policy.tool_grants(principal=self._creator(run), route=route, purpose=run["purpose"],
                                         requested_tools=ROUTES[route]["tools"], registry=self.registry,
                                         artifact_refs=candidate_refs, snapshot=run["snapshot"], case=case)
        task = {
            "task_id": task_id, "run_id": run["run_id"], "tenant_id": run["tenant_id"],
            "case_ref": run["case_ref"], "purpose": run["purpose"], "revision": run["revision"],
            "as_of": run["as_of"], "route": route, "allowed_tools": grants["allowed_tools"],
            "artifact_refs": grants["artifact_refs"], "budget": {k: run["budget"]["limits"][k] for k in
                                                                 ("max_rounds", "max_calls", "max_rewrites")},
            "snapshot_id": run["snapshot"]["snapshot_id"], "agent": ROUTES[route]["agent"],
            "objective": objective or ROUTES[route]["review"],
            "result_format": "proposed findings with result references, error estimates and limits",
            "stop_conditions": ["dependency missing", "budget exhausted", "authorization lapsed",
                                "risk rule fired", "same action without new information"],
            "denied_tools": grants["denied_tools"], "denied_artifacts": grants["denied_artifacts"],
            "status": "active", "issued_at": self.clock.now_str(),
        }
        if route == "R6":
            task["question"] = run["question_deidentified"]
        token = self.signer.issue(task_id=task_id, run_id=run["run_id"], revision=run["revision"],
                                  tools=grants["allowed_tools"], artifacts=grants["artifact_refs"], ttl_minutes=30)
        task["token_expires_at"] = token["expires_at"]
        self.store.kv_set(f"token:{task_id}", token)
        for t in run["tasks"].values():
            if t["route"] == route and t["status"] == "active" and t["task_id"] != task_id:
                t["status"] = "superseded"
        run["tasks"][task_id] = task
        run["branches"][route]["task_id"] = task_id
        return task, token

    def _branch_view(self, run: dict, route: str, records: dict[str, dict]) -> BranchView:
        outputs = {}
        for name, st in run["branches"][route]["stages"].items():
            if st.get("status") in ("done", "stale"):
                o = self.store.kv_get(f"out:{run['run_id']}:{route}:{name}")
                if o is not None:
                    outputs[name] = o["output"]
        opts = dict(run["options"])
        opts.update((run["options"].get("route_options") or {}).get(route, {}))
        return BranchView(route=route, case=self.cases(run["case_ref"]) or {"case_ref": run["case_ref"]},
                          purpose=run["purpose"], as_of=run["as_of"], revision=run["revision"], records=records,
                          outputs=outputs, question=run["question_deidentified"], options=opts,
                          events=self._applied_events(run))

    def _granted_records(self, run: dict, task: dict) -> dict[str, dict]:
        allrecs = {r["ref"]: r for r in self.records_for(run["case_ref"])}
        return {ref: allrecs[ref] for ref in task["artifact_refs"] if ref in allrecs}

    def _applied_events(self, run: dict) -> list[dict]:
        evs = []
        for e in self.store.events_for(run["run_id"]):
            if e["event_id"] in run["events_applied"]:
                evs.append({"type": e["type"], "actor": e["actor"], "payload": e["payload"], "revision": e["revision"]})
        return evs

    def _prepare_branch(self, run: dict, route: str, objective: str) -> dict:
        task, token = self._ensure_task(run, route, objective)
        records = self._granted_records(run, task)
        run["branches"][route]["status"] = "running"
        return {"run_id": run["run_id"], "route": route, "revision": run["revision"], "task": task, "token": token,
                "records": records, "stages": copy.deepcopy(run["branches"][route]["stages"]),
                "view": self._branch_view(run, route, records), "snapshot_digest": run["snapshot"]["digest"],
                "case": self.cases(run["case_ref"]) or {}, "as_of": run["as_of"], "purpose": run["purpose"],
                "tenant_id": run["tenant_id"]}

    def _execute_branch(self, job: dict, ledger: BudgetLedger) -> dict:
        route, view, stages_state = job["route"], job["view"], job["stages"]
        out: dict[str, Any] = {"route": route, "updates": {}, "outputs": {}, "calls": [], "stopped": None, "gaps": []}
        run_id, revision = job["run_id"], job["revision"]
        events = view.events

        def put(kind: str, data: Any) -> str:
            n = self.store.next_counter(f"art:{run_id}")
            aid = f"ART-{run_id}-{n}"
            self.store.kv_set(f"artifact:{aid}", {"artifact_id": aid, "kind": kind, "run_id": run_id,
                                                  "tenant_id": job["tenant_id"], "case_ref": job["case"].get("case_ref"),
                                                  "route": route, "revision": revision, "data": data})
            return aid

        def get(aid: str) -> Any:
            a = self.store.kv_get(f"artifact:{aid}")
            return a["data"] if a and a.get("run_id") == run_id else None

        flags: set[str] = set()
        for st in stages_for(view):
            case_ref = job["case"]["case_ref"]
            if self.escalations.for_case(job["tenant_id"], case_ref):
                break
            if route == "R7" and not self.policy.consent_ok(self.cases(case_ref), "image_generation")[0]:
                break
            rec = stages_state.get(st.name) or {"status": "pending"}
            if rec["status"] in ("done", "skipped"):
                continue
            missing = [d for d in st.depends if stages_state.get(d, {}).get("status") not in ("done", "skipped")]
            if missing:
                upstream = {stages_state.get(d, {}).get("status") for d in missing}
                rec = {**rec, "status": "blocked", "reason": f"dependency missing: {', '.join(missing)}"}
                stages_state[st.name] = out["updates"][st.name] = rec
                flags.add("waiting" if "waiting" in upstream else "dependency")
                continue
            if st.blocking_gap:
                gap = st.blocking_gap(view)
                if gap:
                    rec = {**rec, "status": "waiting", "reason": gap["text"], "gap_id": gap["gap_id"]}
                    stages_state[st.name] = out["updates"][st.name] = rec
                    out["gaps"].append({**gap, "route": route})
                    flags.add("waiting")
                    continue
            partial = rec["status"] == "stale" and st.partial is not None and bool(rec.get("affected")) \
                and view.out(st.name) is not None
            inputs = st.partial(view, set(rec["affected"])) if partial else st.build(view)
            if inputs is None:
                rec = {**rec, "status": "done" if partial else "skipped",
                       "reason": "no affected inputs" if partial else "not applicable to this case"}
                stages_state[st.name] = out["updates"][st.name] = rec
                continue
            spec = self.registry.get(st.tool)
            if st.tool == "evidence.search":
                inputs["max_rewrites"] = max(0, min(int(inputs.get("max_rewrites", 2)), ledger.remaining()["rewrites"]))
            h = action_hash(st.tool, inputs, f"{job['snapshot_digest']}:r{revision}", getattr(spec, "version", ""))
            if not ledger.remember(h):
                rec = {**rec, "status": "no_progress", "reason": "same action without new information"}
                stages_state[st.name] = out["updates"][st.name] = rec
                flags.add("no_progress")
                break
            try:
                ledger.charge_calls(1, note=f"{route}:{st.tool}")
            except BudgetExceeded:
                rec = {**rec, "status": "budget", "reason": "tool-call limit reached before this stage"}
                stages_state[st.name] = out["updates"][st.name] = rec
                flags.add("budget")
                break
            ctx = ToolContext(run_id=run_id, revision=revision, as_of=job["as_of"], case=job["case"],
                              records=job["records"], snapshot_digest=job["snapshot_digest"], events=events,
                              put_artifact=put, get_artifact=get, now=self.clock.now_str, purpose=job["purpose"],
                              tenant_id=job["tenant_id"], route=route)
            result = self.gateway.execute(token=job["token"], task=job["task"], tool=st.tool, inputs=inputs,
                                          ctx=ctx, actor=f"agent:{ROUTES[route]['agent']}")
            rid = f"RES-{run_id}-{self.store.next_counter(f'res:{run_id}')}"
            self.store.kv_set(f"result:{rid}", {**result, "result_id": rid, "route": route, "inputs": inputs,
                                                "partial": partial})
            out["calls"].append({"result_id": rid, "tool": st.tool, "stage": st.name, "ok": result["ok"],
                                 "duration_ms": result["duration_ms"], "partial": partial, "route": route,
                                 "error": result.get("error"), "at": result["executed_at"],
                                 "refs": referenced_artifacts(inputs)})
            if not result["ok"]:
                rec = {**rec, "status": "failed", "tool": st.tool, "error": result["error"], "result_id": rid}
                stages_state[st.name] = out["updates"][st.name] = rec
                flags.add("tool_failure")
                continue
            output = result["output"]
            if partial and st.merge is not None:
                output = st.merge(view.out(st.name) or {}, output, set(rec["affected"]))
            if st.tool == "evidence.search":
                for _ in output.get("rewrites", []):
                    try:
                        ledger.charge_rewrite(note=f"{route}:query rewrite")
                    except BudgetExceeded:
                        break
            consumed = sorted(set(referenced_artifacts(inputs)) | (set(rec.get("consumed", [])) if partial else set()))
            rec = {"status": "done", "tool": st.tool, "version": result["version"], "label": result["label"],
                   "result_id": rid, "revision": revision, "consumed": consumed, "partial": partial,
                   "recomputed_for": sorted(rec.get("affected", [])) if partial else [],
                   "duration_ms": result["duration_ms"]}
            stages_state[st.name] = out["updates"][st.name] = rec
            view.outputs[st.name] = output
            out["outputs"][st.name] = output
        for status in ("budget", "no_progress", "waiting", "tool_failure", "dependency"):
            if status in flags:
                out["stopped"] = status
                break
        out["view_outputs"] = view.outputs
        return out

    def _merge(self, run: dict, jobs: list[dict], results: list[dict], ledger: BudgetLedger) -> None:
        # Budget: the calls were made whatever happens to their results.
        run["budget"]["used"] = {k: max(run["budget"]["used"].get(k, 0), ledger.used.get(k, 0)) for k in
                                 set(run["budget"]["used"]) | set(ledger.used)}
        run["budget"]["action_hashes"] = sorted(set(run["budget"]["action_hashes"]) | set(ledger.state["action_hashes"]))
        run["budget"]["history"] = ledger.state["history"]
        if ledger.state.get("exhausted"):
            run["budget"]["exhausted"] = ledger.state["exhausted"]
        n_calls = sum(len(r["calls"]) for r in results)
        run["stats"]["tool_calls"] = run["stats"].get("tool_calls", 0) + n_calls
        if run["rounds"]:
            run["rounds"][-1]["calls"] = n_calls
        for job, res in zip(jobs, results):
            for c in res["calls"]:
                run["tool_calls"].append({**c, "revision": job["revision"], "task_id": job["task"]["task_id"]})
            if job["route"] == "R7" and (run.get("preview_revoked_at") or
                                         run["state"] in (S.ESCALATE.value, S.CANCELLED.value)):
                self._purge_route(run, "R7", "result arrived after withdrawal")
            if job["revision"] != run["revision"] or run["state"] != S.RUNNING.value or run.get("preview_revoked_at"):
                run["quarantine"].append({
                    "task_id": job["task"]["task_id"], "route": job["route"], "revision": job["revision"],
                    "current_revision": run["revision"], "result_ids": [c["result_id"] for c in res["calls"]],
                    "at": self.clock.now_str(), "reason": "late result for a superseded revision or a stopped run"})
                self._trace(run, "check_results", f"{job['route']}: {len(res['calls'])} late result(s) from revision "
                                                  f"{job['revision']} quarantined")
                continue
            br = run["branches"][job["route"]]
            for name, rec in res["updates"].items():
                br["stages"][name] = rec
            for name, output in res["outputs"].items():
                self.store.kv_set(f"out:{run['run_id']}:{job['route']}:{name}", {"revision": run["revision"],
                                                                                 "output": output})
            br["status"] = {"budget": "budget", "tool_failure": "failed", "dependency": "failed",
                            "waiting": "waiting", "no_progress": "no_progress"}.get(res["stopped"] or "", "done")
            br["calls"] = br.get("calls", 0) + len(res["calls"])
            self._trace(run, "check_results", f"{job['route']}: {len(res['calls'])} call(s)"
                        + (f", stopped: {res['stopped']}" if res["stopped"] else ", complete"))
            # findings from the specialist (proposed only)
            view = self._branch_view(run, job["route"], job["records"])
            f = findings_for(view)
            run["findings"][job["route"]] = f
            self._sync_gaps(run, job["route"], f["gaps"] + res["gaps"])
            if f["alerts"]:
                self._escalate(run, [RiskFinding(rule_id=a["rule_id"], category="flap_compromise",
                                                 severity=a["severity"], matched="; ".join(a["reasons"]),
                                                 source=a["ref"], description="Bedside flap check",
                                                 details={"reasons": a["reasons"]}) for a in f["alerts"]],
                               source=f"{job['route']} flap.monitor", lang=run["lang"],
                               observed_at=f["alerts"][-1]["event_at"])
                return
        if any(run["branches"][r]["status"] == "budget" for r in run["routes"]):
            self._budget_stop(run, "tool-call limit reached")
        tool_fail = [r for r in run["routes"] if run["branches"][r]["status"] == "failed"]
        if tool_fail and run["state"] == S.RUNNING.value:
            self._trace(run, "check_results", f"tool failure in {', '.join(tool_fail)}; the reviewer will flag it")

    def _sync_gaps(self, run: dict, route: str, gaps: list[dict]) -> None:
        current = {g["gap_id"] for g in gaps}
        for gid, g in list(run["gaps"].items()):
            if g["route"] == route and g["status"] in ("open", "asked") and gid not in current:
                g["status"] = "resolved"
                g["resolved_at"] = self.clock.now_str()
        for g in gaps:
            existing = run["gaps"].get(g["gap_id"])
            if existing and existing["status"] in ("answered", "declined", "resolved"):
                continue
            if existing:
                existing.update({k: v for k, v in g.items() if k not in ("status",)})
            else:
                run["gaps"][g["gap_id"]] = {**g, "route": route, "status": "open", "raised_at": self.clock.now_str(),
                                            "revision": run["revision"]}

    # -- pause, ask, stop ---------------------------------------------------------------------------
    def _ask(self, run: dict, proposal: dict, rnd: dict) -> None:
        qs = []
        for q in proposal["questions"]:
            g = run["gaps"][q["gap_id"]]
            g["status"] = "asked"
            g["asked_at"] = self.clock.now_str()
            qs.append({"gap_id": g["gap_id"], "text": g["text"], "options": g.get("options", []),
                       "audience": g.get("audience"), "ref": g.get("ref"), "type": g["type"]})
        rnd["questions"] = qs
        retake = any(q["type"] in RISK_GAP_TYPES for q in qs)
        self._transition(run, S.RETAKE if retake else S.NEED_INPUT, "; ".join(q["text"] for q in qs))
        self._trace(run, "pause_input", " | ".join(q["text"] for q in qs), round_no=rnd["n"])

    def _pause_for_input(self, run: dict, view: dict) -> None:
        asked = [g for g in view["open_gaps"] if g["asked"]]
        retake = any(g["type"] in RISK_GAP_TYPES for g in asked)
        self._transition(run, S.RETAKE if retake else S.NEED_INPUT, "waiting for: " +
                         "; ".join(g["text"] for g in asked))
        self._trace(run, "pause_input", "waiting (no round used)")

    def _budget_stop(self, run: dict, reason: str) -> None:
        if run["state"] == S.BUDGET_STOP.value:
            return
        self._transition(run, S.BUDGET_STOP, reason)
        self._trace(run, "stop", f"budget stop: {reason}")

    def _block(self, run: dict, reason: str) -> None:
        for b in run["branches"].values():
            if b["status"] in ("pending", "running", "stale", "waiting"):
                b["status"] = "cancelled"
                b["note"] = "authorization lapsed"
        for t in run["tasks"].values():
            if t["status"] == "active":
                t["status"] = "revoked"
        self._transition(run, S.BLOCKED_AUTH, reason)
        self._trace(run, "stop", f"blocked: {reason}")

    def _escalate(self, run: dict, findings: list[RiskFinding], *, source: str, lang: str,
                  observed_at: Optional[str] = None) -> dict:
        esc = self.escalations.raise_alert(tenant_id=run["tenant_id"], case_ref=run["case_ref"],
                                           run_id=run["run_id"], findings=findings, source=source, lang=lang,
                                           observed_at=observed_at)
        # Hold the case lock while invalidating all sibling drafts, including other conversations.
        for other in self.store.list_runs(tenant_id=run["tenant_id"], case_ref=run["case_ref"], limit=-1):
            if (other["run_id"] == run["run_id"] or other["state"] in (
                    S.CANCELLED.value, S.RELEASED.value, S.REJECTED.value, S.ESCALATE.value)):
                continue
            other["draft"] = None
            for task in other["tasks"].values():
                if task["status"] == "active":
                    task["status"] = "cancelled"
            self._transition(other, S.CANCELLED, "case escalated; fresh authorization required")
            self._save(other, "cancelled")
        if run["state"] in (S.RELEASED.value, S.REJECTED.value, S.CANCELLED.value):
            # A red flag sent to a run that has closed: the alert is the case's, the closed run's record is left as
            # it is, and any new work needs a new run (see _refuse_batch).
            return esc
        if esc["escalation_id"] not in run["escalations"]:
            run["escalations"].append(esc["escalation_id"])
        run["guidance"] = esc["guidance"]
        cancelled = []
        for r, b in run["branches"].items():
            if b["status"] in ("pending", "running", "stale", "waiting"):
                b["status"] = "cancelled"
                b["note"] = "cancelled by escalation"
                cancelled.append(r)
        suppressed = []
        for r in run["routes"]:
            if r == "R7" and run["findings"].get(r, {}).get("claims"):
                run["findings"][r]["suppressed"] = True
                suppressed.append(r)
        run["draft"] = None
        for t in run["tasks"].values():
            if t["status"] == "active":
                t["status"] = "cancelled"
        if run["state"] != S.ESCALATE.value:
            self._transition(run, S.ESCALATE, f"risk rule fired ({', '.join(f.rule_id for f in findings)}); "
                                              f"escalation {esc['escalation_id']}")
        self._trace(run, "escalate", f"{esc['escalation_id']} → {esc.get('primary')} "
                                     f"(deadline {esc['ack_deadline'][11:16]}); cancelled {cancelled or 'none'}"
                    + (f"; suppressed {suppressed}" if suppressed else ""))
        return esc

    def on_escalation_resolved(self, esc: dict) -> None:
        for run_id in esc.get("run_ids", []):
            with self.store.run_lock(run_id):
                run = self.store.get_run(run_id)
                if run and run["state"] not in (S.RELEASED.value, S.REJECTED.value, S.CANCELLED.value):
                    self._transition(run, S.CANCELLED, f"escalation {esc['escalation_id']} resolved by "
                                                       f"{esc['resolved_by']}; reconfirm purpose and authorization "
                                                       f"before any new work (never resumed automatically)")
                    self._trace(run, "stop", "cancelled after escalation resolution")
                    self._save(run, "cancelled")

    # -- verify, merge and submit -------------------------------------------------------------------
    def _route_claims(self, run: dict, route: str) -> list[dict]:
        f = run["findings"].get(route) or {}
        if f.get("suppressed"):
            return []
        return [copy.deepcopy(c) for c in f.get("claims", [])]

    def _all_outputs(self, run: dict) -> dict[str, dict[str, dict]]:
        outs: dict[str, dict[str, dict]] = {}
        for r in run["routes"]:
            outs[r] = {}
            for name, st in run["branches"][r]["stages"].items():
                if st.get("status") == "done":
                    o = self.store.kv_get(f"out:{run['run_id']}:{r}:{name}")
                    if o is not None:
                        outs[r][name] = o["output"]
        return outs

    def _known_ids(self, outputs: dict) -> set[str]:
        ids: set[str] = set()

        def walk(v: Any) -> None:
            if isinstance(v, dict):
                for x in v.values():
                    walk(x)
            elif isinstance(v, list):
                for x in v:
                    walk(x)
            elif isinstance(v, str) and ID_PATTERN.match(v):
                ids.add(v)

        walk(outputs)
        return ids

    def _verify_and_submit(self, run: dict, case: Optional[dict]) -> None:
        case = case or {"case_ref": run["case_ref"]}
        records = {r["ref"]: r for r in self.records_for(run["case_ref"])}
        snap_refs = {r["ref"] for r in run["snapshot"]["records"]}
        records = {k: v for k, v in records.items() if k in snap_refs}
        claims = [c for r in run["routes"] for c in self._route_claims(run, r)]
        self._trace(run, "verify_merge", f"{len(claims)} proposed finding(s) from {len(run['routes'])} branch(es)")
        try:
            interp = self.draft_model.interpret(run=run, claims=claims, records=records)
        except Exception as exc:  # noqa: BLE001
            interp = []
            run["models"]["draft"]["fallback"] = {"active": "offline-draft", "reason": type(exc).__name__}
            self._trace(run, "verify_merge", f"draft model unavailable ({type(exc).__name__}); none added")
        if interp:
            self._trace(run, "verify_merge", f"draft model proposed {len(interp)} interpretation(s)")
        claims += interp
        review = self._review(run, claims, records)
        run["claims"], run["review"] = claims, review
        caught = [r for r in review["removed"] if r.get("origin") == "draft_model"]
        self._trace(run, "verify_merge", f"reviewer: {review['counts']}; removed {len(review['removed'])}"
                    + (f" (caught {len(caught)} draft overreach)" if caught else ""))
        draft = self.writer.write(run=run, case=case, claims=claims, review=review, findings=run["findings"])
        draft["version"] = 1
        run["draft"] = draft
        if review["decision"] == "review_required":
            run["issues"] = review["issues"]
            self._transition(run, S.REVIEW_REQUIRED, "; ".join(i["text"] for i in review["issues"])[:400])
            self._trace(run, "submit_review", f"{len(review['issues'])} issue(s) for the reviewer to resolve")
        else:
            self._transition(run, S.PENDING_APPROVAL, f"draft bound to {run['snapshot']['snapshot_id']} "
                                                      f"(revision {run['revision']})")
            self._trace(run, "submit_review", f"draft {draft['digest'][:19]}… bound to snapshot; awaiting signature")

    def _review(self, run: dict, claims: list[dict], records: dict) -> dict:
        outputs = self._all_outputs(run)
        reviewer = IndependentReviewer(kg=self.kg, kb=self.kb)
        stage_status = {r: run["branches"][r]["stages"] for r in run["routes"]}
        reviewer.prepare(run=run, snapshot=run["snapshot"], records=records, outputs=outputs,
                         stage_status=stage_status, known_ids=self._known_ids(outputs) | set(records))
        review = reviewer.review(claims)
        status_map = {"supports": ClaimStatus.SUPPORTED.value, "contradicts": ClaimStatus.CONTRADICTED.value,
                      "insufficient": ClaimStatus.INSUFFICIENT.value}
        for c in claims:
            v = review["verdicts"][c["claim_id"]]
            c["status"] = status_map[v["stance"]]
            c["review"] = {"stance": v["stance"], "reasons": v["reasons"]}
        return review

    def _checked_draft(self, run: dict) -> dict:
        refs = {r["ref"] for r in run["snapshot"]["records"]}
        records = {r["ref"]: r for r in self.records_for(run["case_ref"]) if r["ref"] in refs}
        review = self._review(run, run["claims"], records)
        # Retain adjudications only for the same conflict under the same frozen evidence.
        resolved = {i["issue_id"]: i for i in run["issues"] if i["status"] == "resolved"}
        if review["inputs_digest"] == run["review"]["inputs_digest"]:
            for issue in review["issues"]:
                old = resolved.get(issue["issue_id"])
                if old and issue["text"] == old["text"]:
                    issue.update(old)
        run["issues"] = review["issues"]
        run["review"] = review
        return self.writer.write(run=run, case=self.cases(run["case_ref"]), claims=run["claims"],
                                 review=review, findings=run["findings"])

    def _redraft(self, run: dict, edits: list[dict], principal: Principal) -> dict:
        by_id = {c["claim_id"]: c for c in run["claims"]}
        for e in edits:
            claim = by_id[e["claim_id"]]
            by = {"by": principal.user_id, "at": self.clock.now_str()}
            mark = {"edited": True, "action": e["action"], **by}
            if e["action"] == "annotate":
                mark["note"] = {**by, "text": e["text"].strip(), "reason": e["reason"].strip()}
            claim["clinician"] = mark
        draft = self._checked_draft(run)
        draft["version"] = run["draft"].get("version", 1) + 1
        return draft

    # =========================================================================================
    # events (answers, corrections, new data, withdrawal, risk) — POST /v1/runs/{id}/events
    # =========================================================================================
    def append_events(self, run_id: str, principal: Principal, events: list[dict], *,
                      expected_revision: Optional[int], advance: bool = True) -> tuple[int, dict]:
        with self.store.run_lock(run_id):
            run = self.store.get_run(run_id)
            if run is None or run["tenant_id"] != principal.tenant_id:
                return 404, {"error": "not_found"}
            if self._access_problem(principal, self.cases(run["case_ref"])):
                return 403, {"error": "forbidden"}
            if not isinstance(events, list) or not events:
                return 400, {"error": "no_events"}
            for ev in events:
                if not isinstance(ev, dict) or not isinstance(ev.get("payload", {}), dict):
                    return 400, {"error": "invalid_event"}
                ok, why = self.policy.can_append_event(principal, run, ev.get("type", ""))
                if not ok:
                    return 403, {"error": "forbidden", "reason": why}
            ids = [str(ev.get("event_id") or "") for ev in events]
            if not all(ids):
                return 400, {"error": "event_id_required", "detail": "each event needs a client-generated event_id"}
            stored = {i: e for i in dict.fromkeys(ids) if (e := self.store.get_event(i))}
            if (len(stored) == len(ids) and len(set(ids)) == len(ids)
                    and all(e["run_id"] == run_id for e in stored.values())):
                return 200, {"duplicate": True, "event_ids": ids, "run": self.public(run)}
            status, refusal = self._batch_problem(run, principal, events, ids, stored, expected_revision)
            if status:
                return self._refuse_batch(run, principal, [ev for ev, i in zip(events, ids) if i not in stored],
                                          status, refusal)
            withdrawing = any(ev["type"] == "withdrawal" for ev in events)
            if withdrawing:
                with self.store.transaction():
                    applied = self._apply_events(run, principal, events)
                    self._save(run, "events", in_tx=True)
            else:
                applied = self._apply_events(run, principal, events)
                self._save(run, "events")
            resp_run = run
        if advance and resp_run["state"] == S.RUNNING.value:
            resp_run = self.advance(run_id)
        return 200, {"applied": applied, "run": self.public(resp_run)}

    def _batch_problem(self, run: dict, principal: Principal, events: list[dict], ids: list[str],
                       stored: dict[str, dict], expected_revision: Optional[int]) -> tuple[int, dict]:
        """Why an authorized batch cannot be applied as a whole, as (status, body); (0, {}) when it can."""
        for ev in events:
            if ev.get("type") == "answer":
                answer = ev.get("payload") or {}
                gap = run["gaps"].get(answer.get("gap_id"))
                if (not gap or gap.get("type") == "region_confirm" or
                        answer.get("ref", gap.get("ref")) != gap.get("ref")):
                    return 400, {"error": "answer_gap_mismatch"}
                if gap.get("audience") == "clinician" and principal.role not in ("surgeon", "followup_staff"):
                    return 403, {"error": "clinician_answer_required"}
            poly = (ev.get("payload") or {}).get("polygon") if ev.get("type") == "region_confirm" else None
            if poly is not None and not preview_tools.valid_polygon(poly):
                return 400, {"error": "invalid_payload",
                             "detail": "polygon must be 3 to 24 [x, y] points inside the photograph"}
        if len(set(ids)) != len(ids):
            return 409, {"error": "duplicate_event_in_batch"}
        if any(e["run_id"] != run["run_id"] for e in stored.values()):
            return 409, {"error": "event_id_conflict"}
        if stored:
            return 409, {"error": "partial_duplicate", "event_ids": [i for i in ids if i in stored]}
        if expected_revision is not None and int(expected_revision) != run["revision"]:
            return 409, {"error": "stale_revision", "current_revision": run["revision"]}
        withdrawing = any(ev["type"] == "withdrawal" for ev in events)
        if withdrawing and (len(events) != 1 or (events[0].get("payload") or {}).get(
                "scope", "image_generation") not in ("image_generation", "all")):
            return 400, {"error": "submit_image_withdrawal_separately"}
        if not withdrawing and run["state"] in (S.RELEASED.value, S.REJECTED.value, S.CANCELLED.value):
            return 409, {"error": "run_closed", "state": run["state"]}
        return 0, {}

    def _refuse_batch(self, run: dict, principal: Principal, events: list[dict], status: int,
                      body: dict) -> tuple[int, dict]:
        """Refuse a batch without dropping a red flag in it.

        The batch is not applied, but its messages, flags and bedside observations are still scanned. A risk
        statement raises the alert, or joins the open one, before the refusal goes back. This matters most for a run
        that has closed: an alert cancels every other run on the case, so a later report can arrive at a closed run."""
        findings = [f for ev in events for f in self._event_risk(ev.get("type", ""), ev.get("payload") or {})]
        if not findings:
            return status, body
        closed = run["state"] in (S.RELEASED.value, S.REJECTED.value, S.CANCELLED.value)
        esc = self._escalate(run, findings, source=f"event (batch refused: {body.get('error')})", lang=run["lang"])
        if not closed:
            self._save(run, "escalated")
        self.store.audit(action="event.refused_risk_raised", actor=principal.user_id, tenant_id=run["tenant_id"],
                         run_id=run["run_id"], case_ref=run["case_ref"],
                         detail={"error": body.get("error"), "escalation_id": esc["escalation_id"],
                                 "rules": [f.rule_id for f in findings],
                                 "event_ids": [str(ev.get("event_id")) for ev in events]})
        return status, dict(body, escalation_id=esc["escalation_id"], guidance=esc["guidance"])

    @staticmethod
    def _event_risk(et: str, payload: dict) -> list[RiskFinding]:
        """The risk statements one event carries, scanned the same way whether or not the event is applied."""
        if et == "observation":
            obs = payload.get("observation") or {k: v for k, v in payload.items() if k != "title"}
            return scan_observation(obs) if isinstance(obs, dict) else []
        if et in ("message", "risk_flag"):
            text = str(payload.get("text", ""))
            found = scan_text(text, source=et) if text else []
            if et == "risk_flag":
                found.append(preset_flag(et, str(payload.get("note", ""))))
            return found
        return []

    def _apply_events(self, run: dict, principal: Principal, events: list[dict]) -> list[dict]:
        applied: list[dict] = []
        touched: list[tuple[str, Optional[str], Optional[str]]] = []   # (event type, ref, record kind)
        risk: list[RiskFinding] = []
        for ev in events:
            et, payload = ev["type"], dict(ev.get("payload") or {})
            note = ""
            if et == "answer":
                g = run["gaps"].get(payload.get("gap_id"))
                if g is None:
                    note = "unknown gap"
                else:
                    value = payload.get("value")
                    if payload.get("skip") or (isinstance(value, dict) and value.get("skip")):
                        g["status"] = "declined"
                        note = "declined; the affected conclusion stays withheld"
                    else:
                        if not isinstance(value, dict) or not value:
                            value = self._parse_option(payload.get("option") or (value if isinstance(value, str)
                                                                                  else ""))
                        payload["value"] = value
                        payload["ref"] = g.get("ref")
                        g["status"], g["answer"] = "answered", value
                        touched.append(("answer", g.get("ref"), None))
                        note = f"answered {g['gap_id']}"
                    g["answered_by"], g["answered_at"] = principal.user_id, self.clock.now_str()
            elif et == "landmark_edit":
                touched.append(("landmark_edit", payload.get("ref"), None))
                note = f"{len(payload.get('landmarks') or {})} landmark(s) moved on {payload.get('ref')}"
            elif et == "region_confirm":
                touched.append(("region_confirm", payload.get("ref"), None))
                for g in run["gaps"].values():
                    if g["type"] == "region_confirm" and g.get("ref") == payload.get("ref") \
                            and g["status"] in ("open", "asked"):
                        g["status"], g["answered_by"] = "answered", principal.user_id
                note = f"region '{payload.get('region')}' confirmed"
            elif et == "trainee_action":
                touched.append(("trainee_action", None, None))
                for g in run["gaps"].values():
                    if g["type"] == "trainee_attempt" and g["status"] in ("open", "asked"):
                        g["status"], g["answered_by"] = "answered", principal.user_id
                note = "attempt recorded"
            elif et == "data":
                rec = self._register_record(run, principal, payload)
                payload = {"ref": rec["ref"], "kind": rec["kind"], "view": rec.get("view"),
                           "site_id": rec.get("site_id"), "replaces": payload.get("replaces")}
                touched.append(("data", rec["ref"], rec["kind"]))
                self._close_retake_gaps(run, rec, principal, payload.get("replaces"))
                vis = try_parse_ts(rec.get("first_seen_at"))
                if vis and vis > parse_ts(run["as_of"]):
                    run["as_of"] = rec["first_seen_at"]
                note = f"new {rec['kind']} {rec['ref']}"
            elif et == "observation":
                obs = payload.get("observation") or {k: v for k, v in payload.items() if k != "title"}
                risk += self._event_risk(et, payload)
                rec = self._register_record(run, principal, {"kind": "observation", "payload": obs,
                                                             "title": payload.get("title", "Bedside check")})
                payload = {"ref": rec["ref"], "observation": obs}
                touched.append(("data", rec["ref"], "observation"))
                vis = try_parse_ts(rec.get("first_seen_at"))
                if vis and vis > parse_ts(run["as_of"]):
                    run["as_of"] = rec["first_seen_at"]
                note = f"observation {rec['ref']}"
            elif et in ("message", "risk_flag"):
                found = self._event_risk(et, payload)
                risk += found
                note = f"{len(found)} risk finding(s)" if found else "recorded"
            elif et == "withdrawal":
                # "all" is a legacy R7 event (all previews), not a general data erasure request.
                note = self.withdraw_previews(principal, run["case_ref"], current=run)
            elif et == "cancel":
                note = "cancelled"
            elif et == "rescope":
                BudgetLedger(run["budget"]).rescope(extra_rounds=int(payload.get("extra_rounds", 0)),
                                                    extra_calls=int(payload.get("extra_calls", 0)),
                                                    extra_rewrites=int(payload.get("extra_rewrites", 0)))
                note = "budget extended"
            elif et == "issue_resolution":
                note = self._resolve_issue(run, principal, payload)
            elif et == "reconfirm":
                note = "access re-verified"
            row = self.store.append_event(event_id=ev["event_id"], run_id=run["run_id"], type=et,
                                          actor=principal.user_id, revision=run["revision"], payload=payload)
            run["events_applied"].append(ev["event_id"])
            applied.append({"event_id": ev["event_id"], "type": et, "note": note, "seq": (row or {}).get("seq")})
            self.store.audit(action=f"event.{et}", actor=principal.user_id, tenant_id=run["tenant_id"],
                             run_id=run["run_id"], case_ref=run["case_ref"],
                             detail={"event_id": ev["event_id"], "note": note})
        types = {e["type"] for e in events}
        if risk:
            self._escalate(run, risk, source="event", lang=run["lang"])
            return applied
        if "cancel" in types:
            if run["state"] != S.CANCELLED.value:
                self._transition(run, S.CANCELLED, f"cancelled by {principal.user_id}")
            return applied
        if run["state"] in (S.CANCELLED.value, S.ESCALATE.value):
            return applied
        if "reconfirm" in types and run["state"] == S.BLOCKED_AUTH.value:
            d = self.policy.recheck(run, self.cases(run["case_ref"]))
            if not d.allowed:
                applied[-1]["note"] = "still blocked: " + "; ".join(d.reasons)
                return applied
            for r in run["routes"]:
                if run["branches"][r]["status"] == "cancelled":
                    run["branches"][r]["status"] = "pending"
                    run["branches"][r]["stages"] = {}
            touched.append(("reconfirm", None, None))
        if "rescope" in types and run["state"] == S.BUDGET_STOP.value:
            for r in run["routes"]:
                if run["branches"][r]["status"] in ("budget", "no_progress"):
                    run["branches"][r]["status"] = "pending"
                    for st in run["branches"][r]["stages"].values():
                        if st.get("status") in ("budget", "no_progress", "blocked"):
                            st["status"] = "pending"
            self._transition(run, S.RUNNING, f"rescoped by {principal.user_id}")
        if touched:
            self._new_revision(run, touched)
        elif "issue_resolution" in types and run["state"] == S.REVIEW_REQUIRED.value:
            if any(i["status"] == "resolved" for i in run["issues"]):
                version = run["draft"]["version"]
                run["draft"] = self._checked_draft(run)
                run["draft"]["version"] = version + 1
            if all(i["status"] == "resolved" for i in run["issues"]):
                self._transition(run, S.PENDING_APPROVAL, "all review issues resolved with recorded reasons")
                self._trace(run, "submit_review", "issues resolved; awaiting signature")
        elif run["state"] in (S.NEED_INPUT.value, S.RETAKE.value) and \
                not any(g["status"] == "asked" for g in run["gaps"].values()):
            self._transition(run, S.RUNNING, "questions answered or declined")
        return applied

    def _close_retake_gaps(self, run: dict, rec: dict, principal: Principal, replaces: Optional[str]) -> None:
        if rec["kind"] != "photo":
            return
        allrecs = {r["ref"]: r for r in self.records_for(run["case_ref"])}
        for g in run["gaps"].values():
            if g["type"] != "retake" or g["status"] not in ("open", "asked"):
                continue
            old = allrecs.get(g.get("ref") or "", {})
            same = (replaces and replaces == g.get("ref")) or \
                (old.get("site_id") and old.get("site_id") == rec.get("site_id")) or \
                (not old.get("site_id") and old.get("view") == rec.get("view") and old.get("phase") == rec.get("phase"))
            if same:
                g.update(status="answered", answered_by=principal.user_id, answered_at=self.clock.now_str(),
                         answer={"replacement": rec["ref"]})

    @staticmethod
    def _parse_option(option: str) -> dict:
        o = (option or "").lower()
        side = {"not mirrored, right side": "right", "not mirrored, left side": "left"}.get(o.strip())
        return {"mirrored": "no" if side else "yes" if o.strip() == "mirrored" else "unknown",
                "side": side, "option": option}

    def _register_record(self, run: dict, principal: Principal, payload: dict) -> dict:
        n = self.store.next_counter(f"rec:{run['case_ref']}")
        kind = payload.get("kind", "photo")
        now = self.clock.now_str()
        rec = {"ref": payload.get("ref") or f"{run['case_ref']}-UPLOAD-{n:02d}", "case_ref": run["case_ref"],
               "tenant_id": run["tenant_id"], "kind": kind, "title": payload.get("title", f"Uploaded {kind}"),
               "label": payload.get("label", "measured" if kind in ("photo", "observation") else kind),
               "view": payload.get("view"), "phase": payload.get("phase"), "site_id": payload.get("site_id"),
               "event_at": payload.get("event_at") or now, "first_seen_at": now, "recorded_at": now,
               "submitted_at": now, "version": 1, "identifiable": True,
               "source": {"type": "upload", "by": principal.user_id,
                          "verified": principal.role not in (Role.PATIENT.value, Role.PROXY.value)},
               "meta": payload.get("meta") or {}, "payload": payload.get("payload") or {}}
        if not rec["ref"].startswith(run["case_ref"] + "-"):
            rec["ref"] = f"{run['case_ref']}-{rec['ref']}"
        self.store.put_case_record(rec)
        return rec

    def withdraw_previews(self, principal: Principal, case_ref: str, current: Optional[dict] = None) -> str:
        """One revocation boundary for chat and events, including already signed illustrations."""
        tenant = principal.tenant_id
        with self.store.case_lock(tenant, case_ref), self.store.transaction():
            case = self.cases(case_ref)
            if (self._access_problem(principal, case) or not case or
                    principal.role not in ("patient", "proxy", "surgeon")):
                raise ValueError("not authorized to withdraw previews")
            now = self.clock.now_str()
            override = self.store.kv_get(f"case:{case_ref}") or {}
            consents = copy.deepcopy(case.get("consents") or {})
            previous = consents.get("image_generation") or {}
            consents["image_generation"] = {"status": "withdrawn", "recorded_at": now, "by": principal.user_id,
                                            "version": previous.get("version", 0) + 1}
            self.store.kv_set(f"case:{case_ref}", {**override, "consents": consents})
            total = 0
            for saved in self.store.list_runs(case_ref=case_ref, tenant_id=tenant, limit=-1):
                run = current if current and saved["run_id"] == current["run_id"] else saved
                if "R7" not in run["branches"] or run.get("preview_revoked_at"):
                    continue
                run["preview_revoked_at"] = now
                run.setdefault("withdrawals", []).append({"at": now, "scope": "image_generation",
                                                         "by": principal.user_id})
                total += self._purge_route(run, "R7", "consent for image generation withdrawn")
                self.store.revoke_previews(run["run_id"])
                run["claims"] = [c for c in run["claims"] if c["route"] != "R7"]
                for task in run["tasks"].values():
                    if task["route"] == "R7":
                        task["status"] = "revoked"
                for gap in run["gaps"].values():
                    if gap["route"] == "R7":
                        gap["status"] = "withdrawn"
                run["branches"]["R7"]["status"] = "cancelled"
                if run["state"] not in (S.RELEASED.value, S.REJECTED.value, S.CANCELLED.value, S.ESCALATE.value):
                    run["draft"] = None
                    self._transition(run, S.CANCELLED, "image generation consent withdrawn")
                if run is not current:
                    self._save(run, "withdrawal", in_tx=True)
            self.store.audit(action="consent.withdrawn", actor=principal.user_id, tenant_id=tenant,
                             case_ref=case_ref, detail={"scope": "image_generation", "purged": total,
                                                       "channel": "event" if current else "conversation"})
            return f"consent withdrawn; {total} stored preview item(s) deleted"

    def _purge_route(self, run: dict, route: str, reason: str) -> int:
        """Delete a route's stored outputs, tool results and artifacts, leaving tombstones for the audit trail."""
        rid, n = run["run_id"], 0
        tomb = {"purged": True, "purge_reason": reason, "purged_at": self.clock.now_str(), "route": route,
                "run_id": rid}
        for k in self.store.kv_keys(f"out:{rid}:{route}:"):
            self.store.kv_set(k, {**tomb, "revision": run["revision"], "output": None})
            n += 1
        for k in self.store.kv_keys(f"artifact:ART-{rid}-"):
            a = self.store.kv_get(k) or {}
            if a.get("route") == route and not a.get("purged"):
                keep = {x: a.get(x) for x in ("artifact_id", "kind", "tenant_id", "case_ref", "revision")}
                self.store.kv_set(k, {**keep, **tomb, "data": None})
                n += 1
        for k in self.store.kv_keys(f"result:RES-{rid}-"):
            r = self.store.kv_get(k) or {}
            if not r.get("purged") and r.get("route") == route:
                keep = {x: r.get(x) for x in ("result_id", "tool", "version", "task_id", "executed_at", "ok")}
                self.store.kv_set(k, {**keep, **tomb, "output": None})
                n += 1
        f = run["findings"].get(route)
        if f:
            run["findings"][route] = {"suppressed": True, "purged": True, "claims": []}
        return n

    def _resolve_issue(self, run: dict, principal: Principal, payload: dict) -> str:
        if run["state"] != S.REVIEW_REQUIRED.value:
            return "rejected: not in review"
        reason = payload.get("reason")
        reason = reason.strip() if isinstance(reason, str) else ""
        if not reason:
            return "rejected: a reason is required"
        for i in run["issues"]:
            if i["issue_id"] == payload.get("issue_id"):
                i.update(status="resolved", resolved_by=principal.user_id, resolved_at=self.clock.now_str(),
                         resolution=reason, outcome=payload.get("outcome", "accepted"))
                return f"{i['issue_id']} resolved"
        return "unknown issue"

    # Which tools read each kind of clinician input (see ToolContext).
    EVENT_TOOLS = {"answer": {"photo.qc"}, "landmark_edit": {"rhino.landmarks"},
                   "region_confirm": {"preview.generate"}, "trainee_action": {"tutor.stage"}}

    def _route_records(self, run: dict, route: str) -> dict[str, dict]:
        kinds = ROUTE_ARTIFACT_KINDS.get(route, set())
        snap = {r["ref"] for r in run["snapshot"]["records"] if r.get("kind") in kinds}
        return {r["ref"]: r for r in self.records_for(run["case_ref"]) if r["ref"] in snap}

    @staticmethod
    def _affected_by(sd: Any, view: BranchView, new_data: dict[str, Optional[str]]) -> set[str]:
        """New records a stage would read: those its rebuilt inputs reference (falling back to record kinds)."""
        try:
            inputs = sd.build(view)
        except Exception:
            inputs = None
        if inputs:
            refs = set(referenced_artifacts(inputs))
            if refs:
                return {ref for ref in new_data if ref in refs}
        return {ref for ref, kind in new_data.items() if not sd.reads or kind in sd.reads}

    def _new_revision(self, run: dict, touched: list[tuple[str, Optional[str], Optional[str]]]) -> None:
        """New material or a correction: new snapshot revision; recompute only what it affects."""
        old = run["revision"]
        before = {r["ref"]: digest(r) for r in run["snapshot"]["records"]}
        run["revision"] = old + 1
        run["snapshot"] = self._snapshot(run, self._creator(run), self.cases(run["case_ref"]))
        # New material = records uploaded with the events, plus records that became visible or changed at the
        # new cutoff (late arrivals, corrections).
        new_records = {r["ref"]: r.get("kind") for r in run["snapshot"]["records"]
                       if before.get(r["ref"]) != digest(r)}
        new_records.update({ref: kind for (et, ref, kind) in touched if et == "data" and ref})
        summary: dict[str, list[str]] = {}
        retained: list[str] = []
        for r in run["routes"]:
            br = run["branches"][r]
            if br["status"] == "cancelled":
                continue
            kinds = ROUTE_ARTIFACT_KINDS.get(r, set())
            view = self._branch_view(run, r, self._route_records(run, r))
            defs = stages_for(view)
            new_data = {ref: kind for ref, kind in new_records.items() if kind in kinds}
            reconfirm = any(et == "reconfirm" for et, _, _ in touched)
            stale: dict[str, set[str]] = {}
            route_touched = bool(new_data) or reconfirm
            for sd in defs:
                st = br["stages"].get(sd.name)
                direct: set[str] = set()
                for et, ref, _kind in touched:
                    if sd.tool in self.EVENT_TOOLS.get(et, set()):
                        consumed = set((st or {}).get("consumed", []))
                        if ref is None or ref in consumed or (st or {}).get("status") in ("waiting", "blocked"):
                            direct.add(ref or "*")
                    if et in sd.stale_on:
                        direct.add(ref or "*")
                if new_data:
                    direct |= self._affected_by(sd, view, new_data)
                if reconfirm:
                    direct.add("*")
                upstream = set().union(*(stale[d] for d in sd.depends if d in stale)) if \
                    any(d in stale for d in sd.depends) else set()
                if st is None:
                    if direct or upstream:
                        route_touched = True
                    continue  # never ran: it will run when the branch runs
                if st.get("status") in ("waiting", "blocked", "failed", "no_progress", "budget") and \
                        (direct or upstream or route_touched):
                    direct.add("*")
                hit = direct | upstream
                if hit:
                    stale[sd.name] = hit
                    route_touched = True
                    st["status"] = "stale"
                    st["affected"] = [] if "*" in hit else sorted(hit)
            if route_touched:
                br["status"] = "stale"
                summary[r] = list(stale) or ["(new stages)"]
            elif br["status"] in ("done", "failed", "waiting"):
                retained.append(r)
        for t in run["tasks"].values():
            if t["status"] == "active":
                t["status"] = "superseded"
        run["draft"], run["review"], run["claims"], run["issues"] = None, None, [], []
        if run["state"] != S.RUNNING.value:
            self._transition(run, S.RUNNING, f"revision {old} → {run['revision']}")
        parts = [f"{r}: {', '.join(v)}" for r, v in summary.items()]
        self._trace(run, "check_case", f"revision {old} → {run['revision']} (snapshot {run['snapshot']['snapshot_id']}); "
                    f"recompute {'; '.join(parts) or 'nothing'}"
                    + (f"; retain {', '.join(retained)}" if retained else "")
                    + f"; drafts, approvals and late results tied to revision {old} are discarded")

    # =========================================================================================
    # API integration: task envelopes, tool calls through the gateway, external results
    # =========================================================================================
    def submit_task(self, principal: Principal, envelope: dict) -> tuple[int, dict]:
        """POST /v1/tasks: effective tools = user rights ∩ institutional policy ∩ task ∩ resource grants."""
        # The tenant named in the envelope must match the caller's (taken from the identity service, never from
        # the client); role, admin and permission claims are removed and recorded.
        claimed_tenant = envelope.get("tenant_id")
        envelope, stripped = strip_claimed_privileges(dict(envelope))
        stripped = [k for k in stripped if k != "tenant_id"]
        run = self.store.get_run(str(envelope.get("run_id", "")))
        if run is None or run["tenant_id"] != principal.tenant_id or \
                (claimed_tenant is not None and claimed_tenant != principal.tenant_id):
            return 404, {"error": "run_not_found"}
        if envelope.get("case_ref") != run["case_ref"] or envelope.get("purpose") != run["purpose"]:
            return 409, {"error": "envelope_mismatch", "detail": "case and purpose must match the run"}
        if int(envelope.get("revision", -1)) != run["revision"]:
            return 409, {"error": "stale_revision", "current_revision": run["revision"]}
        route = envelope.get("route")
        if route not in run["routes"]:
            return 403, {"error": "route_not_in_run"}
        if run["state"] in (S.ESCALATE.value, S.BLOCKED_AUTH.value, S.CANCELLED.value, S.RELEASED.value,
                            S.REJECTED.value):
            return 409, {"error": "run_not_accepting_tasks", "state": run["state"]}
        if len(run["tasks"]) >= self.session_limits.max_tasks_per_run:
            return 429, {"error": "session_limit", "reason": "too many tasks for this run"}
        with self.store.run_lock(run["run_id"]):
            run = self.store.get_run(run["run_id"])
            if not self._task_allowed(run, principal, route) or run["revision"] != int(envelope["revision"]):
                return 409, {"error": "task_no_longer_permitted"}
            case = self.cases(run["case_ref"]) or {}
            grants = self.policy.tool_grants(principal=principal, route=route, purpose=run["purpose"],
                                             requested_tools=list(envelope.get("allowed_tools") or []),
                                             registry=self.registry,
                                             artifact_refs=list(envelope.get("artifact_refs") or []),
                                             snapshot=run["snapshot"], case=case)
            n = self.store.next_counter(f"xtask:{run['run_id']}")
            task_id = f"TASK-{run['run_id']}-{route}-x{n}"
            budget = envelope.get("budget") or {}
            task = {"task_id": task_id, "run_id": run["run_id"], "tenant_id": run["tenant_id"],
                    "case_ref": run["case_ref"], "purpose": run["purpose"], "revision": run["revision"],
                    "as_of": run["as_of"], "route": route, "allowed_tools": grants["allowed_tools"],
                    "artifact_refs": grants["artifact_refs"],
                    "budget": {k: min(int(budget.get(k, run["budget"]["limits"][k])), run["budget"]["limits"][k])
                               for k in ("max_rounds", "max_calls", "max_rewrites")},
                    "snapshot_id": run["snapshot"]["snapshot_id"], "status": "active", "external": True,
                    "issued_to": principal.user_id, "issued_at": self.clock.now_str(),
                    "denied_tools": grants["denied_tools"], "denied_artifacts": grants["denied_artifacts"],
                    "requested_as_of": envelope.get("as_of"), "stripped_claims": stripped}
            token = self.signer.issue(task_id=task_id, run_id=run["run_id"], revision=run["revision"],
                                      tools=grants["allowed_tools"], artifacts=grants["artifact_refs"], ttl_minutes=15)
            task["token_expires_at"] = token["expires_at"]
            self.store.kv_set(f"token:{task_id}", token)
            run["tasks"][task_id] = task
            self.store.audit(action="task.issued", actor=principal.user_id, tenant_id=run["tenant_id"],
                             run_id=run["run_id"], detail={"task_id": task_id, "tools": grants["allowed_tools"],
                                                           "denied": grants["denied_tools"]})
            self._save(run, "task")
        return 201, {"task": task, "token": token}

    def _task_allowed(self, run: dict, principal: Principal, route: str) -> bool:
        case = self.cases(run["case_ref"])
        if not case or self._access_problem(principal, case) or case.get("risk_flags"):
            return False
        return (route in run["routes"] and run["state"] not in (S.RELEASED.value, S.ESCALATE.value,
                S.REJECTED.value, S.BLOCKED_AUTH.value, S.CANCELLED.value)
                and not self.escalations.for_case(run["tenant_id"], run["case_ref"])
                and route in self.policy.recheck(run, case).effective_routes)

    def task_call(self, principal: Principal, task_id: str, tool: str, inputs: dict, token: dict) -> tuple[int, dict]:
        with self.store.run_lock(self._run_id_of(task_id) or "-"):
            return self._task_call(principal, task_id, tool, inputs, token)

    def _task_call(self, principal: Principal, task_id: str, tool: str, inputs: dict, token: dict) -> tuple[int, dict]:
        run = self._run_for_task(task_id)
        if run is None or run["tenant_id"] != principal.tenant_id:
            return 404, {"error": "task_not_found"}
        task = run["tasks"][task_id]
        if not self._task_allowed(run, principal, task["route"]) or task.get("issued_to") != principal.user_id:
            return 409, {"error": "task_no_longer_permitted"}
        if task["status"] != "active" or task["revision"] != run["revision"]:
            return 409, {"error": "task_not_active", "status": task["status"], "current_revision": run["revision"]}
        ledger = BudgetLedger(run["budget"])
        if not ledger.can_call():
            return 429, {"error": "budget_exhausted", "budget": ledger.summary()}
        allrecs = {r["ref"]: r for r in self.records_for(run["case_ref"])}
        records = {ref: allrecs[ref] for ref in task["artifact_refs"] if ref in allrecs}
        ctx = ToolContext(run_id=run["run_id"], revision=run["revision"], as_of=run["as_of"],
                          case=self.cases(run["case_ref"]) or {}, records=records,
                          snapshot_digest=run["snapshot"]["digest"], events=self._applied_events(run),
                          put_artifact=None, get_artifact=None, now=self.clock.now_str, purpose=run["purpose"],
                          tenant_id=run["tenant_id"], route=task["route"])
        with self.store.run_lock(run["run_id"]):
            run = self.store.get_run(run["run_id"])
            BudgetLedger(run["budget"]).charge_calls(1, note=f"external:{tool}")
            self._save(run, "external_call")
        result = self.gateway.execute(token=token, task=task, tool=tool, inputs=inputs, ctx=ctx,
                                      actor=principal.user_id)
        return (200 if result["ok"] else 422), result

    def submit_task_result(self, principal: Principal, task_id: str, body: dict) -> tuple[int, dict]:
        """An external worker posts a result; results for a superseded revision are quarantined."""
        with self.store.run_lock(self._run_id_of(task_id) or "-"):
            run = self._run_for_task(task_id)
            if run is None or run["tenant_id"] != principal.tenant_id:
                return 404, {"error": "task_not_found"}
            task = run["tasks"][task_id]
            rev = int(body.get("revision", task["revision"]))
            if rev != run["revision"] or task["status"] != "active":
                q = {"task_id": task_id, "route": task["route"], "revision": rev, "current_revision": run["revision"],
                     "tool": body.get("tool"), "at": self.clock.now_str(), "submitted_by": principal.user_id,
                     "result_digest": digest(body.get("result")), "reason": "late result for a superseded revision"}
                run["quarantine"].append(q)
                self._trace(run, "check_results", f"late {body.get('tool')} result for revision {rev} quarantined")
                self._save(run, "quarantine")
                return 409, {"error": "stale_revision", "quarantined": True, "current_revision": run["revision"]}
            if not self._task_allowed(run, principal, task["route"]) or task.get("issued_to") != principal.user_id:
                return 409, {"error": "task_no_longer_permitted"}
            counter_key = "res:" + run["run_id"]
            rid = f"RES-{run['run_id']}-{self.store.next_counter(counter_key)}"
            self.store.kv_set(f"result:{rid}", {"external": True, "task_id": task_id, "body": body,
                                                "run_id": run["run_id"], "route": task["route"]})
            task.setdefault("external_results", []).append(rid)
            self._save(run, "external_result")
            return 202, {"accepted": True, "result_id": rid,
                         "note": "External results are recorded for review; only the supervisor merges findings."}

    def _run_id_of(self, task_id: str) -> Optional[str]:
        m = re.match(r"^TASK-(RUN-.+)-R\d-(r\d+|x\d+)$", task_id)
        return m.group(1) if m else None

    def _run_for_task(self, task_id: str) -> Optional[dict]:
        rid = self._run_id_of(task_id)
        run = self.store.get_run(rid) if rid else None
        if run is None or task_id not in run["tasks"]:
            return None
        return run

    # =========================================================================================
    # review and decisions
    # =========================================================================================
    def review_packet(self, run_id: str, principal: Principal) -> tuple[int, dict]:
        run = self.store.get_run(run_id)
        if run is None or run["tenant_id"] != principal.tenant_id or not principal.has_case(run["case_ref"]):
            return 404, {"error": "not_found"}
        if principal.role not in (Role.SURGEON.value, Role.FOLLOWUP_STAFF.value, Role.TRAINEE.value,
                                  Role.RESEARCHER.value, Role.QUALITY_OPS.value):
            return 403, {"error": "forbidden", "reason": "review packets are for clinical staff"}
        return 200, self.approvals.packet(run, run.get("claims", []))

    def decide(self, run_id: str, principal: Principal, body: dict) -> tuple[int, dict]:
        with self.store.run_lock(run_id):
            run = self.store.get_run(run_id)
            if run is None or run["tenant_id"] != principal.tenant_id:
                return 404, {"error": "not_found"}
            before = run["state"]

            def refuse(status: int, error: dict) -> tuple[int, dict]:
                # A refused signature is audited like any other decision, whichever check refused it.
                self.store.audit(action="decision.refused", actor=principal.user_id, tenant_id=run["tenant_id"],
                                 run_id=run_id, case_ref=run["case_ref"],
                                 detail={"status": status, "error": error.get("error")})
                return status, error

            if body.get("decision") in ("approve", "edit") and before == S.PENDING_APPROVAL.value:
                ok, why = self.policy.can_sign(principal, run)
                if not ok:
                    return refuse(403, {"error": "forbidden", "reason": why})
                if self.escalations.for_case(run["tenant_id"], run["case_ref"]):
                    return refuse(409, {"error": "active_escalation"})
                case = self.cases(run["case_ref"])
                decision = self.policy.recheck(run, case)
                if not decision.allowed or set(run["routes"]) != set(decision.effective_routes):
                    return refuse(403, {"error": "authorization_changed"})
                if (case or {}).get("risk_flags"):
                    return refuse(409, {"error": "case_risk_flag"})
                refs = {r["ref"]: r["digest"] for r in run["snapshot"]["records"]}
                current = {r["ref"]: digest(r) for r in self.records_for(run["case_ref"]) if r["ref"] in refs}
                if current != refs:
                    return refuse(409, {"error": "evidence_changed"})
                original = {c["claim_id"]: c for route in run["routes"] for c in self._route_claims(run, route)}
                for claim in run["claims"]:
                    if claim.get("origin") == "draft_model":
                        continue
                    source = original.get(claim["claim_id"])
                    if not source or any(source.get(key) != claim.get(key)
                                         for key in ("text", "details", "unit", "value", "sources", "label", "route")):
                        return refuse(409, {"error": "finding_changed"})
                if body["decision"] == "approve":
                    check = copy.deepcopy(run)
                    rebuilt = self._checked_draft(check)
                    rebuilt["version"] = run["draft"].get("version", 1)
                    if (digest(rebuilt) != digest(run["draft"]) or
                            check["review"]["inputs_digest"] != run["review"]["inputs_digest"] or
                            any(i["status"] != "resolved" for i in check["issues"])):
                        return refuse(409, {"error": "review_changed",
                                            "reason": "Recheck the evidence and rebuild the draft."})
            status, resp, changed = self.approvals.decide(run, principal, body, run.get("claims", []))
            if changed and run["state"] != before:
                done = {"approve": "approved", "reject": "rejected"}.get(body.get("decision"), body.get("decision"))
                run["history"].append({"at": self.clock.now_str(), "from": before, "to": run["state"],
                                       "reason": f"{done} by {principal.user_id}", "revision": run["revision"]})
                run["state_reason"] = f"{done} by {principal.user_id}"
                self._publish(run, "run.state", {"from": before, "to": run["state"]})
            if changed:
                with self.store.transaction():
                    entries = run.pop("_outbox_pending", [])
                    if entries:
                        self.approvals.write_outbox(entries)
                        self._trace(run, "release", f"signed by {principal.user_id}; outbox: "
                                                    f"{', '.join(e['destination'] for e in entries)}")
                    elif run["state"] == S.REJECTED.value:
                        self._trace(run, "stop", f"rejected by {principal.user_id}")
                    else:
                        self._trace(run, "submit_review", f"edited by {principal.user_id}; new digest to approve")
                    self.store.audit(action=f"decision.{body.get('decision')}", actor=principal.user_id,
                                     tenant_id=run["tenant_id"], run_id=run_id, case_ref=run["case_ref"],
                                     detail={"status": status, "revision": run["revision"]})
                    self._save(run, "decision", in_tx=True)
                    resp_run = run
            else:
                self.store.audit(action="decision.refused", actor=principal.user_id, tenant_id=run["tenant_id"],
                                 run_id=run_id, case_ref=run["case_ref"],
                                 detail={"status": status, "error": resp.get("error")})
                resp_run = run
        if changed and resp_run["state"] == S.RELEASED.value:
            resp["dispatch"] = self.approvals.dispatch()
        resp["run"] = self.public(self.store.get_run(run_id))
        return status, resp

    # =========================================================================================
    # persistence, state and views
    # =========================================================================================
    def _transition(self, run: dict, to: RunState, reason: str) -> None:
        frm = run["state"]
        if to.value not in ALLOWED.get(frm, set()):
            raise TransitionError(f"{frm} → {to.value} not allowed")
        run["history"].append({"at": self.clock.now_str(), "from": frm, "to": to.value, "reason": reason,
                               "revision": run["revision"]})
        run["state"], run["state_reason"] = to.value, reason
        self._publish(run, "run.state", {"from": frm, "to": to.value, "reason": reason})

    def _trace(self, run: dict, node: str, detail: str, round_no: Optional[int] = None) -> None:
        item = {"seq": len(run["trace"]) + 1, "at": self.clock.now_str(), "node": node, "detail": detail,
                "round": round_no if round_no is not None else len(run["rounds"]), "revision": run["revision"],
                "state": run["state"]}
        run["trace"].append(item)
        if len(run["trace"]) > 400:
            run["trace"] = run["trace"][-400:]
        self._publish(run, "run.trace", item)

    def _save(self, run: dict, node: str, in_tx: bool = False) -> None:
        if in_tx:
            self.store.save_run(run)
            self.store.checkpoint(run, node)
        else:
            with self.store.transaction():
                self.store.save_run(run)
                self.store.checkpoint(run, node)
        self._publish(run, "run.saved", {"node": node, "state": run["state"], "revision": run["revision"]})

    def _publish(self, run: dict, kind: str, data: Optional[dict] = None) -> None:
        if self.bus is not None:
            self.bus.publish(run["run_id"], kind, data or {"state": run["state"], "revision": run["revision"]})

    def public(self, run: Optional[dict]) -> Optional[dict]:
        if run is None:
            return None
        out = {k: v for k, v in run.items() if not k.startswith("_")}
        out["budget_summary"] = BudgetLedger(copy.deepcopy(run["budget"])).summary()
        out["state_info"] = STATE_INFO.get(run["state"], {})
        out["open_questions"] = [g for g in run["gaps"].values() if g["status"] == "asked"]
        return out

    def results(self, run_id: str) -> dict:
        run = self.store.get_run(run_id)
        if run is None:
            return {}
        return {"run_id": run_id, "revision": run["revision"], "outputs": self._all_outputs(run),
                "stages": {r: run["branches"][r]["stages"] for r in run["routes"] if r in run["branches"]}}

    def get_artifact(self, artifact_id: str, principal: Principal) -> Optional[dict]:
        a = self.store.kv_get(f"artifact:{artifact_id}")
        if not a or a.get("tenant_id") != principal.tenant_id or not principal.has_case(a.get("case_ref", "")):
            return None
        return a

    def get_result(self, result_id: str, principal: Principal) -> Optional[dict]:
        r = self.store.kv_get(f"result:{result_id}")
        if not r:
            return None
        run = self.store.get_run(r.get("run_id") or "")
        if run is None or run["tenant_id"] != principal.tenant_id:
            return None
        return r

    def recover(self, run_id: str) -> dict:
        """Restart at the last valid checkpoint (digest verified)."""
        cp = self.store.last_checkpoint(run_id)
        if cp is None:
            raise KeyError(run_id)
        if digest(cp["data"]) != cp["digest"]:
            raise ValueError("checkpoint digest mismatch")
        return cp
