"""Whether reconstructed strands run the way the hair they were filmed from does.

    python tools/face_video/score_strands.py TRUTH.npz MESH.json STRANDS.bin...

For films by studio.py. STRANDS is a folder with s_points and s_starts (run.mjs). At the joints of the reconstructed strands that lie within 8 mm of
true ones near the outside of the hair, the angle between their direction and the true one's nearby (degrees, 57 for pure chance), over the part that views saw
and the rest; and how far strands are from true ones.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from score import score, surface, similarity
from score_hair import envelope


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("truth", type=Path)
    p.add_argument("face", type=Path)
    p.add_argument("strands", type=Path)
    a = p.parse_args()
    z = np.load(a.truth)
    P, N = surface(z["vertices"].astype(float), z["triangles"], z["tip"])
    before = np.array(json.loads(a.face.read_text())["positions"], float)
    s, R, t = similarity(before, score(before, cKDTree(P), P, N, z["tip"])[1])
    x = s * np.fromfile(a.strands / "s_points", "<f4").reshape(-1, 3).astype(float) @ R.T + t
    st = np.fromfile(a.strands / "s_starts", "<u4").astype(int)
    seen = np.repeat(np.fromfile(a.strands / "s_seen", "<f4"), np.diff(st))
    d = np.gradient(x, axis=0)
    ok = np.ones(len(x), bool); ok[st[:-1]] = False; ok[st[1:] - 1] = False
    d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
    T = z["strands"].astype(float)
    e = np.diff(T, axis=1); far = np.linalg.norm(e, axis=2); live = far > 1e-3
    q, e = ((T[:, 1:] + T[:, :-1]) / 2)[live], (e / np.maximum(far, 1e-9)[..., None])[live]
    rim = cKDTree(envelope(z)[0])
    outer = rim.query(q, workers=-1)[0] < 9
    q, e = q[outer], e[outer]
    near, i = cKDTree(q).query(x, k=12, distance_upper_bound=8, workers=-1)
    has = np.isfinite(near).sum(1) >= 4
    use = ok & has
    v = e[np.minimum(i[use], len(q) - 1)]; w = (np.isfinite(near[use]) / (1 + np.where(np.isfinite(near[use]), near[use], 0) ** 2))[..., None]
    M = np.einsum("nki,nkj->nij", v * w, v)
    axis = np.linalg.eigh(M)[1][:, :, 2]
    turn = np.degrees(np.arccos(np.clip(np.abs((axis * d[use]).sum(1)), 0, 1)))
    out = rim.query(x, workers=-1)[0]
    r = lambda v: round(float(v), 1) if len(np.atleast_1d(v)) else None
    S = seen[use] > .6
    print(json.dumps({"strands": len(st) - 1, "degrees": {"seen": r(np.median(turn[S])), "seen75": r(np.quantile(turn[S], .75)), "unseen": r(np.median(turn[~S])) if (~S).any() else None}, "near": r(100 * has.mean()), "toRim": r(np.median(out))}))


if __name__ == "__main__":
    main()
