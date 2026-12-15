// Capture QC without a browser. Only core.js's initial token read touches storage.
import test from "node:test";
import assert from "node:assert/strict";

Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null }, configurable: true });
const { frameSize, focusReference, judge, measure } = await import("../../plasticraft/api/static/js/capture.js");

test("after resizing, even a large panorama can be too short on its narrow side", () => {
  const limits = { min_side_px: 960, max_side_px: 8192 };
  assert.deepEqual(frameSize(6048, 4536, limits), [4032, 3024]);
  assert.deepEqual(frameSize(960, 1280, limits), [960, 1280]);
  assert.throws(() => frameSize(10000, 2000, limits), /960/);
  assert.throws(() => frameSize(640, 480, limits), /960/);
});

test("the median of training sharpness excludes skipped frames and hold-outs", () => {
  const shot = (sharpness, role = "capture") => ({ role, qc: { sharpness } });
  const shots = [shot(0.37), shot(0.5), shot(0.7), shot(0.8), shot(0.95, "holdout"), shot(8, "skip")];
  const ref = focusReference(shots);
  assert.equal(ref, 0.6);
  assert.deepEqual(judge({ sharpness: 0.37, mean: 128, clipped: 0 }, ref), []);
  assert.match(judge({ sharpness: 0, mean: 128, clipped: 0 }, null)[0], /blurred/);
});

test("isolated clipped highlights are counted before downsampling", () => {
  const data = new Uint8ClampedArray(64 * 64 * 4).fill(128);
  for (let i = 0; i < 64 * 64; i += 32) data.fill(255, i * 4, i * 4 + 3);
  const c = { getContext: () => ({ getImageData: () => ({ data }) }) };
  const result = measure(c, 64, 64);
  assert.equal(result.clipped, 1 / 32);
  assert.ok(judge(result, null).some((s) => s.includes("clipped")));
});
