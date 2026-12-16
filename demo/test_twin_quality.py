"""Independent regressions for evidence loss, geometry and cross-capture contamination."""
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import _kit as k

try:
    import numpy as np
    from plasticraft.twin import camera, metrics, pipeline, qa, topo
except ImportError:
    np = None


@unittest.skipIf(np is None, "optional worker")
class EvidenceTests(unittest.TestCase):
    def setUp(self):
        t = json.loads((Path(k.ROOT) / "contracts/samples/twin.json").read_text())
        self.check = t["qa"]["scale_check"]
        self.held = t["qa"]["holdouts"]

    def evaluate(self, measured=0.7):
        return qa.grade(self.check, self.held, measured, 1.0)["grade"]

    def test_only_complete_independent_views_count(self):
        self.assertEqual(self.evaluate(), "A")
        side = self.held.pop("h_side.jpg")
        self.assertEqual(self.evaluate(), "C")
        self.held["h_side.jpg"] = side
        side["view"] = "front"
        self.assertEqual(self.evaluate(), "C")
        side.update(view="side", localised=False)
        self.assertEqual(self.evaluate(), "C")
        side.update(localised=True, rejection_reasons=["soft"])
        self.assertEqual(self.evaluate(), "C")

    def test_camera_orientation_cannot_be_relabelled(self):
        pose = camera.Pose(np.eye(3), np.array([0., 0., -500.]))
        qa.verify_views(self.held, dict.fromkeys(self.held, pose), (1., np.eye(3), np.zeros(3)),
                        dict.fromkeys(self.held, SimpleNamespace(flags=[])))
        self.assertEqual(self.evaluate(), "C")
        self.assertFalse(self.held["h_front.jpg"]["rejection_reasons"])
        self.assertTrue(self.held["h_side.jpg"]["rejection_reasons"])

    def test_worst_view_can_veto_a_good_median(self):
        self.held["h_side.jpg"]["ssim"] = .79
        self.assertEqual(self.evaluate(), "B")
        self.held["h_side.jpg"]["ssim"] = .69
        self.assertEqual(self.evaluate(), "C")

    def test_nan_and_rounding_never_promote_a_grade(self):
        self.assertEqual(self.evaluate(0.59999), "B")
        self.assertEqual(self.evaluate(float("nan")), "C")
        self.held["h_side.jpg"]["parallax"]["regions"]["nose"]["error_p90_mm"] = float("nan")
        self.assertEqual(self.evaluate(), "C")

    def test_missing_profile_landmarks_allowed_but_front_is_required(self):
        self.held["h_side.jpg"].pop("landmark_median_mm", None)
        self.assertEqual(self.evaluate(), "A")
        self.held["h_front.jpg"].pop("landmark_median_mm")
        self.assertEqual(self.evaluate(), "C")

    def test_profile_landmarks_are_reported_not_graded(self):
        # the detector guesses at a profile: on the bench a 5 mm median failed a twin whose profile depth was 0.06 mm
        self.held["h_side.jpg"]["landmark_median_mm"] = 9.5
        self.assertEqual(self.evaluate(), "A")
        for name, grade in (("h_front.jpg", "B"), ("h_oblique.jpg", "B")):
            value = self.held[name]["landmark_median_mm"]
            self.held[name]["landmark_median_mm"] = 3.5
            self.assertEqual(self.evaluate(), grade, name)
            self.held[name]["landmark_median_mm"] = 4.5
            self.assertEqual(self.evaluate(), "C", name)
            self.held[name]["landmark_median_mm"] = value

    def test_check_strip_must_be_consistent(self):
        self.check["measured_mm"] += 1
        self.assertEqual(self.evaluate(), "C")
        self.check.pop("error_mm")
        self.assertEqual(self.evaluate(), "C")

    def test_only_supported_chords_leave_the_worker(self):
        mesh = topo.template()
        provenance, confidence = np.zeros(mesh.n), np.ones(mesh.n)
        provenance[133] = 1
        confidence[1] = np.nan
        for g in "ABC":
            report = qa.measurements(mesh.positions, provenance, confidence, {"grade": g})
            keys = set(report["clinical_distances_mm"])
            self.assertEqual(keys, {k for k, pair in qa.CLINICAL.items() if 133 not in pair and 1 not in pair}
                             if g == "A" else set())
            self.assertEqual(keys | set(report["withheld_distances"]), set(qa.CLINICAL))

    def test_repeatability_never_falls_back_to_the_template(self):
        mesh = topo.dense(1)
        item = dict(V=mesh.positions, F=mesh.triangles, provenance=np.ones(mesh.n), region=mesh.region)
        with self.assertRaisesRegex(ValueError, "common measured"):
            qa.repeatability([item, item])

    def test_same_pose_is_not_a_stereo_pair(self):
        pose = camera.Pose(np.eye(3), np.zeros(3))
        cam = camera.Camera(1024, 1024, 1500, 512, 512)
        self.assertIsNone(camera.triangulate_robust(cam, [pose, pose], np.array([[512., 512.]] * 2))[0])
        shifted = camera.Pose(np.eye(3), np.array([-50., 0, 0]))
        point = camera.triangulate_robust(cam, [pose, shifted], np.array([[512., 512.], [362., 512.]]))[0]
        np.testing.assert_allclose(point, [0., 0., 500.], atol=1e-8)

    def test_triangulation_ignores_outlying_views_and_views_behind(self):
        rng = np.random.default_rng(4)
        cam = camera.Camera(1512, 2016, 2600., 760., 1004., -.035)
        target = np.array([12., -30., 40.])
        poses, pixels = [], []
        for yaw in np.linspace(-1.2, 1.2, 14):
            c, s = np.cos(yaw), np.sin(yaw)
            rotation = np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])
            poses.append(camera.Pose(rotation, np.array([0., 0., 560.])))
            pixels.append(cam.project(rotation, poses[-1].t, target[None])[0][0] + rng.normal(0, .3, 2))
        pixels = np.array(pixels)
        pixels[[2, 9]] += [[70., -40.], [-55., 90.]]
        point, inliers, rms = camera.triangulate_robust(cam, poses, pixels, threshold_px=2.)
        self.assertEqual(sorted(np.flatnonzero(~inliers)), [2, 9])
        self.assertLess(np.linalg.norm(point - target), .15)
        self.assertLess(rms, 1.)
        # The same answer, one view at a time, from the plain least-squares refit of the inliers.
        refit, error = camera.triangulate(cam, [p for p, k in zip(poses, inliers) if k], pixels[inliers])
        np.testing.assert_allclose(point, refit, atol=1e-9)
        self.assertAlmostEqual(rms, error, places=9)
        # A camera the point lies behind contributes no residual and cannot be an inlier.
        behind = camera.Pose(np.diag([-1., 1., -1.]), np.array([0., 0., -100.]))
        point2, inliers2, _ = camera.triangulate_robust(cam, poses + [behind], np.vstack([pixels, [[760., 1004.]]]))
        self.assertFalse(inliers2[-1])
        np.testing.assert_allclose(point2, point, atol=1e-9)

    def test_long_triangle_outside_nearest_centroid_list(self):
        triangles = [[[0, 0, 0], [100, 0, 0], [0, 100, 0]]]
        triangles += [[[0, 0, h], [2, 0, h], [0, 2, h]] for h in np.linspace(1, 3, 30)]
        mesh = metrics.MeshDistance(np.array(triangles).reshape(-1, 3), np.arange(93).reshape(-1, 3))
        for n in (1, 12, 24):
            d, q, t = mesh.query([[.5, .5, .1]], k=n)
            np.testing.assert_allclose(q, [[.5, .5, 0]])
            self.assertAlmostEqual(d[0], .1)
            self.assertEqual(t[0], 0)

    def test_exact_search_against_exhaustive_projection(self):
        rng = np.random.default_rng(32)
        V = rng.normal(size=(120, 3))
        V[0] = V[1]
        F = np.arange(len(V)).reshape(-1, 3)
        p = rng.normal(size=(40, 3))
        expected = np.stack([np.linalg.norm(metrics.closest_on_triangles(p, *np.broadcast_to(V[f, None], (3, len(p), 3)))
                                             - p, axis=1) for f in F]).min(axis=0)
        d, _, _ = metrics.MeshDistance(V, F).query(p)
        np.testing.assert_allclose(d, expected, atol=1e-10)

    def test_cache_binding_and_interrupted_refresh(self):
        with tempfile.TemporaryDirectory() as d, patch.object(pipeline, "load_capture") as load:
            out = Path(d)
            load.return_value = SimpleNamespace(manifest={"capture_id": "A"})
            first = pipeline.Run(out, out, log=lambda x: None)
            first.stage("qc", lambda: 1)
            first.stage("kit", lambda: "old")
            retry = pipeline.Run(out, out, log=lambda x: None, refresh=("qc",))
            with self.assertRaises(ZeroDivisionError):
                retry.stage("qc", lambda: 1 / 0)
            again = pipeline.Run(out, out, log=lambda x: None)
            self.assertEqual(again.stage("qc", lambda: 2), 2)
            self.assertEqual(again.stage("kit", lambda: "new"), "new")
            load.return_value = SimpleNamespace(manifest={"capture_id": "B"})
            with self.assertRaisesRegex(ValueError, "capture changed"):
                pipeline.Run(out, out)
