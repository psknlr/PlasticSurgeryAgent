"""Synthetic regressions for local depth support, colour evidence and PBR hand-off."""
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import _kit as k

try:
    import cv2
    import numpy as np
    if importlib.util.find_spec("scipy") is None:
        raise ImportError("scipy")
except ImportError:  # lightweight engine and API installations
    np = None


@unittest.skipIf(np is None, "needs the optional twin worker")
class SurfaceFidelityTests(unittest.TestCase):
    def setUp(self):
        from plasticraft.twin import topo
        from plasticraft.twin.camera import Camera, Pose
        self.assertTrue(topo.DATA.is_relative_to(k.ROOT))
        self.mesh = topo.template()
        self.cam = Camera(256, 256, 400, 128, 128)
        self.poses = {str(i): Pose(np.diag([1., -1., -1.]), np.array([x, 0., 500.]))
                      for i, x in enumerate([0., -65., 65.])}

    def test_invalid_reference_cannot_correlate_even_if_identical_to_witnesses(self):
        from plasticraft.twin import refine
        samples = np.broadcast_to(np.arange(49), (2, 3, 49))
        ncc, tex = refine._patch_ncc(samples, np.array([[False, True, True], [True, True, False]]))
        self.assertTrue(np.isnan(ncc[0]).all())
        self.assertEqual(tex[0], 0.)
        self.assertGreater(ncc[1, 0], 0.99)
        self.assertTrue(np.isnan(ncc[1, 1]))

    def test_clipped_or_unseen_skin_does_not_borrow_its_neighbours_status(self):
        from plasticraft.twin import refine
        evidence = np.ones(self.mesh.n)
        valid = np.ones(self.mesh.n, bool)
        edge = np.zeros_like(valid)
        evidence[1], evidence[3], valid[5] = 0., np.nan, False
        confidence, measured = refine.neighbourhood_confidence(self.mesh.triangles, evidence, edge, valid)
        self.assertTrue(np.isfinite(confidence).all())
        np.testing.assert_array_equal(confidence[[1, 3, 5]], 0.)
        self.assertEqual(int(measured.sum()), self.mesh.n - 3)

    def test_same_centre_and_nearby_views_cannot_supply_depth(self):
        from plasticraft.twin import refine
        from plasticraft.twin.camera import Pose
        original = self.poses["0"]
        almost = Pose(original.R, original.t + np.array([0.5, 0, 0]))
        poses = {"a": original, "b": original, "c": almost}
        images = {name: np.full((256, 256), 128., np.float32) for name in poses}
        with self.assertRaisesRegex(ValueError, "distinct viewpoints"):
            refine.refine(self.mesh, self.cam, poses, images, schedule=[(1., .5, .25, 1.)])
        with self.assertRaisesRegex(ValueError, "three usable"):
            refine.refine(self.mesh, self.cam, poses, {})

    def test_witness_count_and_texture_come_from_selected_offset(self):
        from plasticraft.twin import refine
        images = {name: np.full((256, 256), 128., np.float32) for name in self.poses}
        # Three independent views, a peak at -0.25 mm and no valid final positive offset.
        # The mid-offset reference has no texture. Only the winning offset has both witnesses.
        values = iter([(.4, 3.), (.95, 3.), (.5, 0.), (.4, 3.), (np.nan, 0.)])

        def responses(samples, valid):
            score, strength = next(values)
            result = np.full((len(samples), samples.shape[1] - 1), np.nan)
            result[:, :2] = score
            return result, np.full(len(samples), strength)

        with patch.object(refine, "_patch_ncc", side_effect=responses):
            result = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 1.)])
        self.assertTrue(result.measured.any())
        np.testing.assert_array_equal(result.views[result.measured], 2)
        blank = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 1.)])
        self.assertFalse(blank.measured.any())
        np.testing.assert_allclose(blank.mesh.positions, self.mesh.positions)

    def _scripted(self, curve):
        """Stand in for the photographs: every patch correlates as ``curve`` says for the search's successive
        candidate offsets (one call per candidate while the mesh fits one block)."""
        values = iter(curve)

        def responses(samples, valid):
            result = np.full((len(samples), samples.shape[1] - 1), np.nan)
            result[:, :2] = next(values)
            return result, np.full(len(samples), 3.)
        return responses

    def test_a_surface_beyond_the_search_window_is_followed_not_abandoned(self):
        from plasticraft.twin import refine
        images = {name: np.full((256, 256), 128., np.float32) for name in self.poses}
        # The photographs agree best 1 mm out along the normal; the window reaches 0.5 mm. Its second position
        # covers 0.25 to 1.25 mm and brackets the peak.
        first, second = [.3, .4, .5, .6, .7], [.6, .7, .8, .95, .8]
        with patch.object(refine, "_patch_ncc", side_effect=self._scripted(first + second)):
            found = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 1.)])
        moved = np.linalg.norm(found.mesh.positions - self.mesh.positions, axis=1)
        self.assertGreater(found.passes[0]["followed"], .5)
        self.assertTrue(found.measured.any())
        np.testing.assert_allclose(moved[found.measured], 1., atol=.02)
        # Without following, and with travel capped below one move, the edge peak moves nothing and proves nothing.
        with patch.object(refine, "_patch_ncc", side_effect=self._scripted(first)):
            fixed = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 1.)], follow=0)
        with patch.object(refine, "_patch_ncc", side_effect=self._scripted(first)), \
                patch.object(refine, "MAX_TRAVEL", .5):
            capped = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 1.)])
        for stayed in (fixed, capped):
            self.assertEqual(stayed.passes[0]["followed"], 0)
            self.assertFalse(stayed.measured.any())
            np.testing.assert_allclose(stayed.mesh.positions, self.mesh.positions)

    def test_a_search_window_moves_only_where_the_neighbourhood_presses_on_the_same_edge(self):
        from scipy.spatial import cKDTree
        from plasticraft.twin import refine, topo
        images = {name: np.full((256, 256), 128., np.float32) for name in self.poses}
        start, centre = self.mesh.positions, refine.PATCH * refine.PATCH // 2
        E, _ = topo.edges(self.mesh.triangles)
        ring = [{v} for v in range(self.mesh.n)]            # every vertex's two-ring, itself included
        for _ in range(2):
            ring = [near | set(E[np.isin(E, list(near)).any(axis=1)].ravel().tolist()) for near in ring]
        spot = 9                                            # between the brows, facing every camera

        def search(outside, inside=()):
            """One ±0.2 mm pass where the photographs put the surface 0.4 mm outside some vertices, 0.4 mm inside
            others and 0.1 mm outside the rest. Returns the result, the vertices each search covered, and the
            vertices the rule lets follow: those with at least FOLLOW_SHARE of their two-ring on their own edge."""
            truth = np.full(self.mesh.n, .1)
            truth[list(outside)], truth[list(inside)] = .4, -.4
            searched = []

            def scores(c, poses, imgs, N, points, slots, cands, run=map):
                # a moved window is 0.3 mm from its vertex, and no two vertices are within 1 mm of each other
                gap, ids = cKDTree(start).query(points[:, centre])
                self.assertLess(gap.max(), .3 + 1e-9)
                searched.append(set(ids.tolist()))
                offset = ((points[:, centre] - start[ids]) * N).sum(axis=1) + cands[:, None]
                score = .95 - 2 * np.abs(offset - truth[ids])
                return score, np.full(score.shape, 3.), np.full(score.shape, 3, np.uint8)

            with patch.object(refine, "_scores", side_effect=scores):
                result = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .2, .1, 1.)])
            side = {v: np.sign(truth[v] - .1) for v in searched[0]}
            allowed = {v for v in searched[0] if side[v] and side[v] * sum(side.get(u, 0.) for u in ring[v])
                       >= refine.FOLLOW_SHARE * len(ring[v])}
            self.assertEqual(result.passes[0]["followed"], round(len(allowed) / self.mesh.n, 4))
            normal = topo.vertex_normals(start, self.mesh.triangles)
            return result, searched, allowed, ((result.mesh.positions - start) * normal).sum(axis=1)

        # One vertex pressing on its window's edge among neighbours that found their peaks is noise: no window
        # moves, and the vertex goes where its neighbours go without being measured.
        alone, searched, allowed, out = search([spot])
        self.assertEqual((len(searched), allowed), (1, set()))
        self.assertFalse(alone.measured[spot])
        self.assertAlmostEqual(out[spot], .1, delta=.03)
        # A whole patch pressing on the same edge is the surface lying further that way: its middle follows and
        # is measured beyond the first window, its rim (most of whose neighbours found their peaks) stays.
        wide = set().union(*(ring[v] for v in ring[spot]))
        patch_, searched, allowed, out = search(wide)
        self.assertEqual(searched[1:], [allowed])
        self.assertIn(spot, allowed)
        self.assertLess(allowed, wide & searched[0])
        self.assertTrue(patch_.measured[spot])
        self.assertGreater(out[spot], .3)
        # Company is on the same edge: a vertex whose neighbours all press the other way stays, they move.
        _, searched, allowed, out = search([spot], ring[spot] - {spot})
        self.assertEqual(searched[1:], [allowed])
        self.assertNotIn(spot, allowed)
        self.assertTrue(allowed)
        self.assertLess(out[spot], 0.)

    def test_a_vertex_overruled_by_its_neighbours_moves_with_them_but_is_not_measured(self):
        from plasticraft.twin import refine, topo
        images = {name: np.full((256, 256), 128., np.float32) for name in self.poses}
        odd = 4                                             # one vertex whose photographs point the other way
        centre = refine.PATCH * refine.PATCH // 2

        def scores(c, poses, imgs, N, points, slots, cands, run=map):
            peak = np.full(len(N), .25)
            peak[np.linalg.norm(points[:, centre] - self.mesh.positions[odd], axis=1) < 1e-9] = -.25
            score = .95 - 2 * np.abs(cands[:, None] - peak[None, :])
            return score, np.full(score.shape, 3.), np.full(score.shape, 3, np.uint8)

        with patch.object(refine, "_scores", side_effect=scores):
            result = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 30.)])
            with patch.object(refine, "AGREEMENT", 10.):
                lenient = refine.refine(self.mesh, self.cam, self.poses, images, schedule=[(1., .5, .25, 30.)])
        np.testing.assert_allclose(result.mesh.positions, lenient.mesh.positions)
        normal = topo.vertex_normals(self.mesh.positions, self.mesh.triangles)
        out = ((result.mesh.positions - self.mesh.positions) * normal).sum(axis=1)
        self.assertGreater(out[odd], .05)                   # carried outwards against its own evidence
        self.assertTrue(lenient.measured[odd])
        self.assertFalse(result.measured[odd])
        self.assertEqual(result.confidence[odd], 0.)
        # Nothing changes beyond the two rings over which a vertex's evidence is read.
        E, _ = topo.edges(self.mesh.triangles)
        near = {odd}
        for _ in range(2):
            near |= set(E[np.isin(E, list(near)).any(axis=1)].ravel().tolist())
        changed = np.flatnonzero(result.measured != lenient.measured)
        self.assertIn(odd, changed)
        self.assertLessEqual(set(changed.tolist()), near)

    def test_each_pass_reads_the_photographs_at_the_scale_its_step_needs(self):
        from plasticraft.twin import refine
        steps = [step for _, _, step, _ in refine.SCHEDULE]
        reductions = lambda pixel_mm: [round(1 / refine.image_scale(step, pixel_mm)) for step in steps]
        # A pixel never covers more than FOOTPRINT steps where a reduction is used, whatever the camera.
        self.assertEqual(reductions(.205), [3, 1, 1, 1, 1])            # the bench: 3 megapixels at half a metre
        self.assertEqual(reductions(.41), [1, 1, 1, 1, 1])             # the same capture at half the resolution
        self.assertEqual(reductions(.1025), [7, 3, 1, 1, 1])           # and at twice: 12 megapixels
        self.assertEqual(refine.image_scale(4., .01), 1 / 8)
        for pixel_mm in (.05, .1, .2, .4, .8):
            for step in steps:
                scale = refine.image_scale(step, pixel_mm)
                self.assertTrue(scale == 1. or pixel_mm / scale <= refine.FOOTPRINT * step + 1e-12)
        # Whole-number reductions average whole blocks; odd rows and columns at the far edges are dropped.
        g = np.arange(70, dtype=np.float32).reshape(7, 10)
        pyramid = refine._pyramid({"a": g}, [1., .5, 1 / 3])
        self.assertIs(pyramid[1.]["a"], g)
        np.testing.assert_allclose(pyramid[.5]["a"], g[:6].reshape(3, 2, 5, 2).mean(axis=(1, 3)))
        np.testing.assert_allclose(pyramid[1 / 3]["a"], g[:6, :9].reshape(2, 3, 3, 3).mean(axis=(1, 3)))

    def test_shared_edges_include_exact_pixel_centres_and_nearest_depth(self):
        from plasticraft.twin import raster
        xy = np.array([[.5, .5], [.5, 3.5], [3.5, .5], [3.5, 3.5]])
        f = np.array([[0, 1, 2], [1, 2, 3]])
        both = raster.rasterize(np.vstack([xy, xy]), np.repeat([10, 5], 4), np.vstack([f, f + 4]), 4, 4)
        self.assertTrue(both.mask.all())
        np.testing.assert_allclose(both.depth, 5)
        np.testing.assert_allclose(both.bary.sum(-1), 1)

    def test_neighbouring_background_cannot_unhide_an_occluded_vertex(self):
        from plasticraft.twin import bake, raster
        from plasticraft.twin.camera import Camera, Pose
        cam = Camera(32, 32, 20, 16, 16)
        pose = Pose(np.eye(3), np.zeros(3))
        # Near triangle in front of a cheek. Its edge bisects a 3x3 neighbourhood.
        v = np.array([[-.25, -.25, 5.], [-.25, 1., 5.], [1., -.25, 5.],
                      [-5., -5., 10.], [-5., 5., 10.], [5., -5., 10.], [-.25, -.25, 10.]])
        f = np.array([[0, 1, 2], [3, 4, 6], [3, 5, 6], [4, 5, 6]])
        vis = raster.visible(cam, pose, v, f, .1, scale=1)
        self.assertTrue(vis[0])
        self.assertFalse(vis[6])
        # Uncovered raster samples have no colour, even when inside the photograph.
        seen = bake.texel_visibility(cam, pose, v, f, np.array([[5, 5, 10.]]), np.ones(1), scale=1)
        self.assertFalse(seen.any())

    def test_limit_deformation_keeps_translation_and_only_repairs_the_inverted_triangle(self):
        from plasticraft.twin import fit
        v = np.array([[0., 0., 0.], [1., 0., 0.], [0., 1., 0.],
                      [2., 0., 0.], [3., 0., 0.], [2., 1., 0.]])
        f = np.array([[0, 1, 2], [3, 4, 5]])
        proposal = v + [25, -10, 0]
        moved, changed = fit.limit_deformation(v, f, proposal)
        np.testing.assert_array_equal(moved, proposal)
        self.assertFalse(changed.any())
        proposal[2, 1] -= 2.0
        moved, changed = fit.limit_deformation(v, f, proposal)
        a, b, c = moved[f].transpose(1, 0, 2)
        self.assertTrue((np.cross(b - a, c - a)[:, 2] >= 0.05).all())
        self.assertTrue(changed[2])
        np.testing.assert_array_equal(moved[3:], proposal[3:])
        with self.assertRaisesRegex(ValueError, "degenerate triangle"):
            fit.limit_deformation(v, np.array([[0, 0, 1]]), proposal)
        proposal[2, 1] = np.nan
        with self.assertRaisesRegex(ValueError, "non-finite"):
            fit.limit_deformation(v, f, proposal)

    @staticmethod
    def _folded_patch(displacement):
        """A 5 × 5 planar patch, all measured except one displaced centre vertex."""
        from plasticraft.twin import refine, topo
        u = np.arange(5) * .1
        x, y = np.meshgrid(u, u)
        v = np.column_stack((x.ravel(), y.ravel(), np.zeros(25)))
        a = np.arange(25).reshape(5, 5)[:-1, :-1].ravel()
        f = np.vstack((np.column_stack((a, a + 1, a + 5)), np.column_stack((a + 5, a + 1, a + 6))))
        m = topo.Mesh(v, f, v[:, :2].copy(), np.zeros(25))
        v[12, 0] += displacement
        measured = np.arange(25) != 12
        return refine.Refined(m, measured.astype(float), measured, np.ones(25), np.full(25, 3), [{"stage": "refine"}])

    def test_surface_stabilisation_is_local_and_preserves_measurements_and_source(self):
        from plasticraft.twin import surface
        src = self._folded_patch(.25)
        original = src.mesh.positions.copy()
        result = surface.stabilise(src)
        info = result.passes[-1]
        self.assertEqual(info["initial_suspect_triangles"], 2)
        self.assertEqual(info["suspect_triangles"], 0)
        self.assertEqual(info["adjusted_inferred_vertices"], 1)
        self.assertLessEqual(info["max_move_mm"], surface.MAX_MOVE_MM)
        np.testing.assert_array_equal(result.mesh.positions[src.measured], original[src.measured])
        np.testing.assert_array_equal(result.measured, src.measured)
        np.testing.assert_array_equal(src.mesh.positions, original)
        self.assertEqual(src.passes, [{"stage": "refine"}])
        again = surface.stabilise(result)
        np.testing.assert_array_equal(again.mesh.positions, result.mesh.positions)
        self.assertEqual(again.passes[-1]["adjusted_inferred_vertices"], 0)

    def test_irreparable_folds_are_flagged_and_quarantined(self):
        from plasticraft.twin import surface
        src = self._folded_patch(1.3)
        result = surface.stabilise(src)
        unresolved = result.passes[-1]["unresolved_triangle_ids"]
        self.assertGreater(len(unresolved), 0)
        ids = src.mesh.triangles[unresolved].ravel()
        self.assertFalse(result.measured[ids].any())
        self.assertTrue(src.measured[ids].any())
        np.testing.assert_array_equal(result.confidence[ids], 0.)
        np.testing.assert_array_equal(result.mesh.positions, src.mesh.positions)

    def test_contacts_distinguish_crossing_coplanar_overlap_boxes_and_shared_edges(self):
        from plasticraft.twin import surface
        base = np.array([[0., 0., 0.], [2., 0., 0.], [0., 2., 0.]])
        triangles = np.array([[0, 1, 2], [3, 4, 5]])
        for second, expected in (
            ([[.2, .2, 1.], [.2, .2, -1.], [.4, .3, 0.]], 1),
            ([[.2, .2, 0.], [.5, .2, 0.], [.2, .5, 0.]], 1),
            ([[1.3, 1.3, 0.], [1.5, 1.3, 0.], [1.3, 1.5, 0.]], 0),
            ([[1.3, 1.3, 1.], [1.5, 1.3, -1.], [1.3, 1.5, 0.]], 0),
            (base + [0, 0, 1e-4], 0),
        ):
            points = np.vstack([base, second])
            self.assertEqual(len(surface.intersecting_pairs(points, triangles)), expected)
        quad = np.vstack([base, [2., 2., 0.]])
        self.assertEqual(surface.intersecting_pairs(quad, np.array([[0, 1, 2], [1, 3, 2]])).shape, (0, 2))

    def test_contact_vertices_lose_measurement_status_without_changing_measured_positions(self):
        from plasticraft.twin import surface, refine, topo
        points = np.array([[0., 0., 0.], [2., 0., 0.], [0., 2., 0.],
                           [.2, .2, 1.], [.2, .2, -1.], [.4, .3, 0.]])
        mesh = topo.Mesh(points, np.array([[0, 1, 2], [3, 4, 5]]), points[:, :2], np.zeros(6))
        src = refine.Refined(mesh, np.ones(6), np.ones(6, bool), np.ones(6), np.full(6, 3), [])
        result = surface.stabilise(src)
        info = result.passes[-1]
        self.assertEqual(info["contact_pairs"], 1)
        self.assertEqual(info["contact_triangle_ids"], [0, 1])
        self.assertEqual(info["newly_excluded_vertices"], 6)
        np.testing.assert_array_equal(result.mesh.positions, points)
        np.testing.assert_array_equal(result.confidence, 0.)
        self.assertFalse(result.measured.any())
        self.assertTrue(src.measured.all())

    def test_transient_dark_occluder_and_highlight_are_excluded_across_chunk_boundary(self):
        from plasticraft.twin import bake
        # Third texel is consistently dark. Fourth has only one view.
        samples = {i: np.repeat(np.array(col, np.float32)[:, None], 3, axis=1) for i, col in enumerate(
            [[.01, .1, .02, .01], [.3, .95, .01], [.28, .11, .015]])}
        weights = {i: np.ones(len(c)) for i, c in samples.items()}
        indices = {i: np.arange(len(c)) for i, c in samples.items()}
        count = bake._reject_transients(samples, weights, indices, np.ones((3, 3)), 4, chunk=1)
        self.assertEqual(count, 2)
        np.testing.assert_array_equal(weights[0], [0, 1, 1, 1])
        np.testing.assert_array_equal(weights[1], [1, 0, 1])
        np.testing.assert_array_equal(weights[2], [1, 1, 1])

    def test_a_dark_stripe_on_just_one_camera_does_not_print_across_the_nose(self):
        from plasticraft.twin import bake
        images = {n: np.full((256, 256, 3), 128, np.uint8) for n in self.poses}
        images["0"][:, 115:140] = 0
        with patch.object(bake, "vertex_occlusion", return_value=np.ones(self.mesh.n)):
            result = bake.bake(self.mesh, self.cam, self.poses, images, {}, size=64)
            with patch.object(bake, "_reject_transients", return_value=0):
                baseline = bake.bake(self.mesh, self.cam, self.poses, images, {}, size=64)

        def error(b):
            # Fixed 20 × 10 patch at the centre of the canonical UV atlas.
            return np.mean(np.abs(b.observed[20:40, 27:37] - bake.srgb_to_linear(128 / 255)))
        self.assertGreater(result.rejected_colours, 0)
        self.assertLess(error(result), 0.5 * error(baseline))

    def test_fit_without_sparse_matches_has_valid_json_and_degenerate_fit_fails(self):
        from plasticraft.twin import face, fit
        m = self.mesh
        points = face.Landmarks3D(m.positions.copy(), np.full(m.n, 3), np.zeros(m.n), ())
        result = fit.fit(points, np.empty((0, 3)), np.empty(0), np.empty(0), level=0, out_level=0, iterations=1)
        report = json.loads(json.dumps(result.to_dict(), allow_nan=False))
        self.assertIsNone(report["sparse_point_rms_mm"])
        self.assertLess(report["inner_landmark_rms_mm"], 1e-5)
        points.xyz[:] = 0
        with self.assertRaisesRegex(ValueError, "non-collinear"):
            fit.fit(points, np.empty((0, 3)), np.empty(0), np.empty(0), level=0, out_level=0)

    def test_geometry_provenance_is_separate_from_colour_and_specular(self):
        from plasticraft.twin import bake, export, topo
        mesh = topo.dense(3)
        t = 32
        colour = np.full((t, t, 3), 0.4)
        coverage = np.ones((t, t), np.float32)
        coverage[:, :t // 2] = 0
        specular = .5 + .5 * coverage
        b = bake.Baked(t, colour, colour, coverage, np.ones_like(coverage), np.full_like(coverage, .4),
                       specular, np.ones(mesh.n), {}, np.zeros((9, 3)), np.ones_like(coverage, bool))
        # Probe the exporter's channels directly. The full normal-map bake has its own round-trip test.
        with tempfile.TemporaryDirectory() as directory, patch.object(
                bake, "normal_map", return_value=np.full((8, 8, 3), [128, 128, 255], np.uint8)):
            out = Path(directory)
            files = export.write(out, mesh, (1., np.eye(3), np.zeros(3)), b, np.ones(mesh.n), np.zeros(mesh.n))
            self.assertIn("textures/coverage.png", files)
            mask = cv2.imread(str(out / "textures/coverage.png"), cv2.IMREAD_GRAYSCALE)
            np.testing.assert_array_equal(mask, coverage * 255)
            orm = cv2.imread(str(out / "textures/orm.png"), cv2.IMREAD_UNCHANGED)
            np.testing.assert_array_equal(orm[0, 0], [0, 102, 255, 128])  # BGRA
            np.testing.assert_array_equal(orm[0, -1], [0, 102, 255, 255])
            ply = export.read_ply(out / "twin.ply")
            np.testing.assert_array_equal(ply["provenance"], 0)
            np.testing.assert_array_equal(ply["observed"], mesh.uvs[:, 0] >= 0.5)
            for path in out.glob("*.glb"):
                blob = path.read_bytes()
                doc = json.loads(blob[20:20 + struct.unpack_from("<I", blob, 12)[0]])
                mat = doc["materials"][0]
                self.assertEqual(mat["extensions"]["KHR_materials_specular"]["specularTexture"],
                                 mat["pbrMetallicRoughness"]["metallicRoughnessTexture"])
                if path.name == "twin.glb":
                    self.assertIn("_OBSERVED", doc["meshes"][0]["primitives"][0]["attributes"])


if __name__ == "__main__":
    unittest.main()
