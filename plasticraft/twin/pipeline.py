"""The photo-to-twin pipeline: a capture directory in, a twin directory out.

    capture/manifest.json + frames  →  qc → kit → sfm → scale → landmarks → fit → refine → surface → bake → qa → export

Each stage's result is cached in the work directory (``work/stages/<stage>.pkl``), so a re-run resumes where the
last one stopped and a change to a late stage does not repeat structure from motion. Everything runs on the CPU,
on site.
"""
from __future__ import annotations

import hashlib
import json
import os
import pickle
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from . import kit, manifest as manifest_rules

SCHEMA = manifest_rules.SCHEMA


@dataclass
class Capture:
    root: Path
    manifest: dict
    capture: list[str]
    holdouts: list[str]
    holdout_views: dict[str, str]
    card: kit.ScaleCard
    bar: kit.CheckBar

    @property
    def frames(self) -> list[str]:
        return self.capture + self.holdouts


def load_capture(root: Path) -> Capture:
    """Read and check a capture: the manifest's rules (schema, consent, names, roles, kit), then every frame's
    digest."""
    m = json.loads((root / "manifest.json").read_text())
    errs = manifest_rules.validate(m)
    if errs:
        raise ValueError("the capture manifest is not acceptable: " + "; ".join(errs[:6]))
    for fr in m["frames"]:
        path = root / fr["file"]
        if path.is_symlink() or path.stat().st_size > manifest_rules.LIMITS["max_frame_bytes"]:
            raise ValueError(f"{fr['file']}: expected a local JPEG within the frame limit")
        manifest_rules.check_frame(path.read_bytes(), fr, m["device"])
    sc, cb = m["kit"]["scale_card"], m["kit"]["check_bar"]
    card = kit.ScaleCard(tuple(sc["squares"]), sc["square_mm"], sc["marker_mm"], sc["margin_mm"], sc["dictionary"])
    bar = kit.CheckBar(tuple(cb["ids"]), cb["marker_mm"], cb["centre_distance_mm"], tuple(cb["card_mm"]), cb["dictionary"])
    cap, held, views = manifest_rules.frames_by_role(m)
    return Capture(root, m, cap, held, views, card, bar)


class Run:
    def __init__(self, capture_dir: Path, out_dir: Path, work_dir: Path | None = None, truth_dir: Path | None = None,
                 log: Callable[[str], None] = print, refresh: tuple[str, ...] = (), *, apex_consensus: bool = False,
                 hold_landmarks: bool = False):
        self.capture = load_capture(Path(capture_dir))
        self.out = Path(out_dir)
        self.work = Path(work_dir) if work_dir else self.out / "_work"
        self.truth = Path(truth_dir) if truth_dir else None
        self.log = log
        self.refresh = set(refresh)
        self.apex_consensus = apex_consensus
        self.hold_landmarks = hold_landmarks
        self.timings: dict[str, float] = {}
        if self.refresh.difference(STAGES):
            raise ValueError("unknown stages: " + ", ".join(sorted(self.refresh.difference(STAGES))))
        # Pickled stage files are private worker data, never part of a capture. Bind both work
        # and output to this exact verified manifest before considering any cached geometry.
        digest = hashlib.sha256(json.dumps(self.capture.manifest, sort_keys=True).encode()).hexdigest()
        for root in (self.out, self.work):
            root.mkdir(parents=True, exist_ok=True)
            marker = root / ".capture.sha256"
            if marker.exists():
                if marker.read_text().strip() != digest:
                    raise ValueError("capture changed: choose a fresh output and work directory")
            else:
                if any((root / f).exists() for f in ("stages", "twin.json", "twin.glb", "qa", "textures")):
                    raise ValueError("unbound older output or stage cache: choose a fresh directory")
                marker.write_text(digest)
        (self.work / "stages").mkdir(exist_ok=True)
        self._key = hashlib.sha256((digest + json.dumps(_versions(), sort_keys=True)).encode())
        self._images: dict[str, np.ndarray] = {}

    # ------------------------------------------------------------------ helpers
    def image(self, name: str) -> np.ndarray:
        """A frame as BGR uint8 (cached)."""
        if name not in self._images:
            img = cv2.imread(str(self.capture.root / name), cv2.IMREAD_COLOR)
            device = self.capture.manifest["device"]
            if img is None or img.shape[:2] != (device["height"], device["width"]):
                raise ValueError(f"{name}: JPEG could not be decoded at the declared resolution")
            self._images[name] = img
        return self._images[name]

    def gray(self, name: str) -> np.ndarray:
        return cv2.cvtColor(self.image(name), cv2.COLOR_BGR2GRAY)

    def stage(self, name: str, fn: Callable[[], object]):
        path = self.work / "stages" / f"{name}.pkl"
        times = self.work / "stages" / "timings.json"
        # The digest accumulates dependencies in execution order. QA and export also
        # create external files, so replay them even if a previous run finished.
        for filename in DEPENDENCIES[name]:
            self._key.update((Path(__file__).parent / filename).read_bytes())
        key = self._key.hexdigest()
        stamp = path.with_suffix(".sha256")
        if (name not in ("qa", "export") and path.exists() and stamp.exists() and
                stamp.read_text() == key and name not in self.refresh):
            with path.open("rb") as f:
                result = pickle.load(f)
            if times.exists():                       # the time the cached result took when it was computed
                spent = json.loads(times.read_text()).get(name)
                if spent is not None:
                    self.timings[name] = spent
            self.log(f"[{name}] cached")
            return result
        # Invalidate downstream stages on disk *before* recomputing. A crash or a
        # failed refresh must never resurrect a previous fit against a new camera.
        for stage in STAGES[STAGES.index(name):]:
            (path.parent / f"{stage}.sha256").unlink(missing_ok=True)
        self.log(f"[{name}] starting")
        t0 = time.monotonic()
        result = fn()
        self.timings[name] = round(time.monotonic() - t0, 2)
        if name not in ("qa", "export"):
            tmp = path.with_suffix(".tmp")
            with tmp.open("wb") as f:
                pickle.dump(result, f, protocol=pickle.HIGHEST_PROTOCOL)
            os.replace(tmp, path)
            stamp.write_text(key)
        recorded = json.loads(times.read_text()) if times.exists() else {}
        times.write_text(json.dumps({**recorded, name: self.timings[name]}))
        self.log(f"[{name}] {self.timings[name]:.1f} s")
        # a recomputed stage invalidates everything after it
        self.refresh |= set(STAGES[STAGES.index(name) + 1:]) if name in STAGES else set()
        return result


STAGES = ["qc", "kit", "sfm", "scale", "landmarks", "fit", "refine", "surface", "bake", "qa", "export"]


DEPENDENCIES = {
    "qc": ("pipeline.py", "manifest.py", "qc.py"),
    "kit": ("calib.py", "kit.py", "camera.py"),
    "sfm": ("sfm.py", "matching.py", "threads.py"), "scale": ("scale.py",),
    "landmarks": ("face.py", "models.py", "raster.py", "topo.py", "data/canonical_face.json"),
    "fit": ("fit.py", "metrics.py"), "refine": ("refine.py",), "surface": ("surface.py",), "bake": ("bake.py",),
    "qa": ("qa.py", "coverage.py"), "export": ("export.py",),
}


def run(r: Run) -> dict:
    """Run (or resume) every stage; returns the twin's report."""
    from . import calib, face, qc, scale, sfm

    c = r.capture
    q = r.stage("qc", lambda: qc.assess({n: r.gray(n) for n in c.frames}, capture_names=c.capture))
    qc.require_usable(q, c.capture)

    def _kit():
        dets = calib.detect_all({n: r.gray(n) for n in c.frames}, c.card, c.bar)
        h, w = r.gray(c.capture[0]).shape
        return dets, calib.calibrate({n: dets[n] for n in c.capture}, c.card, w, h)
    dets, cal = r.stage("kit", _kit)
    if cal is None:
        r.log("[kit] the scale card was not seen well enough to calibrate; using a generic focal prior")

    r._images.clear()  # COLMAP reads its own files, free the pixel cache first
    device = c.manifest["device"]
    sparse = r.stage("sfm", lambda: sfm.reconstruct(c.root, c.capture, c.holdouts, r.work / "sfm",
                                                     cal.camera if cal else None,
                                                     size=(device["width"], device["height"])))
    sc = r.stage("scale", lambda: scale.solve(sparse.camera, {n: p for n, p in sparse.poses.items() if n in c.capture},
                                              {n: dets[n] for n in c.capture}, c.card, c.bar))
    if sc is None:
        raise RuntimeError("the scale card could not be triangulated: the twin would not be metric")
    metric = sparse.transformed(sc.s, sc.R, sc.t)

    def _landmarks():
        rgb = {n: cv2.cvtColor(r.image(n), cv2.COLOR_BGR2RGB) for n in c.frames}
        l2 = face.detect(rgb)
        train = face.Landmarks2D({n: p for n, p in l2.points.items() if n in c.capture})
        return l2, face.triangulate(metric.camera, {n: metric.poses[n] for n in c.capture if n in metric.poses}, train)
    l2, l3 = r.stage("landmarks", _landmarks)
    return finish(r, q, dets, cal, sparse, sc, metric, l2, l3)


def finish(r: Run, q, dets, cal, sparse, sc, metric, l2, l3) -> dict:
    from . import bake, coverage, export, fit, qa, qc, refine, surface

    c = r.capture
    tracks = np.array([len(t) for t in metric.tracks])
    # This opt-in experiment changes where the fit puts its vertices along the surface, and so every stage after
    # it. The key carries it from here on: a default run never reads its cache, nor it a default run's.
    if r.hold_landmarks:
        r._key.update(b"hold-landmarks-v1")
    fitted = r.stage("fit", lambda: fit.fit(l3, metric.xyz, metric.error, tracks, hold_landmarks=r.hold_landmarks))
    photometric = [n for n in c.capture if q[n].photometric and n in metric.poses]
    qc.require_usable(q, photometric)
    # Camera coverage is evaluated in the solved face frame. Never use the phone's
    # intended pose or the three hold-outs as evidence of training coverage.
    layout = coverage.assess(metric.poses, fitted.similarity, photometric)
    r.log(f"[coverage] {layout['distinct_views']} distinct directions, ok={layout['ok']}")
    refined = r.stage("refine", lambda: refine.refine(
        fitted.mesh, metric.camera, metric.poses, {n: r.image(n)[:, :, 1].astype(np.float32) for n in photometric}, log=r.log))
    # This opt-in experiment may move inferred vertices only. Keep it inside
    # the surface cache boundary so it cannot contaminate default reruns.
    def _surface():
        candidate = refined
        if r.apex_consensus:
            from . import consensus
            candidate = consensus.refine_apex(refined, metric.camera, {n: metric.poses[n] for n in photometric},
                                               fitted.similarity, r.image)
        return surface.stabilise(candidate)
    if r.apex_consensus:
        r._key.update(b"apex-consensus-v1")
        r._key.update((Path(__file__).parent / "consensus.py").read_bytes())
    refined = r.stage("surface", _surface)
    sharp = {n: float(np.clip(q[n].relative_sharpness, 0.5, 1.5)) for n in photometric}
    baked = r.stage("bake", lambda: bake.bake(refined.mesh, metric.camera, metric.poses,
                                              {n: r.image(n) for n in photometric}, sharp, log=r.log))
    provenance = np.where(refined.measured, 0, 1).astype(np.uint8)

    def _qa():
        observed_bgr = cv2.cvtColor((bake.linear_to_srgb(baked.observed) * 255 + 0.5).astype(np.uint8), cv2.COLOR_RGB2BGR)
        held = qa.holdouts(refined.mesh, observed_bgr, metric.camera, metric.poses,
                           {n: r.image(n) for n in c.holdouts}, {n: l2.points[n] for n in c.holdouts if n in l2.points},
                           c.holdout_views, r.out / "qa", capture_names=photometric, capture_gray=r.gray)
        qa.verify_views(held, metric.poses, fitted.similarity, q)
        report = {"holdouts": held, "scale_check": sc.check, "camera_coverage": layout}
        if r.truth and (r.truth / "truth.json").exists():
            report["bench"] = qa.bench(refined.mesh, r.truth, c.card.corners_mm(), refined.measured)
        registered = sum(1 for n in c.capture if n in metric.poses) / max(len(c.capture), 1)
        report["grade"] = qa.grade(sc.check, held, float(refined.measured.mean()), registered, coverage=layout)
        report["apex_evidence"] = qa.apex_evidence(refined, fitted.similarity, layout)
        report.update(qa.measurements(refined.mesh.positions, provenance, refined.confidence, report["grade"],
                                      apex=report["apex_evidence"]))
        return report
    report = r.stage("qa", _qa)

    def _export():
        files = export.write(r.out, refined.mesh, fitted.similarity, baked, refined.confidence, provenance)
        return files
    files = r.stage("export", _export)

    for h in report["holdouts"].values():
        if h.get("evidence"):
            files[h["evidence"]] = hashlib.sha256((r.out / h["evidence"]).read_bytes()).hexdigest()
    manifest = twin_manifest(r, q, cal, metric, sc, l3, fitted, refined, baked, report, files, provenance)
    tmp = r.out / "twin.json.tmp"
    tmp.write_text(json.dumps(manifest, indent=1, allow_nan=False))
    os.replace(tmp, r.out / "twin.json")
    r.log(f"[twin] grade {report['grade']['grade']}: {r.out / 'twin.glb'}")
    return manifest


def _versions() -> dict:
    """The installed distributions the twin was computed with. OpenCV ships under several names (MediaPipe brings
    the contrib build; deploy/requirements-twin.txt installs only that one): whichever are installed are listed."""
    import importlib.metadata as md
    out = {}
    for pkg in ("numpy", "scipy", "opencv-contrib-python", "opencv-python-headless", "opencv-python", "pycolmap",
                "mediapipe"):
        try:
            out[pkg] = md.version(pkg)
        except md.PackageNotFoundError:
            pass
    return out


def twin_manifest(r: Run, q, cal, metric, sc, l3, fitted, refined, baked, report, files, provenance) -> dict:
    from . import models, qc as qc_mod
    from datetime import datetime, timezone
    c = r.capture
    return {
        "schema": "plasticraft.twin/1",
        "capture_id": c.manifest.get("capture_id"),
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "subject": c.manifest.get("subject"),
        "grade": report["grade"],
        "units": {"glb": "metres", "ply": "millimetres", "reports": "millimetres"},
        "frame": "face frame: +y up, +z out of the face, +x to the subject's left; origin at the canonical face's origin",
        "topology": {"template": "MediaPipe canonical face mesh (Apache-2.0), Loop-subdivided",
                     "level": refined.mesh.level, "vertices": refined.mesh.n, "triangles": int(len(refined.mesh.triangles)),
                     "landmark_vertices": "vertex i < 468 is face-mesh landmark i at every level"},
        "provenance": {"measured": round(float((provenance == 0).mean()), 4), "inferred": round(float((provenance == 1).mean()), 4),
                       "prior": round(float((provenance == 2).mean()), 4),
                       "materials": "albedo measured (partly delit); roughness, specular and scattering are priors"},
        "capture": {"frames": len(c.capture), "holdouts": len(c.holdouts), "device": c.manifest.get("device"),
                    "protocol": c.manifest.get("protocol"), "qc": qc_mod.report(q)},
        "calibration": cal.to_dict() if cal else None,
        "sfm": {"camera": metric.camera.to_dict(), **metric.stats, "holdouts": metric.holdouts},
        "scale": sc.to_dict(),
        "landmarks": l3.to_dict(),
        "fit": fitted.to_dict(),
        "refine": refined.to_dict(),
        "bake": baked.to_dict(),
        "qa": report,
        "files": files,
        "models": {k: {"sha256": v["sha256"], "license": v["license"]} for k, v in models.MODELS.items()},
        "software": _versions(),
        "timings_s": r.timings,
    }
