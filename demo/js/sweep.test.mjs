// Video to model without a browser: which frames are kept, when a sweep is enough, and the panel that runs it.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {adaptivePlan,fillGaps,supported,createSweep,coverage,schedule,between,FAST,DENSE,FINEST} from "../../web/facefit/sweep.js";
import {separation} from "../../web/facefit/policy.js";
import {faceWindow} from "../../web/facefit/crop.js";
import {createSweepPanel,advice} from "../../web/facefit/sweep_panel.js";
import {take,readVideo} from "../../web/facefit/video.js";

const view=(yaw,pitch=0,sharpness=10,time=0,extra={})=>({ok:true,yaw,pitch,roll:0,sharpness,time,...extra});
const turn=(fps=10)=>{                               // front, one side, the other, front, chin up, chin down
  const knots=[[0,0,0],[2500,-68,0],[7000,68,0],[9500,0,0],[10800,0,-18],[12600,0,18]];
  const out=[];
  for(let t=0;t<=12600;t+=1000/fps) {
    const i=Math.max(1,knots.findIndex(k=>k[0]>=t)),[a,b]=[knots[i-1],knots[i]],s=(t-a[0])/(b[0]-a[0]);
    out.push(view(a[1]+s*(b[1]-a[1]),a[2]+s*(b[2]-a[2]),10,t));
  }
  return out;
};

test("a head turn gives one frame per direction, spread over all of it",()=>{
  const sweep=createSweep();
  for(const v of turn()) sweep.offer(v);
  const kept=sweep.frames(), state=sweep.state();
  assert.ok(kept.length>=18 && kept.length<=FAST.most,String(kept.length));
  for(const [i,a] of kept.entries()) for(const b of kept.slice(i+1)) assert.ok(separation(a,b)>=FAST.apart-1e-6);
  assert.ok(state.ready && state.complete && state.next===null);
  assert.ok(state.left>58 && state.right>58);
});

test("a sharper look at a kept direction replaces it, a blurred, unusable or merely equal one does not",()=>{
  const sweep=createSweep();
  assert.ok(sweep.offer(view(0,0,10,0)));
  assert.equal(sweep.offer(view(1,0,10.5,1000)),null);
  assert.equal(sweep.offer(view(1,0,4,2000)),null);
  assert.ok(sweep.offer(view(1,0,20,3000)));
  assert.equal(sweep.frames().length,1);
  assert.equal(sweep.frames()[0].sharpness,20);
  for(const bad of [view(30,0,99,0,{ok:false}),view(NaN),view(30,0,NaN),view(88),view(30,45),view(30,0,99,0,{roll:40}),null])
    assert.equal(sweep.offer(bad),null);
  assert.equal(sweep.frames().length,1);
});

test("the same sharpness counts for less while the head is moving fast",()=>{
  const sweep=createSweep();
  sweep.offer(view(-20,0,10,0));sweep.offer(view(0,0,10,200));      // 100 degrees a second
  const blurred=sweep.frames().find(v=>v.yaw===0);
  assert.ok(blurred.speed>90);
  assert.ok(sweep.offer(view(0,0,10,5000)),"held still, as sharp as before: preferred");
});

test("memory is bounded however long and wild the video is",()=>{
  const sweep=createSweep();
  for(let i=0;i<4000;i++) sweep.offer(view(80*Math.sin(i*.37),34*Math.sin(i*.11),10+i%7,i*700));
  assert.ok(sweep.frames().length<=FAST.most);
  assert.ok(sweep.state().complete);
});

test("filming ends by itself when the head turns well but never quite far enough, and not before",()=>{
  for(const plan of [FAST,DENSE]) {
    const film=(side,ms)=>{                           // turning from side to side, never tilting
      const sweep=createSweep(plan);
      for(let t=0;t<ms;t+=150) {sweep.offer(view(side*Math.sin(t/1500),0,10,t));if(sweep.state().complete) return t;}
      return null;
    };
    const done=film(55,60000);
    assert.ok(done>10000 && done<45000,String(done));
    assert.equal(film(35,60000),null,"35 degrees is left to the person to accept");
  }
});

test("a dense sweep collects 81 views, and is done when it has them or when no more come",()=>{
  // A slow turn, looked at fifteen times a second: right, left, then up and down.
  const path=[],at=(yaw,pitch)=>path.push(view(yaw,pitch,10+path.length%5,66*path.length));
  const go=(a,b,put)=>{const n=Math.round(Math.abs(b-a)/1.6);for(let i=0;i<n;i++) put(a+(b-a)*i/n);};
  go(0,-66,y=>at(y,0));go(-66,66,y=>at(y,3));go(66,0,y=>at(y,-3));go(0,-22,p=>at(0,p));go(-22,22,p=>at(2,p));
  const sweep=createSweep(DENSE);
  let early=null;
  for(const v of path) {sweep.offer(v);const s=sweep.state();if(s.complete) early??=s.count;}
  assert.equal(DENSE.most,81);
  assert.equal(sweep.frames().length,81);
  assert.equal(sweep.state().complete,true);
  assert.ok(early===null || early===81,"not before all are in: "+early);
  const sparse=createSweep(DENSE), few=path.filter((_,i)=>i%5===0);
  for(const v of few) sparse.offer(v);
  assert.ok(sparse.frames().length<81 && sparse.state().next===null && !sparse.state().complete);
  sparse.offer({...few.at(-1),sharpness:1,time:few.at(-1).time+3000});
  assert.equal(sparse.state().complete,true,"nothing new for a while: build with what there is");
});

test("coverage needs a front, both sides and no gap the matching cannot bridge, and names the next direction",()=>{
  const at=(...yaws)=>coverage(yaws.map(y=>view(y)));
  assert.equal(at().next,"front");
  assert.equal(at(-60,-45,-30,30,45,60).ready,false);
  const oneSide=at(0,-15,-30,-45,-60);
  assert.equal(oneSide.ready,false);
  assert.equal(oneSide.next,"left");
  assert.equal(at(0,-15,-30,15,30).ready,true);
  assert.equal(at(0,-15,-30,60,70).ready,false,"a jump from 0 to 60 is not a side");
  assert.equal(at(0,-20,-40,-60,20,40,60).next,"low");
});

test("a file is looked at evenly, then again where the head moved between two looks",()=>{
  const even=schedule(12);
  assert.ok(even.length>=60 && even[0]>0 && even.at(-1)<12);
  assert.ok(schedule(280).length<=64 && schedule(1).length>=8);
  assert.ok(schedule(13,DENSE).length>=195 && schedule(280,DENSE).length<=DENSE.looks);
  const extra=between([view(0,0,1,0),view(2,0,1,200),view(25,0,1,400),view(26,0,1,600)]);
  assert.ok(extra.length>=2 && extra.every(t=>t>200 && t<400));
  assert.deepEqual(between([view(0,0,1,0),view(1,0,1,200)]),[]);
});

test("the face window stays inside the photograph and keeps large faces to a bounded size",()=>{
  const face=(l,t,r,b)=>Array.from({length:478},(_,i)=>({x:i%2?l:r,y:i%3?t:b}));
  const w=faceWindow(face(.3,.2,.7,.8),3000,4000);
  assert.ok(w.x0<900 && w.x1>2100 && w.y0<800 && w.y1>3200);
  assert.ok((w.y1-w.y0)*w.scale<=960.01);
  const edge=faceWindow(face(-.1,-.1,1.1,1.1),640,480);
  assert.deepEqual([edge.x0,edge.y0,edge.x1,edge.y1],[0,0,640,480]);
  assert.equal(faceWindow(face(.5,.5,.51,.51),640,480),null);
});

// ------------------------------------------------------------------------------------------------ the panel
const html=readFileSync(new URL("../../web/facefit/index.html",import.meta.url),"utf8");
const flush=async(n=6)=>{for(let i=0;i<n;i++) await new Promise(resolve=>setImmediate(resolve));};
function panel(t,{views=turn(),fail,facing}={}) {
  const el=Object.fromEntries([...html.matchAll(/\bid="(sweep[^"]*|reach[^"]*)"/g)].map(m=>{
    const node={style:{},attrs:{},classList:{toggle(name,on){this[name]=!!on;}},setAttribute(k,v){this.attrs[k]=v;},play:async()=>{},click(){this.clicked=true;}};
    return [m[1],node];
  }));
  const log={shown:[],cues:[],busy:[],stops:0,built:[],requests:[]};
  const track={readyState:"live",label:"",getSettings:()=>({facingMode:facing||"user"}),stop(){log.stops++;}};
  const media={getTracks:()=>[track],getVideoTracks:()=>[track]};
  const env={navigator:{mediaDevices:{getUserMedia:async r=>{log.requests.push(r);if(fail==="camera") throw Object.assign(Error(),{name:"NotAllowedError"});return media;}}},isSecureContext:true};
  for(const [k,v] of Object.entries(env)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{if(old) Object.defineProperty(globalThis,k,old);else delete globalThis[k];});
  }
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const sweepOf=list=>{const s=createSweep();for(const v of list) s.offer(v);return s;};
  const tools=async()=>({
    estimator:{close(){log.closed=true;}},
    video:{
      async watchCamera(video,estimator,{onLook,live,finished,plan}) {
        log.plan=plan;const sweep=createSweep(plan);
        for(const v of views) {if(!live()) return null;if(finished()) break;sweep.offer(v);onLook({...v,reasons:v.reasons},sweep.state());}
        if(fail==="wait") {await gate;if(!live()) return null;}
        return sweep;
      },
      async readVideo(file,estimator,{onLook,stopped,plan}) {
        log.plan=plan;onLook(.5,sweepOf(views).state());
        if(fail==="file") throw Error("无法读取这段视频。");
        if(fail==="wait") {await gate;if(stopped()) return null;}
        return sweepOf(views);
      },
    },
    async buildFace(frames,progress,prior){log.built.push(frames);progress("…");assert.equal(prior,false);return {glb:"glb",stats:{views:frames.length}};},
  });
  const page={consent:false,authorize(run){this.consent=true;run();},consented(){return this.consent;},cueFor:()=>"face",
    busy:on=>log.busy.push(on),present:async(r,origin)=>{log.shown.push([r,origin]);},
    voice:{state:false,on(){return this.state;},toggle(){this.state=!this.state;},disable(){this.state=false;},cue:k=>log.cues.push(k)}};
  const control=createSweepPanel(id=>el[id],page,tools);
  const choose=file=>{el.sweepImport.onclick();el.sweepFile.files=[file];el.sweepFile.onchange();};
  return {el,log,page,control,release,choose};
}

test("one take goes from the camera to the preview with no further tap, and the camera is off before the build",async t=>{
  const {el,log}=panel(t);
  el.sweepRecord.onclick();await flush();
  assert.equal(log.requests[0].audio,false);
  assert.equal(log.built.length,1);
  assert.ok(log.built[0].length>=18);
  assert.equal(log.stops,1);
  assert.equal(log.shown.length,1);
  assert.equal(log.busy.at(-1),false);
  for(const cue of ["faceLeft","faceRight","faceUp","faceDown","done"]) assert.ok(log.cues.includes(cue),cue);
});

test("a file goes the same way without opening a camera, and the picker is emptied",async t=>{
  const {el,log,choose}=panel(t);
  choose({size:1e6});await flush();
  assert.equal(el.sweepFile.value,"");
  assert.equal(log.requests.length,0);
  assert.equal(log.shown.length,1);
  assert.match(log.shown[0][1],/视频/);
});

test("too little turning is said in terms of what to do, and nothing is built",async t=>{
  const {el,log,choose}=panel(t,{views:[0,-8,-16,-24,-32,-40].map((y,i)=>view(y,0,10,i*300))});
  choose({size:1e6});await flush();
  assert.equal(log.built.length,0);
  assert.equal(el.sweepNotice.hidden,false);
  assert.match(el.sweepNotice.textContent,/右转/);
  assert.equal(el.sweepRecord.disabled,false);
});

test("a refused camera and an unreadable file leave the panel ready for the other way in",async t=>{
  for(const fail of ["camera","file"]) {
    const {el,log,choose}=panel(t,{fail});
    if(fail==="camera") el.sweepRecord.onclick(); else choose({size:1e6});
    await flush();
    assert.ok(el.sweepNotice.textContent.length>4);
    assert.equal(log.busy.at(-1),false);
    assert.equal(el.sweepImport.disabled,false);
    assert.equal(log.built.length,0);
  }
});

test("81 images is the default, the quick mode is one press away, and neither changes while filming",async t=>{
  const {el,log,choose}=panel(t);
  assert.equal(el.sweepDense.attrs["aria-pressed"],"true");
  choose({size:1e6});await flush();
  assert.deepEqual(log.plan,DENSE);
  el.sweepFast.onclick();
  assert.deepEqual([el.sweepFast.attrs["aria-pressed"],el.sweepDense.attrs["aria-pressed"]],["true","false"]);
  choose({size:1e6});await flush();
  assert.deepEqual(log.plan,FAST);
  const waiting=panel(t,{fail:"wait"});
  waiting.el.sweepRecord.onclick();await flush();
  assert.equal(waiting.el.sweepDense.disabled && waiting.el.sweepFast.disabled,true);
  waiting.el.sweepStop.onclick();waiting.release();
});

const turnSlowly=()=>Array.from({length:420},(_,i)=>{
  const s=i/420, yaw=s<.8 ? 64*Math.sin(2*Math.PI*s/.8) : 0, pitch=s<.8 ? 0 : 15*Math.sin(2*Math.PI*(s-.8)/.2);
  return {...view(yaw,pitch),time:1000*i/15};
});
test("162 images on request, and from the start on a computer with enough memory",async t=>{
  const {el,log,choose}=panel(t);
  el.sweepFinest.onclick();
  assert.deepEqual([el.sweepFinest,el.sweepDense,el.sweepFast].map(b=>b.attrs["aria-pressed"]),["true","false","false"]);
  assert.match(el.sweepHint.textContent,/两倍/);
  choose({size:1e6});await flush();
  assert.deepEqual(log.plan,FINEST);
  assert.equal(FINEST.most,162);
  // Slow turning there and back gives them all, and none twice.
  const path=turnSlowly(), sweep=createSweep(FINEST);
  for(const v of path) sweep.offer(v);
  assert.ok(sweep.frames().length>=150,String(sweep.frames().length));
  globalThis.matchMedia=()=>({matches:true});t.after(()=>delete globalThis.matchMedia);
  assert.equal(panel(t).el.sweepFinest.attrs["aria-pressed"],"true");
});

test("stopping releases the camera and a late result changes nothing",async t=>{
  const {el,log,control,release}=panel(t,{fail:"wait"});
  el.sweepRecord.onclick();await flush();
  assert.equal(control.active(),true);
  el.sweepStop.onclick();
  assert.equal(log.stops,1);
  assert.equal(control.active(),false);
  release();await flush();
  assert.equal(log.built.length+log.shown.length,0);
});

test("directions are the subject's own in a selfie and the camera's when someone else films",()=>{
  const state=coverage([view(0),view(-20),view(-40),view(-60)]);
  assert.equal(advice(state,"user").key,"faceRight");
  assert.equal(advice(state,"environment").key,"left");
});

test("a frame and its landmarks come from one look; a face cut off at capture is not kept",()=>{
  const marks=Array.from({length:478},()=>({x:.5,y:.5}));      // too small to cut out
  const sweep=createSweep();
  take(sweep,{look:()=>({...view(0),landmarks:marks})},{},640,480,0);
  assert.equal(sweep.frames().length,0);
});

test("oversized files are refused before anything is opened",async()=>{
  await assert.rejects(readVideo({size:3*1024**3},{}),/2 GB/);
  await assert.rejects(readVideo(null,{}),/2 GB/);
});

test("hair masks go to some thirty even views; without the model the face goes on without them",async()=>{
  const {findHair,ENOUGH}=await import("../../web/facefit/hair_mask.js");
  globalThis.ImageData??=class {constructor(data,width,height) {Object.assign(this,{data,width,height});}};
  const frames=n=>Array.from({length:n},(_,i)=>({yaw:2*i-n,pitch:0,picture:{data:new Uint8ClampedArray(16),width:2,height:2}}));
  let closed=0;
  const load=async()=>({segment:()=>({confidenceMasks:[{close(){}},{getAsFloat32Array:()=>Float32Array.of(0,1,.5,2),close(){}}]}),close(){closed++;}});
  const all=await findHair(frames(81),()=>{},load), some=all.filter(f=>f.head);
  assert.equal(some.length,32);
  assert.deepEqual(Array.from(some[0].head.mask),[0,255,128,255]);
  assert.ok(all.every(f=>!("picture" in f)) && closed===1);
  assert.ok((await findHair(frames(ENOUGH-1),()=>{},()=>assert.fail("not worth loading"))).every(f=>!f.head));
  assert.ok((await findHair(frames(40),()=>{},async()=>{throw Error();})).every(f=>!f.head && !f.picture));
});

const budgets=[adaptivePlan({deviceMemory:4},true),adaptivePlan({},false),
  adaptivePlan({deviceMemory:8,hardwareConcurrency:8},true)];

test("adaptive opt-in leaves the existing plans selectable",async t=>{
  const {el,log,choose}=panel(t);
  el.sweepAuto.onclick();choose({size:1e6});await flush();
  assert.equal(log.plan.adaptive,true);
  assert.equal(el.sweepAuto.attrs["aria-pressed"],"true");
  el.sweepDense.onclick();choose({size:1e6});await flush();
  assert.deepEqual(log.plan,DENSE);
  assert.equal(el.sweepAuto.attrs["aria-pressed"],"false");
});

test("adaptive plans respect capability hints, keep both profiles and tilts and can stop short of the cap",()=>{
  assert.deepEqual(budgets.map(b=>b.most),[40,56,81]);
  assert.equal(adaptivePlan({hardwareConcurrency:4,deviceMemory:8},true).most,40);
  assert.equal(adaptivePlan({},true).most,56);
  let early=false;
  for(const plan of budgets) {
    const sweep=createSweep(plan);
    for(const v of turn(18)) {
      sweep.offer(v);
      assert.ok(sweep.state().count<=plan.most);
      if(sweep.state().complete) break;
    }
    assert.ok(sweep.state().strong,JSON.stringify(sweep.state()));
    if(sweep.state().count<plan.most) early=true;
    assert.ok(supported(sweep.frames()));
    assert.deepEqual(fillGaps(turn(18),sweep.frames(),plan),[]);
    assert.ok(schedule(300,plan).length<=plan.looks);
  }
  assert.ok(early);
});

test("a long front-heavy capture cannot crowd out late profiles or claim a missing side",()=>{
  for(const plan of budgets) {
    const s=createSweep(plan);
    for(let i=0;i<450;i++) s.offer(view(32*Math.sin(i),16*Math.cos(i*.11),10,i*100));
    assert.equal(s.state().complete,false);
    for(const v of turn(15)) s.offer({...v,time:v.time+45000});
    assert.ok(s.state().strong,JSON.stringify(s.state()));
    const angles=s.frames().filter(v=>Math.abs(v.pitch)<=18).map(v=>v.yaw);
    assert.ok(angles.some(a=>a<=-63) && angles.some(a=>a>=63));
    assert.ok(s.frames().length<=plan.most);
    for(let i=0;i<200;i++) s.offer(view(0,0,20,61000+i*90));
    assert.ok(s.state().ready && s.state().complete);
    const partial=createSweep(plan);
    for(const v of turn(15)) if(v.yaw<20) partial.offer(v);
    partial.offer(view(0,0,10,80000));
    assert.ok(!partial.state().ready && !partial.state().complete);
  }
});

test("invalid crops roll back same-direction replacements and do not erase coverage",()=>{
  const s=createSweep(budgets[1]);
  for(const v of [0,20,40,60,-20,-40,-60]) s.offer(view(v,0,6));
  const before=s.frames(),state=s.state();
  assert.equal(s.offer(view(21,0,1)),null);
  assert.equal(s.offer(view(19,0,10,NaN)),null);
  assert.equal(s.offer(view(19,0,10,0,{ok:false})),null);
  for(const v of [0,20,40]) {
    const slot=s.offer(view(v,0,15));
    assert.ok(slot);s.drop(slot);
    assert.deepEqual(s.frames(),before);assert.deepEqual(s.state(),state);
  }
  const marks=Array.from({length:478},()=>({x:.5,y:.5}));
  take(s,{look:()=>({...view(20,0,20),landmarks:marks})},{},640,480,0);
  assert.deepEqual(s.frames(),before);
  assert.equal(s.offer(view(17.5,0,22)),null,"would break the only bridge to 40");
});

test("file revisits target unobserved arcs even when storage filled early",()=>{
  const p=budgets[0],s=createSweep(p);
  for(let i=0;i<400;i++) s.offer(view(30*Math.sin(i),16*Math.cos(i*.11),10,i*100));
  assert.equal(s.frames().length,p.most);
  const looks=[view(0,0,12,0),view(72,0,12,500),view(-72,0,12,1000)];
  const times=fillGaps(looks,s.frames(),p);
  assert.ok(times.length && times.length<=p.extra);
  assert.ok(times.every((v,i)=>v>0 && v<1000 && (!i || v>times[i-1])));
  assert.deepEqual(fillGaps(looks.slice().reverse(),s.frames(),p),times);
  assert.equal(s.state().complete,false);
});

test("stalled moderate motion uses patience, broken and blurry arcs are not strong",()=>{
  const s=createSweep(budgets[1]);
  for(let a=-48;a<=48;a+=6) s.offer(view(a,0,10,(a+48)*50));
  assert.equal(s.state().complete,false);
  s.offer(view(0,0,10,20000));
  assert.ok(s.state().complete && !s.state().strong);
  assert.ok(!supported(turn().map(v=>({...v,sharpness:v.yaw>40?2:10}))));
  assert.ok(!supported(turn().filter(v=>v.yaw<20 || v.yaw>35)));
});
