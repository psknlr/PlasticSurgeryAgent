// The 3D twin viewer: a face reconstructed from a phone capture (plasticraft/twin), shown with the evidence that says
// how far to trust it.
//
// - Displays: photoreal (the delit albedo under studio light, with screen-space or pre-integrated skin scattering),
//   photo blend (unlit), shape (clay, to judge the surface alone), per-vertex confidence, provenance
//   (measured by multi-view photometry or inferred from the fitted template) and the face regions, labelled on the face.
// - Views: standard views and local close-ups, movable key light, diffuse scattering and a shape comparison.
// - Measure: straight-line distance on a verified A mesh with local evidence at both ends.
// - Evidence: the grade and the facts that decided it, the hold-out photographs (photo | twin | colour difference |
//   parallax depth), the scale check, clinical distances, provenance, and the bench's ground truth when synthetic.
import { THREE, createStage, roomEnvironment, studioLights, skinPatch, rampColors, webglAvailable,
  LUT_MAX_CURVATURE, canScatterOnScreen, screenScattering } from "./gl3d.js";
import * as HM from "./head_math.js";
import { api, h, s, icon, fmtNum, segmented, table, card, empty, errorText, toast, humanize, fmtTime } from "./core.js";
import { parseTwinGlb, verifyAsset, measurementBlock, supported, landmarkRows } from "./twin_evidence.js";
export { parseTwinGlb };

import { SEQ, colorBar, tip, hideTip } from "./charts.js";

export const REGIONS = ["nose", "eyes", "lips", "chin", "forehead", "cheeks", "other"];
// categorical slots in their fixed order (validated palette); regions also carry labels on the face
const CAT = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"],
};
const cat = () => CAT[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
export const GRADE_TEXT = { A: "Research grade A", B: "Visual review", C: "Viewing only" };
const GRADE_NOTE = {
  A: "Research distances require local evidence at both endpoints. This grade does not establish clinical accuracy.",
  B: "For visual review only. At least one measurement limit was missed.",
  C: "For viewing only. Do not take measurements from this twin.",
};
const FACTS = {
  check_error_mm: { label: "Check strip error", unit: " mm", d: 3, why: "A second printed length, never used to set the scale" },
  holdout_depth_mm: { label: "Hold-out depth error", unit: " mm", d: 3, why: "Parallax against photographs the reconstruction never used" },
  holdout_region_p90_mm: { label: "Worst region depth error (p90)", unit: " mm", d: 2, why: "Nose, eyes, lips and chin, each at its worst hold-out view" },
  holdout_ssim: { label: "Hold-out image similarity (SSIM)", unit: "", d: 3, why: "The twin rendered into the hold-out cameras, against the photographs" },
  holdout_landmark_mm: { label: "Hold-out landmark distance", unit: " mm", d: 2, why: "Detector noise dominates: a guard against a gross misfit only" },
  measured_fraction: { label: "Surface measured by photometry", unit: "", d: 3, pct: true, why: "The rest is inferred from the fitted template" },
  registered_fraction: { label: "Frames registered", unit: "", d: 3, pct: true, why: "Capture frames whose camera pose was solved" },
};
const SCATTER_WEIGHT = 0.38;

export const VIEWS = {
  front: { label: "Front", az: 0, el: 0, dist: 1 },
  left: { label: "Left 45°", az: 45, el: 0, dist: 1, title: "The subject's left side, 45°" },
  right: { label: "Right 45°", az: -45, el: 0, dist: 1, title: "The subject's right side, 45°" },
  lprofile: { label: "Left profile", az: 90, el: 0, dist: 1 },
  rprofile: { label: "Right profile", az: -90, el: 0, dist: 1 },
  basal: { label: "Basal", az: 0, el: -58, dist: 0.82, focus: [1, 2], title: "Inferior view of the nasal base" },
  nose: { label: "Nose", az: 30, el: -6, dist: 0.40, focus: [1, 168, 2] },
  eyes: { label: "Eyes", az: 0, el: 0, dist: 0.53, focus: [33, 263] },
  lips: { label: "Lips", az: 0, el: 0, dist: 0.36, focus: [61, 291] },
};

const DISPLAYS = [
  { value: "photo", label: "Photoreal", title: "The albedo under studio light, with skin scattering" },
  { value: "observed", label: "Photo blend", title: "Fused capture colours without studio light" },
  { value: "shape", label: "Shape", title: "The surface alone, in clay" },
  { value: "compare", label: "Compare", title: "Drag to compare studio light with the same geometry in clay" },
  { value: "confidence", label: "Confidence", title: "How well the photographs agreed on each point (0–1)" },
  { value: "provenance", label: "Provenance", title: "Measured from the photographs, or inferred from the template" },
  { value: "regions", label: "Regions" },
  { value: "coverage", label: "Colour source", title: "Photographed or filled texture at each vertex" },
];

async function texture(blob, srgb) {
  if (!blob) return null;
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: srgb ? "default" : "none" });
  const t = new THREE.Texture(bmp);
  t.flipY = false; // glTF's UV origin is the image's top-left
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

async function fetchBuffer(path) {
  const res = await fetch(path, { headers: api.headers() });
  if (!res.ok) throw new Error(`${path.split("/").pop()}: HTTP ${res.status}`);
  return res.arrayBuffer();
}

// ------------------------------------------------------------------------------------------------ the 3D view
class TwinView {
  constructor(g, tex, canvas, { onPatchError, direction, marks, readout }) {
    this.g = g;
    this.canvas = canvas;
    this.direction = direction;
    this.marks = marks;
    this.readout = readout;
    this.measureText = "";
    const stage = this.stage = createStage(canvas, { toneMapping: THREE.AgXToneMapping, exposure: 0.93 });
    const r = stage.renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x28323d);
    this.scene.environment = roomEnvironment(r);
    this.scene.environmentIntensity = 0.42;

    const n = g.positions.length / 3;
    const adj = HM.adjacency(g.indices, n);
    const nrm = HM.vertexNormals(g.positions, g.indices, n);
    const curv = HM.curvature(g.positions, nrm, adj);       // 1/m: the twin is in metres
    const curvAttr = new Float32Array(n);
    for (let i = 0; i < n; i++) curvAttr[i] = Math.min(1, curv[i] / 1000 / LUT_MAX_CURVATURE);
    const geo = this.geometry = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(g.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(g.normals || nrm, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(g.uvs, 2));
    geo.setAttribute("pcCurvature", new THREE.BufferAttribute(curvAttr, 1));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    this.centre = box.getCenter(new THREE.Vector3());
    this.span = box.getSize(new THREE.Vector3()).length() / Math.SQRT2;   // about the face's width
    this.mesh = new THREE.Mesh(geo, null);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.scene.add(this.mesh);
    this.lights = studioLights(this.scene, this.centre, 0.75 * this.span);
    this.lights.key.shadow.radius = 18;
    this.setLight(35);

    const photo = new THREE.MeshPhysicalMaterial({ map: tex.albedo, roughnessMap: tex.orm, roughness: 1, metalness: 0,
      aoMap: tex.orm, aoMapIntensity: 1, specularIntensity: 1, specularIntensityMap: tex.orm, ior: g.ior, envMapIntensity: 1 });
    // SSS operates on diffuse light only. Keep texture and mesh unchanged and highlights sharp.
    // Fallback to a single-pass LUT where the device cannot render to half-float targets.
    this.scatter = canScatterOnScreen(r) ? screenScattering(r, { mmPerUnit: 1000, strength: SCATTER_WEIGHT }) : null;
    this.scattering = Boolean(this.scatter);
    const fallback = (e) => { this.scattering = false; this.stage.request(); onPatchError?.(e); };
    this.materials = {
      photo: skinPatch(photo, { split: Boolean(this.scatter), scatter: this.scatter ? 0 : SCATTER_WEIGHT, onPatchError: fallback }),
      observed: new THREE.MeshBasicMaterial({ map: tex.observed, toneMapped: false }),
      shape: new THREE.MeshStandardMaterial({ color: 0xd6cfc8, roughness: 0.62, metalness: 0 }),
      overlay: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    };
    this.display = "photo";
    this.mesh.material = this.materials.photo;

    this.points = [];
    this.split = 0.5;

    this.camera = new THREE.PerspectiveCamera(19, 1, 0.01, 20);
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.enablePan = false;
    // The reconstruction is an open facial surface. Never present the interior as its reverse side.
    this.controls.minAzimuthAngle = -Math.PI / 2;
    this.controls.maxAzimuthAngle = Math.PI / 2;
    this.controls.minPolarAngle = Math.PI / 6;
    this.controls.maxPolarAngle = Math.PI * 0.9;
    this.controls.minDistance = 0.6 * this.span;
    this.controls.maxDistance = 8 * this.span;
    this.controls.addEventListener("change", () => stage.request());
    this.controls.addEventListener("start", () => { this.tween = null; });
    this.labels = [];
    this.setView("front", { instant: true });

    stage.onResize = (w, hh) => { this.camera.aspect = w / hh; this.camera.updateProjectionMatrix(); };
    stage.draw = () => this.draw();
    stage.animate = () => this.tick();
    const resize = new ResizeObserver(() => stage.request());
    resize.observe(canvas);
    stage.disposers.push(() => {
      resize.disconnect();
      this.controls.dispose();
      this.scatter?.dispose();
      for (const m of Object.values(this.materials)) m.dispose();
      for (const t of Object.values(tex)) { t?.dispose?.(); t?.image?.close?.(); }
      geo.dispose();
      this.scene.environment?.dispose();
    });
    stage.request();
  }

  setDisplay(mode) {
    const g = this.g, colors = this.geometry.getAttribute("color");
    this.display = mode;
    if (mode === "confidence" && g.confidence) colors.array.set(rampColors(g.confidence, 0, 1, SEQ));
    if (mode === "provenance" && g.provenance) colors.array.set(rampColors(g.provenance, 0, 2, cat().slice(0, 3)));
    if (mode === "coverage" && g.observed) colors.array.set(rampColors(g.observed, 0, 1, cat().slice(0, 2).reverse()));
    if (mode === "regions" && g.region) {
      const c = cat(), out = new Float32Array(g.region.length * 3), col = new THREE.Color();
      for (let i = 0; i < g.region.length; i++) {
        col.set(c[Math.min(c.length - 1, g.region[i])]);
        out[3 * i] = col.r; out[3 * i + 1] = col.g; out[3 * i + 2] = col.b;
      }
      colors.array.set(out);
    }
    colors.needsUpdate = true;
    this.mesh.material = mode === "compare" ? this.materials.photo : (this.materials[mode] || this.materials.overlay);
    this.stage.request();
  }

  vertex(i) { return new THREE.Vector3().fromArray(this.g.positions, i * 3); }

  setView(name, { instant = false } = {}) {
    const v = VIEWS[name] || VIEWS.front;
    const target = v.focus ? v.focus.reduce((sum, i) => sum.add(this.vertex(i)), new THREE.Vector3()).divideScalar(v.focus.length)
                           : this.centre.clone();
    const dest = new THREE.Spherical(3.6 * this.span * v.dist, THREE.MathUtils.degToRad(90 - v.el), THREE.MathUtils.degToRad(v.az));
    // Move on an orbit. A straight chord between profiles passes through the face.
    this.tween = { t0: performance.now(), from: new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target)),
      fromT: this.controls.target.clone(), dest, target };
    if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) this.move(1);
    this.stage.request();
  }

  move(t) {
    const { from, fromT, dest, target } = this.tween;
    const lerp = (k) => THREE.MathUtils.lerp(from[k], dest[k], t);
    this.controls.target.lerpVectors(fromT, target, t);
    this.camera.position.setFromSphericalCoords(lerp("radius"), lerp("phi"), lerp("theta")).add(this.controls.target);
    this.camera.lookAt(this.controls.target);
    if (t === 1) this.tween = null;
  }

  setLight(az) { this.lightAz = az; this.lights.place(az, 28); this.stage.request(); }

  tick() {
    if (!this.tween) return this.controls.update();
    const k = Math.min(1, (performance.now() - this.tween.t0) / 350);
    this.move(k * k * (3 - 2 * k));
    return true;
  }

  draw() {
    const r = this.stage.renderer, w = this.canvas.clientWidth, hh = this.canvas.clientHeight;
    const photo = this.materials.photo;
    if (this.mesh.material === photo && this.scattering) this.scatter.render(this.scene, this.camera, photo);
    else r.render(this.scene, this.camera);
    // Render the full photo first so that diffuser taps never sample an unrendered half.
    if (this.display === "compare") {
      const x = Math.round(this.split * w);
      r.setScissor(x, 0, w - x, hh);
      r.setScissorTest(true);
      this.mesh.material = this.materials.shape;
      r.render(this.scene, this.camera);
      r.setScissorTest(false);
      this.mesh.material = photo;
    }
    const spherical = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    const az = Math.round(THREE.MathUtils.radToDeg(spherical.theta)), el = Math.round(90 - THREE.MathUtils.radToDeg(spherical.phi));
    const side = az ? (az > 0 ? "Subject L " : "Subject R ") + Math.abs(az) + "°" : "Front";
    this.direction.textContent = side + (el ? " · " + (el < 0 ? "below " : "above ") + Math.abs(el) + "°" : "");
    const p = new THREE.Vector3();
    for (const l of this.labels) {
      p.copy(l.at).project(this.camera);
      const facing = l.normal.dot(this.camera.position.clone().sub(l.at)) > 0;
      l.el.style.left = `${((p.x + 1) / 2) * w}px`;
      l.el.style.top = `${((1 - p.y) / 2) * hh}px`;
      l.el.classList.toggle("hidden", !facing || (l.side && az * l.side < -25));
    }
    // Render markers after scattering. Occluded endpoints must not float on the nearer cheek.
    const dots = this.points.map((at) => {
      const p = at.clone().project(this.camera);
      if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1) return null;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(p, this.camera);
      const hit = ray.intersectObject(this.mesh, false)[0];
      if (hit && hit.point.distanceTo(at) > 0.0001) return null;
      return { x: (p.x + 1) * w / 2, y: (1 - p.y) * hh / 2 };
    });
    const [a, b] = dots;
    // A valid 3D chord can still have an endpoint behind the visible surface.
    const hidden = dots.filter((d) => !d).length;
    const hint = !hidden || this.tween ? "" :
      (hidden === 2 ? " · Both points hidden. Rotate or zoom out." : " · One point hidden. Rotate or zoom out.");
    const message = this.measureText + hint;
    if (this.readout.textContent !== message) this.readout.textContent = message;
    this.marks.replaceChildren();
    if (a && b) this.marks.append(s("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y }));
    for (const d of dots) if (d) this.marks.append(s("circle", { cx: d.x, cy: d.y, r: 4 }));
  }

  pick(evt) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((evt.clientX - rect.left) / rect.width) * 2 - 1, -((evt.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.mesh, false)[0];
    if (!hit) return null;
    const f = hit.face, bc = hit.barycoord;
    return { point: hit.point.clone(), ids: [f.a, f.b, f.c], id: bc.x >= bc.y && bc.x >= bc.z ? f.a : bc.y >= bc.z ? f.b : f.c };
  }

  showMeasure(points, text) {
    this.points = points;
    this.measureText = text;
    this.stage.request();
  }
}

/** Paired labels are positioned and named in the subject's coordinates, not the viewer's coordinates. */
function regionLabels(v, layer) {
  const g = v.g, n = g.region.length, P = g.positions, nrm = v.geometry.getAttribute("normal");
  const PAIRED = new Set(["eyes", "cheeks"]);
  return REGIONS.flatMap((name, r) => (PAIRED.has(name) ? [-1, 1] : [0]).map((side) => {
    if (name === "other") return null;
    const inRegion = (i) => g.region[i] === r && (!side || P[3 * i] * side > 0);
    let cx = 0, cy = 0, cz = 0, k = 0;
    for (let i = 0; i < n; i++) if (inRegion(i)) { cx += P[3 * i]; cy += P[3 * i + 1]; cz += P[3 * i + 2]; k++; }
    if (!k) return null;
    cx /= k; cy /= k; cz /= k;
    let best = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      if (!inRegion(i)) continue;
      const d = (P[3 * i] - cx) ** 2 + (P[3 * i + 1] - cy) ** 2 + (P[3 * i + 2] - cz) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    const normal = new THREE.Vector3(nrm.getX(best), nrm.getY(best), nrm.getZ(best));
    const at = new THREE.Vector3(P[3 * best], P[3 * best + 1], P[3 * best + 2]).addScaledVector(normal, 0.001);
    const text = side ? (side > 0 ? "L " : "R ") + name.slice(0, -1) : humanize(name);
    const el = h("div", { class: "mesh3d-marker" }, h("i", { style: { background: cat()[r] } }), h("span", text));
    layer.append(el);
    return { at, normal, el, side };
  })).filter(Boolean);
}

// ------------------------------------------------------------------------------------------------ evidence
function gradeBadge(grade, { big = false } = {}) {
  const g = grade?.grade || "?";
  return h("span", { class: `twin-grade g-${g}${big ? " big" : ""}`, title: GRADE_TEXT[g] || "" }, h("b", g), big ? h("span", GRADE_TEXT[g] || "") : null);
}

function factValue(k, v) {
  const f = FACTS[k];
  if (v === null || v === undefined) return "—";
  return f?.pct ? `${fmtNum(100 * v, 1)} %` : `${fmtNum(v, f?.d ?? 3)}${f?.unit ?? ""}`;
}

function gradePanel(report, grades) {
  const gr = report.grade || {}, facts = gr.facts || {};
  const atLeast = gr.at_least || ["holdout_ssim", "measured_fraction", "registered_fraction"];   // lower limits
  const limit = (g, k) => {
    const v = grades?.[g]?.[k];
    if (v === undefined) return "—";
    const ge = atLeast.includes(k);
    return `${ge ? "≥" : "≤"} ${FACTS[k]?.pct ? `${fmtNum(100 * v, 0)} %` : `${v}${FACTS[k]?.unit ?? ""}`}`;
  };
  const passes = (g, k) => {
    const v = facts[k], lim = grades?.[g]?.[k];
    if (v === null || v === undefined || lim === undefined) return false;
    return atLeast.includes(k) ? v >= lim : v <= lim;
  };
  return h("div", { class: "twin-gradebox" },
    h("div", { class: "row gap" }, gradeBadge(gr, { big: true })),
    h("p", { class: "small" }, GRADE_NOTE[gr.grade] || ""),
    report.qa?.camera_coverage ? h("div", { class: "chart-note" },
      h("b", report.qa.camera_coverage.ok ? "Solved camera coverage passed" : "Additional views needed"),
      h("p", `${report.qa.camera_coverage.distinct_views} distinct directions across the three training rings. Verification photos excluded.`),
      ...(report.qa.camera_coverage.retakes || []).slice(0, 6).map((t) => h("p",
        `${t.ring}: ${t.yaw_deg > 0 ? "subject left" : "subject right"} ${Math.abs(t.yaw_deg)}°, elevation ${t.pitch_deg}°`))) : null,
    report.qa?.apex_evidence?.ok === false ? h("p", { class: "chart-note" },
      "Nasal tip evidence is insufficient. Tip chords and free picking in the nose are withheld. Check the low profiles and local confidence.") : null,
    h("ul", { class: "twin-reasons small muted" }, (gr.reasons || []).map((r) => h("li", r))),
    table([
      { label: "Evidence", get: (k) => h("div", {}, FACTS[k]?.label || humanize(k), h("div", { class: "small muted" }, FACTS[k]?.why || "")) },
      { label: "Value", get: (k) => factValue(k, facts[k]), num: true, class: "nowrap" },
      { label: "A", get: (k) => h("span", { class: passes("A", k) ? "ok-text" : "muted" }, limit("A", k)), class: "nowrap" },
      { label: "B", get: (k) => h("span", { class: passes("B", k) ? "ok-text" : "muted" }, limit("B", k)), class: "nowrap" },
    ], Object.keys(FACTS).filter((k) => k in facts), { dense: true }));
}

function holdoutPanel(twinId, report, files, open) {
  const held = Object.values(report.qa?.holdouts || {});
  if (!held.length) return h("p", { class: "muted small" }, "No hold-out photographs in this capture.");
  return h("div", { class: "twin-holdouts" }, held.map((r) => {
    const px = r.parallax;
    const ev = r.evidence && files[r.evidence] ? files[r.evidence] : null;
    return h("div", { class: "twin-holdout" },
      h("div", { class: "row gap wrap" }, h("b", humanize(r.view || "hold-out")),
        Number.isFinite(r.yaw_deg) && Number.isFinite(r.pitch_deg)
          ? h("span", { class: "small muted" }, `Yaw ${fmtNum(r.yaw_deg, 1)}° · pitch ${fmtNum(r.pitch_deg, 1)}°`) : null,
        r.localised ? null : h("span", { class: "badge warn" }, "not localised")),
      r.rejection_reasons?.length ? h("p", { class: "small warn" }, r.rejection_reasons.join(" · ")) : null,
      ev ? h("button", { type: "button", class: "twin-evidence", title: "Open the evidence image", onclick: () => open(ev, `${humanize(r.view)} hold-out`) },
        h("img", { alt: `${r.view} hold-out: photograph, twin, colour difference, parallax depth`, "data-src": ev })) : null,
      h("div", { class: "kv small" },
        h("span", "SSIM"), h("b", fmtNum(r.ssim, 3)),
        h("span", "Colour error"), h("b", `${fmtNum(r.mean_abs_colour, 1)} / 255`),
        px ? [h("span", "Depth error"), h("b", `${fmtNum(px.error_median_mm, 3)} mm median · ${fmtNum(px.error_p90_mm, 2)} p90`),
          h("span", "Noise floor"), h("b", `${fmtNum(px.noise_floor_mm, 3)} mm`),
          h("span", "Checked"), h("b", `${fmtNum(100 * px.coverage, 0)} % of the face, ${px.sources?.length ?? 0} source frame(s)`)] : [h("span", "Depth"), h("b", "not measured")],
        r.landmark_median_mm !== undefined ? [h("span", "Landmarks"), h("b", `${fmtNum(r.landmark_median_mm, 2)} mm median`)] : null));
  }), h("p", { class: "chart-note" }, "Each evidence image: the hold-out photograph · the twin rendered into its camera · colour difference · ",
    "parallax depth error (blue: the twin lies behind the photographed surface, red: in front; ±1 mm full scale; dark: not measured)."));
}

function regionTable(report) {
  const held = Object.values(report.qa?.holdouts || {}).filter((r) => r.parallax?.regions);
  if (!held.length) return null;
  const regions = REGIONS.filter((r) => held.some((v) => v.parallax.regions[r]));
  const worst = report.grade?.worst_region;
  return h("div", {},
    table([
      { label: "Region", get: (r) => h("span", { class: r === worst ? "strong" : "" }, humanize(r), r === worst ? " (worst)" : "") },
      ...held.map((v) => ({ label: humanize(v.view), num: true, class: "nowrap", get: (r) => {
        const x = v.parallax.regions[r];
        return x ? `${fmtNum(x.error_p90_mm, 2)} (${x.offset_median_mm >= 0 ? "+" : ""}${fmtNum(x.offset_median_mm, 2)})` : "—";
      } })),
    ], regions, { dense: true, caption: "Depth error by region: 90th percentile, mm (median signed offset: + proud, − sunken)" }));
}

function scalePanel(report) {
  const c = report.scale?.check || {}, s = report.scale || {};
  return h("div", { class: "kv small" },
    h("span", "Check strip"), h("b", c.measured_mm != null ? `${fmtNum(c.measured_mm, 3)} mm for ${fmtNum(c.expected_mm, 1)} mm (${c.error_mm >= 0 ? "+" : ""}${fmtNum(c.error_mm, 3)} mm)` : "not seen: scale unverified"),
    h("span", "Scale card fit"), h("b", `${fmtNum(s.card_fit_rms_mm, 4)} mm RMS over ${s.card_corners ?? "—"} corners`),
    h("span", "Scale spread"), h("b", `${fmtNum(s.scale_sd_mm_per_100mm, 4)} mm per 100 mm (bootstrap over frames)`));
}

function distancesPanel(rows, show) {
  return h("div", { class: "twin-distances" }, table([
    { label: "Landmark pair", get: (r) => r.value == null ? h("span", { class: "muted" }, r.name) :
      h("button", { type: "button", class: "small ghost", title: "Locate the measurement on the model", onclick: () => show(r) }, icon("eye", 13), r.name) },
    { label: "Vertices", get: (r) => `${r.a}–${r.b}` },
    { label: "3D chord", get: (r) => r.value == null ? "Withheld" : `${fmtNum(r.value, 1)} mm`, num: true, class: "nowrap" },
  ], rows, { dense: true }),
  h("p", { class: "chart-note" }, "Template vertices approximate landmarks. A straight chord differs from an anatomical projection or surface path. Missing or unsupported pairs are withheld."));
}

function benchPanel(b) {
  if (!b) return null;
  const a = b.accuracy_mm || {};
  return h("div", {},
    h("div", { class: "kv small" },
      h("span", "Surface error"), h("b", `${fmtNum(a.median, 3)} mm median · ${fmtNum(a.p95, 2)} mm p95`),
      h("span", "Within 1 mm"), h("b", `${fmtNum(100 * (b.precision?.["1.0mm"] ?? b.f_score?.["1.0mm"] ?? 0), 1)} % of face vertices`),
      h("span", "Measured points"), h("b", `${fmtNum(b.measured_vertices_mm?.median, 3)} mm median · ${fmtNum(b.measured_vertices_mm?.p95, 2)} p95`),
      h("span", "Chamfer"), h("b", `${fmtNum(b.chamfer_mm, 3)} mm`),
      h("span", "Scale error"), h("b", `${fmtNum(b.implied_scale_error_percent, 3)} %`)),
    h("p", { class: "chart-note" }, "Compared with a rigid synthetic head in the scale card frame. These errors describe this test case alone."));
}

function capturePanel(report) {
  const c = report.capture || {}, s = report.sfm || {}, t = report.timings_s || {};
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  return h("div", { class: "kv small" },
    h("span", "Frames"), h("b", `${c.frames} + ${c.holdouts} hold-outs · ${c.device?.width}×${c.device?.height}`),
    h("span", "Set aside"), h("b", (c.qc?.rejected_for_photometry || []).length ? `${c.qc.rejected_for_photometry.join(", ")} (blur or exposure)` : "none"),
    h("span", "Cameras solved"), h("b", `${s.registered}/${s.capture_frames} · ${fmtNum(s.mean_reprojection_px, 2)} px reprojection`),
    h("span", "Surface"), h("b", `${report.topology?.vertices?.toLocaleString()} vertices, level ${report.topology?.level} of the canonical face`),
    h("span", "Provenance"), h("b", `${fmtNum(100 * (report.provenance?.measured || 0), 1)} % measured · ${fmtNum(100 * (report.provenance?.inferred || 0), 1)} % inferred`),
    total ? [h("span", "Reconstruction"), h("b", `${fmtNum(total / 60, 1)} min on the CPU`)] : null,
    h("span", "Materials"), h("b", report.provenance?.materials || ""));
}

// ------------------------------------------------------------------------------------------------ the page
/** The viewer for one twin: the 3D stage and the evidence beside it. */
export function twinViewer(twinId, { record = null } = {}) {
  const root = h("div", { class: "studio twin" });
  if (!webglAvailable()) {
    root.append(h("div", { class: "callout tone-warning" }, icon("alert", 14), h("span", "The twin viewer needs WebGL 2, which this browser does not offer.")));
    return root;
  }
  const canvas = h("canvas", { class: "studio-canvas", role: "img", "aria-label": "3D face twin" });
  const layer = h("div", { class: "split-layer" });
  const direction = h("div", { class: "twin-direction" });
  const marks = s("svg", { class: "twin-marks", "aria-hidden": "true" });
  const readout = h("div", { class: "studio-readout", "aria-live": "polite" });
  const wrap = h("div", { class: "studio-stage" }, canvas, layer, marks, direction, readout, h("div", { class: "loading" }, "Loading the twin…"));
  const viewBar = h("div", { class: "studio-views" });
  const tools = h("div", { class: "stage-toolbar" });
  const legend = h("div", { class: "twin-legend" });
  const panel = h("div", { class: "studio-panel" }, h("div", { class: "loading" }, "Loading the evidence…"));
  root.append(h("div", { class: "studio-main" }, h("div", { class: "studio-left" }, tools, viewBar, wrap, legend), panel));

  (async () => {
    const [rec, protocol] = await Promise.all([record || api.get(`/v1/twins/${twinId}`), api.get("/v1/twins/protocol").catch(() => null)]);
    if (rec.state !== "done") {
      wrap.replaceChildren(empty(rec.state === "failed" ? `The reconstruction failed: ${rec.error || "unknown error"}` : `The twin is ${humanize(rec.state)}.`, "info"));
      panel.replaceChildren();
      return;
    }
    const [report, glb] = await Promise.all([api.get(rec.report), fetchBuffer(rec.files["twin.glb"])]);
    if (!rec.capture_id || rec.capture_id !== report.capture_id || rec.grade?.grade !== report.grade?.grade) {
      throw new Error("The reconstruction report does not match this capture.");
    }
    const verified = await verifyAsset(glb, report.files?.["twin.glb"]);
    const g = parseTwinGlb(glb);
    const blocked = measurementBlock(report, g, protocol?.grades, verified);
    const threshold = report.qa?.measurement_policy?.min_confidence ?? 0.5;
    const observedPath = "textures/observed.jpg";
    const [albedo, orm, observed] = await Promise.all([texture(g.albedo, true), texture(g.orm, false),
      rec.files[observedPath] ? fetchBuffer(rec.files[observedPath]).then(async (b) =>
        await verifyAsset(b, report.files?.[observedPath]) ? texture(new Blob([b], { type: "image/jpeg" }), true) : null) : null]);
    if (!root.isConnected) { for (const t of [albedo, orm, observed]) t?.image?.close?.(); return; }
    wrap.querySelector(".loading")?.remove();
    const v = new TwinView(g, { albedo, orm, observed }, canvas, { direction, marks, readout,
      onPatchError: () => {
        diffusion.checked = false;
        diffusion.parentElement?.remove();
        panel.prepend(h("div", { class: "callout tone-warning" }, icon("alert", 13),
          h("span", "Skin scattering is unavailable. Using standard studio light.")));
      } });
    const state = { display: "photo", measure: false, points: [] };
    const labels = g.region ? regionLabels(v, layer) : [];

    const files = rec.files || {};
    const evidence = Object.fromEntries(Object.entries(files).filter(([k]) => k.startsWith("qa/")));
    const dlg = h("dialog", { class: "dialog twin-lightbox" });
    document.body.append(dlg);
    v.stage.disposers.push(() => { dlg.remove(); hideTip(); });
    const open = async (url, title) => {
      const src = await api.blob(url);
      dlg.replaceChildren(h("form", { method: "dialog" }, h("div", { class: "row gap" }, h("h2", title), h("button", { class: "ghost small", value: "close" }, "Close")),
        h("img", { src, alt: title, class: "twin-lightbox-img" })));
      dlg.showModal();
    };

    const slider = h("div", { class: "split-handle", role: "slider", tabindex: 0, "aria-label": "Photoreal share",
      "aria-valuemin": 5, "aria-valuemax": 95, "aria-valuenow": 50 }, h("i"));
    const compare = h("div", { class: "split-layer" }, h("span", { class: "split-label l" }, "Photoreal"),
      h("span", { class: "split-label r" }, "Shape"), slider);
    wrap.append(compare);
    const splitAt = (value) => {
      v.split = Math.min(0.95, Math.max(0.05, value));
      slider.style.left = v.split * 100 + "%";
      slider.setAttribute("aria-valuenow", Math.round(100 * v.split));
      v.stage.request();
    };
    slider.addEventListener("pointerdown", (e) => slider.setPointerCapture(e.pointerId));
    slider.addEventListener("pointermove", (e) => {
      if (!slider.hasPointerCapture(e.pointerId)) return;
      const rect = canvas.getBoundingClientRect();
      splitAt((e.clientX - rect.left) / rect.width);
    });
    slider.addEventListener("keydown", (e) => {
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) { e.preventDefault(); splitAt(v.split + (e.key === "ArrowLeft" ? -0.05 : 0.05)); }
    });

    const key = (i, label) => h("span", { class: "twin-key" }, h("i", { style: { background: cat()[i] } }), label);
    const note = (text) => h("p", { class: "chart-note" }, text);
    const setLegend = () => {
      const m = state.display;
      compare.hidden = m !== "compare";
      light.disabled = !["photo", "shape", "compare"].includes(m);
      diffusion.disabled = !["photo", "compare"].includes(m);
      if (m === "confidence") legend.replaceChildren(colorBar({ min: 0, max: 1, colors: SEQ, label: "Photometric agreement from 0 (low) to 1 (high)" }));
      else if (m === "provenance") legend.replaceChildren(h("div", { class: "row gap wrap small" },
        ...["measured", "inferred", "prior"].map((type, i) => key(i, type + " · " + fmtNum(100 * (report.provenance?.[type] || 0), 1) + " %"))));
      else if (m === "coverage") legend.replaceChildren(h("div", { class: "row gap wrap small" },
        key(0, "Photographed colour"), key(1, "Filled colour"), h("span", "Vertex samples · independent of shape evidence")));
      else if (m === "regions") legend.replaceChildren(h("div", { class: "row gap wrap small" },
        ...REGIONS.map((r, i) => key(i, humanize(r))), h("span", "L and R follow the subject.")));
      else if (m === "observed") legend.replaceChildren(note("Blended capture colours, including filled gaps. No studio lighting or filmic tone mapping."));
      else if (m === "shape") legend.replaceChildren(note("The reconstructed surface in clay includes inferred areas. Check Provenance before judging a contour."));
      else if (m === "compare") legend.replaceChildren(note("Drag the divider or use the arrow keys. Both sides use the same mesh, camera and light."));
      else legend.replaceChildren(note("Drag to rotate and scroll or pinch to zoom. Skin reflectance and light scattering are simulated."));
      for (const l of labels) l.el.style.display = m === "regions" ? "" : "none";
      v.labels = m === "regions" ? labels : [];
    };
    const setMeasure = (active, points = [], text = "") => {
      state.measure = active;
      state.points = points;
      measureBtn.classList.toggle("primary", active);
      measureBtn.classList.toggle("ghost", !active);
      measureBtn.setAttribute("aria-pressed", String(active));
      canvas.classList.toggle("measuring", active);
      v.showMeasure(points, text || (active ? "Select a measured point" : ""));
    };
    const measureBtn = h("button", { type: "button", class: "small ghost", "aria-pressed": "false", disabled: Boolean(blocked),
      title: blocked || "Click two locally supported points on the face",
      onclick: () => { if (!blocked) setMeasure(!state.measure); } }, icon(blocked ? "lock" : "ruler", 13), "Measure");
    const light = h("input", { type: "range", min: -90, max: 90, value: v.lightAz, "aria-label": "Key light direction",
      oninput: (e) => v.setLight(+e.target.value) });
    const diffusion = h("input", { type: "checkbox", checked: v.scattering, onchange: (e) => {
      v.scattering = e.target.checked;
      v.stage.request();
    } });
    const visible = { observed, confidence: g.confidence, provenance: g.provenance, regions: g.region, coverage: g.observed };
    const modes = DISPLAYS.filter(({ value }) => !(value in visible) || visible[value]);
    tools.replaceChildren(segmented(modes, state.display, (m) => { state.display = m; v.setDisplay(m); setLegend(); }, { label: "Display" }),
      h("div", { class: "row gap wrap twin-params" },
        h("label", { class: "row gap small muted twin-light" }, icon("sun", 12), "Light", light),
        ...(v.scatter ? [h("label", { class: "check small" }, diffusion, "Skin diffusion")] : []),
        h("span", { class: "spacer" }), measureBtn));
    const deselect = () => {
      for (const b of viewBar.querySelectorAll("button")) { b.classList.remove("on"); b.setAttribute("aria-pressed", "false"); }
    };
    viewBar.replaceChildren(...Object.entries(VIEWS).map(([k, d]) => h("button", {
      type: "button", class: k === "front" ? "on" : "", "aria-pressed": String(k === "front"), title: d.title || d.label + " view",
      dataset: { view: k }, onclick: (e) => {
        deselect();
        e.currentTarget.classList.add("on"); e.currentTarget.setAttribute("aria-pressed", "true");
        v.setView(k);
      } }, d.label)));
    setLegend();

    const showPair = (row) => {
      if (blocked || row.value == null) return;
      // The nasal tip can obscure both alar landmarks in a frontal projection.
      const view = row.key.startsWith("nasal_width ") ? "basal" : "front";
      viewBar.querySelector(`[data-view="${view}"]`).click();
      setMeasure(true, [v.vertex(row.a), v.vertex(row.b)], row.name + " · " + fmtNum(row.value, 1) + " mm · 3D chord");
      wrap.scrollIntoView({ block: "nearest" });
    };

    // A drag, cancelled tap or multi-touch zoom must never place endpoints.
    let down = null;
    canvas.addEventListener("pointerdown", (e) => { down = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null; });
    canvas.addEventListener("pointercancel", () => { down = null; });
    canvas.addEventListener("pointerup", (e) => {
      const start = down;
      down = null;
      if (blocked || !state.measure || start?.id !== e.pointerId || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
      const hit = v.pick(e);
      if (!hit) return;
      const current = state.points.length === 2 ? [] : state.points;
      if (report.qa?.apex_evidence?.ok !== true && (report.subject?.synthetic !== true || report.qa?.apex_evidence) &&
          (!g.region || hit.ids.some((i) => g.region[i] === 0))) {
        setMeasure(true, current, "Nose picking withheld. Nasal tip evidence is insufficient.");
        return;
      }
      if (!supported(g, hit.ids, threshold)) {
        setMeasure(true, current, "Insufficient local evidence. Check Provenance and select another point.");
        return;
      }
      const points = [...current, hit.point];
      setMeasure(true, points, points.length === 2 ? fmtNum(points[0].distanceTo(points[1]) * 1000, 1) + " mm · 3D chord" : "Select the second point");
    });
    canvas.addEventListener("pointermove", (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; deselect(); }
      if (e.buttons || !["confidence", "provenance", "regions", "coverage"].includes(state.display)) return hideTip();
      const hit = v.pick(e);
      if (!hit) return hideTip();
      const i = hit.id, rows = [];
      if (g.confidence) rows.push({ k: "confidence", v: fmtNum(g.confidence[i], 2) });
      if (g.provenance) rows.push({ k: "provenance", v: ["measured", "inferred", "prior"][g.provenance[i]] });
      if (g.region) rows.push({ k: "region", v: humanize(REGIONS[g.region[i]] || "") });
      if (g.observed) rows.push({ k: "colour", v: g.observed[i] === 1 ? "photographed" : "filled" });
      rows.push({ k: "triangle", v: !blocked && supported(g, hit.ids, threshold) ? "eligible" : "view only" });
      tip(e, rows, "Nearest vertex " + i);
    });
    canvas.addEventListener("pointerleave", () => hideTip());

    const sec = (title, ...body) => h("section", { class: "twin-sec" }, h("h4", { class: "sec" }, title), ...body);
    const downloads = h("div", { class: "row gap wrap" }, [["twin.glb", "GLB (full)"], ["twin_lod1.glb", "GLB · LOD 1"], ["twin_lod2.glb", "GLB · LOD 2"], ["twin.ply", "PLY (mm)"], ["textures/coverage.png", "Colour mask"]]
      .filter(([f]) => files[f]).map(([f, label]) => h("button", { type: "button", class: "small ghost", onclick: async () => {
        try {
          const bytes = await fetchBuffer(files[f]);
          if (!await verifyAsset(bytes, report.files?.[f])) throw new Error("Cannot verify this file against the report.");
          const url = URL.createObjectURL(new Blob([bytes]));
          const a = h("a", { href: url, download: `${twinId}-${f.split("/").pop()}` });
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) { toast(errorText(err), "critical"); }
      } }, icon("download", 12), label)));
    const surface = report.refine?.passes?.find(x => x.stage === "surface");
    const conflict = surface && (surface.contact_pairs || surface.suspect_triangles);
    panel.replaceChildren(
      blocked ? h("div", { class: "callout tone-warning" }, icon("lock", 13), h("span", blocked)) : "",
      conflict ? h("div", { class: "callout tone-warning" }, icon("alert", 13),
        h("span", `${surface.contact_pairs} non-adjacent triangle contacts and ${surface.suspect_triangles} local normal conflicts. Affected points are excluded from measurement.`)) : "",
      rec.synthetic ? h("div", { class: "callout tone-info" }, icon("info", 13), h("span",
        report.qa?.bench ? "Synthetic benchmark using a public reference head." : "Declared synthetic. Source has not been independently verified.")) : "",
      sec("Grade", gradePanel(report, report.grade?.limits || protocol?.grades)),
      blocked ? "" : sec("Landmark distances", distancesPanel(landmarkRows(report, g, blocked), showPair)),
      sec("Hold-out photographs", holdoutPanel(twinId, report, evidence, open), regionTable(report)),
      sec("Scale", scalePanel(report)),
      report.qa?.bench ? sec("Against ground truth (bench)", benchPanel(report.qa.bench)) : "",
      sec("Capture and reconstruction", capturePanel(report)),
      sec("Files", downloads, h("p", { class: "chart-note" }, `glTF uses metres and PLY uses millimetres. The face frame points up (+y), outward (+z) and to the subject's left (+x). ${blocked ? "All files are for viewing only." : "Reduced meshes are for viewing only."} Captured ${fmtTime(rec.created_at, { date: true })}.`)));
    for (const img of panel.querySelectorAll("img[data-src]")) api.blob(img.dataset.src).then((u) => { if (u) img.src = u; });
  })().catch((e) => {
    wrap.replaceChildren(empty(`The twin could not be shown: ${errorText(e)}`, "alert"));
    panel.replaceChildren();
  });
  return root;
}

// ------------------------------------------------------------------------------------------------ twin page
const STAGE_TEXT = {
  qc: "Checking every photograph", kit: "Finding the scale card and the check strip", sfm: "Solving the camera positions",
  scale: "Setting the metric scale", landmarks: "Finding the face's landmarks", fit: "Fitting the face surface",
  refine: "Measuring the surface from the photographs", surface: "Checking local surface geometry", bake: "Building the skin textures",
  qa: "Checking the twin against the hold-outs", export: "Writing the twin",
};

/** A twin: its progress while it is reconstructed, then the viewer. */
export function twinPage(twinId, { canAct = false, canDelete = false } = {}) {
  const root = h("div", { class: "page twin-page" });
  const top = h("div", { class: "run-head" });
  const main = h("div", {}, h("div", { class: "loading big" }, "Loading the twin…"));
  root.append(top, main);
  const act = async (fn, okText) => {
    try { await fn(); if (okText) toast(okText, "good"); await load(); } catch (e) { toast(errorText(e), "critical"); }
  };
  const remove = h("button", { type: "button", class: "ghost small", onclick: () => {
    if (!confirm("Erase this twin and its photographs from this server? This cannot be undone.")) return;
    api.request("DELETE", `/v1/twins/${twinId}`).then(() => { toast("Erased.", "good"); location.hash = `#/case/${top.dataset.case || ""}`; })
      .catch((e) => toast(errorText(e), "critical"));
  } }, icon("x", 13), "Erase");
  async function load() {
    const rec = await api.get(`/v1/twins/${twinId}`);
    top.dataset.case = rec.case_ref;
    top.replaceChildren(h("div", { class: "crumbs" }, h("a", { href: `#/case/${rec.case_ref}` }, `Case ${rec.case_ref}`), " · 3D twin"),
      h("div", { class: "run-title" }, h("h1", rec.capture_id || twinId), rec.grade ? gradeBadge(rec.grade, { big: true }) : h("span", { class: "badge" }, humanize(rec.state)),
        canDelete && !["queued", "running"].includes(rec.state) ? remove : null),
      h("p", { class: "run-question muted" }, rec.synthetic
        ? "Marked as synthetic for the research workspace."
        : `Captured ${fmtTime(rec.created_at, { date: true })} by ${rec.created_by}.${rec.expires_at ? " Temporary files expire " + fmtTime(new Date(rec.expires_at * 1000).toISOString(), { date: true }) + "." : ""}`));
    if (rec.state === "done") { main.replaceChildren(card(null, twinViewer(twinId, { record: rec }))); return; }
    const k = Object.keys(STAGE_TEXT), at = rec.stage ? k.indexOf(rec.stage) : -1;
    const body = [];
    if (rec.state === "queued" || rec.state === "running") {
      body.push(h("p", rec.state === "queued" ? "Waiting for the reconstruction worker…" : "Reconstructing: about five minutes on the server's CPU."),
        h("progress", { max: 1, value: rec.progress || 0, class: "capture-progress" }),
        h("ol", { class: "twin-stages" }, k.map((x, i) => h("li", { class: i < at ? "done" : i === at ? "on" : "" },
          i < at ? icon("check", 11) : i === at ? icon("clock", 11) : h("span", { class: "dot" }), STAGE_TEXT[x]))),
        (rec.log || []).length ? h("pre", { class: "twin-log" }, rec.log.slice(-4).join("\n")) : null);
      setTimeout(() => { if (root.isConnected) load().catch(() => {}); }, 2500);
    } else if (rec.state === "ready") {
      body.push(h("p", `All ${rec.frames?.expected} photographs are here.`),
        canAct ? h("button", { type: "button", class: "primary", onclick: () => act(() => api.post(`/v1/twins/${twinId}/reconstruct`), "Reconstruction started.") }, icon("play", 13), "Reconstruct") : null);
    } else if (rec.state === "failed") {
      body.push(h("div", { class: "callout tone-critical" }, icon("alert", 14), h("span", `The reconstruction failed: ${rec.error || "unknown error"}`)),
        canAct ? h("button", { type: "button", class: "small", onclick: () => act(() => api.post(`/v1/twins/${twinId}/reconstruct`), "Reconstruction started again.") }, icon("refresh", 13), "Try again") : null);
    } else if (rec.state === "awaiting_frames") {
      body.push(h("p", `${rec.frames?.received} of ${rec.frames?.expected} photographs arrived; the upload stopped before the rest. Start a new capture from the case, and erase this one.`));
    }
    main.replaceChildren(card("Reconstruction", { icon: "cube" }, body));
  }
  load().catch((e) => main.replaceChildren(empty(errorText(e), "alert")));
  return root;
}

// ------------------------------------------------------------------------------------------------ list
/** The twins of one case, for the case page. */
export async function twinList(caseRef, { canCapture }) {
  const { twins } = await api.get(`/v1/twins?case_ref=${encodeURIComponent(caseRef)}`);
  return h("div", {},
    twins.length ? h("ul", { class: "run-list big" }, twins.map((t) => h("li", {}, h("a", { class: "run-link", href: `#/twin/${t.twin_id}` },
      t.grade ? gradeBadge(t.grade) : h("span", { class: "badge" }, humanize(t.state)),
      h("span", { class: "run-id" }, t.capture_id || t.twin_id),
      h("span", { class: "run-routes muted" }, t.synthetic ? "synthetic" : fmtTime(t.created_at, { date: true })))))) : h("p", { class: "muted" }, "No 3D twins yet."),
    canCapture ? h("a", { class: "btn-link primary small", href: `#/capture/${caseRef}` }, icon("camera", 13), "New phone capture") : null);
}
