"""Metric scale and the world frame from the scale card, verified on the separate check strip.

Structure from motion is defined only up to a similarity. The card's corners, triangulated from every frame
that sees them, are matched to the printed board (Umeyama), which gives millimetres and a world frame: the
board's own (x right, y down the page, z into the card), in millimetres. The check strip then measures a second
known length, the distance between its two markers, somewhere else in the scene: the twin's scale is accepted
only if that length comes out right ("calibrate with one known length and verify with another").

The uncertainty is a bootstrap over frames: the scale is re-estimated from resampled sets of frames, and its
spread is reported as millimetres per 100 mm.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import kit
from .camera import Camera, Pose, triangulate_robust, umeyama


@dataclass
class Scale:
    s: float                 # model units → millimetres
    R: np.ndarray            # model → card frame
    t: np.ndarray
    corners: int             # card corners triangulated
    fit_rms_mm: float        # residual of the corners after the similarity
    spread_per_100mm: float  # bootstrap standard deviation of the scale, as mm per 100 mm
    check: dict              # the check strip's measured length and error

    def to_dict(self) -> dict:
        return {"mm_per_unit": self.s, "R": self.R.tolist(), "t": self.t.tolist(), "card_corners": self.corners,
                "card_fit_rms_mm": round(self.fit_rms_mm, 4), "scale_sd_mm_per_100mm": (round(self.spread_per_100mm, 4)
                    if np.isfinite(self.spread_per_100mm) else None),
                "check": self.check}


def _triangulate_ids(cam: Camera, poses: dict[str, Pose], obs: dict[int, list[tuple[str, np.ndarray]]],
                     frames: set[str] | None = None, min_views: int = 3, max_rms: float = 1.0) -> dict[int, np.ndarray]:
    out = {}
    for i, views in obs.items():
        views = [(n, uv) for n, uv in views if n in poses and (frames is None or n in frames)]
        if len(views) < min_views:
            continue
        X, inl, rms = triangulate_robust(cam, [poses[n] for n, _ in views], np.array([uv for _, uv in views]),
                                         threshold_px=2.0, min_views=min_views)
        if X is not None and rms <= max_rms:
            out[i] = X
    return out


def card_observations(dets: dict[str, kit.Detection]) -> dict[int, list[tuple[str, np.ndarray]]]:
    obs: dict[int, list] = {}
    for name, d in dets.items():
        for i, uv in zip(d.charuco_ids, d.charuco_px):
            obs.setdefault(int(i), []).append((name, uv))
    return obs


def check_observations(dets: dict[str, kit.Detection]) -> dict[int, list[tuple[str, np.ndarray]]]:
    obs: dict[int, list] = {}
    for name, d in dets.items():
        for i, uv in d.check_px.items():
            obs.setdefault(int(i), []).append((name, uv))
    return obs


def solve(cam: Camera, poses: dict[str, Pose], dets: dict[str, kit.Detection], card: kit.ScaleCard,
          bar: kit.CheckBar, bootstrap: int = 30, seed: int = 0) -> Scale | None:
    board = card.corners_mm()
    cobs = card_observations(dets)
    pts = _triangulate_ids(cam, poses, cobs)
    if len(pts) < 6:
        return None
    ids = sorted(pts)
    src = np.array([pts[i] for i in ids])
    s, R, t = umeyama(src, board[ids])
    resid = np.linalg.norm(s * src @ R.T + t - board[ids], axis=1)
    keep = resid < max(0.5, 4 * np.median(resid))
    if keep.sum() >= 6 and not keep.all():
        ids = [i for i, k in zip(ids, keep) if k]
        src = src[keep]
        s, R, t = umeyama(src, board[ids])
        resid = np.linalg.norm(s * src @ R.T + t - board[ids], axis=1)

    # bootstrap over frames for the scale's spread
    frames = sorted({n for v in cobs.values() for n, _ in v if n in poses})
    rng = np.random.default_rng(seed)
    scales = []
    for _ in range(bootstrap if len(frames) >= 4 else 0):
        pick = set(rng.choice(frames, size=len(frames), replace=True).tolist())
        p = _triangulate_ids(cam, poses, cobs, frames=pick)
        common = sorted(set(p) & set(ids))
        if len(common) >= 6:
            scales.append(umeyama(np.array([p[i] for i in common]), board[common])[0])
    spread = float(np.std(scales) / s * 100.0) if len(scales) >= 5 else float("nan")

    # the check strip, in the card's frame
    metric = {n: p.transformed(s, R, t) for n, p in poses.items()}
    centres = _triangulate_ids(cam, metric, check_observations(dets), min_views=2, max_rms=1.5)
    a, b = bar.ids
    if a in centres and b in centres:
        length = float(np.linalg.norm(centres[a] - centres[b]))
        nviews = {i: sum(1 for n, _ in check_observations(dets).get(i, []) if n in poses) for i in (a, b)}
        check = {"expected_mm": bar.centre_distance_mm, "measured_mm": round(length, 4),
                 "error_mm": round(length - bar.centre_distance_mm, 4),
                 "error_percent": round(100 * (length / bar.centre_distance_mm - 1), 4), "views": nviews}
    else:
        check = {"expected_mm": bar.centre_distance_mm, "measured_mm": None, "error_mm": None,
                 "reason": "check strip not seen in enough frames"}
    return Scale(float(s), R, t, len(ids), float(np.sqrt(np.mean(resid ** 2))), spread, check)
