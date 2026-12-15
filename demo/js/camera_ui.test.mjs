// Exercise the actual capture controller with deterministic cameras and preview
// frames. No hardware access, detector download, image assets or browser needed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { main } from "../../web/facefit/main.js";
import { targets, evaluate } from "../../web/facefit/policy.js";

const html=readFileSync(new URL("../../web/facefit/index.html",import.meta.url),"utf8");
const flush=()=>new Promise(resolve=>setImmediate(resolve));

class Element extends EventTarget {
  attrs=new Map();
  style={};
  dataset={};
  classList={toggle:(name,on)=>{this.classList[name]=!!on;}};
  setAttribute(name,value){this.attrs.set(name,String(value));}
  getAttribute(name){return this.attrs.get(name) ?? null;}
  hasAttribute(name){return this.attrs.has(name);}
  removeAttribute(name){this.attrs.delete(name);}
  append(){}
  replaceChildren(){}
  querySelectorAll(){return [];}
  close(){this.open=false;}
  showModal(){this.open=true;}
  getContext(){return {drawImage(){}};}
  toBlob(callback){callback(new Blob(["test"],{type:"image/jpeg"}));}
  async play(){this.readyState=4;this.onloadeddata?.();}
  pause(){}
}

function fixture(t){
  const el=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  const document=Object.assign(new EventTarget(),{
    hidden:false,getElementById:id=>el[id],createElement:()=>new Element(),createElementNS:()=>new Element(),
  });
  Object.assign(el.video,{videoWidth:1920,videoHeight:1080,clientWidth:360,clientHeight:320});
  const requests=[], events=[], tracks=[], saved=[];
  let queued=null, clock=1000, override=null, pendingPreview=null;
  const mediaDevices={
    async getUserMedia(request){
      requests.push(request);
      const {deviceId,facingMode}=request.video;
      const side=deviceId?.exact || facingMode?.exact || facingMode?.ideal;
      events.push("request "+side);
      if(override) return override(side);
      return stream(side);
    },
  };
  function stream(side){
    const track=Object.assign(new EventTarget(),{
      readyState:"live",kind:"video",label:side,
      getSettings:()=>({facingMode:side,deviceId:side,width:1920,height:1080}),
      stop(){events.push("stop "+side);this.readyState="ended";},
    });
    tracks.push(track);
    return {getTracks:()=>[track],getVideoTracks:()=>[track]};
  }
  const env={
    document,window:new EventTarget(),navigator:{mediaDevices},isSecureContext:true,
    ResizeObserver:class {observe(){}},location:{pathname:"/"},fetch:async()=>({json:async()=>null}),
    performance:{now:()=>clock},
    setTimeout:fn=>{queued=fn;return fn;},clearTimeout:fn=>{if(queued===fn)queued=null;},
  };
  for(const [k,v] of Object.entries(env)){
    const old=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{if(old) Object.defineProperty(globalThis,k,old);else delete globalThis[k];});
  }
  main(mode=>{
    const plan=targets(mode), shots={};
    return {
      state:()=>({mode,targets:plan,shots,...evaluate(mode,Object.values(shots))}),
      async inspect(blob,id,{save}){
        if(!save && pendingPreview) await pendingPreview;
        if(save){
          saved.push(id);
          shots[id]={...plan.find(t=>t.id===id),blob};
        }
        return {ok:true,id,yaw:0,pitch:0,roll:0,face_box:[.125,.2,.25,.6]};
      },
      close(){},
    };
  });
  function click(id){
    assert.ok(!el[id].disabled && !el[id].hidden,id+" should be available");
    el[id].onclick();
  }
  function selected(side){
    assert.equal(el.frontLens.getAttribute("aria-pressed"),String(side==="user"));
    assert.equal(el.rearLens.getAttribute("aria-pressed"),String(side==="environment"));
  }
  async function open(){
    click("capture");
    assert.ok(el.confirm.open);
    assert.equal(requests.length,0);
    el.agree.checked=true;el.agree.onchange();click("yes");
    await flush();
  }
  async function frame(){
    assert.ok(queued,"expected a scheduled preview");
    const fire=queued;queued=null;clock+=270;
    await fire();await flush();
  }
  return {el,click,open,frame,selected,requests,events,tracks,saved,stream,document,
    intercept:handler=>{override=handler;},defer:p=>{pendingPreview=p;}};
}

test("preselecting either camera is local until consent; quick and full have distinct defaults",async t=>{
  const {el,selected,click,open,requests}=fixture(t);
  selected("user");click("rearLens");selected("environment");
  click("frontLens");selected("user");
  click("full");selected("environment");
  click("quick");selected("user");click("rearLens");
  assert.equal(requests.length,0);
  await open();
  assert.equal(requests.length,1);
  assert.equal(requests[0].audio,false);
  assert.equal(requests[0].video.facingMode.ideal,"environment");
  assert.ok(el.video.srcObject);
});

test("a live swap closes the old lens first, clears green and pauses the automatic shutter",async t=>{
  const {el,open,click,frame,selected,requests,tracks,events,saved}=fixture(t);
  await open();selected("user");
  assert.equal(el.video.classList.mirrored,true);
  await frame();await frame();await frame();
  assert.equal(el.signal.textContent,"很好，可以了");
  el.auto.checked=true;
  click("rearLens");await flush();
  selected("environment");
  assert.deepEqual(events,["request user","stop user","request environment"]);
  assert.equal(requests[1].video.facingMode.exact,"environment");
  assert.equal(requests[1].audio,false);
  assert.equal(el.video.classList.mirrored,false);
  assert.equal(el.auto.checked,false);
  assert.ok(!el.stage.classList.aligned);
  await frame();await frame();
  assert.notEqual(el.signal.textContent,"很好，可以了");
  await frame();
  assert.equal(el.signal.textContent,"很好，可以了");
  assert.deepEqual(saved,[]);
  click("stop");
  assert.equal(el.video.srcObject,null);
  assert.ok(tracks.every(track=>track.readyState==="ended"));
});

test("missing requested lens restores the original device and remains usable",async t=>{
  const {el,open,click,intercept,stream,requests,selected,tracks}=fixture(t);
  await open();
  intercept(side=>{
    if(side==="environment") throw new DOMException("no rear camera","OverconstrainedError");
    return stream(side);
  });
  click("rearLens");await flush();
  selected("user");
  assert.equal(requests.at(-1).video.deviceId.exact,"user");
  assert.equal(tracks[0].readyState,"ended");
  assert.equal(el.video.srcObject.getVideoTracks()[0],tracks[1]);
  assert.equal(tracks[1].readyState,"live");
  assert.ok(!el.notice.hidden && el.notice.textContent);
  assert.ok(!el.capture.disabled);
});

test("a late camera response cannot restart video once the page is hidden",async t=>{
  const {el,open,click,intercept,stream,document,tracks}=fixture(t);
  await open();
  let resume;
  intercept(side=>new Promise(resolve=>{resume=()=>resolve(stream(side));}));
  click("rearLens");await flush();
  document.hidden=true;document.dispatchEvent(new Event("visibilitychange"));
  resume();await flush();
  assert.equal(el.video.srcObject,null);
  assert.ok(tracks.every(track=>track.readyState==="ended"));
});

test("switching cameras preserves a quick-mode photograph and the next target",async t=>{
  const {el,open,click,selected,saved}=fixture(t);
  await open();click("capture");await flush();
  assert.deepEqual(saved,["quick-front"]);
  const target=el.current.textContent;
  click("rearLens");await flush();selected("environment");
  assert.equal(el.count.textContent,"1 / 9 张");
  assert.equal(el.current.textContent,target);
});

test("after the first three-ring shot, a different lens cannot silently enter the set",async t=>{
  const {el,open,click,requests,saved,selected}=fixture(t);
  click("full");await open();click("capture");await flush();
  assert.deepEqual(saved,["low-01"]);
  if(!el.frontLens.disabled) click("frontLens");
  await flush();
  selected("environment");
  assert.equal(requests.length,1);
  assert.equal(el.count.textContent,"1 / 39 张");
});

test("camera refusal never starts video or blocks the local photo importer",async t=>{
  const {open,el,requests,intercept}=fixture(t);
  intercept(()=>{throw new DOMException("denied","NotAllowedError");});
  await open();
  assert.equal(requests.length,1);
  assert.equal(el.video.srcObject,null);
  assert.ok(el.notice.textContent && !el.notice.hidden);
  assert.equal(el.import.disabled,false);
  assert.equal(el.capture.disabled,false);
});

test("stale preview from the previous camera cannot turn the new framing green",async t=>{
  const {el,open,click,frame,defer,saved}=fixture(t);
  await open();await frame();await frame();
  let release;
  defer(new Promise(resolve=>{release=resolve;}));
  const oldFrame=frame();
  await flush();
  click("rearLens");await flush();
  release();await oldFrame;
  assert.ok(!el.stage.classList.aligned);
  assert.equal(el.box.hidden,true);
  assert.deepEqual(saved,[]);
  await frame();await frame();
  assert.notEqual(el.signal.textContent,"很好，可以了");
  await frame();
  assert.equal(el.signal.textContent,"很好，可以了");
});

test("only the selfie preview reflects an off-centre face within the video, including letterboxing",async t=>{
  const {el,open,click,frame}=fixture(t);
  await open();
  await frame();
  const box=el.box.style;
  // Video width is 360. x=.125, w=.25 maps to .625 in the selfie mirror.
  assert.equal(box.left,"225px");
  assert.equal(box.width,"90px");
  const top=box.top;
  click("rearLens");await flush();await frame();
  assert.equal(box.left,"45px");
  assert.equal(box.top,top);
  // Portrait video centred in a landscape viewport uses its own 180 px width.
  Object.assign(el.video,{videoWidth:1080,videoHeight:1920});
  el.video.onresize();
  assert.equal(box.left,"112.5px");
  click("frontLens");await flush();await frame();
  assert.equal(box.left,"202.5px");
});

test("playback failure releases the unusable track and restores the working lens",async t=>{
  const {el,tracks,open,click,selected}=fixture(t);
  await open();
  const play=el.video.play.bind(el.video);
  el.video.play=async()=>{
    if(el.video.srcObject.getVideoTracks()[0].getSettings().facingMode==="environment")
      throw new DOMException("unsupported","NotSupportedError");
    return play();
  };
  click("rearLens");await flush();
  assert.deepEqual(tracks.map(t=>t.readyState),["ended","ended","live"]);
  assert.equal(el.video.srcObject.getVideoTracks()[0],tracks[2]);
  selected("user");
});

test("device disconnect disables automatic capture; an old ended callback cannot close its replacement",async t=>{
  const {el,tracks,open,click}=fixture(t);
  await open();
  const oldEnd=tracks[0].onended;
  click("rearLens");await flush();
  oldEnd();
  assert.equal(el.video.srcObject.getVideoTracks()[0],tracks[1]);
  el.auto.checked=true;
  tracks[1].readyState="ended";
  tracks[1].onended();
  assert.equal(el.video.srcObject,null);
  assert.equal(el.auto.checked,false);
  assert.ok(!el.notice.hidden && el.notice.textContent);
  assert.ok(!el.capture.disabled);
});
