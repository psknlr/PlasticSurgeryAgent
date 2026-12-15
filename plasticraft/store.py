"""Persistence: an event-sourced SQLite store (stand-in for PostgreSQL).

* ``runs``         materialised run state with optimistic concurrency (``version``)
* ``events``       append-only, deduplicated by ``event_id``
* ``checkpoints``  saved after each material action; resume restarts at the last valid one
* ``outbox``       transactional outbox, committed together with approvals
* ``receipts``     one receipt per idempotency key (duplicates never produce a second)
* ``audit``        coded identifiers only; no names or free-text clinical content
* ``escalations``, ``conversations``, ``case_records`` (runtime records), ``kv``, ``metrics``

The schema is deliberately portable to PostgreSQL (TEXT/INTEGER + JSON payloads).
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
import threading
from typing import Any, Iterator, Optional

from .util import Clock, canonical_json, digest, dumps

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, case_ref TEXT NOT NULL,
  state TEXT NOT NULL, revision INTEGER NOT NULL, version INTEGER NOT NULL,
  idempotency_key TEXT UNIQUE, created_by TEXT, data TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS runs_case ON runs(case_ref);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, run_id TEXT,
  type TEXT NOT NULL, actor TEXT, revision INTEGER, payload TEXT, result TEXT,
  created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_run ON events(run_id);
CREATE TABLE IF NOT EXISTS checkpoints (
  run_id TEXT NOT NULL, step INTEGER NOT NULL, node TEXT, digest TEXT, data TEXT,
  created_at TEXT NOT NULL, PRIMARY KEY (run_id, step));
CREATE TABLE IF NOT EXISTS outbox (
  outbox_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, run_id TEXT,
  destination TEXT NOT NULL, payload TEXT, payload_digest TEXT, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT);
CREATE TABLE IF NOT EXISTS receipts (
  receipt_id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, outbox_id TEXT,
  run_id TEXT, destination TEXT, status TEXT, data TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, tenant_id TEXT, actor TEXT,
  action TEXT NOT NULL, run_id TEXT, case_ref TEXT, detail TEXT, digest TEXT);
CREATE INDEX IF NOT EXISTS audit_run ON audit(run_id);
CREATE TABLE IF NOT EXISTS escalations (
  escalation_id TEXT PRIMARY KEY, run_id TEXT, case_ref TEXT, tenant_id TEXT,
  state TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations (
  conversation_id TEXT PRIMARY KEY, user_id TEXT, case_ref TEXT, data TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS case_records (
  ref TEXT PRIMARY KEY, case_ref TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS case_records_case ON case_records(case_ref);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS metrics (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, route TEXT, metric TEXT,
  value REAL, at TEXT);
CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY, scope TEXT, response TEXT, created_at TEXT NOT NULL);
"""


class ConcurrencyError(Exception):
    """Raised when a run was modified concurrently (optimistic lock failure)."""


class Store:
    def __init__(self, path: str = ":memory:", clock: Optional[Clock] = None):
        self.path = path
        self.clock = clock or Clock()
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        if path != ":memory:":
            self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(SCHEMA)
        self._in_tx = 0
        self._run_locks: dict[str, threading.RLock] = {}

    # -- transactions -----------------------------------------------------------------------
    @contextlib.contextmanager
    def transaction(self) -> Iterator[None]:
        with self._lock:
            outer = self._in_tx == 0
            if outer:
                self._conn.execute("BEGIN IMMEDIATE")
            self._in_tx += 1
            try:
                yield
            except BaseException:
                self._in_tx -= 1
                if outer:
                    self._conn.execute("ROLLBACK")
                raise
            else:
                self._in_tx -= 1
                if outer:
                    self._conn.execute("COMMIT")

    def run_lock(self, run_id: str) -> threading.RLock:
        # Sibling tasks must serialize authorization, merge and approval on the same case.
        rows = self._q("SELECT tenant_id,case_ref FROM runs WHERE run_id=?", (run_id,))
        if rows:
            return self.case_lock(rows[0]["tenant_id"], rows[0]["case_ref"])
        return self.case_lock("unbound", run_id)

    def case_lock(self, tenant: str, case_ref: str) -> threading.RLock:
        run_id = canonical_json([tenant, case_ref])
        with self._lock:
            lock = self._run_locks.get(run_id)
            if lock is None:
                lock = self._run_locks[run_id] = threading.RLock()
            return lock

    def _now(self) -> str:
        return self.clock.now_str()

    def _q(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            return list(self._conn.execute(sql, params))

    def _x(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            return self._conn.execute(sql, params)

    # -- runs -------------------------------------------------------------------------------
    def insert_run(self, run: dict, idempotency_key: Optional[str]) -> None:
        now = self._now()
        run["_version"] = 1
        self._x("INSERT INTO runs (run_id, tenant_id, case_ref, state, revision, version, "
                "idempotency_key, created_by, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (run["run_id"], run["tenant_id"], run["case_ref"], run["state"], run["revision"], 1,
                 idempotency_key, run.get("created_by"), dumps(run), now, now))

    def get_run(self, run_id: str) -> Optional[dict]:
        rows = self._q("SELECT data, version FROM runs WHERE run_id=?", (run_id,))
        if not rows:
            return None
        run = json.loads(rows[0]["data"])
        run["_version"] = rows[0]["version"]
        return run

    def run_by_idempotency(self, key: str) -> Optional[dict]:
        rows = self._q("SELECT run_id FROM runs WHERE idempotency_key=?", (key,))
        return self.get_run(rows[0]["run_id"]) if rows else None

    def save_run(self, run: dict) -> None:
        expected = run.get("_version", 0)
        run["updated_at"] = self._now()
        body = {k: v for k, v in run.items() if k != "_version"}
        cur = self._x("UPDATE runs SET state=?, revision=?, version=version+1, data=?, updated_at=? "
                      "WHERE run_id=? AND version=?",
                      (run["state"], run["revision"], dumps(body), run["updated_at"], run["run_id"], expected))
        if cur.rowcount != 1:
            raise ConcurrencyError(f"run {run['run_id']} changed concurrently")
        run["_version"] = expected + 1

    def list_runs(self, *, case_ref: Optional[str] = None, tenant_id: Optional[str] = None,
                  limit: int = 50) -> list[dict]:
        sql, params = "SELECT run_id FROM runs WHERE 1=1", []
        if case_ref:
            sql += " AND case_ref=?"
            params.append(case_ref)
        if tenant_id:
            sql += " AND tenant_id=?"
            params.append(tenant_id)
        sql += " ORDER BY created_at DESC, run_id DESC LIMIT ?"
        params.append(limit)
        return [r for r in (self.get_run(row["run_id"]) for row in self._q(sql, tuple(params))) if r]

    def count_runs(self, case_ref: str, since: str) -> int:
        rows = self._q("SELECT COUNT(*) AS n FROM runs WHERE case_ref=? AND created_at>=?", (case_ref, since))
        return int(rows[0]["n"])

    # -- events -------------------------------------------------------------------------------
    def get_event(self, event_id: str) -> Optional[dict]:
        rows = self._q("SELECT * FROM events WHERE event_id=?", (event_id,))
        return self._event_row(rows[0]) if rows else None

    def append_event(self, *, event_id: str, run_id: Optional[str], type: str, actor: str,
                     revision: Optional[int], payload: dict, result: Optional[dict] = None) -> dict:
        now = self._now()
        self._x("INSERT INTO events (event_id, run_id, type, actor, revision, payload, result, created_at) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (event_id, run_id, type, actor, revision, dumps(payload), dumps(result or {}), now))
        return self.get_event(event_id)  # type: ignore[return-value]

    def set_event_result(self, event_id: str, result: dict) -> None:
        self._x("UPDATE events SET result=? WHERE event_id=?", (dumps(result), event_id))

    def events_for(self, run_id: str) -> list[dict]:
        return [self._event_row(r) for r in self._q("SELECT * FROM events WHERE run_id=? ORDER BY seq", (run_id,))]

    @staticmethod
    def _event_row(row: sqlite3.Row) -> dict:
        return {"seq": row["seq"], "event_id": row["event_id"], "run_id": row["run_id"],
                "type": row["type"], "actor": row["actor"], "revision": row["revision"],
                "payload": json.loads(row["payload"] or "{}"), "result": json.loads(row["result"] or "{}"),
                "created_at": row["created_at"]}

    # -- checkpoints --------------------------------------------------------------------------
    def checkpoint(self, run: dict, node: str) -> dict:
        body = {k: v for k, v in run.items() if k != "_version"}
        rows = self._q("SELECT COALESCE(MAX(step), 0) AS s FROM checkpoints WHERE run_id=?", (run["run_id"],))
        step = int(rows[0]["s"]) + 1
        d = digest(body)
        self._x("INSERT INTO checkpoints (run_id, step, node, digest, data, created_at) VALUES (?,?,?,?,?,?)",
                (run["run_id"], step, node, d, canonical_json(body), self._now()))
        return {"step": step, "node": node, "digest": d}

    def revoke_previews(self, run_id: str) -> None:
        """Keep historical step hashes but remove replay data containing withdrawable variants."""
        self._x("UPDATE checkpoints SET data=NULL WHERE run_id=?", (run_id,))
        self._x("UPDATE outbox SET status='revoked', updated_at=? WHERE run_id=? "
                "AND status IN ('pending','pending_verification')", (self._now(), run_id))

    def last_checkpoint(self, run_id: str) -> Optional[dict]:
        rows = self._q("SELECT * FROM checkpoints WHERE run_id=? AND data IS NOT NULL ORDER BY step DESC LIMIT 1", (run_id,))
        if not rows:
            return None
        r = rows[0]
        return {"step": r["step"], "node": r["node"], "digest": r["digest"], "data": json.loads(r["data"]),
                "created_at": r["created_at"]}

    def checkpoints(self, run_id: str) -> list[dict]:
        return [{"step": r["step"], "node": r["node"], "digest": r["digest"], "created_at": r["created_at"]}
                for r in self._q("SELECT step, node, digest, created_at FROM checkpoints WHERE run_id=? "
                                 "ORDER BY step", (run_id,))]

    # -- outbox and receipts ------------------------------------------------------------------
    def outbox_put(self, *, outbox_id: str, idempotency_key: str, run_id: str, destination: str,
                   payload: dict) -> tuple[dict, bool]:
        """Insert an outbound event. Returns (row, created). Duplicate keys return the original."""
        existing = self._q("SELECT * FROM outbox WHERE idempotency_key=?", (idempotency_key,))
        if existing:
            return self._outbox_row(existing[0]), False
        now = self._now()
        self._x("INSERT INTO outbox (outbox_id, idempotency_key, run_id, destination, payload, payload_digest, "
                "status, attempts, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (outbox_id, idempotency_key, run_id, destination, dumps(payload), digest(payload),
                 "pending", 0, now, now))
        return self._outbox_row(self._q("SELECT * FROM outbox WHERE outbox_id=?", (outbox_id,))[0]), True

    def outbox_pending(self) -> list[dict]:
        return [self._outbox_row(r) for r in
                self._q("SELECT * FROM outbox WHERE status IN ('pending','pending_verification') ORDER BY created_at")]

    def outbox_for(self, run_id: str) -> list[dict]:
        return [self._outbox_row(r) for r in self._q("SELECT * FROM outbox WHERE run_id=? ORDER BY created_at", (run_id,))]

    def outbox_mark(self, outbox_id: str, status: str) -> None:
        self._x("UPDATE outbox SET status=?, attempts=attempts+1, updated_at=? WHERE outbox_id=?",
                (status, self._now(), outbox_id))

    @staticmethod
    def _outbox_row(r: sqlite3.Row) -> dict:
        return {"outbox_id": r["outbox_id"], "idempotency_key": r["idempotency_key"], "run_id": r["run_id"],
                "destination": r["destination"], "payload": json.loads(r["payload"] or "{}"),
                "payload_digest": r["payload_digest"], "status": r["status"], "attempts": r["attempts"],
                "created_at": r["created_at"], "updated_at": r["updated_at"]}

    def receipt_put(self, *, receipt_id: str, idempotency_key: str, outbox_id: str, run_id: str,
                    destination: str, status: str, data: dict) -> tuple[dict, bool]:
        existing = self._q("SELECT * FROM receipts WHERE idempotency_key=?", (idempotency_key,))
        if existing:
            return self._receipt_row(existing[0]), False
        self._x("INSERT INTO receipts (receipt_id, idempotency_key, outbox_id, run_id, destination, status, data, "
                "created_at) VALUES (?,?,?,?,?,?,?,?)",
                (receipt_id, idempotency_key, outbox_id, run_id, destination, status, dumps(data), self._now()))
        return self._receipt_row(self._q("SELECT * FROM receipts WHERE receipt_id=?", (receipt_id,))[0]), True

    def receipts_for(self, run_id: str) -> list[dict]:
        return [self._receipt_row(r) for r in self._q("SELECT * FROM receipts WHERE run_id=? ORDER BY created_at", (run_id,))]

    @staticmethod
    def _receipt_row(r: sqlite3.Row) -> dict:
        return {"receipt_id": r["receipt_id"], "idempotency_key": r["idempotency_key"], "outbox_id": r["outbox_id"],
                "run_id": r["run_id"], "destination": r["destination"], "status": r["status"],
                "data": json.loads(r["data"] or "{}"), "created_at": r["created_at"]}

    # -- audit ----------------------------------------------------------------------------------
    def audit(self, *, action: str, actor: str, tenant_id: Optional[str] = None, run_id: Optional[str] = None,
              case_ref: Optional[str] = None, detail: Optional[dict] = None) -> None:
        detail = detail or {}
        self._x("INSERT INTO audit (at, tenant_id, actor, action, run_id, case_ref, detail, digest) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (self._now(), tenant_id, actor, action, run_id, case_ref, dumps(detail), digest(detail)))

    def audit_for(self, run_id: Optional[str] = None, limit: int = 500) -> list[dict]:
        if run_id:
            rows = self._q("SELECT * FROM audit WHERE run_id=? ORDER BY seq LIMIT ?", (run_id, limit))
        else:
            rows = self._q("SELECT * FROM audit ORDER BY seq DESC LIMIT ?", (limit,))
        return [{"seq": r["seq"], "at": r["at"], "tenant_id": r["tenant_id"], "actor": r["actor"],
                 "action": r["action"], "run_id": r["run_id"], "case_ref": r["case_ref"],
                 "detail": json.loads(r["detail"] or "{}"), "digest": r["digest"]} for r in rows]

    # -- escalations ----------------------------------------------------------------------------
    def put_escalation(self, esc: dict) -> None:
        now = self._now()
        self._x("INSERT OR REPLACE INTO escalations (escalation_id, run_id, case_ref, tenant_id, state, data, "
                "created_at, updated_at) VALUES (?,?,?,?,?,?,COALESCE((SELECT created_at FROM escalations "
                "WHERE escalation_id=?), ?),?)",
                (esc["escalation_id"], esc.get("run_id"), esc["case_ref"], esc["tenant_id"], esc["state"],
                 dumps(esc), esc["escalation_id"], now, now))

    def get_escalation(self, escalation_id: str) -> Optional[dict]:
        rows = self._q("SELECT data FROM escalations WHERE escalation_id=?", (escalation_id,))
        return json.loads(rows[0]["data"]) if rows else None

    def list_escalations(self, tenant_id: Optional[str] = None, open_only: bool = False) -> list[dict]:
        sql, params = "SELECT data FROM escalations WHERE 1=1", []
        if tenant_id:
            sql += " AND tenant_id=?"
            params.append(tenant_id)
        if open_only:
            sql += " AND state NOT IN ('resolved')"
        sql += " ORDER BY created_at DESC"
        return [json.loads(r["data"]) for r in self._q(sql, tuple(params))]

    # -- conversations --------------------------------------------------------------------------
    def put_conversation(self, conv: dict) -> None:
        now = self._now()
        self._x("INSERT OR REPLACE INTO conversations (conversation_id, user_id, case_ref, data, created_at, updated_at) "
                "VALUES (?,?,?,?,COALESCE((SELECT created_at FROM conversations WHERE conversation_id=?), ?),?)",
                (conv["conversation_id"], conv["user_id"], conv.get("case_ref"), dumps(conv),
                 conv["conversation_id"], now, now))

    def get_conversation(self, conversation_id: str) -> Optional[dict]:
        rows = self._q("SELECT data FROM conversations WHERE conversation_id=?", (conversation_id,))
        return json.loads(rows[0]["data"]) if rows else None

    # -- runtime case records ------------------------------------------------------------------
    def put_case_record(self, record: dict) -> None:
        self._x("INSERT OR REPLACE INTO case_records (ref, case_ref, data, created_at) VALUES (?,?,?,?)",
                (record["ref"], record["case_ref"], dumps(record), self._now()))

    def case_records(self, case_ref: str) -> list[dict]:
        return [json.loads(r["data"]) for r in
                self._q("SELECT data FROM case_records WHERE case_ref=? ORDER BY created_at, ref", (case_ref,))]

    # -- key/value, counters, metrics ------------------------------------------------------------
    def kv_get(self, k: str, default: Any = None) -> Any:
        rows = self._q("SELECT v FROM kv WHERE k=?", (k,))
        return json.loads(rows[0]["v"]) if rows else default

    def kv_set(self, k: str, v: Any) -> None:
        self._x("INSERT OR REPLACE INTO kv (k, v) VALUES (?,?)", (k, dumps(v)))

    def kv_keys(self, prefix: str) -> list[str]:
        like = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        return [r["k"] for r in self._q("SELECT k FROM kv WHERE k LIKE ? ESCAPE '\\' ORDER BY k", (like,))]

    def next_counter(self, name: str) -> int:
        with self.transaction():
            n = int(self.kv_get(f"counter:{name}", 0)) + 1
            self.kv_set(f"counter:{name}", n)
        return n

    def metric(self, run_id: str, route: str, metric: str, value: float) -> None:
        self._x("INSERT INTO metrics (run_id, route, metric, value, at) VALUES (?,?,?,?,?)",
                (run_id, route, metric, float(value), self._now()))

    def metrics(self, metric: Optional[str] = None) -> list[dict]:
        if metric:
            rows = self._q("SELECT * FROM metrics WHERE metric=? ORDER BY seq", (metric,))
        else:
            rows = self._q("SELECT * FROM metrics ORDER BY seq")
        return [dict(r) for r in rows]

    # -- request idempotency ----------------------------------------------------------------------
    def idem_get(self, key: str) -> Optional[dict]:
        rows = self._q("SELECT response FROM idempotency WHERE key=?", (key,))
        return json.loads(rows[0]["response"]) if rows else None

    def idem_put(self, key: str, scope: str, response: dict) -> None:
        self._x("INSERT OR IGNORE INTO idempotency (key, scope, response, created_at) VALUES (?,?,?,?)",
                (key, scope, dumps(response), self._now()))

    def close(self) -> None:
        with self._lock:
            self._conn.close()
