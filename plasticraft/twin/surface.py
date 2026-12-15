"""Bounded repair of local winding conflicts on inferred skin only.

This consistency check cannot establish that the full surface is intersection-free.
All lengths are in the reconstruction's millimetre frame.
"""
from __future__ import annotations

from dataclasses import replace

import numpy as np
from scipy.spatial import cKDTree

from . import topo
from .refine import Refined

MAX_MOVE_MM = 0.4
MAX_STEPS = 16


def intersecting_pairs(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """Non-adjacent triangle contacts, including coplanar overlap, in mm.

    Bounding spheres and boxes only prune candidates. The separating-axis
    test includes both face normals, nine edge crosses, and in-plane normals
    for coplanar pairs. Triangles sharing any vertex are excluded.
    """
    tri = positions[triangles]
    if len(tri) < 2:
        return np.empty((0, 2), dtype=int)
    eps = 1e-9
    centres = tri.mean(1)
    radii = np.linalg.norm(tri - centres[:, None], axis=2).max(1)
    low, high = tri.min(1), tri.max(1)
    tree = cKDTree(centres)
    found = []
    for start in range(0, len(tri), 512):
        ids = np.arange(start, min(start + 512, len(tri)))
        neighbours = tree.query_ball_point(centres[ids], radii[ids] + radii.max() + eps, return_sorted=False)
        i = np.repeat(ids, [len(row) for row in neighbours])
        j = np.concatenate(neighbours).astype(int, copy=False)
        keep = (i < j) & (np.maximum(low[i], low[j]) <= np.minimum(high[i], high[j]) + eps).all(1)
        i, j = i[keep], j[keep]
        separate = ~(triangles[i, :, None] == triangles[j, None, :]).any(axis=(1, 2))
        i, j = i[separate], j[separate]
        if not len(i):
            continue
        a, b = tri[i], tri[j]
        ea, eb = np.roll(a, -1, axis=1) - a, np.roll(b, -1, axis=1) - b
        na, nb = np.cross(ea[:, 0], ea[:, 1]), np.cross(eb[:, 0], eb[:, 1])
        axes = np.concatenate((na[:, None], nb[:, None],
                               np.cross(ea[:, :, None], eb[:, None]).reshape(-1, 9, 3),
                               np.cross(na[:, None], ea), np.cross(nb[:, None], eb)), axis=1)
        pa = np.einsum("ijk,ilk->ijl", axes, a)
        pb = np.einsum("ijk,ilk->ijl", axes, b)
        overlap = np.maximum(pa.min(2), pb.min(2)) <= np.minimum(pa.max(2), pb.max(2)) + eps * np.linalg.norm(axes, axis=2)
        found.append(np.column_stack([i, j])[overlap.all(1)])
    return np.concatenate(found) if found else np.empty((0, 2), dtype=int)


def suspect_triangles(positions: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """Face normals opposing the local average of their unit vertex normals."""
    a, b, c = positions[triangles].transpose(1, 0, 2)
    face = np.cross(b - a, c - a)
    mean = topo.vertex_normals(positions, triangles)[triangles].mean(axis=1)
    return (face * mean).sum(axis=1) <= 0


def stabilise(refined: Refined) -> Refined:
    """Repair conflicts locally, retaining the earliest best iteration and any unresolved flags.

    Measured positions are immutable. Only after progress stalls may the repair
    reach a one- or two-ring neighbourhood. Each displacement is capped against
    the input position so repeated relaxation cannot cause unbounded drift.
    """
    mesh = refined.mesh
    start, triangles = mesh.positions, mesh.triangles
    points = start.copy()
    bad = suspect_triangles(points, triangles)
    best_points, best_bad = start.copy(), bad.copy()
    initial = previous = int(bad.sum())
    rings = best_iteration = 0
    if initial:
        graph = topo.laplacian(start, triangles, kind="uniform")
        degree = np.maximum(graph.diagonal(), 1)
        for iteration in range(1, MAX_STEPS + 1):
            count = int(bad.sum())
            if not count:
                break
            if iteration > 1 and count >= previous:
                rings = min(2, rings + 1)
            previous = count
            ids = np.unique(triangles[bad])
            for _ in range(rings):
                ids = np.unique(triangles[np.isin(triangles, ids).any(axis=1)])
            ids = ids[~refined.measured[ids]]
            if not len(ids):
                break
            delta = points[ids] - start[ids] - 0.45 * (graph @ points)[ids] / degree[ids, None]
            delta /= np.maximum(1., np.linalg.norm(delta, axis=1, keepdims=True) / MAX_MOVE_MM)
            points[ids] = start[ids] + delta
            bad = suspect_triangles(points, triangles)
            if bad.sum() < best_bad.sum():
                best_points, best_bad, best_iteration = points.copy(), bad.copy(), iteration

    motion = np.linalg.norm(best_points - start, axis=1)
    moved = motion > 1e-9
    contacts = intersecting_pairs(best_points, triangles)
    contact_faces = np.unique(contacts)
    unresolved = np.union1d(triangles[best_bad], triangles[contact_faces])
    measured, confidence = refined.measured.copy(), refined.confidence.copy()
    measured[unresolved] = False
    confidence[unresolved] = 0.
    confidence[moved] = 0.
    passes = [dict(item) for item in refined.passes]
    passes.append({"stage": "surface", "initial_suspect_triangles": initial,
                   "suspect_triangles": int(best_bad.sum()), "unresolved_triangle_ids": np.flatnonzero(best_bad).tolist(),
                   "contact_pairs": len(contacts), "contact_triangle_ids": contact_faces.tolist(),
                   "contact_vertices": int(len(np.unique(triangles[contact_faces]))),
                   "newly_excluded_vertices": int(refined.measured[unresolved].sum()),
                   "adjusted_inferred_vertices": int(moved.sum()), "iterations": best_iteration,
                   "max_move_mm": round(float(motion.max(initial=0.)), 6), "limit_mm": MAX_MOVE_MM})
    return replace(refined, mesh=mesh.with_positions(best_points), measured=measured,
                   confidence=confidence, passes=passes)
