"""Write the printable capture kit for plasticraft/twin: one A4 sheet, vector, to print at 100 %.

    python tools/twin_kit.py [OUT.svg]     (default: plasticraft/api/static/kit/plasticraft-capture-kit.svg)

The sheet holds the ChArUco scale card (it sets the scale), the check strip (two markers 120 mm apart: it checks
the scale and is never used to set it) and a 100 mm rule to confirm the printer did not scale the page. The
patterns come from OpenCV's own generator at 6 px/mm, where every module of the card (15 mm squares, 11 mm
markers of 6 cells) and of the strip (20 mm markers) is a whole number of pixels, and are traced into one filled
path in millimetres: exact at any printer resolution, with no seams between rectangles.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from plasticraft.twin import kit  # noqa: E402

PX = 6   # pixels per mm
PAGE = (210.0, 297.0)
CARD_AT = (12.0, 30.0)
STRIP_AT = (160.0, 30.0)
RULE_AT = (12.0, 142.0)


def trace(img: np.ndarray, ox: float, oy: float) -> str:
    """The black pixels of a binary image as rectangles (runs merged down the rows), as path data in mm."""
    out, open_runs = [], {}
    rows = img.shape[0]
    for y in range(rows + 1):
        runs = set()
        if y < rows:
            d = np.diff(np.r_[0, (img[y] < 128).astype(np.int8), 0])
            runs = set(zip(np.nonzero(d == 1)[0].tolist(), np.nonzero(d == -1)[0].tolist()))
        for key in [k for k in open_runs if k not in runs]:
            y0 = open_runs.pop(key)
            out.append((key[0], y0, key[1] - key[0], y - y0))
        for key in runs:
            open_runs.setdefault(key, y)
    f = lambda v: f"{v:.4f}".rstrip("0").rstrip(".")
    return "".join(f"M{f(ox + x / PX)} {f(oy + y / PX)}h{f(w / PX)}v{f(h / PX)}h-{f(w / PX)}z" for x, y, w, h in sorted(out))


def sheet() -> str:
    card, bar = kit.ScaleCard(), kit.CheckBar()
    ci = card.image(px_per_mm=PX)
    bi = bar.image(px_per_mm=PX)
    cw, ch = card.card_mm
    bw, bh = bar.card_mm
    assert ci.shape == (round(ch * PX), round(cw * PX)) and bi.shape == (round(bh * PX), round(bw * PX))
    black = trace(ci, *CARD_AT) + trace(bi, *STRIP_AT)
    rx, ry = RULE_AT
    ticks = "".join(f"M{rx + i:g} {ry}v{6 if i % 10 == 0 else 4.5 if i % 5 == 0 else 3}" for i in range(0, 101))
    labels = "".join(f'<text x="{rx + i:g}" y="{ry + 10.5:g}" text-anchor="middle">{i // 10}</text>' for i in range(0, 101, 10))
    text = [
        (12, 16, 6.2, 700, "PlastiCraft capture kit"),
        (12, 22, 3.4, 400, "Print on A4 at 100 % (“actual size”), never “fit to page”. Cut along the dashed lines; keep both flat."),
        (12, 26.5, 3.0, 400, "Scale card: ChArUco 7 × 5, 15 mm squares, 11 mm markers (4×4 dictionary). It sets the twin's scale."),
        (12, 208, 3.6, 700, "Before the first capture"),
        (12, 214, 3.2, 400, "1. Measure the rule with a ruler: it must read 100 mm. If not, the printer scaled the page: print again."),
        (12, 219.5, 3.2, 400, "2. Scale card on the chest below the chin, facing the camera and slightly up (a clipboard helps)."),
        (12, 225, 3.2, 400, "3. Check strip on the shoulder, upright. Its markers are 120 mm apart: it checks the scale, never sets it."),
        (12, 230.5, 3.2, 400, "4. Subject seated, head still, neutral expression, hair off forehead and ears, no glasses. Even light, no flash."),
        (12, 240, 3.6, 700, "The capture"),
        (12, 246, 3.2, 400, "Phone 45–70 cm from the face. Three rings, ear to ear in 12 steps each: at chin height (tilted up),"),
        (12, 251.5, 3.2, 400, "at eye height, and above the forehead (tilted down). Then three hold-outs that check the twin:"),
        (12, 257, 3.2, 400, "front, oblique (about 40°) and profile. Keep the phone the same way up throughout."),
        (12, 262.5, 3.2, 400, "For measurement, capture three times on one visit: the spread between the twins is reported."),
        (12, 287, 2.5, 400, "plasticraft.capture/1 · scale_card charuco DICT_4X4_50 7×5, 15/11 mm, margin 10 mm · check_bar aruco 40, 41, 20 mm, centres 120 mm"),
    ]
    tx = "".join(f'<text x="{x:g}" y="{y:g}" font-size="{s:g}" font-weight="{w}">{t}</text>' for x, y, s, w, t in text)
    sx, sy = STRIP_AT
    cx, cy = CARD_AT
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{PAGE[0]:g}mm" height="{PAGE[1]:g}mm" viewBox="0 0 {PAGE[0]:g} {PAGE[1]:g}">\n'
        "<title>PlastiCraft capture kit: scale card, check strip and 100 mm rule (A4, print at 100 %)</title>\n"
        f'<rect width="{PAGE[0]:g}" height="{PAGE[1]:g}" fill="#fff"/>\n'
        f'<path fill="#000" d="{black}"/>\n'
        '<g fill="none" stroke="#8a8a8a" stroke-width="0.25" stroke-dasharray="2 1.5">'
        f'<rect x="{cx:g}" y="{cy:g}" width="{cw:g}" height="{ch:g}"/><rect x="{sx:g}" y="{sy:g}" width="{bw:g}" height="{bh:g}"/></g>\n'
        f'<g fill="none" stroke="#000" stroke-width="0.25"><path d="M{rx:g} {ry:g}h100{ticks}"/></g>\n'
        f'<g font-family="system-ui, -apple-system, Segoe UI, sans-serif" fill="#191919" font-size="2.8">{labels}'
        f'<text x="{rx + 104:g}" y="{ry + 5:g}" font-size="3.4" font-weight="700">100 mm</text>'
        f'<text x="{sx + bw / 2:g}" y="{sy + bh + 5:g}" text-anchor="middle" font-size="3">check strip</text>'
        f'<text x="{cx + cw / 2:g}" y="{cy + ch + 5:g}" text-anchor="middle" font-size="3">scale card</text>'
        f"{tx}</g>\n</svg>\n")


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    out = Path(argv[0]) if argv else ROOT / "plasticraft/api/static/kit/plasticraft-capture-kit.svg"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(sheet(), encoding="utf-8")
    print(out, out.stat().st_size, "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
