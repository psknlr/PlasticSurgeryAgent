"""Optional support from bilateral silhouette edges at an underconstrained nose apex.

The most anterior vertex can lack its own stereo peak even when the whole face
has good coverage. Try a small *outward* correction of the inferred cap only
when separate profile views suggest the surface ends too early. An image edge
does not identify an anatomical point, or prove a depth. In particular a
strong background edge can be mistaken for the contour. This experiment
never promotes a point to measured. Run before the final surface checks.
"""
from __future__ import annotations

from dataclasses import replace
from typing import Callable

import numpy as np
from scipy.spatial import cKDTree

from . import raster, topo
from .camera import Camera, Pose
from .refine import Refined

MAX_MOVE_MM = 1.0
MIN_SEPARATION_DEG = 8.0


def _edge(image: np.ndarray, centre: np.ndarray, direction: np.ndarray, mm_px: float) -> float | None:
    """Parallel strips normal to the predicted silhouette. Return a signed offset in the image plane (mm).

    Require a coherent colour step, rejecting clipped strips, rival edges,
    changing polarity, low contrast and discontinuities along the contour.
    """
    n = int(np.ceil(2.5 / mm_px))
    x = np.arange(-n, n + 1)
    across = np.array([direction[1], -direction[0]])
    grid = centre + x[None, :, None] * direction + x[:, None, None] * across
    colour = raster.sample(image, grid)
    if not np.isfinite(colour).all():
        return None
    delta = colour[:, 2:] - colour[:, :-2]
    strength = np.linalg.norm(delta, axis=-1)
    i = strength.argmax(axis=1)
    j = np.arange(len(x))
    peak = strength[j, i]
    second = np.where(np.abs(i[:, None] - np.arange(strength.shape[1])) > 2, strength, 0).max(axis=1)
    good = ((abs(i - (n - 1)) < n - 2) & (peak >= np.maximum(16., 3 * np.median(strength, axis=1)))
            & (second < peak * 0.8))
    if not good.any():
        return None
    gradients = delta[j, i]
    main = np.median(gradients[good], 0)
    good &= (gradients @ main) > 0.7 * peak * np.linalg.norm(main)
    central = np.abs(x * mm_px) <= 1.5
    keep = good & central
    if good.mean() < 0.5 or keep.sum() < 0.5 * central.sum():
        return None
    # Centroid over the peak and its two neighbours, in pixel-centre coordinates.
    ids = np.clip(i[:, None] + np.arange(-1, 2), 0, strength.shape[1] - 1)
    weights = strength[j[:, None], ids]
    offsets = (x[ids + 1] * weights).sum(1) / np.maximum(0.1, weights.sum(1)) * mm_px
    if np.percentile(np.abs(np.diff(offsets[good])), 75) > 0.4:
        return None
    return float(np.median(offsets[keep]))


def refine_apex(refined: Refined, camera: Camera, poses: dict[str, Pose], similarity: tuple,
                image: Callable[[str], np.ndarray]) -> Refined:
    """Inspect registered *fitting* views only, supplied by the caller. Images are decoded BGR.

    Angles use camera centres relative to the current apex, not camera axes
    or the centre of the entire head. Thresholds are engineering choices for
    the metric reconstruction, not validated limits for a human nose.
    """
    mesh = refined.mesh
    points, triangles = mesh.positions, mesh.triangles
    info = dict(stage="apex_consensus", applied=False, profiles=0, left=0, right=0,
                adjusted_inferred_vertices=0, max_move_mm=0.0, limit_mm=MAX_MOVE_MM)

    def skip(reason):
        return replace(refined, passes=[*refined.passes, dict(info, reason=reason)])

    nose = np.flatnonzero(mesh.region == topo.REGIONS.index("nose"))
    if not len(nose) or not refined.measured.any():
        return skip("missing_region_or_measured_anchors")
    rotation = similarity[1]
    forward = rotation[:, 2]
    projection = points[nose] @ forward
    apex = points[nose[projection.argmax()]]
    if refined.measured[nose[projection.argmax()]]:
        return skip("apex_already_measured")

    # Each side must independently support an expansion. An orbit about one
    # stationary camera centre contributes only one witness.
    tracks = {"left": [], "right": []}
    for name, pose in sorted(poses.items()):
        ray = pose.centre - apex
        distance = np.linalg.norm(ray)
        if not np.isfinite(distance) or distance < 1e-6:
            continue
        ray = ray / distance
        x, y, z = ray @ rotation
        yaw = np.degrees(np.arctan2(x, z))
        if not 75 <= abs(yaw) <= 95 or abs(y) > np.sin(np.radians(35)):
            continue
        side = "left" if x > 0 else "right"
        if any(ray @ prev[0] > np.cos(np.radians(MIN_SEPARATION_DEG)) for prev in tracks[side]):
            continue
        axis, depth = camera.project(pose.R, pose.t, np.stack((apex, apex + forward)))
        mm_px = depth[0] / camera.f
        if not 0.02 <= mm_px <= 0.4 or not np.isfinite(axis).all():
            continue
        direction = axis[1] - axis[0]
        norm = np.linalg.norm(direction)
        if norm < 1e-6:
            continue
        direction /= norm
        uv, depths = camera.project(pose.R, pose.t, points)
        if not np.isfinite(uv).all() or (depths <= 0).any():
            continue
        contour = nose[np.argmax(uv[nose] @ direction)]
        centre = uv[contour]
        across = np.array([direction[1], -direction[0]])
        strip = np.abs((uv - centre) @ across) <= 2.5 / mm_px
        if (uv[strip] - centre).dot(direction).max() > 0.5:
            continue  # another part of the face projects beyond this contour
        offset = _edge(image(name), centre, direction, mm_px)
        if offset is not None:
            tracks[side].append((ray, pose, centre, direction, mm_px, offset))

    for key, group in tracks.items():
        info[key] = len(group)
    info["profiles"] = info["left"] + info["right"]
    if min(info["left"], info["right"]) < 2:
        return skip("insufficient_bilateral_profiles")
    medians = {}
    for key, group in tracks.items():
        offsets = np.array([item[-1] for item in group])
        medians[key] = float(np.median(offsets))
        info[f"{key}_offset_mm"] = round(medians[key], 4)
        if np.sum((offsets >= 0.25) & (offsets <= 1.5)) < max(2, np.ceil(2 * len(group) / 3)):
            return skip("insufficient_outward_support")
    if abs(medians["left"] - medians["right"]) > 0.6:
        return skip("profile_disagreement")

    # Make a broad, capped correction with compact support. Measured vertices
    # stay fixed. Taper off near any measured anchor and the sides of the nose.
    step = min(MAX_MOVE_MM, float(np.median([t[-1] for group in tracks.values() for t in group])))
    centre = points[nose[projection > projection.max() - 0.2]].mean(axis=0)
    radius = np.linalg.norm(points - centre, axis=1)
    facing = topo.vertex_normals(points, triangles) @ forward
    anchors = cKDTree(points[refined.measured]).query(points)[0]
    weight = (np.exp(-0.5 * (radius / 3) ** 2) * np.clip(anchors / 3, 0, 1)
              * np.clip((facing - 0.65) / 0.25, 0, 1) * np.clip((8 - radius) / 2, 0, 1))
    weight[refined.measured | (mesh.region != topo.REGIONS.index("nose"))] = 0
    moved = weight > 0
    if not moved.any():
        return skip("no_inferred_cap")
    proposal = points + (step * weight[:, None]) * forward
    # Reject the entire proposal if it would reverse or collapse a triangle.
    local = triangles[moved[triangles].any(axis=1)]

    def normals(v):
        a, b, c = v[local].transpose(1, 0, 2)
        return np.cross(b - a, c - a)

    before = normals(points)
    if ((normals(proposal) * before).sum(1) <= 0.25 * (before * before).sum(1)).any():
        return skip("fold_risk")

    # This is an in-sample consistency check, not an independent validation.
    for key, group in tracks.items():
        residuals = []
        for _, pose, origin, direction, mm_px, offset in group:
            uv, _ = camera.project(pose.R, pose.t, proposal[nose])
            advance = ((uv - origin) @ direction).max() * mm_px
            residuals.append(abs(offset - advance))
        error = float(np.median(residuals))
        info[f"{key}_residual_mm"] = round(error, 4)
        if error >= np.median([abs(t[-1]) for t in group]):
            return skip("silhouette_not_improved")

    confidence, ncc, views = refined.confidence.copy(), refined.ncc.copy(), refined.views.copy()
    confidence[moved] = ncc[moved] = views[moved] = 0
    info.update(applied=True, reason="bilateral_profile_support", adjusted_inferred_vertices=int(moved.sum()),
                max_move_mm=round(float(step * weight.max()), 6))
    return replace(refined, mesh=mesh.with_positions(proposal), confidence=confidence, ncc=ncc, views=views,
                   passes=[*refined.passes, info])
