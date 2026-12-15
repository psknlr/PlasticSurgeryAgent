"""A z-buffer rasteriser in NumPy: which triangle covers each pixel, at what depth, with which barycentrics.

Used for visibility (which frames see a vertex, unoccluded), for rendering the twin into hold-out frames and for
baking in texture space. Triangles are grouped by bounding-box size and rasterised in vectorised batches; the
nearest sample wins per pixel. Barycentrics and depth are perspective-correct (1/z is interpolated in screen
space). Pixel centres are at +0.5 (the pipeline's convention).
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .camera import Camera, Pose


@dataclass
class Raster:
    tri: np.ndarray      # H × W, int32, -1 where empty
    bary: np.ndarray     # H × W × 3, float32
    depth: np.ndarray    # H × W, float32, inf where empty

    @property
    def mask(self) -> np.ndarray:
        return self.tri >= 0


def rasterize(xy: np.ndarray, z: np.ndarray, F: np.ndarray, width: int, height: int, cull: int = 0,
              batch: int = 4_000_000) -> Raster:
    """``xy`` are vertex positions in pixels, ``z`` their depths (positive; use ones for an orthographic or
    texture-space raster). ``cull`` = +1 or -1 drops triangles whose screen-space winding has that sign's
    opposite (back faces), 0 keeps all."""
    xy = np.asarray(xy, dtype=np.float64)
    z = np.asarray(z, dtype=np.float64)
    F = np.asarray(F, dtype=np.int64)
    p0, p1, p2 = xy[F[:, 0]], xy[F[:, 1]], xy[F[:, 2]]
    z0, z1, z2 = z[F[:, 0]], z[F[:, 1]], z[F[:, 2]]
    area = (p1[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]) - (p2[:, 0] - p0[:, 0]) * (p1[:, 1] - p0[:, 1])
    ok = (z0 > 0) & (z1 > 0) & (z2 > 0) & (np.abs(area) > 1e-12)
    ok &= np.isfinite(z0) & np.isfinite(z1) & np.isfinite(z2)
    ok &= np.isfinite(p0).all(1) & np.isfinite(p1).all(1) & np.isfinite(p2).all(1)
    if cull:
        ok &= np.sign(area) == cull
    # Edges passing through a pixel centre belong to at least one triangle. Open bounds
    # on both sides drop an entire row of samples along axis-aligned shared edges.
    low = np.minimum(np.minimum(p0, p1), p2) - 0.5
    high = np.maximum(np.maximum(p0, p1), p2) - 0.5
    lo = np.ceil(np.where(ok[:, None], low, 0).clip(-1, [width, height])).astype(np.int64)
    hi = np.floor(np.where(ok[:, None], high, -1).clip(-1, [width, height])).astype(np.int64)
    lo = np.maximum(lo, 0)
    hi = np.minimum(hi, [width - 1, height - 1])
    ok &= (hi[:, 0] >= lo[:, 0]) & (hi[:, 1] >= lo[:, 1])
    idx = np.nonzero(ok)[0]
    size = np.maximum(hi[idx, 0] - lo[idx, 0], hi[idx, 1] - lo[idx, 1]) + 1

    pix_l, dep_l, tri_l, b0_l, b1_l = [], [], [], [], []
    for B in (2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096):
        sel = idx[(size <= B) & (size > B // 2)] if B > 2 else idx[size <= 2]
        if len(sel) == 0:
            continue
        step = max(1, batch // (B * B))
        oy, ox = np.mgrid[0:B, 0:B]
        ox, oy = ox.ravel(), oy.ravel()
        for s0 in range(0, len(sel), step):
            t = sel[s0:s0 + step]
            px = lo[t, 0][:, None] + ox[None]
            py = lo[t, 1][:, None] + oy[None]
            inside = (px <= hi[t, 0][:, None]) & (py <= hi[t, 1][:, None])
            cx, cy = px + 0.5, py + 0.5
            a = area[t][:, None]
            w0 = ((p1[t, 0][:, None] - cx) * (p2[t, 1][:, None] - cy) - (p2[t, 0][:, None] - cx) * (p1[t, 1][:, None] - cy)) / a
            w1 = ((p2[t, 0][:, None] - cx) * (p0[t, 1][:, None] - cy) - (p0[t, 0][:, None] - cx) * (p2[t, 1][:, None] - cy)) / a
            w2 = 1.0 - w0 - w1
            eps = -1e-7
            inside &= (w0 >= eps) & (w1 >= eps) & (w2 >= eps)
            if not inside.any():
                continue
            r, c = np.nonzero(inside)
            tt = t[r]
            a0, a1, a2 = w0[r, c] / z0[tt], w1[r, c] / z1[tt], w2[r, c] / z2[tt]
            inv = a0 + a1 + a2
            pix_l.append(py[r, c] * width + px[r, c])
            dep_l.append(1.0 / inv)
            tri_l.append(tt)
            b0_l.append(a0 / inv)
            b1_l.append(a1 / inv)
    tri = np.full(height * width, -1, dtype=np.int32)
    depth = np.full(height * width, np.inf, dtype=np.float32)
    bary = np.zeros((height * width, 3), dtype=np.float32)
    if pix_l:
        pix = np.concatenate(pix_l)
        dep = np.concatenate(dep_l)
        order = np.lexsort((dep, pix))
        pix, dep = pix[order], dep[order]
        first = np.r_[True, pix[1:] != pix[:-1]]
        win = order[first]
        p = pix[first]
        tri[p] = np.concatenate(tri_l)[win]
        depth[p] = dep[first]
        b0 = np.concatenate(b0_l)[win]
        b1 = np.concatenate(b1_l)[win]
        bary[p] = np.column_stack([b0, b1, 1.0 - b0 - b1])
    return Raster(tri.reshape(height, width), bary.reshape(height, width, 3), depth.reshape(height, width))


def render_view(cam: Camera, pose: Pose, V: np.ndarray, F: np.ndarray, scale: float = 1.0) -> tuple[Raster, np.ndarray, np.ndarray]:
    """Rasterise a mesh into a camera (optionally at reduced resolution). Returns the raster and the vertices'
    pixel positions and depths at that resolution."""
    c = cam.scaled(scale) if scale != 1.0 else cam
    xy, z = c.project(pose.R, pose.t, V)
    return rasterize(xy, z, F, c.width, c.height), xy, z


def visible(cam: Camera, pose: Pose, V: np.ndarray, F: np.ndarray, tolerance: float, scale: float = 0.5,
            normals: np.ndarray | None = None, max_angle: float = 80.0) -> np.ndarray:
    """Which vertices a camera sees: in the image, facing it (within ``max_angle`` when normals are given) and
    not behind the surface by more than ``tolerance`` (same units as V)."""
    ras, xy, z = render_view(cam, pose, V, F, scale)
    h, w = ras.depth.shape
    ix, iy = np.nan_to_num(xy).clip(0, [w - 1, h - 1]).astype(np.int64).T
    inside = (xy[:, 0] >= 0) & (xy[:, 0] < w) & (xy[:, 1] >= 0) & (xy[:, 1] < h) & (z > 0)
    # Do not let a far cheek in a neighbouring pixel override the nose at the projected
    # sample. A point outside the raster has no supporting depth and cannot be a witness.
    depth = ras.depth[iy, ix]
    vis = inside & np.isfinite(depth) & (z <= depth + tolerance)
    if normals is not None:
        to_cam = pose.centre[None] - V
        to_cam /= np.maximum(np.linalg.norm(to_cam, axis=1, keepdims=True), 1e-12)
        vis &= (normals * to_cam).sum(1) > np.cos(np.radians(max_angle))
    return vis


def sample(image: np.ndarray, xy: np.ndarray, border: float = np.nan) -> np.ndarray:
    """Bilinear samples of an image at pixel positions (COLMAP convention) of any shape (..., 2)."""
    shape = xy.shape[:-1]
    flat = xy.reshape(-1, 2).astype(np.float32) - 0.5
    mx = np.ascontiguousarray(flat[:, 0].reshape(-1, 1))
    my = np.ascontiguousarray(flat[:, 1].reshape(-1, 1))
    out = []
    for s0 in range(0, len(mx), 30000):
        out.append(cv2.remap(image, mx[s0:s0 + 30000], my[s0:s0 + 30000], cv2.INTER_LINEAR,
                             borderMode=cv2.BORDER_CONSTANT, borderValue=0))
    r = np.concatenate(out, axis=0).astype(np.float32)
    ok = (flat[:, 0] >= 0) & (flat[:, 0] <= image.shape[1] - 1) & (flat[:, 1] >= 0) & (flat[:, 1] <= image.shape[0] - 1)
    if image.ndim == 2:
        r = r.reshape(-1)
        r[~ok] = border
        return r.reshape(shape)
    r = r.reshape(-1, image.shape[2])
    r[~ok] = border
    return r.reshape(shape + (image.shape[2],))
