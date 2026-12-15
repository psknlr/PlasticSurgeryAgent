"""Bilateral profile checks on an analytic cap. No reference head assets required."""
import importlib.util
import unittest

import _kit as k

try:
    import numpy as np
    if any(importlib.util.find_spec(p) is None for p in ("cv2", "scipy")):
        raise ImportError("optional dependencies")
except ImportError:
    np = None


@unittest.skipIf(np is None, "needs the optional twin worker")
class ApexConsensusTests(unittest.TestCase):
    def setUp(self):
        from plasticraft.twin import topo
        from plasticraft.twin.camera import Camera, Pose
        from plasticraft.twin.refine import Refined

        self.assertTrue(topo.DATA.is_relative_to(k.ROOT))
        m = 25
        x, y = np.meshgrid(np.arange(m) - m // 2, np.arange(m) - m // 2)
        z = -(x * x + y * y) / 16.0
        vertices = np.column_stack([x.ravel(), y.ravel(), z.ravel()])
        a = np.arange(m * m).reshape(m, m)[:-1, :-1].ravel()
        triangles = np.vstack([np.column_stack([a, a + 1, a + m]),
                               np.column_stack([a + 1, a + m + 1, a + m])])
        n = len(vertices)
        self.mesh = topo.Mesh(vertices, triangles, np.zeros((n, 2)), np.zeros(n, dtype=int))
        self.measured = z.ravel() < -2
        self.refined = Refined(self.mesh, np.where(self.measured, 1., 0.25), self.measured,
                               np.full(n, 0.9), np.full(n, 5), [])
        self.similarity = (1., np.eye(3), np.zeros(3))
        self.camera = Camera(128, 128, 2500., 64., 64.)
        self.poses = {}
        for side in (-1, 1):
            for angle in (-12, 12):
                u = np.radians(angle)
                origin = 500 * np.array([side * np.cos(u), np.sin(u), 0.])
                view = -origin / 500
                right = np.array([0., 0., -side])
                R = np.stack([right, np.cross(view, right), view])
                self.poses[f"{side}/{angle}"] = Pose(R, -R @ origin)

    def run_fit(self, shift=0.8, *, images=None):
        from plasticraft.twin.consensus import refine_apex

        def photo(name):
            side = int(name.split("/")[0])
            x = (np.arange(128) + 0.5 - 64.) * (-side)
            step = shift[side] if isinstance(shift, dict) else shift
            line = np.clip((step / 0.2 - x) / 2 + 0.5, 0., 1.) * 110. + 42.
            return np.broadcast_to(line[None, :, None], (128, 128, 3)).astype(np.uint8)

        return refine_apex(self.refined, self.camera, self.poses, self.similarity, images or photo)

    def test_moves_only_inferred_local_cap_and_withdraws_old_scores(self):
        source = self.mesh.positions.copy()
        out = self.run_fit()
        log = out.passes[-1]
        self.assertTrue(log["applied"], log)
        self.assertEqual((log["left"], log["right"]), (2, 2))
        self.assertLess(log["left_residual_mm"], log["left_offset_mm"])
        delta = out.mesh.positions - source
        moved = np.linalg.norm(delta, axis=1) > 0
        self.assertGreater(delta[:, 2].max(), 0.5)
        np.testing.assert_array_equal(delta[self.measured], 0)
        np.testing.assert_array_equal(out.measured, self.measured)
        for scores in [out.confidence, out.views, out.ncc]:
            np.testing.assert_array_equal(scores[moved], 0)
        np.testing.assert_array_equal(self.mesh.positions, source)
        self.assertEqual(self.refined.passes, [])
        self.assertEqual(log["adjusted_inferred_vertices"], int(moved.sum()))

    def test_displacement_is_capped_and_world_frame_independent(self):
        baseline = self.run_fit(1.4)
        self.assertTrue(baseline.passes[-1]["applied"])
        self.assertLessEqual(baseline.passes[-1]["max_move_mm"], 1.)
        R, t = np.roll(np.eye(3), 1, axis=0), np.array([75., 122., -63.])
        self.poses = {n: p.transformed(1., R, t) for n, p in self.poses.items()}
        self.similarity = (1., R, t)
        self.refined.mesh = self.mesh.with_positions(self.mesh.positions @ R.T + t)
        transformed = self.run_fit(1.4)
        np.testing.assert_allclose(transformed.mesh.positions, baseline.mesh.positions @ R.T + t, atol=1e-9)

    def test_repeated_views_and_unilateral_profiles_do_not_suffice(self):
        del self.poses["1/12"]
        self.poses["1/13"] = self.poses["1/-12"]
        out = self.run_fit()
        self.assertEqual(out.passes[-1]["reason"], "insufficient_bilateral_profiles")
        self.assertEqual(out.passes[-1]["left"], 1)
        self.assertIs(out.mesh, self.mesh)
        self.poses = {n: p for n, p in self.poses.items() if n.startswith("-1")}
        self.assertFalse(self.run_fit().passes[-1]["applied"])

    def test_no_change_when_flat_disagreeing_inward_or_no_shift(self):
        flat = self.run_fit(images=lambda _: np.full((128, 128, 3), 91, np.uint8))
        self.assertEqual(flat.passes[-1]["profiles"], 0)
        for shift in ({1: 0.4, -1: 1.3}, -0.8, 0., 2.1):
            with self.subTest(shift=shift):
                result = self.run_fit(shift)
                self.assertFalse(result.passes[-1]["applied"])
                self.assertIs(result.mesh, self.mesh)
                self.assertIs(result.confidence, self.refined.confidence)

    def test_apex_with_direct_support_is_never_corrected(self):
        self.refined.measured[:] = True
        out = self.run_fit(images=lambda _: self.fail("should not read images"))
        self.assertEqual(out.passes[-1]["reason"], "apex_already_measured")
        self.assertIs(out.mesh, self.mesh)

    def test_no_anchors_or_no_nose(self):
        self.refined.measured[:] = False
        self.assertFalse(self.run_fit().passes[-1]["applied"])
        self.refined.measured[:] = True
        self.mesh.region[:] = 3
        self.assertFalse(self.run_fit().passes[-1]["applied"])

    def test_no_support_from_two_competing_edges_or_cropped_frame(self):
        def stripe(_):
            img = np.full((128, 128, 3), 64, np.uint8)
            img[:, 60:68] = 183
            return img

        self.assertEqual(self.run_fit(images=stripe).passes[-1]["profiles"], 0)
        self.assertEqual(self.run_fit(images=lambda n: stripe(n)[:, :68]).passes[-1]["profiles"], 0)
