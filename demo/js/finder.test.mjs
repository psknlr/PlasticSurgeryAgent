// The quick search for the nearest point says what a slow one says.
import {test} from "node:test";
import assert from "node:assert/strict";
import {finder} from "../../web/facefit/head.js";

test("the nearest point is found, and those in the boxes around, as by looking at every one",()=>{
  let seed=5;const rand=()=>{seed=seed*48271%2147483647;return seed/2147483647;};
  const p=Float64Array.from({length:3*900},()=>8*rand()-4), ids=Array.from({length:900},(_,i)=>i).filter(i=>i%5), cell=.7, f=finder(p,ids,cell), box=v=>Math.floor(v/cell);
  for(let k=0;k<400;k++) {
    const [x,y,z]=[12*rand()-6,12*rand()-6,12*rand()-6];
    let best=Infinity;for(const i of ids) best=Math.min(best,Math.hypot(p[3*i]-x,p[3*i+1]-y,p[3*i+2]-z));
    const i=f(x,y,z,20);
    assert.ok(i%5 && Math.abs(f.d-best)<1e-12 && Math.abs(Math.hypot(p[3*i]-x,p[3*i+1]-y,p[3*i+2]-z)-best)<1e-12);
    assert.deepEqual(f.near(x,y,z).sort((a,b)=>a-b),ids.filter(i=>[x,y,z].every((v,k)=>Math.abs(box(p[3*i+k])-box(v))<=1)));
  }
  assert.equal(finder(p,[],cell)(0,0,0),-1);
});
