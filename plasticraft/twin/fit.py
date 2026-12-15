"""The template fitted to the face: a similarity, then a smooth non-rigid deformation.

Unknowns are the displacements D of the placed template's vertices. The energy has three terms:

* landmarks: vertex i (i < 468) near the triangulated landmark i. Only the inner face's landmarks count fully
  (eyes, nose, lips, chin, inner cheeks); the face's outline and the upper forehead are where the landmark model
  guesses from the silhouette (on the bench they are biased by 3–9 mm), so they get a small weight, and the
  outline none;
* sparse points: structure-from-motion points on the face, point-to-plane, with a robust weight that falls
  off past a few millimetres (re-matched to the surface each iteration, as in non-rigid ICP);
* smoothness: the squared Laplacian of D, so the template's detail is kept and the displacement varies slowly.

All three are quadratic, so each iteration is one sparse linear solve (3N unknowns, x, y and z coupled through the
point-to-plane rows). The fitted surface is accurate to about the landmarks' noise; precision comes next, from
the photometric refinement.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

from . import topo
from .camera import umeyama
from .face import Landmarks3D
from .metrics import MeshDistance

SIGMA_LANDMARK = 1.5   # mm: MediaPipe's semantic noise, after triangulation
SIGMA_POINT = 0.35     # mm: a well-triangulated SIFT point on skin
SMOOTH = 10.0          # weight of |L D|² (uniform Laplacian, millimetre units; chosen on bench seed 1)


def limit_deformation(V: np.ndarray, F: np.ndarray, proposal: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Limit local foldovers and collapse without damping a common translation.

    Each triangle must retain at least 5% of its signed projected area in
    the preceding tangent plane. Smooth *displacements* only at offending
    vertices, falling back to a shorter step if local relaxation stalls.
    This guards a single update, not global self-intersections.
    """
    def normals(x):
        a, b, c = x[F].transpose(1, 0, 2)
        return np.cross(b - a, c - a)

    if not np.isfinite(proposal).all():
        raise ValueError("non-finite face deformation")
    original = normals(V)
    minimum = 0.05 * np.sum(original * original, axis=1)
    if np.any(minimum <= 0):
        raise ValueError("degenerate triangle on the incoming face surface")
    step = proposal - V
    graph = None
    for attempt in range(72):
        candidate = V + step
        bad = np.sum(normals(candidate) * original, axis=1) < minimum
        if not bad.any():
            return candidate, np.linalg.norm(candidate - proposal, axis=1) > 1e-6
        if attempt >= 56:
            step *= 0.5
            continue
        faces = F[bad]
        if attempt >= 8:
            # A persistent inversion at the rim should not suppress motion of
            # the entire face. Shorten the local step and feather its boundary.
            if graph is None:
                graph = topo.laplacian(V, F, kind="uniform")
                degree = np.maximum(graph.diagonal(), 1)
            blend = np.zeros(len(V))
            blend[faces.ravel()] = 1.
            for _ in range(8):
                blend = np.maximum(blend, 0.85 * (blend - (graph @ blend) / degree))
            step *= 1 - 0.6 * blend[:, None]
            continue
        mean = step[faces].mean(axis=1)
        sums = np.zeros_like(step)
        for ids in faces.T:
            np.add.at(sums, ids, mean)
        count = np.bincount(faces.ravel(), minlength=len(V))
        mask = count > 0
        step[mask] = 0.25 * step[mask] + 0.75 * sums[mask] / count[mask, None]
    raise ValueError("could not obtain an orientation-preserving face update")


@dataclass
class Fit:
    mesh: topo.Mesh
    similarity: tuple
    landmark_rms_mm: float
    points_used: int
    point_rms_mm: float | None
    limited_vertices: int = 0

    def to_dict(self) -> dict:
        return {"vertices": self.mesh.n, "level": self.mesh.level, "inner_landmark_rms_mm": round(self.landmark_rms_mm, 3),
                "sparse_points": self.points_used, "limited_vertices": self.limited_vertices,
                "sparse_point_rms_mm": round(self.point_rms_mm, 3) if self.points_used and self.point_rms_mm is not None else None}


def _landmark_mask(l3: Landmarks3D) -> np.ndarray:
    return np.isfinite(l3.xyz).all(1) & np.isfinite(l3.rms_px) & (l3.views >= 2)


def _similarity(tpl: topo.Mesh, l3: Landmarks3D) -> tuple:
    ok = _landmark_mask(l3)
    ids = np.nonzero(ok)[0]
    w = (l3.views[ids] / (1.0 + (l3.rms_px[ids] / 3.0) ** 2))
    keep = np.ones(len(ids), bool)
    for _ in range(3):
        if keep.sum() < 3 or np.linalg.matrix_rank(l3.xyz[ids[keep]] - l3.xyz[ids[keep]].mean(0)) < 2:
            raise ValueError("not enough non-collinear triangulated face landmarks for a similarity fit")
        s, R, t = umeyama(tpl.positions[ids[keep]], l3.xyz[ids[keep]], weights=w[keep])
        r = np.linalg.norm(s * tpl.positions[ids] @ R.T + t - l3.xyz[ids], axis=1)
        keep = r < max(2.5 * np.median(r), 2.0)
    return s, R, t


def reliability(tpl: topo.Mesh) -> np.ndarray:
    """How far each landmark's position can be trusted, from where it sits on the canonical face."""
    base = topo.template()
    p = base.positions / 10.0  # canonical centimetres
    w = np.where((np.abs(p[:, 0]) < 5.5) & (p[:, 1] < 4.6), 1.0, 0.12)
    w[topo.boundary_vertices(base.triangles)] = 0.0
    ring = np.unique(base.triangles[np.isin(base.triangles, topo.boundary_vertices(base.triangles)).any(axis=1)])
    w[ring] = np.minimum(w[ring], 0.12)
    return w


def fit(l3: Landmarks3D, points: np.ndarray, point_error_px: np.ndarray, track_length: np.ndarray,
        level: int = 2, iterations: int = 5, out_level: int = 3) -> Fit:
    """Fit the template (at ``level``) to the landmarks and the sparse points (scene millimetres), then
    subdivide the fitted surface to ``out_level``."""
    tpl = topo.dense(level)
    s, R, t = _similarity(tpl, l3)
    V0 = s * tpl.positions @ R.T + t
    F = tpl.triangles
    N = len(V0)
    L = topo.laplacian(tpl.positions, F, kind="uniform")
    LtL = (L.T @ L).tocsr()
    smooth = sp.block_diag([LtL, LtL, LtL], format="csr") * SMOOTH

    ok = _landmark_mask(l3)
    lid = np.nonzero(ok)[0]
    inner = reliability(tpl)[lid] >= 1.0
    if inner.sum() < 3:
        raise ValueError("too few triangulated landmarks on the inner face")
    lw = (l3.views[lid] / np.maximum(l3.views[lid].max(), 1)) / (1.0 + (l3.rms_px[lid] / 4.0) ** 2)
    lw = lw * reliability(tpl)[lid] / SIGMA_LANDMARK ** 2

    good = (point_error_px < 1.5) & (track_length >= 3)
    P = points[good]
    boundary = np.zeros(N, bool)
    boundary[topo.boundary_vertices(F)] = True
    tri_on_boundary = boundary[F].any(axis=1)

    D = np.zeros((N, 3))
    limited = np.zeros(N, dtype=bool)
    used, prms = 0, None
    for it in range(iterations):
        V = V0 + D
        rows_i, rows_j, vals, rhs, wts = [], [], [], [], []
        r = 0
        # landmark rows (per coordinate)
        for c in range(3):
            rows_i.append(r + np.arange(len(lid)))
            rows_j.append(c * N + lid)
            vals.append(np.ones(len(lid)))
            rhs.append(l3.xyz[lid, c] - V0[lid, c])
            wts.append(lw)
            r += len(lid)
        # robust landmark weights from the current fit
        res_l = np.linalg.norm(V[lid] - l3.xyz[lid], axis=1)
        robust_l = 1.0 / (1.0 + (res_l / (2.0 * SIGMA_LANDMARK)) ** 2)
        for c in range(3):
            wts[c] = wts[c] * robust_l
        # sparse point rows (point-to-plane on the closest triangle)
        if len(P):
            md = MeshDistance(V, F)
            d, q, ti = md.query(P, k=12)
            gate = [8.0, 5.0, 3.0, 2.0, 2.0][min(it, 4)]
            sel = (d < gate) & ~tri_on_boundary[ti]
            Ps, qs, ts = P[sel], q[sel], ti[sel]
            used, prms = int(sel.sum()), None
            if used:
                a, b, cc = V[F[ts, 0]], V[F[ts, 1]], V[F[ts, 2]]
                n = np.cross(b - a, cc - a)
                n /= np.linalg.norm(n, axis=1, keepdims=True)
                # barycentrics of the closest point
                v0, v1, v2 = b - a, cc - a, qs - a
                d00, d01, d11 = (v0 * v0).sum(1), (v0 * v1).sum(1), (v1 * v1).sum(1)
                d20, d21 = (v2 * v0).sum(1), (v2 * v1).sum(1)
                den = d00 * d11 - d01 * d01
                bv = (d11 * d20 - d01 * d21) / den
                bw = (d00 * d21 - d01 * d20) / den
                bu = 1 - bv - bw
                bary = np.column_stack([bu, bv, bw])
                resid = ((Ps - qs) * n).sum(1)
                prms = float(np.sqrt(np.mean(resid ** 2)))
                pw = (1.0 / SIGMA_POINT ** 2) / (1.0 + (resid / (3 * SIGMA_POINT)) ** 2)
                k = np.arange(used)
                for corner in range(3):
                    for c in range(3):
                        rows_i.append(r + k)
                        rows_j.append(c * N + F[ts, corner])
                        vals.append(bary[:, corner] * n[:, c])
                # target: n·(Σ b (V0 + D)) = n·P  →  n·(Σ b D) = n·P - n·(Σ b V0)
                base = (bary[:, :, None] * V0[F[ts]]).sum(1)
                rhs.append(((Ps - base) * n).sum(1))
                wts.append(pw)
                r += used
        A = sp.coo_matrix((np.concatenate(vals), (np.concatenate(rows_i), np.concatenate(rows_j))), shape=(r, 3 * N)).tocsr()
        W = sp.diags(np.concatenate(wts))
        b = np.concatenate(rhs)
        M = (A.T @ W @ A + smooth + sp.eye(3 * N) * 1e-6).tocsc()
        x = spla.spsolve(M, A.T @ (W @ b))
        candidate = V0 + np.column_stack([x[:N], x[N:2 * N], x[2 * N:]])
        constrained, changed = limit_deformation(V, F, candidate)
        limited |= changed
        D = constrained - V0
    mesh = tpl.with_positions(V0 + D)
    while mesh.level < out_level:
        mesh = topo.subdivide(mesh)
    lres = np.linalg.norm(mesh.positions[lid] - l3.xyz[lid], axis=1)[inner]
    return Fit(mesh, (s, R, t), float(np.sqrt(np.mean(lres ** 2))), used, prms, int(limited.sum()))
