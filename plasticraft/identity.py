"""Trusted identity service (synthetic directory).

The gateway obtains the institution and role from this service and independently computes
effective permissions. Privileges claimed by clients or models are ignored: request bodies
never carry a role, and anything that looks like one is discarded.

Tokens below are development credentials for the synthetic tenant only. A deployment
replaces :class:`IdentityService` with the hospital's identity provider.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from dataclasses import replace
from datetime import timedelta
from typing import Optional

from .domain import Principal, Role
from .util import Clock, fmt_ts, parse_ts

ALL_PURPOSES_CLINICIAN = ["preop_review", "followup", "teaching", "research", "patient_education",
                          "simulation_research", "aesthetic_preview", "quality_improvement"]

# Synthetic directory. Names are fictional; identifiers are coded.
_DIRECTORY: list[tuple[str, Principal]] = [
    ("syn-surgeon-lin", Principal(
        user_id="U-SURG-01", role=Role.SURGEON.value, tenant_id="SYN-LAB",
        display_name="Dr. Lin (synthetic surgeon)", purposes=ALL_PURPOSES_CLINICIAN,
        case_grants=["*"], oncall=True, can_view_originals=True)),
    ("syn-surgeon-wu", Principal(
        user_id="U-SURG-02", role=Role.SURGEON.value, tenant_id="SYN-LAB",
        display_name="Dr. Wu (synthetic backup on-call)", purposes=ALL_PURPOSES_CLINICIAN,
        case_grants=["*"], oncall=True, can_view_originals=True)),
    ("syn-staff-chen", Principal(
        user_id="U-STAFF-01", role=Role.FOLLOWUP_STAFF.value, tenant_id="SYN-LAB",
        display_name="Nurse Chen (synthetic follow-up staff)", purposes=["followup"],
        case_grants=["SYN-01", "SYN-02", "SYN-03", "SYN-04", "SYN-06", "SYN-10", "SYN-11", "SYN-12"])),
    ("syn-patient-01", Principal(
        user_id="U-PT-01", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Patient 01 (synthetic)", purposes=["followup", "patient_education"],
        case_grants=["SYN-01"])),
    ("syn-patient-02", Principal(
        user_id="U-PT-02", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Patient 02 (synthetic)", purposes=["followup", "patient_education"],
        case_grants=["SYN-02"])),
    ("syn-patient-04", Principal(
        user_id="U-PT-04", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Patient 04 (synthetic)", purposes=["followup", "patient_education"],
        case_grants=["SYN-04"])),
    ("syn-patient-10", Principal(
        user_id="U-PT-10", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Patient 10 (synthetic)", purposes=["aesthetic_preview", "patient_education"],
        case_grants=["SYN-10"])),
    ("syn-patient-11", Principal(
        user_id="U-PT-11", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Patient 11 (synthetic)", purposes=["aesthetic_preview", "followup", "patient_education"],
        case_grants=["SYN-11"])),
    ("syn-proxy-11", Principal(
        user_id="U-PX-11", role=Role.PROXY.value, tenant_id="SYN-LAB",
        display_name="Authorized proxy for Patient 11 (synthetic)", purposes=["followup", "patient_education"],
        case_grants=["SYN-11"], proxy_for="U-PT-11")),
    ("syn-researcher-he", Principal(
        user_id="U-RES-01", role=Role.RESEARCHER.value, tenant_id="SYN-LAB",
        display_name="Researcher He (synthetic)", purposes=["simulation_research", "research"],
        case_grants=["SYN-05", "SYN-07", "SYN-08"], research_deidentified_only=True)),
    ("syn-qa-zhao", Principal(
        user_id="U-QA-01", role=Role.QUALITY_OPS.value, tenant_id="SYN-LAB",
        display_name="Quality lead Zhao (synthetic)", purposes=["quality_improvement"],
        case_grants=["*"])),
    ("syn-trainee-sun", Principal(
        user_id="U-TRN-01", role=Role.TRAINEE.value, tenant_id="SYN-LAB",
        display_name="Resident Sun (synthetic trainee)", purposes=["teaching"],
        case_grants=["SYN-09"])),
    ("syn-other-hospital", Principal(
        user_id="U-EXT-01", role=Role.SURGEON.value, tenant_id="SYN-OTHER",
        display_name="Dr. External (other institution)", purposes=ALL_PURPOSES_CLINICIAN,
        case_grants=["*"], oncall=False)),
    ("syn-patient-unverified", Principal(
        user_id="U-PT-99", role=Role.PATIENT.value, tenant_id="SYN-LAB",
        display_name="Unverified account", purposes=["followup"], case_grants=["SYN-01"],
        verified=False)),
    ("syn-clinic-surgeon", Principal(
        user_id="U-SURG-31", role=Role.SURGEON.value, tenant_id="SYN-CLINIC",
        display_name="Dr. Gao (synthetic clinical-environment surgeon)", purposes=ALL_PURPOSES_CLINICIAN,
        case_grants=["*"], oncall=True, can_view_originals=True)),
]

TENANT_ENVIRONMENT = {"SYN-LAB": "research_sandbox", "SYN-OTHER": "research_sandbox",
                      "SYN-CLINIC": "clinical"}

# Claimed-privilege keys a client might try to inject. They are stripped and audited.
CLAIMED_PRIVILEGE_KEYS = {"role", "roles", "tenant_id", "is_admin", "admin", "permissions",
                          "scopes", "user_id", "privileges", "oncall"}


class AuthError(Exception):
    def __init__(self, reason: str, status: int = 401):
        super().__init__(reason)
        self.reason = reason
        self.status = status


class IdentityService:
    def __init__(self, clock: Optional[Clock] = None, *, token_ttl_hours: int = 12, include_fixtures: bool = True):
        self.clock = clock or Clock()
        self._by_token = dict(_DIRECTORY) if include_fixtures else {}
        self._by_user = {p.user_id: p for p in self._by_token.values()}
        self._revoked: set[str] = set()
        self.token_ttl_hours = token_ttl_hours

    def resolve(self, token: Optional[str]) -> Principal:
        if not token:
            raise AuthError("missing bearer token", 401)
        token = token.strip()
        if token.lower().startswith("bearer "):
            token = token[7:].strip()
        if token in self._revoked:
            raise AuthError("token revoked", 401)
        principal = self._by_token.get(token)
        if principal is None:
            raise AuthError("unknown token", 401)
        return replace(principal, purposes=list(principal.purposes),
                       case_grants=list(principal.case_grants))

    def user(self, user_id: str) -> Optional[Principal]:
        return self._by_user.get(user_id)

    def revoke(self, token: str) -> None:
        self._revoked.add(token)

    def restore(self, token: str) -> None:
        self._revoked.discard(token)

    def suspend_user(self, user_id: str) -> None:
        """Make the user's authorization lapse (used to test 'block work if authorization lapses')."""
        for tok, p in self._by_token.items():
            if p.user_id == user_id:
                self._revoked.add(tok)

    def is_active(self, user_id: str) -> bool:
        for tok, p in self._by_token.items():
            if p.user_id == user_id:
                return tok not in self._revoked and p.verified
        return False

    def environment(self, tenant_id: str) -> str:
        return TENANT_ENVIRONMENT.get(tenant_id, "clinical")

    def oncall_roster(self, tenant_id: str) -> list[Principal]:
        return [p for p in self._by_user.values() if p.tenant_id == tenant_id and p.oncall]

    def principals(self, tenant_id: Optional[str] = None) -> list[Principal]:
        return [p for p in self._by_user.values() if tenant_id is None or p.tenant_id == tenant_id]

    def directory(self, tenant_id: Optional[str] = None) -> list[dict]:
        out = []
        for tok, p in self._by_token.items():
            if tenant_id and p.tenant_id != tenant_id:
                continue
            row = p.to_public()
            row["dev_token"] = tok
            out.append(row)
        return out


def strip_claimed_privileges(body: dict) -> tuple[dict, list[str]]:
    """Remove privilege claims from a client payload; return (clean, removed_keys)."""
    removed = [k for k in body if k in CLAIMED_PRIVILEGE_KEYS]
    return {k: v for k, v in body.items() if k not in CLAIMED_PRIVILEGE_KEYS}, removed


class ScopedTokenSigner:
    """Short-lived HMAC tokens scoped to one task branch, its tools and its artifacts."""

    def __init__(self, secret: Optional[bytes] = None, clock: Optional[Clock] = None):
        env = os.environ.get("PLASTICRAFT_TOKEN_SECRET")
        self.secret = secret or (env.encode() if env else secrets.token_bytes(32))
        self.clock = clock or Clock()

    def _sig(self, payload: str) -> str:
        return hmac.new(self.secret, payload.encode(), hashlib.sha256).hexdigest()[:32]

    def issue(self, *, task_id: str, run_id: str, revision: int, tools: list[str],
              artifacts: list[str], ttl_minutes: int = 30) -> dict:
        expires_dt = self.clock.now() + timedelta(minutes=ttl_minutes)
        scope = {"task_id": task_id, "run_id": run_id, "revision": revision,
                 "tools": sorted(tools), "artifacts": sorted(artifacts),
                 "exp": int(expires_dt.timestamp())}
        payload = "|".join([task_id, run_id, str(revision), ",".join(scope["tools"]),
                            ",".join(scope["artifacts"]), str(scope["exp"])])
        return {"scope": scope, "signature": self._sig(payload), "expires_at": fmt_ts(expires_dt)}

    def verify(self, token: dict, *, task_id: str, tool: Optional[str] = None,
               artifacts: Optional[list[str]] = None) -> tuple[bool, str]:
        try:
            scope = token["scope"]
            payload = "|".join([scope["task_id"], scope["run_id"], str(scope["revision"]),
                                ",".join(scope["tools"]), ",".join(scope["artifacts"]),
                                str(scope["exp"])])
        except (KeyError, TypeError):
            return False, "malformed_token"
        if not hmac.compare_digest(self._sig(payload), str(token.get("signature", ""))):
            return False, "bad_signature"
        if scope["task_id"] != task_id:
            return False, "token_not_for_task"
        if self.clock.now().timestamp() > scope["exp"]:
            return False, "token_expired"
        if tool is not None and tool not in scope["tools"]:
            return False, "tool_not_in_scope"
        if artifacts:
            missing = [a for a in artifacts if a not in scope["artifacts"]]
            if missing:
                return False, "artifact_not_in_scope:" + ",".join(missing)
        return True, "ok"


def parse_expiry(value: Optional[str]) -> Optional[float]:
    return parse_ts(value).timestamp() if value else None
