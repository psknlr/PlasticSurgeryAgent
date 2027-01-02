// DOM-free checks for the twin viewer. See demo/js/twin_evidence.test.mjs.
// ------------------------------------------------------------------------------------------------ glTF binary
/** The twin's GLB (plasticraft/twin/export.py): one primitive, its custom per-vertex attributes and embedded images. */
export function parseTwinGlb(buf) {
  const dv = new DataView(buf);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a glTF binary");
  if (dv.getUint32(4, true) !== 2 || dv.getUint32(8, true) !== dv.byteLength) throw new Error("Invalid GLB header");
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
  const read = (i, width = 1) => {
    if (i === undefined) return null;
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView], C = TYPES[a.componentType], n = COMPS[a.type];
    if (!C || n !== width || (bv.byteStride && bv.byteStride !== n * C.BYTES_PER_ELEMENT) ||
        (a.byteOffset || 0) + a.count * n * C.BYTES_PER_ELEMENT > bv.byteLength) throw new Error("unsupported glTF accessor layout");
    return new C(bin, (bv.byteOffset || 0) + (a.byteOffset || 0), a.count * n).slice();
  };
  const prim = json.meshes[0].primitives[0], at = prim.attributes;
  const mat = (json.materials || [])[prim.material ?? 0] || {}, pbr = mat.pbrMetallicRoughness || {};
  const image = (ref) => {
    if (!ref) return null;
    const im = json.images[json.textures[ref.index].source], bv = json.bufferViews[im.bufferView];
    return new Blob([new Uint8Array(bin, bv.byteOffset || 0, bv.byteLength)], { type: im.mimeType });
  };
  const mesh = {
    positions: read(at.POSITION, 3), normals: read(at.NORMAL, 3), uvs: read(at.TEXCOORD_0, 2), indices: read(prim.indices),
    observed: read(at._OBSERVED),
    confidence: read(at._CONFIDENCE), provenance: read(at._PROVENANCE), region: read(at._REGION),
    albedo: image(pbr.baseColorTexture), orm: image(pbr.metallicRoughnessTexture),
    relief: image(mat.normalTexture),
    dressed: json.meshes[0].extras?.dressed ? image({ index: json.meshes[0].extras.dressed }) : null,      // the face under its own hair
    ior: mat.extensions?.KHR_materials_ior?.ior ?? 1.5, extras: json.extras || {},
  };
  const n = mesh.positions.length / 3;
  if (n < 468 || mesh.uvs?.length !== n * 2 || (mesh.normals && mesh.normals.length !== n * 3) ||
      !mesh.indices?.length || mesh.indices.length % 3 || mesh.indices.some((v) => !Number.isInteger(v) || v < 0 || v >= n) ||
      !mesh.positions.every(Number.isFinite) || (mesh.normals && !mesh.normals.every(Number.isFinite)) ||
      !mesh.uvs.every(Number.isFinite)) throw new Error("Invalid face geometry");
  for (const [attr, max] of [["observed", 1], ["confidence", 1], ["provenance", 2], ["region", 6]]) {
    const values = mesh[attr];
    if (values && (values.length !== n || values.some((v) => !within(v, 0, max) ||
        (attr !== "confidence" && !Number.isInteger(v))))) throw new Error("Invalid face attribute: " + attr);
  }
  // The capture page's hair: a second mesh in the same units.
  const second = json.meshes[1];
  if (second?.name === "hair") {
    const p = second.primitives[0], a = p.attributes, m = json.materials[p.material];
    const hair = { positions: read(a.POSITION, 3), normals: read(a.NORMAL, 3), uvs: read(a.TEXCOORD_0, 2), indices: read(p.indices),
      observed: read(a._OBSERVED), albedo: image(m.pbrMetallicRoughness.baseColorTexture), curl: Math.min(1, Math.max(0, Number(second.extras?.curl) || 0)),
      shine: Math.min(1, Math.max(0, Number(second.extras?.shine) || 0)) };
    const count = hair.positions.length / 3;
    if (!count || hair.uvs?.length !== 2 * count || hair.normals?.length !== 3 * count || hair.observed?.length !== count ||
        !hair.indices?.length || hair.indices.length % 3 || hair.indices.some((v) => v >= count) || !hair.albedo ||
        ![hair.positions, hair.normals, hair.uvs].every((v) => v.every(Number.isFinite)) || !hair.observed.every((v) => v === 0 || v === 1))
      throw new Error("Invalid hair geometry");
    mesh.hair = hair;
  }
  // Its head: ears and neck as far as the video shows them (`observed`), a generic rest; its skin either a picture of its own (`map`), or colours at the
  // corners times a small repeating picture of the skin's grain. Those two come along in any case; past `corners` are doubles at the picture's seams.
  const third = json.meshes.find((m) => m.name === "head");
  if (third) {
    const p = third.primitives[0], a = p.attributes, m = json.materials[p.material], tile = third.extras?.tile, own = m.pbrMetallicRoughness.baseColorTexture;
    const head = { positions: read(a.POSITION, 3), normals: read(a.NORMAL, 3), uvs: read(a.TEXCOORD_0, 2), colors: read(a._TONE ?? a.COLOR_0, 3),
      indices: read(p.indices), albedo: image(tile === undefined ? own : { index: tile }), map: tile === undefined ? null : image(own), corners: third.extras?.corners, grain: third.extras?.grain,
      observed: read(a._OBSERVED), hid: read(a._HID), measured: third.extras?.measured || null };
    const count = head.positions.length / 3;
    if (!count || head.uvs?.length !== 2 * count || head.normals?.length !== 3 * count || head.colors?.length !== 3 * count ||
        !head.indices?.length || head.indices.length % 3 || head.indices.some((v) => v >= count) || !head.albedo || !(head.grain > 0) ||
        tile !== undefined && !(head.map && head.corners > 0 && head.corners <= count) ||
        ![head.positions, head.normals, head.uvs, head.colors].every((v) => v.every(Number.isFinite)) ||
        ![head.observed, head.hid].every((o) => !o || o.length === count && o.every((v) => v >= 0 && v <= 1)))
      throw new Error("Invalid head geometry");
    mesh.head = head;
  }
  // Its hair again, as single strands: lines whose colours carry how solid they are.
  const lines = json.meshes.find((m) => m.name === "strands");
  if (lines) {
    const p = lines.primitives[0], a = p.attributes;
    const strands = { positions: read(a.POSITION, 3), colors: Float32Array.from(read(a.COLOR_0, 4), (v) => v / 65535), indices: read(p.indices), observed: read(a._OBSERVED) };
    const count = strands.positions.length / 3;
    if (p.mode !== 1 || !count || json.accessors[a.COLOR_0].componentType !== 5123 || strands.colors.length !== 4 * count || strands.observed?.length !== count ||
        !strands.indices?.length || strands.indices.length % 2 || strands.indices.some((v) => v >= count) || !strands.positions.every(Number.isFinite))
      throw new Error("Invalid strand geometry");
    mesh.strands = strands;
  }
  return mesh;
}

// A record and a report are fetched separately. The digest binds the displayed geometry (including
// photometric confidence) to that report. A missing WebCrypto provider permits viewing only.
export async function verifyAsset(bytes, expected) {
  if (!expected || !globalThis.crypto?.subtle) return false;
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join("") !== expected) {
    throw new Error("The asset digest differs from the reconstruction report. Reload the capture.");
  }
  return true;
}

const LOWER_LIMITS = ["holdout_ssim", "measured_fraction", "registered_fraction"];
const UPPER_LIMITS = ["check_error_mm", "holdout_depth_mm", "holdout_landmark_mm", "holdout_region_p90_mm"];
const within = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;

// Older grade-A reports used median evidence. Check every view against the current protocol before
// unlocking either point picking or the table, including older reports that still contain all distances.
export function measurementBlock(report, mesh, grades, verified) {
  const { grade, qa, units, topology, scale } = report;
  if (grade?.grade !== "A" || qa?.grade?.grade !== "A") return "Only grade A can enable research measurements.";
  const coverage = qa.camera_coverage;
  if (coverage !== undefined || report.subject?.synthetic !== true) {
    const rings = ["low", "level", "high"].map((k) => coverage?.rings?.[k]);
    if (coverage?.ok !== true || coverage?.reasons?.length !== 0 || coverage?.retakes?.length !== 0 ||
        !Number.isInteger(coverage?.distinct_views) || coverage.distinct_views < 20 ||
        coverage.distinct_views > report.sfm?.registered ||
        rings.some((ring) => !Number.isInteger(ring?.count) || ring.count < 5 || ring.views_deg?.length !== ring.count ||
          !within(ring.max_gap_deg, 0, 36)) ||
        rings.reduce((total, ring) => total + ring.count, 0) !== coverage.distinct_views)
      return "Solved training cameras do not establish three-ring coverage.";
  }
  if (!verified) return "Mesh integrity could not be verified. Use HTTPS or localhost and check the manifest.";
  const n = mesh.positions.length / 3;
  if (units?.glb !== "metres" || units?.reports !== "millimetres" || mesh.extras?.units !== units.glb ||
      mesh.extras.vertices !== n || topology?.vertices !== n || mesh.extras.level !== topology.level ||
      topology.triangles !== mesh.indices.length / 3) return "The mesh units or topology are unverified.";
  if (mesh.confidence?.length !== n || mesh.provenance?.length !== n) return "Local evidence is unavailable.";
  if (!(mesh.positions[3 * 133] < mesh.positions[3 * 362] && mesh.positions[3 * 10 + 1] > mesh.positions[3 * 152 + 1])) {
    return "The facial coordinate frame is inconsistent with the landmarks.";
  }
  const limits = grades?.A;
  for (const key of [...UPPER_LIMITS, ...LOWER_LIMITS]) {
    const bound = limits?.[key], value = grade.facts?.[key];
    if (!Number.isFinite(bound) || !within(value, 0, Infinity) || grade.limits?.A?.[key] !== bound || qa.grade.facts?.[key] !== value ||
        (LOWER_LIMITS.includes(key) ? value < bound || value > 1 : value > bound)) return "Grade A evidence is incomplete or inconsistent.";
  }
  const measured = mesh.provenance.reduce((count, value) => count + (value === 0 ? 1 : 0), 0) / n;
  const registered = report.sfm?.registered, frames = report.capture?.frames;
  if (!(measured >= limits.measured_fraction && Math.abs(measured - grade.facts.measured_fraction) <= 0.000051 &&
      Number.isInteger(frames) && frames > 0 && Number.isInteger(registered) && registered <= frames &&
      registered / frames >= limits.registered_fraction && Math.abs(registered / frames - grade.facts.registered_fraction) <= 0.000051)) {
    return "Surface or camera coverage differs from the grade evidence.";
  }
  const check = scale?.check;
  if (!(within(check?.expected_mm, 0, Infinity) && check.expected_mm > 0 && within(check.measured_mm, 0, Infinity) &&
      check.measured_mm > 0 && Math.abs(check.measured_mm - check.expected_mm) <= limits.check_error_mm + 1e-8 &&
      within(check.error_mm, -limits.check_error_mm, limits.check_error_mm) &&
      Math.abs(check.measured_mm - check.expected_mm - check.error_mm) <= 0.00011)) return "The independent scale check did not pass.";
  const views = Object.values(qa.holdouts || {});
  if (views.length !== 3 || !["front", "oblique", "side"].every((view) => views.some((v) => v?.view === view))) {
    return "Three distinct hold-out views are required.";
  }
  const covered = new Set();
  for (const v of views) {
    if (v.localised !== true || v.rejection_reasons?.length || !within(v.ssim, limits.holdout_ssim, 1) ||
        !within(v.parallax?.pixels, 500, Infinity) || !within(v.parallax?.error_median_mm, 0, limits.holdout_depth_mm) ||
        // landmarks are graded on the front and oblique hold-outs only (plasticraft/twin/qa.py: LANDMARK_VIEWS)
        (v.view !== "side" && !within(v.landmark_median_mm, 0, limits.holdout_landmark_mm))) {
      return "A hold-out view lacks grade A evidence.";
    }
    for (const r of ["nose", "eyes", "lips", "chin"]) {
      const region = v.parallax.regions?.[r];
      if (!region) continue;
      if (!within(region.pixels, 200, Infinity) || !within(region.error_p90_mm, 0, limits.holdout_region_p90_mm)) return "Regional depth evidence is insufficient.";
      covered.add(r);
    }
  }
  if (covered.size !== 4) return "Regional depth checks are missing.";
  const policy = qa.measurement_policy;
  if (policy && (!within(policy.min_confidence, 0.5, 1) || policy.grade !== "A" || policy.allowed === false)) return "The reconstruction policy blocks measurement.";
  return null;
}

// Picking returns an interpolated point. Checking only the nearest vertex would admit points spanning
// a measured / inferred boundary. A canonical landmark is an exact vertex, so only that vertex is tested.
export function supported(mesh, ids, threshold = 0.5) {
  return within(threshold, 0.5, 1) && ids.length > 0 && ids.every((i) => Number.isInteger(i) && i >= 0 &&
    mesh.provenance?.[i] === 0 && within(mesh.confidence?.[i], threshold, 1));
}

// Canonical mesh proxies, in the same order and using the stable report keys of twin/qa.py.
export const LANDMARKS = [
  ["intercanthal_width (en–en)", "Inner eye corners", 133, 362],
  ["biocular_width (ex–ex)", "Outer eye corners", 33, 263],
  ["nasal_width (al–al)", "Alar width", 129, 358],
  ["mouth_width (ch–ch)", "Mouth width", 61, 291],
  ["nasal_bridge_length (n–prn)", "Nasal root to tip", 168, 1],
  ["nasal_tip_projection (sn–prn)", "Nasal base to tip", 2, 1],
  ["lower_face_height (sn–gn)", "Nasal base to chin", 2, 152],
  ["upper_lip_height (sn–sto)", "Nasal base to lip", 2, 13],
];

export function landmarkRows(report, mesh, blocked) {
  if (blocked || report.grade?.grade !== "A") return [];
  const values = report.qa?.clinical_distances_mm || {};
  return LANDMARKS.map(([key, name, a, b]) => {
    const v = values[key], p = mesh.positions;
    const chord = 1000 * Math.hypot(...[0, 1, 2].map((c) => p[3 * a + c] - p[3 * b + c]));
    // Distances are stored rounded to 0.001 mm, positions as float32 metres.
    const apex = report.qa?.apex_evidence;
    const local = b !== 1 || (apex === undefined && report.subject?.synthetic === true) ||
      (apex?.ok === true && apex?.template_tip_supported === true && apex?.extreme_supported === true &&
       within(apex?.supported_fraction, 0.5, 1) && apex?.reasons?.length === 0);
    const ok = local && !report.qa?.withheld_distances?.[key] && supported(mesh, [a, b], report.qa?.measurement_policy?.min_confidence) &&
      Number.isFinite(v) && v > 0 && Math.abs(chord - v) < 0.001;
    return { key, name, a, b, value: ok ? v : null };
  });
}
