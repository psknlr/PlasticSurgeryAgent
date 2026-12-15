"""Urgent escalation: always available, never cleared by the model.

When a risk rule fires, the escalation names a responsible recipient from the on-call roster,
delivers essential details only through a primary channel, sets an acknowledgement deadline
and notifies the backup when the deadline passes. A failed delivery raises a visible alert and
tries the backup immediately. Only the responsible clinician can accept and resolve; linked
work is cancelled and never resumes automatically.
"""

from __future__ import annotations

import threading
from datetime import timedelta
from typing import Any, Callable, Iterable, Optional

from ..domain import Principal, Role
from ..risk import RiskFinding, guidance_for, highest_severity
from ..util import Clock, digest, parse_ts

ACK_MINUTES = {"emergency": 5, "urgent": 10}


class Notifier:
    """Mock paging gateway. Channels can be failed on purpose to exercise the backup path."""

    def __init__(self) -> None:
        self.failing: set[str] = set()
        self.sent: list[dict] = []
        self._lock = threading.Lock()

    def send(self, *, channel: str, recipient: str, message: dict, at: str) -> dict:
        with self._lock:
            ok = channel not in self.failing
            row = {"channel": channel, "recipient": recipient, "at": at, "status": "delivered" if ok else "failed",
                   "message_digest": digest(message)}
            self.sent.append({**row, "message": message})
            return row


class EscalationService:
    def __init__(self, *, store: Any, identity: Any, policy: Any, clock: Clock, bus: Any = None,
                 notifier: Optional[Notifier] = None):
        self.store = store
        self.identity = identity
        self.policy = policy
        self.clock = clock
        self.bus = bus
        self.notifier = notifier or Notifier()
        self.on_resolved: Optional[Callable[[dict], None]] = None
        self._lock = threading.RLock()

    # -- roster -------------------------------------------------------------------------------------
    def _roster(self, tenant_id: str) -> tuple[Optional[Principal], Optional[Principal]]:
        oncall = [p for p in self.identity.oncall_roster(tenant_id) if self.identity.is_active(p.user_id)]
        surgeons = [p for p in self.identity.principals(tenant_id)
                    if p.role == Role.SURGEON.value and self.identity.is_active(p.user_id)]
        primary = oncall[0] if oncall else (surgeons[0] if surgeons else None)
        backup = next((p for p in oncall[1:] + surgeons if primary is None or p.user_id != primary.user_id), None)
        return primary, backup

    # -- raise --------------------------------------------------------------------------------------
    def raise_alert(self, *, tenant_id: str, case_ref: str, run_id: Optional[str],
                    findings: Iterable[RiskFinding | dict], source: str, lang: str = "en",
                    observed_at: Optional[str] = None) -> dict:
        fl = [f if isinstance(f, dict) else f.to_dict() for f in findings]
        objs = [RiskFinding(**{k: f.get(k) for k in ("rule_id", "category", "severity", "matched", "source",
                                                       "description")}, details=f.get("details") or {})
                for f in fl]
        severity = highest_severity(objs) or "urgent"
        # One open alert per case and rule set: repeat reports (another message, another run on the same
        # case) join the open escalation instead of paging the on-call clinician again.
        key = digest({"tenant": tenant_id, "case": case_ref, "rules": sorted(f["rule_id"] for f in fl)})
        with self._lock:
            for e in self.store.list_escalations(tenant_id, open_only=True):
                if e.get("dedupe_key") == key:
                    if run_id and run_id not in e["run_ids"]:
                        e["run_ids"].append(run_id)
                    e["repeats"] = int(e.get("repeats", 0)) + 1
                    e["history"].append({"at": self.clock.now_str(), "event": "repeat report", "by": "system:policy",
                                         "detail": source + (f" on {run_id}" if run_id else "")})
                    self.store.put_escalation(e)
                    self._publish(e, "escalation.updated")
                    return e
            now = self.clock.now()
            n = self.store.next_counter(f"esc:{tenant_id}:{case_ref}")
            primary, backup = self._roster(tenant_id)
            esc = {
                "escalation_id": f"ESC-{case_ref}-{n:03d}", "dedupe_key": key, "tenant_id": tenant_id,
                "case_ref": case_ref, "run_ids": [run_id] if run_id else [], "state": "open", "severity": severity,
                "source": source, "created_at": self.clock.now_str(),
                "ack_deadline": (now + timedelta(minutes=ACK_MINUTES.get(severity, 10))).isoformat(timespec="seconds"),
                "named_recipients": [p.user_id for p in (primary, backup) if p],
                "primary": primary.user_id if primary else None, "backup": backup.user_id if backup else None,
                # Essential details only: no transcript, no images, no unrelated history.
                "essentials": {
                    "case_ref": case_ref, "severity": severity, "categories": sorted({f["category"] for f in fl}),
                    "reasons": [r for f in fl for r in ((f.get("details") or {}).get("reasons") or [f["matched"]])],
                    "observed_at": observed_at or self.clock.now_str(), "source": source,
                },
                "findings": fl, "guidance": guidance_for(objs, lang), "deliveries": [], "visible_alerts": [],
                "history": [{"at": self.clock.now_str(), "event": "raised", "by": "system:policy"}],
                "acknowledged_by": None, "acknowledged_at": None, "resolved_by": None, "resolved_at": None,
                "resolution": None,
            }
            if primary is None:
                self._failed(esc)
            elif not self._deliver(esc, primary.user_id, "pager", role="primary"):
                self._backup(esc)
            self.store.put_escalation(esc)
            self.store.audit(action="escalation.raised", actor="system:policy", tenant_id=tenant_id, run_id=run_id,
                             case_ref=case_ref, detail={"escalation_id": esc["escalation_id"], "severity": severity,
                                                        "rules": [f["rule_id"] for f in fl]})
            self._publish(esc, "escalation.raised")
            return esc

    def for_case(self, tenant: str, case: str) -> Optional[dict]:
        active = [e for e in self.store.list_escalations(tenant, open_only=True) if e["case_ref"] == case]
        return max(active, key=lambda e: e["severity"] == "emergency", default=None)

    def _failed(self, esc: dict) -> None:
        esc["state"] = "delivery_failed"
        esc["visible_alerts"].append({"at": self.clock.now_str(),
                                      "text": "Delivery unconfirmed. Contact the on-call service directly."})
        esc["ack_deadline"] = (self.clock.now() + timedelta(minutes=1)).isoformat(timespec="seconds")

    def _backup(self, esc: dict) -> None:
        if esc["backup"] and self._deliver(esc, esc["backup"], "phone", role="backup"):
            esc["state"] = "backup_notified"
            esc["ack_deadline"] = (self.clock.now() + timedelta(minutes=5)).isoformat(timespec="seconds")
        else:
            self._failed(esc)

    def _deliver(self, esc: dict, recipient: str, channel: str, role: str) -> bool:
        msg = {"escalation_id": esc["escalation_id"], **esc["essentials"], "ack_deadline": esc["ack_deadline"]}
        try:
            row = self.notifier.send(channel=channel, recipient=recipient, message=msg, at=self.clock.now_str())
        except OSError:
            row = None
        if not isinstance(row, dict) or row.get("status") != "delivered":
            row = {"channel": channel, "recipient": recipient, "at": self.clock.now_str(),
                   "status": "failed", "message_digest": digest(msg)}
        row["role"] = role
        esc["deliveries"].append(row)
        esc["history"].append({"at": self.clock.now_str(), "event": f"delivery {row['status']}",
                               "by": "system:notifier", "detail": f"{channel} → {recipient}"})
        if row["status"] == "failed":
            esc["visible_alerts"].append({"at": self.clock.now_str(),
                                          "text": f"Alert delivery failed ({channel} → {recipient})."})

        return row["status"] == "delivered"

    # -- deadlines ----------------------------------------------------------------------------------
    def tick(self) -> list[dict]:
        """Notify the backup for open escalations past their acknowledgement deadline."""
        changed = []
        now = self.clock.now()
        with self._lock:
            for esc in self.store.list_escalations(open_only=True):
                if esc["state"] not in ("open", "delivery_failed", "backup_notified") or esc.get("acknowledged_at"):
                    continue
                if now <= parse_ts(esc["ack_deadline"]):
                    continue
                esc["history"].append({"at": self.clock.now_str(), "event": "acknowledgement overdue",
                                       "by": "system:policy"})
                if esc["state"] == "backup_notified" or len(esc["deliveries"]) >= 5 or not esc["backup"]:
                    esc["state"] = "manual_required"
                    esc["visible_alerts"].append({"at": self.clock.now_str(),
                                                  "text": "Unacknowledged. Contact the on-call service directly."})
                else:
                    self._backup(esc)
                self.store.put_escalation(esc)
                self.store.audit(action="escalation.overdue", actor="system:policy", tenant_id=esc["tenant_id"],
                                 case_ref=esc["case_ref"], detail={"escalation_id": esc["escalation_id"]})
                self._publish(esc, "escalation.overdue")
                changed.append(esc)
        return changed

    # -- human actions --------------------------------------------------------------------------------
    def acknowledge(self, escalation_id: str, principal: Principal) -> tuple[int, dict]:
        with self._lock:
            esc = self.store.get_escalation(escalation_id)
            if esc is None or esc["tenant_id"] != principal.tenant_id:
                return 404, {"error": "not_found"}
            ok, why = self.policy.can_resolve_escalation(principal, esc)
            if not ok:
                return 403, {"error": "forbidden", "reason": why}
            if esc["state"] == "resolved":
                return 409, {"error": "already_resolved"}
            if not esc.get("acknowledged_at"):
                esc["acknowledged_by"] = principal.user_id
                esc["acknowledged_at"] = self.clock.now_str()
                esc["state"] = "acknowledged"
                esc["history"].append({"at": self.clock.now_str(), "event": "acknowledged", "by": principal.user_id})
                self.store.put_escalation(esc)
                self.store.audit(action="escalation.acknowledged", actor=principal.user_id,
                                 tenant_id=esc["tenant_id"], case_ref=esc["case_ref"],
                                 detail={"escalation_id": escalation_id})
                self._publish(esc, "escalation.acknowledged")
            return 200, esc

    def resolve(self, escalation_id: str, principal: Principal, resolution: str) -> tuple[int, dict]:
        with self._lock:
            esc = self.store.get_escalation(escalation_id)
            if esc is None or esc["tenant_id"] != principal.tenant_id:
                return 404, {"error": "not_found"}
            ok, why = self.policy.can_resolve_escalation(principal, esc)
            if not ok:
                return 403, {"error": "forbidden", "reason": why}
            if esc["state"] == "resolved":
                return 200, esc
            if not (resolution or "").strip():
                return 400, {"error": "resolution_required", "reason": "record what was done and why"}
            if not esc.get("acknowledged_at"):
                esc["acknowledged_by"], esc["acknowledged_at"] = principal.user_id, self.clock.now_str()
            esc.update(state="resolved", resolved_by=principal.user_id, resolved_at=self.clock.now_str(),
                       resolution=resolution.strip())
            esc["history"].append({"at": self.clock.now_str(), "event": "resolved", "by": principal.user_id})
            self.store.put_escalation(esc)
            self.store.audit(action="escalation.resolved", actor=principal.user_id, tenant_id=esc["tenant_id"],
                             case_ref=esc["case_ref"], detail={"escalation_id": escalation_id,
                                                               "resolution": resolution.strip()})
            self._publish(esc, "escalation.resolved")
        if self.on_resolved:
            self.on_resolved(esc)
        return 200, esc

    def clear_by_model(self, escalation_id: str) -> tuple[int, dict]:
        """The model can never clear a flag; this exists so tests can prove it."""
        from ..domain import MODEL_ACTOR
        fake = Principal(user_id=MODEL_ACTOR, role="model", tenant_id="*", display_name="planner")
        esc = self.store.get_escalation(escalation_id) or {"tenant_id": "*"}
        ok, why = self.policy.can_resolve_escalation(fake, esc)
        return (403, {"error": "forbidden", "reason": why}) if not ok else (500, {"error": "policy_violation"})

    def _publish(self, esc: dict, kind: str) -> None:
        if self.bus is not None:
            for rid in esc.get("run_ids") or [None]:
                self.bus.publish(rid, kind, {"escalation_id": esc["escalation_id"], "state": esc["state"],
                                             "case_ref": esc["case_ref"], "severity": esc["severity"]})
