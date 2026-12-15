"""Cross-run holds, signed text integrity, consent lifecycle and model selection."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

import _kit as k
from test_review_gate import ROUTINE, answer_open_questions
from plasticraft.llm import LLMDraftModel, ScriptedProvider
from plasticraft.risk import scan_text
from plasticraft.tools.context import make_test_context
from plasticraft.tools.research import _twin_scan, twin_simulate
from plasticraft.tools.registry import ToolInputError
from plasticraft.tools.wounds import questionnaire_score

try:
    from fastapi.testclient import TestClient
    from plasticraft.api.app import create_app
except ImportError:
    TestClient = None


class CaseControls(unittest.TestCase):
    def setUp(self):
        self.s = k.system()
        self.addCleanup(self.s.close)

    def ready(self, route):
        t, who, body = ROUTINE[route]
        self.s.clock.set(t)
        st, r = k.create(self.s, who, body)
        self.assertEqual(st, 201)
        if r["state"] == "NEED_INPUT":
            r = answer_open_questions(self.s, r)
        self.assertEqual(r["state"], "PENDING_APPROVAL")
        return r

    def test_true_false_unknown_and_contralateral(self):
        t, who, body = ROUTINE["R1"]
        self.s.clock.set(t)
        for mirror, side, paired in [(False, "right", True), ("no", "left", False), (None, "right", False),
                                     (True, "right", False)]:
            _, r = k.create(self.s, who, body)
            gap = r["open_questions"][0]
            st, result = k.events(self.s, who, r, [{"type": "answer", "payload": {
                "gap_id": gap["gap_id"], "value": {"mirrored": mirror, "side": side}}}])
            self.assertEqual(st, 200)
            ids = {c["claim_id"] for c in result["run"]["claims"]}
            self.assertEqual("C-R1-nasolabial_angle" in ids, paired)
            self.assertIn("C-R1-alar_width", ids)

    def test_text_cannot_replace_measurement_or_patient_output(self):
        r = self.ready("R1")
        before = k.packet(self.s, k.SURGEON, r)
        for e in [{"text": "Increased 9 mm"}, {"patient_text": "Confirmed cure."},
                  {"action": "annotate", "text": "No reason"}, {"action": "remove", "patient_text": "Wrong"}]:
            st, _ = k.approve(self.s, k.SURGEON, r, decision="edit",
                              edits=[{"claim_id": "C-R1-alar_width", **e}])
            self.assertEqual(st, 422)
        self.assertEqual(before, k.packet(self.s, k.SURGEON, r))

    def test_annotate_and_remove_rebuild_reports_and_require_new_signature(self):
        r = self.ready("R1")
        before = k.packet(self.s, k.SURGEON, r)
        cid = "C-R1-alar_width"
        st, result = k.approve(self.s, k.SURGEON, r, decision="edit", edits=[
            {"claim_id": cid, "action": "annotate", "text": "Check source", "reason": "Second reading"}])
        self.assertEqual(st, 200)
        self.assertNotEqual(before["approval_digest"], result["approval_digest"])
        draft = result["run"]["draft"]
        self.assertIn("Check source", str(draft["clinician"]))
        self.assertEqual(before["draft"]["patient"], draft["patient"])
        self.assertEqual(k.approve(self.s, k.SURGEON, r, digest=before["approval_digest"])[0], 409)
        st, result = k.approve(self.s, k.SURGEON, r, decision="edit", edits=[{"claim_id": cid, "action": "remove"}])
        self.assertEqual(st, 200)
        self.assertNotIn(cid, result["run"]["draft"]["patient"]["claims_used"])
        self.assertNotIn(cid, result["run"]["draft"]["claims_used"])
        self.assertEqual(k.approve(self.s, k.SURGEON, r)[0], 200)
        for row in self.s.store.outbox_for(r["run_id"]):
            self.assertNotIn(cid, [v["claim_id"] for v in row["payload"].get("measurements_admitted", [])])

    def test_mutated_draft_is_refused_even_with_refreshed_digest(self):
        r = self.ready("R1")
        saved = self.s.store.get_run(r["run_id"])
        saved["draft"]["patient"]["paragraphs"][0]["text"] = "Disagrees with the frozen report"
        self.s.store.save_run(saved)
        self.assertEqual(k.approve(self.s, k.SURGEON, r)[0], 409)
        refused = [a for a in self.s.store.audit_for(r["run_id"]) if a["action"] == "decision.refused"]
        self.assertEqual([a["detail"]["error"] for a in refused], ["review_changed"])

    def test_case_risk_cancels_sibling_and_blocks_new_work_after_ack(self):
        r = self.ready("R2")
        st, alert = k.create(self.s, k.STAFF, {**ROUTINE["R2"][2], "message": "手术后透不过气来"})
        self.assertEqual((st, alert["state"]), (201, "ESCALATE"))
        self.assertEqual(k.current(self.s, r["run_id"])["state"], "CANCELLED")
        self.assertEqual(k.approve(self.s, k.SURGEON, r)[0], 409)
        e = alert["escalations"][0]
        doctor = self.s.principal(k.SURGEON)
        self.assertEqual(self.s.escalations.acknowledge(e, doctor)[0], 200)
        self.assertEqual(k.create(self.s, k.STAFF, ROUTINE["R2"][2])[0], 409)
        refused = [a for a in self.s.store.audit_for() if a["action"] == "run.refused"]
        self.assertEqual([a["detail"]["escalation_id"] for a in refused], [e])
        self.s.escalations.resolve(e, doctor, "Reviewed in person")
        self.assertEqual(k.create(self.s, k.STAFF, ROUTINE["R2"][2])[0], 201)
        self.assertEqual(k.current(self.s, r["run_id"])["state"], "CANCELLED")

    def test_a_red_flag_sent_to_a_closed_run_still_raises_an_alert(self):
        # An alert cancels every other run on the case, so a later bedside report can arrive at a closed run.
        r = self.ready("R2")
        st, alert = k.create(self.s, k.STAFF, {**ROUTINE["R2"][2], "message": "I have a fever since last night"})
        self.assertEqual((st, alert["state"]), (201, "ESCALATE"))
        closed = self.s.store.get_run(r["run_id"])
        self.assertEqual(closed["state"], "CANCELLED")
        flap = {"type": "observation", "payload": {"observation": {
            "type": "flap_check", "values": {"color": "dark", "temperature": "cold"}}}}
        st, resp = k.events(self.s, k.STAFF, closed, [flap])
        self.assertEqual((st, resp["error"]), (409, "run_closed"))
        esc = self.s.store.get_escalation(resp["escalation_id"])
        self.assertEqual([f["rule_id"] for f in esc["findings"]], ["RISK-FLAP-OBS"])
        self.assertEqual(esc["severity"], "emergency")
        self.assertTrue(resp["guidance"]["lines"])
        self.assertIsNone(self.s.store.get_event(flap["event_id"]))
        self.assertEqual(self.s.store.get_run(r["run_id"])["escalations"], closed["escalations"])  # record untouched

    def test_an_invalid_batch_is_refused_whole_but_its_red_flag_escalates(self):
        r = self.ready("R2")
        batch = [{"type": "answer", "payload": {"gap_id": "GAP-NEVER-ASKED", "value": {"x": 1}}},
                 {"type": "message", "payload": {"text": "I can't breathe properly since this morning"}}]
        st, resp = k.events(self.s, k.STAFF, r, batch)
        self.assertEqual((st, resp["error"]), (400, "answer_gap_mismatch"))
        self.assertEqual(k.current(self.s, r["run_id"])["state"], "ESCALATE")
        esc = self.s.store.get_escalation(resp["escalation_id"])
        self.assertEqual([f["rule_id"] for f in esc["findings"]], ["RISK-BREATHING"])
        self.assertFalse([ev for ev in batch if self.s.store.get_event(ev["event_id"])])
        # A routine refusal carries no alert.
        st, resp = k.events(self.s, k.STAFF, k.current(self.s, r["run_id"]),
                            [{"type": "message", "payload": {"text": "Swelling is settling"}}], revision=0)
        self.assertEqual((st, resp["error"]), (409, "stale_revision"))
        self.assertNotIn("escalation_id", resp)

    def test_failed_backup_retry_until_handoff(self):
        self.s.notifier.failing.update(["pager", "phone"])
        _, r = k.create(self.s, k.SURGEON, {**ROUTINE["R7"][2], "message": "胸痛"})
        eid = r["escalations"][0]
        self.assertEqual(self.s.store.get_escalation(eid)["state"], "delivery_failed")
        for _ in range(6):
            self.s.clock.advance(minutes=6)
            self.s.escalations.tick()
        e = self.s.store.get_escalation(eid)
        self.assertEqual(e["state"], "manual_required")
        self.assertEqual(len(e["deliveries"]), 5)
        self.assertTrue(all(x["status"] == "failed" for x in e["deliveries"]))
        self.assertFalse(any("已通知" in ln for ln in r["guidance"]["lines"]))

    def test_latest_policy_checked_at_signature(self):
        r = self.ready("R2")
        self.s.set_pathway(self.s.principal("syn-qa-zhao"), "R2", "suspended", "manual review")
        self.assertEqual(k.approve(self.s, k.SURGEON, r)[0], 403)
        self.assertFalse(self.s.store.outbox_for(r["run_id"]))

    def test_patient_delivery_held_while_case_has_an_unresolved_alert(self):
        r = self.ready("R7")
        self.s.approvals.destinations["patient_portal"].fail_next = 1
        self.assertEqual(k.approve(self.s, k.SURGEON, r)[0], 200)
        _, alert = k.create(self.s, k.SURGEON, {**ROUTINE["R7"][2], "message": "胸痛"})
        self.assertFalse(self.s.approvals.dispatch())
        self.s.escalations.resolve(alert["escalations"][0], self.s.principal(k.SURGEON), "Checked")
        self.assertEqual([d["status"] for d in self.s.approvals.dispatch()], ["delivered"])

    def test_planner_refusal_timeout_and_invalid_output_record_rule_fallback(self):
        from plasticraft.llm import LLMPlanner, LLMRefusal
        for result, category in [(LLMRefusal("stop"), "LLMRefusal"), (TimeoutError(), "TimeoutError"),
                                 ({"action": "invented"}, "LLMFormatError")]:
            self.s.supervisor.planner = LLMPlanner(ScriptedProvider([result]))
            r = self.ready("R2")
            fallback = r["models"]["planner"]["fallbacks"][0]
            self.assertEqual((fallback["active"], fallback["reason"]), ("rules", category))

    def test_external_planner_sees_aliases_and_returns_canonical_question(self):
        from plasticraft.llm import LLMPlanner
        provider = ScriptedProvider([{"action": "ask", "branches": [], "rationale": "Check orientation",
                                     "questions": [{"gap_id": "G0", "text": "arbitrary text"}]}])
        provider.external = True
        view = {"open_gaps": [{"gap_id": "SYN-ID", "text": "SYN-QUESTION", "type": "orientation"}], "budget": {}}
        out = LLMPlanner(provider).propose(view)
        self.assertNotIn("SYN-", str(provider.calls))
        self.assertEqual(out["questions"], [{"gap_id": "SYN-ID", "text": "SYN-QUESTION"}])

    def test_negative_receipt_is_not_delivery(self):
        r = self.ready("R2")
        with patch.object(self.s.approvals.destinations["ehr_writeback"], "deliver", return_value={"accepted": False}):
            _, result = k.approve(self.s, k.SURGEON, r)
            self.assertEqual(result["dispatch"][0]["status"], "pending")
            self.assertFalse(self.s.store.receipts_for(r["run_id"]))
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.s.approvals.dispatch(), range(4)))
        self.assertEqual(len(self.s.store.receipts_for(r["run_id"])), 1)
        self.assertEqual(self.s.store.outbox_for(r["run_id"])[0]["attempts"], 2)

    def test_revocation_covers_released_and_sibling_and_cancels_retries(self):
        old, pending = self.ready("R7"), self.ready("R7")
        self.s.approvals.destinations["patient_portal"].fail_next = 1
        self.assertEqual(k.approve(self.s, k.SURGEON, old)[0], 200)
        st, _ = k.events(self.s, "syn-patient-10", old, [{"type": "withdrawal", "payload": {}}])
        self.assertEqual(st, 200)
        self.assertEqual(k.current(self.s, pending["run_id"])["state"], "CANCELLED")
        self.assertFalse(self.s.approvals.dispatch())
        self.assertEqual(self.s.case("SYN-10")["consents"]["image_generation"]["status"], "withdrawn")
        for r in [old, pending]:
            self.assertFalse(k.outputs(self.s, r, "R7", "generate"))
            self.assertNotIn('"params":', str(self.s.supervisor.recover(r["run_id"])["data"]["claims"]))
        self.assertEqual(k.create(self.s, k.SURGEON, ROUTINE["R7"][2])[0], 403)

    def test_mixed_urgent_and_withdrawal(self):
        self.ready("R7")
        pt = self.s.principal("syn-patient-10")
        _, conv = self.s.conversations.start(pt)
        _, resp = self.s.conversations.send(conv["conversation_id"], pt, "我撤回效果图授权，鼻血怎么也止不住")
        self.assertEqual(resp["reply"]["cards"][0]["type"], "guidance")
        self.assertEqual(self.s.case("SYN-10")["consents"]["image_generation"]["status"], "withdrawn")
        self.assertEqual(len(self.s.store.list_escalations(open_only=True)), 1)

    def test_a_question_or_a_research_request_withdraws_nothing(self):
        self.ready("R7")
        pt = self.s.principal("syn-patient-10")
        _, conv = self.s.conversations.start(pt)
        status = lambda: self.s.case("SYN-10")["consents"]["image_generation"]["status"]  # noqa: E731
        before = status()
        for text in ("Can I withdraw consent later?", "我能撤回授权吗？", "I want to withdraw my consent for research",
                     "撤回研究同意"):
            with self.subTest(text=text):
                _, resp = self.s.conversations.send(conv["conversation_id"], pt, text)
                self.assertEqual(status(), before)
                self.assertNotIn("consent", [c["type"] for c in resp["reply"]["cards"]])
        _, resp = self.s.conversations.send(conv["conversation_id"], pt, "撤回")   # the confirmation the reply asks for
        self.assertEqual(status(), "withdrawn")
        self.assertEqual(resp["reply"]["cards"][0]["type"], "consent")

    def test_resolved_conflict_is_reflected_in_both_the_packet_and_the_signature(self):
        self.s.clock.set("2026-12-01T11:00:00+08:00")
        _, r = k.create(self.s, "syn-researcher-he", {"case_ref": "SYN-08", "purpose": "research",
                        "routes": ["R6"], "question": "Does tranexamic acid reduce bleeding in rhinoplasty?",
                        "options": {"claim_key": "txa.reduces_bleeding", "procedure": "rhinoplasty"}})
        self.assertEqual(r["state"], "REVIEW_REQUIRED")
        before = k.packet(self.s, k.SURGEON, r)
        st, result = k.events(self.s, k.SURGEON, r, [{"type": "issue_resolution", "payload": {
            "issue_id": i["issue_id"], "reason": "Both findings retained."}} for i in r["issues"]])
        self.assertEqual(st, 200)
        resolved = result["run"]
        self.assertEqual(resolved["state"], "PENDING_APPROVAL")
        self.assertEqual(resolved["issues"], resolved["draft"]["clinician"]["issues"])
        self.assertEqual(k.approve(self.s, k.SURGEON, resolved, digest=before["approval_digest"])[0], 409)
        self.assertEqual(k.approve(self.s, k.SURGEON, resolved)[0], 200)

    def test_withdrawal_is_scoped_and_respects_negation(self):
        from plasticraft.conversation import withdrawing
        for text in ("不同意这个结论", "我不想撤回预览图授权", "I do not want to withdraw consent"):
            self.assertFalse(withdrawing(text))
        for text in ("撤回效果图授权", "不同意生成预览图", "Please revoke my consent for images"):
            self.assertTrue(withdrawing(text))

    def test_no_automatic_breast_scenario(self):
        r = self.ready("R5")
        self.assertFalse(k.outputs(self.s, r, "R5", "simulate"))
        self.assertTrue(k.outputs(self.s, r, "R5", "surface"))

    def test_unverified_interpretation_never_reaches_patient(self):
        item = {"route": "R1", "text": "Unverified interpretation", "concepts": [],
                "sources": ["SYN-01-PHOTO-PRE-FRONTAL"], "critical": True}
        self.s.supervisor.draft_model = LLMDraftModel(ScriptedProvider([{"interpretations": [item]}]))
        _, r = k.create(self.s, k.SURGEON, ROUTINE["R1"][2])
        r = answer_open_questions(self.s, r)
        self.assertEqual(r["state"], "REVIEW_REQUIRED")
        self.assertNotIn(item["text"], str(r["draft"]["patient"]))

    @unittest.skipIf(TestClient is None, "requires API")
    def test_served_preview_clip_and_consent_revocation(self):
        import xml.etree.ElementTree as ET
        r = self.ready("R7")
        k.approve(self.s, k.SURGEON, r)
        v = r["draft"]["patient"]["paragraphs"][0]["previews"][0]
        url = f"/v1/runs/{r['run_id']}/previews/{v}.svg"
        headers = {"Authorization": "Bearer syn-patient-10"}
        with TestClient(create_app(system=self.s)) as c:
            svg = c.get(url, headers=headers)
            self.assertEqual(svg.status_code, 200)
            self.assertTrue(ET.fromstring(svg.content).findall(".//{*}clipPath[@id='approved-zone']"))
            k.events(self.s, "syn-patient-10", r, [{"type": "withdrawal", "payload": {}}])
            self.assertEqual(c.get(url, headers=headers).status_code, 410)
            self.assertNotIn("summary", c.get("/v1/runs/" + r["run_id"], headers=headers).json())


class Boundaries(unittest.TestCase):
    def test_zh_negation_and_contrast(self):
        self.assertFalse(scan_text("我没有发热、流脓和胸痛"))
        for msg in ["我没有发热，但胸痛", "胸痛越来越严重", "鼻子一直流血，按了也止不住",
                    "我没有发烧但现在透不过气", "皮瓣颜色发紫", "突然看不清了"]:
            self.assertTrue(scan_text(msg), msg)

    def test_negation_carries_only_along_a_list_that_closes_its_clause(self):
        # "And" never carries a negation in English, and a list that runs on into its clause may report a symptom.
        for msg in ["I had no fever and chest pain started an hour ago", "No pus and shortness of breath since this morning",
                    "There was no fever and double vision began after the filler", "No pus and choking",
                    "No pus, shortness of breath", "I had no fever or chest pain until this morning",
                    "Never had chest pain like this", "没有发热和胸痛加重", "没有出血和呼吸困难越来越重"]:
            with self.subTest(msg=msg):
                self.assertTrue(scan_text(msg))
        for msg in ["No fever or chest pain", "Neither fever nor chest pain", "No fever or chest pain today.",
                    "没有发烧或者呼吸困难", "我没有发烧和呼吸困难", "没有恶心、呼吸困难。", "没有发烧和呼吸困难的症状"]:
            with self.subTest(msg=msg):
                self.assertFalse(scan_text(msg))

    def test_invalid_schnos_does_not_inherit_precomputed_score(self):
        for vals in [[True] * 10, [2.5] * 10, [-1] * 10, [1] * 9, [1] * 11, [None] * 10]:
            rec = {"ref": "STUDY-Q", "kind": "questionnaire", "payload": {"instrument": "SCHNOS",
                   "items": [{"score": n} for n in vals], "subscales": {"SCHNOS-C": 0}}}
            results = questionnaire_score(make_test_context([rec]), {"artifact_refs": ["STUDY-Q"]})
            self.assertFalse(results["scores"])
            self.assertTrue(results["missing"])

    def test_eye_closure_from_versioned_tracks_rejects_single_frame_and_occlusion(self):
        from plasticraft.synthetic.motion import generate_clip
        from plasticraft.tools.motion_tools import motion_segment, motion_measure
        clip = generate_clip(task="eye_closure", peak_R=0.9, peak_L=0.6, dropped=())
        clip["tracker"] = "SYN-track-v1"
        rec = {"ref": "SYN-TRACK", "kind": "video", "payload": {"task": "eye_closure", "tracking": clip}}
        inputs = {"artifact_ref": rec["ref"]}
        ctx = make_test_context([rec])
        sections = motion_segment(ctx, inputs)
        out = motion_measure(ctx, {**inputs, "segments": sections})
        self.assertEqual(out["status"], "ok")
        self.assertGreater(out["peak"]["R"], out["peak"]["L"])
        self.assertGreater(out["peak_frames"], 1)
        with self.assertRaises(ToolInputError):
            motion_measure(ctx, {**inputs, "segments": {**sections, "phases": {"peak": [1.8, 1.8]}}})
        for f in clip["frames"]:
            f["occluded"] = True
        with self.assertRaises(ToolInputError):
            motion_segment(make_test_context([rec]), inputs)

    def test_surface_changes_displacements_not_only_depth(self):
        a = _twin_scan()
        b = deepcopy(a)
        b["payload"]["surface"] = [(x, y, z + (5 if 3 < x < 14 and 1 < y < 15 else 0))
                                   for x, y, z in a["payload"]["surface"]]
        def simulate(scan):
            ctx = make_test_context([scan])
            lock = twin_simulate(ctx, {"artifact_ref": scan["ref"], "scenarios": ["A"],
                                      "procedure_at": "2026-08-20T09:00:00+08:00"})["prediction_lock"]
            return [p[:2] for p in ctx.get_artifact(lock["artifact_id"])["A"]["surface"]]
        self.assertNotEqual(simulate(a), simulate(b))
        b["payload"]["surface"].reverse()
        with self.assertRaises(ToolInputError):
            simulate(b)

    @unittest.skipIf(TestClient is None, "requires API")
    def test_empty_non_demo_has_no_directory_knowledge_clock_or_cases(self):
        with patch.dict(os.environ, {"PLASTICRAFT_DEMO": "0"}, clear=True):
            app = create_app(sim_time="2026-12-01T11:00:00+08:00")
            with TestClient(app) as c:
                self.assertFalse(app.state.system.cases())
                self.assertFalse(app.state.system.identity.directory())
                self.assertFalse(app.state.system.identity.principals())
                self.assertFalse(app.state.system.identity.oncall_roster("SYN-LAB"))
                self.assertFalse(app.state.system.kb.passages)
                self.assertFalse(app.state.system.store.list_runs())
                self.assertFalse(c.get("/v1/clock").json()["simulated"])
                self.assertEqual(c.get("/v1/whoami", headers={"Authorization": "Bearer " + k.SURGEON}).status_code, 403)
                self.assertEqual(c.get("/v1/healthz").json()["tools"]["self_tests_passed"], 25)
