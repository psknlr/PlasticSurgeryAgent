import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estimatePose, prepareModel, quality } from '../../web/facefit/pose.js';

const model=prepareModel(JSON.parse(readFileSync(new URL('../../plasticraft/twin/data/canonical_face.json', import.meta.url))));
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function project(yaw,pitch,roll) {
  const [a,b,r]=[yaw,pitch,roll].map(v=>v*Math.PI/180);
  const right=[Math.cos(a),0,-Math.sin(a)];
  const down=[Math.sin(a)*Math.sin(b),-Math.cos(b),Math.cos(a)*Math.sin(b)];
  const eye=[Math.cos(b)*Math.sin(a),Math.sin(b),Math.cos(b)*Math.cos(a)];
  return model.xyz.map(p=>{
    const scale=1200/(54-dot(eye,p));
    const x=dot(right,p), y=dot(down,p);
    return {x:.5+scale*(Math.cos(r)*x-Math.sin(r)*y)/720,y:.5+scale*(Math.sin(r)*x+Math.cos(r)*y)/960};
  });
}

test('camera-centre pose, subject orientation, elevation and roll are recovered from noiseless perspective views',()=>{
  for(const [a,b,r] of [[0,0,0],[-78,-16,7],[78,24,-9],[-32,12,-11],[56,-7,20]]) {
    const result=estimatePose(model,project(a,b,r),720,960);
    assert.ok(result);
    assert.ok(Math.abs(result.yaw-a)<.1);
    assert.ok(Math.abs(result.pitch-b)<.1);
    assert.ok(Math.abs(result.roll-r)<.1);
  }
});

test('pose tolerates sparse gross landmark outliers without using inferred z for scale',()=>{
  const points=project(42,-16,4);
  for (const id of model.ids.slice(0,4)) { points[id].x+=.12; points[id].y-=.27; }
  const p=estimatePose(model,points,720,960);
  assert.ok(Math.abs(p.yaw-42)<1 && Math.abs(p.pitch+16)<1 && Math.abs(p.roll-4)<1);
});

test('malformed or degenerate frame cannot pass provisional pose',()=>{
  const broken=project(8,8,8);
  broken[4].y=Infinity;
  for (const pts of [null,[],broken,Array(468).fill({x:.4,y:.4})]) assert.equal(estimatePose(model,pts,720,960),null);
  assert.equal(estimatePose(model,project(8,8,8),0,480),null);
});

test('detector retries are anatomically reversible',()=>{
  assert.equal(model.mirror[33],263);
  for (const [i,j] of model.mirror.entries()) assert.equal(model.mirror[j],i);
});

function gray(f) {
  const rgba = new Uint8ClampedArray(240*288*4);
  for (let i=0;i<240*288;i++) rgba.fill(f(i%240, Math.floor(i/240)),4*i,4*i+3);
  return rgba;
}
test('central facial detail and exposure are required even with a sharp background',()=>{
  const sharp=(x,y)=>(x*5+y*7)%41+92;
  assert.deepEqual(quality(gray(sharp)).reasons,[]);
  const blurred=quality(gray((x,y)=>x<20||x>220||y<20||y>268?sharp(x,y):100));
  assert.ok(blurred.reasons.some(x=>x.includes("模糊")));
  for(const value of [0,255]) assert.ok(quality(gray(()=>value)).reasons.some(x=>x.includes("阴影")));
});
