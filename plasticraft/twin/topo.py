"""The twin's fixed topology: MediaPipe's canonical face mesh, made dense by Loop subdivision.

Every twin shares this mesh: same vertices, same triangles, same UV layout. Vertex ``i < 468`` is landmark ``i`` of
the face model at every level, so before/after and left/right comparisons are vertex to vertex, with no
registration step to argue about. Level 3 (~29k vertices, ~0.9 mm spacing on an adult face) carries the
measured surface; levels 1 and 2 are its lower levels of detail.

Regions (nose, eyes, lips, chin, forehead, cheeks, other) are defined once on the template, in its own
coordinates, for regional accuracy and clinical read-outs.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np
import scipy.sparse as sp

DATA = Path(__file__).resolve().parent / "data" / "canonical_face.json"
REGIONS = ("nose", "eyes", "lips", "chin", "forehead", "cheeks", "other")


@dataclass
class Mesh:
    positions: np.ndarray            # N × 3
    triangles: np.ndarray            # M × 3 (int)
    uvs: np.ndarray                  # N × 2, origin top-left
    region: np.ndarray               # N (index into REGIONS)
    level: int = 0
    attrs: dict = field(default_factory=dict)

    @property
    def n(self) -> int:
        return len(self.positions)

    def with_positions(self, p: np.ndarray) -> "Mesh":
        return Mesh(np.asarray(p, dtype=np.float64), self.triangles, self.uvs, self.region, self.level, dict(self.attrs))


def _regions(p: np.ndarray) -> np.ndarray:
    """Anatomical regions from canonical coordinates (centimetres; x to the subject's left, y up, z forward)."""
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    r = np.full(len(p), REGIONS.index("other"))
    eye_c = np.array([3.15, 2.62])
    cheeks = (np.abs(x) > 1.9) & (y > -6.0) & (y < 4.3)
    r[cheeks] = REGIONS.index("cheeks")
    r[y >= 4.3] = REGIONS.index("forehead")
    r[(y <= -6.0) & (np.abs(x) < 4.2)] = REGIONS.index("chin")
    lips = ((x / 3.0) ** 2 + ((y + 4.35) / 1.45) ** 2) <= 1.0
    r[lips] = REGIONS.index("lips")
    eyes = (((np.abs(x) - eye_c[0]) / 2.15) ** 2 + ((y - eye_c[1]) / 1.35) ** 2) <= 1.0
    r[eyes] = REGIONS.index("eyes")
    nose = (np.abs(x) <= 1.95) & (y >= -2.3) & (y <= 3.35) & (z >= 4.55)
    r[nose] = REGIONS.index("nose")
    return r


@lru_cache(maxsize=1)
def _canonical() -> dict:
    return json.loads(DATA.read_text())


def template() -> Mesh:
    """The canonical face in millimetres (level 0, 468 vertices)."""
    d = _canonical()
    p = np.asarray(d["positions"], dtype=np.float64)
    m = Mesh(p * 10.0, np.asarray(d["triangles"], dtype=np.int64), np.asarray(d["uvs"], dtype=np.float64), _regions(p), 0)
    return m


def pose_landmarks() -> tuple[np.ndarray, np.ndarray]:
    """The landmarks (and weights) MediaPipe uses for head pose: the face's most rigid points."""
    w = np.asarray(_canonical()["procrustes_landmarks"], dtype=np.float64)
    return w[:, 0].astype(np.int64), w[:, 1]


def edges(triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unique undirected edges (E × 2, sorted) and, for each triangle corner, the index of the edge opposite it."""
    half = np.concatenate([triangles[:, [1, 2]], triangles[:, [2, 0]], triangles[:, [0, 1]]])
    key = np.sort(half, axis=1)
    # one number per edge sorts like the pair itself, and sorting numbers is far quicker than sorting rows
    n = int(key.max()) + 1 if len(key) else 1
    code, inv = np.unique(key[:, 0].astype(np.int64) * n + key[:, 1], return_inverse=True)
    uniq = np.column_stack([code // n, code % n]).astype(key.dtype)
    return uniq, inv.reshape(3, -1).T


def subdivide(m: Mesh) -> Mesh:
    """One step of Loop subdivision (boundary rules on the face's outline). Old vertices keep their indices;
    texture coordinates are interpolated linearly, so the UV layout stays the template's; regions are the
    template's at the new level."""
    out = _subdivide(m)
    out.region = dense(out.level).region if out.level <= 4 else out.region
    return out


def _subdivide(m: Mesh) -> Mesh:
    V, F = m.positions, m.triangles
    E, opp_edge = edges(F)
    ne = len(E)
    # each edge's opposite vertices: corner c of triangle t is opposite edge opp_edge[t, c]
    opp_v = np.full((ne, 2), -1, dtype=np.int64)
    e_all, v_all = opp_edge.ravel(), F.ravel()
    order = np.argsort(e_all, kind="stable")
    e_s, v_s = e_all[order], v_all[order]
    first = np.r_[True, e_s[1:] != e_s[:-1]]
    opp_v[e_s[first], 0] = v_s[first]
    opp_v[e_s[~first], 1] = v_s[~first]
    boundary = np.bincount(e_all, minlength=ne) == 1
    a, b = E[:, 0], E[:, 1]
    ev = np.where(boundary[:, None], 0.5 * (V[a] + V[b]),
                  0.375 * (V[a] + V[b]) + 0.125 * (V[opp_v[:, 0]] + V[np.where(opp_v[:, 1] >= 0, opp_v[:, 1], 0)]))
    # old vertices
    n = len(V)
    nb = sp.coo_matrix((np.ones(2 * ne), (np.concatenate([a, b]), np.concatenate([b, a]))), shape=(n, n)).tocsr()
    nb.data[:] = 1.0
    valence = np.asarray(nb.sum(axis=1)).ravel()
    k = np.maximum(valence, 1)
    beta = (1.0 / k) * (0.625 - (0.375 + 0.25 * np.cos(2 * np.pi / k)) ** 2)
    interior_new = (1 - k * beta)[:, None] * V + beta[:, None] * (nb @ V)
    bverts = np.zeros(n, bool)
    bverts[E[boundary].ravel()] = True
    be = E[boundary]
    bsum = np.zeros_like(V)
    np.add.at(bsum, be[:, 0], V[be[:, 1]])
    np.add.at(bsum, be[:, 1], V[be[:, 0]])
    vnew = np.where(bverts[:, None], 0.75 * V + 0.125 * bsum, interior_new)

    positions = np.vstack([vnew, ev])
    uvs = np.vstack([m.uvs, 0.5 * (m.uvs[a] + m.uvs[b])])
    region = np.zeros(len(positions), dtype=np.int64)
    eab, ebc, eca = opp_edge[:, 2] + n, opp_edge[:, 0] + n, opp_edge[:, 1] + n
    A, B, C = F[:, 0], F[:, 1], F[:, 2]
    tris = np.vstack([np.column_stack([A, eab, eca]), np.column_stack([eab, B, ebc]),
                      np.column_stack([eca, ebc, C]), np.column_stack([eab, ebc, eca])])
    return Mesh(positions, tris, uvs, region, m.level + 1)


@lru_cache(maxsize=6)
def _levels(level: int) -> tuple[Mesh, ...]:
    out = [template()]
    for _ in range(level):
        m = _subdivide(out[-1])
        m.region = _regions(m.positions / 10.0)  # read from the subdivided template's canonical coordinates
        out.append(m)
    return tuple(out)


def dense(level: int = 3) -> Mesh:
    """The template at a subdivision level (0 = 468 vertices, 3 ≈ 29k)."""
    return _levels(level)[level]


def levels(level: int = 3) -> tuple[Mesh, ...]:
    return _levels(level)


def vertex_normals(V: np.ndarray, F: np.ndarray) -> np.ndarray:
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])  # area-weighted
    n = np.zeros_like(V)
    for c in range(3):
        np.add.at(n, F[:, c], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def laplacian(V: np.ndarray, F: np.ndarray, kind: str = "cot") -> sp.csr_matrix:
    """The mesh Laplacian L (rows sum to zero): cotangent weights or uniform (graph) weights."""
    n = len(V)
    if kind == "uniform":
        E, _ = edges(F)
        W = sp.coo_matrix((np.ones(2 * len(E)), (np.concatenate([E[:, 0], E[:, 1]]), np.concatenate([E[:, 1], E[:, 0]]))),
                          shape=(n, n)).tocsr()
        W.data[:] = 1.0
    else:
        rows, cols, vals = [], [], []
        for c in range(3):
            i, j, k = F[:, c], F[:, (c + 1) % 3], F[:, (c + 2) % 3]
            u, v = V[j] - V[i], V[k] - V[i]
            cot = (u * v).sum(1) / np.maximum(np.linalg.norm(np.cross(u, v), axis=1), 1e-12)
            cot = np.clip(cot, -10, 10)
            rows += [j, k]
            cols += [k, j]
            vals += [0.5 * cot, 0.5 * cot]
        W = sp.coo_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n)).tocsr()
    d = np.asarray(W.sum(axis=1)).ravel()
    return (sp.diags(d) - W).tocsr()


def boundary_vertices(F: np.ndarray) -> np.ndarray:
    E, opp = edges(F)
    count = np.bincount(opp.ravel(), minlength=len(E))
    return np.unique(E[count == 1].ravel())
