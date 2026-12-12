"""New input creates a revision that recomputes only what it affects; stale writes and late data are refused."""

import unittest

import _kit as k
from _kit import S

CASE_A = {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"],
          "as_of": "2026-12-01T09:00:00+08:00",
          "question": "Six months after rhinoplasty: what changed on the photographs, and has nasal breathing improved?"}


class RevisionTests(unittest.TestCase):
    def setUp(self):
        self.sysm = k.system("2026-12-01T09:00:00+08:00")
        self.addCleanup(self.sysm.close)

    def case_a(self):
        st, run = k.create(self.sysm, k.SURGEON, dict(CASE_A))
        self.assertEqual(run["state"], S.NEED_INPUT.value)
        self.assertEqual(len(run["open_questions"]), 1, "asks exactly one question")
        self.assertIn("mirror", run["open_questions"][0]["text"].lower())
        return run

    def test_answer_and_landmark_edit_recompute_only_affected_work(self):
        run = self.case_a()
        sset = next(s for s in k.outputs(self.sysm, run, "R1", "landmarks")["sets"]
                    if s["ref"] == "SYN-01-PHOTO-POST-FRONTAL")
        name = sorted(sset["landmarks"])[0]
        x, y = sset["landmarks"][name]
        gap = run["open_questions"][0]["gap_id"]
        st, resp = k.events(self.sysm, k.SURGEON, run, [
            {"type": "answer", "payload": {"gap_id": gap, "value": {"side": "right", "mirrored": "no"}}},
            {"type": "landmark_edit", "payload": {"ref": "SYN-01-PHOTO-POST-FRONTAL", "landmarks": {name: [x + 3.0, y]}}}])
        self.assertEqual(st, 200)
        run = resp["run"]
        self.assertEqual(run["revision"], 2)
        trace = "\n".join(t["detail"] for t in run["trace"])
        self.assertIn("recompute R1", trace)
        self.assertIn("retain R2, R6", trace, "unaffected retrieval and follow-up results are kept")
        self.assertEqual(run["state"], S.PENDING_APPROVAL.value)

    def test_stale_and_duplicate_events(self):
        run = self.case_a()
        gap = run["open_questions"][0]["gap_id"]
        answer = {"event_id": "EV-TEST-ANSWER-1", "type": "answer",
                  "payload": {"gap_id": gap, "value": {"side": "right", "mirrored": "no"}}}
        st, resp = k.events(self.sysm, k.SURGEON, run, [dict(answer)])
        self.assertEqual(st, 200)
        st, again = k.events(self.sysm, k.SURGEON, run, [dict(answer)])
        self.assertEqual(st, 200)
        self.assertTrue(again.get("duplicate"), "the same event id is applied once")
        st, stale = k.events(self.sysm, k.SURGEON, run, [{"type": "message", "payload": {"text": "late"}}],
                             revision=1)
        self.assertEqual((st, stale.get("error")), (409, "stale_revision"))

    def test_late_result_for_a_superseded_revision_is_quarantined(self):
        run = self.case_a()
        surgeon = self.sysm.principal(k.SURGEON)
        st, resp = self.sysm.supervisor.submit_task(surgeon, {
            "run_id": run["run_id"], "tenant_id": "SYN-LAB", "case_ref": "SYN-01", "purpose": "followup",
            "revision": run["revision"], "route": "R1", "allowed_tools": ["photo.qc"],
            "artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL"]})
        self.assertEqual(st, 201, resp)
        task_id = resp["task"]["task_id"]
        gap = run["open_questions"][0]["gap_id"]
        k.events(self.sysm, k.SURGEON, run, [{"type": "answer", "payload": {
            "gap_id": gap, "value": {"side": "right", "mirrored": "no"}}}])
        st, late = self.sysm.supervisor.submit_task_result(surgeon, task_id, {
            "revision": 1, "tool": "photo.qc", "result": {"usable": True}})
        self.assertEqual(st, 409)
        self.assertTrue(late["quarantined"])
        self.assertEqual(len(self.sysm.store.get_run(run["run_id"])["quarantine"]), 1)

    def test_records_visible_after_the_cutoff_are_excluded(self):
        sysm = k.system("2026-12-01T10:00:00+08:00")
        self.addCleanup(sysm.close)
        st, run = k.create(sysm, k.STAFF, {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                                           "as_of": "2026-12-01T10:00:00+08:00"})
        excluded = {e["ref"]: e["reason"] for e in run["snapshot"]["excluded"]}
        self.assertTrue(any("NOTE" in ref for ref in excluded), excluded)
        used = {r["ref"] for r in run["snapshot"]["records"]}
        self.assertFalse(used & set(excluded), "excluded records never enter the analysis")
        st, future = k.create(sysm, k.STAFF, {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                                              "as_of": "2026-12-01T12:00:00+08:00"})
        self.assertGreaterEqual(st, 400, "a cutoff in the future is refused")

    def test_budget_stop_never_exceeds_the_limit_and_rescope_continues(self):
        st, run = k.create(self.sysm, k.SURGEON, {**CASE_A, "options": {"budget": {"max_calls": 4}}})
        self.assertEqual(run["state"], S.BUDGET_STOP.value)
        self.assertLessEqual(run["budget_summary"]["used"]["calls"], 4)
        st, _ = k.events(self.sysm, k.STAFF, run, [{"type": "rescope", "payload": {"extra_calls": 8}}])
        self.assertEqual(st, 403, "only a surgeon may extend the budget")
        st, resp = k.events(self.sysm, k.SURGEON, run, [{"type": "rescope", "payload": {"extra_calls": 8,
                                                                                         "extra_rounds": 2}}])
        self.assertIn(resp["run"]["state"], (S.NEED_INPUT.value, S.PENDING_APPROVAL.value))


if __name__ == "__main__":
    unittest.main()
