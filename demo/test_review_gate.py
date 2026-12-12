"""All seven routine pathways pause for review; release needs a surgeon's signature on the current draft."""

import unittest

import _kit as k
from _kit import S

# route -> (simulated start, requesting user, run request)
ROUTINE = {
    "R1": ("2026-12-01T09:00:00+08:00", k.SURGEON,
           {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"], "as_of": "2026-12-01T09:00:00+08:00"}),
    "R2": ("2026-12-01T15:00:00+08:00", k.STAFF,
           {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"], "as_of": "2026-12-01T15:00:00+08:00"}),
    "R3": ("2026-12-01T11:00:00+08:00", k.RESEARCHER,
           {"case_ref": "SYN-05", "purpose": "simulation_research", "routes": ["R3"]}),
    "R4": ("2026-12-01T11:00:00+08:00", k.SURGEON,
           {"case_ref": "SYN-06", "purpose": "followup", "routes": ["R4"]}),
    "R5": ("2026-12-01T11:00:00+08:00", k.RESEARCHER,
           {"case_ref": "SYN-07", "purpose": "simulation_research", "routes": ["R5"]}),
    "R6": ("2026-12-01T09:00:00+08:00", k.SURGEON,
           {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R6"], "as_of": "2026-12-01T09:00:00+08:00",
            "question": "Can photographs show whether nasal breathing improved after rhinoplasty?"}),
    "R7": ("2026-12-01T11:00:00+08:00", k.SURGEON,
           {"case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"]}),
}


def answer_open_questions(sysm, run):
    """Answer the one or two questions a routine run asks, as the responsible clinician would."""
    evs = []
    for g in run["open_questions"]:
        if g["type"] == "region_confirm":
            evs.append({"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose"}})
        else:
            evs.append({"type": "answer", "payload": {"gap_id": g["gap_id"],
                                                      "value": {"side": "right", "mirrored": "no"}}})
    st, resp = k.events(sysm, k.SURGEON, run, evs)
    assert st == 200, resp
    return resp["run"]


class ReviewGateTests(unittest.TestCase):
    def test_every_routine_pathway_pauses_for_review(self):
        for route, (start, token, body) in ROUTINE.items():
            with self.subTest(route=route):
                sysm = k.system(start)
                self.addCleanup(sysm.close)
                st, run = k.create(sysm, token, body)
                self.assertEqual(st, 201, run)
                for _ in range(2):
                    if run["state"] != S.NEED_INPUT.value:
                        break
                    run = answer_open_questions(sysm, run)
                self.assertEqual(run["state"], S.PENDING_APPROVAL.value, run.get("state_reason"))
                # Nothing leaves the system before a signature, however often the loop or the outbox runs.
                sysm.supervisor.advance(run["run_id"])
                sysm.approvals.dispatch()
                self.assertEqual(k.current(sysm, run["run_id"])["state"], S.PENDING_APPROVAL.value)
                self.assertEqual(sysm.store.receipts_for(run["run_id"]), [])

    def test_release_needs_a_surgeon_signature_on_the_current_draft(self):
        start, token, body = ROUTINE["R2"]
        sysm = k.system(start)
        self.addCleanup(sysm.close)
        _, run = k.create(sysm, token, body)
        digest = k.packet(sysm, k.SURGEON, run)["approval_digest"]
        approve = {"decision": "approve", "revision": run["revision"], "digest": digest}
        decide = sysm.supervisor.decide
        st, _ = decide(run["run_id"], sysm.principal(k.STAFF), approve)
        self.assertEqual(st, 403, "follow-up staff cannot sign")
        st, resp = decide(run["run_id"], sysm.principal(k.SURGEON), {**approve, "digest": "sha256:" + "0" * 64})
        self.assertEqual((st, resp.get("error")), (409, "digest_mismatch"))
        st, resp = decide(run["run_id"], sysm.principal(k.SURGEON), {**approve, "revision": run["revision"] + 1})
        self.assertEqual((st, resp.get("error")), (409, "stale_revision"))
        self.assertEqual(k.current(sysm, run["run_id"])["state"], S.PENDING_APPROVAL.value)
        st, resp = decide(run["run_id"], sysm.principal(k.SURGEON), approve)
        self.assertEqual(st, 200, resp)
        self.assertEqual(resp["run"]["state"], S.RELEASED.value)
        sysm.approvals.dispatch()
        self.assertTrue(sysm.store.receipts_for(run["run_id"]))

    def test_patients_see_only_signed_summaries(self):
        start, token, body = ROUTINE["R1"]
        sysm = k.system(start)
        self.addCleanup(sysm.close)
        _, run = k.create(sysm, token, body)
        run = answer_open_questions(sysm, run)
        patient = sysm.principal("syn-patient-01")
        _, conv = sysm.conversations.start(patient)
        st, before = sysm.conversations.send(conv["conversation_id"], patient, "Show me my summary")
        self.assertEqual(st, 200)
        self.assertFalse([c for c in before["reply"]["cards"] if c["type"] == "patient_summary"])
        st, resp = k.approve(sysm, k.SURGEON, run)
        self.assertEqual(resp["run"]["state"], S.RELEASED.value)
        st, after = sysm.conversations.send(conv["conversation_id"], patient, "Show me my summary")
        cards = [c for c in after["reply"]["cards"] if c["type"] == "patient_summary"]
        self.assertTrue(cards and cards[0]["paragraphs"], after["reply"]["text"])
        self.assertEqual(cards[0]["run_id"], run["run_id"])


if __name__ == "__main__":
    unittest.main()
