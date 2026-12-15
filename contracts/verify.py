"""Contract checks for the task envelope and the evidence card (design p. 17 and p. 26), and for the capture manifest
and the twin report of the photo-to-twin pipeline (design/photo_to_twin.md).

    cd contracts
    python3 -B verify.py            # 34 checks; exit status 0 when all pass
    python3 -B verify.py --verbose  # also print each rejection reason

Independent of the PlastiCraft engine: this script reads only the four JSON Schemas (Draft 2020-12) and the four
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
CAPTURE_SCHEMA = load("capture.schema.json")
TWIN_SCHEMA = load("twin.schema.json")
ENVELOPE = load("samples/task_envelope.json")
CARD = load("samples/evidence_card.json")
CAPTURE = load("samples/capture.json")
TWIN = load("samples/twin.json")

REGISTRY = referencing.Registry().with_resources([
    (s["$id"], DRAFT202012.create_resource(s)) for s in (ENVELOPE_SCHEMA, CARD_SCHEMA, CAPTURE_SCHEMA, TWIN_SCHEMA)])
ENVELOPE_V = Draft202012Validator(ENVELOPE_SCHEMA, registry=REGISTRY)
CARD_V = Draft202012Validator(CARD_SCHEMA, registry=REGISTRY)
CAPTURE_V = Draft202012Validator(CAPTURE_SCHEMA, registry=REGISTRY)
TWIN_V = Draft202012Validator(TWIN_SCHEMA, registry=REGISTRY)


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


def semantic_capture_errors(manifest: dict) -> list[str]:
    """What the capture schema cannot say: every frame's file name is used once."""
    names = [f.get("file") for f in manifest.get("frames", []) if isinstance(f, dict)]
    return [f"{n} appears {names.count(n)} times" for n in sorted(set(names), key=str) if names.count(n) > 1]


def expected_grade(grade: dict) -> str:
    """The grade the facts earn against the limits the report carries. A missing (null) fact fails every limit."""
    facts, limits, at_least = grade["facts"], grade["limits"], set(grade["at_least"])
    for g in ("A", "B"):
        if all(facts.get(k) is not None and (facts[k] >= lim if k in at_least else facts[k] <= lim)
               for k, lim in limits[g].items()):
            return g
    return "C"


def semantic_twin_errors(twin: dict) -> list[str]:
    """What the twin schema cannot say: the grade follows from the facts, the provenance shares add up, and the
    report's two copies of the grade agree."""
    out = []
    got, want = twin["grade"]["grade"], expected_grade(twin["grade"])
    coverage = twin.get("qa", {}).get("camera_coverage", {})
    if "camera_coverage" in twin.get("qa", {}) and coverage.get("ok") is not True:
        want = "C"
    if got != want:
        out.append(f"graded {got}, but the facts earn {want}")
    share = sum(twin["provenance"][k] for k in ("measured", "inferred", "prior"))
    if abs(share - 1.0) > 1e-3:
        out.append(f"provenance shares add up to {share:.4f}, not 1")
    if twin.get("qa", {}).get("grade") != twin["grade"]:
        out.append("qa.grade differs from grade")
    qa = twin["qa"]
    if got in ("A", "B"):
        views = list(qa["holdouts"].values())
        if (len(views) != 3 or {v.get("view") for v in views} != {"front", "oblique", "side"}
                or not all(v.get("localised") and not v.get("rejection_reasons") for v in views)):
            out.append("incomplete independent views")
    if ("apex_evidence" in qa and qa["apex_evidence"].get("ok") is not True
            and any("prn" in key for key in qa["clinical_distances_mm"])):
        out.append("unsupported tip chord released")
    if set(qa["clinical_distances_mm"]) & set(qa.get("withheld_distances", {})):
        out.append("blocked landmark chord also released")
    return out


def mutate(doc: dict, fn: Callable[[dict], Any]) -> dict:
    """A deep copy of ``doc`` changed by ``fn`` (which edits it in place)."""
    out = copy.deepcopy(doc)
    fn(out)
    return out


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
    ok = not errors(CARD_V, CARD) and CARD["version"] == "photo.qc@1.4.0"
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


# -- capture manifest and twin report (design/photo_to_twin.md) --------------------------------------------------------
def capture_ok(doc: dict) -> tuple[bool, str]:
    return accepted(CAPTURE_V, doc, lambda: semantic_capture_errors(doc))


def capture_rejected(doc: dict) -> tuple[bool, str]:
    return rejected(CAPTURE_V, doc, lambda: semantic_capture_errors(doc))


def twin_rejected(doc: dict) -> tuple[bool, str]:
    return rejected(TWIN_V, doc, lambda: [] if errors(TWIN_V, doc) else semantic_twin_errors(doc))


def all_of(*results: tuple[bool, str]) -> tuple[bool, str]:
    return all(ok for ok, _ in results), " | ".join(why for _, why in results)


def _first(doc: dict, role: str, view: str | None = None) -> dict:
    return next(f for f in doc["frames"] if f["role"] == role and (view is None or f.get("holdout_view") == view))


@check("structure", "capture.schema.json and twin.schema.json are valid Draft 2020-12 schemas")
def c23():
    Draft202012Validator.check_schema(CAPTURE_SCHEMA)
    Draft202012Validator.check_schema(TWIN_SCHEMA)
    return True, "valid"


@check("structure", "the sample capture manifest validates")
def c24():
    return capture_ok(CAPTURE)


@check("structure", "the sample twin report validates, and its grade follows from its facts")
def c25():
    return accepted(TWIN_V, TWIN, lambda: semantic_twin_errors(TWIN))


@check("capture", "consent: none, a scope without reconstruction, or an unattributed record is rejected")
def c26():
    real = {"scope": ["reconstruction", "case_record"], "recorded_by": "U-SURG-01",
            "recorded_at": "2026-12-15T09:30:00.000Z", "statement": "Explained and agreed in clinic."}
    return all_of(capture_ok(mutate(CAPTURE, lambda m: m.update(consent=real))),
                  capture_rejected(mutate(CAPTURE, lambda m: m.pop("consent"))),
                  capture_rejected(mutate(CAPTURE, lambda m: m["consent"].update(scope=["research"]))),
                  capture_rejected(mutate(CAPTURE, lambda m: m.update(consent={"scope": ["reconstruction"]}))),
                  capture_rejected(mutate(CAPTURE, lambda m: m.update(consent={**real, "recorded_at": "2026-12-15T09:30:00"}))))


@check("capture", "frames: too few, a repeated hold-out view, a hold-out without its view, a view on a capture frame")
def c27():
    def few(m):
        caps = [f for f in m["frames"] if f["role"] == "capture"][:19]
        m["frames"] = caps + [f for f in m["frames"] if f["role"] == "holdout"]
    return all_of(capture_rejected(mutate(CAPTURE, few)),
                  capture_rejected(mutate(CAPTURE, lambda m: _first(m, "holdout", "oblique").update(holdout_view="front"))),
                  capture_rejected(mutate(CAPTURE, lambda m: _first(m, "holdout").pop("holdout_view"))),
                  capture_rejected(mutate(CAPTURE, lambda m: _first(m, "capture").update(holdout_view="front"))))


@check("capture", "privacy: a name, a location or a device serial has nowhere to go")
def c28():
    return all_of(capture_rejected(mutate(CAPTURE, lambda m: m["subject"].update(name="Synthetic Person"))),
                  capture_rejected(mutate(CAPTURE, lambda m: m.update(location={"lat": 0.0, "lon": 0.0}))),
                  capture_rejected(mutate(CAPTURE, lambda m: m["device"].update(serial="SYN-0000"))),
                  capture_rejected(mutate(CAPTURE, lambda m: _first(m, "capture").update(gps=[0.0, 0.0]))))


@check("capture", "files: a folder in a name, a name used twice or a malformed digest is rejected")
def c29():
    return all_of(capture_rejected(mutate(CAPTURE, lambda m: _first(m, "capture").update(file="../f000.jpg"))),
                  capture_rejected(mutate(CAPTURE, lambda m: m["frames"][1].update(file=m["frames"][0]["file"]))),
                  capture_rejected(mutate(CAPTURE, lambda m: _first(m, "capture").update(sha256="ABC123"))))


@check("capture", "the camera: frames under 960 px or over 8192 px on a side are rejected")
def c30():
    return all_of(capture_rejected(mutate(CAPTURE, lambda m: m["device"].update(width=640, height=480))),
                  capture_rejected(mutate(CAPTURE, lambda m: m["device"].update(height=9000))))


@check("twin", "the topology is fixed: another level or vertex count is rejected")
def c31():
    return all_of(twin_rejected(mutate(TWIN, lambda t: t["topology"].update(vertices=30000))),
                  twin_rejected(mutate(TWIN, lambda t: t["topology"].update(level=2))))


@check("twin", "a grade follows from its facts: an A over an A limit, or with a fact missing, is rejected")
def c32():
    def over(t):
        t["grade"]["facts"]["holdout_region_p90_mm"] = 1.5      # over A's 1.0 mm, within B's 2.0 mm
        t["qa"]["grade"] = t["grade"]
    def missing(t):
        t["grade"]["facts"]["check_error_mm"] = None
        t["qa"]["grade"] = t["grade"]
    def as_b(t):
        over(t)
        t["grade"]["grade"] = "B"
        t["qa"]["clinical_distances_mm"] = {}
    b = mutate(TWIN, as_b)
    ok_b = accepted(TWIN_V, b, lambda: semantic_twin_errors(b))
    return all_of(twin_rejected(mutate(TWIN, over)), twin_rejected(mutate(TWIN, missing)), ok_b)


@check("twin", "the limits are those of plasticraft.twin/1 and travel with the report")
def c33():
    return all_of(twin_rejected(mutate(TWIN, lambda t: t["grade"]["limits"]["A"].update(holdout_depth_mm=0.8))),
                  twin_rejected(mutate(TWIN, lambda t: t["grade"].update(at_least=["holdout_ssim", "registered_fraction"]))),
                  twin_rejected(mutate(TWIN, lambda t: t["grade"].pop("limits"))))


@check("twin", "units, files and provenance: millimetres in the GLB, an undigested file or shares off 1 are rejected")
def c34():
    return all_of(twin_rejected(mutate(TWIN, lambda t: t["units"].update(glb="millimetres"))),
                  twin_rejected(mutate(TWIN, lambda t: t["files"].update({"twin.glb": "not-a-digest"}))),
                  twin_rejected(mutate(TWIN, lambda t: t["files"].pop("twin.ply"))),
                  twin_rejected(mutate(TWIN, lambda t: t["provenance"].update(measured=0.5))))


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
