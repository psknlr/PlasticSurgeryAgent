"""Role-shaped projections of runs, cases and records for the REST API.

Patients and proxies see authorized, approved results only: plain-language status, the signed patient summary,
guidance when an alert is open, and requests addressed to them. Unsigned assessments, traces, claims and agent
discussions are never included in their view.
"""

from __future__ import annotations

from typing import Any, Optional

from ..conversation import T as CHAT_TEXT
from ..domain import PATIENT_ROLES, ROUTES, Principal, Role, RunState

S = RunState
PATIENT_ROLE_VALUES = {r.value for r in PATIENT_ROLES}
CLINICAL_ROLE_VALUES = {Role.SURGEON.value, Role.FOLLOWUP_STAFF.value}


def is_patient(p: Principal) -> bool:
    return p.role in PATIENT_ROLE_VALUES


def can_see_case(p: Principal, case: Optional[dict]) -> bool:
    if not case or case.get("tenant_id") != p.tenant_id or not p.has_case(case["case_ref"]):
        return False
    if p.role == Role.PATIENT.value:
        return case.get("patient_user") == p.user_id
    if p.role == Role.PROXY.value:
        return bool(p.proxy_for) and p.proxy_for == case.get("patient_user")
    return True


def case_summary(case: dict, runs: list[dict] | None = None) -> dict:
    out = {k: case.get(k) for k in ("case_ref", "title", "summary", "language", "default_route", "default_purpose",
                                     "default_as_of", "tenant_id", "age_band", "sex")}
    out["pathway"] = {"route": case.get("default_route"), "name": ROUTES.get(case.get("default_route"), {}).get("name")}
    out["consents"] = {k: (v or {}).get("status") for k, v in (case.get("consents") or {}).items()}
    out["has_patient_account"] = bool(case.get("patient_user"))
    out["risk_flags"] = list(case.get("risk_flags") or [])
    if runs is not None:
        out["runs"] = [{"run_id": r["run_id"], "state": r["state"], "routes": r["routes"], "revision": r["revision"],
                        "created_at": r.get("created_at")} for r in runs]
    return out


def record_meta(rec: dict, *, include_payload: bool = False) -> dict:
    m = rec.get("meta") or {}
    p = rec.get("payload") or {}
    out = {k: rec.get(k) for k in ("ref", "case_ref", "kind", "label", "title", "view", "phase", "visit", "site_id",
                                    "event_at", "first_seen_at", "released_at", "version", "lineage", "identifiable")}
    out["source"] = {k: (rec.get("source") or {}).get(k) for k in ("system", "type", "verified")}
    out["has_image"] = p.get("renderer") in ("frontal", "profile", "basal", "wound", "flap", "incision", "motion")
    out["renderer"] = p.get("renderer")
    if out["has_image"]:
        out["image"] = {"width": m.get("width"), "height": m.get("height"), "has_scale": m.get("has_scale"),
                        "px_per_mm": m.get("px_per_mm"), "mirrored": m.get("mirrored"), "blur": m.get("blur"),
                        "exposure_ev": m.get("exposure_ev"), "side_label": m.get("side_label")}
    if include_payload:
        out["payload"] = {k: v for k, v in p.items() if k not in ("renderer",)}
    return out


def _plain_state(run: dict, lang: str) -> str:
    table = CHAT_TEXT.get(lang, CHAT_TEXT["en"])
    detail = ""
    if run["state"] == S.RETAKE.value:
        g = next((g for g in run.get("gaps", {}).values() if g["type"] == "retake" and g["status"] == "asked"), None)
        detail = g["text"] if g else ""
    return (table.get(f"status_{run['state']}") or CHAT_TEXT["en"].get(f"status_{run['state']}", run["state"])).format(
        detail=detail).strip()


def patient_view(run: dict, lang: Optional[str] = None) -> dict:
    lang = lang or run.get("lang") or "en"
    out: dict[str, Any] = {"run_id": run["run_id"], "case_ref": run["case_ref"], "state": run["state"],
                           "status_text": _plain_state(run, lang), "created_at": run.get("created_at"),
                           "purpose": run["purpose"], "view": "patient"}
    if run.get("preview_revoked_at"):
        out["status_text"] = "Preview withdrawn" if lang != "zh" else "预览授权已撤回"
    elif run["state"] == S.RELEASED.value and (run.get("draft") or {}).get("patient"):
        doc = run["draft"]["patient"]
        out["summary"] = {"paragraphs": doc["paragraphs"], "limits": doc["limits"], "intro": doc.get("intro"),
                          "body_note": doc.get("body_note"),
                          "signed_by": (run.get("release") or {}).get("signed_by"),
                          "released_at": run.get("released_at"), "revision": run["revision"]}
    if run["state"] == S.ESCALATE.value or run.get("guidance"):
        g = run.get("guidance") or {}
        out["guidance"] = {"lines": g.get("lines", []), "contacts": g.get("contacts", [])}
    asks = [g for g in run.get("gaps", {}).values() if g["status"] == "asked"
            and g.get("audience") in ("patient", "patient_or_staff")]
    out["requests"] = [{"gap_id": g["gap_id"], "type": g["type"], "text": g["text"]} for g in asks]
    return out


def run_view(run: dict, principal: Principal, public: dict) -> dict:
    """The full public run for staff; the patient projection for patients and proxies."""
    if is_patient(principal):
        return patient_view(run)
    return public


def run_row(run: dict, principal: Principal) -> dict:
    if is_patient(principal):
        v = patient_view(run)
        return {k: v[k] for k in ("run_id", "case_ref", "state", "status_text", "created_at", "purpose")}
    b = (run.get("budget") or {}).get("used") or {}
    return {"run_id": run["run_id"], "case_ref": run["case_ref"], "state": run["state"], "revision": run["revision"],
            "routes": run["routes"], "purpose": run["purpose"], "created_at": run.get("created_at"),
            "created_by": run.get("created_by"), "state_reason": run.get("state_reason", ""),
            "open_questions": sum(1 for g in run.get("gaps", {}).values() if g["status"] == "asked"),
            "escalations": run.get("escalations", []), "budget_used": b}


def escalation_view(esc: dict, principal: Principal) -> dict:
    if is_patient(principal):
        return {k: esc.get(k) for k in ("escalation_id", "case_ref", "state", "severity", "created_at")} | {
            "guidance": {"lines": (esc.get("guidance") or {}).get("lines", []),
                         "contacts": (esc.get("guidance") or {}).get("contacts", [])}}
    return esc
