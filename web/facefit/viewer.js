// Local-only review of a normalized face. No ruler, diagnostic overlays or device storage.
import * as T from "../vendor/three/three.min.js";
import { parseTwinGlb } from "../js/twin_evidence.js?v=real1";
import { carrier, edgeFade, headNote, unitOf } from "./head.js?v=real1";
import { hairOf } from "./sheen.js?v=real1";
import { findEyes, gleam, glow, still } from "./gaze.js?v=real1";

const active = new WeakMap();
const SEAT = 58;                                       // centimetres from the eye to the head
const views = {
  right45: ["右斜面", -45, 0, 1],
  front: ["正面", 0, 0, 1],
  left45: ["左斜面", 45, 0, 1],
  right: ["右侧面", -90, 0, 1],
  basal: ["鼻底", 0, -56, 1.52, [1, 2, 129, 358]],
  left: ["左侧面", 90, 0, 1],
  back: ["后脑", 180, 0, 1],
  eyes: ["眼周", 0, 0, 1.64, [33, 263]],
  nose: ["鼻部", 20, -8, 2.46, [1, 2, 168]],
  lips: ["口唇", 0, 0, 2.56, [61, 291]],
};
const modes = {
  color: ["融合原色", "照片融合的颜色，预览时加上随视角移动的柔光。拍摄时的光影和色差可能保留在纹理中。"],
  clay: ["素模", "关闭贴图，通过模拟光照检查推断的表面起伏。皮肤细纹由转头时的明暗变化推得，仅供观看。"],
  coverage: ["纹理来源", "颜色覆盖仅表示顶点附近是否有照片取样，不能证明几何精度。蓝色为视频测得形状的耳朵和颈部，灰色为估计的通用头颈。"],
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
  #legend {flex-wrap:wrap}
  #legend span+span::before {background:#e4a24f}
  #legend span:nth-child(3)::before {background:#3f7fc4}
  #legend span:nth-child(4)::before {background:#9aa5a2}
  #light {display:flex;align-items:center;gap:10px;color:#42685d;font-size:13px;margin:7px 0}
  input {flex:1;min-width:0;accent-color:#066a5b;cursor:pointer}
  #wigs span {font-size:13px;color:#42685d}
  #wigs .choices {margin:3px 0 7px}
  .limits {border-top:1px solid #dce7e4;padding-top:11px;font-size:13px;line-height:1.65;color:#4f625f}
  #facts {color:#095e52;font-weight:650;margin-bottom:5px;font-variant-numeric:tabular-nums}
  #morph {margin:0 0 14px;padding:10px 12px;background:#f1f7f4;border-radius:12px}
  #morph summary {cursor:pointer;font-weight:650;font-size:15px}
  #morph summary:focus-visible {outline:2px solid #d97819}
  #morph p {margin:6px 0 0}
  #morphModel {font-size:12px;overflow-wrap:anywhere;color:#42685d}
  #morphInputs label {display:grid;align-items:center;grid-template-columns:minmax(4.5em,1fr) minmax(62px,1.6fr) 3em;
    gap:5px;min-height:40px;font-size:13px;overflow-wrap:anywhere}
  #morphInputs input {width:100%;height:36px;margin:0}
  #morphInputs output {text-align:right;color:#075f53;font-variant-numeric:tabular-nums}
  #morphStatus:not(:empty) {color:#81430c;background:#fff1dc;border-radius:8px;padding:7px 9px}
  #exportMorph {width:100%;margin-top:8px}
  #morph button:disabled {cursor:default;color:#60796f;background:#ebf0ed;border-color:#d9e4de}
  #shapeState {color:#ffdf9e}
  @media (min-height:550px) {
    .experimental .stage {position:sticky;top:8px;z-index:1}
  }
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
    <div class="hud"><span id="orientation"></span><span id="shapeState" hidden></span><span id="current"></span></div>
    <div class="zoom" role="group" aria-label="模型缩放">
      <button type="button" id="out" aria-label="缩小模型">−</button>
      <button type="button" id="home">复位</button>
      <button type="button" id="in" aria-label="放大模型">＋</button>
    </div>
  </div>
  <aside>
    <details id="morph" hidden open>
      <summary>合成形变实验</summary>
      <div id="morphModel"></div>
      <p>滑杆控制形变强度，无物理标尺。此预览不能预测术后效果。下载的 GLB 仅含原始重建。</p>
      <div class="choices" role="group" aria-label="对比形变">
        <button type="button" id="originalShape">原始重建</button>
        <button type="button" id="editedShape">合成形变</button>
        <button type="button" id="clearMorph">全部清零</button>
      </div>
      <p id="morphStatus" role="status"></p>
      <div id="morphInputs"></div>
      <button id="exportMorph" type="button" hidden>另存形变 OBJ</button>
      <p id="editPrivacy" hidden>导出无纹理的模拟表面，仍可能识别个人。请仅在本机妥善保管。</p>
    </details>
    <strong>显示方式</strong>
    <div id="modes" class="choices" role="group" aria-label="显示方式"></div>
    <div id="legend" hidden><span>照片取色</span><span>缺样或补色</span><span>视频测得的耳颈</span><span>估计的头颈</span></div>
    <label id="light" hidden>光照方向<input type="range" min="-80" max="80" value="-35" step="5"></label>
    <p id="note" aria-live="polite"></p>
    <div id="hairChoice" hidden><strong>头发与发型试戴</strong>
      <div id="ownHair" class="choices" role="group" aria-label="本人头发"></div>
      <div id="wigs">
        <span>日系 · 女士</span><div id="japanWomen" class="choices" role="group" aria-label="日系女士发型"></div>
        <span>韩系 · 女士</span><div id="koreaWomen" class="choices" role="group" aria-label="韩系女士发型"></div>
        <span>日系 · 男士</span><div id="japanMen" class="choices" role="group" aria-label="日系男士发型"></div>
        <span>韩系 · 男士</span><div id="koreaMen" class="choices" role="group" aria-label="韩系男士发型"></div></div>
      <div id="tints" class="choices" role="group" aria-label="发色" hidden></div>
      <p id="wigNote" role="status"></p></div>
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

// Project each triangle's area onto its initial normal. Under a linear blend the
// signed area is a quadratic in t. Its minimum can occur before a valid endpoint
// (e.g. two inverted edges), so check the interior too. This is a local guard,
// not a test for global intersections or a tissue response model.
function validMotion(base, next, indices) {
  const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), d = new T.Vector3();
  const n = new T.Vector3(), tmp = new T.Vector3();
  for (let i = 0; i < indices.length; i += 3) {
    const j = 3 * indices[i], k = 3 * indices[i + 1], l = 3 * indices[i + 2];
    a.fromArray(base, k).sub(tmp.fromArray(base, j));
    b.fromArray(base, l).sub(tmp);
    c.fromArray(next, k).sub(tmp.fromArray(next, j));
    d.fromArray(next, l).sub(tmp);
    n.crossVectors(a, b);
    const start = n.lengthSq(), end = n.dot(tmp.crossVectors(c, d));
    if (!(start > 0 && end >= .2 * start)) return false;
    const curve = n.dot(tmp.crossVectors(c.sub(a), d.sub(b)));
    const slope = end - start - curve;
    if (slope < 0 && slope > -2 * curve && start - slope * slope / (4 * curve) < .2 * start) return false;
  }
  return true;
}

// Keep immutable copies of the fitted positions and normals. Never edit the
// downloaded GLB, compensate for one slider by drifting another, or compound edits.
export function createMorph(geometry, controls) {
  const {position, normal} = geometry.attributes;
  const indices = geometry.index.array;
  if (!Array.isArray(controls) || !controls.length || !controls.every(c =>
    c?.delta instanceof Float32Array && c.delta.length === position.array.length &&
    c.delta.every(Number.isFinite) && typeof c.label === "string")) return null;
  const base = position.array.slice(), normals = normal.array.slice(), delta = new Float64Array(base.length);
  return function apply(weights) {
    if (weights.length !== controls.length || !weights.every(w => Number.isFinite(w) && w >= 0 && w <= 1)) {
      throw Error("形变强度超出范围。");
    }
    const next = position.array, moving = weights.some(Boolean);
    let scale = 1;
    if (moving) {
      delta.fill(0);
      weights.forEach((w, index) => {
        if (!w) return;
        const field = controls[index].delta;
        for (let i = 0; i < delta.length; i++) delta[i] += field[i] * w;
      });
      const set = t => {
        for (let i = 0; i < next.length; i++) next[i] = base[i] + t * delta[i];
      };
      set(1);
      if (!validMotion(base, next, indices)) {
        // The entire path must pass, so the acceptance predicate is monotone.
        let lo = 0, hi = 1;
        for (let pass = 0; pass < 9; pass++) {
          const mid = (lo + hi) / 2;
          set(mid);
          if (validMotion(base, next, indices)) lo = mid; else hi = mid;
        }
        scale = lo;
        set(scale);
      }
    }
    if (moving && scale) geometry.computeVertexNormals();
    else {
      next.set(base);
      normal.array.set(normals);
      normal.needsUpdate = true;
    }
    position.needsUpdate = true;
    geometry.computeBoundingSphere();
    return scale;
  };
}

// Save a separate untextured surface. This does not modify the original
// GLB or its evidence channels. Record effective, not just requested gains.
export function shapeObj(geometry,controls,weights,scale) {
  if(!(scale>0 && scale<=1) || !weights.some(Boolean) || controls.length!==weights.length ||
      !weights.every(x=>x>=0 && x<=1)) throw Error("未选择有效形变。");
  const lines=["# PlastiCraft | simulated geometry | not a postoperative prediction",
    "# normalized coordinates only; no physical units or patient identifiers",
    "# synthetic-shape.v1 | MediaPipe canonical mesh and 3D-face-morph (Apache-2.0)",
    "# https://www.apache.org/licenses/LICENSE-2.0",
    "# f = effective fraction of the displayed control range"];
  controls.forEach((c,i)=>lines.push("# "+c.id+" f="+(weights[i]*scale).toFixed(6)));
  const p=geometry.attributes.position.array, idx=geometry.index.array;
  if(!p.every(Number.isFinite)) throw Error("几何无效。");
  lines.push("o PlastiCraft_simulated_surface");
  for(let j=0;j<p.length;j+=3) lines.push("v "+p[j].toFixed(8)+" "+p[j+1].toFixed(8)+" "+p[j+2].toFixed(8));
  for(let j=0;j<idx.length;j+=3) lines.push("f "+(idx[j]+1)+" "+(idx[j+1]+1)+" "+(idx[j+2]+1));
  return new Blob([lines.join("\n")+"\n"],{type:"text/plain"});
}

function attachMorph($, geometry, experiment, draw) {
  const apply = createMorph(geometry, experiment?.controls);
  if (!apply) return;
  $(".layout").classList.add("experimental");
  $("#morph").hidden = false;
  $("#morphModel").textContent = experiment.name || "";
  const sliders = experiment.controls.map(({id, label}) => {
    const row = document.createElement("label"), input = document.createElement("input");
    const value = document.createElement("output");
    Object.assign(input, {type:"range", min:"0", max:"1", step:"0.05", value:"0"});
    input.dataset.morph = id;
    input.setAttribute("aria-label", label);
    value.setAttribute("aria-hidden", "true");
    const update = () => {
      value.textContent = Math.round(+input.value * 100) + "%";
      input.setAttribute("aria-valuetext", value.textContent);
    };
    row.append(label, input, value);
    $("#morphInputs").append(row);
    update();
    input.oninput = () => { update(); render(true); };
    return {input, update};
  });
  function render(edited) {
    const weights = sliders.map(({input}) => +input.value);
    const changed = weights.some(Boolean), preview = edited && changed;
    const scale = apply(preview ? weights : weights.fill(0));
    $("#originalShape").setAttribute("aria-pressed", String(!preview));
    $("#editedShape").setAttribute("aria-pressed", String(preview));
    $("#clearMorph").disabled = $("#editedShape").disabled = !changed;
    const exp=$("#exportMorph");
    exp.hidden=$("#editPrivacy").hidden=!(preview&&scale>0);
    exp.onclick=exp.hidden?null:()=>{
      const blob=shapeObj(geometry,experiment.controls,weights,scale);
      const a=document.createElement("a");
      a.href=URL.createObjectURL(blob);
      a.download="PlastiCraft_Simulation_Unitless.obj";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    };
    $("#shapeState").hidden = !changed;
    $("#shapeState").textContent = !preview || !scale ? "初始形状" : scale < 1 ? "形变已限幅" : "合成形变";
    $("#morphStatus").textContent = !scale ? "当前组合会造成局部翻折，已恢复原始重建。请减小形变强度。"
      : scale < 1 ? "为避免局部翻折，所有形变已按设定强度的 " + (100 * scale).toFixed(1) + "% 同步限幅。" : "";
    draw();
  }
  $("#originalShape").onclick = () => render(false);
  $("#editedShape").onclick = () => render(true);
  $("#clearMorph").onclick = () => {
    for (const {input, update} of sliders) { input.value = "0"; update(); }
    render(false);
  };
  render(false);
}

/** Render an in-memory GLB from buildFace. Dispose when changing results or leaving the review. */
export async function showModel(element, glb, stats = {}) {
  active.get(element)?.();
  const root = element.shadowRoot || element.attachShadow({ mode: "open" });
  let disposed = false, frame = 0, bitmap, dressedBitmap, hairBitmap, grainBitmap, mapBitmap, reliefBitmap, renderer, controls, observer, wig;
  const owned = [];
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    controls?.dispose();
    wig?.dispose();
    for (const obj of owned) obj.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    bitmap?.close();
    dressedBitmap?.close();
    hairBitmap?.close();
    grainBitmap?.close();
    mapBitmap?.close();
    reliefBitmap?.close();
    root.replaceChildren();
    active.delete(element);
  }
  active.set(element, dispose);
  const available = { ...views };

  try {
    const g = parseTwinGlb(await glb.arrayBuffer());
    if (disposed) return dispose;
    if (stats?.metric === true || g.extras?.units !== "normalized" || g.extras.metric !== false || !g.observed || !g.albedo) {
      throw new Error("仅能显示本次生成的无标尺面部模型。");
    }
    bitmap = await createImageBitmap(g.albedo, { premultiplyAlpha: "none" });
    if (g.hair && g.dressed && !disposed) dressedBitmap = await createImageBitmap(g.dressed, { premultiplyAlpha: "none" });
    if (g.hair && !disposed) hairBitmap = await createImageBitmap(g.hair.albedo, { premultiplyAlpha: "none" });
    if (g.head && !disposed) grainBitmap = await createImageBitmap(g.head.albedo, { premultiplyAlpha: "none" });
    if (g.head?.map && !disposed) mapBitmap = await createImageBitmap(g.head.map, { premultiplyAlpha: "none" });
    if (g.relief && !disposed) reliefBitmap = await createImageBitmap(g.relief, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    if (disposed) { bitmap.close(); dressedBitmap?.close(); hairBitmap?.close(); grainBitmap?.close(); mapBitmap?.close(); reliefBitmap?.close(); return dispose; }
    // The light the film caught in the eyes gives way to one that moves with the view.
    const unit = unitOf(g.positions);
    let eyes = [];
    if (!stats.synthetic) try {
      const size = bitmap.width, page = Object.assign(document.createElement("canvas"), { width: size, height: size }), pen = page.getContext("2d", { willReadFrequently: true });
      const calm = async (from, first) => {
        pen.drawImage(from, 0, 0, size, size);
        const picture = pen.getImageData(0, 0, size, size);
        if (first) eyes = findEyes(g, picture.data, size, unit);
        if (!eyes.length || !still(eyes, g, picture.data, size, unit)) return from;
        pen.putImageData(picture, 0, 0);
        const now = await createImageBitmap(page);
        from.close();
        return now;
      };
      bitmap = await calm(bitmap, true);
      if (dressedBitmap) dressedBitmap = await calm(dressedBitmap, false);
      page.width = page.height = 0;
    } catch { eyes = []; }
    if (disposed) return dispose;
    root.innerHTML = template;
    const $ = (selector) => root.querySelector(selector);
    const canvas = $("canvas");
    renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
    // The styles come with the page's own code; a preview works without them.
    const styling = stats.synthetic ? null : await import(new URL("./wig.js?v=real1", import.meta.url)).catch(() => null);
    if (disposed) return dispose;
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
    const source = new T.BufferAttribute(colors, 3);
    // Over its last centimetre the face gives way to the head under it, so that the skin runs on without a line.
    const soft = new Float32Array(4 * g.positions.length / 3).fill(1);
    if (g.head) edgeFade(g.positions, g.indices, .95 * unit).forEach((v, i) => { soft[4 * i + 3] = v; });
    const fade = new T.BufferAttribute(soft, 4), firm = new T.BufferAttribute(new Float32Array(soft.length).fill(1), 4);
    let bare = false, look = "color";                    // the face alone keeps its edge
    const edge = () => geometry.setAttribute("color", look === "coverage" ? source : bare ? firm : fade);
    geometry.setAttribute("color", source);
    geometry.computeBoundingSphere();
    // Preserve the camera centre when toggling between original and deformed geometry, and hair on and off.
    const face0 = geometry.boundingSphere.clone(), whole = face0.clone();
    let hair = null;
    if (g.hair) {
      const paint = new T.Texture(hairBitmap);
      owned.push(paint);
      Object.assign(paint, { colorSpace: T.SRGBColorSpace, flipY: false, anisotropy: texture.anisotropy, needsUpdate: true });
      hair = hairOf(T, g.hair, g.strands, paint, unit, owned);
      whole.union(hair.mesh.geometry.boundingSphere);
    }
    // What moves with the face's edge when the face is reshaped: the head, and the one a style is tried on.
    const followers = new Map();
    const follows = (shape) => followers.set(shape, { points: shape.attributes.position, move: carrier(g.positions, shape.attributes.position.array, unit) });
    let head = null;
    const worn = { value: hair ? 1 : 0 };                // whether their own hair is on
    if (g.head) {
      const h = g.head, shape = new T.BufferGeometry(), grain = new T.Texture(grainBitmap);
      owned.push(shape, grain);
      Object.assign(grain, { colorSpace: T.SRGBColorSpace, flipY: false, anisotropy: texture.anisotropy, needsUpdate: true,
        wrapS: T.MirroredRepeatWrapping, wrapT: T.MirroredRepeatWrapping });
      for (const [name, data, size] of [["position", h.positions, 3], ["normal", h.normals, 3], ["uv", h.uvs, 2], ["color", h.colors, 3]])
        shape.setAttribute(name, new T.BufferAttribute(data, size));
      shape.setIndex(new T.BufferAttribute(h.indices, 1));
      const looks = {
        color: new T.MeshBasicMaterial({ map: grain, vertexColors: true }),
        clay: new T.MeshStandardMaterial({ color: 0xe0dacf, roughness: .82 }),
        coverage: new T.MeshBasicMaterial({ vertexColors: true }),
      };
      const plain = looks.color;                         // for a head without the hair's marks (wig.js)
      if (mapBitmap) {
        const skin = new T.Texture(mapBitmap);
        owned.push(skin, plain);
        Object.assign(skin, { colorSpace: T.SRGBColorSpace, flipY: false, anisotropy: texture.anisotropy, needsUpdate: true });
        looks.color = new T.MeshBasicMaterial({ map: skin });
      }
      owned.push(...Object.values(looks));
      // What the film shows under hair is left out while that hair is on: an ear then ends where its hair begins.
      // And the neck, of which only the upper part is known, fades away downwards where it is shown in colour.
      if (h.hid) shape.setAttribute("hid", new T.BufferAttribute(h.hid, 1));
      let low = Infinity;
      for (const i of h.indices) low = Math.min(low, h.positions[3 * i + 1]);
      const ends = { value: new T.Vector2(low + .1 * unit, low + 2.4 * unit) };
      for (const one of new Set([plain, ...Object.values(looks)])) {
        const fades = one !== looks.clay && one !== looks.coverage;
        one.transparent = fades;
        one.onBeforeCompile = (s) => {
          Object.assign(s.uniforms, { worn, ends });
          s.vertexShader = s.vertexShader.replace("void main() {", "attribute float hid; varying vec2 vEnd;\nvoid main() {\nvEnd=vec2(hid,position.y);");
          s.fragmentShader = s.fragmentShader.replace("void main() {", "uniform float worn; uniform vec2 ends; varying vec2 vEnd;\nvoid main() {\nif(worn*vEnd.x>.5) discard;");
          if (fades) s.fragmentShader = s.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.a*=smoothstep(ends.x,ends.y,vEnd.y);");
        };
        if (fades) glow(one);
      }
      // Blue where the video placed it, grey where it is a guess.
      const found = new T.Color(0x3f7fc4), guess = new T.Color(0x9aa5a2), mixed = new T.Color(), sure = new Float32Array(h.positions.length);
      for (let i = 0; i < sure.length / 3; i++) mixed.lerpColors(guess, found, h.observed?.[i] || 0).toArray(sure, 3 * i);
      const own = shape.attributes.color, evidence = new T.BufferAttribute(sure, 3);
      const show = (id) => shape.setAttribute("color", id === "coverage" ? evidence : own);
      head = { mesh: new T.Mesh(shape, looks.color), looks, plain, show, sure, grain: h.grain, shape: h, measured: h.measured };
      head.mesh.renderOrder = -2;                       // under the face, whose edge fades into it
      follows(shape);
      shape.computeBoundingSphere();
      whole.union(shape.boundingSphere);
    }
    let { radius, center } = whole, seen = "front";
    if (stats.synthetic) delete available.back;
    if (!(radius > 0 && Number.isFinite(radius))) throw new Error("面部几何范围异常。");
    const materials = {
      color: new T.MeshBasicMaterial({ map: texture, vertexColors: true, transparent: !!head }),
      clay: new T.MeshStandardMaterial({ color: 0xe0dacf, roughness: .82, vertexColors: true, transparent: !!head }),
      coverage: new T.MeshBasicMaterial({ vertexColors: true }),
    };
    owned.push(...Object.values(materials));
    if (eyes.length) materials.color.onBeforeCompile = gleam(T, eyes, unit);
    // Under their own hair the forehead is as it was filmed, single hairs and all; for another style, or none, it is clean.
    let dressed = null;
    if (dressedBitmap) {
      dressed = new T.Texture(dressedBitmap);
      owned.push(dressed);
      Object.assign(dressed, { colorSpace: T.SRGBColorSpace, flipY: false, anisotropy: texture.anisotropy, needsUpdate: true });
      materials.color.map = dressed;
    }
    const ownHair = (on) => { materials.color.map = on && dressed || texture; worn.value = on ? 1 : 0; };
    let relief = null;
    if (reliefBitmap) {                                  // slopes finer than the mesh, for the plain model under its light
      relief = new T.Texture(reliefBitmap);
      owned.push(relief);
      Object.assign(relief, { flipY: false, anisotropy: texture.anisotropy, needsUpdate: true });
      Object.assign(materials.clay, { normalMap: relief, normalScale: new T.Vector2(1, -1) });
    }
    glow(materials.color, relief);
    const scene = new T.Scene(), face = new T.Mesh(geometry, materials.color);
    const key = new T.DirectionalLight(0xfffaf5, 2.25);
    const rim = new T.DirectionalLight(0xe3f2ff, 1.4);
    rim.position.set(.9, .28, -.48);
    if (hair) scene.add(hair.mesh);
    if (head) scene.add(head.mesh);
    scene.add(face, key, rim, new T.HemisphereLight(0xfffaf5, 0xcadcf9, 1.02));
    // Seen from where one person looks at another: nearer parts are larger, as in the film. What lies at the target keeps its size when the
    // view is zoomed, so the lens changes and not the place.
    const camera = new T.OrthographicCamera(-1, 1, 1, -1), eye = () => Math.max(SEAT * unit, 1.9 * radius);
    camera.updateProjectionMatrix = () => {
      const far = eye(), near = Math.max(.04 * far, far - 2.3 * radius), k = near / far / camera.zoom;
      camera.projectionMatrix.makePerspective(k * camera.left, k * camera.right, k * camera.top, k * camera.bottom, near, far + 2.3 * radius, camera.coordinateSystem);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    };
    controls = new T.OrbitControls(camera, canvas);
    Object.assign(controls, {
      enablePan: false, rotateSpeed: .54, zoomSpeed: .86, minZoom: .65, maxZoom: 5 * radius / face0.radius,
      ...hair || head ? {} : { minAzimuthAngle: -Math.PI / 2, maxAzimuthAngle: Math.PI / 2 }, minPolarAngle: .42, maxPolarAngle: 2.86,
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
      const u = 1.05 * radius / Math.sqrt(1 - (radius / eye()) ** 2) / Math.min(w, h - Math.min(86, .29 * h));
      renderer.setSize(w, h, false);
      hair?.resize(canvas.width, canvas.height);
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
    canvas.addEventListener("webglcontextrestored", () => { if (!disposed) mode(stats.synthetic?"clay":"color"); });

    function zoom(amount) {
      camera.zoom = T.MathUtils.clamp(amount, controls.minZoom, controls.maxZoom);
      camera.updateProjectionMatrix();
      draw();
    }
    function orbit(az, el) {
      camera.position.setFromSphericalCoords(eye(), Math.PI / 2 - el, az).add(controls.target);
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
      seen = id;
      zoom(ids ? scale * radius / face0.radius : scale);
      orbit(T.MathUtils.degToRad(az), T.MathUtils.degToRad(el));
      selectView(id);
      $("#orientation").textContent = label;
    }
    function mode(id) {
      look = id; edge();
      face.material = materials[id];
      if (head) { head.show(id); head.mesh.material = head.looks[id]; }
      if (hair) { hair.show(id); }
      wig?.mode(id);
      $("#legend").hidden = id !== "coverage";
      $("#light").hidden = id !== "clay";
      $("#note").textContent = modes[id][1];
      $("#current").textContent = modes[id][0];
      selectMode(id);
      draw();
    }
    const selectView = controlsFor(root, "view", available, select);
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
    // What the view has to hold: the face alone, with its own head and hair, or with a style on.
    function reframe(sphere, alone = false) {
      ({ radius, center } = alone ? face0 : sphere || whole);
      bare = alone; edge();
      const round = !alone && !!(hair || head || sphere);
      Object.assign(controls, { maxZoom: 5 * radius / face0.radius,
        minAzimuthAngle: round ? -Infinity : -Math.PI / 2, maxAzimuthAngle: round ? Infinity : Math.PI / 2 });
      $('[data-view="back"]')?.toggleAttribute("hidden", !round);
      resize();
      select(!round && seen === "back" ? "front" : seen);
    }
    function reshaped() {
      const now = geometry.attributes.position.array;
      for (const [shape, f] of followers) {
        f.move(now, f.points.array);
        f.points.needsUpdate = true;
      }
      draw();
    }
    const sampled = g.observed.reduce((sum, value) => sum + value, 0);
    $("#facts").textContent = "有照片取色的顶点占比 " + (100 * sampled / g.observed.length).toFixed(1) + "%" +
      (hair ? "。头发按轮廓重建，约 " + Math.round(100 * g.hair.observed.reduce((s, v) => s + v, 0) / g.hair.observed.length) +
        "% 在视频中可见，其余（多为后脑）为推测" : "") +
      (head ? "。" + headNote(head.measured) : "");
    if (stats?.experiment) attachMorph($, geometry, stats.experiment, reshaped);
    light.oninput();
    if (styling) wig = styling.attachWig({ T, $, g, bitmap, prints: { hair: hairBitmap, head: mapBitmap }, scene, hair: hair?.mesh, head, follows, reframe, draw, ownHair, alive: () => !disposed,
      template: () => fetch(new URL("./canonical_face.json", import.meta.url), { mode: "same-origin", redirect: "error" }).then(r => {
        if (!r.ok) throw new Error("template"); return r.json(); }) });
    reframe(null);
    if(stats.synthetic){
      $("#modes").hidden=true;
      $("#modes").previousElementSibling.hidden=true;
      $(".limits").textContent="合成研究样本，无实拍数据和物理标尺。";
      $("#morph p").textContent="仅显示统计形变，不能预测术后效果。下载的 GLB 仅含初始合成表面。";
      $("#originalShape").textContent="初始形状";
      $("#editPrivacy").textContent="另存当前形变表面。OBJ 不含纹理，坐标无物理单位。";
    }
    mode(stats.synthetic?"clay":"color");
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
