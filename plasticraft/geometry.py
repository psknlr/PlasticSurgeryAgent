"""Geometry and statistics used by the measurement tools and the independent reviewer.

Pure Python. The reviewer deliberately recomputes angles with a different formula
(law of cosines) than the specialist tools (atan2) so a shared implementation bug cannot
make both agree on a wrong number.
"""

from __future__ import annotations

import math
from typing import Iterable, Optional, Sequence

Point = tuple[float, float]
Point3 = tuple[float, float, float]


def dist(a: Sequence[float], b: Sequence[float]) -> float:
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def angle_at(p: Point, a: Point, b: Point) -> float:
    """Angle APB in degrees using atan2 of the cross and dot products (specialist path)."""
    v1 = (a[0] - p[0], a[1] - p[1])
    v2 = (b[0] - p[0], b[1] - p[1])
    cross = v1[0] * v2[1] - v1[1] * v2[0]
    dot = v1[0] * v2[0] + v1[1] * v2[1]
    if v1 == (0, 0) or v2 == (0, 0):
        raise ValueError("degenerate angle: coincident points")
    return math.degrees(abs(math.atan2(cross, dot)))


def angle_at_cosines(p: Point, a: Point, b: Point) -> float:
    """Angle APB via the law of cosines (independent reviewer path)."""
    pa, pb, ab = dist(p, a), dist(p, b), dist(a, b)
    if pa == 0 or pb == 0:
        raise ValueError("degenerate angle: coincident points")
    c = (pa * pa + pb * pb - ab * ab) / (2 * pa * pb)
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


def polygon_area(points: Sequence[Point]) -> float:
    """Shoelace area (absolute) in squared input units."""
    n = len(points)
    if n < 3:
        return 0.0
    s = 0.0
    for i in range(n):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def polygon_area_triangles(points: Sequence[Point]) -> float:
    """Area via a centroid fan (independent reviewer path; exact for star-shaped polygons)."""
    c = centroid(points)
    total = 0.0
    n = len(points)
    for i in range(n):
        a, b = points[i], points[(i + 1) % n]
        total += ((a[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (a[1] - c[1])) / 2.0
    return abs(total)


def polygon_perimeter(points: Sequence[Point]) -> float:
    n = len(points)
    return sum(dist(points[i], points[(i + 1) % n]) for i in range(n))


def centroid(points: Sequence[Sequence[float]]) -> tuple[float, ...]:
    n = len(points)
    dims = len(points[0])
    return tuple(sum(p[d] for p in points) / n for d in range(dims))


def mean(xs: Iterable[float]) -> float:
    xs = list(xs)
    return sum(xs) / len(xs) if xs else float("nan")


def sd(xs: Iterable[float]) -> float:
    xs = list(xs)
    if len(xs) < 2:
        return 0.0
    m = mean(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def rigid_fit_2d(src: Sequence[Point], dst: Sequence[Point], allow_scale: bool = False) -> dict:
    """Least-squares rotation (+ optional uniform scale) and translation mapping src -> dst.

    Closed-form 2D Kabsch/Umeyama. Returns dict(theta, scale, tx, ty, rmsd).
    """
    if len(src) != len(dst) or len(src) < 2:
        raise ValueError("need at least two corresponding points")
    cs = centroid(src)
    cd = centroid(dst)
    sxx = sxy = 0.0
    norm_src = 0.0
    for (x, y), (u, v) in zip(src, dst):
        x0, y0 = x - cs[0], y - cs[1]
        u0, v0 = u - cd[0], v - cd[1]
        sxx += x0 * u0 + y0 * v0
        sxy += x0 * v0 - y0 * u0
        norm_src += x0 * x0 + y0 * y0
    theta = math.atan2(sxy, sxx)
    scale = (math.hypot(sxx, sxy) / norm_src) if (allow_scale and norm_src > 0) else 1.0
    c, s = math.cos(theta), math.sin(theta)
    tx = cd[0] - scale * (c * cs[0] - s * cs[1])
    ty = cd[1] - scale * (s * cs[0] + c * cs[1])
    fit = {"theta": theta, "scale": scale, "tx": tx, "ty": ty}
    moved = apply_fit(src, fit)
    fit["rmsd"] = math.sqrt(sum(dist(m, d) ** 2 for m, d in zip(moved, dst)) / len(src))
    return fit


def apply_fit(points: Sequence[Point], fit: dict) -> list[Point]:
    c, s, k = math.cos(fit["theta"]), math.sin(fit["theta"]), fit.get("scale", 1.0)
    return [(k * (c * x - s * y) + fit["tx"], k * (s * x + c * y) + fit["ty"]) for x, y in points]


def invert_fit(fit: dict) -> dict:
    k = fit.get("scale", 1.0)
    c, s = math.cos(-fit["theta"]), math.sin(-fit["theta"])
    tx, ty = fit["tx"], fit["ty"]
    return {"theta": -fit["theta"], "scale": 1.0 / k,
            "tx": -(c * tx - s * ty) / k, "ty": -(s * tx + c * ty) / k}


def rotate(p: Point, theta: float, center: Point = (0.0, 0.0)) -> Point:
    c, s = math.cos(theta), math.sin(theta)
    x, y = p[0] - center[0], p[1] - center[1]
    return (center[0] + c * x - s * y, center[1] + s * x + c * y)


class SpatialHash:
    """Uniform grid for fast nearest-neighbour queries on point clouds (2D or 3D)."""

    def __init__(self, points: Sequence[Sequence[float]], cell: float):
        self.cell = cell
        self.points = points
        self.grid: dict[tuple, list[int]] = {}
        for i, p in enumerate(points):
            self.grid.setdefault(self._key(p), []).append(i)

    def _key(self, p: Sequence[float]) -> tuple:
        return tuple(int(math.floor(c / self.cell)) for c in p)

    def nearest(self, q: Sequence[float], max_rings: int = 6) -> float:
        key = self._key(q)
        best = float("inf")
        dims = len(key)
        for ring in range(max_rings + 1):
            found = False
            for off in _ring_offsets(dims, ring):
                cell = tuple(k + o for k, o in zip(key, off))
                for i in self.grid.get(cell, ()):
                    d = dist(q, self.points[i])
                    if d < best:
                        best = d
                        found = True
            if best < (ring) * self.cell:
                break
            if found and ring >= 1:
                break
        return best


def _ring_offsets(dims: int, ring: int):
    if ring == 0:
        yield tuple([0] * dims)
        return
    rng = range(-ring, ring + 1)
    if dims == 2:
        for a in rng:
            for b in rng:
                if max(abs(a), abs(b)) == ring:
                    yield (a, b)
    else:
        for a in rng:
            for b in rng:
                for c in rng:
                    if max(abs(a), abs(b), abs(c)) == ring:
                        yield (a, b, c)


def directed_distances(a: Sequence[Sequence[float]], b: Sequence[Sequence[float]],
                       cell: Optional[float] = None) -> list[float]:
    """For each point in a, distance to the nearest point in b."""
    if not a or not b:
        return []
    if cell is None:
        xs = [p[0] for p in b]
        span = (max(xs) - min(xs)) or 1.0
        cell = span / max(8.0, math.sqrt(len(b)))
    h = SpatialHash(b, cell)
    return [h.nearest(p) for p in a]


def surface_metrics(a: Sequence[Point3], b: Sequence[Point3], landmarks_a: Optional[dict] = None,
                    landmarks_b: Optional[dict] = None) -> dict:
    """Mean surface distance, 95th-percentile and max Hausdorff, and landmark error."""
    from .util import percentile
    d_ab = directed_distances(a, b)
    d_ba = directed_distances(b, a)
    both = d_ab + d_ba
    out = {
        "mean_surface_distance": mean(both),
        "hausdorff_95": max(percentile(d_ab, 95) or 0.0, percentile(d_ba, 95) or 0.0),
        "hausdorff_max": max(both) if both else 0.0,
    }
    if landmarks_a and landmarks_b:
        errs = [dist(landmarks_a[k], landmarks_b[k]) for k in landmarks_a if k in landmarks_b]
        out["landmark_error_mean"] = mean(errs) if errs else None
    return out


def asymmetry_index(left: float, right: float, noise_floor: float) -> tuple[Optional[float], str]:
    """|L − R| / (|L| + |R|); 'unmeasurable' when both movements approach the noise floor."""
    if abs(left) <= noise_floor and abs(right) <= noise_floor:
        return None, "unmeasurable"
    denom = abs(left) + abs(right)
    if denom <= 2 * noise_floor:
        return None, "unmeasurable"
    return abs(left - right) / denom, "ok"


def smooth_closed_path(points: Sequence[Point]) -> str:
    """Catmull-Rom spline through the points, as a closed cubic Bézier SVG path."""
    return _catmull(points, closed=True)


def smooth_open_path(points: Sequence[Point]) -> str:
    return _catmull(points, closed=False)


def _fmt(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".") if abs(v - round(v)) > 1e-9 else str(int(round(v)))


def _catmull(points: Sequence[Point], closed: bool, tension: float = 0.5) -> str:
    pts = list(points)
    n = len(pts)
    if n < 2:
        return ""
    d = [f"M{_fmt(pts[0][0])},{_fmt(pts[0][1])}"]
    rng = range(n) if closed else range(n - 1)
    for i in rng:
        p0 = pts[(i - 1) % n] if (closed or i > 0) else pts[i]
        p1 = pts[i % n]
        p2 = pts[(i + 1) % n]
        p3 = pts[(i + 2) % n] if (closed or i + 2 < n) else pts[(i + 1) % n]
        c1 = (p1[0] + (p2[0] - p0[0]) * tension / 3, p1[1] + (p2[1] - p0[1]) * tension / 3)
        c2 = (p2[0] - (p3[0] - p1[0]) * tension / 3, p2[1] - (p3[1] - p1[1]) * tension / 3)
        d.append(f"C{_fmt(c1[0])},{_fmt(c1[1])} {_fmt(c2[0])},{_fmt(c2[1])} {_fmt(p2[0])},{_fmt(p2[1])}")
    if closed:
        d.append("Z")
    return " ".join(d)
