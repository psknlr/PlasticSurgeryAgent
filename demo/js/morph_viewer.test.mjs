import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as T from "../../plasticraft/api/static/vendor/three/three.min.js";

// build_browser.py places the viewer below static/facefit. Resolve those imports
// against the source assets for tests, without downloading the browser runtime.
const assets = new URL("../../plasticraft/api/static/", import.meta.url);
const viewer = readFileSync(new URL("../../web/facefit/viewer.js", import.meta.url), "utf8")
  .replaceAll('from "../', 'from "' + assets.href).replaceAll('from "./', 'from "' + new URL("../../web/facefit/", import.meta.url).href);
const { createMorph, shapeObj } = await import("data:text/javascript;base64," + Buffer.from(viewer).toString("base64"));

function fixture() {
  const geometry = new T.BufferGeometry();
  geometry.setIndex([0, 1, 2]);
  geometry.setAttribute("position", new T.Float32BufferAttribute([0,0,0, .25,0,0, 0,.25,0], 3));
  // Deliberately unlike the face normal. Compare/reset must restore the originals.
  geometry.setAttribute("normal", new T.Float32BufferAttribute([.6,0,.8, .6,0,.8, .6,0,.8], 3));
  return geometry;
}

const field = (x, y, z = 0) => ({label:"test", delta:Float32Array.of(0,0,0, x,0,z, 0,y,0)});

test("combining, comparing and resetting model directions is drift free", () => {
  const geometry = fixture();
  const {position, normal} = geometry.attributes;
  const positions = position.array.slice(), normals = normal.array.slice();
  const apply = createMorph(geometry, [field(.25,0,.125), field(0,.25)]);
  assert.equal(apply([.5,.25]), 1);
  const edited = Float32Array.of(0,0,0, .375,0,.0625, 0,.3125,0);
  assert.deepEqual(position.array, edited);
  assert.ok(normal.array[0] < 0 && normal.array[2] > .9);
  for (let i=0; i<3; i++) {
    apply([1,.8]);
    apply([.5,.25]);
    assert.deepEqual(position.array, edited);
    apply([0,0]);
    assert.deepEqual(position.array, positions);
    assert.deepEqual(normal.array, normals);
  }
});

test("a fold or area loss limits all combined directions in the same ratio", () => {
  const geometry = fixture();
  const apply = createMorph(geometry, [field(-.5,0), field(0,0,.125)]);
  const scale = apply([1,.5]);
  assert.ok(scale > .398 && scale <= .4);
  const p = geometry.attributes.position.array;
  assert.ok(p[3] >= .05);
  assert.equal(p[5], .0625 * scale);
  const almostFlat = createMorph(fixture(), [field(-.24,0)]);
  assert.ok(almostFlat([1]) < 1);
});

test("a reoriented endpoint cannot conceal an intermediate double collapse", () => {
  const geometry = fixture();
  const apply = createMorph(geometry, [field(-.5,-.5)]);
  const scale = apply([1]);
  assert.ok(scale > .27 && scale < .28);
  const p = geometry.attributes.position.array;
  assert.ok(p[3] > 0 && p[7] > 0 && p[3] * p[7] >= .2 * .25 ** 2);
});

test("a missing or invalid experiment leaves the viewer in its original state", () => {
  const geometry = fixture();
  for (const fields of [undefined, [], [field(NaN,0)], [{label:"bad",delta:Float32Array.of(0)}]]) {
    assert.equal(createMorph(geometry, fields), null);
  }
  const apply = createMorph(geometry, [field(.1,0)]);
  for (const values of [[-1],[1.1],[Infinity],[],[.5,.5]]) assert.throws(() => apply(values));
  assert.deepEqual(geometry.attributes.position.array, fixture().attributes.position.array);
});

test("edited OBJ explicitly encodes the effective control and unitless geometry",async()=>{
  const geom={attributes:{position:{array:new Float32Array([0,0,0,1,0,0,0,1,0])}},index:{array:new Uint32Array([0,1,2])}};
  const text=await shapeObj(geom,[{id:"Hump"}],[.75],.5).text();
  assert.match(text,/not a postoperative prediction/);
  assert.match(text,/Hump f=0.375000/);
  assert.match(text,/f 1 2 3\n$/);
  assert.equal(text.match(/^v /gm).length,3);
  assert.throws(()=>shapeObj(geom,[{id:"Hump"}],[0],1));
});
