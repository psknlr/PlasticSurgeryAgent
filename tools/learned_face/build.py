"""Carry the identity space of Google's GNM Head over to the page's face mesh: web/facefit/face_prior.bin.

    python tools/learned_face/build.py gnm_head.npz landmarks68.txt web/facefit/face_prior.bin

GNM Head 3.0 (Apache-2.0, https://github.com/google/GNM) is a statistical head learned from scans of more than 5,000
people. Its data file, gnm/shape/data/versions/v3_0/gnm_head.npz, is in that repository up to revision fdfa4f1, and its
landmarks are gnm/shape/data/landmarks/head_sparse_68.txt. Only the skin of the face is used here:

1. the canonical face mesh is laid over GNM's mean face (landmarks first, then non-rigid closest points);
2. each vertex of its third subdivision takes GNM's 170 head components at the place it lies on;
3. position, turn and size are taken out, since the cameras own them, and the components are turned so that the first
   say most about this part of the head; the first 100 are kept, all but a tenth of a millimetre of what faces do;
4. a few components of expression go along at 60 % of their spread, for eyelids and lips that are not at rest;
5. everything is expressed by control points of the first subdivision and stored in steps of 1/127.

Needs numpy, scipy and node.
"""
import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as sl
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parent
CANONICAL = HERE.parents[1] / "plasticraft/twin/data/canonical_face.json"
SHA256 = "66ec5b3b036bf72e1cdbc7c76de5fc69d11396370ee079609f62cf347db314f8"
KEEP, EXPRESSION = 100, (("left_eye", 4), ("right_eye", 4), ("lower_face", 8))
# The canonical mesh's vertices at the 68 usual landmarks.
AT = [127, 234, 93, 132, 58, 136, 150, 176, 152, 400, 379, 365, 288, 361, 323, 454, 356, 70, 63, 105, 66, 107, 336, 296,
      334, 293, 300, 168, 197, 5, 4, 75, 97, 2, 326, 305, 33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380, 61,
      39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181, 78, 82, 13, 312, 308, 317, 14, 87]


def similarity(x, y):
    mx, my = x.mean(0), y.mean(0)
    u, s, vt = np.linalg.svd((y - my).T @ (x - mx))
    d = np.diag([1, 1, np.sign(np.linalg.det(u @ vt))])
    R = u @ d @ vt
    k = np.trace(np.diag(s) @ d) / ((x - mx) ** 2).sum()
    return k, R, my - k * R @ mx


def normals(V, F):
    m, out = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]), np.zeros_like(V)
    for k in range(3):
        np.add.at(out, F[:, k], m)
    return out / np.maximum(1e-12, np.linalg.norm(out, axis=1, keepdims=True))


def register(X, Q, T, F, marks):
    """The canonical points moved onto the surface T, F: stiff at first, then softer."""
    use = np.arange(17, 68)                                     # the jaw line slides, it is no landmark
    k, R, t = similarity(X[AT][use], marks[use])
    Y = k * X @ R.T + t
    a, b, c = T[F[:, 0]], T[F[:, 1]], T[F[:, 2]]
    long = np.max([np.linalg.norm(b - a, axis=1), np.linalg.norm(c - a, axis=1), np.linalg.norm(c - b, axis=1)], axis=0)
    steps, n, P, N = np.maximum(1, np.ceil(long / .05)).astype(int), np.cross(b - a, c - a), [], []
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    for q in np.unique(steps):
        s = np.where(steps == q)[0]
        for i in range(q + 1):
            for j in range(q + 1 - i):
                P.append(a[s] * (1 - (i + j) / q) + b[s] * i / q + c[s] * j / q)
                N.append(n[s])
    P, N = np.concatenate(P), np.concatenate(N)
    tree, count = cKDTree(P), len(X)
    E = np.unique(np.sort(np.concatenate([Q[:, [0, 1]], Q[:, [1, 2]], Q[:, [2, 0]]]), 1), axis=0)
    m = len(E)
    G = sp.csr_matrix((np.r_[np.ones(m), -np.ones(m)], (np.r_[np.arange(m), np.arange(m)], np.r_[E[:, 0], E[:, 1]])), (m, count))
    smooth, start = (G.T @ G) @ (G.T @ G), Y.copy()
    for step in range(60):
        stiff, pull = [30, 10, 3, 1, .4, .15][step // 10], [5, 4, 3, 2, 1., .7][step // 10] * np.ones(68)
        pull[:17] = 0
        d, i = tree.query(Y, k=60)
        good = (N[i] * normals(Y, Q)[:, None]).sum(2) > .5
        j = np.where(good.any(1), good.argmax(1), 0)
        near, far = i[np.arange(count), j], d[np.arange(count), j]
        w = (good.any(1) & (far < 1)).astype(float) * (.05 if step < 10 else 1)
        A = sp.diags(w) + stiff * smooth + 1e-6 * sp.eye(count) + sp.csr_matrix((pull, (AT, AT)), (count, count))
        b_ = w[:, None] * (P[near] - Y)
        b_[AT] += pull[:, None] * (marks - Y[AT])
        Y = Y + sl.spsolve(A.tocsc(), b_ - stiff * (smooth @ (Y - start)))
    return Y, (k, R, t)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("gnm", type=Path)
    p.add_argument("landmarks", type=Path)
    p.add_argument("out", type=Path)
    a = p.parse_args()
    if hashlib.sha256(a.gnm.read_bytes()).hexdigest() != SHA256:
        p.error("not the gnm_head.npz this was made for (GNM Head 3.0 at revision fdfa4f1)")
    z = np.load(a.gnm, allow_pickle=False)
    T = z["template_vertex_positions"].astype(float) * 100       # centimetres
    group = {k: v > .5 for k, v in zip(z["vertex_group_names"], z["vertex_groups"])}
    skin = group["skin_exterior"] | group["eye_exteriors"] | group["upper_lip"] | group["lower_lip"]
    for name in ("mouth_sock", "eye_sockets", "teeth", "gums", "tongue", "eye_interiors"):
        skin &= ~group[name]
    F = z["triangles"][skin[z["triangles"]].all(1)]
    L = np.loadtxt(a.landmarks)
    marks = (T[L[:, [0, 2, 4]].astype(int)] * L[:, [1, 3, 5], None]).sum(1)
    model = json.loads(CANONICAL.read_text())
    Y, (k, R, t) = register(np.array(model["positions"], float), np.array(model["triangles"]), T, F, marks)

    with tempfile.TemporaryDirectory() as tmp:
        cage, levels = Path(tmp) / "cage.json", Path(tmp) / "levels.json"
        cage.write_text(json.dumps(Y.tolist()))
        subprocess.run(["node", HERE / "levels.mjs", cage, levels], check=True)
        m = json.loads(levels.read_text())
    n = m["n"]
    step = [sp.csr_matrix((s["weight"], s["index"], s["start"]), (n[q + 1], n[q])) for q, s in enumerate(m["steps"])]
    fine, tri = np.array(m["points"]).reshape(-1, 3), np.array(m["triangles"]).reshape(-1, 3)

    # Where each vertex of level 3 lies on GNM's skin: the closest place that faces the same way.
    A, B, C = T[F[:, 0]], T[F[:, 1]], T[F[:, 2]]
    W = np.array([(1 - i - j, i, j) for i in np.linspace(0, 1, 9) for j in np.linspace(0, 1 - i, max(1, round(9 * (1 - i))))])
    P = np.concatenate([A * w[0] + B * w[1] + C * w[2] for w in W])
    face, bary = np.tile(np.arange(len(F)), len(W)), np.repeat(W, len(F), 0)
    way = np.cross(B - A, C - A)
    way /= np.linalg.norm(way, axis=1, keepdims=True)
    d, i = cKDTree(P).query(fine, k=40)
    good = (way[face[i]] * normals(fine, tri)[:, None]).sum(2) > .3
    at = i[np.arange(len(fine)), np.where(good.any(1), good.argmax(1), 0)]
    f, w = F[face[at]], bary[at]
    mean = (T[f] * w[..., None]).sum(1)
    take = lambda basis: np.einsum("kfvc,fv->kfc", basis[:, f], w).reshape(len(basis), -1).T

    c0, J = mean - mean.mean(0), []
    for axis in np.eye(3):
        J += [np.tile(axis, (len(mean), 1)).ravel(), np.cross(axis, c0).ravel()]
    J = np.linalg.qr(np.array(J + [c0.ravel()]).T)[0]
    still = lambda D: D - J @ (J.T @ D)                          # without what moves, turns or grows the whole
    D = still(take(z["vertex_identity_basis"][:170].astype(float) * 100))
    value, V = np.linalg.eigh(D.T @ D)
    D = D @ V[:, np.argsort(-value)]
    names = z["expression_names"]
    pick = [q for start, count in EXPRESSION for q in [q for q, name in enumerate(names) if name.startswith(start)][:count]]
    X = still(take(z["expression_basis"][pick].astype(float) * 100))
    D = np.concatenate([D[:, :KEEP], .6 * X], 1)

    # As control points of level 1, in the canonical mesh's own frame.
    S = step[2] @ step[1]
    lu = sl.splu((S.T @ S + 1e-4 * sp.eye(n[1])).tocsc())
    control = lambda x: lu.solve(np.asarray(S.T @ x))
    middle = (control(mean) - t) @ R / k
    basis = np.stack([control(D[:, q].reshape(-1, 3)) @ R / k for q in range(D.shape[1])])
    scale = np.abs(basis).max((1, 2)) / 127
    steps = np.round(basis / scale[:, None, None]).astype(np.int8)
    a.out.write_bytes(np.array([n[1], len(basis), KEEP], np.uint32).tobytes() + middle.astype(np.float32).tobytes()
                      + scale.astype(np.float32).tobytes() + steps.tobytes())
    print(f"{a.out}: {a.out.stat().st_size} bytes; mean face {np.linalg.norm(S @ control(mean) - mean, axis=1).mean() * 10:.2f} mm from GNM's")


if __name__ == "__main__":
    main()
