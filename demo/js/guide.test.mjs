// Pure timing and geometry rules from the standalone capture station.
import assert from "node:assert/strict";
import test from "node:test";
import { advice, autoShot, nextTarget, stable, stableSamples, TRIES } from "../../plasticraft/api/static/guided/guide.js";

const result = {ok: true, yaw: -8, pitch: 2, roll: 0};

test("automatic shutter needs consecutive, fresh, settled observations over at least 500 ms", () => {
  let history = stableSamples([], result, 0);
  history = stableSamples(history, result, 250);
  assert.equal(stable(history), false);
  assert.equal(stable(stableSamples(history, result, 499)), false);
  history = stableSamples(history, result, 500);
  assert.equal(stable(history), true);
  for (const invalid of [{ok: false}, {roll: null}, {yaw: NaN}, {pitch: Infinity}]) {
    assert.deepEqual(stableSamples(history, {...result, ...invalid}, 750), []);
  }
  assert.equal(stableSamples(history, result, 2600).length, 1);
  assert.equal(stableSamples(history, result, 500).length, 1);
});

test("the station's shutter fires by itself only when on, settled, rested, at an empty slot, before two misses", () => {
  const history = [0, 250, 500].reduce((h, ms) => stableSamples(h, result, ms), []);
  const ready = {on: true, history, now: 3000, cooldown: 2000, saved: false, misses: 0};
  assert.equal(autoShot(ready), true);
  assert.equal(TRIES, 2);
  assert.equal(autoShot({...ready, misses: 1}), true);
  for (const change of [{on: false}, {history: history.slice(1)}, {now: 1999}, {saved: true}, {misses: TRIES}]) {
    assert.equal(autoShot({...ready, ...change}), false, JSON.stringify(change));
  }
});

test("a sweep through a valid angular window cannot trigger an automatic shot", () => {
  for (const angle of ["roll", "yaw", "pitch"]) {
    const history = [0, 1, 2].reduce((h, i) => stableSamples(h, {...result, [angle]: 2 * i}, 300 * i), []);
    assert.equal(stable(history), false);
  }
});

test("advance within the ring, wrap to a missed slot, never replace a completed slot by default", () => {
  const s = {targets: ["a", "b", "c", "d"].map(id => ({id})), shots: {a: {}, c: {}}};
  assert.equal(nextTarget(s), 1);
  assert.equal(nextTarget(s, 2), 3);
  s.shots.d = {};
  assert.equal(nextTarget(s, 3), 1);
  s.shots.b = {};
  assert.equal(nextTarget(s, 1), 1);
});

test("advice uses camera movement and subject-relative sides", () => {
  const t = {yaw: 20, pitch: -16, tol_yaw: 8, tol_pitch: 10};
  assert.match(advice(t, result), /左侧.*降低/);
  assert.match(advice(t, {yaw: 70, pitch: -30}), /右侧.*抬高/);
  assert.equal(advice(t, {yaw: 12, pitch: -6}), "");
  assert.equal(advice(t, {yaw: null, pitch: -14}), "");
});

test("serpentine movement preserves stable slot IDs and visits each independent check once", () => {
  const slots = ["low", "level", "high", "holdout"].flatMap(ring =>
    Array.from({length: ring === "holdout" ? 3 : 12}, (_, i) => ({ring, id: ring + (i + 1)})));
  const state = { targets: slots, shots: {} };
  const path = [];
  let selected = -1;
  for (let i = 0; i < slots.length; i++) {
    selected = nextTarget(state, selected);
    path.push(slots[selected].id);
    state.shots[slots[selected].id] = {};
  }
  assert.equal(new Set(path).size, 39);
  assert.deepEqual(path.slice(10,14), ["low11","low12","level12","level11"]);
  assert.deepEqual(path.slice(22,26), ["level2","level1","high1","high2"]);
  assert.deepEqual(path.slice(-3), ["holdout1","holdout2","holdout3"]);
  assert.equal(slots[12].id, "level1");
  delete state.shots.level6;
  delete state.shots.level9;
  assert.equal(slots[nextTarget(state)].id, "level9");
  assert.equal(slots[nextTarget(state, 20)].id, "level6");
});
