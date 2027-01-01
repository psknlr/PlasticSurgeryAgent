"""How good a reconstruction is from the side: the line of the profile, the shape beside it, and the skin and ears seen there.

    python tools/face_video/score_profile.py DIR NAME [NAME ...]       # DIR/NAME.json, NAME.png, NAME_head.json and NAME_head.png

`line`: millimetres between the true profile and the model's, both as outlines seen exactly from the side, without hair, in parts from
the forehead to the throat. `shape`: millimetres from the true skin to the model's surface, for skin that faces sideways. For films by studio.py also
`skin`: face and head drawn from 90 degrees on either side against the true colours where no hair grows, for the face's own surface and for what is
`beside` it (ears, temples, jaw, neck): `marks`, the correlation of marks of 0.5 to 3 mm; `patches`, how uneven the tone is that should be
even, in percent.
"""
import argparse
import json
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
from scipy.spatial import cKDTree

from score import score, similarity, surface
from score_sides import scatter

# Landmarks between which a part of the profile lies, top to bottom.
PARTS = {"forehead": (10, 9), "bridge": (9, 195), "tip": (195, 2), "lips": (2, 18), "chin": (18, 152)}
STEP = .1
SIDE, TALL, DEEP = .1, 210, 190                          # of the pictures from the side: mm a pixel, mm high, mm deep


def outline(meshes, tip):
    """Which squares of STEP mm the solid covers, from the side: rows down from 110 mm above the tip of the nose, columns from 130 mm behind it."""
    im = np.zeros((round(230 / STEP), round(160 / STEP)), np.uint8)
    for x, F in meshes:
        q = np.stack([(x[:, 2] - tip[2] + 130) / STEP, (tip[1] + 110 - x[:, 1]) / STEP], 1)
        for t in np.round(q[F] * 16).astype(np.int32):
            cv2.fillConvexPoly(im, t, 1, shift=4)
    return im


def edge(im):
    """The front and lower border of it, as points."""
    lines, _ = cv2.findContours(im, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(lines, key=len)[:, 0].astype(float)
    h, w = im.shape
    return c[(c[:, 0] > 2) & (c[:, 0] < w - 3) & (c[:, 1] > 2) & (c[:, 1] < h - 3)]


def line(true, mine, marks, tip):
    a, b = edge(true), edge(mine)
    far = cKDTree(b).query(a)[0] * STEP
    y, z = tip[1] + 110 - a[:, 1] * STEP, tip[2] - 130 + a[:, 0] * STEP
    front = z > marks[152][2] - 42                       # the back of the head is no part of it
    out = {}
    for part, (up, low) in PARTS.items():
        on = front & (y < marks[up][1]) & (y >= marks[low][1]) & (z > tip[2] - 75)
        out[part] = round(float(far[on].mean()), 3)
    under = front & (y < marks[152][1])                  # from the chin back to the throat and down it
    out["under"] = round(float(far[under].mean()), 3)
    face = front & (y < marks[10][1]) & (y >= marks[152][1]) & (z > tip[2] - 75)
    return {"all": round(float(far[face].mean()), 3), "worst": round(float(np.quantile(far[face], .95)), 3), **out}


def sideways(Q, M, tip, marks):
    d = Q - tip
    x, y = np.abs(d[:, 0]), d[:, 1]
    mouth, chin = marks[13][1] - tip[1], marks[152][1] - tip[1]
    out = M[:, 0] * np.sign(d[:, 0])                     # the scan has the inside of its mouth as well
    side = out > .5
    return {
        "nose": side & (x < 19) & (y > -14) & (y < 42) & (d[:, 2] > -32),
        "mouth": side & (x < 32) & (y > chin + 12) & (y < -14) & (d[:, 2] > -40),
        "cheek": side & (x > 30) & (d[:, 2] > -85) & (y > mouth) & (y < 40),
        "jaw": (x > 22) & (y < mouth) & (y > chin - 14) & (d[:, 2] > -110) & (out > .35),
        "ears": (x > 76) & (y > -38) & (y < 58) & (d[:, 2] > -165) & (d[:, 2] < -88) & (M[:, 0] * np.sign(d[:, 0]) + .6 * M[:, 2] > .15),
        "neck": (y < -62) & (y > -125) & (d[:, 2] < -75) & (x < 75) & (M[:, 2] > -.35) & (M[:, 1] > -.9),
    }


def draw(x, F, sign, tip, back=0.):
    """Orthographic, from the side of `sign`; 0.1 mm a pixel, the tip of the nose 15 mm from the edge."""
    import studio

    W, H = round(DEEP / SIDE), round(TALL / SIDE)
    q = x - tip
    px = W - (15 - q[:, 2]) / SIDE if sign < 0 else (15 - q[:, 2]) / SIDE
    tri, bu, bv, depth = np.empty((H, W), np.int32), np.empty((H, W), np.float32), np.empty((H, W), np.float32), np.empty((H, W), np.float32)
    studio.raster(px, (85 - q[:, 1]) / SIDE, 1e4 - sign * q[:, 0] - back, F, W, H, tri, bu, bv, depth)
    return tri, bu, bv, depth


def truth(dir, z):
    """The true colours from both sides, and where the skin is bare. Kept beside the film."""
    store = dir / "profile_truth.npz"
    if store.exists():
        return dict(np.load(store))
    import studio

    studio.setup(SimpleNamespace(**json.loads((dir / "truth.json").read_text())), 540, 960, 700.)
    s, out = studio.S, {}
    hair = cKDTree(z["strands"].reshape(-1, 3)[::3]) if "strands" in z else None
    for sign in (1, -1):
        tri, bu, bv, depth = draw(s["V"], s["F"], sign, s["tip"])
        ys, xs = np.nonzero(tri >= 0)
        here, big, _, albedo, _ = studio.surface(xs, ys, tri, bu, bv, np.full_like(depth, .1), s["F"], s["V"], s["N"], s["Tu"], s["Tv"], s["uv"], s["colour"], s["bump"], s["spec"],
                                                 *s["fine"], *s["tones"], 1., s["tip"] + np.array([sign * 1e5, 0, 0]))
        d = here - s["tip"]
        bare = (big[:, 0] * sign > .45) & (d[:, 1] > -112) & (d[:, 1] < 70) & (d[:, 2] > -168)
        bare &= ~((np.abs(np.abs(d[:, 0]) - 32) < 24) & (np.abs(d[:, 1] - 36) < 20)) & ~((np.abs(d[:, 0]) < 28) & (d[:, 1] < -20) & (d[:, 1] > -46))
        if hair is not None:
            bare[bare] = hair.query(here[bare], workers=-1)[0] > 6
        c, ok = np.zeros(tri.shape, np.float32), np.zeros(tri.shape, bool)
        c[ys, xs], ok[ys, xs] = np.log(albedo @ [.11, .59, .3] + .01), bare
        out |= {f"c{sign}": c.astype(np.float16), f"ok{sign}": ok}
    np.savez_compressed(store, **out)
    return out


def picture(dir, name, x, head, sign, tip):
    """The model from one side, as the page draws it: log of its lightness, and which part shows (1 face, 2 head)."""
    mesh = json.loads((dir / f"{name}.json").read_text())
    F, uv, skin = np.array(mesh["triangles"]), np.array(mesh["uvs"]), cv2.imread(str(dir / f"{name}.png")).astype(np.float32)
    dark = lambda g: np.where(g <= .04045, g / 12.92, ((g + .055) / 1.055) ** 2.4)
    out, which, near = None, None, None
    H, G, cuv, colour, grain = head
    for k, (p, T, back) in enumerate([(H, G, 0.), (x, F, 0.)]):
        tri, bu, bv, depth = draw(p, T, sign, tip, back)
        if out is None:
            out, which, near = np.zeros(tri.shape, np.float32), np.zeros(tri.shape, np.uint8), np.full(tri.shape, np.inf, np.float32)
        ys, xs = np.nonzero((tri >= 0) & (depth < near + (1.2 if k else 0)))        # over its last centimetre the face lies on the head
        t, b, c = tri[ys, xs], bu[ys, xs][:, None], bv[ys, xs][:, None]
        mix = lambda a: (1 - b - c) * a[T[t, 0]] + b * a[T[t, 1]] + c * a[T[t, 2]]
        at, im = mix(uv if k else cuv), skin if k else grain
        if not k:                                        # a picture that repeats by mirroring
            at = 1 - np.abs(1 - np.mod(at, 2))
        grid = np.resize(np.arange(len(at)), (-(-len(at) // 4096), 4096))
        rgb = cv2.remap(im, (at[grid, 0] * im.shape[1] - .5).astype(np.float32), (at[grid, 1] * im.shape[0] - .5).astype(np.float32), cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_REPLICATE).reshape(-1, 3)[:len(at)] / 255
        lin = dark(rgb) if k else dark(rgb) * mix(colour)[:, ::-1]
        out[ys, xs], which[ys, xs], near[ys, xs] = np.log(lin @ [.11, .59, .3] + .01), 2 - k, depth[ys, xs]
    return out, which


def skin(dir, name, x, head, T, tip, show=False):
    import score_fine as fine

    fine.STEP = SIDE
    sums = {k: np.zeros(3) for k in ("face", "beside", "ears")}
    flat = {k: [] for k in sums}
    for sign in (1, -1):
        c, ok = T[f"c{sign}"].astype(np.float32), T[f"ok{sign}"]
        m, which = picture(dir, name, x, head, sign, tip)
        have = which > 0
        shift, _ = fine.settle(np.float32(fine.band(c, ok, .3, 1.6)), np.float32(fine.band(m, have, .3, 1.6)), ok & have)
        gy, gx = np.mgrid[0:ok.shape[0], 0:ok.shape[1]].astype(np.float32)
        if shift is not None:
            gx, gy = gx[:shift.shape[0], :shift.shape[1]] + shift[..., 0], gy[:shift.shape[0], :shift.shape[1]] + shift[..., 1]
        crop, move = lambda v: v[:gx.shape[0], :gx.shape[1]], lambda v: cv2.remap(np.float32(v), gx, gy, cv2.INTER_LINEAR)
        D, H, tone = move(fine.band(m, have, .2, 1.2)), move(have), move(fine.soften(m, have, 2 / SIDE))
        C, O = crop(fine.band(c, ok, .2, 1.2)), crop(ok) & (cv2.erode((H > .99).astype(np.uint8), np.ones((9, 9))) > 0)
        low = crop(fine.soften(c, ok, 2 / SIDE))
        W = H.shape[1]
        deep = (np.arange(W)[None, :] if sign > 0 else W - np.arange(W)[None, :]) * SIDE - 15         # mm behind the tip of the nose
        high = 85 - np.arange(H.shape[0])[:, None] * SIDE
        ear = (deep > 88) & (deep < 150) & (high > -38) & (high < 52)
        part = {"face": cv2.remap((which == 1).astype(np.float32), gx, gy, cv2.INTER_NEAREST) > .5}
        part["beside"] = ~part["face"]
        part["ears"] = part["beside"] & ear
        gain = np.median((tone - low)[O]) if O.any() else 0
        for k, on in part.items():
            on = on & O
            sums[k] += [(C * D)[on].sum(), (C[on] ** 2).sum(), (D[on] ** 2).sum()]
            flat[k].append((tone - low - gain)[on])
    out = {}
    for k, v in sums.items():
        if v[1] > 0:
            f = np.concatenate(flat[k])
            out[k] = {"marks": round(float(v[0] / np.sqrt(v[1] * v[2] + 1e-12)), 3), "patches": round(100 * float(np.abs(f).mean()), 1), "cm2": round(len(f) * SIDE ** 2 / 100)}
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("dir", type=Path)
    p.add_argument("name", nargs="+")
    p.add_argument("--worst", type=float, help="fail when the profile line is further off than this, on average")
    a = p.parse_args()
    z = np.load(a.dir / "truth.npz")
    V, tip = z["vertices"].astype(float), z["tip"]
    P, N = surface(V, z["triangles"], tip)
    tree, (Q, M) = cKDTree(P), scatter(V, z["triangles"])
    near = (np.abs(Q - tip) < [110, 125, 170]).all(1)
    Q, M = Q[near], M[near]
    if "strands" in z:                                   # skin that hair lies on is seen by nobody
        open_ = cKDTree(z["strands"].reshape(-1, 3)[::3]).query(Q, distance_upper_bound=4, workers=-1)[0] > 4
        Q, M = Q[open_], M[open_]
    true, T, marks, bad = outline([(V, z["triangles"])], tip), None, None, False
    if "relief" in z:
        T = truth(a.dir, z)
    for name in a.name:
        mesh, head = json.loads((a.dir / f"{name}.json").read_text()), json.loads((a.dir / f"{name}_head.json").read_text())
        before, F = np.array(mesh["positions"], float), np.array(mesh["triangles"])
        x = score(mesh["positions"], tree, P, N, tip)[1]
        s, R, t = similarity(before, x)
        h, G = s * np.array(head["positions"], float).reshape(-1, 3) @ R.T + t, np.array(head["triangles"]).reshape(-1, 3)
        marks = x[:468] if marks is None else marks          # the same parts of the line for every model
        row = {"mesh": name, "line": line(true, outline([(x, F), (h, G)], tip), marks, tip)}
        row["worst"] = row["line"].pop("worst")
        mine = cKDTree(np.concatenate([scatter(x, F, 500_000)[0], scatter(h, G, 700_000)[0]]))
        row["shape"] = {k: round(float(mine.query(Q[on], workers=-1)[0].mean()), 2) for k, on in sideways(Q, M, tip, marks).items()}
        if T is not None and "colors" in head:
            grain = cv2.imread(str(a.dir / f"{name}_head.png")).astype(np.float32)
            row["skin"] = skin(a.dir, name, x, (h, G, np.array(head["uvs"]).reshape(-1, 2), np.array(head["colors"]).reshape(-1, 3), grain), T, tip)
        print(json.dumps(row), flush=True)
        bad |= a.worst is not None and row["line"]["all"] > a.worst
    raise SystemExit(bad)


if __name__ == "__main__":
    main()
