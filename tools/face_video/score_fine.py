"""How much of the fine skin a reconstruction shows: pores, furrows and wrinkles as shape, and freckles and mottling as colour.

    python tools/face_video/score_fine.py DIR NAME [NAME ...]          # DIR/NAME.json, NAME.png and, where there is one, NAME_relief.png

For films by studio.py, whose finest detail is known. Truth and model are drawn from the front and from 50 degrees to either side at 0.08
mm a pixel, laid over one another patch by patch (what a model is off by at large is score.py's business), and compared in
bands of size. `relief`: how much of the change of the surface's direction in that band is right: 1 is all of it, 0 is no better than
smooth skin, below 0 is worse than that. `like`: the correlation of the same. `colour`: the correlation of the skin's marks.
"""
import argparse
import json
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
from scipy.spatial import cKDTree

import studio
from score import score, surface

STEP, WIDE, HIGH = .08, 176, 184                       # mm a pixel; mm of face
TURNS = (0, -50, 50)
BANDS = {"0.2-0.5mm": (.08, .2), "0.5-1.2mm": (.2, .5), "1.2-3mm": (.5, 1.2), "3-6mm": (1.2, 2.4)}      # sigmas, mm


def draw(x, F, turn, tip):
    a = np.radians(turn)
    R = np.array([[np.cos(a), 0, -np.sin(a)], [0, 1, 0], [np.sin(a), 0, np.cos(a)]])       # rows: right, up, towards the eye
    q = (x - tip - [0, -8, -45]) @ R.T
    W, H = round(WIDE / STEP), round(HIGH / STEP)
    px, py, pz = q[:, 0] / STEP + W / 2, H / 2 - q[:, 1] / STEP, 1e5 - q[:, 2]
    tri, bu, bv, depth = np.empty((H, W), np.int32), np.empty((H, W), np.float32), np.empty((H, W), np.float32), np.empty((H, W), np.float32)
    studio.raster(px, py, pz, F, W, H, tri, bu, bv, depth)
    return R, tri, bu, bv, depth


def truth(dir):
    """Direction and colour of the true skin from each side, and where it is bare. Kept beside the film: it takes a while."""
    store = dir / "fine_truth.npz"
    if store.exists():
        return dict(np.load(store))
    said = json.loads((dir / "truth.json").read_text())
    studio.setup(SimpleNamespace(**said), 540, 960, 700.)
    s, z = studio.S, np.load(dir / "truth.npz")
    out = {}
    hair = cKDTree(z["strands"].reshape(-1, 3)[::3]) if "strands" in z else None
    for turn in TURNS:
        R, tri, bu, bv, depth = draw(s["V"], s["F"], turn, s["tip"])
        ys, xs = np.nonzero(tri >= 0)
        eye = s["tip"] + 1e5 * R[2]
        here, big, small, albedo, _ = studio.surface(xs, ys, tri, bu, bv, np.full_like(depth, .1), s["F"], s["V"], s["N"], s["Tu"], s["Tv"], s["uv"], s["colour"], s["bump"], s["spec"],
                                                     *s["fine"], *s["tones"], 1., eye)
        n, c, ok = np.zeros((*tri.shape, 3), np.float32), np.zeros(tri.shape, np.float32), np.zeros(tri.shape, bool)
        n[ys, xs] = small @ R.T
        c[ys, xs] = np.log(albedo @ [.11, .59, .3] + .01)
        d = here - s["tip"]
        bare = (big @ R[2] > .5) & (np.abs(d[:, 0]) < 72) & (d[:, 1] > -88) & (d[:, 1] < 78) & (d[:, 2] > -85)
        lids = (np.abs(np.abs(d[:, 0]) - 32) < 19) & (np.abs(d[:, 1] - 33) < 13)
        lips = (np.abs(d[:, 0]) < 28) & (d[:, 1] < -22) & (d[:, 1] > -44)
        bare &= ~lids & ~lips
        if hair is not None:
            bare[bare] = hair.query(here[bare], workers=-1)[0] > 5
        ok[ys, xs] = bare
        out |= {f"n{turn}": n.astype(np.float16), f"c{turn}": c.astype(np.float16), f"ok{turn}": ok}
    np.savez_compressed(store, **out)
    return out


def model(dir, name, z, tree, P, N):
    mesh = json.loads((dir / f"{name}.json").read_text())
    x = score(mesh["positions"], tree, P, N, z["tip"])[1]
    F, uv = np.array(mesh["triangles"]), np.array(mesh["uvs"])
    n = np.zeros_like(x)
    m = np.cross(x[F[:, 1]] - x[F[:, 0]], x[F[:, 2]] - x[F[:, 0]])
    for k in range(3):
        np.add.at(n, F[:, k], m)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    e1, e2, d1, d2 = x[F[:, 1]] - x[F[:, 0]], x[F[:, 2]] - x[F[:, 0]], uv[F[:, 1]] - uv[F[:, 0]], uv[F[:, 2]] - uv[F[:, 0]]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(abs(det) < 1e-12, 1e-12, det)[:, None]
    Tu, Tv = (e1 * d2[:, 1:] - e2 * d1[:, 1:]) / det, (e2 * d1[:, :1] - e1 * d2[:, :1]) / det
    image = cv2.imread(str(dir / f"{name}.png")).astype(np.float32)
    bumps = cv2.imread(str(dir / f"{name}_relief.png")) if (dir / f"{name}_relief.png").exists() else None
    out = {}
    for turn in TURNS:
        R, tri, bu, bv, _ = draw(x, F, turn, z["tip"])
        ys, xs = np.nonzero(tri >= 0)
        t, b, c = tri[ys, xs], bu[ys, xs][:, None], bv[ys, xs][:, None]
        mix = lambda a: (1 - b - c) * a[F[t, 0]] + b * a[F[t, 1]] + c * a[F[t, 2]]
        here, at = mix(n), mix(uv)
        here /= np.linalg.norm(here, axis=1, keepdims=True)
        grid = np.resize(np.arange(len(at)), (-(-len(at) // 4096), 4096))
        look = lambda im: cv2.remap(im, (at[grid, 0] * im.shape[1] - .5).astype(np.float32), (at[grid, 1] * im.shape[0] - .5).astype(np.float32), cv2.INTER_LINEAR).reshape(grid.size, -1)[:len(at)]
        if bumps is not None:
            v = look(bumps.astype(np.float32)[..., ::-1]) / 127.5 - 1
            v[:, 1] *= -1  # glTF's green runs against the texture's v
            T = Tu[t] - (Tu[t] * here).sum(1, keepdims=True) * here
            T /= np.linalg.norm(T, axis=1, keepdims=True)
            B = np.cross(here, T)
            B *= np.sign((B * Tv[t]).sum(1, keepdims=True))
            here = here * v[:, 2:] + T * v[:, :1] + B * v[:, 1:2]
            here /= np.linalg.norm(here, axis=1, keepdims=True)
        full, col, ok = np.zeros((*tri.shape, 3), np.float32), np.zeros(tri.shape, np.float32), np.zeros(tri.shape, bool)
        full[ys, xs] = here @ R.T
        grey = look(image) @ [.11, .59, .3] / 255
        col[ys, xs] = np.log(np.where(grey <= .04045, grey / 12.92, ((grey + .055) / 1.055) ** 2.4) + .01)
        ok[ys, xs] = True
        out[turn] = full, col, ok
    return out


def soften(a, ok, sigma):
    k = cv2.GaussianBlur(ok.astype(np.float32), (0, 0), sigma)
    b = cv2.GaussianBlur(a * (ok[..., None] if a.ndim == 3 else ok), (0, 0), sigma)
    return b / np.maximum(k, 1e-3)[..., None] if a.ndim == 3 else b / np.maximum(k, 1e-3)


def band(a, ok, lo, hi):
    return soften(a, ok, lo / STEP) - soften(a, ok, hi / STEP)


def settle(a, b, ok):
    """Where each patch of the truth `a` lies in `b`: a smooth field of shifts, in pixels."""
    P, R, G = round(13 / STEP), round(1.6 / STEP), round(6 / STEP)
    rows = []
    for y in range(P // 2 + R, a.shape[0] - P // 2 - R, G):
        for x in range(P // 2 + R, a.shape[1] - P // 2 - R, G):
            h = P // 2
            if ok[y - h:y + h, x - h:x + h].mean() < .6:
                continue
            r = cv2.matchTemplate(b[y - h - R:y + h + R, x - h - R:x + h + R], a[y - h:y + h, x - h:x + h], cv2.TM_CCOEFF_NORMED)
            _, best, _, (u, v) = cv2.minMaxLoc(r)
            if 0 < u < 2 * R and 0 < v < 2 * R and best > .15:
                sub = lambda l, c, g: (l - g) / (2 * (l - 2 * c + g) + 1e-12)
                rows.append((x, y, u - R + sub(r[v, u - 1], r[v, u], r[v, u + 1]), v - R + sub(r[v - 1, u], r[v, u], r[v + 1, u]), best))
    if len(rows) < 12:
        return None, None
    q = np.array(rows)
    tree = cKDTree(q[:, :2])
    gy, gx = np.mgrid[0:a.shape[0]:G, 0:a.shape[1]:G]
    d, i = tree.query(np.stack([gx.ravel(), gy.ravel()], 1), k=9)
    shift = np.stack([np.median(q[i, k], 1) for k in (2, 3)], -1).reshape(*gx.shape, 2)
    return cv2.resize(shift.astype(np.float32), None, fx=G, fy=G, interpolation=cv2.INTER_LINEAR)[:a.shape[0], :a.shape[1]], float(np.median(np.hypot(q[:, 2], q[:, 3]))) * STEP


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("dir", type=Path)
    p.add_argument("name", nargs="+")
    p.add_argument("--show", action="store_true", help="also write NAME_fine.jpg: truth above, model below")
    a = p.parse_args()
    T, z = truth(a.dir), np.load(a.dir / "truth.npz")
    P, N = surface(z["vertices"].astype(float), z["triangles"], z["tip"])
    tree = cKDTree(P)
    for name in a.name:
        made, sums, seen, slid = model(a.dir, name, z, tree, P, N), {k: np.zeros(7) for k in BANDS}, [], []
        for turn in TURNS:
            n, c, ok = T[f"n{turn}"].astype(np.float32), T[f"c{turn}"].astype(np.float32), T[f"ok{turn}"]
            m, d, have = made[turn]
            guide = lambda n, c, on: np.float32(band(c, on, .25, 1.6) + .6 * band(n, on, .25, 1.6)[..., 1])
            shift, much = settle(guide(n, c, ok), guide(m, d, have), ok & have)
            if shift is None:
                continue
            slid.append(much)
            gy, gx = np.mgrid[0:ok.shape[0], 0:ok.shape[1]].astype(np.float32)
            gx, gy = gx[:shift.shape[0], :shift.shape[1]] + shift[..., 0], gy[:shift.shape[0], :shift.shape[1]] + shift[..., 1]
            crop = lambda v: v[:gx.shape[0], :gx.shape[1]]
            n, c, ok = crop(n), crop(c), crop(ok)
            bands = {}
            for k, (lo, hi) in BANDS.items():
                M, D = (cv2.remap(np.float32(band(v, have, lo, hi)), gx, gy, cv2.INTER_LINEAR) for v in (m, d))
                H = cv2.remap(have.astype(np.float32), gx, gy, cv2.INTER_LINEAR)
                on = ok & (cv2.erode((H > .99).astype(np.uint8), np.ones((15, 15))) > 0)
                X, Y, C = band(n, ok, lo, hi)[on][:, :2], M[on][:, :2], band(c, ok, lo, hi)[on]
                sums[k] += [(X * Y).sum(), (X * X).sum(), (Y * Y).sum(), ((X - Y) ** 2).sum(), (C * D[on]).sum(), (C * C).sum(), (D[on] ** 2).sum()]
                bands[k] = on
            seen.append(on.sum() * STEP ** 2 / 100)
            if a.show and turn == 0:
                lamp = np.array([-.55, .45, .7]) / np.linalg.norm([-.55, .45, .7])
                shade = lambda v: np.clip(150 + 420 * (band(v, np.linalg.norm(v, axis=2) > .5, .1, 3) @ lamp), 0, 255)
                k = slice(round(.12 * n.shape[0]), round(.92 * n.shape[0]))
                cv2.imwrite(str(a.dir / f"{name}_fine.jpg"), np.hstack([shade(n)[k], cv2.remap(np.float32(shade(m)), gx, gy, cv2.INTER_LINEAR)[k]]))
        r = lambda v: round(float(v), 3)
        print(json.dumps({"mesh": name, "slid": r(np.mean(slid)) if slid else None, "cm2": r(sum(seen)),
                          **{k: {"relief": r(1 - v[3] / v[1]), "like": r(v[0] / np.sqrt(v[1] * v[2] + 1e-12)), "colour": r(v[4] / np.sqrt(v[5] * v[6] + 1e-12)), "strength": r(np.sqrt(v[6] / v[5]))} for k, v in sums.items() if v[1]}}), flush=True)


if __name__ == "__main__":
    main()
