// Camera and shutter policies run without a DOM or a real face.
import test from "node:test";
import assert from "node:assert/strict";
import { label, angle, chooseNext, steady, settle } from "../../web/facefit/main.js";
import { targets } from "../../web/facefit/policy.js";

const good = {ok:true,yaw:-30,pitch:3,roll:0};
const series = (result=good) => [0,200,500].reduce((samples,t)=>settle(samples,result,t),[]);

test("automatic shots need fresh, consecutive valid observations over half a second",()=>{
  const first = settle([],good,0);
  assert.equal(steady(settle(first,good,500)),false);
  assert.equal(steady(settle(settle(first,good,120),good,499)),false);
  assert.equal(steady(series()),true);
  assert.equal(steady(settle(series(),good,2300)),false);
  for (const bad of [{ok:false},{yaw:null},{roll:NaN},{pitch:Infinity}]) {
    assert.deepEqual(settle(series(),{...good,...bad},820),[]);
  }
});

test("the entire stability interval limits all three angles, including slow drift",()=>{
  for (const key of ["yaw","pitch","roll"]) {
    const sequence=[0,1.5,3.1].reduce((history,v,i)=>settle(history,{...good,[key]:v},i*250),[]);
    assert.equal(steady(sequence),false);
  }
});

test("camera positions are labelled from the subject's own perspective",()=>{
  assert.equal(angle(-30),"右30°");
  assert.equal(angle(-16,true),"下16°");
  assert.equal(angle(null,true),"—");
  const plan=targets("full");
  assert.equal(label(plan[0]),"低位 1 号位");
  assert.equal(label(plan.find(t=>t.id==="check-side")),"核验 · 右侧面");
});

test("the middle ring reverses, all checks remain independent, and skipped slots are revisited",()=>{
  const state={targets:targets("full"),shots:{}}, visited=[];
  let current=-1;
  for (let i=0;i<39;i++) {
    current=chooseNext(state,current);
    const {id}=state.targets[current];
    visited.push(id); state.shots[id]={};
  }
  assert.equal(new Set(visited).size,39);
  assert.deepEqual(visited.slice(11,14),["low-12","level-12","level-11"]);
  assert.deepEqual(visited.slice(22,25),["level-02","level-01","high-01"]);
  assert.deepEqual(visited.slice(-3),["check-front","check-oblique","check-side"]);
  delete state.shots["low-02"];
  assert.equal(state.targets[chooseNext(state,current)].id,"low-02");
});

test("the quick route asks for a frontal view and both obliques before supplementary angles",()=>{
  const state={targets:targets("quick"),shots:{}};
  assert.equal(state.targets[chooseNext(state)].yaw,0);
  state.shots["quick-front"]={};
  assert.equal(state.targets[chooseNext(state)].yaw,-30);
  state.shots["quick-right"]={};
  assert.equal(state.targets[chooseNext(state)].yaw,30);
});
