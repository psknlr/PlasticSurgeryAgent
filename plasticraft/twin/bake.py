"""Appearance baked into the twin's UV layout, for physically based rendering.

1. **Texture-space raster.** Every texel of the template's UV layout gets its surface point and normal.
2. **Per-frame gains.** Phones drift in exposure and white balance between frames, so each frame gets an RGB
   gain, solved by least squares over texels seen by several frames (and kept near 1).
3. **Two-band blending.** Low frequencies combine every frame that sees a texel (weights favour frontal, near,
   sharp views away from the frame's border) with a weighted power mean of exponent -3, which leans towards the
   darker samples: a specular glint, bright in one or two frames only, barely moves it. High frequencies come
   from the single best frame whose local brightness is not a glint, so pores stay sharp and nothing ghosts.
4. **Delighting, conservatively.** First-order spherical-harmonic shading (ambient plus one directional term) is
   fitted to the blended colour against the twin's normals and divided out, with the correction held within
   0.7–1.4. That removes the key light's broad gradient without inventing colour in creases; cast shadows and
   occlusion stay in the albedo, which the report states.
5. **Maps.** Ambient occlusion (from the twin itself, ray-cast as depth maps from 64 directions), tangent-space
   normal maps that carry the full-resolution surface onto the lower levels of detail, and roughness and
   specular *priors* by region (skin is not measured for gloss here, and the provenance says so).
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from . import raster, topo
from .camera import Camera, Pose

SH_BANDS = 9


@dataclass
class Baked:
    size: int
    albedo: np.ndarray          # T × T × 3, linear, 0..1
    observed: np.ndarray        # T × T × 3, linear: the blended photographs, light included
    coverage: np.ndarray        # T × T, sum of view weights (0 where no frame saw the texel)
    occlusion: np.ndarray       # T × T, 0..1 (1 = open)
    roughness: np.ndarray       # T × T, prior
    specular: np.ndarray        # T × T, prior (glTF specular factor scale, 1 = F0 0.028 at ior 1.4)
    vertex_ao: np.ndarray       # per vertex, level of the mesh
    gains: dict[str, list[float]]
    sh: np.ndarray              # 9 × 3 lighting coefficients
    mask: np.ndarray            # T × T, texels the mesh covers

    def to_dict(self) -> dict:
        return {"size": self.size, "covered_texels": int(self.mask.sum()),
                "seen_fraction": round(float((self.coverage[self.mask] > 0).mean()), 4),
                "gain_range": [round(float(min(min(g) for g in self.gains.values())), 4),
                               round(float(max(max(g) for g in self.gains.values())), 4)] if self.gains else None,
                "sh_rgb_dc": [round(float(x), 4) for x in self.sh[0]]}


def srgb_to_linear(u):
    return np.where(u <= 0.04045, u / 12.92, ((u + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(u):
    u = np.clip(u, 0, 1)
    return np.where(u <= 0.0031308, 12.92 * u, 1.055 * np.power(u, 1 / 2.4) - 0.055)


def uv_raster(mesh: topo.Mesh, size: int) -> raster.Raster:
    xy = mesh.uvs * size
    return raster.rasterize(xy, np.ones(mesh.n), mesh.triangles, size, size)


def interpolate(ras: raster.Raster, F: np.ndarray, values: np.ndarray) -> np.ndarray:
    """Per-vertex values interpolated to every covered texel (others are zero)."""
    m = ras.mask
    out = np.zeros(ras.tri.shape + values.shape[1:], dtype=np.float64)
    tri = F[ras.tri[m]]
    b = ras.bary[m].astype(np.float64)
    out[m] = sum(b[:, k, None] * values[tri[:, k]] if values.ndim > 1 else b[:, k] * values[tri[:, k]] for k in range(3))
    return out


def push_pull(img: np.ndarray, weight: np.ndarray, levels: int = 12) -> np.ndarray:
    """Fill empty texels (weight 0) smoothly from their surroundings: weighted down-sampling, then up-sampling
    into the holes. Keeps mip-mapped edges of the UV layout from bleeding black."""
    w = (weight > 0).astype(np.float32)
    stack = [(img.astype(np.float32) * (w[..., None] if img.ndim == 3 else w), w)]
    for _ in range(levels):
        c, ww = stack[-1]
        if min(ww.shape) <= 2:
            break
        c2 = cv2.resize(c, (c.shape[1] // 2, c.shape[0] // 2), interpolation=cv2.INTER_AREA)
        w2 = cv2.resize(ww, (ww.shape[1] // 2, ww.shape[0] // 2), interpolation=cv2.INTER_AREA)
        stack.append((c2, w2))
    c, ww = stack[-1]
    fill = c / np.maximum(ww, 1e-6)[..., None] if c.ndim == 3 else c / np.maximum(ww, 1e-6)
    for c, ww in reversed(stack[:-1]):
        up = cv2.resize(fill, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_LINEAR)
        own = c / np.maximum(ww, 1e-6)[..., None] if c.ndim == 3 else c / np.maximum(ww, 1e-6)
        a = np.clip(ww, 0, 1)[..., None] if c.ndim == 3 else np.clip(ww, 0, 1)
        fill = a * own + (1 - a) * up
    keep = (weight > 0)[..., None] if img.ndim == 3 else (weight > 0)
    return np.where(keep, img, fill)


# ------------------------------------------------------------------------------------------- occlusion
def vertex_occlusion(V: np.ndarray, F: np.ndarray, N: np.ndarray, directions: int = 64, res: int = 512) -> np.ndarray:
    """Cosine-weighted ambient occlusion per vertex: depth maps from directions over the sphere, a vertex is
    open towards a direction if nothing lies in front of it there."""
    rng = np.random.default_rng(7)
    d = rng.normal(size=(directions * 3, 3))
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    d = d[:directions]
    centre = V.mean(0)
    radius = np.linalg.norm(V - centre, axis=1).max() * 1.05
    acc = np.zeros(len(V))
    wsum = np.zeros(len(V))
    for w in d:
        cosw = N @ w
        front = cosw > 0
        if not front.any():
            continue
        # an orthographic camera looking along -w (from outside, towards the face)
        z_axis = -w
        x_axis = np.cross(z_axis, [0, 1, 0] if abs(z_axis[1]) < 0.9 else [1, 0, 0])
        x_axis /= np.linalg.norm(x_axis)
        y_axis = np.cross(z_axis, x_axis)
        rel = V - centre
        px = (rel @ x_axis / radius * 0.5 + 0.5) * res
        py = (rel @ y_axis / radius * 0.5 + 0.5) * res
        depth = rel @ z_axis + 2 * radius
        ras = raster.rasterize(np.column_stack([px, py]), depth, F, res, res)
        ix = np.clip(px.astype(int), 0, res - 1)
        iy = np.clip(py.astype(int), 0, res - 1)
        near = cv2.dilate(np.where(np.isfinite(ras.depth), ras.depth, 0).astype(np.float32), np.ones((3, 3), np.uint8))
        near[near == 0] = np.inf
        open_ = depth <= near[iy, ix] + 0.004 * radius
        acc += np.where(front, cosw * open_, 0)
        wsum += np.where(front, cosw, 0)
    return np.clip(acc / np.maximum(wsum, 1e-9), 0, 1)


# ------------------------------------------------------------------------------------------- lighting
def sh_basis(n: np.ndarray) -> np.ndarray:
    x, y, z = n[..., 0], n[..., 1], n[..., 2]
    return np.stack([0.282095 * np.ones_like(x), 0.488603 * y, 0.488603 * z, 0.488603 * x,
                     1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * z * z - 1), 1.092548 * x * z,
                     0.546274 * (x * x - y * y)], axis=-1)


def delight(observed: np.ndarray, normals: np.ndarray, mask: np.ndarray, bands: int = 4, sample: int = 60000,
            limits=(0.7, 1.4)):
    """Fit observed ≈ albedo · SH(n) (first ``bands`` coefficients) with the albedo assumed constant on average,
    then divide out the shading, held within ``limits``. Returns the albedo and the coefficients (9 × 3, unused
    bands zero)."""
    idx = np.flatnonzero(mask)
    rng = np.random.default_rng(3)
    pick = rng.choice(idx, size=min(sample, len(idx)), replace=False)
    Y = sh_basis(normals.reshape(-1, 3)[pick])[:, :bands]
    C = observed.reshape(-1, 3)[pick]
    coeff = np.zeros((SH_BANDS, 3))
    coeff[:bands] = np.linalg.lstsq(Y, C, rcond=None)[0]              # albedo folded in
    shading = sh_basis(normals) @ coeff                               # T × T × 3
    # the albedo's absolute level is ambiguous with the light's: keep the photographs' level at median shading
    s_norm = shading / np.maximum(np.median(shading[mask], axis=0), 1e-6)
    albedo = observed / np.clip(s_norm, *limits)
    return np.clip(albedo, 0, 1), coeff


# ------------------------------------------------------------------------------------------- visibility
def texel_visibility(cam: Camera, pose: Pose, V: np.ndarray, F: np.ndarray, P: np.ndarray, cosang: np.ndarray,
                     scale: float = 0.5, margin: int = 2, tolerance: float = 1.0) -> np.ndarray:
    """Which surface points ``P`` a frame sees with no occluder within ``margin`` pixels (at ``scale``).

    A cheek point just behind the nose's silhouette is dropped, and so is one just beside it: blur, resampling
    and the last fraction of a millimetre of geometric error there mix the occluder's colour into the sample,
    and a blend that leans towards darker samples would print that as a seam. The allowance grows with the
    surface's obliquity, so a surface does not occlude itself across the window."""
    ras, _, _ = raster.render_view(cam, pose, V, F, scale)
    c = cam.scaled(scale) if scale != 1.0 else cam
    xy, z = c.project(pose.R, pose.t, P)
    h, w = ras.depth.shape
    depth = np.where(np.isfinite(ras.depth), ras.depth, np.float32(1e30)).astype(np.float32)
    k = 2 * margin + 1
    nearest = cv2.erode(depth, np.ones((k, k), np.uint8))
    inside = (xy[:, 0] >= 0) & (xy[:, 0] < w) & (xy[:, 1] >= 0) & (xy[:, 1] < h) & (z > 0)
    ix = np.clip(np.floor(xy[:, 0]).astype(np.int64), 0, w - 1)
    iy = np.clip(np.floor(xy[:, 1]).astype(np.int64), 0, h - 1)
    cs = np.clip(cosang, 0.2, 1.0)
    lateral = margin * np.sqrt(2.0) * z / c.f                  # the window's half-width on the surface, in mm
    allowance = tolerance + lateral * np.sqrt(1 - cs * cs) / cs
    return inside & (z <= nearest[iy, ix] + allowance)


# ------------------------------------------------------------------------------------------- the bake
def bake(mesh: topo.Mesh, cam: Camera, poses: dict[str, Pose], images: dict[str, np.ndarray], sharpness: dict[str, float],
         size: int = 2048, high_sigma: float = 2.0, log=lambda s: None) -> Baked:
    """``images`` are BGR uint8 frames keyed like ``poses`` (photometric frames only)."""
    F = mesh.triangles
    N = topo.vertex_normals(mesh.positions, F)
    ras = uv_raster(mesh, size)
    mask = ras.mask
    P = interpolate(ras, F, mesh.positions)
    Nt = interpolate(ras, F, N)
    Nt /= np.maximum(np.linalg.norm(Nt, axis=-1, keepdims=True), 1e-9)
    pm, nm = P[mask], Nt[mask]
    names = [n for n in images if n in poses]

    # per-frame samples and weights, kept only where the frame sees the texel
    samples, weights, where = {}, {}, {}
    for n in names:
        p = poses[n]
        xy, z = cam.project(p.R, p.t, pm)
        to_cam = p.centre[None] - pm
        dist = np.linalg.norm(to_cam, axis=1)
        cosang = (nm * to_cam).sum(1) / dist
        tv = texel_visibility(cam, p, mesh.positions, F, pm, cosang)
        border = np.minimum.reduce([xy[:, 0], cam.width - xy[:, 0], xy[:, 1], cam.height - xy[:, 1]])
        w = np.clip(cosang, 0, 1) ** 2 * (600.0 / dist) ** 2 * np.clip(border / 80.0, 0, 1) * sharpness.get(n, 1.0)
        w = np.where(tv & (cosang > 0.2) & (z > 0), w, 0.0)
        if not (w > 0).any():
            continue
        k = np.flatnonzero(w > 0)
        col = raster.sample(images[n], xy[k]) / 255.0
        col = srgb_to_linear(np.nan_to_num(col))[:, ::-1]               # BGR → RGB, linear
        samples[n], weights[n], where[n] = col.astype(np.float32), w[k].astype(np.float32), k
    names = list(samples)
    log(f"[bake] {len(names)} frames sampled")

    # exposure and white-balance gains: texels seen well by several frames tie the frames together
    npts = len(pm)
    wmax = max(float(weights[n].max()) for n in names)
    count = np.zeros(npts, int)
    for n in names:
        count[where[n][weights[n] > 0.15 * wmax]] += 1
    sel = np.flatnonzero(count >= 3)
    if len(sel) > 40000:
        sel = np.sort(np.random.default_rng(5).choice(sel, 40000, replace=False))
    dense_w = np.zeros((len(names), len(sel)), np.float32)
    dense_c = np.zeros((len(names), len(sel), 3), np.float32)
    for f, n in enumerate(names):
        pos = np.searchsorted(where[n], sel)
        hit = (pos < len(where[n])) & (where[n][np.minimum(pos, len(where[n]) - 1)] == sel)
        dense_w[f, hit] = weights[n][pos[hit]]
        dense_c[f, hit] = samples[n][pos[hit]]
    gains = np.ones((len(names), 3))
    for c in range(3):
        Cm = dense_c[:, :, c]
        Wm = dense_w * (Cm > 0.02) * (Cm < 0.95)
        # minimise Σ_t Σ_f w_f (g_f c_f - m_t)², with m_t the weighted mean; alternate (converges fast)
        g = np.ones(len(names))
        for _ in range(20):
            m = (Wm * g[:, None] * Cm).sum(0) / np.maximum(Wm.sum(0), 1e-9)
            num = (Wm * Cm * m[None]).sum(1) + 10.0
            den = (Wm * Cm * Cm).sum(1) + 10.0
            g = num / den
            g /= np.exp(np.mean(np.log(g)))
        gains[:, c] = g

    # two-band blend: pass 1, the low band (weighted power mean, exponent POWER); pass 2, the high band
    T = size
    POWER = -3.0
    flat = np.flatnonzero(mask.ravel())

    feather_px = max(4.0, 12.0 * T / 2048)

    def frame(k, n):
        img = np.zeros((T * T, 3), np.float32)
        img[flat[where[n]]] = samples[n] * gains[k][None].astype(np.float32)
        w = np.zeros(T * T, np.float32)
        w[flat[where[n]]] = weights[n]
        img, w = img.reshape(T, T, 3), w.reshape(T, T)
        # fade each frame out towards the edge of what it sees: occlusion edges (a nose's silhouette) are where
        # visibility is least certain, and a hard edge there would print a seam
        inside = (w > 0).astype(np.uint8)
        w = w * np.clip(cv2.distanceTransform(inside, cv2.DIST_L2, 5) / feather_px, 0, 1).astype(np.float32)
        wb = cv2.GaussianBlur(w, (0, 0), high_sigma)
        lowc = cv2.GaussianBlur(img * w[..., None], (0, 0), high_sigma) / np.maximum(wb, 1e-6)[..., None]
        return img, w, lowc

    acc = np.zeros((T, T, 3), np.float32)
    den = np.zeros((T, T), np.float32)
    for k, n in enumerate(names):
        _, w, lowc = frame(k, n)
        acc += w[..., None] * np.power(np.maximum(lowc, 1e-3), POWER)
        den += w
    seen = den > 0
    low = np.zeros_like(acc)               # texels no frame sees stay black (and outside the mask)
    low[seen] = np.power(acc[seen] / np.maximum(den[seen], 1e-9)[:, None], 1.0 / POWER)
    lum = lambda c: c @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    low_l = np.maximum(lum(low), 1e-4)
    best_w = np.zeros((T, T), np.float32)
    high = np.zeros((T, T, 3), np.float32)
    for k, n in enumerate(names):
        img, w, lowc = frame(k, n)
        w_hi = np.where(lum(lowc) / low_l < 1.12, w, 0)
        better = w_hi > best_w
        high[better] = (img - lowc)[better]
        best_w[better] = w_hi[better]
    cover = den
    observed = np.clip(low + high, 0, 1)

    # occlusion, delighting, priors
    ao_v = vertex_occlusion(mesh.positions, F, N)
    ao = interpolate(ras, F, ao_v)
    ao = np.where(mask, ao, 1.0)
    albedo, coeff = delight(observed, Nt, mask & seen)
    region = interpolate(ras, F, np.eye(len(topo.REGIONS))[mesh.region])
    rough_by_region = np.array([0.42, 0.5, 0.36, 0.52, 0.44, 0.52, 0.55])   # nose, eyes, lips, chin, forehead, cheeks, other
    spec_by_region = np.array([1.15, 0.9, 1.1, 1.0, 1.1, 1.0, 1.0])
    roughness = region @ rough_by_region
    specular = region @ spec_by_region

    def fill(a, w=None):
        return push_pull(a, (seen & mask).astype(np.float32) if w is None else w)
    out = Baked(T, fill(albedo).astype(np.float32), fill(observed).astype(np.float32), cover,
                push_pull(ao.astype(np.float32), mask.astype(np.float32)), push_pull(roughness.astype(np.float32), mask.astype(np.float32)),
                push_pull(specular.astype(np.float32), mask.astype(np.float32)), ao_v,
                {n: [round(float(x), 5) for x in gains[k]] for k, n in enumerate(names)}, coeff, mask)
    return out


# ------------------------------------------------------------------------------------------- normal maps
def vertex_tangents(V: np.ndarray, F: np.ndarray, uv: np.ndarray, N: np.ndarray) -> np.ndarray:
    """Per-vertex tangents (xyz, w handedness) from UV derivatives, orthogonalised against the normals."""
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    t0, t1, t2 = uv[F[:, 0]], uv[F[:, 1]], uv[F[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    d1, d2 = t1 - t0, t2 - t0
    r = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    r = np.where(np.abs(r) < 1e-12, 1e-12, r)
    sdir = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / r[:, None]
    tdir = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / r[:, None]
    tan, bit = np.zeros_like(V), np.zeros_like(V)
    for c in range(3):
        np.add.at(tan, F[:, c], sdir)
        np.add.at(bit, F[:, c], tdir)
    tan = tan - N * (N * tan).sum(1, keepdims=True)
    tan /= np.maximum(np.linalg.norm(tan, axis=1, keepdims=True), 1e-12)
    # glTF: bitangent = cross(normal, tangent) · w, pointing up the image (decreasing v)
    w = np.where((np.cross(N, tan) * -bit).sum(1) < 0, -1.0, 1.0)
    return np.column_stack([tan, w])


def normal_map(fine: topo.Mesh, coarse_positions: np.ndarray, coarse_triangles: np.ndarray, size: int) -> np.ndarray:
    """The fine surface's normals in the coarse mesh's tangent space, as an 8-bit RGB normal map (glTF: +y up in
    texture space, i.e. green = bitangent)."""
    Ff = fine.triangles
    Nf = topo.vertex_normals(fine.positions, Ff)
    rf = uv_raster(fine, size)
    nfine = interpolate(rf, Ff, Nf)
    cm = topo.Mesh(coarse_positions, coarse_triangles, fine.uvs[:len(coarse_positions)], fine.region[:len(coarse_positions)])
    Nc = topo.vertex_normals(cm.positions, cm.triangles)
    Tc = vertex_tangents(cm.positions, cm.triangles, cm.uvs, Nc)
    rc = uv_raster(cm, size)
    n = interpolate(rc, cm.triangles, Nc)
    t = interpolate(rc, cm.triangles, Tc[:, :3])
    w = interpolate(rc, cm.triangles, Tc[:, 3])
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-9)
    t = t - n * (n * t).sum(-1, keepdims=True)
    t /= np.maximum(np.linalg.norm(t, axis=-1, keepdims=True), 1e-9)
    b = np.cross(n, t) * np.sign(np.where(w == 0, 1, w))[..., None]
    nf = nfine / np.maximum(np.linalg.norm(nfine, axis=-1, keepdims=True), 1e-9)
    ts = np.stack([(nf * t).sum(-1), (nf * b).sum(-1), (nf * n).sum(-1)], axis=-1)
    mask = rf.mask & rc.mask
    ts[~mask] = (0, 0, 1)
    ts = push_pull(ts.astype(np.float32), mask.astype(np.float32))
    ts /= np.maximum(np.linalg.norm(ts, axis=-1, keepdims=True), 1e-9)
    # glTF normal textures: green is +bitangent where the bitangent points to decreasing v (up the image)
    rgb = np.clip((ts * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return rgb
