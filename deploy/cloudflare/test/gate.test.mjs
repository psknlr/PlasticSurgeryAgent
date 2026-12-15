// The Worker's answers (src/gate.js), with the console, the static files and the container played here.
//   node --test deploy/cloudflare/test/*.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ACCOUNT_PATH, CAMERA, CSP_CAPTURE, CSP_DATA, CSP_DOCS, CSP_PAGE, NO_DEVICES, WORKSPACE, accountCookies, route } from "../src/gate.js";
import { WORKSPACE as SIGNED_IN_PAGE } from "../../../plasticraft/api/static/js/next.js";

const SITE = "https://workspace.example";
const TOKEN = "A".repeat(43);
const USER = "usr_0123456789abcdefghijklmnop";

/** A console that knows one session, and records what it was asked. */
function world({ meStatus = 200, user = USER, consoleThrows = false } = {}) {
  const asked = { console: [], forward: [], assets: [] };
  const env = {
    HSTS_MAX_AGE: "86400",
    CONSOLE: {
      async fetch(req) {
        asked.console.push(req);
        if (consoleThrows) throw new Error("down");
        const url = new URL(req.url);
        if (url.pathname === "/auth/me") {
          const sent = req.headers.get("Cookie") || "";
          if (meStatus !== 200) return new Response(JSON.stringify({ error: "x" }), { status: meStatus });
          if (sent === `__Host-tcs=${TOKEN}`) return Response.json({ user, address: "someone@example.org" });
          return new Response(JSON.stringify({ error: "session" }), { status: 401 });
        }
        const headers = new Headers({ "Content-Type": "application/json", "X-Internal": "1" });
        headers.append("Set-Cookie", `__Host-tcs=${"B".repeat(43)}; Path=/; Secure; HttpOnly; SameSite=Lax`);
        headers.append("Set-Cookie", "tracker=1; Path=/");
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
      },
    },
    ASSETS: {
      async fetch(req) {
        asked.assets.push(new URL(req.url).pathname);
        return new Response(`<!doctype html><title>${new URL(req.url).pathname}</title>`, { status: 200, headers: { "Content-Type": "text/html" } });
      },
    },
  };
  const deps = {
    sessions: new Map(),
    now: () => deps.clock,
    clock: 1_000_000,
    async forward(req, account) {
      asked.forward.push({ req, account });
      if (new URL(req.url).pathname === "/docs") return new Response("<html>docs</html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json", "Set-Cookie": "x=1" } });
    },
  };
  return { env, deps, asked };
}

const signedInCookie = `theme=dark; __Host-tcs=${TOKEN}; __Host-tcb=bind; other=2`;
const get = (path, headers = {}) => new Request(SITE + path, { headers });

test("the console's paths only, as TaoChronos's site lists them", () => {
  for (const p of ["/auth/me", "/auth/config", "/auth/password/signin", "/auth/flow/verify", "/auth/passkey/options", "/auth/signout", "/account", "/account/password"]) {
    assert.ok(ACCOUNT_PATH.test(p), p);
  }
  for (const p of ["/auth/", "/auth/Me", "/auth/../console", "/auth/me.json", "/console", "/accounts", "/auth/1x"]) assert.ok(!ACCOUNT_PATH.test(p), p);
  assert.equal(accountCookies(signedInCookie), `__Host-tcs=${TOKEN}; __Host-tcb=bind`);
});

test("sign-in steps pass through with the browser's own origin and account cookies, nothing else", async () => {
  const { env, deps, asked } = world();
  const body = JSON.stringify({ email: "a@example.org", password: "x".repeat(20), turnstile: "" });
  const res = await route(new Request(SITE + "/auth/password/signin", { method: "POST", body, headers: {
    "Content-Type": "application/json", Origin: SITE, "Sec-Fetch-Site": "same-origin", Cookie: signedInCookie,
    "CF-Connecting-IP": "203.0.113.9", Authorization: "Bearer syn-surgeon-lin", "X-PC-Account": USER } }), env, deps);
  assert.equal(res.status, 200);
  const sent = asked.console[0];
  assert.equal(new URL(sent.url).pathname, "/auth/password/signin");
  assert.equal(sent.headers.get("Origin"), SITE);
  assert.equal(sent.headers.get("Sec-Fetch-Site"), "same-origin");
  assert.equal(sent.headers.get("Cookie"), `__Host-tcs=${TOKEN}; __Host-tcb=bind`);
  assert.equal(sent.headers.get("CF-Connecting-IP"), "203.0.113.9");
  assert.equal(sent.headers.get("Authorization"), null, "the demo token is not the console's business");
  assert.equal(sent.headers.get("X-PC-Account"), null);
  assert.equal(await sent.text(), body);
  assert.deepEqual(res.headers.getSetCookie(), [`__Host-tcs=${"B".repeat(43)}; Path=/; Secure; HttpOnly; SameSite=Lax`]);
  assert.equal(res.headers.get("X-Internal"), null);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});

test("what the console does not take is refused here", async () => {
  const { env, deps, asked } = world();
  assert.equal((await route(get("/auth/Me"), env, deps)).status, 404);
  assert.equal((await route(new Request(SITE + "/auth/me", { method: "PUT", body: "{}" }), env, deps)).status, 405);
  const big = await route(new Request(SITE + "/auth/signin/start", { method: "POST", body: "x".repeat(70_000) }), env, deps);
  assert.equal(big.status, 413);
  assert.equal(asked.console.length, 0);
  const down = world({ consoleThrows: true });
  const r = await route(get("/auth/config"), down.env, down.deps);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "unavailable");
});

test("the capture page is everyone's: no sign-in, no question to the console, its own policy and the camera", async () => {
  const { env, deps, asked } = world();
  for (const [path, cookie] of [["/", ""], ["/index.html", ""], ["/", signedInCookie]]) {
    const res = await route(get(path, { "Sec-Fetch-Mode": "navigate", Cookie: cookie }), env, deps);
    assert.equal(res.status, 200, path);
    assert.equal(asked.assets.at(-1), "/index.html", "the capture page's entry, not the workspace's");
    assert.equal(res.headers.get("Content-Security-Policy"), CSP_CAPTURE);
    assert.equal(res.headers.get("Permissions-Policy"), CAMERA);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  }
  assert.equal(asked.console.length, 0);
  assert.equal(asked.forward.length, 0);
  const head = await route(new Request(SITE + "/", { method: "HEAD" }), env, deps);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const post = await route(new Request(SITE + "/", { method: "POST", body: "{}" }), env, deps);
  assert.equal(post.status, 405);
  assert.equal(asked.forward.length, 0, "a page's address is not the API's");
});

test("signed out: pages go to the sign-in page, API calls are told to sign in, nothing reaches the API", async () => {
  const { env, deps, asked } = world();
  const home = await route(get(WORKSPACE, { "Sec-Fetch-Mode": "navigate" }), env, deps);
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("Location"), "/signin", "the sign-in page goes to the workspace by default");
  assert.equal(SIGNED_IN_PAGE, WORKSPACE);
  const deep = await route(get("/workspace?case=SYN-01", { "Sec-Fetch-Mode": "navigate" }), env, deps);
  assert.equal(deep.headers.get("Location"), "/signin?next=%2Fworkspace%3Fcase%3DSYN-01");
  const docs = await route(get("/docs?tag=runs", { Accept: "text/html,application/xhtml+xml" }), env, deps);
  assert.equal(docs.headers.get("Location"), "/signin?next=%2Fdocs%3Ftag%3Druns");
  for (const cookie of ["", "__Host-tcs=short", `__Host-tcs=${"C".repeat(43)}`]) {
    const api = await route(get("/v1/whoami", { Cookie: cookie, Authorization: "Bearer syn-surgeon-lin" }), env, deps);
    assert.equal(api.status, 401, cookie);
    assert.equal((await api.json()).error, "sign_in");
    assert.equal(api.headers.get("Content-Security-Policy"), CSP_DATA);
  }
  assert.equal(asked.forward.length, 0);
  assert.equal(asked.console.length, 1, "a cookie that cannot be a session is not asked about");
  const page = await route(get("/signin"), env, deps);
  assert.equal(page.status, 200);
  assert.deepEqual(asked.assets, ["/static/signin.html"]);
  assert.equal(page.headers.get("Content-Security-Policy"), CSP_PAGE);
  assert.equal(page.headers.get("Permissions-Policy"), NO_DEVICES, "signing in needs no camera");
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.match(page.headers.get("Strict-Transport-Security"), /max-age=86400/);
});

test("signed in: the API gets the account and none of the browser's cookies or X-PC headers", async () => {
  const { env, deps, asked } = world();
  const res = await route(get("/v1/whoami", { Cookie: signedInCookie, Authorization: "Bearer syn-surgeon-lin",
    "X-PC-Account": "usr_zzzzzzzzzzzzzzzzzzzzzzzzzz", "X-PC-Gateway": "guess" }), env, deps);
  assert.equal(res.status, 200);
  const { req, account } = asked.forward[0];
  assert.equal(account, USER);
  assert.equal(req.headers.get("X-PC-Account"), USER);
  assert.equal(req.headers.get("X-PC-Gateway"), null, "the gateway's token is the container object's to add");
  assert.equal(req.headers.get("Cookie"), null);
  assert.equal(req.headers.get("Authorization"), "Bearer syn-surgeon-lin");
  assert.equal(res.headers.get("Set-Cookie"), null);
  assert.equal(res.headers.get("Content-Security-Policy"), CSP_DATA);
  const docs = await route(get("/docs", { Cookie: signedInCookie }), env, deps);
  assert.equal(docs.headers.get("Content-Security-Policy"), CSP_DOCS);
  const home = await route(get(WORKSPACE, { Cookie: signedInCookie, "Sec-Fetch-Mode": "navigate" }), env, deps);
  assert.equal(home.status, 200);
  assert.equal(asked.assets.at(-1), "/static/index.html");
  assert.equal(home.headers.get("Content-Security-Policy"), CSP_PAGE);
  assert.equal(home.headers.get("Permissions-Policy"), CAMERA, "the workspace photographs a capture itself");
  assert.equal(asked.forward.length, 2, "the workspace's page is the Worker's, not the API's");
});

test("a session is asked about once a minute, and forgotten when a sign-out passes", async () => {
  const { env, deps, asked } = world();
  const call = () => route(get("/v1/cases", { Cookie: signedInCookie }), env, deps);
  await call();
  await call();
  assert.equal(asked.console.length, 1);
  deps.clock += 61_000;
  await call();
  assert.equal(asked.console.length, 2);
  await route(new Request(SITE + "/auth/signout", { method: "POST", body: "{}", headers: { Cookie: signedInCookie, Origin: SITE } }), env, deps);
  await call();
  assert.equal(asked.console.filter((r) => new URL(r.url).pathname === "/auth/me").length, 3);
});

test("the console's trouble is not a sign-out", async () => {
  for (const opts of [{ meStatus: 500 }, { consoleThrows: true }]) {
    const { env, deps, asked } = world(opts);
    const res = await route(get("/v1/cases", { Cookie: signedInCookie }), env, deps);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Retry-After"), "10");
    assert.equal(asked.forward.length, 0);
  }
  const odd = world({ user: "someone" });
  assert.equal((await route(get("/v1/cases", { Cookie: signedInCookie }), odd.env, odd.deps)).status, 401, "not an account id");
});

test("changes from another site are refused; the page's own go through", async () => {
  const { env, deps, asked } = world();
  const post = (headers) => route(new Request(SITE + "/v1/runs", { method: "POST", body: "{}", headers: { Cookie: signedInCookie, "Content-Type": "application/json", ...headers } }), env, deps);
  assert.equal((await post({ "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await post({ Origin: "https://evil.example" })).status, 403);
  assert.equal(asked.forward.length, 0);
  assert.equal((await post({ "Sec-Fetch-Site": "same-origin", Origin: SITE })).status, 200);
  assert.equal(await asked.forward[0].req.text(), "{}", "the body travels on");
});

test("plain http is sent to https", async () => {
  const { env, deps } = world();
  const res = await route(new Request("http://workspace.example/v1/cases?x=1"), env, deps);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("Location"), "https://workspace.example/v1/cases?x=1");
  const local = await route(new Request("http://localhost:8787/v1/cases"), env, deps);
  assert.equal(local.status, 401, "wrangler dev serves http: no redirect there");
});

// ------------------------------------------------------------------ the files Cloudflare serves without the Worker
/** _headers as Cloudflare reads it: rules of a path and its lines; "Name: value" sets, "! Name" removes. */
function headerRules(text) {
  const rules = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("/")) rules.push({ path: line, set: [], unset: [] });
    else if (line.startsWith("! ")) rules.at(-1).unset.push(line.slice(2).trim());
    else {
      const at = line.indexOf(":");
      rules.at(-1).set.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}

/** The headers a file gets: every matching rule in order, each removing then setting; a header set again appends. */
function headersFor(rules, path) {
  const out = new Headers();
  const seen = new Set();
  for (const rule of rules) {
    const pattern = new RegExp(`^${rule.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    if (!pattern.test(path)) continue;
    for (const name of rule.unset) out.delete(name);
    for (const [name, value] of rule.set) {
      if (seen.has(name.toLowerCase())) out.append(name, value);
      else { out.set(name, value); seen.add(name.toLowerCase()); }
    }
  }
  return out;
}

test("the files Cloudflare serves carry the Worker's own policies: the workspace's, and the capture page's", () => {
  const rules = headerRules(readFileSync(new URL("../_headers", import.meta.url), "utf8"));
  for (const path of ["/static/js/app.js", "/static/index.html", "/static/signin.html", "/static/vendor/three/three.min.js"]) {
    const h = headersFor(rules, path);
    assert.equal(h.get("Content-Security-Policy"), CSP_PAGE, path);
    assert.equal(h.get("Permissions-Policy"), CAMERA, path);
    assert.equal(h.get("X-Frame-Options"), "DENY", path);
    assert.equal(h.get("Strict-Transport-Security"), "max-age=86400", path);
  }
  for (const path of ["/static/facefit/index.html", "/static/facefit/sample.html", "/static/facefit/main.js",
    "/static/facefit/wasm/vision_wasm_internal.wasm"]) {
    const h = headersFor(rules, path);
    assert.equal(h.get("Content-Security-Policy"), CSP_CAPTURE, path);
    assert.equal(h.get("Permissions-Policy"), CAMERA, path);
    assert.equal(h.get("X-Content-Type-Options"), "nosniff", path);
  }
  const pdf = headersFor(rules, "/static/facefit/guide.pdf");
  assert.equal(pdf.get("Content-Security-Policy"), null, "a browser's PDF viewer runs under no page's policy");
  assert.equal(pdf.get("X-Frame-Options"), "DENY");
  assert.equal(headersFor(rules, "/index.html").get("Content-Security-Policy"), null, "the Worker serves the entry (run_worker_first)");
});

test("the capture page's policy is the one its own HTML carries, and nothing frames it", () => {
  for (const page of ["index.html", "sample.html"]) {
    const html = readFileSync(new URL(`../../../web/facefit/${page}`, import.meta.url), "utf8");
    const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
    assert.equal(CSP_CAPTURE, `${meta}; frame-ancestors 'none'`, page);
  }
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const first = JSON.parse(config.match(/^run_worker_first = (\[.*\])$/m)[1]);
  for (const path of ["/", "/index.html", "/signin", WORKSPACE]) assert.ok(first.includes(path), path);
  assert.ok(!first.some((p) => p.startsWith("/static")), "the files are Cloudflare's to serve");
});
