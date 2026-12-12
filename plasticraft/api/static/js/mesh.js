// Interactive surface-mesh viewer. Colours map one scalar field per vertex: a one-hue sequential ramp for
// magnitudes and a blue–gray–red diverging ramp centred on zero for signed differences. Drag to rotate, hover to read
// the value under the cursor, double-click to reset the view.
//
// meshViewer() shows the WebGL view (mesh3d.js: lit, shadowed, ambient occlusion, an optional skin preview), loaded
// with three.js on first use, and falls back to the canvas-2D view below (orthographic, painter's algorithm) where
// WebGL 2 is missing or the module cannot load.
import { h, icon, fmtNum } from "./core.js";
import { SEQ, tip, hideTip, colorBar } from "./charts.js";

let _webgl2 = null;
function webgl2() {
  if (_webgl2 === null) {
    try { _webgl2 = Boolean(document.createElement("canvas").getContext("webgl2")); } catch { _webgl2 = false; }
  }
  return _webgl2;
}

export function meshViewer(data, options = {}) {
  const slot = h("div", { class: "mesh-slot" });
  if (!webgl2()) { slot.append(meshViewer2D(data, options)); return slot; }
  slot.append(h("div", { class: "loading", style: { height: `${options.height || 360}px` } }, "Loading the 3D view…"));
  import("./mesh3d.js")
    .then((m) => slot.replaceChildren(m.meshViewer3D(data, options)))
    .catch((err) => { console.warn("3D view unavailable, using the 2D view", err); slot.replaceChildren(meshViewer2D(data, options)); });
  return slot;
}

const DIV_BLUE = ["#0e3d7e", "#2370cd", "#6aabf1", "#b6d5f8"];
const DIV_RED = ["#f6b4ae", "#ec6a5e", "#c22f26", "#8f1d17"];

function hex(c) { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function lerp(a, b, t) { return a + (b - a) * t; }
function rampAt(stops, t) {
  t = Math.max(0, Math.min(1, t));
  const f = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const a = stops[i], b = stops[i + 1], k = f - i;
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

export function colormap(kind, dark) {
  if (kind === "diverging") {
    const mid = dark ? "#383838" : "#efefef";
    return [...DIV_BLUE, mid, ...DIV_RED];
  }
  return dark ? SEQ.slice(3).reverse() : SEQ;
}

export function meshViewer2D(data, { field, kind = "sequential", unit = "", markers = [], height = 360, title = "",
  fieldLabel = "", yaw = 0, pitch = -0.35 } = {}) {
  const dark = document.documentElement.dataset.theme === "dark";
  const verts = data.vertices, tris = data.triangles;
  const vals = data.fields[field];
  let vmin = Infinity, vmax = -Infinity;
  for (const v of vals) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
  let lo = vmin, hi = vmax;
  if (kind === "diverging") { const m = Math.max(Math.abs(vmin), Math.abs(vmax)) || 1; lo = -m; hi = m; }
  const cmapHex = colormap(kind, dark);
  const cmap = cmapHex.map(hex);
  const norm = (v) => (hi === lo ? 0.5 : (v - lo) / (hi - lo));

  // centre and size
  const c = [0, 0, 0];
  let ext = 0;
  const bbMin = [Infinity, Infinity, Infinity], bbMax = [-Infinity, -Infinity, -Infinity];
  for (const p of verts) for (let k = 0; k < 3; k++) { bbMin[k] = Math.min(bbMin[k], p[k]); bbMax[k] = Math.max(bbMax[k], p[k]); }
  for (let k = 0; k < 3; k++) { c[k] = (bbMin[k] + bbMax[k]) / 2; ext = Math.max(ext, bbMax[k] - bbMin[k]); }

  // per-triangle base colour (mean of vertex values)
  const triVal = new Float32Array(tris.length);
  const triCol = tris.map((t, i) => {
    const v = (vals[t[0]] + vals[t[1]] + vals[t[2]]) / 3;
    triVal[i] = v;
    return rampAt(cmap, norm(v));
  });

  const canvas = h("canvas", { class: "mesh-canvas", role: "img", "aria-label": `${title}: ${fieldLabel}` });
  const state = { yaw, pitch, zoom: 1, drag: null };
  const proj = new Float32Array(verts.length * 3);
  let order = [];
  let W = 0, H = height, scalePx = 1;

  function project() {
    const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw), cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    scalePx = (Math.min(W, H) * 0.82 * state.zoom) / ext;
    for (let i = 0; i < verts.length; i++) {
      const x = verts[i][0] - c[0], y = verts[i][1] - c[1], z = verts[i][2] - c[2];
      const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;          // yaw about y
      const y2 = cp * y - sp * z1, z2 = sp * y + cp * z1;        // pitch about x
      proj[i * 3] = W / 2 + x1 * scalePx;
      proj[i * 3 + 1] = H / 2 - y2 * scalePx;
      proj[i * 3 + 2] = z2;
    }
    order = tris.map((t, i) => i);
    const depth = tris.map((t) => proj[t[0] * 3 + 2] + proj[t[1] * 3 + 2] + proj[t[2] * 3 + 2]);
    order.sort((a, b) => depth[a] - depth[b]);
  }

  const L = (() => { const v = [-0.35, 0.55, 0.76]; const n = Math.hypot(...v); return v.map((x) => x / n); })();

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth || 480;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    project();
    for (const i of order) {
      const t = tris[i];
      const ax = proj[t[0] * 3], ay = proj[t[0] * 3 + 1], az = proj[t[0] * 3 + 2];
      const bx = proj[t[1] * 3], by = proj[t[1] * 3 + 1], bz = proj[t[1] * 3 + 2];
      const cx = proj[t[2] * 3], cyy = proj[t[2] * 3 + 1], cz = proj[t[2] * 3 + 2];
      // normal in view space (screen y is flipped)
      const ux = bx - ax, uy = -(by - ay), uz = bz - az, vx = cx - ax, vy = -(cyy - ay), vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const lam = Math.abs(nx * L[0] + ny * L[1] + nz * L[2]);
      const k = 0.7 + 0.3 * lam;
      const col = triCol[i];
      ctx.fillStyle = `rgb(${(col[0] * k) | 0},${(col[1] * k) | 0},${(col[2] * k) | 0})`;
      ctx.beginPath();
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cx, cyy); ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = ctx.fillStyle; // hide seams between triangles
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    // markers: 2px surface ring + ink centre, label with a surface halo
    const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() || "#191919";
    const surf = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#ffffff";
    for (const m of markers) {
      const [px, py] = projectPoint(m.p);
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fillStyle = ink; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = surf; ctx.stroke();
      ctx.font = "600 11px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.lineWidth = 3; ctx.strokeStyle = surf; ctx.strokeText(m.label, px + 8, py - 6);
      ctx.fillStyle = ink; ctx.fillText(m.label, px + 8, py - 6);
    }
  }

  function projectPoint(p) {
    const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw), cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    const x = p[0] - c[0], y = p[1] - c[1], z = (p[2] ?? c[2]) - c[2];
    const x1 = cy * x + sy * z, z1 = -sy * x + cy * z;
    const y2 = cp * y - sp * z1;
    return [W / 2 + x1 * scalePx, H / 2 - y2 * scalePx];
  }

  function pick(mx, my) {
    for (let o = order.length - 1; o >= 0; o--) {
      const i = order[o], t = tris[i];
      const ax = proj[t[0] * 3], ay = proj[t[0] * 3 + 1], bx = proj[t[1] * 3], by = proj[t[1] * 3 + 1];
      const cx = proj[t[2] * 3], cyy = proj[t[2] * 3 + 1];
      const d = (by - cyy) * (ax - cx) + (cx - bx) * (ay - cyy);
      if (Math.abs(d) < 1e-9) continue;
      const a = ((by - cyy) * (mx - cx) + (cx - bx) * (my - cyy)) / d;
      const b = ((cyy - ay) * (mx - cx) + (ax - cx) * (my - cyy)) / d;
      if (a >= 0 && b >= 0 && a + b <= 1) return i;
    }
    return -1;
  }

  canvas.addEventListener("pointerdown", (e) => { state.drag = { x: e.clientX, y: e.clientY, yaw: state.yaw, pitch: state.pitch }; canvas.setPointerCapture(e.pointerId); hideTip(); });
  canvas.addEventListener("pointermove", (e) => {
    if (state.drag) {
      state.yaw = state.drag.yaw + (e.clientX - state.drag.x) * 0.01;
      state.pitch = Math.max(-1.4, Math.min(1.4, state.drag.pitch + (e.clientY - state.drag.y) * 0.01));
      requestAnimationFrame(draw);
      return;
    }
    const r = canvas.getBoundingClientRect();
    const i = pick(e.clientX - r.left, e.clientY - r.top);
    if (i < 0) { hideTip(); return; }
    tip(e, [{ k: fieldLabel || field, v: `${fmtNum(triVal[i], 2)}${unit ? " " + unit : ""}` }], title);
  });
  canvas.addEventListener("pointerup", () => { state.drag = null; });
  canvas.addEventListener("pointerleave", () => { hideTip(); });
  canvas.addEventListener("dblclick", () => { state.yaw = yaw; state.pitch = pitch; state.zoom = 1; draw(); });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    state.zoom = Math.max(0.5, Math.min(3, state.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
    requestAnimationFrame(draw);
  }, { passive: false });
  canvas.style.height = `${H}px`;

  const ro = new ResizeObserver(() => requestAnimationFrame(draw));
  ro.observe(canvas);

  const views = h("div", { class: "mesh-views" },
    h("button", { type: "button", class: "ghost tiny", onclick: () => { state.yaw = 0; state.pitch = -0.05; draw(); } }, "Front"),
    h("button", { type: "button", class: "ghost tiny", onclick: () => { state.yaw = 0.9; state.pitch = -0.2; draw(); } }, "Oblique"),
    h("button", { type: "button", class: "ghost tiny", onclick: () => { state.yaw = 1.45; state.pitch = 0; draw(); } }, "Side"),
    h("button", { type: "button", class: "ghost tiny", title: "Reset view (double-click)", onclick: () => { state.yaw = yaw; state.pitch = pitch; state.zoom = 1; draw(); } }, icon("refresh", 12)));

  return h("div", { class: "mesh-viewer" },
    h("div", { class: "mesh-toolbar" }, h("span", { class: "hint" }, icon("hand", 13), "Drag to rotate · scroll to zoom"), views),
    canvas,
    colorBar({ min: lo, max: hi, colors: cmapHex, label: fieldLabel || field, unit: unit ? ` ${unit}` : "", diverging: kind === "diverging" }));
}
