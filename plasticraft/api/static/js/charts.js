// Small chart kit for the workspace. One y-axis per chart, thin marks, a recessive grid,
// legends whenever two or more series share a plot, a crosshair tooltip on line charts,
// a per-mark tooltip elsewhere, and a table view for every chart.
import { h, s, icon, fmtNum, textWidth, FONT_FAMILY } from "./core.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const CLINIC_OFFSET_MIN = 8 * 60; // synthetic data is recorded in UTC+08:00

// ---------------------------------------------------------------------------------------------
// scales and ticks
// ---------------------------------------------------------------------------------------------
export function scale(d0, d1, r0, r1) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  const f = (v) => r0 + (v - d0) * k;
  f.invert = (p) => (k === 0 ? d0 : d0 + (p - r0) / k);
  return f;
}

export function niceTicks(min, max, n = 5) {
  if (!(isFinite(min) && isFinite(max))) return [];
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / Math.max(1, n);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => st >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

// Fewest decimals that still tell neighbouring ticks apart (0, 2.5, 5 rather than 0.0, 2.5, 5.0).
export function tickDecimals(v, step) {
  for (let d = 0; d < 4; d++) {
    const k = 10 ** d;
    if (Math.abs(Math.round(v * k) - v * k) < 1e-6 && Math.abs(Math.round(step * k) - step * k) < 1e-6) return d;
  }
  return 2;
}

export function niceDomain(min, max, { zero = false, pad = 0.06 } = {}) {
  if (zero) { min = Math.min(0, min); max = Math.max(0, max); }
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  let lo = zero && min === 0 ? 0 : min - span * pad;
  let hi = zero && max === 0 ? 0 : max + span * pad;
  const t = niceTicks(lo, hi, 5);
  if (t.length > 1) {
    const st = t[1] - t[0];
    lo = Math.floor(lo / st) * st;
    hi = Math.ceil(hi / st) * st;
  }
  return [lo, hi];
}

const TIME_STEPS = [60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3, 3600e3, 2 * 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3,
  86400e3, 2 * 86400e3, 7 * 86400e3, 14 * 86400e3, 30 * 86400e3];

export function timeTicks(t0, t1, n = 5) {
  const step = TIME_STEPS.find((st) => (t1 - t0) / st <= n) || TIME_STEPS[TIME_STEPS.length - 1];
  const off = CLINIC_OFFSET_MIN * 60e3;
  const out = [];
  for (let v = Math.ceil((t0 + off) / step) * step - off; v <= t1; v += step) out.push(v);
  return { ticks: out, step };
}

export function fmtClinic(ms, step) {
  const d = new Date(ms + CLINIC_OFFSET_MIN * 60e3);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (step !== undefined && step < 86400e3) return `${hh}:${mm}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

// ---------------------------------------------------------------------------------------------
// tooltip (one per page)
// ---------------------------------------------------------------------------------------------
let tipEl;
export function tip(evt, rows, title) {
  tipEl = tipEl || document.body.appendChild(h("div", { class: "chart-tip", role: "tooltip" }));
  tipEl.replaceChildren(
    title ? h("div", { class: "tip-title" }, title) : "",
    ...rows.map((r) => h("div", { class: "tip-row" },
      r.slot ? h("i", { class: `sw s${r.slot}${r.hollow ? " hollow" : ""}` }) : null,
      h("span", { class: "tip-k" }, r.k), h("b", r.v))));
  tipEl.style.display = "block";
  const pad = 14;
  const w = tipEl.offsetWidth, hgt = tipEl.offsetHeight;
  let x = evt.clientX + pad, y = evt.clientY + pad;
  if (x + w > window.innerWidth - 8) x = evt.clientX - w - pad;
  if (y + hgt > window.innerHeight - 8) y = evt.clientY - hgt - pad;
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
}
export function hideTip() { if (tipEl) tipEl.style.display = "none"; }

// ---------------------------------------------------------------------------------------------
// layout helpers
// ---------------------------------------------------------------------------------------------
export function responsive(build, { minWidth = 280 } = {}) {
  const host = h("div", { class: "chart-host" });
  let last = 0;
  const draw = () => {
    const w = Math.max(minWidth, Math.floor(host.clientWidth || 0));
    if (!host.isConnected || Math.abs(w - last) < 4) return;
    last = w;
    host.replaceChildren(build(w));
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(draw));
  ro.observe(host);
  requestAnimationFrame(draw);
  return host;
}

export function legend(items) {
  return h("ul", { class: "legend" }, items.map((it) => h("li", {},
    h("i", { class: `sw s${it.slot}${it.hollow ? " hollow" : ""}${it.band ? " band" : ""}${it.dash ? " dash" : ""}` }),
    it.label)));
}

// A chart with a "Chart / Table" switch; the table carries the same numbers.
export function chartBlock({ title, sub, chart, tableCols, tableRows, legendItems, note }) {
  const tableEl = h("div", { class: "table-wrap", hidden: true },
    h("table", { class: "dense" },
      h("thead", h("tr", tableCols.map((c) => h("th", { class: c.num ? "num" : "" }, c.label)))),
      h("tbody", tableRows.map((r) => h("tr", tableCols.map((c) => h("td", { class: c.num ? "num" : "" },
        typeof c.get === "function" ? c.get(r) : r[c.key])))))));
  const chartWrap = h("div", { class: "chart-wrap" }, chart);
  const btn = h("button", { type: "button", class: "ghost tiny", "aria-pressed": "false",
    onclick: () => {
      const showTable = tableEl.hidden;
      tableEl.hidden = !showTable;
      chartWrap.hidden = showTable;
      btn.setAttribute("aria-pressed", String(showTable));
      btn.replaceChildren(icon(showTable ? "chart" : "table", 13), showTable ? "Chart" : "Table");
    } }, icon("table", 13), "Table");
  return h("figure", { class: "chart-block" },
    h("figcaption", {}, h("div", {}, title ? h("strong", title) : null, sub ? h("span", { class: "sub" }, sub) : null), btn),
    legendItems && legendItems.length ? legend(legendItems) : null,
    chartWrap, tableEl,
    note ? h("p", { class: "chart-note" }, note) : null);
}

function axisLeft(g, y, ticks, x0, x1, fmt) {
  for (const t of ticks) {
    const yy = y(t);
    g.appendChild(s("line", { class: "ch-grid", x1: x0, x2: x1, y1: yy, y2: yy }));
    g.appendChild(s("text", { class: "ch-tick", x: x0 - 6, y: yy + 4, "text-anchor": "end" }, fmt(t)));
  }
}

// ---------------------------------------------------------------------------------------------
// line chart with crosshair tooltip
//   series: [{ name, slot, points: [{x, y, lo, hi, hollow, note}], dash }]
//   x: { type: "time"|"linear", label, fmt }, y: { label, fmt, zero, min, max, floor }
//   bands: [{ y0, y1, label }] (horizontal, behind the data), xbands: [{ x0, x1, label }]
//   refs: [{ y, label }] dashed reference lines; marks: [{ x, label }] vertical event markers
// ---------------------------------------------------------------------------------------------
export function lineChart(opts) {
  const { series, x: xo = {}, y: yo = {}, bands = [], xbands = [], refs = [], marks = [], height = 220,
    onHover, markers = true } = opts;
  return responsive((W) => {
    const yCaption = yo.label ?? yo.unit;  // what the y values are, shown above the axis
    const M = { l: 48, r: 16, t: yCaption ? 24 : 14, b: xo.label ? 40 : 28 };
    const H = height;
    const pts = series.flatMap((se) => se.points.filter((p) => p.y !== null && p.y !== undefined));
    const xs = series.flatMap((se) => se.points.map((p) => p.x)).concat(xbands.flatMap((b) => [b.x0, b.x1]));
    let ylo = Math.min(...pts.map((p) => p.lo ?? p.y), ...bands.map((b) => b.y0), ...refs.map((r) => r.y));
    let yhi = Math.max(...pts.map((p) => p.hi ?? p.y), ...bands.map((b) => b.y1), ...refs.map((r) => r.y));
    if (yo.min !== undefined) ylo = Math.min(ylo, yo.min);
    if (yo.max !== undefined) yhi = Math.max(yhi, yo.max);
    let [d0, d1] = niceDomain(ylo, yhi, { zero: !!yo.zero });
    if (yo.floor !== undefined) d0 = Math.max(d0, yo.floor); // physical lower bound, e.g. 0 s
    const xmin = Math.min(...xs), xmax = Math.max(...xs);
    const xpad = xo.type === "time" ? (xmax - xmin) * 0.04 || 3600e3 : 0;
    const x = scale(xmin - xpad, xmax + xpad, M.l, W - M.r);
    const y = scale(yo.min !== undefined && !yo.zero ? Math.min(d0, yo.min) : d0, d1, H - M.b, M.t);
    const svg = s("svg", { class: "chart", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": opts.aria || "line chart" });
    const g = s("g");
    svg.appendChild(g);
    for (const b of xbands) {
      g.appendChild(s("rect", { class: `ch-xband ${b.cls || ""}`, x: x(b.x0), y: M.t, width: Math.max(1, x(b.x1) - x(b.x0)),
        height: H - M.b - M.t }));
      if (b.label) g.appendChild(s("text", { class: "ch-band-label", x: (x(b.x0) + x(b.x1)) / 2, y: M.t + 11, "text-anchor": "middle" }, b.label));
    }
    for (const b of bands) {
      g.appendChild(s("rect", { class: `ch-band ${b.cls || ""}`, x: M.l, width: W - M.l - M.r, y: y(b.y1),
        height: Math.max(1, y(b.y0) - y(b.y1)) }));
      if (b.label) g.appendChild(s("text", { class: "ch-band-label", x: M.l + 6, y: y(b.y1) + 11, "text-anchor": "start" }, b.label));
    }
    const yt = niceTicks(d0, d1, Math.max(3, Math.floor((H - M.t - M.b) / 42)));
    const ystep = yt.length > 1 ? Math.abs(yt[1] - yt[0]) : 1;
    const yfmt = yo.fmt || ((v) => fmtNum(v, tickDecimals(v, ystep)));
    axisLeft(g, y, yt, M.l, W - M.r, yfmt);
    g.appendChild(s("line", { class: "ch-axis", x1: M.l, x2: W - M.r, y1: H - M.b, y2: H - M.b }));
    let tstep;
    let xt;
    if (xo.type === "time") { const tt = timeTicks(xmin - xpad, xmax + xpad, Math.max(2, Math.floor(W / 110))); xt = tt.ticks; tstep = tt.step; }
    else xt = niceTicks(xmin, xmax, Math.max(2, Math.floor(W / 90)));
    const xfmt = xo.fmt || (xo.type === "time" ? (v) => fmtClinic(v, tstep) : (v) => fmtNum(v, 1));
    for (const t of xt) {
      g.appendChild(s("line", { class: "ch-axis", x1: x(t), x2: x(t), y1: H - M.b, y2: H - M.b + 4 }));
      g.appendChild(s("text", { class: "ch-tick", x: x(t), y: H - M.b + 16, "text-anchor": "middle" }, xfmt(t)));
    }
    if (xo.label) g.appendChild(s("text", { class: "ch-title", x: (M.l + W - M.r) / 2, y: H - 6, "text-anchor": "middle" }, xo.label));
    if (yCaption) g.appendChild(s("text", { class: "ch-title", x: 4, y: 12, "text-anchor": "start" }, yCaption));
    for (const r of refs) {
      g.appendChild(s("line", { class: "ch-ref", x1: M.l, x2: W - M.r, y1: y(r.y), y2: y(r.y) }));
      if (r.label) g.appendChild(s("text", { class: "ch-ref-label", x: M.l + 4, y: y(r.y) - 4 }, r.label));
    }
    for (const m of marks) {
      g.appendChild(s("line", { class: `ch-mark ${m.cls || ""}`, x1: x(m.x), x2: x(m.x), y1: M.t, y2: H - M.b }));
      const nearRight = x(m.x) > W - M.r - 60;
      if (m.label) g.appendChild(s("text", { class: "ch-mark-label", x: x(m.x) + (nearRight ? -4 : 4), y: M.t + 22, "text-anchor": nearRight ? "end" : "start" }, m.label));
    }
    // series: error bars, then line (broken at gaps), then markers with a surface ring
    for (const se of series) {
      for (const p of se.points) {
        if (p.lo !== undefined && p.hi !== undefined && p.y !== null) {
          g.appendChild(s("line", { class: `ch-err s${se.slot}`, x1: x(p.x), x2: x(p.x), y1: y(p.lo), y2: y(p.hi) }));
        }
      }
      let d = "", pen = false;
      for (const p of se.points) {
        if (p.y === null || p.y === undefined || p.gap) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`;
        pen = true;
      }
      if (d) g.appendChild(s("path", { class: `ch-line s${se.slot}${se.dash ? " dash" : ""}`, d }));
      if (markers && se.points.length <= 60) {
        for (const p of se.points) {
          if (p.y === null || p.y === undefined) continue;
          g.appendChild(s("circle", { class: `ch-dot s${se.slot}${p.hollow ? " hollow" : ""}`, cx: x(p.x), cy: y(p.y), r: 4.5 }));
        }
      }
    }
    // crosshair + tooltip
    const cross = s("line", { class: "ch-cross", y1: M.t, y2: H - M.b, visibility: "hidden" });
    g.appendChild(cross);
    const hl = s("g");
    g.appendChild(hl);
    const allX = [...new Set(series.flatMap((se) => se.points.map((p) => p.x)))].sort((a, b) => a - b);
    const hit = s("rect", { class: "ch-hit", x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b });
    hit.addEventListener("mousemove", (evt) => {
      const r = svg.getBoundingClientRect();
      const px = evt.clientX - r.left;
      const xv = x.invert(px);
      let best = allX[0];
      for (const v of allX) if (Math.abs(v - xv) < Math.abs(best - xv)) best = v;
      cross.setAttribute("x1", x(best)); cross.setAttribute("x2", x(best)); cross.setAttribute("visibility", "visible");
      hl.replaceChildren();
      const rows = [];
      for (const se of series) {
        const p = se.points.find((q) => q.x === best);
        if (!p) continue;
        if (p.y !== null && p.y !== undefined) {
          hl.appendChild(s("circle", { class: `ch-dot s${se.slot} hl${p.hollow ? " hollow" : ""}`, cx: x(p.x), cy: y(p.y), r: 5.5 }));
        }
        rows.push({ slot: se.slot, hollow: p.hollow, k: se.name, v: p.label || (p.y === null || p.y === undefined ? (p.note || "—") : yfmt(p.y) + (yo.unit ? ` ${yo.unit}` : "")) });
        if (p.note && p.y !== null && p.y !== undefined) rows.push({ k: "", v: p.note });
      }
      tip(evt, rows, xo.type === "time" ? fmtClinic(best, 0) + " · " + fmtClinic(best, 1) : (xo.tipFmt || xfmt)(best));
      onHover && onHover(best);
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hl.replaceChildren(); hideTip(); onHover && onHover(null); });
    g.appendChild(hit);
    return svg;
  });
}

// ---------------------------------------------------------------------------------------------
// Change relative to measurement noise (one shared, unitless axis).
//   rows: [{ label, value (delta / noise), text, detectable, slot }]
// ---------------------------------------------------------------------------------------------
export function noiseChart(rows, { rowH = 30, labelW = 170, onPick } = {}) {
  return responsive((W) => {
    const M = { l: labelW, r: 70, t: 26, b: 30 };
    const H = M.t + M.b + rows.length * rowH;
    const lim = Math.max(2, ...rows.map((r) => Math.abs(r.value))) * 1.1;
    const x = scale(-lim, lim, M.l, W - M.r);
    const svg = s("svg", { class: "chart", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img",
      "aria-label": "Change relative to measurement noise" });
    svg.appendChild(s("rect", { class: "ch-band", x: x(-1), width: x(1) - x(-1), y: M.t - 6, height: H - M.t - M.b + 6 }));
    svg.appendChild(s("text", { class: "ch-band-label", x: x(0), y: M.t - 10, "text-anchor": "middle" }, "within measurement noise"));
    for (const t of niceTicks(-lim, lim, Math.max(4, Math.floor(W / 120)))) {
      svg.appendChild(s("line", { class: t === 0 ? "ch-axis" : "ch-grid", x1: x(t), x2: x(t), y1: M.t - 6, y2: H - M.b }));
      svg.appendChild(s("text", { class: "ch-tick", x: x(t), y: H - M.b + 16, "text-anchor": "middle" }, `${t > 0 ? "+" : ""}${fmtNum(t, Number.isInteger(t) ? 0 : 1)}×`));
    }
    svg.appendChild(s("text", { class: "ch-title", x: (M.l + W - M.r) / 2, y: H - 2, "text-anchor": "middle" }, "change ÷ measurement-noise threshold"));
    rows.forEach((r, i) => {
      const cy = M.t + i * rowH + rowH / 2;
      const g = s("g", { class: "ch-row", tabindex: "0" });
      g.appendChild(s("rect", { class: "ch-rowhit", x: 0, y: cy - rowH / 2, width: W, height: rowH }));
      g.appendChild(s("text", { class: "ch-rowlabel", x: M.l - 10, y: cy + 4, "text-anchor": "end" }, r.label));
      g.appendChild(s("line", { class: `ch-stem ${r.detectable ? "on" : ""}`, x1: x(0), x2: x(r.value), y1: cy, y2: cy }));
      g.appendChild(s("circle", { class: `ch-dot ${r.detectable ? "s1" : "muted hollow"}`, cx: x(r.value), cy, r: 5 }));
      g.appendChild(s("text", { class: "ch-val", x: W - M.r + 8, y: cy + 4 }, r.short));
      g.addEventListener("mousemove", (evt) => tip(evt, r.tip, r.label));
      g.addEventListener("mouseleave", hideTip);
      if (onPick) g.addEventListener("click", () => onPick(r));
      svg.appendChild(g);
    });
    return svg;
  });
}

// ---------------------------------------------------------------------------------------------
// Horizontal bars (≤ 24 px), optional dashed reference and per-bar hollow/withheld state.
//   rows: [{ label, value, slot, text, withheld, tip: [{k,v}] }]
// ---------------------------------------------------------------------------------------------
export function hbars(rows, { max, unit = "", ref, refLabel, labelW, barH = 18, gap = 12, fmt } = {}) {
  return responsive((W) => {
    const f0 = fmt || ((v) => fmtNum(v, v < 10 ? 2 : 0));
    // Leave room for the longest row label and value label so neither runs past the card edge.
    const fam = FONT_FAMILY();
    const longest = Math.max(0, ...rows.filter((r) => !r.withheld).map((r) => textWidth(r.text ?? `${f0(r.value)}${unit}`, `11px ${fam}`)));
    const widest = Math.max(0, ...rows.map((r) => textWidth(r.label, `12px ${fam}`)));
    // Labels that would need more than ~45 % of the width go above their bars instead of being cut.
    const stacked = labelW === undefined && widest + 18 > W * 0.45;
    const lw = stacked ? 10 : labelW ?? Math.max(90, widest + 18);
    const lead = stacked ? 17 : 0;  // room for the label line above each bar
    const M = { l: lw, r: Math.min(Math.max(64, longest + 16), W * 0.42), t: (ref !== undefined ? 22 : 8) + lead, b: 24 };
    // A label wider than its column is shortened with an ellipsis; the full text stays in its tooltip.
    const fitLabel = (label) => {
      const room = M.l - 14;
      let txt = String(label);
      if (textWidth(txt, `12px ${fam}`) <= room) return txt;
      while (txt.length > 4 && textWidth(`${txt}…`, `12px ${fam}`) > room) txt = txt.slice(0, -1);
      return `${txt.trimEnd()}…`;
    };
    const H = M.t + M.b + rows.length * (barH + gap + lead) - gap - lead;
    const top = max ?? Math.max(...rows.map((r) => r.value || 0), ref || 0) * 1.08;
    const x = scale(0, top, M.l, W - M.r);
    const f = fmt || ((v) => fmtNum(v, v < 10 ? 2 : 0));
    const ticks = niceTicks(0, top, Math.max(3, Math.floor(W / 110)));
    const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
    const tf = (t) => fmtNum(t, tickDecimals(t, step));
    const svg = s("svg", { class: "chart", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "bar chart" });
    const above = [];  // stacked labels, drawn after the reference line so it passes behind them
    for (const t of ticks) {
      svg.appendChild(s("line", { class: "ch-grid", x1: x(t), x2: x(t), y1: M.t - 4, y2: H - M.b }));
      svg.appendChild(s("text", { class: "ch-tick", x: x(t), y: H - M.b + 15, "text-anchor": "middle" }, tf(t)));
    }
    rows.forEach((r, i) => {
      const y0 = M.t + i * (barH + gap + lead);
      const g = s("g", { class: "ch-row" });
      const shown = stacked ? String(r.label) : fitLabel(r.label);
      const lab = stacked
        ? s("text", { class: "ch-rowlabel halo", x: M.l, y: y0 - 5, "text-anchor": "start" }, shown)
        : s("text", { class: "ch-rowlabel", x: M.l - 10, y: y0 + barH / 2 + 4, "text-anchor": "end" }, shown);
      if (shown !== String(r.label)) lab.appendChild(s("title", {}, String(r.label)));
      if (stacked) above.push(lab);
      else g.appendChild(lab);
      if (r.withheld) {
        g.appendChild(s("rect", { class: "ch-bar withheld", x: M.l, y: y0, width: Math.max(0, x(top) - M.l), height: barH, rx: 4 }));
        g.appendChild(s("text", { class: "ch-val", x: M.l + 8, y: y0 + barH / 2 + 4 }, r.text || "withheld"));
      } else {
        const wv = Math.max(2, x(r.value) - M.l);
        g.appendChild(s("path", { class: `ch-bar s${r.slot || 1}`, d: roundedRight(M.l, y0, wv, barH, 4) }));
        const label = r.text ?? `${f(r.value)}${unit}`;
        let lx = M.l + wv + 6;
        // Step past the reference line rather than letting it strike through the number.
        if (ref !== undefined && x(ref) > lx - 4 && x(ref) < lx + textWidth(label, `11px ${fam}`) + 4) lx = x(ref) + 6;
        g.appendChild(s("text", { class: "ch-val", x: lx, y: y0 + barH / 2 + 4 }, label));
      }
      g.appendChild(s("rect", { class: "ch-rowhit", x: 0, y: y0 - gap / 2 - lead, width: W, height: barH + gap + lead }));
      g.addEventListener("mousemove", (evt) => tip(evt, r.tip || [{ k: r.label, v: r.withheld ? r.text : `${f(r.value)}${unit}` }]));
      g.addEventListener("mouseleave", hideTip);
      svg.appendChild(g);
    });
    svg.appendChild(s("line", { class: "ch-axis", x1: M.l, x2: M.l, y1: M.t - 4, y2: H - M.b }));
    if (ref !== undefined) {
      svg.appendChild(s("line", { class: "ch-ref", x1: x(ref), x2: x(ref), y1: M.t - lead - 8, y2: H - M.b }));
      svg.appendChild(s("text", { class: "ch-ref-label", x: x(ref), y: M.t - lead - 11, "text-anchor": "middle" }, refLabel || ""));
    }
    above.forEach((lab) => svg.appendChild(lab));
    return svg;
  });
}

function roundedRight(x, y, w, hgt, r) {
  r = Math.min(r, w / 2, hgt / 2);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt - r}Q${x + w},${y + hgt} ${x + w - r},${y + hgt}H${x}Z`;
}

// ---------------------------------------------------------------------------------------------
// Heat grid (sequential blue), flagged cells carry an icon, values are written in each cell.
// ---------------------------------------------------------------------------------------------
export const SEQ = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];

export function seqColor(t, dark = document.documentElement.dataset.theme === "dark") {
  const ramp = dark ? SEQ.slice(4).reverse() : SEQ;
  const i = Math.max(0, Math.min(ramp.length - 1, Math.round(t * (ramp.length - 1))));
  return ramp[i];
}

export function heatGrid({ rows, cols, value, flag, fmt, rowLabel, colLabel, cell = 46, vmin, vmax, title }) {
  const vals = rows.flatMap((r) => cols.map((c) => value(r, c))).filter((v) => v !== null && v !== undefined);
  const lo = vmin ?? Math.min(...vals), hi = vmax ?? Math.max(...vals);
  const M = { l: 62, t: 24, r: 8, b: 30 };
  const W = M.l + cols.length * cell + M.r, H = M.t + rows.length * cell + M.b;
  const svg = s("svg", { class: "chart heat", width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title || "heat grid" });
  const dark = document.documentElement.dataset.theme === "dark";
  rows.forEach((r, i) => {
    svg.appendChild(s("text", { class: "ch-tick", x: M.l - 8, y: M.t + i * cell + cell / 2 + 4, "text-anchor": "end" }, rowLabel(r)));
    cols.forEach((c, j) => {
      const v = value(r, c);
      const t = hi === lo ? 0.5 : (v - lo) / (hi - lo);
      const fill = seqColor(t, dark);
      const g = s("g", { class: "ch-cell" });
      g.appendChild(s("rect", { x: M.l + j * cell + 1, y: M.t + i * cell + 1, width: cell - 2, height: cell - 2, rx: 3, fill }));
      const light = dark ? t > 0.45 : t < 0.55;
      g.appendChild(s("text", { class: `cell-val ${light ? "on-light" : "on-dark"}`, x: M.l + j * cell + cell / 2, y: M.t + i * cell + cell / 2 + (flag && flag(r, c) ? 0 : 4), "text-anchor": "middle" }, fmt(v)));
      if (flag && flag(r, c)) {
        g.appendChild(s("text", { class: `cell-flag ${light ? "on-light" : "on-dark"}`, x: M.l + j * cell + cell / 2, y: M.t + i * cell + cell / 2 + 14, "text-anchor": "middle" }, "▲ flag"));
      }
      g.addEventListener("mousemove", (evt) => tip(evt, [{ k: "value", v: fmt(v) }, { k: "review flag", v: flag && flag(r, c) ? "yes" : "no" }], `${rowLabel(r)} · ${colLabel(c)}`));
      g.addEventListener("mouseleave", hideTip);
      svg.appendChild(g);
    });
  });
  cols.forEach((c, j) => svg.appendChild(s("text", { class: "ch-tick", x: M.l + j * cell + cell / 2, y: M.t - 8, "text-anchor": "middle" }, colLabel(c))));
  return svg;
}

// ---------------------------------------------------------------------------------------------
// Meters: budget use, metric-vs-limit bullets
// ---------------------------------------------------------------------------------------------
export function meter(label, used, limit, { unit = "", tone } = {}) {
  const frac = limit ? Math.min(1, used / limit) : 0;
  const t = tone || (frac >= 1 ? "serious" : frac >= 0.75 ? "warning" : "ok");
  return h("div", { class: `meter tone-${t}`, title: `${label}: ${used} of ${limit}${unit}` },
    h("div", { class: "meter-top" }, h("span", label), h("b", `${used}`, h("span", { class: "of" }, ` / ${limit}${unit}`))),
    h("div", { class: "meter-track" }, h("div", { class: "meter-fill", style: { width: `${frac * 100}%` } })));
}

export function bullet(label, value, limit, { unit = "", ok } = {}) {
  const top = Math.max(value, limit) * 1.15;
  const good = ok ?? value <= limit;
  return h("div", { class: "bullet" },
    h("div", { class: "bullet-top" }, h("span", label),
      h("b", `${fmtNum(value, 2)}${unit}`, h("span", { class: "of" }, ` limit ${fmtNum(limit, 1)}${unit}`)),
      h("span", { class: `mini-status tone-${good ? "good" : "critical"}` }, icon(good ? "check" : "alert", 11), good ? "within" : "over")),
    h("div", { class: "bullet-track" },
      h("div", { class: "bullet-fill", style: { width: `${(value / top) * 100}%` } }),
      h("div", { class: "bullet-limit", style: { left: `${(limit / top) * 100}%` } })));
}

// Colour bar legend for continuous maps.
export function colorBar({ min, max, colors, label, unit = "", diverging = false }) {
  const grad = `linear-gradient(90deg, ${colors.join(",")})`;
  const mid = (min + max) / 2;
  return h("div", { class: "colorbar" },
    h("div", { class: "colorbar-label" }, label),
    h("div", { class: "colorbar-track", style: { background: grad } }),
    h("div", { class: "colorbar-ticks" },
      h("span", `${fmtNum(min, 2)}${unit}`), h("span", diverging ? "0" : `${fmtNum(mid, 2)}${unit}`), h("span", `${fmtNum(max, 2)}${unit}`)));
}
