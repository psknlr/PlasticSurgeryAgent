"""3D twins over the API: the capture manifest, frame checks, consent, roles, reconstruction jobs, served files,
audit and the demo twin.

Reconstruction itself is replaced by a stand-in runner (``TwinStore(runner=...)``), so these tests need neither the
toolchain nor real photographs: the frames have JPEG markers and a dummy scan, which is all the server reads before
reconstruction. Skipped when the optional API extra (FastAPI and httpx) is not installed.
"""

import hashlib
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import _kit as k

from plasticraft.twin import jobs, manifest as rules

try:
    from fastapi.testclient import TestClient

    from plasticraft.api import twins as twin_api
    from plasticraft.api.app import create_app
except ImportError:  # pragma: no cover - the API extra is optional
    TestClient = None

DEMO = Path(k.ROOT) / "plasticraft" / "api" / "static" / "models" / "twin-demo"
SIZE = (1512, 2016)


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def jpeg(width=SIZE[0], height=SIZE[1], *, exif=False, salt=b""):
    """SOI, JFIF, optional EXIF, SOF0, a placeholder scan (to make each frame unique) and EOI."""
    def seg(marker, body):
        return bytes([0xFF, marker]) + (len(body) + 2).to_bytes(2, "big") + body
    out = b"\xff\xd8" + seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
    if exif:
        out += seg(0xE1, b"Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x00")
    out += seg(0xC0, bytes([8]) + height.to_bytes(2, "big") + width.to_bytes(2, "big") + bytes([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]))
    out += seg(0xDA, bytes([3, 1, 0, 2, 17, 3, 17, 0, 63, 0]))
    return out + b"synthetic test frame " + salt.replace(b"\xff", b"\xff\x00") + b"\xff\xd9"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def capture(n_capture=20, *, recorded_by="U-SURG-01", synthetic=False, frames=None):
    """A manifest and its frames' bytes."""
    data = {}
    entries = []
    for i in range(n_capture):
        data[f"f{i:03d}.jpg"] = jpeg(salt=b"c%d" % i)
        entries.append({"file": f"f{i:03d}.jpg", "role": "capture"})
    for v in rules.HOLDOUT_VIEWS:
        data[f"holdout_{v}.jpg"] = jpeg(salt=v.encode())
        entries.append({"file": f"holdout_{v}.jpg", "role": "holdout", "holdout_view": v})
    data.update(frames or {})
    for e in entries:
        e.update(sha256=sha(data[e["file"]]), bytes=len(data[e["file"]]))
    consent = ({"scope": ["reconstruction"], "synthetic": True} if synthetic else
               {"scope": ["reconstruction", "case_record"], "recorded_by": recorded_by,
                "recorded_at": "2026-12-01T10:00:00+08:00", "statement": "Explained and agreed in clinic."})
    m = {"schema": rules.SCHEMA, "capture_id": "SYN-01-20261201-100000", "subject": {"kind": "face"},
         "consent": consent, "device": {"model": "test phone", "camera": "rear", "width": SIZE[0], "height": SIZE[1]},
         "protocol": rules.PROTOCOL["id"], "kit": json.loads(json.dumps(rules.KIT)), "frames": entries}
    return m, data


def stand_in(capture_dir, out_dir, work_dir, log):
    """Reconstruct nothing: write the demo twin's report and placeholder models, as the pipeline would."""
    log("[qc] stand-in")
    log("[refine] stand-in")
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "qa").mkdir(exist_ok=True)
    models = {"twin.glb": b"glTF stand-in", "twin.ply": b"ply stand-in"}
    for name, b in models.items():
        (out_dir / name).write_bytes(b)
    (out_dir / "qa" / "holdout_front.jpg").write_bytes(jpeg(salt=b"evidence"))
    (out_dir / "record.json").write_text("{}")          # not a twin file: must never be served
    report = json.loads((DEMO / "twin.json").read_text())
    report["capture_id"] = json.loads((capture_dir / "manifest.json").read_text())["capture_id"]
    report["files"] = {name: sha(b) for name, b in models.items()}
    report["files"]["qa/holdout_front.jpg"] = sha((out_dir / "qa" / "holdout_front.jpg").read_bytes())
    (out_dir / "twin.json").write_text(json.dumps(report))
    return report


def failing(capture_dir, out_dir, work_dir, log):
    log("[sfm] stand-in")
    raise RuntimeError("only 3 of 23 frames registered")


AVAILABLE = {"available": True, "missing_packages": [], "face_model": "ok", "install": None}
MISSING = {"available": False, "missing_packages": ["pycolmap"], "face_model": "not checked", "install": "pip install …"}


@unittest.skipIf(TestClient is None, "install the API extra: pip install -e '.[api]'")
class TwinApiTests(unittest.TestCase):
    def client(self, runner=stand_in):
        root = tempfile.mkdtemp(prefix="plasticraft-twin-test-")
        self.addCleanup(shutil.rmtree, root, True)
        self.system = k.system()
        self.store = jobs.TwinStore(Path(root), runner=runner)
        c = TestClient(create_app(system=self.system, twin_store=self.store))
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)
        return c

    def create(self, c, m, token=k.SURGEON, case_ref="SYN-01", status=201):
        r = c.post("/v1/twins", json={"case_ref": case_ref, "manifest": m}, headers=auth(token))
        self.assertEqual(r.status_code, status, r.text)
        return r.json()

    def upload(self, c, twin, data, token=k.SURGEON):
        rec = None
        for name in twin["missing_frames"]:
            r = c.put(f"/v1/twins/{twin['twin_id']}/frames/{name}", content=data[name], headers=auth(token))
            self.assertEqual(r.status_code, 200, r.text)
            rec = r.json()
        return rec

    def audits(self, action):
        return [a for a in self.system.store.audit_for(limit=500) if a["action"] == action]

    # ------------------------------------------------------------------------------------------------- protocol
    def test_protocol_gives_the_kit_the_limits_and_the_grades(self):
        c = self.client()
        p = c.get("/v1/twins/protocol", headers=auth(k.STAFF)).json()
        self.assertEqual((p["capture_schema"], p["twin_schema"]), (rules.SCHEMA, rules.TWIN_SCHEMA))
        self.assertEqual(p["grades"], rules.GRADES)
        self.assertEqual(len(p["protocol"]["rings"]), 3)
        sheet = c.get(p["kit_sheet"])
        self.assertEqual(sheet.status_code, 200)
        self.assertIn(b"<svg", sheet.content[:400])
        self.assertEqual(c.get("/v1/twins/protocol").status_code, 401)

    # ------------------------------------------------------------------------------------------------- manifest
    def test_the_manifest_is_checked_before_any_frame(self):
        c = self.client()
        m, _ = capture()
        cases = {
            "a stray identifying key": dict(m, subject={"kind": "face", "name": "Synthetic Person"}),
            "too few capture frames": dict(m, frames=m["frames"][:5]),
            "frames too small": dict(m, device={"width": 640, "height": 480}),
            "no consent": {key: v for key, v in m.items() if key != "consent"},
            "consent without reconstruction": dict(m, consent=dict(m["consent"], scope=["research"])),
            "a folder in a file name": dict(m, frames=[dict(m["frames"][0], file="../f000.jpg")] + m["frames"][1:]),
        }
        for why, bad in cases.items():
            with self.subTest(why):
                r = c.post("/v1/twins", json={"case_ref": "SYN-01", "manifest": bad}, headers=auth(k.SURGEON))
                self.assertEqual(r.status_code, 422, why)
                self.assertTrue(r.json().get("errors") or r.json().get("detail"), r.text)
        self.assertEqual(self.store.list("SYN-LAB"), [], "nothing is stored for a refused manifest")

    def test_consent_is_recorded_by_the_uploader(self):
        c = self.client()
        m, _ = capture(recorded_by="U-STAFF-01")
        r = c.post("/v1/twins", json={"case_ref": "SYN-01", "manifest": m}, headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 422)
        self.assertIn("consent", r.text)
        twin = self.create(c, m, token=k.STAFF)
        self.assertEqual(twin["state"], "awaiting_frames")
        created = self.audits("twin.created")
        self.assertEqual(created[0]["actor"], "U-STAFF-01")
        self.assertEqual(created[0]["detail"]["consent"], ["case_record", "reconstruction"])

    def test_capturing_is_for_the_clinical_team(self):
        c = self.client()
        m, _ = capture(synthetic=True)
        self.create(c, m, token=k.RESEARCHER, case_ref="SYN-05", status=403)
        self.create(c, m, token=k.SURGEON, case_ref="SYN-99", status=404)

    # ------------------------------------------------------------------------------------------------- frames
    def test_every_frame_is_the_one_the_manifest_names(self):
        c = self.client()
        small, exif = jpeg(1080, 1440, salt=b"small"), jpeg(exif=True, salt=b"exif")
        m, data = capture(frames={"f000.jpg": small, "f001.jpg": exif})
        twin = self.create(c, m)
        url = f"/v1/twins/{twin['twin_id']}/frames"
        self.assertEqual(c.put(f"{url}/f999.jpg", content=data["f002.jpg"], headers=auth(k.SURGEON)).status_code, 404)
        self.assertEqual(c.put(f"{url}/f002.jpg", content=data["f003.jpg"], headers=auth(k.SURGEON)).status_code, 422)
        self.assertEqual(c.put(f"{url}/f002.jpg", content=b"GIF89a" + data["f002.jpg"], headers=auth(k.SURGEON)).status_code, 422)
        r = c.put(f"{url}/f000.jpg", content=small, headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 422)
        self.assertIn("same camera", r.text)
        r = c.put(f"{url}/f001.jpg", content=exif, headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 422)
        self.assertIn("EXIF", r.text)
        self.assertEqual(c.put(f"{url}/f002.jpg", content=data["f002.jpg"], headers=auth(k.RESEARCHER)).status_code, 403)
        rec = c.put(f"{url}/f002.jpg", content=data["f002.jpg"], headers=auth(k.SURGEON)).json()
        self.assertEqual(rec["frames"], {"expected": 23, "received": 1})
        self.assertNotIn("f002.jpg", rec["missing_frames"])

    def test_a_frame_is_measured_as_it_arrives(self):
        c = self.client()
        m, data = capture()
        twin = self.create(c, m)
        url = f"/v1/twins/{twin['twin_id']}/frames/f002.jpg"
        quarter = rules.LIMITS["max_frame_bytes"] // 4 + 1
        r = c.put(url, content=(b"\0" * quarter for _ in range(4)), headers=auth(k.SURGEON))   # no length declared
        self.assertEqual(r.status_code, 413, r.text)
        self.assertEqual(c.put(url, content=data["f002.jpg"], headers=auth(k.SURGEON)).status_code, 200)

    def test_a_nearly_full_disk_refuses_frames_and_keeps_none(self):
        c = self.client()
        m, data = capture()
        twin = self.create(c, m)
        self.store.min_free_bytes = shutil.disk_usage(self.store.root).total + 1     # more than this disk ever has free
        r = c.put(f"/v1/twins/{twin['twin_id']}/frames/f002.jpg", content=data["f002.jpg"], headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 507, r.text)
        self.assertEqual(r.json()["error"], "insufficient_storage")
        self.assertIn("disk", r.json()["reason"])
        self.assertEqual(c.get(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON)).json()["frames"]["received"], 0)
        self.assertEqual(list((self.store.root / twin["twin_id"] / "capture").glob("*.jpg*")), [])

    def test_header_parsing(self):
        self.assertEqual(rules.jpeg_info(jpeg()), {"width": SIZE[0], "height": SIZE[1], "exif": False})
        self.assertTrue(rules.jpeg_info(jpeg(exif=True))["exif"])
        for bad in (b"", b"\xff\xd8", b"\x89PNG\r\n", b"\xff\xd8\xff\xe0\x00\x10JFIF", jpeg()[:30]):
            with self.subTest(bad=bad[:8]):
                with self.assertRaises(ValueError):
                    rules.jpeg_info(bad)

    # ------------------------------------------------------------------------------------------------- jobs
    def test_without_the_toolchain_the_capture_is_kept(self):
        c = self.client()
        m, data = capture()
        twin = self.create(c, m)
        self.assertEqual(self.upload(c, twin, data)["state"], "ready")
        with mock.patch.object(jobs, "toolchain", return_value=MISSING):
            r = c.post(f"/v1/twins/{twin['twin_id']}/reconstruct", headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 501)
        self.assertEqual(c.get(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON)).json()["state"], "ready")

    def test_a_reconstruction_serves_only_the_twin_files(self):
        c = self.client()
        m, data = capture()
        twin = self.create(c, m)
        tid = twin["twin_id"]
        with mock.patch.object(jobs, "toolchain", return_value=AVAILABLE):
            self.assertEqual(c.post(f"/v1/twins/{tid}/reconstruct", headers=auth(k.SURGEON)).status_code, 409,
                             "frames are still missing")
            self.upload(c, twin, data)
            self.assertEqual(c.put(f"/v1/twins/{tid}/frames/f000.jpg", content=data["f000.jpg"],
                                   headers=auth(k.SURGEON)).status_code, 409, "a complete capture takes no more frames")
            r = c.post(f"/v1/twins/{tid}/reconstruct", headers=auth(k.STAFF))
            self.assertEqual(r.status_code, 202, r.text)
        rec = self.store.wait(tid, timeout=30)
        self.assertEqual(rec["state"], "done", rec)
        got = c.get(f"/v1/twins/{tid}", headers=auth(k.SURGEON)).json()
        self.assertEqual(got["grade"]["grade"], "A")
        self.assertEqual(sorted(got["files"]), ["qa/holdout_front.jpg", "twin.glb", "twin.ply"])
        evidence = c.get(f"/v1/twins/{tid}/files/qa/holdout_front.jpg", headers=auth(k.SURGEON))
        self.assertEqual((evidence.status_code, evidence.headers["content-type"]), (200, "image/jpeg"))
        report = c.get(got["report"], headers=auth(k.SURGEON))
        self.assertEqual(report.json()["capture_id"], m["capture_id"])
        self.assertEqual(report.headers["cache-control"], "private, no-store")
        glb = c.get(got["files"]["twin.glb"], headers=auth(k.SURGEON))
        self.assertEqual((glb.status_code, glb.headers["content-type"]), (200, "model/gltf-binary"))
        for path in ("record.json", "../record.json", "capture/manifest.json", "capture/f000.jpg", "work/x"):
            with self.subTest(path=path):
                self.assertEqual(c.get(f"/v1/twins/{tid}/files/{path}", headers=auth(k.SURGEON)).status_code, 404)
        self.assertEqual([a["actor"] for a in self.audits("twin.reconstruction_queued")], ["U-STAFF-01"])
        self.assertEqual(len(self.audits("twin.report_viewed")), 1)
        self.assertEqual([a["detail"]["file"] for a in self.audits("twin.model_downloaded")], ["twin.glb"])

    def test_a_failed_reconstruction_says_why_and_can_be_retried(self):
        c = self.client(runner=failing)
        m, data = capture()
        twin = self.create(c, m)
        self.upload(c, twin, data)
        with mock.patch.object(jobs, "toolchain", return_value=AVAILABLE), \
                mock.patch.object(jobs.traceback, "print_exc"):    # the worker logs the failure; the test reads it
            self.assertEqual(c.post(f"/v1/twins/{twin['twin_id']}/reconstruct", headers=auth(k.SURGEON)).status_code, 202)
            rec = self.store.wait(twin["twin_id"], timeout=30)
            self.assertEqual(rec["state"], "failed")
            self.assertIn("only 3 of 23 frames registered", rec["error"])
            self.assertEqual(rec["stage"], "sfm")
            self.store.runner = stand_in
            self.assertEqual(c.post(f"/v1/twins/{twin['twin_id']}/reconstruct", headers=auth(k.SURGEON)).status_code, 202)
            self.assertEqual(self.store.wait(twin["twin_id"], timeout=30)["state"], "done")

    # ------------------------------------------------------------------------------------------------- access
    def test_researchers_see_synthetic_twins_only(self):
        c = self.client()
        real = self.create(c, capture()[0], case_ref="SYN-05")
        synthetic = self.create(c, capture(synthetic=True)[0], case_ref="SYN-05")
        seen = [t["twin_id"] for t in c.get("/v1/twins?case_ref=SYN-05", headers=auth(k.RESEARCHER)).json()["twins"]]
        self.assertEqual(seen, [synthetic["twin_id"]])
        self.assertEqual(c.get(f"/v1/twins/{real['twin_id']}", headers=auth(k.RESEARCHER)).status_code, 403)
        self.assertEqual(c.get(f"/v1/twins/{synthetic['twin_id']}", headers=auth(k.RESEARCHER)).status_code, 200)
        both = {t["twin_id"] for t in c.get("/v1/twins?case_ref=SYN-05", headers=auth(k.SURGEON)).json()["twins"]}
        self.assertEqual(both, {real["twin_id"], synthetic["twin_id"]})
        # a researcher who cannot see the case sees none of its twins
        on_01 = self.create(c, capture(synthetic=True)[0], case_ref="SYN-01")
        self.assertEqual(c.get(f"/v1/twins/{on_01['twin_id']}", headers=auth(k.RESEARCHER)).status_code, 404)

    def test_case_visibility_cannot_publish_an_unsigned_face(self):
        c = self.client()
        t = self.create(c, capture()[0])
        for identity in ["syn-patient-01", "syn-qa-zhao"]:
            self.assertEqual(c.get("/v1/twins", headers=auth(identity)).json()["twins"], [])
            for path in ("", "/report", "/files/twin.glb", "/files/qa/holdout_front.jpg"):
                self.assertEqual(c.get("/v1/twins/" + t["twin_id"] + path, headers=auth(identity)).status_code, 403)

    def test_explicit_retention_and_temporary_processing(self):
        c = self.client()
        m, data = capture()
        persistent = self.create(c, m)
        m["consent"]["scope"] = ["reconstruction"]
        with mock.patch.object(jobs, "toolchain", return_value=MISSING):
            self.create(c, m, status=501)
        with mock.patch.object(jobs, "toolchain", return_value=AVAILABLE):
            temp = self.create(c, m)
            tid = temp["twin_id"]
            self.upload(c, temp, data)
            self.assertEqual(c.post(f"/v1/twins/{tid}/reconstruct", headers=auth(k.SURGEON)).status_code, 202)
            result = self.store.wait(tid)
        self.assertEqual(result["state"], "done")
        self.assertFalse((self.store.root / tid / "capture").exists())
        f = c.get(f"/v1/twins/{tid}/files/twin.glb", headers=auth(k.SURGEON))
        self.assertEqual(f.headers["cache-control"], "private, no-store")
        with mock.patch.object(jobs.time, "time", return_value=result["expires_at"] + 1):
            self.assertIsNone(self.store.get(tid))
            self.assertEqual(self.store.purge_expired(), 1)
            self.assertIsNotNone(self.store.get(persistent["twin_id"]))
        self.assertFalse((self.store.root / tid).exists())

    def test_active_alert_blocks_new_capture_upload_and_queue_but_not_erasure(self):
        c = self.client()
        m, data = capture()
        tid = self.create(c, m)["twin_id"]
        with mock.patch.object(self.system.escalations, "for_case", return_value={"severity": "emergency"}):
            self.create(c, m, status=409)
            f = c.put(f"/v1/twins/{tid}/frames/f000.jpg", content=data["f000.jpg"], headers=auth(k.STAFF))
            self.assertEqual(f.status_code, 409)
            self.assertEqual(c.post(f"/v1/twins/{tid}/reconstruct", headers=auth(k.STAFF)).status_code, 409)
            self.assertEqual(c.delete(f"/v1/twins/{tid}", headers=auth(k.SURGEON)).status_code, 200)

    def test_worker_failure_does_not_kill_api_process(self):
        with mock.patch.object(jobs.subprocess, "Popen") as spawn:
            child = spawn.return_value.__enter__.return_value
            child.stdout, child.wait.return_value = ["[scale] done", "native error"], -6
            with self.assertRaisesRegex(RuntimeError, "worker exited"):
                jobs._run_pipeline(Path("in"), Path("out"), Path("work"), lambda text: None)

    def test_only_surgeons_erase_a_twin(self):
        c = self.client()
        twin = self.create(c, capture()[0])
        self.assertEqual(c.delete(f"/v1/twins/{twin['twin_id']}", headers=auth(k.STAFF)).status_code, 403)
        r = c.delete(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON))
        self.assertEqual(r.json(), {"twin_id": twin["twin_id"], "erased": True})
        self.assertEqual(c.get(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON)).status_code, 404)
        self.assertFalse((self.store.root / twin["twin_id"]).exists(), "the photographs are gone from disk")
        self.assertEqual(len(self.audits("twin.erased")), 1)

    def test_erasure_does_not_depend_on_being_allowed_to_read(self):
        # A public demo gateway serves synthetic twins only. An identifiable twin left from before must still be
        # erasable by the surgeon who cannot open it there.
        c = self.client()
        twin = self.create(c, capture()[0])
        c.app.state.gateway = True
        self.assertEqual(c.get(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON)).status_code, 403)
        r = c.delete(f"/v1/twins/{twin['twin_id']}", headers=auth(k.SURGEON))
        self.assertEqual(r.json(), {"twin_id": twin["twin_id"], "erased": True})
        self.assertFalse((self.store.root / twin["twin_id"]).exists())

    # ------------------------------------------------------------------------------------------------- demo
    def test_the_demo_twin_is_seeded_complete(self):
        c = self.client()
        tid = twin_api.seed_demo_twin(self.store, tenant_id="SYN-LAB", case_ref="SYN-01", created_by="plasticraft-bench",
                                      now="2026-12-01T10:00:00+08:00")
        got = c.get(f"/v1/twins/{tid}", headers=auth(k.SURGEON)).json()
        self.assertEqual((got["state"], got["grade"]["grade"]), ("done", "A"))
        report = c.get(got["report"], headers=auth(k.SURGEON)).json()
        self.assertTrue(report["subject"]["synthetic"])
        for path in ("twin.glb", "textures/observed.jpg", "qa/holdout_front.jpg", "qa/holdout_oblique.jpg", "qa/holdout_side.jpg"):
            with self.subTest(path=path):
                self.assertIn(path, got["files"])
                self.assertEqual(c.get(got["files"][path], headers=auth(k.SURGEON)).status_code, 200)
        glb = (DEMO / "twin.glb").read_bytes()
        self.assertEqual(report["files"]["twin.glb"], sha(glb), "the bundle's model is the one its report describes")
        self.assertNotIn("README.md", got["files"])


if __name__ == "__main__":
    unittest.main()
