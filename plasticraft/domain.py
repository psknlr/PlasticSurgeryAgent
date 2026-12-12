"""Domain vocabulary shared by every layer: states, roles, purposes, routes, labels.

Records that cross a boundary (task envelopes, tool results, claims, evidence cards)
are plain JSON-compatible dicts so they can be persisted, digested, validated against the
contracts and served by the API without translation layers. The helpers below build them
with consistent fields.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Optional


class StrEnum(str, Enum):
    def __str__(self) -> str:  # pragma: no cover - cosmetic
        return self.value


class RunState(StrEnum):
    """Workflow states from the design (page 5) plus lifecycle bookends."""

    CREATED = "CREATED"
    RUNNING = "RUNNING"
    BLOCKED_AUTH = "BLOCKED_AUTH"
    ESCALATE = "ESCALATE"
    NEED_INPUT = "NEED_INPUT"
    RETAKE = "RETAKE"
    BUDGET_STOP = "BUDGET_STOP"
    REVIEW_REQUIRED = "REVIEW_REQUIRED"
    PENDING_APPROVAL = "PENDING_APPROVAL"
    RELEASED = "RELEASED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"


INTERRUPT_STATES = {
    RunState.BLOCKED_AUTH, RunState.ESCALATE, RunState.NEED_INPUT, RunState.RETAKE,
    RunState.BUDGET_STOP, RunState.REVIEW_REQUIRED, RunState.PENDING_APPROVAL,
}
TERMINAL_STATES = {RunState.RELEASED, RunState.REJECTED, RunState.CANCELLED}

STATE_INFO: dict[str, dict[str, str]] = {
    "BLOCKED_AUTH": {
        "trigger": "Identity, institution, purpose or authorization fails a check. Access denied and the reason recorded.",
        "resume": "Verify access again and create a snapshot under the new authorization.",
    },
    "ESCALATE": {
        "trigger": "A risk rule fired or the need for human triage remains unclear. Generation and routine advice are suspended.",
        "resume": "The responsible person accepts and resolves the case. The model cannot clear the flag.",
    },
    "NEED_INPUT": {
        "trigger": "Key information is missing. A short question was asked.",
        "resume": "Repeat quality checks on the new material and discard affected conclusions.",
    },
    "RETAKE": {
        "trigger": "An image is unusable. Precise instructions for a new image were given.",
        "resume": "Repeat quality checks on the new material and discard affected conclusions.",
    },
    "BUDGET_STOP": {
        "trigger": "The task reached a limit. Completed work and unresolved gaps are shown.",
        "resume": "Authorized staff rescope the task or take over.",
    },
    "REVIEW_REQUIRED": {
        "trigger": "Sources conflict, a tool failed or the input falls outside the validated scope.",
        "resume": "The reviewer resolves each issue and records the reason.",
    },
    "PENDING_APPROVAL": {
        "trigger": "Required checks passed. Display or write-back awaits approval.",
        "resume": "Verify the signer, content digest and current version before release.",
    },
    "RELEASED": {"trigger": "Signed and released through the outbox.", "resume": "-"},
    "REJECTED": {"trigger": "The clinician rejected the draft.", "resume": "Start a new run."},
    "CANCELLED": {"trigger": "Work was cancelled (escalation, withdrawal or staff action).",
                  "resume": "Reconfirm purpose and authorization, then start a new run."},
}


class Role(StrEnum):
    PATIENT = "patient"
    PROXY = "proxy"
    FOLLOWUP_STAFF = "followup_staff"
    SURGEON = "surgeon"
    RESEARCHER = "researcher"
    QUALITY_OPS = "quality_ops"
    TRAINEE = "trainee"


CLINICAL_ROLES = {Role.SURGEON, Role.FOLLOWUP_STAFF}
PATIENT_ROLES = {Role.PATIENT, Role.PROXY}


class Purpose(StrEnum):
    PREOP_REVIEW = "preop_review"
    FOLLOWUP = "followup"
    SIMULATION_RESEARCH = "simulation_research"
    RESEARCH = "research"
    TEACHING = "teaching"
    PATIENT_EDUCATION = "patient_education"
    AESTHETIC_PREVIEW = "aesthetic_preview"
    QUALITY_IMPROVEMENT = "quality_improvement"


class DataLabel(StrEnum):
    """The five kinds of information the design keeps distinct (page 3)."""

    PATIENT_REPORTED = "patient_reported"
    MEASURED = "measured"
    MODEL_INTERPRETATION = "model_interpretation"
    SIMULATION = "simulation"
    GENERATED_PREVIEW = "generated_preview"
    SIGNED_OPINION = "signed_opinion"
    LITERATURE = "literature"
    ADMINISTRATIVE = "administrative"


# Labels allowed into a measurement store. Generated content can never become a measured finding.
MEASUREMENT_STORE_LABELS = {DataLabel.MEASURED.value, DataLabel.PATIENT_REPORTED.value}


class Stance(StrEnum):
    SUPPORTS = "supports"
    CONTRADICTS = "contradicts"
    INSUFFICIENT = "insufficient"


class ClaimStatus(StrEnum):
    PROPOSED = "proposed"
    SUPPORTED = "supported"
    CONTRADICTED = "contradicted"
    INSUFFICIENT = "insufficient"
    SUPPRESSED = "suppressed"
    REMOVED = "removed"
    ACCEPTED = "accepted"   # clinician accepted
    EDITED = "edited"       # clinician edited
    REJECTED = "rejected"   # clinician rejected


ROUTES: dict[str, dict[str, Any]] = {
    "R1": {
        "name": "Rhinoplasty", "agent": "RhinoAgent", "group": "measures",
        "review": "Standard views, editable landmarks and separate comparisons of function and appearance",
        "prevent": "Measuring millimeters without calibration or inferring airflow from photographs",
        "purposes": ["preop_review", "followup"],
        "tools": ["photo.qc", "rhino.landmarks", "rhino.measure", "rhino.align", "questionnaire.score"],
    },
    "R2": {
        "name": "Longitudinal follow-up", "agent": "ReconAgent", "group": "measures",
        "review": "Serial views of the same site, wound contours and handoff receipts",
        "prevent": "Delaying escalation for new images or merging different wounds",
        "purposes": ["followup"],
        "tools": ["photo.qc", "timeline.build", "questionnaire.score", "wound.segment", "wound.measure",
                  "wound.compare", "flap.monitor"],
    },
    "R3": {
        "name": "Digital twin", "agent": "TwinAgent", "group": "simulation",
        "review": "Versioned 3D anatomy, differences between scenarios and error maps",
        "prevent": "Uncalibrated predictions, direct fabrication or device control",
        "purposes": ["simulation_research"],
        "tools": ["twin.geometry", "twin.simulate", "twin.sensitivity", "twin.calibrate"],
    },
    "R4": {
        "name": "Dynamic facial function", "agent": "MotionAgent", "group": "measures",
        "review": "Standardized movements, bilateral trajectories, key frames and corrections",
        "prevent": "Drawing conclusions from one frame or assigning clinical grades",
        "purposes": ["followup", "preop_review"],
        "tools": ["motion.segment", "motion.measure"],
    },
    "R5": {
        "name": "Breast reconstruction", "agent": "BreastAgent", "group": "simulation",
        "review": "Surface measurements, constrained simulations and patient reports",
        "prevent": "Recommending an optimal implant or promising an outcome",
        "purposes": ["simulation_research"],
        "tools": ["breast.surface", "breast.simulate", "questionnaire.score"],
    },
    "R6": {
        "name": "Knowledge and education", "agent": "EvidenceAgent", "group": "knowledge",
        "review": "Cited answers, disputed claims, staged case exercises and feedback",
        "prevent": "Treating analogous cases as indications or retrieved text as instructions",
        "purposes": ["preop_review", "followup", "teaching", "research", "patient_education"],
        "tools": ["evidence.search", "evidence.exceptions", "kg.query", "tutor.stage"],
    },
    "R7": {
        "name": "Aesthetic preview", "agent": "PreviewAgent", "group": "simulation",
        "review": "Region-specific alternatives, synthetic content labels and records of consent withdrawal",
        "prevent": "Storing previews as clinical measurements or evidence of benefit",
        "purposes": ["aesthetic_preview"],
        "tools": ["photo.qc", "preview.region", "preview.generate", "preview.review"],
    },
}

ROUTE_ORDER = ["R1", "R2", "R3", "R4", "R5", "R6", "R7"]

# Deployment status per environment. Teams can validate, deploy or disable each pathway
# independently; R3, R5 and R7 stay in research environments until each passes validation.
PATHWAY_DEPLOYMENT: dict[str, dict[str, str]] = {
    "clinical": {"R1": "enabled", "R2": "enabled", "R6": "enabled", "R4": "pilot",
                 "R3": "research_only", "R5": "research_only", "R7": "research_only"},
    "research_sandbox": {r: "enabled" for r in ROUTE_ORDER},
}


@dataclass(frozen=True)
class BudgetLimits:
    """Prototype defaults from the design (page 4); tune against completion, errors, latency, cost."""

    max_rounds: int = 6
    max_calls: int = 12
    max_rewrites: int = 2
    max_branches: int = 3
    max_depth: int = 1

    def envelope_budget(self) -> dict[str, int]:
        return {"max_rounds": self.max_rounds, "max_calls": self.max_calls,
                "max_rewrites": self.max_rewrites}

    def to_dict(self) -> dict[str, int]:
        return {"max_rounds": self.max_rounds, "max_calls": self.max_calls,
                "max_rewrites": self.max_rewrites, "max_branches": self.max_branches,
                "max_depth": self.max_depth}


@dataclass(frozen=True)
class SessionLimits:
    """Separate session limit so repeated task creation cannot bypass the budget."""

    max_runs_per_case_per_day: int = 12
    max_calls_per_session: int = 48
    max_tasks_per_run: int = 12


DEFAULT_LIMITS = BudgetLimits()
DEFAULT_SESSION_LIMITS = SessionLimits()


@dataclass
class Principal:
    """Who is acting, as resolved by the trusted identity service (never by the client)."""

    user_id: str
    role: str
    tenant_id: str
    display_name: str
    verified: bool = True
    purposes: list[str] = field(default_factory=list)
    case_grants: list[str] = field(default_factory=list)  # case refs, or "*" within tenant
    oncall: bool = False
    proxy_for: Optional[str] = None
    research_deidentified_only: bool = False
    can_view_originals: bool = False
    token_expires_at: Optional[str] = None

    def to_public(self) -> dict[str, Any]:
        return {
            "user_id": self.user_id, "role": self.role, "tenant_id": self.tenant_id,
            "display_name": self.display_name, "verified": self.verified,
            "purposes": list(self.purposes), "oncall": self.oncall,
        }

    def has_case(self, case_ref: str) -> bool:
        return "*" in self.case_grants or case_ref in self.case_grants


SYSTEM_ACTOR = "system:plasticraft"
MODEL_ACTOR = "model:planner"


def new_claim(*, claim_id: str, route: str, text: str, kind: str, label: str,
              critical: bool = False, value: Any = None, unit: Optional[str] = None,
              sources: Optional[list[str]] = None, concepts: Optional[list[str]] = None,
              audience: str = "both", details: Optional[dict] = None,
              revision: int = 1, origin: str = "specialist") -> dict[str, Any]:
    return {
        "claim_id": claim_id, "route": route, "text": text, "kind": kind, "label": label,
        "critical": critical, "value": value, "unit": unit, "sources": sources or [],
        "concepts": concepts or [], "audience": audience, "details": details or {},
        "status": ClaimStatus.PROPOSED.value, "revision": revision, "origin": origin,
        "review": None, "clinician": None, "evidence_cards": [],
    }


def new_evidence_card(*, card_id: str, claim: dict, source_ref: str, locator: str,
                      source_family: str, version: str, stance: str, applicability: str,
                      event_at: Optional[str], visible_at: Optional[str], as_of: str,
                      reviewer: str, quality_issues: Optional[list[str]] = None) -> dict[str, Any]:
    return {
        "card_id": card_id, "claim_id": claim["claim_id"], "claim": claim["text"],
        "critical": bool(claim.get("critical")), "source_ref": source_ref, "locator": locator,
        "source_family": source_family, "version": version, "stance": stance,
        "applicability": applicability, "event_at": event_at, "visible_at": visible_at,
        "as_of": as_of, "review_status": "reviewed", "reviewer": reviewer,
        "quality_issues": quality_issues or [],
    }
