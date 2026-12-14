"""Synthetic facial-motion clips (R4).

A clip is a sequence of frontal-face parameter sets at 30 frames per second with known
ground truth: head drift and rotation (which a measurement must remove), a blink, dropped
frames, landmark jitter, and a standardized movement with separate left and right peaks.
Peaks are expressed as excursion divided by the intercanthal distance, so the smile clip
with peaks 0.12 (right) and 0.08 (left) has asymmetry |L-R|/(|L|+|R|) = 0.20.
"""

from __future__ import annotations

import math
import random
from typing import Any, Optional

from .faces import FRONTAL_DEFAULTS, frontal_landmarks

FPS = 30
# ch displacement per unit smile parameter: (0.55, 0.83) -> |v| = 0.9957
_SMILE_GAIN = math.hypot(0.55, 0.83)


def _smoothstep(a: float, b: float, t: float) -> float:
    if t <= a:
        return 0.0
    if t >= b:
        return 1.0
    x = (t - a) / (b - a)
    return x * x * (3 - 2 * x)


def envelope(t: float, onset: float = 0.8, peak: float = 1.6, hold_end: float = 2.6, rest: float = 3.5) -> float:
    """0 at baseline, rising to 1 at peak, holding, then returning to 0."""
    return _smoothstep(onset, peak, t) * (1.0 - _smoothstep(hold_end, rest, t))


def generate_clip(*, task: str = "smile", seed: int = 6, duration_s: float = 4.5, peak_R: float = 0.12,
                  peak_L: float = 0.08, dropped: tuple[int, ...] = (61, 62), blink_at_s: Optional[float] = 2.7,
                  jitter_px: float = 0.35, head_motion: float = 1.0) -> dict[str, Any]:
    rng = random.Random(seed)
    ic = FRONTAL_DEFAULTS["intercanthal"]
    n_frames = int(round(duration_s * FPS))
    frames = []
    for i in range(n_frames):
        t = i / FPS
        env = envelope(t)
        params: dict[str, float] = {
            "head_dx": head_motion * (5.0 * math.sin(2 * math.pi * t / 4.5) + 1.2 * t),
            "head_dy": head_motion * (1.8 * t - 2.0 * math.sin(2 * math.pi * t / 3.0)),
            "head_rot": head_motion * 2.4 * math.sin(2 * math.pi * t / 5.0 + 0.4),
        }
        if task == "smile":
            params["smile_R"] = peak_R * ic * env / _SMILE_GAIN
            params["smile_L"] = peak_L * ic * env / _SMILE_GAIN
        elif task == "brow":
            params["brow_R"] = peak_R * ic * env
            params["brow_L"] = peak_L * ic * env
        elif task == "eye_closure":
            params["aperture_R"] = max(0.05, 1.0 - peak_R * env)
            params["aperture_L"] = max(0.05, 1.0 - peak_L * env)
        if task != "eye_closure" and blink_at_s is not None and abs(t - blink_at_s) < 0.12:
            closure = 1.0 - abs(t - blink_at_s) / 0.12
            params["aperture_R"] = params["aperture_L"] = max(0.05, 1.0 - closure)
        if i in dropped:
            frames.append({"i": i, "t": round(t, 4), "dropped": True, "params": params, "landmarks": None})
            continue
        lm = frontal_landmarks(params)
        noisy = {k: (round(x + rng.gauss(0, jitter_px), 2), round(y + rng.gauss(0, jitter_px), 2)) for k, (x, y) in lm.items()}
        frames.append({"i": i, "t": round(t, 4), "dropped": False, "params": {k: round(v, 3) for k, v in params.items()},
                       "landmarks": noisy})
    return {
        "task": task, "fps": FPS, "n_frames": n_frames, "duration_s": duration_s, "frames": frames,
        "truth": {"peak_R": peak_R, "peak_L": peak_L, "dropped": list(dropped), "blink_at_s": blink_at_s,
                  "phases_s": {"baseline": [0.0, 0.8], "onset": [0.8, 1.6], "peak": [1.6, 2.6], "return": [2.6, 3.5]}},
    }


def frame_params(clip: dict, index: int) -> dict[str, float]:
    frames = clip["frames"]
    index = max(0, min(len(frames) - 1, index))
    return dict(frames[index]["params"])
