"""Model files the twin worker needs, pinned by URL and SHA-256, and where they are kept.

Nothing is downloaded implicitly: ``python -m plasticraft.twin fetch-models`` fetches and verifies them once
(on the worker image's build), and the pipeline refuses a file whose digest does not match. The directory is
``$PLASTICRAFT_TWIN_MODELS``, else ``~/.cache/plasticraft/twin``.

Every model here is Apache-2.0 and runs on the CPU, on site: faces never leave the clinic's machine.
"""
from __future__ import annotations

import hashlib
import os
import urllib.request
from pathlib import Path

MODELS = {
    "face_landmarker.task": {
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "sha256": "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
        "bytes": 3758596,
        "license": "Apache-2.0 (MediaPipe Face Landmarker: face detector, 478-point face mesh, blendshapes)",
    },
}


def directory() -> Path:
    return Path(os.environ.get("PLASTICRAFT_TWIN_MODELS") or Path.home() / ".cache" / "plasticraft" / "twin")


def _digest(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def path(name: str) -> Path:
    """The verified local path of a model, or an error that says how to fetch it."""
    spec = MODELS[name]
    p = directory() / name
    if not p.exists():
        raise FileNotFoundError(f"{name} is not installed in {directory()}: run `python -m plasticraft.twin fetch-models`")
    if _digest(p) != spec["sha256"]:
        raise ValueError(f"{p} does not match its pinned SHA-256; delete it and fetch it again")
    return p


def fetch(names=None) -> list[Path]:
    out = []
    directory().mkdir(parents=True, exist_ok=True)
    for name in names or MODELS:
        spec, p = MODELS[name], directory() / name
        if p.exists() and _digest(p) == spec["sha256"]:
            out.append(p)
            continue
        tmp = p.with_suffix(".part")
        with urllib.request.urlopen(spec["url"], timeout=60) as r, tmp.open("wb") as f:
            while block := r.read(1 << 20):
                f.write(block)
        if _digest(tmp) != spec["sha256"]:
            tmp.unlink()
            raise ValueError(f"{name}: downloaded file does not match its pinned SHA-256")
        tmp.replace(p)
        out.append(p)
    return out
