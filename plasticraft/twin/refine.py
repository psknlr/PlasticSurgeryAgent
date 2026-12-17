"""Photometric refinement: every vertex moved along its normal to where the photographs agree.

For each vertex the most frontal frame that sees it is the reference, and up to six other frames that see it
within 65° are the witnesses. A small patch (7 × 7 samples, about 1.5 pixels apart in the reference), bent to
the surface's local quadric, is slid along the normal; at each offset it is projected into every frame and the
witnesses' normalised cross-correlation (NCC) with the reference is averaged, the worst witnesses dropped
(an occluding nostril, a specular glint). The best offset, refined by a parabola through its neighbours, and its
confidence (how high and how distinct the peak is) feed a confidence-weighted smoothing solve, so vertices on
textureless skin take their neighbours' motion instead of noise.

Coarse to fine, in millimetres on the face: a ±4 mm search in 0.5 mm steps, then ±2, ±1, ±0.5 and ±0.25 mm with
steps down to 0.03 mm. Each pass reads the photographs at the scale that suits its step: reduced until one pixel
covers up to FOOTPRINT steps on the face (measured from the cameras' distance and focal length), and at full
resolution once the steps are finer than that. A pass therefore behaves alike on a 3- and a 12-megapixel capture.
With fixed scales (a quarter, a quarter, a half, then full) the bench's 3-megapixel photographs were read at 3.3
steps to the pixel in the ±2 and ±1 mm passes, too blurred to place the surface, and the finer passes were too
short-sighted to recover it; at half that resolution the mean error was nearly twice what the same photographs
give now.
The green channel is used: skin texture is sharpest there (red is softened by subsurface scattering).
Visibility is a z-buffer of the current surface, recomputed each pass.

The search follows the peak. A best offset on the edge of its window says the surface lies further that way, so
the window is moved past that edge (one step of overlap, FOLLOW times, MAX_TRAVEL mm at most) and searched again,
instead of the vertex being left to its neighbours. On the bench the fitted template's nasal tip lies 3.3 mm
inside the true one, and over half of the vertices that ended up inferred had their last peak on a window's edge.
A window moves only in company: where at least FOLLOW_SHARE of the vertex's two-ring peaks on the same edge. A
whole patch of skin pressing on one edge is the surface lying further that way; one vertex doing so among
neighbours that found their peaks is noise, and following it roughens smooth skin (on the bench, every lone
vertex followed: mean error 0.122 mm and the nose's normals 11.5 degrees from the true ones; in company only:
0.112 mm and 8.7 degrees).

The patch follows the surface's curvature, not its tangent plane: at the coarsest pass a patch spans about ±3 mm,
and a flat one on a nasal tip (radius about 6 mm) correlates best when pushed into the skin; on the bench a flat
patch of ±4 mm left the tip 1.5 mm inside the true surface with full confidence. Each pass fits every vertex's second
fundamental form (``z = a u² + 2b uv + c v²`` in its tangent frame) to the neighbours within the patch's reach
and samples the patch on that quadric.

Provenance requires direct support. A point needs its own valid reference, texture and independent witnesses
at the winning offset, and it must have been moved to within AGREEMENT of that offset: one the smoothing overruled
moves with its neighbours but is not measured where it stands. A clipped final peak may retain support from the
previous bracketed pass only if it agrees with its neighbourhood. Smoothing may carry a vertex without local
evidence but cannot mark it measured. Confidence is a photometric score, not a calibrated probability of
anatomical correctness.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import cv2
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

from . import raster, threads, topo
from .camera import Camera, Pose, rotate, rotated
from .fit import limit_deformation

PATCH = 7
RINGS = 6           # neighbourhood for the patch quadric: about 6 mm on the level-3 surface
WITNESSES = 6
MAX_ANGLE_REF = 60.0
MAX_ANGLE = 65.0
# Engineering guard for nearly identical viewpoints. Compare rays from the vertex, not
# optical axes: a camera rotating about its own centre gives no triangulation baseline.
MIN_RAY_ANGLE = 3.0
FOLLOW = 2          # times a search window may be moved past the edge its peak lies on
FOLLOW_SHARE = 0.5  # of a vertex's two-ring: how much of it must peak on the same edge for the window to move
MAX_TRAVEL = 8.0    # mm a window's centre may be moved in one pass
FOOTPRINT = 1.5     # search steps one image pixel may cover on the face, where the image scale follows the step
AGREEMENT = 0.25    # mm between a vertex's own best offset and the move it was given: up to half of it is agreement
SCHEDULE = (  # (image scale, or None for the one that suits the step; search radius mm; step mm; smoothing)
    (None, 4.0, 0.5, 30.0),
    (None, 2.0, 0.25, 10.0),
    (None, 1.0, 0.125, 3.0),
    (None, 0.5, 0.0625, 3.0),
    (None, 0.25, 0.03125, 3.0),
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


def image_scale(step_mm: float, pixel_mm: float) -> float:
    """The image scale for a search in steps of ``step_mm`` when one full-resolution pixel covers ``pixel_mm`` of
    the face: the strongest whole-number reduction (1, 1/2, 1/3 ... 1/8) whose pixel still covers no more than
    FOOTPRINT steps, and full resolution where even that is too coarse."""
    return 1.0 / int(np.clip(np.floor(FOOTPRINT * step_mm / pixel_mm + 1e-9), 1, 8))


def _pyramid(images: dict[str, np.ndarray], scales) -> dict[float, dict[str, np.ndarray]]:
    """Every image at every scale. A whole-number reduction averages whole blocks of pixels (rows and columns
    left over at the right and bottom are dropped), so its pixels sit exactly where the scaled camera has them."""
    out = {}
    for s in sorted(set(scales)):
        n = round(1 / s)
        if s == 1.0:
            out[s] = dict(images)
        elif n > 1 and abs(n * s - 1) < 1e-9:
            out[s] = {k: cv2.resize(g[:g.shape[0] - g.shape[0] % n, :g.shape[1] - g.shape[1] % n],
                                    (g.shape[1] // n, g.shape[0] // n), interpolation=cv2.INTER_AREA)
                      for k, g in images.items()}
        else:
            out[s] = {k: cv2.resize(g, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) for k, g in images.items()}
    return out


def _tangents(n: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    a = np.where(np.abs(n[:, [0]]) < 0.9, np.array([[1.0, 0, 0]]), np.array([[0, 1.0, 0]]))
    t1 = np.cross(n, a)
    t1 /= np.linalg.norm(t1, axis=1, keepdims=True)
    return t1, np.cross(n, t1)


def _select_views(cam: Camera, poses: list[Pose], V: np.ndarray, F: np.ndarray, N: np.ndarray, scale: float,
                  run=map):
    """Per vertex: the reference frame and up to WITNESSES others (indices into poses, -1 padded)."""
    nf = len(poses)
    cosang = np.full((nf, len(V)), -1.0)

    def frame(k):
        p = poses[k]
        vis = raster.visible(cam, p, V, F, tolerance=1.5, scale=min(scale, 0.25), normals=N, max_angle=MAX_ANGLE)
        to_cam = p.centre[None] - V
        to_cam /= np.maximum(np.linalg.norm(to_cam, axis=1, keepdims=True), 1e-12)
        c = (N * to_cam).sum(1)
        cosang[k] = np.where(vis, c, -1.0)
    list(run(frame, range(nf)))
    # frames by frontality, per vertex (sorted along rows that lie together in memory, which is quicker)
    order = np.ascontiguousarray(np.argsort(np.ascontiguousarray(-cosang.T), axis=1, kind="stable").T)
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
              radius: float, max_curvature: float = 0.5, run=map) -> np.ndarray:
    """Per vertex (a, b, c) of the surface ``z = a u² + 2b uv + c v²`` in the frame (t1, t2, N), fitted by
    Gaussian-weighted least squares to the neighbours within about ``radius`` mm; curvatures clipped to
    ``max_curvature`` (1/mm). With the pairs grouped by vertex (as ``_rings`` gives them), ``run`` takes blocks
    of vertices side by side; each vertex's sums run over its own pairs in their order either way."""
    n = len(V)
    dot = lambda a, b: a[:, 0] * b[:, 0] + a[:, 1] * b[:, 1] + a[:, 2] * b[:, 2]

    def block(span):
        lo, hi, first, last = span
        r, c = rows[first:last], cols[first:last]
        w = V[c] - V[r]
        x, y = dot(w, t1[r]), dot(w, t2[r])
        r2 = x * x + y * y
        near = np.flatnonzero(r2 < 4 * radius ** 2)   # the weight is zero beyond: at the fine passes, most pairs
        r, x, y, r2 = r[near], x[near], y[near], r2[near]
        z = dot(w[near], N[r])
        wt = np.exp(-r2 / radius ** 2)
        phi = (x * x, 2 * x * y, y * y)
        r = r - lo
        A = np.empty((hi - lo, 3, 3))
        for i in range(3):
            for j in range(i, 3):
                A[:, i, j] = A[:, j, i] = np.bincount(r, wt * phi[i] * phi[j], minlength=hi - lo)
        return A, np.stack([np.bincount(r, wt * phi[i] * z, minlength=hi - lo) for i in range(3)], axis=1)

    if len(rows) > 1 and np.all(rows[1:] >= rows[:-1]):
        cuts = np.arange(0, n + 1, 2048)
        cuts = np.r_[cuts, n] if cuts[-1] != n else cuts
        at = np.searchsorted(rows, cuts)
        spans = list(zip(cuts[:-1], cuts[1:], at[:-1], at[1:]))
    else:
        spans = [(0, n, 0, len(rows))]
    parts = list(run(block, spans))
    A = np.concatenate([a for a, _ in parts])
    b = np.concatenate([v for _, v in parts])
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


def _solve_spd(A, b: np.ndarray) -> np.ndarray:
    """``A x = b`` for a sparse symmetric positive definite ``A``: SuperLU told so (no pivoting, an ordering for
    the symmetric pattern), which halves the fill-in of its general ordering."""
    return spla.splu(A, permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0.0, options=dict(SymmetricMode=True)).solve(b)


def _scores(c: Camera, poses: list[Pose], imgs: list[np.ndarray], N: np.ndarray, patch: np.ndarray,
            slots: np.ndarray, cands: np.ndarray, run=map):
    """The photographs' agreement at every candidate offset: per candidate and vertex the robust mean NCC of the
    witnesses with the reference (NaN without two valid witnesses), the reference's texture and the number of
    valid witnesses.

    ``patch`` (N × P² × 3) are the patch points at offset zero; ``slots`` (N × 1+W) the frame of each vertex's
    reference and witnesses, -1 where none. A patch point at offset d is ``patch + d·N``, so in a frame's camera
    coordinates it is ``A + d·B`` with ``A = R·patch + t`` and ``B = R·N``: both are computed once per frame, and
    every candidate then costs one projection and one bilinear sample per point. Frames are independent (each
    owns its (vertex, slot) pairs), and so are blocks of vertices once the samples are in, so both run in the
    pool; the result does not depend on the order."""
    n, ns = slots.shape
    flat = slots.ravel()
    order = np.argsort(flat, kind="stable")
    bounds = np.searchsorted(flat[order], np.arange(len(poses) + 1))

    def prepare(k):
        idx = order[bounds[k]:bounds[k + 1]]
        if not len(idx):
            return None
        vi, si = np.divmod(idx, ns)
        p = poses[k]
        return (imgs[k], vi, si, *(a + t for a, t in zip(rotated(patch[vi], p.R), p.t)),
                *(b[:, None] for b in rotated(N[vi], p.R)))

    jobs = [job for job in run(prepare, range(len(poses))) if job is not None]
    S = np.zeros((n, ns, patch.shape[1]), np.float32)
    valid = np.zeros((n, ns), bool)
    half = np.float32(0.5)
    rows = 30000                                      # cv2.remap takes maps of fewer than 32768 rows

    def sample(job, d):
        img, vi, si, ax, ay, az, bx, by, bz = job
        z = az + bz * d
        x = ax + bx * d
        x /= z
        y = ay + by * d
        y /= z
        r = x * x
        r += y * y
        r *= c.k1
        r += 1
        x *= r
        x *= c.f
        x += c.cx
        y *= r
        y *= c.f
        y += c.cy
        # pixel centres sit at +0.5 here and at whole numbers in OpenCV; the image is sampled in single precision
        x = x.astype(np.float32)
        x -= half
        y = y.astype(np.float32)
        y -= half
        vals = cv2.remap(img, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0) if len(
            x) <= rows else np.concatenate([cv2.remap(img, x[s0:s0 + rows], y[s0:s0 + rows], cv2.INTER_LINEAR,
                                                      borderMode=cv2.BORDER_CONSTANT, borderValue=0)
                                            for s0 in range(0, len(x), rows)])
        # a patch counts only if every sample lies in the image and in front of the camera; the frame is usually
        # wholly inside, which one test over all its samples settles (NaN compares false and takes the long way)
        h, w = img.shape
        if z.min() > 0 and x.min() >= 0 and x.max() <= w - 1 and y.min() >= 0 and y.max() <= h - 1:
            good = True
        else:
            good = ((z.min(axis=1) > 0) & (x.min(axis=1) >= 0) & (x.max(axis=1) <= w - 1)
                    & (y.min(axis=1) >= 0) & (y.max(axis=1) <= h - 1))
        S[vi, si] = vals
        valid[vi, si] = good

    score = np.full((len(cands), n), np.nan)
    textures = np.zeros_like(score)
    witnesses = np.zeros(score.shape, dtype=np.uint8)
    blocks = [(lo, min(lo + 4096, n)) for lo in range(0, n, 4096)]

    def correlate(block, ci):
        lo, hi = block
        ncc, tex = _patch_ncc(S[lo:hi], valid[lo:hi])
        textures[ci, lo:hi] = tex
        # robust mean: drop the worst third of the witnesses
        srt = np.sort(np.where(np.isnan(ncc), -np.inf, ncc), axis=1)[:, ::-1]
        nvalid = np.isfinite(ncc).sum(axis=1)
        keep = np.maximum(1, np.ceil(nvalid * 2 / 3)).astype(int)
        cols = np.arange(srt.shape[1])[None, :]
        m = (cols < keep[:, None]) & np.isfinite(srt)
        score[ci, lo:hi] = np.where(nvalid >= 2, (np.where(m, srt, 0)).sum(1) / np.maximum(m.sum(1), 1), np.nan)
        witnesses[ci, lo:hi] = nvalid

    for ci, d in enumerate(cands):
        list(run(lambda job: sample(job, d), jobs))
        list(run(lambda block: correlate(block, ci), blocks))
    return score, textures, witnesses


def _two_ring(triangles: np.ndarray, n: int) -> tuple[sp.csr_matrix, np.ndarray]:
    """Each vertex's two-ring, itself included, as a matrix of ones, and how many vertices that is."""
    E, _ = topo.edges(triangles)
    A = sp.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    A = (A + sp.identity(n, format="csr")).tocsr()
    A.data[:] = 1.0
    A2 = A @ A
    A2.data[:] = 1.0
    return A2, np.asarray(A2.sum(axis=1)).ravel()


def refine(mesh: topo.Mesh, cam: Camera, poses: dict[str, Pose], images: dict[str, np.ndarray],
           schedule=SCHEDULE, log=lambda s: None, workers: int | None = None, follow: int = FOLLOW) -> Refined:
    """``images`` are single-channel float32 (green channel), keyed like ``poses``. ``workers`` threads share the
    sampling (default: the cores available, at most eight); the result does not depend on their number.
    ``follow``: how many times a pass may move a vertex's search window past the edge its peak lies on."""
    names = [n for n in images if n in poses]
    if len(names) < 3:
        raise ValueError("photometric refinement needs at least three usable registered photographs")
    if not schedule:
        raise ValueError("photometric refinement needs at least one search pass")
    plist = [poses[n] for n in names]
    F = mesh.triangles
    V = mesh.positions.copy()
    # what one full-resolution pixel covers on the face, at the photographs' typical distance
    middle = V.mean(axis=0)
    pixel_mm = float(np.median([np.linalg.norm(p.centre - middle) for p in plist])) / cam.f
    schedule = [(image_scale(step, pixel_mm) if scale is None else scale, radius, step, smooth)
                for scale, radius, step, smooth in schedule]
    pyr = _pyramid({n: images[n] for n in names}, [s for s, *_ in schedule])
    L = topo.laplacian(topo.dense(mesh.level).positions, F, kind="uniform")
    LtL = (L.T @ L).tocsr()
    offs = (np.arange(PATCH) - PATCH // 2).astype(np.float64)
    gu, gv = np.meshgrid(offs, offs)
    gu, gv = gu.ravel(), gv.ravel()
    ring_rows, ring_cols = _rings(F, len(V), RINGS)
    company, company_size = _two_ring(F, len(V))
    passes = []
    conf = np.zeros(len(V))
    peak = np.zeros(len(V))
    nwit = np.zeros(len(V), int)
    direct = np.zeros(len(V), bool)
    workers = max(1, workers if workers is not None else threads.available(8))
    pool = ThreadPoolExecutor(workers) if workers > 1 else None
    run = pool.map if pool else map
    for scale, radius, step, smooth in schedule:
        c = cam.scaled(scale)
        imgs = [pyr[scale][n] for n in names]
        N = topo.vertex_normals(V, F)
        ref, wit = _select_views(cam, plist, V, F, N, scale, run)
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
                depth[m] = rotate(V[m], p.R)[:, 2] + p.t[2]
        h = 1.5 * depth / c.f
        t1, t2 = _tangents(N)
        # the patch bent to the surface: its quadric fitted over the patch's own reach
        reach = float(np.nanmedian(h)) * (PATCH // 2)
        qa, qb, qc = _quadrics(V, N, t1, t2, ring_rows, ring_cols, reach, run=run).T
        hu, hv = h[:, None] * gu[None, :], h[:, None] * gv[None, :]
        bend = qa[:, None] * hu * hu + 2 * qb[:, None] * hu * hv + qc[:, None] * hv * hv     # N × P²
        cands = np.arange(-radius, radius + 1e-9, step)
        patch = (V[:, None, :] + hu[:, :, None] * t1[:, None, :] + hv[:, :, None] * t2[:, None, :]
                 + bend[:, :, None] * N[:, None, :])
        # The search follows the peak (module docstring): a vertex whose best offset lies on the edge of its
        # window is searched again in a window moved past that edge.
        last = len(cands) - 1
        centre = np.zeros(len(V))
        best = np.full(len(V), -2.0)
        delta = np.zeros(len(V))
        nwit = np.zeros(len(V), int)
        texture, mean_sc = np.zeros(len(V)), np.zeros(len(V))
        cnt = np.zeros(len(V), int)
        bracketed, edge = np.zeros(len(V), bool), ~ok_v
        followed = np.zeros(len(V), bool)
        ids = np.flatnonzero(ok_v)
        for attempt in range(1 + follow):
            at = patch[ids] + (centre[ids, None] * N[ids])[:, None, :] if attempt else patch[ids]
            score, textures, witnesses = _scores(c, plist, imgs, N[ids], at, slots[ids], cands, run)
            del at
            k = np.arange(len(ids))
            sc = np.where(np.isnan(score), -2.0, score)
            j = np.argmax(sc, axis=0)
            top = sc[j, k]
            # Support must refer to the selected surface, not the initial patch
            # or the last positive search offset (which may have left the image).
            nwit[ids] = witnesses[j, k]
            texture[ids] = textures[j, k]
            jm, jp = np.clip(j - 1, 0, last), np.clip(j + 1, 0, last)
            y0, y2 = sc[jm, k], sc[jp, k]
            den = y0 - 2 * top + y2
            inside = (j > 0) & (j < last) & (y0 > -2) & (y2 > -2) & (den < -1e-9)
            sub = np.where(inside, 0.5 * (y0 - y2) / np.where(den == 0, -1, den), 0.0)
            delta[ids] = centre[ids] + cands[j] + np.clip(sub, -0.5, 0.5) * step
            best[ids], bracketed[ids] = top, inside
            valid_c = sc > -2
            cnt[ids] = valid_c.sum(axis=0)
            mean_sc[ids] = np.where(valid_c, sc, 0).sum(axis=0) / np.maximum(cnt[ids], 1)
            edge[ids] = (j == 0) | (j == last)
            if attempt == follow:
                break
            # which edge each peak lies on (-1 the inner, +1 the outer, 0 neither), and how much of the vertex's
            # two-ring lies on the same one: a window moves only in company (module docstring)
            side = np.zeros(len(V))
            side[ids] = np.where(top > -2, (j == last).astype(float) - (j == 0), 0.0)
            shared = side[ids] * ((company @ side) / company_size)[ids]
            # the next window starts one step inside the old edge, so a peak on that edge is bracketed there
            move = side[ids] * (2 * radius - step)
            onward = (shared >= FOLLOW_SHARE) & (np.abs(centre[ids] + move) <= MAX_TRAVEL)
            if not onward.any():
                break
            ids = ids[onward]
            centre[ids] += move[onward]
            followed[ids] = True
        del patch
        # confidence: a high peak on textured skin, seen by enough witnesses, inside the search range; over a
        # wide search (the coarse passes) the peak must also stand out from the rest of the curve
        distinct = np.clip((best - mean_sc) / 0.3, 0, 1) if radius > 1.0 else 1.0
        tex_w = np.clip((texture - 0.4) / 1.6, 0, 1)
        evidence = np.clip((best - 0.4) / 0.4, 0, 1) * distinct * tex_w * np.clip(nwit / 3.0, 0, 1)
        supported = ok_v & (cnt > 2) & (nwit >= 2) & (bracketed | (edge & direct))
        conf = np.where(supported & bracketed, evidence, 0.0)
        direct = conf > 0.2
        peak = best
        # confidence-weighted smoothing of the offsets, then the move
        target = np.where(np.isfinite(delta), delta, 0.0)
        A = sp.diags(conf + 1e-4) + smooth * LtL
        d = _solve_spd(A.tocsc(), conf * target)
        # A vertex the smoothing moved somewhere other than its own best offset was overruled by its neighbours:
        # where it now stands is theirs to vouch for, not its own (full evidence within half of AGREEMENT, none
        # beyond one and a half times it).
        evidence = evidence * np.clip(1.5 - np.abs(target - d) / AGREEMENT, 0, 1)
        candidate, limited = limit_deformation(V, F, V + d[:, None] * N)
        d = np.linalg.norm(candidate - V, axis=1)
        V = candidate
        direct &= ~limited
        supported &= ~limited
        info = {"scale": round(scale, 4), "radius_mm": radius, "step_mm": step,
                "confident": round(float((conf > 0.2).mean()), 4), "followed": round(float(followed.mean()), 4),
                "limited_vertices": int(limited.sum()),
                "median_move_mm": round(float(np.median(np.abs(d))), 4), "p95_move_mm": round(float(np.percentile(np.abs(d), 95)), 4)}
        passes.append(info)
        log(f"[refine] {info}")
    if pool:
        pool.shutdown()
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
    A2, size = _two_ring(triangles, len(evidence))
    edge_rate = (A2 @ np.asarray(edge, dtype=float)) / size
    own = np.asarray(valid, bool) & np.isfinite(evidence) & (edge_rate < 0.5)
    kept = np.where(own, np.clip(evidence, 0, 1), 0.0)
    conf = np.where(kept > 0.2, (A2 @ kept) / size, 0.0)
    return conf, conf > 0.5
