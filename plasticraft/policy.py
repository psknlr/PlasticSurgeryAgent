"""Policy service: server-side rules that allow, deny, pause or route work.

These decisions follow rules outside the model. The planner (rule-based or an LLM) can only
*propose*; every proposal passes through :meth:`PolicyService.validate_proposal`, and every
tool call through :meth:`PolicyService.tool_grants` (user rights ∩ institutional policy ∩
task ∩ resource grants).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .domain import (MEASUREMENT_STORE_LABELS, PATHWAY_DEPLOYMENT, ROUTES, DataLabel, Principal,
                     Role)
from .identity import IdentityService
from .util import Clock, parse_ts

ROLE_PURPOSES: dict[str, set[str]] = {
    Role.PATIENT.value: {"followup", "patient_education", "aesthetic_preview"},
    Role.PROXY.value: {"followup", "patient_education"},
    Role.FOLLOWUP_STAFF.value: {"followup"},
    Role.SURGEON.value: {"preop_review", "followup", "simulation_research", "research", "teaching",
                         "patient_education", "aesthetic_preview", "quality_improvement"},
    Role.RESEARCHER.value: {"simulation_research", "research"},
    Role.QUALITY_OPS.value: {"quality_improvement"},
    Role.TRAINEE.value: {"teaching"},
}

# Which routes each role may start runs for.
ROLE_ROUTES: dict[str, set[str]] = {
    Role.PATIENT.value: {"R6", "R7"},
    Role.PROXY.value: {"R6"},
    Role.FOLLOWUP_STAFF.value: {"R1", "R2", "R4"},
    Role.SURGEON.value: {"R1", "R2", "R3", "R4", "R5", "R6", "R7"},
    Role.RESEARCHER.value: {"R3", "R5", "R6"},
    Role.QUALITY_OPS.value: set(),
    Role.TRAINEE.value: {"R6"},
}

# Tools a role's runs may ever use (user rights component of the intersection).
ROLE_TOOLS: dict[str, Optional[set[str]]] = {
    Role.SURGEON.value: None,  # no role-level restriction
    Role.FOLLOWUP_STAFF.value: {"photo.qc", "timeline.build", "questionnaire.score", "wound.segment",
                                "wound.measure", "wound.compare", "flap.monitor", "rhino.landmarks",
                                "rhino.measure", "rhino.align", "motion.segment", "motion.measure",
                                "evidence.search", "evidence.exceptions", "kg.query"},
    Role.PATIENT.value: {"photo.qc", "preview.region", "preview.generate", "preview.review", "evidence.search",
                         "evidence.exceptions", "kg.query"},
    Role.PROXY.value: {"evidence.search", "evidence.exceptions", "kg.query"},
    Role.RESEARCHER.value: {"twin.geometry", "twin.simulate", "twin.sensitivity", "twin.calibrate",
                            "breast.surface", "breast.simulate", "questionnaire.score",
                            "evidence.search", "evidence.exceptions", "kg.query"},
    Role.TRAINEE.value: {"tutor.stage", "evidence.search", "evidence.exceptions", "kg.query"},
    Role.QUALITY_OPS.value: set(),
}

# Minimum-necessary data per route: which record kinds a branch may receive.
ROUTE_ARTIFACT_KINDS: dict[str, set[str]] = {
    "R1": {"photo", "questionnaire", "procedure"},
    "R2": {"photo", "visit", "questionnaire", "observation", "doppler", "procedure"},
    "R3": {"mesh", "scan", "procedure"},
    "R4": {"video"},
    "R5": {"mesh", "questionnaire"},
    "R6": set(),          # abstract, de-identified question only; no patient assets
    "R7": {"photo"},
}

SIGNER_ROLES = {Role.SURGEON.value}
ESCALATION_RESOLVER_ROLES = {Role.SURGEON.value}
EVENT_ROLES: dict[str, set[str]] = {
    "answer": {"surgeon", "followup_staff", "patient", "proxy", "trainee"},
    "landmark_edit": {"surgeon"},
    "data": {"surgeon", "followup_staff", "patient", "proxy"},
    "observation": {"surgeon", "followup_staff"},
    "risk_flag": {"surgeon", "followup_staff", "patient", "proxy", "quality_ops"},
    "withdrawal": {"patient", "proxy", "surgeon"},
    "rescope": {"surgeon"},
    "region_confirm": {"surgeon", "followup_staff"},
    "issue_resolution": {"surgeon"},
    "message": {"surgeon", "followup_staff", "patient", "proxy", "trainee", "researcher"},
    "trainee_action": {"trainee"},
    "reconfirm": {"surgeon"},
    "cancel": {"surgeon", "quality_ops"},
}


@dataclass
class PolicyDecision:
    allowed: bool
    reasons: list[str] = field(default_factory=list)
    effective_routes: list[str] = field(default_factory=list)
    denied_routes: dict[str, str] = field(default_factory=dict)
    environment: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {"allowed": self.allowed, "reasons": self.reasons,
                "effective_routes": self.effective_routes, "denied_routes": self.denied_routes,
                "environment": self.environment}


class PolicyService:
    def __init__(self, identity: IdentityService, clock: Optional[Clock] = None,
                 pathway_override: Optional[Callable[[str, str], Optional[str]]] = None):
        self.identity = identity
        self.clock = clock or identity.clock
        self._override = pathway_override or (lambda tenant, route: None)

    # -- pathways ---------------------------------------------------------------------------
    def pathway_status(self, tenant_id: str, route: str) -> str:
        override = self._override(tenant_id, route)
        if override:
            return override
        env = self.identity.environment(tenant_id)
        return PATHWAY_DEPLOYMENT.get(env, {}).get(route, "disabled")

    def route_runnable(self, tenant_id: str, route: str) -> tuple[bool, str]:
        status = self.pathway_status(tenant_id, route)
        if status in ("enabled", "pilot"):
            return True, status
        if status == "research_only":
            return False, "pathway not validated for this environment (research environments only)"
        if status == "suspended":
            return False, "pathway suspended by quality and operations"
        return False, f"pathway {status}"

    # -- runs -------------------------------------------------------------------------------
    def authorize_run(self, principal: Principal, case: Optional[dict], purpose: str,
                      routes: list[str], as_of: Optional[str] = None) -> PolicyDecision:
        env = self.identity.environment(principal.tenant_id)
        d = PolicyDecision(False, environment=env)
        if not principal.verified:
            d.reasons.append("identity not verified")
            return d
        if not self.identity.is_active(principal.user_id):
            d.reasons.append("authorization lapsed or revoked")
            return d
        if case is None:
            d.reasons.append("case not found or not accessible")
            return d
        if case.get("tenant_id") != principal.tenant_id:
            # Do not reveal anything about other institutions' cases.
            d.reasons.append("case not found or not accessible")
            return d
        if not principal.has_case(case["case_ref"]):
            d.reasons.append("no grant for this case")
            return d
        if principal.role in (Role.PATIENT.value, Role.PROXY.value):
            owner = case.get("patient_user")
            if principal.role == Role.PATIENT.value and owner != principal.user_id:
                d.reasons.append("patients may only access their own case")
                return d
            if principal.role == Role.PROXY.value and principal.proxy_for != owner:
                d.reasons.append("proxy authority does not cover this patient")
                return d
        if purpose not in ROLE_PURPOSES.get(principal.role, set()) or purpose not in principal.purposes:
            d.reasons.append(f"purpose '{purpose}' not permitted for this user")
            return d
        consent_ok, consent_reason = self.consent_ok(case, purpose)
        if not consent_ok:
            d.reasons.append(consent_reason)
            return d
        if principal.role == Role.RESEARCHER.value and not case.get("research_approved"):
            d.reasons.append("case is not in an approved research snapshot")
            return d
        if principal.role == Role.TRAINEE.value and not case.get("teaching_case"):
            d.reasons.append("trainees may only use approved teaching cases")
            return d
        if as_of is not None:
            try:
                if parse_ts(as_of) > self.clock.now():
                    d.reasons.append("decision cutoff is in the future")
                    return d
            except ValueError:
                d.reasons.append("decision cutoff is not a valid timestamp")
                return d
        allowed_routes = ROLE_ROUTES.get(principal.role, set())
        for r in routes:
            if r not in ROUTES:
                d.denied_routes[r] = "unknown route"
                continue
            if r not in allowed_routes:
                d.denied_routes[r] = "route not permitted for this role"
                continue
            if purpose not in ROUTES[r]["purposes"]:
                d.denied_routes[r] = f"route does not serve purpose '{purpose}'"
                continue
            ok, why = self.route_runnable(principal.tenant_id, r)
            if not ok:
                d.denied_routes[r] = why
                continue
            if r == "R7":
                ok, why = self.consent_ok(case, "image_generation")
                if not ok:
                    d.denied_routes[r] = why
                    continue
            d.effective_routes.append(r)
        if not d.effective_routes:
            d.reasons.append("no permitted route for this request")
            return d
        d.allowed = True
        return d

    def consent_ok(self, case: dict, purpose: str) -> tuple[bool, str]:
        needs = {"aesthetic_preview": "image_generation", "image_generation": "image_generation",
                 "research": "research", "simulation_research": "research"}
        key = needs.get(purpose)
        if key is None:
            return True, "no separate consent required"
        consent = (case.get("consents") or {}).get(key)
        if not consent or consent.get("status") != "granted":
            status = (consent or {}).get("status", "absent")
            return False, f"consent for {key.replace('_', ' ')} is {status}"
        return True, "consent granted"

    def recheck(self, run: dict, case: Optional[dict]) -> PolicyDecision:
        """Re-verify access before each round and on resumption."""
        principal = self.identity.user(run["created_by"])
        if principal is None:
            return PolicyDecision(False, ["creator no longer exists"])
        d = self.authorize_run(principal, case, run["purpose"], run["routes"], None)
        if d.allowed:
            lost = [r for r in run["routes"] if r not in d.effective_routes]
            if lost:
                d.reasons.append("routes no longer permitted: " + ", ".join(lost))
        return d

    # -- records and tools --------------------------------------------------------------------
    def record_permitted(self, principal: Principal, case: dict, record: dict, purpose: str) -> bool:
        if record.get("tenant_id", case.get("tenant_id")) != principal.tenant_id:
            return False
        if principal.research_deidentified_only and record.get("identifiable", False):
            return False
        if record.get("withdrawn"):
            return False
        if record.get("restricted_to_roles") and principal.role not in record["restricted_to_roles"]:
            return False
        return True

    def tool_grants(self, *, principal: Principal, route: str, purpose: str,
                    requested_tools: list[str], registry: Any, artifact_refs: list[str],
                    snapshot: dict, case: dict) -> dict[str, Any]:
        """Effective tools = requested ∩ user rights ∩ institutional policy ∩ task ∩ resources."""
        allowed, denied = [], {}
        role_tools = ROLE_TOOLS.get(principal.role, set())
        route_tools = set(ROUTES.get(route, {}).get("tools", []))
        for t in requested_tools:
            spec = registry.get(t) if registry is not None else None
            if spec is None:
                denied[t] = "unknown tool"
            elif role_tools is not None and t not in role_tools:
                denied[t] = "not permitted by user rights"
            elif t not in route_tools:
                denied[t] = "not part of this task's route"
            elif not registry.is_enabled(t):
                denied[t] = f"tool disabled: {registry.status(t)}"
            elif purpose not in spec.permitted_uses:
                denied[t] = f"tool not approved for purpose '{purpose}'"
            else:
                allowed.append(t)
        snap_refs = {r["ref"]: r for r in snapshot.get("records", [])}
        kinds = ROUTE_ARTIFACT_KINDS.get(route, set())
        art_ok, art_denied = [], {}
        for ref in artifact_refs:
            rec = snap_refs.get(ref)
            if rec is None:
                art_denied[ref] = "not in the frozen snapshot (other case, later record or not permitted)"
            elif rec.get("kind") not in kinds:
                art_denied[ref] = f"route {route} may not receive {rec.get('kind')} records"
            elif not ref.startswith(case["case_ref"] + "-"):
                art_denied[ref] = "artifact belongs to another case"
            else:
                art_ok.append(ref)
        return {"allowed_tools": allowed, "denied_tools": denied,
                "artifact_refs": art_ok, "denied_artifacts": art_denied}

    # -- signatures and escalation -----------------------------------------------------------
    def can_sign(self, principal: Principal, run: dict) -> tuple[bool, str]:
        if principal.role not in SIGNER_ROLES:
            return False, "only the responsible clinician can sign a clinical judgment"
        if principal.tenant_id != run["tenant_id"]:
            return False, "signer belongs to another institution"
        if not principal.has_case(run["case_ref"]):
            return False, "signer has no grant for this case"
        if not self.identity.is_active(principal.user_id):
            return False, "signer authorization lapsed"
        return True, "ok"

    def can_resolve_escalation(self, principal: Principal, escalation: dict) -> tuple[bool, str]:
        if principal.user_id.startswith("model:") or principal.user_id.startswith("system:"):
            return False, "the model cannot clear an escalation flag"
        if principal.role not in ESCALATION_RESOLVER_ROLES:
            return False, "only the responsible clinician can accept or resolve an escalation"
        if principal.tenant_id != escalation["tenant_id"]:
            return False, "responder belongs to another institution"
        recipients = {d["recipient"] for d in escalation.get("deliveries", [])}
        recipients |= set(escalation.get("named_recipients", []))
        if principal.user_id not in recipients and not principal.oncall:
            return False, "not a named recipient for this escalation"
        return True, "ok"

    def can_append_event(self, principal: Principal, run: dict, event_type: str) -> tuple[bool, str]:
        roles = EVENT_ROLES.get(event_type)
        if roles is None:
            return False, f"unknown event type '{event_type}'"
        if principal.role not in roles:
            return False, f"role '{principal.role}' may not submit '{event_type}' events"
        if principal.tenant_id != run["tenant_id"] or not principal.has_case(run["case_ref"]):
            return False, "no access to this run"
        return True, "ok"

    # -- planner proposals -------------------------------------------------------------------
    def validate_proposal(self, proposal: dict, *, run: dict, pending_routes: list[str],
                          open_gaps: dict[str, dict], asked: set[str],
                          ready_to_submit: bool, max_branches: int) -> tuple[bool, str]:
        action = proposal.get("action")
        if action == "delegate":
            branches = proposal.get("branches") or []
            if not branches:
                return False, "delegate without branches"
            if len(branches) > max_branches:
                return False, f"more than {max_branches} concurrent branches"
            seen = set()
            for b in branches:
                r = b.get("route")
                if r not in run["routes"]:
                    return False, f"route {r} not in this run"
                if r in seen:
                    return False, f"duplicate branch for {r}"
                if r not in pending_routes:
                    return False, f"route {r} has no pending work"
                seen.add(r)
            return True, "ok"
        if action == "ask":
            qs = proposal.get("questions") or []
            if not qs or len(qs) > 2:
                return False, "ask one or two questions"
            for q in qs:
                gid = q.get("gap_id")
                if gid not in open_gaps:
                    return False, f"question does not address a known gap ({gid})"
                if gid in asked:
                    return False, f"gap {gid} was already asked"
            return True, "ok"
        if action == "verify_and_submit":
            if not ready_to_submit:
                return False, "work is still pending; cannot submit"
            return True, "ok"
        if action in ("narrow", "stop"):
            return True, "ok"
        return False, f"unknown action '{action}'"

    # -- data labels ---------------------------------------------------------------------------
    def measurement_store_admit(self, item: dict) -> tuple[bool, str]:
        label = item.get("label")
        if label not in MEASUREMENT_STORE_LABELS:
            return False, f"label '{label}' cannot enter a measurement store"
        if item.get("generated") or item.get("synthetic_content"):
            return False, "generated content cannot become a measured finding"
        if item.get("tool") in {"preview.generate", "breast.simulate", "twin.simulate"}:
            return False, "simulation or preview output cannot become a measured finding"
        return True, "ok"


def label_is_generated(label: Optional[str]) -> bool:
    return label in (DataLabel.SIMULATION.value, DataLabel.GENERATED_PREVIEW.value)
