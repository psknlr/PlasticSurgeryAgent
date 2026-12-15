"""Frame quality, measured again on the server: sharpness, exposure and clipping.

The capture app checks the same things live, so most bad frames are retaken before upload. The server repeats
the checks because the photometric stages (refinement and texture) trust every pixel they use: a soft or
clipped frame still helps camera poses, but it is kept out of the surface and the skin.

Sharpness is measured as a ratio across scales: the Laplacian's variance at half resolution over its variance
at quarter resolution. Blur removes fine detail before coarse detail, so the ratio falls with blur while the
amount of texture in the frame (a cluttered wall against a bald profile) largely cancels out. A frame is soft
when its ratio is well below the capture's own median, since what counts as sharp depends on the phone.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict

import cv2
import numpy as np

SOFT = 0.6         # below this fraction of the capture's median sharpness ratio a frame is soft
DARK, BRIGHT = 45.0, 215.0
CLIPPED = 0.02     # fraction of pixels at full scale


@dataclass
class FrameQC:
    name: str
    sharpness: float
    relative_sharpness: float
    mean: float
    clipped_high: float
    clipped_low: float
    flags: list[str]

    @property
    def photometric(self) -> bool:
        """Usable for refinement and texture."""
        return not self.flags


def measure(gray: np.ndarray) -> tuple[float, float, float, float]:
    """Sharpness ratio, mean level and the fractions clipped high and low."""
    half = cv2.resize(gray.astype(np.float32), None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    quarter = cv2.resize(half, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    fine = cv2.Laplacian(half, cv2.CV_32F, ksize=3).var()
    coarse = cv2.Laplacian(quarter, cv2.CV_32F, ksize=3).var()
    return (float(fine / max(coarse, 1e-6)), float(gray.mean()), float((gray >= 254).mean()), float((gray <= 1).mean()))


def assess(frames: dict[str, np.ndarray]) -> dict[str, FrameQC]:
    """QC for a capture: ``frames`` maps file names to grayscale images."""
    raw = {name: measure(g) for name, g in frames.items()}
    median = float(np.median([m[0] for m in raw.values()])) or 1.0
    out = {}
    for name, (sharp, mean, hi, lo) in raw.items():
        rel = sharp / median
        flags = []
        if rel < SOFT:
            flags.append("soft")
        if mean < DARK:
            flags.append("dark")
        if mean > BRIGHT:
            flags.append("bright")
        if hi > CLIPPED:
            flags.append("clipped")
        out[name] = FrameQC(name, round(sharp, 4), round(rel, 3), round(mean, 1), round(hi, 4), round(lo, 4), flags)
    return out


def report(qc: dict[str, FrameQC]) -> dict:
    return {"frames": [asdict(q) for q in qc.values()],
            "rejected_for_photometry": sorted(n for n, q in qc.items() if not q.photometric)}
