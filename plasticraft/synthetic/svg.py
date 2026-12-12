"""Tiny SVG helpers shared by the synthetic renderers."""

from __future__ import annotations

import html
import json
from typing import Any, Optional

W, H = 600, 760  # canvas for facial photographs (portrait)


def esc(text: Any) -> str:
    return html.escape(str(text), quote=True)


def n(v: float) -> str:
    """Compact number formatting for SVG attributes."""
    r = round(float(v), 1)
    return str(int(r)) if r == int(r) else f"{r:.1f}"


def pt(p) -> str:
    return f"{n(p[0])},{n(p[1])}"


def svg_doc(body: str, *, width: int = W, height: int = H, title: str = "",
            meta: Optional[dict] = None, defs: str = "") -> str:
    meta_xml = ""
    if meta is not None:
        meta_xml = f'<metadata id="provenance">{esc(json.dumps(meta, sort_keys=True, ensure_ascii=False))}</metadata>'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
            f'width="{width}" height="{height}" role="img" aria-label="{esc(title)}">'
            f"<title>{esc(title)}</title>{meta_xml}<defs>{defs}</defs>{body}</svg>")


def label_strip(text_left: str, text_right: str = "SYNTHETIC IMAGE", *, width: int = W,
                height: int = H) -> str:
    y = height - 30
    return (f'<g class="photo-label"><rect x="0" y="{y}" width="{width}" height="30" fill="#0f2233" fill-opacity=".82"/>'
            f'<text x="14" y="{y + 20}" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="13" '
            f'fill="#e8eef4">{esc(text_left)}</text>'
            f'<text x="{width - 14}" y="{y + 20}" text-anchor="end" font-family="system-ui, -apple-system, Segoe UI, sans-serif" '
            f'font-size="11" letter-spacing="1.5" fill="#9fb3c8">{esc(text_right)}</text></g>')


def ruler(x: float, y: float, length_mm: float, px_per_mm: float, *, vertical: bool = False,
          label: bool = True) -> str:
    """A calibration sticker with mm ticks. The text reads backwards when the image is mirrored."""
    L = length_mm * px_per_mm
    parts = []
    if vertical:
        parts.append(f'<rect x="{n(x)}" y="{n(y)}" width="22" height="{n(L + 8)}" rx="3" fill="#fbfbf7" stroke="#2b2b2b" stroke-width="1"/>')
        for i in range(int(length_mm) + 1):
            ty = y + 4 + i * px_per_mm
            tl = 10 if i % 10 == 0 else (7 if i % 5 == 0 else 4)
            parts.append(f'<line x1="{n(x)}" y1="{n(ty)}" x2="{n(x + tl)}" y2="{n(ty)}" stroke="#222" stroke-width="{1.1 if i % 5 == 0 else 0.6}"/>')
    else:
        parts.append(f'<rect x="{n(x)}" y="{n(y)}" width="{n(L + 8)}" height="22" rx="3" fill="#fbfbf7" stroke="#2b2b2b" stroke-width="1"/>')
        for i in range(int(length_mm) + 1):
            tx = x + 4 + i * px_per_mm
            tl = 10 if i % 10 == 0 else (7 if i % 5 == 0 else 4)
            parts.append(f'<line x1="{n(tx)}" y1="{n(y)}" x2="{n(tx)}" y2="{n(y + tl)}" stroke="#222" stroke-width="{1.1 if i % 5 == 0 else 0.6}"/>')
        if label:
            parts.append(f'<text x="{n(x + L - 2)}" y="{n(y + 19)}" text-anchor="end" font-family="system-ui, sans-serif" '
                         f'font-size="8" fill="#222">{int(length_mm)} mm</text>')
    return '<g class="calibration">' + "".join(parts) + "</g>"
