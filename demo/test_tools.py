"""Tool registry and gateway: approved versions only, fixed examples at startup, typed and scoped calls."""

import dataclasses
import unittest

import _kit as k
from _kit import S
from plasticraft.tools.registry import ToolRegistry, build_registry

# The design's sample task envelope (p. 17), against the synthetic follow-up case SYN-02.
SAMPLE = {"tenant_id": "SYN-LAB", "case_ref": "SYN-02", "purpose": "followup", "revision": 1,
          "as_of": "2026-12-01T10:00:00+08:00", "route": "R2", "allowed_tools": ["photo.qc"],
          "artifact_refs": ["SYN-02-PHOTO-01"], "budget": {"max_rounds": 6, "max_calls": 12, "max_rewrites": 2}}


class RegistryTests(unittest.TestCase):
    def test_every_tool_passes_its_self_test_and_matches_the_lockfile(self):
        reg = build_registry(run_self_tests=False, enforce_lock=True)
        results = reg.run_self_tests()
        self.assertEqual(len(results), 25)
        failed = {n: r["detail"] for n, r in results.items() if not r["ok"]}
        self.assertEqual(failed, {})
        self.assertEqual(reg.verify_lock(), {})
        self.assertTrue(all(reg.is_enabled(n) for n in reg.names()))

    def test_unverified_tools_are_disabled(self):
        live = build_registry(run_self_tests=False, enforce_lock=False)
        reg = ToolRegistry(enforce_lock=True)
        # A tool without a fixed example cannot be approved.
        reg.register(dataclasses.replace(live.get("timeline.build"), self_test=None))
        # A tool whose code differs from the approved lockfile entry is disabled.
        reg.register(dataclasses.replace(live.get("wound.measure"), func=lambda ctx, inputs: {}))
        reg.register(live.get("photo.qc"))
        results = reg.run_self_tests()
        self.assertEqual(results["timeline.build"]["detail"], "no self-test declared")
        self.assertFalse(reg.is_enabled("timeline.build"))
        problems = reg.verify_lock()
        self.assertEqual(problems.get("wound.measure"), "source changed since approval")
        self.assertFalse(reg.is_enabled("wound.measure"))
        self.assertTrue(reg.is_enabled("photo.qc"))


class SampleEnvelopeTests(unittest.TestCase):
    def setUp(self):
        self.sysm = k.system("2026-12-01T10:00:00+08:00")
        self.addCleanup(self.sysm.close)
        _, self.run = k.create(self.sysm, k.STAFF, {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                                                    "as_of": "2026-12-01T10:00:00+08:00"})

    def test_photo_qc_branch_returns_versioned_flags_and_the_area_is_suppressed(self):
        staff = self.sysm.principal(k.STAFF)
        st, resp = self.sysm.supervisor.submit_task(staff, {**SAMPLE, "run_id": self.run["run_id"]})
        self.assertEqual(st, 201, resp)
        self.assertEqual(resp["task"]["allowed_tools"], ["photo.qc"], "this branch can only check photo quality")
        st, res = self.sysm.supervisor.task_call(staff, resp["task"]["task_id"], "photo.qc",
                                                 {"artifact_refs": ["SYN-02-PHOTO-01"]}, resp["token"])
        self.assertEqual(st, 200)
        self.assertEqual(res["version"], "1.4.0")
        self.assertTrue(res["provenance"]["inputs_digest"].startswith("sha256:"))
        item = res["output"]["items"][0]
        self.assertIn("no_scale", [i["code"] for i in item["issues"]])
        self.assertTrue(item["retake"], "precise retake instructions")
        st, other = self.sysm.supervisor.task_call(staff, resp["task"]["task_id"], "wound.measure",
                                                   {"artifact_refs": ["SYN-02-PHOTO-01"]}, resp["token"])
        self.assertFalse(other["ok"], "tools outside the envelope are refused")
        # The run itself asks for a scaled retake; declining it still yields a draft without any area value.
        self.assertEqual(self.run["state"], S.RETAKE.value)
        gap = next(g for g in self.run["gaps"].values() if g["type"] == "retake")
        st, resp = k.events(self.sysm, k.STAFF, self.run, [{"type": "answer", "payload": {"gap_id": gap["gap_id"],
                                                                                          "skip": True}}])
        run = resp["run"]
        self.assertEqual(run["state"], S.PENDING_APPROVAL.value)
        self.assertFalse([c for c in k.claims(run, "R2") if c["kind"] == "change"], "no area or percent change")
        contour = [c for c in k.claims(run, "R2") if c["kind"] == "contour"]
        self.assertTrue(contour and "withheld" in contour[0]["text"])


if __name__ == "__main__":
    unittest.main()
