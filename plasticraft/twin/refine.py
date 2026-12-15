"""Photometric refinement: every vertex moved along its normal to where the photographs agree.

For each vertex the most frontal frame that sees it is the reference, and up to six other frames that see it
within 65° are the witnesses. A small patch (7 × 7 samples, about 1.5 pixels apart in the reference), bent to
the surface's local quadric, is slid along the normal; at each offset it is projected into every frame and the
witnesses' normalised cross-correlation (NCC) with the reference is averaged, the worst witnesses dropped
(an occluding nostril, a specular glint). The best offset, refined by a parabola through its neighbours, and its
confidence (how high and how distinct the peak is) feed a confidence-weighted smoothing solve, so vertices on
textureless skin take their neighbours' motion instead of noise.

Coarse to fine: quarter resolution with a ±4 mm search, then half, then full resolution with steps down to 0.03 mm.
The green channel is used: skin texture is sharpest there (red is softened by subsurface scattering).
Visibility is a z-buffer of the current surface, recomputed each pass.

The patch follows the surface's curvature, not its tangent plane: at the coarse passes a patch spans ±6 mm, and a
flat one on a nasal tip (radius about 6 mm) correlates best when pushed into the skin; on the bench that left the
tip 1.5 mm inside the true surface with full confidence. Each pass fits every vertex's second fundamental form
(``z = a u² + 2b uv + c v²`` in its tangent frame) to the neighbours within the patch's reach and samples the
patch on that quadric.

Provenance requires direct support. A point needs its own valid reference, texture and independent witnesses
at the winning offset. A clipped final peak may retain support from the previous bracketed pass only if it
agrees with its neighbourhood. Smoothing may carry a vertex without local evidence but cannot mark it measured.
Confidence is a photometric score, not a calibrated probability of anatomical correctness.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

from . import raster, topo
from .camera import Camera, Pose
from .fit import limit_deformation

PATCH = 7
RINGS = 6           # neighbourhood for the patch quadric: about 6 mm on the level-3 surface
WITNESSES = 6
MAX_ANGLE_REF = 60.0
MAX_ANGLE = 65.0
# Engineering guard for nearly identical viewpoints. Compare rays from the vertex, not
# optical axes: a camera rotating about its own centre gives no triangulation baseline.
MIN_RAY_ANGLE = 3.0
SCHEDULE = (  # (image scale, search radius mm, step mm, smoothing)
    (0.25, 4.0, 0.5, 30.0),
    (0.25, 2.0, 0.25, 10.0),
    (0.5, 1.0, 0.125, 3.0),
    (1.0, 0.5, 0.0625, 3.0),
    (1.0, 0.25, 0.03125, 3.0),
)


@dataclass
class Refined:
    mesh: topo.Mesh
    confidence: np.ndarray       # 0..1 per vertex
    measured: np.ndarray         # bool per vertex
    ncc: np.ndarray              # peak mean NCC per vertex (last pass)
    views: np.ndarray            # witnesses per vertex (last pass)
    passes: list[dict]

    def to_dict(self) -> dict:
        return {"passes": self.passes, "measured_fraction": round(float(self.measured.mean()), 4),
                "median_ncc": round(float(np.median(self.ncc[self.measured])) if self.measured.any() else 0.0, 4)}


def _pyramid(images: dict[str, np.ndarray], scales) -> dict[float, dict[str, np.ndarray]]:
    out = {}
    for s in sorted(set(scales)):
        out[s] = {n: (g if s == 1.0 else cv2.resize(g, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)) for n, g in images.items()}
    return out


def _tangents(n: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    a = np.where(np.abs(n[:, [0]]) < 0.9, np.array([[1.0, 0, 0]]), np.array([[0, 1.0, 0]]))
    t1 = np.cross(n, a)
    t1 /= np.linalg.norm(t1, axis=1, keepdims=True)
    return t1, np.cross(n, t1)


def _select_views(cam: Camera, poses: list[Pose], V: np.ndarray, F: np.ndarray, N: np.ndarray, scale: float):
    """Per vertex: the reference frame and up to WITNESSES others (indices into poses, -1 padded)."""
    nf = len(poses)
    cosang = np.full((nf, len(V)), -1.0)
    for k, p in enumerate(poses):
        vis = raster.visible(cam, p, V, F, tolerance=1.5, scale=min(scale, 0.25), normals=N, max_angle=MAX_ANGLE)
        to_cam = p.centre[None] - V
        to_cam /= np.maximum(np.linalg.norm(to_cam, axis=1, keepdims=True), 1e-12)
        c = (N * to_cam).sum(1)
        cosang[k] = np.where(vis, c, -1.0)
    order = np.argsort(-cosang, axis=0, kind="stable")  # frames by frontality, per vertex
    best = np.take_along_axis(cosang, order, axis=0)
    ref = np.where(best[0] >= np.cos(np.radians(MAX_ANGLE_REF)), order[0], -1)
    centres = np.array([p.centre for p in poses])
    wit = np.full((len(V), WITNESSES), -1, dtype=int)
    count = np.zeros(len(V), dtype=int)
    rays = np.zeros((len(V), WITNESSES + 1, 3))
    rays[:, 0] = centres[order[0]] - V
    rays[:, 0] /= np.maximum(np.linalg.norm(rays[:, 0], axis=1, keepdims=True), 1e-12)
    for frame, weight in zip(order[1:], best[1:]):
        ids = np.flatnonzero((ref >= 0) & (weight > 0) & (count < WITNESSES))
        if len(ids) == 0:
            break
        ray = centres[frame[ids]] - V[ids]
        ray /= np.maximum(np.linalg.norm(ray, axis=1, keepdims=True), 1e-12)
        dots = np.einsum("ijk,ik->ij", rays[ids], ray)
        keep = np.max(dots, axis=1) < np.cos(np.radians(MIN_RAY_ANGLE))
        ids = ids[keep]
        wit[ids, count[ids]] = frame[ids]
        count[ids] += 1
        rays[ids, count[ids]] = ray[keep]
    return ref, wit


def _rings(F: np.ndarray, n: int, rings: int) -> tuple[np.ndarray, np.ndarray]:
    """Every (vertex, neighbour) pair within ``rings`` edges, as two index arrays."""
    E, _ = topo.edges(F)
    A = sp.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    reach, step = A.copy(), A.copy()
    for _ in range(rings - 1):
        step = step @ A
        step.data[:] = 1.0
        reach = reach + step
    reach = reach.tocoo()
    keep = reach.row != reach.col
    return reach.row[keep], reach.col[keep]


def _quadrics(V: np.ndarray, N: np.ndarray, t1: np.ndarray, t2: np.ndarray, rows: np.ndarray, cols: np.ndarray,
              radius: float, max_curvature: float = 0.5) -> np.ndarray:
    """Per vertex (a, b, c) of the surface ``z = a u² + 2b uv + c v²`` in the frame (t1, t2, N), fitted by
    Gaussian-weighted least squares to the neighbours within about ``radius`` mm; curvatures clipped to
    ``max_curvature`` (1/mm)."""
    w = V[cols] - V[rows]
    x, y, z = (w * t1[rows]).sum(1), (w * t2[rows]).sum(1), (w * N[rows]).sum(1)
    r2 = x * x + y * y
    wt = np.exp(-r2 / radius ** 2) * (r2 < 4 * radius ** 2)
    phi = (x * x, 2 * x * y, y * y)
    n = len(V)
    A = np.empty((n, 3, 3))
    for i in range(3):
        for j in range(i, 3):
            A[:, i, j] = A[:, j, i] = np.bincount(rows, wt * phi[i] * phi[j], minlength=n)
    b = np.stack([np.bincount(rows, wt * phi[i] * z, minlength=n) for i in range(3)], axis=1)
    ridge = 1e-3 * np.trace(A, axis1=1, axis2=2) + 1e-12
    q = np.linalg.solve(A + ridge[:, None, None] * np.eye(3), b[:, :, None])[:, :, 0]
    return np.clip(q, -max_curvature / 2, max_curvature / 2)


def _patch_ncc(samples: np.ndarray, valid: np.ndarray):
    """samples: N × S × P²; slot 0 is the reference. Returns per-witness NCC (N × S-1) and the reference's
    standard deviation (texture strength)."""
    x = samples - samples.mean(axis=2, keepdims=True)
    norm = np.sqrt((x * x).sum(axis=2)) + 1e-6
    ncc = (x[:, 1:] * x[:, :1]).sum(axis=2) / (norm[:, 1:] * norm[:, :1])
    # An invalid reference can still have high contrast after zero-padding at
    # the image border. Exclude the whole comparison, including its texture.
    ncc = np.where(valid[:, :1] & valid[:, 1:], ncc, np.nan)
    return ncc, np.where(valid[:, 0], norm[:, 0] / np.sqrt(samples.shape[2]), 0.0)


def refine(mesh: topo.Mesh, cam: Camera, poses: dict[str, Pose], images: dict[str, np.ndarray],
           schedule=SCHEDULE, log=lambda s: None) -> Refined:
    """``images`` are single-channel float32 (green channel), keyed like ``poses``."""
    names = [n for n in images if n in poses]
    if len(names) < 3:
        raise ValueError("photometric refinement needs at least three usable registered photographs")
    if not schedule:
        raise ValueError("photometric refinement needs at least one search pass")
    plist = [poses[n] for n in names]
    pyr = _pyramid({n: images[n] for n in names}, [s for s, *_ in schedule])
    F = mesh.triangles
    V = mesh.positions.copy()
    L = topo.laplacian(topo.dense(mesh.level).positions, F, kind="uniform")
    LtL = (L.T @ L).tocsr()
    offs = (np.arange(PATCH) - PATCH // 2).astype(np.float64)
    gu, gv = np.meshgrid(offs, offs)
    gu, gv = gu.ravel(), gv.ravel()
    ring_rows, ring_cols = _rings(F, len(V), RINGS)
    passes = []
    conf = np.zeros(len(V))
    peak = np.zeros(len(V))
    nwit = np.zeros(len(V), int)
    direct = np.zeros(len(V), bool)
    for scale, radius, step, smooth in schedule:
        c = cam.scaled(scale)
        imgs = [pyr[scale][n] for n in names]
        N = topo.vertex_normals(V, F)
        ref, wit = _select_views(cam, plist, V, F, N, scale)
        slots = np.column_stack([ref, wit])                       # N × (1 + W)
        ok_v = (ref >= 0) & ((wit >= 0).sum(axis=1) >= 2)
        if not ok_v.any():
            raise ValueError("no surface has three usable, distinct viewpoints; retake from additional angles")
        slots[~ok_v] = -1
        # patch spacing: 1.5 reference pixels at this scale, at the vertex's depth in the reference frame
        depth = np.full(len(V), np.nan)
        for k, p in enumerate(plist):
            m = ref == k
            if m.any():
                depth[m] = (V[m] @ p.R.T + p.t)[:, 2]
        h = 1.5 * depth / c.f
        t1, t2 = _tangents(N)
        # the patch bent to the surface: its quadric fitted over the patch's own reach
        reach = float(np.nanmedian(h)) * (PATCH // 2)
        qa, qb, qc = _quadrics(V, N, t1, t2, ring_rows, ring_cols, reach).T
        hu, hv = h[:, None] * gu[None, :], h[:, None] * gv[None, :]
        bend = qa[:, None] * hu * hu + 2 * qb[:, None] * hu * hv + qc[:, None] * hv * hv     # N × P²
        cands = np.arange(-radius, radius + 1e-9, step)
        score = np.full((len(cands), len(V)), np.nan)
        textures = np.zeros_like(score)
        witnesses = np.zeros(score.shape, dtype=np.uint8)
        for ci, dlt in enumerate(cands):
            centre = V + dlt * N
            pts = (centre[:, None, :] + hu[:, :, None] * t1[:, None, :] + hv[:, :, None] * t2[:, None, :]
                   + bend[:, :, None] * N[:, None, :])
            S = np.zeros((len(V), slots.shape[1], PATCH * PATCH), np.float32)
            valid = np.zeros((len(V), slots.shape[1]), bool)
            for k, p in enumerate(plist):
                vi, si = np.nonzero(slots == k)
                if len(vi) == 0:
                    continue
                xy, z = c.project(p.R, p.t, pts[vi].reshape(-1, 3))
                vals = raster.sample(imgs[k], xy.reshape(len(vi), PATCH * PATCH, 2))
                good = np.isfinite(vals).all(axis=1) & (z.reshape(len(vi), -1) > 0).all(axis=1)
                S[vi, si] = np.nan_to_num(vals)
                valid[vi, si] = good
            ncc, tex = _patch_ncc(S, valid)
            textures[ci] = tex
            # robust mean: drop the worst third of the witnesses
            srt = np.sort(np.where(np.isnan(ncc), -np.inf, ncc), axis=1)[:, ::-1]
            nvalid = np.isfinite(ncc).sum(axis=1)
            keep = np.maximum(1, np.ceil(nvalid * 2 / 3)).astype(int)
            cols = np.arange(srt.shape[1])[None, :]
            m = (cols < keep[:, None]) & np.isfinite(srt)
            score[ci] = np.where(nvalid >= 2, (np.where(m, srt, 0)).sum(1) / np.maximum(m.sum(1), 1), np.nan)
            witnesses[ci] = nvalid
        sc = np.where(np.isnan(score), -2.0, score)
        j = np.argmax(sc, axis=0)
        best = sc[j, np.arange(len(V))]
        # Support must refer to the selected surface, not the initial patch
        # or the last positive search offset (which may have left the image).
        nwit = witnesses[j, np.arange(len(V))]
        texture = textures[j, np.arange(len(V))]
        jm, jp = np.clip(j - 1, 0, len(cands) - 1), np.clip(j + 1, 0, len(cands) - 1)
        y0, y1, y2 = sc[jm, np.arange(len(V))], best, sc[jp, np.arange(len(V))]
        den = y0 - 2 * y1 + y2
        bracketed = (j > 0) & (j < len(cands) - 1) & (y0 > -2) & (y2 > -2) & (den < -1e-9)
        sub = np.where(bracketed, 0.5 * (y0 - y2) / np.where(den == 0, -1, den), 0.0)
        delta = cands[j] + np.clip(sub, -0.5, 0.5) * step
        # confidence: a high peak on textured skin, seen by enough witnesses, inside the search range; over a
        # wide search (the coarse passes) the peak must also stand out from the rest of the curve
        valid_c = sc > -2
        cnt = valid_c.sum(axis=0)
        mean_sc = np.where(valid_c, sc, 0).sum(axis=0) / np.maximum(cnt, 1)
        distinct = np.clip((best - mean_sc) / 0.3, 0, 1) if radius > 1.0 else 1.0
        tex_w = np.clip((texture - 0.4) / 1.6, 0, 1)
        edge = (j == 0) | (j == len(cands) - 1)
        evidence = np.clip((best - 0.4) / 0.4, 0, 1) * distinct * tex_w * np.clip(nwit / 3.0, 0, 1)
        supported = ok_v & (cnt > 2) & (nwit >= 2) & (bracketed | (edge & direct))
        conf = np.where(supported & bracketed, evidence, 0.0)
        direct = conf > 0.2
        peak = best
        # confidence-weighted smoothing of the offsets, then the move
        C = sp.diags(conf + 1e-4)
        d = spla.spsolve((C + smooth * LtL).tocsc(), conf * np.where(np.isfinite(delta), delta, 0.0))
        candidate, limited = limit_deformation(V, F, V + d[:, None] * N)
        d = np.linalg.norm(candidate - V, axis=1)
        V = candidate
        direct &= ~limited
        supported &= ~limited
        info = {"scale": scale, "radius_mm": radius, "step_mm": step, "confident": round(float((conf > 0.2).mean()), 4),
                "limited_vertices": int(limited.sum()),
                "median_move_mm": round(float(np.median(np.abs(d))), 4), "p95_move_mm": round(float(np.percentile(np.abs(d), 95)), 4)}
        passes.append(info)
        log(f"[refine] {info}")
    # what is reported: the last pass's evidence, read over each vertex's two-ring (module docstring)
    a, b, c = V[F].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    # Also quarantine sharp local reversals accumulated across several small updates.
    suspect = (normal * topo.vertex_normals(V, F)[F].mean(1)).sum(1) <= 0
    supported[F[suspect].ravel()] = False
    passes[-1]["suspect_triangles"] = int(suspect.sum())
    conf, measured = neighbourhood_confidence(F, evidence, edge, supported)
    return Refined(mesh.with_positions(V), conf, measured, peak, nwit, passes)


def neighbourhood_confidence(triangles: np.ndarray, evidence: np.ndarray, edge: np.ndarray,
                             valid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The confidence reported for each vertex, and whether it counts as measured (module docstring).

    ``evidence`` (0–1), ``edge`` (the peak lay on the edge of the search) and ``valid`` (enough witnesses) come from
    the last pass. The edge test is decided by majority over the vertex's two-ring, the evidence of the vertices that
    pass is averaged over the two-ring. The centre also needs direct, non-negligible evidence."""
    n = len(evidence)
    E, _ = topo.edges(triangles)
    A = sp.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    A = (A + sp.identity(n, format="csr")).tocsr()
    A.data[:] = 1.0
    A2 = A @ A                                    # the two-ring, the vertex itself included
    A2.data[:] = 1.0
    size = np.asarray(A2.sum(axis=1)).ravel()
    edge_rate = (A2 @ np.asarray(edge, dtype=float)) / size
    own = np.asarray(valid, bool) & np.isfinite(evidence) & (edge_rate < 0.5)
    kept = np.where(own, np.clip(evidence, 0, 1), 0.0)
    conf = np.where(kept > 0.2, (A2 @ kept) / size, 0.0)
    return conf, conf > 0.5
