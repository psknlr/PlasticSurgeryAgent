// PlastiCraft — signing in with an impf.ai account: the accounts of the TaoChronos console (console.impf.ai).
//
// plasti.impf.ai's gateway (deploy/cloudflare) passes /auth/… and /account/… on to the console, as chat.impf.ai's
// Worker does, so this page asks its own origin, and the session is an HttpOnly cookie of this origin's (__Host-tcs)
// that no script reads: the page knows only what /auth/me says. The steps are the console's own, taken as the
// TaoChronos site takes them:
//
//   sign in     the address and the password; or a code sent to the address; or a passkey. An account a passkey
//               guards asks, after a password or a code, for one of its recovery codes (the console's rule)
//   register    when the console has registration open: the address, its code, then a password
//   forgotten   a code sent to the address, then a new password (every other signed-in browser is signed out)
//
// Turnstile stands before each step that sends mail or tries a password, when the console has it. A server without
// the account service (a development copy) answers /auth/me with 404: the page then says so and opens the workspace.

import { h, s } from "./core.js";

document.documentElement.dataset.theme =
  localStorage.getItem("pc.theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

/** Where to go once signed in: a path on this site only (never another origin, never this page again). The
 * workspace's own place (#/run/…) is a fragment the server never sees: the browser keeps it across the redirect to
 * this page, and it goes back with the reader when `next` has none of its own. */
export function nextPath(search = location.search, origin = location.origin, hash = location.hash) {
  const raw = new URLSearchParams(search).get("next") || "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || /[\u0000-\u001f\u007f]/.test(raw)) return "/";
  let u;
  try { u = new URL(raw, origin); } catch { return "/"; }
  if (u.origin !== origin || u.pathname === "/signin" || u.pathname.startsWith("/auth/") || u.pathname.startsWith("/account/")) return "/";
  return u.pathname + u.search + (u.hash || (/^#\/[\w\-/.%]*$/.test(hash) ? hash : ""));
}

// ------------------------------------------------------------------ the console's API, through this origin
/** A request to this origin's account API: its JSON with `ok` and `status`; a network failure is {status: 0}. */
async function call(method, path, body) {
  try {
    const res = await fetch(path, {
      method, credentials: "same-origin", cache: "no-store",
      headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ...data, ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0, error: "unavailable" };
  }
}

/** A password as it is sent: Unicode's compatibility form (NFKC), as the console expects. */
const normal = (pw) => String(pw || "").normalize("NFKC");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Who is signed in here: "in" (with `me`), "out", or "none" — this server has no account service. A server that
 * does not answer is no reason to think the reader signed out: asked three times, then "out" with `trouble`. */
async function probe() {
  for (let i = 0; i < 3; i++) {
    const r = await call("GET", "/auth/me");
    if (r.ok && /^usr_/.test(String(r.user || ""))) return { state: "in", me: r };
    if (r.status === 401) return { state: "out" };
    if (r.status !== 0 && r.status !== 429 && r.status < 500) return { state: "none" };
    if (i < 2) await sleep(1000 * (i + 1));
  }
  return { state: "out", trouble: true };
}

const api = {
  start: (purpose, email, turnstile) => call("POST", `/auth/${purpose}/start`, { email, turnstile, locale: "en" }),
  resend: (flow) => call("POST", "/auth/flow/resend", { flow }),
  verify: (flow, code) => call("POST", "/auth/flow/verify", { flow, code }),
  complete: (grant, email, password) => call("POST", "/auth/register/complete", { grant, email, password: normal(password) }),
  password: (email, password, turnstile) => call("POST", "/auth/password/signin", { email, password: normal(password), turnstile }),
  second: (grant, recovery) => call("POST", "/auth/second", { grant, recovery }),
  setPassword: (password) => call("POST", "/account/password", { password: normal(password), current: "" }),
};

// ------------------------------------------------------------------ passkeys (discoverable credentials)
const b64u = {
  enc(buf) {
    const bytes = new Uint8Array(buf);
    let out = "";
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  dec(text) {
    const t = String(text).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(t + "===".slice((t.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
  },
};
const passkeysWork = () => typeof window.PublicKeyCredential === "function" && Boolean(navigator.credentials);

async function passkeySignIn() {
  const o = await call("POST", "/auth/passkey/options", {});
  if (!o.ok) return o;
  const pk = o.publicKey;
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: { ...pk, challenge: b64u.dec(pk.challenge),
      allowCredentials: (pk.allowCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })) } });
  } catch {
    return { ok: false, status: 0, error: "cancelled" };
  }
  if (!cred) return { ok: false, status: 0, error: "cancelled" };
  const r = cred.response;
  const credential = {
    id: cred.id, rawId: b64u.enc(cred.rawId), type: cred.type, authenticatorAttachment: cred.authenticatorAttachment || null,
    response: { clientDataJSON: b64u.enc(r.clientDataJSON), authenticatorData: b64u.enc(r.authenticatorData),
      signature: b64u.enc(r.signature), userHandle: r.userHandle ? b64u.enc(r.userHandle) : null },
    clientExtensionResults: cred.getClientExtensionResults?.() || {},
  };
  return call("POST", "/auth/passkey/verify", { credential });
}

// ------------------------------------------------------------------ Turnstile, when the console has it
let config = { registration: "off", turnstile: null, password: { least: 15, most: 128 } };
let turnstileReady = null;
function loadTurnstile() {
  if (!config.turnstile) return Promise.resolve(null);
  turnstileReady ||= new Promise((resolve) => {
    const el = document.createElement("script");
    el.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    el.async = true;
    el.addEventListener("load", () => resolve(window.turnstile || null));
    el.addEventListener("error", () => resolve(null));
    document.head.append(el);
  });
  return turnstileReady;
}

/** A Turnstile widget for one step: its box, what reads its token (empty until solved), and what resets it (a token
 * is good once). Each form has its own, so a late one cannot answer for another step. */
function guard(action) {
  const box = h("div", { class: "signin-turnstile" });
  let w = null;
  loadTurnstile().then((ts) => {
    if (!ts) return;
    const id = ts.render(box, { sitekey: config.turnstile, action, language: "en" });
    w = { token: () => ts.getResponse(id) || "", reset: () => { try { ts.reset(id); } catch { /* gone with its box */ } } };
  });
  return { box, token: () => (w ? w.token() : ""), reset: () => w?.reset() };
}

// ------------------------------------------------------------------ what a refusal means
const least = () => config.password?.least || 15;
const most = () => config.password?.most || 128;
const WORDS = {
  email: () => "That email address doesn’t look right.",
  turnstile: () => "The human check didn’t pass. Wait a moment and try again.",
  password: () => "Wrong email or password.",
  attempts: () => "Too many wrong passwords: password sign-in is paused for an hour. You can sign in with an emailed code instead.",
  network: () => "Too many requests from this network. Try again later.",
  address: () => "Too many emails to this address. Try again later.",
  service: () => "Today’s verification emails have run out. Try again tomorrow.",
  cooldown: () => "A code was sent a moment ago. Wait a little before asking for another.",
  sends: () => "This verification has sent enough emails. Start again.",
  code: () => "That code isn’t right.",
  expired: () => "That code has expired. Ask for a new one.",
  flow: () => "This verification has ended. Start again.",
  grant: () => "This step has ended. Start again.",
  closed: () => "Registration isn’t open. If you have an account, sign in.",
  taken: () => "This address already has an account. Sign in instead.",
  recovery: () => "That recovery code isn’t right.",
  password_short: () => `A password needs at least ${least()} characters. A sentence you remember works well.`,
  password_long: () => `A password can have at most ${most()} characters.`,
  password_repeated: () => "A password can’t be one character repeated.",
  password_characters: () => "A password can’t contain control characters.",
  password_address: () => "A password can’t be your email address.",
  password_breached: () => "This password appears in public breach lists. Choose another.",
  current: () => "The current password isn’t right.",
  fresh: () => "This sign-in is too old to set a password here. Sign in again with an emailed code and set it within ten minutes.",
  stepup: () => "This account has a passkey: change its password at console.impf.ai after confirming with the passkey.",
  no_passkey: () => "Sign in again first.",
  passkey_unknown: () => "This passkey doesn’t belong to any account.",
  passkey_user: () => "This passkey doesn’t belong to any account.",
  challenge: () => "This passkey check has expired. Try again.",
  cancelled: () => "Cancelled.",
  session: () => "Your session has ended. Sign in again.",
  origin: () => "The account service doesn’t accept sign-ins from this address yet.",
  unavailable: () => "The account service is unavailable right now. Try again shortly.",
  accounts_off: () => "This site has no accounts.",
  too_large: () => "That request was too large.",
};

/** A refusal, said: its meaning, and how many tries are left or how long to wait. */
export function said(r) {
  const code = String(r.error || (r.status === 0 ? "unavailable" : `HTTP ${r.status}`));
  const base = WORDS[code] ? WORDS[code]() : `Something went wrong (${code}).`;
  if (r.left !== null && r.left !== undefined && (code === "password" || code === "code")) {
    return `${base} ${r.left} ${r.left === 1 ? "try" : "tries"} left.`;
  }
  if (r.retry) {
    const min = Math.max(1, Math.ceil(Number(r.retry) / 60));
    return `${base} Try again in ${min} minute${min === 1 ? "" : "s"}.`;
  }
  return base;
}

// ------------------------------------------------------------------ the screens
const root = document.getElementById("signin");
const card = root.querySelector(".signin-card");
const status = h("p", { class: "signin-status", role: "status", "aria-live": "polite" });
let remembered = "";

function show(text, kind = "") {
  status.textContent = text;
  status.className = `signin-status${kind ? ` ${kind}` : ""}`;
}

function brand() {
  return h("div", { class: "signin-brand" },
    s("svg", { class: "brand-mark", viewBox: "0 0 32 32", width: 34, height: 34, "aria-hidden": "true" },
      s("rect", { x: 1, y: 1, width: 30, height: 30, rx: 8, class: "bm-bg" }),
      s("path", { class: "bm-line", d: "M12 6.5c-.6 3.2-.4 5.7.7 8.1l1.6 3.6c.4.9-.1 1.9-1 2.1l-2.2.6M12.8 23.5c1.4.4 2.9.3 4.2-.4M21.5 9.5l-3 3m-1.5 1.5-1.2 1.2" }),
      s("circle", { class: "bm-dot", cx: 22.5, cy: 8.5, r: 2 })),
    h("div", {}, h("b", "PlastiCraft"), h("small", "Plastic & reconstructive surgery agent")));
}

/** One step's screen: its title, what it asks, its links. */
function screen(title, ...parts) {
  card.replaceChildren(brand(), h("h1", { id: "signin-title", class: "signin-title" }, title), ...parts.flat().filter(Boolean), status,
    h("p", { class: "signin-foot" },
      "One impf.ai account signs you in here, at console.impf.ai and at chat.impf.ai. ",
      "PlastiCraft is a research prototype on synthetic data, not a medical device."));
  show("");
  card.querySelector("input")?.focus();
}

function field(label, attrs) {
  const input = h("input", { required: true, ...attrs });
  return { input, row: h("label", { class: "signin-field" }, h("span", label), input) };
}

/** A form whose button is busy while its step runs. */
function form(label, go, ...rows) {
  const button = h("button", { type: "submit", class: "primary signin-submit" }, label);
  const f = h("form", { class: "signin-form", novalidate: true }, ...rows, button);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    show("One moment…");
    try { await go(f); } finally { button.disabled = false; }
  });
  return f;
}

const link = (label, fn) => h("button", { type: "button", class: "signin-link", onclick: fn }, label);
const lead = (text) => h("p", { class: "signin-lead" }, text);
const tabs = (on) => config.registration === "open"
  ? h("div", { class: "signin-tabs", role: "tablist" },
    h("button", { type: "button", role: "tab", "aria-selected": String(on === "signin"), onclick: () => signIn() }, "Sign in"),
    h("button", { type: "button", role: "tab", "aria-selected": String(on === "register"), onclick: () => register() }, "Create account"))
  : null;

async function finish() {
  const p = await probe();
  if (p.state !== "in") return show("Signing in didn’t complete. Try again.", "error");
  show("Signed in. Opening PlastiCraft…", "note");
  location.replace(nextPath());
}

function signIn() {
  const email = field("Email", { type: "email", autocomplete: "username", value: remembered, maxlength: 254 });
  const password = field("Password", { type: "password", autocomplete: "current-password", maxlength: 512 });
  const ts = guard("password");
  screen("Sign in to PlastiCraft", tabs("signin"),
    form("Sign in", async () => {
      remembered = email.input.value.trim();
      const r = await api.password(remembered, password.input.value, ts.token());
      ts.reset();
      if (r.ok && r.next === "second") return recovery(String(r.grant), false);
      if (r.ok) return finish();
      show(said(r), "error");
    }, email.row, password.row, ts.box),
    h("div", { class: "signin-links" },
      link("Email me a code instead", () => { remembered = email.input.value.trim(); byCode(false); }),
      link("Forgot password?", () => { remembered = email.input.value.trim(); byCode(true); }),
      passkeysWork() ? link("Use a passkey", async () => {
        show("Follow your browser’s prompt to use a passkey…");
        const r = await passkeySignIn();
        if (r.ok) return finish();
        show(said(r), "error");
      }) : null));
}

function byCode(reset) {
  const email = field("Email", { type: "email", autocomplete: "username", value: remembered, maxlength: 254 });
  const ts = guard("signin");
  screen(reset ? "Reset your password" : "Sign in with a code",
    lead(reset ? "We’ll email you a code. Once it’s confirmed you can set a new password." : "We’ll email you a code."),
    form("Send code", async () => {
      remembered = email.input.value.trim();
      const r = await api.start("signin", remembered, ts.token());
      ts.reset();
      if (!r.ok) return show(said(r), "error");
      code("signin", String(r.flow), reset, Number(r.resend) || 0);
    }, email.row, ts.box),
    h("div", { class: "signin-links" }, link("Back to sign in", signIn)));
}

function register() {
  if (config.registration !== "open") {
    return screen("Create an account", tabs("register"), lead("Registration isn’t open. If you have an account, sign in."),
      h("div", { class: "signin-links" }, link("Back to sign in", signIn)));
  }
  const email = field("Email", { type: "email", autocomplete: "email", value: remembered, maxlength: 254 });
  const ts = guard("register");
  screen("Create an impf.ai account", tabs("register"), lead("First confirm your email address, then choose a password."),
    form("Send code", async () => {
      remembered = email.input.value.trim();
      const r = await api.start("register", remembered, ts.token());
      ts.reset();
      if (!r.ok) return show(said(r), "error");
      code("register", String(r.flow), false, Number(r.resend) || 0);
    }, email.row, ts.box));
}

function code(purpose, flow, reset, resendAt) {
  const input = field("Code", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 12, pattern: "[0-9 -]*" });
  const again = link("Send again", async () => {
    const r = await api.resend(flow);
    if (!r.ok) return show(said(r), "error");
    show("Sent again. Use the newest email.", "note");
    resendAt = Number(r.resend) || Date.now() + 60_000;
    wait();
  });
  const wait = () => {
    const left = Math.ceil((resendAt - Date.now()) / 1000);
    again.disabled = left > 0;
    again.textContent = left > 0 ? `Send again (${left} s)` : "Send again";
    if (left > 0 && again.isConnected) setTimeout(wait, 1000);
  };
  screen("Enter the code",
    lead(purpose === "register"
      ? `We sent a code to ${remembered}; it works for 10 minutes. If the address already has an account, the email says so instead.`
      : `If ${remembered} has an account, a code is on its way; it works for 10 minutes.`),
    form("Confirm", async () => {
      const r = await api.verify(flow, input.input.value);
      if (!r.ok) return show(said(r), "error");
      if (r.next === "enroll") return choosePassword(String(r.grant));
      if (r.next === "second") return recovery(String(r.grant), reset);
      if (reset) return newPassword();
      return finish();
    }, input.row),
    h("div", { class: "signin-links" }, again, link("Back", signIn)));
  wait();
}

/** The same password twice, with what a password may be. */
function twice() {
  const first = field("Password", { type: "password", autocomplete: "new-password", minlength: least(), maxlength: most() });
  const second = field("Repeat it", { type: "password", autocomplete: "new-password", minlength: least(), maxlength: most() });
  const count = h("span", { class: "signin-count" });
  const update = () => { count.textContent = `${[...normal(first.input.value)].length} / at least ${least()} characters`; };
  first.input.addEventListener("input", update);
  update();
  const check = () => {
    if (normal(first.input.value) !== normal(second.input.value)) return "The two passwords differ.";
    if ([...normal(first.input.value)].length < least()) return WORDS.password_short();
    return "";
  };
  return {
    first, check,
    rows: [first.row, h("p", { class: "signin-hint" }, `At least ${least()} characters; a sentence you remember is good. Don’t reuse a password from elsewhere. `, count), second.row],
  };
}

function choosePassword(grant) {
  const pw = twice();
  screen("Choose a password", lead(`${remembered} is confirmed. Your account is made when you set its password.`),
    form("Create account", async () => {
      const wrong = pw.check();
      if (wrong) return show(wrong, "error");
      const r = await api.complete(grant, remembered, pw.first.input.value);
      if (!r.ok) return show(said(r), "error");
      if (Array.isArray(r.recovery) && r.recovery.length) return recoveryCodes(r.recovery);
      return finish();
    }, ...pw.rows));
}

function recoveryCodes(codes) {
  const list = h("div", { class: "signin-codes", "aria-label": "Recovery codes" }, codes.map((c) => h("span", String(c))));
  screen("Save your recovery codes",
    lead("Each code works once, when a passkey isn’t at hand. They are shown only now: keep them somewhere safe."),
    list,
    h("div", { class: "signin-form" },
      h("button", { type: "button", class: "primary signin-submit", onclick: () => finish() }, "I’ve saved them"),
      h("button", { type: "button", class: "ghost", onclick: () => navigator.clipboard?.writeText(codes.join("\n")).then(() => show("Copied.", "note"), () => show("Couldn’t copy; select them instead.", "error")) }, "Copy codes")));
}

function newPassword() {
  const pw = twice();
  screen("Set a new password", lead("You’re signed in. Setting a new password signs you out in every other browser."),
    form("Save new password", async () => {
      const wrong = pw.check();
      if (wrong) return show(wrong, "error");
      const r = await api.setPassword(pw.first.input.value);
      if (r.ok) return finish();
      show(said(r), "error");
    }, ...pw.rows),
    h("div", { class: "signin-links" }, link("Skip for now", () => finish())));
}

function recovery(grant, reset) {
  const input = field("Recovery code", { type: "text", autocomplete: "off", maxlength: 40, spellcheck: "false", autocapitalize: "off" });
  screen("Enter a recovery code",
    lead("A passkey guards this account: signing in with a password or a code also takes one of its recovery codes (each works once). Or go back and use the passkey."),
    form("Sign in", async () => {
      const r = await api.second(grant, input.input.value);
      if (!r.ok) return show(said(r), "error");
      if (reset) return newPassword();
      return finish();
    }, input.row),
    h("div", { class: "signin-links" }, link("Back to sign in", signIn)));
}

function noAccounts() {
  screen("No sign-in here",
    lead("This copy of PlastiCraft has no account service: the workspace runs with its synthetic demo identities."),
    h("div", { class: "signin-form" }, h("a", { class: "btn-link primary signin-submit", href: nextPath() }, "Open the workspace")));
}

async function main() {
  const [who, conf] = await Promise.all([probe(), call("GET", "/auth/config")]);
  if (who.state === "in") return location.replace(nextPath());
  if (who.state === "none") return noAccounts();
  if (conf.ok) config = { ...config, ...conf, password: { ...config.password, ...(conf.password || {}) } };
  signIn();
  if (who.trouble) show(WORDS.unavailable(), "error");
  else if (new URLSearchParams(location.search).get("ended")) show(WORDS.session(), "note");
}

if (root) main();
