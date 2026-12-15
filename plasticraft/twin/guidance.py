"""Single-frame guidance for capture. These angles are estimates, never camera calibration.

The lens, subject-specific shape and radial distortion are unknown here. The reconstruction
independently solves for cameras and audits coverage in the fitted face frame. Do not use
a single image to establish depth, physical scale, correct laterality or identity.
"""
from __future__ import annotations

from functools import lru_cache
from threading import Lock

import cv2
import numpy as np

from . import kit, models, qc, topo

# Camera elevation is measured from the horizontal plane through the canonical origin.
# Bounds are acquisition heuristics, not clinical acceptance limits.
MIN_SPAN = 0.22
MARGIN = 0.018
MAX_ROLL = 15.0
MIN_INLIERS = 0.67
MAX_RESIDUAL = 0.045
# Retry on the whole input or small in-plane rotations on detection failure.
# A multi-face result on any attempted view aborts immediately.
TRIALS = ((False, 0), (True, 0), (False, -15), (False, 15), (True, 15), (True, -15))


@lru_cache(maxsize=1)
def _model():
    m = topo.template()
    xyz = m.positions
    rigid, _ = topo.pose_landmarks()
    # Landmark indices on a reflected detection are also reversed anatomically.
    diff = (xyz * [-1, 1, 1])[:, None] - xyz[None, :]
    mirror = np.argmin(np.sum(diff ** 2, axis=2), axis=1)
    if not np.allclose(xyz[mirror], xyz * [-1, 1, 1]):
        raise ValueError("canonical landmark reflection is not symmetric")
    return xyz, rigid, topo.vertex_normals(xyz, m.triangles), mirror


def _angles(R, t):
    x, y, z = -R.T @ t.ravel()
    return np.degrees([np.arctan2(x, z), np.arctan2(y, np.hypot(x, z)),
                       np.arctan2(R[0, 1], -R[1, 1])])


def estimate_pose(points, width: int, height: int, focal_px: float | None = None) -> dict | None:
    """Estimate camera yaw (+subject's left), elevation (+above) and image roll, in degrees.

    Points are ordered MediaPipe mesh landmarks in original, unmirrored pixels.
    RANSAC uses only fairly rigid facial anchors. Refine with front-facing inliers
    to reduce the influence of landmarks regressed on the far side of the face.
    """
    xyz, rigid, normals, _ = _model()
    uv = np.asarray(points, dtype=np.float64)
    if uv.ndim != 2 or uv.shape[0] < len(xyz) or uv.shape[1] != 2:
        return None
    uv = uv[:len(xyz)]
    f = 1.25 * max(width, height) if focal_px is None else focal_px
    if not np.isfinite(uv).all() or not np.isfinite(f) or f <= 0:
        return None
    span = float(np.ptp(uv, axis=0).max())
    if span < 24 or span > 2 * max(width, height):
        return None
    K = np.array([[f, 0, width / 2], [0, f, height / 2], [0, 0, 1]], dtype=np.float64)
    limit = 0.06 * span
    try:
        ok, rv, t, idx = cv2.solvePnPRansac(
            xyz[rigid], uv[rigid], K, None, iterationsCount=100, reprojectionError=limit,
            confidence=0.999, flags=cv2.SOLVEPNP_EPNP)
        if not ok or idx is None or len(idx) < len(rigid) * MIN_INLIERS:
            return None
        inliers = rigid[idx.ravel()]
        rv, t = cv2.solvePnPRefineLM(xyz[inliers], uv[inliers], K, None, rv, t)
        R = cv2.Rodrigues(rv)[0]
        direction = -R.T @ t.ravel() - xyz
        # Exclude near-tangent normals and obviously wrong or occluded predictions.
        pred = cv2.projectPoints(xyz, rv, t, K, None)[0].reshape(-1, 2)
        visible = (direction * normals).sum(1) > 0.15 * np.linalg.norm(direction, axis=1)
        use = visible & (np.linalg.norm(pred - uv, axis=1) < limit)
        if use.sum() >= 60:
            # Keep weight on the widely spaced RANSAC anchors. A profile often
            # provides many visible landmarks all on one cheek, poorly constraining yaw.
            indices = np.r_[np.repeat(inliers, 4), np.flatnonzero(use)]
            rv2, t2 = cv2.solvePnPRefineLM(xyz[indices], uv[indices], K, None, rv.copy(), t.copy())
            R2 = cv2.Rodrigues(rv2)[0]
            if np.max(np.abs(_angles(R2, t2) - _angles(R, t))) <= 12:
                rv, t, R = rv2, t2, R2
        pred = cv2.projectPoints(xyz[rigid], rv, t, K, None)[0].reshape(-1, 2)
    except cv2.error:
        return None
    error = np.linalg.norm(pred - uv[rigid], axis=1) / span
    residual = np.median(error)
    inlier_fraction = np.mean(error <= 0.06)
    yaw, pitch, roll = _angles(R, t)
    if (not np.isfinite([yaw, pitch, roll, residual, inlier_fraction]).all()
            or np.min(xyz @ R[2] + t[2, 0]) <= 0
            or residual > MAX_RESIDUAL or inlier_fraction < MIN_INLIERS):
        return None
    return dict(yaw=round(float(yaw), 2), pitch=round(float(pitch), 2), roll=round(float(roll), 2),
                reprojection=round(float(residual), 5), inlier_fraction=round(float(inlier_fraction), 4))


def _quality(gray, uv):
    """Exposure and high-frequency energy in the eroded face hull, not the background."""
    x, y, w, h = cv2.boundingRect(uv.astype(np.float32))
    tile = cv2.resize(gray[y:y+h, x:x+w], (240, 288), interpolation=cv2.INTER_AREA)
    hull = cv2.convexHull(np.rint((uv - [x, y]) * [240/w, 288/h]).astype(np.int32))
    mask = np.zeros_like(tile)
    cv2.fillConvexPoly(mask, hull, 1)
    inner = cv2.erode(mask, np.ones((21, 21), np.uint8)).astype(bool)
    if np.count_nonzero(inner) < 600:
        return {}
    # A dimensionless Laplacian/gradient energy ratio reduces dependence on contrast.
    # A flat or dark frame should not pass on sensor noise alone.
    values = tile[inner]
    lap = cv2.Laplacian(tile, cv2.CV_32F, ksize=3)[inner]
    gx = cv2.Sobel(tile, cv2.CV_32F, 1, 0)[inner]
    gy = cv2.Sobel(tile, cv2.CV_32F, 0, 1)[inner]
    rms = float(np.sqrt(np.mean(lap**2)))
    sharpness = rms**2 / max(float(np.mean(gx**2 + gy**2)), 1e-6)
    return dict(mean=round(float(values.mean()), 2), clipped_high=round(float(np.mean(values >= 254)), 5),
                clipped_low=round(float(np.mean(values <= 1)), 5), sharpness=round(sharpness, 5),
                detail=round(rms, 2))


def _blank():
    return dict(ok=False, reasons=[], yaw=None, pitch=None, roll=None, face_box=None,
                face_height_px=None, sharpness=None, mean=None, clipped_high=None, clipped_low=None,
                reprojection=None, inlier_fraction=None, card_corners=0, check_markers=0, detail=None,
                recovered=False)


def _assess(gray, uv, focal_px=None):
    out = _blank()
    reasons = out["reasons"]
    h, w = gray.shape
    uv = np.asarray(uv, dtype=np.float64)[:468]
    if uv.shape != (468, 2) or not np.isfinite(uv).all():
        reasons.append("pose_unreliable")
        return out
    lo, hi = uv.min(0), uv.max(0)
    scale = [w, h]
    rect = np.r_[lo/scale, (hi-lo)/scale]
    out["face_height_px"] = round(float(hi[1] - lo[1]))
    out["face_box"] = np.round(rect, 5).tolist()
    if np.any(lo / scale < MARGIN) or np.any(hi / scale > 1 - MARGIN):
        reasons.append("face_cropped")
    if hi[1] - lo[1] < max(145, MIN_SPAN * max(h, w)):
        reasons.append("face_small")
    if reasons:
        return out
    pose = estimate_pose(uv, w, h, focal_px)
    if pose is None:
        reasons.append("pose_unreliable")
        return out
    out.update(pose)
    if abs(out["yaw"]) > 89 or abs(out["pitch"]) > 47:
        reasons.append("extreme_pose")
    if abs(out["roll"]) > MAX_ROLL:
        reasons.append("roll")
    quality = _quality(gray, uv)
    if not quality:
        reasons.append("pose_unreliable")
        return out
    out.update(quality)
    if out["mean"] < qc.DARK:
        reasons.append("dark")
    if out["mean"] > qc.BRIGHT:
        reasons.append("bright")
    if out["clipped_high"] > qc.CLIPPED or out["clipped_low"] > 0.04:
        reasons.append("clipped")
    if out["sharpness"] < 0.085 or out["detail"] < 4.0:
        reasons.append("blurred")
    out["ok"] = not reasons
    return out


class GuideEstimator:
    """Reuse the verified local model. No frames or landmarks retained between requests."""

    def __init__(self):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision

        self._mp = mp
        self._lock = Lock()
        self._card, self._bar = kit.ScaleCard(), kit.CheckBar()
        self._detectors = kit.detector(self._card, self._bar)
        opts = vision.FaceLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=str(models.path("face_landmarker.task"))),
            running_mode=vision.RunningMode.IMAGE, num_faces=2,
            min_face_detection_confidence=0.26, min_face_presence_confidence=0.34)
        self._detector = vision.FaceLandmarker.create_from_options(opts)

    def close(self):
        with self._lock:
            if self._detector is not None:
                self._detector.close()
                self._detector = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _faces(self, bgr):
        image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        return self._detector.detect(image).face_landmarks

    def inspect(self, image_bgr: np.ndarray, *, focal_px: float | None = None) -> dict:
        """Inspect an upright, unmirrored, BGR uint8 frame. Return only JSON-native diagnostics.

        The box is [x, y, width, height] relative to the input. reprojection is the median
        rigid-anchor error divided by face span. Card visibility is advisory per shot.
        """
        if (not isinstance(image_bgr, np.ndarray) or image_bgr.dtype != np.uint8 or image_bgr.ndim != 3
                or image_bgr.shape[2] != 3 or min(image_bgr.shape[:2]) < 240
                or max(image_bgr.shape[:2]) > 8192):
            return dict(_blank(), reasons=["invalid_frame"])
        with self._lock:
            if self._detector is None:
                raise RuntimeError("guide estimator is closed")
            return self._inspect(image_bgr, focal_px)

    def _inspect(self, bgr, focal_px):
        h, w = bgr.shape[:2]
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        # Preserve full resolution for kit checks and face detail, bound the detection cost.
        factor = min(1.0, 1080 / max(h, w))
        dims = (round(w * factor), round(h * factor))
        probe = bgr if factor == 1 else cv2.resize(bgr, dims, interpolation=cv2.INTER_AREA)
        W, H = dims
        out = dict(_blank(), reasons=["no_face"])
        for flip, degrees in TRIALS:
            img = cv2.flip(probe, 1) if flip else probe
            if degrees:
                M = cv2.getRotationMatrix2D((W / 2, H * 0.4), degrees, 1)
                img = cv2.warpAffine(img, M, dims)
            faces = self._faces(img)
            if len(faces) > 1:
                return dict(_blank(), reasons=["multiple_faces"])
            if not faces:
                continue
            pts = np.array([(p.x * W, p.y * H) for p in faces[0]], dtype=np.float64)
            if len(pts) < 468:
                return dict(_blank(), reasons=["pose_unreliable"])
            pts = pts[:468]
            if degrees:
                pts = cv2.transform(pts[None], cv2.invertAffineTransform(M))[0]
            if flip:
                pts[:, 0] = W - pts[:, 0]
                pts = pts[_model()[3]]
            out = _assess(gray, pts * [w/W, h/H], focal_px)
            out["recovered"] = bool(flip or degrees)
            break
        if out["face_box"] is not None:
            det = kit.detect(gray, self._card, self._bar, self._detectors)
            out.update(card_corners=len(det.charuco_ids), check_markers=len(det.check_px))
        return out
