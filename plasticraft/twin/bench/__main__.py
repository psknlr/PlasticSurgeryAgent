"""Render a synthetic phone capture of the reference head and its ground truth.

    python -m plasticraft.twin.bench --out DIR [--seed 1] [--scenario handheld|tripod]

See ``plasticraft.twin.bench`` for what is written where.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from .. import kit
from . import isp

HERE = Path(__file__).resolve().parent
STATIC = HERE.parents[1] / "api" / "static"
F = np.diag([1.0, -1.0, -1.0])  # three.js camera axes (y up, looking down -z) to OpenCV's (y down, looking down +z)


def _dir(azimuth: float, elevation: float) -> list[float]:
    """A unit vector: azimuth from +z (the face's direction) towards +x, elevation towards +y, in degrees."""
    a, e = np.radians(azimuth), np.radians(elevation)
    return [float(np.cos(e) * np.sin(a)), float(np.sin(e)), float(np.cos(e) * np.cos(a))]


def params(seed: int, scenario: str, width: int, height: int, focal: float, per_ring: int,
           principal_offset: tuple[float, float] | None = None) -> dict:
    """The capture protocol the bench follows, in millimetres and degrees: three rings, then three hold-outs.
    ``principal_offset`` is the principal point's distance from the image centre in pixels; left out, it is
    (3, -4) for the handheld phone and nothing for the one on a tripod."""
    handheld = scenario == "handheld"
    dx, dy = principal_offset if principal_offset is not None else ((3.0, -4.0) if handheld else (0.0, 0.0))
    card, bar = kit.ScaleCard(), kit.CheckBar()
    cw, ch = card.card_mm
    return {
        "seed": seed, "width": width, "height": height, "focalPx": focal,
        "principal": [width / 2 + dx, height / 2 + dy],
        "exposure": 1.0, "environment": 0.8, "light": {"az": 30, "el": 28, "fill": 0.6},
        "aimOffsetMm": [0.0, -30.0, -60.0], "radiusMm": 560.0, "yawFrom": -78.0, "yawTo": 78.0,
        "rings": [{"pitch": -16.0, "n": per_ring}, {"pitch": 4.0, "n": per_ring}, {"pitch": 24.0, "n": per_ring}],
        "holdouts": [{"name": "front", "yaw": 2.0, "pitch": 10.0}, {"name": "oblique", "yaw": 41.0, "pitch": -7.0},
                     {"name": "side", "yaw": -74.0, "pitch": 12.0}],
        "jitter": ({"posMm": 15.0, "aimDeg": 1.5, "rollDeg": 4.0, "yawDeg": 2.5, "pitchDeg": 2.5, "radiusMm": 30.0}
                   if handheld else {"posMm": 2.0, "aimDeg": 0.3, "rollDeg": 0.5, "yawDeg": 0.5, "pitchDeg": 0.5,
                                     "radiusMm": 5.0}),
        # the scale card hangs on the chest, tilted up 38 degrees; the check strip lies across the left shoulder
        # (+x is the subject's left), running out from the neck and facing up and forward, so the front and the
        # left of the rings see both its markers
        "cards": {
            "charuco": {"url": "/cards/scale_card.png", "widthMm": cw, "heightMm": ch, "offsetMm": [-10.0, -165.0, 40.0],
                        "normal": _dir(0.0, 38.0), "up": [0.0, 1.0, 0.0]},
            "check": {"url": "/cards/check_bar.png", "widthMm": bar.card_mm[0], "heightMm": bar.card_mm[1],
                      "offsetMm": [130.0, -140.0, -100.0], "normal": _dir(50.0, 45.0), "up": [-1.0, 0.35, 0.0]},
        },
    }


class _Handler(http.server.SimpleHTTPRequestHandler):
    roots: dict[str, Path] = {}

    def translate_path(self, path: str) -> str:
        path = path.split("?", 1)[0].split("#", 1)[0]
        for prefix, root in self.roots.items():
            if path.startswith(prefix):
                rel = Path(*[p for p in path[len(prefix):].split("/") if p not in ("", ".", "..")])
                return str(root / rel)
        return str(Path("/nonexistent"))

    def log_message(self, *a):  # quiet
        pass


def serve(roots: dict[str, Path]):
    handler = type("H", (_Handler,), {"roots": roots})
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def card_points(card_spec: dict, matrix_world: list[float], mm_per_unit: float, page_mm: np.ndarray) -> np.ndarray:
    """World millimetres of points given on a card's page (millimetres from its top-left corner, y down)."""
    M = np.asarray(matrix_world, dtype=np.float64).reshape(4, 4).T
    R, t = M[:3, :3], M[:3, 3] * mm_per_unit
    w, h = card_spec["widthMm"], card_spec["heightMm"]
    local = np.column_stack([page_mm[:, 0] - w / 2, h / 2 - page_mm[:, 1], np.zeros(len(page_mm))])
    return local @ R.T + t


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--scenario", choices=sorted(isp.SCENARIOS), default="handheld")
    ap.add_argument("--width", type=int, default=1512)
    ap.add_argument("--height", type=int, default=2016)
    ap.add_argument("--focal", type=float, default=2600.0, help="focal length in pixels (about 1.7x on a phone)")
    ap.add_argument("--principal-offset", type=float, nargs=2, metavar=("DX", "DY"),
                    help="the principal point's distance from the image centre in pixels "
                         "(default: 3 -4 handheld, 0 0 on a tripod)")
    ap.add_argument("--per-ring", type=int, default=12)
    ap.add_argument("--keep-renders", action="store_true")
    a = ap.parse_args(argv)

    out: Path = a.out
    cards_dir, render_dir = out / "_cards", out / "_render"
    capture_dir, truth_dir = out / "capture", out / "truth"
    for d in (cards_dir, render_dir, capture_dir, truth_dir):
        d.mkdir(parents=True, exist_ok=True)
    card, bar = kit.ScaleCard(), kit.CheckBar()
    cv2.imwrite(str(cards_dir / "scale_card.png"), card.image())
    cv2.imwrite(str(cards_dir / "check_bar.png"), bar.image())

    p = params(a.seed, a.scenario, a.width, a.height, a.focal, a.per_ring, a.principal_offset)
    (render_dir / "params.json").write_text(json.dumps(p, indent=1))
    httpd = serve({"/static/": STATIC, "/bench/": HERE / "web", "/cards/": cards_dir})
    url = f"http://127.0.0.1:{httpd.server_address[1]}/bench/bench.html"
    env = dict(os.environ)
    if "NODE_PATH" not in env:
        env["NODE_PATH"] = subprocess.run(["npm", "root", "-g"], capture_output=True, text=True).stdout.strip()
    t0 = time.time()
    try:
        subprocess.run(["node", str(HERE / "web" / "render.cjs"), url, str(render_dir), str(render_dir / "params.json")],
                       check=True, env=env)
    finally:
        httpd.shutdown()
    r = json.loads((render_dir / "render.json").read_text())
    mm = float(r["mmPerUnit"])

    # ground truth, in millimetres and COLMAP's camera conventions
    f, (cx, cy) = float(r["focalPx"]), r["principal"]
    phone = isp.SCENARIOS[a.scenario]
    k1 = phone.k1
    cams = {}
    for fr in r["frames"]:
        M = np.asarray(fr["matrixWorld"], dtype=np.float64).reshape(4, 4).T  # camera → world, scene units
        Rw, cw = M[:3, :3], M[:3, 3] * mm
        R = F @ Rw.T
        t = -R @ cw
        fr["file"] = (f"h_{fr['name']}.jpg" if fr["holdout"] else f"f{fr['index']:03d}.jpg")
        cams[fr["file"]] = {"R": R.tolist(), "t": t.tolist(), "centre": cw.tolist(), "holdout": fr["holdout"],
                            "yaw": fr["yaw"], "pitch": fr["pitch"]}
    positions = np.frombuffer(base64.b64decode(r["mesh"]["positions"]), dtype=np.float32).reshape(-1, 3) * mm
    triangles = np.frombuffer(base64.b64decode(r["mesh"]["triangles"]), dtype=np.uint32).reshape(-1, 3)
    np.savez_compressed(truth_dir / "head.npz", positions=positions.astype(np.float64), triangles=triangles)

    cs, bs = p["cards"]["charuco"], p["cards"]["check"]
    board_page = card.corners_mm()[:, :2] + card.margin_mm
    charuco_world = card_points(cs, r["cards"]["charuco"]["matrixWorld"], mm, board_page)
    m2 = bar.marker_mm / 2
    check = {}
    for mid, (ux, uy) in zip(bar.ids, bar.centres_page_mm()):
        corners = np.array([[ux - m2, uy - m2], [ux + m2, uy - m2], [ux + m2, uy + m2], [ux - m2, uy + m2]])
        check[str(mid)] = {"centre": card_points(bs, r["cards"]["check"]["matrixWorld"], mm, np.array([[ux, uy]]))[0].tolist(),
                           "corners": card_points(bs, r["cards"]["check"]["matrixWorld"], mm, corners).tolist()}

    # develop every frame as the phone would, and write what the phone app uploads
    rng = np.random.default_rng(a.seed * 1009 + 17)
    maps = isp.distort_maps(a.width, a.height, f, cx, cy, k1)
    order = [fr for fr in r["frames"] if not fr["holdout"]]
    shaken = set(rng.choice([fr["index"] for fr in order], size=min(phone.shaken_frames, len(order)), replace=False).tolist()) \
        if phone.shaken_frames else set()
    frames, developed = [], {}
    for k, fr in enumerate(r["frames"]):
        img = cv2.imread(str(render_dir / fr["png"]), cv2.IMREAD_COLOR)
        jpg, how = isp.develop(img, phone, rng, maps, fr["index"] in shaken)
        (capture_dir / fr["file"]).write_bytes(jpg)
        developed[fr["file"]] = how
        entry = {"file": fr["file"], "sha256": hashlib.sha256(jpg).hexdigest(), "bytes": len(jpg),
                 "role": "holdout" if fr["holdout"] else "capture", "t_ms": 450 * k,
                 # what a phone's gyroscope reports: the angle walked round the subject, roughly
                 "orientation": {"yaw": round(fr["yaw"] + float(rng.normal(0, 3)), 1),
                                 "pitch": round(fr["pitch"] + float(rng.normal(0, 3)), 1)}}
        if fr["holdout"]:
            entry["holdout_view"] = fr["name"]
        frames.append(entry)
    manifest = {
        "schema": "plasticraft.capture/1",
        "capture_id": f"bench-{a.scenario}-{a.seed}",
        "subject": {"kind": "face", "synthetic": True,
                    "source": "Infinite, 3D Head Scan by Lee Perry-Smith (Infinite Realities), CC BY 3.0, via three.js"},
        "consent": {"scope": ["reconstruction", "research"], "synthetic": True},
        "device": {"model": "bench phone (synthetic)", "camera": "rear, 1.7x", "width": a.width, "height": a.height},
        "protocol": "face-rings-v1",
        "kit": {"scale_card": card.spec(), "check_bar": bar.spec()},
        "frames": frames,
    }
    (capture_dir / "manifest.json").write_text(json.dumps(manifest, indent=1))
    truth = {
        "scenario": a.scenario, "seed": a.seed, "mm_per_unit": mm,
        "camera": {"model": "SIMPLE_RADIAL", "width": a.width, "height": a.height, "f": f, "cx": cx, "cy": cy, "k1": k1},
        "cameras": cams, "isp": {"phone": isp.describe(phone), "frames": developed, "shaken": sorted(shaken)},
        "scale_card": {"corners_world_mm": charuco_world.tolist(), "corner_ids": list(range(len(charuco_world)))},
        "check_bar": check, "landmarks_mm": r["landmarks"], "head_centre_mm": r["headCentre"],
        "params": p, "render_seconds": r.get("renderSeconds"), "renderer": r.get("renderer"),
    }
    (truth_dir / "truth.json").write_text(json.dumps(truth, indent=1))
    if not a.keep_renders:
        shutil.rmtree(render_dir)
    print(f"bench capture: {len(frames)} frames ({sum(fr['role'] == 'holdout' for fr in frames)} hold-outs) in "
          f"{capture_dir}, ground truth in {truth_dir}; {time.time() - t0:.0f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
