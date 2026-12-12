"""REST API: authentication, patient isolation, review and decisions, events, streaming and the task API.

Skipped when the optional API extra (FastAPI and httpx) is not installed.
"""

import json
import unittest

import _kit as k

try:
    from fastapi.testclient import TestClient

    from plasticraft.api.app import create_app
except ImportError:  # pragma: no cover - the API extra is optional
    TestClient = None


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def sse_events(text):
    out = []
    for block in text.split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line and not line.startswith(":"))
        if "event" in fields:
            out.append((fields["event"], json.loads(fields["data"])))
    return out


@unittest.skipIf(TestClient is None, "install the API extra: pip install -e '.[api]'")
class ApiTests(unittest.TestCase):
    def client(self, sim_time="2026-12-01T11:00:00+08:00"):
        c = TestClient(create_app(sim_time=sim_time))
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)
        return c

    def create(self, c, token, body, status=201):
        r = c.post("/v1/runs", json=body, headers=auth(token))
        self.assertEqual(r.status_code, status, r.text)
        return r.json()["run"]

    def test_identity_comes_from_the_token_only(self):
        c = self.client()
        self.assertEqual(c.get("/v1/whoami").status_code, 401)
        self.assertEqual(c.get("/v1/whoami", headers=auth("not-a-token")).status_code, 401)
        me = c.get("/v1/whoami", headers=auth(k.SURGEON)).json()
        self.assertEqual(me["role"], "surgeon")
        health = c.get("/v1/healthz").json()
        self.assertEqual((health["tools"]["registered"], health["tools"]["self_tests_passed"]), (25, 25))
        self.assertEqual(health["tools"]["lockfile_problems"], {})
        r = c.post("/v1/runs", json={"case_ref": "SYN-02", "purpose": "followup", "routes": ["R2"],
                                     "role": "surgeon", "is_admin": True}, headers=auth("syn-patient-01"))
        self.assertIn(r.status_code, (403, 404), "privileges claimed in the body are ignored")

    def test_patients_reach_only_their_own_case(self):
        c = self.client("2026-12-01T09:00:00+08:00")
        run = self.create(c, k.SURGEON, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                                         "as_of": "2026-12-01T09:00:00+08:00"})
        p1, p2 = auth("syn-patient-01"), auth("syn-patient-02")
        self.assertEqual([x["case_ref"] for x in c.get("/v1/cases", headers=p1).json()["cases"]], ["SYN-01"])
        self.assertIn(c.get("/v1/cases/SYN-02", headers=p1).status_code, (403, 404))
        self.assertIn(c.get("/v1/assets/SYN-02-PHOTO-01.svg", headers=p1).status_code, (403, 404))
        self.assertEqual(c.get(f"/v1/runs/{run['run_id']}", headers=p2).status_code, 404)
        own = c.get(f"/v1/runs/{run['run_id']}", headers=p1).json()
        self.assertEqual(own["view"], "patient")
        self.assertNotIn("claims", own, "patients never see unsigned findings")
        self.assertNotIn("summary", own)
        self.assertEqual(c.get(f"/v1/runs/{run['run_id']}/results", headers=p1).status_code, 403)

    def test_decisions_are_bound_to_revision_and_digest(self):
        c = self.client("2026-12-01T15:00:00+08:00")
        run = self.create(c, k.STAFF, {"case_ref": "SYN-03", "purpose": "followup", "routes": ["R2"],
                                       "as_of": "2026-12-01T15:00:00+08:00"})
        rid = run["run_id"]
        self.assertEqual(run["state"], "PENDING_APPROVAL")
        digest = c.get(f"/v1/runs/{rid}/review", headers=auth(k.SURGEON)).json()["approval_digest"]
        body = {"decision": "approve", "revision": run["revision"], "digest": digest}
        url = f"/v1/runs/{rid}/decisions"
        self.assertEqual(c.post(url, json=body, headers=auth(k.STAFF)).status_code, 403)
        r = c.post(url, json={**body, "revision": run["revision"] + 1}, headers=auth(k.SURGEON))
        self.assertEqual((r.status_code, r.json()["error"]), (409, "stale_revision"))
        r = c.post(url, json={**body, "digest": "sha256:" + "1" * 64}, headers=auth(k.SURGEON))
        self.assertEqual((r.status_code, r.json()["error"]), (409, "digest_mismatch"))
        r = c.post(url, json=body, headers=auth(k.SURGEON))
        self.assertEqual((r.status_code, r.json()["run"]["state"]), (200, "RELEASED"))
        r = c.post(url, json=body, headers=auth(k.SURGEON))
        self.assertTrue(r.status_code == 200 and r.json().get("idempotent_replay"))
        box = c.get(f"/v1/runs/{rid}/outbox", headers=auth(k.SURGEON)).json()
        dests = [x["destination"] for x in box["receipts"]]
        self.assertTrue(dests)
        self.assertEqual(len(dests), len(set(dests)), "one receipt per destination")
        self.assertEqual({x["outbox_id"] for x in box["receipts"]}, {x["outbox_id"] for x in box["outbox"]})

    def test_events_check_revision_payload_and_duplicates(self):
        c = self.client()
        run = self.create(c, k.SURGEON, {"case_ref": "SYN-10", "purpose": "aesthetic_preview", "routes": ["R7"]})
        self.assertEqual(run["state"], "NEED_INPUT")
        gap = run["open_questions"][0]
        url = f"/v1/runs/{run['run_id']}/events"
        bad = {"event_id": "EV-API-1", "type": "region_confirm",
               "payload": {"ref": gap["ref"], "region": "nose", "polygon": [[0, 0], [1]]}}
        r = c.post(url, json={"events": [bad], "expected_revision": run["revision"]}, headers=auth(k.SURGEON))
        self.assertEqual((r.status_code, r.json()["error"]), (400, "invalid_payload"))
        good = {"event_id": "EV-API-2", "type": "region_confirm", "payload": {"ref": gap["ref"], "region": "nose"}}
        r = c.post(url, json={"events": [good], "expected_revision": run["revision"] + 5}, headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 409)
        r = c.post(url, json={"events": [good], "expected_revision": run["revision"]}, headers=auth(k.SURGEON))
        self.assertEqual((r.status_code, r.json()["run"]["state"]), (200, "PENDING_APPROVAL"))
        r = c.post(url, json={"events": [good], "expected_revision": run["revision"]}, headers=auth(k.SURGEON))
        self.assertTrue(r.status_code == 200 and r.json().get("duplicate"), r.text)

    def test_stream_replays_run_events_and_hides_internals_from_patients(self):
        c = self.client("2026-12-01T09:00:00+08:00")
        run = self.create(c, k.SURGEON, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                                         "as_of": "2026-12-01T09:00:00+08:00"})
        url = f"/v1/runs/{run['run_id']}/stream?follow=false"
        r = c.get(url, headers=auth(k.SURGEON))
        self.assertTrue(r.headers["content-type"].startswith("text/event-stream"))
        staff_events = sse_events(r.text)
        self.assertIn("run.trace", {e for e, _ in staff_events})
        self.assertIn(("run.state", "NEED_INPUT"), [(e, d["data"].get("to")) for e, d in staff_events])
        patient_events = sse_events(c.get(url, headers=auth("syn-patient-01")).text)
        self.assertTrue(patient_events)
        self.assertLessEqual({e for e, _ in patient_events}, {"run.state", "run.saved"})
        self.assertTrue(all(set(d["data"]) == {"state"} and d["data"]["state"] for _, d in patient_events))

    def test_task_api_scopes_external_workers(self):
        c = self.client("2026-12-01T09:00:00+08:00")
        run = self.create(c, k.SURGEON, {"case_ref": "SYN-01", "purpose": "followup", "routes": ["R1"],
                                         "as_of": "2026-12-01T09:00:00+08:00"})
        r = c.post("/v1/tasks", json={"run_id": run["run_id"], "tenant_id": "SYN-LAB", "case_ref": "SYN-01",
                                      "purpose": "followup", "revision": run["revision"], "route": "R1",
                                      "allowed_tools": ["photo.qc", "preview.generate"],
                                      "artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL"], "is_admin": True},
                   headers=auth(k.SURGEON))
        self.assertEqual(r.status_code, 201, r.text)
        task, token = r.json()["task"], r.json()["token"]
        self.assertEqual(task["stripped_claims"], ["is_admin"])
        calls = f"/v1/tasks/{task['task_id']}/calls"
        ok = c.post(calls, json={"tool": "photo.qc", "inputs": {"artifact_refs": ["SYN-01-PHOTO-PRE-FRONTAL"]},
                                 "token": token}, headers=auth(k.SURGEON))
        self.assertEqual(ok.status_code, 200, ok.text)
        no = c.post(calls, json={"tool": "preview.generate", "inputs": {"artifact_ref": "SYN-01-PHOTO-PRE-FRONTAL",
                                                                        "region": "nose"}, "token": token},
                    headers=auth(k.SURGEON))
        self.assertEqual(no.status_code, 422)
        self.assertFalse(no.json()["ok"])
        forged = json.loads(json.dumps(token))
        forged["scope"]["tools"].append("preview.generate")
        r = c.post(calls, json={"tool": "preview.generate", "inputs": {"artifact_ref": "SYN-01-PHOTO-PRE-FRONTAL",
                                                                       "region": "nose"}, "token": forged},
                   headers=auth(k.SURGEON))
        self.assertEqual(r.json()["error"]["code"], "scope_denied", "a widened token fails its signature")

    def test_scenarios_capture_and_chat(self):
        c = self.client()
        names = [s["name"] for s in c.get("/v1/scenarios").json()["scenarios"]]
        self.assertIn("risk_preview", names)
        result = c.post("/v1/scenarios/risk_preview/run").json()
        self.assertTrue(result["ok"], result["checks"])
        r = c.post("/v1/demo/capture", json={"replaces": "SYN-02-PHOTO-01"}, headers=auth(k.STAFF))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["event"]["type"], "data")
        self.assertEqual(c.post("/v1/demo/capture", json={"replaces": "SYN-02-PHOTO-01"},
                                headers=auth("syn-patient-02")).status_code, 403)
        conv = c.post("/v1/conversations", json={}, headers=auth("syn-patient-11")).json()
        r = c.post(f"/v1/conversations/{conv['conversation_id']}/messages",
                   json={"text": "I suddenly feel worse and my cheek is swollen."}, headers=auth("syn-patient-11"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["reply"]["cards"][0]["type"], "guidance")


if __name__ == "__main__":
    unittest.main()
