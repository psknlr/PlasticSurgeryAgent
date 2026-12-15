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
from collections.abc import Iterable

import cv2
import numpy as np

from .manifest import LIMITS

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


def _check_view_independence(frames: dict[str, np.ndarray]) -> None:
    """Flag likely re-encodes that have distinct file hashes but almost identical pixels.

    Compare unaligned, area-averaged luminance. The 1-level RMS tolerance is a conservative
    engineering heuristic for JPEG re-encoding. It cannot establish independence of views.
    """
    size = 128
    seen = {}
    for name, gray in frames.items():
        thumb = cv2.resize(gray, (size, size), interpolation=cv2.INTER_AREA)
        for other, previous in seen.items():
            # L2 over a square thumbnail, divided by sqrt(pixel count), gives RMS in 8-bit levels.
            if cv2.norm(thumb, previous, cv2.NORM_L2) / size <= 1.0:
                raise ValueError(f"{name} and {other} look like duplicate photographs. "
                                 "Retake from a distinct viewpoint, including for hold-outs.")
        seen[name] = thumb


def assess(frames: dict[str, np.ndarray], *, capture_names: Iterable[str] | None = None) -> dict[str, FrameQC]:
    """Assess quality. With a split, hold-outs never set the sharpness reference used in fitting."""
    train = list(frames if capture_names is None else capture_names)
    if not train or set(train) - set(frames):
        raise ValueError("capture photographs missing from frame quality checks")
    if capture_names is not None:
        _check_view_independence(frames)
    raw = {name: measure(g) for name, g in frames.items()}
    median = float(np.median([raw[n][0] for n in train])) or 1.0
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


def require_usable(qc: dict[str, FrameQC], capture_names: Iterable[str]) -> None:
    """Apply the protocol minimum to usable capture frames before SfM and again after registration."""
    count = sum(qc[n].photometric for n in set(capture_names))
    minimum = LIMITS["min_capture_frames"]
    if count < minimum:
        raise ValueError(f"only {count} usable capture photographs, need at least {minimum}. "
                         "Retake with sharp focus, even lighting and overlapping views of all three rings.")


def report(qc: dict[str, FrameQC]) -> dict:
    return {"frames": [asdict(q) for q in qc.values()],
            "rejected_for_photometry": sorted(n for n, q in qc.items() if not q.photometric)}
