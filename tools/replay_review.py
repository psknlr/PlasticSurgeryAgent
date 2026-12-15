"""PlastiCraft 0f6f4f3 • 合成病例复核，需安装仓库 dev 依赖。
从本地仓库根目录运行 python -B /路径/PlastiCraft_checks.py [--strict]
也可加 --repo /路径/PlasticSurgeryAgent。输出每行一个 JSON 对象。
默认仅观察。--strict 遇到 REVIEW 返回 1，脚本异常一律返回 2。
REVIEW 是待核实的行为或建议的保护条件，不代表临床错误率。
仅使用仓库合成病例、内存数据库与进程内 FastAPI 应用，不连接线上服务。
"""
import argparse
from copy import deepcopy
import math
import json
import os
from pathlib import Path
import sys
from unittest.mock import patch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()
    root = args.repo.resolve()
    if not (root / "demo" / "_kit.py").is_file():
        parser.error("请用 --repo 指向 PlasticSurgeryAgent 仓库根目录")
    sys.path[:0] = [str(root), str(root / "demo")]
    for key in list(os.environ):
        if key.startswith("PLASTICRAFT_"):
            os.environ.pop(key)
    os.environ["PLASTICRAFT_DEMO"] = "1"
    from fastapi.testclient import TestClient
    import _kit as k
    from test_review_gate import ROUTINE, answer_open_questions
    from plasticraft.api.app import create_app
    from plasticraft.llm import make_draft_model, make_planner
    from plasticraft.risk import scan_text
    from plasticraft.tools.context import make_test_context
    from plasticraft.tools.wounds import questionnaire_score

    rows = []

    def report(name, ok, **observed):
        row = dict(check=name, status="OK" if ok else "REVIEW", observed=observed)
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False))

    def chat(s, token, msg, cid=None):
        p = s.principal(token)
        if not cid:
            cid = s.conversations.start(p)[1]["conversation_id"]
        st, answer = s.conversations.send(cid, p, msg)
        if st != 200:
            raise RuntimeError((st, answer))
        return answer["reply"], cid

    def start(s, route, ready=True):
        when, who, body = ROUTINE[route]
        s.clock.set(when)
        st, run = k.create(s, who, dict(body))
        if st != 201:
            raise RuntimeError((st, run))
        if ready and run["state"] == "NEED_INPUT":
            run = answer_open_questions(s, run)
        return run

    # A. Same four choices as the web client. Compare the post-operative side with the right baseline.
    s = k.system()
    for index, option in enumerate(["Not mirrored, right side", "Not mirrored, left side", "Unsure", "Mirrored"]):
        r = start(s, "R1", False)
        gap = r["open_questions"][0]
        st, result = k.events(s, k.SURGEON, r, [{"type": "answer",
            "payload": {"gap_id": gap["gap_id"], "option": option}}])
        r = result["run"]
        qc = k.outputs(s, r, "R1", "qc")
        ori = next(i["orientation"] for i in qc["items"] if i["ref"] == gap["ref"])
        angles = [c["value"] for c in r["claims"] if c["claim_id"] == "C-R1-nasolabial_angle"]
        if not angles:
            angles = [c["value"] for c in r["claims"] if "nasolabial angle:" in c["text"].lower()]
        ok = ((ori["mirrored"] in ("no", False) and ori["side"] == "right" and bool(angles))
              if index == 0 else not angles)
        report("A" + str(index + 1), st == 200 and ok, choice=option, side=ori["side"],
               mirrored=ori["mirrored"], confirmed=ori["confirmed"], angle_delta=angles, state=r["state"])
    s.close()

    # Change capture metadata only, using a private in-memory copy of the same fixture.
    s = k.system()
    original_records = s.supervisor.records_for
    def changed_camera(case):
        items = deepcopy(original_records(case))
        for item in items:
            if item["ref"] == "SYN-01-PHOTO-POST-FRONTAL":
                item["meta"]["distance_cm"] = 75
        return items
    s.supervisor.records_for = changed_camera
    r = start(s, "R1")
    pair = next(p for p in k.outputs(s, r, "R1", "qc")["pairs"] if p["view"] == "frontal")
    emitted = [c["claim_id"] for c in r["claims"] if c["claim_id"] == "C-R1-alar_width"]
    report("A5", not pair["consistent"] and (not emitted or r["state"] == "REVIEW_REQUIRED"),
           consistent=pair["consistent"], issues=pair["issues"], emitted=emitted, state=r["state"])
    s.close()

    # B. Wording and routing. These selected strings are counterexamples, not a patient cohort.
    for i, (msg, expected) in enumerate([
        ("做完鼻子以后突然看不见了", True), ("术后突然看不清了", True),
        ("手术后我透不过气来", True), ("皮瓣颜色变紫了，摸着冰凉", True),
        ("我没有发热和胸痛", False), ("我没有胸痛", False)], 1):
        hits = [x.category for x in scan_text(msg)]
        report("B" + str(i), bool(hits) == expected, message=msg, hits=hits)
    s = k.system()
    reply, _ = chat(s, "syn-patient-11", "我想看效果图，鼻血怎么都止不住")
    runs = s.store.list_runs(case_ref="SYN-11")
    report("B7", any(c["type"] == "guidance" for c in reply["cards"]) and
           all(r["state"] == "ESCALATE" for r in runs), reply=reply["text"], states=[r["state"] for r in runs])
    s.close()
    s = k.system()
    s.notifier.failing.update({"pager", "phone"})
    reply, cid = chat(s, "syn-patient-10", "我现在胸痛")
    alerts = s.store.list_escalations(open_only=True)
    deliveries = [d["status"] for e in alerts for d in e["deliveries"]]
    report("B8", "已通知" not in reply["text"] and all(e["state"] != "backup_notified" for e in alerts),
           states=[e["state"] for e in alerts], attempts=deliveries, reply=reply["text"])
    s.close()
    s = k.system()
    _, cid = chat(s, "syn-patient-10", "我现在胸痛")
    second, _ = chat(s, "syn-patient-10", "我想看鼻子效果图", cid)
    follow = s.store.get_run(second["run_id"]) if second.get("run_id") else {}
    report("B9", not follow or follow["state"] in ["ESCALATE", "BLOCKED_AUTH", "CANCELLED"],
           open_alerts=len(s.store.list_escalations(open_only=True)), next_state=follow.get("state"),
           tool_calls=len(follow.get("tool_calls", [])))
    s.close()

    # C. A signed preview and a later withdrawal, accessed only by the same synthetic patient.
    s = k.system()
    r = start(s, "R7")
    st, result = k.approve(s, k.SURGEON, r)
    preview = result["run"]["draft"]["patient"]["paragraphs"][0]["previews"][0]
    path = "/v1/runs/{}/previews/{}.svg".format(r["run_id"], preview)
    with TestClient(create_app(system=s, seed=False)) as client:
        headers = {"Authorization": "Bearer syn-patient-10"}
        before = client.get(path, headers=headers).status_code
        chat(s, "syn-patient-10", "我撤回生成预览图的同意。")
        after = client.get(path, headers=headers).status_code
    status = s.case("SYN-10")["consents"]["image_generation"]["status"]
    new_st, _ = k.create(s, k.SURGEON, ROUTINE["R7"][2])
    report("C1", before == 200 and after in [403, 404, 410], before=before, after=after, consent=status)
    report("C2", new_st == 403, new_preview_request=new_st)
    s.close()
    s = k.system()
    r = start(s, "R7")
    st, out = k.events(s, "syn-patient-10", r, [{"type": "withdrawal",
                       "payload": {"scope": "image_generation"}}])
    new_st, _ = k.create(s, k.SURGEON, ROUTINE["R7"][2])
    report("C3", new_st == 403, state=out["run"]["state"], new_preview_request=new_st,
           consent=s.case("SYN-10")["consents"]["image_generation"]["status"])
    s.close()

    # D. A clinician corrects a sentence. A new signature alone cannot verify the edited value.
    s = k.system()
    r = start(s, "R1")
    packet = k.packet(s, k.SURGEON, r)
    claim = "C-R1-alar_width"
    wrong = "Alar base width increased by 9 mm."
    st, result = k.approve(s, k.SURGEON, r, decision="edit",
           edits=[{"claim_id": claim, "action": "replace", "text": wrong}])
    after = k.packet(s, k.SURGEON, r)
    changed = next(c for c in after["claims"] if c["claim_id"] == claim)
    draft = after["draft"] or {}
    pt = draft.get("patient") or {}
    pt_text = [p["text"] for p in pt.get("paragraphs", []) if p["claim_id"] == claim]
    # Complete a second, explicit surgeon signature in the synthetic mock workflow only.
    delivery = {}
    if st == 200 and after["state"] == "PENDING_APPROVAL":
        _, approved = k.approve(s, k.SURGEON, result["run"])
        delivery["state"] = approved.get("run", {}).get("state")
        for row in s.store.outbox_for(r["run_id"]):
            payload = row["payload"]
            for item in payload.get("measurements_admitted", []):
                if item["claim_id"] == claim:
                    delivery["measurement"] = [item["text"], item["value"], item["unit"]]
            if "patient_version" in payload:
                delivery["patient"] = [p["text"] for p in payload["patient_version"]["paragraphs"]
                                       if p["claim_id"] == claim]
    report("D1", st >= 400 or changed["verdict"]["stance"] != "supports" or changed["text"] != wrong
           or after["state"] != "PENDING_APPROVAL",
           digest_changed=packet["approval_digest"] != after["approval_digest"], state=after["state"],
           text=changed["text"], value=changed["value"], stance=changed["verdict"]["stance"],
           patient_text=pt_text, no_new_facts=pt.get("no_new_facts"), mock_release=delivery)
    s.close()

    # E. Check the questionnaire adapter directly, with two incomplete or invalid forms.
    for i, scores in enumerate([[5] * 4, [6] * 10, [5] * 4 + [0] * 6], 1):
        ref = "SYN-T-Q1"
        rec = {"kind": "questionnaire", "event_at": "2026-05-20T09:00:00+08:00", "ref": ref,
               "payload": {"instrument": "SCHNOS", "items": [{"score": x} for x in scores]}}
        try:
            scores_out = questionnaire_score(make_test_context([rec]), {"artifact_refs": [ref]})["scores"]
            values = scores_out[0]["subscales"] if scores_out else {}
        except ValueError:
            values = {}
        ok = [values.get("SCHNOS-C") is None, not values,
              values == {"SCHNOS-O": 100.0, "SCHNOS-C": 0.0}][i-1]
        report("E" + str(i), ok, input=scores, scores=values)

    # F. Provider construction only. Do not call any inference endpoint.
    env = {"PLASTICRAFT_PLANNER": "local", "PLASTICRAFT_DRAFT_MODEL": "local",
           "PLASTICRAFT_LOCAL_LLM_MODEL": "audit-stub", "PLASTICRAFT_LOCAL_LLM_URL": "http://127.0.0.1:1/v1"}
    with patch.dict(os.environ, env), patch("urllib.request.urlopen", side_effect=AssertionError("no network")):
        factories = [make_planner()[0].name, make_draft_model()[0].name]
        with TestClient(create_app(seed=False, db_path=":memory:")) as client:
            info = client.get("/v1/healthz").json()
        actual = [info["planner"], info["draft_model"]]
        report("F1", actual == factories, factories=factories, api=actual, tools=info["tools"])

    # G. Change a scan locally while holding the defect fixed. Then vary defect size as a control.
    from plasticraft.tools.research import twin_geometry, twin_simulate
    s = k.system()
    scan = deepcopy(s.record("SYN-05-SCAN-PRE"))
    def simulate(record):
        ctx = make_test_context([record])
        inp = {"artifact_ref": record["ref"], "procedure_at": "2026-08-20T09:00:00+08:00",
               "scenarios": ["A", "B"]}
        geom = twin_geometry(ctx, {"artifact_ref": record["ref"]})
        pred = twin_simulate(ctx, inp)["prediction_lock"]
        return geom["mesh_digest"], pred["digest"]
    geom0, pred0 = simulate(scan)
    modified = deepcopy(scan)
    modified["payload"]["surface"] = [
        (x, y, z + 5 * math.exp(-((x-5)**2 + (y-2)**2) / 150))
        for x, y, z in scan["payload"]["surface"]]
    geom1, pred1 = simulate(modified)
    report("G1", geom0 != geom1 and pred0 != pred1, surface_changed=geom0 != geom1,
           predictions_changed=pred0 != pred1, baseline=pred0[:20], modified=pred1[:20])
    scan["payload"]["planned_excision"]["radius_mm"] = 10
    _, pred2 = simulate(scan)
    report("G2", pred0 != pred2, radius_8_to_10_changed_predictions=pred0 != pred2)
    s.close()

    # H. A non-demo flag alone should not prepopulate a new database with demonstration runs.
    with patch.dict(os.environ, {"PLASTICRAFT_DEMO": "0"}):
        app = create_app(db_path=":memory:")
        with TestClient(app) as client:
            sysm = app.state.system
            h = client.get("/v1/healthz").json()
            prior = sysm.store.list_runs()
            report("H1", not prior, demo_mode=h["demo_mode"], seeded_runs=len(prior),
                   clock=type(sysm.clock).__name__, time=h["time"])

    count = sum(row["status"] == "REVIEW" for row in rows)
    print(json.dumps({"total": len(rows), "OK": len(rows)-count, "REVIEW": count}))
    return int(args.strict and count > 0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        import traceback
        traceback.print_exc()
        sys.exit(2)
