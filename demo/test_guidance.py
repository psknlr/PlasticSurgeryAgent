"""Geometry and local quality tests run without model downloads or real faces."""
import json
import unittest
from pathlib import Path
from threading import Lock
from types import SimpleNamespace
from unittest.mock import Mock

import _kit as k

try:
    import cv2
    import numpy as np
    from plasticraft.twin import guidance as guide
except ImportError:
    guide = None


def projection(yaw=0, pitch=0, roll=0, focal=1200.0):
    """Synthetic camera pointed at the canonical origin, 720 × 960 image."""
    y, p, r = np.deg2rad([yaw, pitch, roll])
    eye = np.array([np.sin(y) * np.cos(p), np.sin(p), np.cos(y) * np.cos(p)])
    right = np.array([np.cos(y), 0, -np.sin(y)])
    down = np.cross(-eye, right)
    R = np.array([right * np.cos(r) - down * np.sin(r), right * np.sin(r) + down * np.cos(r), -eye])
    xyz = guide.topo.template().positions @ R.T + [0, 0, 540]
    return xyz[:, :2] / xyz[:, 2:] * focal + [360, 480]


def detector(responses):
    """Mock only landmark detection, still run retry, reflection, pose and quality code."""
    estimator = guide.GuideEstimator.__new__(guide.GuideEstimator)
    estimator._lock = Lock()
    estimator._detector = Mock()
    estimator._faces = Mock(side_effect=responses)
    estimator._card, estimator._bar = guide.kit.ScaleCard(), guide.kit.CheckBar()
    estimator._detectors = guide.kit.detector(estimator._card, estimator._bar)
    return estimator


@unittest.skipIf(guide is None, "requires the optional twin toolchain")
class GuidanceTests(unittest.TestCase):
    def setUp(self):
        self.gray = np.random.default_rng(84).integers(60, 180, size=(960, 720), dtype=np.uint8)
        self.bgr = cv2.cvtColor(self.gray, cv2.COLOR_GRAY2BGR)

    def test_camera_centre_angles_and_roll(self):
        self.assertTrue(Path(guide.__file__).is_relative_to(k.ROOT))
        for y, p, r in [(-78, -16, 5), (78, 24, -5), (0, 4, 0), (-35, 20, 15)]:
            with self.subTest(y=y, p=p):
                result = guide.estimate_pose(projection(y, p, r, 950), 720, 960, focal_px=950)
                self.assertIsNotNone(result)
                np.testing.assert_allclose([result[k] for k in ("yaw", "pitch", "roll")], [y, p, r], atol=.02)
                self.assertLess(result["reprojection"], .001)
                self.assertEqual(result["inlier_fraction"], 1)

    def test_pose_robust_to_some_bad_anchors(self):
        points = projection(-36, 15)
        ids, _ = guide.topo.pose_landmarks()
        points[ids[:5]] += [65, 88]
        result = guide.estimate_pose(points, 720, 960)
        self.assertIsNotNone(result)
        np.testing.assert_allclose([result["yaw"], result["pitch"]], [-36, 15], atol=.1)
        self.assertLess(result["inlier_fraction"], .9)

    def test_degenerate_or_random_landmarks_are_rejected(self):
        for pts in [np.zeros((468, 2)), np.full((468, 2), np.nan), np.zeros((8, 2)),
                    np.random.default_rng(77).uniform(0, 600, size=(468, 2))]:
            self.assertIsNone(guide.estimate_pose(pts, 720, 960))

    def test_frame_and_face_count_fail_closed(self):
        for bad in [None, self.gray, self.bgr[:100], self.bgr.astype(np.float32)]:
            self.assertEqual(detector([]).inspect(bad)["reasons"], ["invalid_frame"])
        with detector([[]] * len(guide.TRIALS)) as d:
            self.assertEqual(d.inspect(self.bgr)["reasons"], ["no_face"])
        with self.assertRaises(RuntimeError):
            d.inspect(self.bgr)
        d.close()
        for sequence in [[[[1], [2]]], [[], [[1], [2]]]]:
            with detector(sequence) as d:
                self.assertEqual(d.inspect(self.bgr)["reasons"], ["multiple_faces"])
                self.assertEqual(len(sequence), d._faces.call_count)

    def test_recovered_mirror_preserves_laterality_and_box(self):
        # Simulate landmarks found after a horizontal flip; their semantic IDs have flipped too.
        pts = projection(-55, 8, -7)
        response = [SimpleNamespace(x=x/720, y=y/960) for x, y in pts]
        with detector([[], [response]]) as d:
            result = d.inspect(self.bgr)
        self.assertTrue(result["ok"])
        self.assertTrue(result["recovered"])
        self.assertAlmostEqual(result["yaw"], 55, places=1)
        self.assertAlmostEqual(result["roll"], 7, places=1)
        self.assertAlmostEqual(result["face_box"][0], 1 - pts[:, 0].max()/720, places=4)
        json.dumps(result, allow_nan=False)
        self.assertNotIn("landmarks", result)

    def test_search_rotation_is_not_camera_roll(self):
        points = projection(-48, 8, 9)
        mat = cv2.getRotationMatrix2D((360, .4 * 960), guide.TRIALS[2][1], 1)
        pts = cv2.transform(points[None], mat)[0]
        response = [SimpleNamespace(x=x/720, y=y/960) for x, y in pts]
        with detector([[], [], [response]]) as d:
            result = d.inspect(self.bgr)
        self.assertTrue(result["ok"])
        self.assertTrue(result["recovered"])
        np.testing.assert_allclose([result[k] for k in ("yaw", "pitch", "roll")], [-48, 8, 9], atol=.02)

    def test_kit_presence_does_not_define_pose(self):
        points = projection()
        response = [SimpleNamespace(x=x/720, y=y/960) for x, y in points]
        frame = self.bgr.copy()
        card, bar = guide.kit.ScaleCard().image(2), guide.kit.CheckBar().image(3)
        frame[750:940, 180:430] = card[..., None]
        frame[270:750, 590:698] = bar[..., None]
        with detector([[response]]) as d:
            result = d.inspect(frame)
        self.assertTrue(result["ok"])
        self.assertEqual(result["card_corners"], 24)
        self.assertEqual(result["check_markers"], 2)
        self.assertAlmostEqual(result["yaw"], 0, places=1)

    def test_frame_failures(self):
        for points, code in [(projection() + [265, 0], "face_cropped"),
                             (projection(focal=400), "face_small"),
                             (projection(roll=25), "roll")]:
            got = guide._assess(self.gray, points)
            self.assertFalse(got["ok"])
            self.assertIn(code, got["reasons"])

    def test_local_exposure_and_blur_not_masked_by_sharp_background(self):
        self.assertTrue(guide._assess(self.gray, projection())["ok"])
        for level, code in [(0, "dark"), (220, "bright"), (255, "clipped"), (128, "blurred")]:
            frame = self.gray.copy()
            frame[200:730, 100:620] = level
            got = guide._assess(frame, projection())
            self.assertIn(code, got["reasons"])
            self.assertFalse(got["ok"])
        blurred = cv2.GaussianBlur(self.gray, (0, 0), 6)
        self.assertIn("blurred", guide._assess(blurred, projection())["reasons"])


if __name__ == "__main__":
    unittest.main()
