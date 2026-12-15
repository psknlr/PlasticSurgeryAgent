// Local-only review of a normalized face. No ruler, diagnostic overlays or device storage.
import * as T from "../vendor/three/three.min.js";
import { parseTwinGlb } from "../js/twin_evidence.js";

const active = new WeakMap();
const views = {
  right45: ["右斜面", -45, 0, 1],
  front: ["正面", 0, 0, 1],
  left45: ["左斜面", 45, 0, 1],
  right: ["右侧面", -90, 0, 1],
  basal: ["鼻底", 0, -56, 1.52, [1, 2, 129, 358]],
  left: ["左侧面", 90, 0, 1],
  eyes: ["眼周", 0, 0, 1.64, [33, 263]],
  nose: ["鼻部", 20, -8, 2.46, [1, 2, 168]],
  lips: ["口唇", 0, 0, 2.56, [61, 291]],
};
const modes = {
  color: ["融合原色", "直接查看融合贴图。拍摄时的光影和色差可能保留在纹理中。"],
  clay: ["素模", "关闭贴图，通过模拟光照检查推断的表面起伏。"],
  coverage: ["纹理来源", "颜色覆盖仅表示顶点附近是否有照片取样，不能证明几何精度。"],
};

const template = `
<style>
  :host { display:block; min-width:0; container-type:inline-size; color:#153b36; font:14px/1.55 system-ui,"PingFang SC","Microsoft YaHei",sans-serif; }
  * {box-sizing:border-box} [hidden]{display:none!important}
  .layout {display:grid;grid-template-columns:minmax(0,1.65fr) minmax(252px,1fr);gap:18px;align-items:start}
  .stage {position:relative;background:radial-gradient(ellipse at center,#28524e,#102729 80%);color:#fff;
    border-radius:16px;overflow:hidden;isolation:isolate;height:clamp(344px,58vh,595px)}
  canvas {display:block;width:100%;height:100%;cursor:grab;touch-action:none}
  canvas:active {cursor:grabbing}
  .hud {position:absolute;top:12px;left:12px;right:12px;display:flex;justify-content:space-between;pointer-events:none}
  .hud span {font-size:12px;padding:5px 9px;border-radius:8px;background:#092526c7}
  .hud span:last-child {color:#beefe5}
  .zoom {display:flex;position:absolute;left:50%;bottom:10px;transform:translateX(-50%);
    background:#0b2225de;border:1px solid #e2f8ff40;overflow:hidden;border-radius:14px}
  button {cursor:pointer;min-width:0;min-height:43px;font:600 14px/1.25 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
    padding:7px 2px;color:inherit;background:white;border:1px solid #c3d4ce;border-radius:10px;touch-action:manipulation}
  button:hover {background:#eff8f5;border-color:#08695b}
  button[aria-pressed=true] {color:white;background:#075f53;border-color:#075f53}
  button:focus-visible,canvas:focus-visible,input:focus-visible {outline:3px solid #edb86f;outline-offset:-3px}
  .zoom button {width:47px;min-height:41px;font-size:19px;padding:0;border:none;background:none;color:white}
  .zoom button:hover {background:#fff2}
  .zoom #home {font:500 13px system-ui;width:54px}
  .choices {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:9px 0}
  aside {min-width:0;padding:2px}
  strong {font-size:15px}p{font-size:13px;color:#526b64;margin:0 0 12px;overflow-wrap:anywhere}
  #legend {display:flex;gap:16px;font-size:13px;margin:0 0 5px}
  #legend span::before {content:"";display:inline-block;width:10px;height:10px;border-radius:3px;background:#087F76;margin-right:6px}
  #legend span+span::before {background:#e4a24f}
  #light {display:flex;align-items:center;gap:10px;color:#42685d;font-size:13px;margin:7px 0}
  input {flex:1;min-width:0;accent-color:#066a5b;cursor:pointer}
  .limits {border-top:1px solid #dce7e4;padding-top:11px;font-size:13px;line-height:1.65;color:#4f625f}
  #facts {color:#095e52;font-weight:650;margin-bottom:5px;font-variant-numeric:tabular-nums}
  @container (max-width:710px) {
    .layout {grid-template-columns:minmax(0,1fr);gap:10px}
    .stage {height:clamp(266px,48dvh,465px)}.choices{gap:5px;margin:6px 0}
    button{font-size:13px;min-height:40px} p{margin-bottom:10px}
    .hud{top:8px;left:8px;right:8px}
  }
</style>
<div class="layout">
  <div class="stage">
    <canvas tabindex="0" aria-label="可旋转的面部模型。拖动或用方向键旋转，滚轮、双指或加减键缩放，Home 复位。"></canvas>
    <div class="hud"><span id="orientation"></span><span id="current"></span></div>
    <div class="zoom" role="group" aria-label="模型缩放">
      <button type="button" id="out" aria-label="缩小模型">−</button>
      <button type="button" id="home">复位</button>
      <button type="button" id="in" aria-label="放大模型">＋</button>
    </div>
  </div>
  <aside>
    <strong>显示方式</strong>
    <div id="modes" class="choices" role="group" aria-label="显示方式"></div>
    <div id="legend" hidden><span>照片取色</span><span>缺样或补色</span></div>
    <label id="light" hidden>光照方向<input type="range" min="-80" max="80" value="-35" step="5"></label>
    <p id="note" aria-live="polite"></p>
    <strong>观察角度</strong>
    <div id="views" class="choices" role="group" aria-label="观察角度"></div>
    <p>拖动旋转，滚轮或双指缩放。左右以被摄者为准，镜像照片可能颠倒方向。</p>
    <div class="limits"><div id="facts"></div>面部表面由照片和模板拟合，未经尺寸标定，不能用于测量或手术规划。</div>
  </aside>
</div>`;

function controlsFor(root, group, choices, callback) {
  const buttons = new Map();
  for (const [id, [label]] of Object.entries(choices)) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset[group] = id;
    b.textContent = label;
    b.onclick = () => callback(id);
    root.querySelector("#" + group + "s").append(b);
    buttons.set(id, b);
  }
  return (id) => buttons.forEach((b, key) => b.setAttribute("aria-pressed", String(id === key)));
}

/** Render an in-memory GLB from buildFace. Dispose when changing results or leaving the review. */
export async function showModel(element, glb, stats = {}) {
  active.get(element)?.();
  const root = element.shadowRoot || element.attachShadow({ mode: "open" });
  let disposed = false, frame = 0, bitmap, renderer, controls, observer;
  const owned = [];
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    controls?.dispose();
    for (const obj of owned) obj.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    bitmap?.close();
    root.replaceChildren();
    active.delete(element);
  }
  active.set(element, dispose);

  try {
    const g = parseTwinGlb(await glb.arrayBuffer());
    if (disposed) return dispose;
    if (stats?.metric === true || g.extras?.units !== "normalized" || g.extras.metric !== false || !g.observed || !g.albedo) {
      throw new Error("仅能显示本次生成的无标尺面部模型。");
    }
    bitmap = await createImageBitmap(g.albedo, { premultiplyAlpha: "none" });
    if (disposed) { bitmap.close(); return dispose; }
    root.innerHTML = template;
    const $ = (selector) => root.querySelector(selector);
    const canvas = $("canvas");
    renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    const geometry = new T.BufferGeometry(), texture = new T.Texture(bitmap);
    owned.push(geometry, texture);
    texture.colorSpace = T.SRGBColorSpace;
    texture.flipY = false;
    texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    texture.needsUpdate = true;
    geometry.setAttribute("position", new T.BufferAttribute(g.positions, 3));
    geometry.setAttribute("uv", new T.BufferAttribute(g.uvs, 2));
    geometry.setIndex(new T.BufferAttribute(g.indices, 1));
    if (g.normals) geometry.setAttribute("normal", new T.BufferAttribute(g.normals, 3));
    else geometry.computeVertexNormals();
    const colors = new Float32Array(g.positions.length), yes = new T.Color(0x087f76), no = new T.Color(0xe4a24f);
    g.observed.forEach((value, i) => (value === 1 ? yes : no).toArray(colors, 3 * i));
    geometry.setAttribute("color", new T.BufferAttribute(colors, 3));
    geometry.computeBoundingSphere();
    const { radius, center } = geometry.boundingSphere;
    if (!(radius > 0 && Number.isFinite(radius))) throw new Error("面部几何范围异常。");
    const materials = {
      color: new T.MeshBasicMaterial({ map: texture }),
      clay: new T.MeshStandardMaterial({ color: 0xe0dacf, roughness: .82 }),
      coverage: new T.MeshBasicMaterial({ vertexColors: true }),
    };
    owned.push(...Object.values(materials));
    const scene = new T.Scene(), face = new T.Mesh(geometry, materials.color);
    const key = new T.DirectionalLight(0xfffaf5, 2.25);
    const rim = new T.DirectionalLight(0xe3f2ff, 1.4);
    rim.position.set(.9, .28, -.48);
    scene.add(face, key, rim, new T.HemisphereLight(0xfffaf5, 0xcadcf9, 1.02));
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, .01 * radius, 12 * radius);
    controls = new T.OrbitControls(camera, canvas);
    Object.assign(controls, {
      enablePan: false, rotateSpeed: .54, zoomSpeed: .86, minZoom: .65, maxZoom: 5,
      minAzimuthAngle: -Math.PI / 2, maxAzimuthAngle: Math.PI / 2, minPolarAngle: .42, maxPolarAngle: 2.86,
    });
    function draw() {
      if (disposed || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!disposed) renderer.render(scene, camera);
      });
    }
    function resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (disposed || !w || !h) return;
      const u = 1.05 * radius / Math.min(w, h - Math.min(86, .29 * h));
      renderer.setSize(w, h, false);
      camera.left = -(camera.right = w * u);
      camera.bottom = -(camera.top = h * u);
      camera.updateProjectionMatrix();
      draw();
    }
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
    controls.addEventListener("change", draw);
    canvas.addEventListener("webglcontextlost", () => {
      if (disposed) return;
      $("#current").textContent = "图形资源不足，请稍后重试";
    });
    canvas.addEventListener("webglcontextrestored", () => { if (!disposed) mode("color"); });

    function zoom(amount) {
      camera.zoom = T.MathUtils.clamp(amount, controls.minZoom, controls.maxZoom);
      camera.updateProjectionMatrix();
      draw();
    }
    function orbit(az, el) {
      camera.position.setFromSphericalCoords(5 * radius, Math.PI / 2 - el, az).add(controls.target);
      controls.update();
      draw();
    }
    function select(id) {
      const [label, az, el, scale, ids] = views[id];
      if (ids) {
        controls.target.set(0, 0, 0);
        for (const i of ids) controls.target.add(new T.Vector3().fromArray(g.positions, 3 * i));
        controls.target.divideScalar(ids.length);
      } else controls.target.copy(center);
      zoom(scale);
      orbit(T.MathUtils.degToRad(az), T.MathUtils.degToRad(el));
      selectView(id);
      $("#orientation").textContent = label;
    }
    function mode(id) {
      face.material = materials[id];
      $("#legend").hidden = id !== "coverage";
      $("#light").hidden = id !== "clay";
      $("#note").textContent = modes[id][1];
      $("#current").textContent = modes[id][0];
      selectMode(id);
      draw();
    }
    const selectView = controlsFor(root, "view", views, select);
    const selectMode = controlsFor(root, "mode", modes, mode);
    const free = () => { selectView(null); $("#orientation").textContent = "自由视角"; };
    canvas.onpointermove = (e) => { if (e.buttons) free(); };
    canvas.onkeydown = (e) => {
      const moves = { ArrowRight: [.1, 0], ArrowLeft: [-.1, 0], ArrowUp: [0, .1], ArrowDown: [0, -.1] };
      if (e.key === "Home") select("front");
      else if (e.key === "+" || e.key === "=" || e.key === "-") zoom(camera.zoom * (e.key === "-" ? .8 : 1.25));
      else if (Object.hasOwn(moves, e.key)) {
        free();
        orbit(controls.getAzimuthalAngle() + moves[e.key][0], Math.PI / 2 - controls.getPolarAngle() + moves[e.key][1]);
      } else return;
      e.preventDefault();
    };
    $("#in").onclick = () => zoom(camera.zoom * 1.25);
    $("#out").onclick = () => zoom(camera.zoom / 1.25);
    $("#home").onclick = () => select("front");
    const light = $("#light input");
    light.oninput = () => {
      const a = T.MathUtils.degToRad(+light.value);
      key.position.set(Math.sin(a), .57, Math.cos(a));
      draw();
    };
    const sampled = g.observed.reduce((sum, value) => sum + value, 0);
    $("#facts").textContent = "有照片取色的顶点占比 " + (100 * sampled / g.observed.length).toFixed(1) + "%";
    light.oninput();
    resize();
    select("front");
    mode("color");
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
