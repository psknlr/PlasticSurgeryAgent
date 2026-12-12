"""Small shared helpers: timestamps, canonical JSON, digests, identifiers and clocks.

Timestamps are always timezone-aware. We normalise to UTC for comparison but keep the
original string (and therefore the original offset) wherever a record is stored, as the
design requires ("Normalize timestamps and retain the original offset").
"""

from __future__ import annotations

import hashlib
import itertools
import json
import math
import re
import threading
import time
from dataclasses import asdict, is_dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional

UTC = timezone.utc
CN_TZ = timezone(timedelta(hours=8))  # synthetic cases use +08:00 like the design examples

_TS_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$"
)
_OFFSET_RE = re.compile(r"Z$|([+-])(\d{2}):?(\d{2})$")
_FRACTION_RE = re.compile(r"\.(\d{1,6})(?=[+-])")


class TimestampError(ValueError):
    """Raised for missing, naive or malformed timestamps."""


def parse_ts(value: Any, *, field: str = "timestamp") -> datetime:
    """Parse an ISO-8601 timestamp that carries an explicit offset.

    Naive timestamps are rejected: the visibility rule depends on comparable instants,
    and a silently assumed timezone is exactly the kind of error that leaks future data.
    """
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise TimestampError(f"{field} is naive (no UTC offset)")
        return value
    if not isinstance(value, str) or not value.strip():
        raise TimestampError(f"{field} is missing")
    text = value.strip()
    if not _TS_RE.match(text):
        raise TimestampError(f"{field} is not ISO-8601 with an offset: {value!r}")
    try:
        dt = datetime.fromisoformat(_iso_for_stdlib(text))
    except ValueError as exc:  # pragma: no cover - regex already filters most cases
        raise TimestampError(f"{field} could not be parsed: {value!r}") from exc
    if dt.tzinfo is None:
        raise TimestampError(f"{field} is naive (no UTC offset)")
    return dt


def _iso_for_stdlib(text: str) -> str:
    """Rewrite an accepted timestamp into the form every supported Python parses.

    Before 3.11, ``datetime.fromisoformat`` reads only what ``isoformat`` writes:
    an offset with a colon, never ``Z``, and three or six fractional digits.
    """
    m = _OFFSET_RE.search(text)
    if m:
        offset = "+00:00" if m.group(0) == "Z" else f"{m.group(1)}{m.group(2)}:{m.group(3)}"
        text = text[:m.start()] + offset
    return _FRACTION_RE.sub(lambda f: "." + f.group(1).ljust(6, "0"), text)


def try_parse_ts(value: Any) -> Optional[datetime]:
    try:
        return parse_ts(value)
    except TimestampError:
        return None


def fmt_ts(dt: datetime, tz: Optional[timezone] = None) -> str:
    """Format an aware datetime as ISO-8601 (seconds precision unless sub-second)."""
    if dt.tzinfo is None:
        raise TimestampError("cannot format a naive datetime")
    if tz is not None:
        dt = dt.astimezone(tz)
    spec = "milliseconds" if dt.microsecond else "seconds"
    return dt.isoformat(timespec=spec)


def to_utc(value: Any) -> datetime:
    return parse_ts(value).astimezone(UTC)


def ts_max(*values: Any) -> Optional[str]:
    """Return the latest of several timestamps (as the original string), ignoring None."""
    best: Optional[tuple[datetime, str]] = None
    for v in values:
        if v is None:
            continue
        dt = parse_ts(v)
        if best is None or dt > best[0]:
            best = (dt, v if isinstance(v, str) else fmt_ts(v))
    return best[1] if best else None


def _json_default(obj: Any) -> Any:
    if isinstance(obj, datetime):
        return fmt_ts(obj)
    if isinstance(obj, date):
        return obj.isoformat()
    if is_dataclass(obj) and not isinstance(obj, type):
        return asdict(obj)
    if isinstance(obj, (set, frozenset)):
        return sorted(obj)
    if hasattr(obj, "to_dict"):
        return obj.to_dict()
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serialisable")


def canonical_json(obj: Any) -> str:
    """Deterministic JSON used for every digest: sorted keys, no whitespace, UTF-8."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      default=_json_default, allow_nan=False)


def dumps(obj: Any, *, indent: Optional[int] = None) -> str:
    return json.dumps(obj, ensure_ascii=False, default=_json_default, indent=indent)


def sha256_hex(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def digest(obj: Any) -> str:
    """``sha256:<hex>`` over canonical JSON (or raw bytes/str)."""
    if isinstance(obj, (bytes, str)):
        return "sha256:" + sha256_hex(obj)
    return "sha256:" + sha256_hex(canonical_json(obj))


def short(d: Optional[str], n: int = 12) -> str:
    if not d:
        return ""
    return d.split(":", 1)[-1][:n]


def round_sig(x: float, nd: int = 3) -> float:
    if x == 0 or not math.isfinite(x):
        return x
    return round(x, nd)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def chunked(seq: list, n: int) -> Iterable[list]:
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


def percentile(values: list[float], q: float) -> Optional[float]:
    """Linear-interpolated percentile (q in 0..100). Returns None for empty input."""
    if not values:
        return None
    xs = sorted(values)
    if len(xs) == 1:
        return xs[0]
    pos = (len(xs) - 1) * q / 100.0
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return xs[int(pos)]
    return xs[lo] + (xs[hi] - xs[lo]) * (pos - lo)


class Clock:
    """Wall clock. Replaced by :class:`SimClock` in scenarios and tests."""

    def now(self) -> datetime:
        return datetime.now(CN_TZ).replace(microsecond=0)

    def now_str(self) -> str:
        return fmt_ts(self.now())


class SimClock(Clock):
    """A settable clock so scenarios can replay the design's 09:00 -> 09:08 timeline."""

    def __init__(self, start: str | datetime):
        self._now = parse_ts(start)
        self._lock = threading.Lock()

    def now(self) -> datetime:
        with self._lock:
            return self._now

    def set(self, value: str | datetime) -> None:
        with self._lock:
            self._now = parse_ts(value)

    def advance(self, seconds: float = 0, minutes: float = 0) -> datetime:
        with self._lock:
            self._now = self._now + timedelta(seconds=seconds, minutes=minutes)
            return self._now


class LiveClock(SimClock):
    """A simulated timeline that moves with real time (one second per second) from ``start``.

    The demo server uses it so acknowledgement deadlines run in real minutes while records keep their synthetic
    dates; demo controls can still jump it forward with :meth:`advance` or :meth:`set`.
    """

    def __init__(self, start: str | datetime):
        super().__init__(start)
        self._t0 = time.monotonic()

    def _elapsed(self) -> timedelta:
        return timedelta(seconds=int(time.monotonic() - self._t0))

    def now(self) -> datetime:
        with self._lock:
            return self._now + self._elapsed()

    def set(self, value: str | datetime) -> None:
        with self._lock:
            self._now = parse_ts(value)
            self._t0 = time.monotonic()

    def advance(self, seconds: float = 0, minutes: float = 0) -> datetime:
        with self._lock:
            self._now = self._now + self._elapsed() + timedelta(seconds=seconds, minutes=minutes)
            self._t0 = time.monotonic()
            return self._now


class Sequence:
    """Thread-safe counter used for readable, deterministic identifiers."""

    def __init__(self, start: int = 1):
        self._it = itertools.count(start)
        self._lock = threading.Lock()

    def next(self) -> int:
        with self._lock:
            return next(self._it)


def deep_merge(base: dict, extra: dict) -> dict:
    out = dict(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out
