"""Offline unscaled previews use no capture manifest, patient metadata or metric claims."""
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

import _kit as k
from tools import photo_preview as preview

try:
    import cv2
    import numpy as np
    from plasticraft.twin import face, topo
    from plasticraft.twin.camera import Camera
except ImportError:
    np = None


class AuthorizationTests(unittest.TestCase):
    def test_permission_before_any_file_access_or_model_load(self):
        self.assertTrue(Path(preview.__file__).is_relative_to(k.ROOT))
        with self.assertRaisesRegex(ValueError, "permission"):
            preview.generate([], Path("absent.glb"))


@unittest.skipIf(np is None, "needs the optional OpenCV and SciPy worker")
class PreviewTests(unittest.TestCase):
    def test_duplicate_or_single_images_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            src = Path(directory) / "test.jpg"
            cv2.imwrite(str(src), np.full((672, 672, 3), 110, np.uint8))
            with self.assertRaisesRegex(ValueError, "separate"):
                preview.read_views([src])
            with self.assertRaisesRegex(ValueError, "duplicate"):
                preview.read_views([src, src, src])

    def test_reject_front_only_even_when_files_differ(self):
        cam = Camera(1200, 1600, 2000, 600, 800)
        mesh = topo.template()

        def poses(angles):
            points = {}
            for i, a in enumerate(angles):
                rotation = cv2.Rodrigues(np.array([0., np.deg2rad(a), 0.]))[0]
                r = np.diag([1., -1., -1.]) @ rotation
                points[str(i)] = cam.project(r, [0., 0., 550.], mesh.positions)[0]
            return preview.estimate_poses(cam, face.Landmarks2D(points))

        with self.assertRaisesRegex(ValueError, "oblique"):
            poses([-4, 0, 6])
        self.assertEqual(len(poses([-32, 0, 34])), 3)

    def test_glb_is_normalized_textured_and_contains_no_source_identifiers(self):
        mesh = topo.template()
        fit = SimpleNamespace(mesh=mesh, similarity=(1., np.eye(3), np.zeros(3)))
        ones = np.ones((16, 16), np.float32)
        texture = SimpleNamespace(size=16, mask=ones > 0, coverage=ones, occlusion=ones,
                                  roughness=ones * .4, albedo=np.dstack([ones] * 3) * .5)
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "private_name.glb"
            preview.write_preview(out, fit, texture)
            with self.assertRaises(FileExistsError):
                preview.write_preview(out, fit, texture)
            data = out.read_bytes()
        self.assertEqual(data[:4], b"glTF")
        length = int.from_bytes(data[12:16], "little")
        header = data[20:20 + length]
        for forbidden in (b"private_name", b"grade", b"millimet", b"_mm", b"clinical_distances"):
            self.assertNotIn(forbidden, header)
        g = json.loads(header)
        self.assertFalse(g["extras"]["metric"])
        self.assertEqual(g["extras"]["units"], "normalized")
        self.assertEqual(len(g["images"]), 2)
        attrs = g["meshes"][0]["primitives"][0]["attributes"]
        self.assertIn("_OBSERVED", attrs)
        self.assertIn("TEXCOORD_0", attrs)
        pos = g["accessors"][attrs["POSITION"]]
        self.assertAlmostEqual(float(max(np.subtract(pos["max"], pos["min"]))), 1.)
