// The 3D twin viewer: a face reconstructed from a phone capture (plasticraft/twin), shown with the evidence that says
// how far to trust it.
//
// - Displays: photoreal (the delit albedo under studio light, with pre-integrated skin scattering), as photographed
//   (the blended photographs, unlit), shape (clay, to judge the surface alone), per-vertex confidence, provenance
//   (measured by multi-view photometry or inferred from the fitted template) and the face regions, labelled on the face.
// - Views: front, both obliques and profiles, the basal view and a nasal close-up; a movable key light.
// - Measure: two points on the surface, straight-line distance in millimetres. Refused on a grade C twin.
// - Evidence: the grade and the facts that decided it, the hold-out photographs (photo | twin | colour difference |
//   parallax depth), the scale check, clinical distances, provenance, and the bench's ground truth when synthetic.
import { THREE, createStage, roomEnvironment, studioLights, skinPatch, rampColors, stageBackground, webglAvailable,
  LUT_MAX_CURVATURE } from "./gl3d.js";
import * as HM from "./head_math.js";
import { api, h, icon, fmtNum, segmented, table, card, empty, errorText, toast, humanize, fmtTime } from "./core.js";

import { SEQ, colorBar, tip, hideTip } from "./charts.js";

export const REGIONS = ["nose", "eyes", "lips", "chin", "forehead", "cheeks", "other"];
// categorical slots in their fixed order (validated palette); regions also carry labels on the face
const CAT = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"],
};
const cat = () => CAT[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
export const GRADE_TEXT = { A: "Measurement grade", B: "Planning grade", C: "Viewing only" };
const GRADE_NOTE = {
  A: "Every limit for measurement is met: distances on this twin may be used, with the uncertainty below.",
  B: "Good enough to plan and to show, not to measure: at least one measurement limit is not met.",
  C: "For viewing only. Do not take measurements from this twin.",
};
const FACTS = {
  check_error_mm: { label: "Check strip error", unit: " mm", d: 3, why: "A second printed length, never used to set the scale" },
  holdout_depth_mm: { label: "Hold-out depth error (median)", unit: " mm", d: 3, why: "Parallax against photographs the reconstruction never used" },
  holdout_region_p90_mm: { label: "Worst region depth error (p90)", unit: " mm", d: 2, why: "Nose, eyes, lips and chin, each at its worst hold-out view" },
  holdout_ssim: { label: "Hold-out image similarity (SSIM)", unit: "", d: 3, why: "The twin rendered into the hold-out cameras, against the photographs" },
  holdout_landmark_mm: { label: "Hold-out landmark distance", unit: " mm", d: 2, why: "Detector noise dominates: a guard against a gross misfit only" },
  measured_fraction: { label: "Surface measured by photometry", unit: "", d: 3, pct: true, why: "The rest is inferred from the fitted template" },
  registered_fraction: { label: "Frames registered", unit: "", d: 3, pct: true, why: "Capture frames whose camera pose was solved" },
};
const SCATTER_WEIGHT = 0.38;

export const VIEWS = {
  front: { label: "Front", az: 0, el: 4, dist: 1 },
  left: { label: "Left oblique", az: 45, el: 4, dist: 1, title: "The subject's left side, 45°" },
  right: { label: "Right oblique", az: -45, el: 4, dist: 1, title: "The subject's right side, 45°" },
  lprofile: { label: "Left profile", az: 90, el: 2, dist: 1 },
  rprofile: { label: "Right profile", az: -90, el: 2, dist: 1 },
  basal: { label: "Basal", az: 0, el: -58, dist: 0.95, title: "Inferior view of the nasal base: both rims and the columella" },
  nose: { label: "Nasal close-up", az: 38, el: -6, dist: 0.45, nose: true },
};

const DISPLAYS = [
  { value: "photo", label: "Photoreal", title: "The albedo under studio light, with skin scattering" },
  { value: "observed", label: "As photographed", title: "The blended photographs, unlit: what the cameras saw" },
  { value: "shape", label: "Shape", title: "The surface alone, in clay" },
  { value: "confidence", label: "Confidence", title: "How well the photographs agreed on each point (0–1)" },
  { value: "provenance", label: "Provenance", title: "Measured from the photographs, or inferred from the template" },
  { value: "regions", label: "Regions" },
];

// ------------------------------------------------------------------------------------------------ glTF binary
/** The twin's GLB (plasticraft/twin/export.py): one primitive, its custom per-vertex attributes and embedded images. */
export function parseTwinGlb(buf) {
  const dv = new DataView(buf);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a glTF binary");
  let off = 12, json = null, bin = null;
  while (off + 8 <= dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true), start = off + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, start, len)));
    else if (type === 0x004e4942) bin = buf.slice(start, start + len); // a copy starts at 0: typed views align
    off = start + len;
  }
  if (!json || !bin) throw new Error("glTF binary without JSON or BIN chunk");
  if ((json.extensionsRequired || []).length) throw new Error(`glTF needs ${json.extensionsRequired.join(", ")}`);
  const COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
  const read = (i) => {
    if (i === undefined) return null;
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView], C = TYPES[a.componentType], n = COMPS[a.type];
    if (!C || !n || (bv.byteStride && bv.byteStride !== n * C.BYTES_PER_ELEMENT)) throw new Error("unsupported glTF accessor layout");
    return new C(bin, (bv.byteOffset || 0) + (a.byteOffset || 0), a.count * n).slice();
  };
  const prim = json.meshes[0].primitives[0], at = prim.attributes;
  const mat = (json.materials || [])[prim.material ?? 0] || {}, pbr = mat.pbrMetallicRoughness || {};
  const image = (ref) => {
    if (!ref) return null;
    const im = json.images[json.textures[ref.index].source], bv = json.bufferViews[im.bufferView];
    return new Blob([new Uint8Array(bin, bv.byteOffset || 0, bv.byteLength)], { type: im.mimeType });
  };
  return {
    positions: read(at.POSITION), normals: read(at.NORMAL), uvs: read(at.TEXCOORD_0), indices: read(prim.indices),
    confidence: read(at._CONFIDENCE), provenance: read(at._PROVENANCE), region: read(at._REGION),
    albedo: image(pbr.baseColorTexture), orm: image(pbr.metallicRoughnessTexture),
    ior: mat.extensions?.KHR_materials_ior?.ior ?? 1.5, extras: json.extras || {},
  };
}

async function texture(blob, srgb) {
  if (!blob) return null;
  const bmp = await createImageBitmap(blob);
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
  constructor(g, tex, canvas, { onPatchError } = {}) {
    this.g = g;
    this.canvas = canvas;
    const stage = this.stage = createStage(canvas, { toneMapping: THREE.AgXToneMapping, exposure: 1.05 });
    const r = stage.renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(stageBackground());
    this.scene.environment = roomEnvironment(r);
    this.scene.environmentIntensity = 0.55;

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
    // MediaPipe landmark 1 is the nasal tip: vertex 1 at every level of the twin's topology
    this.tip = new THREE.Vector3(g.positions[3], g.positions[4], g.positions[5]);
    this.mesh = new THREE.Mesh(geo, null);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.scene.add(this.mesh);
    this.lights = studioLights(this.scene, this.centre, 0.75 * this.span);
    this.lightAz = 30;

    const photo = new THREE.MeshPhysicalMaterial({ map: tex.albedo, roughnessMap: tex.orm, roughness: 1, metalness: 0,
      aoMap: tex.orm, aoMapIntensity: 1, specularIntensity: 1, ior: g.ior, envMapIntensity: 1, side: THREE.DoubleSide });
    this.materials = {
      photo: skinPatch(photo, { scatter: SCATTER_WEIGHT, onPatchError }),
      observed: new THREE.MeshBasicMaterial({ map: tex.observed || tex.albedo, side: THREE.DoubleSide }),
      shape: new THREE.MeshStandardMaterial({ color: 0xd6cfc8, roughness: 0.62, metalness: 0, side: THREE.DoubleSide }),
      overlay: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, side: THREE.DoubleSide }),
    };
    this.display = "photo";
    this.mesh.material = this.materials.photo;

    // measurement markers, drawn over the surface
    const dot = new THREE.SphereGeometry(0.0009, 16, 12);
    const mk = () => {
      const m = new THREE.Mesh(dot, new THREE.MeshBasicMaterial({ color: 0x111111, depthTest: false }));
      m.renderOrder = 10; m.visible = false; this.scene.add(m); return m;
    };
    this.markers = [mk(), mk()];
    this.line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({ color: 0x111111, depthTest: false }));
    this.line.renderOrder = 10; this.line.visible = false;
    this.scene.add(this.line);

    this.camera = new THREE.PerspectiveCamera(19, 1, 0.01, 20);
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.6 * this.span;
    this.controls.maxDistance = 8 * this.span;
    this.controls.addEventListener("change", () => stage.request());
    this.labels = [];
    this.setView("left", { instant: true });

    stage.onResize = (w, hh) => { this.camera.aspect = w / hh; this.camera.updateProjectionMatrix(); };
    stage.draw = () => this.draw();
    stage.animate = () => this.tick();
    stage.disposers.push(() => {
      this.controls.dispose();
      for (const m of Object.values(this.materials)) m.dispose();
      for (const t of Object.values(tex)) t?.dispose?.();
      geo.dispose(); dot.dispose();
      this.scene.environment?.dispose();
    });
    stage.request();
  }

  setDisplay(mode) {
    const g = this.g, colors = this.geometry.getAttribute("color");
    this.display = mode;
    if (mode === "confidence" && g.confidence) colors.array.set(rampColors(g.confidence, 0, 1, SEQ));
    if (mode === "provenance" && g.provenance) colors.array.set(rampColors(g.provenance, 0, 1, cat().slice(0, 2)));
    if (mode === "regions" && g.region) {
      const c = cat(), out = new Float32Array(g.region.length * 3), col = new THREE.Color();
      for (let i = 0; i < g.region.length; i++) {
        col.set(c[Math.min(c.length - 1, g.region[i])]);
        out[3 * i] = col.r; out[3 * i + 1] = col.g; out[3 * i + 2] = col.b;
      }
      colors.array.set(out);
    }
    colors.needsUpdate = true;
    this.mesh.material = ["confidence", "provenance", "regions"].includes(mode) ? this.materials.overlay : this.materials[mode];
    this.stage.request();
  }

  setView(name, { instant = false } = {}) {
    const v = VIEWS[name] || VIEWS.front;
    const target = (v.nose ? this.tip.clone().lerp(this.centre, 0.25) : this.centre.clone());
    const d = 3.6 * this.span * v.dist;
    const az = THREE.MathUtils.degToRad(v.az), el = THREE.MathUtils.degToRad(v.el);
    const to = target.clone().add(new THREE.Vector3(d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az)));
    if (instant) {
      this.camera.position.copy(to); this.controls.target.copy(target); this.controls.update(); this.tween = null;
    } else {
      this.tween = { t0: performance.now(), from: this.camera.position.clone(), fromT: this.controls.target.clone(), to, toT: target };
    }
    this.stage.request();
  }

  setLight(az) { this.lightAz = az; this.lights.place(az, 28); this.stage.request(); }

  tick() {
    let moving = this.controls.update();
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.t0) / 450), e = k * k * (3 - 2 * k);
      this.camera.position.lerpVectors(this.tween.from, this.tween.to, e);
      this.controls.target.lerpVectors(this.tween.fromT, this.tween.toT, e);
      this.camera.lookAt(this.controls.target);
      if (k >= 1) this.tween = null;
      moving = true;
    }
    return moving;
  }

  draw() {
    this.scene.background.set(stageBackground());
    this.stage.renderer.render(this.scene, this.camera);
    const w = this.canvas.clientWidth, hh = this.canvas.clientHeight, p = new THREE.Vector3();
    for (const l of this.labels) {
      p.copy(l.at).project(this.camera);
      const facing = l.normal.dot(this.camera.position.clone().sub(l.at)) > 0;
      l.el.style.left = `${((p.x + 1) / 2) * w}px`;
      l.el.style.top = `${((1 - p.y) / 2) * hh}px`;
      l.el.classList.toggle("hidden", !facing);
    }
  }

  /** The surface point under the pointer: position (metres), nearest vertex. */
  pick(evt) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((evt.clientX - rect.left) / rect.width) * 2 - 1, -((evt.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.mesh, false)[0];
    if (!hit) return null;
    const f = hit.face, bc = hit.barycoord;
    return { point: hit.point.clone(), id: bc.x >= bc.y && bc.x >= bc.z ? f.a : bc.y >= bc.z ? f.b : f.c };
  }

  showMeasure(points) {
    this.markers.forEach((m, i) => { m.visible = Boolean(points[i]); if (points[i]) m.position.copy(points[i]); });
    this.line.visible = points.length === 2;
    if (points.length === 2) this.line.geometry.setFromPoints(points);
    this.stage.request();
  }
}

/** Region labels on the face: each on the region's own vertex nearest its centre (for the paired regions, the
 * subject's left side, which faces the opening view), so a label never lands between two eyes or two cheeks. */
function regionLabels(v, layer) {
  const g = v.g, n = g.region.length, P = g.positions, nrm = v.geometry.getAttribute("normal");
  const PAIRED = new Set(["eyes", "cheeks"]);
  return REGIONS.map((name, r) => {
    if (name === "other") return null;
    const inRegion = (i) => g.region[i] === r && (!PAIRED.has(name) || P[3 * i] > 0);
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
    const el = h("div", { class: "mesh3d-marker" }, h("i", { style: { background: cat()[r] } }), h("span", humanize(name)));
    layer.append(el);
    return { at, normal, el };
  }).filter(Boolean);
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
        r.localised ? null : h("span", { class: "badge warn" }, "not localised")),
      ev ? h("button", { type: "button", class: "twin-evidence", title: "Open the evidence image", onclick: () => open(ev, `${humanize(r.view)} hold-out`) },
        h("img", { alt: `${r.view} hold-out: photograph, twin, colour difference, parallax depth`, "data-src": ev })) : null,
      h("div", { class: "kv small" },
        h("span", "SSIM"), h("b", fmtNum(r.ssim, 3)),
        h("span", "Colour error"), h("b", `${fmtNum(r.mean_abs_colour, 1)} / 255`),
        px ? [h("span", "Depth error"), h("b", `${fmtNum(px.error_median_mm, 3)} mm median · ${fmtNum(px.error_p90_mm, 2)} p90`),
          h("span", "Noise floor"), h("b", `${fmtNum(px.noise_floor_mm, 3)} mm`),
          h("span", "Checked"), h("b", `${fmtNum(100 * px.coverage, 0)} % of the face, ${px.sources.length} source frame(s)`)] : [h("span", "Depth"), h("b", "not measured")],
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

function distancesPanel(report) {
  const d = report.qa?.clinical_distances_mm || {}, bench = report.qa?.bench?.clinical_distances_mm;
  const rows = Object.entries(d).map(([k, v]) => ({ k, v, e: bench?.[k]?.error }));
  return table([
    { label: "Distance", get: (r) => r.k.replace(/_/g, " ") },
    { label: "Twin", get: (r) => `${fmtNum(r.v, 2)} mm`, num: true, class: "nowrap" },
    ...(bench ? [{ label: "vs truth", get: (r) => `${r.e >= 0 ? "+" : ""}${fmtNum(r.e, 2)}`, num: true, class: "nowrap" }] : []),
  ], rows, { dense: true });
}

function benchPanel(b) {
  if (!b) return null;
  const a = b.accuracy_mm || {};
  return h("div", {},
    h("div", { class: "kv small" },
      h("span", "Surface error"), h("b", `${fmtNum(a.median, 3)} mm median · ${fmtNum(a.p95, 2)} mm p95`),
      h("span", "Within 1 mm"), h("b", `${fmtNum(100 * (b.f_score?.["1.0mm"] ?? 0), 1)} % of the surface`),
      h("span", "Measured points"), h("b", `${fmtNum(b.measured_vertices_mm?.median, 3)} mm median · ${fmtNum(b.measured_vertices_mm?.p95, 2)} p95`),
      h("span", "Chamfer"), h("b", `${fmtNum(b.chamfer_mm, 3)} mm`),
      h("span", "Scale error"), h("b", `${fmtNum(b.implied_scale_error_percent, 3)} %`)),
    h("p", { class: "chart-note" }, "Against the bench's exact ground truth, in the scale card's frame with no alignment fitted. A synthetic, rigid subject: an upper bound on what a real capture reaches."));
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
  const readout = h("div", { class: "studio-readout", "aria-live": "polite" });
  const wrap = h("div", { class: "studio-stage" }, canvas, layer, readout, h("div", { class: "loading" }, "Loading the twin…"));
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
    const g = parseTwinGlb(glb);
    const [albedo, orm, observed] = await Promise.all([texture(g.albedo, true), texture(g.orm, false),
      rec.files["textures/observed.jpg"] ? fetchBuffer(rec.files["textures/observed.jpg"]).then((b) => texture(new Blob([b], { type: "image/jpeg" }), true)) : null]);
    wrap.querySelector(".loading")?.remove();
    let patchError = null;
    const v = new TwinView(g, { albedo, orm, observed }, canvas, { onPatchError: (e) => { patchError = e; console.warn("skin shading", e); } });
    const grade = report.grade?.grade;
    const state = { display: "photo", measure: false, points: [] };
    const labels = g.region ? regionLabels(v, layer) : [];

    const files = rec.files || {};
    const evidence = Object.fromEntries(Object.entries(files).filter(([k]) => k.startsWith("qa/")));
    const dlg = h("dialog", { class: "dialog twin-lightbox" });
    document.body.append(dlg);
    const open = async (url, title) => {
      const src = await api.blob(url);
      dlg.replaceChildren(h("form", { method: "dialog" }, h("div", { class: "row gap" }, h("h2", title), h("button", { class: "ghost small", value: "close" }, "Close")),
        h("img", { src, alt: title, class: "twin-lightbox-img" })));
      dlg.showModal();
    };

    const setLegend = () => {
      const m = state.display;
      if (m === "confidence") legend.replaceChildren(colorBar({ min: 0, max: 1, colors: SEQ, label: "Photometric confidence (0: inferred only · 1: the photographs agree sharply)" }));
      else if (m === "provenance") legend.replaceChildren(h("div", { class: "row gap wrap small" },
        h("span", { class: "twin-key" }, h("i", { style: { background: cat()[0] } }), `Measured · ${fmtNum(100 * (report.provenance?.measured || 0), 1)} %`),
        h("span", { class: "twin-key" }, h("i", { style: { background: cat()[1] } }), `Inferred from the template · ${fmtNum(100 * (report.provenance?.inferred || 0), 1)} %`)));
      else if (m === "regions") legend.replaceChildren(h("div", { class: "row gap wrap small" }, REGIONS.map((r, i) => h("span", { class: "twin-key" }, h("i", { style: { background: cat()[i] } }), humanize(r)))));
      else if (m === "observed") legend.replaceChildren(h("p", { class: "chart-note" }, "The photographs blended onto the surface, with the capture's light in them: what the cameras saw."));
      else if (m === "shape") legend.replaceChildren(h("p", { class: "chart-note" }, "The measured surface alone, without colour: judge folds, the nasal rims and the lip line here."));
      else legend.replaceChildren(h("p", { class: "chart-note" }, "Albedo with the capture's broad light divided out, under studio light. Roughness, specular and scattering are skin priors, not measured."));
      for (const l of labels) l.el.style.display = m === "regions" ? "" : "none";
      v.labels = m === "regions" ? labels : [];
    };
    const measureBtn = h("button", { type: "button", class: "small ghost", "aria-pressed": "false",
      title: grade === "C" ? "Grade C: not for measurement" : "Click two points on the face",
      onclick: () => {
        if (grade === "C") { toast("This twin is graded C: for viewing only, not for measurement.", "warning"); return; }
        state.measure = !state.measure; state.points = [];
        measureBtn.classList.toggle("primary", state.measure); measureBtn.setAttribute("aria-pressed", String(state.measure));
        readout.textContent = state.measure ? "Click the first point" : "";
        v.showMeasure([]);
      } }, icon("ruler", 13), "Measure");
    const light = h("input", { type: "range", min: -90, max: 90, value: 30, "aria-label": "Key light direction",
      oninput: (e) => v.setLight(+e.target.value) });
    tools.replaceChildren(segmented(DISPLAYS, state.display, (m) => { state.display = m; v.setDisplay(m); setLegend(); }, { label: "Display" }),
      h("label", { class: "row gap small muted twin-light" }, icon("sun", 12), "Light", light), measureBtn);
    viewBar.replaceChildren(h("span", { class: "muted small" }, icon("camera", 12), "View"), ...Object.entries(VIEWS).map(([k, d]) => h("button", {
      type: "button", class: k === "left" ? "on" : "", "aria-pressed": String(k === "left"), title: d.title || `${d.label} view`,
      onclick: (e) => {
        for (const b of viewBar.querySelectorAll("button")) { b.classList.remove("on"); b.setAttribute("aria-pressed", "false"); }
        e.currentTarget.classList.add("on"); e.currentTarget.setAttribute("aria-pressed", "true");
        v.setView(k);
      } }, d.label)));
    setLegend();

    // measuring: a click that did not turn the head
    let down = null;
    canvas.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    canvas.addEventListener("pointerup", (e) => {
      if (!state.measure || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || performance.now() - down.t > 400) return;
      const hit = v.pick(e);
      if (!hit) return;
      state.points = state.points.length >= 2 ? [hit.point] : [...state.points, hit.point];
      v.showMeasure(state.points);
      readout.textContent = state.points.length === 2
        ? `${fmtNum(state.points[0].distanceTo(state.points[1]) * 1000, 2)} mm, straight line${grade === "B" ? " · planning grade: not for measurement" : ""}`
        : "Click the second point";
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!["confidence", "provenance", "regions"].includes(state.display)) return hideTip();
      const hit = v.pick(e);
      if (!hit) return hideTip();
      const i = hit.id, rows = [];
      if (g.confidence) rows.push({ k: "confidence", v: fmtNum(g.confidence[i], 2) });
      if (g.provenance) rows.push({ k: "provenance", v: g.provenance[i] < 0.5 ? "measured" : "inferred" });
      if (g.region) rows.push({ k: "region", v: humanize(REGIONS[g.region[i]] || "") });
      tip(e, rows, "Surface point");
    });
    canvas.addEventListener("pointerleave", () => hideTip());

    const sec = (title, ...body) => h("section", { class: "twin-sec" }, h("h4", { class: "sec" }, title), ...body);
    const downloads = h("div", { class: "row gap wrap" }, [["twin.glb", "GLB (full)"], ["twin_lod1.glb", "GLB · LOD 1"], ["twin_lod2.glb", "GLB · LOD 2"], ["twin.ply", "PLY (mm)"]]
      .filter(([f]) => files[f]).map(([f, label]) => h("button", { type: "button", class: "small ghost", onclick: async () => {
        try {
          const url = await api.blob(files[f]);
          if (!url) throw new Error("download refused");
          const a = h("a", { href: url, download: `${twinId}-${f}` }); document.body.append(a); a.click(); a.remove();
        } catch (err) { toast(errorText(err), "critical"); }
      } }, icon("download", 12), label)));
    panel.replaceChildren(
      patchError ? h("div", { class: "callout tone-warning" }, icon("alert", 13), h("span", "Skin scattering is unavailable in this browser; the twin renders without it.")) : "",
      rec.synthetic ? h("div", { class: "callout tone-info" }, icon("info", 13), h("span", "Synthetic capture: the bench's phone photographs of a public reference head scan. Not patient data.")) : "",
      sec("Grade", gradePanel(report, report.grade?.limits || protocol?.grades)),
      sec("Hold-out photographs", holdoutPanel(twinId, report, evidence, open), regionTable(report)),
      sec("Scale", scalePanel(report)),
      sec("Clinical distances", distancesPanel(report), h("p", { class: "chart-note" }, "Straight lines between the twin's landmark vertices (MediaPipe's indices), in millimetres.")),
      report.qa?.bench ? sec("Against ground truth (bench)", benchPanel(report.qa.bench)) : "",
      sec("Capture and reconstruction", capturePanel(report)),
      sec("Files", downloads, h("p", { class: "chart-note" }, `glTF 2.0 in metres (face frame: +y up, +z out of the face, +x to the subject's left); PLY in millimetres with per-vertex confidence and provenance. Captured ${fmtTime(rec.created_at, { date: true })}.`)));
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
  refine: "Measuring the surface from the photographs", bake: "Building the skin textures",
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
        ? "A synthetic capture: the bench's phone photographs of a public reference head scan, reconstructed by this server. Not patient data."
        : `Captured ${fmtTime(rec.created_at, { date: true })} by ${rec.created_by}; reconstructed on this site's server.`));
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
