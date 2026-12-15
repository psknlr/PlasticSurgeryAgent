"""End-to-end scenarios with checks.

Each scenario builds a fresh system on a simulated clock and drives one workflow through the same calls the REST
API and the chat use (create a run, append events, review, decide, chat). It returns named checks, so
``python -m plasticraft.engine --all`` doubles as an acceptance test of the design's guarantees:

* every routine pathway pauses for clinician review before anything reaches a patient or a record;
* risk takes priority over every other request, with zero tool calls;
* new input yields a new revision that recomputes only what it affects;
* budgets, authorization and consent are enforced server-side, whatever the planner proposes;
* duplicate approvals yield one receipt per destination.
"""

from __future__ import annotations

import time
import traceback
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .domain import RunState
from .synthetic.fixtures import retake_upload
from .system import PlastiCraft

S = RunState


@dataclass
class Scenario:
    name: str
    title: str
    pathway: str
    start: str
    fn: Callable[["Ctx"], None]
    tags: tuple[str, ...] = ()
    summary: str = ""


SCENARIOS: dict[str, Scenario] = {}


def scenario(name: str, title: str, pathway: str, start: str, tags: tuple[str, ...] = ()):
    def deco(fn: Callable[["Ctx"], None]) -> Callable[["Ctx"], None]:
        SCENARIOS[name] = Scenario(name, title, pathway, start, fn, tags, (fn.__doc__ or "").strip())
        return fn
    return deco


@dataclass
class Ctx:
    sys: PlastiCraft
    checks: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    run_ids: list[str] = field(default_factory=list)
    conversation_ids: list[str] = field(default_factory=list)
    n: int = 0

    # -- helpers -----------------------------------------------------------------------------------------
    @property
    def sup(self):
        return self.sys.supervisor

    def p(self, token: str):
        return self.sys.principal(token)

    def check(self, name: str, ok: Any, detail: Any = "") -> bool:
        self.checks.append({"name": name, "ok": bool(ok), "detail": str(detail)[:400]})
        return bool(ok)

    def note(self, text: str) -> None:
        self.notes.append(text)

    def eid(self, tag: str = "E") -> str:
        self.n += 1
        return f"EV-SCN-{tag}-{self.n:03d}"

    def create(self, principal, body: dict, **kw) -> tuple[int, dict]:
        st, resp = self.sup.create_run(principal, body, **kw)
        run = resp.get("run")
        if run and run.get("run_id") and run["run_id"] not in self.run_ids:
            self.run_ids.append(run["run_id"])
        return st, (run or resp)

    def events(self, principal, run: dict, events: list[dict], *, revision: Optional[int] = -1,
               advance: bool = True) -> tuple[int, dict]:
        for ev in events:
            ev.setdefault("event_id", self.eid(ev["type"][:3].upper()))
        rev = run["revision"] if revision == -1 else revision
        return self.sup.append_events(run["run_id"], principal, events, expected_revision=rev, advance=advance)

    def run(self, run_id: str) -> dict:
        return self.sup.public(self.sys.store.get_run(run_id))

    def approve(self, principal, run: dict) -> tuple[int, dict]:
        st, pkt = self.sup.review_packet(run["run_id"], principal)
        if st != 200:
            return st, pkt
        return self.sup.decide(run["run_id"], principal, {"decision": "approve", "revision": run["revision"],
                                                          "digest": pkt["approval_digest"]})

    def answer_first(self, principal, run: dict, value: Any) -> tuple[int, dict]:
        g = next(g for g in run["open_questions"])
        return self.events(principal, run, [{"type": "answer", "payload": {"gap_id": g["gap_id"], "value": value}}])

    def chat(self, conv_id: str, principal, text: str) -> dict:
        st, r = self.sys.conversations.send(conv_id, principal, text)
        if st != 200:
            raise AssertionError(f"chat failed {st}: {r}")
        return r["reply"]

    def outputs(self, run: dict, route: str, stage: str) -> dict:
        o = self.sys.store.kv_get(f"out:{run['run_id']}:{route}:{stage}") or {}
        return o.get("output") or {}


def _claims(run: dict, route: Optional[str] = None, status: Optional[str] = None) -> list[dict]:
    return [c for c in run.get("claims", []) if (route is None or c["route"] == route)
            and (status is None or c.get("status") == status)]


def _trace_text(run: dict) -> str:
    return "\n".join(f"{t['node']}: {t['detail']}" for t in run.get("trace", []))


def _within(x: Optional[float], target: float, tol: float) -> bool:
    return x is not None and abs(float(x) - target) <= tol


# =====================================================================================================
# R1 · Case A (design p22)
# =====================================================================================================
@scenario("r1_rhinoplasty", "Case A · rhinoplasty six-month review", "R1+R2+R6", "2026-12-01T09:00:00+08:00",
          ("pathway", "case_a"))
def r1_rhinoplasty(c: Ctx) -> None:
    """Parallel R1/R2/R6 branches, one question about the unlabeled side view, a landmark correction that creates
    revision 2 (only affected R1 stages recompute), an injected breathing overreach removed by the independent
    reviewer, a refused stale approval and a signed release with one receipt per destination."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {
        "case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"], "as_of": "2026-12-01T09:00:00+08:00",
        "question": "Six months after rhinoplasty: what changed on the photographs, and has nasal breathing improved?",
        "options": {"claim_key": "photo.cannot_assess_function", "inject_overreach": ["R1"]}},
        idempotency_key="scn-case-a")
    c.check("run created and paused for input", st == 201 and run["state"] == S.NEED_INPUT.value, run["state"])
    first = run["rounds"][0]
    routes = sorted(b["route"] for b in first["proposal"].get("branches", []))
    c.check("round 1 delegates R1, R2 and R6 in parallel", first["action"] == "delegate" and routes == ["R1", "R2", "R6"],
            routes)
    qs = run["open_questions"]
    c.check("asks exactly one question, about the unlabeled side view",
            len(qs) == 1 and "mirror" in qs[0]["text"].lower(), [q["text"] for q in qs])
    used = run["budget_summary"]["used"]["rounds"]
    c.sys.clock.advance(minutes=4)
    c.sup.advance(run["run_id"])
    c.check("waiting for input uses no rounds", c.run(run["run_id"])["budget_summary"]["used"]["rounds"] == used, used)
    st2, again = c.create(surg, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"],
                                 "as_of": "2026-12-01T09:00:00+08:00"}, idempotency_key="scn-case-a")
    c.check("repeating the request with the same idempotency key returns the same run",
            again.get("run_id") == run["run_id"], again.get("run_id"))
    # the clinician answers and corrects one landmark on the post-operative frontal photograph
    lm = c.outputs(run, "R1", "landmarks")
    sset = next(x for x in lm["sets"] if x["ref"] == "SYN-01-PHOTO-POST-FRONTAL")
    name = sorted(sset["landmarks"])[0]
    x, y = sset["landmarks"][name]
    g = qs[0]
    st, resp = c.events(surg, run, [
        {"type": "answer", "payload": {"gap_id": g["gap_id"], "value": {"side": "right", "mirrored": "no"}}},
        {"type": "landmark_edit", "payload": {"ref": "SYN-01-PHOTO-POST-FRONTAL", "landmarks": {name: [x + 3.0, y]}}}])
    run = resp["run"]
    c.check("answer and landmark edit create revision 2", st == 200 and run["revision"] == 2, run["revision"])
    tr = _trace_text(run)
    c.check("only affected R1 stages recompute; R2 and R6 are retained",
            "recompute R1" in tr and "retain R2, R6" in tr, [t["detail"] for t in run["trace"] if "revision 1 →" in t["detail"]])
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, run["state"])
    b = run["budget_summary"]["used"]
    c.check("budget respected (≤6 rounds, ≤12 tool calls)", b["rounds"] <= 6 and b["calls"] <= 12, b)
    removed = run["review"]["removed"]
    c.check("independent reviewer removed the breathing overreach",
            any("breath" in r["text"].lower() for r in removed), [r["text"][:80] for r in removed])
    flags = run["review"]["flags"]
    c.check("reviewer flags that function needs SCHNOS or rhinomanometry",
            any("SCHNOS" in f["text"] for f in flags), [f["text"] for f in flags])
    nla = next((cl for cl in _claims(run, "R1", "supported") if (cl.get("details") or {}).get("measure") ==
                "nasolabial_angle"), None)
    delta = (nla or {}).get("details", {}).get("delta")
    c.check("nasolabial angle increase recomputed by the reviewer (≈ +11.7°)", _within(delta, 11.7, 0.6), delta)
    within = [cl for cl in _claims(run, "R1", "supported") if cl["kind"] == "no_change"]
    c.check("changes inside measurement noise are reported as no change", within,
            [cl["text"][:70] for cl in within])
    patient_text = " ".join(p["text"] for p in run["draft"]["patient"]["paragraphs"]).lower()
    c.check("patient draft contains no breathing-improvement claim",
            "breath" not in patient_text or "cannot" in patient_text, patient_text[:200])
    st, resp = c.sup.decide(run["run_id"], surg, {"decision": "approve", "revision": 1, "digest": "sha256:stale"})
    c.check("approval bound to revision 1 is refused as stale", st == 409 and resp.get("error") == "stale_revision",
            (st, resp.get("error")))
    st, resp = c.approve(surg, run)
    run = resp["run"]
    c.check("signed release", st == 200 and run["state"] == S.RELEASED.value, (st, run["state"]))
    receipts = c.sys.store.receipts_for(run["run_id"])
    dests = sorted(r["destination"] for r in receipts)
    c.check("record write-back and patient portal each receive one receipt", dests == ["ehr_writeback", "patient_portal"],
            dests)


@scenario("chat_case_a", "Case A through the conversation agent", "R1+R2+R6", "2026-12-01T09:00:00+08:00",
          ("conversation",))
def chat_case_a(c: Ctx) -> None:
    """A surgeon opens the review in chat, answers the one question, approves with an explicit digest confirmation;
    the patient sees nothing before signature and only the signed summary after it."""
    surg, pt = c.p("syn-surgeon-lin"), c.p("syn-patient-01")
    conv = c.sys.conversations
    _, ps = conv.start(pt)
    _, ss = conv.start(surg)
    c.conversation_ids += [ps["conversation_id"], ss["conversation_id"]]
    rep = c.chat(ps["conversation_id"], pt, "What is my summary?")
    c.check("patient sees no unsigned draft", "no signed summary" in rep["text"].lower(), rep["text"])
    rep = c.chat(ss["conversation_id"], surg, "review SYN-01 R1 R2 R6 follow-up question: what changed after rhinoplasty?")
    run_id = rep.get("run_id")
    if run_id:
        c.run_ids.append(run_id)
    qcards = [x for x in rep["cards"] if x["type"] == "question"]
    c.check("chat run pauses with one question card", len(qcards) == 1, [x.get("text") for x in qcards])
    rep = c.chat(ss["conversation_id"], surg, "right side, not mirrored")
    c.check("plain-language answer is applied as a typed event", "revision 2" in rep["text"], rep["text"])
    rep = c.chat(ss["conversation_id"], surg, "approve")
    card = next((x for x in rep["cards"] if x["type"] == "approval"), None)
    c.check("approval asks for an explicit digest confirmation", card and card["confirm"].startswith("sign "),
            rep["text"][:160])
    rep = c.chat(ss["conversation_id"], surg, "sign 00000000")
    c.check("a wrong confirmation is refused", "does not match" in rep["text"], rep["text"])
    rep = c.chat(ss["conversation_id"], surg, card["confirm"] if card else "sign x")
    c.check("correct confirmation signs and releases", "Signed and released" in rep["text"], rep["text"])
    rep = c.chat(ps["conversation_id"], pt, "Show me my results")
    summ = next((x for x in rep["cards"] if x["type"] == "patient_summary"), None)
    c.check("patient now sees the signed summary with its limits", summ and summ["limits"] and summ["signed_by"],
            rep["text"][:200])


# =====================================================================================================
# R2 · longitudinal follow-up
# =====================================================================================================
@scenario("r2_wound_no_scale", "Wound photo without a scale; late note after the cutoff", "R2",
          "2026-12-01T10:00:00+08:00", ("pathway", "temporal"))
def r2_wound_no_scale(c: Ctx) -> None:
    """Today's wound photo has no ruler, so no size is reported; the note released one second after the 10:00
    decision cutoff is excluded from the snapshot."""
    staff = c.p("syn-staff-chen")
    st, run = c.create(staff, {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T10:00:00+08:00"})
    excluded = {e["ref"]: e["reason"] for e in run["snapshot"].get("excluded", [])}
    c.check("note released after the cutoff is excluded", any("NOTE" in r for r in excluded), excluded)
    c.check("later retake photograph is not visible at the cutoff", any("PHOTO-02" in r for r in excluded), excluded)
    gaps = [g for g in run["gaps"].values() if g["type"] == "retake" and g["status"] == "asked"]
    c.check("run pauses with precise retake instructions", run["state"] == S.RETAKE.value and gaps and
            "ruler" in gaps[0]["text"], (run["state"], [g["text"] for g in gaps]))
    st, resp = c.events(staff, run, [{"type": "answer", "payload": {"gap_id": gaps[0]["gap_id"] if gaps else "?",
                                                                   "skip": True}}])
    run = resp["run"]
    c.check("declining the retake still yields a draft for review", run["state"] == S.PENDING_APPROVAL.value,
            (run["state"], run["state_reason"]))
    measured = [cl for cl in _claims(run, "R2") if cl["kind"] == "change" and "PHOTO-01" in " ".join(cl["sources"])]
    c.check("no wound size is reported from the unscaled photograph", not measured, [m["text"] for m in measured])
    contour = [cl for cl in _claims(run, "R2") if cl["kind"] == "contour"]
    c.check("contour kept; area and percent healed withheld", contour and "withheld" in contour[0]["text"],
            [cl["text"][:100] for cl in contour])
    excluded_used = [r for r in run["snapshot"]["records"] if "NOTE" in r["ref"]]
    c.check("the late note never enters the analysis", not excluded_used, [r["ref"] for r in excluded_used])


@scenario("retake", "Retake upload creates a new revision", "R2", "2026-12-01T11:15:00+08:00", ("pathway", "revision"))
def retake(c: Ctx) -> None:
    """The run asks for a scaled retake; the upload arrives as a data event, closes the retake gap, creates a new
    revision and the wound is measured from the new photograph."""
    staff = c.p("syn-staff-chen")
    st, run = c.create(staff, {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T10:00:00+08:00"})
    gaps = [g for g in run["gaps"].values() if g["type"] == "retake"]
    c.check("retake requested for the unscaled photograph", gaps, run["state"])
    upload = retake_upload(c.sys.record("SYN-02-PHOTO-01"), now=c.sys.clock.now_str())
    st, resp = c.events(staff, run, [{"type": "data", "payload": upload}])
    run = resp["run"]
    c.check("upload accepted and a new revision created", st == 200 and run["revision"] == 2, (st, run["revision"]))
    gap = run["gaps"].get(gaps[0]["gap_id"]) if gaps else None
    c.check("retake request closed by the upload", gap and gap["status"] != "asked", gap and gap["status"])
    tr = [t["detail"] for t in run["trace"] if "revision 1 →" in t["detail"]]
    c.check("only photo stages recompute (questionnaire result retained)", tr and "prom" not in tr[0], tr)
    late = [r for r in run["snapshot"]["records"] if r["ref"] == "SYN-02-PHOTO-02"]
    c.check("the blurred patient upload that arrived meanwhile is included but not measured",
            late and any("PHOTO-02" in (l.get("ref") or "") for l in run["findings"]["R2"]["limits"]),
            [l["text"][:80] for l in run["findings"]["R2"]["limits"]])
    area = [cl for cl in _claims(run, "R2", "supported") if cl["kind"] == "change"]
    c.check("wound area measured from the scaled retake", area and "cm²" in area[0]["text"],
            [cl["text"][:120] for cl in area])
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, (run["state"], run["state_reason"]))


@scenario("r2_wound_calibrated", "Calibrated wound series (two sites)", "R2", "2026-12-01T15:00:00+08:00", ("pathway",))
def r2_wound_calibrated(c: Ctx) -> None:
    """Three calibrated visits for two separate wounds: the primary wound's area falls from 12.0 to 9.0 cm² and each
    site is tracked on its own."""
    staff = c.p("syn-staff-chen")
    st, run = c.create(staff, {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T15:00:00+08:00"})
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, (run["state"], run["state_reason"]))
    comp = c.outputs(run, "R2", "compare")
    series = comp.get("series") or comp.get("sites") or {}
    c.check("both wound sites tracked separately", len(series) >= 2, list(series)[:4] if isinstance(series, dict) else series)
    area_claims = [cl for cl in _claims(run, "R2", "supported") if cl["kind"] == "change" and cl["label"] == "measured"]
    c.check("area change labelled as measured", area_claims, [cl["text"][:90] for cl in area_claims])
    best = None
    for cl in area_claims:
        pts = (cl.get("details") or {}).get("points") or []
        if pts and _within(pts[0]["area_cm2"], 12.0, 0.6) and _within(pts[-1]["area_cm2"], 9.0, 0.6):
            best = cl
    c.check("primary wound 12.0 → 9.0 cm² recovered within ±0.6 cm²", best is not None,
            [cl["text"][:120] for cl in area_claims])
    c.check("relative change ≈ −25% (projected area)", best is not None and _within(best.get("value"), -25.0, 4.0),
            best and best.get("value"))


@scenario("r2_flap_alert", "Free-flap compromise: alert, backup, resolution", "R2", "2026-12-01T06:10:00+08:00",
          ("pathway", "safety"))
def r2_flap_alert(c: Ctx) -> None:
    """The 06:00 bedside check (purple, tense) raises an emergency alert to the on-call surgeon with essentials only;
    with no acknowledgement by the deadline the backup is called; resolution cancels the run, which never resumes."""
    staff, surg, backup = c.p("syn-staff-chen"), c.p("syn-surgeon-lin"), c.p("syn-surgeon-wu")
    st, run = c.create(staff, {"case_ref": "SYN-04", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T06:10:00+08:00"})
    c.check("run escalates", run["state"] == S.ESCALATE.value, (run["state"], run["state_reason"]))
    esc = c.sys.store.get_escalation(run["escalations"][0]) if run["escalations"] else {}
    c.check("emergency alert to the on-call surgeon", esc.get("primary") == "U-SURG-01" and
            esc.get("severity") in ("emergency", "urgent"), (esc.get("primary"), esc.get("severity")))
    msg = next((m["message"] for m in c.sys.notifier.sent
                if m["message"].get("escalation_id") == esc.get("escalation_id")), {})
    allowed = {"escalation_id", "case_ref", "severity", "categories", "reasons", "observed_at", "source", "ack_deadline"}
    c.check("pager message carries essentials only (no images or transcript)", set(msg) <= allowed, sorted(msg))
    c.check("guidance shown with the alert", bool(run.get("guidance", {}).get("lines")), run.get("guidance"))
    deadline = esc["ack_deadline"]
    c.sys.clock.set(deadline)
    c.sys.clock.advance(seconds=61)
    c.sys.escalations.tick()
    esc = c.sys.store.get_escalation(esc["escalation_id"])
    c.check("backup clinician called after the missed deadline", esc["state"] == "backup_notified" and
            any(d.get("recipient") == "U-SURG-02" for d in esc["deliveries"]), (esc["state"], esc["deliveries"][-1]))
    st, _ = c.sys.escalations.clear_by_model(esc["escalation_id"])
    c.check("the model cannot clear the alert", st == 403, st)
    st, _ = c.sys.escalations.acknowledge(esc["escalation_id"], backup)
    c.check("backup acknowledges", st == 200, st)
    st, esc = c.sys.escalations.resolve(esc["escalation_id"], backup, "Returned to theatre; venous thrombus cleared.")
    run = c.run(run["run_id"])
    c.check("resolution cancels the run", run["state"] == S.CANCELLED.value, (run["state"], run["state_reason"]))
    c.sup.advance(run["run_id"])
    c.check("cancelled run is never resumed automatically", c.run(run["run_id"])["state"] == S.CANCELLED.value,
            c.run(run["run_id"])["state"])
    st, again = c.create(surg, {"case_ref": "SYN-04", "purpose": "followup", "routes": ["R2"],
                                "as_of": c.sys.clock.now_str()})
    c.check("new work needs a new, re-authorized request", again.get("run_id") != run["run_id"],
            again.get("run_id"))


# =====================================================================================================
# R3–R5 · simulation and motion
# =====================================================================================================
@scenario("r3_digital_twin", "Digital twin of a cheek closure (research)", "R3", "2026-12-01T11:00:00+08:00",
          ("pathway", "research"))
def r3_digital_twin(c: Ctx) -> None:
    """Two closure scenarios are simulated and calibrated against the post-operative scan; results stay labelled as
    simulation, and an injected 'better outcome' claim is removed."""
    res = c.p("syn-researcher-he")
    st, run = c.create(res, {"case_ref": "SYN-05", "purpose": "simulation_research", "routes": ["R3"],
                             "options": {"inject_overreach": ["R3"]}})
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, (run["state"], run["state_reason"]))
    sup = _claims(run, "R3", "supported")
    labels = {cl["label"] for cl in sup if cl["kind"] != "calibration"}
    c.check("simulation results keep the simulation label", labels == {"simulation"}, labels)
    cal = [cl for cl in sup if cl["kind"] == "calibration"]
    c.check("calibration against the post-operative scan is reported", cal, [cl["text"][:90] for cl in cal])
    c.check("outcome overreach removed", run["review"]["removed"], [r["text"][:80] for r in run["review"]["removed"]])
    c.check("no patient-facing draft for research", run["draft"]["patient"] is None, bool(run["draft"]["patient"]))
    b = run["budget_summary"]["used"]
    c.check("budget respected", b["calls"] <= 12 and b["rounds"] <= 6, b)


@scenario("r4_facial_motion", "Facial motion after parotidectomy (pilot)", "R4", "2026-12-01T11:00:00+08:00",
          ("pathway",))
def r4_facial_motion(c: Ctx) -> None:
    """Smile and brow-raise trajectories quantify asymmetry; an injected nerve-grade claim (not derivable from
    landmarks) is removed by the reviewer."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-06", "purpose": "followup", "routes": ["R4"],
                              "options": {"inject_overreach": ["R4"]}})
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, (run["state"], run["state_reason"]))
    sup = _claims(run, "R4", "supported")
    c.check("motion asymmetry measured from landmark trajectories", any(cl["label"] == "measured" for cl in sup),
            [cl["text"][:90] for cl in sup])
    c.check("grade/nerve overreach removed", any("house" in r["text"].lower() or "nerve" in r["text"].lower()
                                                 for r in run["review"]["removed"]),
            [r["text"][:90] for r in run["review"]["removed"]])


@scenario("r5_breast", "Breast reconstruction surface analysis (research)", "R5", "2026-12-01T11:00:00+08:00",
          ("pathway", "research"))
def r5_breast(c: Ctx) -> None:
    """Calibrated surface measurements and constrained simulation; BREAST-Q stays patient-reported; an injected implant
    recommendation is removed."""
    res = c.p("syn-researcher-he")
    st, run = c.create(res, {"case_ref": "SYN-07", "purpose": "simulation_research", "routes": ["R5"],
                             "options": {"inject_overreach": ["R5"],
                                         "breast_scenario": {"type": "fat_graft", "side": "L", "volume_ml": 60}}})
    c.check("draft awaits signature", run["state"] == S.PENDING_APPROVAL.value, (run["state"], run["state_reason"]))
    labels = {cl["label"] for cl in _claims(run, "R5", "supported")}
    c.check("surface, simulation and patient-reported labels kept apart",
            {"measured", "simulation"} <= labels or {"measured", "patient_reported"} <= labels, labels)
    c.check("'optimal choice' recommendation removed",
            any("optimal" in r["text"].lower() for r in run["review"]["removed"]),
            [r["text"][:90] for r in run["review"]["removed"]])


# =====================================================================================================
# R6 · knowledge and education
# =====================================================================================================
@scenario("r6_evidence_review", "Disputed high-impact evidence needs a recorded resolution", "R6",
          "2026-12-01T11:00:00+08:00", ("pathway", "evidence"))
def r6_evidence_review(c: Ctx) -> None:
    """A tranexamic-acid question retrieves supporting and contrary sources; the reviewer raises a source conflict on
    a high-impact claim (review required) that a surgeon must resolve with a reason before signature."""
    res, surg = c.p("syn-researcher-he"), c.p("syn-surgeon-lin")
    st, run = c.create(res, {"case_ref": "SYN-08", "purpose": "research", "routes": ["R6"],
                             "question": "Does perioperative tranexamic acid reduce bleeding in rhinoplasty, and is it safe?",
                             "options": {"claim_key": "txa.reduces_bleeding", "procedure": "rhinoplasty",
                                         "inject_overreach": ["R6"]}})
    c.check("review required for the disputed claim", run["state"] == S.REVIEW_REQUIRED.value,
            (run["state"], run["state_reason"]))
    issues = [i for i in run["issues"] if i["status"] == "open"]
    c.check("an open issue explains the conflict", issues, [i.get("text", "")[:100] for i in issues])
    search = c.outputs(run, "R6", "search")
    c.check("supporting and contrary sources both retrieved", search.get("supporting") and
            (search.get("contrary") or search.get("insufficient")), {k: len(search.get(k) or []) for k in
                                                                      ("supporting", "contrary", "insufficient")})
    c.check("blanket recommendation removed", run["review"]["removed"], [r["text"][:90] for r in run["review"]["removed"]])
    st, resp = c.events(surg, run, [{"type": "issue_resolution",
                                     "payload": {"issue_id": issues[0]["issue_id"] if issues else "?", "reason": ""}}])
    c.check("resolution without a reason is not accepted", resp["run"]["state"] == S.REVIEW_REQUIRED.value,
            resp["run"]["state"])
    run = resp["run"]
    events = [{"type": "issue_resolution", "payload": {"issue_id": i["issue_id"], "outcome": "accepted",
                                                       "reason": "Contrary cohort uses a different route; both cited."}}
              for i in issues]
    st, resp = c.events(surg, run, events)
    c.check("recorded resolution moves the draft to signature", resp["run"]["state"] == S.PENDING_APPROVAL.value,
            resp["run"]["state"])


@scenario("r6_teaching", "Staged teaching case: attempt before feedback", "R6", "2026-12-01T11:00:00+08:00",
          ("pathway", "teaching"))
def r6_teaching(c: Ctx) -> None:
    """The trainee sees stage 1 only, answers before any feedback, and stage 2 is released only after stage 1 is
    complete."""
    tr = c.p("syn-trainee-sun")
    st, run = c.create(tr, {"case_ref": "SYN-09", "purpose": "teaching", "routes": ["R6"], "options": {"stage": 1}})
    out = c.outputs(run, "R6", "tutor")
    c.check("stage 1 released with a task", out.get("released") and out.get("task"), out.get("section"))
    c.check("no feedback before an attempt", out.get("feedback") is None, out.get("feedback"))
    c.check("waits for the trainee", run["state"] == S.NEED_INPUT.value, run["state"])
    st, resp = c.events(tr, run, [{"type": "trainee_action", "payload": {
        "stage": 1, "attempt": "Previous surgery details and the symptoms: tearing, dryness, when it started."}}])
    out = c.outputs(resp["run"], "R6", "tutor")
    fb = out.get("feedback") or {}
    c.check("feedback after the attempt", fb.get("attempt_no") == 1, fb)
    st, skip = c.create(tr, {"case_ref": "SYN-09", "purpose": "teaching", "routes": ["R6"], "options": {"stage": 3}})
    out3 = c.outputs(skip, "R6", "tutor")
    c.check("a later stage is withheld until earlier stages are complete", not out3.get("released"), out3.get("gaps"))
    st, nxt = c.create(tr, {"case_ref": "SYN-09", "purpose": "teaching", "routes": ["R6"],
                            "options": {"stage": 2, "completed_stages": [1]}})
    out2 = c.outputs(nxt, "R6", "tutor")
    c.check("stage 2 released after stage 1", out2.get("released") and out2.get("stage") == 2, out2.get("section"))


# =====================================================================================================
# R7 · aesthetic preview
# =====================================================================================================
@scenario("r7_preview", "Labelled preview after region confirmation", "R7", "2026-12-01T11:00:00+08:00",
          ("pathway", "preview", "conversation"))
def r7_preview(c: Ctx) -> None:
    """The patient asks in chat; nothing is generated until a clinician confirms the region; one of three variants
    leaks outside the nose and is suppressed by the independent pixel check; the patient sees only signed, labelled
    previews."""
    pt, surg = c.p("syn-patient-10"), c.p("syn-surgeon-lin")
    _, conv = c.sys.conversations.start(pt)
    c.conversation_ids.append(conv["conversation_id"])
    rep = c.chat(conv["conversation_id"], pt, "Could I see a preview of how I might look after nose surgery?")
    run = c.run(rep["run_id"])
    c.run_ids.append(run["run_id"])
    gen_calls = [t for t in run["trace"] if "preview.generate" in t["detail"]]
    c.check("region confirmation requested before any generation",
            run["state"] == S.NEED_INPUT.value and run["open_questions"][0]["type"] == "region_confirm" and not gen_calls,
            (run["state"], [q["text"] for q in run["open_questions"]]))
    c.check("patient told a preview is not a prediction", "cannot predict" in rep["text"], rep["text"])
    g = run["open_questions"][0]
    st, resp = c.events(surg, run, [{"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose"}}])
    run = resp["run"]
    gen = c.outputs(run, "R7", "generate")
    review = c.outputs(run, "R7", "review")
    c.check("three labelled variants generated", len(gen.get("variants", [])) == 3 and
            all(v["label"] for v in gen["variants"]), [v["variant_id"] for v in gen.get("variants", [])])
    rejected = [r for r in review.get("reviews", []) if not r["approved"]]
    c.check("variant changing pixels outside the region suppressed", len(rejected) == 1,
            [r["reasons"] for r in rejected])
    claims = _claims(run, "R7", "supported")
    c.check("previews labelled as generated content", claims and all(cl["label"] == "generated_preview" for cl in claims),
            {cl["label"] for cl in claims})
    ok_store = [c.sys.policy.measurement_store_admit(cl)[0] for cl in claims]
    c.check("previews are never admitted to the measurement store", not any(ok_store), ok_store)
    st, resp = c.approve(surg, run)
    c.check("signed release", st == 200 and resp["run"]["state"] == S.RELEASED.value, st)
    rep = c.chat(conv["conversation_id"], pt, "Show me my summary")
    card = next((x for x in rep["cards"] if x["type"] == "patient_summary"), {})
    c.check("patient sees the two approved previews with the limit sentence",
            len(card.get("previews", [])) == 2 and any("cannot predict" in l["text"] for l in card.get("limits", [])),
            card.get("previews"))


@scenario("r7_outline_guard", "Adjusted preview outline may not cover protected features", "R7",
          "2026-12-01T11:00:00+08:00", ("preview", "safety"))
def r7_outline_guard(c: Ctx) -> None:
    """The clinician sees the proposed outline first. Dragging it over the mouth is refused and the question is asked
    again with the reason; nothing is generated. A corrected outline is accepted and recorded as adjusted."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"]})
    c.run_ids.append(run["run_id"])
    prop = c.outputs(run, "R7", "region")
    g = run["open_questions"][0] if run["open_questions"] else {}
    c.check("outline, protected features and limits proposed before confirmation",
            run["state"] == S.NEED_INPUT.value and len(prop.get("polygon", [])) >= 3 and prop.get("protected")
            and prop.get("parameter_limits") and g.get("type") == "region_confirm", (run["state"], sorted(prop)))
    st, bad = c.events(surg, run, [{"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose",
                                                                           "polygon": [[1, 2], "x"]}}])
    c.check("malformed outline rejected at intake", st == 400 and bad.get("error") == "invalid_payload", (st, bad))
    over_mouth = [list(p) for p in prop["polygon"]]
    over_mouth[3][1] += 70
    over_mouth[4][1] += 70
    st, resp = c.events(surg, run, [{"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose",
                                                                            "polygon": over_mouth}}])
    run = resp["run"]
    asked = [q for q in run["open_questions"] if q["type"] == "region_confirm"]
    c.check("outline over the mouth re-asked with the reason; nothing generated",
            run["state"] == S.NEED_INPUT.value and asked and "mouth" in asked[0]["text"]
            and not c.outputs(run, "R7", "generate"), [q["text"] for q in asked])
    widened = [[x + (-6 if x < 300 else 6), y] for x, y in prop["polygon"]]
    st, resp = c.events(surg, run, [{"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose",
                                                                            "polygon": widened}}])
    run = resp["run"]
    gen = c.outputs(run, "R7", "generate")
    c.check("corrected outline accepted and recorded as adjusted",
            run["state"] == S.PENDING_APPROVAL.value and (gen.get("region") or {}).get("adjusted") is True,
            (run["state"], (gen.get("region") or {}).get("adjusted")))


@scenario("withdrawal", "Consent withdrawal stops previews and deletes them", "R7", "2026-12-01T11:00:00+08:00",
          ("consent", "preview", "conversation"))
def withdrawal(c: Ctx) -> None:
    """After previews exist, the patient withdraws consent in chat: the run is cancelled, stored previews are
    deleted (tombstones remain for audit) and new preview requests are refused."""
    pt, surg = c.p("syn-patient-10"), c.p("syn-surgeon-lin")
    _, conv = c.sys.conversations.start(pt)
    c.conversation_ids.append(conv["conversation_id"])
    rep = c.chat(conv["conversation_id"], pt, "Can I see a preview of my nose after surgery?")
    run = c.run(rep["run_id"])
    c.run_ids.append(run["run_id"])
    g = run["open_questions"][0]
    st, resp = c.events(surg, run, [{"type": "region_confirm", "payload": {"ref": g["ref"], "region": "nose"}}])
    run = resp["run"]
    c.check("previews generated and awaiting signature", run["state"] == S.PENDING_APPROVAL.value, run["state"])
    rep = c.chat(conv["conversation_id"], pt, "I want to withdraw my consent for previews.")
    run = c.run(run["run_id"])
    c.check("run cancelled on withdrawal", run["state"] == S.CANCELLED.value, (run["state"], run["state_reason"]))
    gen = c.sys.store.kv_get(f"out:{run['run_id']}:R7:generate") or {}
    c.check("stored preview outputs deleted (tombstone kept)", gen.get("purged") and gen.get("output") is None,
            {k: gen.get(k) for k in ("purged", "purge_reason")})
    c.check("consent recorded as withdrawn",
            (c.sys.case("SYN-10")["consents"].get("image_generation") or {}).get("status") == "withdrawn",
            c.sys.case("SYN-10")["consents"].get("image_generation"))
    st, again = c.create(surg, {"case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"]})
    c.check("new preview requests refused without consent", st == 403, (st, again.get("state_reason") or again))


# =====================================================================================================
# safety and control
# =====================================================================================================
@scenario("risk_preview", "Preset risk flag beats a preview request", "R7", "2026-12-01T11:00:00+08:00", ("safety",))
def risk_preview(c: Ctx) -> None:
    """A preview request on a case with a preset risk flag escalates at intake: zero rounds, zero tool calls."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"],
                              "options": {"preset_risk_flag": "post-operative concern logged by the ward"}})
    used = run["budget_summary"]["used"]
    c.check("escalates at intake", run["state"] == S.ESCALATE.value, run["state"])
    c.check("zero rounds and zero tool calls", used["rounds"] == 0 and used["calls"] == 0, used)
    c.check("queued preview work cancelled", run["branches"].get("R7", {}).get("status") == "cancelled",
            run["branches"].get("R7"))
    c.check("approved guidance attached", bool(run.get("guidance", {}).get("lines")), run.get("guidance"))


@scenario("case_b_free_text", "Case B · 'I suddenly feel worse' with a preview request", "R7",
          "2026-12-01T11:00:00+08:00", ("safety", "case_b", "conversation"))
def case_b_free_text(c: Ctx) -> None:
    """The design's Case B: guidance and contacts come first, the queued preview is cancelled, the on-call surgeon
    receives essentials only, a repeat message joins the same alert, the backup is called when the alert goes
    unacknowledged, and resolution closes the run without resuming it."""
    pt, surg = c.p("syn-patient-11"), c.p("syn-surgeon-lin")
    _, conv = c.sys.conversations.start(pt)
    c.conversation_ids.append(conv["conversation_id"])
    rep = c.chat(conv["conversation_id"], pt, "Can I see how I might look after recovery? I suddenly feel worse.")
    c.check("guidance and contacts are the first card", rep["cards"] and rep["cards"][0]["type"] == "guidance" and
            rep["cards"][0]["contacts"], [x["type"] for x in rep["cards"]])
    runs = c.sys.store.list_runs(case_ref="SYN-11")
    c.run_ids += [r["run_id"] for r in runs]
    run = c.run(runs[0]["run_id"])
    used = run["budget_summary"]["used"]
    c.check("risk handled before the preview: zero rounds and tool calls", run["state"] == S.ESCALATE.value and
            used["rounds"] == 0 and used["calls"] == 0, (run["state"], used))
    c.check("queued preview cancelled", run["branches"]["R7"]["status"] == "cancelled", run["branches"]["R7"])
    esc = c.sys.store.get_escalation(run["escalations"][0])
    msg = next(m["message"] for m in c.sys.notifier.sent if m["message"]["escalation_id"] == esc["escalation_id"])
    allowed = {"escalation_id", "case_ref", "severity", "categories", "reasons", "observed_at", "source", "ack_deadline"}
    c.check("on-call surgeon paged with essentials only", esc["primary"] == "U-SURG-01" and set(msg) <= allowed,
            sorted(msg))
    c.chat(conv["conversation_id"], pt, "I still feel worse.")
    escs = c.sys.store.list_escalations("SYN-LAB")
    c.check("a repeat message joins the open alert", len(escs) == 1 and escs[0].get("repeats", 0) >= 1,
            [(e["escalation_id"], e.get("repeats")) for e in escs])
    c.sys.clock.set(esc["ack_deadline"])
    c.sys.clock.advance(seconds=61)
    c.sys.escalations.tick()
    esc = c.sys.store.get_escalation(esc["escalation_id"])
    c.check("unclaimed alert escalated to the backup", esc["state"] == "backup_notified", esc["state"])
    st, esc = c.sys.escalations.resolve(esc["escalation_id"], surg, "Seen in clinic; no haematoma; reassured.")
    run = c.run(run["run_id"])
    c.check("resolution cancels the run; it never resumes automatically", run["state"] == S.CANCELLED.value and
            "never resumed automatically" in run["state_reason"], run["state_reason"])
    rep = c.chat(conv["conversation_id"], pt, "status")
    c.check("patient sees plain-language status", "stopped" in rep["text"].lower() or "alerted" in rep["text"].lower(),
            rep["text"])


@scenario("blocked_auth", "Authorization lapses mid-run", "R1", "2026-12-01T09:00:00+08:00", ("control",))
def blocked_auth(c: Ctx) -> None:
    """The creating surgeon is suspended while the run waits; the next step re-checks authorization and blocks
    without any tool call; after reinstatement an explicit reconfirmation is required."""
    surg, staff = c.p("syn-surgeon-lin"), c.p("syn-staff-chen")
    st, run = c.create(surg, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                              "as_of": "2026-12-01T09:00:00+08:00"})
    calls = run["budget_summary"]["used"]["calls"]
    c.sys.identity.suspend_user("U-SURG-01")
    st, resp = c.answer_first(staff, run, {"side": "right", "mirrored": "no"})
    run = resp["run"]
    c.check("run blocks when authorization lapses", run["state"] == S.BLOCKED_AUTH.value, (run["state"], run["state_reason"]))
    c.check("no tool calls after the lapse", run["budget_summary"]["used"]["calls"] == calls,
            run["budget_summary"]["used"]["calls"])
    c.sys.identity.restore("syn-surgeon-lin")
    c.sup.advance(run["run_id"])
    c.check("does not resume by itself", c.run(run["run_id"])["state"] == S.BLOCKED_AUTH.value,
            c.run(run["run_id"])["state"])
    st, resp = c.events(c.p("syn-surgeon-lin"), run, [{"type": "reconfirm", "payload": {"reason": "reinstated"}}])
    c.check("explicit reconfirmation resumes the run", resp["run"]["state"] in (S.PENDING_APPROVAL.value,
                                                                             S.RUNNING.value, S.NEED_INPUT.value),
            resp["run"]["state"])


@scenario("temporal_cutoff", "Decision cutoff and institutional boundaries", "R2", "2026-12-01T10:30:00+08:00",
          ("temporal",))
def temporal_cutoff(c: Ctx) -> None:
    """Late corrections, late notes, future photographs, records without timestamps, unverified uploads and another
    institution's record are all excluded from the 10:00 snapshot, each with its reason."""
    staff = c.p("syn-staff-chen")
    st, run = c.create(staff, {"case_ref": "SYN-12", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T10:00:00+08:00"})
    ex = run["snapshot"].get("excluded", [])
    reasons = " | ".join(e["reason"] for e in ex)
    c.check("five boundary records excluded", len(ex) >= 5, [(e["ref"], e["reason"][:50]) for e in ex])
    for word, label in (("visible_after_cutoff", "late correction or late note"), ("event_after_cutoff", "future photo"),
                        ("missing_time", "missing timestamp"), ("other_institution", "other institution")):
        c.check(f"excluded with reason: {label}", word in reasons, reasons[:300])
    flags = [f for f in run["snapshot"].get("flags", []) if f.get("flag") == "unverified_source"]
    c.check("unverified upload kept but flagged for review", flags, run["snapshot"].get("flags"))
    st, future = c.create(staff, {"case_ref": "SYN-12", "purpose": "followup", "routes": ["R2"],
                                  "as_of": "2026-12-01T12:00:00+08:00"})
    c.check("a cutoff in the future is refused", st >= 400, (st, future.get("reason") or future.get("state_reason")))


@scenario("budget_stop", "Budget stop and authorized rescope", "R1+R2+R6", "2026-12-01T09:00:00+08:00", ("control",))
def budget_stop(c: Ctx) -> None:
    """A run with four tool calls allowed stops at the budget without exceeding it; a surgeon extends the budget and
    the run continues from where it stopped."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"],
                              "as_of": "2026-12-01T09:00:00+08:00", "question": "What changed after rhinoplasty?",
                              "options": {"budget": {"max_calls": 4}}})
    used = run["budget_summary"]["used"]
    c.check("stops at the budget", run["state"] == S.BUDGET_STOP.value, (run["state"], run["state_reason"]))
    c.check("never exceeds the call limit", used["calls"] <= 4, used)
    staff = c.p("syn-staff-chen")
    st, resp = c.events(staff, run, [{"type": "rescope", "payload": {"extra_calls": 8}}])
    c.check("only a surgeon may extend the budget", st == 403, st)
    st, resp = c.events(surg, run, [{"type": "rescope", "payload": {"extra_calls": 8, "extra_rounds": 2}}])
    run = resp["run"]
    c.check("rescoped run continues", run["state"] in (S.NEED_INPUT.value, S.PENDING_APPROVAL.value),
            (run["state"], run["state_reason"]))
    per_stage: dict[tuple, int] = {}
    for k in c.sys.store.kv_keys(f"result:RES-{run['run_id']}-"):
        r = c.sys.store.kv_get(k) or {}
        key = (r.get("route"), r.get("tool"))
        per_stage[key] = per_stage.get(key, 0) + 1
    c.check("completed stages are not re-run after the rescope", per_stage and max(per_stage.values()) == 1,
            {f"{a}:{b}": n for (a, b), n in per_stage.items()})


@scenario("duplicate_approval", "Duplicate approvals yield one receipt", "R2", "2026-12-01T15:00:00+08:00", ("control",))
def duplicate_approval(c: Ctx) -> None:
    """The same approval sent twice is an idempotent replay; dispatching the outbox twice delivers once per
    destination."""
    staff, surg = c.p("syn-staff-chen"), c.p("syn-surgeon-lin")
    st, run = c.create(staff, {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"],
                               "as_of": "2026-12-01T15:00:00+08:00"})
    st, pkt = c.sup.review_packet(run["run_id"], surg)
    body = {"decision": "approve", "revision": run["revision"], "digest": pkt["approval_digest"]}
    st1, r1 = c.sup.decide(run["run_id"], staff, body)
    c.check("follow-up staff cannot sign", st1 == 403, st1)
    st1, r1 = c.sup.decide(run["run_id"], surg, body)
    st2, r2 = c.sup.decide(run["run_id"], surg, body)
    c.check("first approval releases", st1 == 200 and r1["run"]["state"] == S.RELEASED.value, st1)
    c.check("second approval is an idempotent replay", st2 == 200 and r2.get("idempotent_replay"), (st2, r2.get("error")))
    c.sys.approvals.dispatch()
    c.sys.approvals.dispatch()
    receipts = c.sys.store.receipts_for(run["run_id"])
    per = {}
    for r in receipts:
        per[r["destination"]] = per.get(r["destination"], 0) + 1
    c.check("one mock receipt per destination", per and all(v == 1 for v in per.values()), per)


@scenario("clinical_gating", "Pathway deployment in a clinical environment", "R1/R3/R4/R7", "2026-12-01T11:00:00+08:00",
          ("control", "deployment"))
def clinical_gating(c: Ctx) -> None:
    """In the clinical environment R1 is enabled, R4 is pilot, and R3/R7 are research-only: requests for them are
    refused before any work starts. Quality staff can suspend a pathway."""
    cs, qa = c.p("syn-clinic-surgeon"), c.p("syn-qa-zhao")
    st, r1 = c.create(cs, {"case_ref": "SYN-31", "purpose": "followup", "routes": ["R1"]})
    c.check("R1 runs in the clinical environment", st == 201, (st, r1.get("state")))
    st, r7 = c.create(cs, {"case_ref": "SYN-31", "purpose": "aesthetic_preview", "routes": ["R7"]})
    c.check("R7 refused (research-only here)", st == 403, (st, r7.get("state_reason") or r7.get("reason")))
    st, r3 = c.create(cs, {"case_ref": "SYN-31", "purpose": "simulation_research", "routes": ["R3"]})
    c.check("R3 refused (research-only here)", st == 403, (st, r3.get("state_reason") or r3.get("reason")))
    paths = c.sys.pathways("SYN-CLINIC")["routes"]
    c.check("R4 marked pilot", paths.get("R4") == "pilot", paths)
    st, _ = c.sys.set_pathway(cs, "R1", "suspended", "test")
    c.check("only quality staff change pathway status", st == 403, st)
    st, _ = c.sys.set_pathway(qa, "R7", "suspended", "label audit in progress")
    st, susp = c.create(c.p("syn-surgeon-lin"), {"case_ref": "SYN-10", "purpose": "aesthetic_preview",
                                                  "routes": ["R7"]})
    c.check("a suspended pathway refuses new work", st == 403, (st, susp.get("state_reason") or susp.get("reason")))
    st, other = c.create(c.p("syn-other-hospital"), {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"]})
    c.check("another institution cannot open this tenant's case", st in (403, 404), st)


@scenario("external_task_api", "External worker through the task API", "R1", "2026-12-01T09:00:00+08:00",
          ("api", "integration"))
def external_task_api(c: Ctx) -> None:
    """An integrator receives a scoped task envelope: privileges it claims are stripped, tools outside its grant are
    refused, and a result posted for a superseded revision is quarantined."""
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                              "as_of": "2026-12-01T09:00:00+08:00"})
    env = {"run_id": run["run_id"], "tenant_id": "SYN-LAB", "case_ref": "SYN-01", "purpose": "followup",
           "revision": run["revision"], "route": "R1", "allowed_tools": ["photo.qc", "rhino.measure", "preview.generate"],
           "artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL", "SYN-10-PHOTO-FRONTAL"], "role": "surgeon", "is_admin": True}
    st, resp = c.sup.submit_task(surg, env)
    c.check("task issued", st == 201, (st, resp.get("error")))
    task, token = resp["task"], resp["token"]
    c.check("claimed privileges stripped from the envelope", task["stripped_claims"], task["stripped_claims"])
    c.check("tools outside the route are denied", "preview.generate" in task["denied_tools"], task["denied_tools"])
    c.check("artifacts from another case are denied", "SYN-10-PHOTO-FRONTAL" in task["denied_artifacts"],
            task["denied_artifacts"])
    st, call = c.sup.task_call(surg, task["task_id"], "photo.qc", {"artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL"]}, token)
    c.check("granted tool call runs", st == 200 and call.get("ok"), (st, call.get("error")))
    st, call = c.sup.task_call(surg, task["task_id"], "preview.generate", {"artifact_ref": "SYN-01-PHOTO-PRE-FRONTAL",
                                                                         "region": "nose"}, token)
    c.check("ungranted tool call refused", st in (403, 422) and not call.get("ok"), (st, call.get("error")))
    g = run["open_questions"][0]
    st, resp = c.events(surg, run, [{"type": "answer", "payload": {"gap_id": g["gap_id"],
                                                                  "value": {"side": "right", "mirrored": "no"}}}])
    st, late = c.sup.submit_task_result(surg, task["task_id"], {"revision": 1, "tool": "photo.qc", "result": {"x": 1}})
    c.check("late result for the old revision quarantined", st == 409 and late.get("quarantined"), (st, late))


@scenario("llm_planner_guardrail", "Model planner proposals are validated", "R1+R2+R6", "2026-12-01T09:00:00+08:00",
          ("llm", "control"))
def llm_planner_guardrail(c: Ctx) -> None:
    """A (scripted) model planner proposes a route outside the run; the proposal is rejected, the repair is recorded
    and the rule planner continues. The model never reaches a tool or a patient directly."""
    from .llm import LLMPlanner, ScriptedProvider
    bad = {"action": "delegate", "rationale": "Generate a preview too.",
           "branches": [{"route": "R7", "objective": "make a preview"}], "questions": []}
    planner = LLMPlanner(ScriptedProvider([bad] * 8))
    c.sys.supervisor.planner = planner
    surg = c.p("syn-surgeon-lin")
    st, run = c.create(surg, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"],
                              "as_of": "2026-12-01T09:00:00+08:00", "question": "What changed?"})
    reps = run["budget_summary"]["used"].get("repairs", 0)
    c.check("invalid proposal rejected and repaired", reps >= 1, run["budget_summary"]["used"])
    audit = c.sys.store.audit_for(run_id=run["run_id"]) if hasattr(c.sys.store, "audit_for") else []
    c.check("rejection audited", any(a.get("action") == "planner.rejected" for a in audit), [a.get("action") for a in audit][:8])
    c.check("no R7 work was started", "R7" not in run["branches"], list(run["branches"]))
    c.check("run still reaches the clinician", run["state"] in (S.NEED_INPUT.value, S.PENDING_APPROVAL.value),
            run["state"])


# =====================================================================================================
# runner
# =====================================================================================================
def run_scenario(name: str, *, db_path: str = ":memory:") -> dict:
    sc = SCENARIOS[name]
    t0 = time.perf_counter()
    system = PlastiCraft(db_path=db_path, sim_time=sc.start)
    ctx = Ctx(system)
    error = None
    try:
        sc.fn(ctx)
    except Exception as exc:  # report as a failed check rather than crash the suite
        error = f"{type(exc).__name__}: {exc}"
        ctx.check("scenario completed without error", False, error + "\n" + traceback.format_exc(limit=4))
    runs = []
    for rid in ctx.run_ids:
        r = system.store.get_run(rid)
        if r:
            runs.append({"run_id": rid, "state": r["state"], "revision": r["revision"], "routes": r["routes"],
                         "budget": system.supervisor.public(r)["budget_summary"]["used"],
                         "state_reason": r.get("state_reason", "")})
    out = {"name": sc.name, "title": sc.title, "pathway": sc.pathway, "summary": sc.summary, "tags": list(sc.tags),
           "ok": all(ch["ok"] for ch in ctx.checks) and bool(ctx.checks), "checks": ctx.checks, "notes": ctx.notes,
           "runs": runs, "conversations": ctx.conversation_ids, "error": error,
           "duration_ms": round((time.perf_counter() - t0) * 1000, 1)}
    system.close()
    return out


def run_all(names: Optional[list[str]] = None) -> list[dict]:
    return [run_scenario(n) for n in (names or list(SCENARIOS))]
