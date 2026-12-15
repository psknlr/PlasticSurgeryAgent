"""Check the camera orbit that survived reconstruction, in the fitted face frame.

This is a sampling check, not a visibility or precision estimate. It uses only
the solved centres of the usable training frames. In particular the reported
phone orientation, filenames, validation cameras and texture never fill gaps.
Thresholds are engineering tolerances for the three-ring protocol.
"""
from __future__ import annotations

from collections.abc import Iterable
import math

import numpy as np

from .camera import Pose
from .manifest import LIMITS, PROTOCOL

MIN_VIEWS = LIMITS["min_capture_frames"]
MIN_SEPARATION = 6.0  # degrees on the unit sphere, independent of camera distance
MIN_RING = 5
MAX_GAP = 36.0
RINGS = {item["name"]: item["pitch_deg"] for item in PROTOCOL["rings"]}
PLAN = [(float(yaw), r["pitch_deg"]) for r in PROTOCOL["rings"]
        for yaw in np.linspace(*r["yaw_deg"], r["shots"])]


def _ring(pitch):
    return "low" if pitch < -10 else "high" if pitch > 12 else "level"


def _rays(angles):
    yaw, pitch = np.radians(np.asarray(angles).reshape(-1, 2)).T
    return np.column_stack((np.sin(yaw) * np.cos(pitch), np.sin(pitch), np.cos(yaw) * np.cos(pitch)))


def _separation(a, b):
    return np.degrees(np.arccos(np.clip(_rays(a) @ _rays(b).T, -1, 1)))


def _distinct(angles):
    """Keep well separated directions, preferring those closest to plan.

    Greedy packing gives a conservative lower bound. Sorting by solved angles
    on ties makes the result independent of the order of the input files.
    """
    if not angles:
        return []
    nearest = _separation(angles, PLAN).min(axis=1)
    dist = _separation(angles, angles)
    keep = []
    for i in sorted(range(len(angles)), key=lambda k: (nearest[k], angles[k])):
        if all(dist[i, j] >= MIN_SEPARATION - 1e-8 for j in keep):
            keep.append(i)
    return sorted(angles[i] for i in keep)


def _check(views):
    """Deficiencies as (message, ring, preferred yaw), and per-ring evidence."""
    issues, rings = [], {}
    for ring in RINGS:
        row = [(y, p) for y, p in views if _ring(p) == ring]
        yaws = [y for y, _ in row]
        gaps = [(b - a, (a + b) / 2) for a, b in zip(yaws, yaws[1:])]
        gap, midpoint = max(gaps, default=(0., 0.))
        rings[ring] = {"count": len(row), "max_gap_deg": round(gap, 2) if gaps else None,
                       "views_deg": [[round(y, 2), round(p, 2)] for y, p in row]}
        if not any(abs(y) <= 15 for y in yaws):
            issues.append((f"{ring}: missing central view", ring, 0))
        for sign, side in ((-1, "right"), (1, "left")):
            if not any(20 <= sign * y < 60 for y in yaws):
                issues.append((f"{ring}: missing subject {side} oblique", ring, sign * 36))
            if ring == "level" and not any(sign * y >= 60 for y in yaws):
                issues.append((f"level: missing subject {side} profile", ring, sign * 78))
        if ring == "low":
            # A pair looking up from opposite sides, with a usable angular baseline.
            right = [a for a in row if -35 <= a[0] <= -1]
            left = [a for a in row if 1 <= a[0] <= 35]
            sep = _separation(right, left)
            lateral = np.subtract.outer([a[0] for a in right], [a[0] for a in left])
            if not ((sep >= 12) & (sep <= 45) & (np.abs(lateral) >= 12)).any():
                issues.append(("low: need views below the nose from both sides, 12–45° apart",
                               ring, -7 if not right else 7 if not left else 0))
        if gap > MAX_GAP:
            issues.append((f"{ring}: gap of {gap:.1f}° between cameras", ring, midpoint))
        if len(row) < MIN_RING:
            issues.append((f"{ring}: need at least {MIN_RING} distinct directions", ring, None))
    if len(views) < MIN_VIEWS:
        issues.append((f"need at least {MIN_VIEWS} distinct training directions", None, None))
    return issues, rings


def _retakes(views, issues):
    """Simulate adding one planned shot at a time so one shot can resolve several gaps."""
    suggestions = []
    available = PLAN.copy()
    while available and issues:
        reason, ring, target = issues[0]
        candidates = [a for a in available if ring is None or _ring(a[1]) == ring]
        if not candidates:
            break
        # Prefer the requested yaw, then positions farthest from already covered rays.
        novelty = _separation(candidates, views).min(axis=1, initial=180.)
        i = min(range(len(candidates)), key=lambda j:
                (novelty[j] < MIN_SEPARATION, abs(candidates[j][0] - target) if target is not None else 0, -novelty[j]))
        yaw, pitch = candidates[i]
        available.remove((yaw, pitch))
        suggestions.append({"ring": _ring(pitch), "yaw_deg": round(yaw, 2), "pitch_deg": pitch, "reason": reason})
        views = _distinct(views + [(yaw, pitch)])
        issues, _ = _check(views)
    return suggestions


def assess(poses: dict[str, Pose], similarity: tuple, names: Iterable[str]) -> dict:
    """Audit *names* (QC-passing training frames only) against the solved poses.

    Positive yaw is towards the subject's left. Positive pitch is above the
    face. Pose centres are transformed like the independent views in qa.py.
    """
    scale, rotation, origin = similarity
    rotation, origin = np.asarray(rotation), np.asarray(origin)
    if (not np.isfinite(scale) or scale <= 0 or origin.shape != (3,) or not np.isfinite(origin).all()
            or rotation.shape != (3, 3) or not np.isfinite(rotation).all()
            or not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-5) or np.linalg.det(rotation) <= 0):
        raise ValueError("a finite, right-handed fitted face frame is required")
    angles = []
    selected = set(names)
    for name in selected.intersection(poses):
        offset = poses[name].centre - origin
        if not np.isfinite(offset).all() or np.linalg.norm(offset) <= 1e-6:
            continue
        x, y, z = offset @ rotation
        yaw = round(math.degrees(math.atan2(x, z)), 8)
        pitch = round(math.degrees(math.atan2(y, math.hypot(x, z))), 8)
        if abs(yaw) <= 95 and -38 <= pitch <= 42:
            angles.append((yaw, pitch))
    views = _distinct(angles)
    issues, rings = _check(views)
    return {"ok": not issues, "reasons": [reason for reason, _, _ in issues],
            "retakes": _retakes(views, issues), "usable_views": len(angles), "distinct_views": len(views),
            "excluded_views": len(selected) - len(angles), "rings": rings,
            "limits": {"min_views": MIN_VIEWS, "min_ring": MIN_RING, "min_separation_deg": MIN_SEPARATION,
                       "max_gap_deg": MAX_GAP, "level_pitch_deg": [-10, 12]}}
