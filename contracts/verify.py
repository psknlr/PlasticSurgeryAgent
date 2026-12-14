"""Contract checks for the task envelope and the evidence card (design p. 17 and p. 26).

    cd contracts
    python3 -B verify.py            # 22 checks; exit status 0 when all pass
    python3 -B verify.py --verbose  # also print each rejection reason

Independent of the PlastiCraft engine: this script reads only the two JSON Schemas (Draft 2020-12) and the two
synthetic samples in this directory. Requires jsonschema 4.18 or later (it resolves the cross-schema references
through the ``referencing`` registry introduced in 4.18).
"""

from __future__ import annotations

import copy
import json
import re
import sys
from datetime import datetime
from importlib import metadata
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
MIN_JSONSCHEMA = (4, 18)


def _require_jsonschema():
    try:
        version = metadata.version("jsonschema")
    except metadata.PackageNotFoundError:
        sys.exit("verify.py needs jsonschema 4.18 or later: python3 -m pip install 'jsonschema>=4.18'")
    parts = tuple(int(p) for p in version.split(".")[:2] if p.isdigit())
    if parts < MIN_JSONSCHEMA:
        sys.exit(f"verify.py needs jsonschema 4.18 or later (found {version}): "
                 "python3 -m pip install -U 'jsonschema>=4.18'")
    import jsonschema
    import referencing
    return version, jsonschema, referencing


VERSION, jsonschema, referencing = _require_jsonschema()
from jsonschema import Draft202012Validator  # noqa: E402
from referencing.jsonschema import DRAFT202012  # noqa: E402


def load(name: str) -> Any:
    with open(HERE / name, encoding="utf-8") as fh:
        return json.load(fh)


ENVELOPE_SCHEMA = load("task_envelope.schema.json")
CARD_SCHEMA = load("evidence_card.schema.json")
ENVELOPE = load("samples/task_envelope.json")
CARD = load("samples/evidence_card.json")

REGISTRY = referencing.Registry().with_resources([
    (s["$id"], DRAFT202012.create_resource(s)) for s in (ENVELOPE_SCHEMA, CARD_SCHEMA)])
ENVELOPE_V = Draft202012Validator(ENVELOPE_SCHEMA, registry=REGISTRY)
CARD_V = Draft202012Validator(CARD_SCHEMA, registry=REGISTRY)


def errors(validator: Draft202012Validator, doc: Any) -> list[str]:
    return sorted(f"{'/'.join(map(str, e.absolute_path)) or '(root)'}: {e.message}" for e in validator.iter_errors(doc))


_FRACTION = re.compile(r"\.(\d{1,6})(?=[+-]|$)")


def ts(value: str) -> datetime:
    """Parse a timestamp. Python 3.10 reads no ``Z`` and only 3 or 6 fractional digits."""
    value = value[:-1] + "+00:00" if value.endswith("Z") else value
    return datetime.fromisoformat(_FRACTION.sub(lambda m: "." + m.group(1).ljust(6, "0"), value))


def semantic_card_errors(card: dict, envelope: dict) -> list[str]:
    """Rules a schema cannot express: comparisons between timestamps and between documents."""
    out = []
    if ts(card["visible_at"]) > ts(card["as_of"]):
        out.append("visible_at is after the decision cutoff")
    if card.get("event_at") and ts(card["event_at"]) > ts(card["visible_at"]):
        out.append("event_at is after visible_at")
    if ts(card["as_of"]) != ts(envelope["as_of"]):
        out.append("card cutoff differs from the envelope cutoff")
    if (card["run_id"], card["revision"]) != (envelope["run_id"], envelope["revision"]):
        out.append("card belongs to another run or revision")
    return out


def semantic_envelope_errors(envelope: dict) -> list[str]:
    prefix = envelope["case_ref"] + "-"
    return [f"{ref} is not an artifact of {envelope['case_ref']}" for ref in envelope["artifact_refs"]
            if not ref.startswith(prefix)]


def variant(doc: dict, **changes: Any) -> dict:
    out = copy.deepcopy(doc)
    for key, value in changes.items():
        if value is _DROP:
            out.pop(key, None)
        else:
            out[key] = value
    return out


_DROP = object()
CHECKS: list[tuple[str, str, Callable[[], tuple[bool, str]]]] = []


def check(area: str, title: str):
    def deco(fn: Callable[[], tuple[bool, str]]):
        CHECKS.append((area, title, fn))
        return fn
    return deco


def accepted(validator, doc, extra: Callable[[], list[str]] = lambda: []) -> tuple[bool, str]:
    errs = errors(validator, doc) + extra()
    return not errs, "; ".join(errs) or "accepted"


def rejected(validator, doc, extra: Callable[[], list[str]] = lambda: []) -> tuple[bool, str]:
    errs = errors(validator, doc) + extra()
    return bool(errs), "; ".join(errs[:3]) or "accepted, but should have been rejected"


# -- structure -------------------------------------------------------------------------------------------------------
@check("structure", "task_envelope.schema.json is a valid Draft 2020-12 schema")
def c01():
    Draft202012Validator.check_schema(ENVELOPE_SCHEMA)
    return True, "valid"


@check("structure", "evidence_card.schema.json is a valid Draft 2020-12 schema")
def c02():
    Draft202012Validator.check_schema(CARD_SCHEMA)
    return True, "valid"


@check("structure", "the design's sample task envelope validates")
def c03():
    return accepted(ENVELOPE_V, ENVELOPE, lambda: semantic_envelope_errors(ENVELOPE))


@check("structure", "the sample evidence card validates, resolving shared definitions across schemas")
def c04():
    return accepted(CARD_V, CARD, lambda: semantic_card_errors(CARD, ENVELOPE))


# -- timing ----------------------------------------------------------------------------------------------------------
@check("timing", "a timestamp without a UTC offset is rejected")
def c05():
    return rejected(ENVELOPE_V, variant(ENVELOPE, as_of="2026-12-01T10:00:00"))


@check("timing", "a calendar-invalid timestamp is rejected")
def c06():
    return rejected(ENVELOPE_V, variant(ENVELOPE, as_of="2026-13-01T10:00:00+08:00"))


@check("timing", "the sample evidence was visible at the decision cutoff")
def c07():
    ok = ts(CARD["visible_at"]) <= ts(CARD["as_of"]) == ts(ENVELOPE["as_of"])
    return ok, f"visible {CARD['visible_at']} ≤ cutoff {ENVELOPE['as_of']}"


@check("timing", "evidence that became visible after the cutoff is rejected")
def c08():
    late = variant(CARD, visible_at="2026-12-01T10:00:01+08:00")
    return rejected(CARD_V, late, lambda: semantic_card_errors(late, ENVELOPE))


@check("timing", "evidence cannot become visible before its event happened")
def c09():
    odd = variant(CARD, event_at="2026-12-01T09:50:00+08:00")
    return rejected(CARD_V, odd, lambda: semantic_card_errors(odd, ENVELOPE))


@check("timing", "a card bound to another cutoff or revision is rejected")
def c10():
    other = variant(CARD, as_of="2026-12-01T11:00:00+08:00", revision=2)
    return rejected(CARD_V, other, lambda: semantic_card_errors(other, ENVELOPE))


# -- scope -----------------------------------------------------------------------------------------------------------
@check("scope", "the sample branch can only check photo quality")
def c11():
    ok = ENVELOPE["route"] == "R2" and ENVELOPE["allowed_tools"] == ["photo.qc"]
    return ok, f"{ENVELOPE['route']} · {ENVELOPE['allowed_tools']}"


@check("scope", "a tool outside the route is rejected (R2 asking for preview.generate)")
def c12():
    return rejected(ENVELOPE_V, variant(ENVELOPE, allowed_tools=["photo.qc", "preview.generate"]))


@check("scope", "an R6 envelope carrying patient assets is rejected")
def c13():
    return rejected(ENVELOPE_V, variant(ENVELOPE, route="R6", allowed_tools=["evidence.search"]))


@check("scope", "a purpose the route does not serve is rejected (R7 for follow-up)")
def c14():
    return rejected(ENVELOPE_V, variant(ENVELOPE, route="R7", allowed_tools=["photo.qc"], purpose="followup"))


@check("scope", "privileges claimed in the envelope are rejected")
def c15():
    return rejected(ENVELOPE_V, variant(ENVELOPE, role="surgeon", is_admin=True))


@check("scope", "an artifact from another case is rejected")
def c16():
    other = variant(ENVELOPE, artifact_refs=["SYN-02-PHOTO-01", "SYN-10-PHOTO-FRONTAL"])
    return rejected(ENVELOPE_V, other, lambda: semantic_envelope_errors(other))


@check("scope", "a budget above the design limits is rejected (13 calls)")
def c17():
    return rejected(ENVELOPE_V, variant(ENVELOPE, budget={"max_rounds": 6, "max_calls": 13, "max_rewrites": 2}))


# -- versions --------------------------------------------------------------------------------------------------------
@check("versions", "both schemas declare Draft 2020-12 and a versioned $id")
def c18():
    ok = all(s["$schema"] == "https://json-schema.org/draft/2020-12/schema" and "/v1/" in s["$id"]
             for s in (ENVELOPE_SCHEMA, CARD_SCHEMA))
    return ok, ", ".join(s["$id"].rsplit("/", 2)[-2] + "/" + s["$id"].rsplit("/", 1)[-1]
                         for s in (ENVELOPE_SCHEMA, CARD_SCHEMA))


@check("versions", "the evidence names the producing tool and its semantic version")
def c19():
    ok = not errors(CARD_V, CARD) and CARD["version"] == "photo.qc@1.3.0"
    return ok, CARD["version"]


@check("versions", "an unpinned or missing version is rejected")
def c20():
    a, why_a = rejected(CARD_V, variant(CARD, version="photo.qc@latest"))
    b, why_b = rejected(CARD_V, variant(CARD, version=_DROP))
    return a and b, f"{why_a} | {why_b}"


# -- evidence status -------------------------------------------------------------------------------------------------
@check("evidence", "insufficient support for the area claim suppresses the area value")
def c21():
    ok = (CARD["stance"] == "insufficient" and CARD["critical"] and CARD["action"] == "suppress"
          and "wound.area_cm2" in CARD["suppresses"])
    return ok, f"{CARD['stance']} → {CARD['action']} {CARD['suppresses']}"


@check("evidence", "a critical claim without sufficient support can never be reported")
def c22():
    a, why_a = rejected(CARD_V, variant(CARD, action="report", suppresses=_DROP))
    b, why_b = rejected(CARD_V, variant(CARD, review_status="disputed", action="suppress"))
    return a and b, f"{why_a} | {why_b}"


def main(argv: list[str]) -> int:
    verbose = "-v" in argv or "--verbose" in argv
    print(f"PlastiCraft contract checks · jsonschema {VERSION} · Draft 2020-12")
    passed = 0
    for i, (area, title, fn) in enumerate(CHECKS, 1):
        try:
            ok, detail = fn()
        except Exception as exc:  # noqa: BLE001 - report as a failed check
            ok, detail = False, f"{type(exc).__name__}: {exc}"
        passed += ok
        print(f"  {'PASS' if ok else 'FAIL'}  C{i:02d}  {area:<9} {title}")
        if verbose or not ok:
            print(f"              {detail[:300]}")
    print(f"{passed}/{len(CHECKS)} checks passed")
    return 0 if passed == len(CHECKS) else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
