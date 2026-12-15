"""3D twins over the API: a phone capture uploaded frame by frame, checked, reconstructed on this server's CPU, and
served back to the clinical team of the case.

    GET    /v1/twins/protocol                  capture protocol, printed kit, limits, grades, and whether this server
                                               can reconstruct (the toolchain is optional)
    POST   /v1/twins                           {case_ref, manifest} → the twin, and the frames still to upload
    PUT    /v1/twins/{id}/frames/{file}        one JPEG; its SHA-256 must be the manifest's (413 over 25 MiB; 507 when
                                               it would leave the server's disk nearly full)
    POST   /v1/twins/{id}/reconstruct          queue it (501 when this server has no reconstruction toolchain)
    GET    /v1/twins[?case_ref=]               twins of the cases you can see
    GET    /v1/twins/{id}                      state, stage, progress, grade
    GET    /v1/twins/{id}/report               the twin's manifest (twin.json): grade, evidence, provenance
    GET    /v1/twins/{id}/files/{path}         twin.glb, twin_lod1.glb, twin_lod2.glb, twin.ply, textures/…, qa/…
    DELETE /v1/twins/{id}                      erase the capture and the twin (surgeons)

A face twin is identifiable. Capturing, uploading and reconstructing are for the clinical roles; seeing a twin is for
clinical staff with a case grant. Only synthetic twins can be shown to researchers. Every
creation, reconstruction, report or model download and erasure is audited.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Body, Depends, FastAPI, Query, Request
from fastapi.responses import FileResponse, JSONResponse

from ..domain import Principal, Role
from ..twin import jobs, manifest as rules
from . import views

CLINICAL = {Role.SURGEON.value, Role.FOLLOWUP_STAFF.value}
DEMO_TWIN = Path(__file__).parent / "static" / "models" / "twin-demo"


def public(rec: dict, store: jobs.TwinStore) -> dict:
    out = {k: rec.get(k) for k in ("twin_id", "case_ref", "capture_id", "state", "stage", "progress", "frames", "grade",
                                   "error", "expires_at", "created_at", "updated_at", "created_by", "synthetic", "log")}
    if rec["state"] == "awaiting_frames":
        out["missing_frames"] = store.missing(rec["twin_id"])
    if rec["state"] == "done":
        out["files"] = {f: f"/v1/twins/{rec['twin_id']}/files/{f}" for f in rec.get("files") or []
                        if jobs.SERVED.fullmatch(f)}
        out["report"] = f"/v1/twins/{rec['twin_id']}/report"
    return out


def seed_demo_twin(store: jobs.TwinStore, *, tenant_id: str, case_ref: str, created_by: str, now: str) -> Optional[str]:
    """The bundled synthetic twin (the bench's reconstruction of the public reference head) for a demo case."""
    report = DEMO_TWIN / "twin.json"
    if not report.exists():
        return None
    twin = json.loads(report.read_text())
    twin_id = jobs.new_id()
    out = store.root / twin_id / "out"
    shutil.copytree(DEMO_TWIN, out, ignore=shutil.ignore_patterns("README.md"))
    files = sorted(str(p.relative_to(out)) for p in out.rglob("*") if p.is_file())
    rec = {"twin_id": twin_id, "tenant_id": tenant_id, "case_ref": case_ref, "created_by": created_by,
           "created_at": now, "updated_at": now, "capture_id": twin.get("capture_id"), "synthetic": True,
           "state": "done", "frames": {"expected": twin["capture"]["frames"] + twin["capture"]["holdouts"],
                                       "received": twin["capture"]["frames"] + twin["capture"]["holdouts"]},
           "stage": None, "progress": 1.0, "log": [], "grade": twin.get("grade"), "error": None, "files": files}
    store._write(twin_id, rec)
    return twin_id


def mount(app: FastAPI, *, system, principal: Callable, need_role: Callable, case_or_404: Callable, error: type,
          demo_mode: Callable[[], bool], store: Optional[jobs.TwinStore] = None) -> jobs.TwinStore:
    store = store or jobs.TwinStore()
    app.state.twins = store
    ApiError = error

    def can_read(p: Principal, rec: dict) -> bool:
        if rec.get("synthetic"):
            return p.role in CLINICAL or p.role == Role.RESEARCHER.value
        return p.role in CLINICAL and not (app.state.gateway and demo_mode())

    def require_stable_case(p: Principal, case_ref: str):
        active = system.escalations.for_case(p.tenant_id, case_ref)
        if active:
            system.store.audit(action="twin.refused", actor=p.user_id, tenant_id=p.tenant_id, case_ref=case_ref,
                               detail={"error": "active_escalation", "escalation_id": active.get("escalation_id")})
            raise ApiError(409, "active_escalation", "Address the open clinical alert before capturing or reconstructing.")

    def twin_in_scope(p: Principal, twin_id: str) -> dict:
        rec = store.get(twin_id)
        if rec is None or rec["tenant_id"] != p.tenant_id or not views.can_see_case(p, system.case(rec["case_ref"])):
            raise ApiError(404, "not_found", "twin not found or not accessible")
        return rec

    def twin_or_404(p: Principal, twin_id: str) -> dict:
        rec = twin_in_scope(p, twin_id)
        if not can_read(p, rec):
            raise ApiError(403, "forbidden", "identifiable research surfaces require clinical case access")
        return rec

    def audit(p: Principal, action: str, rec: dict, **detail: Any) -> None:
        system.store.audit(action=action, actor=p.user_id, tenant_id=p.tenant_id, case_ref=rec["case_ref"],
                           detail={"twin_id": rec["twin_id"], **detail})

    @app.get("/v1/twins/protocol", tags=["twins"])
    def protocol(p: Principal = Depends(principal)):
        return {"synthetic_only": bool(app.state.gateway and demo_mode()), "capture_schema": rules.SCHEMA, "twin_schema": rules.TWIN_SCHEMA, "protocol": rules.PROTOCOL,
                "kit": rules.KIT, "kit_sheet": "/static/kit/plasticraft-capture-kit.svg", "limits": rules.LIMITS,
                "grades": rules.GRADES, "consent_scopes": list(rules.CONSENT_SCOPES), "toolchain": jobs.toolchain()}

    @app.post("/v1/twins", tags=["twins"], status_code=201)
    def create(body: dict = Body(...), p: Principal = Depends(principal)):
        need_role(p, CLINICAL, "capturing a 3D twin")
        case = case_or_404(p, str(body.get("case_ref", "")))
        require_stable_case(p, case["case_ref"])
        m = body.get("manifest")
        errs = rules.validate(m)
        if errs:
            raise ApiError(422, "invalid_manifest", "the capture manifest is not acceptable", errors=errs)
        if m["consent"].get("synthetic") and not demo_mode():
            raise ApiError(422, "invalid_manifest", "synthetic captures are accepted in demo mode only")
        if not m["consent"].get("synthetic") and m["consent"]["recorded_by"] != p.user_id:
            raise ApiError(422, "invalid_manifest", "consent must be recorded by the person uploading the capture")
        if not m["consent"].get("synthetic"):
            if app.state.gateway and demo_mode():
                raise ApiError(403, "synthetic_only", "The shared demo accepts synthetic captures only.")
            if "case_record" not in m["consent"]["scope"] and not jobs.toolchain()["available"]:
                raise ApiError(501, "not_available", "Temporary capture requires a reconstruction worker.")
        rec = store.create(tenant_id=p.tenant_id, case_ref=case["case_ref"], created_by=p.user_id, manifest=m,
                           now=system.clock.now_str())
        audit(p, "twin.created", rec, capture_id=m["capture_id"], frames=len(m["frames"]),
              consent=sorted(m["consent"]["scope"]))
        return JSONResponse(public(rec, store), status_code=201)

    @app.put("/v1/twins/{twin_id}/frames/{name}", tags=["twins"])
    async def put_frame(twin_id: str, name: str, request: Request, p: Principal = Depends(principal)):
        need_role(p, CLINICAL, "uploading a capture")
        require_stable_case(p, twin_or_404(p, twin_id)["case_ref"])
        limit = rules.LIMITS["max_frame_bytes"]
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > limit:
            raise ApiError(413, "too_large", f"a frame is at most {limit} bytes")
        data = bytearray()
        async for chunk in request.stream():          # a body sent without its length is counted as it arrives
            data += chunk
            if len(data) > limit:
                raise ApiError(413, "too_large", f"a frame is at most {limit} bytes")
        try:
            rec = store.put_frame(twin_id, name, bytes(data), now=system.clock.now_str())
        except KeyError:
            raise ApiError(404, "not_found", f"{name} is not a frame of this capture")
        except jobs.StoreFull as exc:
            raise ApiError(507, "insufficient_storage", str(exc))
        except RuntimeError as exc:
            raise ApiError(409, "conflict", str(exc))
        except ValueError as exc:
            raise ApiError(422, "invalid_frame", str(exc))
        return public(rec, store)

    @app.post("/v1/twins/{twin_id}/reconstruct", tags=["twins"], status_code=202)
    def reconstruct(twin_id: str, p: Principal = Depends(principal)):
        need_role(p, CLINICAL, "reconstructing a twin")
        rec = twin_or_404(p, twin_id)
        require_stable_case(p, rec["case_ref"])
        tc = jobs.toolchain()
        if not tc["available"]:
            raise ApiError(501, "not_available", "this server has no reconstruction toolchain; the capture is kept",
                           toolchain=tc)
        try:
            rec = store.enqueue(twin_id, now=system.clock.now_str())
        except RuntimeError as exc:
            raise ApiError(409, "conflict", str(exc))
        audit(p, "twin.reconstruction_queued", rec)
        return JSONResponse(public(rec, store), status_code=202)

    @app.get("/v1/twins", tags=["twins"])
    def list_twins(case_ref: Optional[str] = Query(default=None), p: Principal = Depends(principal)):
        out = []
        for rec in store.list(p.tenant_id):
            if case_ref and rec["case_ref"] != case_ref:
                continue
            if not views.can_see_case(p, system.case(rec["case_ref"])):
                continue
            if not can_read(p, rec):
                continue
            out.append(public(rec, store))
        return {"twins": out}

    @app.get("/v1/twins/{twin_id}", tags=["twins"])
    def get_twin(twin_id: str, p: Principal = Depends(principal)):
        return public(twin_or_404(p, twin_id), store)

    @app.get("/v1/twins/{twin_id}/report", tags=["twins"])
    def report(twin_id: str, p: Principal = Depends(principal)):
        rec = twin_or_404(p, twin_id)
        f = store.file(twin_id, "twin.json")
        if rec["state"] != "done" or f is None:
            raise ApiError(404, "not_ready", f"the twin is {rec['state']}")
        audit(p, "twin.report_viewed", rec)
        return JSONResponse(json.loads(f.read_text()), headers={"Cache-Control": "private, no-store"})

    @app.get("/v1/twins/{twin_id}/files/{path:path}", tags=["twins"])
    def file(twin_id: str, path: str, p: Principal = Depends(principal)):
        rec = twin_or_404(p, twin_id)
        f = store.file(twin_id, path) if rec["state"] == "done" else None
        if f is None:
            raise ApiError(404, "not_found", "no such file of this twin")
        if f.suffix in (".glb", ".ply"):
            audit(p, "twin.model_downloaded", rec, file=path)
        return FileResponse(f, media_type=jobs.CONTENT_TYPES.get(f.suffix, "application/octet-stream"),
                            headers={"Cache-Control": "private, no-store"})

    @app.delete("/v1/twins/{twin_id}", tags=["twins"])
    def delete(twin_id: str, p: Principal = Depends(principal)):
        need_role(p, {Role.SURGEON.value}, "erasing a twin")
        rec = twin_in_scope(p, twin_id)   # erasure never depends on being allowed to read the twin
        try:
            store.delete(twin_id)
        except RuntimeError as exc:
            raise ApiError(409, "conflict", str(exc))
        audit(p, "twin.erased", rec, capture_id=rec.get("capture_id"))
        return {"twin_id": twin_id, "erased": True}

    return store
