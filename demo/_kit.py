"""Shared helpers for the demo unit tests (standard library only).

The tests drive the same supervisor calls the REST API and the chat use, on a simulated clock and an
in-memory store, with synthetic identifiers only.
"""

from __future__ import annotations

import itertools
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from plasticraft.domain import RunState  # noqa: E402
from plasticraft.system import PlastiCraft  # noqa: E402

S = RunState
_ids = itertools.count(1)

SURGEON, STAFF, RESEARCHER = "syn-surgeon-lin", "syn-staff-chen", "syn-researcher-he"


def system(sim_time: str = "2026-12-01T11:00:00+08:00", **kw) -> PlastiCraft:
    return PlastiCraft(sim_time=sim_time, **kw)


def create(sysm: PlastiCraft, token: str, body: dict, **kw) -> tuple[int, dict]:
    st, resp = sysm.supervisor.create_run(sysm.principal(token), body, **kw)
    return st, (resp.get("run") or resp)


def events(sysm: PlastiCraft, token: str, run: dict, evs: list[dict], *, revision: int | None = None):
    for ev in evs:
        ev.setdefault("event_id", f"EV-TEST-{next(_ids):05d}")
    rev = run["revision"] if revision is None else revision
    return sysm.supervisor.append_events(run["run_id"], sysm.principal(token), evs, expected_revision=rev)


def current(sysm: PlastiCraft, run_id: str) -> dict:
    return sysm.supervisor.public(sysm.store.get_run(run_id))


def packet(sysm: PlastiCraft, token: str, run: dict) -> dict:
    st, pkt = sysm.supervisor.review_packet(run["run_id"], sysm.principal(token))
    if st != 200:
        raise AssertionError(f"review packet refused: {st} {pkt}")
    return pkt


def approve(sysm: PlastiCraft, token: str, run: dict, **override) -> tuple[int, dict]:
    pkt = packet(sysm, SURGEON, run)
    body = {"decision": "approve", "revision": run["revision"], "digest": pkt["approval_digest"], **override}
    return sysm.supervisor.decide(run["run_id"], sysm.principal(token), body)


def outputs(sysm: PlastiCraft, run: dict, route: str, stage: str) -> dict:
    o = sysm.store.kv_get(f"out:{run['run_id']}:{route}:{stage}") or {}
    return o.get("output") or {}


def claims(run: dict, route: str | None = None, status: str | None = None) -> list[dict]:
    return [c for c in run.get("claims", []) if (route is None or c["route"] == route)
            and (status is None or c.get("status") == status)]
