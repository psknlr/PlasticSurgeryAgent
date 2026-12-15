"""A phone camera's image pipeline, applied to clean renders so the bench photographs look like a phone's.

In order, as light meets a phone: lens distortion (radial, COLMAP's SIMPLE_RADIAL model), optical softness and
the odd shaken frame, exposure and white-balance drift between frames, sensor noise (shot and read noise, in linear
light), the ISP's sharpening, and JPEG. Every parameter is drawn from a seeded generator and returned, so the
ground truth records exactly what each frame went through.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict

import cv2
import numpy as np


@dataclass(frozen=True)
class Phone:
    """The degradations one capture scenario draws from."""
    k1: float = -0.035                # radial distortion in normalised coordinates
    blur_sigma: tuple[float, float] = (0.30, 0.85)
    shaken_frames: int = 3            # frames with motion blur, as a hurried shot gives
    shake_px: float = 7.0
    ev_sigma: float = 0.12            # exposure drift between frames (stops)
    wb_sigma: float = 0.025           # white-balance drift per channel (fraction)
    shot_noise: float = 0.012         # standard deviation at full signal, linear light
    read_noise: float = 0.0035
    sharpen: float = 0.35             # unsharp-mask amount
    jpeg_quality: int = 90


TRIPOD = Phone(blur_sigma=(0.25, 0.45), shaken_frames=0, ev_sigma=0.03, wb_sigma=0.005, shot_noise=0.006,
               read_noise=0.002, jpeg_quality=95)
HANDHELD = Phone()
SCENARIOS = {"tripod": TRIPOD, "handheld": HANDHELD}


def srgb_to_linear(u: np.ndarray) -> np.ndarray:
    return np.where(u <= 0.04045, u / 12.92, ((u + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(u: np.ndarray) -> np.ndarray:
    u = np.clip(u, 0.0, 1.0)
    return np.where(u <= 0.0031308, 12.92 * u, 1.055 * u ** (1 / 2.4) - 0.055)


def distort_maps(width: int, height: int, f: float, cx: float, cy: float, k1: float):
    """Remap tables that turn an ideal pinhole image into one seen through the lens (x_d = x_u (1 + k1 r_u²)).
    Pixel coordinates follow COLMAP (centres at +0.5); OpenCV's remap samples at integer centres, hence the -0.5."""
    u, v = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)
    xd, yd = (u - cx) / f, (v - cy) / f
    xu, yu = xd.copy(), yd.copy()
    for _ in range(6):  # invert the distortion by fixed-point iteration
        s = 1 + k1 * (xu * xu + yu * yu)
        xu, yu = xd / s, yd / s
    return (f * xu + cx - 0.5).astype(np.float32), (f * yu + cy - 0.5).astype(np.float32)


def motion_kernel(length: float, angle: float) -> np.ndarray:
    n = int(np.ceil(length)) | 1
    k = np.zeros((n, n), np.float32)
    c = n // 2
    for t in np.linspace(-length / 2, length / 2, 4 * n):
        x, y = c + t * np.cos(angle), c + t * np.sin(angle)
        k[int(round(y)), int(round(x))] += 1
    return k / k.sum()


def develop(render_bgr: np.ndarray, phone: Phone, rng: np.random.Generator, maps, shaken: bool) -> tuple[bytes, dict]:
    """One frame through the phone: returns the JPEG bytes and what was done to it."""
    img = srgb_to_linear(render_bgr.astype(np.float32) / 255.0)
    img = cv2.remap(img, maps[0], maps[1], cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)
    sigma = float(rng.uniform(*phone.blur_sigma))
    img = cv2.GaussianBlur(img, (0, 0), sigma)
    shake = None
    if shaken:
        shake = {"length_px": float(phone.shake_px * rng.uniform(0.8, 1.3)), "angle": float(rng.uniform(0, np.pi))}
        img = cv2.filter2D(img, -1, motion_kernel(shake["length_px"], shake["angle"]), borderType=cv2.BORDER_REFLECT)
    ev = float(rng.normal(0, phone.ev_sigma))
    wb = (1 + rng.normal(0, phone.wb_sigma, 3)).astype(np.float32)
    img = img * (2.0 ** ev) * wb[None, None, :]
    noise = rng.normal(0, 1, img.shape).astype(np.float32)
    img = img + noise * np.sqrt(phone.shot_noise ** 2 * np.clip(img, 0, None) + phone.read_noise ** 2)
    out = linear_to_srgb(img)
    if phone.sharpen > 0:
        soft = cv2.GaussianBlur(out, (0, 0), 1.2)
        out = out + phone.sharpen * (out - soft)
    out8 = np.clip(np.round(out * 255.0), 0, 255).astype(np.uint8)
    ok, jpg = cv2.imencode(".jpg", out8, [cv2.IMWRITE_JPEG_QUALITY, phone.jpeg_quality])
    if not ok:
        raise RuntimeError("JPEG encoding failed")
    return jpg.tobytes(), {"blur_sigma_px": round(sigma, 3), "shake": shake, "ev": round(ev, 4),
                           "wb": [round(float(x), 4) for x in wb], "jpeg_quality": phone.jpeg_quality}


def describe(phone: Phone) -> dict:
    d = asdict(phone)
    d["blur_sigma"] = list(d["blur_sigma"])
    return d
