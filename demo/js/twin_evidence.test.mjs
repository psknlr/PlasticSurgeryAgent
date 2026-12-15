// Inspect the actual demo export rather than a mock of its provenance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTwinGlb, measurementBlock, verifyAsset, supported, landmarkRows } from "../../plasticraft/api/static/js/twin_evidence.js";

const data = new URL("../../plasticraft/api/static/models/twin-demo/", import.meta.url);
const glb = readFileSync(new URL("twin.glb", data));
const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
const report = JSON.parse(readFileSync(new URL("twin.json", data)));
const mesh = parseTwinGlb(bytes);
const block = (r, m = mesh, verified = true) => measurementBlock(r, m, report.grade.limits, verified);

test("the report binds the full GLB and a metric orientation to one capture", async () => {
  assert.equal(await verifyAsset(bytes, report.files["twin.glb"]), true);
  assert.equal(await verifyAsset(bytes, null), false);
  const changed = bytes.slice(0);
  new Uint8Array(changed)[99] ^= 1;
  await assert.rejects(() => verifyAsset(changed, report.files["twin.glb"]), /digest/);
  assert.throws(() => parseTwinGlb(bytes.slice(0, -1)), /header/);
  assert.equal(mesh.extras.units, "metres");
  assert.ok(mesh.positions[3 * 133] < 0 && mesh.positions[3 * 362] > 0, "subject's left eye has positive X");
  assert.equal(block(report), null);
  assert.ok(block(report, mesh, false));
  assert.ok(block(report, { ...mesh, extras: { ...mesh.extras, units: "millimetres" } }));
  assert.ok(block(report, { ...mesh, provenance: null }));
  assert.ok(block(report, { ...mesh, confidence: null }));
  assert.ok(block(report, { ...mesh, indices: mesh.indices.slice(3) }));
  assert.ok(block(report, { ...mesh, provenance: new Float32Array(mesh.provenance.length) }));
  const inverted = mesh.positions.map((x, i) => i % 3 === 0 ? -x : x);
  assert.ok(block(report, { ...mesh, positions: inverted }));
});

test("the grade label alone never unlocks distances or point picking", () => {
  for (const mutate of [
    (r) => { r.grade.grade = "B"; },
    (r) => { r.grade.grade = "C"; },
    (r) => { delete r.grade; },
    (r) => { r.qa.grade.grade = "B"; },
    (r) => { delete r.grade.facts.registered_fraction; },
    (r) => { r.sfm.registered--; },
    (r) => { r.qa.grade.facts.holdout_ssim = 0.1; },
    (r) => { r.grade.facts.check_error_mm = null; },
    (r) => { r.grade.facts.measured_fraction = 0.599999; },
    (r) => { r.grade.facts.holdout_ssim = NaN; },
    (r) => { r.grade.limits.A.holdout_depth_mm = 100; },
    (r) => { r.scale.check.measured_mm += 0.2; },
    (r) => { r.qa.measurement_policy = { grade: "A", min_confidence: 0 }; },
  ]) {
    const r = structuredClone(report);
    mutate(r);
    const problem = block(r);
    assert.ok(problem, String(mutate));
    assert.deepEqual(landmarkRows(r, mesh, problem), []);
  }
  assert.ok(measurementBlock(report, mesh, null, true), "protocol unavailable");
});

test("recheck all hold-out views and accept a profile without detected landmarks", () => {
  const missing = structuredClone(report);
  const side = Object.values(missing.qa.holdouts).find((h) => h.view === "side");
  delete side.landmark_median_mm;
  assert.equal(block(missing), null);
  // a profile's landmark error is reported, not graded: the detector guesses at a profile
  side.landmark_median_mm = 9.5;
  assert.equal(block(missing), null);
  for (const view of ["front", "oblique"]) {
    const r = structuredClone(report);
    Object.values(r.qa.holdouts).find((h) => h.view === view).landmark_median_mm = 3.00001;
    assert.ok(block(r), view);
  }
  for (const mutate of [
    (v) => { v.view = "side"; },
    (v) => { v.localised = false; },
    (v) => { v.rejection_reasons = ["camera outside the declared view"]; },
    (v) => { delete v.landmark_median_mm; },
    (v) => { v.ssim = 0.79; },
    (v) => { v.parallax = null; },
    (v) => { v.parallax.pixels = 499; },
    (v) => { v.parallax.error_median_mm = 0.50001; },
    (v) => { v.parallax.regions.nose.pixels = 199; },
    (v) => { v.parallax.regions.nose.error_p90_mm = 1.00001; },
  ]) {
    const r = structuredClone(report);
    mutate(Object.values(r.qa.holdouts).find((h) => h.view === "front"));
    assert.ok(block(r), String(mutate));
  }
});

test("a pick requires evidence at every vertex of the triangle, including boundary cases", () => {
  const g = { confidence: [1, 0.5, 0.75], provenance: [0, 0, 0] };
  assert.equal(supported(g, [0, 1, 2]), true);
  assert.equal(supported(g, [0, 1, 2], 0.6), false);
  assert.equal(supported(g, [0, 1, 3]), false);
  assert.equal(supported(g, []), false);
  for (const value of [0.49999, 1.01, null, NaN]) assert.equal(supported({ ...g, confidence: [1, 1, value] }, [0, 1, 2]), false);
  for (const value of [1, 2, NaN]) assert.equal(supported({ ...g, provenance: [0, 0, value] }, [0, 1, 2]), false);
});

test("legacy landmark values require two measured endpoints and a matching 3D chord", () => {
  const rows = landmarkRows(report, mesh, block(report));
  assert.equal(rows.length, 8);
  assert.equal(rows.filter((r) => r.value !== null).length, 4);
  assert.equal(rows.find((r) => r.a === 61).value, null);
  const first = rows.find((r) => r.a === 133);
  assert.ok(first.value > 0);
  for (const change of [
    (r) => { delete r.qa.clinical_distances_mm[first.key]; },
    (r) => { r.qa.clinical_distances_mm[first.key] += 0.02; },
    (r) => { r.qa.withheld_distances = { [first.key]: "withheld" }; },
  ]) {
    const r = structuredClone(report);
    change(r);
    assert.equal(landmarkRows(r, mesh, block(r)).find((x) => x.key === first.key).value, null);
  }
});

test("real models require a coherent solved three-ring coverage report", () => {
  const r = structuredClone(report);
  r.subject.synthetic = false;
  assert.match(block(r), /three-ring/);
  const ring = { count: 8, max_gap_deg: 24, views_deg: Array.from({ length: 8 }, (_, j) => [21 * j - 72, 0]) };
  r.qa.camera_coverage = { ok: true, reasons: [], retakes: [], distinct_views: 24,
    rings: { low: ring, level: ring, high: ring } };
  assert.equal(block(r), null);
  r.qa.camera_coverage.ok = false;
  assert.match(block(r), /three-ring/);
  r.qa.camera_coverage.ok = true;
  r.qa.camera_coverage.rings.high = { ...ring, count: 4 };
  assert.match(block(r), /three-ring/);
});

test("a local apex veto withholds both template-tip chords even if other points have support", () => {
  const r = structuredClone(report);
  const m = { ...mesh, confidence: new Float32Array(mesh.confidence.length).fill(1), provenance: new Uint8Array(mesh.provenance.length) };
  r.qa.withheld_distances = {};
  const apex = { ok: true, reasons: [], template_tip_supported: true, extreme_supported: true, supported_fraction: 0.6 };
  r.qa.apex_evidence = apex;
  const pairs = () => landmarkRows(r, m, false).filter((row) => row.b === 1);
  for (const { key, a, b } of pairs()) {
    r.qa.clinical_distances_mm[key] = 1000 * Math.hypot(...[0, 1, 2].map((i) => m.positions[3*a+i] - m.positions[3*b+i]));
  }
  assert.equal(pairs().filter((row) => row.value !== null).length, 2);
  apex.ok = false;
  assert.ok(pairs().every((row) => row.value === null));
  apex.ok = true;
  apex.supported_fraction = .49;
  assert.ok(pairs().every((row) => row.value === null));
});
