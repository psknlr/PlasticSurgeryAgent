// Where the sign-in page sends a person once signed in (plasticraft/api/static/js/next.js), without a browser.
import test from "node:test";
import assert from "node:assert/strict";

import { WORKSPACE, nextPath } from "../../plasticraft/api/static/js/next.js";

const SITE = "https://plasti.impf.ai";
const after = (next, hash = "") => nextPath(next === undefined ? "" : `?next=${encodeURIComponent(next)}`, SITE, hash);

test("signed in, a person goes to the workspace, or back to the page that sent them", () => {
  assert.equal(WORKSPACE, "/workspace", "the site's / is the public capture page");
  assert.equal(after(undefined), WORKSPACE);
  assert.equal(after(undefined, "#/run/RUN-0001"), "/workspace#/run/RUN-0001", "the workspace's place comes back with them");
  assert.equal(after("/docs?tag=runs"), "/docs?tag=runs");
  assert.equal(after("/workspace#/cases/SYN-01", "#/other"), "/workspace#/cases/SYN-01", "next's own place wins");
  assert.equal(after("/workspace", "#/run/<script>"), "/workspace", "only a workspace place travels as the fragment");
});

test("never another site, and never the sign-in or account pages again", () => {
  for (const next of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)",
    "evil.example", "/x\u0007y", "/signin", "/signin?next=/workspace", "/auth/me", "/account/password"]) {
    assert.equal(after(next), WORKSPACE, next);
  }
});
