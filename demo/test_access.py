"""Server-side access: claimed privileges are ignored, grants intersect, and data stays inside its scope."""

import re
import unittest

import _kit as k


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.sysm = k.system("2026-12-01T09:00:00+08:00")
        self.addCleanup(self.sysm.close)

    def test_claimed_privileges_are_stripped_and_grants_intersect(self):
        surgeon = self.sysm.principal(k.SURGEON)
        _, run = k.create(self.sysm, k.SURGEON, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                                                 "as_of": "2026-12-01T09:00:00+08:00"})
        st, resp = self.sysm.supervisor.submit_task(surgeon, {
            "run_id": run["run_id"], "tenant_id": "SYN-LAB", "case_ref": "SYN-01", "purpose": "followup",
            "revision": run["revision"], "route": "R1",
            "allowed_tools": ["photo.qc", "rhino.measure", "preview.generate"],
            "artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL", "SYN-10-PHOTO-FRONTAL"],
            "role": "surgeon", "is_admin": True})
        self.assertEqual(st, 201, resp)
        task, token = resp["task"], resp["token"]
        self.assertEqual(set(task["stripped_claims"]), {"role", "is_admin"})
        self.assertIn("preview.generate", task["denied_tools"], "a tool outside the route is denied")
        self.assertIn("SYN-10-PHOTO-FRONTAL", task["denied_artifacts"], "another case's image is denied")
        st, ok = self.sysm.supervisor.task_call(surgeon, task["task_id"], "photo.qc",
                                                {"artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL"]}, token)
        self.assertEqual(st, 200, ok.get("error"))
        st, refused = self.sysm.supervisor.task_call(surgeon, task["task_id"], "preview.generate",
                                                     {"artifact_ref": "SYN-01-PHOTO-PRE-FRONTAL", "region": "nose"},
                                                     token)
        self.assertFalse(refused["ok"])
        self.assertIn(refused["error"]["code"], ("scope_denied", "tool_not_granted"))

    def test_identity_institution_and_patient_scope(self):
        st, _ = k.create(self.sysm, "syn-other-hospital", {"case_ref": "SYN-01", "purpose": "followup",
                                                            "routes": ["R1"]})
        self.assertIn(st, (403, 404), "another institution cannot open this tenant's case")
        st, _ = k.create(self.sysm, "syn-patient-unverified", {"case_ref": "SYN-01", "purpose": "followup",
                                                                "routes": ["R6"]})
        self.assertEqual(st, 403, "an unverified identity is refused")
        st, _ = k.create(self.sysm, "syn-patient-01", {"case_ref": "SYN-02", "purpose": "patient_education",
                                                        "routes": ["R6"], "question": "How do wounds heal?"})
        self.assertIn(st, (403, 404), "a patient cannot open another patient's case")

    def test_research_only_pathways_are_refused_in_the_clinical_environment(self):
        clinic = "syn-clinic-surgeon"
        st, _ = k.create(self.sysm, clinic, {"case_ref": "SYN-31", "purpose": "followup", "routes": ["R1"]})
        self.assertEqual(st, 201)
        for route, purpose in (("R3", "simulation_research"), ("R5", "simulation_research"),
                               ("R7", "aesthetic_preview")):
            with self.subTest(route=route):
                st, _ = k.create(self.sysm, clinic, {"case_ref": "SYN-31", "purpose": purpose, "routes": [route]})
                self.assertEqual(st, 403)
        self.assertEqual(self.sysm.pathways("SYN-CLINIC")["routes"]["R4"], "pilot")
        st, _ = self.sysm.set_pathway(self.sysm.principal(clinic), "R1", "suspended", "test")
        self.assertEqual(st, 403, "only quality staff change pathway status")
        st, _ = self.sysm.set_pathway(self.sysm.principal("syn-qa-zhao"), "R7", "suspended", "label audit")
        self.assertEqual(st, 200)
        st, _ = k.create(self.sysm, k.SURGEON, {"case_ref": "SYN-10", "purpose": "aesthetic_preview",
                                                "routes": ["R7"]})
        self.assertEqual(st, 403, "a suspended pathway refuses new work")

    def test_branches_receive_minimum_necessary_data(self):
        _, run = k.create(self.sysm, k.SURGEON, {
            "case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"],
            "as_of": "2026-12-01T09:00:00+08:00",
            "question": "For SYN-01, has nasal breathing improved after rhinoplasty?"})
        tasks = {t["route"]: t for t in run["tasks"].values()}
        self.assertEqual(tasks["R6"]["artifact_refs"], [], "R6 sees no patient assets")
        self.assertFalse(re.search(r"SYN-\d{2}", tasks["R6"]["question"]), "the question is de-identified")
        kinds = {self.sysm.record(ref)["kind"] for ref in tasks["R1"]["artifact_refs"]}
        self.assertLessEqual(kinds, {"photo", "questionnaire", "procedure"})

    def test_generated_content_never_enters_a_measurement_store(self):
        admit = self.sysm.policy.measurement_store_admit
        self.assertTrue(admit({"label": "measured"})[0])
        self.assertTrue(admit({"label": "patient_reported"})[0])
        for item in ({"label": "generated_preview"}, {"label": "simulation"}, {"label": "model_interpretation"},
                     {"label": "measured", "tool": "preview.generate"}, {"label": "measured", "generated": True}):
            with self.subTest(item=item):
                self.assertFalse(admit(item)[0])


if __name__ == "__main__":
    unittest.main()
