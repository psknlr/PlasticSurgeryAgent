// PlastiCraft twin bench: synthetic phone captures of the reference head, with exact ground truth.
//
// The page renders the frames a guided phone capture records: three rings of photos around a still head and three
// hold-out views (front, oblique, side) that the reconstruction never sees. The head wears the studio's skin
// (colour, tangent normals, mapped roughness and specular, fine detail, pre-integrated scattering, baked occlusion).
// It sits in a textured room, with a ChArUco scale card on the chest and a separate check strip on the shoulder.
// Python (plasticraft.twin.bench) drives the page through Playwright, then degrades every frame as a phone camera
// would: distortion, blur, exposure and white-balance drift, noise and JPEG.
//
// Scene units are the scan's. MM_PER_UNIT (48) defines millimetres exactly for the bench, so the ground truth is
// metric by construction. The scan is "Infinite, 3D Head Scan" by Lee Perry-Smith (CC BY 3.0, via three.js).
import { THREE, roomEnvironment, studioLights, skinPatch } from "/static/js/gl3d.js";
import { loadHeadAsset } from "/static/js/head.js";
import * as HM from "/static/js/head_math.js";

const MM = HM.MM_PER_UNIT;
const SCATTER = 0.38, NORMAL_SCALE = 0.93, DETAIL = 0.35;
const deg = THREE.MathUtils.degToRad;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(r) {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

// ------------------------------------------------------------------------------------------------ the room
/** A wall of posters, shelves and clutter: texture for structure from motion, as a real room gives. */
function wallTexture(r, hue, size = 2048) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, `hsl(${hue}, 18%, ${62 + 10 * r()}%)`);
  grad.addColorStop(1, `hsl(${hue + 20}, 14%, ${48 + 10 * r()}%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 340; i++) {
    const x = r() * size, y = r() * size, s = (0.01 + 0.09 * r() ** 2) * size;
    g.fillStyle = `hsla(${Math.floor(360 * r())}, ${30 + 60 * r()}%, ${20 + 60 * r()}%, ${0.55 + 0.45 * r()})`;
    g.strokeStyle = `hsla(${Math.floor(360 * r())}, 40%, ${15 + 50 * r()}%, 0.9)`;
    g.lineWidth = 1 + 6 * r();
    const kind = r();
    if (kind < 0.45) g.fillRect(x, y, s, s * (0.4 + 1.2 * r()));
    else if (kind < 0.7) { g.beginPath(); g.arc(x, y, s / 2, 0, 2 * Math.PI); g.fill(); }
    else if (kind < 0.9) { g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 5; k++) g.lineTo(x + (r() - 0.5) * 2 * s, y + (r() - 0.5) * 2 * s); g.stroke(); }
    else { g.font = `${Math.round(s / 2)}px sans-serif`; g.fillText(Math.floor(1e5 * r()).toString(36).toUpperCase(), x, y); }
  }
  const img = g.getImageData(0, 0, size, size), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * 22;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function room(r, centre) {
  const size = new THREE.Vector3(3400 / MM, 3000 / MM, 3800 / MM);
  const mats = [200, 30, 90, 260, 140, 320].map((hue) =>
    new THREE.MeshStandardMaterial({ map: wallTexture(r, hue), roughness: 0.92, metalness: 0, side: THREE.BackSide }));
  const box = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), mats);
  box.position.copy(centre).add(new THREE.Vector3(0, 600 / MM, -500 / MM));
  return box;
}

// ------------------------------------------------------------------------------------------------ the cards
function loadTexture(url) {
  return new Promise((resolve, reject) => new THREE.TextureLoader().load(url, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 16;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    resolve(t);
  }, undefined, () => reject(new Error(`could not load ${url}`))));
}

/** A printed card (matte paper on board), placed by its centre and the direction its face looks. */
async function card(spec, centre, normal, up) {
  const tex = await loadTexture(spec.url);
  const geo = new THREE.PlaneGeometry(spec.widthMm / MM, spec.heightMm / MM);
  const front = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, metalness: 0 }));
  const back = new THREE.Mesh(new THREE.BoxGeometry(spec.widthMm / MM, spec.heightMm / MM, 2 / MM),
    new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.7 }));
  back.position.z = -1.05 / MM;
  const group = new THREE.Group();
  group.add(front, back);
  const z = normal.clone().normalize(), x = new THREE.Vector3().crossVectors(up, z).normalize(), y = new THREE.Vector3().crossVectors(z, x);
  group.matrixAutoUpdate = false;
  group.matrix.makeBasis(x, y, z).setPosition(centre);
  group.matrixWorld.copy(group.matrix);
  group.traverse((o) => { o.castShadow = o.receiveShadow = true; });
  return group;
}

// ------------------------------------------------------------------------------------------------ the plan
/** Camera positions for the capture: rings swept left–right–left, as a person walks round, plus hold-outs. */
function plan(p, aim) {
  const r = mulberry32(p.seed * 7919 + 1);
  const j = p.jitter;
  const shots = [];
  const place = (yaw, pitch, radius, name, holdout) => {
    const yw = deg(yaw + j.yawDeg * gaussian(r)), pt = deg(pitch + j.pitchDeg * gaussian(r));
    const d = (radius + j.radiusMm * gaussian(r)) / MM;
    const eye = aim.clone().add(new THREE.Vector3(d * Math.cos(pt) * Math.sin(yw), d * Math.sin(pt), d * Math.cos(pt) * Math.cos(yw)));
    eye.add(new THREE.Vector3(gaussian(r), gaussian(r), gaussian(r)).multiplyScalar(j.posMm / MM));
    const look = aim.clone().add(new THREE.Vector3(gaussian(r), gaussian(r), gaussian(r)).multiplyScalar(d * Math.tan(deg(j.aimDeg))));
    shots.push({ name, holdout, yaw, pitch, eye, look, roll: j.rollDeg * gaussian(r) });
  };
  p.rings.forEach((ring, k) => {
    const yaws = [];
    for (let i = 0; i < ring.n; i++) yaws.push(p.yawFrom + ((p.yawTo - p.yawFrom) * i) / (ring.n - 1));
    if (k % 2) yaws.reverse();
    for (const yaw of yaws) place(yaw, ring.pitch, p.radiusMm, null, false);
  });
  for (const h of p.holdouts) place(h.yaw, h.pitch, h.radiusMm ?? p.radiusMm, h.name, true);
  return shots;
}

// ------------------------------------------------------------------------------------------------ the page
const state = {};

function b64(typed) {
  const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function setup(p) {
  const canvas = document.getElementById("c");
  canvas.width = p.width; canvas.height = p.height;
  canvas.style.width = `${p.width}px`; canvas.style.height = `${p.height}px`;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(p.width, p.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = p.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x777777);
  scene.environment = roomEnvironment(renderer);
  scene.environmentIntensity = p.environment;

  const a = await loadHeadAsset();
  const f = a.frame, P = a.w.positions, s = f.span;
  const V = (v) => new THREE.Vector3(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
  const tip = V(f.tip);
  const headCentre = new THREE.Vector3(tip.x, tip.y + 0.22 * s, tip.z - 0.42 * s);

  // the head, as the studio's last material step but with pre-integrated scattering (one pass: the room and
  // the cards are in the same image, so the screen-space pass's separate diffuse and specular images do not apply)
  const g = a.g, geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(g.positions), 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(g.normals), 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(g.uvs, 2));
  geo.setAttribute("pcCurvature", new THREE.BufferAttribute(a.curvAttr, 1));
  geo.setAttribute("pcAO", new THREE.BufferAttribute(a.aoAttr, 1));
  geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
  const t = a.tex;
  const skin = skinPatch(new THREE.MeshPhysicalMaterial({
    map: t.color, normalMap: t.normal, normalScale: new THREE.Vector2(NORMAL_SCALE, NORMAL_SCALE),
    roughness: 1, roughnessMap: t.rough, specularIntensity: 1.06, specularIntensityMap: t.rough,
    metalness: 0, ior: 1.4, envMapIntensity: 1,
  }), { scatter: SCATTER, detail: DETAIL, occlusion: 1 });
  const head = new THREE.Mesh(geo, skin);
  head.castShadow = head.receiveShadow = true;
  scene.add(head);

  const lights = studioLights(scene, headCentre, 0.75 * s);
  lights.place(p.light.az, p.light.el);
  lights.fill.intensity = p.light.fill;
  scene.add(room(mulberry32(p.seed * 104729 + 3), headCentre));

  // the cards: a ChArUco scale card on the chest below the chin, tilted towards the cameras, and a separate check
  // strip on the shoulder. Each is placed by its centre (millimetres from the nose tip), the direction its face looks
  // and the direction its page's top points.
  const mm = (v) => new THREE.Vector3(v[0], v[1], v[2]).divideScalar(MM);
  const vec = (v) => new THREE.Vector3(v[0], v[1], v[2]);
  const place = (c) => card(c, tip.clone().add(mm(c.offsetMm)), vec(c.normal), vec(c.up));
  const scaleCard = await place(p.cards.charuco), checkBar = await place(p.cards.check);
  scene.add(scaleCard, checkBar);

  // the camera: vertical field of view from the focal length; the principal point is offset with setViewOffset
  const camera = new THREE.PerspectiveCamera(2 * Math.atan(p.height / 2 / p.focalPx) * 180 / Math.PI, p.width / p.height, 10 / MM, 20000 / MM);
  camera.setViewOffset(p.width, p.height, p.width / 2 - p.principal[0], p.height / 2 - p.principal[1], p.width, p.height);

  const aim = tip.clone().add(mm(p.aimOffsetMm));
  const shots = plan(p, aim);
  Object.assign(state, { renderer, scene, camera, shots, p });

  const pose = (o) => Array.from(o.matrixWorld.elements);
  const id = (v) => Array.from(V(v).toArray()).map((x) => x * MM);
  return {
    mmPerUnit: MM, width: p.width, height: p.height, focalPx: p.focalPx, principal: p.principal,
    frames: shots.map((sh, i) => ({ index: i, name: sh.name, holdout: sh.holdout, yaw: sh.yaw, pitch: sh.pitch })),
    cards: { charuco: { matrixWorld: pose(scaleCard) }, check: { matrixWorld: pose(checkBar) } },
    mesh: { positions: b64(Float32Array.from(P)), triangles: b64(Uint32Array.from(a.tris)), count: P.length / 3 },
    landmarks: { tip: id(f.tip), nasion: id(f.nasion), subnasale: id(f.subnasale), glabella: id(f.glabella), lip: id(f.lip),
      alarLeft: id(f.alarLeft), alarRight: id(f.alarRight) },
    headCentre: headCentre.toArray().map((x) => x * MM),
    renderer: { webgl2: renderer.capabilities.isWebGL2, maxTexture: renderer.capabilities.maxTextureSize },
  };
}

/** Renders shot `i` and returns it as a base64 PNG, with the camera's world matrix (scene units). */
function renderFrame(i) {
  const { renderer, scene, camera, shots } = state, sh = shots[i];
  camera.position.copy(sh.eye);
  camera.up.set(0, 1, 0);
  camera.lookAt(sh.look);
  camera.rotateZ(deg(sh.roll));
  camera.updateMatrixWorld(true);
  renderer.render(scene, camera);
  return { png: renderer.domElement.toDataURL("image/png").split(",")[1], matrixWorld: Array.from(camera.matrixWorld.elements) };
}

window.bench = { setup, renderFrame };
document.title = "bench ready";
