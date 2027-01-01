"""Strands for the rendered heads, with a known shape: what the hair part of the video bench is measured against.

Every strand is grown from the scan's own scalp, kept outside the head, combed and pulled down. The styles are made up
here; none is taken from a person or from a hair library. `envelope` is the truth a reconstruction is compared with:
the closed outer surface of all strands and the head.
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

# length and lift in millimetres, how much it falls, how strongly it is combed, curl, strands, colour (B, G, R, linear)
STYLES = {
    "crop": dict(length=16, lift=.8, fall=.02, comb=.5, curl=.05, count=52000, color=(.012, .018, .032)),
    "short": dict(length=42, lift=.9, fall=.05, comb=.35, curl=.10, count=42000, color=(.012, .018, .032)),
    "fringe": dict(length=68, lift=.7, fall=.10, comb=.5, curl=.06, count=46000, color=(.010, .014, .022)),
    "bob": dict(length=185, lift=.55, fall=.30, comb=.45, curl=.05, count=30000, color=(.020, .042, .085)),
    "long": dict(length=330, lift=.45, fall=.32, comb=.45, curl=.06, count=24000, color=(.055, .12, .22)),
    "curly": dict(length=95, lift=1.2, fall=.03, comb=.05, curl=.75, count=36000, color=(.008, .010, .016)),
    # Coils as tight as a pencil standing off the head; long waves; fine fair hair with skin between it and a high hairline.
    "coily": dict(length=62, lift=1.5, fall=0, comb=.02, curl=1.5, wind=1.7, room=34, count=60000, color=(.006, .007, .010)),
    "waves": dict(length=300, lift=.5, fall=.30, comb=.45, curl=.10, wind=9, room=20, count=26000, color=(.018, .036, .072)),
    "fine": dict(length=70, lift=.6, fall=.10, comb=.6, curl=.04, room=5, count=11000, high=14, color=(.13, .27, .42)),
}
STEP = 1.6


def scalp(d, high=0):
    """Where hair grows, from positions relative to the nose tip."""
    x, y, z = np.abs(d[:, 0]), d[:, 1], d[:, 2]
    top = y > 80 + high * (1 + .9 * (x > 18) * (x < 52)) * (z > -95) - .10 * np.maximum(0, x - 25)
    side = (y > 18) & (z < -100) | (y > 48) & (z < -82)
    back = (y > -48) & (z < -148)
    ear = (x > 77) & (y < 46) & (z > -150)
    return (top | side | back) & ~ear & (z > -230)


def grow(style, V, F, N, tip, seed=0):
    """Strands as (count, samples, 3) positions in the scan's millimetres."""
    s, rng = STYLES[style], np.random.default_rng(seed + 77)
    c = V[F].mean(1) - tip
    on = scalp(c, s.get("high", 0))
    if style == "crop":                                      # cut round the ears, which stay bare
        on &= ~((np.abs(c[:, 0]) > 62) & (c[:, 1] < 62) & (c[:, 2] > -168))
    on = np.flatnonzero(on)
    area = np.linalg.norm(np.cross(V[F[on, 1]] - V[F[on, 0]], V[F[on, 2]] - V[F[on, 0]]), axis=1)
    f = F[rng.choice(on, s["count"], p=area / area.sum())]
    b = rng.dirichlet([1, 1, 1], len(f))
    p, n = np.einsum("nk,nkj->nj", b, V[f]), np.einsum("nk,nkj->nj", b, N[f])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    tree = cKDTree(V)
    side = np.sign(p[:, 0] - tip[0] + rng.normal(0, 3, len(p)))[:, None]
    away = side * [.8, 0, 0] + [0, 0, -.9] if style in ("bob", "long", "waves") else np.tile([0., .25, -.9], (len(p), 1))
    if style == "fringe":                                    # the front is combed down over the forehead, to the brows
        front = (p[:, 2] - tip[2] > -100) & (np.abs(p[:, 0] - tip[0]) < 62)
        away = np.where(front[:, None], [0., -.45, .75], away)
    steps = round(s["length"] / STEP)
    keep = rng.uniform(.82, 1, len(p)) * steps
    turn, phase = rng.normal(0, 1, (len(p), 3)), rng.uniform(0, 6.3, len(p))
    turn /= np.linalg.norm(turn, axis=1, keepdims=True)
    way = s["lift"] * n + s["comb"] * away
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    room = 2 + rng.uniform(0, 1, len(p)) ** .6 * {"crop": 4, "short": 10, "fringe": 7, "bob": 20, "long": 17, "curly": 40}.get(style, s.get("room"))
    out = [p]
    for k in range(1, steps):
        t = k / steps
        lift = max(0, 1 - 3 * t) * .10 * s["lift"] * n
        wave = s["curl"] * np.cross(turn, way) * np.sin(k * STEP / s.get("wind", 5) + phase)[:, None]
        # Nothing falls over the face: what is in front of the ears is swept behind them.
        front = np.clip((p[:, 2] - tip[2] + 105) / 40, 0, 1) * (p[:, 1] - tip[1] < 88)
        lift = lift - (.30 * front * (s["fall"] > .1))[:, None] * [0, 0, 1]
        way = way + lift + s["comb"] * .06 * away * (1 - t) + s["fall"] * np.array([0, -.35, 0]) + wave
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        q = p + STEP * way
        dist, i = tree.query(q, workers=-1)
        above = ((q - V[i]) * N[i]).sum(1)
        want = np.minimum(room, k * STEP * .8)
        push = np.where((above < want) & (dist < 45), want - above, 0) * .35
        q = q + push[:, None] * N[i]
        moved = q - p
        way = moved / np.linalg.norm(moved, axis=1, keepdims=True)
        p = np.where((k < keep)[:, None], q, p)
        out.append(p)
    return np.stack(out, 1)


def dense(P, spacing=.75):
    """Points along the strands about a pixel apart, with tangent, place along the strand (0..1) and strand number."""
    k = max(1, round(STEP / spacing))
    a, b = P[:, :-1], P[:, 1:]
    T = b - a
    size = np.linalg.norm(T, axis=2, keepdims=True)
    live = size[..., 0] > 1e-6
    T = T / np.maximum(size, 1e-6)
    t = (np.arange(k) / k)[None, None, :, None]
    q = (a[:, :, None] + t * (b - a)[:, :, None])[live].reshape(-1, 3)
    along = np.broadcast_to((np.arange(P.shape[1] - 1) / P.shape[1])[None], live.shape)[live]
    strand = np.broadcast_to(np.arange(len(P))[:, None], live.shape)[live]
    return (q.astype(np.float32), np.repeat(T[live], k, 0).astype(np.float32), np.repeat(along, k).astype(np.float32),
            np.repeat(strand, k).astype(np.int32))


def envelope(P, V, F, cell=2.0):
    """Solid of the hair and the head on a grid: (occupancy, origin, cell, hair-only occupancy)."""
    pts = P.reshape(-1, 3)
    lo = np.minimum(pts.min(0), V.min(0)) - 6 * cell
    size = np.ceil((np.maximum(pts.max(0), V.max(0)) + 6 * cell - lo) / cell).astype(int)
    count = np.zeros(size, np.int32)
    i = ((pts - lo) / cell).astype(int)
    np.add.at(count, tuple(i.T), 1)
    # A lone strand is not a surface: a cell counts where strands are as dense as what hides what is behind it.
    hair = ndimage.uniform_filter(count.astype(np.float32), 3) > .35
    hair = ndimage.binary_closing(hair, iterations=2)
    solid = np.zeros(size, bool)
    tri = V[F]
    for u in np.linspace(0, 1, 9):
        for v in np.linspace(0, 1 - u, max(1, round(9 * (1 - u)))):
            q = tri[:, 0] + u * (tri[:, 1] - tri[:, 0]) + v * (tri[:, 2] - tri[:, 0])
            solid[tuple(((q - lo) / cell).astype(int).T)] = True
    whole = ndimage.binary_fill_holes(ndimage.binary_closing(hair | solid, iterations=2))
    return whole, lo, cell, hair
