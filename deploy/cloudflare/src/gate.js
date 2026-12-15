// PlastiCraft at one hostname (deploy.sh: SITE_URL, plasti.impf.ai) — the Worker's answers, apart from the container
// the API runs in (index.js); tested under Node (test/gate.test.mjs).
//
//   /, /index.html        the public capture page (web/facefit, built by tools/build_browser.py): for anyone, with no
//                         sign-in, and the camera allowed; it reads and keeps photographs on the device
//   /auth/…, /account/…   the TaoChronos console's sign-in, passed on to it through the service binding CONSOLE as
//                         TaoChronos's own site passes it (cloud/site/src/account.js in psknlr/TaoChronos): the
//                         browser's origin, fetch metadata, agent, address and account cookies in; the answer and the
//                         account cookies (__Host-tcs, the session; __Host-tcb, the browser's binding to a code) out.
//                         `__Host-` cookies have no Domain: a session made here is this origin's and nobody else's
//   /signin               the sign-in page, for anyone
//   /static/…             the files of both: Cloudflare serves them without this Worker (wrangler.toml, _headers)
//   /workspace            the signed-in workspace's page
//   everything else       for a signed-in person only. The session is asked of the console (GET /auth/me) and the
//                         answer kept for a minute: a session ended stops within that minute, and at once on the
//                         instance its sign-out passed through. Signed out, a page is sent to /signin and an API call
//                         is answered 401 {"error": "sign_in"}; signed in, the workspace page is served, and the rest
//                         is the API's, in the container, which is told who is signed in (X-PC-Account) and nothing
//                         of the cookies
//
// The console must list this origin in its CONSOLE_ORIGIN, or every change it is asked for is refused (403 origin);
// and its Turnstile widget must list this hostname (deploy/cloudflare/README.md).

/** The console's paths the page may use: its sign-in and the person's account — not its page, not /console/. */
export const ACCOUNT_PATH = /^\/(?:auth\/[a-z][a-z/-]{0,60}|account(?:\/[a-z][a-z/-]{0,60})?)$/;
const SESSION = "__Host-tcs";
const KEPT_COOKIES = new Set([SESSION, "__Host-tcb"]);
const FORWARD = ["Content-Type", "Accept", "Origin", "Sec-Fetch-Site", "Sec-Fetch-Mode", "Sec-Fetch-Dest", "User-Agent", "Accept-Language"];
const BACK = ["Content-Type", "Retry-After"];
const MOST_AUTH_BODY = 64 * 1024;
const MINUTE = 60_000;
export const ACCOUNT_ID = /^usr_[0-9a-z]{26}$/;

// ------------------------------------------------------------------ the headers every answer carries
// The pages load only this origin's files, and Turnstile (challenges.cloudflare.com) on the sign-in page. Styles may
// be inline (the charts set style attributes); scripts never are.
export const CSP_PAGE = [
  "default-src 'self'", "script-src 'self' https://challenges.cloudflare.com", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
  "form-action 'self'", "frame-ancestors 'none'",
].join("; ");
// FastAPI's own pages (/docs, /redoc) load Swagger UI and ReDoc from jsDelivr, with an inline script that starts them.
export const CSP_DOCS = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net", "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.redoc.ly", "font-src 'self' https://fonts.gstatic.com",
  "connect-src 'self'", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join("; ");
// The capture page's own policy, the one its HTML carries (web/facefit/index.html), and no framing: only this origin's
// files, WebAssembly for the face model, the camera's frames as blob: media, and no requests anywhere else.
export const CSP_CAPTURE = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self'", "img-src 'self' blob: data:",
  "media-src 'self' blob:", "style-src 'self' 'unsafe-inline'", "object-src 'none'", "base-uri 'none'",
  "form-action 'none'", "frame-ancestors 'none'",
].join("; ");
// Everything else the API answers (JSON, event streams, SVG renders) is never a page to run anything in.
export const CSP_DATA = "default-src 'none'; frame-ancestors 'none'; sandbox";
// What a page may ask the browser for: nothing, or this origin's camera (the capture page, and the workspace's own
// photograph capture). No page here uses a microphone: the capture page's spoken cues only play.
export const NO_DEVICES = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";
export const CAMERA = "camera=(self), microphone=(), geolocation=(), payment=(), usb=()";

export function secured(res, env, csp, devices = NO_DEVICES) {
  const out = new Response(res.body, res);
  out.headers.delete("Set-Cookie");
  out.headers.set("Strict-Transport-Security", `max-age=${Number(env.HSTS_MAX_AGE) || 86400}`);
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  out.headers.set("X-Frame-Options", "DENY");
  out.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  out.headers.set("Permissions-Policy", devices);
  out.headers.set("Content-Security-Policy", csp);
  return out;
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

// ------------------------------------------------------------------ cookies
/** The account's own cookies of a Cookie header, and nothing else of it. */
export function accountCookies(header) {
  return String(header || "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => KEPT_COOKIES.has(p.split("=")[0]))
    .join("; ");
}

function cookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

async function digest(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ the console
/** /auth/… and /account/…, passed on to the console as the browser asked them (see the module's comment). */
export async function proxy(request, env, url, deps = {}) {
  if (!["GET", "POST"].includes(request.method)) return json({ error: "method" }, 405);
  if (!env.CONSOLE) return json({ error: "unavailable" }, 503, { "Retry-After": "60" });
  const headers = new Headers();
  for (const h of FORWARD) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  const cookies = accountCookies(request.headers.get("Cookie"));
  if (cookies) headers.set("Cookie", cookies);
  for (const h of ["CF-Connecting-IP", "CF-IPCountry"]) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  let body;
  if (request.method === "POST") {
    if (Number(request.headers.get("Content-Length") || "0") > MOST_AUTH_BODY) return json({ error: "too_large" }, 413);
    body = await request.arrayBuffer();
    if (body.byteLength > MOST_AUTH_BODY) return json({ error: "too_large" }, 413);
  }
  let res;
  try {
    res = await env.CONSOLE.fetch(new Request(`${url.origin}${url.pathname}${url.search}`, { method: request.method, headers, body, redirect: "manual" }));
  } catch (err) {
    console.error("accounts", err?.name || "Error");
    return json({ error: "unavailable" }, 503, { "Retry-After": "10" });
  }
  // a sign-out, or a session changed (a password set): what this instance remembered of the session goes
  if (request.method === "POST") await forget(request, deps);
  const out = new Response(res.body, { status: res.status });
  for (const h of BACK) if (res.headers.has(h)) out.headers.set(h, res.headers.get(h));
  const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("Set-Cookie")].filter(Boolean);
  for (const c of set) if (/^__Host-tc[sb]=/.test(c)) out.headers.append("Set-Cookie", c);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Content-Type-Options", "nosniff");
  return out;
}

async function forget(request, deps) {
  const token = cookie(request.headers.get("Cookie"), SESSION);
  if (token && deps.sessions) deps.sessions.delete(await digest(token));
}

/**
 * The signed-in account a request's session is: its id (usr_…), or null (no session, or one the console does not
 * know). Throws when the console cannot be asked: that is the site's failure, not a person signed out. `deps.sessions`:
 * this instance's memory of the sessions it asked about (digest → {user, until}).
 */
export async function signedIn(request, env, deps = {}) {
  const token = cookie(request.headers.get("Cookie"), SESSION);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const now = deps.now ? deps.now() : Date.now();
  const key = await digest(token);
  const known = deps.sessions?.get(key);
  if (known && known.until > now) return known.user;
  if (!env.CONSOLE) throw new Error("accounts: no console bound");
  const res = await env.CONSOLE.fetch(new Request("https://console.internal/auth/me", { headers: { Cookie: `${SESSION}=${token}`, Accept: "application/json" } }));
  if (res.status === 401) {
    deps.sessions?.delete(key);
    return null;
  }
  if (res.status !== 200) throw new Error(`accounts ${res.status}`);
  const me = await res.json();
  if (!ACCOUNT_ID.test(String(me?.user || ""))) return null;
  if (deps.sessions) {
    if (deps.sessions.size > 5000) deps.sessions.clear(); // a bound, not a cache policy: an instance lives minutes
    deps.sessions.set(key, { user: me.user, until: now + MINUTE });
  }
  return me.user;
}

// ------------------------------------------------------------------ the routes
/** The workspace's page: where the sign-in page sends a person by default (plasticraft/api/static/js/next.js). */
export const WORKSPACE = "/workspace";

/** A page the browser navigates to (not a script's call): it may be sent on to /signin. */
function navigation(request) {
  if (!["GET", "HEAD"].includes(request.method)) return false;
  const mode = request.headers.get("Sec-Fetch-Mode");
  if (mode) return mode === "navigate";
  return /text\/html/.test(request.headers.get("Accept") || "");
}

/** A change asked from another site: refused before it reaches the API (the session cookie is SameSite=Lax, and the
 * API's own calls carry an Authorization header no form can send; this is the third wall). */
function foreign(request, url) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin") return true;
  const origin = request.headers.get("Origin");
  return Boolean(origin) && origin !== url.origin;
}

/** One of the site's pages, from the static files, never kept by a cache. */
async function page(request, env, path, csp = CSP_PAGE, devices = NO_DEVICES) {
  if (!["GET", "HEAD"].includes(request.method)) return secured(json({ error: "method" }, 405, { Allow: "GET, HEAD" }), env, CSP_DATA);
  const res = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: "GET" }));
  if (!res.ok) return secured(json({ error: "not_found" }, 404), env, CSP_DATA);
  const out = secured(new Response(request.method === "HEAD" ? null : res.body, res), env, csp, devices);
  out.headers.set("Content-Type", "text/html; charset=utf-8");
  out.headers.set("Cache-Control", "no-store");
  return out;
}

/**
 * The Worker's answer to a request. deps: {
 *   sessions: Map                              this instance's memory of the sessions it asked the console about
 *   forward(request, account) → Response       the request to the API's container, for a signed-in account
 *   now() → ms                                 (tests)
 * }
 */
export async function route(request, env, deps = {}) {
  const url = new URL(request.url);
  if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) { // (wrangler dev serves http)
    url.protocol = "https:";
    return Response.redirect(url.toString(), 301);
  }
  if (url.pathname.startsWith("/auth/") || url.pathname === "/account" || url.pathname.startsWith("/account/")) {
    return ACCOUNT_PATH.test(url.pathname) ? proxy(request, env, url, deps) : json({ error: "not_found" }, 404);
  }
  if (url.pathname === "/" || url.pathname === "/index.html") return page(request, env, "/index.html", CSP_CAPTURE, CAMERA);
  if (url.pathname === "/signin") return page(request, env, "/static/signin.html");

  let account;
  try {
    account = await signedIn(request, env, deps);
  } catch (err) {
    console.error("sign-in", err?.message || err);
    return secured(json({ error: "unavailable", reason: "the account service is unavailable; try again shortly" }, 503, { "Retry-After": "10" }), env, CSP_DATA);
  }
  if (!account) {
    if (navigation(request)) {
      const next = url.pathname + url.search;
      return secured(new Response(null, { status: 302, headers: { Location: next === WORKSPACE ? "/signin" : `/signin?next=${encodeURIComponent(next)}`, "Cache-Control": "no-store" } }), env, CSP_DATA);
    }
    return secured(json({ error: "sign_in", reason: "sign in with your impf.ai account at /signin" }, 401), env, CSP_DATA);
  }
  if (foreign(request, url)) return secured(json({ error: "origin", reason: "changes are taken from this site's own pages only" }, 403), env, CSP_DATA);
  if (url.pathname === WORKSPACE) return page(request, env, "/static/index.html", CSP_PAGE, CAMERA);

  // the API's: everything the browser sent, less its cookies and any X-PC-… header of its own, with the account
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (name.toLowerCase().startsWith("x-pc-")) headers.delete(name);
  headers.delete("Cookie");
  headers.set("X-PC-Account", account);
  const res = await deps.forward(new Request(request, { headers }), account);
  const html = /^text\/html/i.test(res.headers.get("Content-Type") || "");
  return secured(res, env, html ? CSP_DOCS : CSP_DATA);
}
