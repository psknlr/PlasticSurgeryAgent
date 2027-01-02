"""Render a face video as close to a real close film as this bench gets: 4K, skin with pores and wrinkles, fine hair, a lit room.

    python tools/face_video/studio.py OUT --head wide --hair short --light room --seed 5 --eyes

The same heads, movements and truth files as render.py, which stays the quick one and the one CI uses. render.py's skin is the
scan's own picture, 0.65 mm to a texel: nothing finer exists in its films, so they cannot show what more pixels are good for. Here
skin.py adds detail down to a tenth of a millimetre, strands are a third as thick and three times as many, light comes from several
sides and the skin lets the finest shading bleed as real skin does. Needs numba. `--tall 1920` renders the same scene as a 1080p film.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
import multiprocessing
from pathlib import Path
import subprocess

import cv2
import numba as nb
import numpy as np
from scipy.spatial import cKDTree

import render as base
import hair as strands
import skin
from plasticraft.twin.bench import isp
from plasticraft.twin.camera import Camera

S = {}
jit = nb.njit(cache=True, fastmath=True)


@jit
def raster(x, y, z, F, W, H, tri, bu, bv, depth):
    tri[:] = -1
    depth[:] = 1e9
    for t in range(len(F)):
        a, b, c = F[t, 0], F[t, 1], F[t, 2]
        if z[a] <= 0 or z[b] <= 0 or z[c] <= 0:
            continue
        ux, uy, vx, vy = x[b] - x[a], y[b] - y[a], x[c] - x[a], y[c] - y[a]
        det = ux * vy - vx * uy
        if det >= -1e-9:                                 # back faces
            continue
        x0, x1 = max(0, int(np.ceil(min(x[a], x[b], x[c]) - .5))), min(W - 1, int(np.floor(max(x[a], x[b], x[c]) - .5)))
        y0, y1 = max(0, int(np.ceil(min(y[a], y[b], y[c]) - .5))), min(H - 1, int(np.floor(max(y[a], y[b], y[c]) - .5)))
        ia, ib, ic = 1 / z[a], 1 / z[b], 1 / z[c]
        for j in range(y0, y1 + 1):
            for i in range(x0, x1 + 1):
                px, py = i + .5 - x[a], j + .5 - y[a]
                u, v = (px * vy - py * vx) / det, (py * ux - px * uy) / det
                if u < -1e-7 or v < -1e-7 or u + v > 1 + 1e-7:
                    continue
                w = ia + u * (ib - ia) + v * (ic - ia)
                d = 1 / w
                if d < depth[j, i]:
                    depth[j, i] = d
                    tri[j, i] = t
                    bu[j, i] = u * ib * d
                    bv[j, i] = v * ic * d


@jit
def tap(a, u, v, c):
    h, w = a.shape[0], a.shape[1]
    x, y = min(max(u * w - .5, 0), w - 1.001), min(max(v * h - .5, 0), h - 1.001)
    i, j = int(x), int(y)
    f, g = x - i, y - j
    return (1 - g) * ((1 - f) * a[j, i, c] + f * a[j, i + 1, c]) + g * ((1 - f) * a[j + 1, i, c] + f * a[j + 1, i + 1, c])


@jit
def surface(xs, ys, tri, bu, bv, depth, F, V, N, Tu, Tv, uv, colour, bump, spec, fine0, fine1, fine2, tone0, tone1, tone2, pixel, C):
    """Per pixel: place, coarse normal, fine normal, colour, gloss."""
    n = len(xs)
    here, big, small, albedo, gloss = np.empty((n, 3), np.float32), np.empty((n, 3), np.float32), np.empty((n, 3), np.float32), np.empty((n, 3), np.float32), np.empty(n, np.float32)
    for q in range(n):
        i, j = xs[q], ys[q]
        t = tri[j, i]
        b, c = bu[j, i], bv[j, i]
        a = 1 - b - c
        A, B, D = F[t, 0], F[t, 1], F[t, 2]
        u, v = a * uv[A, 0] + b * uv[B, 0] + c * uv[D, 0], a * uv[A, 1] + b * uv[B, 1] + c * uv[D, 1]
        nx, ny, nz = [a * N[A, k] + b * N[B, k] + c * N[D, k] for k in range(3)]
        s = 1 / np.sqrt(nx * nx + ny * ny + nz * nz)
        nx, ny, nz = nx * s, ny * s, nz * s
        px, py, pz = [a * V[A, k] + b * V[B, k] + c * V[D, k] for k in range(3)]
        here[q, 0], here[q, 1], here[q, 2] = px, py, pz
        tx, ty, tz = Tu[t, 0], Tu[t, 1], Tu[t, 2]
        d = tx * nx + ty * ny + tz * nz
        tx, ty, tz = tx - d * nx, ty - d * ny, tz - d * nz
        s = 1 / max(1e-9, np.sqrt(tx * tx + ty * ty + tz * tz))
        tx, ty, tz = tx * s, ty * s, tz * s
        bx, by, bz = ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx
        m0, m1, m2 = tap(bump, u, v, 0) * .8, tap(bump, u, v, 1) * .8, tap(bump, u, v, 2)
        gx, gy, gz = tx * m0 + bx * m1 + nx * m2, ty * m0 + by * m1 + ny * m2, tz * m0 + bz * m1 + nz * m2
        s = 1 / np.sqrt(gx * gx + gy * gy + gz * gz)
        gx, gy, gz = gx * s, gy * s, gz * s
        big[q, 0], big[q, 1], big[q, 2] = gx, gy, gz
        ex, ey, ez = C[0] - px, C[1] - py, C[2] - pz
        cos = abs(ex * nx + ey * ny + ez * nz) / np.sqrt(ex * ex + ey * ey + ez * ez)
        foot = depth[j, i] * pixel / max(cos, .15) ** .5    # millimetres a pixel covers, between its two directions
        fine, tone = (fine0, tone0) if foot < .12 else (fine1, tone1) if foot < .24 else (fine2, tone2)
        su, sv = tap(fine, u, v, 0) / 60, tap(fine, u, v, 1) / 60
        # Where the texture's second axis points on the surface: across the first, whichever way round it was laid.
        way = 1. if bx * Tv[t, 0] + by * Tv[t, 1] + bz * Tv[t, 2] > 0 else -1.
        gx, gy, gz = gx - tx * su - way * bx * sv, gy - ty * su - way * by * sv, gz - tz * su - way * bz * sv
        s = 1 / np.sqrt(gx * gx + gy * gy + gz * gz)
        small[q, 0], small[q, 1], small[q, 2] = gx * s, gy * s, gz * s
        for k in range(3):
            albedo[q, k] = tap(colour, u, v, k) * tap(tone, u, v, k) / 128
        gloss[q] = tap(spec, u, v, 0)
    return here, big, small, albedo, gloss


BLEED = np.array([.90, .70, .42], np.float32)       # how much of the finest shading survives under the skin: blue, green, red


@jit
def light(here, big, small, albedo, gloss, Rl, eye_at, ways, power, tint, ambient, sky, lost, shine, bleed):
    out = np.empty_like(albedo)
    for q in range(len(here)):
        g0, g1, g2 = [Rl[k, 0] * big[q, 0] + Rl[k, 1] * big[q, 1] + Rl[k, 2] * big[q, 2] for k in range(3)]
        f0, f1, f2 = [Rl[k, 0] * small[q, 0] + Rl[k, 1] * small[q, 1] + Rl[k, 2] * small[q, 2] for k in range(3)]
        ex, ey, ez = here[q, 0] - eye_at[0], here[q, 1] - eye_at[1], here[q, 2] - eye_at[2]
        s = 1 / np.sqrt(ex * ex + ey * ey + ez * ez)
        ex, ey, ez = ex * s, ey * s, ez * s
        e0, e1, e2 = [Rl[k, 0] * ex + Rl[k, 1] * ey + Rl[k, 2] * ez for k in range(3)]
        for c in range(3):
            k = bleed[c]
            n0, n1, n2 = g0 + k * (f0 - g0), g1 + k * (f1 - g1), g2 + k * (f2 - g2)
            total = (ambient[c] - sky[c] * n1)
            for w in range(len(ways)):
                d = n0 * ways[w, 0] + n1 * ways[w, 1] + n2 * ways[w, 2]
                wrap = .12 + (.10 if c == 2 else 0)
                total += (1 - lost[q] if w == 0 else 1) * power[w] * tint[w, c] * max(0, (d + wrap) / (1 + wrap))
            out[q, c] = albedo[q, c] * total
        rim = 1 + 2.5 * (1 - min(1, abs(e0 * g0 + e1 * g1 + e2 * g2))) ** 4
        for w in range(len(ways)):
            h0, h1, h2 = ways[w, 0] - e0, ways[w, 1] - e1, ways[w, 2] - e2
            s = 1 / np.sqrt(h0 * h0 + h1 * h1 + h2 * h2)
            d = max(0, (f0 * h0 + f1 * h1 + f2 * h2) * s)
            v = shine * gloss[q] * rim * power[w] * (1 - lost[q] if w == 0 else 1) * (.15 * d ** 24 + .11 * d ** 90)
            for c in range(3):
                out[q, c] += v * tint[w, c]
    return out


@jit
def comb(img, depth, x, y, z, P, tone, colour, Rl, eye_at, ways, power, tint, ambient, W, H, lost, gloss):
    """Strands as lines a pixel wide, the nearest one winning. Kajiya and Kay's shading with a second, tinted highlight."""
    cell = max(4, W // 220)
    near = np.full((H // cell + 2, W // cell + 2), 1e9, np.float32)
    n, m = P.shape[0], P.shape[1]
    for i in range(n):
        for k in range(m):
            a, b = int(x[i, k]) // cell, int(y[i, k]) // cell
            if 0 <= a < near.shape[1] and 0 <= b < near.shape[0] and z[i, k] < near[b, a]:
                near[b, a] = z[i, k]
    for i in range(n):
        for k in range(m - 1):
            t0, t1, t2 = P[i, k + 1, 0] - P[i, k, 0], P[i, k + 1, 1] - P[i, k, 1], P[i, k + 1, 2] - P[i, k, 2]
            size = np.sqrt(t0 * t0 + t1 * t1 + t2 * t2)
            if size < 1e-4:
                break
            x0, y0, x1, y1 = x[i, k], y[i, k], x[i, k + 1], y[i, k + 1]
            if max(x0, x1) < 0 or max(y0, y1) < 0 or min(x0, x1) >= W or min(y0, y1) >= H:
                continue
            t0, t1, t2 = t0 / size, t1 / size, t2 / size
            a0, a1, a2 = [Rl[c, 0] * t0 + Rl[c, 1] * t1 + Rl[c, 2] * t2 for c in range(3)]
            ex, ey, ez = P[i, k, 0] - eye_at[0], P[i, k, 1] - eye_at[1], P[i, k, 2] - eye_at[2]
            s = 1 / np.sqrt(ex * ex + ey * ey + ez * ez)
            ex, ey, ez = ex * s, ey * s, ez * s
            e0, e1, e2 = [Rl[c, 0] * ex + Rl[c, 1] * ey + Rl[c, 2] * ez for c in range(3)]
            along = k / m
            r = np.zeros(3)
            for c in range(3):
                r[c] = ambient[c] * .55
            for w in range(len(ways)):
                part = power[w] * (1 - lost[i, k] if w == 0 else 1)
                tl = a0 * ways[w, 0] + a1 * ways[w, 1] + a2 * ways[w, 2]
                diffuse = np.sqrt(max(0., 1 - tl * tl))
                h0, h1, h2 = ways[w, 0] - e0, ways[w, 1] - e1, ways[w, 2] - e2
                s = 1 / np.sqrt(h0 * h0 + h1 * h1 + h2 * h2)
                th = (a0 * h0 + a1 * h1 + a2 * h2) * s
                p1, p2 = max(0., 1 - (th - .08) ** 2) ** 60, max(0., 1 - (th + .12) ** 2) ** 22
                for c in range(3):
                    r[c] += part * tint[w, c] * (diffuse + gloss * .055 * p1 / (colour[c] + .02) + .9 * p2)
            for c in range(3):
                r[c] = 1.5 * colour[c] * r[c] * tone[i] * (.65 + .35 * along)
            steps = max(1, int(np.ceil(max(abs(x1 - x0), abs(y1 - y0)))))
            for s in range(steps):
                f = (s + .5) / steps
                px, py, pz = int(x0 + f * (x1 - x0)), int(y0 + f * (y1 - y0)), z[i, k] + f * (z[i, k + 1] - z[i, k])
                if px < 0 or py < 0 or px >= W or py >= H or pz >= depth[py, px]:
                    continue
                deep = min(1., max(0., (pz - near[py // cell, px // cell]) / 11))
                depth[py, px] = pz
                for c in range(3):
                    img[py, px, c] = r[c] * (1 - .72 * deep)


@jit
def moved(q, A, o):
    out = np.empty_like(q)
    for i in range(len(q)):
        for k in range(3):
            out[i, k] = A[k, 0] * q[i, 0] + A[k, 1] * q[i, 1] + A[k, 2] * q[i, 2] + o[k]
    return out


@jit
def cover(px, py, pz, size, F, grid):
    grid[:] = 1e9
    for t in range(len(F)):
        a, b, c = F[t, 0], F[t, 1], F[t, 2]
        ux, uy, vx, vy = px[b] - px[a], py[b] - py[a], px[c] - px[a], py[c] - py[a]
        det = ux * vy - vx * uy
        if abs(det) < 1e-9:
            continue
        for j in range(max(0, int(min(py[a], py[b], py[c]))), min(size - 1, int(max(py[a], py[b], py[c])) + 1) + 1):
            for i in range(max(0, int(min(px[a], px[b], px[c]))), min(size - 1, int(max(px[a], px[b], px[c])) + 1) + 1):
                u, v = ((i - px[a]) * vy - (j - py[a]) * vx) / det, ((j - py[a]) * ux - (i - px[a]) * uy) / det
                if u < 0 or v < 0 or u + v > 1:
                    continue
                d = pz[a] + u * (pz[b] - pz[a]) + v * (pz[c] - pz[a])
                grid[j, i] = min(grid[j, i], d)


@jit
def thicken(px, py, pz, grid, count):
    n = len(grid)
    for i in range(len(px)):
        a, b = int(px[i]), int(py[i])
        if 0 <= a < n and 0 <= b < n:
            count[b, a] += 1
            grid[b, a] = min(grid[b, a], pz[i])


@jit
def blocked(px, py, pz, grid, count, bias, wide):
    out = np.zeros(len(px), np.float32)
    n = len(grid)
    for i in range(len(px)):
        s = 0.
        for dy in (-1.5, -.5, .5, 1.5):
            for dx in (-1.5, -.5, .5, 1.5):
                a, b = min(n - 1, max(0, int(px[i] + wide * dx))), min(n - 1, max(0, int(py[i] + wide * dy)))
                s += min(1., max(0., (pz[i] - grid[b, a] - bias) / 2)) / 16
        out[i] = .9 * s
    return out


def rig(kind):
    """Lamps as (towards the lamp in x right, y down, z into the scene; power; colour B, G, R), the even light and the sky's."""
    white, warm, cool = (1, 1, 1), (.72, .92, 1.12), (1.14, 1.0, .88)
    sets = {
        "soft": ([((-.5, -.55, -.67), .62, white), ((.75, -.1, -.65), .26, white)], .42, .16),
        "hard": ([((-.62, -.62, -.48), 1.05, warm), ((.75, -.1, -.65), .06, cool)], .20, .10),
        "side": ([((-.88, -.25, -.40), .95, cool), ((.80, -.35, .42), .75, warm)], .26, .10),
        # A sitting room in the evening: a window to one side, a ceiling lamp, a standing lamp behind, the phone's own glow.
        "room": ([((.80, -.22, -.55), .60, cool), ((-.15, -.95, -.25), .42, warm), ((-.85, -.30, .30), .40, warm), ((0, .1, -1), .10, cool)], .30, .12),
        # Right above; a bright window behind; an office's cold tubes; bulbs in the evening.
        "top": ([((-.10, -.98, -.18), 1.15, white), ((.1, -.2, -.97), .22, white)], .26, .12),
        "window": ([((.35, -.30, .88), 1.5, cool), ((-.60, -.35, .72), .9, cool), ((0, -.1, -1), .30, white)], .34, .14),
        "cool": ([((-.35, -.85, -.40), .75, (1.35, 1.03, .78)), ((.55, -.55, -.62), .40, (1.35, 1.03, .78))], .34, .16),
        "warm": ([((.45, -.80, -.40), .80, (.50, .86, 1.30)), ((-.80, -.30, -.50), .35, (.50, .86, 1.30))], .30, .10),
    }
    lamps, even, sky = sets[kind]
    ways = np.array([np.array(w, float) / np.linalg.norm(w) for w, _, _ in lamps])
    return ways, np.array([p for _, p, _ in lamps]), np.array([c for _, _, c in lamps], float), even * np.array([1.02, 1, .98]), sky * np.array([1.08, 1, .92])


def room(rng, W, H, busy, bright=False):
    """What is behind the head, out of focus: a wall, a window, shelves, a plant, lights. `busy` keeps its edges hard."""
    k = 4
    w, h = W // k, H // k
    y = np.linspace(0, 1, h)[:, None, None]
    img = np.ones((h, w, 3), np.float32) * (np.array([.30, .34, .38]) * (1.05 - .35 * y))
    for _ in range(46):
        a, b, p, q = rng.integers([0, 0, 14, 14], [w, h, w // 3, h // 5])
        img[b:b + q, a:a + p] = rng.uniform(.04, .75) * (1 + rng.normal(0, .18, 3))
    for _ in range(16):
        cv2.circle(img, tuple(int(v) for v in rng.integers([0, 0], [w, h])), int(rng.integers(6, 40)), tuple(float(v) for v in rng.uniform(.05, 1.3, 3)), -1)
    if bright:
        img *= .8
        img[:int(.8 * h), int(.08 * w):int(.92 * w)] = np.array([1.5, 1.42, 1.3]) * rng.uniform(.85, 1.1)
        for x in (.36, .64): img[:int(.8 * h), int(x * w):int((x + .02) * w)] = .15
    a = int(rng.integers(0, w // 2))
    img[h // 12:h // 3, a:a + w // 4] = [1.25, 1.2, 1.1]
    if not busy:
        img = cv2.GaussianBlur(img, (0, 0), w / 42)
    return cv2.resize(img.astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC).clip(.01, 1.6)


def bunches(P, each, seed):
    """`each` finer strands about every strand of hair.py, in loose locks, and a few that fly off."""
    rng = np.random.default_rng(seed + 9)
    n, m, _ = P.shape
    out = [P]
    t = np.linspace(0, 1, m)[None, :, None]
    for _ in range(each - 1):
        shift = rng.normal(0, 1, (n, 1, 3)) * .55 * (1.15 - .55 * t)
        phase, amount = rng.uniform(0, 6.3, (n, 1, 3)), rng.lognormal(-1.6, .5, (n, 1, 1))
        out.append(P + shift + amount * t * np.sin(9 * t * rng.uniform(.5, 1.6, (n, 1, 3)) + phase))
    P = np.concatenate(out)
    loose = rng.random(len(P)) < .012
    away = P[loose] - P[loose][:, :1]
    P[loose] += (t ** 1.5) * rng.normal(0, 7, (loose.sum(), 1, 3)) + .12 * t * away
    # A strand ended where hair.py stopped moving it: keep it ended.
    still = np.linalg.norm(np.diff(np.concatenate([P[:n]] * each), axis=1), axis=2) < 1e-5
    for k in range(1, m):
        s = still[:, k - 1]
        P[s, k] = P[s, k - 1]
    return P.astype(np.float32), np.clip(rng.lognormal(0, .30, len(P)), .3, 2.6).astype(np.float32)


def setup(a, W, H, focal):
    V, F, uv, tip = base.load_head(a.head, a.parts)
    plain, N0 = V - tip, base.normals(V, F)                 # where brows, eyes and hair are laid out, before the head becomes another person's
    other = np.load(Path(__file__).with_name("people.npz"))[a.people].astype(float) if a.people else np.zeros_like(V)
    grown, tip0, V, tip = V, tip, V + other, tip + other[np.linalg.norm(plain, axis=1).argmin()]
    N = base.normals(V, F)
    rng = np.random.default_rng(a.seed + 999)
    tone = np.array([float(v) for v in a.tone.split(",")] if a.tone else base.TONE[a.head], np.float32)
    tex = lambda name: cv2.imread(str(base.HEAD / name)).astype(np.float32) / 255
    up = lambda im, n: np.ascontiguousarray(cv2.resize(im, (n, n), interpolation=cv2.INTER_CUBIC))
    colour = up(np.clip(isp.srgb_to_linear(tex("Map-COL.jpg") * tone), 0, 1).astype(np.float32), 4096)
    m = skin.make(V, F, uv, tip, a.seed, age=a.age, freckles=a.freckles)
    byte = lambda v, s, t: np.clip(v * s + .5, *((-127, 127) if t == np.int8 else (0, 255))).astype(t)
    fine, tones = [byte(m["slope"], 60, np.int8)], [byte(m["tone"], 128, np.uint8)]
    s, t = m["slope"], m["tone"]
    for _ in range(2):
        s, t = (cv2.resize(v, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA) for v in (s, t))
        fine.append(byte(s, 60, np.int8)); tones.append(byte(t, 128, np.uint8))
    e1, e2 = V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]
    d1, d2 = uv[F[:, 1]] - uv[F[:, 0]], uv[F[:, 2]] - uv[F[:, 0]]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(abs(det) < 1e-12, 1e-12, det)[:, None]
    S.update(a=a, plain=plain.astype(np.float32), W=W, H=H, V=V, F=F, uv=uv, tip=tip, N=N, tone=tone, Tu=(e1 * d2[:, 1:] - e2 * d1[:, 1:]) / det, Tv=(e2 * d1[:, :1] - e1 * d2[:, :1]) / det,
             colour=colour, bump=up(tex("Infinite-Level_02_Tangent_SmoothUV.jpg")[..., ::-1] * 2 - 1, 2048), spec=up(tex("Map-SPEC.jpg")[..., :1], 2048).reshape(2048, 2048, 1),
             fine=fine, tones=tones, relief=m["relief"], wall=room(rng, W, H, a.clutter, a.light == "window"), cam=Camera(W, H, focal, W / 2 + 8, H / 2 - 14), rig=rig(a.light),
             maps=isp.distort_maps(W, H, focal, W / 2 + 8, H / 2 - 14, a.k1), noise=np.random.default_rng(a.seed).normal(0, 1, (H + 512, W + 512, 3)).astype(np.float32), hair=None)
    if a.hair:
        P = strands.grow(a.hair, grown, F, N0, tip0, a.seed)
        q, shade = bunches(P, 3, a.seed)
        if a.people:                                          # the hair goes with the head it grew on
            tree = cKDTree(grown)
            def carried(x):
                out = x.reshape(-1, 3).astype(np.float32)
                for part in np.array_split(np.arange(len(out)), len(out) // 300000 + 1):
                    d, i = tree.query(out[part], k=12, workers=-1)
                    w = np.exp(-(d / (6 + d[:, :1])) ** 2)
                    out[part] += ((w / w.sum(1, keepdims=True))[..., None] * other[i]).sum(1)
                return out.reshape(x.shape)
            P, q = carried(P), carried(q)
        S["base"] = P
        colour = np.array(strands.STYLES[a.hair]["color"], float) if not a.dye else np.array([float(v) for v in a.dye.split(",")])
        S["hair"] = q, shade, colour


def frame(job):
    k, (R, t), speed = job
    s, a, cam, W, H, V, F = S, S["a"], S["cam"], S["W"], S["H"], S["V"], S["F"]
    if a.move:
        d = V - s["tip"]
        jaw = np.exp(-((d - [0, -55, -20]) ** 2 / [30 ** 2, 24 ** 2, 40 ** 2]).sum(1))
        V = V + a.move * jaw[:, None] * [.3 * np.sin(k * 15 / a.fps / 5.1), -abs(np.sin(k * 15 / a.fps / 7.3)), .2 * np.sin(k * 15 / a.fps / 3.7)]
    xy, z = cam.project(R, t, V)
    tri, bu, bv, depth = np.empty((H, W), np.int32), np.empty((H, W), np.float32), np.empty((H, W), np.float32), np.empty((H, W), np.float32)
    raster(xy[:, 0], xy[:, 1], z, F, W, H, tri, bu, bv, depth)
    img = s["wall"].copy()
    ys, xs = np.nonzero(tri >= 0)
    C = -R.T @ t
    here, big, small, albedo, gloss = surface(xs, ys, tri, bu, bv, depth, F, V, s["N"], s["Tu"], s["Tv"], s["uv"], s["colour"], s["bump"], s["spec"],
                                              *s["fine"], *s["tones"], 1 / cam.f, C)
    u, v, f = bu[ys, xs][:, None], bv[ys, xs][:, None], F[tri[ys, xs]]
    d = (1 - u - v) * s["plain"][f[:, 0]] + u * s["plain"][f[:, 1]] + v * s["plain"][f[:, 2]]
    if a.brows != "scan":
        on = np.flatnonzero((np.abs(d[:, 0]) < 66) & (d[:, 1] > 26) & (d[:, 1] < 70) & (d[:, 2] > -60))
        albedo[on] = base.thin_brows(albedo[on], d[on], a.brows, s["tone"])
    if a.eyes:
        on = np.flatnonzero((np.abs(np.abs(d[:, 0]) - base.EYE[0]) < 17) & (np.abs(d[:, 1] - base.EYE[1]) < 11) & (d[:, 2] > -60))
        albedo[on] = base.paint_eyes(albedo[on], d[on], *base.eyes_at(k, a.fps, a.seed), iris=[float(v) for v in a.iris.split(",")], lids=a.lids)
    ways, power, tint, ambient, sky = s["rig"]
    Rl = R if a.motion == "turn" else np.diag([1., -1, -1])      # room light: fixed to the phone, or to the head
    lost, hidden = np.zeros(len(here), np.float32), None
    way = Rl.T @ ways[0]
    side = np.cross(way, [0, 1, 0]); side /= np.linalg.norm(side)
    axes, size = np.stack([side, np.cross(way, side), -way]), 700
    A = (axes * np.array([1 / .6, 1 / .6, 1])[:, None]).astype(np.float32)
    o = ([size / 2, size / 2, 0] - A @ (s["tip"] - [0, 0, 90])).astype(np.float32)
    put = lambda q: moved(np.ascontiguousarray(q, np.float32), A, o)
    grid, count = np.empty((size, size), np.float32), np.zeros((size, size), np.int32)
    q = put(V)
    cover(q[:, 0], q[:, 1], q[:, 2], size, F, grid)
    if s["hair"]:
        P = s["hair"][0]
        h = put(P[:, ::2].reshape(-1, 3))                    # every second joint: shadows are soft
        first = grid.copy()
        thicken(h[:, 0], h[:, 1], h[:, 2], grid, count)
        hidden = np.maximum(.55 * blocked(h[:, 0], h[:, 1], h[:, 2], grid, count, 3., 2.), blocked(h[:, 0], h[:, 1], h[:, 2], first, count, 2., 2.)).reshape(len(P), -1).repeat(2, 1)[:, :P.shape[1]]
    p = put(here)
    lost = blocked(p[:, 0], p[:, 1], p[:, 2], grid, count, 2.2, 2. if a.light == "hard" else 4.)
    img[ys, xs] = 1.25 * light(here, big, small, albedo, gloss, Rl, C, ways, power, tint, ambient, sky, lost, a.shine, BLEED)
    if s["hair"]:
        P, shade, colour = s["hair"]
        xy, z = cam.project(R, t, P.reshape(-1, 3))
        skinned = depth.copy() if a.bare else None
        comb(img, depth, xy[:, 0].reshape(P.shape[:2]), xy[:, 1].reshape(P.shape[:2]), z.reshape(P.shape[:2]), P, shade, colour, Rl, C, ways, power, tint, ambient, W, H, hidden, 0. if a.bare else a.gloss)
    rng, scale = np.random.default_rng(a.seed * 100003 + k), W / 1080
    img = cv2.remap(img, *s["maps"], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    img = cv2.GaussianBlur(img, (0, 0), .7 if scale < 1.5 else .85)
    length = float(np.hypot(*speed))
    if length > .8:
        img = cv2.filter2D(img, -1, isp.motion_kernel(length, float(np.arctan2(speed[1], speed[0]))), borderType=cv2.BORDER_REFLECT)
    # A pixel a quarter the size catches a quarter of the light: twice the grain.
    x, y = rng.integers(0, 512, 2)
    gain = 2 ** (.10 * np.sin(k * 15 / a.fps / 17 + a.seed)) * (1 + .012 * np.sin(k * 15 / a.fps / 23 + np.arange(3)))
    if a.phone:
        small = cv2.resize(img, (54, 96), interpolation=cv2.INTER_AREA)
        glare = cv2.GaussianBlur(small, (0, 0), 14) * .7 + small.mean((0, 1)) * .3
        img += (0 if a.bare else a.phone) * .030 * cv2.resize(glare, (W, H), interpolation=cv2.INTER_LINEAR)
        on = tri[::8, ::8] >= 0
        face = np.median(img[::8, ::8][on].mean(1)) if on.any() else .3
        img *= np.float32((.30 / max(face, .02)) ** (.8 * a.phone))
        img = img / (1 + .18 * a.phone * img) * (1 + .18 * a.phone)
        grey = img.mean(2, keepdims=True) + 1e-4
        img *= (1 + (0 if a.bare else .55 * a.phone) * np.exp(-grey / .05)).astype(np.float32)
    if a.bare and s["hair"]:
        img[cv2.erode((depth < skinned).astype(np.uint8), np.ones((5, 5), np.uint8)) == 0] = (0, 1, 0)
    develop(img, s["noise"][y:y + H, x:x + W], gain.astype(np.float32), np.float32(a.dim * scale), STEPS)
    img = img + np.float32(.8 * a.phone) * (img - cv2.GaussianBlur(img, (0, 0), 1.6)) if a.phone else img
    return sharpened(img, cv2.GaussianBlur(img, (0, 0), 1.2)).tobytes()


@jit
def develop(img, noise, gain, grain, table):
    for j in range(img.shape[0]):
        for i in range(img.shape[1]):
            for c in range(3):
                v = img[j, i, c] * gain[c]
                v += grain * noise[j, i, c] * np.sqrt(np.float32(.000196) * max(v, np.float32(0)) + np.float32(.000016))
                img[j, i, c] = table[int(min(max(v, np.float32(0)), np.float32(1)) * np.float32(65535))]


@jit
def sharpened(a, soft):
    out = np.empty(a.shape, np.uint8)
    for j in range(a.shape[0]):
        for i in range(a.shape[1]):
            for c in range(3):
                out[j, i, c] = int(min(max(a[j, i, c] + np.float32(.3) * (a[j, i, c] - soft[j, i, c]) + np.float32(.5), np.float32(0)), np.float32(255)))
    return out


STEPS = (isp.linear_to_srgb(np.arange(65536) / 65535) * 255).astype(np.float32)


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("out", type=Path)
    p.add_argument("--head", choices=base.VARIANTS, default="original")
    p.add_argument("--people", choices=("asian_f", "asian_m", "african_m", "african_f", "european_f", "european_old"), help="another person's head and face: people.npz")
    p.add_argument("--tone", help="the skin's colour as blue,green,red times the scan's")
    p.add_argument("--parts", choices=base.PARTS, default="scan")
    p.add_argument("--motion", choices=("turn", "orbit"), default="turn")
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--focal", type=float, default=1420, help="in pixels of a 1080 x 1920 picture, whatever the size")
    p.add_argument("--tall", type=int, default=3840)
    p.add_argument("--hair", choices=strands.STYLES)
    p.add_argument("--dye", help="hair colour as linear B,G,R")
    p.add_argument("--light", choices=("soft", "hard", "side", "room", "top", "window", "cool", "warm"), default="room")
    p.add_argument("--iris", default=".035,.06,.11", help="blue, green, red, linear")
    p.add_argument("--lids", choices=["plain", "single", "double"], default="plain")
    p.add_argument("--bare", action="store_true", help="the hair alone on green, without shine or veil: the colour it ought to come out in")
    p.add_argument("--gloss", type=float, default=1, help="how much the hair shines in the lamp's own colour; healthy straight black hair: about 4")
    p.add_argument("--phone", type=float, default=0, help="how much a phone makes of the picture: glare from what is bright, exposure for the face, lifted shadows, hard sharpening")
    p.add_argument("--brows", choices=("scan", "light", "thin"), default="scan")
    p.add_argument("--shine", type=float, default=1)
    p.add_argument("--age", type=float, default=1, help="how deep the wrinkles are")
    p.add_argument("--freckles", type=float, default=1)
    p.add_argument("--move", type=float, default=0)
    p.add_argument("--dim", type=float, default=1)
    p.add_argument("--k1", type=float, default=-.02)
    p.add_argument("--shake", type=float, default=1, help="how unsteady the hand is that holds the phone")
    p.add_argument("--clutter", action="store_true")
    p.add_argument("--eyes", action="store_true")
    p.add_argument("--below", type=float, default=0)
    p.add_argument("--away", type=float, default=0)
    p.add_argument("--aside", type=float, default=0)
    p.add_argument("--turn", type=float, default=72)
    p.add_argument("--seconds", type=float, default=13)
    p.add_argument("--fps", type=int, default=15)
    p.add_argument("--live", action="store_true", help="hardly compressed, as a page sees a camera's own pictures; without it, as phones store a film")
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--still", type=int, help="write this frame alone, as still.png")
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    H = a.tall; W = H * 9 // 16; focal = a.focal * W / 1080
    setup(a, W, H, focal)
    V, F, tip = S["V"], S["F"], S["tip"]
    aim = tip + np.array([0, -12, -55])
    count, rng = round(a.seconds * a.fps), np.random.default_rng(a.seed)
    poses, yaw, pitch = base.path(a.motion, count, rng, aim, a.away, a.below, a.aside, a.turn)
    if a.shake:                                             # a hand trembles a few times a second, by a tenth of a degree and half a millimetre
        quick = lambda v: a.shake * v * np.convolve(rng.normal(0, 1, count + 6), np.ones(3) / 3 ** .5, "same")[3:-3]
        x, y, dx, dy = quick(.0016), quick(.0016), quick(.35), quick(.35)
        turned = [cv2.Rodrigues(np.array([-v, u, 0]))[0] for u, v in zip(x, y)]
        poses = [(Q @ R, Q @ t + [u, v, 0]) for Q, (R, t), u, v in zip(turned, poses, dx, dy)]
    cam = Camera(W, H, focal, W / 2, H / 2)
    where = np.array([cam.project(R, t, (tip + [0, 0, -15])[None])[0][0] for R, t in poses])
    speeds = np.gradient(where, axis=0) * a.fps / 70
    if a.still is not None:
        img = np.frombuffer(frame((a.still, poses[a.still], speeds[a.still])), np.uint8).reshape(H, W, 3)
        cv2.imwrite(str(a.out / "still.png"), img)
        return
    rate = a.fps * (.4 if a.tall <= 1920 else 1.5)          # what phones spend on 1080p and on 4K
    encoder = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(a.fps), "-i", "-", "-c:v", "libx264",
         "-preset", "fast", *(["-crf", "9", "-g", "1"] if a.live else ["-b:v", f"{rate:.1f}M", "-g", str(a.fps)]), "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(a.out / "video.mp4")], stdin=subprocess.PIPE)
    cv2.setNumThreads(1)
    with ProcessPoolExecutor(a.jobs, mp_context=multiprocessing.get_context("fork")) as pool:        # the maps are shared, not copied
        waiting = []
        jobs = iter([(k, poses[k], speeds[k]) for k in range(count)])
        for job in jobs:
            waiting.append(pool.submit(frame, job))
            if len(waiting) > 2 * a.jobs:
                encoder.stdin.write(waiting.pop(0).result())
        for w in waiting:
            encoder.stdin.write(w.result())
    encoder.stdin.close()
    if encoder.wait():
        raise SystemExit("ffmpeg failed")
    more = {}
    if a.hair:
        whole, origin, cell, only = strands.envelope(S["base"], V, F)
        pick = np.random.default_rng(1).choice(len(S["base"]), 9000, replace=False)
        more = {"solid": np.packbits(whole), "hair": np.packbits(only), "shape": whole.shape, "origin": origin, "cell": cell, "strands": S["base"][pick].astype("<f4")}
    np.savez_compressed(a.out / "truth.npz", vertices=V.astype("<f4"), triangles=F.astype("<i4"), tip=tip, uv=S["uv"].astype("<f4"),
                        relief=np.clip(cv2.resize(S["relief"], (4096, 4096), interpolation=cv2.INTER_AREA) * 40000, -32767, 32767).astype("<i2"), **more)
    (a.out / "truth.json").write_text(json.dumps({**{k: v for k, v in vars(a).items() if k not in ("out", "jobs", "still")}, "width": W, "height": H, "focal": focal,
        "yaw": yaw.round(3).tolist(), "pitch": pitch.round(3).tolist(), "frames": [{"R": R.round(8).tolist(), "t": t.round(5).tolist()} for R, t in poses]}))
    print(a.out, count, "frames")


if __name__ == "__main__":
    main()
