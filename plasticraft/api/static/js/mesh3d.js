// WebGL surface viewer for the R3 and R5 meshes (loaded by mesh.js on first use).
//
// Data colours: the field on the surface as vertex colours, lit by a soft key light with its shadow, a fill and the
// room's ambient light, with baked ambient occlusion so folds and hollows read as shape. Neutral tone mapping keeps
// the ramp's hues. Skin preview: the same surface shaded as skin (pre-integrated scattering, fine relief, a skin-like
// specular) to judge its form as a clinician would see it; it shows no values and is display only. Hover reads the
// field at the point under the cursor (interpolated over the triangle); landmarks are labelled and dim when hidden.
import { THREE, createStage, roomEnvironment, studioLights, rampColors, skinPatch, stageBackground, detailNormalTexture,
  LUT_MAX_CURVATURE } from "./gl3d.js";
import * as HM from "./head_math.js";
import { h, icon, fmtNum, segmented } from "./core.js";
import { tip, hideTip, colorBar } from "./charts.js";
import { colormap } from "./mesh.js";

const SKIN = "#cfa38f"; // a light skin tone (sRGB) for the preview: illustrative, not this patient's
const RELIEF_TILE_MM = 24; // the fine-relief map repeats every 24 mm (the meshes are in millimetres)

export function meshViewer3D(data, { field, kind = "sequential", unit = "", markers = [], height = 360, title = "",
  fieldLabel = "", yaw = 0, pitch = -0.35 } = {}) {
  const dark = document.documentElement.dataset.theme === "dark";
  const n = data.vertices.length;
  const pos = new Float32Array(n * 3);
  data.vertices.forEach((p, i) => { pos[3 * i] = p[0]; pos[3 * i + 1] = p[1]; pos[3 * i + 2] = p[2]; });
  const idx = new Uint32Array(data.triangles.length * 3);
  data.triangles.forEach((t, i) => { idx[3 * i] = t[0]; idx[3 * i + 1] = t[1]; idx[3 * i + 2] = t[2]; });
  const vals = data.fields[field] || [];
  let vmin = Infinity, vmax = -Infinity;
  for (const v of vals) if (Number.isFinite(v)) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
  if (!Number.isFinite(vmin)) { vmin = 0; vmax = 1; }
  let lo = vmin, hi = vmax;
  if (kind === "diverging") { const m = Math.max(Math.abs(vmin), Math.abs(vmax)) || 1; lo = -m; hi = m; }
  const cmapHex = colormap(kind, dark);

  // ---------------------------------------------------------------- geometry and what is baked onto it
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const nrm = geo.attributes.normal.array;
  geo.setAttribute("color", new THREE.BufferAttribute(rampColors(vals, lo, hi, cmapHex), 3));
  const adj = HM.adjacency(idx, n);
  const curv = HM.curvature(pos, nrm, adj); // 1/mm: the meshes are in millimetres
  geo.setAttribute("pcCurvature", new THREE.BufferAttribute(Float32Array.from(curv, (c) => Math.min(1, c / LUT_MAX_CURVATURE)), 1));
  geo.setAttribute("pcAO", new THREE.BufferAttribute(HM.bakeOcclusion(pos, idx, nrm, { adj, directions: 48, res: 192 }), 1));
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { uv[2 * i] = pos[3 * i] / RELIEF_TILE_MM; uv[2 * i + 1] = pos[3 * i + 1] / RELIEF_TILE_MM; }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));

  const dataMaterial = skinPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0,
    side: THREE.DoubleSide }), { occlusion: 0.6 });
  const relief = detailNormalTexture();
  const skinMaterial = skinPatch(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(SKIN), roughness: 0.46,
    specularIntensity: 0.55, ior: 1.4, normalMap: relief, normalScale: new THREE.Vector2(0.28, 0.28),
    sheen: 0.12, sheenRoughness: 0.6, sheenColor: new THREE.Color(0xffe2d6), side: THREE.DoubleSide }),
  { scatter: 0.7, occlusion: 1, normalBlend: [0.9, 0.55, 0.25] });

  // ---------------------------------------------------------------- the scene
  const state = { skin: false };
  const stageEl = h("div", { class: "mesh3d", style: { height: `${height}px` } });
  const canvas = h("canvas", { role: "img", "aria-label": `${title}: ${fieldLabel || field}, 3D` });
  stageEl.append(canvas);
  const stage = createStage(canvas, { toneMapping: THREE.NeutralToneMapping, exposure: 1 });
  const r = stage.renderer;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(stageBackground());
  scene.environment = roomEnvironment(r);
  const mesh = new THREE.Mesh(geo, dataMaterial);
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh);
  const centre = geo.boundingSphere.center.clone(), radius = geo.boundingSphere.radius;
  const lights = studioLights(scene, centre, radius);
  // data colours want even light to read the ramp; skin wants a directional key that models the form
  const LOOK = { data: { env: 0.75, key: 1.6, fill: 0.38 }, skin: { env: 0.38, key: 2.6, fill: 0.22 } };
  lights.place(-35, 40);

  const camera = new THREE.PerspectiveCamera(28, 1, radius * 0.02, radius * 20);
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.enablePan = false;
  controls.minDistance = radius * 0.8;
  controls.maxDistance = radius * 6;
  controls.target.copy(centre);
  const dist = (0.82 * radius) / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)); // these surfaces are thin plates
  let tween = null;
  // the 2D viewer's yaw / pitch turned the model; the camera turns the other way about y
  const orbit = (y, p, instant = false) => {
    const to = new THREE.Vector3(Math.cos(p) * Math.sin(-y), Math.sin(p), Math.cos(p) * Math.cos(-y)).multiplyScalar(dist).add(centre);
    if (instant) { camera.position.copy(to); controls.update(); tween = null; } else tween = { t0: performance.now(), from: camera.position.clone(), to };
    stage.request();
  };
  orbit(yaw, pitch, true);
  controls.addEventListener("change", () => stage.request());
  stage.onResize = (w, hh) => { camera.aspect = w / hh; camera.updateProjectionMatrix(); };
  stage.animate = () => {
    let moving = controls.update();
    if (tween) {
      const k = Math.min(1, (performance.now() - tween.t0) / 420), e = k * k * (3 - 2 * k);
      camera.position.lerpVectors(tween.from, tween.to, e);
      camera.lookAt(controls.target);
      if (k >= 1) tween = null;
      moving = true;
    }
    return moving;
  };

  // landmarks: HTML labels placed over the canvas each frame, dimmed when the surface hides them
  const ray = new THREE.Raycaster(), v3 = new THREE.Vector3();
  const pins = markers.map((m) => {
    const el = h("div", { class: "mesh3d-marker" }, h("i"), h("span", m.label));
    stageEl.append(el);
    return { el, p: new THREE.Vector3(m.p[0], m.p[1], m.p[2] ?? centre.z) };
  });
  stage.draw = () => {
    scene.background.set(stageBackground());
    mesh.material = state.skin ? skinMaterial : dataMaterial;
    const look = LOOK[state.skin ? "skin" : "data"];
    scene.environmentIntensity = look.env; lights.key.intensity = look.key; lights.fill.intensity = look.fill;
    r.render(scene, camera);
    const w = canvas.clientWidth, hh = canvas.clientHeight;
    for (const pin of pins) {
      v3.copy(pin.p).project(camera);
      pin.el.style.left = `${(v3.x * 0.5 + 0.5) * w}px`;
      pin.el.style.top = `${(-v3.y * 0.5 + 0.5) * hh}px`;
      const d = camera.position.distanceTo(pin.p);
      ray.set(camera.position, v3.copy(pin.p).sub(camera.position).normalize());
      ray.far = d;
      const hit = ray.intersectObject(mesh, false)[0];
      pin.el.classList.toggle("hidden", Boolean(hit) && hit.distance < d - radius * 0.02);
    }
  };
  stage.disposers.push(() => {
    controls.dispose(); geo.dispose(); dataMaterial.dispose(); skinMaterial.dispose(); scene.environment?.dispose();
  });

  // hover: the field interpolated at the point under the cursor
  const pointer = new THREE.Vector2();
  canvas.addEventListener("pointermove", (e) => {
    if (e.buttons) return hideTip();
    const rect = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(pointer, camera);
    ray.far = Infinity;
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit || !vals.length) return hideTip();
    const f = hit.face, b = hit.barycoord;
    const value = vals[f.a] * b.x + vals[f.b] * b.y + vals[f.c] * b.z;
    tip(e, [{ k: fieldLabel || field, v: `${fmtNum(value, 2)}${unit ? " " + unit : ""}` }], title);
  });
  canvas.addEventListener("pointerleave", () => hideTip());
  canvas.addEventListener("pointerdown", () => hideTip());
  canvas.addEventListener("dblclick", () => orbit(yaw, pitch));
  stage.request();

  // ---------------------------------------------------------------- controls around it
  const bar = colorBar({ min: lo, max: hi, colors: cmapHex, label: fieldLabel || field, unit: unit ? ` ${unit}` : "", diverging: kind === "diverging" });
  const skinNote = h("p", { class: "chart-note", hidden: true }, "Skin preview: the same surface shaded as skin, to judge its form. Display only; it shows no values. Switch to data colours to read the field.");
  const mode = segmented([{ value: "data", label: "Data colours" }, { value: "skin", label: "Skin preview" }], "data", (m) => {
    state.skin = m === "skin";
    bar.hidden = state.skin;
    skinNote.hidden = !state.skin;
    stage.request();
  }, { label: "Surface shading" });
  const views = h("div", { class: "mesh-views" },
    h("button", { type: "button", class: "ghost tiny", onclick: () => orbit(0, -0.05) }, "Front"),
    h("button", { type: "button", class: "ghost tiny", onclick: () => orbit(0.9, -0.2) }, "Oblique"),
    h("button", { type: "button", class: "ghost tiny", onclick: () => orbit(1.45, 0) }, "Side"),
    h("button", { type: "button", class: "ghost tiny", title: "Reset view (double-click)", "aria-label": "Reset view", onclick: () => orbit(yaw, pitch) }, icon("refresh", 12)));
  return h("div", { class: "mesh-viewer" },
    h("div", { class: "mesh-toolbar" }, h("span", { class: "hint" }, icon("hand", 13), "Drag to rotate · scroll to zoom"), mode, views),
    stageEl, bar, skinNote);
}
