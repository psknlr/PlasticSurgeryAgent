"""The capture kit in every frame, and a focal-length prior from the scale card.

The ChArUco card is a calibration target as well as a ruler: seen from many angles it fixes the focal length
(Zhang's planar calibration), which seeds structure from motion. The card is small in the frame, so lens
distortion is left to bundle adjustment, which sees features across the whole image; the principal point stays
at the image centre unless the card covers enough of it.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from . import kit
from .camera import Camera

MIN_CORNERS = 8


@dataclass
class Calibration:
    camera: Camera
    rms_px: float
    views: int
    rejected: list[str]

    def to_dict(self) -> dict:
        return {"camera": self.camera.to_dict(), "rms_px": round(self.rms_px, 4), "views": self.views,
                "rejected_views": self.rejected}


def detect_all(frames: dict[str, np.ndarray], card: kit.ScaleCard, bar: kit.CheckBar) -> dict[str, kit.Detection]:
    dets = kit.detector(card, bar)
    return {name: kit.detect(g, card, bar, dets) for name, g in frames.items()}


def calibrate(detections: dict[str, kit.Detection], card: kit.ScaleCard, width: int, height: int) -> Calibration | None:
    """Focal length (and, when the card spans enough of the image, the principal point) from the card's views."""
    corners = card.corners_mm().astype(np.float32)
    views = {n: d for n, d in detections.items() if len(d.charuco_ids) >= MIN_CORNERS}
    if len(views) < 4:
        return None
    flags = (cv2.CALIB_FIX_ASPECT_RATIO | cv2.CALIB_ZERO_TANGENT_DIST | cv2.CALIB_FIX_K1 | cv2.CALIB_FIX_K2 |
             cv2.CALIB_FIX_K3 | cv2.CALIB_FIX_PRINCIPAL_POINT | cv2.CALIB_USE_INTRINSIC_GUESS)
    f0 = 1.2 * max(width, height)
    K0 = np.array([[f0, 0, width / 2], [0, f0, height / 2], [0, 0, 1]], dtype=np.float64)
    rejected: list[str] = []
    for _ in range(3):
        names = [n for n in views if n not in rejected]
        obj = [corners[views[n].charuco_ids] for n in names]
        img = [views[n].charuco_px.astype(np.float32) for n in names]
        rms, K, dist, rvecs, tvecs = cv2.calibrateCamera(obj, img, (width, height), K0.copy(), np.zeros(5), flags=flags)
        per_view = []
        for o, i, rv, tv in zip(obj, img, rvecs, tvecs):
            p, _ = cv2.projectPoints(o, rv, tv, K, dist)
            per_view.append(float(np.sqrt(np.mean(np.sum((p.reshape(-1, 2) - i) ** 2, axis=1)))))
        per_view = np.asarray(per_view)
        bad = [n for n, e in zip(names, per_view) if e > max(1.0, 3 * np.median(per_view))]
        if not bad:
            break
        rejected += bad
    cam = Camera(width, height, float(K[0, 0]), float(K[0, 2]), float(K[1, 2]), 0.0)
    return Calibration(cam, float(rms), len(names), rejected)
