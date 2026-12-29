"""How far the ears and the neck of a reconstruction are from the head its video was rendered from.

    python tools/face_video/score_sides.py TRUTH.npz MESH.json MESH_head.json

The face alone sets the similarity (score.py). Distances are in millimetres from the true skin of the ears, and of the
front and sides of the neck, to the reconstructed surface. Where run.mjs also saved the plain head, before anything was
measured, that is scored too. A half-hidden ear is an estimate and is told apart by `measured`.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from score import score, similarity, surface


def scatter(V, F, n=400_000):
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    cross = np.cross(b - a, c - a)
    area = np.linalg.norm(cross, axis=1)
    rng = np.random.default_rng(0)
    i = rng.choice(len(F), n, p=area / area.sum())
    u, v = rng.random((2, n))
    out = u + v > 1
    u[out], v[out] = 1 - u[out], 1 - v[out]
    return a[i] + u[:, None] * (b - a)[i] + v[:, None] * (c - a)[i], cross[i] / area[i, None]


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("truth", type=Path)
    p.add_argument("face", type=Path)
    p.add_argument("head", type=Path)
    p.add_argument("--worst", type=float, help="fail when the ears or the neck are further off than this, on average")
    a = p.parse_args()
    z = np.load(a.truth)
    P, N = surface(z["vertices"].astype(float), z["triangles"], z["tip"])
    before, head = np.array(json.loads(a.face.read_text())["positions"], float), json.loads(a.head.read_text())
    s, R, t = similarity(before, score(before, cKDTree(P), P, N, z["tip"])[1])
    Q, M = scatter(z["vertices"].astype(float) - z["tip"], z["triangles"])
    x, y, d = np.abs(Q[:, 0]), Q[:, 1], Q[:, 2]                  # millimetres from the tip of the nose
    parts = {"ears": (x > 76) & (y > -38) & (y < 58) & (d > -165) & (d < -88) & (M[:, 0] * np.sign(Q[:, 0]) + .6 * M[:, 2] > .15),
             "neck": (y < -62) & (y > -125) & (d < -75) & (x < 75) & (M[:, 2] > -.35) & (M[:, 1] > -.9)}
    F, out = np.array(head["triangles"]).reshape(-1, 3), {"measured": head["measured"]}
    for name, key in (("plain", "plain"), ("result", "positions")):
        if key in head:
            near = cKDTree(scatter(s * np.array(head[key], float).reshape(-1, 3) @ R.T + t - z["tip"], F)[0])
            for part, on in parts.items():
                far = near.query(Q[on], workers=-1)[0]
                out[f"{name} {part}"] = {"mean": round(float(far.mean()), 2), "p90": round(float(np.quantile(far, .9)), 2)}
    print(json.dumps(out))
    raise SystemExit(a.worst is not None and max(out[f"result {part}"]["mean"] for part in parts) > a.worst)


if __name__ == "__main__":
    main()
