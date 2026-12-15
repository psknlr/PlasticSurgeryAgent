"""Solved camera centres, not the shot list, determine orbit coverage."""
import json
from pathlib import Path
import unittest

import _kit as k

try:
    import numpy as np
    from plasticraft.twin import camera, coverage
except ImportError:
    np = None


def orbit(yaw, pitch, radius=520):
    """A world-to-camera pose with the lens pointed at the face origin."""
    a, b = np.radians((yaw, pitch))
    right = np.array([np.cos(a), 0., -np.sin(a)])
    forward = -np.array([np.sin(a) * np.cos(b), np.sin(b), np.cos(a) * np.cos(b)])
    rotation = np.stack([right, np.cross(forward, right), forward])
    return camera.Pose(rotation, np.array([0., 0., float(radius)]))


@unittest.skipIf(np is None, "optional reconstruction worker")
class OrbitTests(unittest.TestCase):
    def setUp(self):
        self.frame = (1., np.eye(3), np.zeros(3))
        self.plan = [(a, b) for b in (-16, 4, 24) for a in np.linspace(-78, 78, 12)]
        self.poses = {i: orbit(*a) for i, a in enumerate(self.plan)}

    def assert_recoverable(self, names):
        result = coverage.assess(self.poses, self.frame, names)
        self.assertFalse(result["ok"])
        self.assertTrue(result["reasons"])
        self.assertTrue(result["retakes"])
        pose = {i: self.poses[i] for i in names}
        angles = [(r["yaw_deg"], r["pitch_deg"]) for r in result["retakes"]]
        self.assertEqual(len(angles), len(set(angles)))
        for i, pair in enumerate(angles):
            pose[100 + i] = orbit(*pair)
        after = coverage.assess(pose, self.frame, pose)
        self.assertTrue(after["ok"], after["reasons"])
        return result

    def test_fitted_face_frame_invariant(self):
        result = coverage.assess(self.poses, self.frame, self.poses)
        self.assertTrue(result["ok"])
        self.assertEqual(result["distinct_views"], 36)
        self.assertEqual(result["retakes"], [])
        self.assertEqual([r["count"] for r in result["rings"].values()], [12, 12, 12])
        transform = (.94, np.array([[0., 0., 1.], [1., 0., 0.], [0., 1., 0.]]), np.array([40., 12., -186.]))
        moved = {k: v.transformed(*transform) for k, v in self.poses.items()}
        self.assertEqual(result, coverage.assess(moved, transform, reversed(moved)))

    def test_metadata_and_radial_motion_cannot_fake_an_orbit(self):
        manifest = json.loads((Path(k.ROOT) / "contracts/samples/capture.json").read_text())
        train = [f for f in manifest["frames"] if f["role"] == "capture"]
        poses = {}
        for i, fr in enumerate(train):
            yaw, pitch = self.plan[i % len(self.plan)]
            fr["orientation"] = {"yaw": yaw, "pitch": pitch}
            poses[fr["file"]] = orbit(i % 3 - 1, i % 5 - 2, radius=470 + i * 4)
        result = coverage.assess(poses, self.frame, list(poses) * 2)
        self.assertFalse(result["ok"])
        self.assertEqual(result["usable_views"], len(train))
        self.assertEqual(result["distinct_views"], 1)

    def test_training_only_even_when_all_cameras_solved(self):
        # All low-angle images are reserved or rejected. They remain in poses.
        result = self.assert_recoverable(range(12, 36))
        self.assertEqual(result["rings"]["low"]["count"], 0)
        self.assertEqual({row["ring"] for row in result["retakes"]}, {"low"})

    def test_unilateral_capture(self):
        right = [i for i, (y, p) in enumerate(self.plan) if y < 20]
        result = self.assert_recoverable(right)
        self.assertIn("level: missing subject left profile", result["reasons"])
        self.assertTrue(any(r["yaw_deg"] >= 60 for r in result["retakes"]))

    def test_low_angles_must_span_the_nose(self):
        # One central inferior view and both obliques still leave no usable pair.
        names = [i for i, (y, p) in enumerate(self.plan) if p >= 0 or not 0 < y <= 35]
        result = self.assert_recoverable(names)
        self.assertGreaterEqual(result["distinct_views"], 30)
        self.assertTrue(any("below the nose" in r for r in result["reasons"]))
        self.assertTrue(any(0 < r["yaw_deg"] <= 35 for r in result["retakes"]))

    def test_height_change_alone_does_not_create_lateral_baseline(self):
        for i, (yaw, pitch) in enumerate(self.plan):
            if pitch < 0 and abs(yaw) < 35:
                self.poses[i] = orbit(-2, -29) if yaw < 0 else orbit(2, -12)
        result = self.assert_recoverable(self.poses)
        self.assertTrue(any("below the nose" in r for r in result["reasons"]))

    def test_gap_despite_many_good_photographs(self):
        result = self.assert_recoverable([i for i in self.poses if i not in (14, 15)])
        self.assertGreater(result["rings"]["level"]["max_gap_deg"], 36)
        self.assertTrue(any("gap" in r for r in result["reasons"]))

    def test_absent_unusable_and_behind_face(self):
        self.assert_recoverable([])
        result = coverage.assess({0: orbit(170, 0), 1: orbit(0, 0, 0), 2: orbit(0, 60),
                                  3: orbit(0, 0, np.nan)}, self.frame, [0, 1, 2, 3, 4])
        self.assertEqual(result["excluded_views"], 5)
        self.assertEqual(result["distinct_views"], 0)
        self.assertFalse(result["ok"])
        json.dumps(result, allow_nan=False)

    def test_invalid_frame_cannot_reverse_laterality(self):
        for rot in (np.diag([1., -1., 1.]), np.zeros((3, 3)), np.full((3, 3), np.nan)):
            with self.assertRaisesRegex(ValueError, "right-handed"):
                coverage.assess(self.poses, (1, rot, np.zeros(3)), self.poses)
