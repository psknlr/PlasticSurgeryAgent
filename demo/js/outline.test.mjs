// The outline for filming oneself: when it lets the recording begin, and what it says meanwhile.
import {test} from "node:test";
import assert from "node:assert/strict";
import {aimFor,correction,createGuide} from "../../web/facefit/guide.js";

const W=1080,H=1920;
const seen=(yaw=0,{size=1,dx=0,dy=0,pitch=0,roll=0,ok=true}={})=>{
  const aim=aimFor(W,H),h=aim.tall*size,w=.76*h*H/W;
  return {ok,yaw,pitch,roll,face_box:[aim.x+dx-w/2,aim.y+dy-h/2,w,h]};
};
const run=(guide,from,ms,at,step=80)=>{let last;for(let t=from;t<=from+ms;t+=step) last=guide.look(at(t-from),W,H,t);return last;};

test("filming begins by itself once the face has been in the outline for a moment, not at the first glimpse",()=>{
  const guide=createGuide();
  assert.equal(run(guide,0,400,()=>seen()).begun,false);
  assert.ok(run(guide,480,80,()=>seen()).held>.5);
  assert.equal(guide.look(seen(0,{dx:.2}),W,H,640).held,0,"leaving it starts the wait again");
  assert.equal(run(guide,720,500,()=>seen()).begun,false);
  assert.equal(run(guide,1300,300,()=>seen()).begun,true);
});
test("it waits for a face of the right size, in the middle, looking at the camera and still, and says which is wrong",()=>{
  for(const [key,at] of [["closer",()=>seen(0,{size:.6})],["back",()=>seen(0,{size:1.6})],["centre",()=>seen(0,{dx:.2})],["centre",()=>seen(0,{dy:-.15})],
    ["front",()=>seen(25)],["front",()=>seen(0,{roll:20})],["front",()=>seen(0,{ok:false})],["face",()=>({ok:false,yaw:null,pitch:null,roll:null,face_box:null})]]) {
    const last=run(createGuide(),0,4000,at);
    assert.equal(last.begun,false,key);assert.equal(correction(last)[0],key);
  }
  assert.equal(correction(run(createGuide(),0,300,()=>seen()))[0],"hold");
  assert.equal(run(createGuide(),0,1000,t=>seen(-13+26*(t%400)/400)).begun,false,"a head that shakes is not still");
});
test("nobody is kept waiting: it can be begun by hand",()=>{
  const guide=createGuide();
  run(guide,0,2000,()=>seen(0,{size:.6}));guide.skip();
  assert.equal(guide.look(seen(0,{size:.6}),W,H,2100).begun,true);
});
test("a quick turn is said to be too quick, a calm one is not, nor is the detector's own trembling",()=>{
  const film=speed=>{const g=createGuide();run(g,0,900,()=>seen());let said=0;for(let t=0;t<1000;t+=70) {const l=g.look(seen(speed*t/1000+(t/70%2 ? .6 : -.6)),W,H,1000+t);if(correction(l)?.[0]==="slower") said++;}return said;};
  assert.equal(film(0),0);assert.equal(film(25),0);assert.ok(film(80)>5);
});
test("while the head turns the outline forgives what turning does to the picture",()=>{
  const g=createGuide();run(g,0,900,()=>seen());
  let t=1000;const say=o=>{let l;for(let k=0;k<8;k++) l=g.look(seen(60,o),W,H,t+=80);return correction(l)?.[0];};
  assert.equal(say({size:.8,dx:.1}),undefined);
  assert.equal(say({size:.5}),"closer");
  assert.equal(say({size:.65}),"closer","and does not change its mind at once");
  assert.equal(say({size:.95}),undefined);
  assert.equal(say({dx:.33}),"centre");
});
test("a face that turned out of sight is not told to mind the light",()=>{
  const g=createGuide(), none={ok:false,yaw:null,pitch:null,roll:null,face_box:null};run(g,0,900,()=>seen());
  assert.equal(g.look(none,W,H,1000).side,false);
  run(g,1100,300,()=>seen(66));assert.equal(g.look(none,W,H,1500).side,true);
});
test("the outline leaves room for the hair and for a head seen from the side, on a phone and on a computer",()=>{
  for(const [w,h] of [[1080,1920],[1920,1080],[640,480]]) {
    const {x,y,tall}=aimFor(w,h), px=tall*h;
    assert.ok(px/Math.max(w,h)>.22);
    assert.ok(y*h-.78*px>0 && x*w-.72*px>0,`${w} x ${h}`);
  }
});
