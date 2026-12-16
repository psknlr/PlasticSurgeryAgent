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

A sparse point says how far the surface lies along its normal, not which vertex belongs under it. Where a vertex
sits *along* the surface is therefore left, in that solve, to what the smoothness makes of the points the matcher
happened to find, and the refinement moves vertices along their normals only: the place stays in the twin and in
every distance measured between its landmark vertices. ``hold_landmarks`` (experimental, off by default) settles
it: the last solve is repeated with each vertex's sideways position tied to where the landmarks and the smoothness
alone put it (``PLACEMENT_HOLD``), and the fitted vertices are then slid along the fitted surface to that
solution's placement (``slide``). The surface the points fitted keeps its shape; the vertices change place on it.
On the bench this steadies the distances between repeat captures and costs a little surface accuracy
(design/photo_to_twin.md, 5.3), which is why it is a choice and not the default.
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
PLACEMENT_HOLD = 0.1   # hold_landmarks: weight tying a vertex's place along the surface to the landmarks' placement
SLIDE_STEPS = 4        # hold_landmarks: that placement is reached along the fitted surface in this many steps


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
    landmarks_held: bool = False

    def to_dict(self) -> dict:
        facts = {"vertices": self.mesh.n, "level": self.mesh.level, "inner_landmark_rms_mm": round(self.landmark_rms_mm, 3),
                 "sparse_points": self.points_used, "limited_vertices": self.limited_vertices,
                 "sparse_point_rms_mm": round(self.point_rms_mm, 3) if self.points_used and self.point_rms_mm is not None else None}
        if self.landmarks_held:                              # only a twin built with the option says so
            facts["landmark_hold"] = {"weight": PLACEMENT_HOLD, "slide_steps": SLIDE_STEPS}
        return facts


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


def _landmark_placement(V0: np.ndarray, F: np.ndarray, LtL: sp.csr_matrix, lid: np.ndarray, lw: np.ndarray,
                        landmarks: np.ndarray, iterations: int) -> np.ndarray:
    """The displacement the landmarks and the smoothness give without the sparse points: x, y and z apart, the
    landmarks weighted and made robust as in the joint solve."""
    N = len(V0)
    P = np.zeros((N, 3))
    for _ in range(iterations):
        at = V0 + P
        w = lw / (1.0 + (np.linalg.norm(at[lid] - landmarks, axis=1) / (2.0 * SIGMA_LANDMARK)) ** 2)
        weights, rhs = np.zeros(N), np.zeros((N, 3))
        weights[lid] = w
        rhs[lid] = w[:, None] * (landmarks - V0[lid])
        system = (sp.diags(weights) + LtL * SMOOTH + sp.eye(N) * 1e-6).tocsc()
        constrained, _ = limit_deformation(at, F, V0 + spla.splu(system).solve(rhs))
        P = constrained - V0
    return P


def _sideways(normal: np.ndarray, weight: float) -> sp.csr_matrix:
    """``weight`` × (I − n nᵀ) at every vertex, as one 3N × 3N matrix in the solve's order (all x, all y, all z)."""
    N = len(normal)
    i = np.arange(N)
    rows, cols, vals = [], [], []
    for c in range(3):
        for d in range(3):
            rows.append(c * N + i)
            cols.append(d * N + i)
            vals.append(weight * ((c == d) - normal[:, c] * normal[:, d]))
    return sp.coo_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))),
                         shape=(3 * N, 3 * N)).tocsr()


def slide(V: np.ndarray, F: np.ndarray, target: np.ndarray, steps: int = SLIDE_STEPS) -> tuple[np.ndarray, np.ndarray]:
    """``V``'s vertices moved along the surface (V, F) towards ``target``, and which of them the foldover guard
    held back.

    Only the part of the way that lies in the surface is taken, in ``steps`` steps that each end on the surface
    as it was given: the shape stays and the vertices change place on it. The border stays where it is, and the
    three rings of vertices inside it go part of the way."""
    L = topo.laplacian(V, F, kind="uniform")
    degree = np.maximum(L.diagonal(), 1)
    ring = (sp.diags(L.diagonal()) - L).tocsr()
    rim = np.zeros(len(V))
    rim[topo.boundary_vertices(F)] = 1.0
    for _ in range(3):
        rim = np.maximum(rim, 0.6 * (ring @ rim) / degree)
    free = (1.0 - np.clip(rim, 0, 1))[:, None]
    surface = MeshDistance(V, F)
    current, held = V.copy(), np.zeros(len(V), dtype=bool)
    for k in range(steps):
        normal = topo.vertex_normals(current, F)
        aside = target - current
        aside -= (aside * normal).sum(1)[:, None] * normal
        _, onto, _ = surface.query(current + free * aside / (steps - k), k=12)
        current, changed = limit_deformation(current, F, onto)
        held |= changed
    return current, held


def fit(l3: Landmarks3D, points: np.ndarray, point_error_px: np.ndarray, track_length: np.ndarray,
        level: int = 2, iterations: int = 5, out_level: int = 3, hold_landmarks: bool = False) -> Fit:
    """Fit the template (at ``level``) to the landmarks and the sparse points (scene millimetres), then
    subdivide the fitted surface to ``out_level``. With ``hold_landmarks``, first settle where the vertices sit
    along the fitted surface."""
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
    fitted = V0 + D
    if hold_landmarks:
        # The placement along the surface: the last solve again, each vertex's sideways position tied to where the
        # landmarks alone put it, and the fitted vertices slid along the fitted surface to that solution's placement.
        placement = _landmark_placement(V0, F, LtL, lid, lw, l3.xyz[lid], iterations)
        hold = _sideways(topo.vertex_normals(fitted, F), PLACEMENT_HOLD)
        x = spla.spsolve((M + hold).tocsc(), A.T @ (W @ b) + hold @ placement.T.ravel())
        fitted, held = slide(fitted, F, V0 + np.column_stack([x[:N], x[N:2 * N], x[2 * N:]]))
        limited |= held
    mesh = tpl.with_positions(fitted)
    while mesh.level < out_level:
        mesh = topo.subdivide(mesh)
    lres = np.linalg.norm(mesh.positions[lid] - l3.xyz[lid], axis=1)[inner]
    return Fit(mesh, (s, R, t), float(np.sqrt(np.mean(lres ** 2))), used, prms, int(limited.sum()), bool(hold_landmarks))
