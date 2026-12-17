"""Camera poses and intrinsics by structure from motion: COLMAP, through pycolmap, on the CPU.

One shared SIMPLE_RADIAL camera (a phone keeps one lens and zoom through a capture), seeded with the scale
card's focal length. SIFT features, exhaustive matching (a guided capture has a few dozen frames) and
incremental mapping over the capture frames only. The hold-out frames are then *localised* against the finished
model, absolute pose from their matches to its points, so they are placed in the scene without ever shaping it.

The result is reproducible: one capture gives the same cameras every time, at any thread count. Feature
extraction is deterministic. Matching runs in separate processes, one matcher thread each (``matching``, which
says why threads will not do), and pair verification draws its samples from a fixed seed. The mapper runs on one
thread.

Every frame is doubled before SIFT (COLMAP's default first octave), after one longer than ``LONGEST_SIDE_PX``
is reduced to that. The doubling finds the fine skin texture a pixel still holds. On the bench, frames used as
they were gave a third of the keypoints and about half the verified matches, and the twins' median error rose by
17 to 45 %. It is paid for in memory, about ``EXTRACTION_BYTES_PER_PIXEL`` for each pixel of the frame in every
extraction thread: 0.85 GiB for a bench frame, 2.15 GiB for a 12-megapixel photograph once it is reduced (3.4 GiB
read whole). Extraction therefore takes the threads that fit in half the memory (``threads.fitting``), which
costs time and leaves the result alone. A 12-megapixel photograph is reduced because nothing was gained by
reading it whole: on four bench captures at that size the twins came out as accurate from 3,200 px as from the
full 4,032 (median error within 2 %, the mean within 1.3 %), in three quarters of the time. Only the features are
read from the reduced frame; the refinement and the texture use every pixel.
"""
from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pycolmap

from . import matching
from . import threads as thread_count
from .camera import Camera, Pose

LONGEST_SIDE_PX = 3200                            # a longer frame is reduced to this before SIFT
EXTRACTION_BYTES_PER_PIXEL = 300                  # peak memory of one extraction thread, per frame pixel (measured)
PRINCIPAL_POINT_REACH = 0.03                      # of the longer side: how far from the centre it may be found


@dataclass
class Sparse:
    camera: Camera
    poses: dict[str, Pose]                        # every registered frame, hold-outs included
    holdouts: dict[str, dict]                     # hold-out name → localisation report
    xyz: np.ndarray                               # sparse points (N × 3)
    error: np.ndarray                             # their mean reprojection error (px)
    tracks: list[list[tuple[str, int]]] = field(default_factory=list)   # (frame, keypoint index) per point
    keypoints: dict[str, np.ndarray] = field(default_factory=dict)      # frame → keypoints (pixels, COLMAP)
    stats: dict = field(default_factory=dict)

    def observations(self) -> dict[str, tuple[np.ndarray, np.ndarray]]:
        """frame → (point indices, pixel positions) of the sparse points it sees."""
        out: dict[str, tuple[list, list]] = {}
        for k, track in enumerate(self.tracks):
            for name, idx in track:
                a = out.setdefault(name, ([], []))
                a[0].append(k)
                a[1].append(self.keypoints[name][idx])
        return {n: (np.asarray(i), np.asarray(p)) for n, (i, p) in out.items()}

    def transformed(self, s: float, R: np.ndarray, t: np.ndarray) -> "Sparse":
        """The same model after the world moves by X' = s R X + t (metric scale and the card's frame)."""
        return Sparse(self.camera, {n: p.transformed(s, R, t) for n, p in self.poses.items()}, self.holdouts,
                      s * self.xyz @ R.T + t, self.error, self.tracks, self.keypoints, self.stats)


def _pose(rigid) -> Pose:
    return Pose(np.asarray(rigid.rotation.matrix(), dtype=np.float64), np.asarray(rigid.translation, dtype=np.float64))


def _open(db_path: Path):
    return pycolmap.Database.open(str(db_path)) if callable(getattr(pycolmap.Database, "open", None)) else \
        pycolmap.Database(str(db_path))


def _cam_from_world(image):
    c = image.cam_from_world
    return c() if callable(c) else c


def extraction_bytes(width: int, height: int) -> float:
    """The memory one extraction thread needs at its peak for a frame of this size, in bytes."""
    reduction = min(1.0, LONGEST_SIDE_PX / max(width, height))
    return EXTRACTION_BYTES_PER_PIXEL * width * height * reduction ** 2


def reconstruct(image_dir: Path, capture: list[str], holdouts: list[str], work: Path,
                prior: Camera | None = None, threads: int | None = None, max_features: int = 8192,
                reuse: bool = False, size: tuple[int, int] | None = None) -> Sparse:
    """``size`` is the frames' width and height in pixels (the prior's, when there is one); it decides how many
    extraction threads fit in memory. ``threads`` defaults to the cores available. ``reuse`` keeps an existing
    feature database in ``work`` (same frames, same prior), for re-runs."""
    work.mkdir(parents=True, exist_ok=True)
    db_path = work / "database.db"
    names = list(capture) + list(holdouts)
    threads = threads or thread_count.available()
    if size is None and prior is not None:
        size = (prior.width, prior.height)
    if not (reuse and db_path.exists()):
        if db_path.exists():
            db_path.unlink()
        _features(db_path, image_dir, names, prior, threads, max_features, size)
    return _map(db_path, image_dir, capture, holdouts, work)


def _features(db_path: Path, image_dir: Path, names: list[str], prior: Camera | None, threads: int,
              max_features: int, size: tuple[int, int] | None):
    reader = pycolmap.ImageReaderOptions()
    reader.camera_model = "SIMPLE_RADIAL"
    if prior is not None:
        reader.camera_params = f"{prior.f},{prior.cx},{prior.cy},{prior.k1}"

    def extract(options):
        pycolmap.extract_features(db_path, image_dir, image_names=names, camera_mode=pycolmap.CameraMode.SINGLE,
                                  reader_options=reader, extraction_options=options, device=pycolmap.Device.cpu)

    # COLMAP numbers the frames in the order its extraction threads finish, and matching and mapping follow those
    # numbers. A first pass on one thread, on thumbnails, enters the frames in the order given; the real pass then
    # fills in the features of frames that already have their numbers.
    register = pycolmap.FeatureExtractionOptions()
    register.num_threads = 1
    register.max_image_size = 64
    register.sift.max_num_features = 1
    extract(register)
    db = _open(db_path)
    try:
        db.clear_keypoints()
        db.clear_descriptors()
    finally:
        db.close()
    extraction = pycolmap.FeatureExtractionOptions()
    extraction.num_threads = threads if size is None else thread_count.fitting(threads, extraction_bytes(*size))
    extraction.max_image_size = LONGEST_SIDE_PX
    extraction.sift.max_num_features = max_features
    extraction.sift.first_octave = -1             # the frame doubled: COLMAP's default, stated because twins rest on it
    extract(extraction)
    matching.match(db_path, names, threads)


def _mapping(capture: list[str]):
    """The mapper's settings; the triangulation that follows it runs on the same ones."""
    options = pycolmap.IncrementalPipelineOptions()
    options.image_names = list(capture)
    # One thread: bundle adjustment then sums in a fixed order, and the same matches give the same cameras to the
    # last bit. Threads would not buy time here (a few dozen frames map in about ten seconds either way).
    options.num_threads = 1
    options.ba_refine_principal_point = False
    options.ba_refine_focal_length = True
    options.ba_refine_extra_params = True
    options.multiple_models = False
    options.random_seed = 0
    options.extract_colors = False                # nothing reads a sparse point's colour, and colouring reads every frame
    return options


def _map(db_path: Path, image_dir: Path, capture: list[str], holdouts: list[str], work: Path) -> Sparse:
    options = _mapping(capture)
    out = work / "sparse"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir()
    models = pycolmap.incremental_mapping(db_path, image_dir, out, options)
    if not models:
        raise RuntimeError("structure from motion registered no model")
    chosen = max(models, key=lambda k: models[k].num_reg_images())
    rec, found = _principal_point_freed(models[chosen], out / str(chosen), db_path, image_dir, options)

    cam_id = next(iter(rec.cameras))
    c = rec.cameras[cam_id]
    f, cx, cy, k1 = (float(x) for x in c.params)
    camera = Camera(int(c.width), int(c.height), f, cx, cy, k1)

    poses, keypoints, by_id = {}, {}, {}
    for image_id in rec.reg_image_ids():
        im = rec.images[image_id]
        if im.name not in capture:
            raise RuntimeError("a frame outside the fitting set entered camera estimation")
        poses[im.name] = _pose(_cam_from_world(im))
        keypoints[im.name] = np.array([p.xy for p in im.points2D], dtype=np.float64)
        by_id[image_id] = im

    ids = sorted(rec.points3D)
    xyz = np.array([rec.points3D[i].xyz for i in ids], dtype=np.float64)
    err = np.array([rec.points3D[i].error for i in ids], dtype=np.float64)
    tracks = [[(by_id[e.image_id].name, int(e.point2D_idx)) for e in rec.points3D[i].track.elements] for i in ids]
    index = {pid: k for k, pid in enumerate(ids)}

    held = _localise(db_path, rec, camera, holdouts, index, xyz)
    for name, h in held.items():
        if h.get("pose") is not None:
            poses[name] = h.pop("pose")
        else:
            h.pop("pose", None)
    stats = {"registered": sum(1 for n in capture if n in poses), "capture_frames": len(capture),
             "points": len(ids), "mean_track_length": float(np.mean([len(t) for t in tracks])) if tracks else 0.0,
             "mean_reprojection_px": float(err.mean()) if len(err) else None,
             "principal_point": "estimated" if found else "image centre",
             "unregistered": sorted(n for n in capture if n not in poses)}
    return Sparse(camera, poses, held, xyz, err, tracks, keypoints, stats)


def _principal_point_freed(rec, written: Path, db_path: Path, image_dir: Path, mapping):
    """The model with its principal point estimated, and whether that point was kept.

    The mapper holds the principal point at the image centre, which keeps its first registrations stable. A
    phone's lies some pixels away, and the cameras then turn to make up for it. A turn makes up for it exactly
    only at the centre of the frame; towards the edges of a wide lens what is left warps the scene. Three steps
    take the warp out. A bundle adjustment with the principal point free finds the point. The points are then
    triangulated again from the stored matches at the adjusted cameras: the mapper built and filtered its points
    under the warp, and an adjustment cannot bring back an observation the filter has dropped. A second
    adjustment, everything free again, settles cameras and points together. On the bench's 12-megapixel capture
    whose principal point is 39 px off, the camera centres stood 7.1 mm (RMS) from the truth as mapped, 0.33 mm
    after the first adjustment and 0.036 mm after all three steps.

    Where a capture does not settle the point within ``PRINCIPAL_POINT_REACH`` of the centre, at either
    adjustment, or the triangulation leaves no points, the model is read again as the mapper wrote it and used
    unchanged. ``mapping`` is the mapper's settings (one thread, a fixed seed), which the triangulation shares."""
    options = pycolmap.BundleAdjustmentOptions()
    options.refine_focal_length = True
    options.refine_principal_point = True
    options.refine_extra_params = True
    options.print_summary = False
    options.ceres.solver_options.num_threads = 1  # sums in a fixed order, as the mapper's own adjustments do

    def settled(model) -> bool:
        c = model.cameras[next(iter(model.cameras))]
        _, cx, cy, _ = (float(x) for x in c.params)
        reach = PRINCIPAL_POINT_REACH * max(c.width, c.height)
        return abs(cx - c.width / 2) <= reach and abs(cy - c.height / 2) <= reach   # false for a NaN as well

    pycolmap.bundle_adjustment(rec, options)
    if settled(rec):
        again = written.parent / "retriangulated"
        again.mkdir()
        # COLMAP's triangulator colours its points from the frames whatever the settings say: 3 to 4 s of a
        # 12-megapixel capture that nothing reads.
        rec = pycolmap.triangulate_points(rec, db_path, image_dir, again, clear_points=True, options=mapping,
                                          refine_intrinsics=False)
        if rec.num_points3D():
            pycolmap.bundle_adjustment(rec, options)
            if settled(rec):
                return rec, True
    return pycolmap.Reconstruction(written), False


def _localise(db_path: Path, rec, camera: Camera, holdouts: list[str], index: dict, xyz: np.ndarray) -> dict:
    """Absolute pose for each hold-out frame from its verified matches to the model's registered frames."""
    if not holdouts:
        return {}
    db = _open(db_path)
    try:
        images = {im.name: im.image_id for im in db.read_all_images()}
        registered = {rec.images[i].name: (i, rec.images[i]) for i in rec.reg_image_ids()}
        pc = pycolmap.Camera(model="SIMPLE_RADIAL", width=camera.width, height=camera.height,
                             params=[camera.f, camera.cx, camera.cy, camera.k1])
        out = {}
        for name in holdouts:
            if name not in images:
                out[name] = {"pose": None, "reason": "no features"}
                continue
            hid = images[name]
            kp = np.asarray(db.read_keypoints(hid))[:, :2].astype(np.float64)
            corr: dict[int, int] = {}
            for rname, (rid, rim) in registered.items():
                if rname not in images:
                    continue
                tvg = db.read_two_view_geometry(hid, images[rname])
                m = np.asarray(tvg.inlier_matches)  # columns follow the order asked for: hold-out, then model frame
                if m.size == 0:
                    continue
                for qi, ri in m:
                    p2 = rim.points2D[int(ri)]
                    if p2.has_point3D():
                        corr.setdefault(int(qi), index[p2.point3D_id])
            if len(corr) < 12:
                out[name] = {"pose": None, "reason": f"{len(corr)} correspondences"}
                continue
            q = np.array(list(corr.keys()))
            pts2 = kp[q]
            pts3 = xyz[np.array([corr[k] for k in q])]
            est = pycolmap.AbsolutePoseEstimationOptions()
            est.ransac.max_error = 4.0
            refine = pycolmap.AbsolutePoseRefinementOptions()
            refine.refine_focal_length = False
            refine.refine_extra_params = False
            r = pycolmap.estimate_and_refine_absolute_pose(pts2, pts3, pc, est, refine)
            if r is None:
                out[name] = {"pose": None, "reason": "pose estimation failed"}
                continue
            pose = _pose(r["cam_from_world"])
            inl = np.asarray(r["inlier_mask"], dtype=bool)
            if inl.sum() < 12:
                out[name] = {"pose": None, "reason": f"{int(inl.sum())} inliers"}
                continue
            proj, _ = camera.project(pose.R, pose.t, pts3[inl])
            rms = float(np.sqrt(np.mean(np.sum((proj - pts2[inl]) ** 2, axis=1))))
            out[name] = {"pose": pose, "correspondences": int(len(q)), "inliers": int(inl.sum()), "rms_px": round(rms, 3)}
        return out
    finally:
        db.close()
