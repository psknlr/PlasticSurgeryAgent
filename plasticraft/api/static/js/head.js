// Reference-head studio: realistic skin on a public head scan, built as the PlastiCraft 3D realism review proposes.
//
// - Material study: the review's six steps (uniform → colour → surface normals → reflectance → fine bump →
//   scattering), each one change at a time, compared across a movable divider, with the change each step makes
//   in the nasal patch measured from the rendered pixels (8-bit display RGB, 0–255), as the review's methods page does.
// - Light test: one broad key light moved from the subject's right to left. Shading that stays put while the light
//   moves is baked into the colour map, not lit.
// - Views: front, oblique, both profiles, the basal (inferior) view and a nasal close-up — the nasal base gets
//   its own view because a frontal portrait can hide a poorly reconstructed rim.
// - Surface check: the observed scan against a smoothed copy standing in for a coarser fitted template, with the
//   median and 95th-percentile difference per region.
// - Illustrative preview: a labelled, reversible nose edit with a source toggle; edits move each vertex from its own
//   original position, so the scan's natural asymmetry stays.
//
// The scan is "Infinite, 3D Head Scan" by Lee Perry-Smith (CC BY 3.0, via three.js): display only — not patient data,
// no clinical scale. Every view says so.
import { THREE, createStage, roomEnvironment, studioLights, skinPatch, rampColors, stageBackground, webglAvailable,
  LUT_MAX_CURVATURE, canScatterOnScreen, screenScattering } from "./gl3d.js";
import * as HM from "./head_math.js";
import { h, icon, fmtNum, segmented, table, debounce } from "./core.js";
import { hbars, SEQ, colorBar, tip, hideTip } from "./charts.js";

const BASE = "/static/models/lee-perry-smith/";
export const CREDIT = "Infinite, 3D Head Scan by Lee Perry-Smith (Infinite Realities), CC BY 3.0, via three.js";

// The review's shader sequence (methods page): A uniform base · B sRGB colour · B1 tangent normals at 0.93 · B2 the
// specular map remapped to roughness 0.57→0.325 and specular level 0.21–0.53 · B3 procedural fine bump · C skin
// scattering at weight 0.38.
export const STEPS = [
  { id: "A", name: "Uniform", note: "Shape and broad shading only. Check the silhouette and broad folds." },
  { id: "B", name: "Colour", note: "The lip boundary, beard shadow and uneven complexion return. Watch the brows and lips." },
  { id: "B1", name: "Surface normals", note: "Fine folds appear. Look at the upper lid and the forehead." },
  { id: "B2", name: "Reflectance", note: "Mapped roughness and specular: a highlight appears on the nasal tip." },
  { id: "B3", name: "Fine bump", note: "Procedural micro-relief. Little changes at this distance: try the close-up." },
  { id: "C", name: "Scattering", note: "Light spreads under the skin: shading and colour detail soften and shadow edges warm, while highlights stay sharp." },
];
const SCATTER_WEIGHT = 0.38, NORMAL_SCALE = 0.93, DETAIL = 0.35;
const OCCLUSION = 1; // baked ambient occlusion is lighting, not material: every step has it

export const VIEWS = {
  front: { label: "Front", az: 0, el: 2, dist: 1 },
  oblique: { label: "Oblique", az: 45, el: 4, dist: 1 },
  right: { label: "Right profile", az: -90, el: 2, dist: 1 },
  left: { label: "Left profile", az: 90, el: 2, dist: 1 },
  basal: { label: "Basal", az: 0, el: -58, dist: 0.95, title: "Inferior view of the nasal base: both rims and the columella" },
  close: { label: "Nasal close-up", az: 38, el: -6, dist: 0.42, nose: true, title: "The review's close-up: 38° azimuth, −6° elevation" },
};

// ------------------------------------------------------------------------------------------------ the asset
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load ${url.split("/").pop()}`));
    img.src = url;
  });
}

function pixels(img) {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

const toLinear = (u) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);

let assetPromise = null;
/** The scan, its maps and everything derived from them: loaded once per page. */
export function loadHeadAsset() {
  if (!assetPromise) {
    assetPromise = (async () => {
      const [glb, col, spec, nrm] = await Promise.all([
        fetch(`${BASE}LeePerrySmith.glb`).then((r) => { if (!r.ok) throw new Error(`scan: HTTP ${r.status}`); return r.arrayBuffer(); }),
        loadImage(`${BASE}Map-COL.jpg`), loadImage(`${BASE}Map-SPEC.jpg`), loadImage(`${BASE}Infinite-Level_02_Tangent_SmoothUV.jpg`)]);
      const g = HM.parseGlb(glb);
      const w = HM.weld(g.positions);
      const tris = HM.weldedTriangles(g.indices, w.map);
      const adj = HM.adjacency(tris, w.count);
      const wNormals = HM.vertexNormals(w.positions, tris, w.count);
      const frame = HM.noseFrame(w.positions);
      const curv = HM.curvature(w.positions, wNormals, adj);
      const smooth = HM.taubin(w.positions, adj, { iterations: 10 });
      const ao = HM.bakeOcclusion(w.positions, tris, wNormals, { adj });

      // the uniform base: the colour map's mean, in linear light, over the painted part of the atlas
      const cp = pixels(col).data;
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let i = 0; i < cp.length; i += 16) {
        const r = toLinear(cp[i] / 255), gg = toLinear(cp[i + 1] / 255), b = toLinear(cp[i + 2] / 255);
        if (r + gg + b < 0.02) continue;
        sr += r; sg += gg; sb += b; n++;
      }
      const mean = new THREE.Color().setRGB(sr / n, sg / n, sb / n, THREE.LinearSRGBColorSpace);

      // reflectance: the specular map remapped as the review does — roughness 0.57 → 0.325 in green, specular
      // level 0.21–0.53 (×2 as a multiplier of the base reflectance, over its maximum 1.06) in alpha. Rows are
      // reversed: a data texture's first row is the image's bottom one.
      const sp = pixels(spec), W = sp.width, H = sp.height, rough = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = 4 * ((H - 1 - y) * W + x), o = 4 * (y * W + x), s = sp.data[i] / 255;
        rough[o] = 255;
        rough[o + 1] = Math.round((0.57 - (0.57 - 0.325) * s) * 255);
        rough[o + 2] = 255;
        rough[o + 3] = Math.round(((2 * (0.21 + (0.53 - 0.21) * s)) / 1.06) * 255);
      }
      const tex = {
        color: new THREE.Texture(col), normal: new THREE.Texture(nrm),
        rough: new THREE.DataTexture(rough, W, H, THREE.RGBAFormat, THREE.UnsignedByteType),
      };
      tex.color.colorSpace = THREE.SRGBColorSpace;
      tex.normal.colorSpace = THREE.NoColorSpace;
      tex.rough.colorSpace = THREE.NoColorSpace;
      tex.rough.minFilter = THREE.LinearMipmapLinearFilter;
      tex.rough.magFilter = THREE.LinearFilter;
      tex.rough.generateMipmaps = true;
      for (const t of Object.values(tex)) { t.anisotropy = 8; t.needsUpdate = true; }

      // per original vertex: curvature for the lookup table (0–1 of its range)
      const vCount = g.positions.length / 3, curvAttr = new Float32Array(vCount), aoAttr = new Float32Array(vCount);
      for (let i = 0; i < vCount; i++) {
        curvAttr[i] = Math.min(1, curv[w.map[i]] / HM.MM_PER_UNIT / LUT_MAX_CURVATURE);
        aoAttr[i] = ao[w.map[i]];
      }

      const regions = makeRegions(w.positions, frame);
      const surfaceErr = HM.displacement(w.positions, smooth);
      return { g, w, tris, adj, wNormals, frame, curvAttr, aoAttr, smooth, surfaceErr, regions, tex, mean };
    })();
    assetPromise.catch(() => { assetPromise = null; }); // a failed load may be tried again
  }
  return assetPromise;
}

/** Regions of the face for the surface check, by distance to the landmarks (welded ids → region name). */
function makeRegions(pos, f) {
  const P = (v) => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
  const tip = P(f.tip), nas = P(f.nasion), sub = P(f.subnasale), lip = P(f.lip), gl = P(f.glabella), s = f.span;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const toSegment = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const t = Math.max(0, Math.min(1, (ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)));
    return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
  };
  const eyeY = nas[1] - 0.05 * s, eyeZ = nas[2] - 0.12 * s;
  const out = { Nose: [], Lips: [], "Eyes and lids": [], Forehead: [], Cheeks: [] };
  for (let v = 0; v < pos.length / 3; v++) {
    const p = P(v);
    if (p[2] < tip[2] - 0.5 * s) continue; // behind the face
    if ((toSegment(p, nas, tip) < 0.1 * s || dist(p, tip) < 0.15 * s) && p[1] > sub[1] - 0.03 * s) out.Nose.push(v);
    else if (dist(p, lip) < 0.17 * s && p[1] < sub[1]) out.Lips.push(v);
    else if (Math.min(dist(p, [tip[0] - 0.23 * s, eyeY, eyeZ]), dist(p, [tip[0] + 0.23 * s, eyeY, eyeZ])) < 0.12 * s) out["Eyes and lids"].push(v);
    else if (dist(p, gl) < 0.24 * s && p[1] > nas[1]) out.Forehead.push(v);
    else if (Math.abs(p[0] - tip[0]) > 0.2 * s && Math.abs(p[0] - tip[0]) < 0.5 * s && p[1] > sub[1] - 0.1 * s && p[1] < eyeY - 0.1 * s) out.Cheeks.push(v);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the view
/** One canvas with the scan, its materials, a divider and the camera, independent of the controls around it. */
class HeadView {
  constructor(asset, canvas, { onPatchError } = {}) {
    this.a = asset;
    this.canvas = canvas;
    const stage = this.stage = createStage(canvas, { toneMapping: THREE.AgXToneMapping, exposure: 1.05 });
    const r = stage.renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(stageBackground());
    this.scene.environment = roomEnvironment(r);
    this.scene.environmentIntensity = 0.55;

    const f = asset.frame, P = asset.w.positions;
    const tip = new THREE.Vector3(P[3 * f.tip], P[3 * f.tip + 1], P[3 * f.tip + 2]);
    this.head = new THREE.Vector3(tip.x, tip.y + 0.22 * f.span, tip.z - 0.42 * f.span); // about the head's centre
    this.nose = new THREE.Vector3(tip.x, tip.y - 0.05 * f.span, tip.z - 0.12 * f.span);
    this.lights = studioLights(this.scene, this.head, 0.75 * f.span);
    this.lightAz = 30; this.lightEl = 28;
    // step C blurs the diffuse light on screen where the browser can render to half-float targets, and falls back
    // to the pre-integrated lookup table (no extra passes) where it cannot
    this.scatter = canScatterOnScreen(r) ? screenScattering(r, { mmPerUnit: HM.MM_PER_UNIT, strength: SCATTER_WEIGHT }) : null;

    this.source = this.buildMesh();
    this.preview = this.buildMesh();
    this.scene.add(this.source.mesh, this.preview.mesh);
    this.preview.mesh.visible = false;

    this.materials = STEPS.map((_, i) => this.skinMaterial(i, onPatchError));
    this.overlay = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 });
    this.left = this.right = this.materials[STEPS.length - 1];
    this.leftMesh = this.rightMesh = this.source;
    this.split = null; // fraction of the width shown with the left material, or null for one material

    this.camera = new THREE.PerspectiveCamera(19, 1, 0.02, 60);
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.25 * f.span;
    this.controls.maxDistance = 5 * f.span;
    this.controls.addEventListener("change", () => stage.request());
    this.setView("oblique", { instant: true });

    stage.onResize = (w, hh) => { this.camera.aspect = w / hh; this.camera.updateProjectionMatrix(); };
    stage.draw = () => this.draw();
    stage.animate = () => this.tick();
    stage.disposers.push(() => {
      this.controls.dispose();
      for (const m of [...this.materials, this.overlay]) m.dispose();
      this.source.geometry.dispose(); this.preview.geometry.dispose();
      this.scene.environment?.dispose();
      this.scatter?.dispose();
    });
    stage.request();
  }

  buildMesh() {
    const g = this.a.g, geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(g.positions), 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(g.normals), 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(g.uvs, 2));
    geo.setAttribute("pcCurvature", new THREE.BufferAttribute(this.a.curvAttr, 1));
    geo.setAttribute("pcAO", new THREE.BufferAttribute(this.a.aoAttr, 1));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(g.positions.length), 3));
    geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
    const mesh = new THREE.Mesh(geo, null);
    mesh.castShadow = mesh.receiveShadow = true;
    return { mesh, geometry: geo };
  }

  skinMaterial(level, onPatchError) {
    const t = this.a.tex;
    const m = new THREE.MeshPhysicalMaterial({
      color: level >= 1 ? 0xffffff : this.a.mean.clone(), map: level >= 1 ? t.color : null,
      normalMap: level >= 2 ? t.normal : null, normalScale: new THREE.Vector2(NORMAL_SCALE, NORMAL_SCALE),
      roughness: level >= 3 ? 1 : 0.5, roughnessMap: level >= 3 ? t.rough : null,
      specularIntensity: level >= 3 ? 1.06 : 1, specularIntensityMap: level >= 3 ? t.rough : null,
      metalness: 0, ior: 1.4, envMapIntensity: 1,
    });
    const scattering = level >= 5, onScreen = scattering && Boolean(this.scatter);
    m.userData.screenScatter = onScreen;
    return skinPatch(m, { scatter: scattering && !onScreen ? SCATTER_WEIGHT : 0, detail: level >= 4 ? DETAIL : 0,
      occlusion: OCCLUSION, split: onScreen, onPatchError });
  }

  // -- camera
  setView(name, { instant = false } = {}) {
    const v = VIEWS[name] || VIEWS.front, f = this.a.frame;
    const target = (v.nose ? this.nose : this.head).clone();
    const d = 3.8 * f.span * v.dist;
    const az = THREE.MathUtils.degToRad(v.az), el = THREE.MathUtils.degToRad(v.el);
    const to = target.clone().add(new THREE.Vector3(d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az)));
    this.view = name;
    if (instant) {
      this.camera.position.copy(to); this.controls.target.copy(target); this.controls.update(); this.tween = null;
    } else {
      this.tween = { t0: performance.now(), from: this.camera.position.clone(), fromT: this.controls.target.clone(), to, toT: target };
    }
    this.stage.request();
  }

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
    if (this.sweep) {
      const k = (performance.now() - this.sweep.t0) / this.sweep.ms;
      if (k >= 1) { this.sweep.done?.(); this.sweep = null; } else this.setLight(-90 + 180 * k, this.lightEl, { quiet: true });
      this.sweep?.onStep?.(this.lightAz);
      moving = true;
    }
    return moving;
  }

  setLight(az, el = this.lightEl, { quiet = false } = {}) {
    this.lightAz = az; this.lightEl = el;
    this.lights.place(az, el);
    if (!quiet) this.stage.request();
  }

  sweepLight(onStep, done) {
    this.sweep = { t0: performance.now(), ms: 4500, onStep, done };
    this.stage.request();
  }

  // -- what is shown
  compare(left, right, split = 0.5) {
    this.left = left; this.right = right; this.split = split; this.stage.request();
  }
  single(material) { this.left = this.right = material; this.split = null; this.stage.request(); }

  draw() {
    const r = this.stage.renderer, w = this.canvas.clientWidth;
    this.scene.background.set(stageBackground());
    r.setScissorTest(true);
    if (this.split === null) this.renderSide(this.rightMesh, this.right, 0, w);
    else {
      const sx = Math.round(w * this.split);
      this.renderSide(this.leftMesh, this.left, 0, sx);
      this.renderSide(this.rightMesh, this.right, sx, w - sx);
    }
    r.setScissorTest(false);
  }

  /** One side of the divider: `meshSide` in `material`, within columns x .. x + w (CSS pixels). */
  renderSide(meshSide, material, x, w) {
    const r = this.stage.renderer;
    this.source.mesh.visible = meshSide === this.source;
    this.preview.mesh.visible = meshSide === this.preview;
    meshSide.mesh.material = material;
    r.setScissor(x, 0, w, this.canvas.clientHeight);
    if (material.userData.screenScatter && this.scatter) this.scatter.render(this.scene, this.camera, material);
    else r.render(this.scene, this.camera);
  }

  /** Mean absolute change between successive materials in the nasal patch, in 8-bit display RGB (0–255). */
  measureSteps() {
    const r = this.stage.renderer, gl = r.getContext();
    const rect = this.noseRect();
    if (!rect) return null;
    const buf = (n) => new Uint8Array(n);
    const shots = [];
    const keep = { left: this.left, right: this.right, split: this.split, lm: this.leftMesh, rm: this.rightMesh };
    this.leftMesh = this.rightMesh = this.source;
    this.split = null;
    for (const m of this.materials) {
      this.right = m;
      this.draw();
      const px = buf(rect.w * rect.h * 4);
      gl.readPixels(rect.x, rect.y, rect.w, rect.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      shots.push(px);
    }
    Object.assign(this, { left: keep.left, right: keep.right, split: keep.split, leftMesh: keep.lm, rightMesh: keep.rm });
    this.draw();
    const out = [];
    for (let i = 1; i < shots.length; i++) {
      let sum = 0;
      const a = shots[i - 1], b = shots[i];
      for (let k = 0; k < a.length; k += 4) sum += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
      out.push(sum / ((a.length / 4) * 3));
    }
    return { changes: out, rect };
  }

  /** The nose's bounding box on screen (drawing-buffer pixels, origin bottom left). */
  noseRect() {
    const P = this.a.w.positions, ids = this.a.regions.Nose;
    if (!ids.length) return null;
    const v = new THREE.Vector3(), W = this.stage.renderer.domElement.width, H = this.stage.renderer.domElement.height;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      v.set(P[3 * id], P[3 * id + 1], P[3 * id + 2]).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * W, y = (v.y * 0.5 + 0.5) * H;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0));
    const w = Math.min(W, Math.ceil(x1)) - x, hh = Math.min(H, Math.ceil(y1)) - y;
    return w > 4 && hh > 4 ? { x, y, w, h: hh } : null;
  }

  // -- the edit
  applyEdit(params) {
    const edited = HM.noseEdit(this.a.w.positions, this.a.frame, params, HM.MM_PER_UNIT);
    this.setPreview(edited);
    return edited;
  }

  /** The preview mesh at new welded positions; its normals are the scan's own, turned as the surface turned. */
  setPreview(edited) {
    const a = this.a;
    const n1 = HM.vertexNormals(edited, a.tris, a.w.count);
    const geo = this.preview.geometry, pos = geo.attributes.position.array, nrm = geo.attributes.normal.array;
    const n0 = a.g.normals, map = a.w.map;
    for (let i = 0; i < map.length; i++) {
      const v = map[i];
      pos[3 * i] = edited[3 * v]; pos[3 * i + 1] = edited[3 * v + 1]; pos[3 * i + 2] = edited[3 * v + 2];
      // the scan's own normals, turned by however much the edit turned the welded surface's normals
      let x = n0[3 * i] + n1[3 * v] - a.wNormals[3 * v], y = n0[3 * i + 1] + n1[3 * v + 1] - a.wNormals[3 * v + 1];
      let z = n0[3 * i + 2] + n1[3 * v + 2] - a.wNormals[3 * v + 2];
      const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
      nrm[3 * i] = x; nrm[3 * i + 1] = y; nrm[3 * i + 2] = z;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
    geo.computeBoundingSphere();
    this.stage.request();
  }

  /** Vertex colours of one side's mesh from welded values. */
  paint(side, values, lo, hi, stops) {
    const cols = rampColors(values, lo, hi, stops), map = this.a.w.map, attr = side.geometry.attributes.color;
    for (let i = 0; i < map.length; i++) attr.array.set(cols.subarray(3 * map[i], 3 * map[i] + 3), 3 * i);
    attr.needsUpdate = true;
    this.stage.request();
  }

  /** Welded id under the pointer, if the pointer is on the visible mesh. */
  pick(evt) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((evt.clientX - rect.left) / rect.width) * 2 - 1, -((evt.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const side = this.split !== null && (evt.clientX - rect.left) / rect.width < this.split ? this.leftMesh : this.rightMesh;
    const hit = ray.intersectObject(side.mesh, false)[0];
    if (!hit) return null;
    const face = hit.face, bc = hit.barycoord;
    const best = bc.x >= bc.y && bc.x >= bc.z ? face.a : bc.y >= bc.z ? face.b : face.c;
    return { id: this.a.w.map[best], side };
  }
}

// ------------------------------------------------------------------------------------------------ the studio UI
function rangeInput({ label, min, max, step, value, unit = "", onInput, hint }) {
  const out = h("output", { class: "rng-val" }, `${fmtNum(value, step < 1 ? 1 : 0)}${unit}`);
  const input = h("input", { type: "range", min, max, step, value, "aria-label": label,
    oninput: (e) => { const v = +e.target.value; out.textContent = `${v > 0 && min < 0 ? "+" : ""}${fmtNum(v, step < 1 ? (step < 0.5 ? 2 : 1) : 0)}${unit}`; onInput(v); } });
  return { el: h("label", { class: "rng" }, h("span", { class: "rng-label" }, label, hint ? h("small", hint) : null), input, out), input, out };
}

/** The divider over a split canvas: drag, or arrow keys when focused. */
function divider(wrap, view, { leftLabel, rightLabel, onMove = () => {} }) {
  const lab = (side, text) => h("span", { class: `split-label ${side}` }, text);
  const L = lab("l", leftLabel), R = lab("r", rightLabel);
  const handle = h("div", { class: "split-handle", role: "slider", tabindex: 0, "aria-label": "Divider between the two sides",
    "aria-valuemin": 5, "aria-valuemax": 95, "aria-valuenow": 50 }, h("i"));
  const set = (f) => {
    f = Math.max(0.05, Math.min(0.95, f));
    handle.style.left = `${f * 100}%`;
    handle.setAttribute("aria-valuenow", String(Math.round(f * 100)));
    view.split = f; view.stage.request();
    onMove(f);
  };
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.stopPropagation(); handle.setPointerCapture(e.pointerId);
    const move = (ev) => { const r = wrap.getBoundingClientRect(); set((ev.clientX - r.left) / r.width); };
    const up = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); };
    handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", up);
  });
  handle.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); set((view.split ?? 0.5) + (e.key === "ArrowLeft" ? -0.05 : 0.05)); }
  });
  const el = h("div", { class: "split-layer" }, L, R, handle);
  return { el, set, labels: (l, r) => { L.textContent = l; R.textContent = r; }, show: (on) => { el.hidden = !on; } };
}

/**
 * The studio. `tab`: "material" | "light" | "surface" | "preview"; `compact`: controls under the view (for a card
 * inside a pathway page) instead of beside it; `tabs`: which tabs to offer.
 */
export function headStudio({ tab = "material", compact = false, tabs = ["material", "light", "surface", "preview"], view = "oblique" } = {}) {
  const root = h("div", { class: `studio ${compact ? "compact" : ""}` });
  if (!webglAvailable()) {
    root.append(h("div", { class: "callout tone-warning" }, icon("alert", 14), h("span", "The 3D studio needs WebGL 2, which this browser does not offer.")));
    return root;
  }
  const canvas = h("canvas", { class: "studio-canvas", role: "img", "aria-label": "Reference head scan, rendered in 3D" });
  const wrap = h("div", { class: "studio-stage" }, canvas, h("div", { class: "loading" }, "Loading the reference scan…"));
  const ribbon = h("div", { class: "studio-ribbon" }, icon("info", 12),
    h("span", "Reference scan · display only · not patient data · no clinical scale"));
  const panel = h("div", { class: "studio-panel" });
  const viewBar = h("div", { class: "studio-views" });
  root.append(h("div", { class: "studio-main" }, h("div", { class: "studio-left" }, viewBar, wrap, ribbon), panel),
    h("p", { class: "chart-note studio-credit" }, `${CREDIT}. Changes: seams welded for analysis; materials, lighting and the illustrative edits are PlastiCraft's. `,
      h("a", { href: `${BASE}LICENSE.txt`, target: "_blank", rel: "noopener" }, "Licence notice"), " · ",
      h("a", { href: "https://creativecommons.org/licenses/by/3.0/", target: "_blank", rel: "noopener" }, "CC BY 3.0")));

  loadHeadAsset().then((asset) => {
    wrap.querySelector(".loading")?.remove();
    let patchError = null;
    const v = new HeadView(asset, canvas, { onPatchError: (err) => { patchError = err; console.warn("skin shading", err); } });
    const state = { tab, step: STEPS.length - 1, compareStep: true, edit: { dorsum: 0, projection: 0, rotation: 0, alar: 0 }, moved: false,
      surface: "error", splitAt: 0.5 };
    const split = divider(wrap, v, { leftLabel: "", rightLabel: "", onMove: (f) => { state.splitAt = f; } });
    wrap.append(split.el);
    const hover = h("div", { class: "studio-readout", "aria-live": "polite" });
    wrap.append(hover);
    mountViews(viewBar, v, view);
    const tabsBar = segmented(tabs.map((t) => ({ value: t, label: { material: "Material study", light: "Light test", surface: "Surface check", preview: "Illustrative preview" }[t] })),
      tab, (t) => { state.tab = t; draw(); }, { label: "Studio tool" });

    canvas.addEventListener("pointermove", debounce((e) => {
      if (state.tab !== "surface" && !(state.tab === "preview" && state.moved)) { hover.textContent = ""; return hideTip(); }
      const hit = v.pick(e);
      if (!hit) return hideTip();
      if (state.tab === "surface") {
        const region = Object.entries(asset.regions).find(([, ids]) => ids.includes(hit.id))?.[0] || "outside the regions";
        tip(e, [{ k: "difference", v: `${fmtNum(asset.surfaceErr[hit.id] * HM.MM_PER_UNIT, 2)} mm (approx.)` }, { k: "region", v: region }], "Observed vs smoothed");
      } else if (state.moved && hit.side === v.preview) {
        tip(e, [{ k: "moved", v: `${fmtNum((state.disp?.[hit.id] || 0) * HM.MM_PER_UNIT, 2)} mm (approx.)` }], "Illustrative edit");
      }
    }, 30));
    canvas.addEventListener("pointerleave", () => hideTip());

    function draw() {
      const body = [];
      if (patchError) body.push(h("div", { class: "callout tone-warning" }, icon("alert", 13), h("span", "Skin scattering is unavailable in this browser; the other steps render normally.")));
      v.leftMesh = v.rightMesh = v.source;
      split.show(false); v.split = null;
      if (state.tab === "material") body.push(...materialPanel());
      if (state.tab === "light") body.push(...lightPanel());
      if (state.tab === "surface") body.push(...surfacePanel());
      if (state.tab === "preview") body.push(...previewPanel());
      panel.replaceChildren(tabs.length > 1 ? tabsBar : "", ...body);
      v.stage.request();
    }

    // ---------------------------------------------------------------- material study
    function materialPanel() {
      const i = state.step, s = STEPS[i];
      const apply = () => {
        if (state.compareStep && i > 0) {
          v.compare(v.materials[i - 1], v.materials[i], state.splitAt);
          split.labels(`${STEPS[i - 1].id} · ${STEPS[i - 1].name}`, `${s.id} · ${s.name}`);
          split.show(true); split.set(state.splitAt);
        } else { v.single(v.materials[i]); split.show(false); }
      };
      apply();
      const steps = h("ol", { class: "step-list" }, STEPS.map((st, k) => h("li", {},
        h("button", { type: "button", class: k === i ? "on" : "", "aria-pressed": String(k === i),
          onclick: () => { state.step = k; draw(); } }, h("b", st.id), h("span", st.name)))));
      const cmp = h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.compareStep && i > 0, disabled: i === 0,
        onchange: (e) => { state.compareStep = e.target.checked; draw(); } }), i === 0 ? "Compare with the previous step" : `Compare with ${STEPS[i - 1].id} across the divider`);
      const chartBox = h("div", { class: "step-chart" }, h("div", { class: "loading" }, "Measuring…"));
      const measure = debounce(() => {
        const res = v.measureSteps();
        if (!res) { chartBox.replaceChildren(h("p", { class: "chart-note" }, "Turn the head so the nose is in view to measure.")); return; }
        const rows = res.changes.map((c, k) => ({ label: `${STEPS[k + 1].id} ${STEPS[k + 1].name}`, value: c, slot: k + 1 === i ? 2 : 1, text: fmtNum(c, 2) }));
        chartBox.replaceChildren(h("h4", { class: "sec" }, "How much each step changes the nasal patch"),
          hbars(rows, { fmt: (x) => fmtNum(x, 1) }),
          h("p", { class: "chart-note" }, `Mean absolute change in displayed RGB (0–255) over the nose's ${res.rect.w}×${res.rect.h}-pixel box, for this view and light. It measures change, not realism.`));
      }, 250);
      v.stage.afterIdle = measure;
      setTimeout(measure, 60);
      return [
        h("h4", { class: "sec" }, "Six steps from uniform colour to skin"),
        h("p", { class: "muted small" }, "One change per step; the mesh, camera, exposure and lights stay fixed."),
        steps, cmp,
        h("div", { class: "callout tone-info" }, icon("eye", 13), h("span", h("b", `${s.id} · ${s.name}. `), s.note)),
        lightControl(),
        chartBox,
      ];
    }

    // ---------------------------------------------------------------- light test
    function lightControl() {
      const r = rangeInput({ label: "Key light", min: -90, max: 90, step: 1, value: Math.round(v.lightAz), unit: "°",
        hint: "subject's right ← → left", onInput: (x) => { v.setLight(x); measureLater(); } });
      const sweep = h("button", { type: "button", class: "ghost tiny", onclick: () => {
        sweep.disabled = true;
        v.sweepLight((az) => { r.input.value = String(Math.round(az)); r.out.textContent = `${Math.round(az)}°`; }, () => { sweep.disabled = false; measureLater(); });
      } }, icon("play", 12), "Sweep left to right");
      return h("div", { class: "light-ctl" }, r.el, sweep);
    }
    const measureLater = debounce(() => v.stage.afterIdle?.(), 300);

    function lightPanel() {
      v.single(v.materials[STEPS.length - 1]);
      v.stage.afterIdle = null;
      return [
        h("h4", { class: "sec" }, "Light test"),
        h("p", { class: "muted small" }, "Move one broad light from the subject's right to their left. Lit shading follows the light; shading that stays put is baked into the colour map. Reject a shadow that stays on the wrong side of the nose."),
        lightControl(),
        h("ul", { class: "bullets small" },
          h("li", "Watch the nasal tip highlight travel across the tip and dorsum."),
          h("li", "Check the alar grooves and the shadow under the nose in the basal view."),
          h("li", "The closed eyelids and painted brows are the scan's own; they lack a convincing lash line.")),
      ];
    }

    // ---------------------------------------------------------------- surface check
    function surfacePanel() {
      v.stage.afterIdle = null;
      const mm = Array.from(asset.surfaceErr, (x) => x * HM.MM_PER_UNIT);
      const regions = Object.entries(asset.regions).map(([name, ids]) => ({ name, ...HM.summary(mm, ids) }));
      const all = HM.summary(mm, Object.values(asset.regions).flat());
      const hi = Math.max(0.5, Math.ceil(all.p95 * 2) / 2);
      const showError = () => {
        v.paint(v.source, mm, 0, hi, SEQ);
        if (state.surface === "error") v.single(v.overlay);
        else {
          v.compare(v.materials[0], v.materials[0], 0.5);
          v.leftMesh = v.source;
          v.rightMesh = v.preview;
          v.setPreview(asset.smooth);
          split.labels("Observed scan", "Smoothed stand-in");
          split.show(true); split.set(state.splitAt);
        }
      };
      showError();
      const rows = regions.map((r) => ({ label: r.name, value: r.p95, slot: 1, text: `${fmtNum(r.p95, 2)} mm`,
        tip: [{ k: "median", v: `${fmtNum(r.median, 2)} mm` }, { k: "95th percentile", v: `${fmtNum(r.p95, 2)} mm` }, { k: "vertices", v: String(r.n) }] }));
      return [
        h("h4", { class: "sec" }, "Observed surface vs a fitted copy"),
        h("p", { class: "muted small" }, "Fitting a scan to a coarser template removes detail first at the nasal tip, rims and lips. Here Taubin smoothing stands in for that step; a real check compares the raw capture with its registered mesh, on views withheld from fitting."),
        segmented([{ value: "error", label: "Difference map" }, { value: "compare", label: "Side by side" }], state.surface, (x) => { state.surface = x; draw(); }, { label: "Surface display" }),
        state.surface === "error" ? colorBar({ min: 0, max: hi, colors: SEQ, label: "Distance to the smoothed copy", unit: " mm" }) : null,
        h("h4", { class: "sec" }, "95th-percentile difference by region"),
        hbars(rows, { fmt: (x) => fmtNum(x, 2), unit: " mm" }),
        table([{ label: "Region", get: (r) => r.name }, { label: "Median", get: (r) => `${fmtNum(r.median, 2)} mm`, num: true },
          { label: "P95", get: (r) => `${fmtNum(r.p95, 2)} mm`, num: true }, { label: "Vertices", get: (r) => String(r.n), num: true }], regions, { dense: true }),
        h("p", { class: "chart-note" }, `Millimetres at the scan's approximate scale (${HM.MM_PER_UNIT} mm per unit, from head height): fit for comparing regions, not for measurement.`),
      ];
    }

    // ---------------------------------------------------------------- illustrative preview
    function previewPanel() {
      v.stage.afterIdle = null;
      const partnerBefore = new Int32Array(asset.w.count).fill(-1), partnerAfter = new Int32Array(asset.w.count).fill(-1);
      const before = HM.asymmetry(asset.w.positions, asset.frame.midX, 0.05, partnerBefore);
      const update = () => {
        const edited = v.applyEdit(state.edit);
        state.disp = HM.displacement(asset.w.positions, edited);
        const after = HM.asymmetry(edited, asset.frame.midX, 0.05, partnerAfter.fill(-1));
        // asymmetry away from the nose: every vertex the edit left in place, and whose mirror partner it left in place
        // too, must keep exactly the distance to its mirror image it had before
        const still = (k) => k >= 0 && state.disp[k] <= 1e-7;
        let maxOff = 0, moved = 0;
        for (let k = 0; k < state.disp.length; k++) {
          if (!still(k)) { moved++; continue; }
          if (!still(partnerBefore[k]) || !still(partnerAfter[k])) continue;
          if (Number.isFinite(before[k]) && Number.isFinite(after[k])) maxOff = Math.max(maxOff, Math.abs(after[k] - before[k]));
        }
        const maxMove = Math.max(0, ...state.disp) * HM.MM_PER_UNIT;
        facts.replaceChildren(
          h("li", `${moved.toLocaleString()} of ${asset.w.count.toLocaleString()} vertices moved; the largest move is ${fmtNum(maxMove, 2)} mm (approx.).`),
          h("li", maxOff < 1e-9 ? "Left–right asymmetry away from the nose: unchanged. No point is mirrored." : `Asymmetry away from the nose changed by up to ${fmtNum(maxOff * HM.MM_PER_UNIT, 3)} mm.`),
          h("li", "Every slider at zero restores the scan exactly."));
        if (state.moved) {
          v.paint(v.preview, Array.from(state.disp, (d) => d * HM.MM_PER_UNIT), 0, Math.max(1, Math.ceil(maxMove)), SEQ);
          v.compare(v.materials[STEPS.length - 1], v.overlay, state.splitAt);
        } else v.compare(v.materials[STEPS.length - 1], v.materials[STEPS.length - 1], state.splitAt);
        v.leftMesh = v.source; v.rightMesh = v.preview;
        split.labels("Source scan", state.moved ? "Preview · what moved" : "Illustrative preview");
        split.show(true); split.set(state.splitAt);
      };
      const facts = h("ul", { class: "bullets small" });
      const sliders = Object.entries(HM.NOSE_EDITS).map(([k, d]) => rangeInput({ label: d.label, min: d.min, max: d.max, step: d.step,
        value: state.edit[k], unit: d.unit === "mm" ? " mm" : d.unit, hint: d.hint, onInput: (x) => { state.edit[k] = x; update(); } }));
      const reset = h("button", { type: "button", class: "ghost tiny", onclick: () => {
        state.edit = { dorsum: 0, projection: 0, rotation: 0, alar: 0 };
        for (const s of sliders) { s.input.value = "0"; s.out.textContent = `0${s.out.textContent.replace(/^[-+\d.,]+/, "")}`; }
        update();
      } }, icon("undo", 12), "Reset to source");
      const moved = h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.moved,
        onchange: (e) => { state.moved = e.target.checked; update(); } }), "Show what moved (approximate millimetres)");
      update();
      return [
        h("div", { class: "callout tone-sim" }, icon("image", 13), h("span", h("b", "Illustrative preview, not a surgical prediction. "),
          "Edits act on a reference scan, not on this patient. They are reversible and never mirror one side onto the other.")),
        ...sliders.map((s) => s.el),
        h("div", { class: "row gap" }, reset, moved),
        facts,
        h("p", { class: "chart-note" }, "Millimetres follow the scan's approximate scale. Tissue response, healing and skin thickness are not modelled."),
      ];
    }

    draw();
    // a final measurement once the scene settles after camera moves (material tab only)
    const settle = debounce(() => v.stage.afterIdle?.(), 400);
    v.controls.addEventListener("end", settle);
    root.addEventListener("pc-view", settle);
  }).catch((err) => {
    wrap.replaceChildren(h("div", { class: "callout tone-critical" }, icon("alert", 14), h("span", `Could not load the reference scan: ${err.message}`)));
  });
  return root;
}

function mountViews(bar, v, initial) {
  const buttons = Object.entries(VIEWS).map(([k, d]) => h("button", { type: "button", class: k === initial ? "on" : "",
    "aria-pressed": String(k === initial), title: d.title || `${d.label} view`,
    onclick: (e) => {
      for (const b of bar.querySelectorAll("button")) { b.classList.remove("on"); b.setAttribute("aria-pressed", "false"); }
      e.currentTarget.classList.add("on"); e.currentTarget.setAttribute("aria-pressed", "true");
      v.setView(k);
      setTimeout(() => bar.closest(".studio")?.dispatchEvent(new Event("pc-view")), 500);
    } }, d.label));
  bar.replaceChildren(h("span", { class: "muted small" }, icon("camera", 12), "View"), ...buttons);
  v.setView(initial, { instant: true });
}
