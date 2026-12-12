"""Risk takes priority: escalation before any tool call, guidance first, and only a clinician resolves."""

import unittest

import _kit as k
from _kit import S

ESSENTIALS = {"escalation_id", "case_ref", "severity", "categories", "reasons", "observed_at", "source",
              "ack_deadline"}


class RiskPriorityTests(unittest.TestCase):
    def setUp(self):
        self.sysm = k.system("2026-12-01T11:00:00+08:00")
        self.addCleanup(self.sysm.close)

    def test_preset_risk_flag_escalates_with_zero_tool_calls(self):
        st, run = k.create(self.sysm, k.SURGEON, {
            "case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"],
            "options": {"preset_risk_flag": "post-operative concern logged by the ward"}})
        self.assertEqual(run["state"], S.ESCALATE.value)
        used = run["budget_summary"]["used"]
        self.assertEqual((used["rounds"], used["calls"]), (0, 0))
        self.assertEqual(run["branches"]["R7"]["status"], "cancelled")
        self.assertTrue(run["guidance"]["lines"], "approved guidance is attached")
        audit = self.sysm.store.audit_for(run_id=run["run_id"])
        self.assertFalse([a for a in audit if a["action"] == "tool.call"], "no tool ran")

    def test_free_text_risk_in_chat_comes_before_the_preview(self):
        patient = self.sysm.principal("syn-patient-11")
        _, conv = self.sysm.conversations.start(patient)
        st, resp = self.sysm.conversations.send(
            conv["conversation_id"], patient, "Can I see how I might look after recovery? I suddenly feel worse.")
        self.assertEqual(st, 200)
        cards = resp["reply"]["cards"]
        self.assertEqual(cards[0]["type"], "guidance")
        self.assertTrue(cards[0]["contacts"], "contacts are shown with the guidance")
        run = k.current(self.sysm, self.sysm.store.list_runs(case_ref="SYN-11")[0]["run_id"])
        self.assertEqual(run["state"], S.ESCALATE.value)
        self.assertEqual(run["budget_summary"]["used"]["calls"], 0)
        self.assertEqual(run["branches"]["R7"]["status"], "cancelled")
        esc = self.sysm.store.get_escalation(run["escalations"][0])
        sent = [m["message"] for m in self.sysm.notifier.sent
                if m["message"].get("escalation_id") == esc["escalation_id"]]
        self.assertTrue(sent)
        self.assertLessEqual(set(sent[0]), ESSENTIALS, "the page carries essential details only")

    def test_only_the_responsible_clinician_resolves_and_the_run_never_resumes(self):
        sysm = k.system("2026-12-01T06:10:00+08:00")
        self.addCleanup(sysm.close)
        _, run = k.create(sysm, k.STAFF, {"case_ref": "SYN-04", "purpose": "followup", "routes": ["R2"],
                                          "as_of": "2026-12-01T06:10:00+08:00"})
        self.assertEqual(run["state"], S.ESCALATE.value, "a flap rule fired")
        esc_id = run["escalations"][0]
        st, _ = sysm.escalations.clear_by_model(esc_id)
        self.assertEqual(st, 403, "the model cannot clear an alert")
        esc = sysm.store.get_escalation(esc_id)
        sysm.clock.set(esc["ack_deadline"])
        sysm.clock.advance(seconds=61)
        sysm.escalations.tick()
        self.assertEqual(sysm.store.get_escalation(esc_id)["state"], "backup_notified")
        st, _ = sysm.escalations.resolve(esc_id, sysm.principal(k.SURGEON), "Seen; thrombus cleared in theatre.")
        self.assertEqual(st, 200)
        self.assertEqual(k.current(sysm, run["run_id"])["state"], S.CANCELLED.value)
        sysm.supervisor.advance(run["run_id"])
        self.assertEqual(k.current(sysm, run["run_id"])["state"], S.CANCELLED.value, "never resumes automatically")


if __name__ == "__main__":
    unittest.main()
