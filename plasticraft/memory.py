"""Case memory: what was known at the time of a decision.

The visibility rule from the design (page 7)::

    visible_at = max(released_at, first_seen_at)
    include    = permitted AND event_at <= as_of AND visible_at <= as_of

``event_at`` maps to FHIR ``Observation.effective[x]``; ``released_at`` to ``issued`` for
the version; ``first_seen_at`` is when the system could first lawfully read it. Each source
kind defines a release field fallback; records with missing times are excluded and flagged.
Only the latest version in force at the cutoff is selected. Corrections released after
the cutoff appear only in retrospective review.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from .util import TimestampError, digest, parse_ts

# Release-time fallback per source kind ("Define a release field and fallback for each source").
RELEASE_FALLBACK: dict[str, Optional[str]] = {
    "photo": "first_seen_at",        # device capture: released when uploaded
    "video": "first_seen_at",
    "mesh": "first_seen_at",
    "scan": "first_seen_at",
    "doppler": "first_seen_at",
    "questionnaire": "submitted_at",  # patient report: released when submitted
    "observation": "recorded_at",     # bedside finding: released when charted
    "visit": "recorded_at",
    "procedure": "recorded_at",
    "interpretation": None,          # clinical interpretation: must carry an explicit release
    "note": None,
    "consent": "recorded_at",
}


def visible_at(record: dict[str, Any]) -> Optional[str]:
    """``max(released_at, first_seen_at)`` with the per-kind fallback for ``released_at``."""
    released = record.get("released_at")
    if released is None:
        fb = RELEASE_FALLBACK.get(record.get("kind", ""), None)
        if fb:
            released = record.get(fb)
    first_seen = record.get("first_seen_at")
    if released is None or first_seen is None:
        return None
    return released if parse_ts(released) >= parse_ts(first_seen) else first_seen


def include(record: dict[str, Any], as_of: str, permitted: bool) -> tuple[bool, str]:
    """Apply the inclusion rule. Returns (included, reason)."""
    if not permitted:
        return False, "not_permitted"
    try:
        cutoff = parse_ts(as_of, field="as_of")
        event_at = parse_ts(record.get("event_at"), field="event_at")
    except TimestampError as exc:
        return False, f"missing_time: {exc}"
    try:
        vis = visible_at(record)
    except TimestampError as exc:
        return False, f"missing_time: {exc}"
    if vis is None:
        return False, "missing_time: no release or first-seen time"
    if event_at > cutoff:
        return False, "event_after_cutoff"
    if parse_ts(vis) > cutoff:
        return False, "visible_after_cutoff"
    return True, "included"


def _lineage(record: dict[str, Any]) -> str:
    return record.get("lineage") or record["ref"]


def select_in_force(records: list[dict[str, Any]], as_of: str) -> tuple[list[dict], list[dict]]:
    """Keep the latest version of each lineage that is in force at the cutoff.

    Returns (selected, superseded) among records that already passed :func:`include`.
    """
    by_lineage: dict[str, list[dict]] = {}
    for r in records:
        by_lineage.setdefault(_lineage(r), []).append(r)
    selected, superseded = [], []
    for _, versions in by_lineage.items():
        versions.sort(key=lambda r: (int(r.get("version", 1)), parse_ts(visible_at(r))))
        selected.append(versions[-1])
        superseded.extend(versions[:-1])
    order = {r["ref"]: i for i, r in enumerate(records)}
    selected.sort(key=lambda r: order[r["ref"]])
    return selected, superseded


def build_snapshot(*, run_id: str, revision: int, as_of: str, records: list[dict[str, Any]],
                   permit: Callable[[dict], bool], tenant_id: str,
                   record_digest: Callable[[dict], str]) -> dict[str, Any]:
    """Freeze the record set for a run revision under the current authorization."""
    candidates, excluded, flags = [], [], []
    for rec in records:
        if rec.get("tenant_id") not in (None, tenant_id):
            excluded.append({"ref": rec["ref"], "reason": "other_institution"})
            continue
        if rec.get("withdrawn"):
            excluded.append({"ref": rec["ref"], "reason": "withdrawn"})
            continue
        ok, reason = include(rec, as_of, permit(rec))
        if ok:
            candidates.append(rec)
        else:
            excluded.append({"ref": rec["ref"], "reason": reason})
            if reason.startswith("missing_time"):
                flags.append({"ref": rec["ref"], "flag": "missing_time", "detail": reason})
    selected, superseded = select_in_force(candidates, as_of)
    for rec in superseded:
        excluded.append({"ref": rec["ref"], "reason": "superseded_at_cutoff"})
    entries = []
    for rec in selected:
        rflags = []
        if not (rec.get("source") or {}).get("verified", True):
            rflags.append("unverified_source")
            flags.append({"ref": rec["ref"], "flag": "unverified_source",
                          "detail": "Source not verified; review before relying on it."})
        entries.append({
            "ref": rec["ref"], "lineage": _lineage(rec), "version": int(rec.get("version", 1)),
            "kind": rec.get("kind"), "label": rec.get("label"), "view": rec.get("view"),
            "site_id": rec.get("site_id"), "phase": rec.get("phase"),
            "event_at": rec.get("event_at"), "visible_at": visible_at(rec),
            "digest": record_digest(rec), "flags": rflags,
        })
    body = {"as_of": as_of, "revision": revision, "records": entries}
    return {
        "snapshot_id": f"SNAP-{run_id}-r{revision}",
        "run_id": run_id,
        "as_of": as_of,
        "revision": revision,
        "records": entries,
        "excluded": excluded,
        "flags": flags,
        "digest": digest(body),
    }


def snapshot_refs(snapshot: dict[str, Any]) -> list[str]:
    return [r["ref"] for r in snapshot.get("records", [])]


def snapshot_record(snapshot: dict[str, Any], ref: str) -> Optional[dict[str, Any]]:
    for r in snapshot.get("records", []):
        if r["ref"] == ref:
            return r
    return None
