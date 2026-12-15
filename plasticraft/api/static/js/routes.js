// Route workspaces: what each specialist produced, drawn for the people who sign it.
//   R1 rhinoplasty photographs, landmarks and change-vs-noise; R2 wound areas and free-flap checks;
//   R3 the digital twin's surface fields and sensitivity; R4 facial-motion trajectories;
//   R5 breast surface symmetry and volumes; R6 evidence and the knowledge graph; R7 labelled previews.
import {
  h, s, api, icon, mount, card, statTile, empty, segmented, table, kv, labelChip, fmtNum, signed, fmtTime, fmtDate,
  tsMs, humanize, toast, errorText, uid, authImg,
} from "./core.js";
import { lineChart, noiseChart, hbars, heatGrid, chartBlock, bullet, legend, tip, hideTip, scale, niceTicks, fmtClinic } from "./charts.js";
import { meshViewer } from "./mesh.js";

/**
 * A card that starts the reference-head studio (head.js, with three.js) only when asked: the scan and its maps are a
 * few megabytes, and most visits to a pathway do not need them.
 */
function studioCard(title, sub, studioOptions, intro) {
  const body = h("div", { class: "studio-slot" });
  const start = h("button", { type: "button", onclick: async () => {
    start.disabled = true;
    mount(body, h("div", { class: "loading" }, "Loading the reference scan…"));
    try {
      const { headStudio } = await import("./head.js");
      mount(body, headStudio(studioOptions));
    } catch (e) { mount(body, empty(`The 3D view could not start: ${errorText(e)}`, "alert")); }
  } }, icon("cube", 13), "Open the 3D view");
  mount(body, h("p", { class: "muted small" }, intro), start);
  return card(title, { icon: "cube", sub }, body);
}

const IMG_W = 600, IMG_H = 760;     // face photographs (portrait)
const WOUND_W = 640, WOUND_H = 480; // wound and flap photographs (landscape); contours use these pixels

export const MEASURE_NAMES = {
  alar_width: "Alar base width", intercanthal_width: "Intercanthal width",
  alar_intercanthal_ratio: "Alar / intercanthal ratio", tip_deviation_ratio: "Tip deviation",
  nasolabial_angle: "Nasolabial angle", nasofrontal_angle: "Nasofrontal angle", goode_ratio: "Goode ratio (2D)",
  dorsal_hump_ratio: "Signed dorsal offset (ratio)", dorsal_hump_height: "Signed dorsal offset",
  nostril_area_asymmetry: "Nostril area asymmetry", columella_deviation: "Columella deviation",
  tip_projection_ratio: "Tip projection ratio",
};
const LM_NAMES = {
  en: "endocanthion", ex: "exocanthion", n: "nasion", prn: "pronasale", sn: "subnasale", al: "alare",
  ch: "cheilion", ls: "labrale superius", li: "labrale inferius", gn: "gnathion", br: "brow", tr: "trichion",
  g: "glabella", rh: "rhinion", c: "columella point", ac: "alar crease", sto: "stomion", sl: "sublabiale",
  pg: "pogonion", me: "menton", c_top: "columella top", c_base: "columella base",
};
function lmName(k) {
  const [base, side] = k.split("_");
  if (k === "c_top" || k === "c_base") return LM_NAMES[k];
  return `${LM_NAMES[base] || base}${side === "R" ? " (right)" : side === "L" ? " (left)" : ""}`;
}
const VIEW_NAMES = { frontal: "Frontal", lateral: "Profile", basal: "Basal" };
const NOSE_LM = {
  frontal: ["en_R", "en_L", "n", "prn", "sn", "al_R", "al_L", "ch_R", "ch_L"],
  lateral: ["g", "n", "rh", "prn", "c", "sn", "ac", "ls"],
  basal: ["prn", "sn", "al_R", "al_L", "c_top", "c_base"],
};

function svgImage(path, attrs = {}) {
  const im = s("image", { x: 0, y: 0, width: IMG_W, height: IMG_H, ...attrs });
  api.blob(path).then((u) => u && im.setAttribute("href", u));
  return im;
}

function svgPoint(svg, evt) {
  const pt = svg.createSVGPoint();
  pt.x = evt.clientX; pt.y = evt.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function cropBox(L, names) {
  const pts = names.map((n) => L[n]).filter(Boolean);
  if (pts.length < 2) return `0 0 ${IMG_W} ${IMG_H}`;
  let x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0]));
  let y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  const pad = 0.35 * Math.max(x1 - x0, y1 - y0);
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  let w = x1 - x0, hh = y1 - y0;
  const ar = IMG_W / IMG_H;
  if (w / hh > ar) { const nh = w / ar; y0 -= (nh - hh) / 2; hh = nh; } else { const nw = hh * ar; x0 -= (nw - w) / 2; w = nw; }
  x0 = Math.max(0, Math.min(IMG_W - w, x0)); y0 = Math.max(0, Math.min(IMG_H - hh, y0));
  return `${x0.toFixed(1)} ${y0.toFixed(1)} ${w.toFixed(1)} ${hh.toFixed(1)}`;
}

// Geometry drawn for each measure (in image pixels).
function measureGeometry(name, L, C) {
  const P = (k) => L[k];
  const line = (a, b, cls = "") => (a && b ? [s("line", { class: `mg-line ${cls}`, x1: a[0], y1: a[1], x2: b[0], y2: b[1] })] : []);
  const perp = (p, a, b) => {
    if (!p || !a || !b) return [];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return [];
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
    const q = [a[0] + t * dx, a[1] + t * dy];
    return line(p, q, "dash");
  };
  const angle = (v, a, b) => {
    if (!v || !a || !b) return [];
    const a1 = Math.atan2(a[1] - v[1], a[0] - v[0]), a2 = Math.atan2(b[1] - v[1], b[0] - v[0]);
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    const r = 30;
    const x1 = v[0] + r * Math.cos(a1), y1 = v[1] + r * Math.sin(a1), x2 = v[0] + r * Math.cos(a1 + d), y2 = v[1] + r * Math.sin(a1 + d);
    return [...line(v, a), ...line(v, b),
      s("path", { class: "mg-arc", d: `M${x1},${y1} A${r},${r} 0 0 ${d > 0 ? 1 : 0} ${x2},${y2}` })];
  };
  const poly = (pts) => (pts && pts.length ? [s("polygon", { class: "mg-poly", points: pts.map((p) => p.join(",")).join(" ") })] : []);
  switch (name) {
    case "alar_width": return line(P("al_R"), P("al_L"));
    case "intercanthal_width": return line(P("en_R"), P("en_L"));
    case "alar_intercanthal_ratio": return [...line(P("al_R"), P("al_L")), ...line(P("en_R"), P("en_L"))];
    case "tip_deviation_ratio": {
      const a = P("en_R"), b = P("en_L"), t = P("prn");
      if (!a || !b || !t) return [];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!span) return [];
      const along = (d) => [mid[0] - d * (b[1] - a[1]) / span, mid[1] + d * (b[0] - a[0]) / span];
      const end = along(Math.hypot(t[0] - mid[0], t[1] - mid[1]) + 60);
      return [...line(along(-30), end, "dash"), ...perp(t, mid, end)];
    }
    case "nasolabial_angle": return angle(P("sn"), P("c"), P("ls"));
    case "nasofrontal_angle": return angle(P("n"), P("g"), P("rh"));
    case "goode_ratio": return [...line(P("n"), P("ac"), "dash"), ...perp(P("prn"), P("n"), P("ac")),
      ...line(P("n"), P("prn"))];
    case "dorsal_hump_ratio":
    case "dorsal_hump_height": return [...line(P("n"), P("prn"), "dash"), ...perp(P("rh"), P("n"), P("prn"))];
    case "nostril_area_asymmetry": return [...poly(C && C.nostril_R), ...poly(C && C.nostril_L)];
    case "columella_deviation": return [...line(P("c_top"), P("c_base")), ...line(P("al_R"), P("al_L"), "dash")];
    case "tip_projection_ratio": return [...line(P("al_R"), P("al_L")), ...perp(P("prn"), P("al_R"), P("al_L"))];
    default: return [];
  }
}

function fmtMeasure(m) {
  if (!m) return "—";
  if (m.withheld) return `withheld: ${m.withheld_reason || "not measurable"}`;
  const d = m.unit === "ratio" ? 3 : 1;
  return `${fmtNum(m.value, d)}${m.unit === "ratio" ? "" : m.unit === "deg" ? "°" : " " + m.unit}${m.sd ? ` ± ${fmtNum(m.sd, d)}` : ""}`;
}
function unitText(u) { return u === "ratio" ? "" : u === "deg" ? "°" : ` ${u}`; }

// =============================================================================================
// R1 · Rhinoplasty
// =============================================================================================
export function renderR1(ctx) {
  const out = (ctx.results.outputs || {}).R1 || {};
  const sets = (out.landmarks || {}).sets || [];
  const measures = (out.measure || {}).measures || [];
  const align = out.align || {};
  const changes = align.changes || [];
  const qcItems = (out.qc || {}).items || [];
  if (!sets.length) return empty("The rhinoplasty specialist has not produced landmarks yet.", "camera");
  const stage = photoStage(ctx, { sets, measures, alignments: align.alignments || [] });

  const blocked = (align.alignments || []).filter((a) => a.status === "blocked" || a.quality === "poor");
  const viewOrder = { frontal: 0, lateral: 1, basal: 2 };
  const rows = [...changes].sort((a, b) => viewOrder[a.view] - viewOrder[b.view]).map((c) => ({
    label: MEASURE_NAMES[c.name] || humanize(c.name),
    value: c.noise_threshold ? c.delta / c.noise_threshold : 0,
    detectable: c.detectable,
    short: `${signed(c.delta, c.unit === "ratio" ? 3 : 1)}${unitText(c.unit)}`,
    name: c.name, view: c.view,
    tip: [
      { k: "view", v: VIEW_NAMES[c.view] || c.view },
      { k: "before", v: `${fmtNum(c.pre, c.unit === "ratio" ? 3 : 1)}${unitText(c.unit)}` },
      { k: "now", v: `${fmtNum(c.post, c.unit === "ratio" ? 3 : 1)}${unitText(c.unit)}` },
      { k: "change", v: `${signed(c.delta, c.unit === "ratio" ? 3 : 1)}${unitText(c.unit)}` },
      { k: "noise threshold", v: `±${fmtNum(c.noise_threshold, c.unit === "ratio" ? 3 : 1)}${unitText(c.unit)}` },
      { k: "verdict", v: c.detectable ? "exceeds noise: reported" : "within noise: not reported" },
    ],
  }));
  const changeBlock = rows.length ? chartBlock({
    title: "Measured change, scaled by its noise",
    sub: "The band covers simulated landmark-placement noise. Calibration and pose errors are unquantified.",
    chart: noiseChart(rows, { onPick: (r) => stage.focus(r.view, r.name) }),
    tableCols: [
      { label: "Measure", get: (r) => r.label }, { label: "View", get: (r) => VIEW_NAMES[r.view] },
      { label: "Change", get: (r) => r.short, num: true }, { label: "× noise", get: (r) => fmtNum(r.value, 2), num: true },
      { label: "Reported", get: (r) => (r.detectable ? "yes" : "no — within noise") },
    ],
    tableRows: rows,
    legendItems: [{ slot: 1, label: "exceeds noise (reported)" }, { slot: 0, hollow: true, label: "within noise (not reported)" }, { band: true, slot: 0, label: "±1× noise threshold" }],
    note: "Click a row to show the landmarks behind it.",
  }) : empty("No paired before/after photographs to compare.");

  const qcTable = table([
    { label: "Photograph", class: "nowrap", get: (q) => h("span", { class: "mono" }, q.ref.replace(/^SYN-\d+-PHOTO-/, "")) },
    { label: "Usable", class: "nowrap", get: (q) => h("span", { class: `mini-status tone-${q.usable ? "good" : "critical"}` }, icon(q.usable ? "check" : "x", 11), q.usable ? "yes" : "no") },
    { label: "Scale", class: "nowrap", get: (q) => (q.scale && q.scale.present ? `${fmtNum(q.scale.px_per_mm, 2)} px/mm` : "none") },
    { label: "Orientation", get: (q) => orientationText(q.orientation) },
    { label: "Issues", get: (q) => (q.issues || []).map((i) => i.message).join(" ") || "—" },
  ], qcItems, { dense: true });

  const prom = out.prom ? promBars(out.prom, { scaleMax: 100, worse: "higher" }) : null;

  return h("div", { class: "route-grid" },
    h("div", { class: "col-main" }, card("Photographs and landmarks", { icon: "camera", sub: "Standard views · editable landmarks · aligned comparison" }, stage.el),
      card("Photo quality and calibration", { icon: "ruler", sub: "Checked before any measurement" }, qcTable)),
    h("div", { class: "col-side" },
      card("Change since surgery", { icon: "chart" }, changeBlock,
        blocked.map((a) => h("div", { class: "callout tone-warning" }, icon("lock", 14),
          h("span", humanize(a.view) + " comparison withheld · " + (a.reason || "poor alignment"))))),
      prom ? card("Patient-reported outcome", { icon: "user", sub: "Reported separately from photographs" }, prom) : null,
      card("Check the nasal base in 3D", { icon: "cube", sub: "Reference scan, not this patient" },
        h("p", { class: "muted small" }, "A frontal portrait can hide a poorly reconstructed rim. The studio's inferior view shows both rims and the columella; its light test separates lit shading from shading baked into the colour map."),
        h("div", { class: "row gap" },
          h("a", { class: "btn-link", href: "#/studio/light/basal" }, icon("cube", 13), "Basal view"),
          h("a", { class: "btn-link", href: "#/studio/material/close" }, icon("eye", 13), "Nasal close-up")))));
}

function orientationText(o) {
  if (!o) return "—";
  if (o.mirrored === "yes") return "mirrored";
  if (o.mirrored === "unknown" || o.confirmed === false) return "unconfirmed";
  if (!o.side) return "unmirrored";
  return `${o.side} side`;
}

// A label pill drawn inside a photograph (user units follow the current crop).
function stageTag(x, y, text, fs, right = false) {
  const w = text.length * fs * 0.58 + fs * 1.1, hh = fs * 1.6;
  const x0 = right ? x - w : x;
  return s("g", { class: "stage-tag" }, s("rect", { x: x0, y, width: w, height: hh, rx: hh / 2 }),
    s("text", { x: x0 + w / 2, y: y + hh * 0.68, "font-size": fs, "text-anchor": "middle" }, text));
}

function photoStage(ctx, { sets, measures, alignments }) {
  const st = { view: "frontal", mode: "compare", edit: false, edits: {}, highlight: null, wipe: 0.5, crop: true };
  const canEdit = ctx.isClinician && !["RELEASED", "REJECTED", "CANCELLED", "ESCALATE"].includes(ctx.run.state);
  const el = h("div", { class: "photo-stage" });
  const views = ["frontal", "lateral", "basal"].filter((v) => sets.some((x) => x.view === v && ["pre", "post"].includes(x.phase)));
  const setFor = (phase) => sets.find((x) => x.view === st.view && x.phase === phase);

  function render() {
    if (!views.length) return mount(el, empty("Photographs need a documented view and visit phase.", "camera"));
    if (!views.includes(st.view)) st.view = views[0];
    const pre = setFor("pre"), post = setFor("post");
    const a = alignments.find((x) => x.view === st.view && x.pre_ref === pre?.ref && x.post_ref === post?.ref) || {};
    const aligned = pre && post && a.status === "aligned" && a.quality === "good";
    const modes = [
      { value: "pre", label: "Before", disabled: !pre }, { value: "post", label: "Now", disabled: !post },
      { value: "compare", label: "Compare", disabled: !aligned, title: aligned ? "" : "Requires a verified alignment" },
      { value: "overlay", label: "Landmark shift", disabled: !aligned, title: aligned ? "" : "Requires a verified alignment" },
    ];
    if (modes.some((m) => m.value === st.mode && m.disabled)) st.mode = post ? "post" : "pre";
    const toolbar = h("div", { class: "stage-toolbar" },
      segmented(views.map((v) => ({ value: v, label: VIEW_NAMES[v] })), st.view, (v) => { st.view = v; st.highlight = null; render(); }, { label: "view" }),
      segmented(modes, st.mode, (v) => { st.mode = v; if (v === "compare" || v === "overlay") st.edit = false; render(); }, { label: "mode" }),
      h("div", { class: "spacer" }),
      h("button", { type: "button", class: `ghost tiny ${st.crop ? "on" : ""}`, "aria-pressed": String(st.crop), title: st.crop ? "Showing the nasal region; press for the full face" : "Showing the full face; press to zoom to the nose", onclick: () => { st.crop = !st.crop; render(); } }, icon("search", 13), "Zoom to nose"),
      canEdit && (st.mode === "pre" || st.mode === "post")
        ? h("button", { type: "button", class: `tiny ${st.edit ? "primary" : "ghost"}`, onclick: () => { st.edit = !st.edit; render(); } }, icon("pen", 13), st.edit ? "Editing landmarks" : "Edit landmarks")
        : null);
    const canvas = stageSvg(pre, post, a);
    const side = measurePanel(st.mode === "pre" ? pre : post || pre);
    const editBar = st.edit ? editBanner() : null;
    mount(el, toolbar, editBar, h("div", { class: "stage-body" }, h("div", { class: "stage-canvas" }, canvas, stageCaption(pre, post, a)), side));
  }

  function editBanner() {
    const n = Object.values(st.edits).reduce((k, e) => k + Object.keys(e).length, 0);
    return h("div", { class: "callout tone-info edit-banner" }, icon("pen", 14),
      h("span", n ? `${n} landmark(s) moved. Saving records a correction event and creates a new revision; only the affected stages recompute.` : "Drag a landmark to correct it. Corrections are recorded with your name and the run recomputes from them."),
      h("div", { class: "spacer" }),
      n ? h("button", { type: "button", class: "ghost tiny", onclick: () => { st.edits = {}; render(); } }, icon("undo", 12), "Discard") : null,
      n ? h("button", { type: "button", class: "primary tiny", onclick: save }, icon("check", 12), "Save corrections") : null);
  }

  async function save() {
    const events = Object.entries(st.edits).map(([ref, lm]) => ({ type: "landmark_edit", payload: { ref, landmarks: lm } }));
    try {
      await ctx.postEvents(events);
      st.edits = {}; st.edit = false;
      toast("Landmark corrections saved; affected stages recomputed.", "good");
    } catch (e) { toast(errorText(e), "critical"); }
  }

  function stageSvg(pre, post, a) {
    const phase = st.mode === "pre" ? "pre" : st.mode === "post" ? "post" : "pre";
    const base = phase === "pre" ? pre : post;
    const set = base || pre || post;
    const L0 = { ...(set.landmarks || {}) };
    const edits = st.edits[set.ref] || {};
    const L = { ...L0, ...edits };
    const vb = st.crop ? cropBox(L, NOSE_LM[st.view] || []) : `0 0 ${IMG_W} ${IMG_H}`;
    const svg = s("svg", { class: "stage-svg", viewBox: vb, preserveAspectRatio: "xMidYMid meet", role: "img",
      "aria-label": `${VIEW_NAMES[st.view]} photograph, ${st.mode}` });
    const clipId = uid("clip");
    if (st.mode === "compare" && pre && post) {
      const [vx, vy, vw, vh] = vb.split(" ").map(Number);
      const wx = vx + vw * st.wipe;
      svg.appendChild(s("defs", s("clipPath", { id: clipId }, s("rect", { x: wx, y: 0, width: IMG_W, height: IMG_H }))));
      svg.appendChild(svgImage(`/v1/assets/${pre.ref}.svg`));
      const fit = a.status === "aligned" && a.fit ? a.fit : null;
      const tr = fit ? `translate(${fit.tx} ${fit.ty}) rotate(${(fit.theta * 180) / Math.PI}) scale(${fit.scale})` : "";
      svg.appendChild(s("g", { "clip-path": `url(#${clipId})` }, s("g", { transform: tr }, svgImage(`/v1/assets/${post.ref}.svg`))));
      svg.appendChild(s("line", { class: "wipe-line", x1: wx, x2: wx, y1: vy, y2: vy + vh }));
      const handle = s("g", { class: "wipe-handle", transform: `translate(${wx} ${vy + vh / 2})` },
        s("circle", { r: Math.max(9, vw / 34) }), s("path", { d: `M${-vw / 90},0 l${-vw / 120},${-vw / 120} m0,${vw / 60} l${vw / 120},${-vw / 120} M${vw / 90},0 l${vw / 120},${-vw / 120} m0,${vw / 60} l${-vw / 120},${-vw / 120}` }));
      svg.appendChild(handle);
      const fs = vw / 30;
      svg.appendChild(stageTag(vx + fs * 0.6, vy + fs * 0.6, "Before", fs));
      svg.appendChild(stageTag(vx + vw - fs * 0.6, vy + fs * 0.6, fit ? "Now · aligned" : "Now · not aligned", fs, true));
      let drag = false;
      const move = (evt) => {
        const p = svgPoint(svg, evt);
        st.wipe = Math.max(0.02, Math.min(0.98, (p.x - vx) / vw));
        const nx = vx + vw * st.wipe;
        svg.querySelector(`#${clipId} rect`).setAttribute("x", nx);
        svg.querySelector(".wipe-line").setAttribute("x1", nx);
        svg.querySelector(".wipe-line").setAttribute("x2", nx);
        handle.setAttribute("transform", `translate(${nx} ${vy + vh / 2})`);
      };
      svg.addEventListener("pointerdown", (e) => { drag = true; svg.setPointerCapture(e.pointerId); move(e); });
      svg.addEventListener("pointermove", (e) => drag && move(e));
      svg.addEventListener("pointerup", () => { drag = false; });
      svg.setAttribute("tabindex", "0");
      svg.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") { st.wipe = Math.max(0.02, Math.min(0.98, st.wipe + (e.key === "ArrowLeft" ? -0.05 : 0.05))); render(); }
      });
      return svg;
    }
    svg.appendChild(svgImage(`/v1/assets/${set.ref}.svg`));
    const vw = Number(vb.split(" ")[2]);
    const k = vw / IMG_W; // keep marks a constant on-screen size when cropped
    if (st.mode === "overlay" && pre && a.post_landmarks_in_pre_frame) {
      const g = s("g", { class: "lm-shift" });
      for (const [name, q] of Object.entries(a.post_landmarks_in_pre_frame)) {
        const p = pre.landmarks[name];
        if (!p) continue;
        const stable = (a.stable_landmarks || []).includes(name);
        g.appendChild(s("line", { class: "shift-vec", x1: p[0], y1: p[1], x2: q[0], y2: q[1], "stroke-width": 2 * k }));
        g.appendChild(s("circle", { class: `lm-pt pre${stable ? " stable" : ""}`, cx: p[0], cy: p[1], r: 4 * k, "stroke-width": 2 * k }));
        g.appendChild(s("circle", { class: "lm-pt post", cx: q[0], cy: q[1], r: 4 * k, "stroke-width": 2 * k }));
      }
      svg.appendChild(g);
      return svg;
    }
    // measure geometry
    const geo = s("g", { class: "measure-geo", "stroke-width": 2 * k });
    const viewMeasures = measures.filter((m) => m.ref === set.ref && !m.withheld);
    for (const m of viewMeasures) {
      const parts = measureGeometry(m.name, L, set.contours);
      const g = s("g", { class: `mg ${st.highlight === m.name ? "hl" : st.highlight ? "dim" : ""}` }, parts);
      geo.appendChild(g);
    }
    svg.appendChild(geo);
    // landmarks
    const lmLayer = s("g", { class: `lm-layer ${st.edit ? "editing" : ""}` });
    const hlNames = st.highlight ? (viewMeasures.find((m) => m.name === st.highlight) || {}).landmarks || [] : [];
    for (const [name, p] of Object.entries(L)) {
      const moved = name in edits;
      const c = s("circle", { class: `lm-pt ${moved ? "moved" : ""} ${hlNames.includes(name) ? "hl" : ""}`, cx: p[0], cy: p[1],
        r: (st.edit ? 6 : 4) * k, "stroke-width": 2 * k, tabindex: st.edit ? "0" : null });
      const label = s("text", { class: "lm-label", x: p[0] + 7 * k, y: p[1] - 7 * k, "font-size": 11 * k }, name);
      const g = s("g", { class: "lm" }, c, label);
      g.addEventListener("mousemove", (evt) => {
        const err = (set.repeat_error_px || {})[name];
        tip(evt, [{ k: "position", v: `${fmtNum(p[0], 1)}, ${fmtNum(p[1], 1)} px` },
          err !== undefined ? { k: "repeat error", v: `${fmtNum(err, 2)} px` } : null,
          moved ? { k: "status", v: "moved (unsaved)" } : (set.edited || []).includes(name) ? { k: "status", v: "clinician-corrected" } : null].filter(Boolean),
        lmName(name));
      });
      g.addEventListener("mouseleave", hideTip);
      if (st.edit) {
        let dragging = false;
        g.addEventListener("pointerdown", (e) => { dragging = true; g.setPointerCapture(e.pointerId); e.stopPropagation(); hideTip(); });
        g.addEventListener("pointermove", (e) => {
          if (!dragging) return;
          const q = svgPoint(svg, e);
          c.setAttribute("cx", q.x); c.setAttribute("cy", q.y);
          label.setAttribute("x", q.x + 7 * k); label.setAttribute("y", q.y - 7 * k);
        });
        g.addEventListener("pointerup", (e) => {
          if (!dragging) return;
          dragging = false;
          const q = svgPoint(svg, e);
          st.edits[set.ref] = { ...(st.edits[set.ref] || {}), [name]: [+q.x.toFixed(2), +q.y.toFixed(2)] };
          render();
        });
      }
      lmLayer.appendChild(g);
    }
    svg.appendChild(lmLayer);
    return svg;
  }

  function stageCaption(pre, post, a) {
    const set = st.mode === "pre" ? pre : post || pre;
    const bits = [];
    if (st.mode === "compare") {
      bits.push(`Similarity alignment on ${(a.stable_landmarks || []).join(", ")} · residual ${fmtNum(a.rmsd_px, 1)} px · drag the divider`);
    } else if (st.mode === "overlay") {
      bits.push("Hollow: before · filled: now (mapped into the before frame) · lines: landmark shift");
    } else if (set) {
      bits.push(`${set.ref} · ${set.method || ""} · mean repeat error ${fmtNum(set.repeat_error_mean_px, 2)} px`);
      if ((set.edited || []).length) bits.push(`corrected by clinician: ${set.edited.join(", ")}`);
    }
    return h("p", { class: "stage-caption" }, bits.join(" · "));
  }

  function measurePanel(set) {
    if (!set) return h("div");
    const ms = measures.filter((m) => m.ref === set.ref);
    return h("div", { class: "measure-list" },
      h("h4", `${VIEW_NAMES[st.view]} · ${set.phase === "pre" ? "before" : "now"}`),
      ms.length ? h("ul", ms.map((m) => h("li", {
        class: `${st.highlight === m.name ? "on" : ""} ${m.withheld ? "withheld" : ""}`, tabindex: "0",
        onclick: () => { st.highlight = st.highlight === m.name ? null : m.name; render(); },
        onkeydown: (e) => { if (e.key === "Enter") { st.highlight = st.highlight === m.name ? null : m.name; render(); } },
      }, h("span", { class: "m-name" }, MEASURE_NAMES[m.name] || humanize(m.name)), h("span", { class: "m-val" }, fmtMeasure(m)))))
        : h("p", { class: "muted" }, "No measures for this photograph."),
      h("p", { class: "muted small" }, "± is the landmark-placement spread from repeated annotation (Monte Carlo)."));
  }

  render();
  return {
    el,
    focus(view, name) { st.view = view; st.highlight = name; if (st.mode === "compare" || st.mode === "overlay") st.mode = "post"; render(); el.scrollIntoView({ behavior: "smooth", block: "nearest" }); },
  };
}

const PROM_NAMES = { pain_nrs: "Pain (0–10)" };

function promBars(prom, { scaleMax = 100, worse = "higher" } = {}) {
  const rows = [];
  for (const sc of prom.scores || []) {
    for (const [k, v] of Object.entries(sc.subscales || {})) {
      rows.push({ label: `${PROM_NAMES[k] || k} · ${fmtDate(sc.event_at)}`, value: v, slot: 5, text: `${fmtNum(v, Number.isInteger(v) ? 0 : 1)}`,
        tip: [{ k: "instrument", v: sc.instrument }, { k: "score", v: fmtNum(v, 1) }, { k: "direction", v: sc.direction }, { k: "date", v: fmtDate(sc.event_at) }] });
    }
  }
  for (const m of prom.missing || []) rows.push({ label: `${m.instrument} · ${m.phase || "follow-up"}`, withheld: true, text: m.ref ? "invalid / incomplete" : "not on file", value: 0 });
  const dir = (prom.scores || [])[0] ? prom.scores[0].direction : worse === "higher" ? "higher is worse" : "higher is better";
  const top = Math.max(scaleMax, ...rows.map((r) => r.value || 0));
  return h("div", {},
    hbars(rows, { max: top <= 10 ? 10 : scaleMax }),
    h("p", { class: "chart-note" }, labelChip("patient_reported"), ` Scores as reported (${dir}). `, (prom.missing || []).map((m) => m.message).join(" ")));
}

// =============================================================================================
// R2 · Longitudinal follow-up (wounds and free flaps)
// =============================================================================================
// The ±1 SD whiskers are often smaller than the markers, so the subtitle states their size.
function areaSub(series) {
  const sds = series.flatMap((se) => se.points.map((p) => p.area_sd_cm2)).filter((v) => v !== null && v !== undefined);
  const base = "Calibrated photographs only";
  return sds.length ? `${base}; whiskers show ±1 SD from contour uncertainty (at most ${fmtNum(Math.max(...sds), 2)} cm²)` : base;
}

export function renderR2(ctx) {
  const out = (ctx.results.outputs || {}).R2 || {};
  const blocks = [];
  if (out.monitor && (out.monitor.checks || []).length) blocks.push(flapPanel(ctx, out.monitor, out.timeline));
  if (out.segment || out.measure || out.compare) blocks.push(woundPanel(ctx, out));
  const side = [];
  if (out.timeline) side.push(card("Timeline and evidence cutoff", { icon: "clock", sub: "Everything visible at the run's cutoff; later records wait for a new revision" }, timelineStrip(out.timeline, ctx.run)));
  if (out.prom && (out.prom.scores || []).length) side.push(card("Patient-reported", { icon: "user" }, promBars(out.prom, { scaleMax: 10 })));
  if (!blocks.length && !side.length) return empty("No follow-up results yet.");
  return h("div", { class: "route-grid" }, h("div", { class: "col-main" }, blocks), h("div", { class: "col-side" }, side));
}

const FLAP_ROWS = [
  { key: "color", label: "Colour", reason: "colour" },
  { key: "temperature", label: "Temperature", reason: "temperature" },
  { key: "capillary_refill_s", label: "Capillary refill", reason: "capillary", unit: " s" },
  { key: "doppler", label: "Doppler", reason: "Doppler" },
  { key: "turgor", label: "Turgor", reason: "turgor" },
  { key: "pinprick", label: "Pinprick", reason: "pinprick" },
];

function flapPanel(ctx, mon, timeline) {
  const checks = mon.checks || [];
  const alerts = mon.alerts || [];
  const band = (ctx.meta.thresholds || {}).flap_capillary_refill_s || [1, 3];
  const grid = h("div", { class: "flap-grid", style: { gridTemplateColumns: `130px repeat(${checks.length}, minmax(64px, 1fr))` } },
    h("div", { class: "fg-head" }, "Check"),
    checks.map((c) => h("div", { class: `fg-head ${c.findings.length ? "alert" : ""}` }, fmtTime(c.event_at))),
    FLAP_ROWS.map((r) => [
      h("div", { class: "fg-label" }, r.label),
      checks.map((c) => {
        const reasons = c.findings.flatMap((f) => (f.details && f.details.reasons) || []);
        const abn = reasons.some((x) => x.startsWith(r.reason));
        const v = c.values[r.key];
        return h("div", { class: `fg-cell ${abn ? "abn" : ""}`, title: abn ? `Outside the bedside rule: ${reasons.find((x) => x.startsWith(r.reason))}` : "" },
          abn ? icon("alert", 12) : null, v === undefined ? "—" : `${v}${r.unit || ""}`);
      }),
    ]));
  const crt = lineChart({
    series: [{ name: "Capillary refill", slot: 1, points: checks.map((c) => ({ x: tsMs(c.event_at), y: c.values.capillary_refill_s, note: c.findings.length ? "rule fired" : "" })) }],
    x: { type: "time" }, y: { unit: "s", min: 0, floor: 0, max: Math.max(band[1] + 0.5, ...checks.map((c) => c.values.capillary_refill_s || 0)) },
    bands: [{ y0: band[0], y1: band[1], label: `expected ${band[0]}–${band[1]} s` }],
    marks: alerts.map((a) => ({ x: tsMs(a.event_at), label: "alert", cls: "critical" })),
    height: 190, aria: "capillary refill over time",
  });
  const photos = ((timeline || {}).events || []).filter((e) => e.kind === "photo");
  // The tool reports the alert as it fired; the escalation service holds its current state.
  const live = (ctx.escalations || []).find((e) => String(e.source || "").includes("flap.monitor"));
  const alertStatus = (a) => {
    if (!live) return `Status: ${a.status} — clearable by ${a.clearable_by}.`;
    const now = live.state === "resolved" ? `resolved by ${live.resolved_by} at ${fmtTime(live.resolved_at)}`
      : live.state === "acknowledged" ? `acknowledged by ${live.acknowledged_by} at ${fmtTime(live.acknowledged_at)}, not yet resolved`
        : live.state === "backup_notified" ? "not acknowledged in time; backup clinician paged" : "open, awaiting acknowledgement";
    return `${live.escalation_id}: ${now} — clearable by ${a.clearable_by}.`;
  };
  const alertBoxes = alerts.map((a) => h("div", { class: "callout tone-critical" }, icon("alert", 16),
    h("div", {}, h("strong", `${humanize(a.severity)} · ${a.rule_id} · ${fmtTime(a.event_at)}`),
      h("p", a.reasons.join("; ")),
      h("p", { class: "small" }, alertStatus(a)))));
  const doppler = (mon.doppler || []).map((d) => h("div", { class: "doppler" },
    labelChip(d.label), h("strong", `${d.model_output.class}`), h("span", { class: "muted" }, ` confidence ${fmtNum(d.model_output.confidence, 2)} · ${d.model_output.model} · ${fmtTime(d.event_at)}`),
    h("p", { class: "small" }, d.limit)));
  return card("Free-flap monitoring", { icon: "pulse", sub: "Bedside checks are the record; models only add context", class: "flap" },
    alertBoxes,
    h("div", { class: "flap-photos" }, photos.map((p) => h("figure", {}, authImg(`/v1/assets/${p.ref}.svg`, { alt: p.title }), h("figcaption", `${p.title}`)))),
    h("h4", { class: "sec" }, "Bedside checks"), grid,
    chartBlock({ title: "Capillary refill", sub: "Values below or above the expected range trigger the bedside rule", chart: crt,
      tableCols: [{ label: "Time", get: (c) => fmtTime(c.event_at) }, { label: "Refill (s)", get: (c) => fmtNum(c.values.capillary_refill_s, 1), num: true }, { label: "Rule", get: (c) => (c.findings.length ? "fired" : "—") }],
      tableRows: checks }),
    doppler.length ? h("div", {}, h("h4", { class: "sec" }, "Doppler sound classification"), doppler) : null,
    h("p", { class: "chart-note" }, mon.note || ""));
}

function woundPanel(ctx, out) {
  const segs = (out.segment || {}).segmentations || [];
  const meas = (out.measure || {}).measurements || [];
  const series = (out.compare || {}).series || [];
  const qc = (out.qc || {}).items || [];
  const sites = [...new Set(segs.map((x) => x.site_id))];
  const retakeGaps = Object.values(ctx.run.gaps || {}).filter((g) => g.type === "retake" && g.status === "asked");
  const slotOf = (site) => 1 + sites.indexOf(site) % 8;

  const chartSeries = series.map((se) => ({
    name: se.site_id, slot: slotOf(se.site_id),
    points: se.points.filter((p) => p.area_cm2 !== null).map((p) => ({ x: tsMs(p.event_at), y: p.area_cm2, lo: p.area_cm2 - (p.area_sd_cm2 || 0), hi: p.area_cm2 + (p.area_sd_cm2 || 0), note: p.ref })),
  }));
  const unscaled = series.flatMap((se) => se.points.filter((p) => p.area_cm2 === null).map((p) => ({ x: tsMs(p.event_at), label: "no scale: area withheld" })));
  const chart = chartSeries.some((c) => c.points.length) ? chartBlock({
    title: "Wound area", sub: areaSub(series),
    chart: lineChart({ series: chartSeries, x: { type: "time" }, y: { unit: "cm²", zero: true }, marks: unscaled, height: 220, aria: "wound area over time" }),
    legendItems: chartSeries.length > 1 ? chartSeries.map((c) => ({ slot: c.slot, label: c.name })) : null,
    tableCols: [{ label: "Site", key: "site" }, { label: "Photograph", key: "ref" }, { label: "Date", get: (r) => fmtDate(r.event_at) }, { label: "Area (cm²)", get: (r) => (r.area_cm2 === null ? "withheld" : fmtNum(r.area_cm2, 2)), num: true }, { label: "SD", get: (r) => (r.area_sd_cm2 === null ? "—" : fmtNum(r.area_sd_cm2, 2)), num: true }],
    tableRows: series.flatMap((se) => se.points.map((p) => ({ site: se.site_id, ...p }))),
  }) : null;

  const tiles = series.map((se) => {
    const pc = se.percent_change;
    return statTile(se.site_id, pc === null || pc === undefined ? "withheld" : `${signed(pc, 1)}%`, {
      note: pc === null || pc === undefined ? se.withheld_reason : `±${fmtNum(se.percent_change_sd, 1)} · ${fmtDate(se.points[0].event_at)} → ${fmtDate(se.points[se.points.length - 1].event_at)} · ${se.trend || ""}`,
      iconName: "ruler",
    });
  });

  const gallery = sites.map((site) => h("div", { class: "wound-site" },
    h("h4", { class: "sec" }, h("i", { class: `sw s${slotOf(site)}` }), site),
    h("div", { class: "wound-row" }, segs.filter((x) => x.site_id === site).map((sg) => {
      const m = meas.find((x) => x.ref === sg.ref) || {};
      const q = qc.find((x) => x.ref === sg.ref) || {};
      const svg = s("svg", { class: "wound-svg", viewBox: `0 0 ${WOUND_W} ${WOUND_H}`, role: "img", "aria-label": `${sg.ref} with wound contour` });
      svg.appendChild(svgImage(`/v1/assets/${sg.ref}.svg`, { width: WOUND_W, height: WOUND_H }));
      if (sg.contour && sg.contour.length) svg.appendChild(s("polygon", { class: `wound-contour s${slotOf(site)}`, points: sg.contour.map((p) => p.join(",")).join(" ") }));
      return h("figure", { class: `wound-fig ${q.usable === false ? "unusable" : ""}` }, svg,
        h("figcaption", {},
          h("b", fmtDate((ctx.results.outputs.R2.timeline || { events: [] }).events.find((e) => e.ref === sg.ref)?.event_at)),
          m.area_cm2 !== null && m.area_cm2 !== undefined ? h("span", `${fmtNum(m.area_cm2, 2)} ± ${fmtNum(m.area_sd_cm2, 2)} cm²`) : h("span", { class: "withheld" }, "area withheld (no scale)"),
          m.max_length_cm ? h("span", { class: "muted" }, `max length ${fmtNum(m.max_length_cm, 1)} cm`) : null,
          sg.status !== "ok" ? h("span", { class: "withheld" }, humanize(sg.status)) : null));
    }))));

  // The open question above carries the retake action; here we only say what is withheld meanwhile.
  const retake = retakeGaps.map((g) => h("div", { class: "callout tone-warning" }, icon("camera", 16),
    h("div", { class: "grow" }, h("strong", "Retake requested"),
      h("p", g.partial_use ? `Meanwhile: ${g.partial_use}.` : "Measurements from this photograph are withheld until a usable retake arrives."))));

  return card("Wound measurement", { icon: "ruler", sub: "Each wound is tracked on its own; contours are kept even when area is withheld" },
    retake, tiles.length ? h("div", { class: "tiles" }, tiles) : null, chart, gallery);
}

function timelineStrip(tl, run) {
  const ev = tl.events || [];
  if (!ev.length) return empty("No events.");
  const kinds = [...new Set(ev.map((e) => e.kind))];
  const asOf = tsMs(run.as_of);
  return lineTimeline(ev, kinds, asOf, tl.gaps || []);
}

function lineTimeline(ev, kinds, asOf, gaps) {
  const wrap = h("div", { class: "timeline" });
  const draw = () => {
    const W = Math.max(280, wrap.clientWidth || 360);
    const rowH = 26, M = { l: 96, r: 14, t: 22, b: 26 };
    const H = M.t + M.b + kinds.length * rowH;
    const xs = ev.map((e) => tsMs(e.event_at)).concat([asOf]);
    const pad = (Math.max(...xs) - Math.min(...xs)) * 0.05 || 3600e3;
    const x = scale(Math.min(...xs) - pad, Math.max(...xs) + pad, M.l, W - M.r);
    const svg = s("svg", { class: "chart", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "record timeline" });
    kinds.forEach((k, i) => {
      const y = M.t + i * rowH + rowH / 2;
      svg.appendChild(s("line", { class: "ch-grid", x1: M.l, x2: W - M.r, y1: y, y2: y }));
      svg.appendChild(s("text", { class: "ch-tick", x: M.l - 8, y: y + 4, "text-anchor": "end" }, humanize(k)));
    });
    svg.appendChild(s("line", { class: "ch-ref", x1: x(asOf), x2: x(asOf), y1: M.t - 6, y2: H - M.b + 4 }));
    svg.appendChild(s("text", { class: "ch-ref-label", x: x(asOf) - 4, y: M.t - 10, "text-anchor": "end" }, `cutoff ${fmtClinic(asOf, 0)}`));
    for (const e of ev) {
      const y = M.t + kinds.indexOf(e.kind) * rowH + rowH / 2;
      const g = s("g", { class: "tl-ev" });
      g.appendChild(s("circle", { class: `ch-dot s${1 + (kinds.indexOf(e.kind) % 8)}`, cx: x(tsMs(e.event_at)), cy: y, r: 5 }));
      g.appendChild(s("rect", { class: "ch-rowhit", x: x(tsMs(e.event_at)) - 9, y: y - 11, width: 18, height: 22 }));
      g.addEventListener("mousemove", (evt) => tip(evt, [{ k: "event", v: fmtTime(e.event_at, { date: true }) }, { k: "visible", v: fmtTime(e.visible_at, { date: true }) }, { k: "label", v: humanize(e.label) }, e.site_id ? { k: "site", v: e.site_id } : null].filter(Boolean), e.title));
      g.addEventListener("mouseleave", hideTip);
      svg.appendChild(g);
    }
    const t0 = Math.min(...xs) - pad, t1 = Math.max(...xs) + pad;
    const span = t1 - t0;
    const step = span > 20 * 86400e3 ? 7 * 86400e3 : span > 3 * 86400e3 ? 86400e3 : span > 12 * 3600e3 ? 6 * 3600e3 : 3600e3;
    const off = 8 * 3600e3;
    for (let v = Math.ceil((t0 + off) / step) * step - off; v <= t1; v += step) {
      svg.appendChild(s("text", { class: "ch-tick", x: x(v), y: H - M.b + 15, "text-anchor": "middle" }, fmtClinic(v, step)));
    }
    wrap.replaceChildren(svg, gaps.length ? h("ul", { class: "gap-list" }, gaps.map((g) => h("li", icon("info", 12), g.message || g.text || JSON.stringify(g)))) : "");
  };
  new ResizeObserver(() => requestAnimationFrame(draw)).observe(wrap);
  return wrap;
}

// =============================================================================================
// Artifact helpers (meshes, series)
// =============================================================================================
const artifactCache = new Map();
export function artifact(id) {
  if (!artifactCache.has(id)) artifactCache.set(id, api.get(`/v1/artifacts/${id}`).then((a) => a.data));
  return artifactCache.get(id);
}
export function clearArtifacts() { artifactCache.clear(); }

function meshCard(title, options, { markers = () => [], sub, height = 360 } = {}) {
  // options: [{ id, field, label, kind, unit, note }]
  const st = { i: 0 };
  const body = h("div", { class: "mesh-body" });
  const pick = h("select", { class: "field-pick", "aria-label": "surface field", onchange: (e) => { st.i = +e.target.value; draw(); } },
    options.map((o, i) => h("option", { value: i }, o.label)));
  async function draw() {
    const o = options[st.i];
    mount(body, h("div", { class: "loading" }, "Loading surface…"));
    try {
      const data = await artifact(o.id);
      mount(body,
        o.note ? h("div", { class: `callout ${o.simulation ? "tone-sim" : "tone-info"}` }, icon(o.simulation ? "cube" : "info", 14), h("span", o.note)) : null,
        meshViewer(data, { field: o.field, kind: o.kind, unit: o.unit, fieldLabel: o.label, title: data.title || title, markers: markers(data, o), height, yaw: o.yaw ?? 0.55, pitch: o.pitch ?? -0.55 }),
        h("p", { class: "chart-note" }, labelChip(data.label), ` ${data.title || ""}`));
    } catch (e) { mount(body, empty(errorText(e))); }
  }
  draw();
  return card(title, { icon: "cube", sub, actions: options.length > 1 ? pick : null }, body);
}

function nearestZ(data, x, y) {
  let best = 0, bd = Infinity;
  for (const v of data.vertices) { const d = (v[0] - x) ** 2 + (v[1] - y) ** 2; if (d < bd) { bd = d; best = v[2]; } }
  return best;
}

// =============================================================================================
// R3 · Digital twin (lower-eyelid reconstruction)
// =============================================================================================
export function renderR3(ctx) {
  const out = (ctx.results.outputs || {}).R3 || {};
  const geo = out.geometry, sim = out.simulate, sens = out.sensitivity, cal = out.calibrate;
  if (!geo) return empty("The digital-twin specialist has not built the surface yet.", "cube");
  const thr = (ctx.meta.thresholds || {}).ectropion_review_mm || 1.5;
  const options = [{ id: geo.mesh_artifact, field: "height_mm", label: "Pre-operative surface · height", kind: "sequential", unit: "mm" }];
  for (const r of (sim && sim.results) || []) {
    options.push({ id: r.mesh_artifact, field: "strain", label: `Scenario ${r.scenario} · strain`, kind: "sequential", unit: "", simulation: true, note: `Simulation of scenario ${r.scenario}: ${r.name}. Didactic membrane model, not a prediction.` });
    options.push({ id: r.mesh_artifact, field: "vertical_mm", label: `Scenario ${r.scenario} · vertical shift`, kind: "diverging", unit: "mm", simulation: true, note: `Signed vertical displacement for scenario ${r.scenario} (negative = downward).` });
  }
  if (sim && sim.difference_artifact) options.push({ id: sim.difference_artifact, field: "strain_B_minus_A", label: "Strain difference B − A", kind: "diverging", unit: "", simulation: true, note: "Red: more strain under B; blue: more under A." });
  if (cal && cal.error_artifact) options.push({ id: cal.error_artifact, field: "error_mm", label: "Prediction error vs observed scan", kind: "sequential", unit: "mm", note: `Compared with the observed post-operative scan after the prediction was locked (${cal.lock_id}).` });
  const markers = (data) => {
    const m = [];
    for (const [k, p] of Object.entries(geo.landmarks || {})) m.push({ p: [p[0], p[1], nearestZ(data, p[0], p[1])], label: humanize(k) });
    if (geo.planned_excision) { const c = geo.planned_excision.center; m.push({ p: [c[0], c[1], nearestZ(data, c[0], c[1])], label: "excision" }); }
    return m;
  };
  const mesh = meshCard("Surface fields", options, { markers, sub: `${geo.nodes} nodes · ${geo.triangles} triangles · ${geo.units}` });

  const scen = ((sim && sim.results) || []).map((r) => ({
    label: `${r.scenario} · ${r.name.split(" (")[0]}`, value: r.lid_margin_down_mm, slot: r.ectropion_flag ? 2 : 1,
    text: `${fmtNum(r.lid_margin_down_mm, 2)} mm${r.ectropion_flag ? " ▲" : ""}`,
    tip: [{ k: "lid margin down", v: `${fmtNum(r.lid_margin_down_mm, 2)} mm` }, { k: "max strain", v: fmtNum(r.max_strain, 3) }, { k: "converged", v: `${r.converged ? "yes" : "no"} · ${r.iterations} iterations` }, { k: "tension vector", v: r.tension_vector.map((v) => fmtNum(v, 2)).join(", ") }],
  }));
  const scenBlock = scen.length ? chartBlock({
    title: "Lower-lid margin displacement", sub: `Dashed line: review flag above ${thr} mm (risk of ectropion)`,
    chart: hbars(scen, { ref: thr, refLabel: `${thr} mm`, fmt: (v) => fmtNum(v, 1) }),
    tableCols: [{ label: "Scenario", key: "label" }, { label: "Lid margin down (mm)", get: (r) => fmtNum(r.value, 2), num: true }, { label: "Review flag", get: (r) => (r.slot === 2 ? "yes" : "no") }],
    tableRows: scen,
    legendItems: [{ slot: 1, label: "below review threshold" }, { slot: 2, label: "▲ above review threshold" }],
  }) : null;

  const sensBlocks = ((sens && sens.scenarios) || []).map((sc) => {
    const lax = [...new Set(sc.runs.map((r) => r.lid_laxity))].sort((a, b) => a - b);
    const rad = [...new Set(sc.runs.map((r) => r.defect_radius))].sort((a, b) => a - b);
    const get = (l, d) => sc.runs.find((r) => r.lid_laxity === l && r.defect_radius === d);
    return h("div", { class: "sens" }, h("h4", { class: "sec" }, `Scenario ${sc.scenario}`),
      heatGrid({ rows: lax, cols: rad, value: (l, d) => (get(l, d) || {}).lid_margin_down_mm, flag: (l, d) => (get(l, d) || {}).ectropion_flag,
        fmt: (v) => fmtNum(v, 2), rowLabel: (l) => `laxity ${l}`, colLabel: (d) => `r ${d} mm`, vmin: 0,
        vmax: Math.max(...((sens && sens.scenarios) || []).flatMap((x) => x.runs.map((r) => r.lid_margin_down_mm))), title: `sensitivity scenario ${sc.scenario}` }));
  });

  const calBlock = cal ? h("div", {},
    h("div", { class: "row gap" }, h("span", { class: `mini-status tone-${cal.within_tolerance ? "good" : "critical"}` }, icon(cal.within_tolerance ? "check" : "alert", 11), cal.within_tolerance ? "within tolerance" : "outside tolerance"),
      h("span", { class: `mini-status tone-${cal.lock_verified ? "good" : "critical"}` }, icon("lock", 11), cal.lock_verified ? "prediction lock verified" : "lock mismatch")),
    Object.entries(cal.checks || {}).map(([k, c]) => bullet(humanize(k), c.value, c.limit, { unit: " mm", ok: c.ok })),
    h("p", { class: "chart-note" }, `Scenario ${cal.scenario} vs ${cal.observed_ref} · 95th-percentile error ${fmtNum(cal.error_p95_mm, 2)} mm · lock ${cal.lock_id}`)) : null;

  return h("div", { class: "route-grid" },
    h("div", { class: "col-main" }, mesh,
      sim ? card("Assumptions", { icon: "info" }, h("ul", { class: "bullets" }, (sim.assumptions || []).map((a) => h("li", a))),
        sim.prediction_lock ? h("p", { class: "chart-note" }, `Prediction locked at ${fmtTime(sim.prediction_lock.locked_at, { date: true })} before the observed scan was opened · ${sim.prediction_lock.lock_id}`) : null) : null),
    h("div", { class: "col-side" },
      scenBlock ? card("Scenario comparison", { icon: "chart" }, scenBlock) : null,
      sensBlocks.length ? card("Sensitivity", { icon: "grid", sub: "Lid margin displacement (mm) across lid laxity × defect radius" }, h("div", { class: "sens-row" }, sensBlocks)) : null,
      calBlock ? card("Calibration against the observed result", { icon: "check" }, calBlock) : null));
}

// =============================================================================================
// R4 · Facial motion
// =============================================================================================
export function renderR4(ctx) {
  const out = (ctx.results.outputs || {}).R4 || {};
  const measures = Object.entries(out).filter(([k]) => k.startsWith("measure:")).map(([, v]) => v);
  const segs = Object.fromEntries(Object.entries(out).filter(([k]) => k.startsWith("segment:")).map(([k, v]) => [k.slice(8), v]));
  if (!measures.length) return empty("No facial-motion measurements yet.", "pulse");
  // One y-scale for every task, so a task with no movement reads as flat rather than being
  // stretched until its noise looks like motion.
  const yMax = Math.max(0.05, ...measures.flatMap((m) => [m.peak ? m.peak.R : 0, m.peak ? m.peak.L : 0, m.noise_floor || 0])) * 1.15;
  return h("div", { class: "stack" }, measures.map((m) => motionCard(ctx, m, segs[m.ref] || {}, yMax)));
}

function motionCard(ctx, m, seg, yMax) {
  const fps = seg.fps || 30;
  const frameImg = h("img", { class: "frame-img", alt: `${m.task} video frame` });
  const frameCap = h("figcaption", {});
  let shown = -1;
  const showFrame = (i, why = "") => {
    if (i === shown) return;
    shown = i;
    api.blob(`/v1/assets/${m.ref}.svg?frame=${i}`).then((u) => { if (u && shown === i) frameImg.src = u; });
    frameCap.textContent = `frame ${i} · t = ${fmtNum(i / fps, 2)} s${why ? " · " + why : ""}`;
  };
  const key = (seg.phases && seg.phases.key_frames) || {};
  showFrame(key.peak ?? key.baseline ?? 0, key.peak !== undefined ? "peak" : "");
  const chartHost = h("div", {}, h("div", { class: "loading" }, "Loading trajectory…"));
  if (m.trajectory_artifact) {
    artifact(m.trajectory_artifact).then((series) => {
      const pts = series.points || [];
      const phases = series.phases || {};
      const xb = ["baseline", "onset", "peak", "return"].filter((p) => phases[p]).map((p) => ({ x0: phases[p][0], x1: phases[p][1], label: p, cls: p === "peak" ? "peak" : "" }));
      const chart = lineChart({
        series: [
          { name: "Right", slot: 1, points: pts.map((p) => ({ x: p.t, y: p.R })) },
          { name: "Left", slot: 2, points: pts.map((p) => ({ x: p.t, y: p.L })) },
        ],
        x: { type: "linear", label: "time (s)", fmt: (v) => fmtNum(v, 1), tipFmt: (v) => `t = ${fmtNum(v, 2)} s` },
        y: { zero: true, floor: 0, max: yMax, fmt: (v) => fmtNum(v, 2) },
        bands: [{ y0: 0, y1: series.noise_floor, label: "noise floor" }],
        xbands: xb, height: 230, markers: false, aria: `${m.task} displacement over time`,
        onHover: (t) => { if (t !== null) showFrame(Math.round(t * fps)); },
      });
      mount(chartHost, chartBlock({
        title: "Displacement trajectory", sub: "Normalised by intercanthal distance; head motion removed; gaps are excluded frames; same scale for every task",
        chart, legendItems: [{ slot: 1, label: "Right" }, { slot: 2, label: "Left" }, { band: true, slot: 0, label: "noise floor" }],
        tableCols: [{ label: "t (s)", get: (p) => fmtNum(p.t, 2), num: true }, { label: "Right", get: (p) => (p.R === null ? "excluded" : fmtNum(p.R, 3)), num: true }, { label: "Left", get: (p) => (p.L === null ? "excluded" : fmtNum(p.L, 3)), num: true }],
        tableRows: pts.filter((_, i) => i % 3 === 0),
        note: "Hover the chart to scrub the video frame.",
      }));
    }).catch((e) => mount(chartHost, empty(errorText(e))));
  }
  const ok = m.status === "ok";
  const tiles = ok ? [
    statTile("Peak · right", fmtNum(m.peak.R, 3), { note: "× intercanthal distance" }),
    statTile("Peak · left", fmtNum(m.peak.L, 3), { note: "× intercanthal distance" }),
    statTile("Asymmetry index", fmtNum(m.asymmetry_index, 2), { note: "|R − L| ÷ max(R, L)" }),
  ] : [statTile("Status", "unmeasurable", { note: m.reason || humanize(m.status), iconName: "info" })];
  const excl = (m.excluded_frames || []);
  return card(`${humanize(m.task)} · ${m.ref}`, { icon: "pulse", sub: `${seg.n_frames || "?"} frames at ${fps} fps · noise floor ${fmtNum(m.noise_floor, 3)}` },
    h("div", { class: "motion-grid" },
      h("div", {}, h("div", { class: "tiles" }, tiles), chartHost),
      h("figure", { class: "frame" }, frameImg, frameCap,
        h("p", { class: "small muted" }, `Head motion removed: up to ${fmtNum(m.head_motion_removed.max_rotation_deg, 1)}° rotation, ${fmtNum(m.head_motion_removed.max_translation_px, 0)} px translation.`),
        excl.length ? h("p", { class: "small muted" }, `Excluded: ${summarizeExcluded(excl)}.`) : null)));
}

function summarizeExcluded(ex) {
  const by = {};
  for (const e of ex) (by[e.reason] = by[e.reason] || []).push(e.i);
  return Object.entries(by).map(([r, is]) => `${is.length} ${r.replace(/ frames?$/, "")} frame${is.length > 1 ? "s" : ""} (${is[0]}–${is[is.length - 1]})`).join(", ");
}

// =============================================================================================
// R5 · Breast reconstruction
// =============================================================================================
export function renderR5(ctx) {
  const out = (ctx.results.outputs || {}).R5 || {};
  const surf = out.surface, sim = out.simulate;
  if (!surf) return empty("No surface analysis yet.", "cube");
  const options = [];
  if (surf.mesh_artifact) {
    options.push({ id: surf.mesh_artifact, field: "symmetry_mm", label: "Mirror symmetry (measured)", kind: "diverging", unit: "mm", note: "Signed distance to the mirrored opposite side: red = this side projects more, blue = less.", pitch: -0.15 });
    options.push({ id: surf.mesh_artifact, field: "breast_height_mm", label: "Breast height above chest wall", kind: "sequential", unit: "mm", pitch: -0.15 });
  }
  if (sim && sim.mesh_artifact) options.push({ id: sim.mesh_artifact, field: "symmetry_mm", label: "Simulation · symmetry after change", kind: "diverging", unit: "mm", simulation: true, note: sim.disclaimer, pitch: -0.15 });
  const nip = surf.nipples || {};
  const mesh = options.length ? meshCard("Torso surface", options, { markers: () => Object.entries(nip).map(([k, p]) => ({ p, label: `nipple ${k}` })), sub: `inter-nipple distance ${fmtNum(surf.inter_nipple_distance, 0)} mm · ${surf.nipple_source}`, height: 380 }) : null;

  const sides = surf.sides || {};
  const vol = Object.entries(sides).map(([k, sd]) => ({ side: k, ...sd }));
  const allC = vol.flatMap((v) => v.volume_candidates_ml || []);
  const vmin = Math.min(...allC), vmax = Math.max(...allC);
  const volStrip = h("div", { class: "vol-strip" }, vol.map((v) => {
    const xs = scale(vmin * 0.92, vmax * 1.04, 0, 100);
    return h("div", { class: "vol-row" },
      h("span", { class: "vol-side" }, v.side === "R" ? "Right" : "Left"),
      h("div", { class: "vol-track" },
        (v.volume_candidates_ml || []).map((c) => h("i", { class: `vol-dot ${v.boundary_stable ? "stable" : "unstable"}`, style: { left: `${xs(c)}%` }, title: `${fmtNum(c, 0)} mL at one fold threshold` })),
        v.volume_ml ? h("b", { class: "vol-mark", style: { left: `${xs(v.volume_ml)}%` } }) : null),
      h("span", { class: "vol-val" }, v.volume_ml ? `${fmtNum(v.volume_ml, 0)} mL` : "withheld"));
  }), h("p", { class: "chart-note" }, "Dots: volume at each inframammary-fold threshold. A wide spread means the boundary is unstable, so the volume is withheld."));
  const tiles = vol.map((v) => statTile(`${v.side === "R" ? "Right" : "Left"} breast`, v.volume_ml ? `${fmtNum(v.volume_ml, 0)}` : "withheld",
    { unit: v.volume_ml ? " mL" : "", note: v.volume_ml ? `boundary spread ${fmtNum(v.boundary_spread * 100, 1)}% · projection ${fmtNum(v.projection_mm, 1)} mm` : `${v.volume_withheld_reason} · projection ${fmtNum(v.projection_mm, 1)} mm` }));

  const simBlock = sim ? h("div", {},
    h("div", { class: "callout tone-sim" }, icon("cube", 14), h("span", sim.disclaimer)),
    hbars([
      { label: "Before (measured)", value: sim.before.projection_ratio_L_to_R, slot: 1, text: fmtNum(sim.before.projection_ratio_L_to_R, 3) },
      { label: `After (simulated ${fmtNum(sim.synthetic_volume_ml, 0)} mL)`, value: sim.after.projection_ratio_L_to_R, slot: 2, text: fmtNum(sim.after.projection_ratio_L_to_R, 3) },
    ], { max: 1.1, ref: 1, refLabel: "symmetric (1.0)", fmt: (v) => fmtNum(v, 1) }),
    h("p", { class: "chart-note" }, (() => {
      // Symmetry RMS changes little when projection is matched but the shapes still differ, so show enough digits
      // and the relative change rather than two identical-looking rounded numbers.
      const b = sim.before.symmetry_rms_rel, a = sim.after.symmetry_rms_rel;
      const pct = b ? ((a - b) / b) * 100 : null;
      return `Projection ratio left ÷ right · ${humanize(sim.scenario.type)}, ${sim.scenario.side} side · shape-symmetry RMS ${fmtNum(b, 4)} → ${fmtNum(a, 4)}`
        + (pct === null ? "" : ` (${pct > 0 ? "+" : pct < 0 ? "−" : ""}${fmtNum(Math.abs(pct), 1)} %)`);
    })())) : null;

  return h("div", { class: "route-grid" },
    h("div", { class: "col-main" }, mesh),
    h("div", { class: "col-side" },
      card("Volumes", { icon: "ruler", sub: "Withheld when the fold boundary is unstable" }, h("div", { class: "tiles" }, tiles), volStrip),
      simBlock ? card("Constrained simulation", { icon: "cube" }, simBlock) : null,
      out.prom ? card("BREAST-Q", { icon: "user", sub: "Reported separately from surface measures" }, promBars(out.prom, { scaleMax: 100 })) : null));
}

// =============================================================================================
// R6 · Evidence and education
// =============================================================================================
export function renderR6(ctx) {
  const out = (ctx.results.outputs || {}).R6 || {};
  const blocks = [h("p", { class: "callout tone-warning" }, "The demonstration passages below are synthetic. The PubMed references are separate reading material, not support for case-specific recommendations.")];
  if (out.tutor) blocks.push(tutorCard(ctx, out.tutor));
  if (out.search) blocks.push(evidenceBoard(out.search, out.exceptions));
  if (out.kg && (out.kg.edges || []).length) blocks.push(card("Knowledge graph", { icon: "graph", sub: `Relations around “${humanize(out.kg.concept)}” from reviewed passages` }, kgGraph(out.kg)));
  const references = [
    ["28145823", "Rhinoplasty guideline · history, expectations and outcomes"],
    ["28880988", "SCHNOS · functional and cosmetic domains"],
    ["20613605", "Free flap monitoring · clinical protocol"]
  ];
  blocks.push(card("Source reading", { icon: "book", sub: "Independent PubMed records · verify applicability" },
    h("ul", references.map(([pmid, label]) => h("li", h("a", {
      href: "https://pubmed.ncbi.nlm.nih.gov/" + pmid + "/", rel: "noopener noreferrer", target: "_blank"
    }, label + " · PMID " + pmid))))));
  return h("div", { class: "stack" }, blocks);
}

const STANCE = {
  supports: { text: "Supports", icon: "check", slot: 3 },
  contradicts: { text: "Limits or contradicts", icon: "alert", slot: 2 },
  insufficient: { text: "Insufficient", icon: "question", slot: 0 },
};

export function evidenceCard(p) {
  const st = STANCE[p.stance] || STANCE.insufficient;
  return h("article", { class: `ev-card stance-${p.stance}` },
    h("header", {},
      h("span", { class: `stance s${st.slot}` }, icon(st.icon, 12), st.text),
      h("span", { class: "badge" }, humanize(p.quality)),
      h("span", { class: "badge" }, p.index),
      p.lang && p.lang !== "en" ? h("span", { class: "badge" }, p.lang.toUpperCase()) : null,
      p.review_status && p.review_status !== "reviewed" ? h("span", { class: "badge warn" }, humanize(p.review_status)) : null),
    h("h4", p.title),
    h("div", { class: "locator" }, `${p.locator} · v${p.version} · released ${fmtDate(p.released_at)}`),
    h("blockquote", p.excerpt),
    h("footer", {},
      h("span", p.applicability),
      p.ranks ? h("span", { class: "muted" }, `keyword #${p.ranks.keyword ?? "–"} · vector #${p.ranks.vector ?? "–"} · RRF ${fmtNum(p.rrf, 4)}`) : null,
      p.note ? h("span", { class: "muted" }, p.note) : null));
}

function evidenceBoard(search, exceptions) {
  const contrary = [...(search.contrary || []), ...((exceptions && exceptions.contrary) || [])];
  const seen = new Set();
  const dedupe = (arr) => arr.filter((p) => (seen.has(p.passage_id) ? false : (seen.add(p.passage_id), true)));
  const cols = [
    ["Supporting", dedupe(search.supporting || []), "supports"],
    ["Limits and contrary", dedupe(contrary), "contradicts"],
    ["Insufficient for the question", dedupe(search.insufficient || []), "insufficient"],
  ];
  const stt = search.stats || {};
  const pipeline = h("div", { class: "rag-pipe" },
    [["keyword (BM25)", stt.keyword_hits], ["vector", stt.vector_hits], ["fused (RRF k=" + (stt.rrf_k ?? 60) + ")", (search.attempts || [{}])[0].fused], ["reranked", stt.reranked], ["returned", stt.returned]]
      .map(([k, v], i) => [i ? h("span", { class: "arrow" }, "→") : null, h("span", { class: "pipe-step" }, h("b", v ?? "–"), k)]));
  return card("Evidence", { icon: "book", sub: `“${search.final_query}”` },
    pipeline,
    (search.rewrites || []).length ? h("p", { class: "small muted" }, `Rewrites: ${search.rewrites.map((r) => `“${r.query || r}”`).join(" → ")}`) : null,
    (search.missing || []).length ? h("div", { class: "callout tone-warning" }, icon("question", 14), h("span", `Missing evidence: ${search.missing.map((m) => m.message || m.text || m).join("; ")}`)) : null,
    (search.untrusted || []).length ? h("div", { class: "callout tone-warning" }, icon("shield", 14), h("span", `${search.untrusted.length} passage(s) contained instructions and were treated as untrusted text.`)) : null,
    h("div", { class: "ev-board" }, cols.map(([t, arr, k]) => h("div", { class: "ev-col" },
      h("h4", { class: "sec" }, h("i", { class: `sw s${STANCE[k].slot}` }), `${t} · ${arr.length}`),
      arr.length ? arr.map(evidenceCard) : h("p", { class: "muted small" }, "None.")))),
    (search.excluded || []).length ? h("details", { class: "excluded" }, h("summary", `${search.excluded.length} passage(s) excluded`),
      h("ul", search.excluded.map((e) => h("li", `${e.passage_id}: ${humanize(e.reason)}`)))) : null);
}

const REL = {
  supports: { slot: 3, dash: "" }, conflicts_with: { slot: 8, dash: "6 4" }, excludes: { slot: 2, dash: "2 3" },
  assesses: { slot: 1, dash: "" }, applies_to: { slot: 7, dash: "" }, supersedes: { slot: 0, dash: "4 2" },
};

export function kgGraph(kg) {
  const host = h("div", { class: "kg" });
  const draw = () => {
    const W = Math.max(320, host.clientWidth || 600), H = 300;
    const nodes = [...new Set([kg.concept, ...kg.edges.flatMap((e) => [e.source, e.target])])];
    const pos = { [kg.concept]: [W / 2, H / 2] };
    const others = nodes.filter((n) => n !== kg.concept);
    const R = Math.min(W * 0.36, 120 + others.length * 6);
    others.forEach((n, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, others.length);
      pos[n] = [W / 2 + R * Math.cos(a) * 1.25, H / 2 + Math.min(R, H * 0.36) * Math.sin(a)];
    });
    const svg = s("svg", { class: "chart kg-svg", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "knowledge graph" });
    svg.appendChild(s("defs", Object.entries(REL).map(([k, r]) => s("marker", { id: `arr-${k}`, viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
      s("path", { d: "M0,0 L8,4 L0,8 z", class: `kg-arrow s${r.slot}` })))));
    for (const e of kg.edges) {
      const a = pos[e.source], b = pos[e.target];
      if (!a || !b) continue;
      const r = REL[e.relation] || REL.supersedes;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      const g = s("g", { class: "kg-edge" });
      g.appendChild(s("line", { class: `kg-line s${r.slot}`, x1: a[0], y1: a[1], x2: b[0] - (b[0] - a[0]) * 0.12, y2: b[1] - (b[1] - a[1]) * 0.12, "stroke-dasharray": r.dash, "marker-end": `url(#arr-${e.relation})` }));
      g.appendChild(s("text", { class: "kg-rel", x: mx, y: my - 4, "text-anchor": "middle" }, humanize(e.relation)));
      g.appendChild(s("line", { class: "kg-hit", x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
      g.addEventListener("mousemove", (evt) => tip(evt, [{ k: "relation", v: humanize(e.relation) }, { k: "conditions", v: e.conditions || "—" }, { k: "source", v: `${e.passage_id} (${e.review_status})` }], `${humanize(e.source)} → ${humanize(e.target)}`));
      g.addEventListener("mouseleave", hideTip);
      svg.appendChild(g);
    }
    for (const n of nodes) {
      const [x, y] = pos[n];
      const label = humanize(n);
      const w = Math.max(60, label.length * 6.6 + 18);
      svg.appendChild(s("g", { class: `kg-node ${n === kg.concept ? "center" : ""}` },
        s("rect", { x: x - w / 2, y: y - 13, width: w, height: 26, rx: 13 }),
        s("text", { x, y: y + 4, "text-anchor": "middle" }, label)));
    }
    host.replaceChildren(svg, legend([...new Set(kg.edges.map((e) => e.relation))].map((k) => ({ slot: (REL[k] || REL.supersedes).slot, label: humanize(k), dash: !!(REL[k] || {}).dash }))));
  };
  new ResizeObserver(() => requestAnimationFrame(draw)).observe(host);
  return host;
}

function tutorCard(ctx, t) {
  const canAttempt = ctx.me.role === "trainee" && ctx.run.state === "NEED_INPUT";
  const input = h("textarea", { rows: 3, placeholder: "Your answer — what would you ask or check, and why?" });
  return card(`Teaching case · ${t.section}`, { icon: "book", sub: `${t.case_ref} · stage ${t.stage}` },
    h("p", { class: "lead" }, t.material),
    h("div", { class: "callout tone-info" }, icon("question", 14), h("span", h("strong", "Task: "), t.task)),
    t.feedback ? h("div", { class: `callout tone-${t.feedback.complete ? "good" : "warning"}` }, icon(t.feedback.complete ? "check" : "info", 14),
      h("div", {}, h("strong", t.feedback.complete ? "Complete" : "Not yet complete"), h("p", t.feedback.text || ""),
        (t.feedback.missed || []).length ? h("p", { class: "small" }, `Consider: ${t.feedback.missed.join(", ")}`) : null)) : null,
    canAttempt ? h("div", { class: "attempt" }, input, h("button", { type: "button", class: "primary", onclick: async () => {
      if (!input.value.trim()) return;
      try { await ctx.postEvents([{ type: "trainee_action", payload: { stage: t.stage, attempt: input.value.trim() } }]); toast("Attempt recorded.", "good"); }
      catch (e) { toast(errorText(e), "critical"); }
    } }, icon("send", 13), "Submit attempt"))
      : h("p", { class: "small muted" }, ctx.me.role === "trainee" ? "This stage is not open for an attempt right now."
        : "Waiting for the trainee's attempt. It appears here with the tutor's feedback; later stages unlock when this one is complete."),
    h("p", { class: "chart-note" }, `Sources: ${(t.citations || []).map((c) => c.locator).join("; ")} · later stages stay locked until this one is complete.`));
}

// =============================================================================================
// R7 · Aesthetic preview
// =============================================================================================
const PREVIEW_PARAM_NAMES = { alar_width: "Alar width", tip_y: "Tip height", tip_dev: "Tip deviation" };

// Before anything is generated: the proposed outline, the features it may not cover, and the
// parameter limits. Clinicians can drag the corners; confirming sends the outline with the answer.
function regionEditor(ctx, prop, gap, qcItems) {
  const ref = (prop && prop.ref) || (gap && gap.ref) || (qcItems[0] || {}).ref;
  if (!ref) return empty("No frontal photograph on file for a preview.", "image");
  const canEdit = ctx.isClinician && gap && gap.status === "asked";
  const base = prop ? prop.polygon.map((p) => [...p]) : null;
  const st = { poly: base ? base.map((p) => [...p]) : null, moved: false };
  const [IW, IH] = (prop && prop.image_size) || [IMG_W, IMG_H];
  const holder = h("div", { class: "region-stage" });
  const pad = 70;
  const crop = () => {
    const pts = [...(st.poly || []), ...((prop && prop.protected) || []).map((x) => x.point)].filter(Boolean);
    if (!pts.length) return `0 0 ${IW} ${IH}`;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.max(0, Math.min(...xs) - pad), y0 = Math.max(0, Math.min(...ys) - pad);
    const x1 = Math.min(IW, Math.max(...xs) + pad), y1 = Math.min(IH, Math.max(...ys) + pad);
    return `${x0} ${y0} ${x1 - x0} ${y1 - y0}`;
  };
  const inside = (p, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const status = h("div", { class: "region-status" });
  function check() {
    if (!st.poly || !prop) return { ok: true, covered: [], missing: [] };
    const covered = (prop.protected || []).filter((x) => inside(x.point, st.poly)).map((x) => x.name);
    const missing = (prop.required || []).filter((x) => !inside(x.point, st.poly)).map((x) => x.name);
    return { ok: !covered.length && !missing.length, covered, missing };
  }
  function renderStatus() {
    const c = check();
    mount(status, c.ok
      ? h("div", { class: "callout tone-good" }, icon("check", 14), h("span", st.moved ? "Adjusted outline covers the nose only. Confirming sends this outline." : "Proposed outline covers the nose only."))
      : h("div", { class: "callout tone-warning" }, icon("alert", 14), h("span", [
        c.covered.length ? `Covers protected features: ${c.covered.join(", ")}.` : "",
        c.missing.length ? ` Leaves out: ${c.missing.join(", ")}.` : "",
        " The system will refuse this outline and ask again."].join(" ").trim())));
  }
  function draw() {
    const vb = crop();
    const k = Number(vb.split(" ")[2]) / 420;
    const svg = s("svg", { class: "stage-svg region-svg", viewBox: vb, preserveAspectRatio: "xMidYMid meet", role: "img",
      "aria-label": "Frontal photograph with the proposed preview outline" });
    svg.appendChild(svgImage(`/v1/assets/${ref}.svg`, { width: IW, height: IH }));
    if (prop) {
      for (const x of prop.protected || []) {
        const g = s("g", { class: "prot-pt" }, s("circle", { cx: x.point[0], cy: x.point[1], r: 3.2 * k, "stroke-width": 1.5 * k }));
        g.addEventListener("mousemove", (evt) => tip(evt, [{ k: "protected", v: "must stay unchanged" }], x.name));
        g.addEventListener("mouseleave", hideTip);
        svg.appendChild(g);
      }
    }
    if (st.poly) {
      const ok = check().ok;
      const poly = s("polygon", { class: `region-poly ${ok ? "" : "bad"}`, points: st.poly.map((p) => p.join(",")).join(" ") });
      svg.appendChild(poly);
      st.poly.forEach((p, i) => {
        const hnd = s("circle", { class: `region-handle ${canEdit ? "editable" : ""}`, cx: p[0], cy: p[1], r: (canEdit ? 6 : 3.5) * k, "stroke-width": 2 * k, tabindex: canEdit ? "0" : null,
          "aria-label": `outline corner ${i + 1}` });
        if (canEdit) {
          hnd.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            svg.setPointerCapture(e.pointerId);
            const move = (ev) => {
              const q = svgPoint(svg, ev);
              st.poly[i] = [Math.max(0, Math.min(IW, Math.round(q.x * 10) / 10)), Math.max(0, Math.min(IH, Math.round(q.y * 10) / 10))];
              st.moved = true;
              hnd.setAttribute("cx", st.poly[i][0]); hnd.setAttribute("cy", st.poly[i][1]);
              poly.setAttribute("points", st.poly.map((pp) => pp.join(",")).join(" "));
              poly.classList.toggle("bad", !check().ok);
              renderStatus();
            };
            const up = () => { svg.removeEventListener("pointermove", move); svg.removeEventListener("pointerup", up); renderActions(); };
            svg.addEventListener("pointermove", move);
            svg.addEventListener("pointerup", up);
          });
        }
        svg.appendChild(hnd);
      });
    }
    mount(holder, svg);
  }
  const actions = h("div", { class: "region-actions" });
  function renderActions() {
    if (!canEdit) { mount(actions, gap && gap.status === "asked" ? h("p", { class: "small muted" }, "A surgeon or follow-up clinician confirms the outline.") : null); return; }
    mount(actions,
      st.moved ? h("button", { type: "button", class: "ghost small", onclick: () => { st.poly = base.map((p) => [...p]); st.moved = false; draw(); renderStatus(); renderActions(); } }, icon("undo", 13), "Reset to proposal") : null,
      h("button", { type: "button", class: "primary small", onclick: async (e) => {
        e.target.disabled = true;
        const payload = { ref, region: (prop && prop.region) || "nose" };
        if (st.moved) payload.polygon = st.poly;
        try {
          await ctx.postEvents([{ type: "region_confirm", payload }]);
          toast(st.moved ? "Adjusted outline confirmed." : "Outline confirmed.", "good");
        } catch (err) { toast(errorText(err), "critical"); e.target.disabled = false; }
      } }, icon("check", 13), st.moved ? "Confirm adjusted outline" : "Confirm outline"));
  }
  draw(); renderStatus(); renderActions();
  const limits = prop ? Object.entries(prop.parameter_limits || {}).map(([k, v]) => [PREVIEW_PARAM_NAMES[k] || humanize(k),
    v.min === null || v.min === undefined ? (v.note || `at most ${signed(v.max, 0)} px`) : `${signed(v.min, 0)} to ${signed(v.max, 0)} px`]) : [];
  return h("div", { class: "route-grid" },
    h("div", { class: "col-main" },
      card("Preview outline", { icon: "image", sub: "Nothing is generated until a clinician confirms the outline" },
        gap && gap.status === "asked" ? h("div", { class: `callout ${/^The adjusted outline/.test(gap.text) ? "tone-warning" : "tone-info"}` }, icon("question", 14), h("span", gap.text)) : null,
        holder, status, actions,
        h("p", { class: "chart-note" }, canEdit ? "Drag the corners to adjust. Grey points are protected features; hover for names." : "Grey points are protected features; hover for names."))),
    h("div", { class: "col-side" },
      card("Before generation", { icon: "shield", sub: "What the generator may change" },
        prop ? kv([["Region", humanize(prop.region)], ...limits, ["Protected", `${(prop.protected || []).length} features stay unchanged`]]) : empty("Waiting for photo checks."),
        h("ul", { class: "plain-list" },
          h("li", "Variants change only parameters inside the confirmed outline."),
          h("li", "An independent check compares protected features pixel by pixel and withholds any variant that moved them."),
          h("li", "Every preview carries a visible “synthetic preview” label and is never stored as a measurement."),
          h("li", "A risk flag or consent withdrawal cancels pending work and suppresses previews.")))));
}

export function renderR7(ctx) {
  const out = (ctx.results.outputs || {}).R7 || {};
  const gen = out.generate, rev = out.review;
  const gap = Object.values(ctx.run.gaps || {}).find((g) => g.type === "region_confirm");
  if (!gen) {
    const askedGap = Object.values(ctx.run.gaps || {}).find((g) => g.type === "region_confirm" && g.status === "asked") || gap;
    return h("div", { class: "stack" }, regionEditor(ctx, out.region, askedGap, (out.qc || {}).items || []), r7Studio());
  }
  if (gen.purged) return empty("Consent was withdrawn; stored previews were deleted.", "lock");
  const reviews = Object.fromEntries(((rev || {}).reviews || []).map((r) => [r.variant_id, r]));
  const region = gen.region || {};
  const orig = s("svg", { class: "preview-svg", viewBox: `0 0 ${IMG_W} ${IMG_H}`, role: "img", "aria-label": "original photograph with confirmed region" },
    svgImage(`/v1/assets/${gen.ref}.svg`),
    region.polygon ? s("polygon", { class: "region-poly", points: region.polygon.map((p) => p.join(",")).join(" ") }) : null);
  const cards = gen.variants.map((v) => {
    const r = reviews[v.variant_id] || {};
    const img = h("img", { alt: `${v.variant_id} preview`, draggable: "false" });
    const prevPath = `/v1/runs/${ctx.run.run_id}/previews/${v.variant_id}.svg`;
    const origPath = `/v1/assets/${gen.ref}.svg`;
    api.blob(prevPath).then((u) => { if (u) img.src = u; });
    const showOrig = async (on) => { const u = await api.blob(on ? origPath : prevPath); if (u) img.src = u; };
    const hold = h("button", { type: "button", class: "ghost tiny hold", title: "Press and hold to see the original",
      onpointerdown: () => showOrig(true), onpointerup: () => showOrig(false), onpointerleave: () => showOrig(false),
      onkeydown: (e) => { if (e.key === " " || e.key === "Enter") showOrig(true); }, onkeyup: () => showOrig(false) }, icon("eye", 13), "Hold for original");
    return h("article", { class: `preview-card ${r.approved === false ? "suppressed" : ""}` },
      h("div", { class: "preview-img" }, img),
      h("header", {},
        r.approved === false
          ? h("span", { class: "mini-status tone-critical" }, icon("x", 11), "Suppressed by reviewer")
          : h("span", { class: "mini-status tone-good" }, icon("check", 11), "Passed pixel-protection check"),
        hold),
      r.approved === false ? h("ul", { class: "reasons" }, (r.reasons || []).map((x) => h("li", x))) : null,
      table([{ label: "Parameter", get: (d) => humanize(d[0]) }, { label: "Change (px)", get: (d) => signed(d[1], 2), num: true }], Object.entries(v.delta || {}), { dense: true }),
      h("p", { class: "small muted" }, `${v.variant_id} · seed ${v.seed} · protected landmarks checked: ${r.protected_landmarks_checked ?? "–"} (max deviation ${fmtNum(r.protected_max_dev_px, 1)} px)`));
  });
  return h("div", { class: "stack" },
    card("Labelled previews", { icon: "image", sub: `${(rev || {}).approved_count ?? "?"} of ${gen.variants.length} passed review · every image carries “${gen.visible_label}”` },
      h("div", { class: "preview-grid" },
        h("figure", { class: "preview-orig" }, orig, h("figcaption", {}, h("b", "Original"), ` · confirmed region: ${region.name || "—"} (by ${region.confirmed_by || "—"})`)),
        cards),
      h("div", { class: "callout tone-sim" }, icon("image", 14), h("span", gen.patient_text)),
      h("p", { class: "chart-note" }, "Suppressed variants are never shown to the patient. Withdrawal revokes preview access. Signed audit history is retained.")),
    r7Studio());
}

function r7Studio() {
  return studioCard("Illustrative 3D preview", "Reference scan · labelled · reversible",
    { tab: "preview", compact: true, tabs: ["preview", "light"], view: "close" },
    "The same kinds of nose change on a public reference head scan, lit as skin: dorsum, tip projection, rotation and alar base. Edits are reversible and never mirror one side onto the other. It is an illustration for the consultation, not this patient and not a prediction.");
}

export const RENDERERS = { R1: renderR1, R2: renderR2, R3: renderR3, R4: renderR4, R5: renderR5, R6: renderR6, R7: renderR7 };
