"""How far reconstructed hair is from the strands its video was rendered from.

    python tools/face_video/score_hair.py TRUTH.npz MESH.json MESH_hair.json

The face alone sets the similarity (score.py), so a hair error cannot hide in it. Distances are to the outer surface
of all strands and the head, in millimetres, split into what a view saw and what was filled in. `covered` is the
share of the true hair surface, by the same split of directions, with reconstructed hair within 10 mm; `missed` the mean
distance from the true hair surface to the nearest reconstructed hair, which hair that is not there makes long.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from score import score, surface, similarity


def envelope(z):
    shape = tuple(z["shape"])
    n = int(np.prod(shape))
    whole = np.unpackbits(z["solid"])[:n].reshape(shape).astype(bool)
    hair = np.unpackbits(z["hair"])[:n].reshape(shape).astype(bool)
    rim = whole & ~ndimage.binary_erosion(whole)
    at = np.argwhere(rim)
    return z["origin"] + (at + .5) * z["cell"], ndimage.binary_dilation(hair, iterations=1)[tuple(at.T)], whole


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("truth", type=Path)
    p.add_argument("face", type=Path)
    p.add_argument("hair", type=Path)
    p.add_argument("--worst", type=float, help="fail when what the views saw is further off than this, on average")
    a = p.parse_args()
    z = np.load(a.truth)
    P, N = surface(z["vertices"].astype(float), z["triangles"], z["tip"])
    face, hair = json.loads(a.face.read_text()), json.loads(a.hair.read_text())
    before = np.array(face["positions"], float)
    result, after, _ = score(before, cKDTree(P), P, N, z["tip"])
    s, R, t = similarity(before, after)
    x = s * np.array(hair["positions"], float).reshape(-1, 3) @ R.T + t
    F, seen = np.array(hair["triangles"]).reshape(-1, 3), np.array(hair["seen"], bool)
    area = np.linalg.norm(np.cross(x[F[:, 1]] - x[F[:, 0]], x[F[:, 2]] - x[F[:, 0]]), axis=1) / 2
    middle, measured = x[F].mean(1), seen[F].mean(1) > .5
    E, ishair, whole = envelope(z)
    d = cKDTree(E).query(middle, workers=-1)[0]
    cell = np.floor((middle - z["origin"]) / z["cell"]).astype(int)
    ok = ((cell >= 0) & (cell < whole.shape)).all(1)
    inside = np.zeros(len(cell), bool)
    inside[ok] = whole[tuple(cell[ok].T)]
    mm = lambda v: round(float(v), 2)
    mean = lambda m, v: mm((v[m] * area[m]).sum() / max(area[m].sum(), 1e-9))
    back = E[ishair & (E[:, 1] > z["tip"][1] - 140)]            # hair below the picture cannot be asked for
    gone = cKDTree(np.concatenate([x, middle])).query(back, workers=-1)[0]
    near = cKDTree(x).query(back, workers=-1)[0] < 10
    front = back[:, 2] > z["tip"][2] - 150
    print(json.dumps({
        "faceMean": result["mean"], "mean": mean(measured, d), "p90": mm(np.quantile(np.repeat(d[measured], np.maximum(1, area[measured].round().astype(int))), .9)),
        "outward": mean(measured, np.where(inside, -d, d)), "guessedMean": mean(~measured, d),
        "seenShare": mm(area[measured].sum() / area.sum()), "coveredFront": mm(near[front].mean()), "coveredBack": mm(near[~front].mean()),
        "missedFront": mm(gone[front].mean()), "missedBack": mm(gone[~front].mean())}))
    raise SystemExit(a.worst is not None and mean(measured, d) > a.worst)


if __name__ == "__main__":
    main()
