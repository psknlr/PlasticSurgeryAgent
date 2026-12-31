"""Skin finer than the scan's own pictures: what a close film of a real face shows and a scan of 0.65 mm a texel does not.

Everything is made up here from noise and a few hand-drawn lines: the net of fine furrows, pores, wrinkles where faces
crease, freckles and mottling. It is a stand-in whose shape is known, not a model of anyone's skin; depths and spacings are
of the order the dermatology literature gives (furrows some hundredths of a millimetre deep and about a millimetre apart, pores
a tenth to half a millimetre wide, wrinkles a tenth to a third of a millimetre deep).

`make` returns maps over the scan's texture: relief in millimetres and, from it, slopes along the texture's two axes;
how light the skin is; and the scale. Slopes, not depths, are what a camera sees at this size.
"""
from __future__ import annotations

import cv2
import numpy as np

PER_UV = 670.0                                       # millimetres across the scan's whole texture, on the face (measured)
# Wrinkles by where they run, in mm from the nose tip as seen from the front: points, depth and half width in mm.
# Mirrored to the other side unless they cross the middle.
CREASES = [
    ([(-34, 66), (-12, 69), (12, 68), (34, 65)], .22, .55, False), ([(-30, 57), (-10, 60), (14, 59), (32, 56)], .17, .5, False),
    ([(-36, 75), (-8, 78), (20, 77)], .14, .5, False),
    ([(-5, 42), (-5.5, 50), (-4, 55)], .20, .5, True),                                     # between the brows
    ([(-49, 33), (-55, 35), (-61, 39)], .20, .38, True), ([(-49, 30), (-56, 29), (-63, 29)], .22, .38, True),
    ([(-48, 27), (-54, 23), (-60, 19)], .18, .38, True), ([(-46, 24), (-50, 18), (-55, 12)], .12, .35, True),   # beside the eyes
    ([(-22, 22), (-32, 19), (-43, 22)], .16, .45, True), ([(-24, 17), (-34, 14.5), (-42, 16)], .10, .4, True),   # below them
    ([(-19, 4), (-26, -8), (-30, -20), (-31, -30)], .32, .8, True),                         # nose to mouth
    ([(-27, -34), (-29, -42), (-28, -50)], .16, .55, True),
    ([(-10, -21), (-10.5, -26)], .10, .3, True), ([(-4, -20), (-4, -25)], .08, .3, True),    # above the lip
]


def _positions(V, F, uv, tip, size):
    """Where each texel of a small map lies, in mm from the nose tip, and which texels are skin."""
    out, near = np.zeros((size, size, 3), np.float32), np.full((size, size), -1e9, np.float32)
    q = (V - tip).astype(np.float32)
    P = uv * size - .5
    for tri in F:
        a, b, c = P[tri]
        lo, hi = np.maximum(np.ceil(np.minimum(np.minimum(a, b), c)), 0).astype(int), np.minimum(np.floor(np.maximum(np.maximum(a, b), c)), size - 1).astype(int)
        if (hi < lo).any():
            continue
        x, y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(det) < 1e-9:
            continue
        u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / det
        v = ((y - a[1]) * (b[0] - a[0]) - (x - a[0]) * (b[1] - a[1])) / det
        ok = (u >= -1e-4) & (v >= -1e-4) & (u + v <= 1.0001)
        out[y[ok], x[ok]] = q[tri[0]] + u[ok, None] * (q[tri[1]] - q[tri[0]]) + v[ok, None] * (q[tri[2]] - q[tri[0]])
        near[y[ok], x[ok]] = 0
    return out, near == 0


def _noise(rng, size, grain):
    """Smooth noise of unit spread with features about `grain` texels wide."""
    n = max(4, int(size / grain))
    a = cv2.resize(rng.normal(0, 1, (n, n)).astype(np.float32), (size, size), interpolation=cv2.INTER_CUBIC)
    return a / a.std()


def _cells(rng, size, spacing):
    """Distance in texels to the nearest border between cells about `spacing` texels wide, and to the nearest centre."""
    n = int(size / spacing)
    jitter = rng.uniform(-.42, .42, (n, n, 2))
    at = ((np.stack(np.meshgrid(np.arange(n), np.arange(n)), -1) + .5 + jitter) * size / n).astype(int).clip(0, size - 1).reshape(-1, 2)
    seed = np.full((size, size), 255, np.uint8)
    seed[at[:, 1], at[:, 0]] = 0
    centre, label = cv2.distanceTransformWithLabels(seed, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    edge = np.zeros((size, size), bool)
    edge[:, 1:] |= label[:, 1:] != label[:, :-1]
    edge[1:] |= label[1:] != label[:-1]
    return cv2.distanceTransform((~edge).astype(np.uint8), cv2.DIST_L2, 5), centre


def _curve(points, n=60):
    p = np.array(points, float)
    t = np.linspace(0, len(p) - 1, n)
    if len(p) > 2:
        k = np.arange(len(p))
        return np.stack([np.polyval(np.polyfit(k, p[:, a], min(3, len(p) - 1)), t) for a in (0, 1)], 1)
    return np.stack([np.interp(t, np.arange(len(p)), p[:, a]) for a in (0, 1)], 1)


def make(V, F, uv, tip, seed=0, size=8192, age=1.0, freckles=1.0):
    rng = np.random.default_rng(seed + 31)
    mm = PER_UV / size                               # of a texel
    where, skin = _positions(V, F, uv, tip, 1024)
    x, y, z = (cv2.resize(where[..., k], (size, size), interpolation=cv2.INTER_LINEAR) for k in range(3))
    # Furrows: a net at two sizes, plates standing slightly proud between them. Deeper on the cheeks, faint on the forehead.
    h = np.zeros((size, size), np.float32)
    for spacing, depth, width in ((1.15, .040, .10), (.62, .018, .06)):
        d, _ = _cells(rng, size, spacing / mm)
        h -= depth * np.exp(-(d * mm / width) ** 2) * np.clip(1 + .5 * _noise(rng, size, 6 / mm), .1, 2)
    # Pores: most on and beside the nose.
    _, c = _cells(rng, size, 1.45 / mm)
    n = int(size / (1.45 / mm))
    many = np.exp(-(np.clip(np.hypot(x / 1.25, y + 4) - 14, 0, None) / 16) ** 2)
    wide = cv2.resize(rng.uniform(.09, .24, (n, n)).astype(np.float32), (size, size), interpolation=cv2.INTER_NEAREST) * (.6 + .6 * many)
    pore = np.exp(-(c * mm / wide) ** 2) * (.25 + .75 * many)
    h -= .11 * pore
    # Wrinkles, drawn on the face as seen from the front.
    k, w0, h0 = 10, 180, 200                         # pixels a millimetre, half width and half height of the drawing
    line = np.zeros((2 * h0 * k, 2 * w0 * k), np.float32)
    for points, depth, half, twice in CREASES:
        for side in ((1, -1) if twice else (1,)):
            q = _curve(points) * [side, 1] + rng.normal(0, .5, 2)
            q[:, 1] += np.convolve(rng.normal(0, .35, len(q)), np.hanning(9) / 4, "same")
            canvas = np.full(line.shape, 255, np.uint8)
            cv2.polylines(canvas, [np.round((q + [w0, h0]) * k).astype(np.int32)], False, 0, 1)
            d = cv2.distanceTransform(canvas, cv2.DIST_L2, 5) / k
            size_ = rng.uniform(.75, 1.2)
            line = np.maximum(line, depth * size_ * np.exp(-(d / half) ** 2) - .25 * depth * np.exp(-((d - 2.2 * half) / half) ** 2))
    crease = cv2.remap(line, (x + w0) * k, (y + h0) * k, cv2.INTER_LINEAR) * (z > -75)
    h -= age * crease * np.clip(1 + .25 * _noise(rng, size, 5 / mm), .3, 1.6)
    h += .012 * _noise(rng, size, .9 / mm) + .02 * _noise(rng, size, 3.2 / mm)
    h = cv2.GaussianBlur(h, (0, 0), .8)
    slope = np.stack([cv2.Sobel(h, cv2.CV_32F, 1, 0, scale=1 / (8 * mm)), cv2.Sobel(h, cv2.CV_32F, 0, 1, scale=1 / (8 * mm))], -1)
    # Colour: furrows and pores darker, mottling, freckles and moles; as what the scan's colour is multiplied by.
    tone = np.ones((size, size, 3), np.float32)
    tone *= (1 - .22 * pore - .5 * np.clip(age * crease, 0, .35) + .035 * _noise(rng, size, .45 / mm) + .03 * _noise(rng, size, 2.2 / mm))[..., None]
    red = .035 * _noise(rng, size, 7 / mm) + .02 * _noise(rng, size, 1.1 / mm)
    tone *= np.stack([1 - red, 1 - red, 1 + .5 * red], -1)
    spots = np.zeros((size, size), np.float32)
    for count, lo, hi, dark in ((int(5200 * freckles), .25, .9, .34), (26, .9, 1.7, .72)):
        px, py, r, a = rng.integers(0, size, count), rng.integers(0, size, count), rng.uniform(lo, hi, count) / mm, dark * rng.uniform(.5, 1, count)
        for cx, cy, rr, aa in zip(px, py, r, a):
            s = int(3 * rr) + 1
            x0, x1, y0, y1 = max(0, cx - s), min(size, cx + s + 1), max(0, cy - s), min(size, cy + s + 1)
            gx, gy = np.arange(x0, x1) - cx, np.arange(y0, y1)[:, None] - cy
            spots[y0:y1, x0:x1] = np.maximum(spots[y0:y1, x0:x1], aa * np.exp(-((gx * gx + gy * gy) / (rr * rr)) ** 2))
    tone *= 1 - spots[..., None] * np.array([1.0, .82, .6], np.float32)
    return {"relief": h, "slope": slope, "tone": np.clip(tone, .1, 1.8), "mm": mm, "skin": skin}
