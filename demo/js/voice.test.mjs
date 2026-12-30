import test from "node:test";
import assert from "node:assert/strict";
import {createVoice, instruction, phrases, poseCue} from "../../web/facefit/voice.js";

const local={lang:"zh-CN",localService:true};
const cloud={lang:"zh-CN",localService:false};
const turn=()=>new Promise(resolve=>setImmediate(resolve));

function mock(t,{voices=[cloud,local],autoStart=true,audio=true,load}={}) {
  let time=0,loads=0;
  const states=[],spoken=[],samples=[],contexts=[];
  const env={
    speechSynthesis:{
      getVoices:()=>voices,
      speak(u){spoken.push(u); if (autoStart) u.onstart();},
      cancel(){spoken.at(-1).cancelled=true;}
    },
    SpeechSynthesisUtterance:class {constructor(text){this.text=text;}},
    AudioContext:audio?class {
      constructor(){this.state="suspended"; contexts.push(this);}
      async resume(){this.state="running";}
      async close(){this.state="closed";}
      async decodeAudioData(bytes){return new Uint8Array(bytes)[0];}
      createBufferSource(){return {
        connect(){},
        start(){samples.push(this);},
        stop(){this.stopped=true; this.onended();}
      };}
    }:undefined
  };
  const voice=createVoice(s=>states.push(s),{
    env, now:()=>time,
    load:load || (async()=>{
      loads++;
      return {clips:{on:"YQ==",left:"Yg==",next:"Yw=="}};
    })
  });
  t.after(voice.disable);
  return {voice,states,spoken,samples,contexts,tick:ms=>{time+=ms;},loads:()=>loads};
}

test("only catalogued prompts play, matching subject-relative movement and shutter mode",()=>{
  const cues=[
    ["相机向受拍者左侧移动约 20°","left"],["相机向受拍者右侧移动约 5°","right"],
    ["请升高相机约 4°","up"],["请降低相机约 9°","down"],
    ["画面中有多张脸，请只保留受拍者","single"],["面部太小，请保持焦段并向前靠近","closer"],
    ["请竖直握持手机，避免画面倾斜","level"],["面部模糊，请停稳并等候对焦","focus"],
    ["面部过亮，请降低曝光","light"],["未检测到人脸，请移回半侧面并调整光线","face"],
    ["角度过大，请向正面移动","front"],["private-filename.jpg",null]
  ];
  for(const [message,key] of cues) assert.equal(poseCue({ok:false,reasons:[message]}),key);
  assert.equal(poseCue({ok:true},false,false),"hold");
  assert.equal(poseCue({ok:true},true,false),"ready");
  assert.equal(poseCue({ok:true},true,true),"ready");
});

test("speech needs an explicit tap and a playback start event, and cancels on mute",t=>{
  const {voice,states,spoken,contexts}=mock(t,{autoStart:false});
  voice.guide({ok:true},true,false);
  voice.captured(true,false,false);
  assert.deepEqual(states,[]);
  assert.equal(spoken.length,0);
  voice.toggle();
  assert.deepEqual(states,["pending"]);
  assert.equal(spoken[0].voice,local);
  assert.equal(spoken[0].text,phrases.on);
  spoken[0].onstart();
  assert.equal(states.at(-1),"on");
  voice.toggle();
  assert.equal(spoken[0].cancelled,true);
  assert.equal(contexts[0].state,"closed");
  spoken[0].onstart();
  spoken[0].onerror();
  voice.guide({ok:true},true,false);
  assert.equal(states.at(-1),"off");
  assert.equal(spoken.length,1);
});

test("short-lived and repeated directions are suppressed, stale motion stops when aligned",t=>{
  const {voice,spoken,tick}=mock(t);
  voice.toggle(); spoken[0].onend();
  const move=()=>voice.guide({ok:false,reasons:["相机向受拍者左侧移动约 30°"]},false,false);
  tick(3000); move(); tick(350); move();
  assert.equal(spoken.length,1);
  tick(100); move();
  assert.equal(spoken.at(-1).text,phrases.left);
  spoken.at(-1).onend();
  for(let i=0;i<30;i++){tick(250);move();}
  assert.equal(spoken.length,2);
  tick(500);move();
  assert.equal(spoken.length,3);
  tick(150);voice.guide({ok:true},true,false);
  assert.equal(spoken.at(-2).cancelled,true);
  tick(900);voice.guide({ok:true},true,false);
  assert.equal(spoken.at(-1).text,phrases.ready);
  voice.hush();
  assert.equal(spoken.at(-1).cancelled,true);
  for(const [accepted,complete,check,key] of [[false,true,false,"retry"],[true,false,false,"next"],[true,false,true,"check"],[true,true,true,"done"]]){
    voice.captured(accepted,complete,check);
    assert.equal(spoken.at(-1).text,phrases[key]);
  }
});

test("without local Mandarin the same packaged bank plays all cues without network speech",async t=>{
  const {voice,tick,states,spoken,samples,loads}=mock(t,{voices:[cloud,{lang:"en-US",localService:true}]});
  voice.toggle(); await turn();
  assert.deepEqual(states,["pending","on"]);
  assert.equal(samples[0].buffer,97);
  samples[0].onended();
  const r={ok:false,reasons:["相机向受拍者左侧移动约 30°"]};
  tick(3000); voice.guide(r); tick(450); voice.guide(r); await turn();
  assert.equal(samples[1].buffer,98);
  voice.captured(true,false,false); await turn();
  assert.equal(samples[1].stopped,true);
  assert.equal(samples[2].buffer,99);
  assert.equal(loads(),1);
  assert.equal(spoken.length,0);
  voice.disable();
  assert.equal(samples[2].stopped,true);
});

test("local speech error falls back to bundled audio, with no duplicate callback playback",async t=>{
  const {voice,states,spoken,samples}=mock(t,{autoStart:false});
  voice.toggle();
  spoken[0].onerror();
  spoken[0].onend();
  await turn();
  assert.equal(states.at(-1),"on");
  assert.equal(samples.length,1);
});

test("late audio loads cannot re-enable speech after a mode switch",async t=>{
  let resolve;
  const {voice,states,samples}=mock(t,{voices:[],load:()=>new Promise(r=>{resolve=r;})});
  voice.toggle();
  assert.equal(states.at(-1),"pending");
  voice.hush();
  resolve({clips:{on:"YQ=="}});
  await turn();
  assert.equal(states.at(-1),"off");
  assert.equal(samples.length,0);
});

test("missing engines and failed bundled playback leave text guidance available",async t=>{
  for (const audio of [false,true]) {
    const {voice,states}=mock(t,{voices:[],audio,load:async()=>{throw Error("blocked");}});
    voice.toggle(); await turn();
    assert.equal(states.at(-1),"unavailable");
  }
});

test("the quick route inverts the camera motion while the three-ring route preserves it",async()=>{
  const {turn,label}=await import("../../web/facefit/main.js");
  const {targets,evaluate}=await import("../../web/facefit/policy.js");
  const plan=targets("quick");
  assert.deepEqual(plan.slice(0,3).map(label),["正面","左转","右转"]);
  assert.deepEqual(plan.slice(-2).map(label),["抬头","低头"]);
  assert.deepEqual(evaluate("quick",plan.slice(0,2)).reasons,["请向右转脸约 30° 补拍"]);
  for (const [why,camera,head,yaw,pitch] of [
    ["相机向受拍者左侧移动约 30°","left","faceRight",30,0],
    ["相机向受拍者右侧移动约 30°","right","faceLeft",-30,0],
    ["请升高相机约 30°","up","faceDown",0,30],
    ["请降低相机约 30°","down","faceUp",0,-30],
  ]) {
    const r={ok:false,reasons:[why]};
    assert.equal(poseCue(r,false,true),head);
    assert.equal(poseCue(r,false,false),camera);
    assert.equal(instruction(why,true),phrases[head]+"约 30°");
    assert.equal(instruction(why,false),why);
    assert.equal(turn({yaw,pitch}),phrases[head]);
  }
});

test("green triggers the exact phrase once, including during automatic capture",t=>{
  const {voice,states,spoken,tick}=mock(t);
  voice.toggle();
  const green=()=>voice.guide({ok:true},true,true);
  voice.guide({ok:true},false,true);
  assert.equal(spoken.length,1);
  green();
  assert.equal(spoken[1].text,"很好，可以了");
  spoken[1].onend();
  for(let i=0;i<50;i++){ tick(400); green(); }
  assert.equal(spoken.length,2);
  voice.guide({ok:false,reasons:["面部模糊"]},false,true);
  tick(500);
  green();
  const ready=spoken[2];
  voice.beginCapture();
  voice.captured(true,false,false);
  tick(450);
  voice.guide({ok:false,reasons:["相机向受拍者左侧移动约 30°"]},false,true);
  assert.equal(states.at(-1),"on");
  assert.equal(ready.text,"很好，可以了");
  assert.ok(!ready.cancelled);
  assert.equal(spoken.length,3);
  ready.onend();
  assert.equal(spoken.at(-1).text,phrases.next);
});

test("stopping the camera also discards a queued capture confirmation",t=>{
  const {voice,spoken}=mock(t);
  voice.toggle();
  voice.guide({ok:true},true,false);
  const ready=spoken.at(-1);
  voice.beginCapture();
  voice.captured(true,true,false);
  voice.hush();
  ready.onend();
  assert.equal(spoken.length,2);
  assert.equal(ready.cancelled,true);
});

test("a prompt without a bundled recording is left out where the device has no Mandarin voice, and the others go on",async t=>{
  const {voice,states,samples,tick}=mock(t,{voices:[]});
  voice.toggle();await turn();await turn();await turn();samples[0].onended();
  for(const key of ["slower","left"]) {voice.cue(key);tick(9000);voice.cue(key);await turn();await turn();await turn();tick(9000);}
  assert.equal(samples.length,2);assert.equal(states.at(-1),"on");
});
