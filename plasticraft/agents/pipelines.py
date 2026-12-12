"""Specialist pipelines: the ordered tool stages each pathway (R1–R7) runs for one branch.

A branch receives one task with authorized asset references (minimum necessary data for its
route) and runs approved tools in dependency order. Each stage records which artifacts it
consumed; when a new revision arrives (an answer, a moved landmark, a new photograph), only
stages whose inputs changed are recomputed — partially, for the affected images, where the
stage supports it — and unaffected results such as retrieval are retained.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from ..synthetic import faces
from ..tools import preview
from ..util import parse_ts, try_parse_ts

Inputs = Optional[dict[str, Any]]


@dataclass
class BranchView:
    """What a specialist may see: granted records of the frozen snapshot plus its own outputs."""

    route: str
    case: dict
    purpose: str
    as_of: str
    revision: int
    records: dict[str, dict]
    outputs: dict[str, dict] = field(default_factory=dict)
    question: str = ""
    options: dict = field(default_factory=dict)
    events: list[dict] = field(default_factory=list)

    def of_kind(self, *kinds: str) -> list[dict]:
        out = [r for r in self.records.values() if r.get("kind") in kinds]
        out.sort(key=lambda r: (try_parse_ts(r.get("event_at")) is None, r.get("event_at") or "", r["ref"]))
        return out

    def refs(self, *kinds: str) -> list[str]:
        return [r["ref"] for r in self.of_kind(*kinds)]

    @property
    def procedure(self) -> Optional[dict]:
        procs = self.of_kind("procedure")
        return procs[-1] if procs else None

    def out(self, stage: str) -> Optional[dict]:
        return self.outputs.get(stage)

    def regions(self) -> dict[str, dict]:
        regs = {}
        for ev in self.events:
            if ev.get("type") == "region_confirm":
                p = ev.get("payload") or {}
                if p.get("ref"):
                    regs[p["ref"]] = {"region": p.get("region"), "confirmed_by": ev.get("actor"),
                                      "polygon": p.get("polygon"),
                                      "count": regs.get(p["ref"], {}).get("count", 0) + 1}
        return regs

    def trainee_attempts(self) -> list[dict]:
        return [dict(ev.get("payload") or {}, actor=ev.get("actor")) for ev in self.events
                if ev.get("type") == "trainee_action"]


@dataclass
class Stage:
    name: str
    tool: str
    build: Callable[[BranchView], Inputs]
    depends: tuple[str, ...] = ()
    # Gap that must be answered before the stage may run (e.g. a clinician-confirmed region).
    blocking_gap: Optional[Callable[[BranchView], Optional[dict]]] = None
    # Event types (besides events touching consumed artifacts) that make the stage stale.
    stale_on: tuple[str, ...] = ()
    # Partial recomputation for affected artifacts, and how to merge with the retained output.
    partial: Optional[Callable[[BranchView, set[str]], Inputs]] = None
    merge: Optional[Callable[[dict, dict, set[str]], dict]] = None
    # Record kinds the stage reads; new material of another kind leaves it untouched (empty = every kind).
    reads: tuple[str, ...] = ()


PHOTO = ("photo",)
QUESTIONNAIRE = ("questionnaire",)


# -- shared helpers ------------------------------------------------------------------------------
def _merge_by(old: list[dict], new: list[dict], key: Callable[[dict], Any], replaced: set) -> list[dict]:
    kept = [x for x in old if key(x) not in replaced]
    return kept + list(new)


def _usable_photos(v: BranchView, stage: str = "qc") -> list[str]:
    qc = v.out(stage) or {}
    return [i["ref"] for i in qc.get("items", []) if i.get("usable")]


def _scales(v: BranchView, stage: str = "qc") -> dict[str, Optional[float]]:
    qc = v.out(stage) or {}
    return {i["ref"]: (i.get("scale") or {}).get("px_per_mm") for i in qc.get("items", []) if i.get("usable")}


def _pair_partners(v: BranchView, refs: set[str]) -> set[str]:
    """Pre/post photographs of the same view as any affected photograph."""
    photos = {r["ref"]: r for r in v.of_kind("photo")}
    views = {photos[r].get("view") for r in refs if r in photos}
    return {ref for ref, rec in photos.items() if rec.get("view") in views}


# -- R1 rhinoplasty --------------------------------------------------------------------------------
def r1_stages(v: BranchView) -> list[Stage]:
    def qc(v: BranchView) -> Inputs:
        photos = v.refs("photo")
        return {"artifact_refs": photos, "require_scale": True, "compare_pairs": True} if photos else None

    def qc_partial(v: BranchView, affected: set[str]) -> Inputs:
        subset = sorted(_pair_partners(v, affected))
        return {"artifact_refs": subset, "require_scale": True, "compare_pairs": True} if subset else None

    def qc_merge(old: dict, new: dict, affected: set[str]) -> dict:
        refs = {i["ref"] for i in new.get("items", [])}
        views = {p["view"] for p in new.get("pairs", [])}
        return {"items": _merge_by(old.get("items", []), new.get("items", []), lambda x: x["ref"], refs),
                "pairs": _merge_by(old.get("pairs", []), new.get("pairs", []), lambda x: x["view"], views),
                "questions": _merge_by(old.get("questions", []), new.get("questions", []), lambda x: x.get("ref"),
                                       refs)}

    def landmarks(v: BranchView) -> Inputs:
        usable = _usable_photos(v)
        return {"artifact_refs": usable} if usable else None

    def landmarks_partial(v: BranchView, affected: set[str]) -> Inputs:
        refs = [r for r in _usable_photos(v) if r in affected]
        return {"artifact_refs": refs} if refs else None

    def landmarks_merge(old: dict, new: dict, affected: set[str]) -> dict:
        refs = {s["ref"] for s in new.get("sets", [])}
        return {"sets": _merge_by(old.get("sets", []), new.get("sets", []), lambda x: x["ref"], refs)}

    def measure(v: BranchView) -> Inputs:
        sets = (v.out("landmarks") or {}).get("sets", [])
        return {"sets": sets, "scales": _scales(v)} if sets else None

    def measure_partial(v: BranchView, affected: set[str]) -> Inputs:
        sets = [s for s in (v.out("landmarks") or {}).get("sets", []) if s["ref"] in affected]
        return {"sets": sets, "scales": {k: s for k, s in _scales(v).items() if k in affected}} if sets else None

    def measure_merge(old: dict, new: dict, affected: set[str]) -> dict:
        refs = {m["ref"] for m in new.get("measures", [])}
        return {"measures": _merge_by(old.get("measures", []), new.get("measures", []), lambda x: x["ref"], refs),
                "mc_draws": new.get("mc_draws", old.get("mc_draws"))}

    def _pairs(v: BranchView, only_refs: Optional[set[str]] = None) -> list[dict]:
        usable = set(_usable_photos(v))
        have = {s["ref"] for s in (v.out("landmarks") or {}).get("sets", [])}
        out = []
        for p in (v.out("qc") or {}).get("pairs", []):
            if p.get("pre") in usable and p.get("post") in usable and p["pre"] in have and p["post"] in have:
                if only_refs is None or p["pre"] in only_refs or p["post"] in only_refs:
                    out.append({"view": p["view"], "pre_ref": p["pre"], "post_ref": p["post"]})
        return out

    def align(v: BranchView) -> Inputs:
        pairs = _pairs(v)
        if not pairs:
            return None
        return {"pairs": pairs, "sets": (v.out("landmarks") or {}).get("sets", []),
                "measures": (v.out("measure") or {}).get("measures", [])}

    def align_partial(v: BranchView, affected: set[str]) -> Inputs:
        pairs = _pairs(v, affected)
        if not pairs:
            return None
        refs = {p["pre_ref"] for p in pairs} | {p["post_ref"] for p in pairs}
        return {"pairs": pairs, "sets": [s for s in (v.out("landmarks") or {}).get("sets", []) if s["ref"] in refs],
                "measures": [m for m in (v.out("measure") or {}).get("measures", []) if m["ref"] in refs]}

    def align_merge(old: dict, new: dict, affected: set[str]) -> dict:
        views = {a["view"] for a in new.get("alignments", [])}
        return {"alignments": _merge_by(old.get("alignments", []), new.get("alignments", []), lambda x: x["view"], views),
                "changes": _merge_by(old.get("changes", []), new.get("changes", []), lambda x: x["view"], views)}

    def prom(v: BranchView) -> Inputs:
        qs = v.refs("questionnaire")
        proc = v.procedure
        expect = []
        if proc and v.purpose == "followup":
            expect.append({"instrument": "SCHNOS", "phase": "post", "after": proc["event_at"]})
        if not qs and not expect:
            return None
        return {"artifact_refs": qs, "expect": expect}

    return [
        Stage("qc", "photo.qc", qc, partial=qc_partial, merge=qc_merge, reads=PHOTO),
        Stage("landmarks", "rhino.landmarks", landmarks, ("qc",), partial=landmarks_partial, merge=landmarks_merge,
              reads=PHOTO),
        Stage("measure", "rhino.measure", measure, ("qc", "landmarks"), partial=measure_partial, merge=measure_merge,
              reads=PHOTO),
        Stage("align", "rhino.align", align, ("qc", "landmarks", "measure"), partial=align_partial, merge=align_merge,
              reads=PHOTO),
        Stage("prom", "questionnaire.score", prom, reads=QUESTIONNAIRE),
    ]


# -- R2 longitudinal follow-up -------------------------------------------------------------------------
def r2_stages(v: BranchView) -> list[Stage]:
    # Wound series only: flap photographs are for bedside review, not wound segmentation.
    wound_photos = [r["ref"] for r in v.of_kind("photo") if r.get("site_id") and r.get("view") in ("wound", None)]
    monitored = [r["ref"] for r in v.of_kind("observation", "doppler")]
    own_domain = bool(wound_photos or monitored)

    def timeline(v: BranchView) -> Inputs:
        refs = sorted(v.records)
        return {"artifact_refs": refs} if refs else None

    def qc(v: BranchView) -> Inputs:
        return {"artifact_refs": wound_photos, "require_scale": True} if wound_photos else None

    def segment(v: BranchView) -> Inputs:
        usable = _usable_photos(v)
        return {"artifact_refs": usable} if usable else None

    def measure(v: BranchView) -> Inputs:
        segs = [s for s in (v.out("segment") or {}).get("segmentations", []) if s.get("status") == "ok"]
        return {"segmentations": segs, "scales": _scales(v)} if segs else None

    def compare(v: BranchView) -> Inputs:
        ms = (v.out("measure") or {}).get("measurements", [])
        return {"measurements": ms} if ms else None

    def prom(v: BranchView) -> Inputs:
        qs = v.refs("questionnaire")
        return {"artifact_refs": qs} if (qs and own_domain) else None

    def monitor(v: BranchView) -> Inputs:
        return {"artifact_refs": monitored} if monitored else None

    stages = [Stage("timeline", "timeline.build", timeline)]
    if monitored:
        stages.append(Stage("monitor", "flap.monitor", monitor, reads=("observation", "doppler", "photo")))
    if wound_photos:
        stages += [Stage("qc", "photo.qc", qc, reads=PHOTO),
                   Stage("segment", "wound.segment", segment, ("qc",), reads=PHOTO),
                   Stage("measure", "wound.measure", measure, ("qc", "segment"), reads=PHOTO),
                   Stage("compare", "wound.compare", compare, ("measure",), reads=PHOTO)]
    if own_domain:
        stages.append(Stage("prom", "questionnaire.score", prom, reads=QUESTIONNAIRE))
    return stages


# -- R3 digital twin -------------------------------------------------------------------------------------
def _scans(v: BranchView) -> tuple[Optional[dict], Optional[dict]]:
    proc = v.procedure
    meshes = v.of_kind("mesh", "scan")
    if not proc:
        return (meshes[0] if meshes else None), None
    t = parse_ts(proc["event_at"])
    pre = [m for m in meshes if parse_ts(m["event_at"]) < t]
    post = [m for m in meshes if parse_ts(m["event_at"]) > t]
    return (pre[-1] if pre else None), (post[-1] if post else None)


def r3_stages(v: BranchView) -> list[Stage]:
    pre, post = _scans(v)
    proc = v.procedure
    scenarios = list(v.options.get("scenarios") or ["A", "B"])
    payload = (proc or {}).get("payload") or {}
    performed = payload.get("scenario_performed") or payload.get("scenario")

    def geometry(v: BranchView) -> Inputs:
        return {"artifact_ref": pre["ref"]} if pre else None

    def simulate(v: BranchView) -> Inputs:
        if not (pre and proc):
            return None
        params = v.options.get("twin_params") or {}
        out = {"artifact_ref": pre["ref"], "procedure_at": proc["event_at"], "scenarios": scenarios}
        if params:
            out["params"] = params
        return out

    def sensitivity(v: BranchView) -> Inputs:
        if not (pre and proc):
            return None
        return {"artifact_ref": pre["ref"], "procedure_at": proc["event_at"], "scenarios": scenarios}

    def calibrate(v: BranchView) -> Inputs:
        sim = v.out("simulate") or {}
        if not (post and sim.get("prediction_lock")):
            return None
        return {"prediction_lock": sim["prediction_lock"], "observed_ref": post["ref"],
                "scenario": performed or scenarios[0]}

    return [Stage("geometry", "twin.geometry", geometry),
            Stage("simulate", "twin.simulate", simulate, ("geometry",)),
            Stage("sensitivity", "twin.sensitivity", sensitivity, ("simulate",)),
            Stage("calibrate", "twin.calibrate", calibrate, ("simulate",))]


# -- R4 dynamic facial function --------------------------------------------------------------------------
def r4_stages(v: BranchView) -> list[Stage]:
    stages = []
    for rec in v.of_kind("video"):
        ref = rec["ref"]
        task = ((rec.get("payload") or {}).get("task")) or rec.get("view")
        seg_name, meas_name = f"segment:{ref}", f"measure:{ref}"

        def seg(v: BranchView, ref: str = ref, task: Any = task) -> Inputs:
            out = {"artifact_ref": ref}
            if task in ("smile", "brow"):
                out["task"] = task
            return out

        def meas(v: BranchView, ref: str = ref, seg_name: str = seg_name) -> Inputs:
            s = v.out(seg_name)
            return {"artifact_ref": ref, "segments": s} if s else None

        stages += [Stage(seg_name, "motion.segment", seg), Stage(meas_name, "motion.measure", meas, (seg_name,))]
    return stages


# -- R5 breast reconstruction ----------------------------------------------------------------------------
DEFAULT_BREAST_SCENARIO = {"type": "fat_graft", "side": "L", "volume_ml": 60}


def r5_stages(v: BranchView) -> list[Stage]:
    meshes = v.of_kind("mesh", "scan")
    scan = meshes[-1] if meshes else None

    def surface(v: BranchView) -> Inputs:
        return {"artifact_ref": scan["ref"]} if scan else None

    def simulate(v: BranchView) -> Inputs:
        if not scan or v.options.get("skip_simulation"):
            return None
        return {"artifact_ref": scan["ref"], "scenario": v.options.get("breast_scenario") or DEFAULT_BREAST_SCENARIO}

    def prom(v: BranchView) -> Inputs:
        qs = v.refs("questionnaire")
        return {"artifact_refs": qs} if qs else None

    return [Stage("surface", "breast.surface", surface, reads=("mesh",)),
            Stage("simulate", "breast.simulate", simulate, ("surface",), reads=("mesh",)),
            Stage("prom", "questionnaire.score", prom, reads=QUESTIONNAIRE)]


# -- R6 knowledge and education --------------------------------------------------------------------------
HIGH_IMPACT_CLAIMS = {"txa.reduces_bleeding", "txa.safety", "flap.early_return", "bleph.emergency_signs"}


def r6_stages(v: BranchView) -> list[Stage]:
    if v.purpose == "teaching":
        return [Stage("tutor", "tutor.stage", _tutor_inputs, stale_on=("trainee_action",))]
    claim_key = v.options.get("claim_key")

    def search(v: BranchView) -> Inputs:
        if not v.question:
            return None
        out: dict[str, Any] = {"query": v.question, "max_rewrites": int(v.options.get("max_rewrites", 2))}
        for k in ("claim_key", "procedure", "lang"):
            if v.options.get(k):
                out[k] = v.options[k]
        if v.options.get("indexes"):
            out["indexes"] = list(v.options["indexes"])
        return out

    def exceptions(v: BranchView) -> Inputs:
        if not v.question or not (claim_key in HIGH_IMPACT_CLAIMS or v.options.get("high_impact")):
            return None
        out = {"query": v.question}
        if claim_key:
            out["claim_key"] = claim_key
        if v.options.get("procedure"):
            out["procedure"] = v.options["procedure"]
        return out

    def kg(v: BranchView) -> Inputs:
        concept = v.options.get("kg_concept")
        return {"concept": concept, "depth": 1} if concept else None

    return [Stage("search", "evidence.search", search),
            Stage("exceptions", "evidence.exceptions", exceptions),
            Stage("kg", "kg.query", kg)]


def _tutor_inputs(v: BranchView) -> Inputs:
    stage_no = int(v.options.get("stage", 1))
    attempts = [a for a in v.trainee_attempts() if int(a.get("stage", stage_no)) == stage_no and a.get("attempt")]
    out: dict[str, Any] = {"case_ref": v.case["case_ref"], "stage": stage_no,
                           "completed_stages": list(v.options.get("completed_stages") or [])}
    if attempts:
        out["attempt"] = str(attempts[-1]["attempt"])
        out["attempt_no"] = len(attempts)
    return out


# -- R7 aesthetic preview ------------------------------------------------------------------------------------
def r7_stages(v: BranchView) -> list[Stage]:
    frontal = [r for r in v.of_kind("photo") if r.get("view") == "frontal"]
    photo = frontal[-1] if frontal else None
    region = v.options.get("region", "nose")

    def qc(v: BranchView) -> Inputs:
        return {"artifact_refs": [photo["ref"]], "require_scale": False} if photo else None

    def propose(v: BranchView) -> Inputs:
        return {"artifact_ref": photo["ref"], "region": region} if photo else None

    def region_gap(v: BranchView) -> Optional[dict]:
        if not photo:
            return None
        conf = v.regions().get(photo["ref"])
        base = {"ref": photo["ref"], "type": "region_confirm", "audience": "clinician", "blocking": True,
                "options": [region]}
        if not conf:
            return {**base, "gap_id": f"GAP-REGION-{photo['ref']}",
                    "text": f"Confirm the region to change on the frontal photograph ({region} only). "
                            f"Check the proposed outline first; drag its corners if it needs adjusting."}
        poly = conf.get("polygon")
        if poly is None:
            return None  # the proposed outline was accepted as shown
        if not preview.valid_polygon(poly):
            problem = "is not a valid outline on this photograph"
        else:
            lm = faces.frontal_landmarks(dict((photo.get("payload") or {}).get("params") or {}))
            chk = preview.check_outline(poly, lm, region)
            if chk["ok"]:
                return None
            parts = []
            if chk["covers_protected"]:
                parts.append("covers protected features (" + ", ".join(preview.feature_name(k) for k in chk["covers_protected"]) + ")")
            if chk["misses_required"]:
                parts.append("leaves out " + ", ".join(preview.feature_name(k) for k in chk["misses_required"]))
            problem = " and ".join(parts)
        # A new gap id, so the earlier answered question does not hide the re-ask.
        return {**base, "gap_id": f"GAP-REGION-{photo['ref']}-{conf['count']}",
                "text": f"The adjusted outline {problem}. Confirm an outline that covers the {region} only; "
                        f"nothing is generated until then."}

    def generate(v: BranchView) -> Inputs:
        if not photo or photo["ref"] not in _usable_photos(v):
            return None
        return {"artifact_ref": photo["ref"], "region": v.regions()[photo["ref"]].get("region") or region,
                "variants": int(v.options.get("variants", 3)), "seed": int(v.options.get("seed", 7)),
                "intensity": v.options.get("intensity", "subtle")}

    def review(v: BranchView) -> Inputs:
        gen = v.out("generate")
        if not gen:
            return None
        return {"artifact_ref": gen["ref"], "region": (gen.get("region") or {}).get("name", region),
                "variants": gen["variants"]}

    return [Stage("qc", "photo.qc", qc, reads=PHOTO),
            Stage("region", "preview.region", propose, ("qc",), reads=PHOTO),
            Stage("generate", "preview.generate", generate, ("qc", "region"), blocking_gap=region_gap,
                  stale_on=("region_confirm",), reads=PHOTO),
            Stage("review", "preview.review", review, ("generate",), reads=PHOTO, stale_on=("region_confirm",))]


STAGE_FACTORIES: dict[str, Callable[[BranchView], list[Stage]]] = {
    "R1": r1_stages, "R2": r2_stages, "R3": r3_stages, "R4": r4_stages,
    "R5": r5_stages, "R6": r6_stages, "R7": r7_stages,
}


def stages_for(view: BranchView) -> list[Stage]:
    return STAGE_FACTORIES[view.route](view)
