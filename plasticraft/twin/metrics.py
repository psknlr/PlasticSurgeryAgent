"""Surface distances: exact point-to-triangle-mesh distance and closest points, vectorised.

A nearest-centroid seed supplies an upper bound. Radius-binned trees over all triangle centroids
then find every triangle that can beat the seed. The final comparison uses exact closest points (Ericson, *Real-Time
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
    # A repeated vertex can put a zero denominator on an edge even when the other
    # two edges span a valid segment. Minimise over the closed segments in this case.
    bad = ~np.isfinite(out).all(1)
    if bad.any():
        best = np.full(bad.sum(), np.inf)
        result = a[bad].copy()
        for x, y in ((a, b), (a, c), (b, c)):
            x, y = x[bad], y[bad]
            v = y - x
            vv = (v * v).sum(1)
            t = np.divide(((p[bad] - x) * v).sum(1), vv, out=np.zeros_like(vv), where=vv > 0)
            q = x + t.clip(0, 1)[:, None] * v
            d = ((q - p[bad]) ** 2).sum(1)
            result[d < best] = q[d < best]
            best = np.minimum(d, best)
        out[bad] = result
    return out


class MeshDistance:
    def __init__(self, V: np.ndarray, F: np.ndarray):
        self.V, self.F = np.asarray(V, dtype=np.float64), np.asarray(F, dtype=np.int64)
        tri = self.V[self.F]
        self.centroids = tri.mean(axis=1)
        radii = np.linalg.norm(tri - self.centroids[:, None], axis=2).max(axis=1)
        self.tree = cKDTree(self.centroids)
        self.lo, self.hi = tri.min(1), tri.max(1)
        self.groups = []
        # Group by radius so a few long, thin triangles cannot dictate the cost of every query.
        bins = np.frexp(radii)[1]
        for b in np.unique(bins):
            ids = np.flatnonzero(bins == b)
            self.groups.append((ids, cKDTree(self.centroids[ids]), radii[ids].max()))

    def _closest(self, points, ids):
        a, b, c = self.F[ids].T
        return closest_on_triangles(points, self.V[a], self.V[b], self.V[c])

    def query(self, P: np.ndarray, k: int = 24) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Exact distances, closest points and triangle indices. k is a batching hint only."""
        P = np.asarray(P, dtype=np.float64)
        _, best_t = self.tree.query(P)
        best_p = self._closest(P, best_t)
        best_d = np.linalg.norm(P - best_p, axis=1)
        for ids, tree, radius in self.groups:
            # For a closer point q in a triangle with centroid c, |p-c| <= |p-q| + radius.
            # Bound the batch even for pathological meshes with many overlapping faces.
            step = max(1, min(8192, 2000000 // max(len(ids), k, 1)))
            for i in range(0, len(P), step):
                points = P[i:i + step]
                reach = best_d[i:i + step] + radius
                hits = tree.query_ball_point(points, np.nextafter(reach, np.inf), return_sorted=False)
                counts = np.fromiter(map(len, hits), dtype=np.int64, count=len(points))
                if not counts.any():
                    continue
                r = np.repeat(np.arange(i, i + len(points)), counts)
                t = ids[np.concatenate(hits).astype(np.intp)]
                # Reject using each triangle's bounding box before the more costly projection.
                delta = np.maximum(0, np.maximum(self.lo[t] - P[r], P[r] - self.hi[t]))
                possible = (t != best_t[r]) & ((delta * delta).sum(1) < best_d[r] ** 2)
                r, t = r[possible], t[possible]
                if not len(r):
                    continue
                q = self._closest(P[r], t)
                d = np.linalg.norm(P[r] - q, axis=1)
                before = best_d[r]
                np.minimum.at(best_d, r, d)
                win = (d < before) & (d == best_d[r])
                best_p[r[win]], best_t[r[win]] = q[win], t[win]
        return best_d, best_p, best_t


def signed(P: np.ndarray, closest: np.ndarray, normals_at_closest: np.ndarray) -> np.ndarray:
    return ((P - closest) * normals_at_closest).sum(1)
