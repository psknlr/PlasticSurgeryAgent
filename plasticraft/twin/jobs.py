"""Twin jobs: captures received over the API, kept on this server's disk and reconstructed one at a time.

Standard library only. The store and the queue live in the API process; the reconstruction itself
(``pipeline``, with NumPy, OpenCV, pycolmap and MediaPipe) is imported by the worker thread when the first job
starts, so a server without that toolchain still accepts captures, keeps them, and says plainly that it cannot
reconstruct them (``toolchain()``).

Layout, one directory per twin under ``$PLASTICRAFT_TWIN_DIR`` (a private temporary directory when unset):

    twn_…/record.json          who, which case, state, stage, grade (written atomically)
    twn_…/capture/             manifest.json and the frames, each checked against its digest on arrival
    twn_…/work/                cached stage results (deleted when the twin is done)
    twn_…/out/                 twin.glb, its levels of detail, twin.ply, twin.json, textures/, qa/

A frame that would leave less than ``MIN_FREE_BYTES`` free on the store's disk is refused (``StoreFull``): a full
disk would fail every write on the server, not only this capture's.
"""
from __future__ import annotations

import base64
import importlib.util
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import threading
import traceback
from pathlib import Path
from typing import Callable, Optional

from . import manifest as rules

ID_RE = re.compile(r"twn_[a-z2-7]{26}")
STATES = ("awaiting_frames", "ready", "queued", "running", "done", "failed")
STAGES = ("qc", "kit", "sfm", "scale", "landmarks", "fit", "refine", "surface", "bake", "qa", "export")
SERVED = re.compile(r"(twin\.glb|twin_lod[12]\.glb|twin\.ply|twin\.json|textures/(albedo|observed)\.jpg|textures/(orm|coverage)\.png"
                    r"|qa/holdout_(front|oblique|side)\.jpg)")
CONTENT_TYPES = {".glb": "model/gltf-binary", ".ply": "application/octet-stream", ".json": "application/json",
                 ".jpg": "image/jpeg", ".png": "image/png"}
PACKAGES = ("numpy", "scipy", "cv2", "pycolmap", "mediapipe")
TEMP_SECONDS = 3600
MIN_FREE_BYTES = 2 ** 30          # a frame is refused if it would leave less than this free on the store's disk


class StoreFull(Exception):
    """The store's disk has too little room left for a frame. Nothing was written."""


def new_id() -> str:
    return "twn_" + base64.b32encode(secrets.token_bytes(20)).decode().lower()[:26]


def toolchain() -> dict:
    """Whether this server can reconstruct: the packages, found without importing them, and the face model,
    checked against its pinned digest."""
    missing = [m for m in PACKAGES if importlib.util.find_spec(m) is None]
    model = "not checked"
    if not missing:
        from . import models
        try:
            models.path("face_landmarker.task")
            model = "ok"
        except (FileNotFoundError, ValueError) as exc:
            model = str(exc)
    ok = not missing and model == "ok"
    return {"available": ok, "missing_packages": missing, "face_model": model,
            "install": None if ok else "pip install --require-hashes -r deploy/requirements-twin.txt; "
                                       "apt-get install libgl1 libglib2.0-0 libegl1 libgles2; "
                                       "python -m plasticraft.twin fetch-models"}


class TwinStore:
    def __init__(self, root: Optional[Path] = None, *, runner: Optional[Callable[[Path, Path, Path, Callable], dict]] = None,
                 min_free_bytes: int = MIN_FREE_BYTES):
        """``runner(capture_dir, out_dir, work_dir, log)`` reconstructs one capture and returns its twin manifest;
        the default runs the pipeline. Tests pass their own."""
        self.min_free_bytes = min_free_bytes
        root = root or os.environ.get("PLASTICRAFT_TWIN_DIR") or tempfile.mkdtemp(prefix="plasticraft-twins-")
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.runner = runner or _run_pipeline
        self._lock = threading.RLock()
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._worker: Optional[threading.Thread] = None
        # a server that stopped mid-job leaves it running on disk: it did not finish
        for rec in self._all():
            if rec["state"] in ("queued", "running"):
                self._update(rec["twin_id"], state="failed", error="the server stopped before the reconstruction finished")

        self.purge_expired()

    def purge_expired(self) -> int:
        """Remove temporary captures, including abandoned uploads. A job in flight is protected."""
        count = 0
        with self._lock:
            for rec in self._all():
                if self._expired(rec):
                    shutil.rmtree(self._dir(rec["twin_id"]))
                    count += 1
        return count

    @staticmethod
    def _expired(rec: dict) -> bool:
        return (rec.get("expires_at") is not None and rec["state"] not in ("queued", "running")
                and rec["expires_at"] <= time.time())

    # ---------------------------------------------------------------------------------------------- records
    def _dir(self, twin_id: str) -> Path:
        if not ID_RE.fullmatch(twin_id or ""):
            raise KeyError(twin_id)
        return self.root / twin_id

    def _write(self, twin_id: str, rec: dict) -> None:
        d = self._dir(twin_id)
        tmp = d / "record.json.part"
        tmp.write_text(json.dumps(rec, indent=1))
        os.replace(tmp, d / "record.json")

    def _update(self, twin_id: str, **changes) -> dict:
        with self._lock:
            rec = self.get(twin_id)
            if rec is None:
                raise KeyError(twin_id)
            rec.update(changes)
            self._write(twin_id, rec)
            return rec

    def get(self, twin_id: str) -> Optional[dict]:
        try:
            p = self._dir(twin_id) / "record.json"
        except KeyError:
            return None
        with self._lock:
            if not p.exists():
                return None
            rec = json.loads(p.read_text())
            return None if self._expired(rec) else rec

    def _all(self) -> list[dict]:
        out = []
        for d in sorted(self.root.iterdir()) if self.root.exists() else []:
            if ID_RE.fullmatch(d.name) and (d / "record.json").exists():
                out.append(json.loads((d / "record.json").read_text()))
        return out

    def list(self, tenant_id: str) -> list[dict]:
        with self._lock:
            return sorted((r for r in self._all() if r["tenant_id"] == tenant_id and not self._expired(r)), key=lambda r: r["created_at"], reverse=True)

    def manifest(self, twin_id: str) -> dict:
        return json.loads((self._dir(twin_id) / "capture" / "manifest.json").read_text())

    # ---------------------------------------------------------------------------------------------- capture
    def create(self, *, tenant_id: str, case_ref: str, created_by: str, manifest: dict, now: str) -> dict:
        errs = rules.validate(manifest)
        if errs:
            raise ValueError(errs)
        twin_id = new_id()
        d = self.root / twin_id
        (d / "capture").mkdir(parents=True)
        (d / "capture" / "manifest.json").write_text(json.dumps(manifest, indent=1))
        rec = {"twin_id": twin_id, "tenant_id": tenant_id, "case_ref": case_ref, "created_by": created_by,
               "created_at": now, "updated_at": now, "capture_id": manifest["capture_id"],
               "synthetic": bool(manifest["consent"].get("synthetic")), "state": "awaiting_frames",
               "frames": {"expected": len(manifest["frames"]), "received": 0}, "stage": None, "progress": 0.0,
               "log": [], "grade": None, "error": None}
        if not rec["synthetic"] and "case_record" not in manifest["consent"]["scope"]:
            rec["expires_at"] = time.time() + TEMP_SECONDS
        with self._lock:
            self._write(twin_id, rec)
        return rec

    def missing(self, twin_id: str) -> list[str]:
        cap = self._dir(twin_id) / "capture"
        return [f["file"] for f in self.manifest(twin_id)["frames"] if not (cap / f["file"]).exists()]

    def put_frame(self, twin_id: str, name: str, data: bytes, now: str) -> dict:
        """Store one frame. KeyError: not a frame of this capture; ValueError: the bytes are not the frame the
        manifest names (digest) or not a JPEG; RuntimeError: the capture is no longer accepting frames; StoreFull:
        the disk has too little room left."""
        with self._lock:
            rec = self.get(twin_id)
            if rec is None:
                raise KeyError(twin_id)
            if rec["state"] != "awaiting_frames":
                raise RuntimeError(f"the capture is {rec['state']}: it takes no more frames")
            entry = next((f for f in self.manifest(twin_id)["frames"] if f["file"] == name), None)
            if entry is None:
                raise KeyError(name)
            rules.check_frame(data, entry, self.manifest(twin_id)["device"])
            cap = self._dir(twin_id) / "capture"
            if shutil.disk_usage(cap).free - len(data) < self.min_free_bytes:
                raise StoreFull(f"this server's disk is nearly full (it keeps {self.min_free_bytes / 2 ** 30:.1f} GiB free): "
                                "erase captures that are no longer needed, or give the twin store more room")
            tmp = cap / (name + ".part")
            tmp.write_bytes(data)
            os.replace(tmp, cap / name)
            missing = self.missing(twin_id)
            return self._update(twin_id, frames={"expected": rec["frames"]["expected"],
                                                 "received": rec["frames"]["expected"] - len(missing)},
                                state="awaiting_frames" if missing else "ready", updated_at=now)

    # ---------------------------------------------------------------------------------------------- work
    def enqueue(self, twin_id: str, now: str) -> dict:
        with self._lock:
            rec = self.get(twin_id)
            if rec is None:
                raise KeyError(twin_id)
            if rec["state"] not in ("ready", "failed") or self.missing(twin_id):
                raise RuntimeError(f"the capture is {rec['state']}: it cannot be queued")
            rec = self._update(twin_id, state="queued", stage=None, progress=0.0, error=None, updated_at=now)
            self._queue.put(twin_id)
            if self._worker is None:
                self._worker = threading.Thread(target=self._work, name="twin-worker", daemon=True)
                self._worker.start()
            return rec

    def _work(self) -> None:
        while True:
            try:
                twin_id = self._queue.get(timeout=5)
            except queue.Empty:
                with self._lock:          # enqueue() puts under the same lock: nothing slips past an exit
                    if self._queue.empty():
                        self._worker = None
                        return
                continue
            d = self._dir(twin_id)
            job = self._update(twin_id, state="running")
            lines: list[str] = []

            def log(line: str, twin_id=twin_id) -> None:
                lines.append(line)
                m = re.match(r"\[(\w+)\]", line)
                changes = {"log": lines[-12:]}
                if m and m.group(1) in STAGES:
                    changes.update(stage=m.group(1), progress=round((STAGES.index(m.group(1)) + 1) / len(STAGES), 3))
                self._update(twin_id, **changes)
            try:
                twin = self.runner(d / "capture", d / "out", d / "work", log)
                if (d / "work").exists():
                    shutil.rmtree(d / "work")
                expiry = {}
                if job.get("expires_at") is not None:
                    shutil.rmtree(d / "capture")
                    expiry = {"expires_at": time.time() + TEMP_SECONDS}
                self._update(twin_id, state="done", stage=None, progress=1.0, grade=twin.get("grade"),
                             updated_at=twin.get("created"), files=sorted(twin.get("files") or {}), **expiry)
            except Exception as exc:  # noqa: BLE001 - the job fails, the worker goes on
                traceback.print_exc()
                self._update(twin_id, state="failed", error=f"{type(exc).__name__}: {exc}"[:500])

    def wait(self, twin_id: str, timeout: float = 60.0) -> dict:
        """Block until a queued twin is done or has failed (tests and the command line)."""
        end = time.monotonic() + timeout
        while True:
            rec = self.get(twin_id)
            if rec is None or rec["state"] not in ("queued", "running") or time.monotonic() > end:
                return rec
            time.sleep(0.05)

    # ---------------------------------------------------------------------------------------------- results
    def file(self, twin_id: str, path: str) -> Optional[Path]:
        """A twin's output file, if it is one of the files served and exists."""
        if not SERVED.fullmatch(path or ""):
            return None
        rec = self.get(twin_id)
        if not rec or rec["state"] != "done" or (path != "twin.json" and path not in rec["files"]):
            return None
        p = self._dir(twin_id) / "out" / path
        return p if p.is_file() else None

    def delete(self, twin_id: str) -> None:
        with self._lock:
            rec = self.get(twin_id)
            if rec is None:
                raise KeyError(twin_id)
            if rec["state"] in ("queued", "running"):
                raise RuntimeError("the twin is being reconstructed; delete it when it has finished")
            shutil.rmtree(self._dir(twin_id))


def _run_pipeline(capture_dir: Path, out_dir: Path, work_dir: Path, log: Callable[[str], None]) -> dict:
    # Native libraries may abort a process on an unsupported worker. Keep the
    # web server alive and isolate all native allocations to one bounded job.
    args = [sys.executable, "-u", "-m", "plasticraft.twin", "run", str(capture_dir),
            "--out", str(out_dir), "--work", str(work_dir)]
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                          errors="replace") as proc:
        last = ""
        for line in proc.stdout:
            if line.startswith("["):
                log(line.strip()[:500])
            elif line.startswith(("ValueError:", "RuntimeError:", "FileNotFoundError:")):
                last = line.strip()[:400]
        if proc.wait():
            raise RuntimeError(last or f"reconstruction worker exited ({proc.returncode})")
    return json.loads((out_dir / "twin.json").read_text())
