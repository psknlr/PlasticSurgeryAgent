"""Regression checks on synthetic utterances, coordinates and records, with no patient media."""
import math
import unittest

import _kit as k
from plasticraft.agents.reviewer import IndependentReviewer, R1_FORMULAS
from plasticraft.risk import highest_severity, scan_text
from plasticraft.study import intake
from plasticraft.tools.context import make_test_context
from plasticraft.tools.imaging import MEASURES, photo_qc, rhino_align, rhino_measure


class FacialTriageTests(unittest.TestCase):
    def test_red_flags_and_negations(self):
        for message in ("玻尿酸注射后鼻尖发白", "填充完嘴唇变蓝", "注射后开始视物模糊", "My vision is blurry.",
                        "I can no longer see", "After lip filler my skin has turned gray", "No fever but severe pain after filler",
                        "注射后突然说话不清", "New facial droop after filler", "突然左侧肢体无力"):
            with self.subTest(message=message):
                self.assertEqual(highest_severity(scan_text(message)), "emergency")
        for message in ("隆鼻后鼻子越来越堵，胀痛加重", "My nose is increasingly blocked and sore.",
                        "Worsening nasal obstruction after surgery"):
            with self.subTest(message=message):
                self.assertIn("worsening_obstruction", {r.category for r in scan_text(message)})
                self.assertEqual(highest_severity(scan_text(message)), "urgent")
        for message in ("我看不见预览图", "I can't see my model", "隆鼻后有轻微鼻塞", "没有鼻塞加重",
                        "No fever or chest pain", "No unusual pain after filler", "填充后没有鼻尖发白"):
            with self.subTest(message=message):
                self.assertFalse(scan_text(message))
        self.assertTrue(scan_text("我看不见预览图，而且现在视物模糊"))

    def test_triage_stops_preview_before_tools(self):
        system = k.system()
        self.addCleanup(system.close)
        _, run = k.create(system, k.SURGEON, {"case_ref": "SYN-10", "purpose": "aesthetic_preview",
                                             "routes": ["R7"], "message": "做个效果图，刚打完玻尿酸鼻尖变白"})
        self.assertEqual(run["state"], "ESCALATE")
        self.assertEqual(run["budget_summary"]["used"]["calls"], 0)
        self.assertIn("急诊", run["guidance"]["lines"][0])
        self.assertIn("未联系真实", "".join(run["guidance"]["lines"]))

    def test_pasted_history_and_reused_message_id_do_not_hide_new_symptoms(self):
        system = k.system()
        self.addCleanup(system.close)
        patient = system.principal("syn-patient-10")
        _, conversation = system.conversations.start(patient)
        cid = conversation["conversation_id"]
        system.conversations.send(cid, patient, "您好", client_message_id="same")
        _, response = system.conversations.send(cid, patient, "病史" * 2050 + "，术后突然视物模糊",
                                                client_message_id="same")
        self.assertEqual(response["reply"]["cards"][0]["type"], "guidance")
        self.assertEqual(system.store.list_escalations(open_only=True)[0]["severity"], "emergency")

    def test_history_does_not_change_current_injection_context(self):
        fields = {"sleep_apnea", "bleeding_history", "body_image_history", "nasal_decongestant"}
        result = intake({"sleep_apnea": "  UNKNOWN "})
        self.assertLessEqual(len(result["questions"]), 2)
        self.assertTrue(fields <= set(result["missing"]))
        self.assertFalse(fields & set(intake({key: False for key in fields})["missing"]))
        result = intake({"prior_material": "过去做过玻尿酸填充"}, "现在剧痛")
        self.assertEqual(result["severity"], "urgent")
        self.assertEqual(result["questions"], [])


def record(view="frontal", **meta):
    return {"kind": "photo", "ref": "p", "view": view, "phase": "pre",
            "meta": {"mirrored": False, "side_label": "right", "has_scale": True, "px_per_mm": 2.0,
                     "coplanar": True, "distance_cm": 150, "focal_length_mm": 100, **meta}}


def measure(rec, marks, scale=2.0):
    # Even stale tool inputs claiming confirmed orientation must not override the record.
    annotations = {"ref": rec["ref"], "view": rec["view"], "landmarks": marks,
                   "orientation": {"confirmed": True}}
    out = rhino_measure(make_test_context([rec]), {"sets": [annotations], "scales": {rec["ref"]: scale}})
    return {m["name"]: m for m in out["measures"]}


class NasalMeasurements(unittest.TestCase):
    def test_perpendicular_projection_and_independent_reviewer(self):
        # A marking on the alar crease need not coincide with the foot from the tip.
        for ac in (2, 4, 7):
            points = {"n": (0, 0), "ac": (0, ac), "prn": (3, 4)}
            for theta in (0.0, 0.4, 2.1):
                c, s = math.cos(theta), math.sin(theta)
                transformed = {name: (100 + 10 * (x*c - y*s), 100 + 10 * (x*s + y*c))
                               for name, (x, y) in points.items()}
                self.assertAlmostEqual(measure(record("lateral"), transformed)["goode_ratio"]["value"], 0.6)
                self.assertAlmostEqual(R1_FORMULAS["goode_ratio"][1](transformed, {}, 1), 0.6)

    def test_unknown_or_mirrored_views_are_withheld(self):
        for view in ("frontal", "basal", "lateral"):
            for state in (None, True):
                rec = record(view, mirrored=state)
                qc = photo_qc(make_test_context([rec]), {"artifact_refs": ["p"]})["items"][0]
                self.assertFalse(qc["orientation"]["confirmed"])
                self.assertTrue(all(m["withheld"] and "orientation" in m["withheld_reason"]
                                    for m in measure(rec, {}).values()))

    def test_no_scale_substitution_and_no_inferred_millimetres(self):
        marks = {"al_R": [10, 20], "al_L": [30, 20], "en_R": [10, 5], "en_L": [30, 5]}
        for rec, scale in ((record(), -2), (record(), 3), (record(has_scale=False), 2), (record(coplanar=False), 2)):
            out = measure(rec, marks, scale)
            self.assertIsNone(out["alar_width"]["value"])
            self.assertEqual(out["alar_intercanthal_ratio"]["value"], 1)
        self.assertEqual(measure(record(), marks)["alar_width"]["value"], 10)

    def test_degenerate_points_only_block_dependent_measures(self):
        for left in ([10, 5], [-1, 5], [600, 5]):
            out = measure(record(), {"al_R": [10, 20], "al_L": [30, 20], "en_R": [10, 5], "en_L": left})
            self.assertTrue(out["alar_intercanthal_ratio"]["withheld"])
            self.assertTrue(out["intercanthal_width"]["withheld"])
            self.assertEqual(out["alar_width"]["value"], 10)

    def test_registration_needs_stable_anchors_and_pre_post_order(self):
        pre, post = record(), dict(record(), ref="q", phase="post")
        ctx = make_test_context([pre, post])
        marks = {"en_R": [10, 5], "en_L": [30, 5], "ex_R": [4, 6], "ex_L": [36, 6]}
        for a, b, points in (("p", "q", {**marks, "ex_L": [30, 5]}), ("q", "p", marks), ("p", "q", {})):
            out = rhino_align(ctx, {"pairs": [{"view": "frontal", "pre_ref": a, "post_ref": b}],
                                    "sets": [{"ref": ref, "landmarks": points} for ref in ("p", "q")]})
            self.assertEqual(out["alignments"][0]["status"], "blocked")
            self.assertFalse(out["changes"])

    def test_reviewer_detects_signed_columella_flip(self):
        marks = {"al_R": [10, 20], "al_L": [30, 20], "c_top": [21, 10], "c_base": [20, 20]}
        actual = MEASURES["basal"]["columella_deviation"][3](marks, {})
        self.assertGreater(actual, 0)
        d = {"measure": "columella_deviation", "pre_ref": "a", "post_ref": "b", "pre": actual,
             "post": -actual, "delta": -2 * actual}
        sources = {"landmark_sets": {"a": {"landmarks": marks}, "b": {"landmarks": marks}}}
        reviewer = IndependentReviewer()
        self.assertFalse(reviewer._recompute_r1({"claim_id": "c"}, d, sources)["agrees"])
        d.update(post=actual, delta=0)
        self.assertTrue(reviewer._recompute_r1({"claim_id": "c"}, d, sources)["agrees"])
