"""Distance from a reconstructed face to the surface its video was rendered from.

    python tools/face_video/score.py TRUTH.npz MESH.json [MESH.json ...]

A browser reconstruction has no physical scale, so each mesh is first aligned to the truth by the best similarity
(iterative closest point, the closest 90 % of vertices). Then every vertex counts, in millimetres of the truth.
With --same, several meshes are compared over one patch of true skin that all of them cover: a mesh that reaches less far
round the head, or puts its vertices elsewhere, gains nothing by it.
MESH.json is {"positions": [[x, y, z], ...], "triangles": [[i, j, k], ...]} in the canonical face's axes.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree


def surface(V, F, tip, reach=170., step=.45):
    """Dense samples of the truth near the face, with their triangle's normal."""
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    keep = (np.linalg.norm((a + b + c) / 3 - tip, axis=1) < reach) & (area > 1e-9) & (n[:, 2] > -.6 * area)
    a, b, c, n = a[keep], b[keep], c[keep], n[keep] / area[keep, None]
    long = np.max([np.linalg.norm(b - a, axis=1), np.linalg.norm(c - a, axis=1), np.linalg.norm(c - b, axis=1)], axis=0)
    P, N = [], []
    for k in np.unique(m := np.maximum(1, np.ceil(long / step)).astype(int)):
        s = m == k
        i, j = np.array([(i, j) for i in range(k + 1) for j in range(k + 1 - i)]).T / k
        P.append((a[s, None] + i[None, :, None] * (b - a)[s, None] + j[None, :, None] * (c - a)[s, None]).reshape(-1, 3))
        N.append(np.repeat(n[s], len(i), axis=0))
    return np.concatenate(P), np.concatenate(N)


def similarity(x, y):
    mx, my = x.mean(0), y.mean(0)
    u, s, vt = np.linalg.svd((y - my).T @ (x - mx))
    d = np.diag([1, 1, np.sign(np.linalg.det(u @ vt))])
    R = u @ d @ vt
    k = np.trace(np.diag(s) @ d) / ((x - mx) ** 2).sum()
    return k, R, my - k * R @ mx


def score(positions, tree, P, N, tip, triangles=None):
    p = np.asarray(positions, float)
    x = (p - p[1]) * 10 + tip
    for k in range(60):
        d, i = tree.query(x, workers=-1)
        q = x - ((x - P[i]) * N[i]).sum(1, keepdims=True) * N[i]        # onto the tangent plane: slides freely
        near = d <= np.quantile(d, .9 if k > 8 else .75)
        s, R, t = similarity(x[near], q[near])
        moved = s * x @ R.T + t
        done, x = np.abs(moved - x).max() < 1e-3, moved
        if done:
            break
    d, i = tree.query(x, workers=-1)
    r = x - P[i]
    along = (r * N[i]).sum(1)
    e = np.hypot(along, np.maximum(0, np.linalg.norm(r - along[:, None] * N[i], axis=1) - .3))
    nose = (np.abs(x[:, 0] - tip[0]) < 19) & (x[:, 1] > tip[1] - 14) & (x[:, 1] < tip[1] + 42)
    if triangles is not None:                       # how far the shading is off: noise shows here before it shows in distance
        a, b, c = (x[triangles[:, k]] for k in range(3))
        m, n = np.cross(b - a, c - a), np.zeros_like(x)
        for k in range(3):
            np.add.at(n, triangles[:, k], m)
        turn = np.degrees(np.arccos(np.clip((n / np.linalg.norm(n, axis=1, keepdims=True) * N[i]).sum(1), -1, 1)))
    mm = lambda v: round(float(v), 3)
    return {"mean": mm(e.mean()), "median": mm(np.median(e)), "p95": mm(np.quantile(e, .95)), "max": mm(e.max()),
            "noseMean": mm(e[nose].mean()), "noseP95": mm(np.quantile(e[nose], .95)), "vertices": len(e),
            **({"normalDeg": mm(np.median(turn))} if triangles is not None else {})}, x, e


def same(meshes, tree, P, N, tip, points=30000):
    """From the true skin to each mesh, where every mesh has some: distance along the mesh's normal."""
    pick = np.random.RandomState(1).permutation(len(P))[:points]
    q, n, both, far, least = P[pick], N[pick], np.ones(min(points, len(P)), bool), [], np.inf
    for mesh in meshes:
        F, x = np.array(mesh["triangles"]), score(mesh["positions"], tree, P, N, tip)[1]
        a, b, c = (x[F[:, k]] for k in range(3))
        m = np.cross(b - a, c - a)
        m /= np.linalg.norm(m, axis=1, keepdims=True) + 1e-12
        inside = [(1 - i - j, i, j) for i in (0, .33, .67, 1) for j in (0, .33, .67, 1) if i + j <= 1.01]
        S, m = np.concatenate([a * u + b * v + c * w for u, v, w in inside]), np.tile(m, (len(inside), 1))
        d, i = cKDTree(S).query(q, workers=-1)
        along = np.abs(((q - S[i]) * m[i]).sum(1))
        both &= (np.sqrt(np.maximum(0, d ** 2 - along ** 2)) < 1.2) & ((n * m[i]).sum(1) > .2)
        far.append(along)
        least = np.minimum(least, d)
    both &= least < 3                               # elsewhere there is no face; a mesh that is wrong here still counts
    r = q - tip
    nose = both & (np.abs(r[:, 0]) < 19) & (r[:, 1] > -14) & (r[:, 1] < 42)
    return [{"sameMean": round(float(e[both].mean()), 3), "sameNose": round(float(e[nose].mean()), 3),
             "sameP95": round(float(np.quantile(e[both], .95)), 3), "points": int(both.sum())} for e in far]


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("truth", type=Path)
    p.add_argument("mesh", type=Path, nargs="+")
    p.add_argument("--worst", type=float, help="fail when a mesh's mean distance is above this many millimetres")
    p.add_argument("--same", action="store_true", help="also compare them over the same true skin")
    a = p.parse_args()
    z = np.load(a.truth)
    P, N = surface(z["vertices"].astype(float), z["triangles"], z["tip"])
    tree, bad = cKDTree(P), 0
    for path in a.mesh:
        mesh = json.loads(path.read_text())
        r, _, _ = score(mesh["positions"], tree, P, N, z["tip"], np.array(mesh["triangles"]) if "triangles" in mesh else None)
        print(json.dumps({"mesh": path.stem, **r}), flush=True)
        bad += a.worst is not None and r["mean"] > a.worst
    if a.same:
        for path, r in zip(a.mesh, same([json.loads(m.read_text()) for m in a.mesh], tree, P, N, z["tip"])):
            print(json.dumps({"mesh": path.stem, **r}), flush=True)
    raise SystemExit(1 if bad else 0)


if __name__ == "__main__":
    main()
