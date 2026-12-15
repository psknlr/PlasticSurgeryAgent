"""The photo-to-twin pipeline's rules and numerics (plasticraft/twin).

``ContractTests`` need the standard library only (and jsonschema 4.18+ for the agreement check): the server's
manifest rules and the published contract must accept and refuse the same captures, and the grade limits in the
contract must be the server's. ``NumericTests`` need the reconstruction toolchain (NumPy, SciPy, OpenCV; see
deploy/requirements-twin.txt) and are skipped without it; they run on synthetic geometry and images only.
"""

import copy
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

import _kit as k

from plasticraft.twin import manifest as rules

CONTRACTS = Path(k.ROOT) / "contracts"

try:
    import referencing
    from jsonschema import Draft202012Validator
    from referencing.jsonschema import DRAFT202012
except ImportError:  # pragma: no cover - optional
    Draft202012Validator = None

try:
    import cv2
    import numpy as np
    if importlib.util.find_spec("scipy") is None:
        raise ImportError("scipy")
except ImportError:  # pragma: no cover - the toolchain is optional
    np = None


def load(name):
    return json.loads((CONTRACTS / name).read_text())


def variants(m):
    """Captures the contract refuses (name → manifest), built from an acceptable one."""
    def mutate(fn):
        out = copy.deepcopy(m)
        fn(out)
        return out

    def first(doc, role, view=None):
        return next(f for f in doc["frames"] if f["role"] == role and (view is None or f.get("holdout_view") == view))

    def few(doc):
        doc["frames"] = [f for f in doc["frames"] if f["role"] == "capture"][:19] + [f for f in doc["frames"] if f["role"] == "holdout"]
    return {
        "no consent": mutate(lambda d: d.pop("consent")),
        "consent without reconstruction": mutate(lambda d: d["consent"].update(scope=["research"])),
        "a scope given twice": mutate(lambda d: d["consent"].update(scope=["reconstruction", "reconstruction"])),
        "unattributed consent": mutate(lambda d: d.update(consent={"scope": ["reconstruction"]})),
        "a naive consent time": mutate(lambda d: d.update(consent={"scope": ["reconstruction"], "recorded_by": "U-SURG-01",
                                                                   "recorded_at": "2026-12-15T09:30:00"})),
        "19 capture frames": mutate(few),
        "two front hold-outs": mutate(lambda d: first(d, "holdout", "oblique").update(holdout_view="front")),
        "a hold-out without its view": mutate(lambda d: first(d, "holdout").pop("holdout_view")),
        "a view on a capture frame": mutate(lambda d: first(d, "capture").update(holdout_view="front")),
        "a name": mutate(lambda d: d["subject"].update(name="Synthetic Person")),
        "a location": mutate(lambda d: d.update(location={"lat": 0.0, "lon": 0.0})),
        "a device serial": mutate(lambda d: d["device"].update(serial="SYN-0000")),
        "a frame's GPS": mutate(lambda d: first(d, "capture").update(gps=[0.0, 0.0])),
        "a folder in a name": mutate(lambda d: first(d, "capture").update(file="../f000.jpg")),
        "a malformed digest": mutate(lambda d: first(d, "capture").update(sha256="ABC123")),
        "small frames": mutate(lambda d: d["device"].update(width=640, height=480)),
        "huge frames": mutate(lambda d: d["device"].update(height=9000)),
        "another subject": mutate(lambda d: d["subject"].update(kind="hand")),
        "a wrong kit dictionary": mutate(lambda d: d["kit"]["scale_card"].update(dictionary="DICT_6X6_250")),
        "fractional marker ids": mutate(lambda d: d["kit"]["check_bar"].update(ids=[40.5, 41])),
        "an orientation off the sphere": mutate(lambda d: first(d, "capture").update(orientation={"yaw": 0, "pitch": 120})),
        "another schema": mutate(lambda d: d.update(schema="plasticraft.capture/2")),
    }


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.sample = load("samples/capture.json")

    def test_the_sample_capture_is_acceptable(self):
        self.assertEqual(rules.validate(self.sample), [])
        cap, held, views = rules.frames_by_role(self.sample)
        self.assertEqual((len(cap), sorted(views.values())), (36, ["front", "oblique", "side"]))

    def test_the_server_refuses_what_the_contract_refuses(self):
        for why, bad in variants(self.sample).items():
            with self.subTest(why):
                self.assertTrue(rules.validate(bad), f"the server accepted a capture with {why}")
        real = dict(self.sample, consent={"scope": ["reconstruction", "case_record"], "recorded_by": "U-SURG-01",
                                          "recorded_at": "2026-12-15T09:30:00.000Z", "statement": "Explained in clinic."})
        self.assertEqual(rules.validate(real), [])

    @unittest.skipIf(Draft202012Validator is None, "jsonschema 4.18+ is not installed")
    def test_the_schema_and_the_server_agree(self):
        schemas = [load(n) for n in ("task_envelope.schema.json", "evidence_card.schema.json", "capture.schema.json",
                                     "twin.schema.json")]
        registry = referencing.Registry().with_resources([(s["$id"], DRAFT202012.create_resource(s)) for s in schemas])
        v = Draft202012Validator(schemas[2], registry=registry)
        self.assertEqual(list(v.iter_errors(self.sample)), [])
        for why, bad in variants(self.sample).items():
            with self.subTest(why):
                self.assertTrue(list(v.iter_errors(bad)), f"the contract accepted a capture with {why}")
        twin = Draft202012Validator(schemas[3], registry=registry)
        self.assertEqual([e.message for e in twin.iter_errors(load("samples/twin.json"))], [])

    def test_the_contract_pins_the_servers_grades(self):
        g = load("twin.schema.json")["$defs"]["grade"]["properties"]
        self.assertEqual(g["limits"]["const"], rules.GRADES)
        self.assertEqual(g["at_least"]["const"], sorted(rules.AT_LEAST))
        self.assertEqual(set(rules.GRADES["A"]), set(rules.GRADES["B"]))
        for key, a in rules.GRADES["A"].items():   # A is never laxer than B
            b = rules.GRADES["B"][key]
            self.assertTrue(a >= b if key in rules.AT_LEAST else a <= b, key)

    def test_the_sample_twin_was_graded_by_its_own_facts(self):
        t = load("samples/twin.json")
        facts, limits = t["grade"]["facts"], t["grade"]["limits"]
        meets = {g: all(facts[key] is not None and (facts[key] >= lim if key in rules.AT_LEAST else facts[key] <= lim)
                        for key, lim in limits[g].items()) for g in ("A", "B")}
        self.assertEqual(t["grade"]["grade"], "A" if meets["A"] else "B" if meets["B"] else "C")
        self.assertEqual(t["topology"]["vertices"], 28881)


def sphere_cap(radius=20.0, half=13.5, step=0.75):
    """A grid over a sphere's cap: vertices (mm), triangles, outward normals. The corners stay on the sphere."""
    u = np.arange(-half, half + 1e-9, step)
    U, V = np.meshgrid(u, u)
    P = np.column_stack([U.ravel(), V.ravel(), np.sqrt(radius ** 2 - U.ravel() ** 2 - V.ravel() ** 2)])
    n = len(u)
    idx = np.arange(n * n).reshape(n, n)
    a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, :-1].ravel(), idx[1:, 1:].ravel()
    F = np.concatenate([np.column_stack([a, c, b]), np.column_stack([b, c, d])])
    return P, F, P / radius, idx


@unittest.skipIf(np is None, "the reconstruction toolchain is not installed (deploy/requirements-twin.txt)")
class NumericTests(unittest.TestCase):
    def test_camera_model_round_trips(self):
        from plasticraft.twin.camera import Camera, Pose
        cam = Camera(1512, 2016, 1700.0, 756.0, 1008.0, k1=-0.06)
        rng = np.random.default_rng(1)
        xn = rng.uniform(-0.4, 0.4, (500, 2))
        np.testing.assert_allclose(cam.undistort(cam.distort(xn)), xn, atol=1e-9)
        X = np.column_stack([rng.uniform(-60, 60, (500, 2)), rng.uniform(380, 520, 500)])
        R, t = np.eye(3), np.zeros(3)
        uv, z = cam.project(R, t, X)
        np.testing.assert_allclose(z, X[:, 2])
        half, _ = cam.scaled(0.5).project(R, t, X)
        np.testing.assert_allclose(half, uv * 0.5, atol=1e-9)   # continuous pixel coordinates scale exactly
        self.assertIsInstance(Pose(R, t), Pose)

    def test_fixed_topology(self):
        from plasticraft.twin import topo
        m0, m3 = topo.template(), topo.dense(3)
        self.assertEqual((m0.n, len(m0.triangles)), (468, 898))
        self.assertEqual((m3.n, len(m3.triangles)), (28881, 57472))
        self.assertEqual(m3.level, 3)
        self.assertEqual(set(np.unique(m3.region)), set(range(len(topo.REGIONS))))
        # the first 468 vertices of every level are the template's: landmark i is vertex i
        for level in (1, 2, 3):
            np.testing.assert_array_equal(topo.dense(level).uvs[:468], m0.uvs)

    def test_patch_quadrics_recover_curvature(self):
        from plasticraft.twin import refine
        P, F, N, idx = sphere_cap()
        t1, t2 = refine._tangents(N)
        rows, cols = refine._rings(F, len(P), refine.RINGS)
        q = refine._quadrics(P, N, t1, t2, rows, cols, radius=2.5)
        inner = idx[8:-8, 8:-8].ravel()
        np.testing.assert_allclose(q[inner, 0], -1 / 40, rtol=0.08)    # z = −(u² + v²)/2r on a sphere of r = 20 mm
        np.testing.assert_allclose(q[inner, 2], -1 / 40, rtol=0.08)
        self.assertLess(np.abs(q[inner, 1]).max(), 0.002)
        flat = np.column_stack([P[:, :2], np.zeros(len(P))])
        qf = refine._quadrics(flat, np.tile([0, 0, 1.0], (len(P), 1)), t1 * 0 + [1, 0, 0], t2 * 0 + [0, 1, 0], rows, cols, 2.5)
        self.assertLess(np.abs(qf[inner]).max(), 1e-9)

    def test_confidence_is_read_over_a_neighbourhood(self):
        from plasticraft.twin import refine, topo
        m = topo.dense(2)
        F, n = m.triangles, m.n

        def grow(mask, rings):
            for _ in range(rings):
                mask = mask.copy()
                mask[np.unique(F[mask[F].any(axis=1)])] = True
            return mask

        full, valid, none = np.ones(n), np.ones(n, bool), np.zeros(n, bool)
        # a quarter of the vertices peaking on the edge of the search at random: the surface still counts as measured
        scattered = np.random.default_rng(7).random(n) < 0.25
        conf, measured = refine.neighbourhood_confidence(F, full, scattered, valid)
        self.assertTrue(((conf >= 0) & (conf <= 1)).all())
        self.assertGreater(measured.mean(), 0.97)
        # a region where every vertex peaks on the edge has not converged: inferred inside it, measured well away
        nose = m.region == topo.REGIONS.index("nose")
        conf, measured = refine.neighbourhood_confidence(F, full, nose, valid)
        inside, away = ~grow(~nose, 4), ~grow(nose, 4)
        self.assertTrue(inside.any() and away.any())
        self.assertFalse(measured[inside].any())
        self.assertTrue(measured[away].all())
        # no evidence, or too few witnesses, measures nothing
        self.assertFalse(refine.neighbourhood_confidence(F, np.zeros(n), none, valid)[1].any())
        self.assertFalse(refine.neighbourhood_confidence(F, full, none, none)[1].any())

    def test_frame_qc_flags_blur_and_exposure(self):
        from plasticraft.twin import qc
        rng = np.random.default_rng(3)
        base = cv2.GaussianBlur(rng.uniform(0, 255, (1024, 768)).astype(np.float32), (0, 0), 1.2)
        base = np.clip((base - base.mean()) * 2.5 + 128, 0, 255).astype(np.uint8)   # under 1 % clipped
        frames = {f"f{i}.jpg": np.roll(base, 7 * i, axis=1) for i in range(6)}
        frames["soft.jpg"] = cv2.GaussianBlur(base, (0, 0), 3.0)
        frames["dark.jpg"] = (base * 0.15).astype(np.uint8)
        frames["bright.jpg"] = np.clip(base.astype(np.int32) + 120, 0, 255).astype(np.uint8)
        out = qc.assess(frames)
        self.assertEqual([n for n, q in out.items() if q.flags], ["soft.jpg", "dark.jpg", "bright.jpg"])
        self.assertIn("soft", out["soft.jpg"].flags)
        self.assertIn("dark", out["dark.jpg"].flags)
        self.assertTrue({"bright", "clipped"} & set(out["bright.jpg"].flags))

    def test_jpeg_headers_from_real_encoders(self):
        from PIL import Image
        img = np.full((1100, 980, 3), 120, np.uint8)
        ok, buf = cv2.imencode(".jpg", img)
        self.assertEqual(rules.jpeg_info(buf.tobytes()), {"width": 980, "height": 1100, "exif": False})
        exif = Image.Exif()
        exif[0x0112] = 6                                    # orientation: rotate 90°
        out = io.BytesIO()
        Image.fromarray(img).save(out, "JPEG", exif=exif.tobytes(), progressive=True)
        self.assertEqual(rules.jpeg_info(out.getvalue()), {"width": 980, "height": 1100, "exif": True})

    def test_models_round_trip(self):
        from plasticraft.twin import bake, export, topo
        mesh = topo.dense(3)
        Vmm = mesh.positions * (150.0 / np.ptp(mesh.positions[:, 1]))
        mesh = mesh.with_positions(Vmm)
        T = 64
        tex = np.full((T, T, 3), 0.4)
        baked = bake.Baked(T, tex, tex, np.ones((T, T)), np.ones((T, T)), np.full((T, T), 0.5), np.ones((T, T)),
                           np.ones(mesh.n), {}, np.zeros((9, 3)), np.ones((T, T), bool))
        rng = np.random.default_rng(5)
        confidence = rng.uniform(0, 1, mesh.n).astype(np.float32)
        provenance = (confidence < 0.2).astype(np.uint8)
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            files = export.write(out, mesh, (1.0, np.eye(3), np.zeros(3)), baked, confidence, provenance)
            for name, digest in files.items():
                self.assertEqual(hashlib.sha256((out / name).read_bytes()).hexdigest(), digest, name)
            ply = export.read_ply(out / "twin.ply")
            np.testing.assert_allclose(ply["V"], Vmm, atol=1e-4)
            np.testing.assert_array_equal(ply["F"], mesh.triangles)
            np.testing.assert_allclose(ply["confidence"], confidence)
            np.testing.assert_array_equal(ply["provenance"], provenance)
            np.testing.assert_array_equal(ply["region"], mesh.region)
            glb = (out / "twin.glb").read_bytes()
            magic, version, length = glb[:4], int.from_bytes(glb[4:8], "little"), int.from_bytes(glb[8:12], "little")
            self.assertEqual((magic, version, length), (b"glTF", 2, len(glb)))
            jlen = int.from_bytes(glb[12:16], "little")
            self.assertEqual((glb[16:20], jlen % 4), (b"JSON", 0))
            gltf = json.loads(glb[20:20 + jlen])
            self.assertEqual(glb[20 + jlen + 4:20 + jlen + 8], b"BIN\x00")
            prim = gltf["meshes"][0]["primitives"][0]
            self.assertEqual(gltf["accessors"][prim["attributes"]["POSITION"]]["count"], 28881)
            self.assertEqual({"_CONFIDENCE", "_PROVENANCE", "_REGION"} - set(prim["attributes"]), set())
            self.assertEqual((gltf["extras"]["units"], gltf["extras"]["level"]), ("metres", 3))
            for view in gltf["bufferViews"]:
                self.assertEqual(view.get("byteOffset", 0) % 4, 0)
            pos = gltf["accessors"][prim["attributes"]["POSITION"]]
            np.testing.assert_allclose(pos["max"], Vmm.max(0) / 1000, atol=1e-6)

    def test_repeatability_of_repeat_twins(self):
        from plasticraft.twin import qa, topo
        mesh = topo.dense(3)
        V = mesh.positions * (150.0 / np.ptp(mesh.positions[:, 1]))
        N = topo.vertex_normals(V, mesh.triangles)
        rng = np.random.default_rng(7)

        def twin(name, angle, shift, noise, scale=1.0):
            c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
            R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
            X = (V + N * rng.normal(0, noise, (len(V), 1))) * scale
            return {"name": name, "V": X @ R.T + shift, "F": mesh.triangles, "provenance": np.zeros(len(V), np.uint8),
                    "region": mesh.region}
        same = qa.repeatability([twin("a", 0, 0, 0.05), twin("b", 4, [3, -2, 1], 0.05), twin("c", -3, [0, 5, 0], 0.05)])
        self.assertLess(same["surface_mm"]["median_of_pair_medians"], 0.1)
        self.assertLess(same["vertex_mm"]["median"], 0.1)
        self.assertLess(same["scale_spread_percent"], 0.05)
        bigger = qa.repeatability([twin("a", 0, 0, 0.05), twin("b", 4, [3, -2, 1], 0.05), twin("c", -3, 0, 0.05, 1.01)])
        self.assertGreater(bigger["scale_spread_percent"], 0.3)
        self.assertLess(bigger["scale_spread_percent"], 0.7)
        with self.assertRaises(ValueError):
            qa.repeatability([twin("a", 0, 0, 0.05)])

    def test_repeatability_scores_only_the_common_measured_surface(self):
        from plasticraft.twin import qa, topo
        mesh = topo.dense(3)
        V = mesh.positions * (150.0 / np.ptp(mesh.positions[:, 1]))
        nose = mesh.region == topo.REGIONS.index("nose")
        # The whole nose inferred except its most forward vertex: measured in every twin, yet on no measured triangle.
        lone = np.flatnonzero(nose)[np.argmax(V[nose, 2])]
        provenance = nose.astype(np.uint8)
        provenance[lone] = 0
        twins = [{"name": n, "V": V + [0.05 * i, 0, 0], "F": mesh.triangles, "provenance": provenance,
                  "region": mesh.region} for i, n in enumerate("abc")]
        res = qa.repeatability(twins)
        self.assertLess(max(p["max"] for p in res["surface_mm"]["pairs"]), 0.5)
        self.assertIn("nose", res["regions_vertex_mm"])     # the lone vertex still counts for the vertex spread


if __name__ == "__main__":
    unittest.main()
