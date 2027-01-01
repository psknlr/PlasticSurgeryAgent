// Video to model without a browser: which frames are kept, when a sweep is enough, and the panel that runs it.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSweep,coverage,schedule,between,FAST,DENSE,FINEST,FULLEST} from "../../web/facefit/sweep.js";
import {separation} from "../../web/facefit/policy.js";
import {faceWindow} from "../../web/facefit/crop.js";
import {createSweepPanel,advice} from "../../web/facefit/sweep_panel.js";
import {take,readVideo,watchCamera} from "../../web/facefit/video.js";
import {light,pack,unpack} from "../../web/facefit/compact.js";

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
const shelf=(held={})=>({held,getItem:k=>held[k] ?? null,setItem(k,v){held[k]=v;},removeItem(k){delete held[k];}});
function panel(t,{views=turn(),fail,facing,size=[1080,1920],store=null}={}) {
  const el=Object.fromEntries([...html.matchAll(/\bid="(sweep[^"]*|reach[^"]*)"/g)].map(m=>{
    const node={style:{},attrs:{},classList:{toggle(name,on){this[name]=!!on;}},setAttribute(k,v){this.attrs[k]=v;},play:async()=>{},click(){this.clicked=true;}};
    return [m[1],node];
  }));
  const log={counts:[],shown:[],cues:[],busy:[],stops:0,built:[],requests:[]};
  const track={readyState:"live",label:"",getSettings:()=>({facingMode:facing||"user",width:size[0],height:size[1]}),stop(){log.stops++;}};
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
      async watchCamera(video,estimator,{onLook,live,finished,plan,aim}) {
        log.plan=plan;log.aimed=!!aim;const sweep=createSweep(plan);
        for(const v of views) {if(!live()) return null;if(finished()) break;const verdict=aim ? aim(v,1080,1920,v.time) : {};if(verdict) sweep.offer({...v,...verdict});onLook({...v,reasons:v.reasons},sweep.state());log.counts.push(el.sweepCount.textContent);v.after?.();}
        if(fail==="wait") {await gate;if(!live()) return null;}
        return sweep;
      },
      async readPhoto() {log.photo=true;return {...view(0,0),crop:{}};},
      async readVideo(file,estimator,{onLook,stopped,plan}) {
        log.plan=plan;onLook(.5,sweepOf(views).state());
        if(fail==="file") throw Error("无法读取这段视频。");
        if(fail==="wait") {await gate;if(stopped()) return null;}
        return sweepOf(views);
      },
    },
    async buildFace(frames,progress,prior,how){log.built.push(frames);log.how=how;log.held=store?.getItem("plasticraft.sweep");progress("…");assert.equal(prior,false);return {glb:"glb",stats:{views:frames.length}};},
  });
  const page={consent:false,store,authorize(run){this.consent=true;run();},consented(){return this.consent;},cueFor:()=>"face",
    busy:on=>log.busy.push(on),present:async(r,origin)=>{log.shown.push([r,origin]);},
    voice:{state:false,on(){return this.state;},toggle(){this.state=!this.state;},disable(){this.state=false;},cue:k=>log.cues.push(k)}};
  const control=createSweepPanel(id=>el[id],page,tools);
  const choose=file=>{el.sweepImport.onclick();el.sweepFile.files=[file];el.sweepFile.onchange();};
  return {el,log,page,control,release,choose};
}

test("one take goes from the camera to the preview with no further tap, and the camera is off before the build",async t=>{
  const {el,log}=panel(t,{views:turn().map(v=>({...v,time:2.5*v.time}))});   // slow enough to wait for the profiles and to go on without them
  el.sweepDense.onclick();el.sweepRecord.onclick();await flush();
  assert.equal(log.requests[0].audio,false);
  assert.equal(log.built.length,1);
  assert.ok(log.built[0].length>=18);
  assert.equal(log.stops,1);
  assert.equal(log.shown.length,1);
  assert.equal(log.busy.at(-1),false);
  for(const cue of ["faceLeft","faceRight","faceUp","faceDown","done"]) assert.ok(log.cues.includes(cue),cue);
});

test("with the outline on, nothing is kept until the face is in it, and the filming then goes on to the end",async t=>{
  const box=h=>[.5-.38*h*16/9,.47-h/2,.76*h*16/9,h], said=[];
  const look=()=>said.push([el.sweepSay.textContent,el.sweepOutline.attrs["data-state"],el.sweepCount.textContent,el.sweepFinish.textContent]);
  const early=Array.from({length:20},(_,i)=>({...view(0,0,10,i*100),face_box:box(.15),after:look}));
  const wait=Array.from({length:10},(_,i)=>({...view(0,0,10,2000+i*100),face_box:box(.27),after:look}));
  const film=turn().map(v=>({...v,time:v.time*2+3100,face_box:box(.27),after:look}));
  const {el,log}=panel(t,{views:[...early,...wait,...film]});
  el.sweepGuide.checked=true;el.sweepGuide.onchange();
  assert.equal(el.sweepRecord.textContent,"对准后自动录制");
  el.sweepRecord.onclick();await flush();
  assert.equal(log.aimed,true);
  assert.deepEqual(said[5],["请靠近一点","wait","","直接开始录制"]);
  assert.ok(said.some(s=>s[0]==="很好，请保持不动" && s[1]==="good"));
  assert.ok(said.some(s=>s[1]==="film" && s[2] && s[3]==="就用这些角度建模"));
  assert.ok(log.cues.includes("closer") && log.cues.includes("ready") && log.cues.includes("faceLeft"));
  assert.ok(log.built[0].length>=18 && log.built[0].every(v=>v.time>=2000),"nothing from before");
  assert.equal(el.sweepOutline.hidden,true);
});
test("a direction passed too fast is asked for again, gives way to a calm look, and still makes a model if no more comes",()=>{
  const sweep=createSweep(DENSE), fast=turn(15).map(v=>({...v,time:v.time/2.5,poor:Math.abs(v.yaw)>15}));
  for(const v of fast) sweep.offer(v);
  let state=sweep.state();
  assert.ok(state.ready && !state.complete && state.next==="right" && state.right<20,JSON.stringify(state));
  const held=sweep.frames().filter(v=>v.poor).length;assert.ok(held>10);
  for(const v of turn(15)) sweep.offer({...v,time:v.time*1.5+6000});
  state=sweep.state();
  assert.equal(state.next,null);assert.ok(sweep.frames().filter(v=>v.poor).length<held/3);
});
test("the outline is on to begin with; the camera is asked for 4K, and the page says when it has it",async t=>{
  assert.match(html,/id="sweepGuide" checked/);
  const {el,log}=panel(t,{size:[2160,3840]});
  el.sweepRecord.onclick();await flush();
  assert.deepEqual([log.requests[0].video.width.ideal,log.requests[0].video.height.ideal],[3840,2160]);
  assert.ok(log.counts.some(s=>/ · 4K$/.test(s)));
  const quick=panel(t,{size:[1920,1080]});
  quick.el.sweepFast.onclick();quick.el.sweepRecord.onclick();await flush();
  assert.equal(quick.log.requests[0].video.width.ideal,1920);
  assert.ok(!quick.log.counts.some(s=>/4K/.test(s)));
});

test("without the outline filming begins at once, as before",async t=>{
  const {el,log}=panel(t);
  el.sweepRecord.onclick();await flush();
  assert.equal(log.aimed,false);assert.equal(el.sweepRecord.textContent,"开始录制");assert.equal(log.built.length,1);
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

test("a photograph is one view, built as a guess, and goes nowhere near the frame picking",async t=>{
  const {el,log,choose}=panel(t);
  choose({size:1e6,type:"image/jpeg"});await flush();
  assert.equal(log.photo,true);
  assert.deepEqual(log.built.map(f=>f.length),[1]);
  assert.equal(log.shown[0][1],"");
  assert.equal(log.busy.at(-1),false);
});

test("a turn so slow that every place fills early still ends with both sides and both tilts",()=>{
  for(const plan of [DENSE,FINEST]) for(const phase of [-1,1]) for(const wide of [61,73]) for(const frames of [300,840]) {
    const sweep=createSweep(plan);
    for(let i=0;i<frames;i++) {
      const s=i/frames, yaw=s<.8 ? phase*wide*Math.sin(2*Math.PI*s/.8) : 0, pitch=s<.8 ? 0 : 15*Math.sin(2*Math.PI*(s-.8)/.2);
      sweep.offer({...view(yaw,pitch),time:1000*i/15});
    }
    const state=sweep.state();
    assert.ok(state.ready && !state.next && sweep.frames().length<=plan.most,JSON.stringify({phase,wide,frames,...state}));
  }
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

test("326 images is the default, the other modes are one press away, and none changes while filming",async t=>{
  const {el,log,choose}=panel(t);
  assert.match(html,/id="sweepFullest" aria-pressed="true"/);assert.equal(el.sweepFullest.attrs["aria-pressed"],"true");
  choose({size:1e6});await flush();
  assert.deepEqual(log.plan,FULLEST);
  el.sweepDense.onclick();choose({size:1e6});await flush();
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
test("a head that turns out of the detector's sight is followed to its profile, for as long as it may be on its way",()=>{
  const sweep=createSweep(FINEST), gone=(time,sharpness=9)=>sweep.aside({time,sharpness});
  assert.equal(gone(10),null,"nobody has been seen yet");
  sweep.offer({...view(20),time:100});assert.equal(gone(200),null,"a face lost near the front is lost");
  for(let k=0;k<=12;k++) sweep.offer({...view(5*k),time:1000+100*k});
  const kept=[];for(let t=2300;t<9000;t+=100) {const s=gone(t);if(s) kept.push(s);}
  assert.ok(kept.length>=FINEST.beyond && kept.every(s=>s.time<2200+4500 && s.side===1 && s.after.yaw===60));
  assert.equal(sweep.beyond.count,FINEST.beyond);assert.equal(sweep.state().count,sweep.frames().length+FINEST.beyond);
  // Spread over the time it was away, not the first or the last of it; a much sharper one takes the place of its neighbour.
  const times=sweep.beyond.frames().map(s=>s.time);assert.ok(times[0]<2600 && times.at(-1)>6000 && Math.max(...times.slice(1).map((t,i)=>t-times[i]))<=400);
  assert.ok(gone(times[3]+20,20));assert.equal(sweep.beyond.count,FINEST.beyond);assert.equal(gone(times[3]+30,20),null);
  // They count among the photographs asked for, and the quick sweep does without.
  const full=createSweep(FULLEST);for(const v of Array.from({length:2400},(_,i)=>({...view(66*Math.sin(i/120),12*Math.sin(i/37)),time:40*i}))) {full.offer(v);if(Math.abs(v.yaw)>65) full.aside({time:v.time+15,sharpness:9});}
  assert.equal(FULLEST.most,326);assert.equal(full.state().count,326);assert.equal(full.beyond.count,2*FULLEST.beyond);
  const fast=createSweep(FAST);fast.offer({...view(60),time:1});assert.equal(fast.aside({time:50,sharpness:9}),null);
});
test("filming asks for the profile before it turns to the other side, and goes on without one that does not come",()=>{
  const sweep=createSweep(DENSE);let t=0;
  for(let y=0;y>=-62;y-=2) sweep.offer({...view(y),time:t+=70});
  assert.equal(sweep.state().next,"right");
  for(let k=0;k<6;k++) sweep.aside({time:t+=100,sharpness:9});
  assert.equal(sweep.state().next,"left");
  for(let y=-60;y<=62;y+=2) sweep.offer({...view(y),time:t+=70});
  assert.equal(sweep.state().next,"left","not yet turned to the profile");
  sweep.offer({...view(62),time:t+=5000});assert.equal(sweep.state().next,"low");
});
test("162 images on request",async t=>{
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
});
test("326 images on a phone as on a computer; a phone does one thing after the other",async t=>{
  t.after(()=>delete globalThis.matchMedia);
  for(const phone of [true,false]) {
    globalThis.matchMedia=q=>({matches:(phone ? /coarse/ : /fine/).test(q)});
    const {el,log,choose}=panel(t);assert.equal(el.sweepFullest.attrs["aria-pressed"],"true");assert.equal(el.sweepFullest.disabled,false);
    assert.match(el.sweepHint.textContent,/162 张相近/);
    choose({size:1e6});await flush();assert.deepEqual([log.plan,log.how],[FULLEST,{lean:phone}]);
    assert.equal(log.closed,true,"what finds the faces is put away before the building");
  }
});
test("a page that was closed in the middle of its work starts with fewer images the next time and says so",async t=>{
  const store=shelf(), KEY="plasticraft.sweep";
  const first=panel(t,{store});first.choose({size:1e6});await flush();
  assert.deepEqual(JSON.parse(first.log.held),{working:326});assert.deepEqual(store.held,{},"nothing stays when it went well");
  // The same, but the page is gone before the end: what was noted stays.
  store.setItem(KEY,first.log.held);
  const again=panel(t,{store});
  assert.equal(again.el.sweepFinest.attrs["aria-pressed"],"true");assert.match(again.el.sweepNotice.textContent,/326.*162/);
  assert.deepEqual(JSON.parse(store.held[KEY]),{use:162});
  const later=panel(t,{store});assert.equal(later.el.sweepFinest.attrs["aria-pressed"],"true");assert.ok(!later.el.sweepNotice.textContent);
  store.setItem(KEY,JSON.stringify({use:162,working:162}));assert.equal(panel(t,{store}).el.sweepDense.attrs["aria-pressed"],"true");
  later.el.sweepFullest.onclick();assert.deepEqual(store.held,{},"chosen again, it is the start again");
  // Out of sight a page may be closed for other reasons, and leaving it is no failure.
  const busy=panel(t,{store,fail:"wait"});busy.choose({size:1e6});await flush();assert.deepEqual(JSON.parse(store.held[KEY]),{working:326});
  busy.control.hide();assert.deepEqual(store.held,{});busy.control.seen();assert.deepEqual(JSON.parse(store.held[KEY]),{working:326});
  busy.control.close();assert.deepEqual(store.held,{});busy.release();await flush();
  // A browser that keeps nothing, or something else under that name, changes nothing.
  const shut={getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}};
  for(const s of [shut,shelf({[KEY]:"{"}),shelf({[KEY]:'{"working":7}'})]) assert.equal(panel(t,{store:s}).el.sweepFullest.attrs["aria-pressed"],"true");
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

test("large pictures of the skin and of the hair's lines are kept from every few degrees, only where the camera gives more than the small ones",()=>{
  const was=globalThis.document,asked=[];
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage(){},getImageData:(x,y,w,h)=>{asked.push(h);return {data:new Uint8ClampedArray(4*w*h).fill(90)};}})})};
  try {
    const face=tall=>Array.from({length:478},(_,i)=>({x:.5+(i%2 ? .5 : -.5)*tall*.8*9/16*16/9,y:.5+(i%3 ? .5 : -.5)*tall}));
    for(const [w,h,more] of [[2160,3840,true],[360,640,false]]) {
      const sweep=createSweep(DENSE);let t=0;
      for(let yaw=-60;yaw<=60;yaw+=2) take(sweep,{look:()=>({...view(yaw),landmarks:face(.33)})},{},w,h,t+=90,DENSE);
      const kept=sweep.frames(),close=kept.filter(f=>f.close),lines=kept.filter(f=>f.light);
      assert.ok(kept.length>=50 && kept.every(f=>f.crop.height<=640));
      if(!more) {assert.equal(close.length+lines.length,0);continue;}
      assert.ok(close.length>=20 && close.length<=31 && lines.length>=14 && lines.length<=31,`${close.length} ${lines.length}`);
      assert.ok(close[0].close.height>1200 && close[0].close.height<=1280 && lines[0].light.height>1500 && lines[0].light.height<=1600);
      assert.equal(close[0].close.data,undefined);
      assert.equal(close[0].close.luma[5],90);
    }
  } finally {globalThis.document=was;}
});

test("a picture kept compactly comes back as it was, but for what a video never held",()=>{
  const w=37,h=22,data=Uint8ClampedArray.from({length:4*w*h},(_,i)=>i%4===3 ? 255 : 60+40*(i%4)+30*Math.sin((i>>2)%w/9)+20*Math.cos(((i>>2)/w|0)/7)),small=pack({data,width:w,height:h,x0:3,y0:4,scale:.5}),back=unpack(small);
  assert.deepEqual([back.width,back.height,back.x0,back.scale],[w,h,3,.5]);
  assert.ok(data.every((v,i)=>Math.abs(v-back.data[i])<=4));
  assert.ok(small.luma.length+small.chroma.length<.4*data.length);
  assert.equal(unpack(back),back);
  assert.deepEqual(light({data,width:w,height:h}).luma,small.luma);
});

test("a camera whose pictures take too long is asked once for smaller ones, and filming begins afresh",async()=>{
  const was=[globalThis.createImageBitmap,performance.now];let now=0,asked=0,seen=0,size=2160;const states=[];
  globalThis.createImageBitmap=async()=>({width:size,height:size,close(){}});performance.now=()=>now;
  try {
    const video={readyState:2,videoWidth:1},estimator={look:()=>{now+=size===2160 ? 400 : 40;seen++;return {...view(0),landmarks:Array.from({length:478},()=>({x:.5,y:.5}))};}};
    await watchCamera(video,estimator,{live:()=>seen<20,finished:()=>false,onLook:(s,state)=>states.push(state.count),slow:async()=>{asked++;size=1080;}});
    assert.equal(asked,1);
  } finally {[globalThis.createImageBitmap,performance.now]=was;}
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
