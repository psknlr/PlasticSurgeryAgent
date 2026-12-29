"""Paired check for synthetic_turn.mjs only. Two recordings of the SAME shape and texture."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from score import score, similarity, surface


def read(path):
    return json.loads(path.read_text())


def support(points, angles):
    # Orthographic convex outline: support in 24 in-plane directions for each camera.
    # This tests gross silhouette repeatability, not concavities, colours or accuracy of unseen surfaces.
    t = np.arange(24) * np.pi / 12
    return np.array([(np.outer(points[:, 0]*np.cos(a)-points[:, 2]*np.sin(a), np.cos(t)) +
                      np.outer(points[:, 1], np.sin(t))).max(axis=0) for a in np.radians(angles)])


def compare(dirs, method, truth, packed):
    target = np.asarray(truth["vertices"])
    outputs, outlines = [], []
    for root in dirs:
        mesh = read(root / (method + ".json"))
        head = read(root / (method + "_head.json"))
        p = np.asarray(mesh["positions"])
        h = np.asarray(head["positions"]).reshape(-1, 3)
        assert np.isfinite(p).all() and np.isfinite(h).all() and len(h) and p.shape == target.shape
        # Fit the face only. Same transform for the completed head.
        s, R, t = similarity(p, target)
        fit = s * p @ R.T + t
        outlines.append(support(s * h @ R.T + t, np.arange(0, 360, 10)))
        # Frontal edge at each profile, both oblique views and strictly lateral views.
        angles = [-90, -75, 75, 90]
        edge = np.abs(support(fit, angles) - support(target, angles))
        metrics, _, _ = score(p, *packed, np.array(mesh["triangles"]))
        outputs.append(dict(**metrics, profileEdgeMm=[round(float(edge[i, j]), 4)
                                                    for i, j in enumerate([0, 0, 12, 12])]))
    change = np.abs(outlines[0]-outlines[1])
    return dict(method=method, recordings=outputs, outlineRepeatMeanMm=round(float(change.mean()), 4),
                outlineRepeatP95Mm=round(float(np.quantile(change, .95)), 4),
                outlineRepeatMaxMm=round(float(change.max()), 4))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dirs", type=Path, nargs=2)
    parser.add_argument("methods", nargs="+")
    args = parser.parse_args()
    truth, other = [read(d / "truth.json") for d in args.dirs]
    if truth["vertices"] != other["vertices"] or truth["seed"] == other["seed"]:
        parser.error("Use two different noise seeds with the same shape.")
    tip = np.array(truth["tip"])
    P, N = surface(np.asarray(truth["vertices"]), np.asarray(truth["triangles"]), tip)
    packed = cKDTree(P), P, N, tip
    for name in args.methods:
        print(json.dumps(compare(args.dirs, name, truth, packed)), flush=True)
