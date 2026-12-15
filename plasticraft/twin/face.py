"""Face landmarks: MediaPipe's 478-point face mesh in every frame, triangulated into the metric scene.

MediaPipe regresses all 468 mesh landmarks (plus 10 for the irises) in every frame it finds a face, including
points it cannot see, which it guesses. So the 3D landmarks are triangulated in two passes:

1. the pose landmarks (MediaPipe's most rigid points) from every frame, robustly, then a similarity that places
   the canonical face on them;
2. every landmark again, now only from the frames that see it: facing the camera within 70° and not hidden
   behind the face itself (a z-buffer of the placed template), with outlying observations rejected.

The result seeds the fit; the surface's precision comes later, from the photometric refinement.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import models, raster, topo
from .camera import Camera, Pose, triangulate_robust, umeyama

N_MESH = 468


@dataclass
class Landmarks2D:
    points: dict[str, np.ndarray]       # frame → 478 × 2 pixels (COLMAP convention)


@dataclass
class Landmarks3D:
    xyz: np.ndarray                     # 468 × 3 (NaN where not triangulated)
    views: np.ndarray                   # inlier views per landmark
    rms_px: np.ndarray                  # reprojection RMS per landmark
    similarity: tuple                   # (s, R, t): canonical millimetres → scene

    def to_dict(self) -> dict:
        ok = np.isfinite(self.xyz[:, 0])
        return {"triangulated": int(ok.sum()), "median_views": float(np.median(self.views[ok])) if ok.any() else 0,
                "median_rms_px": float(np.median(self.rms_px[ok])) if ok.any() else None}


def detect(images_rgb: dict[str, np.ndarray]) -> Landmarks2D:
    """MediaPipe Face Landmarker (Tasks API, CPU) on every frame; frames without a face are left out."""
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    options = vision.FaceLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(models.path("face_landmarker.task"))),
        running_mode=vision.RunningMode.IMAGE, num_faces=2,
        min_face_detection_confidence=0.3, min_face_presence_confidence=0.3)
    out = {}
    with vision.FaceLandmarker.create_from_options(options) as lm:
        for name, rgb in images_rgb.items():
            r = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
            if len(r.face_landmarks) > 1:
                raise ValueError(f"{name}: multiple faces detected. Retake with only the subject visible.")
            if not r.face_landmarks:
                continue
            h, w = rgb.shape[:2]
            out[name] = np.array([[q.x * w, q.y * h] for q in r.face_landmarks[0]], dtype=np.float64)
    return Landmarks2D(out)


def triangulate(cam: Camera, poses: dict[str, Pose], lm: Landmarks2D, threshold_px: float = 8.0,
                max_angle: float = 70.0) -> Landmarks3D:
    names = [n for n in lm.points if n in poses]
    if len(names) < 3:
        raise ValueError("a face was found in fewer than three registered frames")
    tpl = topo.template()

    def tri(ids, frames_for):
        xyz = np.full((N_MESH, 3), np.nan)
        views = np.zeros(N_MESH, int)
        rms = np.full(N_MESH, np.nan)
        for i in ids:
            fs = frames_for(i)
            if len(fs) < 2:
                continue
            X, inl, e = triangulate_robust(cam, [poses[n] for n in fs], np.array([lm.points[n][i] for n in fs]),
                                           threshold_px=threshold_px, min_views=2)
            if X is not None:
                xyz[i], views[i], rms[i] = X, int(inl.sum()), e
        return xyz, views, rms

    # pass 1: the rigid points from every frame, then the canonical face placed on them
    rigid, weights = topo.pose_landmarks()
    xyz, views, _ = tri(rigid, lambda i: names)
    ok = np.isfinite(xyz[rigid, 0])
    if ok.sum() < 8:
        raise ValueError("too few rigid face landmarks triangulated")
    s, R, t = umeyama(tpl.positions[rigid[ok]], xyz[rigid[ok]], weights=weights[ok])

    # pass 2: every landmark, from the frames that see it on the placed template
    V = s * tpl.positions @ R.T + t
    N = topo.vertex_normals(V, tpl.triangles)
    seen = {}
    for n in names:
        seen[n] = raster.visible(cam, poses[n], V, tpl.triangles, tolerance=0.02 * s * 150.0, scale=0.25,
                                 normals=N, max_angle=max_angle)
    xyz, views, rms = tri(range(N_MESH), lambda i: [n for n in names if seen[n][i]])
    return Landmarks3D(xyz, views, rms, (s, R, t))
