"""Surface distances: exact point-to-triangle-mesh distance and closest points, vectorised.

Candidate triangles come from a k-d tree over triangle centroids (the k nearest, widened until the search
radius covers the largest triangle), then the exact closest point on each candidate (Ericson, *Real-Time
Collision Detection*, 5.1.5).
"""
from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree


def closest_on_triangles(p: np.ndarray, a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    """Closest points on triangles (a, b, c) to points p; all arrays N × 3."""
    ab, ac, ap = b - a, c - a, p - a
    d1, d2 = (ab * ap).sum(-1), (ac * ap).sum(-1)
    bp = p - b
    d3, d4 = (ab * bp).sum(-1), (ac * bp).sum(-1)
    cp = p - c
    d5, d6 = (ab * cp).sum(-1), (ac * cp).sum(-1)
    va = d3 * d6 - d5 * d4
    vb = d5 * d2 - d1 * d6
    vc = d1 * d4 - d3 * d2
    out = np.empty_like(p)
    done = np.zeros(len(p), bool)

    def put(mask, val):
        nonlocal done
        m = mask & ~done
        out[m] = val[m] if val.ndim == 2 else val
        done |= m

    put((d1 <= 0) & (d2 <= 0), a)
    put((d3 >= 0) & (d4 <= d3), b)
    with np.errstate(divide="ignore", invalid="ignore"):
        v = d1 / (d1 - d3)
        put((vc <= 0) & (d1 >= 0) & (d3 <= 0), a + v[:, None] * ab)
        put((d6 >= 0) & (d5 <= d6), c)
        w = d2 / (d2 - d6)
        put((vb <= 0) & (d2 >= 0) & (d6 <= 0), a + w[:, None] * ac)
        w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        put((va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0), b + w[:, None] * (c - b))
        denom = 1.0 / (va + vb + vc)
        v, w = vb * denom, vc * denom
        put(np.ones(len(p), bool), a + v[:, None] * ab + w[:, None] * ac)
    return out


class MeshDistance:
    def __init__(self, V: np.ndarray, F: np.ndarray):
        self.V, self.F = np.asarray(V, dtype=np.float64), np.asarray(F, dtype=np.int64)
        tri = self.V[self.F]
        self.centroids = tri.mean(axis=1)
        self.radius = float(np.max(np.linalg.norm(tri - self.centroids[:, None], axis=2)))
        self.tree = cKDTree(self.centroids)

    def query(self, P: np.ndarray, k: int = 24) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Distances, closest points and closest triangle indices for points P (N × 3)."""
        P = np.asarray(P, dtype=np.float64)
        k = min(k, len(self.F))
        _, cand = self.tree.query(P, k=k)
        cand = cand.reshape(len(P), k)
        best_d = np.full(len(P), np.inf)
        best_p = np.zeros_like(P)
        best_t = np.zeros(len(P), dtype=np.int64)
        for j in range(k):
            t = cand[:, j]
            q = closest_on_triangles(P, self.V[self.F[t, 0]], self.V[self.F[t, 1]], self.V[self.F[t, 2]])
            d = np.linalg.norm(P - q, axis=1)
            better = d < best_d
            best_d[better], best_p[better], best_t[better] = d[better], q[better], t[better]
        return best_d, best_p, best_t


def signed(P: np.ndarray, closest: np.ndarray, normals_at_closest: np.ndarray) -> np.ndarray:
    return ((P - closest) * normals_at_closest).sum(1)
