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


class BrowserBuildTests(unittest.TestCase):
    """tools/build_browser.py takes the MediaPipe runtime only from a tarball npm vouches for."""

    @staticmethod
    def _build_module():
        import importlib.util
        from pathlib import Path
        path = Path(__file__).resolve().parent.parent / "tools" / "build_browser.py"
        spec = importlib.util.spec_from_file_location("build_browser_under_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    @staticmethod
    def _tarball(files, link=None):
        import io
        import tarfile
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            for name, data in files.items():
                info = tarfile.TarInfo("package/" + name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            if link:
                info = tarfile.TarInfo("package/" + link)
                info.type, info.linkname = tarfile.SYMTYPE, "/etc/passwd"
                tar.addfile(info)
        return buf.getvalue()

    def test_runtime_files_come_only_from_a_tarball_matching_the_published_integrity(self):
        import base64
        import hashlib
        build = self._build_module()
        files = {name: name.encode() * 3 for name in build.MEDIAPIPE["files"]}
        blob = self._tarball(files)
        build.MEDIAPIPE["integrity"] = "sha512-" + base64.b64encode(hashlib.sha512(blob).digest()).decode()
        self.assertEqual(build.mediapipe_runtime(blob), files)
        with self.assertRaisesRegex(ValueError, "integrity"):
            build.mediapipe_runtime(blob + b"\0")
        linked = self._tarball({k: v for k, v in files.items() if k != "vision_bundle.mjs"}, link="vision_bundle.mjs")
        build.MEDIAPIPE["integrity"] = "sha512-" + base64.b64encode(hashlib.sha512(linked).digest()).decode()
        with self.assertRaisesRegex(ValueError, "regular file"):
            build.mediapipe_runtime(linked)

    def test_the_workers_site_puts_the_workspace_beside_the_capture_page(self):
        import contextlib
        import hashlib
        import io
        import json
        import sys
        import tempfile
        import unittest.mock
        from pathlib import Path
        build = self._build_module()
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source, assets = tmp / "facefit", tmp / "assets"
            source.mkdir()
            for name in build.CODE:  # the capture page's own sources, and stand-in downloads its lock vouches for
                (source / name).write_bytes((build.SOURCE / name).read_bytes())
            lock = {}
            for name in sorted(build.ASSETS):
                data = f"stand-in {name}".encode()
                (assets / name).parent.mkdir(parents=True, exist_ok=True)
                (assets / name).write_bytes(data)
                lock[name] = hashlib.sha256(data).hexdigest()
            (source / "assets.lock.json").write_text(json.dumps(lock), encoding="utf-8")
            build.SOURCE = source
            site = tmp / "site"
            build.stage(site, assets, workspace=True)
            self.assertIn("./static/facefit/main.js", (site / "index.html").read_text(encoding="utf-8"),
                          "the site's / is the capture page")
            self.assertIn('src="./main.js', (site / "static/facefit/index.html").read_text(encoding="utf-8"))
            workspace = [f for f in build.STATIC.rglob("*") if f.is_file() and "__pycache__" not in f.parts]
            self.assertIn(build.STATIC / "js/next.js", workspace)
            for f in workspace:
                self.assertEqual((site / "static" / f.relative_to(build.STATIC)).read_bytes(), f.read_bytes(), f)
            self.assertFalse((site / ".nojekyll").exists() or (site / "CNAME").exists(), "GitHub Pages' files only")

            # a file both use must be the same bytes: a capture page with its own copy stops the build
            other = tmp / "other"
            (other / "static/js").mkdir(parents=True)
            (other / "static/js/twin_evidence.js").write_text("// another copy\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "twin_evidence.js differs"):
                build.add_workspace(other)

            argv = ["build_browser.py", "--out", str(tmp / "x"), "--workspace", "--cname", "plasti.impf.ai"]
            with unittest.mock.patch.object(sys, "argv", argv), contextlib.redirect_stderr(io.StringIO()) as err, \
                    self.assertRaises(SystemExit):
                build.main()
            self.assertIn("--cname is for GitHub Pages", err.getvalue())

    def test_the_browser_model_is_the_twin_workers_pinned_model(self):
        import json
        from pathlib import Path
        from plasticraft.twin.models import MODELS
        build = self._build_module()
        lock = json.loads((Path(build.SOURCE) / "assets.lock.json").read_text(encoding="utf-8"))
        self.assertEqual(build.MODEL_URL, MODELS["face_landmarker.task"]["url"])
        self.assertEqual(lock["face_landmarker.task"], MODELS["face_landmarker.task"]["sha256"])
        self.assertTrue(set(build.MEDIAPIPE["files"]) <= set(lock))
