"""Build a static, same-origin PlastiCraft capture distribution. No patient inputs."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "plasticraft/api/static"
SOURCE = ROOT / "web/facefit"
RELEASE = "https://raw.githubusercontent.com/psknlr/PlasticSurgeryAgent/gh-pages/static/facefit/"
CODE = (
    "archive.js", "backend.js", "camera.js", "fit.js", "fit_geometry.js", "fit_texture.js", "index.html",
    "main.js", "pixels.js", "policy.js", "pose.js", "viewer.js", "sample.html", "sample.js",
    "style.css", "credits.txt", "voice.js", "voice_clips.js",
)
ASSETS = {
    "face_landmarker.task", "guide.pdf", "sample.glb", "sample-views.json", "vision_bundle.mjs",
    *(f"wasm/vision_wasm{suffix}_internal.{ext}" for suffix in ("", "_nosimd") for ext in ("wasm", "js")),
}


def copy(src: Path, dst: Path) -> None:
    if src.is_symlink() or not src.is_file():
        raise ValueError(f"Expected regular source file {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)


def stage(root: Path, assets: Path | None) -> None:
    dest = root / "static/facefit"
    for name in CODE:
        copy(SOURCE / name, dest / name)
    for name in ("vendor/three/LICENSE", "vendor/three/three.min.js", "js/twin_evidence.js"):
        copy(STATIC / name, root / "static" / name)
    for name in ("canonical_face.json", "Apache-2.0.txt"):
        copy(ROOT / "plasticraft/twin/data" / name, dest / name)
    locked = json.loads((SOURCE / "assets.lock.json").read_text(encoding="utf-8"))
    if set(locked) != ASSETS:
        raise ValueError("Asset manifest does not match the public allowlist")
    for name, expected in locked.items():
        if assets is None:
            with urllib.request.urlopen(RELEASE + name, timeout=90) as response:
                data = response.read(16 * 1024 * 1024 + 1)
        else:
            data = (assets / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Unexpected SHA-256 for {name}")
        path = dest / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    # Both entries must work below /PlasticSurgeryAgent/ as well as a custom
    # domain's /. Keep the nested entry used by the sample's return link.
    copy(dest / "index.html", root / "index.html")
    nested = dest / "index.html"
    html = nested.read_text(encoding="utf-8")
    nested.write_text(html.replace("./static/facefit/", "./"), encoding="utf-8")
    (root / ".nojekyll").touch()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="a new static site directory")
    parser.add_argument("--assets", type=Path, help="offline cache of the public static/facefit assets")
    args = parser.parse_args()
    out = args.out.absolute()
    if out.exists() or out.is_symlink():
        parser.error("Use a new output directory")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        built = Path(tmp) / "dist"
        stage(built, args.assets)
        built.rename(out)
    print(f"Ready: {out}")


if __name__ == "__main__":
    main()
