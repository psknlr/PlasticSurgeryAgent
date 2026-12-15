"""One operator, one private capture per process. Run python -m plasticraft.twin.station --out PATH."""

from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
import hashlib
import ipaddress
import json
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import threading
import zipfile

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . import manifest
from .session import Session

STATIC = Path(__file__).resolve().parents[1] / "api" / "static"
STAGES = {
    "qc": "检查图片",
    "kit": "识别标定卡",
    "sfm": "解算相机位置",
    "scale": "核对尺寸",
    "landmarks": "三角化特征点",
    "fit": "拟合面部",
    "coverage": "复核拍摄角度",
    "refine": "优化多视角表面",
    "surface": "检查网格",
    "bake": "融合纹理",
    "qa": "独立核验",
    "export": "导出模型",
}
DOWNLOADS = {"twin.glb": "彩色 GLB", "twin.ply": "网格 PLY", "twin.json": "质量报告", "surface.zip": "模型包 ZIP"}


def quality_message(report):
    cov = report["qa"]["camera_coverage"]
    if not cov["ok"]:

        def describe(t):
            ring = {"low": "低位", "level": "平视", "high": "高位"}[t["ring"]]
            side = "左" if t["yaw_deg"] > 0 else "右"
            return f"{ring}·受拍者{side} {abs(t['yaw_deg']):.0f}°"

        tips = "、".join(describe(t) for t in cov["retakes"][:6])
        return "有效机位分布不足，请补拍 " + (tips or "低位、平视与高位两侧")
    apex = report["qa"].get("apex_evidence", {})
    if not apex.get("ok"):
        positions = ["低位" + ("左" if t["yaw_deg"] > 0 else "右") + "侧 78°" for t in apex.get("retakes", [])]
        return "鼻尖证据不足，已关闭鼻尖相关读数。请复核" + ("、".join(positions) or "两侧轮廓、对焦与反光") + "。"
    if report["grade"]["grade"] != "A":
        return "仅供外观复核。请检查报告中的标定、独立核验与局部证据，必要时重新采集。"
    return "仅供研究。推断区域不能作为实测数据，内部等级不能证明真人精度。"


def package(out: Path, capture_id: str):
    """Allow-list reconstructed assets. No photos, hold-out panels or pickled caches."""
    report = json.loads((out / "twin.json").read_text("utf8"))
    if report["capture_id"] != capture_id or report["grade"] != report["qa"]["grade"]:
        raise ValueError("result does not match this capture")
    if not report["qa"]["camera_coverage"]["ok"] and report["grade"]["grade"] != "C":
        raise ValueError("inconsistent coverage")
    with zipfile.ZipFile(out / "surface.zip", "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.write(out / "twin.json", "twin.json")
        for name in (
            "twin.glb",
            "twin.ply",
            "twin_lod1.glb",
            "twin_lod2.glb",
            "textures/albedo.jpg",
            "textures/coverage.png",
            "textures/observed.jpg",
            "textures/orm.png",
        ):
            if name not in report["files"] and name not in ("twin.glb", "twin.ply"):
                continue
            data = (out / name).read_bytes()
            if hashlib.sha256(data).hexdigest() != report["files"][name]:
                raise ValueError("asset integrity failure")
            z.writestr(name, data)
        z.writestr(
            "README.txt",
            "Private face surface. GLB units: metres. PLY units: millimetres. "
            "Research only. No clinical accuracy is established. The QA contact sheets listed in twin.json "
            "stay on the workstation. Geometry and colour remain identifiable.\n"
            "Fitted and subdivided MediaPipe canonical face, Apache 2.0. "
            "https://github.com/google-ai-edge/mediapipe/tree/master/mediapipe/modules/face_geometry/data\n",
        )
        z.write(Path(__file__).with_name("data") / "Apache-2.0.txt", "Apache-2.0.txt")
    return report


def reconstruct(s: Session, *, experimental=False):
    """Run native libraries out of process. A native crash never promotes a partial export."""
    stage = ""
    try:
        out = s.output
        args = [sys.executable, "-u", "-m", "plasticraft.twin", "run", str(s.capture), "--out", str(out)]
        if experimental:
            args.append("--apex-consensus")
        with (out / "worker.log").open("w", encoding="utf8") as log:
            with subprocess.Popen(
                args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf8", errors="replace"
            ) as proc:
                for line in proc.stdout:
                    log.write(line)
                    key = line.split("]", 1)[0].removeprefix("[")
                    if key in STAGES:
                        stage = key
                        with s.lock:
                            s.job.update(stage=STAGES[key])
                if proc.wait():
                    raise RuntimeError("worker failed")
        report = package(out, s.id)
        with s.lock:
            s.job.update(
                status="done",
                stage="重建完成",
                grade=report["grade"]["grade"],
                downloads=[dict(file=k, label=v) for k, v in DOWNLOADS.items()],
                message=quality_message(report),
            )
    except Exception as exc:
        hint = {
            "qc": "检查重复、失焦和曝光异常的照片。",
            "kit": "保持标定卡和检验条固定，确保两者从多个机位可见。",
            "sfm": "检查相邻照片的重叠，确保受拍者及标定卡静止。",
            "scale": "检查标定卡和检验条能否从多个角度看清。",
            "landmarks": "保持同一位受拍者且没有遮挡。",
        }.get(stage, "请检查工作站日志和可用内存。")
        print(f"Reconstruction failed ({type(exc).__name__}); inspect the private session folder.", file=sys.stderr)
        with s.lock:
            s.job.update(
                status="failed", stage="未生成可下载模型", message=hint + " 详情见本机建模目录 worker.log。"
            )


def application(s: Session, token: str, *, kit_pdf=None, experimental=False, worker=reconstruct):
    @asynccontextmanager
    async def lifespan(_):
        yield
        s.estimator.close()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if request.url.path.startswith("/api/") and not secrets.compare_digest(
            request.headers.get("authorization", "").encode(), ("Bearer " + token).encode()
        ):
            return JSONResponse({"detail": "请使用启动时生成的完整链接。"}, status_code=401)
        response = await call_next(request)
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
                "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; "
                "media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; "
                "object-src 'none'; base-uri 'none'; form-action 'none'",
            }
        )
        return response

    @app.get("/api/state")
    def state():
        with s.lock:
            return {**s.state(), "kit_pdf": kit_pdf is not None, "experimental": experimental}

    @app.post("/api/consent")
    def consent(body: dict):
        if body.get("accepted") is not True:
            raise HTTPException(400, "请先明确确认授权")
        with s.lock:
            s.agree()
        return {"ok": True}

    @app.get("/api/kit.pdf")
    def kit():
        if kit_pdf is None:
            raise HTTPException(404, "请使用拍摄指南中的标定卡")
        return FileResponse(kit_pdf, media_type="application/pdf", filename="PlastiCraft_Kit.pdf")

    @app.post("/api/{action}/{key}")
    async def accept(action: str, key: str, request: Request):
        if action not in {"preview", "shoot"}:
            raise HTTPException(404, "未知操作")
        if request.headers.get("content-type", "").split(";")[0] != "image/jpeg":
            raise HTTPException(415, "仅支持 JPEG")
        limit = manifest.LIMITS["max_frame_bytes"] if action == "shoot" else 3 * 1024**2
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > limit:
                raise HTTPException(413, "照片超过大小限制")
            data.extend(chunk)

        def inspect():
            with s.lock:
                try:
                    return s.inspect(key, bytes(data), still=action == "shoot")
                except ValueError as exc:
                    raise HTTPException(400, str(exc)) from exc
                except OSError as exc:
                    raise HTTPException(507, "工作站无法保存文件，请检查磁盘空间") from exc

        return await run_in_threadpool(inspect)

    @app.post("/api/build")
    def build():
        with s.lock:
            if shutil.disk_usage(s.root).free < 1024**3:
                raise HTTPException(507, "请预留至少 1 GiB 工作空间")
            try:
                s.prepare()
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            threading.Thread(target=worker, args=(s,), kwargs={"experimental": experimental}, daemon=False).start()
            return {"version": s.job["version"]}

    @app.get("/api/files/{name}")
    def files(name: str, v: str = ""):
        with s.lock:
            if name not in DOWNLOADS or s.job["status"] != "done" or v != s.job["version"]:
                raise HTTPException(404, "模型不可用或已被新一轮采集替代")
            return FileResponse(s.output / name, filename=name)

    pages = {
        k: STATIC / "guided" / v
        for k, v in {
            "": "index.html",
            "guide.js": "guide.js",
            "guide.css": "guide.css",
            "model": "model.html",
            "model.js": "model.js",
            "model.css": "model.css",
        }.items()
    }
    pages.update(
        {"three.js": STATIC / "vendor/three/three.min.js", "twin_evidence.js": STATIC / "js/twin_evidence.js"}
    )

    @app.get("/")
    @app.get("/{asset}")
    def page(asset: str = ""):
        if asset not in pages:
            raise HTTPException(404, "Not found")
        return FileResponse(pages[asset], media_type="text/javascript" if asset.endswith(".js") else None)

    return app


def main():
    import uvicorn
    from .guidance import GuideEstimator

    parser = argparse.ArgumentParser(
        description="Single-operator local 3D capture. Use a new private session per person."
    )
    parser.add_argument("--out", type=Path, required=True, help="private local parent directory")
    parser.add_argument("--host", default="127.0.0.1", help="loopback or the computer's private LAN IPv4 address")
    parser.add_argument("--port", type=int, default=8078)
    parser.add_argument("--cert", type=Path)
    parser.add_argument("--key", type=Path)
    parser.add_argument("--kit-pdf", type=Path)
    parser.add_argument(
        "--apex-consensus", action="store_true", help="experimental inferred nose silhouette refinement"
    )
    a = parser.parse_args()
    try:
        host = ipaddress.IPv4Address(a.host)
    except ValueError:
        parser.error("provide a private IPv4 address or 127.0.0.1")
    if not (
        host.is_loopback
        or any(host in ipaddress.ip_network(r) for r in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
    ):
        parser.error("use loopback or a specific private LAN address")
    if bool(a.cert) != bool(a.key) or (not host.is_loopback and not a.cert):
        parser.error("a LAN camera requires --cert and --key for trusted HTTPS")
    if not 1 <= a.port <= 65535 or (a.kit_pdf and (not a.kit_pdf.is_file() or a.kit_pdf.suffix.lower() != ".pdf")):
        parser.error("provide a valid port and an existing guide PDF")
    root = a.out.expanduser().resolve()
    if root.is_relative_to(STATIC.resolve()):
        parser.error("choose storage outside the web root")
    token = secrets.token_urlsafe(32)
    s = Session(root, GuideEstimator())
    app = application(s, token, kit_pdf=a.kit_pdf, experimental=a.apex_consensus)
    print(
        f"Private session at {s.root}\nOpen {'https' if a.cert else 'http'}://{host}:{a.port}/#{token}", flush=True
    )
    uvicorn.run(
        app,
        host=str(host),
        port=a.port,
        access_log=False,
        proxy_headers=False,
        ssl_certfile=str(a.cert) if a.cert else None,
        ssl_keyfile=str(a.key) if a.key else None,
    )


if __name__ == "__main__":
    main()
