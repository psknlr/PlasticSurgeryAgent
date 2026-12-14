"""All files used here are temporary synthetic arrays or the coded example manifest."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import _kit as k
from plasticraft.study import evaluate, followup, intake, photograph

try:
    from PIL import Image
except ImportError:
    Image = None

ROOT = Path(k.__file__).resolve().parent
T0 = "2025-11-01T09:00:00+08:00"
T1 = "2026-11-01T09:00:00+08:00"
FUTURE = "2027-11-01T09:00:00+08:00"


def manifest():
    return json.loads((ROOT / "study_example.json").read_text(encoding="utf-8"))


class StudyTests(unittest.TestCase):
    def test_authorization_and_subject_binding(self):
        for extra in ({"approved_for_research": False}, {"visits": [{"patient": "OTHER"}]},
                      {"photos": [{"tenant": "OTHER"}]}, {"photos": [{"id": "a"}, {"id": "a"}]}):
            with self.assertRaises(ValueError):
                evaluate({**manifest(), **extra}, ROOT)

    def test_intake_and_stop_before_media(self):
        self.assertEqual(len(intake({})["questions"]), 2)
        self.assertNotIn("prior_material", intake({"revision": False})["missing"])
        result = evaluate({**manifest(), "message": "我想看效果图，鼻血怎么都止不住",
                           "photos": [{"image": "unused"}]}, ROOT)
        self.assertEqual(result["intake"]["action"], "human_review")
        self.assertNotIn("similar", result)
        self.assertNotIn("photographs", result)

    def test_retrieval_does_not_leak_late_outcomes_or_match_self(self):
        m = manifest()
        a = m["candidates"][0]
        for extra in [{"tenant": "OTHER"}, {"patient": "SYN-P1"}, {"approved": False},
                      {"available_at": FUTURE}, {"site": "OTHER"}]:
            m["candidates"].append({**a, "case_id": "unavailable", **extra})
        result = evaluate(m, ROOT)
        self.assertEqual([v["case_id"] for v in result["similar"]], ["SYN-A"])
        a["outcome_at"] = FUTURE
        self.assertEqual(evaluate(m, ROOT)["similar"], [{**result["similar"][0], "outcome": None}])

    def test_missing_month_12_does_not_borrow_interim_or_late_data(self):
        m = manifest()
        m["visits"].append({"at": T1, "available_at": FUTURE, "appearance_satisfaction": "recorded"})
        f = evaluate(m, ROOT)["followup"]
        self.assertEqual(f["missing_12m"], ["appearance_satisfaction"])
        self.assertEqual([v["phase"] for v in f["visits"]], ["pre", "interim", "12m+"])
        self.assertEqual(f["visits"][0]["schnos"]["SCHNOS-O"], 60.0)
        self.assertTrue(f["due"])

    def test_leap_day_time_zone_and_incomplete_scale(self):
        f = followup("2024-02-29T12:00:00+08:00",
                     [{"at": "2025-02-27T17:00:00Z", "available_at": T0, "schnos": [1, 1]}], T1)
        self.assertEqual(f["anniversary"], "2025-02-28")
        self.assertEqual(f["visits"][0]["phase"], "12m+")
        self.assertIsNone(f["visits"][0]["schnos"])
        self.assertTrue(f["visits"][0]["missing"])

    def test_domain_source_required(self):
        domain = {"instrument": "FACE-Q", "version": "test", "score": 47, "domain": "example",
                  "direction": "higher is better", "source": "SYN-study"}
        visits = [{"at": T0, "available_at": T0, "reported_domains": [domain]}]
        self.assertEqual(followup(T0, visits, T1)["visits"][0]["reported_domains"], [domain])
        del domain["source"]
        with self.assertRaises(ValueError):
            followup(T0, visits, T1)


@unittest.skipIf(Image is None, "optional Pillow study dependency")
class ImageStudyTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name, h in [("base.png", 20), ("small.png", 10)]:
            im = Image.new("L", (64, 64))
            im.paste(255, (10, 10, 30, 10+h))
            im.save(self.root / name)
        im = Image.new("L", (64, 64), 85)
        im.save(self.root / "flat.png")
        im.paste(100, (10, 10, 28, 29))
        im.save(self.root / "photo.png")
        self.base = dict(id="Im-A", view="wound", image="photo.png", at=T0, available_at=T0, site="a",
                         mask_source="SYN-R1", mask="base.png", reference_mask="small.png", qc_accepted=True,
                         scale=dict(start=[2, 3], end=[22, 3], coplanar=True, mm=10))

    def test_calibration_dice_and_by_site_change(self):
        base = self.base
        last = {**base, "at": T1, "available_at": T1, "id": "Im-B", "mask": "small.png"}
        photos = [last, base, {**last, "id": "Im-C", "site": "b"},
                  {**base, "id": "FUTURE", "available_at": FUTURE, "image": "unread.png"}]
        obs = evaluate({**manifest(), "photos": photos}, self.root)
        self.assertEqual(len(obs["photographs"]), 3)
        self.assertAlmostEqual(obs["photographs"][0]["area_cm2"], 1.0)
        self.assertAlmostEqual(obs["photographs"][0]["dice"], 2 / 3)
        self.assertAlmostEqual(obs["photographs"][0]["area_error_cm2"], 0.5)
        self.assertEqual(obs["wounds"][0]["projected_area_change_pct"], -50.0)
        self.assertIsNone(obs["wounds"][1]["projected_area_change_pct"])

    def test_no_scale_no_physical_area_or_percent(self):
        last = {**self.base, "scale": {"coplanar": False}, "at": T1, "available_at": T1, "id": "Im-B"}
        result = evaluate({**manifest(), "photos": [self.base, last]}, self.root)
        obs = result["photographs"][1]
        self.assertIsNone(obs["area_cm2"])
        self.assertEqual(obs["area_px"], 400)
        self.assertIsNone(result["wounds"][0]["projected_area_change_pct"])

    def test_reject_invalid_media_and_annotations(self):
        for bad in [{"image": "../outside.png"}, {"mask": "photo.png"},
                    {"scale": {**self.base["scale"], "mm": 0}},
                    {"scale": {**self.base["scale"], "end": [64, 20]}}]:
            with self.assertRaises(ValueError):
                photograph(self.root, {**self.base, **bad})
        for invalid in [{"image": "flat.png"}, {"qc_accepted": False}]:
            self.assertEqual(photograph(self.root, {**self.base, **invalid})["status"], "retake")

    def test_independent_landmark_readings_and_orientation(self):
        a = dict(id="A", landmarks={"al_R": [4, 10], "al_L": [24, 10]})
        b = dict(id="B", landmarks={"al_R": [4, 10], "al_L": [26, 10]})
        photo = {**self.base, "view": "frontal", "raters": [a, b]}
        self.assertEqual(photograph(self.root, photo)["status"], "withheld_orientation")
        photo["mirrored"] = False
        obs = photograph(self.root, photo)
        self.assertEqual(obs["measures"]["alar_width"]["by_rater"], [10, 11])
        self.assertEqual(obs["mean_disagreement_px"], 1)
        self.assertEqual(photograph(self.root, {**photo, "scale": None})["measures"], {})
        with self.assertRaises(ValueError):
            photograph(self.root, {**photo, "raters": [a, a]})
