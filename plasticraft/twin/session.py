"""State and acceptance policy for a single, private guided capture.

Image-space pose is guidance only. Nothing here supplies metric camera poses.
The reconstruction independently verifies the distribution after bundle adjustment.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np

from . import manifest, qc

LABELS = {"low": "低位", "level": "平视", "high": "高位", "holdout": "独立核验"}
WARNINGS = {
    "invalid_frame": "无法解析照片，请重新拍摄",
    "no_face": "未找到完整人脸，请移回半侧面再逐渐靠近目标",
    "multiple_faces": "画面中只能有一张脸",
    "pose_unreliable": "定位不稳定，请保持头部静止并调整相机",
    "extreme_pose": "角度过大，请向正面移动",
    "face_cropped": "请完整保留前额、下颌和面部轮廓",
    "face_small": "面部太小，请靠近并保持镜头不变",
    "roll": "请竖直握持手机，避免画面倾斜",
    "dark": "请增加均匀照明",
    "bright": "面部太亮，请降低曝光",
    "clipped": "高光或阴影丢失，请调整照明",
    "blurred": "画面模糊，请停稳并等候对焦",
}


def targets():
    out = []
    for ring in manifest.PROTOCOL["rings"]:
        lo, hi = ring["yaw_deg"]
        for j in range(ring["shots"]):
            y = lo + (hi - lo) * j / (ring["shots"] - 1)
            out.append(
                dict(
                    id=f"{ring['name']}-{j + 1:02d}",
                    role="capture",
                    ring=ring["name"],
                    yaw=round(y, 1),
                    pitch=ring["pitch_deg"],
                    view=None,
                    tol_yaw=18 if abs(y) > 70 else 13 if abs(y) > 48 else 9,
                    tol_pitch=16 if abs(y) > 48 else 11,
                )
            )
    for view, y, p, ty, tp in (("front", 0, 10, 12, 14), ("oblique", 41, -7, 13, 14), ("side", -74, 12, 16, 18)):
        out.append(
            dict(
                id="check-" + view,
                role="holdout",
                ring="holdout",
                yaw=y,
                pitch=p,
                view=view,
                tol_yaw=ty,
                tol_pitch=tp,
            )
        )
    return {t["id"]: t for t in out}


PLAN = targets()


def guidance(t, obs):
    """Reject non-finite pose and distinguish intended from measured orientation."""
    why = [WARNINGS.get(code, "面部质量不稳定，请重新取景") for code in obs["reasons"]]
    if not obs.get("ok") and not why:
        why.append("无法可靠定位人脸")
    y, p = obs.get("yaw"), obs.get("pitch")
    if not all(
        isinstance(x, (int, float)) and math.isfinite(x) and abs(x) <= lim
        for x, lim in ((y, 180), (p, 90), (obs.get("roll"), 180))
    ):
        return why or ["等待可靠的面部定位"]
    dy, dp = t["yaw"] - y, t["pitch"] - p
    if abs(dy) > t["tol_yaw"]:
        side = "左" if dy > 0 else "右"
        why.append(f"相机向受拍者{side}侧移动约 {abs(dy):.0f}°")
    if abs(dp) > t["tol_pitch"]:
        why.append(f"相机{'升高' if dp > 0 else '降低'}约 {abs(dp):.0f}°，镜头仍对准面中部")
    return why


def separation(a, b):
    x, y = math.radians(a["pitch"]), math.radians(b["pitch"])
    d = math.sin(x) * math.sin(y) + math.cos(x) * math.cos(y) * math.cos(math.radians(a["yaw"] - b["yaw"]))
    return math.degrees(math.acos(max(-1.0, min(1.0, d))))


def checklist(shots):
    if not shots:
        return ["先完成三圈拍摄，再单独拍摄三张核验照"]
    train = [s for k, s in shots.items() if PLAN[k]["role"] == "capture"]
    reasons = []
    if len(train) < 30:
        reasons.append(f"拟合照 {len(train)}/36，至少需要 30 张")
    for r in ("low", "level", "high"):
        y = sorted(PLAN[k]["yaw"] for k in shots if PLAN[k]["ring"] == r)
        if len(y) < 9:
            reasons.append(f"{LABELS[r]}还需 {9 - len(y)} 张")
        elif y[0] > -55 or y[-1] < 55 or max(b - a for a, b in zip(y, y[1:])) > 31:
            reasons.append(f"请补齐{LABELS[r]}两侧和中间空缺，避免连续跳过机位")
    low = [s["yaw"] for k, s in shots.items() if PLAN[k]["ring"] == "low" and s["pitch"] < -6]
    if not (any(-37 <= a <= -2 for a in low) and any(2 <= a <= 37 for a in low)):
        reasons.append("请补拍鼻底下方左右斜位，各一张")
    if len(shots) - len(train) != 3:
        reasons.append("需独立拍摄正面、斜面和侧面核验照")
    if sum(s["card_corners"] >= 8 for s in train) < 4:
        reasons.append("至少四个拟合机位须识别到标定卡的八个以上角点")
    if sum(s["check_markers"] == 2 for s in train) < 3:
        reasons.append("至少三个拟合机位须同时识别检验条两端")
    if len(train) >= 9:
        ref = float(np.median([s["focus"] for s in train]))
        soft = [k for k, s in shots.items() if s["focus"] <= 0 or s["focus"] < ref * qc.SOFT]
        if soft:
            reasons.append("请重新对焦拍摄 " + "、".join(soft))
    return reasons


def decode(data, *, still):
    try:
        info = manifest.jpeg_info(data)
    except (ValueError, IndexError):
        raise ValueError("请用采集页面发送完整的 JPEG 照片") from None
    w, h = info["width"], info["height"]
    if info["exif"] or min(w, h) < (960 if still else 200) or max(w, h) > (4032 if still else 1440):
        raise ValueError("照片须去除 EXIF，原片短边至少 960 像素，长边至多 4032 像素")
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None or img.shape[:2] != (h, w):
        raise ValueError("JPEG 解码失败")
    return img


def save_bytes(path: Path, data: bytes):
    tmp = path.with_name("." + secrets.token_hex(12) + ".tmp")
    try:
        with tmp.open("xb") as f:
            f.write(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


class Session:
    def __init__(self, base, estimator, *, synthetic=False):
        self.base = Path(base)
        self.id = "guided-" + secrets.token_hex(10)
        self.root = self.base / self.id
        self.root.mkdir(mode=0o700, parents=True, exist_ok=False)
        self.capture = self.root / "capture"
        self.capture.mkdir(mode=0o700)
        self.synthetic = synthetic
        self.estimator = estimator
        self.lock = threading.RLock()
        self.consent = None
        self.shots = {}
        self.thumbs = {}
        self.start = time.monotonic()
        self.invalidate()

    def invalidate(self):
        self.job = dict(status="idle", stage="", message="", grade=None, downloads=[], version=None)
        self.output = None

    def agree(self):
        if self.consent is None:
            self.consent = {
                "recorded_at": datetime.now(timezone.utc).isoformat(),
                "recorded_by": "local-operator",
                "scope": ["reconstruction"],
                "synthetic": self.synthetic,
                "statement": "Authorized for local face reconstruction. Operator manages local storage.",
            }

    def inspect(self, key, data, *, still):
        if not self.consent or key not in PLAN:
            raise ValueError("请先确认授权并选择拍摄位置")
        if self.job["status"] == "running":
            raise ValueError("建模时不能更改拍摄内容")
        img = decode(data, still=still)
        h, w = img.shape[:2]
        obs = self.estimator.inspect(img)
        t = PLAN[key]
        why = guidance(t, obs)
        if not why:
            neighbour = next((k for k, old in self.shots.items() if k != key and separation(old, obs) < 3.0), None)
            if neighbour:
                why.append(f"与 {neighbour} 角度过近，请移动相机再拍")
        out = {
            field: obs.get(field) for field in ("yaw", "pitch", "roll", "face_box", "card_corners", "check_markers")
        }
        out.update(ok=not why, reasons=why)
        if why or not still:
            return out
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        thumb = cv2.resize(gray, (128, 128), interpolation=cv2.INTER_AREA)
        focus, mean, hi, _ = qc.measure(gray)
        if focus <= 0 or not math.isfinite(focus):
            why.append("无法可靠估计清晰度")
        if hi > qc.CLIPPED or not qc.DARK <= mean <= qc.BRIGHT:
            why.append("请检查整幅照片的曝光与反光")
        for k, old in self.shots.items():
            if k == key:
                continue
            if (old["width"], old["height"]) != (w, h):
                why.append("请保持同一镜头、方向和分辨率")
                break
            if cv2.norm(thumb, self.thumbs[k], cv2.NORM_L2) / 128 <= 1.0:
                why.append(f"与 {k} 画面重复，请重新拍摄")
                break
        out["ok"] = not why
        if why:
            return out
        record = {f: out[f] for f in ("yaw", "pitch", "card_corners", "check_markers")}
        record.update(
            width=w,
            height=h,
            focus=focus,
            sha256=hashlib.sha256(data).hexdigest(),
            t_ms=int(1000 * (time.monotonic() - self.start)),
            bytes=len(data),
        )
        # Invalidate the on-disk manifest before replacing a frame. Older builds
        # stay in separate directories and cannot be served as the new version.
        (self.capture / "manifest.json").unlink(missing_ok=True)
        save_bytes(self.capture / (key + ".jpg"), data)
        self.shots[key] = record
        self.thumbs[key] = thumb
        self.invalidate()
        return out

    def state(self):
        reasons = checklist(self.shots)
        return dict(
            consent=self.consent is not None,
            targets=list(PLAN.values()),
            shots={k: {f: s[f] for f in ("yaw", "pitch", "width", "height")} for k, s in self.shots.items()},
            synthetic=self.synthetic,
            ready=bool(self.consent) and not reasons,
            reasons=reasons,
            job=self.job.copy(),
        )

    def prepare(self):
        if self.job["status"] not in ("idle", "failed") or not self.state()["ready"]:
            raise ValueError("拍摄未完成或本批次已提交")
        frames = []
        for k, t in PLAN.items():
            if k not in self.shots:
                continue
            s = self.shots[k]
            f = dict(
                file=k + ".jpg",
                role=t["role"],
                orientation=dict(yaw=s["yaw"], pitch=s["pitch"]),
                sha256=s["sha256"],
                bytes=s["bytes"],
                t_ms=s["t_ms"],
            )
            if t["view"]:
                f["holdout_view"] = t["view"]
            frames.append(f)
        first = next(iter(self.shots.values()))
        doc = dict(
            schema=manifest.SCHEMA,
            capture_id=self.id,
            subject=dict(kind="face", synthetic=self.synthetic),
            consent=self.consent,
            device=dict(width=first["width"], height=first["height"]),
            protocol=manifest.PROTOCOL["id"],
            kit=manifest.KIT,
            frames=frames,
        )
        if manifest.validate(doc):
            raise ValueError("采集清单校验失败，请检查拍摄记录")
        save_bytes(self.capture / "manifest.json", json.dumps(doc, indent=1, allow_nan=False).encode())
        version = secrets.token_hex(12)
        self.output = self.root / ("build-" + version)
        self.output.mkdir(mode=0o700)
        self.job.update(status="running", stage="准备重建", version=version, message="")
