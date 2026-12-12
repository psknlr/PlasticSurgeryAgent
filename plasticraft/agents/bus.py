"""In-process event bus for live views (server-sent events) of runs and escalations."""

from __future__ import annotations

import queue
import threading
from typing import Any, Optional


class EventBus:
    def __init__(self, history: int = 500):
        self._subs: dict[Optional[str], list[queue.Queue]] = {}
        self._lock = threading.Lock()
        self._seq = 0
        self._history: list[dict] = []
        self._max = history

    def publish(self, run_id: Optional[str], kind: str, data: dict[str, Any]) -> dict:
        with self._lock:
            self._seq += 1
            ev = {"seq": self._seq, "run_id": run_id, "type": kind, "data": data}
            self._history.append(ev)
            if len(self._history) > self._max:
                self._history = self._history[-self._max:]
            targets = list(self._subs.get(run_id, [])) + list(self._subs.get(None, []))
        for q in targets:
            try:
                q.put_nowait(ev)
            except queue.Full:  # slow consumer: drop rather than block the agent
                pass
        return ev

    def subscribe(self, run_id: Optional[str] = None) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=1000)
        with self._lock:
            self._subs.setdefault(run_id, []).append(q)
        return q

    def unsubscribe(self, run_id: Optional[str], q: queue.Queue) -> None:
        with self._lock:
            subs = self._subs.get(run_id, [])
            if q in subs:
                subs.remove(q)

    def recent(self, run_id: Optional[str] = None, after: int = 0) -> list[dict]:
        with self._lock:
            return [e for e in self._history if e["seq"] > after and (run_id is None or e["run_id"] == run_id)]
