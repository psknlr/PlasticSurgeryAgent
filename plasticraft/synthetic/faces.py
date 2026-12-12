"""Parametric synthetic faces: frontal, lateral (profile) and basal views.

Each view is generated from a small parameter set and yields (a) an SVG "photograph" and
(b) the ground-truth landmark coordinates used to emulate a landmark detector. Sides are
named from the patient's perspective: in a frontal view the patient's right is on the
image left. All faces are fictional line illustrations, never derived from real people.
"""

from __future__ import annotations

import math
from typing import Any, Optional

from ..geometry import smooth_closed_path, smooth_open_path
from .svg import H, W, esc, label_strip, n, pt, ruler, svg_doc

SKIN = "#f0d2bd"
SKIN_SHADE = "#d9ae95"
SKIN_DEEP = "#c8957c"
LINE = "#6d4a3b"
HAIR = "#3a2e29"
LIP = "#c97a72"
LIP_DARK = "#a65d57"
IRIS = "#5a4535"

FRONTAL_DEFAULTS: dict[str, float] = {
    "cx": 300.0, "eye_y": 330.0, "intercanthal": 66.0, "eye_w": 58.0,
    "nasion_y": 322.0, "tip_y": 452.0, "sn_y": 472.0, "alar_width": 62.0, "tip_dev": 0.0,
    "mouth_y": 530.0, "mouth_w": 96.0, "lip_upper": 13.0, "lip_lower": 16.0, "chin_y": 655.0,
    "nostril_asym": 0.0,
    # dynamic parameters (facial motion)
    "smile_R": 0.0, "smile_L": 0.0,          # mouth-corner excursion in px (up and out)
    "aperture_R": 1.0, "aperture_L": 1.0,    # eyelid aperture (1 = rest, 0 = closed)
    "brow_R": 0.0, "brow_L": 0.0,            # brow elevation in px
    "head_dx": 0.0, "head_dy": 0.0, "head_rot": 0.0,  # rigid head motion (deg)
}

PROFILE_DEFAULTS: dict[str, tuple[float, float]] = {
    "tr": (318, 150), "g": (402, 262), "n": (392, 305), "rh": (426, 362),
    "prn": (472, 428), "c": (452, 452), "sn": (418, 464), "ac": (396, 450),
    "ls": (430, 514), "sto": (419, 536), "li": (427, 558), "sl": (409, 590),
    "pg": (425, 630), "me": (399, 674),
}


def _rot(p, theta, c):
    cs, sn = math.cos(theta), math.sin(theta)
    x, y = p[0] - c[0], p[1] - c[1]
    return (c[0] + cs * x - sn * y, c[1] + sn * x + cs * y)


# ----------------------------------------------------------------------------------------
# Frontal view
# ----------------------------------------------------------------------------------------

def frontal_landmarks(params: Optional[dict] = None) -> dict[str, tuple[float, float]]:
    p = {**FRONTAL_DEFAULTS, **(params or {})}
    cx, ey, ic, ew = p["cx"], p["eye_y"], p["intercanthal"], p["eye_w"]
    h = 11.0
    lm = {
        "en_R": (cx - ic / 2, ey), "en_L": (cx + ic / 2, ey),
        "ex_R": (cx - ic / 2 - ew, ey - 3), "ex_L": (cx + ic / 2 + ew, ey - 3),
        "ps_R": (cx - ic / 2 - ew / 2, ey - 2 - h * p["aperture_R"]),
        "pi_R": (cx - ic / 2 - ew / 2, ey + 1 + 0.75 * h * p["aperture_R"]),
        "ps_L": (cx + ic / 2 + ew / 2, ey - 2 - h * p["aperture_L"]),
        "pi_L": (cx + ic / 2 + ew / 2, ey + 1 + 0.75 * h * p["aperture_L"]),
        "br_R": (cx - ic / 2 - ew / 2, ey - 47 - p["brow_R"]),
        "br_L": (cx + ic / 2 + ew / 2, ey - 47 - p["brow_L"]),
        "n": (cx, p["nasion_y"]),
        "prn": (cx + p["tip_dev"], p["tip_y"]),
        "sn": (cx + p["tip_dev"] * 0.4, p["sn_y"]),
        "al_R": (cx - p["alar_width"] / 2, p["sn_y"] - 11),
        "al_L": (cx + p["alar_width"] / 2, p["sn_y"] - 11),
        "ls": (cx, p["mouth_y"] - p["lip_upper"]),
        "sto": (cx, p["mouth_y"] + 0.15 * (p["smile_R"] + p["smile_L"]) * -0.3),
        "li": (cx, p["mouth_y"] + p["lip_lower"]),
        "ch_R": (cx - p["mouth_w"] / 2 - 0.55 * p["smile_R"], p["mouth_y"] - 0.83 * p["smile_R"]),
        "ch_L": (cx + p["mouth_w"] / 2 + 0.55 * p["smile_L"], p["mouth_y"] - 0.83 * p["smile_L"]),
        "gn": (cx, p["chin_y"]),
    }
    if p["head_rot"] or p["head_dx"] or p["head_dy"]:
        th = math.radians(p["head_rot"])
        center = (cx, 420.0)
        lm = {k: (_rot(v, th, center)[0] + p["head_dx"], _rot(v, th, center)[1] + p["head_dy"])
              for k, v in lm.items()}
    return lm


def _eye(en, ex, aperture, side: str, uid: str) -> str:
    mid = ((en[0] + ex[0]) / 2, (en[1] + ex[1]) / 2)
    up = 15.0 * aperture
    lo = 9.0 * aperture
    upper = f"M{pt(ex)} Q{n(mid[0])},{n(mid[1] - up - 4)} {pt(en)}"
    lower = f"Q{n(mid[0])},{n(mid[1] + lo + 2)} {pt(ex)} Z"
    shape = upper + " " + lower
    cid = f"eye-{side}-{uid}"
    out = [f'<clipPath id="{cid}"><path d="{shape}"/></clipPath>',
           f'<path d="{shape}" fill="#fbf7f4"/>']
    if aperture > 0.12:
        out.append(f'<g clip-path="url(#{cid})"><circle cx="{n(mid[0])}" cy="{n(mid[1] - 1)}" r="10.5" fill="{IRIS}"/>'
                   f'<circle cx="{n(mid[0])}" cy="{n(mid[1] - 1)}" r="4.6" fill="#1c1411"/>'
                   f'<circle cx="{n(mid[0] + 3)}" cy="{n(mid[1] - 4)}" r="2" fill="#fff" fill-opacity=".85"/></g>')
    out.append(f'<path d="{upper}" fill="none" stroke="{LINE}" stroke-width="2.4" stroke-linecap="round"/>')
    out.append(f'<path d="M{pt(ex)} Q{n(mid[0])},{n(mid[1] + lo + 2)} {pt(en)}" fill="none" stroke="{LINE}" '
               f'stroke-width="1" stroke-opacity=".55"/>')
    crease_y = mid[1] - up - 9
    out.append(f'<path d="M{n(ex[0] + (3 if side == "L" else -3))},{n(ex[1] - 4)} Q{n(mid[0])},{n(crease_y)} '
               f'{n(en[0] + (-4 if side == "L" else 4))},{n(en[1] - 6)}" fill="none" stroke="{SKIN_DEEP}" '
               f'stroke-width="1.4" stroke-opacity=".7"/>')
    return "".join(out)


def render_frontal(params: Optional[dict] = None, *, label: str = "", scale_px_per_mm: Optional[float] = None,
                   mirrored: bool = False, uid: str = "f", marks: Optional[list[dict]] = None,
                   title: str = "Synthetic frontal photograph", meta: Optional[dict] = None,
                   overlay_label: Optional[str] = None, nose_only: bool = False) -> str:
    p = {**FRONTAL_DEFAULTS, **(params or {})}
    lm = frontal_landmarks({**p, "head_rot": 0, "head_dx": 0, "head_dy": 0})
    cx = p["cx"]
    defs = (f'<radialGradient id="skin-{uid}" cx="50%" cy="42%" r="62%"><stop offset="0" stop-color="#f6dccb"/>'
            f'<stop offset=".72" stop-color="{SKIN}"/><stop offset="1" stop-color="{SKIN_SHADE}"/></radialGradient>'
            f'<linearGradient id="bg-{uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9eef3"/>'
            f'<stop offset="1" stop-color="#d5dee7"/></linearGradient>')
    face_pts = [(cx, 168), (cx + 70, 176), (cx + 125, 205), (cx + 152, 255), (cx + 162, 320), (cx + 158, 392),
                (cx + 146, 462), (cx + 122, 532), (cx + 86, 596), (cx + 45, p["chin_y"] - 14), (cx, p["chin_y"] + 3),
                (cx - 45, p["chin_y"] - 14), (cx - 86, 596), (cx - 122, 532), (cx - 146, 462), (cx - 158, 392),
                (cx - 162, 320), (cx - 152, 255), (cx - 125, 205), (cx - 70, 176)]
    face_d = smooth_closed_path(face_pts)
    body = [f'<rect width="{W}" height="{H}" fill="url(#bg-{uid})"/>']
    g = []
    # neck and shoulders
    g.append(f'<path d="M{n(cx - 70)},600 C{n(cx - 72)},680 {n(cx - 80)},700 {n(cx - 210)},760 L{n(cx + 210)},760 '
             f'C{n(cx + 80)},700 {n(cx + 72)},680 {n(cx + 70)},600 Z" fill="{SKIN_SHADE}"/>')
    # hair behind
    g.append(f'<path d="M{n(cx - 168)},420 C{n(cx - 190)},250 {n(cx - 150)},110 {n(cx)},96 C{n(cx + 150)},110 '
             f'{n(cx + 190)},250 {n(cx + 168)},420 C{n(cx + 150)},300 {n(cx + 120)},200 {n(cx)},190 '
             f'C{n(cx - 120)},200 {n(cx - 150)},300 {n(cx - 168)},420 Z" fill="{HAIR}"/>')
    # ears
    for s in (-1, 1):
        ex0 = cx + s * 158
        g.append(f'<path d="M{n(ex0)},334 C{n(ex0 + s * 26)},318 {n(ex0 + s * 34)},368 {n(ex0 + s * 26)},400 '
                 f'C{n(ex0 + s * 20)},428 {n(ex0 + s * 8)},440 {n(ex0 - s * 2)},432 Z" fill="{SKIN}" stroke="{SKIN_DEEP}" stroke-width="1.5"/>')
        g.append(f'<path d="M{n(ex0 + s * 6)},350 C{n(ex0 + s * 20)},344 {n(ex0 + s * 22)},380 {n(ex0 + s * 14)},404" '
                 f'fill="none" stroke="{SKIN_DEEP}" stroke-width="1.3"/>')
    # face
    g.append(f'<path d="{face_d}" fill="url(#skin-{uid})" stroke="{SKIN_DEEP}" stroke-width="1.2"/>')
    # fringe
    g.append(f'<path d="M{n(cx - 150)},250 C{n(cx - 120)},170 {n(cx - 40)},150 {n(cx + 40)},168 C{n(cx + 100)},178 '
             f'{n(cx + 140)},205 {n(cx + 152)},252 C{n(cx + 110)},200 {n(cx + 30)},190 {n(cx - 40)},196 '
             f'C{n(cx - 100)},204 {n(cx - 135)},228 {n(cx - 150)},250 Z" fill="{HAIR}"/>')
    # brows
    for side, s in (("R", -1), ("L", 1)):
        br = lm[f"br_{side}"]
        en, ex = lm[f"en_{side}"], lm[f"ex_{side}"]
        lift = p[f"brow_{side}"]
        g.append(f'<path d="M{n(en[0] + s * 2)},{n(en[1] - 33 - lift)} Q{n(br[0])},{n(br[1] - 5)} '
                 f'{n(ex[0] - s * 6)},{n(ex[1] - 33 - lift * 0.7)}" fill="none" stroke="{HAIR}" stroke-width="7" '
                 f'stroke-linecap="round" stroke-opacity=".9"/>')
    # eyes
    for side in ("R", "L"):
        g.append(_eye(lm[f"en_{side}"], lm[f"ex_{side}"], p[f"aperture_{side}"], side, uid))
    # nose
    sn_y, tip_y, aw, tdev = p["sn_y"], p["tip_y"], p["alar_width"], p["tip_dev"]
    for s in (-1, 1):
        g.append(f'<path d="M{n(cx + s * 16)},{n(p["eye_y"] + 4)} C{n(cx + s * 20)},{n(p["eye_y"] + 60)} '
                 f'{n(cx + s * 22 + tdev * 0.3)},{n(tip_y - 40)} {n(cx + s * (aw / 2 - 8) + tdev * 0.5)},{n(sn_y - 28)}" '
                 f'fill="none" stroke="{SKIN_DEEP}" stroke-width="2.4" stroke-opacity=".45" stroke-linecap="round"/>')
    tipx = cx + tdev
    for s in (-1, 1):
        al = (cx + s * aw / 2, sn_y - 11)
        g.append(f'<path d="M{n(tipx + s * 13)},{n(tip_y + 3)} C{n(al[0] - s * 6)},{n(tip_y - 6)} {n(al[0] + s * 4)},'
                 f'{n(al[1] - 10)} {pt(al)} C{n(al[0] - s * 2)},{n(al[1] + 10)} {n(cx + s * 16)},{n(sn_y + 2)} '
                 f'{n(cx + s * 11 + tdev * 0.4)},{n(sn_y)}" fill="none" stroke="{LINE}" stroke-width="2" '
                 f'stroke-linecap="round"/>')
    for s, side in ((-1, "R"), (1, "L")):
        asym = 1 + (p["nostril_asym"] if side == "L" else -p["nostril_asym"])
        nx = cx + tdev * 0.6 + s * aw * 0.2
        g.append(f'<ellipse cx="{n(nx)}" cy="{n(sn_y - 4)}" rx="{n(aw * 0.1 * asym)}" ry="4.6" fill="#4a2f27" '
                 f'transform="rotate({n(s * 14)} {n(nx)} {n(sn_y - 4)})"/>')
    g.append(f'<path d="M{n(tipx - 13)},{n(tip_y + 3)} Q{n(tipx)},{n(tip_y + 15)} {n(tipx + 13)},{n(tip_y + 3)}" '
             f'fill="none" stroke="{SKIN_DEEP}" stroke-width="1.6" stroke-opacity=".8"/>')
    g.append(f'<ellipse cx="{n(tipx)}" cy="{n(tip_y - 7)}" rx="10" ry="7" fill="#fff" fill-opacity=".28"/>')
    # nasolabial folds deepen with smile
    for side, s in (("R", -1), ("L", 1)):
        sm = p[f"smile_{side}"]
        ch = lm[f"ch_{side}"]
        op = min(0.75, 0.18 + sm * 0.05)
        g.append(f'<path d="M{n(cx + s * (aw / 2 + 6))},{n(sn_y - 14)} Q{n(cx + s * (aw / 2 + 30 + sm))},{n(sn_y + 24)} '
                 f'{n(ch[0] + s * 8)},{n(ch[1] + 8)}" fill="none" stroke="{SKIN_DEEP}" stroke-width="2" '
                 f'stroke-opacity="{op:.2f}" stroke-linecap="round"/>')
    # philtrum
    for s in (-1, 1):
        g.append(f'<path d="M{n(cx + s * 4)},{n(sn_y + 3)} L{n(cx + s * 8)},{n(lm["ls"][1] - 2)}" stroke="{SKIN_DEEP}" '
                 f'stroke-width="1.2" stroke-opacity=".5"/>')
    # mouth
    chR, chL, ls, li = lm["ch_R"], lm["ch_L"], lm["ls"], lm["li"]
    my = p["mouth_y"]
    smile_mid = (p["smile_R"] + p["smile_L"]) / 2
    sto_y = my + 1 + smile_mid * 0.35
    upper = (f"M{pt(chR)} Q{n(cx - 26)},{n(ls[1] - 1)} {n(cx - 9)},{n(ls[1])} Q{n(cx)},{n(ls[1] + 4)} "
             f"{n(cx + 9)},{n(ls[1])} Q{n(cx + 26)},{n(ls[1] - 1)} {pt(chL)} Q{n(cx)},{n(sto_y + 2)} {pt(chR)} Z")
    lower = f"M{pt(chR)} Q{n(cx)},{n(sto_y + 2)} {pt(chL)} Q{n(cx + 18)},{n(li[1] + 6)} {n(cx)},{n(li[1] + 4)} " \
            f"Q{n(cx - 18)},{n(li[1] + 6)} {pt(chR)} Z"
    g.append(f'<path d="{lower}" fill="{LIP}"/>')
    g.append(f'<path d="{upper}" fill="{LIP_DARK}"/>')
    g.append(f'<path d="M{pt(chR)} Q{n(cx)},{n(sto_y + 2)} {pt(chL)}" fill="none" stroke="#6e3a35" stroke-width="1.8" '
             f'stroke-linecap="round"/>')
    g.append(f'<path d="M{n(cx - 22)},{n(li[1] + 22)} Q{n(cx)},{n(li[1] + 28)} {n(cx + 22)},{n(li[1] + 22)}" '
             f'fill="none" stroke="{SKIN_DEEP}" stroke-width="1.4" stroke-opacity=".5"/>')
    # optional skin marks (asymmetric cues, e.g. a mole on the patient's left cheek)
    for m in marks or []:
        g.append(f'<circle cx="{n(m["x"])}" cy="{n(m["y"])}" r="{n(m.get("r", 2.6))}" fill="#7a5040" fill-opacity=".8"/>')
    if scale_px_per_mm:
        g.append(ruler(cx - 20 * scale_px_per_mm - 4, 208, 40, scale_px_per_mm))
    transform = []
    if p["head_rot"] or p["head_dx"] or p["head_dy"]:
        transform.append(f'translate({n(p["head_dx"])} {n(p["head_dy"])}) rotate({n(p["head_rot"])} {n(cx)} 420)')
    inner = "".join(g)
    if transform:
        inner = f'<g transform="{" ".join(transform)}">{inner}</g>'
    if mirrored:
        inner = f'<g transform="translate({W} 0) scale(-1 1)">{inner}</g>'
    body.append(inner)
    if overlay_label:
        body.append(preview_watermark(overlay_label))
    if label:
        body.append(label_strip(label))
    return svg_doc("".join(body), title=title, meta=meta, defs=defs)


def preview_watermark(text: str) -> str:
    """Visible synthetic-content label baked into preview images (survives screenshots)."""
    return (f'<g class="synthetic-label"><rect x="12" y="12" width="{W - 24}" height="34" rx="6" fill="#7c2d12" fill-opacity=".86"/>'
            f'<text x="{W / 2}" y="35" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" '
            f'font-size="15" font-weight="600" fill="#fff7ed">{esc(text)}</text>'
            f'<text x="{W / 2}" y="{H - 44}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" '
            f'fill="#7c2d12" fill-opacity=".9">AI-generated preview · not a measurement · not a predicted result</text></g>')


# ----------------------------------------------------------------------------------------
# Lateral (profile) view — nose points to the image right
# ----------------------------------------------------------------------------------------

def profile_landmarks(overrides: Optional[dict] = None, hump: float = 0.0) -> dict[str, tuple[float, float]]:
    lm = {k: (float(v[0]), float(v[1])) for k, v in PROFILE_DEFAULTS.items()}
    for k, v in (overrides or {}).items():
        lm[k] = (float(v[0]), float(v[1]))
    if hump:
        n_, prn = lm["n"], lm["prn"]
        dx, dy = prn[0] - n_[0], prn[1] - n_[1]
        L = math.hypot(dx, dy)
        nx, ny = dy / L, -dx / L  # outward normal (up-right)
        rh = lm["rh"]
        lm["rh"] = (rh[0] + nx * hump, rh[1] + ny * hump)
    return lm


def render_profile(overrides: Optional[dict] = None, *, hump: float = 0.0, label: str = "",
                   scale_px_per_mm: Optional[float] = None, mirrored: bool = False, uid: str = "p",
                   title: str = "Synthetic lateral photograph", meta: Optional[dict] = None) -> str:
    lm = profile_landmarks(overrides, hump)
    defs = (f'<linearGradient id="skinp-{uid}" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#f6dccb"/>'
            f'<stop offset=".6" stop-color="{SKIN}"/><stop offset="1" stop-color="{SKIN_SHADE}"/></linearGradient>'
            f'<linearGradient id="bgp-{uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9eef3"/>'
            f'<stop offset="1" stop-color="#d5dee7"/></linearGradient>')
    # silhouette: front profile then back of head
    mid_dorsum = ((lm["rh"][0] + lm["prn"][0]) / 2 + 2, (lm["rh"][1] + lm["prn"][1]) / 2 - 2)
    front = [lm["tr"], (366, 180), (392, 222), lm["g"], lm["n"], ((lm["n"][0] + lm["rh"][0]) / 2 + 1, (lm["n"][1] + lm["rh"][1]) / 2),
             lm["rh"], mid_dorsum, lm["prn"], lm["c"], lm["sn"], ((lm["sn"][0] + lm["ls"][0]) / 2 + 1, (lm["sn"][1] + lm["ls"][1]) / 2),
             lm["ls"], lm["sto"], lm["li"], lm["sl"], lm["pg"], lm["me"], (360, 690)]
    back = [(352, 760), (180, 760), (178, 640), (150, 520), (142, 400), (156, 270), (196, 196), (252, 158)]
    sil = smooth_closed_path(front + back)
    g = [f'<rect width="{W}" height="{H}" fill="url(#bgp-{uid})"/>']
    face = []
    face.append(f'<path d="{sil}" fill="url(#skinp-{uid})" stroke="{SKIN_DEEP}" stroke-width="1.3"/>')
    # hair cap
    face.append(f'<path d="M{pt(lm["tr"])} C{n(270)},140 {n(200)},150 {n(160)},230 C{n(132)},300 {n(140)},420 {n(170)},500 '
                f'L{n(196)},470 C{n(186)},400 {n(200)},300 {n(250)},250 C{n(280)},215 {n(300)},180 {pt(lm["tr"])} Z" fill="{HAIR}"/>')
    # ear
    face.append('<path d="M238,330 C210,322 204,370 212,402 C218,428 236,440 248,426 C254,410 250,392 256,378 '
                'C262,356 258,334 238,330 Z" fill="#ecc8b1" stroke="#c8957c" stroke-width="1.6"/>')
    face.append('<path d="M240,346 C224,344 222,378 230,400" fill="none" stroke="#c8957c" stroke-width="1.4"/>')
    # eye
    face.append('<path d="M356,300 Q372,286 388,300 Q374,309 356,300 Z" fill="#fbf7f4" stroke="#6d4a3b" stroke-width="1.6"/>')
    face.append('<ellipse cx="381" cy="299" rx="3.4" ry="6.5" fill="#5a4535"/>')
    face.append(f'<path d="M346,268 Q372,256 396,262" fill="none" stroke="{HAIR}" stroke-width="6" stroke-linecap="round"/>')
    # ala and nostril
    ac = lm["ac"]
    face.append(f'<path d="M{n(ac[0] - 2)},{n(ac[1] - 6)} C{n(ac[0] + 14)},{n(ac[1] - 16)} {n(ac[0] + 34)},{n(ac[1] - 4)} '
                f'{n(ac[0] + 30)},{n(ac[1] + 10)}" fill="none" stroke="{LINE}" stroke-width="2" stroke-linecap="round"/>')
    face.append(f'<ellipse cx="{n(ac[0] + 22)}" cy="{n(ac[1] + 9)}" rx="7" ry="3" fill="#4a2f27" '
                f'transform="rotate(-12 {n(ac[0] + 22)} {n(ac[1] + 9)})"/>')
    # lips
    ls, sto, li = lm["ls"], lm["sto"], lm["li"]
    face.append(f'<path d="M{n(ls[0] - 14)},{n(ls[1] - 10)} Q{n(ls[0] - 1)},{n(ls[1] - 6)} {pt(ls)} Q{n(sto[0] + 4)},{n(sto[1] - 8)} '
                f'{pt(sto)} L{n(sto[0] - 16)},{n(sto[1] - 2)} Z" fill="{LIP_DARK}"/>')
    face.append(f'<path d="M{pt(sto)} Q{n(li[0] + 2)},{n(li[1] - 10)} {pt(li)} Q{n(li[0] - 6)},{n(li[1] + 10)} '
                f'{n(li[0] - 18)},{n(li[1] + 6)} L{n(sto[0] - 16)},{n(sto[1] - 2)} Z" fill="{LIP}"/>')
    # jaw line
    face.append(f'<path d="M{pt(lm["me"])} C{n(330)},{n(660)} {n(280)},{n(560)} {n(252)},{n(470)}" fill="none" '
                f'stroke="{SKIN_DEEP}" stroke-width="1.6" stroke-opacity=".6"/>')
    if scale_px_per_mm:
        face.append(ruler(284, 360, 30, scale_px_per_mm, vertical=True))
    inner = "".join(face)
    if mirrored:
        inner = f'<g transform="translate({W} 0) scale(-1 1)">{inner}</g>'
    g.append(inner)
    if label:
        g.append(label_strip(label))
    return svg_doc("".join(g), title=title, meta=meta, defs=defs)


# ----------------------------------------------------------------------------------------
# Basal view — the nose seen from below
# ----------------------------------------------------------------------------------------

def _teardrop(center, length, width, angle_deg, n_pts=28):
    pts = []
    th = math.radians(angle_deg)
    for i in range(n_pts):
        t = 2 * math.pi * i / n_pts
        # teardrop: wider at the base (lower), pointed toward the tip (upper)
        x = width / 2 * math.sin(t) * (0.55 + 0.45 * (1 - math.cos(t)) / 2)
        y = -length / 2 * math.cos(t)
        xr = x * math.cos(th) - y * math.sin(th)
        yr = x * math.sin(th) + y * math.cos(th)
        pts.append((center[0] + xr, center[1] + yr))
    return pts


def basal_geometry(params: Optional[dict] = None) -> dict[str, Any]:
    p = {"nostril_R": (262.0, 405.0), "nostril_L": (338.0, 405.0), "len_R": 92.0, "len_L": 92.0,
         "wid_R": 44.0, "wid_L": 44.0, "ang_R": 18.0, "ang_L": -18.0, "tip": (300.0, 250.0),
         "sn": (300.0, 476.0), "al_R": (214.0, 470.0), "al_L": (386.0, 470.0), "col_top": (300.0, 318.0)}
    for k, v in (params or {}).items():
        p[k] = tuple(v) if isinstance(v, (list, tuple)) else v
    nR = _teardrop(p["nostril_R"], p["len_R"], p["wid_R"], p["ang_R"])
    nL = _teardrop(p["nostril_L"], p["len_L"], p["wid_L"], p["ang_L"])
    lm = {"prn": p["tip"], "sn": p["sn"], "al_R": p["al_R"], "al_L": p["al_L"], "c_top": p["col_top"],
          "c_base": p["sn"], "nc_R": p["nostril_R"], "nc_L": p["nostril_L"]}
    return {"landmarks": lm, "nostril_R": nR, "nostril_L": nL, "params": p}


def render_basal(params: Optional[dict] = None, *, label: str = "", scale_px_per_mm: Optional[float] = None,
                 uid: str = "b", title: str = "Synthetic basal photograph", meta: Optional[dict] = None) -> str:
    geo = basal_geometry(params)
    lm, nR, nL = geo["landmarks"], geo["nostril_R"], geo["nostril_L"]
    defs = (f'<radialGradient id="skinb-{uid}" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#f7dfcf"/>'
            f'<stop offset=".7" stop-color="{SKIN}"/><stop offset="1" stop-color="{SKIN_SHADE}"/></radialGradient>')
    g = [f'<rect width="{W}" height="{H}" fill="#dfe6ec"/>']
    # cheeks / upper lip background
    g.append(f'<path d="M40,700 C40,420 120,300 300,290 C480,300 560,420 560,700 Z" fill="{SKIN_SHADE}"/>')
    g.append(f'<path d="M150,560 C170,500 230,480 300,486 C370,480 430,500 450,560 C430,640 370,670 300,672 '
             f'C230,670 170,640 150,560 Z" fill="{SKIN}" stroke="{SKIN_DEEP}" stroke-width="1"/>')
    g.append(f'<path d="M268,600 C280,640 320,640 332,600" fill="none" stroke="{LIP_DARK}" stroke-width="10" '
             f'stroke-linecap="round" stroke-opacity=".7"/>')
    # nasal base (lobule and alae)
    tip, alR, alL, sn = lm["prn"], lm["al_R"], lm["al_L"], lm["sn"]
    base = smooth_closed_path([tip, (360, 270), (392, 340), (404, 420), alL, (350, 486), sn, (250, 486), alR,
                               (196, 420), (208, 340), (240, 270)])
    g.append(f'<path d="{base}" fill="url(#skinb-{uid})" stroke="{LINE}" stroke-width="2"/>')
    g.append(f'<path d="{smooth_closed_path(nR)}" fill="#3c241d"/>')
    g.append(f'<path d="{smooth_closed_path(nL)}" fill="#3c241d"/>')
    ct, cb = lm["c_top"], lm["c_base"]
    g.append(f'<path d="M{pt(ct)} L{pt(cb)}" stroke="{SKIN_DEEP}" stroke-width="1.4" stroke-opacity=".6"/>')
    g.append(f'<ellipse cx="{n(tip[0])}" cy="{n(tip[1] + 22)}" rx="26" ry="14" fill="#fff" fill-opacity=".25"/>')
    if scale_px_per_mm:
        g.append(ruler(300 - 15 * scale_px_per_mm - 4, 690, 30, scale_px_per_mm))
    if label:
        g.append(label_strip(label))
    return svg_doc("".join(g), title=title, meta=meta, defs=defs)


def nose_contour_frontal(lm: dict) -> list[tuple[float, float]]:
    """Outline used for overlays (alae, tip, subnasale)."""
    return [lm["al_R"], (lm["prn"][0] - 14, lm["prn"][1] + 2), lm["prn"], (lm["prn"][0] + 14, lm["prn"][1] + 2),
            lm["al_L"], lm["sn"]]
