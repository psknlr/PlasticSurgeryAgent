"""A real JPEG, deterministic pose provider and a fake worker test the station boundary."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from zipfile import ZipFile

import _kit as k

try:
    import cv2
    import numpy as np
    from fastapi.testclient import TestClient
    from plasticraft.twin import session, station, qa
except ImportError:
    session = None


def record(t):
    return dict(
        yaw=t["yaw"],
        pitch=t["pitch"],
        focus=1.0,
        width=960,
        height=1024,
        card_corners=10,
        check_markers=2,
        sha256=hashlib.sha256(t["id"].encode()).hexdigest(),
        bytes=5000,
        t_ms=1,
    )


@unittest.skipUnless(session, "optional reconstruction and API dependencies")
class Guided(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jpeg = cv2.imencode(".jpg", np.random.default_rng(24).integers(30, 196, (1024, 960), np.uint8))[
            1
        ].tobytes()

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.obs = {
            "ok": True,
            "reasons": [],
            "yaw": 0,
            "pitch": 8,
            "roll": 0,
            "face_box": [0, 0, 1, 1],
            "card_corners": 9,
            "check_markers": 2,
        }
        self.s = station.Session(tmp.name, SimpleNamespace(inspect=lambda img: self.obs, close=lambda: None))
        self.client = (
            self.enterContext(TestClient(station.application(self.s, "test-secret")))
            if hasattr(self, "enterContext")
            else TestClient(station.application(self.s, "test-secret"))
        )
        self.client.headers["authorization"] = "Bearer test-secret"
        self.url = "/api/shoot/check-front"

    def shoot(self, url=None, data=None):
        return self.client.post(
            url or self.url, content=self.jpeg if data is None else data, headers={"Content-Type": "image/jpeg"}
        )

    def test_access(self):
        for path in ["/", "/model", "/three.js", "/guide.js", "/twin_evidence.js"]:
            r = self.client.get(path)
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/api/state", headers={"authorization": "Bearer bad"}).status_code, 401)
        self.assertEqual(self.client.post("/api/consent", json={"accepted": "true"}).status_code, 400)
        self.assertEqual(self.shoot().status_code, 400)
        self.assertEqual(self.client.post("/api/build").status_code, 409)
        self.assertFalse(list(self.s.capture.iterdir()))

    def test_preview_never_persists(self):
        self.client.post("/api/consent", json={"accepted": True})
        self.assertTrue(self.shoot("/api/preview/check-front").json()["ok"])
        self.assertFalse(self.s.shots)
        self.assertFalse(list(self.s.capture.iterdir()))
        self.assertEqual(self.shoot(data=self.jpeg[:-10]).status_code, 400)
        self.assertEqual(self.shoot("/api/shoot/absent").status_code, 400)
        self.assertFalse(self.shoot("/api/shoot/check-side").json()["ok"])

    def test_retake_is_atomic_and_prevents_stale_downloads(self):
        self.s.agree()
        self.assertTrue(self.shoot().json()["ok"])
        self.s.output = self.s.root / "build-old"
        self.s.output.mkdir()
        (self.s.output / "twin.glb").write_bytes(b"prior")
        self.s.job.update(status="done", version="old")
        url = "/api/files/twin.glb?v=old"
        self.assertEqual(self.client.get(url).content, b"prior")
        self.assertEqual(self.client.get("/api/files/worker.log?v=old").status_code, 404)
        self.assertEqual(self.client.get("/api/files/twin.glb?v=new").status_code, 404)
        self.obs.update(ok=False, reasons=["multiple_faces"])
        self.assertFalse(self.shoot().json()["ok"])
        self.assertEqual(self.client.get(url).status_code, 200)
        self.obs.update(ok=True, reasons=[])
        self.assertTrue(self.shoot().json()["ok"])
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_near_angle_and_duplicate_pixels(self):
        self.s.agree()
        self.assertTrue(self.shoot().json()["ok"])
        self.assertIn("角度过近", self.shoot("/api/preview/level-06").json()["reasons"][0])
        self.obs.update(yaw=-78, pitch=-16)
        self.assertIn("重复", self.shoot("/api/shoot/low-01").json()["reasons"][0])
        self.assertEqual(len(self.s.shots), 1)

    def test_training_only_checks(self):
        plan = session.PLAN
        shots = {k: record(t) for k, t in plan.items()}
        self.assertEqual(len(shots), 39)
        self.assertEqual(session.checklist(shots), [])
        for name, s in shots.items():
            if plan[name]["role"] == "capture":
                s.update(check_markers=0, card_corners=0)
        self.assertEqual(len(session.checklist(shots)), 2)
        shots = {k: record(t) for k, t in plan.items()}
        for key in ["high-05", "high-06"]:
            del shots[key]
        self.assertIn("高位", "".join(session.checklist(shots)))
        shots = {k: record(t) for k, t in plan.items()}
        shots["level-03"]["focus"] = 0.4
        self.assertIn("level-03", "".join(session.checklist(shots)))
        del shots["check-side"]
        self.assertIn("核验", "".join(session.checklist(shots)))

    def test_locked_input_and_held_out_roles(self):
        self.s.agree()
        self.s.shots = {k: record(t) for k, t in session.PLAN.items()}
        self.s.prepare()
        doc = json.loads((self.s.capture / "manifest.json").read_text())
        self.assertEqual(
            [t["holdout_view"] for t in doc["frames"] if t["role"] == "holdout"], ["front", "oblique", "side"]
        )
        self.assertEqual(self.shoot().status_code, 400)
        self.assertEqual(self.client.post("/api/build").status_code, 409)

    def test_quality_veto_before_measurement(self):
        r = json.loads((Path(k.ROOT) / "contracts/samples/twin.json").read_text())
        gr = qa.grade(r["qa"]["scale_check"], r["qa"]["holdouts"], 0.85, 1.0, coverage={"ok": False})
        self.assertEqual(gr["grade"], "C")
        self.assertEqual(qa.measurements(None, None, None, gr)["clinical_distances_mm"], {})

    def test_export_excludes_images_and_cache(self):
        out = self.s.root
        fake = {
            "capture_id": self.s.id,
            "grade": {"grade": "C"},
            "qa": {"camera_coverage": {"ok": False}, "grade": {"grade": "C"}},
            "files": {},
        }
        for n in ("twin.ply", "twin.glb", "original.jpg", "private.pkl"):
            (out / n).write_bytes(n.encode())
            fake["files"][n] = hashlib.sha256(n.encode()).hexdigest()
        (out / "twin.json").write_text(json.dumps(fake))
        station.package(out, self.s.id)
        with ZipFile(out / "surface.zip") as z:
            self.assertEqual(
                set(z.namelist()), {"README.txt", "Apache-2.0.txt", "twin.ply", "twin.glb", "twin.json"}
            )
        (out / "twin.glb").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            station.package(out, self.s.id)

    def test_apex_block_is_local_even_on_grade_a(self):
        from plasticraft.twin import topo

        mesh = topo.dense(2)
        n = mesh.n
        local = SimpleNamespace(mesh=mesh, measured=np.ones(n, bool), confidence=np.ones(n))
        solved = {"rings": {"low": {"views_deg": [[-78, -15], [77, -22]]}}}
        sim = (1.0, np.eye(3), np.zeros(3))
        good = qa.apex_evidence(local, sim, solved)
        self.assertTrue(good["ok"])
        local.measured[good["extreme_vertex"]] = False
        bad = qa.apex_evidence(local, sim, solved)
        self.assertFalse(bad["ok"])
        values = qa.measurements(mesh.positions, np.zeros(n), np.ones(n), {"grade": "A"}, apex=bad)
        self.assertEqual(len(values["withheld_distances"]), 2)
        self.assertTrue(all("prn" in k for k in values["withheld_distances"]))
        local.measured[:] = True
        solved["rings"]["low"]["views_deg"] = [[-78, -15], [65, -16]]
        veto = qa.apex_evidence(local, sim, solved)
        self.assertEqual(veto["retakes"], [{"ring": "low", "yaw_deg": 78, "pitch_deg": -16}])
        self.assertFalse(veto["ok"])
