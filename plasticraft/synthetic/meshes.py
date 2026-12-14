"""Synthetic 3D surfaces for the research pathways.

R3 (digital twin): a cheek surface with a circular defect below the lower eyelid. A closure
scenario prescribes how the defect rim is drawn together (the tension vector); a
heterogeneous membrane model, solved with successive over-relaxation, spreads that
displacement through surrounding tissue. The lower-eyelid margin is a free edge, so a
vertical tension vector pulls it down: the classic mechanism of ectropion after cheek
reconstruction. This is a didactic model with explicit assumptions, not a validated
biomechanical solver; outputs carry the simulation label everywhere.

R5 (breast reconstruction): a torso height field with a native and a reconstructed breast.
"""

from __future__ import annotations

import math
import random
from typing import Any, Optional

# ----------------------------------------------------------------------------------------
# R3 — cheek defect closure model
# ----------------------------------------------------------------------------------------

TWIN_GRID = {"nx": 33, "ny": 25, "h": 2.5, "x0": -40.0, "y0": -30.0}
LID_FREE_X = (-22.0, 28.0)  # the free lower-eyelid margin along the top edge (mm)

TWIN_SCENARIOS: dict[str, dict[str, Any]] = {
    "A": {"name": "Cheek rotation flap (horizontal tension vector)", "tension_angle_deg": 8.0},
    "B": {"name": "V-Y advancement from below (vertical tension vector)", "tension_angle_deg": 90.0},
}

TWIN_DEFAULTS = {"defect_center": (5.0, 2.0), "defect_radius": 8.0, "lid_laxity": 0.5,
                 "omega": 1.82, "tol": 2e-4, "max_iter": 3000}

ECTROPION_THRESHOLD_MM = 1.5  # downward lid-margin displacement that triggers a review flag


def cheek_height(x: float, y: float) -> float:
    """Malar prominence (mm), superior = +y, lateral = +x."""
    return 14.0 * math.exp(-((x / 46.0) ** 2 + ((y + 4.0) / 38.0) ** 2)) + 0.05 * x + 0.03 * y


def _stiffness(y: float, lid_laxity: float) -> float:
    lid = math.exp(-((y - 30.0) / 7.0) ** 2)
    return max(0.12, 1.0 - lid_laxity * lid)


def twin_nodes(grid: Optional[dict] = None) -> list[tuple[float, float]]:
    g = grid or TWIN_GRID
    return [(g["x0"] + i * g["h"], g["y0"] + j * g["h"]) for j in range(g["ny"]) for i in range(g["nx"])]


def solve_closure(scenario: str = "A", *, params: Optional[dict] = None, grid: Optional[dict] = None,
                  reference_surface: Optional[list] = None) -> dict[str, Any]:
    """Solve the membrane model for one closure scenario. Returns fields and diagnostics."""
    p = {**TWIN_DEFAULTS, **(params or {})}
    g = grid or TWIN_GRID
    nx, ny, h = g["nx"], g["ny"], g["h"]
    nodes = twin_nodes(g)
    N = len(nodes)
    # This is a height-field membrane approximation. Require a registered, ordered scan.
    z0 = ([p[2] for p in reference_surface] if reference_surface is not None
          else [cheek_height(x, y) for x, y in nodes])
    ang = math.radians(p.get("tension_angle_deg", TWIN_SCENARIOS.get(scenario, {}).get("tension_angle_deg", 0.0)))
    tv = (math.cos(ang), math.sin(ang))
    cx, cy = p["defect_center"]
    r = p["defect_radius"]
    k = [_stiffness(y, p["lid_laxity"]) for _, y in nodes]
    ux = [0.0] * N
    uy = [0.0] * N
    fixed = [False] * N
    in_defect = [False] * N
    for idx, (x, y) in enumerate(nodes):
        i, j = idx % nx, idx // nx
        d = math.hypot(x - cx, y - cy)
        if d <= r + 1e-9:
            # rim and defect nodes are drawn to the closure line through the defect centre
            s = (x - cx) * tv[0] + (y - cy) * tv[1]
            ux[idx], uy[idx] = -s * tv[0], -s * tv[1]
            fixed[idx] = True
            in_defect[idx] = True
        elif i == 0 or i == nx - 1 or j == 0:
            fixed[idx] = True
        elif j == ny - 1 and not (LID_FREE_X[0] <= x <= LID_FREE_X[1]):
            fixed[idx] = True  # medial and lateral canthal anchors
    nbrs: list[list[tuple[int, float]]] = []
    for idx in range(N):
        i, j = idx % nx, idx // nx
        lst = []
        for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ii, jj = i + di, j + dj
            if 0 <= ii < nx and 0 <= jj < ny:
                o = jj * nx + ii
                # On the supplied surface penalise gradients per unit of resting edge length.
                # Flat geometry gives the former uniform-grid stencil exactly.
                edge_factor = h * h / (h * h + (z0[idx] - z0[o]) ** 2)
                lst.append((o, 0.5 * (k[idx] + k[o]) * edge_factor))
        nbrs.append(lst)
    free = [idx for idx in range(N) if not fixed[idx]]
    red = [idx for idx in free if ((idx % nx) + (idx // nx)) % 2 == 0]
    black = [idx for idx in free if ((idx % nx) + (idx // nx)) % 2 == 1]
    omega, tol, max_iter = p["omega"], p["tol"], int(p["max_iter"])
    history: list[float] = []
    converged = False
    it = 0
    for it in range(1, max_iter + 1):
        delta = 0.0
        for group in (red, black):
            for idx in group:
                sw = sx = sy = 0.0
                for o, w in nbrs[idx]:
                    sw += w
                    sx += w * ux[o]
                    sy += w * uy[o]
                nxv = ux[idx] + omega * (sx / sw - ux[idx])
                nyv = uy[idx] + omega * (sy / sw - uy[idx])
                dd = abs(nxv - ux[idx]) + abs(nyv - uy[idx])
                if dd > delta:
                    delta = dd
                ux[idx], uy[idx] = nxv, nyv
        if it % 10 == 0 or it == 1:
            history.append(delta)
        if not math.isfinite(delta):
            break
        if delta < tol:
            converged = True
            history.append(delta)
            break
    strain = _equivalent_strain(ux, uy, nx, ny, h)
    lid = [(nodes[idx][0], uy[idx]) for idx in range(N)
           if idx // nx == ny - 1 and LID_FREE_X[0] <= nodes[idx][0] <= LID_FREE_X[1]]
    lid_down = max((-v for _, v in lid), default=0.0)
    outside = [s for s, dflag in zip(strain, in_defect) if not dflag]
    max_strain = max(outside) if outside else 0.0
    imax = max((i for i in range(N) if not in_defect[i]), key=lambda i: strain[i])
    surface = [(x + ux[i], y + uy[i], z0[i]) for i, (x, y) in enumerate(nodes)]
    return {
        "scenario": scenario, "params": {kk: (list(v) if isinstance(v, tuple) else v) for kk, v in p.items()},
        "tension_vector": [round(tv[0], 4), round(tv[1], 4)],
        "converged": converged, "iterations": it, "residual_history": [round(v, 6) for v in history],
        "final_residual": history[-1] if history else None,
        "ux": ux, "uy": uy, "strain": strain, "in_defect": in_defect, "nodes": nodes, "surface": surface,
        "lid_margin_down_mm": lid_down, "lid_profile": lid,
        "max_strain": max_strain, "max_strain_at": [round(nodes[imax][0], 1), round(nodes[imax][1], 1)],
        "grid": dict(g),
        "landmarks": _twin_landmarks(nodes, surface),
    }


def _equivalent_strain(ux, uy, nx, ny, h) -> list[float]:
    out = []
    for idx in range(nx * ny):
        i, j = idx % nx, idx // nx

        def d(arr, di, dj):
            ia, ib = max(0, i - di), min(nx - 1, i + di)
            ja, jb = max(0, j - dj), min(ny - 1, j + dj)
            a, b = ja * nx + ia, jb * nx + ib
            span = ((ib - ia) + (jb - ja)) * h
            return (arr[b] - arr[a]) / span if span else 0.0
        exx, eyy = d(ux, 1, 0), d(uy, 0, 1)
        exy = 0.5 * (d(ux, 0, 1) + d(uy, 1, 0))
        out.append(math.sqrt(max(0.0, exx * exx + eyy * eyy - exx * eyy + 3 * exy * exy)))
    return out


def _twin_landmarks(nodes, surface) -> dict[str, tuple[float, float, float]]:
    def at(x, y):
        best = min(range(len(nodes)), key=lambda i: (nodes[i][0] - x) ** 2 + (nodes[i][1] - y) ** 2)
        return surface[best]
    return {"lid_margin_mid": at(3.0, 30.0), "lateral_canthus": at(30.0, 30.0),
            "malar_point": at(18.0, -8.0), "nasolabial_point": at(-30.0, -20.0)}


def twin_triangles(grid: Optional[dict] = None) -> list[tuple[int, int, int]]:
    g = grid or TWIN_GRID
    nx, ny = g["nx"], g["ny"]
    tris = []
    for j in range(ny - 1):
        for i in range(nx - 1):
            a = j * nx + i
            b, c, d = a + 1, a + nx, a + nx + 1
            tris.append((a, b, d))
            tris.append((a, d, c))
    return tris


def observed_outcome(*, seed: int = 5, true_params: Optional[dict] = None) -> dict[str, Any]:
    """Synthetic 'observed' post-operative surface for calibration (scenario A under true tissue)."""
    tp = {"lid_laxity": 0.62, "defect_radius": 8.4, **(true_params or {})}
    sol = solve_closure("A", params=tp)
    rng = random.Random(seed)
    pts = [(x + rng.gauss(0, 0.15), y + rng.gauss(0, 0.15), z + rng.gauss(0, 0.2)) for x, y, z in sol["surface"]]
    lms = {k: (v[0] + rng.gauss(0, 0.4), v[1] + rng.gauss(0, 0.4), v[2]) for k, v in sol["landmarks"].items()}
    return {"surface": pts, "landmarks": lms, "true_params": tp}


# ----------------------------------------------------------------------------------------
# R5 — torso and breast surfaces
# ----------------------------------------------------------------------------------------

TORSO_GRID = {"nx": 65, "ny": 49, "h": 6.0, "x0": -192.0, "y0": -150.0}

# x: negative = patient's right (image left in a frontal view); y: superior = +y
BREAST_DEFAULTS = {
    "R": {"center": (-92.0, -36.0), "rx": 70.0, "ry": 66.0, "projection": 46.0, "shape_p": 3.2, "ptosis": 10.0},
    "L": {"center": (90.0, -28.0), "rx": 63.0, "ry": 58.0, "projection": 40.0, "shape_p": 1.5, "ptosis": 3.0},
}


def chest_wall(x: float, y: float) -> float:
    return 34.0 * math.exp(-(x / 240.0) ** 2) - 0.0006 * y * y


def breast_bump(x: float, y: float, b: dict) -> float:
    cx, cy = b["center"]
    dx = (x - cx) / b["rx"]
    dy = (y - (cy - b["ptosis"] * 0.6)) / (b["ry"] * (1.12 if y < cy else 0.9))
    rr = math.sqrt(dx * dx + dy * dy)
    return b["projection"] * math.exp(-(rr ** b["shape_p"]))


def torso_surface(breasts: Optional[dict] = None, extra_bumps: Optional[list[dict]] = None,
                  grid: Optional[dict] = None) -> dict[str, Any]:
    br = breasts or BREAST_DEFAULTS
    g = grid or TORSO_GRID
    pts, base, height = [], [], []
    for j in range(g["ny"]):
        for i in range(g["nx"]):
            x, y = g["x0"] + i * g["h"], g["y0"] + j * g["h"]
            cw = chest_wall(x, y)
            hb = sum(breast_bump(x, y, b) for b in br.values())
            for e in extra_bumps or []:
                hb += breast_bump(x, y, e)
            pts.append((x, y, cw + hb))
            base.append(cw)
            height.append(hb)
    nipples = {}
    for side, b in br.items():
        nipples[side] = (b["center"][0], b["center"][1] - b["ptosis"] * 0.6, chest_wall(*b["center"]) + b["projection"])
    return {"points": pts, "base": base, "breast_height": height, "grid": dict(g), "nipples": nipples,
            "sternal_notch": (0.0, 128.0, chest_wall(0.0, 128.0)), "breasts": br}


def torso_triangles(grid: Optional[dict] = None) -> list[tuple[int, int, int]]:
    return twin_triangles(grid or TORSO_GRID)
