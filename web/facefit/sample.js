
import * as T from "../vendor/three/three.min.js";
import {parseTwinGlb,verifyAsset} from "../js/twin_evidence.js";
const report={"schema": "plasticraft.twin/1", "grade": {"grade": "A", "facts": {"check_error_mm": 0.1109, "holdout_depth_mm": 0.0415, "holdout_region_p90_mm": 0.4054, "holdout_ssim": 0.9481, "holdout_landmark_mm": 2.061, "measured_fraction": 0.7725494269589003, "registered_fraction": 1.0}, "worst_region": "lips", "limits": {"A": {"check_error_mm": 0.5, "holdout_depth_mm": 0.5, "holdout_region_p90_mm": 1.0, "holdout_ssim": 0.8, "holdout_landmark_mm": 3.0, "measured_fraction": 0.6, "registered_fraction": 0.9}, "B": {"check_error_mm": 1.0, "holdout_depth_mm": 1.0, "holdout_region_p90_mm": 2.0, "holdout_ssim": 0.7, "holdout_landmark_mm": 4.0, "measured_fraction": 0.4, "registered_fraction": 0.75}}, "at_least": ["holdout_ssim", "measured_fraction", "registered_fraction"], "reasons": ["all grade A limits met"]}, "subject": {"kind": "face", "synthetic": true}, "topology": {"template": "MediaPipe canonical face mesh (Apache-2.0), Loop-subdivided", "level": 3, "vertices": 28881, "triangles": 57472, "landmark_vertices": "vertex i < 468 is face-mesh landmark i at every level"}, "units": {"glb": "metres", "ply": "millimetres", "reports": "millimetres"}, "qa": {"apex_evidence": {"ok": false, "reasons": ["missing low right profile", "missing low left profile", "anterior extreme is inferred or has low confidence", "template tip is inferred or has low confidence", "insufficient direct support in the 3 mm tip neighbourhood"], "retakes": [{"ring": "low", "yaw_deg": -78, "pitch_deg": -16}, {"ring": "low", "yaw_deg": 78, "pitch_deg": -16}], "extreme_vertex": 18176, "radius_mm": 3.0, "local_vertices": 50, "supported_fraction": 0.22, "extreme_supported": false, "template_tip_supported": false}, "camera_coverage": {"ok": true, "reasons": [], "retakes": [], "usable_views": 33, "distinct_views": 33, "excluded_views": 0, "rings": {"low": {"count": 10, "max_gap_deg": 15.27, "views_deg": [[-64.16, -20.47], [-51.29, -23.33], [-36.49, -23.3], [-21.84, -24.08], [-7.58, -23.88], [7.69, -24.45], [22.68, -24.35], [37.07, -23.86], [51.07, -21.5], [65.91, -21.64]]}, "level": {"count": 12, "max_gap_deg": 15.49, "views_deg": [[-77.89, 0.79], [-62.77, -1.39], [-49.4, -2.38], [-35.5, -3.68], [-20.19, -3.6], [-7.31, -3.7], [7.64, -4.35], [21.69, -4.31], [34.98, -3.82], [50.47, -3.02], [63.86, -1.39], [77.79, -0.69]]}, "high": {"count": 11, "max_gap_deg": 26.79, "views_deg": [[-74.1, 19.77], [-47.3, 16.86], [-32.63, 16.9], [-19.82, 15.9], [-6.77, 14.88], [7.86, 15.09], [20.71, 15.65], [33.88, 16.02], [48.07, 17.38], [61.83, 17.28], [74.59, 18.87]]}}, "limits": {"min_views": 20, "min_ring": 5, "min_separation_deg": 6.0, "max_gap_deg": 36.0, "level_pitch_deg": [-10, 12]}}, "grade": {"grade": "A", "facts": {"check_error_mm": 0.1109, "holdout_depth_mm": 0.0415, "holdout_region_p90_mm": 0.4054, "holdout_ssim": 0.9481, "holdout_landmark_mm": 2.061, "measured_fraction": 0.7725494269589003, "registered_fraction": 1.0}, "worst_region": "lips", "limits": {"A": {"check_error_mm": 0.5, "holdout_depth_mm": 0.5, "holdout_region_p90_mm": 1.0, "holdout_ssim": 0.8, "holdout_landmark_mm": 3.0, "measured_fraction": 0.6, "registered_fraction": 0.9}, "B": {"check_error_mm": 1.0, "holdout_depth_mm": 1.0, "holdout_region_p90_mm": 2.0, "holdout_ssim": 0.7, "holdout_landmark_mm": 4.0, "measured_fraction": 0.4, "registered_fraction": 0.75}}, "at_least": ["holdout_ssim", "measured_fraction", "registered_fraction"], "reasons": ["all grade A limits met"]}}, "files": {"twin.glb": "631bd84f52c47c345f2611c15f6b6ffd0e8c9af8b0847a685a38b7d80bf83b78"}, "refine": {"passes": []}};
let rows = [];
async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error(url + " " + response.status);
  return response;
}
const $ = (q) => document.querySelector(q);
const names = { low: "下层", level: "平视", high: "上层" };

function describe(report) {
  $("#source").textContent = report.subject.synthetic ? "公开扫描渲染样本" : "本地重建";
  const coverage = report.qa.camera_coverage;
  const ok = coverage?.ok === true;
  $("#status").classList.toggle("warn", !ok);
  $("#status").textContent = ok ? "覆盖通过" : coverage ? "需要补拍" : "未核验";
  if (coverage?.rings) {
    $("#plot").hidden = false;
    for (const ring of ["high", "level", "low"]) {
      const data = coverage.rings[ring];
      const row = document.createElement("div");
      row.className = "row";
      const track = document.createElement("div");
      track.className = "track";
      track.setAttribute("aria-hidden", "true");
      for (const [yaw] of data.views_deg) {
        const dot = document.createElement("i");
        dot.style.left = (50 + yaw / 2) + "%";
        track.append(dot);
      }
      const count = document.createElement("b");
      count.textContent = data.count;
      row.append(names[ring], track, count);
      $("#rings").append(row);
    }
    $("#summary").textContent = "实际配准后，" + coverage.usable_views + " 张合格拟合照覆盖 " +
      coverage.distinct_views + " 个独立方向。点位表示相机方位，未计入核验照。";
  } else {
    $("#summary").textContent = "报告缺少已解算的机位分布，无法核对三层视角。";
  }
  const apex = report.qa.apex_evidence;
  const retakes = [...(coverage?.retakes || []), ...(apex?.retakes || [])];
  if (retakes.length) {
    $("#next").hidden = false;
    for (const { ring, yaw_deg: yaw, pitch_deg: pitch } of retakes) {
      const item = document.createElement("li");
      item.textContent = names[ring] + " · 被摄者" + (yaw < 0 ? "右侧 " : "左侧 ") +
        Math.round(Math.abs(yaw)) + "°，机位" + (pitch < 0 ? "低于" : "高于") +
        "水平 " + Math.round(Math.abs(pitch)) + "°";
      $("#retakes").append(item);
    }
  }
  const grade = report.grade.grade;
  $("#grade").textContent = ok ? "内部 " + grade + " 级" : "仅供查看";
  $("#grade").classList.toggle("warn", !ok || grade !== "A");
  const notice = report.refine?.passes?.some((p) => p.stage === "apex_consensus" && p.applied)
    ? "鼻尖部分推断点使用了实验性侧貌约束。" : "";
  $("#limits").textContent = (!ok ? "机位覆盖未通过核验，请检查拍摄角度。" :
    grade === "A" ? "通过本次工程核验。局部形状仍可能来自模板推断。" :
    "未通过全部 A 级条件。请核查标定、独立核验照和局部几何支持。") + notice +
    (apex?.ok === false ? " 鼻尖证据不足，相关读数已关闭。请复核低位侧面、清晰度和反光。" : "");
}

function mark(group, id) {
  let name = "";
  document.querySelectorAll("button[data-" + group + "]").forEach((button) => {
    const selected = button.dataset[group] === id;
    button.setAttribute("aria-pressed", String(selected));
    if (selected) name = button.textContent;
  });
  return name;
}

async function viewer(g) {
  const canvas = $("canvas");
  const bitmap = await createImageBitmap(g.albedo, { premultiplyAlpha: "none" });
  const map = new T.Texture(bitmap);
  map.colorSpace = T.SRGBColorSpace;
  map.flipY = false;
  map.needsUpdate = true;
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(g.positions, 3));
  geo.setAttribute("uv", new T.BufferAttribute(g.uvs, 2));
  geo.setIndex(new T.BufferAttribute(g.indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const { radius, center } = geo.boundingSphere;
  if (!(radius > 0 && Number.isFinite(radius))) throw Error();
  const colors = new T.BufferAttribute(new Float32Array(g.positions.length), 3);
  geo.setAttribute("color", colors);
  const natural = new T.MeshBasicMaterial({ map });
  const clay = new T.MeshStandardMaterial({ color: 0xe1dbce, roughness: .78 });
  const overlay = new T.MeshBasicMaterial({ vertexColors: true });
  const mesh = new T.Mesh(geo, natural);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, .01 * radius, 12 * radius);
  const key = new T.DirectionalLight(0xfffaf1, 2.1);
  key.position.set(-.68, .8, .96);
  const rim = new T.DirectionalLight(0xfff9ed, 1.1);
  rim.position.set(.68, .36, -.24);
  scene.add(mesh, key, rim, new T.HemisphereLight(0xfffaf8, 0xd0e2ff, 1.2));
  const controls = new T.OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.rotateSpeed = .52;
  controls.zoomSpeed = .82;
  controls.minZoom = .7;
  controls.maxZoom = 5;
  controls.minAzimuthAngle = -Math.PI / 2;
  controls.maxAzimuthAngle = Math.PI / 2;
  controls.minPolarAngle = .42;
  controls.maxPolarAngle = 2.86;
  let queued = false;
  function draw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      renderer.render(scene, camera);
    });
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    // Preserve framing and zoom when moving between wide and portrait screens.
    const unit = 1.08 * radius / Math.min(w, h - Math.min(84, h * .28));
    renderer.setSize(w, h, false);
    camera.left = -(camera.right = w * unit);
    camera.bottom = -(camera.top = h * unit);
    camera.updateProjectionMatrix();
    draw();
  }
  new ResizeObserver(resize).observe(canvas);
  const views = {
    front: [0, 0, 1], left45: [45, 0, 1], right45: [-45, 0, 1], left: [90, 0, 1], right: [-90, 0, 1],
    basal: [0, -57, 1.4, [1, 2, 129, 358]], nose: [20, -8, 2.45, [1, 2, 168]],
    eyes: [0, 0, 1.56, [33, 263]], lips: [0, 0, 2.56, [61, 291]],
  };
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
    const [a, e, z, landmarks] = views[id];
    if (landmarks) {
      controls.target.set(0, 0, 0);
      for (const index of landmarks) controls.target.add(new T.Vector3().fromArray(g.positions, index * 3));
      controls.target.divideScalar(landmarks.length);
    } else controls.target.copy(center);
    zoom(z);
    orbit(T.MathUtils.degToRad(a), T.MathUtils.degToRad(e));
    $("#angle").textContent = mark("view", id);
  }
  const free = () => { mark("view", null); $("#angle").textContent = "自由视角"; };
  controls.addEventListener("start", () => {
    if (canvas.matches(":active")) free();
  });
  controls.addEventListener("change", draw);
  function mode(id) {
    $("#modeName").textContent = mark("mode", id);
    const note = $("#note");
    note.replaceChildren();
    if (id === "color" || id === "clay") {
      mesh.material = id === "color" ? natural : clay;
      note.textContent = id === "color" ? "融合照片纹理。未采样区域可能经过补色。" : "隐藏纹理，借助模拟光照检查表面起伏和轮廓。";
    } else {
      const shape = id === "shapeSource";
      const yes = new T.Color(0x008c80), no = new T.Color(0xe49a44);
      const values = shape ? g.provenance : g.observed;
      values.forEach((value, i) => (value === (shape ? 0 : 1) ? yes : no).toArray(colors.array, i * 3));
      colors.needsUpdate = true;
      mesh.material = overlay;
      for (const label of shape ? ["多视角支持", "推断或模板"] : ["照片取色", "缺样或补色"]) {
        const chip = document.createElement("b");
        chip.textContent = label;
        note.append(chip);
      }
      note.append(shape ? "按顶点判断，局部支持不保证解剖定位准确。" : "按顶点取样，颜色覆盖不能证明深度准确。");
    }
    draw();
  }
  for (const b of document.querySelectorAll("[data-view]")) b.onclick = () => select(b.dataset.view);
  for (const b of document.querySelectorAll("[data-mode]")) b.onclick = () => mode(b.dataset.mode);
  $("#in").onclick = () => zoom(camera.zoom * 1.22);
  $("#out").onclick = () => zoom(camera.zoom / 1.22);
  $("#home").onclick = () => select("front");
  canvas.onkeydown = (event) => {
    const k = event.key;
    const moves = { ArrowRight: [.1, 0], ArrowLeft: [-.1, 0], ArrowUp: [0, .1], ArrowDown: [0, -.1] };
    if (k === "Home") select("front");
    else if (k === "+" || k === "=" || k === "-") zoom(camera.zoom * (k === "-" ? .82 : 1.22));
    else if (Object.hasOwn(moves, k)) {
      free();
      orbit(controls.getAzimuthalAngle() + moves[k][0], Math.PI / 2 - controls.getPolarAngle() + moves[k][1]);
    } else return;
    event.preventDefault();
  };
  $("#loading").hidden = true;
  $("#review").hidden = false;
  resize();
  select("front");
  mode("color");
}

async function load() {
  const bytes=await (await fetchOk("./sample.glb")).arrayBuffer();
  if (!await verifyAsset(bytes, report.files?.["twin.glb"])) throw Error();
  const g = parseTwinGlb(bytes);
  if (report.schema !== "plasticraft.twin/1" || report.units?.glb !== "metres" || g.extras.units !== "metres" ||
      report.topology?.vertices !== g.positions.length / 3 || report.topology.triangles !== g.indices.length / 3 ||
      !g.albedo || !g.provenance || !g.observed || !["A", "B", "C"].includes(report.grade?.grade) ||
      report.grade.grade !== report.qa?.grade?.grade) throw Error();
  describe(report);
  await viewer(g);
}
load().catch(() => {
  $("#review").hidden = true;
  $("#loading").hidden = false;
  $("#loading").textContent = "无法打开或校验该版本。请从采集页重新打开，并使用支持 WebGL 2 的浏览器和安全连接。";
});


function show(i) {
 const r=rows[i]; const pic=$('#shot'); pic.src='data:image/jpeg;base64,'+r.data;
 const frame=$('#frame');frame.hidden=!r.face;
 if(r.face){const [x,y,w,h]=r.face;Object.assign(frame.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'})}
 $('#badge').textContent=r.name+'  /  '+ (r.ok?(i<36?'拟合':'独立核验'):'未采用');
 const angle=(v,p)=>v==null?'无可靠估计':Math.round(v)+'° / '+Math.round(p)+'°';
 $('#planned').textContent=angle(r.yaw,r.pitch);
 $('#seen').textContent=angle(r.est,r.p);
 $('#detect').textContent=r.card+' / '+r.strip;
 $('#why').classList.toggle('bad',!r.ok);
 $('#why').textContent=r.ok?(i>35?'独立核验照。该图像不参与几何拟合和纹理融合。':'通过单帧与机位检查。还需复核整组照片的对焦、标定与实际相机方位。'):i===0?'人脸在本帧的有效范围不足。换到稍靠前的角度，保留下颌及标定卡。':i===11?'未能稳定检测到侧脸。向正面移回一小步，停稳后再拍摄。':'拍摄方位偏离目标。相机向受拍者右侧移动，保持当前高度。';
 document.querySelectorAll('#slots button').forEach((b,j)=>{b.setAttribute('aria-pressed',i===j);b.classList.toggle('sel',i===j);});
}
async function photos() {
 rows = await (await fetchOk("./sample-views.json")).json();
for(let g=0;g<4;g++){
 const div=document.createElement('div');
 div.innerHTML='<span>'+['低位','平视','高位','核验'][g]+'</span>'; if(g===3)div.className='held';
 for(let n=0;n<(g===3?3:12);n++){const i=g*12+n,b=document.createElement('button');b.classList.toggle('no',!rows[i].ok);
 b.textContent=g===3?['正面','斜面','侧面'][n]:n+1;
 b.ariaLabel=div.firstChild.textContent+b.textContent+(rows[i].ok?' 已采用':' 未采用');
 b.onclick=()=>show(i);div.append(b)}
 $('#slots').append(div)
}
show(17);
}
photos().catch(() => {
  $("#why").classList.add("bad");
  $("#why").textContent = "示例照片未能加载。请刷新页面，或从采集页重新打开。";
});
$('#down').onclick=()=>document.querySelector('main').scrollIntoView();
$('#return').onclick=()=>document.querySelector('main').scrollIntoView();
