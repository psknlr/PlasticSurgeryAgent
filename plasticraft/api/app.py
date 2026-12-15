"""REST API and web workspace.

    uvicorn plasticraft.api.app:app            # or: plasticraft serve

Authentication: ``Authorization: Bearer <token>``. Tokens are resolved by the identity service, which alone
decides role, tenant and case grants; role or tenant claims sent by a client are ignored and recorded.
The bundled directory has synthetic demo tokens (``GET /v1/directory`` while demo mode is on).

Behind a sign-in gateway (``PLASTICRAFT_GATEWAY_TOKEN`` set; deploy/cloudflare): every request must carry the
gateway's token (``X-PC-Gateway``) and every call that acts for someone the signed-in impf.ai account
(``X-PC-Account: usr_…``), which the gateway alone sets after asking the TaoChronos console who the session's cookie
belongs to. In demo mode a signed-in person still picks a synthetic identity; otherwise the account decides it, through
``PLASTICRAFT_ACCOUNTS`` (a JSON object, account → PlastiCraft user id), and the demo tokens are refused.

Everything a client can do goes through the supervisor's own checks: authorization and consent at creation and
before every round, budgets, the independent reviewer and the approval digest. The API adds no shortcuts.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import queue
import re
import time
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import Any, Optional

from fastapi import Body, Depends, FastAPI, Header, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .. import DISCLAIMER, __version__
from ..domain import ROUTE_ORDER, ROUTES, STATE_INFO, Principal, Role, RunState
from ..identity import AuthError
from ..retrieval.search import SearchScope
from ..synthetic.fixtures import render_record, retake_upload
from ..synthetic import faces, meshes
from . import twins as twin_api
from ..system import PlastiCraft, demo_mode
from ..util import Clock, LiveClock, SimClock, parse_ts
from . import views
from .seed import DEMO_END, seed_demo

S = RunState
STATIC = os.path.join(os.path.dirname(__file__), "static")
STAFF = {Role.SURGEON.value, Role.FOLLOWUP_STAFF.value, Role.RESEARCHER.value, Role.QUALITY_OPS.value,
         Role.TRAINEE.value}
CLINICAL = {Role.SURGEON.value, Role.FOLLOWUP_STAFF.value}
AUDIT_ROLES = {Role.SURGEON.value, Role.QUALITY_OPS.value}


ACCOUNT_RE = re.compile(r"usr_[0-9a-z]{26}")  # a TaoChronos account id, as the console's /auth/me gives it


def gateway_settings(token: Optional[str] = None,
                     accounts: Optional[dict[str, str]] = None) -> tuple[Optional[str], dict[str, str]]:
    """The sign-in gateway's token and the accounts' identities, from the arguments or the environment.

    No token: no gateway (the API's own bearer tokens, as in development). A token too short to be secret, or an
    accounts map that is not ``{"usr_…": "<user id>"}``, stops the server from starting rather than run half-guarded."""
    if token is None:
        token = os.environ.get("PLASTICRAFT_GATEWAY_TOKEN", "").strip() or None
    if token is not None and len(token) < 32:
        raise ValueError("PLASTICRAFT_GATEWAY_TOKEN must be at least 32 characters")
    if accounts is None:
        raw = os.environ.get("PLASTICRAFT_ACCOUNTS", "").strip()
        accounts = json.loads(raw) if raw else {}
    if not isinstance(accounts, dict) or not all(
            isinstance(k, str) and ACCOUNT_RE.fullmatch(k) and isinstance(v, str) and v for k, v in accounts.items()):
        raise ValueError('PLASTICRAFT_ACCOUNTS must be a JSON object {"usr_…": "<PlastiCraft user id>"}')
    return token, dict(accounts)


class GatewayOnly:
    """ASGI middleware: answer only requests that carry the gateway's token (``X-PC-Gateway``), compared in constant
    time. The gateway (deploy/cloudflare) starts this server with the token and is the only thing that can reach it; the
    check keeps it so if the server is ever exposed by mistake."""

    def __init__(self, app: Any, token: str):
        self.app, self.token = app, token.encode()

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] == "http":
            got = next((v for k, v in scope.get("headers") or [] if k == b"x-pc-gateway"), b"")
            if not hmac.compare_digest(got, self.token):
                body = json.dumps({"error": "gateway", "reason": "this server answers its sign-in gateway only"}).encode()
                await send({"type": "http.response.start", "status": 403,
                            "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store"),
                                        (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)


class ApiError(Exception):
    def __init__(self, status: int, error: str, reason: str = "", **extra: Any):
        self.status, self.body = status, {"error": error, **({"reason": reason} if reason else {}), **extra}


def create_app(*, db_path: Optional[str] = None, sim_time: Optional[str] = None, seed: bool = True,
               system: Optional[PlastiCraft] = None, gateway_token: Optional[str] = None,
               accounts: Optional[dict[str, str]] = None, twin_store: Optional[Any] = None) -> FastAPI:
    gateway, account_users = gateway_settings(gateway_token, accounts)
    owns_system = system is None
    demo = demo_mode()
    if system is None:
        clock = LiveClock(sim_time or DEMO_END) if demo else Clock()
        system = PlastiCraft.from_environment(db_path=db_path or os.environ.get("PLASTICRAFT_DB", ":memory:"),
                                              clock=clock, include_fixtures=demo)
        if (demo and seed and sim_time is None and system.supervisor.planner.name == "rules"
                and system.supervisor.draft_model.name == "offline-draft"):
            seed_demo(system)
    sysm = system

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def tick_loop():  # deliver overdue escalations to the backup even when nobody is clicking
            while True:
                await asyncio.sleep(10)
                try:
                    await asyncio.to_thread(sysm.escalations.tick)
                    await asyncio.to_thread(sysm.approvals.dispatch)
                except Exception:
                    logging.getLogger(__name__).exception("Background delivery check failed")
                try:
                    await asyncio.to_thread(_app.state.twins.purge_expired)
                except Exception:
                    logging.getLogger(__name__).exception("Temporary twin cleanup failed")
        task = asyncio.create_task(tick_loop())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if owns_system:  # a system passed in by the caller stays the caller's to close
                sysm.close()

    app = FastAPI(title="PlastiCraft API", version=__version__, lifespan=lifespan,
                  description="Supervised multimodal agents for plastic and reconstructive surgery. " + DISCLAIMER)
    app.state.system = sysm
    app.state.gateway = bool(gateway)
    if gateway:
        app.add_middleware(GatewayOnly, token=gateway)

    # -- errors and auth ---------------------------------------------------------------------------------------
    @app.exception_handler(ApiError)
    async def _api_error(_req: Request, exc: ApiError):
        return JSONResponse(exc.body, status_code=exc.status)

    def principal(request: Request, authorization: Optional[str] = Header(default=None),
                  x_pc_account: Optional[str] = Header(default=None)) -> Principal:
        if gateway:
            account = x_pc_account if x_pc_account and ACCOUNT_RE.fullmatch(x_pc_account) else None
            if account is None:
                raise ApiError(401, "sign_in", "sign in with your impf.ai account")
            request.state.account = account
            if not demo:  # the account decides who this is; demo tokens mean nothing here
                user_id = account_users.get(account)
                p = sysm.identity.user(user_id) if user_id else None
                if p is None or not sysm.identity.is_active(p.user_id):
                    raise ApiError(403, "no_role", "this account has no PlastiCraft role here; ask an administrator")
                return replace(p, purposes=list(p.purposes), case_grants=list(p.case_grants))
        if not demo:
            raise ApiError(403, "gateway_required", "synthetic bearer identities are disabled")
        if not authorization or not authorization.lower().startswith("bearer "):
            raise ApiError(401, "unauthenticated", "send Authorization: Bearer <token>")
        try:
            return sysm.identity.resolve(authorization.split(None, 1)[1].strip())
        except AuthError as exc:
            raise ApiError(401, "unauthenticated", str(exc))

    def out(status: int, body: Any) -> JSONResponse:
        return JSONResponse(body, status_code=status)

    def need_role(p: Principal, roles: set[str], what: str) -> None:
        if p.role not in roles:
            raise ApiError(403, "forbidden", f"{what} is not available to the {p.role} role")

    def case_or_404(p: Principal, ref: str) -> dict:
        case = sysm.case(ref)
        if not views.can_see_case(p, case):
            raise ApiError(404, "not_found", "case not found or not accessible")
        return case

    def run_or_404(p: Principal, run_id: str) -> dict:
        run = sysm.store.get_run(run_id)
        if run is None or run["tenant_id"] != p.tenant_id or not views.can_see_case(p, sysm.case(run["case_ref"])):
            raise ApiError(404, "not_found", "run not found or not accessible")
        return run

    # -- service ------------------------------------------------------------------------------------------------
    @app.get("/v1/healthz", tags=["service"])
    def healthz():
        reg = sysm.registry
        problems = getattr(reg, "lock_problems", {})
        tests = getattr(reg, "self_test_results", {})
        return {"status": "ok", "version": __version__, "time": sysm.clock.now_str(),
                "tools": {"registered": len(reg.names()), "enabled": sum(reg.is_enabled(n) for n in reg.names()),
                          "self_tests_passed": sum(1 for v in tests.values() if v.get("ok")),
                          "lockfile_problems": problems},
                "planner": getattr(sysm.supervisor.planner, "name", "rules"),
                "draft_model": getattr(sysm.supervisor.draft_model, "name", "offline"),
                "models": sysm.supervisor.models, "synthetic_fixtures": sysm.include_fixtures,
                "demo_mode": demo, "sign_in": "impf.ai" if gateway else None, "disclaimer": DISCLAIMER}

    @app.get("/v1/whoami", tags=["service"])
    def whoami(request: Request, p: Principal = Depends(principal)):
        return {**p.to_public(), "case_grants": p.case_grants, "environment": sysm.identity.environment(p.tenant_id),
                "account": getattr(request.state, "account", None)}

    @app.get("/v1/directory", tags=["service"])
    def directory():
        if not demo:
            raise ApiError(404, "not_found")
        return {"note": "Synthetic demo identities. In production the identity provider issues tokens.",
                "users": sysm.identity.directory()}

    @app.get("/v1/meta", tags=["service"])
    def meta():
        return {"routes": {r: {k: ROUTES[r][k] for k in ("name", "agent", "group", "review", "prevent", "purposes",
                                                         "tools")} for r in ROUTE_ORDER},
                "states": STATE_INFO, "limits": sysm.supervisor.limits.to_dict(), "version": __version__,
                "thresholds": {"ectropion_review_mm": meshes.ECTROPION_THRESHOLD_MM,
                               "flap_capillary_refill_s": [1.0, 3.0]},
                "disclaimer": DISCLAIMER}

    @app.get("/v1/clock", tags=["service"])
    def get_clock():
        return {"now": sysm.clock.now_str(), "simulated": isinstance(sysm.clock, SimClock)}

    @app.post("/v1/clock", tags=["service"])
    def set_clock(body: dict = Body(...), p: Principal = Depends(principal)):
        if not demo or not isinstance(sysm.clock, SimClock):
            raise ApiError(404, "not_found")
        need_role(p, {Role.SURGEON.value, Role.QUALITY_OPS.value}, "moving the simulated clock")
        mins = float(body.get("advance_minutes", 0))
        if not 0 < mins <= 24 * 60:
            raise ApiError(400, "invalid", "advance_minutes must be between 0 and 1440")
        sysm.clock.advance(minutes=mins)
        changed = sysm.escalations.tick()
        sysm.store.audit(action="clock.advanced", actor=p.user_id, tenant_id=p.tenant_id, detail={"minutes": mins})
        return {"now": sysm.clock.now_str(), "escalations_moved_to_backup": [e["escalation_id"] for e in changed
                                            if e["state"] == "backup_notified"]}

    # -- cases and records --------------------------------------------------------------------------------------
    @app.get("/v1/cases", tags=["cases"])
    def list_cases(p: Principal = Depends(principal)):
        rows = []
        for case in sysm.cases(p):
            runs = [r for r in sysm.store.list_runs(case_ref=case["case_ref"], tenant_id=p.tenant_id, limit=20)]
            rows.append(views.case_summary(case, [views.run_row(r, p) for r in runs] if not views.is_patient(p)
                                           else None))
        return {"cases": rows}

    @app.get("/v1/cases/{case_ref}", tags=["cases"])
    def get_case(case_ref: str, p: Principal = Depends(principal)):
        case = case_or_404(p, case_ref)
        recs = sysm.case_records(case_ref)
        body = views.case_summary(case)
        if views.is_patient(p):
            body["records"] = [views.record_meta(r) for r in recs if r.get("kind") in ("photo", "questionnaire",
                                                                                      "patient_report")]
        else:
            body["records"] = [views.record_meta(r) for r in recs if r.get("tenant_id") == p.tenant_id]
        return body

    @app.get("/v1/records/{ref}", tags=["cases"])
    def get_record(ref: str, p: Principal = Depends(principal)):
        rec = sysm.record(ref)
        if rec is None or rec.get("tenant_id") != p.tenant_id:
            raise ApiError(404, "not_found")
        case_or_404(p, rec["case_ref"])
        return views.record_meta(rec, include_payload=not views.is_patient(p))

    @app.get("/v1/assets/{ref}.svg", tags=["cases"])
    def asset_svg(ref: str, frame: Optional[int] = None, p: Principal = Depends(principal)):
        rec = sysm.record(ref)
        if rec is None or rec.get("tenant_id") != p.tenant_id:
            raise ApiError(404, "not_found")
        case_or_404(p, rec["case_ref"])
        if rec.get("identifiable") and p.role == Role.RESEARCHER.value and not p.can_view_originals:
            raise ApiError(403, "forbidden", "researchers see de-identified data only")
        svg = render_record(rec, frame=frame)
        if svg is None:
            raise ApiError(404, "no_image", "this record has no pixels")
        sysm.store.audit(action="asset.viewed", actor=p.user_id, tenant_id=p.tenant_id, case_ref=rec["case_ref"],
                         detail={"ref": ref})
        return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": "private, max-age=60"})

    # -- runs ---------------------------------------------------------------------------------------------------
    @app.post("/v1/runs", tags=["runs"], status_code=201)
    def create_run(body: dict = Body(...), p: Principal = Depends(principal),
                   idempotency_key: Optional[str] = Header(default=None)):
        st, resp = sysm.supervisor.create_run(p, body, idempotency_key=idempotency_key)
        run = resp.get("run")
        if run and views.is_patient(p):
            resp = {"run": views.patient_view(sysm.store.get_run(run["run_id"]) or run)}
        return out(st, resp)

    @app.get("/v1/runs", tags=["runs"])
    def list_runs(case_ref: Optional[str] = None, state: Optional[str] = None, limit: int = Query(50, le=200),
                  p: Principal = Depends(principal)):
        rows = []
        for r in sysm.store.list_runs(case_ref=case_ref, tenant_id=p.tenant_id, limit=limit):
            if not views.can_see_case(p, sysm.case(r["case_ref"])):
                continue
            if state and r["state"] != state:
                continue
            rows.append(views.run_row(r, p))
        return {"runs": rows}

    @app.get("/v1/runs/{run_id}", tags=["runs"])
    def get_run(run_id: str, p: Principal = Depends(principal)):
        run = run_or_404(p, run_id)
        return views.run_view(run, p, sysm.supervisor.public(run))

    @app.post("/v1/runs/{run_id}/events", tags=["runs"])
    def append_events(run_id: str, body: dict = Body(...), p: Principal = Depends(principal),
                      if_match: Optional[str] = Header(default=None)):
        run_or_404(p, run_id)
        events = body.get("events") or ([body["event"]] if body.get("event") else [])
        rev = body.get("expected_revision")
        if rev is None and if_match:
            rev = int(if_match.strip('"W/ '))
        st, resp = sysm.supervisor.append_events(run_id, p, events, expected_revision=rev)
        if views.is_patient(p) and resp.get("run"):
            resp["run"] = views.patient_view(sysm.store.get_run(run_id))
        return out(st, resp)

    @app.post("/v1/runs/{run_id}/advance", tags=["runs"])
    def advance(run_id: str, p: Principal = Depends(principal)):
        need_role(p, CLINICAL | {Role.RESEARCHER.value}, "advancing a run")
        run_or_404(p, run_id)
        return {"run": sysm.supervisor.public(sysm.supervisor.advance(run_id))}

    @app.get("/v1/runs/{run_id}/results", tags=["runs"])
    def results(run_id: str, p: Principal = Depends(principal)):
        need_role(p, STAFF, "intermediate results")
        run_or_404(p, run_id)
        return sysm.supervisor.results(run_id)

    @app.get("/v1/runs/{run_id}/review", tags=["review"])
    def review_packet(run_id: str, p: Principal = Depends(principal)):
        run_or_404(p, run_id)
        st, pkt = sysm.supervisor.review_packet(run_id, p)
        return out(st, pkt)

    @app.post("/v1/runs/{run_id}/decisions", tags=["review"])
    def decide(run_id: str, body: dict = Body(...), p: Principal = Depends(principal)):
        run_or_404(p, run_id)
        st, resp = sysm.supervisor.decide(run_id, p, body)
        return out(st, resp)

    @app.get("/v1/runs/{run_id}/audit", tags=["review"])
    def audit(run_id: str, p: Principal = Depends(principal)):
        need_role(p, AUDIT_ROLES | {Role.FOLLOWUP_STAFF.value}, "the audit trail")
        run_or_404(p, run_id)
        return {"audit": sysm.store.audit_for(run_id=run_id), "checkpoints": sysm.store.checkpoints(run_id),
                "events": sysm.store.events_for(run_id)}

    @app.get("/v1/runs/{run_id}/outbox", tags=["review"])
    def outbox(run_id: str, p: Principal = Depends(principal)):
        need_role(p, STAFF, "the outbox")
        run_or_404(p, run_id)
        return {"outbox": sysm.store.outbox_for(run_id), "receipts": sysm.store.receipts_for(run_id)}

    @app.get("/v1/artifacts/{artifact_id}", tags=["runs"])
    def artifact(artifact_id: str, p: Principal = Depends(principal)):
        """Tool artifacts (surface meshes, motion series) for the workspace's 3D and trajectory views."""
        need_role(p, STAFF, "tool artifacts")
        a = sysm.supervisor.get_artifact(artifact_id, p)
        if a is None:
            raise ApiError(404, "not_found")
        run_or_404(p, a["run_id"])
        if a.get("purged"):
            raise ApiError(410, "gone", "consent withdrawn; the artifact was deleted")
        if p.role == Role.RESEARCHER.value and not p.can_view_originals and a.get("kind") == "mesh":
            raise ApiError(403, "forbidden", "surface meshes are identifiable; researchers see de-identified data")
        return {k: a.get(k) for k in ("artifact_id", "kind", "run_id", "case_ref", "route", "revision", "data")}

    @app.get("/v1/runs/{run_id}/previews/{variant_id}.svg", tags=["runs"])
    def preview_svg(run_id: str, variant_id: str, p: Principal = Depends(principal)):
        with sysm.store.run_lock(run_id):
            return render_preview(run_id, variant_id, p)

    def render_preview(run_id: str, variant_id: str, p: Principal):
        run = run_or_404(p, run_id)
        if run["state"] in (S.REJECTED.value, S.CANCELLED.value, S.ESCALATE.value):
            raise ApiError(410, "gone", "preview unavailable")
        if run.get("preview_revoked_at") or not sysm.policy.consent_ok(sysm.case(run["case_ref"]), "image_generation")[0]:
            raise ApiError(410, "gone", "preview consent withdrawn")
        if sysm.escalations.for_case(p.tenant_id, run["case_ref"]):
            raise ApiError(409, "active_escalation")
        gen = (sysm.store.kv_get(f"out:{run_id}:R7:generate") or {})
        if gen.get("purged"):
            raise ApiError(410, "gone", "consent withdrawn; previews were deleted")
        output = gen.get("output") or {}
        var = next((v for v in output.get("variants", []) if v["variant_id"] == variant_id), None)
        if var is None:
            raise ApiError(404, "not_found")
        if views.is_patient(p):
            doc = (run.get("draft") or {}).get("patient") or {}
            shown = {v for para in doc.get("paragraphs", []) for v in (para.get("previews") or [])}
            if run["state"] != S.RELEASED.value or variant_id not in shown:
                raise ApiError(404, "not_found")
        rec = sysm.record(output["ref"])
        # Keep original pixels outside the confirmed polygon. Add the mandatory label last.
        original = render_record(rec)
        changed = render_record(rec, params_override=var["params"])
        polygon = (output.get("region") or {}).get("polygon")
        if not original or not changed or not polygon:
            raise ApiError(409, "missing_preview_region")
        points = " ".join(f"{float(x)},{float(y)}" for x, y in polygon)
        # Only embed the changed body. It shares the original renderer's gradients and clip definitions.
        body = changed.split("</defs>", 1)[1].rsplit("</svg>", 1)[0]
        svg = (original.rsplit("</svg>", 1)[0]
               + f'<defs><clipPath id="approved-zone"><polygon points="{points}"/></clipPath></defs>'
               + f'<g clip-path="url(#approved-zone)">{body}</g>'
               + faces.preview_watermark(var["label"]) + "</svg>")
        return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": "no-store"})

    @app.get("/v1/runs/{run_id}/stream", tags=["runs"])
    async def run_stream(run_id: str, request: Request, p: Principal = Depends(principal),
                         last_event_id: Optional[str] = Header(default=None), follow: bool = True):
        """Server-sent events for one run. ``follow=false`` replays the backlog and closes (for polling clients)."""
        run_or_404(p, run_id)
        return _sse(request, run_id, int(last_event_id or 0), p, follow)

    @app.get("/v1/stream", tags=["runs"])
    async def tenant_stream(request: Request, p: Principal = Depends(principal), follow: bool = True):
        need_role(p, STAFF, "the live event stream")
        return _sse(request, None, 0, p, follow)

    def _visible_event(ev: dict, p: Principal, cache: dict) -> bool:
        rid = ev.get("run_id")
        if rid is None:
            return False
        if rid not in cache:
            r = sysm.store.get_run(rid)
            cache[rid] = bool(r and r["tenant_id"] == p.tenant_id and views.can_see_case(p, sysm.case(r["case_ref"])))
        return cache[rid]

    def _sse(request: Request, run_id: Optional[str], after: int, p: Principal,
             follow: bool = True) -> StreamingResponse:
        q = sysm.bus.subscribe(run_id)
        patient = views.is_patient(p)
        cache: dict = {}

        def fmt(ev: dict) -> str:
            data = ev if not patient else {"seq": ev["seq"], "run_id": ev["run_id"], "type": ev["type"],
                                           "data": {"state": ev["data"].get("state") or ev["data"].get("to")}}
            return f"id: {ev['seq']}\nevent: {ev['type']}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

        async def gen():
            try:
                yield "retry: 2000\n\n"
                for ev in sysm.bus.recent(run_id, after=after):
                    if patient and ev["type"] not in ("run.state", "run.saved"):
                        continue
                    if _visible_event(ev, p, cache):
                        yield fmt(ev)
                if not follow:
                    return
                last = time.monotonic()
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        ev = q.get_nowait()
                    except queue.Empty:
                        await asyncio.sleep(0.2)
                        if time.monotonic() - last > 15:
                            last = time.monotonic()
                            yield ": keep-alive\n\n"
                        continue
                    if patient and ev["type"] not in ("run.state", "run.saved"):
                        continue
                    if _visible_event(ev, p, cache):
                        yield fmt(ev)
            finally:
                sysm.bus.unsubscribe(run_id, q)

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    # -- task envelopes (integration API) ---------------------------------------------------------------------------
    @app.post("/v1/tasks", tags=["integration"], status_code=201)
    def submit_task(body: dict = Body(...), p: Principal = Depends(principal)):
        need_role(p, CLINICAL | {Role.RESEARCHER.value}, "task envelopes")
        st, resp = sysm.supervisor.submit_task(p, body)
        return out(st, resp)

    @app.post("/v1/tasks/{task_id}/calls", tags=["integration"])
    def task_call(task_id: str, body: dict = Body(...), p: Principal = Depends(principal),
                  x_task_token: Optional[str] = Header(default=None)):
        token = body.get("token")
        if token is None and x_task_token:
            try:
                token = json.loads(x_task_token)
            except ValueError:
                raise ApiError(400, "invalid_token", "X-Task-Token must be the JSON token returned with the task")
        st, resp = sysm.supervisor.task_call(p, task_id, str(body.get("tool", "")), body.get("inputs") or {},
                                             token or {})
        return out(st, resp)

    @app.post("/v1/tasks/{task_id}/results", tags=["integration"])
    def task_result(task_id: str, body: dict = Body(...), p: Principal = Depends(principal)):
        st, resp = sysm.supervisor.submit_task_result(p, task_id, body)
        return out(st, resp)

    # -- conversations ----------------------------------------------------------------------------------------------
    @app.post("/v1/conversations", tags=["conversations"], status_code=201)
    def start_conversation(body: dict = Body(default={}), p: Principal = Depends(principal)):
        st, resp = sysm.conversations.start(p, case_ref=body.get("case_ref"), lang=body.get("lang"),
                                            run_id=body.get("run_id"))
        return out(st, resp)

    @app.get("/v1/conversations/{conversation_id}", tags=["conversations"])
    def get_conversation(conversation_id: str, p: Principal = Depends(principal)):
        st, resp = sysm.conversations.get(conversation_id, p)
        return out(st, resp)

    @app.post("/v1/conversations/{conversation_id}/messages", tags=["conversations"])
    def send_message(conversation_id: str, body: dict = Body(...), p: Principal = Depends(principal)):
        st, resp = sysm.conversations.send(conversation_id, p, str(body.get("text", "")),
                                           client_message_id=body.get("client_message_id"))
        return out(st, resp)

    # -- escalations ------------------------------------------------------------------------------------------------
    @app.get("/v1/escalations", tags=["escalations"])
    def list_escalations(open_only: bool = True, p: Principal = Depends(principal)):
        rows = []
        for e in sysm.store.list_escalations(p.tenant_id, open_only=open_only):
            if views.is_patient(p) and not views.can_see_case(p, sysm.case(e["case_ref"])):
                continue
            if p.role in (Role.RESEARCHER.value, Role.TRAINEE.value):
                continue
            rows.append(views.escalation_view(e, p))
        return {"escalations": rows, "now": sysm.clock.now_str()}

    @app.post("/v1/escalations/{escalation_id}/acknowledge", tags=["escalations"])
    def acknowledge(escalation_id: str, p: Principal = Depends(principal)):
        st, resp = sysm.escalations.acknowledge(escalation_id, p)
        return out(st, resp)

    @app.post("/v1/escalations/{escalation_id}/resolve", tags=["escalations"])
    def resolve(escalation_id: str, body: dict = Body(...), p: Principal = Depends(principal)):
        st, resp = sysm.escalations.resolve(escalation_id, p, str(body.get("resolution", "")))
        return out(st, resp)

    # -- knowledge --------------------------------------------------------------------------------------------------
    @app.get("/v1/knowledge/search", tags=["knowledge"])
    def knowledge_search(q: str, purpose: Optional[str] = None, lang: Optional[str] = None,
                         p: Principal = Depends(principal)):
        purpose = purpose or ("patient_education" if views.is_patient(p) else
                              "research" if p.role == Role.RESEARCHER.value else
                              "teaching" if p.role == Role.TRAINEE.value else "followup")
        if purpose not in p.purposes and not (views.is_patient(p) and purpose == "patient_education"):
            raise ApiError(403, "forbidden", f"purpose '{purpose}' not permitted for this user")
        indexes = ["literature", "policy"] if views.is_patient(p) else ["literature", "policy", "approved_cases"]
        scope = SearchScope(tenant_id=p.tenant_id, purpose=purpose, as_of=sysm.clock.now_str(), indexes=indexes,
                            lang=lang or "en")
        res = sysm.kb.search(q[:500], scope, max_rewrites=2, top_n=6)
        return {k: res.get(k) for k in ("supporting", "contrary", "insufficient", "missing", "rewrites", "untrusted",
                                        "stats")}

    @app.get("/v1/knowledge/graph", tags=["knowledge"])
    def knowledge_graph(concept: Optional[str] = None, depth: int = Query(1, ge=1, le=2),
                        p: Principal = Depends(principal)):
        need_role(p, STAFF, "the knowledge graph")
        return sysm.kg.query(concept, depth=depth) if concept else sysm.kg.to_graph()

    # -- tools, pathways, scenarios, metrics ----------------------------------------------------------------------
    @app.get("/v1/tools", tags=["tools"])
    def tools(p: Principal = Depends(principal)):
        need_role(p, STAFF, "the tool registry")
        tests = getattr(sysm.registry, "self_test_results", {})
        rows = []
        for row in sysm.registry.table():
            row = {k: v for k, v in row.items() if k not in ("input_schema", "output_schema")}
            row["self_test"] = tests.get(row["name"], {})
            rows.append(row)
        return {"tools": rows, "lockfile_problems": getattr(sysm.registry, "lock_problems", {})}

    @app.get("/v1/tools/{name}", tags=["tools"])
    def tool(name: str, p: Principal = Depends(principal)):
        need_role(p, STAFF, "the tool registry")
        spec = sysm.registry.get(name)
        if spec is None:
            raise ApiError(404, "not_found")
        return {**spec.describe(), "status": sysm.registry.status(name), "source_digest": spec.source_digest()}

    @app.get("/v1/pathways", tags=["pathways"])
    def pathways(p: Principal = Depends(principal)):
        return sysm.pathways(p.tenant_id)

    @app.put("/v1/pathways/{route}", tags=["pathways"])
    def set_pathway(route: str, body: dict = Body(...), p: Principal = Depends(principal)):
        st, resp = sysm.set_pathway(p, route, str(body.get("status", "")), str(body.get("reason", "")))
        return out(st, resp)

    @app.get("/v1/scenarios", tags=["scenarios"])
    def scenarios():
        from ..scenarios import SCENARIOS
        return {"scenarios": [{"name": s.name, "title": s.title, "pathway": s.pathway, "tags": list(s.tags),
                               "summary": " ".join(s.summary.split())} for s in SCENARIOS.values()]}

    @app.post("/v1/scenarios/{name}/run", tags=["scenarios"])
    def run_scenario(name: str):
        """Runs one acceptance scenario in its own fresh, in-memory system (never against live data)."""
        from ..scenarios import SCENARIOS, run_scenario as _run
        if not demo:
            raise ApiError(404, "not_found")
        if name not in SCENARIOS:
            raise ApiError(404, "not_found")
        return _run(name)

    @app.post("/v1/demo/capture", tags=["service"])
    def demo_capture(body: dict = Body(...), p: Principal = Depends(principal)):
        """Demo ward camera: returns a synthetic scaled retake of ``replaces`` as a ``data`` event body.

        The client posts it to ``/v1/runs/{id}/events`` like any capture device would; nothing is stored here.
        """
        if not demo:
            raise ApiError(404, "not_found")
        need_role(p, CLINICAL, "the demo capture device")
        base = sysm.record(str(body.get("replaces", "")))
        if base is None or base.get("tenant_id") != p.tenant_id or base.get("kind") != "photo":
            raise ApiError(404, "not_found", "no photograph to retake")
        case_or_404(p, base["case_ref"])
        return {"event": {"type": "data", "payload": retake_upload(base, now=sysm.clock.now_str())},
                "note": "Synthetic capture for the demo; post it to the run's events endpoint."}

    @app.get("/v1/metrics", tags=["service"])
    def metrics(p: Principal = Depends(principal)):
        need_role(p, AUDIT_ROLES | {Role.RESEARCHER.value}, "service metrics")
        runs = sysm.store.list_runs(tenant_id=p.tenant_id, limit=200)
        by_state: dict[str, int] = {}
        calls = rounds = removed = proposed = 0
        for r in runs:
            by_state[r["state"]] = by_state.get(r["state"], 0) + 1
            used = (r.get("budget") or {}).get("used") or {}
            calls += used.get("calls", 0)
            rounds += used.get("rounds", 0)
            rev = r.get("review") or {}
            removed += len(rev.get("removed") or [])
            proposed += len(rev.get("verdicts") or {})
        escs = sysm.store.list_escalations(p.tenant_id)
        ack = []
        for e in escs:
            if e.get("acknowledged_at"):
                ack.append((parse_ts(e["acknowledged_at"]) - parse_ts(e["created_at"])).total_seconds() / 60)
        tool_ms: dict[str, list[float]] = {}
        for m in sysm.store.metrics():
            if m["metric"].startswith("tool_ms:"):
                tool_ms.setdefault(m["metric"][8:], []).append(m["value"])
        return {"runs": len(runs), "runs_by_state": by_state, "tool_calls": calls, "rounds": rounds,
                "claims_reviewed": proposed, "claims_removed_by_reviewer": removed,
                "escalations": {"total": len(escs), "open": sum(1 for e in escs if e["state"] != "resolved"),
                                "median_minutes_to_acknowledge": sorted(ack)[len(ack) // 2] if ack else None},
                "tool_latency_ms": {k: {"n": len(v), "median": sorted(v)[len(v) // 2]} for k, v in
                                    sorted(tool_ms.items())}}

    # -- 3D twins from phone photographs (plasticraft/api/twins.py) -------------------------------------------------
    store = twin_api.mount(app, system=sysm, principal=principal, need_role=need_role, case_or_404=case_or_404,
                           error=ApiError, demo_mode=lambda: demo, store=twin_store)
    if owns_system and seed and sim_time is None and demo and not store.list("SYN-LAB"):
        twin_api.seed_demo_twin(store, tenant_id="SYN-LAB", case_ref="SYN-01", created_by="plasticraft-bench",
                                now=sysm.clock.now_str())

    # -- web workspace ----------------------------------------------------------------------------------------------
    if os.path.isfile(os.path.join(STATIC, "index.html")):
        app.mount("/static", StaticFiles(directory=STATIC), name="static")

        # The workspace's page. /workspace is its address behind the Cloudflare Worker, which serves the public capture
        # page at / (deploy/cloudflare); here both answer it, so the sign-in page's link works in either place.
        @app.get("/", include_in_schema=False)
        @app.get("/workspace", include_in_schema=False)
        def index():
            return FileResponse(os.path.join(STATIC, "index.html"), headers={"Cache-Control": "no-store"})

        @app.get("/signin", include_in_schema=False)
        def signin_page():  # the account pages' /auth/… calls are the gateway's (deploy/cloudflare); here none answer
            return FileResponse(os.path.join(STATIC, "signin.html"), headers={"Cache-Control": "no-store"})

    return app


_APP: Optional[FastAPI] = None


def __getattr__(name: str) -> Any:
    """``uvicorn plasticraft.api.app:app`` builds the default (seeded, in-memory) app on first access."""
    global _APP
    if name == "app":
        if _APP is None:
            _APP = create_app()
        return _APP
    raise AttributeError(name)
