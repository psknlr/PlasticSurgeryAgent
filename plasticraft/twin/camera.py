"""Camera geometry shared by every stage: projection, triangulation and similarity alignment.

Conventions, throughout the twin pipeline:

* Cameras are COLMAP's ``SIMPLE_RADIAL``: one focal length ``f``, a principal point ``(cx, cy)`` and one radial
  term, ``x_d = x_u (1 + k1 r_u²)`` in normalised coordinates.
* Pixel coordinates put pixel centres at +0.5 (COLMAP's convention: the image spans [0, W] × [0, H]).
  OpenCV detections, which put centres at integers, are shifted by +0.5 when they enter the pipeline.
* Poses map world to camera, ``X_cam = R X + t``, with the camera looking down +z, x right and y down (OpenCV).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Camera:
    width: int
    height: int
    f: float
    cx: float
    cy: float
    k1: float = 0.0

    @property
    def K(self) -> np.ndarray:
        return np.array([[self.f, 0, self.cx], [0, self.f, self.cy], [0, 0, 1.0]])

    def to_dict(self) -> dict:
        return {"model": "SIMPLE_RADIAL", "width": self.width, "height": self.height,
                "f": self.f, "cx": self.cx, "cy": self.cy, "k1": self.k1}

    @classmethod
    def from_dict(cls, d: dict) -> "Camera":
        return cls(int(d["width"]), int(d["height"]), float(d["f"]), float(d["cx"]), float(d["cy"]), float(d.get("k1", 0)))

    def distort(self, xn: np.ndarray) -> np.ndarray:
        """Normalised undistorted coordinates (N × 2) to pixels."""
        r2 = (xn * xn).sum(axis=-1, keepdims=True)
        xd = xn * (1 + self.k1 * r2)
        return xd * self.f + np.array([self.cx, self.cy])

    def undistort(self, uv: np.ndarray, iterations: int = 8) -> np.ndarray:
        """Pixels (N × 2) to normalised undistorted coordinates (fixed-point inversion of the radial term)."""
        xd = (np.asarray(uv, dtype=np.float64) - np.array([self.cx, self.cy])) / self.f
        xu = xd.copy()
        for _ in range(iterations):
            r2 = (xu * xu).sum(axis=-1, keepdims=True)
            xu = xd / (1 + self.k1 * r2)
        return xu

    def project(self, R: np.ndarray, t: np.ndarray, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """World points (N × 3) to pixels (N × 2) and depths (N)."""
        Xc = np.asarray(X, dtype=np.float64) @ np.asarray(R).T + np.asarray(t)
        z = Xc[:, 2]
        with np.errstate(divide="ignore", invalid="ignore"):
            xn = Xc[:, :2] / z[:, None]
        return self.distort(xn), z

    def scaled(self, s: float) -> "Camera":
        """The same camera for an image resized by ``s`` (pixel-centre convention kept)."""
        return Camera(round(self.width * s), round(self.height * s), self.f * s, self.cx * s, self.cy * s, self.k1)


@dataclass
class Pose:
    R: np.ndarray
    t: np.ndarray

    @property
    def centre(self) -> np.ndarray:
        return -self.R.T @ self.t

    @property
    def axis(self) -> np.ndarray:
        """The viewing direction in world coordinates."""
        return self.R[2]

    def to_dict(self) -> dict:
        return {"R": self.R.tolist(), "t": self.t.tolist()}

    @classmethod
    def from_dict(cls, d: dict) -> "Pose":
        return cls(np.asarray(d["R"], dtype=np.float64), np.asarray(d["t"], dtype=np.float64))

    def transformed(self, s: float, Rw: np.ndarray, tw: np.ndarray) -> "Pose":
        """This camera after the world moves by X' = s Rw X + tw."""
        R = self.R @ Rw.T
        return Pose(R, s * self.t - R @ tw)


def triangulate(cam: Camera, poses: list[Pose], uv: np.ndarray, refine: int = 10) -> tuple[np.ndarray, float]:
    """One point from two or more views: linear (DLT on undistorted rays), then Gauss–Newton on the reprojection
    error. Returns the point and its RMS reprojection error in pixels."""
    xn = cam.undistort(uv)
    A = []
    for p, (x, y) in zip(poses, xn):
        P = np.hstack([p.R, p.t[:, None]])
        A.append(x * P[2] - P[0])
        A.append(y * P[2] - P[1])
    _, _, vt = np.linalg.svd(np.asarray(A))
    if abs(vt[-1, 3]) < 1e-13:
        return np.full(3, np.nan), np.inf
    X = vt[-1, :3] / vt[-1, 3]
    for _ in range(refine):
        J, r = [], []
        for p, obs in zip(poses, uv):
            Xc = p.R @ X + p.t
            z = Xc[2]
            if z <= 0:
                continue
            xn_ = Xc[:2] / z
            r2 = xn_ @ xn_
            d = 1 + cam.k1 * r2
            pred = cam.f * xn_ * d + np.array([cam.cx, cam.cy])
            # d(pixel)/d(xn) for the radial model, then d(xn)/d(Xc)
            Jd = cam.f * (d * np.eye(2) + 2 * cam.k1 * np.outer(xn_, xn_))
            Jp = np.array([[1 / z, 0, -Xc[0] / z ** 2], [0, 1 / z, -Xc[1] / z ** 2]])
            J.append(Jd @ Jp @ p.R)
            r.append(pred - obs)
        if not J:
            break
        J, r = np.vstack(J), np.concatenate(r)
        step = np.linalg.lstsq(J, -r, rcond=None)[0]
        X = X + step
        if np.linalg.norm(step) < 1e-9 * (1 + np.linalg.norm(X)):
            break
    res = [cam.project(p.R, p.t, X[None])[0][0] - obs for p, obs in zip(poses, uv)]
    return X, float(np.sqrt(np.mean(np.sum(np.square(res), axis=1))))


def triangulate_robust(cam: Camera, poses: list[Pose], uv: np.ndarray, threshold_px: float = 2.0,
                       min_views: int = 2) -> tuple[np.ndarray | None, np.ndarray, float]:
    """Triangulation that survives outlying observations: the best two-view hypothesis by inlier count, then a
    refit on the inliers. Returns the point (or None), the inlier mask and the inliers' RMS error."""
    n = len(poses)
    if n < min_views:
        return None, np.zeros(n, bool), np.inf
    best = (None, np.zeros(n, bool), np.inf)
    # Two coincident or nearly parallel rays cannot establish reliable depth,
    # whatever their reprojection residual. Select a baseline in bearing space.
    rr = np.stack([p.R for p in poses])
    tt = np.stack([p.t for p in poses])
    rays = np.einsum("nji,nj->ni", rr, np.column_stack((cam.undistort(uv), np.ones(n))))
    rays /= np.linalg.norm(rays, axis=1, keepdims=True)
    centers = np.stack([p.centre for p in poses])
    angles_ok = np.abs(rays @ rays.T) < np.cos(np.radians(2.0))
    pairs = [(i, j) for i in range(n) for j in range(i + 1, n)
             if angles_ok[i, j] and not np.array_equal(centers[i], centers[j])]
    if len(pairs) > 60:
        rng = np.random.default_rng(0)
        pairs = [pairs[k] for k in rng.choice(len(pairs), 60, replace=False)]
    for i, j in pairs:
        X, _ = triangulate(cam, [poses[i], poses[j]], uv[[i, j]], refine=3)
        if not np.isfinite(X).all():
            continue
        xc = rr @ X + tt
        depth = xc[:, 2]
        err = np.linalg.norm(cam.distort(xc[:, :2] / np.maximum(depth[:, None], 1e-12)) - uv, axis=1)
        inl = (err < threshold_px) & (depth > 0)
        count = inl.sum()
        if count < min_views or count < best[1].sum() or not angles_ok[inl][:, inl].any():
            continue
        mean = float(err[inl].mean())
        if count > best[1].sum() or mean < best[2]:
            best = (X, inl, mean)
    X, inl, _ = best
    if X is None or inl.sum() < min_views:
        return None, inl, np.inf
    X, rms = triangulate(cam, [p for p, k in zip(poses, inl) if k], uv[inl])
    if not np.isfinite(rms) or np.any((rr[inl] @ X + tt[inl])[:, 2] <= 0):
        return None, inl, np.inf
    return X, inl, rms


def umeyama(src: np.ndarray, dst: np.ndarray, scale: bool = True, weights: np.ndarray | None = None):
    """The similarity (s, R, t) minimising Σ w |s R src + t - dst|² (Umeyama 1991)."""
    src, dst = np.asarray(src, dtype=np.float64), np.asarray(dst, dtype=np.float64)
    w = np.ones(len(src)) if weights is None else np.asarray(weights, dtype=np.float64)
    w = w / w.sum()
    ms, md = w @ src, w @ dst
    a, b = src - ms, dst - md
    cov = (b * w[:, None]).T @ a
    U, S, Vt = np.linalg.svd(cov)
    D = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        D[2, 2] = -1
    R = U @ D @ Vt
    var = (w * (a * a).sum(axis=1)).sum()
    s = float(np.trace(np.diag(S) @ D) / var) if scale else 1.0
    t = md - s * R @ ms
    return s, R, t


def line_intersection_centre(q: np.ndarray) -> np.ndarray:
    """The centre of a projected square: the intersection of its diagonals (corners in order 0-1-2-3).
    Unlike the corners' mean it is exact under perspective, and blur that pulls each corner along its diagonal
    does not move it."""
    p0, p1, p2, p3 = (np.append(c, 1.0) for c in q)
    x = np.cross(np.cross(p0, p2), np.cross(p1, p3))
    return x[:2] / x[2]
