"""The photo-to-twin pipeline's rules and numerics (plasticraft/twin).

``ContractTests`` need the standard library only (and jsonschema 4.18+ for the agreement check): the server's
manifest rules and the published contract must accept and refuse the same captures, and the grade limits in the
contract must be the server's. ``ThreadTests`` and ``MatchingTests`` need the standard library only too (one
matching test runs COLMAP itself and is skipped without pycolmap). ``PrincipalPointTests`` run COLMAP's bundle
adjustment on a model written out by hand and need pycolmap. ``NumericTests`` need the reconstruction toolchain
(NumPy, SciPy, OpenCV; see deploy/requirements-twin.txt) and are skipped without it; they run on synthetic
geometry and images only.
"""

import copy
import hashlib
import importlib.util
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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


class ThreadTests(unittest.TestCase):
    def test_the_setting_decides_then_the_cores_and_a_stage_keeps_its_own_limit(self):
        from plasticraft.twin import threads

        with patch.dict(os.environ, {threads.ENV: "3"}):
            self.assertEqual((threads.available(), threads.available(8), threads.available(2)), (3, 3, 2))
        with patch.dict(os.environ, {threads.ENV: " 12 "}):
            self.assertEqual((threads.available(), threads.available(8)), (12, 8))
        for bad in ("0", "-2", "two", "1.5", "1e1"):       # a mistyped setting is refused, not silently replaced
            with self.subTest(bad), patch.dict(os.environ, {threads.ENV: bad}), self.assertRaises(ValueError):
                threads.available()
        cores = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
        for unset in ("", "  "):
            with self.subTest(unset=unset), patch.dict(os.environ, {threads.ENV: unset}):
                self.assertEqual((threads.available(), threads.available(1)), (cores, 1))
        with patch.dict(os.environ):
            os.environ.pop(threads.ENV, None)
            self.assertEqual(threads.available(), cores)

    def test_threads_that_each_need_much_memory_are_limited_to_what_fits_in_half_of_it(self):
        from plasticraft.twin import threads

        gib = 2 ** 30
        with patch.object(threads, "memory", return_value=16 * gib):
            self.assertEqual(threads.fitting(4, 0.9 * gib), 4)         # a bench frame on four cores: all of them
            self.assertEqual(threads.fitting(16, 0.9 * gib), 8)        # sixteen cores: what 8 GB holds
            self.assertEqual(threads.fitting(8, 2.15 * gib), 3)        # a 12-megapixel frame, read at 3,200 px
            self.assertEqual(threads.fitting(8, 3.4 * gib), 2)         # the same frame read whole
            self.assertEqual(threads.fitting(8, 40 * gib), 1)          # one thread always runs
        with patch.object(threads, "memory", return_value=None):       # unknown memory limits nothing
            self.assertEqual(threads.fitting(8, 40 * gib), 8)

    def test_the_memory_is_the_machines_or_the_lower_limit_of_its_control_group(self):
        from plasticraft.twin import threads

        machine = {"SC_PHYS_PAGES": 2 ** 20, "SC_PAGE_SIZE": 4096}.__getitem__        # 4 GiB
        with tempfile.TemporaryDirectory() as folder:
            lower, higher, none, absent = (str(Path(folder) / name) for name in ("lower", "higher", "none", "absent"))
            Path(lower).write_text("1073741824\n")
            Path(higher).write_text("9223372036854771712\n")           # what an unlimited version-1 group reports
            Path(none).write_text("max\n")
            for limits, expected in (((absent, none), 4 * 2 ** 30), ((none, lower), 2 ** 30), ((higher,), 4 * 2 ** 30)):
                with self.subTest(limits), patch.object(os, "sysconf", machine, create=True), \
                        patch.object(threads, "LIMITS", limits):
                    self.assertEqual(threads.memory(), expected)
            for refusal in (AttributeError("no sysconf here"), ValueError("unrecognized configuration name")):
                with self.subTest(refusal), patch.object(os, "sysconf", side_effect=refusal, create=True):
                    with patch.object(threads, "LIMITS", (absent, none)):
                        self.assertIsNone(threads.memory())
                    with patch.object(threads, "LIMITS", (lower,)):
                        self.assertEqual(threads.memory(), 2 ** 30)
        here = threads.memory()                                        # whatever this machine says, it is usable
        self.assertTrue(here is None or here > 2 ** 24, here)
        self.assertEqual(threads.fitting(3, 1.0), 3)


class MatchingTests(unittest.TestCase):
    """Feature matching in separate processes: the dealing and the gathering with stand-in children, then COLMAP."""

    # A stand-in for COLMAP's matcher: a row for each pair it was given, written to its own database.
    CHILD = """
import os, signal, sqlite3, sys
database, pairs = sys.argv[-2:]
con = sqlite3.connect(database)
ids = {name: k for k, name in con.execute("SELECT image_id, name FROM images")}
for line in open(pairs):
    a, b = line.split()
    if (a, b) == ("f001.jpg", "f004.jpg"):
        if "--refuse" in sys.argv:
            print("matching", a, flush=True)
            sys.exit("cannot match " + a + " and " + b)
        if "--skip" in sys.argv:
            continue
        if "--die" in sys.argv:
            os.kill(os.getpid(), signal.SIGKILL)
    pair = ids[a] * 2147483647 + ids[b]
    con.execute("INSERT INTO matches VALUES (?, 1, 2, ?)", (pair, (a + " " + b).encode()))
    con.execute("INSERT INTO two_view_geometries VALUES (?, 1, 2, ?, 2)", (pair, os.environ["OMP_NUM_THREADS"].encode()))
con.commit()
"""
    NAMES = [f"f{k:03d}.jpg" for k in range(7)]          # 21 pairs

    def database(self, folder):
        """A feature database as COLMAP leaves it (write-ahead journal), and a second connection to it left open."""
        path = Path(folder) / "database.db"
        con = sqlite3.connect(path)
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("CREATE TABLE images (image_id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)")
        con.execute("CREATE TABLE matches (pair_id INTEGER PRIMARY KEY NOT NULL, rows INTEGER NOT NULL, "
                    "cols INTEGER NOT NULL, data BLOB)")
        con.execute("CREATE TABLE two_view_geometries (pair_id INTEGER PRIMARY KEY NOT NULL, rows INTEGER NOT NULL, "
                    "cols INTEGER NOT NULL, data BLOB, config INTEGER NOT NULL)")
        con.executemany("INSERT INTO images VALUES (?, ?)", list(enumerate(self.NAMES, 1)))
        con.execute("INSERT INTO matches VALUES (1, 0, 2, NULL)")       # left by an earlier attempt
        con.commit()
        return path, con

    def left_over(self, folder):
        return sorted(p.name for p in Path(folder).iterdir() if not p.name.startswith("database.db"))

    def test_every_pair_is_dealt_once_into_hands_of_nearly_equal_size(self):
        from plasticraft.twin import matching

        names = [f"f{k:03d}.jpg" for k in range(9)]
        every = [(a, b) for i, a in enumerate(names) for b in names[i + 1:]]
        self.assertEqual(len(every), 36)
        for hands in (1, 2, 3, 4, 7, 36, 50):
            with self.subTest(hands=hands):
                dealt = matching.deal(names, hands)
                self.assertEqual(sorted(pair for hand in dealt for pair in hand), sorted(every))
                self.assertEqual(len(dealt), min(hands, 36))               # no empty hand
                self.assertLessEqual(max(map(len, dealt)) - min(map(len, dealt)), 1)
        self.assertEqual(matching.deal(names, 0), [every])                 # never fewer than one hand
        self.assertEqual(matching.deal(names[:1], 4), [])                  # one frame makes no pair

    def test_the_matches_of_every_process_are_gathered_and_are_the_same_for_any_number_of_them(self):
        from plasticraft.twin import matching

        every = {f"{a} {b}".encode() for i, a in enumerate(self.NAMES) for b in self.NAMES[i + 1:]}
        first = None
        for processes in (1, 2, 4, 30):
            with self.subTest(processes=processes), tempfile.TemporaryDirectory() as folder:
                path, reader = self.database(folder)
                killed = Path(folder) / "database.matching-killed"         # what a run that was killed leaves
                killed.mkdir()
                (killed / "0.db").write_bytes(b"half a database")
                try:
                    written = matching.match(path, self.NAMES, processes, [sys.executable, "-c", self.CHILD])
                    matches = reader.execute("SELECT * FROM matches ORDER BY pair_id").fetchall()
                    geometries = reader.execute("SELECT * FROM two_view_geometries ORDER BY pair_id").fetchall()
                finally:
                    reader.close()
                self.assertEqual(written, 21)
                self.assertEqual({row[3] for row in matches}, every)       # each pair once; the earlier row is gone
                self.assertEqual(len(matches), 21)
                self.assertEqual([row[0] for row in geometries], [row[0] for row in matches])
                self.assertEqual({row[3] for row in geometries}, {b"1"})   # every child ran with one OpenMP thread
                self.assertEqual(self.left_over(folder), [])
                first = first or (matches, geometries)
                self.assertEqual((matches, geometries), first)

    def test_a_process_that_fails_stops_the_matching_and_nothing_is_kept(self):
        from plasticraft.twin import matching

        with tempfile.TemporaryDirectory() as folder:
            path, reader = self.database(folder)
            try:
                with self.assertRaises(RuntimeError) as caught:
                    matching.match(path, self.NAMES, 3, [sys.executable, "-c", self.CHILD, "--refuse"])
                kept = reader.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
            finally:
                reader.close()
            said = str(caught.exception).splitlines()
            # The cause on the first line, which is all a job's record keeps; then the rest of what the child said.
            self.assertEqual(said[0], "feature matching failed in 1 of 3 processes (exit status 1): "
                                      "cannot match f001.jpg and f004.jpg")
            self.assertEqual(said[1:], ["matching f001.jpg", "cannot match f001.jpg and f004.jpg"])
            self.assertEqual(kept, 0)                                      # not the two shares that did finish
            self.assertEqual(self.left_over(folder), [])

    def test_a_process_that_is_killed_or_passes_over_a_pair_in_silence_is_an_error_too(self):
        from plasticraft.twin import matching

        for flag, expected in (("--die", "feature matching failed in 1 of 2 processes (killed by signal 9): no output"),
                               ("--skip", "feature matching returned 20 of 21 pairs")):
            with self.subTest(flag=flag), tempfile.TemporaryDirectory() as folder:
                path, reader = self.database(folder)
                reader.close()
                with self.assertRaises(RuntimeError) as caught:
                    matching.match(path, self.NAMES, 2, [sys.executable, "-c", self.CHILD, flag])
                self.assertEqual(str(caught.exception), expected)
                self.assertEqual(self.left_over(folder), [])

    def test_a_frame_name_the_pair_list_cannot_carry_is_refused_before_anything_is_touched(self):
        from plasticraft.twin import matching

        with tempfile.TemporaryDirectory() as folder:
            path, reader = self.database(folder)
            try:
                with self.assertRaises(ValueError):
                    matching.match(path, [*self.NAMES, "f 07.jpg"], 2, [sys.executable, "-c", self.CHILD])
                self.assertEqual(reader.execute("SELECT COUNT(*) FROM matches").fetchone()[0], 1)   # still there
            finally:
                reader.close()
            self.assertEqual(self.left_over(folder), [])

    @unittest.skipIf(np is None or importlib.util.find_spec("pycolmap") is None, "pycolmap is not installed")
    def test_an_extraction_thread_is_counted_at_the_memory_its_doubled_frame_needs(self):
        from plasticraft.twin import sfm

        gib = 2 ** 30
        self.assertAlmostEqual(sfm.extraction_bytes(1512, 2016) / gib, 0.85, places=2)     # a bench frame
        self.assertEqual(sfm.LONGEST_SIDE_PX, 3200)
        self.assertAlmostEqual(sfm.extraction_bytes(2400, 3200) / gib, 2.15, places=2)     # the largest frame read
        # a frame beyond the longest side is reduced to it first, and needs what a frame of that size needs
        self.assertAlmostEqual(sfm.extraction_bytes(3024, 4032) / sfm.extraction_bytes(2400, 3200), 1.0)   # 12 MP
        self.assertEqual(sfm.extraction_bytes(4032, 3024), sfm.extraction_bytes(3024, 4032))
        self.assertAlmostEqual(sfm.extraction_bytes(6048, 8064) / sfm.extraction_bytes(2400, 3200), 1.0)

    @unittest.skipIf(np is None or importlib.util.find_spec("pycolmap") is None, "pycolmap is not installed")
    def test_colmap_finds_the_same_matches_in_one_process_and_in_three(self):
        from plasticraft.twin import sfm

        rng = np.random.default_rng(7)

        def wall():                                      # discs of many sizes: features at many scales
            image = np.zeros((900, 1100), np.float32)
            for _ in range(2500):
                centre = (int(rng.integers(0, 1100)), int(rng.integers(0, 900)))
                cv2.circle(image, centre, int(rng.integers(2, 14)), float(rng.uniform(40, 255)), -1)
            return cv2.GaussianBlur(image, (0, 0), 1.2).astype(np.uint8)

        seen, another = wall(), wall()
        with tempfile.TemporaryDirectory() as folder:
            names = [f"f{view:03d}.jpg" for view in range(5)]
            for name, (dx, dy) in zip(names, [(0, 0), (60, 20), (130, 50), (200, 90)]):   # four overlapping views
                cv2.imwrite(str(Path(folder) / name), seen[100 + dy:580 + dy, 150 + dx:790 + dx])
            cv2.imwrite(str(Path(folder) / names[4]), another[100:580, 150:790])          # and one of another wall

            def tables(processes, memory=None):
                """The stored matches, and how the features were extracted: threads, SIFT's first octave."""
                work = Path(folder) / f"work{processes}-{memory}"
                work.mkdir()
                with patch.object(sfm.pycolmap, "extract_features", wraps=sfm.pycolmap.extract_features) as extract, \
                        patch.object(sfm.thread_count, "memory", return_value=memory):
                    sfm._features(work / "database.db", Path(folder), names, None, processes, 2048, (640, 480))
                options = extract.call_args.kwargs["extraction_options"]
                con = sqlite3.connect(work / "database.db")
                try:
                    return (options.num_threads, options.sift.first_octave), [
                        con.execute(f"SELECT * FROM {table} ORDER BY pair_id").fetchall()
                        for table in ("matches", "two_view_geometries")]
                finally:
                    con.close()

            (how_one, one), (how_three, three) = tables(1), tables(3)
            how_tight, tight = tables(3, memory=int(2.5 * sfm.extraction_bytes(640, 480)))   # room for one thread
        self.assertEqual((how_one, how_three, how_tight), ((1, -1), (3, -1), (1, -1)))        # frames doubled
        self.assertEqual(tight, three)
        matches, geometries = one
        apart = [row[0] % 2147483647 == 5 for row in matches]              # the pairs with the other wall's view
        self.assertEqual((len(matches), sum(apart)), (10, 4))              # a row for every pair, also where
        self.assertEqual([row[0] for row in geometries], [row[0] for row in matches])     # nothing matches
        for is_apart, found, verified in zip(apart, matches, geometries):
            if is_apart:
                self.assertEqual(verified[1], 0)                           # no geometry between two walls
            else:
                self.assertGreater(found[1], 300)                          # hundreds of matches in each pair,
                self.assertGreater(verified[1], 300)                       # and as many survive verification
        self.assertEqual(one, three)


@unittest.skipIf(np is None or importlib.util.find_spec("pycolmap") is None, "pycolmap is not installed")
class PrincipalPointTests(unittest.TestCase):
    """What follows the mapper in structure from motion, on a small capture from COLMAP's own generator."""

    @staticmethod
    def capture(folder, offset, width=640, height=480):
        """Twelve views of 300 points through a lens whose principal point lies ``offset`` pixels from the centre.
        Returns the feature database (keypoints, and verified matches for every pair of frames), the frames' names,
        and ``stored(to, every, without)``: it writes the model a mapper that holds the point at the centre would
        leave, with one point in ``every`` kept and the frames named in ``without`` left out, and reads it back."""
        import pycolmap

        pycolmap.set_random_seed(3)
        options = pycolmap.SyntheticDatasetOptions()
        options.num_rigs, options.num_cameras_per_rig, options.num_frames_per_rig = 1, 1, 12
        options.num_points3D = 300
        options.camera_width, options.camera_height = width, height
        options.camera_params = [600.0, width / 2 + offset[0], height / 2 + offset[1], -0.03]
        path = Path(folder) / "database.db"
        database = pycolmap.Database.open(str(path))
        scene = pycolmap.synthesize_dataset(options, database)
        database.close()
        names = sorted(scene.images[i].name for i in scene.reg_image_ids())

        def stored(to, every=1, without=()):
            model = copy.deepcopy(scene)
            model.cameras[1].params = [600.0, width / 2, height / 2, -0.03]
            for image in [model.images[i] for i in model.reg_image_ids()]:
                if image.name in without:
                    model.deregister_frame(image.frame_id)
            for count, point in enumerate(sorted(model.points3D)):
                if count % every:
                    model.delete_point3D(point)
            Path(to).mkdir(parents=True)
            model.write(to)
            return pycolmap.Reconstruction(to)

        return path, names, stored

    def test_a_principal_point_off_the_centre_is_found_and_one_at_the_centre_is_left_there(self):
        from plasticraft.twin import sfm

        for offset in ((6.0, -8.0), (0.0, 0.0), (-11.0, 4.5)):
            with self.subTest(offset), tempfile.TemporaryDirectory() as folder:
                database, names, stored = self.capture(folder, offset)
                written = Path(folder) / "sparse" / "0"
                freed, found = sfm._principal_point_freed(stored(written), written, database, Path(folder),
                                                          sfm._mapping(names))
                self.assertTrue(found)
                f, cx, cy, k1 = freed.cameras[1].params
                np.testing.assert_allclose([cx, cy], [320 + offset[0], 240 + offset[1]], atol=0.01)
                np.testing.assert_allclose([f, k1], [600.0, -0.03], rtol=1e-4)

    def test_points_the_mapper_dropped_are_triangulated_again_at_the_cameras_already_adjusted(self):
        from plasticraft.twin import sfm

        with tempfile.TemporaryDirectory() as folder:
            database, names, stored = self.capture(folder, (6.0, -8.0))
            written = Path(folder) / "sparse" / "0"
            model = stored(written, every=3)
            self.assertEqual(model.num_points3D(), 100)                    # what the mapper's filter left
            mapping, calls = sfm._mapping(names), []
            triangulate = sfm.pycolmap.triangulate_points

            def watched(rec, *args, **kwargs):
                calls.append(([float(v) for v in rec.cameras[1].params[1:3]], args, kwargs))
                return triangulate(rec, *args, **kwargs)

            with patch.object(sfm.pycolmap, "triangulate_points", side_effect=watched):
                freed, found = sfm._principal_point_freed(model, written, database, Path(folder), mapping)
            self.assertTrue(found)
            self.assertEqual(freed.num_points3D(), 300)                    # every point of the capture is back,
            self.assertEqual({len(p.track.elements) for p in freed.points3D.values()}, {12})    # seen in every frame
            (centre, args, kwargs), = calls
            np.testing.assert_allclose(centre, [326.0, 232.0], atol=0.01)  # the point was found before triangulating
            self.assertEqual(args[:2], (database, Path(folder)))
            self.assertTrue(kwargs["clear_points"])                        # from the matches, not from what was kept
            self.assertFalse(kwargs["refine_intrinsics"])
            self.assertIs(kwargs["options"], mapping)                      # on the mapper's own settings:
            self.assertEqual((list(mapping.image_names), mapping.num_threads, mapping.random_seed), (names, 1, 0))
            f, cx, cy, k1 = freed.cameras[1].params                        # and cameras and points belong together
            np.testing.assert_allclose([f, cx, cy, k1], [600.0, 326.0, 232.0, -0.03], rtol=1e-4)
            self.assertLess(freed.compute_mean_reprojection_error(), 1e-3)

    def test_a_principal_point_found_out_of_reach_leaves_the_model_as_the_mapper_wrote_it(self):
        from plasticraft.twin import sfm

        reach = sfm.PRINCIPAL_POINT_REACH * 640
        with tempfile.TemporaryDirectory() as folder:
            database, names, stored = self.capture(folder, (reach + 12.0, 0.0))
            written = Path(folder) / "sparse" / "0"
            model = stored(written, every=3)
            poses = {i: np.array(model.images[i].cam_from_world().matrix()) for i in model.reg_image_ids()}
            with patch.object(sfm.pycolmap, "triangulate_points") as triangulate:
                kept, found = sfm._principal_point_freed(model, written, database, Path(folder), sfm._mapping(names))
            triangulate.assert_not_called()
            self.assertFalse(found)
            self.assertIsNot(kept, model)                  # the adjusted model is dropped, the written one read again
            self.assertEqual([float(v) for v in kept.cameras[1].params], [600.0, 320.0, 240.0, -0.03])
            self.assertEqual(kept.num_points3D(), 100)
            for i, pose in poses.items():
                np.testing.assert_array_equal(np.array(kept.images[i].cam_from_world().matrix()), pose)

    def test_a_model_spoilt_after_the_first_adjustment_is_dropped_for_the_one_the_mapper_wrote(self):
        from plasticraft.twin import sfm

        reach = sfm.PRINCIPAL_POINT_REACH * 640
        adjust = sfm.pycolmap.bundle_adjustment

        def emptied(rec, *args, **kwargs):                 # a triangulation that finds nothing
            rec.delete_all_points2D_and_points3D()
            return rec

        for spoilt in ("the second adjustment lands out of reach", "the triangulation leaves no points"):
            with self.subTest(spoilt), tempfile.TemporaryDirectory() as folder:
                database, names, stored = self.capture(folder, (6.0, -8.0))
                written = Path(folder) / "sparse" / "0"
                model, adjusted = stored(written, every=3), []

                def adrift(rec, options):
                    adjust(rec, options)
                    adjusted.append(rec.num_points3D())
                    if len(adjusted) == 2:
                        rec.cameras[1].params = [600.0, 320.0 + reach + 5.0, 240.0, -0.03]

                with patch.object(sfm.pycolmap, "bundle_adjustment", side_effect=adrift), \
                        patch.object(sfm.pycolmap, "triangulate_points", **(
                            {"side_effect": emptied} if spoilt.startswith("the triangulation") else
                            {"wraps": sfm.pycolmap.triangulate_points})):
                    kept, found = sfm._principal_point_freed(model, written, database, Path(folder),
                                                             sfm._mapping(names))
                self.assertEqual(adjusted, [100] if spoilt.startswith("the triangulation") else [100, 300])
                self.assertFalse(found)
                self.assertIsNot(kept, model)
                self.assertEqual([float(v) for v in kept.cameras[1].params], [600.0, 320.0, 240.0, -0.03])
                self.assertEqual(kept.num_points3D(), 100)

    def test_the_mapping_reports_the_camera_it_ends_with_and_whether_its_principal_point_was_estimated(self):
        from plasticraft.twin import sfm

        reach = sfm.PRINCIPAL_POINT_REACH * 640
        for offset, said, centre in (((6.0, -8.0), "estimated", (326.0, 232.0)),
                                     ((reach + 12.0, 0.0), "image centre", (320.0, 240.0))):
            with self.subTest(offset), tempfile.TemporaryDirectory() as folder:
                database, names, stored = self.capture(folder, offset)
                asked = []

                def mapped(db, images, out, options):                       # the mapper, with its model ready
                    asked.append((options.ba_refine_principal_point, list(options.image_names),
                                  options.extract_colors))
                    return {0: stored(Path(out) / "0")}

                with patch.object(sfm.pycolmap, "incremental_mapping", side_effect=mapped):
                    sparse = sfm._map(database, Path(folder), names, [], Path(folder))
                self.assertEqual(asked, [(False, names, False)])            # the mapper itself keeps the centre
                self.assertEqual(sparse.stats["principal_point"], said)
                np.testing.assert_allclose([sparse.camera.cx, sparse.camera.cy], centre, atol=0.01)
                self.assertEqual((sorted(sparse.poses), sparse.stats["registered"]), (names, 12))
                self.assertEqual((len(sparse.xyz), len(sparse.error), len(sparse.tracks)), (300, 300, 300))
                seen = sparse.observations()                                # the cameras and points belong together
                for name in names[::5]:
                    points, pixels = seen[name]
                    pose = sparse.poses[name]
                    projected, _ = sparse.camera.project(pose.R, pose.t, sparse.xyz[points])
                    error = np.abs(projected - pixels).max()
                    self.assertTrue(error < 0.01 if said == "estimated" else 0.5 < error, error)

    def test_hold_out_frames_are_placed_against_the_model_and_shape_none_of_it(self):
        from plasticraft.twin import sfm

        with tempfile.TemporaryDirectory() as folder:
            database, names, stored = self.capture(folder, (6.0, -8.0))
            held = names[3::6]
            fitting = [name for name in names if name not in held]
            shown, triangulate = [], sfm.pycolmap.triangulate_points

            def mapped(db, images, out, options):                           # a mapper registers the frames it is given
                shown.append(list(options.image_names))
                return {0: stored(Path(out) / "0", without=held)}

            def watched(rec, *args, **kwargs):
                shown.append(list(kwargs["options"].image_names))
                return triangulate(rec, *args, **kwargs)

            with patch.object(sfm.pycolmap, "incremental_mapping", side_effect=mapped), \
                    patch.object(sfm.pycolmap, "triangulate_points", side_effect=watched):
                sparse = sfm._map(database, Path(folder), fitting, held, Path(folder))
            self.assertEqual((len(held), len(fitting)), (2, 10))
            # The database holds the hold-outs' matches too. Neither the mapper nor the triangulation after it is
            # shown those frames: one that is merely loaded changes which matches count as a track of two views.
            self.assertEqual(shown, [fitting, fitting])
            self.assertEqual({name for track in sparse.tracks for name, _ in track}, set(fitting))
            self.assertEqual({len(track) for track in sparse.tracks}, {10})
            self.assertEqual((sparse.stats["registered"], sparse.stats["capture_frames"], len(sparse.xyz)), (10, 10, 300))
            self.assertEqual(sparse.stats["principal_point"], "estimated")
            self.assertEqual((sorted(sparse.holdouts), sorted(sparse.poses)), (held, names))   # placed all the same,
            for name in held:                                               # each against the finished model
                self.assertEqual(sparse.holdouts[name]["inliers"], 300)
                self.assertLess(sparse.holdouts[name]["rms_px"], 0.01)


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

    def test_the_bench_puts_the_principal_point_where_it_is_asked_to(self):
        from plasticraft.twin.bench.__main__ import params

        self.assertEqual(params(1, "handheld", 1512, 2016, 2600.0, 12)["principal"], [759.0, 1004.0])
        self.assertEqual(params(1, "tripod", 1512, 2016, 2600.0, 12)["principal"], [756.0, 1008.0])
        self.assertEqual(params(1, "handheld", 3024, 4032, 3000.0, 12, (24.0, -31.0))["principal"], [1536.0, 1985.0])
        self.assertEqual(params(1, "handheld", 3024, 4032, 3000.0, 12, (0.0, 0.0))["principal"], [1512.0, 2016.0])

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

    def test_a_slide_moves_vertices_along_the_surface_and_leaves_its_shape(self):
        from plasticraft.twin import fit, topo
        from plasticraft.twin.metrics import MeshDistance

        P, F, _, _ = sphere_cap()
        turn = np.radians(2.0)                              # about the cap's axis: a move along the sphere,
        Rz = np.array([[np.cos(turn), -np.sin(turn), 0], [np.sin(turn), np.cos(turn), 0], [0, 0, 1]])
        slid, held = fit.slide(P, F, (P @ Rz.T) * 1.05)     # with a millimetre off it that must not be followed
        surface = MeshDistance(P, F)
        self.assertFalse(held.any())
        self.assertLess(surface.query(slid)[0].max(), 1e-9)                # every vertex is still on the surface
        border = topo.boundary_vertices(F)
        np.testing.assert_array_equal(slid[border], P[border])             # the border has not moved
        rings, seen = [border], border
        for _ in range(3):
            rings.append(np.setdiff1d(np.unique(F[np.isin(F, rings[-1]).any(axis=1)]), seen))
            seen = np.union1d(seen, rings[-1])
        wanted = surface.query(P @ Rz.T)[1]                 # where the turn alone takes each vertex
        way, went = np.linalg.norm(wanted - P, axis=1), np.linalg.norm(slid - P, axis=1)
        self.assertTrue(((0 < went[rings[1]]) & (went[rings[1]] < way[rings[1]])).all())   # part of the way
        inside = np.setdiff1d(np.arange(len(P)), seen)
        self.assertGreater(way[inside].max(), 0.5)
        self.assertLess(np.linalg.norm(slid[inside] - wanted[inside], axis=1).max(), 0.02)  # all of it, further in
        lifted, _ = fit.slide(P, F, P * 1.05)               # a target straight off the surface moves nothing
        self.assertLess(np.abs(lifted - P).max(), 0.02)

    def test_held_landmarks_keep_the_vertices_in_place_whichever_sparse_points_were_found(self):
        from plasticraft.twin import face, fit, topo
        from plasticraft.twin.metrics import MeshDistance

        base = topo.dense(3)
        V, F = base.positions, base.triangles
        # the face: the template with a swelling on one cheek and a dent at the chin
        relief = 3.0 * np.exp(-((V[:, 0] - 35) ** 2 + (V[:, 1] + 10) ** 2) / (2 * 18.0 ** 2)) \
            - 2.0 * np.exp(-(V[:, 0] ** 2 + (V[:, 1] + 60) ** 2) / (2 * 15.0 ** 2))
        S = V + relief[:, None] * topo.vertex_normals(V, F)
        along = topo.vertex_normals(S, F)[:468]
        rng = np.random.default_rng(7)
        jitter = rng.normal(0, 1.0, (468, 3))               # the landmark model's noise lies along the surface
        jitter -= (jitter * along).sum(1)[:, None] * along
        landmarks = face.Landmarks3D(S[:468] + jitter, np.full(468, 6), np.full(468, 0.5), ())

        def twice(held):                                    # one face, two sets of points scattered as SIFT points are
            fitted = []
            for seed in (1, 2):
                rng = np.random.default_rng(seed)
                corner = rng.dirichlet([1, 1, 1], 400)
                points = (S[F[rng.integers(0, len(F), 400)]] * corner[:, :, None]).sum(1) + rng.normal(0, 0.35, (400, 3))
                result = fit.fit(landmarks, points, np.full(400, 0.3), np.full(400, 4), out_level=2, iterations=2,
                                 hold_landmarks=held)
                self.assertGreater(result.points_used, 350)
                self.assertEqual(result.to_dict().get("landmark_hold"),     # only a held fit reports the step
                                 {"weight": fit.PLACEMENT_HOLD, "slide_steps": fit.SLIDE_STEPS} if held else None)
                fitted.append(result.mesh.positions)
            normal = topo.vertex_normals(fitted[0], triangles)
            moved = fitted[1] - fitted[0]
            off = (moved * normal).sum(1)
            sideways = np.linalg.norm(moved - off[:, None] * normal, axis=1)
            return fitted, np.median(sideways[:468]), np.median(sideways), np.median(np.abs(off))

        # The surface follows its points either way (they differ by their scatter). As fitted, the vertices also
        # stand 0.15 mm apart along it (median); held, 0.06 mm.
        triangles = topo.dense(2).triangles
        as_fitted, landmark_vertices, every_vertex, off = twice(False)
        self.assertGreater(min(landmark_vertices, every_vertex), 0.12)
        self.assertGreater(off, 0.05)
        held, landmark_vertices, every_vertex, off = twice(True)
        self.assertLess(max(landmark_vertices, every_vertex), 0.08)
        self.assertGreater(off, 0.05)
        for surface, vertices in zip(as_fitted, held):      # held vertices have moved along the surface the points
            self.assertLess(MeshDistance(surface, triangles).query(vertices)[0].max(), 1e-9)    # fitted, not off it
            self.assertGreater(np.median(np.linalg.norm(vertices - surface, axis=1)), 0.05)

    def test_holding_the_landmarks_is_asked_of_the_fit_and_keyed_apart_from_a_default_run(self):
        from types import SimpleNamespace

        from plasticraft.twin import __main__ as command, fit, pipeline

        class Reached(Exception):
            pass

        def first_stage(held):
            asked = {}

            class Run:
                hold_landmarks, capture = held, None
                _key = hashlib.sha256(b"the stages before the fit")

                def stage(self, name, compute):
                    with patch.object(fit, "fit", side_effect=lambda *given, **options: asked.update(options)):
                        compute()
                    raise Reached(name, self._key.hexdigest())

            metric = SimpleNamespace(tracks=[(1, 2, 3)], xyz=np.zeros((1, 3)), error=np.zeros(1))
            with self.assertRaises(Reached) as stopped:
                pipeline.finish(Run(), None, None, None, None, None, metric, None, None)
            return stopped.exception.args, asked

        (stage, key), asked = first_stage(False)
        self.assertEqual((stage, asked), ("fit", {"hold_landmarks": False}))
        self.assertEqual(key, hashlib.sha256(b"the stages before the fit").hexdigest())   # a default run's key is as it was
        (stage, held_key), asked = first_stage(True)
        self.assertEqual((stage, asked), ("fit", {"hold_landmarks": True}))
        self.assertNotEqual(held_key, key)                  # so neither run reads the other's fit, or anything after it
        report = {"grade": "A", "scale": {"check": None}, "qa": {}}
        with patch.object(pipeline, "Run") as made, patch.object(pipeline, "run", return_value=report), \
                patch("builtins.print"):
            command.main(["run", "capture", "--out", "twin"])
            command.main(["run", "capture", "--out", "twin", "--hold-landmarks"])
        self.assertEqual([call.kwargs["hold_landmarks"] for call in made.call_args_list], [False, True])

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
