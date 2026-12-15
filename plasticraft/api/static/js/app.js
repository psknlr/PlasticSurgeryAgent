// PlastiCraft clinical workspace — application shell.
import {
  h, s, api, ApiError, icon, mount, clear, card, statTile, empty, segmented, table, kv, stateChip, labelChip, routeChip,
  STATES, LABELS, ROUTE_HUE, ROUTE_SHORT, fmtTime, fmtDate, fmtNum, humanize, shortDigest, uid, toast, errorText, textWidth,
  debounce, copyText, authImg,
} from "./core.js";
import { meter, tip, hideTip } from "./charts.js";
import { RENDERERS, evidenceCard, clearArtifacts } from "./routes.js";

const PATIENT_ROLES = new Set(["patient", "proxy"]);
const CLINICIAN_ROLES = new Set(["surgeon", "followup_staff"]);
const TERMINAL = new Set(["RELEASED", "REJECTED", "CANCELLED"]);
const ROLE_NAMES = {
  surgeon: "Surgeon", followup_staff: "Follow-up staff", patient: "Patient", proxy: "Proxy", researcher: "Researcher",
  quality_ops: "Quality & operations", trainee: "Trainee",
};

const S = {
  me: null, users: [], meta: null, clock: null, cases: [], escalations: [], route: [], run: null, results: null,
  review: null, tab: null, chat: { open: false, conv: null, busy: false }, stopStream: null, live: "off", filter: "",
};
const $ = (id) => document.getElementById(id);
const isPatient = () => S.me && PATIENT_ROLES.has(S.me.role);
const isClinician = () => S.me && CLINICIAN_ROLES.has(S.me.role);
const isSurgeon = () => S.me && S.me.role === "surgeon";

// ---------------------------------------------------------------------------------------------
// theme
// ---------------------------------------------------------------------------------------------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("pc.theme", t);
}
applyTheme(localStorage.getItem("pc.theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));

// ---------------------------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------------------------
async function boot() {
  try {
    const [dir, meta] = await Promise.all([api.get("/v1/directory").catch(() => ({ users: [] })), api.get("/v1/meta")]);
    S.users = dir.users || [];
    S.meta = meta;
    await signIn(api.token);
  } catch (e) {
    mount($("content"), empty(`Could not reach the PlastiCraft API: ${errorText(e)}`, "alert"));
  }
  window.addEventListener("hashchange", route);
  setInterval(refreshClock, 15000);
}

async function signIn(token) {
  api.setToken(token);
  clearArtifacts();
  try {
    S.me = await api.get("/v1/whoami");
  } catch (e) {
    if (token !== "syn-surgeon-lin") return signIn("syn-surgeon-lin");
    throw e;
  }
  S.chat = { open: false, conv: null, busy: false };
  if (S.stopStream) S.stopStream();
  S.stopStream = null;
  renderTopbar();
  await Promise.all([refreshClock(), loadCases(), loadEscalations()]);
  if (!isPatient() && S.me.role !== "researcher" || ["researcher", "quality_ops"].includes(S.me.role)) startStream();
  renderChat();
  const want = location.hash;
  if (isPatient() && !want.startsWith("#/portal")) location.hash = "#/portal";
  else if (!isPatient() && (!want || want === "#/" || want.startsWith("#/portal"))) location.hash = defaultHash();
  else route();
}

function defaultHash() {
  const runs = S.cases.flatMap((c) => c.runs || []);
  const pick = runs.find((r) => r.state === "NEED_INPUT") || runs.find((r) => r.state === "PENDING_APPROVAL") || runs[0];
  return pick ? `#/run/${pick.run_id}` : "#/pathways";
}

async function refreshClock() {
  try { S.clock = await api.get("/v1/clock"); renderClock(); } catch { /* offline */ }
}

async function loadCases() {
  try { S.cases = (await api.get("/v1/cases")).cases || []; } catch { S.cases = []; }
  renderSidebar();
}

async function loadEscalations() {
  try { S.escalations = (await api.get("/v1/escalations")).escalations || []; } catch { S.escalations = []; }
  renderBanner();
}

// Live updates for staff: any event on a visible run refreshes the sidebar and the open run.
function startStream() {
  const onEvent = debounce(async (types) => {
    await Promise.all([loadCases(), loadEscalations()]);
    if (S.run && types.has(S.run.run_id)) await openRun(S.run.run_id, { keepTab: true, quiet: true });
  }, 350);
  const seen = new Set();
  S.stopStream = api.stream("/v1/stream", (type, ev) => {
    seen.add(ev.run_id);
    flashLoop(ev);
    onEvent(seen);
  }, (state) => { S.live = state; renderLive(); });
}

function flashLoop(ev) {
  const el = document.querySelector(".loop-svg");
  if (!el || !S.run || ev.run_id !== S.run.run_id) return;
  el.classList.add("pulse");
  setTimeout(() => el.classList.remove("pulse"), 900);
}

// ---------------------------------------------------------------------------------------------
// top bar, banner
// ---------------------------------------------------------------------------------------------
function brandMark() {
  return s("svg", { class: "brand-mark", viewBox: "0 0 32 32", width: 28, height: 28, "aria-hidden": "true" },
    s("rect", { x: 1, y: 1, width: 30, height: 30, rx: 8, class: "bm-bg" }),
    s("path", { class: "bm-line", d: "M12 6.5c-.6 3.2-.4 5.7.7 8.1l1.6 3.6c.4.9-.1 1.9-1 2.1l-2.2.6M12.8 23.5c1.4.4 2.9.3 4.2-.4M21.5 9.5l-3 3m-1.5 1.5-1.2 1.2" }),
    s("circle", { class: "bm-dot", cx: 22.5, cy: 8.5, r: 2 }));
}

function renderTopbar() {
  const me = S.me;
  const nav = isPatient()
    ? [["#/portal", "My care", "user"]]
    : [["#/", "Workspace", "layers"], ["#/escalations", "Escalations", "alert"], ["#/pathways", "Pathways", "route"],
      ["#/studio", "3D studio", "cube"], ["#/tools", "Tools", "grid"], ["#/scenarios", "Scenarios", "flask"], ["#/api", "API", "bolt"]];
  const groups = {};
  for (const u of S.users) (groups[u.tenant_id] = groups[u.tenant_id] || []).push(u);
  // Demo identities to switch between (demo mode); without them, the one identity the server gave this account.
  const sel = S.users.length
    ? h("select", { class: "user-pick", "aria-label": me.account ? "Acting as (synthetic demo identity)" : "Signed-in user (synthetic demo identities)",
      onchange: (e) => signIn(e.target.value).catch((err) => toast(errorText(err), "critical")) },
    Object.entries(groups).map(([t, us]) => h("optgroup", { label: t },
      us.map((u) => h("option", { value: u.dev_token, selected: u.user_id === me.user_id ? "" : null }, `${u.display_name} — ${ROLE_NAMES[u.role] || u.role}`)))))
    : h("span", { class: "user-static" }, `${me.display_name} — ${ROLE_NAMES[me.role] || me.role}`);
  const env = me.environment || "";
  mount($("topbar"),
    h("a", { class: "brand", href: isPatient() ? "#/portal" : "#/" }, brandMark(), h("span", { class: "brand-name" }, "PlastiCraft"),
      h("span", { class: "brand-sub" }, "Plastic & reconstructive surgery agent")),
    h("nav", { class: "topnav" }, nav.map(([href, label, ic]) => h("a", { href, "data-nav": href, title: label }, icon(ic, 14), h("span", label)))),
    h("div", { class: "spacer" }),
    h("span", { class: `env-badge env-${env}`, title: "Deployment environment for this tenant" }, icon(env === "clinical" ? "shield" : "flask", 13), humanize(env || "unknown")),
    h("div", { id: "clock", class: "clock" }),
    h("span", { id: "live", class: "live" }),
    h("label", { class: "user-wrap" }, icon("user", 14), sel),
    me.account ? accountChip() : null,
    h("button", { type: "button", class: "icon-btn", title: "Toggle dark mode", "aria-label": "Toggle dark mode",
      onclick: () => { applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"); route(); } },
    icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon", 16)));
  renderClock();
  renderLive();
  markNav();
}

// The impf.ai account this browser is signed in with (TaoChronos accounts, through the gateway's /auth/… pass-through):
// its address, and signing out — which ends the session for this site only.
function accountChip() {
  const addr = h("span", { class: "acct-addr" }, "impf.ai account");
  fetch("/auth/me", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : null))
    .then((acct) => { if (acct && acct.address) { addr.textContent = acct.address; addr.title = `Signed in as ${acct.address}`; } })
    .catch(() => {});
  return h("div", { class: "acct" }, icon("shield", 13), addr,
    h("button", { type: "button", class: "tiny", onclick: signOut }, "Sign out"));
}

async function signOut() {
  try {
    await fetch("/auth/signout", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
  } catch { /* the sign-in page asks again whether a session is left */ }
  if (S.stopStream) S.stopStream();
  location.assign("/signin");
}

function markNav() {
  const h0 = location.hash || "#/";
  for (const a of document.querySelectorAll("[data-nav]")) {
    const href = a.dataset.nav;
    const on = href === "#/" ? h0.startsWith("#/run") || h0.startsWith("#/case") || h0 === "#/" : h0.startsWith(href);
    a.classList.toggle("on", on);
  }
}

function renderClock() {
  const el = $("clock");
  if (!el || !S.clock) return;
  const canMove = S.me && ["surgeon", "quality_ops"].includes(S.me.role) && S.clock.simulated;
  mount(el, icon("clock", 13), h("span", { title: `${S.clock.simulated ? "Simulated clinic time" : "Clinic time"} (UTC+08:00)` }, fmtTime(S.clock.now, { date: true })),
    S.clock.simulated ? h("em", { title: "The demo clock only moves when you advance it" }, "simulated") : null,
    canMove ? h("button", { type: "button", class: "ghost tiny", title: "Advance the simulated clock by 15 minutes (escalation timers run)", onclick: () => advanceClock(15) }, "+15 min") : null);
}

async function advanceClock(min) {
  try {
    const r = await api.post("/v1/clock", { advance_minutes: min });
    S.clock = { ...S.clock, now: r.now };
    renderClock();
    if ((r.escalations_moved_to_backup || []).length) toast(`Acknowledgement deadline passed: ${r.escalations_moved_to_backup.join(", ")} sent to the backup clinician.`, "critical", 7000);
    await loadEscalations();
    if (S.run) await openRun(S.run.run_id, { keepTab: true, quiet: true });
  } catch (e) { toast(errorText(e), "critical"); }
}

function renderLive() {
  const el = $("live");
  if (!el) return;
  el.className = `live ${S.live}`;
  el.title = S.live === "live" ? "Receiving live run events" : S.live === "reconnecting" ? "Reconnecting to the event stream" : "Live updates off for this role";
  mount(el, h("i"), S.live === "live" ? "live" : S.live === "reconnecting" ? "…" : "");
}

function renderBanner() {
  const el = $("esc-banner");
  const open = S.escalations.filter((e) => e.state !== "resolved");
  if (!open.length || isPatient()) { el.hidden = true; clear(el); return; }
  el.hidden = false;
  mount(el, open.slice(0, 3).map((e) => {
    const ess = e.essentials || {};
    return h("div", { class: "esc-item" }, icon("alert", 16),
      h("strong", `${humanize(e.severity)} · ${e.case_ref}`),
      h("span", (ess.reasons || []).join(", ") || (ess.categories || []).map(humanize).join(", ") || e.source),
      h("span", { class: "esc-state" }, e.state === "acknowledged" ? `acknowledged by ${e.acknowledged_by || "—"} at ${fmtTime(e.acknowledged_at)}` : ["delivery_failed", "manual_required"].includes(e.state) ? "Delivery or acknowledgement failed · contact on-call service directly" : e.state === "backup_notified" ? `backup notified · ${e.backup}` : `open · acknowledge by ${fmtTime(e.ack_deadline)}`),
      h("div", { class: "spacer" }),
      (e.run_ids || []).length ? h("a", { class: "btn-link", href: `#/run/${e.run_ids[e.run_ids.length - 1]}` }, "Open run") : null,
      h("a", { class: "btn-link", href: "#/escalations" }, "Details"));
  }), open.length > 3 ? h("div", { class: "esc-more" }, `+${open.length - 3} more`) : null);
}

// ---------------------------------------------------------------------------------------------
// sidebar
// ---------------------------------------------------------------------------------------------
function renderSidebar() {
  const el = $("sidebar");
  $("main").classList.toggle("no-side", isPatient());
  if (isPatient()) { el.hidden = true; return; }
  el.hidden = false;
  const q = S.filter.toLowerCase();
  const cases = S.cases.filter((c) => !q || `${c.case_ref} ${c.title} ${c.summary}`.toLowerCase().includes(q));
  const runs = S.cases.flatMap((c) => c.runs || []);
  const count = (st) => runs.filter((r) => st.includes(r.state)).length;
  const search = h("input", { type: "search", placeholder: "Filter cases", value: S.filter, "aria-label": "Filter cases",
    oninput: debounce((e) => { S.filter = e.target.value; renderSidebar(); const n = $("sidebar").querySelector("input"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 200) });
  mount(el,
    h("div", { class: "side-top" }, search,
      isClinician() || S.me.role === "researcher" || S.me.role === "trainee" ? h("button", { type: "button", class: "primary small", onclick: newRunDialog }, icon("plus", 13), "New run") : null),
    h("div", { class: "triage" },
      triageTile("Escalated", count(["ESCALATE"]), "critical", "alert"),
      triageTile("Needs input", count(["NEED_INPUT", "RETAKE", "REVIEW_REQUIRED", "BLOCKED_AUTH", "BUDGET_STOP"]), "warning", "question"),
      triageTile("To sign", count(["PENDING_APPROVAL"]), "info", "signature")),
    h("ul", { class: "case-list" }, cases.map((c) => h("li", { class: "case" },
      h("a", { class: "case-head", href: `#/case/${c.case_ref}` },
        h("span", { class: "case-ref" }, c.case_ref),
        c.pathway && c.pathway.route ? h("i", { class: `route-dot hue-${ROUTE_HUE[c.pathway.route]}`, title: c.pathway.name }) : null,
        h("span", { class: "case-title" }, c.title)),
      h("ul", { class: "run-list" }, (c.runs || []).map((r) => h("li", {},
        h("a", { class: `run-link ${S.run && S.run.run_id === r.run_id ? "on" : ""}`, href: `#/run/${r.run_id}` },
          stateChip(r.state, { small: true }),
          h("span", { class: "run-id" }, r.run_id.replace(/^RUN-/, "")),
          h("span", { class: "run-routes" }, (r.routes || []).join(" ")),
          r.open_questions ? h("span", { class: "badge q", title: "open questions" }, r.open_questions) : null))))))),
    h("p", { class: "side-foot" }, "All people, cases and images are synthetic."));
}

function triageTile(label, n, tone, ic) {
  return h("div", { class: `triage-tile tone-${n ? tone : "neutral"}` }, icon(ic, 13), h("b", n), h("span", label));
}

// ---------------------------------------------------------------------------------------------
// router
// ---------------------------------------------------------------------------------------------
async function route() {
  markNav();
  const parts = (location.hash || "#/").slice(2).split("/");
  const [page, a, b] = parts;
  hideTip();
  if (!S.me) return;
  if (isPatient()) { S.run = null; renderSidebar(); return renderPortal(); }
  if (page === "run" && a) return openRun(a, { tab: b });
  S.run = null;
  renderSidebar();
  if (page === "case" && a) return renderCase(a);
  if (page === "pathways") return renderPathways();
  if (page === "tools") return renderTools();
  if (page === "scenarios") return renderScenarios();
  if (page === "api") return renderApi();
  if (page === "escalations") return renderEscalations();
  if (page === "studio") return renderStudio(a, b);
  if (page === "twin" && a) return renderTwin(a);
  if (page === "capture" && a) return renderCapture(a);
  location.hash = defaultHash();
}

// ---------------------------------------------------------------------------------------------
// run workspace
// ---------------------------------------------------------------------------------------------
async function openRun(runId, { tab, keepTab = false, quiet = false } = {}) {
  const content = $("content");
  if (!quiet) mount(content, h("div", { class: "loading big" }, "Loading run…"));
  try {
    const run = await api.get(`/v1/runs/${runId}`);
    const results = await api.get(`/v1/runs/${runId}/results`).catch(() => ({ outputs: {}, stages: {} }));
    let review = null;
    if (run.draft || ["PENDING_APPROVAL", "RELEASED", "REJECTED"].includes(run.state)) {
      review = await api.get(`/v1/runs/${runId}/review`).catch(() => null);
    }
    const sameRun = S.run && S.run.run_id === runId;
    S.run = run; S.results = results; S.review = review;
    const tabs = runTabs(run);
    if (tab && tabs.some((t) => t.id === tab)) S.tab = tab;
    else if (!(keepTab && sameRun && tabs.some((t) => t.id === S.tab))) S.tab = tabs[0].id;
    renderSidebar();
    renderRun();
    if (S.chat.open && S.chat.conv && S.chat.conv.case_ref !== run.case_ref) { S.chat.conv = null; renderChat(); }
  } catch (e) {
    mount(content, empty(e instanceof ApiError && e.status === 404 ? "Run not found or not accessible to this user." : errorText(e), "lock"));
  }
}

function runTabs(run) {
  const routes = run.routes || [];
  const tabs = routes.map((r) => ({ id: r, label: `${r} · ${ROUTE_SHORT[r] || r}`, hue: ROUTE_HUE[r] }));
  tabs.push({ id: "report", label: run.state === "RELEASED" ? "Signed report" : "Report & sign-off", icon: "signature" });
  tabs.push({ id: "trace", label: "Agent trace", icon: "route" });
  tabs.push({ id: "inputs", label: "Inputs & policy", icon: "shield" });
  return tabs;
}

function ctxFor() {
  return {
    run: S.run, results: S.results, meta: S.meta, me: S.me, isClinician: isClinician(),
    escalations: runEscalations(S.run),
    postEvents: (events) => postEvents(S.run, events),
  };
}

function runEscalations(run) {
  if (!run) return [];
  return S.escalations.filter((e) => (run.escalations || []).includes(e.escalation_id) || (e.run_ids || []).includes(run.run_id));
}

async function postEvents(run, events) {
  const body = { events: events.map((e) => ({ event_id: uid("EV"), ...e })), expected_revision: run.revision };
  const r = await api.post(`/v1/runs/${run.run_id}/events`, body);
  await Promise.all([openRun(run.run_id, { keepTab: true, quiet: true }), loadCases(), loadEscalations()]);
  return r;
}

function renderRun() {
  const run = S.run;
  const caseRow = S.cases.find((c) => c.case_ref === run.case_ref) || {};
  const head = h("div", { class: "run-head" },
    h("div", { class: "crumbs" }, h("a", { href: `#/case/${run.case_ref}` }, run.case_ref), " · ", caseRow.title || ""),
    h("div", { class: "run-title" },
      h("h1", run.run_id), stateChip(run.state),
      h("div", { class: "spacer" }),
      h("button", { type: "button", class: "ghost small", onclick: () => openChat({ run_id: run.run_id }) }, icon("chat", 14), "Discuss in chat"),
      h("button", { type: "button", class: "ghost small", title: "Reload", onclick: () => openRun(run.run_id, { keepTab: true }) }, icon("refresh", 14))),
    h("div", { class: "run-meta" },
      h("span", `revision ${run.revision}`), h("span", `as of ${fmtTime(run.as_of, { date: true })}`),
      h("span", humanize(run.purpose)), h("span", `by ${run.created_by}`),
      h("span", { class: "chips" }, (run.routes || []).map((r) => routeChip(r, S.meta, { status: (run.pathway_status || {})[r] }))),
      Object.keys(run.denied_routes || {}).length ? h("span", { class: "denied" }, `denied: ${Object.entries(run.denied_routes).map(([r, why]) => `${r} (${why})`).join("; ")}`) : null),
    run.question ? h("p", { class: "run-question" }, icon("question", 14), h("span", run.question)) : null);

  const tabs = runTabs(run);
  const tabBar = h("div", { class: "tabs", role: "tablist" }, tabs.map((t) => h("button", {
    type: "button", role: "tab", class: S.tab === t.id ? "on" : "", "aria-selected": String(S.tab === t.id),
    onclick: () => { S.tab = t.id; history.replaceState(null, "", `#/run/${run.run_id}/${t.id}`); renderRun(); },
  }, t.hue ? h("i", { class: `route-dot hue-${t.hue}` }) : icon(t.icon, 13), t.label,
  t.id === "report" && run.state === "PENDING_APPROVAL" ? h("span", { class: "badge q" }, "!") : null)));

  let body;
  try {
    if (RENDERERS[S.tab]) body = RENDERERS[S.tab](ctxFor());
    else if (S.tab === "report") body = renderReport();
    else if (S.tab === "trace") body = renderTrace();
    else body = renderInputs();
  } catch (e) {
    console.error(e);
    body = empty(`Could not draw this view: ${e.message}`, "alert");
  }
  mount($("content"), head, stateBanner(run), loopCard(run),
    questionsPanel(run), tabBar, h("div", { class: "tab-body" }, body));
}

function stateBanner(run) {
  const st = STATES[run.state] || {};
  const info = run.state_info || {};
  const resume = /^[\s\-–—]*$/.test(info.resume || "") ? "" : info.resume;
  const actions = [];
  if (run.state === "BLOCKED_AUTH" && isClinician()) actions.push(h("button", { type: "button", class: "small", onclick: () => postEvents(run, [{ type: "reconfirm", payload: {} }]).catch((e) => toast(errorText(e), "critical")) }, icon("lock", 13), "Re-verify access and resume"));
  if (run.state === "BUDGET_STOP" && isClinician()) actions.push(h("button", { type: "button", class: "small", onclick: () => postEvents(run, [{ type: "rescope", payload: { extra_rounds: 2, extra_calls: 6 } }]).catch((e) => toast(errorText(e), "critical")) }, icon("gauge", 13), "Extend budget (+2 rounds, +6 calls)"));
  if (!TERMINAL.has(run.state) && run.state !== "ESCALATE" && isClinician()) actions.push(h("button", { type: "button", class: "ghost small", onclick: async () => { if (confirm("Cancel this run?")) await postEvents(run, [{ type: "cancel", payload: {} }]).catch((e) => toast(errorText(e), "critical")); } }, icon("stop", 13), "Cancel run"));
  const esc = run.state === "ESCALATE" ? escalationBox(run) : null;
  return h("div", { class: `state-banner tone-${st.tone || "neutral"}` },
    h("div", { class: "sb-main" }, icon(st.icon || "info", 18),
      h("div", { class: "sb-body" }, h("strong", st.text || run.state), run.state_reason ? h("span", { class: "sb-reason" }, ` — ${run.state_reason}`) : null,
        info.trigger || resume ? h("p", { class: "sb-info" }, [info.trigger, resume ? `Resumes: ${resume}` : ""].filter(Boolean).join(" ")) : null),
      actions.length ? h("div", { class: "sb-actions" }, actions) : null),
    esc);
}

function escalationBox(run) {
  const escs = runEscalations(run);
  const g = run.guidance || {};
  return h("div", { class: "esc-box" },
    (g.lines || []).length ? h("div", { class: "guidance" }, h("h4", "Guidance shown to the patient"), h("ul", g.lines.map((l) => h("li", l))),
      (g.contacts || []).length ? h("p", { class: "contacts" }, g.contacts.map((c) => h("span", icon("phone", 12), `${c.label}: ${c.value}`))) : null) : null,
    escs.map((e) => escalationRow(e)));
}

function escalationRow(e, { titled = true } = {}) {
  const canAct = isClinician();
  return h("div", { class: "esc-row" },
    h("div", {}, titled ? [h("strong", e.escalation_id), ` · ${humanize(e.severity)} · ${humanize(e.state)}`] : null,
      h("p", { class: "small" }, `Created ${fmtTime(e.created_at, { date: true })} · acknowledge by ${fmtTime(e.ack_deadline)} · primary ${e.primary} · backup ${e.backup}${e.repeats ? ` · ${e.repeats} repeat report(s)` : ""}`),
      e.acknowledged_at ? h("p", { class: "small" }, `Acknowledged by ${e.acknowledged_by} at ${fmtTime(e.acknowledged_at)}`) : null),
    h("div", { class: "spacer" }),
    canAct && e.state !== "acknowledged" && e.state !== "resolved" ? h("button", { type: "button", class: "small", onclick: () => escAction(e, "acknowledge") }, icon("hand", 13), "Acknowledge") : null,
    canAct && e.state !== "resolved" ? h("button", { type: "button", class: "ghost small", onclick: () => escAction(e, "resolve") }, icon("check", 13), "Resolve") : null);
}

async function escAction(e, action) {
  const note = action === "resolve" ? prompt("Resolution note (recorded in the audit trail):", "Assessed at the bedside; plan documented.") : "";
  if (action === "resolve" && note === null) return;
  try {
    await api.post(`/v1/escalations/${e.escalation_id}/${action}`, { note });
    toast(`${e.escalation_id} ${action === "acknowledge" ? "acknowledged" : "resolved"}.`, "good");
    await loadEscalations();
    if (S.run) await openRun(S.run.run_id, { keepTab: true, quiet: true });
    else route();
  } catch (err) { toast(errorText(err), "critical"); }
}

// ---- agent loop -------------------------------------------------------------------------------
const LOOP = [
  { id: "check_case", label: "Check case", sub: "authorize · triage" },
  { id: "plan", label: "Plan" },
  { id: "delegate", label: "Delegate", sub: "scoped tasks" },
  { id: "branches", label: "Specialists" },
  { id: "check_results", label: "Check results" },
  { id: "verify_merge", label: "Verify & merge", sub: "independent check" },
  { id: "submit_review", label: "Draft" },
  { id: "sign", label: "Clinician signs", human: true },
  { id: "release", label: "Release", sub: "outbox" },
];


function loopCard(run) {
  const host = h("div", { class: "loop-host" });
  const draw = () => mount(host, loopSvg(run, host.clientWidth || 900));
  new ResizeObserver(debounce(draw, 60)).observe(host);
  requestAnimationFrame(draw);
  return card("Agent loop", { icon: "route", sub: `${(run.trace || []).length} steps · round ${(run.budget_summary || {}).used?.rounds ?? 0}`, class: "loop-card" }, host, budgetStrip(run));
}

// Column widths follow the measured labels, so nothing overflows its box; spare width is shared out.
function loopColumns(run, W) {
  const fam = getComputedStyle(document.body).fontFamily || "system-ui";
  const need = LOOP.map((node) => {
    if (node.id === "branches") {
      const titles = (run.routes || []).map((r) => `${r} · ${ROUTE_SHORT[r] || r}`);
      const pills = Math.max(0, ...(run.routes || []).map((r) => Object.keys((run.branches[r] || {}).stages || {}).length)) * 13;
      return Math.max(90, pills + 16, ...titles.map((t) => textWidth(t, `650 11px ${fam}`) + 18));
    }
    return Math.max(56, textWidth(node.label, `650 12px ${fam}`) + 20, node.sub ? textWidth(node.sub, `10px ${fam}`) + 16 : 0);
  });
  const gap = 18;
  const minW = need.reduce((a, b) => a + b, 0) + gap * LOOP.length;
  const width = Math.max(W, minW);
  const spare = (width - minW) / LOOP.length;
  const xs = [];
  let x = 0;
  need.forEach((w) => { const cw = w + gap + spare; xs.push({ cx: x + cw / 2, bw: w + Math.min(spare, 40) }); x += cw; });
  return { width, cols: xs };
}

function loopSvg(run, hostW) {
  const counts = {};
  for (const t of run.trace || []) counts[t.node] = (counts[t.node] || 0) + 1;
  const lastNode = (run.trace || []).length ? run.trace[run.trace.length - 1].node : null;
  const routes = run.routes || [];
  const n = LOOP.length;
  const { width: W, cols } = loopColumns(run, hostW);
  const cx = (i) => cols[i].cx, bw = (i) => cols[i].bw;
  const bh = 44;
  const brH = 38, brGap = 6;
  const brTotal = routes.length * brH + Math.max(0, routes.length - 1) * brGap;
  const top = 38;
  const cy = top + Math.max(bh, brTotal) / 2;
  const H = top + Math.max(bh, brTotal) + 50;
  const svg = s("svg", { class: "loop-svg", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Agent loop progress" });
  svg.appendChild(s("defs", s("marker", { id: "loop-arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: "auto" }, s("path", { d: "M0,0 L8,4 L0,8 z", class: "loop-arrowhead" }))));
  const current = run.state === "PENDING_APPROVAL" ? "sign" : run.state === "RELEASED" ? "release" : lastNode === "release" ? "release" : lastNode;
  const reached = (id) => (id === "branches" ? routes.some((r) => Object.values((run.branches[r] || {}).stages || {}).some((x) => x.status === "done"))
    : id === "sign" ? ["PENDING_APPROVAL", "RELEASED"].includes(run.state) || (run.decisions || []).length > 0
      : id === "release" ? run.state === "RELEASED" : (counts[id] || 0) > 0);
  // edges
  for (let i = 0; i < n - 1; i++) {
    if (i === 2 || i === 3) continue; // fan-out / fan-in drawn per branch
    svg.appendChild(s("line", { class: `loop-edge ${reached(LOOP[i + 1].id) ? "on" : ""}`, x1: cx(i) + bw(i) / 2, y1: cy, x2: cx(i + 1) - bw(i + 1) / 2 - 3, y2: cy, "marker-end": "url(#loop-arrow)" }));
  }
  routes.forEach((r, k) => {
    const y = cy - brTotal / 2 + k * (brH + brGap) + brH / 2;
    const on = reached("branches");
    const a = cx(2) + bw(2) / 2, b = cx(3) - bw(3) / 2, c = cx(3) + bw(3) / 2, d = cx(4) - bw(4) / 2;
    svg.appendChild(s("path", { class: `loop-edge ${on ? "on" : ""}`, d: `M${a},${cy} C${a + 10},${cy} ${b - 10},${y} ${b - 3},${y}`, "marker-end": "url(#loop-arrow)" }));
    svg.appendChild(s("path", { class: `loop-edge ${reached("check_results") ? "on" : ""}`, d: `M${c},${y} C${c + 10},${y} ${d - 10},${cy} ${d - 3},${cy}`, "marker-end": "url(#loop-arrow)" }));
  });
  // loop-back arc verify → plan
  const rounds = (run.budget_summary || {}).used?.rounds ?? 0;
  // Cubic apex = 1/8·(y0 + y3) + 3/4·c; solve c so the apex lands at arcTop, under the label.
  const y0 = cy - bh / 2 - 2, y3 = cy - bh / 2 - 4, arcTop = 19;
  const ctrl = (arcTop - (y0 + y3) / 8) / 0.75;
  svg.appendChild(s("path", { class: `loop-back ${rounds > 1 ? "on" : ""}`, d: `M${cx(5)},${y0} C${cx(5)},${ctrl} ${cx(1)},${ctrl} ${cx(1)},${y3}`, "marker-end": "url(#loop-arrow)" }));
  svg.appendChild(s("text", { class: "loop-label", x: (cx(1) + cx(5)) / 2, y: arcTop - 6, "text-anchor": "middle" }, `next round · ${rounds} of ${(run.budget_summary || {}).limits?.max_rounds ?? "?"} used`));
  // nodes
  LOOP.forEach((node, i) => {
    if (node.id === "branches") {
      routes.forEach((r, k) => {
        const br = run.branches[r] || {};
        const y = cy - brTotal / 2 + k * (brH + brGap);
        const stages = Object.entries(br.stages || {});
        const x0 = cx(3) - bw(3) / 2;
        const g = s("g", { class: `loop-branch hue-${ROUTE_HUE[r]} st-${br.status}` });
        g.appendChild(s("title", `${r} · ${br.agent || ""} · ${humanize(br.status || "")}`));
        g.appendChild(s("rect", { class: "lb-box", x: x0, y, width: bw(3), height: brH, rx: 8 }));
        g.appendChild(s("text", { class: "lb-title", x: x0 + 8, y: y + 14 }, `${r} · ${ROUTE_SHORT[r] || r}`));
        const pw = Math.min(14, (bw(3) - 16 - (stages.length - 1) * 3) / Math.max(1, stages.length));
        stages.forEach(([name, stg], j) => {
          const px = x0 + 8 + j * (pw + 3);
          const pill = s("rect", { class: `lb-stage ${stg.status}`, x: px, y: y + 22, width: pw, height: 8, rx: 2 });
          pill.addEventListener("mousemove", (evt) => tip(evt, [{ k: "status", v: stg.status }, stg.tool ? { k: "tool", v: `${stg.tool} ${stg.version || ""}` } : null, stg.duration_ms !== undefined ? { k: "duration", v: `${fmtNum(stg.duration_ms, 1)} ms` } : null, stg.reason ? { k: "reason", v: stg.reason } : null, (stg.recomputed_for || []).length ? { k: "recomputed for", v: stg.recomputed_for.join(", ") } : null].filter(Boolean), `${r} · ${name}`));
          pill.addEventListener("mouseleave", hideTip);
          g.appendChild(pill);
        });
        svg.appendChild(g);
      });
      return;
    }
    const isCur = current === node.id && !TERMINAL.has(run.state) || (node.id === "release" && run.state === "RELEASED");
    const g = s("g", { class: `loop-node ${reached(node.id) ? "done" : ""} ${isCur ? "cur" : ""} ${node.human ? "human" : ""}` });
    g.appendChild(s("rect", { x: cx(i) - bw(i) / 2, y: cy - bh / 2, width: bw(i), height: bh, rx: node.human ? bh / 2 : 8 }));
    g.appendChild(s("text", { class: "ln-title", x: cx(i), y: cy - (node.sub ? 2 : -4), "text-anchor": "middle" }, node.label));
    if (node.sub) g.appendChild(s("text", { class: "ln-sub", x: cx(i), y: cy + 12, "text-anchor": "middle" }, node.sub));
    const c = node.id === "sign" ? (run.decisions || []).length : counts[node.id] || 0;
    if (c > 1) { g.appendChild(s("circle", { class: "ln-count", cx: cx(i) + bw(i) / 2 - 4, cy: cy - bh / 2 + 4, r: 8 })); g.appendChild(s("text", { class: "ln-count-t", x: cx(i) + bw(i) / 2 - 4, y: cy - bh / 2 + 7.5, "text-anchor": "middle" }, c)); }
    svg.appendChild(g);
  });
  // exits
  const exits = [
    { id: "pause_input", label: run.state === "RETAKE" ? "Paused · retake" : "Paused · input", on: ["NEED_INPUT", "RETAKE", "REVIEW_REQUIRED"].includes(run.state), n: counts.pause_input || 0, tone: "warning" },
    { id: "escalate", label: "Escalated", on: run.state === "ESCALATE", n: counts.escalate || 0, tone: "critical" },
    { id: "budget", label: "Budget stop", on: run.state === "BUDGET_STOP", n: run.state === "BUDGET_STOP" ? 1 : 0, tone: "serious" },
    { id: "blocked", label: "Blocked · auth", on: run.state === "BLOCKED_AUTH", n: run.state === "BLOCKED_AUTH" ? 1 : 0, tone: "serious" },
    { id: "stop", label: "Stopped", on: ["CANCELLED", "REJECTED"].includes(run.state), n: counts.stop || 0, tone: "neutral" },
  ];
  const ey = H - 22;
  svg.appendChild(s("text", { class: "loop-label", x: 8, y: ey + 4 }, "exits"));
  let ex = 52;
  for (const e of exits) {
    const w = e.label.length * 6.4 + (e.n ? 26 : 16);
    const g = s("g", { class: `loop-exit tone-${e.tone} ${e.on ? "on" : e.n ? "seen" : ""}` });
    g.appendChild(s("rect", { x: ex, y: ey - 10, width: w, height: 20, rx: 10 }));
    g.appendChild(s("text", { x: ex + 8, y: ey + 4 }, e.label + (e.n ? ` ×${e.n}` : "")));
    svg.appendChild(g);
    ex += w + 8;
  }
  return svg;
}

function budgetStrip(run) {
  const b = run.budget_summary || { limits: {}, used: {} };
  return h("div", { class: "budget-strip" },
    h("div", { class: "bs-head" }, icon("gauge", 14), h("strong", "Budget"), h("span", { class: "muted" }, "Waiting for input uses no rounds"),
      b.exhausted ? h("span", { class: "mini-status tone-serious" }, icon("alert", 11), `Exhausted: ${b.exhausted}`) : null),
    h("div", { class: "bs-meters" },
      meter("Rounds", b.used.rounds || 0, b.limits.max_rounds),
      meter("Tool calls", b.used.calls || 0, b.limits.max_calls),
      meter("Query rewrites", b.used.rewrites || 0, b.limits.max_rewrites),
      meter("Parallel branches", (run.routes || []).length, b.limits.max_branches, { tone: "ok" })));
}

// ---- questions ----------------------------------------------------------------------------------
function questionsPanel(run) {
  const qs = (run.open_questions || []).filter((g) => g.status === "asked");
  if (!qs.length) return null;
  return card(`Open question${qs.length > 1 ? "s" : ""}`, { icon: "question", class: "questions", sub: "Answering creates a new revision; only affected stages recompute" },
    qs.map((g) => questionRow(run, g)));
}

function questionRow(run, g) {
  const can = isClinician() || (S.me.role === "trainee" && g.type === "trainee_attempt");
  const forPatient = g.audience === "patient";
  const answer = (payload) => postEvents(run, [{ type: "answer", payload: { gap_id: g.gap_id, ...payload } }])
    .then(() => toast("Answer recorded.", "good")).catch((e) => toast(errorText(e), "critical"));
  let controls = [];
  if (g.type === "region_confirm") {
    controls = (g.options || []).map((o) => h("button", { type: "button", class: "small", disabled: !can || null, onclick: () => postEvents(run, [{ type: "region_confirm", payload: { ref: g.ref, region: o } }]).then(() => toast(`Region “${o}” confirmed; previews generated.`, "good")).catch((e) => toast(errorText(e), "critical")) }, icon("check", 13), `Confirm: ${o}`));
  } else if (g.type === "retake") {
    controls = [
      h("button", { type: "button", class: "small", disabled: !isClinician() || null, onclick: async () => {
        try { const cap = await api.post("/v1/demo/capture", { replaces: g.ref }); await postEvents(run, [cap.event]); toast("Scaled retake received; new revision computed.", "good"); }
        catch (e) { toast(errorText(e), "critical"); }
      } }, icon("camera", 13), "Simulate ward-camera retake"),
      h("button", { type: "button", class: "ghost small", disabled: !can || null, onclick: () => answer({ skip: true }) }, "Continue without (keep withheld)")];
  } else if (g.type === "trainee_attempt") {
    controls = [h("span", { class: "small muted" }, S.me.role === "trainee" ? "Answer in the teaching panel below." : "The trainee answers in the teaching panel below.")];
  } else {
    controls = (g.options || []).map((o) => h("button", { type: "button", class: "small", disabled: !can || null, onclick: () => answer({ option: o }) }, o));
    controls.push(h("button", { type: "button", class: "ghost small", disabled: !can || null, onclick: () => answer({ skip: true }) }, "Skip (keep withheld)"));
  }
  return h("div", { class: `q-row ${g.blocking ? "blocking" : ""}` },
    h("div", { class: "q-text" }, h("strong", g.text),
      h("p", { class: "small muted" }, [g.route, g.ref, g.affects ? `affects ${g.affects}` : "", g.partial_use ? `meanwhile: ${g.partial_use}` : "", forPatient ? "addressed to the patient" : "", g.blocking ? "blocking" : "non-blocking"].filter(Boolean).join(" · "))),
    h("div", { class: "q-actions" }, controls));
}

// ---- report & sign-off ----------------------------------------------------------------------------
function renderReport() {
  const run = S.run, pkt = S.review;
  if (!pkt || !pkt.draft) {
    return empty(run.state === "ESCALATE" ? "Routine drafting stopped: risk takes priority over the report."
      : "No draft yet. The report writer drafts once every route has finished and the independent reviewer has checked each claim.", "file");
  }
  const d = pkt.draft.clinician || {};
  const rev = pkt.review || {};
  const claims = Object.fromEntries((pkt.claims || []).map((c) => [c.claim_id, c]));
  const canSign = isSurgeon() && run.state === "PENDING_APPROVAL";
  const canEdit = canSign;

  const sections = (d.sections || []).map((sec) => h("section", { class: "doc-sec" },
    h("h3", h("i", { class: `route-dot hue-${ROUTE_HUE[sec.route]}` }), sec.heading),
    h("ol", { class: "findings" }, sec.findings.map((f) => findingRow(f, claims[f.claim_id], canEdit))),
    (sec.within_noise || []).length ? h("div", { class: "doc-sub" }, h("h4", "Within measurement noise — not reported as change"), h("ul", sec.within_noise.map((w) => h("li", typeof w === "string" ? w : w.text)))) : null,
    (sec.limits || []).length ? h("div", { class: "doc-sub" }, h("h4", "Limits"), h("ul", sec.limits.map((l) => h("li", typeof l === "string" ? l : l.text)))) : null));

  const removed = (d.removed_by_reviewer || rev.removed || []);
  const reviewer = h("section", { class: "doc-sec reviewer" },
    h("h3", icon("eye", 15), "Independent reviewer"),
    h("div", { class: "row gap" },
      h("span", { class: "mini-status tone-good" }, icon("check", 11), `${(rev.counts || {}).supports ?? 0} supported`),
      h("span", { class: "mini-status tone-critical" }, icon("x", 11), `${(rev.counts || {}).contradicts ?? 0} removed`),
      h("span", { class: "mini-status tone-warning" }, icon("question", 11), `${(rev.counts || {}).insufficient ?? 0} insufficient`),
      h("span", { class: "muted small" }, `reviewed frozen inputs ${shortDigest(rev.inputs_digest)} · order: ${(rev.order || []).map(humanize).join(" → ")}`)),
    removed.length ? h("ul", { class: "removed" }, removed.map((c) => h("li", {},
      h("s", c.text), h("span", { class: "origin" }, c.origin === "draft_model" ? "draft model" : humanize(c.origin || "")),
      h("ul", (c.reasons || []).map((r) => h("li", r)))))) : h("p", { class: "muted small" }, "No claims removed."),
    (rev.disagreements || []).length ? h("div", { class: "callout tone-warning" }, icon("alert", 14), h("div", {}, h("strong", "Disagreements for the clinician"), h("ul", rev.disagreements.map((x) => h("li", x.text || JSON.stringify(x)))))) : null,
    (rev.flags || []).length ? h("div", { class: "callout tone-warning" }, icon("info", 14), h("div", {}, h("strong", "Reviewer notes"), h("ul", rev.flags.map((x) => h("li", x.text || x.message || JSON.stringify(x)))))) : null);

  const patientDoc = pkt.draft.patient ? patientPreview(pkt.draft.patient, run) : null;

  const sign = signPanel(run, pkt, canSign);
  return h("div", { class: "report-grid" },
    h("article", { class: "doc" },
      h("header", { class: "doc-head" }, h("h2", d.title || "Draft"), h("p", { class: "doc-status" }, run.state === "RELEASED" ? h("span", { class: "mini-status tone-good" }, icon("check", 11), `Signed by ${(run.release || {}).signed_by || "—"} · ${fmtTime(run.released_at, { date: true })}`) : d.status),
        h("p", { class: "muted small" }, `${d.case_ref} · ${humanize(d.purpose)} · as of ${fmtTime(d.as_of, { date: true })} · revision ${d.revision} · snapshot ${d.snapshot_id}`)),
      sections, reviewer),
    h("div", { class: "doc-side" }, sign, patientDoc));
}

function findingRow(f, claim, canEdit) {
  const li = h("li", { class: `finding ${f.critical ? "critical" : ""} ${f.edited_by_clinician ? "edited" : ""}` });
  const textEl = h("p", { class: "f-text" }, f.text);
  const meta = h("div", { class: "f-meta" }, labelChip(f.label), f.critical ? h("span", { class: "badge warn" }, "critical") : null,
    f.edited_by_clinician ? h("span", { class: "badge" }, "edited by clinician") : null,
    h("span", { class: "sources" }, (f.sources || []).slice(0, 4).map((x) => h("code", x))),
    claim && (claim.evidence_cards || []).length ? h("details", { class: "ev-details" }, h("summary", `${claim.evidence_cards.length} evidence card(s)`), claim.evidence_cards.map((c) => evidenceMini(c))) : null);
  const actions = canEdit ? h("div", { class: "f-actions" },
    h("button", { type: "button", class: "ghost tiny", onclick: () => {
      const ta = h("textarea", { rows: 3, maxlength: 800, placeholder: "Clinician-only annotation" }, f.clinician_note?.text || "");
      const reason = h("textarea", { rows: 2, maxlength: 800, placeholder: "Reason for annotation" }, f.clinician_note?.reason || "");
      const save = h("button", { type: "button", class: "primary tiny", onclick: () => {
        if (!ta.value.trim() || !reason.value.trim()) return toast("Supply a note and a reason.", "warning");
        decide("edit", { edits: [{ claim_id: f.claim_id, action: "annotate", text: ta.value.trim(), reason: reason.value.trim() }] });
      } }, "Save note");
      const cancel = h("button", { type: "button", class: "ghost tiny", onclick: () => mount(li, textEl, meta, note, actions) }, "Cancel");
      mount(li, textEl, ta, reason, h("div", { class: "row gap" }, save, cancel),
        h("p", { class: "small muted" }, "To correct a measurement, edit the source data. Notes stay separate from the measured value and patient summary."));
    } }, icon("pen", 12), "Annotate"),
    h("button", { type: "button", class: "ghost tiny", onclick: () => { if (confirm("Remove this finding from the report?")) decide("edit", { edits: [{ claim_id: f.claim_id, action: "remove" }] }); } }, icon("x", 12), "Remove")) : null;
  const note = f.clinician_note ? h("div", { class: "callout tone-info" },
    h("strong", "Clinician annotation · " + f.clinician_note.by), h("p", f.clinician_note.text),
    h("p", { class: "small muted" }, "Reason: " + f.clinician_note.reason)) : null;
  return mount(li, textEl, meta, note, actions);
}

function evidenceMini(c) {
  return h("div", { class: "ev-mini" },
    h("div", {}, labelChip(c.label || c.source_type), h("b", c.title || c.source_id || c.passage_id || ""), c.locator ? h("span", { class: "muted" }, ` · ${c.locator}`) : null),
    c.excerpt || c.text ? h("p", { class: "small" }, c.excerpt || c.text) : null,
    c.stance ? h("p", { class: "small muted" }, `stance: ${c.stance}${c.version ? ` · v${c.version}` : ""}${c.as_of ? ` · as of ${fmtDate(c.as_of)}` : ""}`) : null);
}

function validityText(req) {
  if (req.max_validity_minutes === undefined) return "—";
  const dflt = req.default_validity_minutes ?? req.max_validity_minutes;
  return dflt === req.max_validity_minutes ? `${dflt} min` : `${dflt} min (at most ${req.max_validity_minutes})`;
}

function signPanel(run, pkt, canSign) {
  const b = pkt.binding || {};
  const rows = kv([
    ["Approval digest", h("code", { title: pkt.approval_digest }, shortDigest(pkt.approval_digest))],
    ["Revision", b.revision], ["Draft version", b.draft_version],
    ["Snapshot", h("code", { title: b.snapshot_digest }, shortDigest(b.snapshot_digest))],
    ["Draft", h("code", { title: b.draft_digest }, shortDigest(b.draft_digest))],
    ["Signer roles", ((pkt.signature_requirements || {}).roles || []).join(", ")],
    ["Signature validity", validityText(pkt.signature_requirements || {})],
  ]);
  const decisions = (pkt.decisions || run.decisions || []).map((d) => h("li", {}, h("b", humanize(d.decision)), ` by ${d.signer} · ${fmtTime(d.at)} · digest ${shortDigest(d.digest)}${d.new_digest ? ` → ${shortDigest(d.new_digest)}` : ""}${d.reason ? ` · “${d.reason}”` : ""}`));
  const outbox = h("div", { class: "outbox" });
  if (run.state === "RELEASED" && !PATIENT_ROLES.has(S.me.role)) {
    api.get(`/v1/runs/${run.run_id}/outbox`).then((o) => {
      const receipts = Object.fromEntries((o.receipts || []).map((r) => [r.outbox_id, r.receipt_id]));
      mount(outbox, h("h4", "Outbox"), table([
        { label: "Destination", get: (x) => humanize(x.destination), class: "nowrap" }, { label: "Status", get: (x) => x.status },
        { label: "Receipt", get: (x) => h("code", { class: "receipt" }, x.receipt || receipts[x.outbox_id] || "—") }, { label: "Attempts", key: "attempts", num: true },
      ], o.outbox || [], { dense: true }));
    }).catch(() => {});
  }
  return card(run.state === "RELEASED" ? "Signature" : "Sign-off", { icon: "signature", class: "sign-card" },
    run.state === "PENDING_APPROVAL" ? h("p", { class: "small" }, "Your signature is bound to this digest: the frozen evidence snapshot plus this exact draft. Any edit, answer or new data changes the digest and needs a new signature.") : null,
    rows,
    canSign ? h("div", { class: "sign-actions" },
      h("button", { type: "button", class: "primary", onclick: () => decide("approve", {}) }, icon("signature", 14), "Sign and release"),
      h("button", { type: "button", class: "ghost", onclick: () => { const r = prompt("Reason for rejecting this draft:"); if (r) decide("reject", { reason: r }); } }, icon("x", 14), "Reject")) :
      run.state === "PENDING_APPROVAL" ? h("p", { class: "small muted" }, isClinician() ? "Only a surgeon can sign, annotate or remove findings." : "Read-only for this role.") : null,
    decisions.length ? h("div", {}, h("h4", "Decisions"), h("ul", { class: "decisions" }, decisions)) : null,
    outbox);
}

async function decide(decision, extra) {
  const run = S.run, pkt = S.review;
  try {
    const body = { decision, revision: run.revision, digest: pkt.approval_digest, ...extra };
    const r = await api.post(`/v1/runs/${run.run_id}/decisions`, body);
    toast(decision === "approve" ? `Released · ${(r.outbox || []).map((o) => humanize(o.destination)).join(", ")}` : decision === "reject" ? "Draft rejected." : "Draft edited — review the new digest and sign.", "good", 5000);
    await Promise.all([openRun(run.run_id, { keepTab: true, quiet: true }), loadCases()]);
  } catch (e) {
    const b = (e && e.body) || {};
    toast(b.error === "digest_mismatch" ? "The draft changed since you opened it; reloaded — please review again." : errorText(e), "critical", 6000);
    await openRun(run.run_id, { keepTab: true, quiet: true });
  }
}

// Plain-language headings for the patient summary. The sentences under them are shown verbatim:
// they are the text the surgeon signed, so the page groups them but never rewords them.
const PATIENT_GROUPS = { R1: "What your photographs show", R2: "How your healing is going", R4: "How your face moves", R6: "What published evidence says", R7: "Preview images" };

function patientBody(doc, runId, { big = false } = {}) {
  const groups = [];
  for (const p of doc.paragraphs || []) {
    let g = groups.find((x) => x.route === p.route);
    if (!g) groups.push(g = { route: p.route, items: [] });
    g.items.push(p);
  }
  const previews = (p) => (p.previews || []).length ? h("div", { class: `pp-previews${big ? " big" : ""}` }, p.previews.map((v) => h("figure", {},
    authImg(`/v1/runs/${runId}/previews/${v}.svg`, { alt: "labelled preview of a possible change" }),
    h("figcaption", "Synthetic preview — not a prediction of a result")))) : null;
  return [
    doc.intro ? h("p", { class: "lead" }, doc.intro) : null,
    !groups.length && doc.body_note ? h("p", { class: "muted" }, doc.body_note) : null,
    groups.map((g) => h("section", { class: "pp-group" },
      h("h3", PATIENT_GROUPS[g.route] || "Findings"),
      h("ul", { class: "pp-list" }, g.items.map((p) => h("li", {}, h("span", p.text), previews(p)))))),
    (doc.limits || []).length ? h("div", { class: "doc-sub" }, h("h4", "What this cannot tell you"), h("ul", doc.limits.map((l) => h("li", typeof l === "string" ? l : l.text)))) : null,
  ];
}

function patientPreview(doc, run) {
  return card("What the patient will see", { icon: "user", class: "patient-preview", sub: run.state === "RELEASED" ? "Released to the patient portal" : "Hidden from the patient until signed" },
    patientBody(doc, run.run_id));
}

// ---- trace and inputs -------------------------------------------------------------------------------
const NODE_ICON = { check_case: "shield", plan: "spark", delegate: "route", check_results: "check", verify_merge: "eye", pause_input: "question", submit_review: "file", release: "send", stop: "stop", escalate: "alert" };

function renderTrace() {
  const run = S.run;
  const trace = run.trace || [];
  // The state chip appears only where the run's state changed, so the eye lands on transitions.
  const items = trace.map((t, i) => h("li", { class: `tr-item node-${t.node}` },
    h("span", { class: "tr-icon" }, icon(NODE_ICON[t.node] || "info", 13)),
    h("div", { class: "tr-body" },
      h("div", { class: "tr-top" }, h("b", humanize(t.node)), h("span", { class: "muted" }, `#${t.seq} · ${fmtTime(t.at, { seconds: true })} · round ${t.round} · rev ${t.revision}`),
        i === 0 || trace[i - 1].state !== t.state ? stateChip(t.state, { small: true }) : null),
      h("p", t.detail))));
  const chipOf = (st) => (STATES[st] ? stateChip(st, { small: true }) : h("span", { class: "small" }, humanize(st)));
  const hist = table([
    { label: "At", get: (x) => fmtTime(x.at, { date: true }), class: "nowrap" },
    { label: "Change", get: (x) => h("div", { class: "state-change" }, chipOf(x.from), h("span", { class: "muted", "aria-label": "to" }, "→"), chipOf(x.to)) },
    { label: "Reason", get: (x) => h("span", { class: "small" }, x.reason || "—") }, { label: "Rev", key: "revision", num: true },
  ], run.history || [], { dense: true });
  const calls = table([
    { label: "Result", get: (c) => h("code", c.result_id) }, { label: "Route", key: "route" }, { label: "Stage", key: "stage" },
    { label: "Tool", get: (c) => h("code", c.tool) }, { label: "OK", get: (c) => (c.ok ? "yes" : `no: ${c.error || ""}`) },
    { label: "ms", get: (c) => fmtNum(c.duration_ms, 1), num: true }, { label: "Rev", key: "revision", num: true },
  ], run.tool_calls || [], { dense: true });
  const rounds = (run.rounds || []).map((r) => h("li", {}, h("b", `Round ${r.n}`), ` · ${r.planner} planner · ${humanize((r.proposal || {}).action || r.action)}`,
    (r.proposal || {}).rationale || (r.proposal || {}).reason ? h("span", { class: "muted" }, ` — ${(r.proposal || {}).rationale || (r.proposal || {}).reason}`) : null,
    (r.rejected || []).length ? h("p", { class: "small warn" }, `Guardrail rejected: ${r.rejected.map((x) => x.reason || x).join("; ")}`) : null));
  return h("div", { class: "trace-grid" },
    card("Supervisor trace", { icon: "route", sub: "Every decision the supervisor made, in order" }, h("ol", { class: "trace" }, items)),
    h("div", { class: "stack" },
      card("Planner rounds", { icon: "spark" }, h("ul", { class: "rounds" }, rounds)),
      card("State history", { icon: "clock" }, hist),
      card("Tool calls", { icon: "grid", sub: "Typed, scoped and recorded with the input snapshot" }, calls),
      (run.quarantine || []).length ? card("Quarantined late results", { icon: "lock" }, table([{ label: "Task", key: "task_id" }, { label: "Revision", key: "revision", num: true }, { label: "Current", key: "current_revision", num: true }, { label: "Reason", key: "reason" }], run.quarantine, { dense: true })) : null));
}

function renderInputs() {
  const run = S.run;
  const snap = run.snapshot || {};
  const recs = table([
    { label: "Record", get: (r) => h("code", r.ref), class: "nowrap" }, { label: "Kind", get: (r) => humanize(r.kind) },
    { label: "Label", get: (r) => (LABELS[r.label] ? labelChip(r.label) : humanize(r.label)), class: "nowrap" },
    { label: "Event", get: (r) => fmtTime(r.event_at, { date: true }), class: "nowrap" }, { label: "Visible", get: (r) => fmtTime(r.visible_at, { date: true }), class: "nowrap" },
    { label: "Flags", get: (r) => (r.flags || []).map(humanize).join(", ") || "—" },
  ], snap.records || [], { dense: true });
  const excl = (snap.excluded || []).length ? table([{ label: "Record", get: (r) => h("code", r.ref) }, { label: "Reason", get: (r) => humanize(r.reason) }, { label: "Detail", get: (r) => r.detail || "—" }], snap.excluded, { dense: true }) : h("p", { class: "muted small" }, "Nothing excluded.");
  const tasks = Object.values(run.tasks || {}).map((t) => h("div", { class: "task" },
    h("div", { class: "task-head" }, h("i", { class: `route-dot hue-${ROUTE_HUE[t.route]}` }), h("code", t.task_id)),
    h("p", { class: "muted small" }, `${t.agent} · ${t.status} · token expires ${fmtTime(t.token_expires_at)}`),
    h("p", { class: "small" }, t.objective),
    h("p", { class: "small muted" }, `Allowed tools: ${(t.allowed_tools || []).join(", ")}${Object.keys(t.denied_tools || {}).length ? ` · denied: ${Object.keys(t.denied_tools).join(", ")}` : ""}`),
    h("p", { class: "small muted" }, `Stop when: ${(t.stop_conditions || []).join("; ")}`)));
  const pol = run.policy || {};
  return h("div", { class: "route-grid" },
    h("div", { class: "col-main" },
      card("Evidence snapshot", { icon: "layers", sub: `${snap.snapshot_id} · frozen as of ${fmtTime(snap.as_of, { date: true })} · ${shortDigest(snap.digest)}` }, recs),
      card("Excluded at the cutoff", { icon: "clock" }, excl)),
    h("div", { class: "col-side" },
      card("Authorization", { icon: "shield" }, kv([["Decision", pol.allowed ? "allowed" : "denied"], ["Environment", humanize(pol.environment)], ["Effective routes", (pol.effective_routes || []).join(", ")], ["Reasons", (pol.reasons || []).join("; ") || "—"]])),
      card("Task envelopes", { icon: "route", sub: "Each specialist gets only these tools and records" }, tasks)));
}

// ---------------------------------------------------------------------------------------------
// case overview
// ---------------------------------------------------------------------------------------------
async function renderCase(ref) {
  mount($("content"), h("div", { class: "loading big" }, "Loading case…"));
  try {
    const c = await api.get(`/v1/cases/${ref}`);
    const row = S.cases.find((x) => x.case_ref === ref) || {};
    const photos = (c.records || []).filter((r) => r.has_image);
    const others = (c.records || []).filter((r) => !r.has_image);
    mount($("content"),
      h("div", { class: "run-head" }, h("div", { class: "crumbs" }, "Case"), h("div", { class: "run-title" }, h("h1", `${c.case_ref} · ${c.title}`)),
        h("p", { class: "run-question" }, c.summary),
        h("div", { class: "run-meta" }, c.pathway && c.pathway.route ? routeChip(c.pathway.route, S.meta) : null, h("span", `${c.age_band || ""} ${c.sex || ""}`), h("span", `language ${c.language}`),
          Object.entries(c.consents || {}).map(([k, v]) => h("span", { class: `badge ${v === "withdrawn" ? "warn" : ""}` }, `${humanize(k)}: ${v}`)))),
      h("div", { class: "route-grid" },
        h("div", { class: "col-main" }, card("Images", { icon: "image", sub: `${photos.length} synthetic photograph(s) or clips` },
          h("div", { class: "gallery" }, photos.map((p) => h("figure", {}, authImg(`/v1/assets/${p.ref}.svg`, { alt: p.title || p.ref }),
            h("figcaption", {}, h("b", p.title || p.ref), h("span", { class: "fc-meta muted" }, [fmtDate(p.event_at), humanize(p.phase || ""), p.view].filter(Boolean).join(" · "),
              p.image && p.image.has_scale === false ? h("span", { class: "badge warn" }, "no scale") : null))))))),
        h("div", { class: "col-side" },
          card("3D twins", { icon: "cube", sub: "from phone photographs" }, twinsSlot(c.case_ref)),
          card("Runs", { icon: "route" }, (row.runs || []).length ? h("ul", { class: "run-list big" }, row.runs.map((r) => h("li", {}, h("a", { class: "run-link", href: `#/run/${r.run_id}` }, stateChip(r.state, { small: true }), h("span", { class: "run-id" }, r.run_id), h("span", { class: "run-routes" }, (r.routes || []).join(" ")))))) : h("p", { class: "muted" }, "No runs yet."),
            isClinician() ? h("button", { type: "button", class: "primary small", onclick: () => newRunDialog(c.case_ref) }, icon("plus", 13), "New run on this case") : null),
          card("Other records", { icon: "file" }, table([
            { label: "Record", get: (r) => h("div", {}, h("code", r.ref), h("div", { class: "small muted" }, r.title || humanize(r.kind))) },
            { label: "Label", get: (r) => (LABELS[r.label] ? labelChip(r.label) : humanize(r.label || "")), class: "nowrap" },
            { label: "Date", get: (r) => fmtDate(r.event_at), class: "nowrap" }], others, { dense: true })))));
  } catch (e) { mount($("content"), empty(errorText(e), "lock")); }
}

// ---------------------------------------------------------------------------------------------
// new run dialog
// ---------------------------------------------------------------------------------------------
function newRunDialog(caseRef) {
  const routes = Object.keys(S.meta.routes);
  const dlg = h("dialog", { class: "dialog" });
  const caseSel = h("select", {}, S.cases.map((c) => h("option", { value: c.case_ref, selected: c.case_ref === caseRef ? "" : null }, `${c.case_ref} · ${c.title}`)));
  const purposes = S.me.purposes || [];
  const purSel = h("select", {}, purposes.map((p) => h("option", { value: p }, humanize(p))));
  const checks = h("div", { class: "route-checks" }, routes.map((r) => h("label", {}, h("input", { type: "checkbox", value: r }), routeChip(r, S.meta))));
  const side = h("select", { "aria-label": "Simulation side" },
    h("option", { value: "" }, "Surface only"), h("option", { value: "L" }, "Left"), h("option", { value: "R" }, "Right"));
  const amount = h("input", { type: "number", min: 10, max: 150, step: 1, placeholder: "Volume in mL", "aria-label": "Illustrative volume (mL)" });
  const scenario = h("div", { class: "field" }, h("span", "Optional R5 teaching simulation · no suggested volume"), side, amount);
  const toggle = () => { scenario.hidden = !checks.querySelector('input[value="R5"]:checked'); };
  checks.addEventListener("change", toggle);
  const q = h("textarea", { rows: 3, placeholder: "Optional question · use synthetic details only" });
  const sync = () => {
    const c = S.cases.find((x) => x.case_ref === caseSel.value) || {};
    for (const cb of checks.querySelectorAll("input")) cb.checked = cb.value === (c.pathway || {}).route;
    side.value = "";
    amount.value = "";
    toggle();
    if (c.default_purpose && purposes.includes(c.default_purpose)) purSel.value = c.default_purpose;
  };
  caseSel.addEventListener("change", sync);
  sync();
  const submit = async () => {
    const sel = [...checks.querySelectorAll("input:checked")].map((x) => x.value);
    try {
      const options = {};
      if (sel.includes("R5") && side.value) {
        if (!amount.value || !amount.checkValidity()) return toast("Enter a simulation volume in the study range (10–150 mL).", "warning");
        options.breast_scenario = { type: "fat_graft", side: side.value, volume_ml: Number(amount.value) };
      }
      const r = await api.post("/v1/runs", { options, case_ref: caseSel.value, purpose: purSel.value, routes: sel.length ? sel : undefined, question: q.value.trim() || undefined }, { "Idempotency-Key": uid("IDEM") });
      dlg.close(); dlg.remove();
      await loadCases();
      location.hash = `#/run/${r.run.run_id}`;
      toast(`${r.run.run_id} created · ${STATES[r.run.state]?.text || r.run.state}`, "good");
    } catch (e) { toast(errorText(e), "critical", 6000); }
  };
  mount(dlg, h("form", { method: "dialog", onsubmit: (e) => { e.preventDefault(); submit(); } },
    h("h2", "New run"),
    h("label", { class: "field" }, h("span", "Case"), caseSel),
    h("label", { class: "field" }, h("span", "Purpose"), purSel),
    h("div", { class: "field" }, h("span", "Pathways (up to three run in parallel)"), checks),
    scenario, h("label", { class: "field" }, h("span", "Question"), q),
    h("p", { class: "small muted" }, "Authorization, consent and pathway status are checked before anything runs; denied routes are listed on the run."),
    h("div", { class: "row gap end" }, h("button", { type: "button", class: "ghost", onclick: () => { dlg.close(); dlg.remove(); } }, "Cancel"), h("button", { type: "submit", class: "primary" }, icon("play", 13), "Start run"))));
  document.body.appendChild(dlg);
  dlg.showModal();
}

// ---------------------------------------------------------------------------------------------
// chat drawer
// ---------------------------------------------------------------------------------------------
async function openChat(opts = {}) {
  S.chat.open = true;
  if (!S.chat.conv || (opts.run_id && !S.chat.conv.run_ids.includes(opts.run_id))) {
    try {
      S.chat.conv = await api.post("/v1/conversations", { case_ref: opts.case_ref || (S.run && S.run.case_ref) || undefined, run_id: opts.run_id });
    } catch (e) { toast(errorText(e), "critical"); }
  }
  renderChat();
}

function renderChat() {
  const el = $("chat");
  const portal = isPatient();
  if (portal) { el.hidden = true; return; }
  if (!S.chat.open) {
    el.hidden = true;
    let fab = document.querySelector(".chat-fab");
    if (!fab) document.body.appendChild(fab = h("button", { type: "button", class: "chat-fab", title: "Open the conversation agent", onclick: () => openChat() }, icon("chat", 18), "Chat"));
    fab.hidden = false;
    return;
  }
  const fab = document.querySelector(".chat-fab");
  if (fab) fab.hidden = true;
  el.hidden = false;
  mount(el, chatView({ onClose: () => { S.chat.open = false; renderChat(); } }));
}

function chatView({ onClose, embedded = false } = {}) {
  const conv = S.chat.conv;
  const log = h("div", { class: "chat-log", role: "log", "aria-live": "polite" });
  const input = h("textarea", { rows: 2, placeholder: isPatient() ? "Ask about your care, send an update or say “my summary”…" : "e.g. “status”, “right side, not mirrored”, “approve”, “what does the evidence say about tranexamic acid?”" });
  const send = async () => {
    const text = input.value.trim();
    if (!text || S.chat.busy || !conv) return;
    S.chat.busy = true;
    input.value = "";
    conv.messages.push({ role: "user", text, at: S.clock && S.clock.now, pending: true });
    drawLog();
    try {
      const r = await api.post(`/v1/conversations/${conv.conversation_id}/messages`, { text, client_message_id: uid("M") });
      S.chat.conv = r.conversation || conv;
      Object.assign(conv, S.chat.conv);
    } catch (e) { toast(errorText(e), "critical"); conv.messages.pop(); }
    S.chat.busy = false;
    drawLog();
    await Promise.all([loadCases(), loadEscalations()]);
    if (isPatient()) renderPortal({ keepChat: true });
    else if (S.run) openRun(S.run.run_id, { keepTab: true, quiet: true });
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  function drawLog() {
    if (!conv) { mount(log, empty("Starting conversation…")); return; }
    mount(log, conv.messages.map((m) => h("div", { class: `msg ${m.role} ${m.pending ? "pending" : ""}` },
      h("div", { class: "bubble" }, m.text), (m.cards || []).map((c) => chatCard(c)),
      h("div", { class: "msg-meta" }, m.role === "user" ? "you" : "PlastiCraft", " · ", fmtTime(m.at)))));
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
  }
  drawLog();
  const suggestions = isPatient() ? ["What is the status of my care?", "my summary", "Can photos show breathing?", "I want to see a preview of my nose"]
    : S.me.role === "trainee" ? ["start teaching case", "next stage"] : S.me.role === "quality_ops" ? ["pathways", "suspend R7", "enable R7"]
      : ["status", "help", "approve", "What does the evidence say about tranexamic acid in rhinoplasty?"];
  return h("div", { class: `chat-view ${embedded ? "embedded" : ""}` },
    h("header", { class: "chat-head" }, icon("chat", 15), h("strong", "Conversation"),
      conv ? h("span", { class: "muted small" }, `${conv.conversation_id}${conv.case_ref ? " · " + conv.case_ref : ""} · ${conv.lang}`) : null,
      h("div", { class: "spacer" }),
      !embedded ? h("button", { type: "button", class: "icon-btn", title: "New conversation", onclick: async () => { S.chat.conv = null; await openChat(); } }, icon("refresh", 14)) : null,
      onClose ? h("button", { type: "button", class: "icon-btn", title: "Close", "aria-label": "Close chat", onclick: onClose }, icon("x", 14)) : null),
    log,
    h("div", { class: "chat-suggest", role: "group", "aria-label": "Suggested messages" }, suggestions.map((t) => h("button", { type: "button", class: "chip", onclick: () => { input.value = t; send(); } }, t))),
    h("div", { class: "chat-input" }, input, h("button", { type: "button", class: "primary", "aria-label": "Send", onclick: send }, icon("send", 15))));
}

function chatCard(c) {
  const t = c.type;
  const body = [];
  if (t === "guidance" || t === "escalation") {
    return h("div", { class: `ccard tone-critical` }, icon("alert", 15), h("div", {},
      h("strong", t === "guidance" ? "Safety guidance" : `Escalated${c.escalation_id ? " · " + c.escalation_id : ""}`),
      (c.lines || []).length ? h("ul", c.lines.map((l) => h("li", l))) : c.text ? h("p", c.text) : null,
      (c.contacts || []).length ? h("p", { class: "contacts" }, c.contacts.map((x) => h("span", icon("phone", 12), `${x.label}: ${x.value}`))) : null,
      c.state ? h("p", { class: "small" }, `${humanize(c.state)}${c.primary ? ` · on-call ${c.primary}` : ""}${c.ack_deadline ? ` · acknowledge by ${fmtTime(c.ack_deadline)}` : ""}`) : null));
  }
  if (t === "run") {
    return h("a", { class: "ccard run-card", href: c.run_id ? `#/run/${c.run_id}` : null }, stateChip(c.state, { small: true }),
      h("div", {}, h("strong", c.run_id), h("p", { class: "small" }, [c.routes && c.routes.join(" "), c.revision ? `rev ${c.revision}` : "", c.reason || c.state_reason || ""].filter(Boolean).join(" · "))));
  }
  if (t === "question") {
    return h("div", { class: "ccard tone-warning" }, icon("question", 15), h("div", {}, h("strong", c.text), (c.options || []).length ? h("p", { class: "small" }, `Options: ${c.options.join(" · ")}`) : null));
  }
  if (t === "approval") {
    return h("div", { class: "ccard tone-info" }, icon("signature", 15), h("div", {}, h("strong", "Signature requested"), h("p", { class: "small" }, `Reply “sign ${shortDigest(c.digest)}” within ${c.expires_in_minutes || 10} minutes to release ${c.run_id || ""}.`)));
  }
  if (t === "patient_summary") {
    return h("div", { class: "ccard tone-good" }, icon("file", 15), h("div", {}, h("strong", "Your signed summary"),
      (c.paragraphs || []).map((p) => h("p", { class: "small" }, p.text)),
      (c.previews || []).length && c.run_id ? h("div", { class: "pp-previews" }, c.previews.map((v) => authImg(`/v1/runs/${c.run_id}/previews/${v}.svg`, { alt: "labelled preview" }))) : null,
      (c.limits || []).length ? h("ul", { class: "small" }, c.limits.map((l) => h("li", typeof l === "string" ? l : l.text))) : null));
  }
  if (t === "explanation") {
    return h("div", { class: "ccard" }, icon("book", 15), h("div", {}, h("p", c.text), (c.sources || []).length ? h("p", { class: "small muted" }, `Sources: ${c.sources.map((x) => x.locator).join("; ")}`) : null));
  }
  if (t === "evidence") {
    return h("div", { class: "ccard ev" }, (c.items || c.cards || []).slice(0, 3).map((p) => (p.excerpt ? evidenceCard(p) : h("p", { class: "small" }, p.text || JSON.stringify(p)))));
  }
  if (t === "tutor") {
    return h("div", { class: "ccard" }, icon("book", 15), h("div", {}, h("strong", c.section || "Teaching"), c.material ? h("p", { class: "small" }, c.material) : null, c.task ? h("p", { class: "small" }, h("b", "Task: "), c.task) : null,
      c.feedback ? h("p", { class: "small" }, c.feedback.text || "") : null));
  }
  if (t === "pathways") {
    return h("div", { class: "ccard" }, h("div", { class: "chips" }, Object.entries(c.routes || {}).map(([r, st]) => routeChip(r, S.meta, { status: st }))));
  }
  if (t === "consent" || t === "request" || t === "patient_report") {
    return h("div", { class: "ccard tone-info" }, icon(t === "consent" ? "lock" : t === "request" ? "image" : "file", 15), h("div", {}, h("strong", humanize(t)), h("p", { class: "small" }, c.text || c.status || c.ref || "")));
  }
  body.push(h("pre", { class: "small" }, JSON.stringify(c, null, 1).slice(0, 600)));
  return h("div", { class: "ccard" }, body);
}

// ---------------------------------------------------------------------------------------------
// patient portal
// ---------------------------------------------------------------------------------------------
async function renderPortal({ keepChat = false } = {}) {
  const content = $("content");
  if (!keepChat) mount(content, h("div", { class: "loading big" }, "Loading…"));
  let runs = [], escs = [];
  try {
    [runs, escs] = await Promise.all([api.get("/v1/runs").then((r) => r.runs || []), api.get("/v1/escalations").then((r) => r.escalations || [])]);
  } catch (e) { mount(content, empty(errorText(e))); return; }
  const full = await Promise.all(runs.map((r) => api.get(`/v1/runs/${r.run_id}`).catch(() => r)));
  if (!S.chat.conv) {
    try { S.chat.conv = await api.post("/v1/conversations", {}); } catch (e) { toast(errorText(e), "critical"); }
  }
  const openEsc = escs.filter((e) => e.state !== "resolved");
  const caseInfo = S.cases[0] || {};
  const summaries = full.filter((r) => r.summary);
  const statusCards = full.map((r) => h("div", { class: `portal-status tone-${(STATES[r.state] || {}).tone || "neutral"}` },
    icon((STATES[r.state] || {}).icon || "info", 18),
    h("div", {}, h("strong", r.status_text), h("p", { class: "small muted" }, `${humanize(r.purpose)} · started ${fmtDate(r.created_at)}`),
      (r.requests || []).map((q) => h("p", { class: "request" }, icon("camera", 13), q.text)))));
  mount(content,
    h("div", { class: "portal" },
      h("div", { class: "portal-main" },
        h("header", { class: "portal-head" }, h("h1", `Hello, ${S.me.display_name.replace(/ \(synthetic\)$/, "")}`),
          h("p", { class: "muted" }, caseInfo.title ? `${caseInfo.title}. ` : "", "Only results your care team has reviewed and signed appear here.")),
        openEsc.map((e) => h("div", { class: "callout tone-critical big" }, icon("alert", 20), h("div", {},
          h("strong", "Simulation only. No real clinician has been contacted."),
          h("ul", ((e.guidance || {}).lines || []).map((l) => h("li", l))),
          h("p", { class: "contacts" }, ((e.guidance || {}).contacts || []).map((c) => h("span", icon("phone", 13), `${c.label}: ${c.value}`)))))),
        statusCards.length ? h("section", {}, h("h2", "Status"), statusCards) : h("p", { class: "muted" }, "Nothing in progress."),
        summaries.map((r) => h("section", { class: "portal-summary" },
          h("h2", "Your signed summary"),
          h("p", { class: "small muted" }, `Signed by your surgeon (${r.summary.signed_by}) on ${fmtDate(r.summary.released_at)}.`),
          patientBody(r.summary, r.run_id, { big: true }))),
        h("p", { class: "small muted foot" }, "Synthetic demonstration. In an emergency, call your local emergency number.")),
      h("div", { class: "portal-chat" }, chatView({ embedded: true }))));
}

// ---------------------------------------------------------------------------------------------
// escalations page
// ---------------------------------------------------------------------------------------------
function renderEscalations() {
  const escs = S.escalations;
  mount($("content"), h("div", { class: "page" },
    h("h1", "Escalations"),
    h("p", { class: "muted" }, "Risk findings stop routine work. Alerts go to the named on-call clinician with an acknowledgement deadline; unacknowledged alerts move to the backup. Only a clinician can resolve them."),
    escs.length ? escs.map((e) => card(`${e.escalation_id} · ${e.case_ref}`, { icon: "alert", class: `esc-card state-${e.state}`, sub: `${humanize(e.severity)} · ${humanize(e.state)} · source ${e.source}` },
      escalationRow(e, { titled: false }),
      h("div", { class: "row gap wrap" }, ((e.essentials || {}).reasons || []).map((r) => h("span", { class: "badge warn" }, r))),
      h("ol", { class: "esc-history" }, (e.history || []).map((x) => {
        const ev = x.event || x.action || "";
        const what = ev.startsWith("delivery ") && x.detail ? `${x.detail} ${ev.slice(9)}` : [ev, x.detail].filter(Boolean).join(" · ");
        return h("li", {}, h("b", fmtTime(x.at)), ` ${what}`, h("span", { class: "muted" }, [x.by, x.note].filter(Boolean).map((t) => ` · ${t}`).join("")));
      })),
      (e.deliveries || []).length ? table([{ label: "To", key: "recipient" }, { label: "Role", get: (d) => humanize(d.role || "—") }, { label: "Channel", key: "channel" },
        { label: "At", get: (d) => fmtTime(d.at) }, { label: "Status", key: "status" }], e.deliveries, { dense: true }) : null,
      (e.run_ids || []).length ? h("p", { class: "small" }, "Runs: ", (e.run_ids || []).map((id, i) => [i ? ", " : "", h("a", { href: `#/run/${id}` }, id)])) : null))
      : empty("No escalations for this tenant.", "check")));
}

// ---------------------------------------------------------------------------------------------
// pathways, tools, scenarios, API
// ---------------------------------------------------------------------------------------------
async function renderPathways() {
  mount($("content"), h("div", { class: "loading big" }, "Loading…"));
  const p = await api.get("/v1/pathways").catch((e) => ({ error: errorText(e) }));
  if (p.error) return mount($("content"), empty(p.error));
  const canEdit = S.me.role === "quality_ops";
  const rows = Object.entries(S.meta.routes).map(([r, m]) => ({ r, ...m, status: (p.routes || {})[r] }));
  mount($("content"), h("div", { class: "page" },
    h("h1", "Pathways"),
    h("p", { class: "muted" }, `Tenant ${p.tenant_id} · environment ${humanize(p.environment)}. In a clinical environment routine pathways start enabled, facial motion as a pilot, and simulation and previews in research only.`),
    h("div", { class: "pathway-grid" }, rows.map((x) => h("article", { class: `pathway hue-${ROUTE_HUE[x.r]}` },
      h("header", {}, h("i", { class: `route-dot hue-${ROUTE_HUE[x.r]}` }), h("b", x.r), h("span", x.name), h("div", { class: "spacer" }),
        h("span", { class: `badge ${x.status === "enabled" ? "ok" : x.status === "suspended" ? "warn" : ""}` }, humanize(x.status))),
      h("p", { class: "small" }, h("b", "Agent: "), x.agent),
      h("p", { class: "small" }, h("b", "Review: "), x.review),
      h("p", { class: "small" }, h("b", "Prevents: "), x.prevent),
      h("p", { class: "small muted" }, `Purposes: ${(x.purposes || []).map(humanize).join(", ")}`),
      h("p", { class: "small muted" }, `Tools: ${(x.tools || []).join(", ")}`),
      canEdit ? h("div", { class: "row gap" }, ["enabled", "pilot", "research_only", "suspended"].map((st) => h("button", { type: "button", class: `tiny ${x.status === st ? "primary" : "ghost"}`, disabled: x.status === st || null,
        onclick: async () => { const reason = prompt(`Reason for setting ${x.r} to ${st}:`, "quality review"); if (!reason) return; try { await api.put(`/v1/pathways/${x.r}`, { status: st, reason }); toast(`${x.r} set to ${humanize(st)}.`, "good"); renderPathways(); } catch (e) { toast(errorText(e), "critical"); } } }, humanize(st)))) : null))),
    !canEdit ? h("p", { class: "small muted" }, "Switch to Quality lead Zhao to change pathway status.") : null));
}

// The reference-head studio: loaded on demand, since three.js is only needed here and in the 3D surfaces.
async function renderStudio(tab, view) {
  mount($("content"), h("div", { class: "loading big" }, "Loading the 3D studio…"));
  try {
    const { headStudio, VIEWS } = await import("./head.js");
    const tabs = ["material", "light", "surface", "preview"];
    const studio = headStudio({ tab: tabs.includes(tab) ? tab : "material", view: VIEWS[view] ? view : "oblique" });
    mount($("content"), h("div", { class: "page" },
      h("h1", "3D studio"),
      h("p", { class: "muted" }, "Realistic skin rendering on a public reference scan, following the 3D realism review: preserve the measured surface, "
        + "build a separate skin material that responds to moving light, and check the nasal base before refining the skin. Use it to judge how "
        + "the pathway views should look; it holds no patient data."),
      card(null, studio)));
  } catch (e) { mount($("content"), empty(`The 3D studio could not start: ${errorText(e)}`, "alert")); }
}

// ---------------------------------------------------------------------------------------------
// 3D twins: phone capture → metric face model (plasticraft/twin)
// ---------------------------------------------------------------------------------------------
function twinsSlot(caseRef) {
  const slot = h("div", {}, h("p", { class: "muted small" }, "Loading…"));
  import("./twin.js").then(({ twinList }) => twinList(caseRef, { canCapture: isClinician() }))
    .then((el) => slot.replaceChildren(el))
    .catch((e) => slot.replaceChildren(h("p", { class: "muted small" }, errorText(e))));
  return slot;
}

async function renderTwin(id) {
  mount($("content"), h("div", { class: "loading big" }, "Loading the twin…"));
  try {
    const { twinPage } = await import("./twin.js");
    mount($("content"), twinPage(id, { canAct: isClinician(), canDelete: isSurgeon() }));
  } catch (e) { mount($("content"), empty(`The twin could not be shown: ${errorText(e)}`, "alert")); }
}

async function renderCapture(caseRef) {
  if (!isClinician()) { mount($("content"), empty("Only surgeons and follow-up staff capture 3D twins.", "lock")); return; }
  mount($("content"), h("div", { class: "loading big" }, "Loading…"));
  try {
    const [{ capturePage }, c] = await Promise.all([import("./capture.js"), api.get(`/v1/cases/${caseRef}`)]);
    mount($("content"), h("div", { class: "page" },
      h("div", { class: "crumbs" }, h("a", { href: `#/case/${c.case_ref}` }, `Case ${c.case_ref}`), " · new 3D capture"),
      h("h1", "Phone capture for a 3D twin"),
      capturePage(c.case_ref, { me: S.me })));
  } catch (e) { mount($("content"), empty(errorText(e), "lock")); }
}

async function renderTools() {
  mount($("content"), h("div", { class: "loading big" }, "Loading…"));
  try {
    const t = await api.get("/v1/tools");
    const probs = Object.keys(t.lockfile_problems || {});
    mount($("content"), h("div", { class: "page" },
      h("h1", "Tool registry"),
      h("p", { class: "muted" }, "Every tool is typed, versioned, self-tested at start-up and pinned by source digest in the lockfile. Specialists receive short-lived, scoped tokens for only the tools their task allows."),
      probs.length ? h("div", { class: "callout tone-critical" }, icon("alert", 14), h("span", `Lockfile problems: ${probs.join(", ")}`)) : h("div", { class: "callout tone-good" }, icon("check", 14), h("span", `All ${t.tools.length} tools match the lockfile.`)),
      table([
        { label: "Tool", get: (r) => h("code", r.name), class: "nowrap" }, { label: "Version", key: "version" },
        { label: "Route", get: (r) => (r.routes || [r.route]).filter(Boolean).join(", "), class: "nowrap" },
        { label: "Output label", get: (r) => (LABELS[r.output_label] ? labelChip(r.output_label) : humanize(r.output_label || "—")), class: "nowrap" },
        { label: "Runs", get: (r) => (r.external ? "external worker" : "in process"), class: "nowrap" },
        { label: "Self-test", class: "nowrap", get: (r) => {
          const st = r.self_test || {};
          return h("span", { class: `mini-status tone-${st.ok ? "good" : "critical"}`, title: st.detail || "" }, icon(st.ok ? "check" : "x", 11),
            st.ok ? `passed · ${fmtNum(st.ms, 1)} ms` : "failed");
        } },
        { label: "Status", key: "status", class: "nowrap" }, { label: "Description", get: (r) => h("span", { class: "small" }, r.description || "") },
      ], t.tools)));
  } catch (e) { mount($("content"), empty(errorText(e), "lock")); }
}

async function renderScenarios() {
  mount($("content"), h("div", { class: "loading big" }, "Loading…"));
  const sc = await api.get("/v1/scenarios").catch(() => ({ scenarios: [] }));
  const results = {};
  const list = h("div", { class: "scenario-list" });
  const draw = () => mount(list, sc.scenarios.map((x) => {
    const r = results[x.name];
    return h("article", { class: `scenario ${r ? (r.running ? "running" : r.ok ? "pass" : "fail") : ""}` },
      h("header", {}, h("h3", x.title),
        h("div", { class: "sc-meta" }, h("code", x.name), h("span", { class: "muted small" }, x.pathway), h("div", { class: "spacer" }),
          r && !r.running ? h("span", { class: `mini-status tone-${r.ok ? "good" : "critical"}` }, icon(r.ok ? "check" : "x", 11), `${r.checks.filter((c) => c.ok).length}/${r.checks.length}`) : null,
          h("button", { type: "button", class: "ghost tiny", disabled: r && r.running ? "" : null, "aria-label": `Run scenario ${x.name}`, onclick: () => runOne(x.name) }, icon("play", 12), r && r.running ? "Running…" : "Run"))),
      h("p", { class: "small" }, x.summary),
      h("div", { class: "chips" }, x.tags.map((t) => h("span", { class: "badge" }, t))),
      r && r.checks ? h("ul", { class: "checks" }, r.checks.map((c) => h("li", { class: c.ok ? "ok" : "bad" }, icon(c.ok ? "check" : "x", 12), h("span", c.name), !c.ok ? h("code", String(c.detail).slice(0, 200)) : null))) : null,
      r && r.error ? h("pre", { class: "small" }, r.error) : null);
  }));
  async function runOne(name) {
    results[name] = { running: true };
    draw();
    try { results[name] = await api.post(`/v1/scenarios/${name}/run`, {}); } catch (e) { results[name] = { ok: false, checks: [], error: errorText(e) }; }
    draw();
  }
  async function runAll() { for (const x of sc.scenarios) await runOne(x.name); }
  mount($("content"), h("div", { class: "page" },
    h("div", { class: "row" }, h("h1", "Acceptance scenarios"), h("div", { class: "spacer" }), h("button", { type: "button", class: "primary small", onclick: runAll }, icon("play", 13), "Run all")),
    h("p", { class: "muted" }, "Each scenario runs in its own fresh in-memory system (never against this workspace) and checks the behaviour the design requires: pauses, retakes, revisions, escalation, approvals, consent and gating."),
    list));
  draw();
}

async function renderApi() {
  const spec = await api.get("/openapi.json").catch(() => null);
  const method = h("select", {}, ["GET", "POST", "PUT"].map((m) => h("option", { value: m }, m)));
  const path = h("input", { type: "text", value: S.run ? `/v1/runs/${S.run.run_id}` : "/v1/runs", "aria-label": "Path" });
  const body = h("textarea", { rows: 6, placeholder: "JSON body (POST/PUT)", class: "mono" });
  const outEl = h("pre", { class: "api-out mono" }, "—");
  const curl = h("pre", { class: "api-curl mono" });
  const updCurl = () => { curl.textContent = `curl -s -X ${method.value} \\\n  -H "Authorization: Bearer ${api.token}" \\\n${method.value !== "GET" ? `  -H "Content-Type: application/json" -d '${(body.value || "{}").replace(/\s+/g, " ")}' \\\n` : ""}  ${location.origin}${path.value}`; };
  [method, path, body].forEach((x) => x.addEventListener("input", updCurl));
  updCurl();
  const send = async () => {
    try {
      const b = method.value === "GET" ? undefined : JSON.parse(body.value || "{}");
      const r = await api.request(method.value, path.value, b);
      outEl.textContent = JSON.stringify(r, null, 2).slice(0, 60000);
    } catch (e) { outEl.textContent = e instanceof ApiError ? `${e.status}\n${JSON.stringify(e.body, null, 2)}` : String(e); }
    drawLog();
  };
  const logEl = h("div");
  const drawLog = () => mount(logEl, table([{ label: "Method", key: "method" }, { label: "Path", get: (x) => h("code", x.path) }, { label: "Status", key: "status", num: true }, { label: "ms", key: "ms", num: true }], api.log.slice(0, 25), { dense: true }));
  drawLog();
  const groups = {};
  for (const [p, ops] of Object.entries((spec || {}).paths || {})) for (const [m, op] of Object.entries(ops)) (groups[(op.tags || ["other"])[0]] = groups[(op.tags || ["other"])[0]] || []).push({ m: m.toUpperCase(), p, sum: op.summary || "" });
  mount($("content"), h("div", { class: "page" },
    h("h1", "API"),
    h("p", { class: "muted" }, "Everything in this workspace goes through the same REST API that integrations use. Authenticate with a bearer token; OpenAPI is at ", h("a", { href: "/docs", target: "_blank", rel: "noopener" }, "/docs"), "."),
    h("div", { class: "route-grid" },
      h("div", { class: "col-main" },
        card("Request console", { icon: "bolt", sub: `as ${S.me.display_name}` },
          h("div", { class: "api-form" }, method, path, h("button", { type: "button", class: "primary small", onclick: send }, icon("send", 13), "Send")),
          body, h("h4", "Response"), outEl, h("h4", h("span", "curl"), h("button", { type: "button", class: "ghost tiny", onclick: () => copyText(curl.textContent) }, "Copy")), curl),
        card("Recent requests from this page", { icon: "clock" }, logEl)),
      h("div", { class: "col-side" }, card("Endpoints", { icon: "route" }, Object.entries(groups).map(([g, ops]) => h("div", { class: "ep-group" }, h("h4", humanize(g)),
        h("ul", { class: "ep-list" }, ops.map((o) => h("li", { onclick: () => { method.value = o.m === "DELETE" ? "GET" : o.m; path.value = o.p.replace("{run_id}", S.run ? S.run.run_id : "RUN-SYN-01-001").replace("{case_ref}", "SYN-01"); updCurl(); } },
          h("span", { class: `m m-${o.m}` }, o.m), h("code", o.p)))))))))));
}

boot();
