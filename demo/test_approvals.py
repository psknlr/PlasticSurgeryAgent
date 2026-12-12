"""Duplicate approvals yield one mock receipt; keys and digests bind exactly what the design names."""

import unittest
from datetime import timedelta

import _kit as k
from _kit import S
from plasticraft.agents.approvals import approval_binding, outbox_key
from plasticraft.util import fmt_ts, parse_ts


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.sysm = k.system("2026-12-01T15:00:00+08:00")
        self.addCleanup(self.sysm.close)
        _, self.run = k.create(self.sysm, k.STAFF, {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"],
                                                    "as_of": "2026-12-01T15:00:00+08:00"})
        self.assertEqual(self.run["state"], S.PENDING_APPROVAL.value)

    def receipts_per_destination(self):
        per = {}
        for r in self.sysm.store.receipts_for(self.run["run_id"]):
            per[r["destination"]] = per.get(r["destination"], 0) + 1
        return per

    def test_duplicate_approvals_yield_one_receipt(self):
        st1, r1 = k.approve(self.sysm, k.SURGEON, self.run)
        st2, r2 = k.approve(self.sysm, k.SURGEON, self.run)
        self.assertEqual((st1, r1["run"]["state"]), (200, S.RELEASED.value))
        self.assertEqual(st2, 200)
        self.assertTrue(r2.get("idempotent_replay"))
        self.sysm.approvals.dispatch()
        self.sysm.approvals.dispatch()
        per = self.receipts_per_destination()
        self.assertTrue(per)
        self.assertEqual(set(per.values()), {1}, per)

    def test_failed_delivery_is_retried_and_receipted_once(self):
        dest = self.sysm.approvals.destinations["ehr_writeback"]
        dest.fail_next = 1  # the record system is down when the clinician signs
        st, resp = k.approve(self.sysm, k.SURGEON, self.run)
        self.assertEqual(resp["run"]["state"], S.RELEASED.value)
        first = {r["outbox_id"].rsplit("-", 1)[-1]: r["status"] for r in resp["dispatch"]}
        self.assertEqual(first.get("ehr_writeback"), "pending", "a failed delivery stays pending for retry")
        self.assertNotIn("ehr_writeback", self.receipts_per_destination(), "no receipt before acknowledgment")
        self.sysm.approvals.dispatch()
        self.sysm.approvals.dispatch()
        self.assertEqual(self.receipts_per_destination().get("ehr_writeback"), 1)
        self.assertEqual(len(dest.received), 1, "the destination stored the write once")

    def test_idempotency_key_covers_institution_task_revision_action_payload_and_destination(self):
        base = dict(tenant_id="SYN-LAB", task="RUN-SYN-02-R2", revision=1, action="release",
                    payload_digest="sha256:aa", destination="ehr_writeback")
        key = outbox_key(**base)
        self.assertEqual(key, outbox_key(**base), "deterministic")
        for field, other in (("tenant_id", "SYN-OTHER"), ("task", "RUN-SYN-02-R1"), ("revision", 2),
                             ("action", "reject"), ("payload_digest", "sha256:bb"), ("destination", "patient_portal")):
            with self.subTest(field=field):
                self.assertNotEqual(key, outbox_key(**{**base, field: other}))

    def test_approval_digest_binds_snapshot_draft_and_purpose(self):
        stored = self.sysm.store.get_run(self.run["run_id"])
        binding = approval_binding(stored)
        self.assertEqual(binding["snapshot_digest"], stored["snapshot"]["digest"])
        self.assertEqual(binding["draft_digest"], stored["draft"]["digest"])
        self.assertEqual(binding["purpose"], "release_clinical_output")
        st, resp = k.approve(self.sysm, k.SURGEON, self.run)
        record = resp["run"]["decisions"][-1]
        self.assertEqual(record["signature"]["purpose"], "release_clinical_output")
        self.assertTrue(record["signature"]["expires_at"], "the signature expires")

    def test_signature_validity_is_bounded(self):
        req = k.packet(self.sysm, k.SURGEON, self.run)["signature_requirements"]
        self.assertEqual((req["default_validity_minutes"], req["max_validity_minutes"]), (15, 30))
        now = self.sysm.clock.now()
        too_long = fmt_ts(now + timedelta(minutes=31))
        st, resp = k.approve(self.sysm, k.SURGEON, self.run, signature={"expires_at": too_long})
        self.assertEqual((st, resp.get("error")), (400, "signature_validity_too_long"))
        st, resp = k.approve(self.sysm, k.SURGEON, self.run, signature={"expires_at": "tomorrow"})
        self.assertEqual((st, resp.get("error")), (400, "invalid_expires_at"), "a malformed expiry is not replaced")
        st, resp = k.approve(self.sysm, k.SURGEON, self.run)
        self.assertEqual(st, 200, resp)
        expires = parse_ts(resp["run"]["decisions"][-1]["signature"]["expires_at"])
        self.assertEqual(expires - now, timedelta(minutes=15), "default validity")


if __name__ == "__main__":
    unittest.main()
