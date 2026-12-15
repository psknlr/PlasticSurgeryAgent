// PlastiCraft workspace — shared helpers: API client, DOM builder, icons, labels and formatting.
// Every value from the API is inserted as text (never as HTML), and images are loaded through
// authenticated fetches into blob URLs, so SVG renders never run script in the page.

export const SVGNS = "http://www.w3.org/2000/svg";

// ---------------------------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(status, body) {
    super((body && (body.reason || body.detail || body.error)) || `HTTP ${status}`);
    this.status = status;
    this.body = body || {};
  }
}

// Behind the sign-in gateway (deploy/cloudflare) a call without a signed-in session is answered 401 {"error": "sign_in"}:
// the page goes to the sign-in page, which brings the reader back here. The promise it returns never settles, so
// nothing behind it shows an error while the page leaves.
export function goSignIn() {
  const here = location.pathname + location.search + location.hash;
  location.assign(`/signin?next=${encodeURIComponent(here)}`);
  return new Promise(() => {});
}
const signInAsked = (status, data) => status === 401 && data && data.error === "sign_in";

export const api = {
  token: localStorage.getItem("pc.token") || "syn-surgeon-lin",
  log: [],
  blobs: new Map(),

  setToken(t) {
    this.token = t;
    localStorage.setItem("pc.token", t);
    for (const url of this.blobs.values()) Promise.resolve(url).then((u) => u && URL.revokeObjectURL(u));
    this.blobs.clear();
  },

  headers(extra = {}) {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  },

  async request(method, path, body, extraHeaders = {}) {
    const t0 = performance.now();
    const init = { method, headers: this.headers(extraHeaders) };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, init);
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    this.log.unshift({ method, path, status: res.status, ms: Math.round(performance.now() - t0), body, at: new Date() });
    this.log.length = Math.min(this.log.length, 60);
    if (signInAsked(res.status, data)) return goSignIn();
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  },
  get(path) { return this.request("GET", path); },
  post(path, body, h) { return this.request("POST", path, body ?? {}, h); },
  put(path, body) { return this.request("PUT", path, body ?? {}); },

  // Authenticated image → object URL (cached per token). Returns null when the server has no image.
  blob(path) {
    if (this.blobs.has(path)) return this.blobs.get(path);
    const p = fetch(path, { headers: this.headers() })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? URL.createObjectURL(b) : null))
      .catch(() => null);
    this.blobs.set(path, p);
    return p;
  },

  // Server-sent events over fetch (EventSource cannot send an Authorization header).
  stream(path, onEvent, onState) {
    const ctrl = new AbortController();
    let lastId = 0;
    const loop = async () => {
      while (!ctrl.signal.aborted) {
        try {
          const h = this.headers();
          if (lastId) h["Last-Event-ID"] = String(lastId);
          const res = await fetch(path, { headers: h, signal: ctrl.signal });
          if (res.status === 401 && signInAsked(401, await res.json().catch(() => null))) return goSignIn();
          if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
          onState && onState("live");
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const chunk = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const ev = { event: "message", data: "" };
              for (const line of chunk.split("\n")) {
                if (line.startsWith("id:")) ev.id = +line.slice(3).trim();
                else if (line.startsWith("event:")) ev.event = line.slice(6).trim();
                else if (line.startsWith("data:")) ev.data += line.slice(5).trim();
              }
              if (!ev.data) continue;
              if (ev.id) lastId = ev.id;
              try { onEvent(ev.event, JSON.parse(ev.data)); } catch (e) { console.warn(e); }
            }
          }
        } catch (e) {
          if (ctrl.signal.aborted) return;
          onState && onState("reconnecting");
        }
        await sleep(2000);
      }
    };
    loop();
    return () => ctrl.abort();
  },
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------
function applyAttrs(el, attrs, svg) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.setAttribute("class", Array.isArray(v) ? v.filter(Boolean).join(" ") : v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "text") el.textContent = v;
    else if (k === "value" && !svg) el.value = v;
    else if (k === "checked" && !svg) el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
}

function append(el, kids) {
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function h(tag, attrs, ...kids) {
  if (attrs instanceof Node || typeof attrs !== "object" || Array.isArray(attrs) || attrs === null) {
    kids.unshift(attrs);
    attrs = {};
  }
  const el = document.createElement(tag);
  applyAttrs(el, attrs, false);
  append(el, kids);
  return el;
}

export function s(tag, attrs, ...kids) {
  if (attrs instanceof Node || typeof attrs !== "object" || Array.isArray(attrs) || attrs === null) {
    kids.unshift(attrs);
    attrs = {};
  }
  const el = document.createElementNS(SVGNS, tag);
  applyAttrs(el, attrs, true);
  append(el, kids);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...kids) {
  clear(el);
  append(el, kids);
  return el;
}

// ---------------------------------------------------------------------------------------------
// Icons (16px line icons, stroke = currentColor)
// ---------------------------------------------------------------------------------------------
const ICONS = {
  alert: "M8 1.8 15 14H1L8 1.8Zm0 4.4v3.6m0 2.1v.1",
  check: "M3 8.5 6.5 12 13 4.5",
  x: "M4 4l8 8M12 4l-8 8",
  question: "M5.8 6a2.3 2.3 0 1 1 3.4 2c-.8.5-1.2.9-1.2 1.8m0 2.2v.1M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14Z",
  camera: "M2 5h3l1.2-2h3.6L11 5h3v8H2V5Zm6 6.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z",
  download: "M8 2v8.5m-3.5-3.5L8 10.5 11.5 7M2.5 13.5h11",
  lock: "M4 7h8v7H4V7Zm1.8 0V5a2.2 2.2 0 0 1 4.4 0v2",
  pen: "M10.5 2.5l3 3L6 13H3v-3l7.5-7.5Z",
  clock: "M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14Zm0-10.5V8l2.5 1.5",
  gauge: "M2.5 11a5.5 5.5 0 1 1 11 0M8 11l3-3.5",
  play: "M5 3.5v9l7-4.5-7-4.5Z",
  stop: "M4 4h8v8H4z",
  info: "M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14Zm0-7.5V11m0-6v.1",
  chat: "M2 3h12v8H6l-3 2.5V11H2V3Z",
  user: "M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-5.5 6.5c.6-2.6 2.8-4 5.5-4s4.9 1.4 5.5 4",
  moon: "M13.5 9.5A6 6 0 0 1 6.5 2.5a6 6 0 1 0 7 7Z",
  sun: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0-9.5v1.5m0 10v1.5M1.5 8H3m10 0h1.5M3.4 3.4l1 1m7.2 7.2 1 1m0-9.2-1 1m-7.2 7.2-1 1",
  refresh: "M13 8a5 5 0 1 1-1.5-3.5M13 2v3h-3",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Zm6.5 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  layers: "M8 2 1.5 5.5 8 9l6.5-3.5L8 2Zm-6.5 6L8 11.5 14.5 8M1.5 10.5 8 14l6.5-3.5",
  ruler: "M1.5 10.5l9-9 4 4-9 9-4-4Zm3-1 1 1m1-3 1.5 1.5m.5-3.5 1 1m1-3 1.5 1.5",
  cpu: "M5 5h6v6H5V5Zm-1.5 1H2m1.5 4H2m12-4h-1.5m1.5 4h-1.5M6 3.5V2m4 1.5V2M6 14v-1.5m4 1.5v-1.5",
  book: "M2 3h4.5A1.5 1.5 0 0 1 8 4.5V14a1.5 1.5 0 0 0-1.5-1.5H2V3Zm12 0H9.5A1.5 1.5 0 0 0 8 4.5V14a1.5 1.5 0 0 1 1.5-1.5H14V3Z",
  cube: "M8 1.5 14 5v6l-6 3.5L2 11V5l6-3.5Zm0 0V8m6-3-6 3-6-3",
  image: "M2 3h12v10H2V3Zm0 8 3.5-3.5L8 10l2.5-2.5L14 11M10.5 6.2a.7.7 0 1 0 0-.1",
  file: "M4 1.5h5.5L12.5 4.5V14.5H4v-13Zm5 0V5h3.5",
  shield: "M8 1.5 13.5 3.5V8c0 3.2-2.4 5.6-5.5 6.5C4.9 13.6 2.5 11.2 2.5 8V3.5L8 1.5Z",
  bolt: "M9 1.5 3 9h4.5L7 14.5 13 7H8.5L9 1.5Z",
  send: "M2 8 14 2.5 10.5 14 8 9 2 8Zm6 1 6-6.5",
  plus: "M8 3v10M3 8h10",
  flask: "M6 1.5h4M6.5 1.5v4L2.5 13a1 1 0 0 0 .9 1.5h9.2a1 1 0 0 0 .9-1.5L9.5 5.5v-4M4.5 10h7",
  grid: "M2 2h5v5H2V2Zm7 0h5v5H9V2ZM2 9h5v5H2V9Zm7 0h5v5H9V9Z",
  route: "M3.5 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm9-7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5 11.5h4.5a2 2 0 0 0 0-4h-3a2 2 0 0 1 0-4H11",
  table: "M2 3h12v10H2V3Zm0 3.3h12M2 9.6h12M6 3v10",
  chart: "M2 2v12h12M5 10l3-3.5 2 2L14 4",
  signature: "M2 12.5c2-4 3.5-8 5-8s-1 6 1 6 2-3 3-3 .5 3 3 3M2 14.5h12",
  undo: "M5 3 2 6l3 3M2 6h7.5a4 4 0 0 1 0 8H6",
  phone: "M4.5 1.5h2l1 3.5-1.5 1a8 8 0 0 0 4 4l1-1.5 3.5 1v2a1.5 1.5 0 0 1-1.5 1.5C7 13 3 9 3 3a1.5 1.5 0 0 1 1.5-1.5Z",
  hand: "M5 8V3a1 1 0 0 1 2 0v4-5.5a1 1 0 0 1 2 0V7V2.8a1 1 0 0 1 2 0V8V5a1 1 0 0 1 2 0v4.5c0 3-2 5-5 5-2.5 0-3.5-1.3-5-3.5L2 9a1 1 0 0 1 1.6-1.2L5 9.5V8Z",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10Zm3.5-1.5L14 14",
  spark: "M8 1.5 9.4 6.6 14.5 8 9.4 9.4 8 14.5 6.6 9.4 1.5 8l5.1-1.4L8 1.5Z",
  pulse: "M1.5 8h3l1.5-4 3 8 1.5-4h4",
  graph: "M4 4.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm8 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm-7 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM5.3 3.7l5.4 3m-6 1.8.5 3",
};

export function icon(name, size = 16, cls = "") {
  return s("svg", { class: `icon ${cls}`, width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" },
    s("path", { d: ICONS[name] || ICONS.info }));
}

// ---------------------------------------------------------------------------------------------
// Vocabulary: run states, content labels, routes
// ---------------------------------------------------------------------------------------------
// Status colours are reserved for state and are always shown with an icon and a word.
export const STATES = {
  RUNNING: { tone: "info", icon: "play", text: "Running" },
  NEED_INPUT: { tone: "warning", icon: "question", text: "Needs input" },
  RETAKE: { tone: "warning", icon: "camera", text: "Retake requested" },
  BUDGET_STOP: { tone: "serious", icon: "gauge", text: "Budget stop" },
  REVIEW_REQUIRED: { tone: "warning", icon: "eye", text: "Review required" },
  PENDING_APPROVAL: { tone: "info", icon: "signature", text: "Awaiting signature" },
  RELEASED: { tone: "good", icon: "check", text: "Released" },
  REJECTED: { tone: "neutral", icon: "x", text: "Rejected" },
  CANCELLED: { tone: "neutral", icon: "stop", text: "Cancelled" },
  ESCALATE: { tone: "critical", icon: "alert", text: "Escalated" },
  BLOCKED_AUTH: { tone: "serious", icon: "lock", text: "Blocked: authorization" },
  CREATED: { tone: "neutral", icon: "plus", text: "Created" },
};

export function stateChip(state, { small = false } = {}) {
  const st = STATES[state] || { tone: "neutral", icon: "info", text: state };
  return h("span", { class: `state-chip tone-${st.tone}${small ? " small" : ""}`, title: state },
    icon(st.icon, small ? 12 : 14), h("span", st.text));
}

export const LABELS = {
  measured: { text: "Measured", icon: "ruler", hue: 1 },
  model_interpretation: { text: "Model interpretation", icon: "cpu", hue: 7 },
  patient_reported: { text: "Patient-reported", icon: "user", hue: 5 },
  literature: { text: "Literature", icon: "book", hue: 3 },
  simulation: { text: "Simulation", icon: "cube", hue: 2 },
  generated_preview: { text: "Generated preview", icon: "image", hue: 4 },
  administrative: { text: "Administrative", icon: "file", hue: 0 },
  policy: { text: "Policy", icon: "shield", hue: 0 },
  clinician_entered: { text: "Clinician-entered", icon: "pen", hue: 6 },
};

export function labelChip(label) {
  const l = LABELS[label] || { text: label || "—", icon: "info", hue: 0 };
  return h("span", { class: `label-chip hue-${l.hue}`, title: `Content label: ${l.text}` }, icon(l.icon, 12), l.text);
}

export const ROUTE_HUE = { R1: 1, R2: 2, R3: 3, R4: 4, R5: 5, R6: 6, R7: 7 };
export const ROUTE_SHORT = {
  R1: "Rhinoplasty", R2: "Follow-up", R3: "Digital twin", R4: "Facial motion",
  R5: "Breast", R6: "Evidence", R7: "Preview",
};

export function routeChip(r, meta, { status } = {}) {
  const name = (meta && meta.routes && meta.routes[r] && meta.routes[r].name) || ROUTE_SHORT[r] || r;
  return h("span", { class: `route-chip hue-${ROUTE_HUE[r] || 0}`, title: `${r} · ${name}${status ? ` · ${status}` : ""}` },
    h("b", r), h("span", ROUTE_SHORT[r] || name), status && status !== "enabled" ? h("em", status.replace("_", " ")) : null);
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------
// Width of a string in pixels for a CSS font shorthand (used to size SVG labels before drawing).
let _measureCtx = null;
export function textWidth(text, font) {
  _measureCtx = _measureCtx || document.createElement("canvas").getContext("2d");
  _measureCtx.font = font;
  return _measureCtx.measureText(String(text)).width;
}
export const FONT_FAMILY = () => getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";

export function fmtTime(ts, { date = false, seconds = false } = {}) {
  if (!ts) return "—";
  const m = String(ts).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return ts;
  const t = `${m[4]}:${m[5]}${seconds ? ":" + m[6] : ""}`;
  return date ? `${m[3]} ${MONTHS[+m[2] - 1]} ${m[1]} · ${t}` : t;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(ts) {
  const m = String(ts || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${+m[3]} ${MONTHS[+m[2] - 1]}` : "—";
}
export function fmtNum(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function signed(v, d = 1) {
  if (v === null || v === undefined) return "—";
  const t = fmtNum(Math.abs(v), d);
  return v > 0 ? `+${t}` : v < 0 ? `−${t}` : t;
}
export function tsMs(ts) { return ts ? Date.parse(ts) : NaN; }
export function humanize(s) { return String(s || "").replace(/_/g, " "); }
export function shortDigest(d) { return d ? String(d).replace("sha256:", "").slice(0, 8) : "—"; }
export function uid(prefix = "E") { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

// ---------------------------------------------------------------------------------------------
// Small UI pieces
// ---------------------------------------------------------------------------------------------
let toastHost;
export function toast(msg, tone = "info", ms = 4200) {
  toastHost = toastHost || document.body.appendChild(h("div", { class: "toasts", role: "status", "aria-live": "polite" }));
  const t = h("div", { class: `toast tone-${tone}` },
    icon(tone === "critical" ? "alert" : tone === "good" ? "check" : "info", 14), h("span", msg));
  toastHost.appendChild(t);
  setTimeout(() => t.classList.add("out"), ms);
  setTimeout(() => t.remove(), ms + 400);
}

export function errorText(e) {
  if (e instanceof ApiError) {
    const b = e.body || {};
    return `${e.status} ${b.error || ""}${b.reason ? ": " + b.reason : b.detail ? ": " + b.detail : ""}`.trim();
  }
  return String(e && e.message || e);
}

export function card(title, ...body) {
  const opts = typeof body[0] === "object" && body[0] && !(body[0] instanceof Node) && !Array.isArray(body[0]) ? body.shift() : {};
  return h("section", { class: ["card", opts.class], id: opts.id },
    title ? h("header", { class: "card-head" },
      h("h3", opts.icon ? icon(opts.icon, 15) : null, title),
      opts.sub ? h("span", { class: "sub" }, opts.sub) : null,
      opts.actions ? h("div", { class: "card-actions" }, opts.actions) : null) : null,
    h("div", { class: "card-body" }, body));
}

export function statTile(label, value, { unit = "", note = "", tone = "", iconName } = {}) {
  return h("div", { class: `stat-tile ${tone ? "tone-" + tone : ""}` },
    h("div", { class: "stat-label" }, iconName ? icon(iconName, 13) : null, label),
    h("div", { class: "stat-value" }, value, unit ? h("span", { class: "stat-unit" }, unit) : null),
    note ? h("div", { class: "stat-note" }, note) : null);
}

export function empty(text, iconName = "info") {
  return h("div", { class: "empty" }, icon(iconName, 18), h("p", text));
}

export function segmented(options, value, onChange, { label } = {}) {
  const wrap = h("div", { class: "segmented", role: "group", "aria-label": label || "options" });
  for (const o of options) {
    const v = typeof o === "string" ? o : o.value;
    const t = typeof o === "string" ? o : o.label;
    const b = h("button", { type: "button", class: v === value ? "on" : "", "aria-pressed": String(v === value),
      disabled: o.disabled || null, title: o.title || null,
      onclick: () => {
        for (const x of wrap.children) { x.classList.remove("on"); x.setAttribute("aria-pressed", "false"); }
        b.classList.add("on"); b.setAttribute("aria-pressed", "true");
        onChange(v);
      } }, o.icon ? icon(o.icon, 13) : null, t);
    wrap.appendChild(b);
  }
  return wrap;
}

export function kv(rows) {
  return h("dl", { class: "kv" }, rows.filter(Boolean).map(([k, v]) => [h("dt", k), h("dd", v ?? "—")]));
}

export function table(cols, rows, { dense = false, caption } = {}) {
  return h("div", { class: "table-wrap" }, h("table", { class: dense ? "dense" : "" },
    caption ? h("caption", caption) : null,
    h("thead", h("tr", cols.map((c) => h("th", { class: [c.num ? "num" : "", c.class || ""].join(" ").trim(), style: c.width ? { width: c.width } : null }, c.label)))),
    h("tbody", rows.map((r) => h("tr", cols.map((c) => {
      const v = typeof c.get === "function" ? c.get(r) : r[c.key];
      return h("td", { class: [c.num ? "num" : "", c.class || ""].join(" ").trim() }, v instanceof Node ? v : v ?? "—");
    }))))));
}

// Loads an authenticated SVG into an <img>.
export function authImg(path, attrs = {}) {
  const img = h("img", { alt: attrs.alt || "", class: attrs.class || "", draggable: "false" });
  api.blob(path).then((u) => { if (u) img.src = u; else img.replaceWith(empty("Image unavailable")); });
  return img;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function copyText(text) {
  navigator.clipboard && navigator.clipboard.writeText(text).then(() => toast("Copied", "good", 1500));
}
