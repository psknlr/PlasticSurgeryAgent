"""Synthetic wound, incision and free-flap photographs.

Wound outlines are seeded harmonic shapes scaled so their true area is exact at the stated
pixels-per-centimetre. The same site keeps the same seed across visits so a series looks
like one wound healing, while different sites never share a shape. Rulers are drawn only
when the capture "had" a scale reference, which is what the measurement tools look for.
"""

from __future__ import annotations

import math
import random
from typing import Optional

from ..geometry import centroid, polygon_area, smooth_closed_path
from .svg import esc, label_strip, n, svg_doc

WW, WH = 640, 480  # wound/flap photo canvas (landscape)


def wound_contour(seed: int, area_cm2: float, px_per_cm: float, center=(330.0, 230.0), *,
                  n_pts: int = 72, elongation: float = 1.35, angle_deg: float = 18.0,
                  visit_jitter: int = 0) -> list[tuple[float, float]]:
    """Closed outline (image px) whose shoelace area equals ``area_cm2`` at ``px_per_cm``."""
    rng = random.Random(seed)
    harmonics = [(k, rng.uniform(0.025, 0.07) / k ** 0.5, rng.uniform(0, 2 * math.pi)) for k in range(2, 8)]
    vr = random.Random(seed * 7919 + visit_jitter)
    harmonics = [(k, a * vr.uniform(0.85, 1.15), ph + vr.uniform(-0.12, 0.12)) for k, a, ph in harmonics]
    th = math.radians(angle_deg)
    raw = []
    for i in range(n_pts):
        t = 2 * math.pi * i / n_pts
        r = 1.0 + sum(a * math.cos(k * t + ph) for k, a, ph in harmonics)
        x, y = r * math.cos(t) * elongation, r * math.sin(t)
        raw.append((x * math.cos(th) - y * math.sin(th), x * math.sin(th) + y * math.cos(th)))
    target_px2 = area_cm2 * px_per_cm * px_per_cm
    s = math.sqrt(target_px2 / polygon_area(raw))
    return [(center[0] + x * s, center[1] + y * s) for x, y in raw]


def cm_ruler(x: float, y: float, px_per_cm: float, length_cm: int = 5) -> str:
    """L-shaped paper ruler (cm with mm ticks) placed beside the wound."""
    L = length_cm * px_per_cm
    mm = px_per_cm / 10
    p = [f'<g class="calibration"><path d="M{n(x)},{n(y)} h{n(L + 10)} v22 h{n(-(L - 12))} v{n(L - 12)} h-22 Z" '
         f'fill="#fbfbf3" stroke="#3a3a3a" stroke-width="1"/>']
    for i in range(length_cm * 10 + 1):
        tl = 11 if i % 10 == 0 else (7 if i % 5 == 0 else 4)
        tx = x + 5 + i * mm
        p.append(f'<line x1="{n(tx)}" y1="{n(y)}" x2="{n(tx)}" y2="{n(y + tl)}" stroke="#222" '
                 f'stroke-width="{1.2 if i % 10 == 0 else 0.6}"/>')
        if i % 10 == 0 and i:
            p.append(f'<text x="{n(tx)}" y="{n(y + 20)}" font-size="8" text-anchor="middle" '
                     f'font-family="system-ui, sans-serif" fill="#222">{i // 10}</text>')
    for i in range(int((length_cm - 1.2) * 10) + 1):
        tl = 11 if i % 10 == 0 else (7 if i % 5 == 0 else 4)
        ty = y + 5 + i * mm
        p.append(f'<line x1="{n(x)}" y1="{n(ty)}" x2="{n(x + tl)}" y2="{n(ty)}" stroke="#222" '
                 f'stroke-width="{1.2 if i % 10 == 0 else 0.6}"/>')
    p.append(f'<text x="{n(x + L - 4)}" y="{n(y + 34)}" font-size="9" text-anchor="end" '
             f'font-family="system-ui, sans-serif" fill="#222">cm</text></g>')
    return "".join(p)


def render_wound(contour: list[tuple[float, float]], *, seed: int, label: str = "",
                 px_per_cm: Optional[float] = None, slough: float = 0.15, erythema: float = 0.4,
                 uid: str = "w", title: str = "Synthetic wound photograph", meta: Optional[dict] = None,
                 site_text: str = "") -> str:
    rng = random.Random(seed + 101)
    c = centroid(contour)
    d = smooth_closed_path(contour)
    defs = (f'<radialGradient id="bed-{uid}" cx="50%" cy="50%" r="60%"><stop offset="0" stop-color="#b8453f"/>'
            f'<stop offset=".7" stop-color="#9f3532"/><stop offset="1" stop-color="#7d2a2a"/></radialGradient>'
            f'<radialGradient id="limb-{uid}" cx="45%" cy="45%" r="75%"><stop offset="0" stop-color="#efcfb8"/>'
            f'<stop offset="1" stop-color="#d4a88e"/></radialGradient>'
            f'<filter id="blur-{uid}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="9"/></filter>'
            f'<clipPath id="clip-{uid}"><path d="{d}"/></clipPath>')
    g = [f'<rect width="{WW}" height="{WH}" fill="#5f8f93"/>',  # surgical drape
         f'<path d="M-20,70 C160,40 420,50 660,95 L660,420 C430,450 170,445 -20,410 Z" fill="url(#limb-{uid})"/>']
    # periwound erythema halo
    if erythema > 0:
        g.append(f'<path d="{d}" fill="#d7837a" fill-opacity="{0.25 + 0.4 * erythema:.2f}" stroke="#d7837a" '
                 f'stroke-width="{n(18 + 20 * erythema)}" stroke-opacity="{0.2 + 0.3 * erythema:.2f}" filter="url(#blur-{uid})"/>')
    g.append(f'<path d="{d}" fill="url(#bed-{uid})"/>')
    tex = []
    xs = [p[0] for p in contour]
    ys = [p[1] for p in contour]
    for _ in range(140):
        x = rng.uniform(min(xs), max(xs))
        y = rng.uniform(min(ys), max(ys))
        tex.append(f'<circle cx="{n(x)}" cy="{n(y)}" r="{n(rng.uniform(1.5, 4.2))}" fill="#c9564d" fill-opacity="{rng.uniform(.25, .6):.2f}"/>')
    for _ in range(int(6 * slough)):
        x = c[0] + rng.uniform(-0.45, 0.45) * (max(xs) - min(xs))
        y = c[1] + rng.uniform(-0.35, 0.35) * (max(ys) - min(ys))
        tex.append(f'<ellipse cx="{n(x)}" cy="{n(y)}" rx="{n(rng.uniform(8, 18))}" ry="{n(rng.uniform(5, 11))}" '
                   f'fill="#d8b660" fill-opacity=".75" transform="rotate({n(rng.uniform(0, 180))} {n(x)} {n(y)})"/>')
    g.append(f'<g clip-path="url(#clip-{uid})">{"".join(tex)}</g>')
    g.append(f'<path d="{d}" fill="none" stroke="#f0b7ae" stroke-width="5" stroke-opacity=".55"/>')
    g.append(f'<path d="{d}" fill="none" stroke="#6b2323" stroke-width="1.2" stroke-opacity=".6"/>')
    if px_per_cm:
        g.append(cm_ruler(40, 330, px_per_cm, 5))
    if site_text:
        g.append(f'<g><rect x="{WW - 178}" y="14" width="164" height="24" rx="4" fill="#ffffff" fill-opacity=".85"/>'
                 f'<text x="{WW - 96}" y="30" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" '
                 f'fill="#1b3a57">{esc(site_text)}</text></g>')
    if label:
        g.append(label_strip(label, width=WW, height=WH))
    return svg_doc("".join(g), width=WW, height=WH, title=title, meta=meta, defs=defs)


def render_incision(*, length_px: float = 360, sutures: int = 9, label: str = "", erythema: float = 0.1,
                    dehiscence: bool = False, uid: str = "i", meta: Optional[dict] = None,
                    px_per_cm: Optional[float] = None) -> str:
    defs = (f'<radialGradient id="skin-{uid}" cx="50%" cy="45%" r="70%"><stop offset="0" stop-color="#f1d3bf"/>'
            f'<stop offset="1" stop-color="#d9ad94"/></radialGradient>')
    x0, x1, y = (WW - length_px) / 2, (WW + length_px) / 2, 230
    g = [f'<rect width="{WW}" height="{WH}" fill="#5f8f93"/>',
         f'<path d="M-20,60 C200,30 440,40 660,80 L660,430 C430,460 170,455 -20,420 Z" fill="url(#skin-{uid})"/>']
    if erythema:
        g.append(f'<path d="M{n(x0)},{y} Q{WW / 2},{y - 8} {n(x1)},{y}" stroke="#d98a80" stroke-width="{n(10 + 30 * erythema)}" '
                 f'stroke-opacity="{0.2 + 0.4 * erythema:.2f}" fill="none" stroke-linecap="round"/>')
    g.append(f'<path d="M{n(x0)},{y} Q{WW / 2},{y - 8} {n(x1)},{y}" stroke="#7a2f2a" stroke-width="{6 if dehiscence else 2.4}" '
             f'fill="none" stroke-linecap="round"/>')
    for i in range(sutures):
        t = (i + 0.5) / sutures
        sx = x0 + t * (x1 - x0)
        sy = y - 8 * 4 * t * (1 - t)
        g.append(f'<path d="M{n(sx - 4)},{n(sy - 14)} L{n(sx + 4)},{n(sy + 14)}" stroke="#1f2a44" stroke-width="2" stroke-linecap="round"/>')
    if px_per_cm:
        g.append(cm_ruler(40, 330, px_per_cm, 5))
    if label:
        g.append(label_strip(label, width=WW, height=WH))
    return svg_doc("".join(g), width=WW, height=WH, title="Synthetic incision photograph", meta=meta, defs=defs)


FLAP_COLORS = {
    "pink": ("#e6a596", "#f2c2b5"),
    "pale": ("#ecd8cc", "#f6e9e1"),
    "purple": ("#8d5878", "#a87393"),
    "dusky": ("#9a6a7d", "#b48797"),
    "mottled": ("#a87a88", "#d6b0b1"),
}


def render_flap(*, color: str = "pink", label: str = "", uid: str = "fl", doppler_mark: bool = True,
                meta: Optional[dict] = None, swelling: float = 0.0, time_text: str = "") -> str:
    base, hi = FLAP_COLORS.get(color, FLAP_COLORS["pink"])
    defs = (f'<radialGradient id="pad-{uid}" cx="45%" cy="40%" r="65%"><stop offset="0" stop-color="{hi}"/>'
            f'<stop offset="1" stop-color="{base}"/></radialGradient>'
            f'<radialGradient id="leg-{uid}" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="#efcfb8"/>'
            f'<stop offset="1" stop-color="#d0a389"/></radialGradient>')
    rx, ry = 150 * (1 + 0.06 * swelling), 78 * (1 + 0.08 * swelling)
    cx, cy = 330, 230
    g = [f'<rect width="{WW}" height="{WH}" fill="#5f8f93"/>',
         f'<path d="M-20,70 C160,40 420,50 660,95 L660,420 C430,450 170,445 -20,410 Z" fill="url(#leg-{uid})"/>',
         f'<ellipse cx="{cx}" cy="{cy}" rx="{n(rx + 8)}" ry="{n(ry + 8)}" fill="#c88f7d" fill-opacity=".55"/>',
         f'<ellipse cx="{cx}" cy="{cy}" rx="{n(rx)}" ry="{n(ry)}" fill="url(#pad-{uid})"/>']
    if color == "mottled":
        rng = random.Random(7)
        for _ in range(26):
            x, y = cx + rng.uniform(-0.8, 0.8) * rx, cy + rng.uniform(-0.7, 0.7) * ry
            g.append(f'<circle cx="{n(x)}" cy="{n(y)}" r="{n(rng.uniform(6, 16))}" fill="#7d4f63" fill-opacity=".35"/>')
    # sutures around the paddle
    for i in range(28):
        t = 2 * math.pi * i / 28
        x1_, y1_ = cx + (rx + 2) * math.cos(t), cy + (ry + 2) * math.sin(t)
        x2_, y2_ = cx + (rx + 14) * math.cos(t), cy + (ry + 14) * math.sin(t)
        g.append(f'<line x1="{n(x1_)}" y1="{n(y1_)}" x2="{n(x2_)}" y2="{n(y2_)}" stroke="#1f2a44" stroke-width="2" stroke-linecap="round"/>')
    if doppler_mark:
        dx, dy = cx - rx * 0.55, cy + ry * 0.15
        g.append(f'<g stroke="#3b2f8f" stroke-width="2.5" stroke-linecap="round"><line x1="{n(dx - 9)}" y1="{n(dy)}" x2="{n(dx + 9)}" y2="{n(dy)}"/>'
                 f'<line x1="{n(dx)}" y1="{n(dy - 9)}" x2="{n(dx)}" y2="{n(dy + 9)}"/></g>'
                 f'<text x="{n(dx + 12)}" y="{n(dy - 8)}" font-family="system-ui, sans-serif" font-size="12" '
                 f'font-weight="600" fill="#3b2f8f">D</text>')
    if time_text:
        g.append(f'<g><rect x="{WW - 150}" y="14" width="136" height="24" rx="4" fill="#ffffff" fill-opacity=".85"/>'
                 f'<text x="{WW - 82}" y="30" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" '
                 f'fill="#1b3a57">{esc(time_text)}</text></g>')
    if label:
        g.append(label_strip(label, width=WW, height=WH))
    return svg_doc("".join(g), width=WW, height=WH, title="Synthetic free-flap photograph", meta=meta, defs=defs)
