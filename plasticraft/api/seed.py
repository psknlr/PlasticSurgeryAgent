"""Demo data for the web workspace: a morning of synthetic cases, replayed on the simulated clock.

Each step sets the clock, then acts through the same supervisor calls the API uses, so every seeded run carries
real traces, budgets, reviews and audit entries. Case A is left waiting for the clinician's answer so the
workspace can be explored interactively.
"""

from __future__ import annotations

from typing import Any

DEMO_END = "2026-12-01T15:05:00+08:00"


def seed_demo(system: Any) -> list[str]:
    store = system.store
    if store.kv_get("demo:seeded"):
        return []
    sup, clock = system.supervisor, system.clock
    p = system.principal
    made: list[str] = []

    def create(principal, body: dict, key: str) -> dict:
        st, resp = sup.create_run(principal, body, idempotency_key=key)
        run = resp.get("run") or {}
        if run.get("run_id"):
            made.append(run["run_id"])
        return run

    # 06:10 free-flap check: purple and tense at 06:00 → emergency alert; backup acknowledges after the deadline.
    clock.set("2026-12-01T06:10:00+08:00")
    flap = create(p("syn-staff-chen"), {"case_ref": "SYN-04", "purpose": "followup", "routes": ["R2"],
                                        "as_of": "2026-12-01T06:10:00+08:00"}, "demo-syn04")
    clock.set("2026-12-01T06:16:30+08:00")
    system.escalations.tick()
    for eid in flap.get("escalations", []):
        system.escalations.acknowledge(eid, p("syn-surgeon-wu"))

    # 09:00 Case A: parallel R1/R2/R6 review, paused on one question about the unlabeled side view.
    clock.set("2026-12-01T09:00:00+08:00")
    create(p("syn-surgeon-lin"), {
        "case_ref": "SYN-01", "purpose": "followup", "routes": ["R1", "R2", "R6"], "as_of": "2026-12-01T09:00:00+08:00",
        "question": "Six months after rhinoplasty: what changed on the photographs, and has nasal breathing improved?",
        "options": {"claim_key": "photo.cannot_assess_function", "inject_overreach": ["R1"]}}, "demo-case-a")

    # 10:05 wound without a scale: precise retake instructions; the late nurse note stays outside the snapshot.
    clock.set("2026-12-01T10:05:00+08:00")
    create(p("syn-staff-chen"), {"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                                 "as_of": "2026-12-01T10:00:00+08:00"}, "demo-syn02")

    # 11:00 research, motion, evidence and preview requests.
    clock.set("2026-12-01T11:00:00+08:00")
    create(p("syn-researcher-he"), {"case_ref": "SYN-05", "purpose": "simulation_research", "routes": ["R3"],
                                    "options": {"inject_overreach": ["R3"]}}, "demo-syn05")
    create(p("syn-surgeon-lin"), {"case_ref": "SYN-06", "purpose": "followup", "routes": ["R4"],
                                  "options": {"inject_overreach": ["R4"]}}, "demo-syn06")
    create(p("syn-researcher-he"), {"case_ref": "SYN-07", "purpose": "simulation_research", "routes": ["R5"],
                                    "options": {"inject_overreach": ["R5"],
                                         "breast_scenario": {"type": "fat_graft", "side": "L", "volume_ml": 60}}}, "demo-syn07")
    create(p("syn-researcher-he"), {
        "case_ref": "SYN-08", "purpose": "research", "routes": ["R6"],
        "question": "Does perioperative tranexamic acid reduce bleeding in rhinoplasty, and is it safe?",
        "options": {"claim_key": "txa.reduces_bleeding", "procedure": "rhinoplasty", "inject_overreach": ["R6"],
                    "kg_concept": "tranexamic_acid"}}, "demo-syn08")
    create(p("syn-trainee-sun"), {"case_ref": "SYN-09", "purpose": "teaching", "routes": ["R6"],
                                  "options": {"stage": 1}}, "demo-syn09")
    clock.set("2026-12-01T11:20:00+08:00")
    _, conv = system.conversations.start(p("syn-patient-10"))
    system.conversations.send(conv["conversation_id"], p("syn-patient-10"),
                              "Could I see a preview of how my nose might look after surgery?",
                              client_message_id="demo-pt10-1")
    made += [r for r in (store.get_conversation(conv["conversation_id"]) or {}).get("run_ids", [])]

    # 15:00 calibrated wound series ready for signature.
    clock.set("2026-12-01T15:00:00+08:00")
    create(p("syn-staff-chen"), {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"],
                                 "as_of": "2026-12-01T15:00:00+08:00"}, "demo-syn03")

    clock.set(DEMO_END)
    store.kv_set("demo:seeded", {"runs": made, "at": clock.now_str()})
    return made
