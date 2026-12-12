// Tests for the reference-head maths (plasticraft/api/static/js/head_math.js). Run: node --test demo/js/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as M from "../../plasticraft/api/static/js/head_math.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const buf = readFileSync(`${root}plasticraft/api/static/models/lee-perry-smith/LeePerrySmith.glb`);
const g = M.parseGlb(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const w = M.weld(g.positions);
const tris = M.weldedTriangles(g.indices, w.map);
const adj = M.adjacency(tris, w.count);
const nrm = M.vertexNormals(w.positions, tris, w.count);
const frame = M.noseFrame(w.positions);
const P = (pos, v) => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
const srgb = (u) => Math.round(M.srgbEncode(u) * 255);

test("the scan welds to the review's counts", () => {
  assert.equal(g.positions.length / 3, 9279);
  assert.equal(w.count, 8844);
  assert.equal(tris.length / 3, 17684);
});

test("landmarks sit in anatomical order", () => {
  const tip = P(w.positions, frame.tip), nas = P(w.positions, frame.nasion), sub = P(w.positions, frame.subnasale);
  assert.ok(nas[1] > tip[1] && tip[1] > sub[1], "nasion above the tip above subnasale");
  assert.ok(tip[2] > nas[2] && tip[2] > sub[2], "the tip projects furthest");
  const l = P(w.positions, frame.alarLeft), r = P(w.positions, frame.alarRight);
  assert.ok(Math.abs(l[0] - r[0]) > 0.1 * frame.span && Math.abs(l[0] - r[0]) < 0.4 * frame.span, "alar bases a plausible width apart");
  assert.ok(Math.abs((l[0] + r[0]) / 2 - tip[0]) < 0.05 * frame.span, "alar bases either side of the midline");
});

test("skin lookup table: a flat surface is plain Lambert; curvature lets red wrap past the terminator", () => {
  const { data, width, height } = M.skinLut({ steps: 96 });
  for (let x = 0; x < width; x++) {
    const ndl = (2 * x) / (width - 1) - 1, want = srgb(Math.max(0, ndl));
    for (let ch = 0; ch < 3; ch++) assert.equal(data[4 * x + ch], want);
  }
  const terminator = 4 * ((height - 1) * width + Math.round((width - 1) / 2));
  assert.ok(data[terminator] > data[terminator + 1] && data[terminator + 1] >= data[terminator + 2], "red > green ≥ blue at N·L = 0");
  for (let i = 0; i < data.length; i += 4) assert.equal(data[i + 3], 255);
});

test("scattering kernel: weights per channel sum to 1, red reaches furthest", () => {
  const k = M.sssKernel();
  assert.equal(k.length, 25);
  assert.equal(k[0].offsetMm, 0);
  for (const ch of ["r", "g", "b"]) assert.ok(Math.abs(k.reduce((s, t) => s + t[ch], 0) - 1) < 1e-9);
  const reach = (ch) => k.reduce((s, t) => s + t[ch] * Math.abs(t.offsetMm), 0);
  assert.ok(reach("r") > reach("g") && reach("g") > reach("b"));
});

test("ambient occlusion: open surfaces are lit, the nostrils and eye corners are not", () => {
  const ao = M.bakeOcclusion(w.positions, tris, nrm, { adj, directions: 32, res: 256 });
  assert.ok(ao.every((x) => x >= 0 && x <= 1));
  assert.ok(ao[frame.tip] > 0.9, "the nasal tip is open");
  const sub = P(w.positions, frame.subnasale);
  let darkest = 1;
  for (let v = 0; v < w.count; v++) {
    const p = P(w.positions, v);
    if (Math.hypot(p[0] - sub[0], p[1] - sub[1], p[2] - sub[2]) < 0.04 * frame.span) darkest = Math.min(darkest, ao[v]);
  }
  assert.ok(darkest < 0.75, `the nostrils are occluded (darkest ${darkest.toFixed(2)})`);
});

test("nose edits: zero is the identity, every edit is exactly reversible from the originals", () => {
  const zero = M.noseEdit(w.positions, frame, { dorsum: 0, projection: 0, rotation: 0, alar: 0 }, M.MM_PER_UNIT);
  assert.deepEqual(Array.from(zero), Array.from(w.positions));
  const edited = M.noseEdit(w.positions, frame, { dorsum: -3, projection: 2, rotation: 8, alar: -10 }, M.MM_PER_UNIT);
  const moved = M.displacement(w.positions, edited);
  const n = moved.filter((d) => d > 1e-7).length;
  assert.ok(n > 50 && n < 0.25 * w.count, `a local edit (${n} vertices moved)`);
  const back = M.noseEdit(w.positions, frame, { dorsum: 0, projection: 0, rotation: 0, alar: 0 }, M.MM_PER_UNIT);
  assert.deepEqual(Array.from(back), Array.from(w.positions));
});

test("nose edits leave left-right asymmetry away from the nose untouched", () => {
  const pb = new Int32Array(w.count).fill(-1), pa = new Int32Array(w.count).fill(-1);
  const before = M.asymmetry(w.positions, frame.midX, 0.05, pb);
  const edited = M.noseEdit(w.positions, frame, { dorsum: -2, projection: 1.5, rotation: 5, alar: -8 }, M.MM_PER_UNIT);
  const after = M.asymmetry(edited, frame.midX, 0.05, pa);
  const moved = M.displacement(w.positions, edited);
  const still = (k) => k >= 0 && moved[k] <= 1e-7;
  let checked = 0;
  for (let v = 0; v < w.count; v++) {
    if (!still(v) || !still(pb[v]) || !still(pa[v]) || !Number.isFinite(before[v])) continue;
    assert.equal(after[v], before[v], `vertex ${v}`);
    checked++;
  }
  assert.ok(checked > 0.15 * w.count, `${checked} vertices checked (one side, with a mirror partner nearby)`);
});

test("Taubin smoothing keeps the surface in place but removes fine detail", () => {
  const sm = M.taubin(w.positions, adj, { iterations: 10 });
  const d = M.summary(M.displacement(w.positions, sm));
  assert.ok(d.median > 0 && d.median < 0.02 && d.p95 < 0.15, JSON.stringify(d));
});
