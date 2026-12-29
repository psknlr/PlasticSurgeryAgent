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


def path(motion: str, count: int, rng, aim, away: float = 0):
    """Camera pose per frame in the head's own frame, and the light's rotation (a turning head moves under it)."""
    t = np.linspace(0, 1, count)
    knots = [0, .06, .24, .30, .58, .64, .76, .82, .91, 1]
    yaw = np.interp(t, knots, [0, 0, -72, -72, 72, 72, 0, 0, 0, 0])
    pitch = np.interp(t, knots, [0, 0, 3, 3, -3, -3, 0, -20, 22, 0])
    soft = np.hanning(2 * max(3, count // 30) + 1)
    smooth = lambda v: np.convolve(np.pad(v, len(soft) // 2, mode="edge"), soft / soft.sum(), mode="valid")
    drift = lambda scale: smooth(smooth(rng.normal(0, scale * 4, count)))
    yaw, pitch, roll = smooth(yaw) + drift(.8), smooth(pitch) + drift(.8), drift(1.0)
    dist = (away or (430 if motion == "turn" else 480)) + drift(8) + (12 * np.sin(5 * t))
    sx, sy = drift(5), drift(5)
    poses = []
    for a, e, r, d, x, y in zip(np.radians(yaw), np.radians(pitch), np.radians(roll), dist, sx, sy):
        view = np.array([np.sin(a) * np.cos(e), np.sin(e), np.cos(a) * np.cos(e)])
        right = np.array([np.cos(a), 0, -np.sin(a)])
        up = np.cross(view, right)
        right, up = np.cos(r) * right + np.sin(r) * up, np.cos(r) * up - np.sin(r) * right
        R = np.stack([right, -up, -view])
        poses.append((R, np.array([x, y, d]) - R @ aim))
    return poses, yaw, pitch


STATE = {}


def setup(variant, motion, focal, seed, k1, move, dim, clutter, style=None, parts="scan"):
    V, F, uv, tip = load_head(variant, parts)
    tex = lambda name: cv2.imread(str(HEAD / name)).astype(np.float32) / 255
    rng = np.random.default_rng(seed + 999)
    wall = cv2.resize(rng.random((18, 12, 3)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    if clutter:  # a shelf's worth of hard edges behind the head, some of them the colour of skin
        for _ in range(260):
            x, y, w, h = rng.integers([0, 0, 15, 15], [W, H, 220, 160])
            wall[y:y + h, x:x + w] = rng.choice([rng.random(3) * 3 - 1, [.1, .6, 1.4]])
    N = normals(V, F)
    STATE["hair"] = None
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
    for way, power in ((np.array([-.5, -.55, -.67]), .62), (np.array([.75, -.1, -.65]), .26)):
        way = way / np.linalg.norm(way)
        value += power * np.sqrt(np.clip(1 - (Tl @ way) ** 2, 0, 1))
        half = way - eye
        half /= np.linalg.norm(half, axis=1, keepdims=True)
        shine += power * .10 * np.clip(1 - (Tl * half).sum(1) ** 2, 0, 1) ** 40
    out = (1.6 * color * (value * tone)[:, None] + shine[:, None]) * (1 - .72 * deep)[:, None] * (.65 + .35 * along)[:, None]
    x, y, out = x[order], y[order], out[order].astype(np.float32)
    for dx, dy in ((1, 0), (0, 0)):
        img[y + dy, x + dx] = out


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
    key = np.array([-.5, -.55, -.67]), np.array([.75, -.1, -.65])
    shade = .42 + .16 * -lit[:, 1:2]
    gloss = np.zeros((len(n), 1), np.float32)
    ray = np.stack([(xs + .5 - cam.cx) / cam.f, (ys + .5 - cam.cy) / cam.f, np.ones(len(xs))], 1)
    ray /= np.linalg.norm(ray, axis=1, keepdims=True)
    eye = ray if s["motion"] == "turn" else (ray @ R) * [1, -1, -1]
    for way, power in zip(key, (.62, .26)):
        way = way / np.linalg.norm(way)
        shade = shade + power * np.clip((lit @ way + .15) / 1.15, 0, None)[:, None]
        half = way - eye
        half /= np.linalg.norm(half, axis=1, keepdims=True)
        gloss = gloss + power * .22 * np.clip((lit * half).sum(1), 0, None)[:, None] ** 28
    img[ys, xs] = 1.25 * (look(s["color"]) * shade + gloss * look(s["spec"]))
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
    p.add_argument("--away", type=float, default=0, help="millimetres from phone to head; 430 or 480 by the motion")
    p.add_argument("--seconds", type=float, default=13)
    p.add_argument("--fps", type=int, default=15)
    p.add_argument("--jobs", type=int, default=4)
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    V, F, _, tip = load_head(a.head, a.parts)
    aim = tip + np.array([0, -12, -55])
    count, rng = round(a.seconds * a.fps), np.random.default_rng(a.seed)
    poses, yaw, pitch = path(a.motion, count, rng, aim, a.away)
    cam = Camera(W, H, a.focal, W / 2, H / 2)
    where = np.array([cam.project(R, t, (tip + [0, 0, -15])[None])[0][0] for R, t in poses])
    speeds = np.gradient(where, axis=0) * a.fps / 70                    # a 1/70 s exposure
    encoder = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(a.fps),
         "-i", "-", "-c:v", "libx264", "-preset", "medium", "-b:v", f"{a.fps * 0.4:.1f}M", "-g", str(a.fps),
         "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(a.out / "video.mp4")], stdin=subprocess.PIPE)
    with ProcessPoolExecutor(a.jobs, initializer=setup, initargs=(a.head, a.motion, a.focal, a.seed, a.k1, a.move, a.dim, a.clutter, a.hair, a.parts)) as pool:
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
        "head": a.head, "parts": a.parts, "hair": a.hair, "motion": a.motion, "move": a.move, "dim": a.dim, "clutter": a.clutter, "seed": a.seed, "fps": a.fps, "width": W, "height": H,
        "focal": a.focal, "k1": a.k1, "yaw": yaw.round(3).tolist(), "pitch": pitch.round(3).tolist(),
        "frames": [{"R": R.round(8).tolist(), "t": t.round(5).tolist()} for R, t in poses]}))
    print(a.out, count, "frames")


if __name__ == "__main__":
    main()
