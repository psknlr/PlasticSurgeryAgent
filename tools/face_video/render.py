"""Render synthetic face videos with exact ground truth: the input half of the video bench (README.md here).

    python tools/face_video/render.py OUT --head original --motion turn --seed 1

Everything runs on the CPU, with no browser. The head is the public scan the workspace already ships ("Infinite, 3D
Head Scan" by Lee Perry-Smith, CC BY 3.0) and shape variants of it. No real person's footage is read or written.

OUT holds video.mp4 (H.264, as a phone records), truth.json (camera per frame, the face in millimetres) and
truth.npz (the surface the frames were rendered from).
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import struct
import subprocess
import sys

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from plasticraft.twin.bench import isp  # noqa: E402
from plasticraft.twin.camera import Camera  # noqa: E402
from plasticraft.twin.raster import rasterize  # noqa: E402
import hair as strands  # noqa: E402

HEAD = ROOT / "plasticraft/api/static/models/lee-perry-smith"
MM = 48.0  # millimetres per unit of the scan, as in the still-photo bench
W, H = 1080, 1920
# Nose tip in the scan's millimetres, and local bumps (centre from the tip, direction, millimetres, radius) that make
# other people of one scan. They are written by hand, not drawn from the shape prior under test.
VARIANTS = {
    "original": [],
    "hump": [((0, 26, -8), (0, .2, 1), 4.0, 11), ((0, 0, 0), (0, -1, .1), 3.5, 12), ((0, -72, -18), (0, -.3, 1), 5, 20)],
    "wide": [((-17, 3, -14), (-1, 0, .1), 4.0, 10), ((17, 3, -14), (1, 0, .1), 4.0, 10),
             ((-52, 0, -48), (-1, 0, .3), 6, 28), ((52, 0, -48), (1, 0, .3), 6, 28), ((0, 0, 0), (0, .3, -1), 4, 13)],
    "asym": [((-45, -10, -40), (-.8, 0, .6), 6, 22), ((6, 12, -8), (1, 0, 0), 3.5, 10),
             ((18, -75, -28), (.6, -.6, .3), 6, 22), ((0, -32, -8), (0, 0, 1), 3.5, 11)],
}
# Other ears and necks on the same scan: degrees the ears stand out further, their size, where they sit (up and
# forward, mm), and the neck's girth. Written by hand as well.
PARTS = {"scan": (0, 1, 0, 0, 1), "out": (20, 1.0, 0, 0, .90), "large": (4, 1.20, -5, -2, 1.12), "small": (-9, .84, 3, 4, .94)}
TONE = {"original": (1, 1, 1), "hump": (.62, .68, .74), "wide": (.86, .9, .95), "asym": (.4, .45, .52)}  # B, G, R


def reshape(V, tip, parts: str):
    """The scan with other ears and another neck: what a generic head cannot know."""
    turn, size, up, fore, girth = PARTS[parts]
    ease = lambda a, b, v: (lambda t: t * t * (3 - 2 * t))(np.clip((v - a) / (b - a), 0, 1))
    q = V - tip
    side = np.sign(q[:, 0])
    near = np.hypot((q[:, 1] - 8) / 40, (q[:, 2] + 125) / 33)
    w = (ease(62, 73, np.abs(q[:, 0])) * ease(1.3, .9, near))[:, None]
    p = np.stack([np.abs(q[:, 0]) - 72, q[:, 1] - 8, q[:, 2] + 108], 1) * size       # hinged where the ear begins in front
    c, s = np.cos(np.radians(turn)), np.sin(np.radians(turn))
    p = np.stack([c * p[:, 0] - s * p[:, 2], p[:, 1] + up, s * p[:, 0] + c * p[:, 2] + fore], 1) + [72, 8, -108]
    p[:, 0] *= side
    q = q + w * (p - q)
    w = (girth - 1) * ease(-42, -78, q[:, 1]) * ease(-48, -88, q[:, 2])
    q[:, 0] += w * q[:, 0]
    q[:, 2] += w * (q[:, 2] + 130)
    return q + tip


def load_head(variant: str, parts: str = "scan"):
    raw = (HEAD / "LeePerrySmith.glb").read_bytes()
    n = struct.unpack("<I", raw[12:16])[0]
    doc, body = json.loads(raw[20:20 + n]), raw[28 + n:]

    def get(i):
        a, kind = doc["accessors"][i], {5123: "<u2", 5125: "<u4", 5126: "<f4"}
        size = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        start = doc["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)
        v = np.frombuffer(body, kind[a["componentType"]], a["count"] * size, start)
        return v.reshape(-1, size) if size > 1 else v
    prim = doc["meshes"][0]["primitives"][0]
    at = prim["attributes"]
    V, uv = get(at["POSITION"]).astype(float) * MM, get(at["TEXCOORD_0"]).astype(float) * [1, -1] + [0, 1]
    F = get(prim["indices"]).astype(int).reshape(-1, 3)
    front = np.abs(V[:, 0]) < 12
    tip = V[np.flatnonzero(front)[V[front, 2].argmax()]].copy()
    for centre, way, size, radius in VARIANTS[variant]:
        d2 = ((V - tip - np.array(centre, float)) ** 2).sum(1)
        way = np.array(way, float) / np.linalg.norm(way)
        V = V + size * np.exp(-d2 / (2 * radius ** 2))[:, None] * way
    return V if parts == "scan" else reshape(V, tip, parts), F, uv, tip


def normals(V, F):
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    # Vertices split along texture seams share one normal.
    _, same = np.unique(np.round(V, 3), axis=0, return_inverse=True)
    out = np.zeros((same.max() + 1, 3))
    for k in range(3):
        np.add.at(out, same.ravel()[F[:, k]], n)
    out = out[same.ravel()]
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def path(motion: str, count: int, rng, aim, away: float = 0, below: float = 0, aside: float = 0, turn: float = 72):
    """Camera pose per frame in the head's own frame, and the light's rotation (a turning head moves under it)."""
    t = np.linspace(0, 1, count)
    knots = [0, .06, .24, .30, .58, .64, .76, .82, .91, 1]
    yaw = np.interp(t, knots, [0, 0, -turn, -turn, turn, turn, 0, 0, 0, 0])
    pitch = np.interp(t, knots, [0, 0, 3, 3, -3, -3, 0, -20, 22 - below, 0]) - below
    soft = np.hanning(2 * max(3, count // 30) + 1)
    smooth = lambda v: np.convolve(np.pad(v, len(soft) // 2, mode="edge"), soft / soft.sum(), mode="valid")
    drift = lambda scale: smooth(smooth(rng.normal(0, scale * 4, count)))
    yaw, pitch, roll = smooth(yaw) + drift(.8), smooth(pitch) + drift(.8), drift(1.0)
    dist = (away or (430 if motion == "turn" else 480)) + drift(8) + (12 * np.sin(5 * t))
    sx, sy = drift(5) + aside, drift(5)
    poses = []
    for a, e, r, d, x, y in zip(np.radians(yaw), np.radians(pitch), np.radians(roll), dist, sx, sy):
        view = np.array([np.sin(a) * np.cos(e), np.sin(e), np.cos(a) * np.cos(e)])
        right = np.array([np.cos(a), 0, -np.sin(a)])
        up = np.cross(view, right)
        right, up = np.cos(r) * right + np.sin(r) * up, np.cos(r) * up - np.sin(r) * right
        R = np.stack([right, -up, -view])
        poses.append((R, np.array([x, y, d]) - R @ aim))
    return poses, yaw, pitch


def lamps(light):
    """Where light comes from (camera's x right, y down, z into the scene; towards the lamp), its power, and the rest."""
    if light == "hard":                                      # one lamp, high and to a side: what the capture guide warns of
        return ((np.array([-.62, -.62, -.48]), 1.05), (np.array([.75, -.1, -.65]), .06)), .20, .10
    if light == "side":                                      # a window beside the head and a bright lamp behind the other shoulder
        return ((np.array([-.88, -.25, -.40]), .95), (np.array([.80, -.35, .42]), 1.05)), .26, .10
    return ((np.array([-.5, -.55, -.67]), .62), (np.array([.75, -.1, -.65]), .26)), .42, .16


def eyes_at(k, fps, seed):
    """How far open the eyes are (0 to 1) and where they look (mm right and up of the middle), frame by frame."""
    rng = np.random.default_rng(seed + 4242)
    t, at, blinks = k / fps, 0.0, []
    while at < 60:
        at += rng.uniform(.9, 2.4)
        blinks.append(at)
    o = min(1 - np.exp(-((t - b) / .11) ** 2) for b in blinks)
    look, at = np.zeros(2), 0.0
    while at < t:                                            # the gaze jumps now and then, and stays
        look = rng.normal(0, 1, 2) * [2.6, .9] * (rng.random() < .55)
        at += rng.uniform(.5, 1.6)
    return float(o), look


def _iris(x, y, r):
    """Fibres from the pupil outwards, a light ring round it and a dark one at the rim."""
    a = np.arctan2(y, x)
    fibres = 1 + .22 * np.sin(37 * a + 3 * np.sin(5 * a)) * np.sin(23 * a + 1.3) + .15 * np.sin(61 * a)
    return ((.75 + .35 * np.exp(-((r - 3) / .7) ** 2)) * fibres * (1 - .55 * np.clip((r - 4.7) / .9, 0, 1)))[:, None]


def paint_eyes(rgb, d, wide, look, iris=(.035, .06, .11), lids="plain"):
    """Open eyes on the scan's closed lids: d are skin points in mm from the nose tip; rgb linear, blue first."""
    out = rgb.copy()
    for side in (-1, 1):
        x, y = side * (d[:, 0] - side * EYE[0]), d[:, 1] - EYE[1] - .06 * side * (d[:, 0] - side * EYE[0])
        half = np.sqrt(np.clip(1 - (x / 14.0) ** 2, 0, 1))
        top, low = 5.6 * wide * half, -3.4 * wide * half
        if lids == "single":                               # no crease; flatter, the inner corner covered
            inner = np.clip(.5 - x / 14, 0, 1)               # x grows outwards
            top = 4.3 * wide * half ** 1.25 * (1 - .28 * inner ** 2) + .4 * (1 - inner)
        near = (np.abs(x) < 16) & (np.abs(y) < 9) & (d[:, 2] > -60)
        soft = lambda v: np.clip(v / .5 + .5, 0, 1)[:, None]
        ball = soft(np.minimum(top - y, y - low)) * near[:, None]
        r = np.hypot(x - side * look[0], y - .8 - look[1])
        eye = np.array([.62, .64, .66]) * (1 - .35 * (np.abs(x[:, None]) / 14) ** 2)
        eye = eye + soft(5.7 - r) * (np.array(iris) * _iris(x - side * look[0], y - .8 - look[1], r) - eye)
        eye = eye * (1 - .93 * soft(2.3 - r))
        eye = eye + soft(.9 - np.hypot(x - side * look[0] + 1.8, y - 2.8 - look[1])) * (.9 - eye)
        lash = np.exp(-((y - top) / .8) ** 2) * (half > .05) * near
        out = out + ball * (eye * (1 - .35 * np.exp(-np.clip(top - y, 0, None) / 1.3))[:, None] - out)
        out = out * (1 - .85 * lash[:, None])
        if lids == "double":                               # a fold runs along the lid
            fold = np.exp(-((y - top - 2.4 - .8 * half) / .55) ** 2) * (half > .15) * near
            out = out * (1 - .55 * fold[:, None])
    return out


def thin_brows(rgb, d, kind, tone):
    """Fairer or thinner eyebrows than the scan's: the skin's own colour laid over them. rgb linear, blue first."""
    x, y = np.abs(d[:, 0]), d[:, 1]
    soft = lambda v: np.clip(v / 2 + .5, 0, 1)
    zone = soft(x - 6) * soft(61 - x) * soft(y - 31) * soft(54 - y) * (d[:, 2] > -60)
    if kind == "light":
        cover = .62 * zone
    else:
        line = np.interp(x, [8, 20, 35, 45, 58], [43.5, 45.5, 46.5, 43.5, 36])
        cover = zone * np.clip((np.abs(y - line) - 1.6) / 1.2, 0, .95) + .25 * zone
    above = (x < 58) & (y > 56) & (y < 68) & (d[:, 2] > -60)                     # the forehead just above says what skin is here
    base = np.median(rgb[above], 0) if above.sum() > 200 else np.array([.30, .36, .60], np.float32) * tone
    dark = np.clip((.85 * base.mean() - rgb.mean(1)) / (.3 * base.mean()), 0, 1)     # what is skin already stays
    return rgb + ((np.clip(cover, 0, .95) * dark)[:, None] * (base * (.93 + .14 * (rgb.mean(1, keepdims=True) / base.mean())) - rgb)).astype(np.float32)


EYE = (32.0, 33.0)
STATE = {}


def setup(variant, motion, focal, seed, k1, move, dim, clutter, style=None, parts="scan", light="soft", eyes=False, fps=15, brows="scan", shine=1.0):
    V, F, uv, tip = load_head(variant, parts)
    tex = lambda name: cv2.imread(str(HEAD / name)).astype(np.float32) / 255
    rng = np.random.default_rng(seed + 999)
    wall = cv2.resize(rng.random((18, 12, 3)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    if clutter:  # a shelf's worth of hard edges behind the head, some of them the colour of skin
        for _ in range(260):
            x, y, w, h = rng.integers([0, 0, 15, 15], [W, H, 220, 160])
            wall[y:y + h, x:x + w] = rng.choice([rng.random(3) * 3 - 1, [.1, .6, 1.4]])
    N = normals(V, F)
    STATE.update(hair=None, light=light, eyes=eyes, fps=fps, brows=brows, shine=shine, tone=np.array(TONE[variant], np.float32))
    if style:
        P = strands.grow(style, V, F, N, tip, seed)
        q, T, along, which = strands.dense(P)
        shade = np.random.default_rng(seed).lognormal(0, .28, len(P))[which].astype(np.float32)
        STATE["hair"] = q, T, along, shade, np.array(strands.STYLES[style]["color"], np.float32)
    e1, e2 = V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]
    d1, d2 = uv[F[:, 1]] - uv[F[:, 0]], uv[F[:, 2]] - uv[F[:, 0]]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(abs(det) < 1e-12, 1e-12, det)[:, None]
    STATE.update(V=V, tip=tip, move=move, dim=dim, F=F, uv=uv, N=N, T=(e1 * d2[:, 1:] - e2 * d1[:, 1:]) / det, motion=motion,
                 color=isp.srgb_to_linear(tex("Map-COL.jpg") * np.array(TONE[variant], np.float32)),
                 bump=tex("Infinite-Level_02_Tangent_SmoothUV.jpg")[..., ::-1] * 2 - 1,
                 spec=tex("Map-SPEC.jpg")[..., 0], wall=.3 + .12 * np.clip(wall, 0, 1),
                 cam=Camera(W, H, focal, W / 2 + 4, H / 2 - 7), seed=seed,
                 maps=isp.distort_maps(W, H, focal, W / 2 + 4, H / 2 - 7, k1))


def comb(img, depth, R, t):
    """Draw the strands over the shaded head, nearest last. Hair scatters by its direction (Kajiya and Kay)."""
    s, cam = STATE, STATE["cam"]
    q, T, along, tone, color = s["hair"]
    xy, z = cam.project(R, t, q)
    x, y = np.floor(xy[:, 0]).astype(np.int32), np.floor(xy[:, 1]).astype(np.int32)
    ok = (x >= 0) & (y >= 0) & (x < W - 1) & (y < H - 1) & (z > 0)
    ok[ok] &= z[ok] < depth[y[ok], x[ok]] + 1
    q, T, along, tone, x, y, z = (a[ok] for a in (q, T, along, tone, x, y, z))
    # What lies under other strands is darker: count how much hair is nearer, on a coarse grid of the picture.
    cell, order = 6, np.argsort(-z)
    near = np.full((H // cell + 1, W // cell + 1), np.inf, np.float32)
    np.minimum.at(near, (y // cell, x // cell), z)
    deep = np.clip((z - near[y // cell, x // cell]) / 9, 0, 1)
    Tl = T @ R.T if s["motion"] == "turn" else T * [1, -1, -1]
    eye = (q @ R.T + t) if s["motion"] == "turn" else (q - (-R.T @ t)) * [1, -1, -1]
    eye = eye / np.linalg.norm(eye, axis=1, keepdims=True)
    value = np.full(len(q), .30, np.float32)
    shine = np.zeros(len(q), np.float32)
    for way, power in lamps(s["light"])[0]:
        way = way / np.linalg.norm(way)
        value += power * np.sqrt(np.clip(1 - (Tl @ way) ** 2, 0, 1))
        half = way - eye
        half /= np.linalg.norm(half, axis=1, keepdims=True)
        shine += power * .10 * np.clip(1 - (Tl * half).sum(1) ** 2, 0, 1) ** 40
    out = (1.6 * color * (value * tone)[:, None] + shine[:, None]) * (1 - .72 * deep)[:, None] * (.65 + .35 * along)[:, None]
    x, y, out = x[order], y[order], out[order].astype(np.float32)
    for dx, dy in ((1, 0), (0, 0)):
        img[y + dy, x + dx] = out


def shadows(V, points, way, R):
    """How much of the first lamp the head and its hair keep from each point, 0 to 1."""
    s = STATE
    way = way / np.linalg.norm(way)
    way = R.T @ way if s["motion"] == "turn" else way * [1, -1, -1]
    a = np.cross(way, [0, 1, 0]); a /= np.linalg.norm(a)
    frame, size, cell = np.stack([a, np.cross(way, a), way]), 420, 1.0
    put = lambda q: ((q - s["tip"] + [0, 0, 90]) @ frame.T) * [1 / cell, 1 / cell, 1] + [size / 2, size / 2, 0]
    q = put(V)
    near = rasterize(q[:, :2], 2000 - q[:, 2], s["F"], size, size, cull=0).depth.astype(np.float32)
    near = np.where(np.isfinite(near) & (near > 0), near, 1e9)
    if s["hair"]:
        h = put(s["hair"][0][::4])
        x, y = np.clip(h[:, 0].astype(int), 0, size - 1), np.clip(h[:, 1].astype(int), 0, size - 1)
        np.minimum.at(near, (y, x), (2000 - h[:, 2]).astype(np.float32))
    p = put(points)
    out = np.zeros(len(p), np.float32)
    for dx in (-1.5, 0, 1.5):
        for dy in (-1.5, 0, 1.5):
            x, y = np.clip((p[:, 0] + dx).astype(int), 0, size - 1), np.clip((p[:, 1] + dy).astype(int), 0, size - 1)
            out += np.clip((2000 - p[:, 2] - near[y, x] - 2.5) / 2, 0, 1) / 9
    return .9 * out[:, None]


def frame(job):
    k, (R, t), speed = job
    s, cam, V = STATE, STATE["cam"], STATE["V"]
    if s["move"]:  # lips and jaw that do not keep still
        d = V - s["tip"]
        jaw = np.exp(-((d - [0, -55, -20]) ** 2 / [30 ** 2, 24 ** 2, 40 ** 2]).sum(1))
        V = V + s["move"] * jaw[:, None] * [.3 * np.sin(k / 5.1), -abs(np.sin(k / 7.3)), .2 * np.sin(k / 3.7)]
    xy, z = cam.project(R, t, V)
    ras = rasterize(xy, z, s["F"], W, H, cull=-1)
    img = s["wall"].copy()
    ys, xs = np.nonzero(ras.mask)
    f, b = ras.tri[ys, xs], ras.bary[ys, xs]
    ids = s["F"][f]
    mix = lambda a: np.einsum("nk,nkj->nj", b, a[ids]).astype(np.float32)
    uv, n = mix(s["uv"]), mix(s["N"])
    grid = np.resize(np.arange(len(uv)), (-(-len(uv) // 1024), 1024))      # remap takes at most 32,767 rows

    def look(im):
        u, v = uv[grid, 0] * im.shape[1] - .5, uv[grid, 1] * im.shape[0] - .5
        return cv2.remap(im, u, v, cv2.INTER_CUBIC).reshape(grid.size, -1)[:len(uv)]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    T = s["T"][f]
    T = T - (T * n).sum(1, keepdims=True) * n
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-9)
    m = look(s["bump"])
    n = T * m[:, :1] * .8 + np.cross(n, T) * m[:, 1:2] * .8 + n * m[:, 2:]
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    nc = n @ R.T                                   # x right, y down, z into the scene
    lit = nc if s["motion"] == "turn" else n * [1, -1, -1]    # room light: fixed to the camera, or to the head
    key, ambient, sky = lamps(s["light"])
    shade = ambient + sky * -lit[:, 1:2]
    here = np.einsum("nk,nkj->nj", b, V[ids])
    lost = shadows(V, here, key[0][0], R) if s["light"] != "soft" else 0
    gloss = np.zeros((len(n), 1), np.float32)
    ray = np.stack([(xs + .5 - cam.cx) / cam.f, (ys + .5 - cam.cy) / cam.f, np.ones(len(xs))], 1)
    ray /= np.linalg.norm(ray, axis=1, keepdims=True)
    eye = ray if s["motion"] == "turn" else (ray @ R) * [1, -1, -1]
    for which, (way, power) in enumerate(key):
        way = way / np.linalg.norm(way)
        power = power * (1 - lost) if which == 0 else power
        shade = shade + power * np.clip((lit @ way + .15) / 1.15, 0, None)[:, None]
        half = way - eye
        half /= np.linalg.norm(half, axis=1, keepdims=True)
        gloss = gloss + power * .22 * np.clip((lit * half).sum(1), 0, None)[:, None] ** 28
    albedo = look(s["color"])
    if s["brows"] != "scan":
        albedo = thin_brows(albedo, here - s["tip"], s["brows"], s["tone"])
    if s["eyes"]:
        albedo = paint_eyes(albedo, here - s["tip"], *eyes_at(k, s["fps"], s["seed"]))
    img[ys, xs] = 1.25 * (albedo * shade + s["shine"] * gloss * look(s["spec"]))
    if s["hair"]:
        comb(img, ras.depth, R, t)
    rng = np.random.default_rng(s["seed"] * 100003 + k)
    img = cv2.remap(img, *s["maps"], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    img = cv2.GaussianBlur(img, (0, 0), .7)
    length = float(np.hypot(*speed))
    if length > .8:
        img = cv2.filter2D(img, -1, isp.motion_kernel(length, float(np.arctan2(speed[1], speed[0]))),
                           borderType=cv2.BORDER_REFLECT)
    img = img * 2 ** (.10 * np.sin(k / 17 + s["seed"]))
    img += s["dim"] * rng.normal(0, 1, img.shape).astype(np.float32) * np.sqrt(.014 ** 2 * np.clip(img, 0, None) + .004 ** 2)
    return np.clip(isp.linear_to_srgb(img) * 255 + .5, 0, 255).astype(np.uint8).tobytes()


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("out", type=Path)
    p.add_argument("--head", choices=VARIANTS, default="original")
    p.add_argument("--parts", choices=PARTS, default="scan", help="other ears and another neck on the same head")
    p.add_argument("--motion", choices=("turn", "orbit"), default="turn",
                   help="the head turns before a fixed phone, or the phone moves round a still head")
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--focal", type=float, default=1420, help="pixels; a phone's video is roughly 1200 to 1700 here")
    p.add_argument("--k1", type=float, default=-.02)
    p.add_argument("--move", type=float, default=0, help="millimetres the lips and jaw move meanwhile")
    p.add_argument("--dim", type=float, default=1, help="sensor noise, times the default: 3 is a dim room")
    p.add_argument("--clutter", action="store_true", help="hard edges behind the head")
    p.add_argument("--hair", choices=strands.STYLES, help="grow synthetic hair (hair.py) on the scan's bare scalp")
    p.add_argument("--light", choices=("soft", "hard", "side"), default="soft",
                   help="hard is one lamp high at a side, with cast shadows; side is a window beside the head and a lamp behind it")
    p.add_argument("--brows", choices=("scan", "light", "thin"), default="scan", help="fairer or thinner eyebrows")
    p.add_argument("--shine", type=float, default=1, help="how oily the skin is, times the default: 3 clips to white in places")
    p.add_argument("--eyes", action="store_true", help="open eyes, painted on, that blink and look about")
    p.add_argument("--below", type=float, default=0, help="degrees the camera stays below the face, so that the crown is never seen")
    p.add_argument("--away", type=float, default=0, help="millimetres from phone to head; 430 or 480 by the motion")
    p.add_argument("--aside", type=float, default=0, help="millimetres the head sits beside the middle of the picture")
    p.add_argument("--turn", type=float, default=72, help="degrees the head turns to each side")
    p.add_argument("--seconds", type=float, default=13)
    p.add_argument("--fps", type=int, default=15)
    p.add_argument("--jobs", type=int, default=4)
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    V, F, _, tip = load_head(a.head, a.parts)
    aim = tip + np.array([0, -12, -55])
    count, rng = round(a.seconds * a.fps), np.random.default_rng(a.seed)
    poses, yaw, pitch = path(a.motion, count, rng, aim, a.away, a.below, a.aside, a.turn)
    cam = Camera(W, H, a.focal, W / 2, H / 2)
    where = np.array([cam.project(R, t, (tip + [0, 0, -15])[None])[0][0] for R, t in poses])
    speeds = np.gradient(where, axis=0) * a.fps / 70                    # a 1/70 s exposure
    encoder = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(a.fps),
         "-i", "-", "-c:v", "libx264", "-preset", "medium", "-b:v", f"{a.fps * 0.4:.1f}M", "-g", str(a.fps),
         "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(a.out / "video.mp4")], stdin=subprocess.PIPE)
    with ProcessPoolExecutor(a.jobs, initializer=setup, initargs=(a.head, a.motion, a.focal, a.seed, a.k1, a.move, a.dim, a.clutter, a.hair, a.parts, a.light, a.eyes, a.fps, a.brows, a.shine)) as pool:
        for data in pool.map(frame, [(k, poses[k], speeds[k]) for k in range(count)]):
            encoder.stdin.write(data)
    encoder.stdin.close()
    if encoder.wait():
        raise SystemExit("ffmpeg failed")
    more = {}
    if a.hair:
        P = strands.grow(a.hair, V, F, normals(V, F), tip, a.seed)
        whole, origin, cell, only = strands.envelope(P, V, F)
        more = {"solid": np.packbits(whole), "hair": np.packbits(only), "shape": whole.shape, "origin": origin, "cell": cell}
    np.savez_compressed(a.out / "truth.npz", vertices=V.astype("<f4"), triangles=F.astype("<i4"), tip=tip, **more)
    (a.out / "truth.json").write_text(json.dumps({
        "head": a.head, "parts": a.parts, "hair": a.hair, "light": a.light, "eyes": a.eyes, "brows": a.brows, "shine": a.shine, "below": a.below, "away": a.away, "aside": a.aside, "motion": a.motion, "move": a.move, "dim": a.dim, "clutter": a.clutter, "seed": a.seed, "fps": a.fps, "width": W, "height": H,
        "focal": a.focal, "k1": a.k1, "yaw": yaw.round(3).tolist(), "pitch": pitch.round(3).tolist(),
        "frames": [{"R": R.round(8).tolist(), "t": t.round(5).tolist()} for R, t in poses]}))
    print(a.out, count, "frames")


if __name__ == "__main__":
    main()
