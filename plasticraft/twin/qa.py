"""The evidence that says how far to trust a twin, and its grade.

Every capture is checked against things the reconstruction never used:

* **Hold-out photographs** (front, oblique, side): the twin, with its blended texture, is rendered into each
  hold-out camera and compared with the photograph (SSIM, and colour error after the hold-out's own exposure).
* **Parallax depth**, on the same hold-outs: a nearby capture frame is warped into the hold-out camera through
  the twin's surface. Where the surface is right the warp lines up with the photograph; a depth error moves it
  along a direction the geometry predicts, so dense optical flow measures the twin's depth error, per pixel, in
  millimetres, on a view the reconstruction never used (``parallax``). The flow across that direction, which no
  depth error can cause, measures the test's own noise.
* **Landmarks**: MediaPipe's landmarks found in each hold-out against the twin's landmark vertices projected
  there. Detector noise dominates (2 mm is typical), so this only guards against a gross misfit.
* **The check strip**: a second known length, measured in the twin's metric frame (``scale``).
* **Ground truth**, on the bench only: surface distance to the true head in the card's frame (no alignment
  fitted), per region, F-scores, completeness, and the scale a free similarity would have needed.

The grade (A, B or C) follows fixed thresholds, listed with the reasons that decided it.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import cv2
import numpy as np

from . import manifest, raster, topo
from .camera import Camera, Pose, umeyama
from .metrics import MeshDistance

CLINICAL = {  # landmark-vertex pairs on the canonical face (MediaPipe indices)
    "intercanthal_width (en–en)": (133, 362),
    "biocular_width (ex–ex)": (33, 263),
    "nasal_width (al–al)": (129, 358),
    "mouth_width (ch–ch)": (61, 291),
    "nasal_bridge_length (n–prn)": (168, 1),
    "nasal_tip_projection (sn–prn)": (2, 1),
    "lower_face_height (sn–gn)": (2, 152),
    "upper_lip_height (sn–sto)": (2, 13),
}

GRADES, AT_LEAST = manifest.GRADES, set(manifest.AT_LEAST)

GRADED_REGIONS = ("nose", "eyes", "lips", "chin")   # where the clinical measurements are taken
MIN_REGION_PIXELS = 200
PARALLAX_ANGLE_DEG = (12.0, 40.0, 25.0)   # usable separation between a hold-out and a source frame, and the target


def ssim(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> float:
    """Mean structural similarity (Gaussian window, σ = 1.5) of two grey images over a mask."""
    a, b = a.astype(np.float64), b.astype(np.float64)
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    blur = lambda x: cv2.GaussianBlur(x, (0, 0), 1.5)
    ma, mb = blur(a), blur(b)
    va, vb, cov = blur(a * a) - ma * ma, blur(b * b) - mb * mb, blur(a * b) - ma * mb
    s = ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))
    return float(s[mask].mean())


def render_textured(mesh: topo.Mesh, texture_bgr: np.ndarray, cam: Camera, pose: Pose):
    """The twin rendered into a camera with its baked texture: image (BGR uint8) and coverage mask."""
    ras, _, _ = raster.render_view(cam, pose, mesh.positions, mesh.triangles)
    m = ras.mask
    uv = np.zeros(m.shape + (2,), np.float32)
    tri = mesh.triangles[ras.tri[m]]
    b = ras.bary[m]
    uv[m] = sum(b[:, k, None] * mesh.uvs[tri[:, k]] for k in range(3))
    T = texture_bgr.shape[0]
    mx = (uv[..., 0] * T - 0.5).astype(np.float32)
    my = (uv[..., 1] * T - 0.5).astype(np.float32)
    img = cv2.remap(texture_bgr, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    img[~m] = 0
    return img, m


def choose_sources(hold: Pose, poses: dict[str, Pose], centre: np.ndarray, names, k: int = 2) -> list[tuple[str, float]]:
    """Capture frames to measure a hold-out's parallax against: about 25° away (enough parallax, still the same
    surface in view), and, when there are two, from different directions."""
    lo, hi, target = PARALLAX_ANGLE_DEG
    unit = lambda v: v / np.linalg.norm(v)
    d_h = unit(centre - hold.centre)
    cand = []
    for n in names:
        if n not in poses:
            continue
        d = unit(centre - poses[n].centre)
        a = float(np.degrees(np.arccos(np.clip(d @ d_h, -1, 1))))
        if lo <= a <= hi:
            cand.append((abs(a - target), n, a, d))
    chosen = []
    for _, n, a, d in sorted(cand, key=lambda c: c[:2]):
        if all(np.degrees(np.arccos(np.clip(d @ dc, -1, 1))) > 15 for _, _, dc in chosen):
            chosen.append((n, a, d))
        if len(chosen) == k:
            break
    return [(n, round(a, 2)) for n, a, _ in chosen]


def _local_normalise(gray: np.ndarray, valid: np.ndarray, sigma: float = 6.0):
    """Local mean and contrast removed inside ``valid`` (exposure, white balance and soft shading differ between
    photographs; texture does not). Returns uint8 for the flow, and the local standard deviation."""
    g = np.where(valid, gray.astype(np.float32), 0).astype(np.float32)
    wb = np.maximum(cv2.GaussianBlur(valid.astype(np.float32), (0, 0), sigma), 1e-3)
    mu = cv2.GaussianBlur(g, (0, 0), sigma) / wb
    d = np.where(valid, g - mu, 0).astype(np.float32)
    sd = np.sqrt(cv2.GaussianBlur(d * d, (0, 0), sigma) / wb)
    return np.clip(128 + 40 * d / np.maximum(sd, 2.0), 0, 255).astype(np.uint8), sd


def parallax(mesh: topo.Mesh, cam: Camera, pose: Pose, photo_gray: np.ndarray, sources: dict[str, tuple[Pose, np.ndarray]],
             erode: int = 15, min_gain: float = 0.5, fb_max: float = 0.5, min_texture: float = 1.5):
    """The twin's depth error along a hold-out camera's rays, measured by parallax against capture frames.

    Each source frame is warped into the hold-out camera through the twin's surface (hold-out pixel → surface
    point → source pixel). If the true surface lies δ mm further along the hold-out ray, the photograph shows
    what the warp shows at p + e·δ, where e (hold-out pixels per mm) is the source's epipolar motion per mm of
    depth carried back through the warp's Jacobian. Dense optical flow from the photograph to the warp, projected
    on e, gives δ; the flow across e, which no depth error can cause, gives the test's noise floor. Pixels need
    parallax (|e| ≥ ``min_gain``), texture, forward-backward-consistent flow, and an unoccluded source view.

    Returns the statistics (``offset`` is δ along the surface normal, positive where the twin stands proud of the
    photographed surface) and, for the evidence image, the offset map with its crop box; or (None, None)."""
    V, F = mesh.positions, mesh.triangles
    ras, _, _ = raster.render_view(cam, pose, V, F)
    m = ras.mask
    if m.sum() < 2000 or not sources:
        return None, None
    ys, xs = np.nonzero(m)
    pad = 24
    y0, y1 = max(int(ys.min()) - pad, 0), min(int(ys.max()) + pad + 1, m.shape[0])
    x0, x1 = max(int(xs.min()) - pad, 0), min(int(xs.max()) + pad + 1, m.shape[1])
    mc = m[y0:y1, x0:x1]
    shape = mc.shape
    inner = cv2.erode(mc.astype(np.uint8), np.ones((erode, erode), np.uint8)).astype(bool)
    py, px = np.nonzero(mc)
    tid = ras.tri[y0:y1, x0:x1][py, px]
    b = ras.bary[y0:y1, x0:x1][py, px].astype(np.float64)
    T = F[tid]
    X = b[:, 0, None] * V[T[:, 0]] + b[:, 1, None] * V[T[:, 1]] + b[:, 2, None] * V[T[:, 2]]
    ray = X - pose.centre
    ray /= np.linalg.norm(ray, axis=1, keepdims=True)
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
    normal = fn[tid]
    cos_n = np.abs((ray * normal).sum(1))
    hold = photo_gray[y0:y1, x0:x1]

    def image(v, fill=np.nan):
        out = np.full(shape, fill, np.float32)
        out[py, px] = v
        return out

    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    dis.setFinestScale(0)
    gx, gy = np.meshgrid(np.arange(shape[1], dtype=np.float32), np.arange(shape[0], dtype=np.float32))
    num, den = np.zeros(len(py)), np.zeros(len(py))
    perp_mm, used = [], []
    for name, (sp, sgray) in sources.items():
        u, z = cam.project(sp.R, sp.t, X)
        u1, _ = cam.project(sp.R, sp.t, X + ray)
        g = u1 - u                                            # source pixels per mm along the hold-out ray
        sras, _, _ = raster.render_view(cam, sp, V, F)
        hS, wS = sras.depth.shape
        ix, iy = np.floor(u[:, 0]).astype(np.int64), np.floor(u[:, 1]).astype(np.int64)
        inb = (ix >= 2) & (ix < wS - 2) & (iy >= 2) & (iy < hS - 2) & (z > 0)
        near = cv2.erode(np.where(np.isfinite(sras.depth), sras.depth, 1e30).astype(np.float32), np.ones((5, 5), np.uint8))
        to_s = sp.centre - X
        cos_s = np.clip(np.abs((normal * to_s).sum(1)) / np.linalg.norm(to_s, axis=1), 0.2, 1)
        allowance = 1.0 + 2 * np.sqrt(2) * z / cam.f * np.sqrt(1 - cos_s ** 2) / cos_s
        vis = np.zeros(len(u), bool)
        vis[inb] = z[inb] <= near[iy[inb], ix[inb]] + allowance[inb]
        warped = raster.sample(sgray, u)
        Ux, Uy = image(u[:, 0]), image(u[:, 1])
        a, bq = np.gradient(Ux, axis=1)[py, px], np.gradient(Ux, axis=0)[py, px]
        c, d = np.gradient(Uy, axis=1)[py, px], np.gradient(Uy, axis=0)[py, px]
        det = a * d - bq * c
        with np.errstate(divide="ignore", invalid="ignore"):
            ex = (d * g[:, 0] - bq * g[:, 1]) / det
            ey = (-c * g[:, 0] + a * g[:, 1]) / det
        ok = vis & np.isfinite(warped) & np.isfinite(ex) & np.isfinite(ey) & (det > 0.25) & (det < 4.0)
        region = np.zeros(shape, bool)
        region[py[ok], px[ok]] = True
        if region.sum() < 1000:
            continue
        Wn, _ = _local_normalise(image(np.where(ok, warped, 0), 0), region)
        Hn, Hsd = _local_normalise(hold, region)
        fw = dis.calc(Hn, Wn, None)                           # Hn(p) ≈ Wn(p + fw(p))
        bw = dis.calc(Wn, Hn, None)
        back = cv2.remap(bw, gx + fw[..., 0], gy + fw[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT,
                         borderValue=(1e3, 1e3))
        fb = np.linalg.norm(fw + back, axis=2)
        Fp = fw[py, px].astype(np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            e2 = ex * ex + ey * ey
            delta = (Fp[:, 0] * ex + Fp[:, 1] * ey) / e2
            perp = np.abs(Fp[:, 0] * ey - Fp[:, 1] * ex) / np.sqrt(e2)
        keep = ok & inner[py, px] & (e2 >= min_gain ** 2) & (fb[py, px] < fb_max) & (Hsd[py, px] >= min_texture)
        if keep.sum() < 500:
            continue
        num[keep] += (e2 * delta)[keep]
        den[keep] += e2[keep]
        perp_mm.append((perp / np.sqrt(e2) * cos_n)[keep])
        used.append({"frame": name, "pixels": int(keep.sum()),
                     "parallax_px_per_mm": round(float(np.median(np.sqrt(e2[keep]))), 3),
                     "across_px": round(float(np.median(perp[keep])), 4)})
    have = den > 0
    if have.sum() < 500:
        return None, None
    offset = np.where(have, num / np.maximum(den, 1e-12), np.nan) * cos_n
    o = offset[have]
    stats = {"sources": used, "pixels": int(have.sum()),
             "coverage": round(float(have.sum() / max(int(inner.sum()), 1)), 4),
             "error_median_mm": round(float(np.median(np.abs(o))), 4),
             "error_p90_mm": round(float(np.percentile(np.abs(o), 90)), 4),
             "offset_median_mm": round(float(np.median(o)), 4),
             "noise_floor_mm": round(float(np.median(np.concatenate(perp_mm))), 4)}
    # per region (the pixel's nearest vertex): a face-wide median must not hide a sunken nasal tip
    reg = mesh.region[T[np.arange(len(T)), np.argmax(b, axis=1)]]
    stats["regions"] = {}
    for i, rn in enumerate(topo.REGIONS):
        sel = have & (reg == i)
        if sel.sum() >= MIN_REGION_PIXELS:
            a = offset[sel]
            stats["regions"][rn] = {"pixels": int(sel.sum()), "error_median_mm": round(float(np.median(np.abs(a))), 4),
                                    "error_p90_mm": round(float(np.percentile(np.abs(a), 90)), 4),
                                    "offset_median_mm": round(float(np.median(a)), 4)}
    return stats, (image(offset), (y0, y1, x0, x1))


def _diverging(v: np.ndarray, limit: float) -> np.ndarray:
    """Signed values to BGR: blue below zero, light grey at zero, red above; NaN black."""
    t = np.clip(np.nan_to_num(v) / limit, -1, 1)[..., None]
    neg, mid, pos = np.array([192, 76, 59.0]), np.array([221, 221, 221.0]), np.array([38, 4, 180.0])
    out = np.where(t < 0, mid + (neg - mid) * -t, mid + (pos - mid) * t)
    out[~np.isfinite(v)] = 0
    return out.astype(np.uint8)


def holdouts(mesh: topo.Mesh, texture_bgr: np.ndarray, cam: Camera, poses: dict[str, Pose],
             photos: dict[str, np.ndarray], landmarks: dict[str, np.ndarray], views: dict[str, str], out_dir: Path,
             capture_names=(), capture_gray=None) -> dict:
    """Every hold-out's evidence. ``capture_gray(name)`` loads a capture frame (grey) for the parallax test,
    from among ``capture_names`` (the photometric frames)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    centre = mesh.positions.mean(0)
    N = topo.vertex_normals(mesh.positions, mesh.triangles)
    boundary = set(topo.boundary_vertices(topo.template().triangles).tolist())
    report = {}
    for name, photo in photos.items():
        if name not in poses:
            report[name] = {"view": views.get(name), "localised": False}
            continue
        p = poses[name]
        img, m = render_textured(mesh, texture_bgr, cam, p)
        inner = cv2.erode(m.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
        g1 = cv2.cvtColor(photo, cv2.COLOR_BGR2GRAY)
        g2 = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        r = {"view": views.get(name), "localised": True, "face_pixels": int(inner.sum())}
        if inner.any():
            ph, tw = photo[inner].astype(np.float64), img[inner].astype(np.float64)
            # the hold-out has its own exposure and white balance: one gain per channel, then the residual
            gain = np.median(ph, axis=0) / np.maximum(np.median(tw, axis=0), 1.0)
            r.update({"ssim": round(ssim(g1, g2, inner), 4),
                      "exposure_gain_bgr": [round(float(x), 4) for x in gain],
                      "mean_abs_colour": round(float(np.abs(ph - tw * gain).mean()), 3),
                      "mean_abs_colour_raw": round(float(np.abs(ph - tw).mean()), 3)})
        depth_map = None
        if capture_gray is not None:
            chosen = choose_sources(p, poses, centre, capture_names)
            src = {n: (poses[n], capture_gray(n)) for n, _ in chosen}
            px_stats, depth_map = parallax(mesh, cam, p, g1, src)
            if px_stats:
                angle = dict(chosen)
                for u in px_stats["sources"]:
                    u["angle_deg"] = angle[u["frame"]]
            r["parallax"] = px_stats
        if name in landmarks:
            vis = raster.visible(cam, p, mesh.positions, mesh.triangles, tolerance=1.0, normals=N, max_angle=60)
            ids = np.array([i for i in range(468) if vis[i] and i not in boundary])
            if len(ids):
                xy, z = cam.project(p.R, p.t, mesh.positions[ids])
                e_px = np.linalg.norm(xy - landmarks[name][ids], axis=1)
                e_mm = e_px * z / cam.f
                r.update({"landmarks": int(len(ids)), "landmark_median_px": round(float(np.median(e_px)), 3),
                          "landmark_median_mm": round(float(np.median(e_mm)), 3),
                          "landmark_p90_mm": round(float(np.percentile(e_mm, 90)), 3)})
        # the evidence image: photograph | twin | difference (after the hold-out's own exposure gain, as reported)
        g_bgr = np.asarray(r.get("exposure_gain_bgr", [1.0, 1.0, 1.0]), dtype=np.float64)
        diff = np.abs(photo.astype(np.float64) - img.astype(np.float64) * g_bgr).mean(axis=2)
        heat = cv2.applyColorMap(np.clip(diff * 4, 0, 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
        heat[~inner] = (photo[~inner] * 0.35).astype(np.uint8)
        twin = img.copy()
        twin[~m] = (photo[~m] * 0.35).astype(np.uint8)
        depth = (photo * 0.35).astype(np.uint8)
        if depth_map is not None:
            dm, (a0, a1, b0, b1) = depth_map
            sub = depth[a0:a1, b0:b1]
            col = _diverging(dm, 1.0)
            have = np.isfinite(dm)
            sub[have] = col[have]
        ys, xs = np.nonzero(m)
        if len(ys):
            pad = 40
            y0, y1 = max(ys.min() - pad, 0), min(ys.max() + pad, photo.shape[0])
            x0, x1 = max(xs.min() - pad, 0), min(xs.max() + pad, photo.shape[1])
            panel = np.hstack([photo[y0:y1, x0:x1], twin[y0:y1, x0:x1], heat[y0:y1, x0:x1], depth[y0:y1, x0:x1]])
            scale = min(1.0, 3200 / panel.shape[1])
            panel = cv2.resize(panel, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
            fn = f"holdout_{views.get(name) or Path(name).stem}.jpg"
            if not cv2.imwrite(str(out_dir / fn), panel, [cv2.IMWRITE_JPEG_QUALITY, 88]):
                raise OSError("could not write hold-out evidence")
            r["evidence"] = f"qa/{fn}"
        report[name] = r
    return report


def clinical_distances(V: np.ndarray) -> dict:
    return {k: round(float(np.linalg.norm(V[a] - V[b])), 3) for k, (a, b) in CLINICAL.items()}


def bench(mesh: topo.Mesh, truth_dir: Path, card_corners_mm: np.ndarray, measured: np.ndarray | None = None) -> dict:
    """Accuracy against the bench's ground truth, in the card's frame (the twin's own frame: nothing fitted)."""
    t = json.loads((truth_dir / "truth.json").read_text())
    h = np.load(truth_dir / "head.npz")
    Cw = np.asarray(t["scale_card"]["corners_world_mm"])
    s_g, R_g, t_g = umeyama(Cw, card_corners_mm)
    GTV = s_g * h["positions"] @ R_g.T + t_g
    gt = MeshDistance(GTV, h["triangles"])
    V = mesh.positions
    d, closest, _ = gt.query(V)
    out = {"frame": "scale-card frame; no alignment fitted",
           "accuracy_mm": _stats(d),
           "regions_mm": {r: _stats(d[mesh.region == i]) for i, r in enumerate(topo.REGIONS) if (mesh.region == i).any()}}
    if measured is not None and measured.any():
        out["measured_vertices_mm"] = _stats(d[measured])
        out["inferred_vertices_mm"] = _stats(d[~measured]) if (~measured).any() else None
    # completeness: ground-truth surface inside the twin's footprint, reached by the twin
    twin = MeshDistance(V, mesh.triangles)
    dg, _, tri = twin.query(GTV)
    bnd = np.zeros(len(V), bool)
    bnd[topo.boundary_vertices(mesh.triangles)] = True
    inside = (dg < 5.0) & ~bnd[mesh.triangles[tri]].any(axis=1)
    out["reference_support"] = {"definition": "reference vertices under 5 mm from a non-boundary face triangle",
                                "included": int(inside.sum()), "total_head_vertices": int(len(dg))}
    out["completeness_mm"] = _stats(dg[inside]) if inside.any() else None
    out["chamfer_mm"] = round(float(0.5 * (d.mean() + dg[inside].mean())), 4) if inside.any() else None
    out["precision"], out["recall_in_footprint"], out["f_score"] = {}, {}, {}
    for tol in (0.5, 1.0, 2.0):
        key = f"{tol}mm"
        precision = float((d < tol).mean())
        recall = float((dg[inside] < tol).mean()) if inside.any() else None
        out["precision"][key] = round(precision, 4)
        out["recall_in_footprint"][key] = None if recall is None else round(recall, 4)
        out["f_score"][key] = None if recall is None else round(
            2 * precision * recall / max(precision + recall, 1e-12), 4)
    s, _, _ = umeyama(V, closest)
    out["implied_scale_error_percent"] = round(100 * (1 / s - 1), 4)
    # distances on the twin against the same points on the true surface
    cd_twin = clinical_distances(V)
    cd_gt = clinical_distances(closest)
    out["surface_chord_residuals_mm"] = {k: {"twin": cd_twin[k], "nearest_surface": cd_gt[k],
                                        "error": round(cd_twin[k] - cd_gt[k], 3)} for k in CLINICAL}
    # the nose tip: the most prominent point along the true head's forward axis, on each surface
    fwd = R_g @ np.array([0, 0, 1.0])
    region_nose = mesh.region == topo.REGIONS.index("nose")
    tip_twin = V[region_nose][np.argmax(V[region_nose] @ fwd)]
    tip_gt = s_g * np.asarray(t["landmarks_mm"]["tip"]) @ R_g.T + t_g
    out["pronasale_error_mm"] = round(float(np.linalg.norm(tip_twin - tip_gt)), 3)
    return out


def repeatability(twins: list[dict], iterations: int = 4) -> dict:
    """The spread between repeat twins of one face (the protocol's three captures on one visit).

    ``twins``: dicts with ``name``, ``V`` (vertices, mm), ``F``, ``provenance`` (0 measured, 1 inferred) and
    ``region``; one topology for all. The twins are aligned rigidly (no scaling: scale is part of what is compared)
    to their mean shape, on the vertices measured in every twin away from the border (generalised Procrustes).

    Reported:
    * ``surface_mm``: symmetric point-to-surface distance between every pair of twins: how far the surfaces disagree;
    * ``vertex_mm``: each vertex's RMS distance from its mean position: the stricter figure for landmark-based
      measurements, since it also counts a point sliding along the surface;
    * ``clinical_distances_mm``: each clinical distance on every twin, with its SD and range;
    * ``scale_spread_percent``: the spread of each twin's scale against the mean shape (a similarity fitted on the
      aligned vertices): how well the printed card fixed the size, apart from shape.
    """
    if len(twins) < 2:
        raise ValueError("repeatability needs at least two twins")
    F = twins[0]["F"]
    if any(t["V"].shape != twins[0]["V"].shape or not np.array_equal(t["F"], F) for t in twins):
        raise ValueError("the twins do not share one topology")
    border = np.zeros(len(twins[0]["V"]), bool)
    border[topo.boundary_vertices(F)] = True
    # four rings in from the border: the band where a fitted template meets nothing measured
    for _ in range(4):
        border[np.unique(F[border[F].any(axis=1)])] = True
    use = ~border & np.all([np.asarray(t["provenance"]) == 0 for t in twins], axis=0)
    if use.sum() < 100:
        raise ValueError("too few common measured vertices for repeatability")
    if not all(np.isfinite(t["V"]).all() for t in twins):
        raise ValueError("non-finite repeat geometry")
    Vs = [np.asarray(t["V"], dtype=np.float64) for t in twins]
    mean = Vs[0]
    for _ in range(iterations):
        aligned = []
        for V in Vs:
            _, R, tr = umeyama(V[use], mean[use], scale=False)
            aligned.append(V @ R.T + tr)
        mean = np.mean(aligned, axis=0)
    Vs = aligned
    spread = np.sqrt(np.mean([((V - mean) ** 2).sum(axis=1) for V in Vs], axis=0))
    pair = []
    measured_faces = F[use[F].all(axis=1)]
    if not len(measured_faces):
        raise ValueError("no common measured triangles")
    surfaces = [MeshDistance(V, measured_faces) for V in Vs]
    # Query only vertices on that common surface: a measured vertex whose every triangle has an inferred corner
    # would be scored against some distant measured patch, a gap in the mask rather than disagreement.
    on_surface = np.zeros(len(use), bool)
    on_surface[np.unique(measured_faces)] = True
    for i in range(len(Vs)):
        for j in range(i + 1, len(Vs)):
            dij, _, _ = surfaces[j].query(Vs[i][on_surface])
            dji, _, _ = surfaces[i].query(Vs[j][on_surface])
            pair.append({"twins": [twins[i]["name"], twins[j]["name"]], **_stats(np.concatenate([dij, dji]))})
    surface = np.concatenate([[p["median"]] for p in pair])
    region = np.asarray(twins[0]["region"])
    cds = [measurements(V, np.asarray(t["provenance"]), np.asarray(t.get("confidence", np.zeros(len(V)))),
                        t.get("grade", {}), apex=t.get("apex_evidence"))["clinical_distances_mm"] for V, t in zip(Vs, twins)]
    scales = np.array([umeyama(V[use], mean[use], scale=True)[0] for V in Vs])
    return {
        "twins": [t["name"] for t in twins],
        "frame": "rigid alignment to the twins' mean shape on vertices measured in every twin; no scaling",
        "aligned_vertices": int(use.sum()),
        "surface_mm": {"pairs": pair, "median_of_pair_medians": round(float(np.median(surface)), 4)},
        "vertex_mm": _stats(spread[use]),
        "regions_vertex_mm": {r: _stats(spread[use & (region == i)]) for i, r in enumerate(topo.REGIONS)
                              if (use & (region == i)).any()},
        "clinical_distances_mm": {k: {"values": [c[k] for c in cds], "mean": round(float(np.mean([c[k] for c in cds])), 3),
                                      "sd": round(float(np.std([c[k] for c in cds], ddof=1)), 3),
                                      "range": round(float(np.ptp([c[k] for c in cds])), 3)} for k in CLINICAL if all(k in c for c in cds)},
        "scale_spread_percent": round(float(100 * np.std(scales, ddof=1) / scales.mean()), 4),
    }


def _stats(d: np.ndarray) -> dict:
    return {"median": round(float(np.median(d)), 4), "mean": round(float(d.mean()), 4),
            "p90": round(float(np.percentile(d, 90)), 4), "p95": round(float(np.percentile(d, 95)), 4),
            "max": round(float(d.max()), 4), "n": int(len(d))}



# Protocol tolerances, not clinical cut-offs. The camera is expressed in the
# fitted face frame, not in phone coordinates or the tilted scale-card frame.
YAW_BANDS = {"front": (0, 20), "oblique": (25, 59), "side": (60, 100)}
LANDMARK_VIEWS = ("front", "oblique")   # hold-outs whose landmark error is graded (see grade)
MIN_CONFIDENCE = 0.5


def verify_views(held: dict, poses: dict, similarity: tuple, qc: dict) -> None:
    _, rotation, origin = similarity
    for name, h in held.items():
        reasons = list(qc[name].flags)
        if name not in poses:
            reasons.append("camera not localised")
        else:
            x, y, z = (poses[name].centre - origin) @ rotation
            yaw = float(np.degrees(np.arctan2(x, z)))
            pitch = float(np.degrees(np.arctan2(y, np.hypot(x, z))))
            h.update(yaw_deg=round(yaw, 2), pitch_deg=round(pitch, 2))
            lo, hi = YAW_BANDS[h["view"]]
            if not lo <= abs(yaw) <= hi or not abs(pitch) <= 30:
                reasons.append("camera outside the declared view")
        h["rejection_reasons"] = reasons


def apex_evidence(refined, similarity, layout: dict) -> dict:
    """Conservative local veto. The template's vertex 1 need not be the anterior extreme.

    The 3 mm neighbourhood and 70 degree profile targets are engineering guards,
    not an uncertainty interval or validated diagnostic cut-offs.
    """
    mesh = refined.mesh
    nose = np.flatnonzero(mesh.region == topo.REGIONS.index("nose"))
    vertex = int(nose[(mesh.positions[nose] @ similarity[1][:, 2]).argmax()])
    distance = np.linalg.norm(mesh.positions[nose] - mesh.positions[vertex], axis=1)
    patch = nose[distance <= 3.]
    direct = refined.measured & np.isfinite(refined.confidence) & (refined.confidence >= MIN_CONFIDENCE)
    share = float(direct[patch].mean())
    reasons, retakes = [], []
    for sign, side in [(-1, "right"), (1, "left")]:
        if not any(sign * y >= 70 for y, _ in layout["rings"]["low"]["views_deg"]):
            reasons.append(f"missing low {side} profile")
            retakes.append({"ring": "low", "yaw_deg": sign * 78, "pitch_deg": -16})
    if not direct[vertex]:
        reasons.append("anterior extreme is inferred or has low confidence")
    if not direct[1]:
        reasons.append("template tip is inferred or has low confidence")
    if share < 0.5:
        reasons.append("insufficient direct support in the 3 mm tip neighbourhood")
    return {"ok": not reasons, "reasons": reasons, "retakes": retakes, "extreme_vertex": vertex,
            "radius_mm": 3.0, "local_vertices": len(patch), "supported_fraction": round(share, 6),
            "extreme_supported": bool(direct[vertex]), "template_tip_supported": bool(direct[1])}


def measurements(V, provenance, confidence, grade, *, apex=None) -> dict:
    """Only report template landmark chords with two independently supported endpoints."""
    distances, blocked = {}, {}
    for name, (a, b) in CLINICAL.items():
        ids = [a, b]
        if grade.get("grade") != "A":
            reason = "grade A required"
        elif 1 in (a, b) and apex is not None and apex.get("ok") is not True:
            reason = "insufficient nasal apex evidence"
        elif not np.all(provenance[ids] == 0):
            reason = "inferred endpoint"
        elif not np.all((confidence[ids] >= MIN_CONFIDENCE) & (confidence[ids] <= 1)):
            reason = "insufficient endpoint confidence"
        else:
            dist = float(np.linalg.norm(V[a] - V[b]))
            if np.isfinite(dist) and dist > 0:
                distances[name] = round(dist, 3)
                continue
            reason = "invalid geometry"
        blocked[name] = reason
    return {"clinical_distances_mm": distances, "withheld_distances": blocked,
            "measurement_policy": {"grade": "A", "min_confidence": MIN_CONFIDENCE,
                                   "geometry": "3D straight chords between template proxies. The sn–prn chord is "
                                               "not a perpendicular projection. Research use only."}}


def grade(check: dict, holdout: dict, measured_fraction: float, registered_fraction: float, *,
          coverage: dict | None = None) -> dict:
    """Use the worst eligible view. A missing or rejected required observation fails closed."""
    def valid(x, lo=0, hi=math.inf):
        return isinstance(x, (int, float, np.number)) and not isinstance(x, bool) and math.isfinite(x) and lo <= x <= hi

    def worst(values, *, similarity=False):
        if not values or not all(valid(v, -1, 1) if similarity else valid(v) for v in values):
            return None
        return min(values) if similarity else max(values)

    required = set(manifest.HOLDOUT_VIEWS)
    by_view = {h.get("view"): h for h in holdout.values()}
    missing = []
    for view in sorted(required):
        h = by_view.get(view, {})
        if h.get("localised") is not True or h.get("rejection_reasons"):
            missing.append(view)
    complete = len(holdout) == len(required) and set(by_view) == required and not missing
    hs = list(holdout.values()) if complete else []
    # The landmark check guards the template's landmark vertices against a gross misfit. It is required on the
    # front and oblique hold-outs. At a profile the detector guesses (on the bench, where it answered at all: a 5 mm
    # median and a 14 mm 90th percentile on a twin whose profile depth error was 0.06 mm), so the side's landmark
    # error is reported but not graded; its parallax depth and SSIM grade the profile.
    lm = [h.get("landmark_median_mm") for h in hs if h["view"] in LANDMARK_VIEWS]
    scores = [h.get("ssim") for h in hs]
    depths = [h.get("parallax") or {} for h in hs]
    depth = [d.get("error_median_mm") if valid(d.get("pixels"), 500) else None for d in depths]
    regions = {}
    for name in GRADED_REGIONS:
        values = [d["regions"][name] for d in depths if name in (d.get("regions") or {})]
        regions[name] = worst([v.get("error_p90_mm") if valid(v.get("pixels"), MIN_REGION_PIXELS)
                               else None for v in values])
    where = max(regions, key=regions.get) if all(v is not None for v in regions.values()) else None
    error = check.get("error_mm")
    actual, expected = check.get("measured_mm"), check.get("expected_mm")
    strip_ok = (valid(error, -math.inf) and valid(actual) and valid(expected) and expected > 0 and actual > 0
                and abs((actual - expected) - error) <= 0.00011)
    facts = {"check_error_mm": abs(error) if strip_ok else None,
             "holdout_depth_mm": worst(depth), "holdout_region_p90_mm": regions.get(where),
             "holdout_ssim": worst(scores, similarity=True), "holdout_landmark_mm": worst(lm),
             "measured_fraction": measured_fraction if valid(measured_fraction, 0, 1) else None,
             "registered_fraction": registered_fraction if valid(registered_fraction, 0, 1) else None}
    # Retain full precision at thresholds so a failed limit cannot round into a pass.
    facts = {k: float(v) if v is not None else None for k, v in facts.items()}
    result = {"grade": "C", "facts": facts, "worst_region": where,
              "limits": {g: dict(GRADES[g]) for g in ("A", "B")}, "at_least": sorted(AT_LEAST), "reasons": []}
    if coverage is not None and coverage.get("ok") is not True:
        result["reasons"].append("grade C: insufficient solved training camera coverage")
        return result
    if not complete:
        result["reasons"].append("invalid or missing hold-outs: " + (", ".join(missing) or "view labels"))
    for g in ("A", "B"):
        fails = []
        for key, limit in GRADES[g].items():
            value = facts[key]
            if value is None:
                fails.append(f"{key}: not available")
            elif (value < limit) if key in AT_LEAST else (value > limit):
                fails.append(f"{key} {value:.6g} (limit {limit})")
        if not fails:
            result["grade"] = g
            result["reasons"].append(f"all grade {g} limits met")
            return result
        result["reasons"].append(f"below {g}: " + ", ".join(fails))
    result["reasons"].append("grade C: viewing only")
    return result
