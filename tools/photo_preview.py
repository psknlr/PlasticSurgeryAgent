"""Offline unscaled face preview. No clinical measurements. See design/photo_preview.md."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import tempfile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", "64000000")


def read_views(files):
    """Only decoded, orientation-corrected pixels enter fitting. Work with anonymous view keys."""
    import cv2
    import numpy as np
    from plasticraft.twin import qc

    if not 3 <= len(files) <= 12:
        raise ValueError("provide 3–12 separate images of one face, including both oblique views")
    images = {}
    shape = None
    for i, file in enumerate(files, 1):
        if not file.is_file() or file.stat().st_size > 32 * 2**20:
            raise ValueError(f"view {i}: expected a regular file up to 32 MiB")
        data = file.read_bytes()
        if not data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")):
            raise ValueError(f"view {i}: use JPEG or PNG")
        image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if image is None or min(image.shape[:2]) < 640:
            raise ValueError(f"view {i}: undecodable or smaller than 640 pixels on the short side")
        if shape is not None and shape != image.shape:
            raise ValueError("use one camera and one resolution, orientation and zoom")
        shape = image.shape
        ratio = min(1, 1600 / max(shape[:2]))
        if ratio < 1:
            image = cv2.resize(image, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA)
        images[f"view{i}"] = image
    q = qc.assess({k: cv2.cvtColor(v, cv2.COLOR_BGR2GRAY) for k, v in images.items()}, capture_names=images)
    bad = [f"{k} ({', '.join(v.flags)})" for k, v in q.items() if not v.photometric]
    if bad:
        raise ValueError("retake or omit low-quality views: " + ", ".join(bad))
    return images, {k: float(np.clip(v.relative_sharpness, 0.5, 1.5)) for k, v in q.items()}


def estimate_poses(camera, landmarks):
    """PnP against the rigid template landmarks. The focal prior and template provide no real-world size."""
    import cv2
    import numpy as np
    from plasticraft.twin import topo
    from plasticraft.twin.camera import Pose

    template = topo.template().positions
    rigid, _ = topo.pose_landmarks()
    xyz = template[rigid]
    poses, yaws = {}, []
    for name, points in landmarks.points.items():
        uv = np.asarray(points[rigid], dtype=np.float64)
        if not np.isfinite(uv).all() or np.ptp(uv[:, 1]) < 0.12 * camera.height:
            raise ValueError(f"{name}: center the face and move closer")
        ok, r, t, idx = cv2.solvePnPRansac(
            xyz, uv, camera.K, None, reprojectionError=0.023 * max(camera.width, camera.height),
            iterationsCount=200, flags=cv2.SOLVEPNP_EPNP)
        if not ok or idx is None or len(idx) < 15:
            raise ValueError(f"{name}: unstable pose, use a less extreme angle")
        ids = idx.ravel()
        r, t = cv2.solvePnPRefineLM(xyz[ids], uv[ids], camera.K, None, r, t)
        pose = Pose(cv2.Rodrigues(r)[0], t.ravel())
        if not np.isfinite(pose.centre).all() or pose.centre[2] <= 0 or np.min(template @ pose.axis + pose.t[2]) <= 0:
            raise ValueError(f"{name}: invalid camera pose")
        poses[name] = pose
        yaws.append(np.degrees(np.arctan2(pose.centre[0], pose.centre[2])))
    if not yaws or min(yaws) > -15 or max(yaws) < 15 or min(map(abs, yaws)) > 12:
        raise ValueError("include a frontal view and distinct left and right oblique views")
    return poses


def fit_views(images):
    import cv2
    import numpy as np
    from plasticraft.twin import face, fit
    from plasticraft.twin.camera import Camera

    h, w = next(iter(images.values())).shape[:2]
    camera = Camera(w, h, 1.25 * max(w, h), w / 2, h / 2)
    landmarks = face.detect({k: cv2.cvtColor(v, cv2.COLOR_BGR2RGB) for k, v in images.items()})
    if set(landmarks.points) != set(images):
        raise ValueError("each photograph must show one detectable, unobstructed face")
    poses = estimate_poses(camera, landmarks)
    points = face.triangulate(camera, poses, landmarks, threshold_px=max(w, h) * 0.009)
    if np.count_nonzero(points.views >= 3) < 60:
        raise ValueError("insufficient common features in three or more views")
    # No sparse reconstruction, physical target, tissue model or scale fitting.
    fitted = fit.fit(points, np.empty((0, 3)), np.empty(0), np.empty(0, int), level=2, out_level=3)
    return camera, poses, fitted


def write_preview(path, fitted, texture):
    import numpy as np
    from plasticraft.twin import bake, export, topo

    mesh = fitted.mesh
    v = export.to_twin_frame(mesh.positions, fitted.similarity)
    span = np.ptp(v, axis=0).max()
    if not np.isfinite(v).all() or span <= 0 or not np.isfinite(texture.albedo).all():
        raise ValueError("unusable geometry or appearance")
    v = (v - (v.max(0) + v.min(0)) / 2) / span
    g = export._Glb()
    uv = np.clip((mesh.uvs * texture.size).astype(int), 0, texture.size - 1)
    seen = texture.mask & (texture.coverage > 0)
    observed = seen[uv[:, 1], uv[:, 0]]
    attrs = {"POSITION": g.accessor(v, "VEC3", 5126, minmax=True),
             "NORMAL": g.accessor(topo.vertex_normals(v, mesh.triangles), "VEC3", 5126),
             "TEXCOORD_0": g.accessor(mesh.uvs, "VEC2", 5126),
             "_OBSERVED": g.accessor(observed, "SCALAR", 5126)}
    ix = g.accessor(mesh.triangles.ravel(), "SCALAR", 5125, target=34963)
    color = g.texture(export._jpeg(bake.linear_to_srgb(texture.albedo)), "image/jpeg")
    orm = np.stack([texture.occlusion, texture.roughness, np.zeros_like(texture.roughness)], axis=-1)
    props = g.texture(export._png((np.clip(orm, 0, 1) * 255 + 0.5).astype(np.uint8)), "image/png")
    title = "Unscaled face preview - no measurement"
    data = {"scene": 0, "scenes": [{"nodes": [0], "name": title}], "nodes": [{"mesh": 0, "name": title}],
            "meshes": [{"primitives": [{"attributes": attrs, "indices": ix, "material": 0}]}],
            "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": color},
                           "metallicRoughnessTexture": {"index": props}, "metallicFactor": 0.0},
                           "occlusionTexture": {"index": props}}],
            "extras": {"units": "normalized", "metric": False, "geometry": "inferred template fit",
                       "appearance": "_OBSERVED marks sampled colour only. Other texels are filled.",
                       "purpose": "Research visualization only. No measurement, diagnosis or procedural prediction."}}
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as d:
        tmp = Path(d) / "preview.glb"
        g.write(tmp, data)
        tmp.chmod(0o600)
        os.link(tmp, path)  # local, atomic, exclusive creation


def generate(files, out, *, authorized=False, size=1024):
    if not authorized:
        raise ValueError("explicit permission required: --authorized")
    if out.suffix.lower() != ".glb" or out.exists():
        raise ValueError("choose a new .glb output file")
    from plasticraft.twin import bake
    images, weights = read_views(files)
    camera, poses, fitted = fit_views(images)
    texture = bake.bake(fitted.mesh, camera, poses, images, weights, size=size)
    write_preview(out, fitted, texture)
    return {"views": len(poses), "vertices": fitted.mesh.n, "texture": size}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("photos", type=Path, nargs="+")
    ap.add_argument("--authorized", action="store_true", help="I have permission to process these images and retain the face preview")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--size", choices=(768, 1024), type=int, default=1024)
    args = ap.parse_args(argv)
    try:
        result = generate(args.photos, args.out, authorized=args.authorized, size=args.size)
    except (ValueError, OSError, ImportError) as exc:
        ap.error(str(exc))
    print("Unscaled visual preview only. Keep the identifiable GLB private.", result)


if __name__ == "__main__":
    main()
