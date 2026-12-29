"""Horizontal silhouette errors for synthetic_turn meshes, aligned by vertex correspondence."""
import json
import sys
from pathlib import Path

import numpy as np
from score import similarity


def profile(xyz, edges, levels):
    # Orthographic projection. Intersect ALL triangle edges at 2 mm intervals, then take the front envelope.
    a, b = xyz[edges.T]
    rays = np.deg2rad([-90, -75, 75, 90])
    directions = np.column_stack([-np.cos(rays)*np.sign(rays), np.zeros(4), np.abs(np.sin(rays))])
    rows = []
    for y in levels:
        mask = (a[:, 1] <= y) != (b[:, 1] <= y)
        start, delta = a[mask], b[mask] - a[mask]
        cuts = start + delta * ((y - start[:, 1])/delta[:, 1])[:, None]
        rows.append((cuts @ directions.T).max(axis=0))
    return np.asarray(rows)


def main(directory, methods):
    truth = json.loads((directory / "truth.json").read_text())
    v, f = np.asarray(truth["vertices"]), np.asarray(truth["triangles"])
    edges = np.unique(np.sort(np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1), axis=0)
    levels = np.arange(-60, 61, 2)
    ref = profile(v, edges, levels)
    for name in methods:
        mesh = json.loads((directory / (name + ".json")).read_text())
        assert np.array_equal(mesh["triangles"], f)
        p = np.asarray(mesh["positions"])
        s, r, t = similarity(p, v)
        err = np.abs(profile(s*p @ r.T + t, edges, levels) - ref)
        print(json.dumps(dict(method=name, seed=truth["seed"], profileMeanMm=round(float(err.mean()), 4),
                              profileP95Mm=round(float(np.quantile(err, .95)), 4),
                              perYawMm=err.mean(axis=0).round(4).tolist())))


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2:])
