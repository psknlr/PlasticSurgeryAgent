"""Sign-in through the impf.ai gateway (TaoChronos accounts): the API behind deploy/cloudflare.

The gateway starts the server with a token (PLASTICRAFT_GATEWAY_TOKEN) that every request it forwards carries, and
names the signed-in account (X-PC-Account) after asking the TaoChronos console who the session belongs to. These tests
play the gateway's part. Skipped when the optional API extra (FastAPI and httpx) is not installed.
"""

import os
import unittest
from unittest import mock

import _kit as k

try:
    from fastapi.testclient import TestClient

    from plasticraft.api.app import create_app, gateway_settings
except ImportError:  # pragma: no cover - the API extra is optional
    TestClient = None

TOKEN = "gw-" + "7" * 45
ACCOUNT = "usr_" + "0123456789abcdefghijklmnop"   # 26 characters after the prefix, as the console makes them
OTHER = "usr_" + "zyxwvutsrqponmlkjihgfedcba"


def through_gateway(account=None, bearer=None, token=TOKEN):
    headers = {"X-PC-Gateway": token}
    if account:
        headers["X-PC-Account"] = account
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    return headers


@unittest.skipIf(TestClient is None, "install the API extra: pip install -e '.[api]'")
class GatewayTests(unittest.TestCase):
    def client(self, **kw):
        c = TestClient(create_app(sim_time="2026-12-01T11:00:00+08:00", **kw))
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)
        return c

    def test_only_the_gateway_is_answered(self):
        c = self.client(gateway_token=TOKEN)
        for headers in ({}, {"X-PC-Gateway": "wrong"}, {"X-PC-Gateway": TOKEN[:-1]}, {"X-PC-Gateway": TOKEN + "x"}):
            r = c.get("/v1/healthz", headers=headers)
            self.assertEqual(r.status_code, 403, headers)
            self.assertEqual(r.json()["error"], "gateway")
        self.assertEqual(c.get("/", headers={"X-PC-Gateway": "wrong"}).status_code, 403, "the page too")
        self.assertEqual(c.get("/workspace", headers={"X-PC-Gateway": "wrong"}).status_code, 403)
        r = c.get("/v1/healthz", headers=through_gateway())
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["sign_in"], "impf.ai")

    def test_a_call_without_a_signed_in_account_is_asked_to_sign_in(self):
        c = self.client(gateway_token=TOKEN)
        for account in (None, "usr_short", "usr_" + "A" * 26, ACCOUNT + "0", " " + ACCOUNT, "user_" + "a" * 26):
            r = c.get("/v1/whoami", headers=through_gateway(account, bearer=k.SURGEON))
            self.assertEqual(r.status_code, 401, account)
            self.assertEqual(r.json()["error"], "sign_in", "the page goes to /signin on this answer")
        r = c.get("/v1/cases", headers=through_gateway(bearer=k.SURGEON))
        self.assertEqual(r.json()["error"], "sign_in", "a demo token alone is not a sign-in")

    def test_demo_mode_keeps_the_synthetic_identities_behind_the_sign_in(self):
        c = self.client(gateway_token=TOKEN)
        me = c.get("/v1/whoami", headers=through_gateway(ACCOUNT, bearer=k.SURGEON)).json()
        self.assertEqual((me["role"], me["account"]), ("surgeon", ACCOUNT))
        pt = c.get("/v1/whoami", headers=through_gateway(ACCOUNT, bearer="syn-patient-02")).json()
        self.assertEqual(pt["role"], "patient", "a signed-in reader still picks the demo identity")
        self.assertEqual(c.get("/v1/whoami", headers=through_gateway(ACCOUNT)).status_code, 401, "and needs one")
        self.assertTrue(c.get("/v1/directory", headers=through_gateway()).json()["users"])

    def test_outside_demo_mode_the_account_alone_decides_who_it_is(self):
        with mock.patch.dict(os.environ, {"PLASTICRAFT_DEMO": "0"}):
            # Inject fixtures explicitly. The non-demo application does not create any.
            fixture = k.system()
            self.addCleanup(fixture.close)
            c = self.client(system=fixture, gateway_token=TOKEN, accounts={ACCOUNT: "U-SURG-01"})
            me = c.get("/v1/whoami", headers=through_gateway(ACCOUNT, bearer="syn-patient-02")).json()
            self.assertEqual((me["user_id"], me["role"], me["account"]), ("U-SURG-01", "surgeon", ACCOUNT),
                             "a demo token sent along is ignored")
            r = c.get("/v1/whoami", headers=through_gateway(OTHER, bearer=k.SURGEON))
            self.assertEqual((r.status_code, r.json()["error"]), (403, "no_role"))
            self.assertEqual(c.get("/v1/directory", headers=through_gateway()).status_code, 404)
            cases = c.get("/v1/cases", headers=through_gateway(ACCOUNT)).json()["cases"]
            self.assertTrue(cases, "the mapped surgeon sees the tenant's cases")

    def test_a_suspended_user_loses_the_account_mapping(self):
        with mock.patch.dict(os.environ, {"PLASTICRAFT_DEMO": "0"}):
            fixture = k.system()
            self.addCleanup(fixture.close)
            app = create_app(system=fixture, gateway_token=TOKEN, accounts={ACCOUNT: "U-SURG-01"})
            with TestClient(app) as c:
                self.assertEqual(c.get("/v1/whoami", headers=through_gateway(ACCOUNT)).status_code, 200)
                app.state.system.identity.suspend_user("U-SURG-01")
                r = c.get("/v1/whoami", headers=through_gateway(ACCOUNT))
                self.assertEqual((r.status_code, r.json()["error"]), (403, "no_role"))

    def test_settings_fail_closed(self):
        with self.assertRaises(ValueError):
            gateway_settings("too-short")
        for bad in ({"usr_x": "U-SURG-01"}, {ACCOUNT: ""}, {ACCOUNT: 7}, ["U-SURG-01"]):
            with self.assertRaises(ValueError, msg=repr(bad)):
                gateway_settings(TOKEN, bad)
        with mock.patch.dict(os.environ, {"PLASTICRAFT_GATEWAY_TOKEN": TOKEN,
                                          "PLASTICRAFT_ACCOUNTS": f'{{"{ACCOUNT}": "U-SURG-01"}}'}):
            self.assertEqual(gateway_settings(), (TOKEN, {ACCOUNT: "U-SURG-01"}))
        with mock.patch.dict(os.environ, {"PLASTICRAFT_GATEWAY_TOKEN": "", "PLASTICRAFT_ACCOUNTS": ""}):
            self.assertEqual(gateway_settings(), (None, {}))

    def test_without_a_gateway_nothing_changes_and_the_sign_in_page_says_so(self):
        with mock.patch.dict(os.environ, {"PLASTICRAFT_GATEWAY_TOKEN": "", "PLASTICRAFT_ACCOUNTS": ""}):
            c = self.client()
        me = c.get("/v1/whoami", headers={"Authorization": f"Bearer {k.SURGEON}"}).json()
        self.assertIsNone(me["account"])
        self.assertIsNone(c.get("/v1/healthz").json()["sign_in"])
        page = c.get("/signin")
        self.assertEqual(page.status_code, 200)
        self.assertIn("/static/js/signin.js", page.text)
        self.assertEqual(page.headers["cache-control"], "no-store")
        self.assertEqual(c.get("/auth/me").status_code, 404, "no account service: the page opens the workspace")
        # the sign-in page's link (static/js/next.js) is the workspace's address behind the Worker, /workspace: here
        # it is the same page as /
        workspace = c.get("/workspace")
        self.assertEqual(workspace.status_code, 200)
        self.assertEqual(workspace.text, c.get("/").text)
        self.assertIn("/static/js/app.js", workspace.text)
        self.assertEqual(workspace.headers["cache-control"], "no-store")


if __name__ == "__main__":
    unittest.main()
