"""Build a static, same-origin PlastiCraft capture distribution. No patient inputs.

Every downloaded file is checked against ``web/facefit/assets.lock.json``. Each comes from where it is made:

* the MediaPipe web runtime from Google's npm package, whose tarball must match the integrity value npm
  publishes for that version; the files are read from the verified tarball in memory, never unpacked to disk;
* the face landmark model from the URL the twin worker pins (``plasticraft/twin/models.py``);
* the sample head and its views, which were made for this project, from this repository's
  published ``gh-pages`` copy.

``--workspace`` adds the signed-in workspace's own files (``plasticraft/api/static``) under ``static/``, for the one
Cloudflare Worker that serves both at plasti.impf.ai (``deploy/cloudflare``): the capture page keeps ``/`` and
``static/facefit/``, the workspace's files sit beside them, and the files both use must be the same bytes.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "plasticraft/api/static"
SOURCE = ROOT / "web/facefit"
RELEASE = "https://raw.githubusercontent.com/psknlr/PlasticSurgeryAgent/gh-pages/static/facefit/"
MEDIAPIPE = {  # @mediapipe/tasks-vision 0.10.32, Apache-2.0: the bytes Google publishes, unchanged
    "url": "https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.32.tgz",
    "integrity": "sha512-3tiAZnmKloYnRXYoO3dKltTUGnqeCwzC4lV03uY0vCsE+aveJTyEVQyZHOlQGQNsjK+gRHzkf9q08C99Qm2K0Q==",
    "files": ("vision_bundle.mjs", *(f"wasm/vision_wasm{suffix}_internal.{ext}"
                                    for suffix in ("", "_nosimd") for ext in ("wasm", "js"))),
}
MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/"
             "face_landmarker.task")  # the twin worker's pin, plasticraft/twin/models.py
HAIR_URL = ("https://storage.googleapis.com/mediapipe-models/image_segmenter/hair_segmenter/float32/1/"
            "hair_segmenter.tflite")
LIMIT = 32 * 1024 * 1024
HOST = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+")
CODE = (
    "archive.js", "backend.js", "camera.js", "fit.js", "fit_geometry.js", "fit_texture.js", "index.html",
    "main.js", "pixels.js", "policy.js", "pose.js", "viewer.js", "sample.html", "sample.js",
    "style.css", "credits.txt", "card.pdf", "voice.js", "voice_clips.js",
    "shape.js", "shape_prior.json", "generator.html", "generator.js",
    "surface.js", "photometric.js", "crop.js", "reconstruct.js", "reconstruct_worker.js",
    "sweep.js", "video.js", "sweep_panel.js", "hair.js", "hair_paint.js", "hairline.js", "hair_mask.js", "head.js", "sides.js", "side_skin.js", "eyes.js",
    "styles.js", "wig.js", "kernel.js", "kernel.wasm", "prior.js", "face_prior.bin", "handover.js", "guide.js", "relief.js", "strands.js", "compact.js", "sheen.js", "gaze.js",
)
ASSETS = {
    "face_landmarker.task", "hair_segmenter.tflite", "sample.glb", "sample-views.json", "vision_bundle.mjs",
    *(f"wasm/vision_wasm{suffix}_internal.{ext}" for suffix in ("", "_nosimd") for ext in ("wasm", "js")),
}


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=90) as response:
        data = response.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError(f"{url} is larger than expected")
    return data


def mediapipe_runtime(blob: bytes) -> dict[str, bytes]:
    """The runtime files from the npm tarball, once the tarball matches npm's published integrity."""
    algorithm, _, expected = MEDIAPIPE["integrity"].partition("-")
    if base64.b64encode(hashlib.new(algorithm, blob).digest()).decode() != expected:
        raise ValueError("The MediaPipe package does not match the integrity npm publishes for it")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        for name in MEDIAPIPE["files"]:
            member = tar.getmember("package/" + name)
            handle = tar.extractfile(member) if member.isfile() else None
            if handle is None:
                raise ValueError(f"package/{name} is not a regular file")
            files[name] = handle.read()
    return files


def copy(src: Path, dst: Path) -> None:
    if src.is_symlink() or not src.is_file():
        raise ValueError(f"Expected regular source file {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)


def stage(root: Path, assets: Path | None, cname: str | None = None, workspace: bool = False) -> None:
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
    upstream: dict[str, bytes] = {}
    if assets is None:
        upstream = mediapipe_runtime(fetch(MEDIAPIPE["url"]))
        upstream["face_landmarker.task"] = fetch(MODEL_URL)
        upstream["hair_segmenter.tflite"] = fetch(HAIR_URL)
    for name, expected in locked.items():
        if assets is not None:
            data = (assets / name).read_bytes()
        else:
            data = upstream[name] if name in upstream else fetch(RELEASE + name)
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
    if workspace:
        add_workspace(root)
        return
    (root / ".nojekyll").touch()
    if cname:  # GitHub Pages keeps a custom domain only while the published tree carries this file
        (root / "CNAME").write_text(cname + "\n", encoding="ascii")


def add_workspace(root: Path) -> None:
    """The workspace's files under ``root/static``, beside the capture page's. A file the capture page already
    has there (three.js, the twin evidence script) must be byte for byte the workspace's own."""
    for src in sorted(STATIC.rglob("*")):
        if "__pycache__" in src.parts or src.is_dir():
            continue
        dst = root / "static" / src.relative_to(STATIC)
        if dst.exists() or dst.is_symlink():
            if dst.is_symlink() or not dst.is_file() or dst.read_bytes() != src.read_bytes():
                raise ValueError(f"static/{src.relative_to(STATIC).as_posix()} differs between the capture page "
                                 "and the workspace")
            continue
        copy(src, dst)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="a new static site directory")
    parser.add_argument("--assets", type=Path, help="offline cache of the public static/facefit assets")
    parser.add_argument("--cname", help="custom domain to keep when this tree is published to GitHub Pages")
    parser.add_argument("--workspace", action="store_true",
                        help="add the signed-in workspace's files, for the Cloudflare Worker (deploy/cloudflare)")
    args = parser.parse_args()
    out = args.out.absolute()
    if out.exists() or out.is_symlink():
        parser.error("Use a new output directory")
    if args.cname is not None and not HOST.fullmatch(args.cname):
        parser.error("--cname takes a host name such as example.org")
    if args.cname is not None and args.workspace:
        parser.error("--cname is for GitHub Pages; the Worker's hostname is deploy/cloudflare's SITE_URL")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        built = Path(tmp) / "dist"
        stage(built, args.assets, args.cname, workspace=args.workspace)
        built.rename(out)
    print(f"Ready: {out}")


if __name__ == "__main__":
    main()
