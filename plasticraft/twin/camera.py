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


def rotated(X: np.ndarray, R: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The three coordinates of ``X @ R.T`` for points of shape (..., 3), each an array of its own.

    A matrix product goes to BLAS, which starts threads of its own for anything but a small product. The
    pipeline handles frames on its own threads, and the two sets then compete for the same cores: sampling the
    frames for the texture took as long on four threads as on one. Written out, the arithmetic stays in the
    thread that asked for it."""
    X, R = np.asarray(X, dtype=np.float64), np.asarray(R, dtype=np.float64)
    x, y, z = X[..., 0], X[..., 1], X[..., 2]
    return tuple(x * R[k, 0] + y * R[k, 1] + z * R[k, 2] for k in range(3))


def rotate(X: np.ndarray, R: np.ndarray) -> np.ndarray:
    """``X @ R.T`` for points of shape (..., 3) (see ``rotated``)."""
    return np.stack(rotated(X, R), axis=-1)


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
        r2 = xn[..., :1] * xn[..., :1] + xn[..., 1:] * xn[..., 1:]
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
        return self.image(rotate(X, R) + np.asarray(t))

    def image(self, Xc: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Points in the camera's own frame (N × 3) to pixels (N × 2) and depths (N)."""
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


def _solve(cam: Camera, R: np.ndarray, t: np.ndarray, uv: np.ndarray, refine: int) -> np.ndarray:
    """Points from batches of views at once: ``R`` is H × n × 3 × 3, ``t`` H × n × 3 and ``uv`` H × n × 2, one
    point per row of H. Linear (DLT on undistorted rays), then ``refine`` Gauss–Newton steps on the
    reprojection error; views the point falls behind are left out of a step. Rows with no finite linear
    solution are NaN."""
    xn = cam.undistort(uv)
    P = np.concatenate([R, t[..., None]], axis=-1)                         # H × n × 3 × 4
    A = np.stack([xn[..., 0, None] * P[..., 2, :] - P[..., 0, :],
                  xn[..., 1, None] * P[..., 2, :] - P[..., 1, :]], axis=2).reshape(len(R), -1, 4)
    v = np.linalg.svd(A)[2][:, -1]
    ok = np.abs(v[:, 3]) >= 1e-13
    X = np.full((len(R), 3), np.nan)
    X[ok] = v[ok, :3] / v[ok, 3:]
    active = ok.copy()
    eye, centre = np.eye(2), np.array([cam.cx, cam.cy])
    for _ in range(refine):
        h = np.flatnonzero(active)
        if not len(h):
            break
        Xc = np.einsum("hnij,hj->hni", R[h], X[h]) + t[h]
        z = Xc[..., 2]
        front = z > 0
        zs = np.where(front, z, 1.0)
        x = Xc[..., :2] / zs[..., None]
        d = 1 + cam.k1 * (x * x).sum(-1)
        # d(pixel)/d(xn) for the radial model, then d(xn)/d(Xc)
        Jd = cam.f * (d[..., None, None] * eye + 2 * cam.k1 * x[..., :, None] * x[..., None, :])
        Jp = np.zeros(z.shape + (2, 3))
        Jp[..., 0, 0] = Jp[..., 1, 1] = 1 / zs
        Jp[..., :, 2] = -x / zs[..., None]
        J = np.where(front[..., None, None], Jd @ Jp @ R[h], 0.0).reshape(len(h), -1, 3)
        r = np.where(front[..., None], cam.f * x * d[..., None] + centre - uv[h], 0.0).reshape(len(h), -1)
        # least squares by SVD, with the cut-off np.linalg.lstsq uses (which takes one system at a time)
        U, sv, Vt = np.linalg.svd(J, full_matrices=False)
        inv = np.where(sv > np.finfo(float).eps * J.shape[1] * sv[:, :1], 1 / np.where(sv > 0, sv, 1.0), 0.0)
        step = -np.einsum("hji,hj->hi", Vt, inv * np.einsum("hji,hj->hi", U, r))
        X[h] += step
        active[h] = front.any(axis=1) & ~(np.linalg.norm(step, axis=1) < 1e-9 * (1 + np.linalg.norm(X[h], axis=1)))
    return X


def triangulate(cam: Camera, poses: list[Pose], uv: np.ndarray, refine: int = 10) -> tuple[np.ndarray, float]:
    """One point from two or more views: linear (DLT on undistorted rays), then Gauss–Newton on the reprojection
    error. Returns the point and its RMS reprojection error in pixels."""
    uv = np.asarray(uv, dtype=np.float64)
    R, t = np.stack([p.R for p in poses]), np.stack([p.t for p in poses])
    X = _solve(cam, R[None], t[None], uv[None], refine)[0]
    if not np.isfinite(X).all():
        return np.full(3, np.nan), np.inf
    Xc = R @ X + t
    with np.errstate(divide="ignore", invalid="ignore"):
        res = cam.distort(Xc[:, :2] / Xc[:, 2:]) - uv
    return X, float(np.sqrt(np.mean(np.sum(np.square(res), axis=1))))


def triangulate_robust(cam: Camera, poses: list[Pose], uv: np.ndarray, threshold_px: float = 2.0,
                       min_views: int = 2) -> tuple[np.ndarray | None, np.ndarray, float]:
    """Triangulation that survives outlying observations: the best two-view hypothesis by inlier count, then a
    refit on the inliers. Returns the point (or None), the inlier mask and the inliers' RMS error."""
    n = len(poses)
    if n < min_views:
        return None, np.zeros(n, bool), np.inf
    uv = np.asarray(uv, dtype=np.float64)
    none = (None, np.zeros(n, bool), np.inf)
    # Two coincident or nearly parallel rays cannot establish reliable depth,
    # whatever their reprojection residual. Select a baseline in bearing space.
    rr = np.stack([p.R for p in poses])
    tt = np.stack([p.t for p in poses])
    rays = np.einsum("nji,nj->ni", rr, np.column_stack((cam.undistort(uv), np.ones(n))))
    rays /= np.linalg.norm(rays, axis=1, keepdims=True)
    centers = np.stack([p.centre for p in poses])
    angles_ok = np.abs(rays @ rays.T) < np.cos(np.radians(2.0))
    i, j = np.triu_indices(n, 1)
    keep = angles_ok[i, j] & ~(centers[i] == centers[j]).all(axis=1)
    i, j = i[keep], j[keep]
    if len(i) > 60:
        pick = np.random.default_rng(0).choice(len(i), 60, replace=False)
        i, j = i[pick], j[pick]
    if not len(i):
        return none
    # every two-view hypothesis at once, then each one's support among all the views
    pair = np.stack([i, j], axis=1)
    X = _solve(cam, rr[pair], tt[pair], uv[pair], 3)
    finite = np.isfinite(X).all(axis=1)
    xc = np.einsum("nij,hj->hni", rr, np.where(finite[:, None], X, 0.0)) + tt
    depth = xc[..., 2]
    err = np.linalg.norm(cam.distort(xc[..., :2] / np.maximum(depth[..., None], 1e-12)) - uv, axis=2)
    inl = (err < threshold_px) & (depth > 0)
    count = inl.sum(axis=1)
    spread = ((inl @ angles_ok.astype(np.int64)) * inl).sum(axis=1) > 0      # two inliers with a baseline
    mean = (err * inl).sum(axis=1) / np.maximum(count, 1)
    best, best_count, best_mean = -1, 0, np.inf
    for h in np.flatnonzero(finite & (count >= min_views) & spread):
        if count[h] > best_count or (count[h] == best_count and mean[h] < best_mean):
            best, best_count, best_mean = h, count[h], mean[h]
    if best < 0:
        return none
    inl = inl[best]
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
