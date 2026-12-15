"""Regressions for identity, independence of hold-outs, calibration and input quality."""
import hashlib
import json
from pathlib import Path
import unittest

import _kit as k
from plasticraft.twin import manifest

try:
    import cv2
    import numpy as np
    from plasticraft.twin import qc
except ImportError:
    qc = None


def segment(marker, body):
    return bytes([255, marker]) + (len(body) + 2).to_bytes(2, "big") + body


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.m = json.loads((Path(k.ROOT) / "contracts/samples/capture.json").read_text())

    def test_duplicate_photo_rejected_under_alternate_names_and_roles(self):
        frames = self.m["frames"]
        for dst in (frames[1], frames[-1]):
            with self.subTest(role=dst["role"]):
                digest = dst["sha256"]
                dst["sha256"] = frames[0]["sha256"]
                self.assertTrue(any("duplicate photograph" in e for e in manifest.validate(self.m)))
                dst["sha256"] = digest

    def test_cannot_rescale_both_targets_together(self):
        # A uniform twofold error would pass the strip test if the protocol dimensions were mutable.
        kit = self.m["kit"]
        kit["scale_card"]["square_mm"] *= 2
        kit["check_bar"]["centre_distance_mm"] *= 2
        self.assertTrue(any("face-rings-v1" in e for e in manifest.validate(self.m)))

    def test_metadata_type_and_synthetic_flag(self):
        self.m["device"]["model"] = {"serial": "hidden"}
        self.m["consent"].update(synthetic="false", recorded_by="staff", recorded_at="2026-11-14T12:00:00Z")
        errors = manifest.validate(self.m)
        self.assertTrue(any("device.model" in e for e in errors))
        self.assertTrue(any("consent.synthetic" in e for e in errors))

    def test_header_metadata_after_sof_and_inside_progressive_image(self):
        head = b"\xff\xd8" + segment(0xC2, bytes([8, 4, 0, 4, 0, 1, 1, 17, 0]))
        scan = segment(0xDA, bytes([1, 1, 0, 0, 0, 0])) + b"\x13\xff\x00\x45\xff\xd1\x2a"
        end = b"\xff\xd9"
        exif = segment(0xE1, b"Exif\x00\x00")
        clean = head + scan + end
        dev = {"width": 1024, "height": 1024}

        def check(data, **overrides):
            entry = dict(file="f.jpg", sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
            manifest.check_frame(data, {**entry, **overrides}, dev)

        check(clean)
        for data in (head + exif + scan + end, head + scan + exif + scan + end):
            with self.assertRaisesRegex(ValueError, "EXIF"):
                check(data)
        for meta in (segment(0xE1, b"XMP"), segment(0xED, b"IPTC"), segment(0xFE, b"comment")):
            with self.assertRaisesRegex(ValueError, "metadata"):
                check(head + scan + meta + end)
        for invalid in (head + end, clean[:-2], clean + b"trailing"):
            with self.assertRaises(ValueError):
                check(invalid)
        with self.assertRaisesRegex(ValueError, "size"):
            check(clean, bytes=1)
        with self.assertRaisesRegex(ValueError, "digest"):
            check(clean, sha256="0" * 64)


@unittest.skipIf(qc is None, "requires the optional OpenCV toolchain")
class QualityTests(unittest.TestCase):
    def test_holdout_never_changes_training_threshold(self):
        rng = np.random.default_rng(10)
        raw = rng.integers(45, 206, (512, 512), dtype=np.uint8)
        train = {str(i): cv2.GaussianBlur(np.roll(raw, 17 * i, 0), (0, 0), 0.8 + i / 3) for i in range(4)}
        a = qc.assess(train, capture_names=train)
        b = qc.assess({**train, "held": np.flip(raw, 1)}, capture_names=train)
        self.assertEqual(a, {n: b[n] for n in train})

    def test_view_copies_after_jpeg_recompression_are_rejected(self):
        raw = np.random.default_rng(23).integers(30, 220, (1024, 1024), dtype=np.uint8)
        photo = cv2.GaussianBlur(raw, (0, 0), 2.0)
        compressed = cv2.imdecode(cv2.imencode(".jpg", photo, [cv2.IMWRITE_JPEG_QUALITY, 80])[1], 0)
        self.assertFalse(np.array_equal(photo, compressed))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            qc.assess({"original": photo, "held": compressed}, capture_names=["original"])

    def test_low_quality_holdouts_and_unregistered_frames_do_not_count(self):
        frames = {str(i): qc.FrameQC(str(i), 1, 1, 128, 0, 0, []) for i in range(21)}
        train = list(frames)[:20]
        qc.require_usable(frames, train)
        with self.assertRaisesRegex(ValueError, "19 usable"):
            qc.require_usable(frames, train[:-1] + [train[0]])
        frames["3"].flags = ["soft"]
        with self.assertRaisesRegex(ValueError, "19 usable"):
            qc.require_usable(frames, train)
