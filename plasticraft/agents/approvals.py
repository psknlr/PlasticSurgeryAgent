"""Clinician review, signed decisions and release through a transactional outbox.

The review packet binds the draft to its evidence snapshot. A decision must name the current
revision and the packet digest, carry a signature purpose and an unexpired signature, and come
from a clinician allowed to sign for the case. Approval writes the release and its outbound
messages in one transaction; a dispatcher delivers them with idempotency keys, stores receipts
and retries failures, so a retried or duplicated approval never writes twice.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import threading
from datetime import timedelta
from typing import Any, Callable, Optional

from ..domain import DataLabel, Principal, RunState
from ..util import Clock, digest, fmt_ts, try_parse_ts

MAX_ATTEMPTS = 5
# A signature is valid for 15 minutes unless the signer asks for less; never for more than 30.
SIGNATURE_DEFAULT_MINUTES = 15
SIGNATURE_MAX_MINUTES = 30


def approval_binding(run: dict) -> dict:
    draft = run.get("draft") or {}
    return {"run_id": run["run_id"], "revision": run["revision"], "snapshot_digest": run["snapshot"]["digest"],
            "review_digest": digest(run.get("review")), "claims_digest": digest(run.get("claims", [])),
            "content_digest": digest(draft),
            "draft_digest": draft.get("digest"), "draft_version": draft.get("version", 1),
            "purpose": "release_clinical_output"}


def approval_digest(run: dict) -> str:
    return digest(approval_binding(run))


def outbox_key(*, tenant_id: str, task: str, revision: int, action: str, payload_digest: str, destination: str) -> str:
    """Idempotency key from institution, task, revision, action, payload digest and destination."""
    return digest({"tenant": tenant_id, "task": task, "revision": revision, "action": action,
                   "payload": payload_digest, "destination": destination})


class MockDestination:
    """EHR write-back, patient portal or teaching record. Deduplicates by idempotency key."""

    def __init__(self, name: str):
        self.name = name
        self.fail_next = 0
        self.received: dict[str, dict] = {}
        self._lock = threading.Lock()

    def deliver(self, key: str, payload: dict) -> dict:
        with self._lock:
            if self.fail_next > 0:
                self.fail_next -= 1
                raise ConnectionError(f"{self.name} unavailable (injected)")
            dup = key in self.received
            if not dup:
                self.received[key] = payload
            return {"accepted": True, "duplicate": dup, "destination_ref": f"{self.name.upper()}-{key[7:19]}"}


class ApprovalService:
    def __init__(self, *, store: Any, policy: Any, clock: Clock, bus: Any = None,
                 secret: Optional[bytes] = None):
        self.store = store
        self.policy = policy
        self.clock = clock
        self.bus = bus
        env = os.environ.get("PLASTICRAFT_SIGNING_SECRET")
        self.secret = secret or (env.encode() if env else secrets.token_bytes(32))
        self.destinations: dict[str, MockDestination] = {n: MockDestination(n) for n in
                                                         ("ehr_writeback", "patient_portal", "teaching_record",
                                                          "research_registry")}
        self.redraft: Optional[Callable[[dict, list[dict], Principal], dict]] = None

    # -- packet ---------------------------------------------------------------------------------------
    def packet(self, run: dict, claims: list[dict]) -> dict:
        review = run.get("review") or {}
        verdicts = review.get("verdicts", {})
        cards: dict[str, list] = {}
        for card in review.get("evidence_cards", []):
            cards.setdefault(card["claim_id"], []).append(card)
        return {
            "run_id": run["run_id"], "state": run["state"], "revision": run["revision"],
            "snapshot_id": run["snapshot"]["snapshot_id"], "snapshot_digest": run["snapshot"]["digest"],
            "as_of": run["as_of"], "purpose": run["purpose"], "routes": run["routes"],
            "draft": run.get("draft"), "binding": approval_binding(run) if run.get("draft") else None,
            "approval_digest": approval_digest(run) if run.get("draft") else None,
            "claims": [{**c, "verdict": verdicts.get(c["claim_id"]), "evidence_cards": cards.get(c["claim_id"], [])}
                       for c in claims],
            "review": {k: review.get(k) for k in ("decision", "removed", "disagreements", "flags", "issues",
                                                  "recomputed", "counts", "order", "inputs_digest")},
            "decisions": run.get("decisions", []),
            "signature_requirements": {"roles": ["surgeon"], "purpose": "release_clinical_output",
                                       "default_validity_minutes": SIGNATURE_DEFAULT_MINUTES,
                                       "max_validity_minutes": SIGNATURE_MAX_MINUTES},
        }

    # -- decisions --------------------------------------------------------------------------------------
    def sign(self, principal: Principal, binding_digest: str, purpose: str, expires_at: str) -> dict:
        payload = f"{principal.user_id}|{binding_digest}|{purpose}|{expires_at}"
        sig = hmac.new(self.secret, payload.encode(), hashlib.sha256).hexdigest()[:40]
        return {"signer": principal.user_id, "purpose": purpose, "digest": binding_digest, "expires_at": expires_at,
                "signed_at": self.clock.now_str(), "signature": sig, "algorithm": "HMAC-SHA256 (demo key)"}

    def decide(self, run: dict, principal: Principal, body: dict, claims: list[dict]) -> tuple[int, dict, bool]:
        """Returns (status, response, changed). ``run`` is mutated in place when changed."""
        decision = body.get("decision")
        if decision not in ("approve", "reject", "edit"):
            return 400, {"error": "invalid_decision", "allowed": ["approve", "reject", "edit"]}, False
        prior = [d for d in run.get("decisions", []) if d.get("decision") == "approve"]
        if run["state"] == RunState.RELEASED.value:
            if decision == "approve" and prior and body.get("digest") == prior[-1]["digest"] \
                    and prior[-1]["signer"] == principal.user_id:
                return 200, {"idempotent_replay": True, "decision": prior[-1],
                             "outbox": self.store.outbox_for(run["run_id"])}, False
            return 409, {"error": "already_released"}, False
        if run["state"] != RunState.PENDING_APPROVAL.value:
            return 409, {"error": "not_pending_approval", "state": run["state"]}, False
        ok, why = self.policy.can_sign(principal, run)
        if not ok:
            return 403, {"error": "forbidden", "reason": why}, False
        if int(body.get("revision", -1)) != run["revision"]:
            return 409, {"error": "stale_revision", "current_revision": run["revision"],
                         "detail": "The draft changed; approvals tied to an earlier revision are discarded."}, False
        expected = approval_digest(run)
        if body.get("digest") != expected:
            return 409, {"error": "digest_mismatch", "expected": expected,
                         "detail": "The approval must be bound to the current evidence snapshot and draft."}, False
        sig = body.get("signature") or {}
        purpose = sig.get("purpose", "release_clinical_output")
        if purpose != "release_clinical_output":
            return 400, {"error": "wrong_signature_purpose"}, False
        now = self.clock.now()
        if sig.get("expires_at") is None:
            exp_str = fmt_ts(now + timedelta(minutes=SIGNATURE_DEFAULT_MINUTES))
        else:
            exp = try_parse_ts(sig["expires_at"])
            if exp is None:
                return 400, {"error": "invalid_expires_at",
                             "detail": "expires_at must be an ISO-8601 time with a UTC offset."}, False
            if exp < now:
                return 409, {"error": "signature_expired"}, False
            if exp > now + timedelta(minutes=SIGNATURE_MAX_MINUTES):
                return 400, {"error": "signature_validity_too_long", "max_validity_minutes": SIGNATURE_MAX_MINUTES,
                             "detail": "A signature may be valid for at most "
                                       f"{SIGNATURE_MAX_MINUTES} minutes."}, False
            exp_str = fmt_ts(exp)
        if decision == "edit":
            edits = body.get("edits")
            if not isinstance(edits, list) or not edits or self.redraft is None:
                return 400, {"error": "edits_required"}, False
            ids = set(run["draft"]["claims_used"])
            seen = set()
            for edit in edits:
                cid = edit.get("claim_id") if isinstance(edit, dict) else None
                if not isinstance(cid, str) or cid not in ids or cid in seen:
                    return 422, {"error": "invalid_edit_target"}, False
                seen.add(cid)
                action = edit.get("action")
                # Measurements and patient summaries are derived from data. Operators can correct
                # those data via a revision, remove a finding or attach an explicitly separate note.
                if action == "remove" and set(edit) <= {"claim_id", "action"}:
                    continue
                if (action != "annotate" or set(edit) != {"claim_id", "action", "text", "reason"}
                        or not all(isinstance(edit[k], str) and 0 < len(edit[k].strip()) <= 800
                                   for k in ("text", "reason"))):
                    return 422, {"error": "verified_finding_read_only",
                                 "reason": "Correct the source in a new revision, remove the finding, "
                                           "or add a clinician-only annotation with a reason."}, False
        record = {"decision": decision, "revision": run["revision"], "digest": expected, "signer": principal.user_id,
                  "at": self.clock.now_str(), "reason": body.get("reason", ""),
                  "signature": self.sign(principal, expected, purpose, exp_str)}
        run.setdefault("decisions", []).append(record)
        if decision == "reject":
            run["state"] = RunState.REJECTED.value
            self.store.audit(action="decision.reject", actor=principal.user_id, tenant_id=run["tenant_id"],
                             run_id=run["run_id"], case_ref=run["case_ref"], detail={"digest": expected})
            return 200, {"decision": record}, True
        if decision == "edit":
            new_draft = self.redraft(run, edits, principal)
            run["draft"] = new_draft
            record["new_digest"] = approval_digest(run)
            self.store.audit(action="decision.edit", actor=principal.user_id, tenant_id=run["tenant_id"],
                             run_id=run["run_id"], case_ref=run["case_ref"],
                             detail={"edits": edits, "new_digest": record["new_digest"]})
            return 200, {"decision": record, "approval_digest": record["new_digest"],
                         "detail": "Draft edited; approve the new digest to release."}, True
        # approve: release + outbox in one transaction (the caller saves the run inside the same transaction)
        entries = self._outbox_entries(run, claims, principal, record)
        run["state"] = RunState.RELEASED.value
        run["released_at"] = self.clock.now_str()
        run["release"] = {"signed_by": principal.user_id, "digest": expected, "outbox": [e["destination"] for e in entries],
                          "measurement_store": entries[0]["payload"].get("measurements_admitted") if entries else None}
        run["_outbox_pending"] = entries
        return 200, {"decision": record, "outbox": [{k: e[k] for k in ("destination", "idempotency_key")}
                                                    for e in entries]}, True

    def _outbox_entries(self, run: dict, claims: list[dict], principal: Principal, record: dict) -> list[dict]:
        draft = run["draft"]
        verdicts = (run.get("review") or {}).get("verdicts", {})
        supported = [c for c in claims if verdicts.get(c["claim_id"], {}).get("stance") == "supports"]
        admitted, not_admitted = [], []
        for c in supported:
            item = {"claim_id": c["claim_id"], "label": c["label"], "value": c.get("value"), "unit": c.get("unit"),
                    "text": c["text"], "sources": c["sources"],
                    "tool": {"R7": "preview.generate", "R3": "twin.simulate"}.get(c["route"])
                    if c["label"] in (DataLabel.SIMULATION.value, DataLabel.GENERATED_PREVIEW.value) else None,
                    "generated": c["label"] == DataLabel.GENERATED_PREVIEW.value}
            ok, why = self.policy.measurement_store_admit(item)
            (admitted if ok else not_admitted).append({**item, "reason": None if ok else why})
        entries = []
        dest_main = {"teaching": "teaching_record", "research": "research_registry",
                     "simulation_research": "research_registry",
                     "quality_improvement": "research_registry"}.get(run["purpose"], "ehr_writeback")
        main_payload = {"run_id": run["run_id"], "case_ref": run["case_ref"], "revision": run["revision"],
                        "snapshot_id": run["snapshot"]["snapshot_id"], "snapshot_digest": run["snapshot"]["digest"],
                        # The versions below are the drafts exactly as reviewed and signed (their own
                        # "status" line still reads "draft"); the release status lives on the wrapper.
                        "document": {"type": "signed_clinical_review", "label": DataLabel.SIGNED_OPINION.value,
                                     "status": "released", "signed_at": record["signature"]["signed_at"],
                                     "clinician_version": draft["clinician"], "signed_by": principal.user_id,
                                     "signature": record["signature"]},
                        "measurements_admitted": [{k: v for k, v in a.items() if k != "reason"} for a in admitted],
                        "not_admitted": [{"claim_id": n["claim_id"], "label": n["label"], "reason": n["reason"]}
                                         for n in not_admitted]}
        entries.append(self._entry(run, dest_main, main_payload))
        if draft.get("patient") and dest_main == "ehr_writeback":
            entries.append(self._entry(run, "patient_portal", {
                "run_id": run["run_id"], "case_ref": run["case_ref"], "revision": run["revision"],
                "status": "released", "signed_at": record["signature"]["signed_at"],
                "patient_version": draft["patient"], "signed_by": principal.user_id,
                "visible_labels": sorted({c["label"] for c in supported
                                          if c["label"] in (DataLabel.GENERATED_PREVIEW.value,)})}))
        return entries

    def _entry(self, run: dict, destination: str, payload: dict) -> dict:
        key = outbox_key(tenant_id=run["tenant_id"], task=run["run_id"], revision=run["revision"],
                         action="release", payload_digest=digest(payload), destination=destination)
        return {"outbox_id": f"OUT-{run['run_id']}-r{run['revision']}-{destination}", "idempotency_key": key,
                "run_id": run["run_id"], "destination": destination, "payload": payload}

    def write_outbox(self, entries: list[dict]) -> list[dict]:
        rows = []
        for e in entries:
            row, _created = self.store.outbox_put(outbox_id=e["outbox_id"], idempotency_key=e["idempotency_key"],
                                                  run_id=e["run_id"], destination=e["destination"],
                                                  payload=e["payload"])
            rows.append(row)
        return rows

    # -- dispatch ----------------------------------------------------------------------------------------
    def dispatch(self) -> list[dict]:
        """Deliver pending outbox rows; store one receipt per idempotency key; retry failures."""
        results = []
        for item in self.store.outbox_pending():
            with self.store.run_lock(item["run_id"]):
                # A concurrent retry or revocation may already have consumed this item.
                row = next((r for r in self.store.outbox_for(item["run_id"])
                            if r["outbox_id"] == item["outbox_id"]), None)
                if row and row["status"] in ("pending", "pending_verification"):
                    self._dispatch_one(row, results)
        return results

    def _dispatch_one(self, row: dict, results: list[dict]) -> None:
        run = self.store.get_run(row["run_id"])
        if not run or run["state"] != RunState.RELEASED.value or run.get("preview_revoked_at"):
            return
        # Hold an old patient-facing message while the case is under active triage.
        if row["destination"] == "patient_portal" and any(
                e["case_ref"] == run["case_ref"] for e in self.store.list_escalations(
                    run["tenant_id"], open_only=True)):
            return
        dest = self.destinations.get(row["destination"])
        if dest is None:
            return
        try:
            ack = dest.deliver(row["idempotency_key"], row["payload"])
            if not isinstance(ack, dict) or ack.get("accepted") is not True:
                raise ConnectionError("no positive acknowledgement")
        except OSError as exc:
            status = "failed" if row["attempts"] + 1 >= MAX_ATTEMPTS else "pending"
            self.store.outbox_mark(row["outbox_id"], status)
            self.store.audit(action="outbox.retry" if status == "pending" else "outbox.failed",
                             actor="system:outbox", run_id=row["run_id"],
                             detail={"destination": row["destination"], "error": str(exc),
                                     "attempt": row["attempts"] + 1})
            results.append({"outbox_id": row["outbox_id"], "status": status, "error": str(exc)})
            return
        receipt, created = self.store.receipt_put(
            receipt_id=f"RCPT-{row['outbox_id']}", idempotency_key=row["idempotency_key"],
            outbox_id=row["outbox_id"], run_id=row["run_id"], destination=row["destination"],
            status="delivered", data=ack)
        self.store.outbox_mark(row["outbox_id"], "delivered")
        self.store.audit(action="outbox.delivered", actor="system:outbox", run_id=row["run_id"],
                         detail={"destination": row["destination"], "receipt": receipt["receipt_id"],
                                 "duplicate_at_destination": ack.get("duplicate"), "new_receipt": created})
        results.append({"outbox_id": row["outbox_id"], "status": "delivered", "receipt": receipt["receipt_id"]})
        if self.bus is not None:
            self.bus.publish(row["run_id"], "outbox.delivered", {"destination": row["destination"],
                                                                 "receipt": receipt["receipt_id"]})
