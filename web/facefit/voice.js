// Only fixed prompts leave the capture controller. Use local Mandarin voices
// when available, otherwise decode the bundled phrases on the device.
export const phrases = Object.freeze({
  on:"语音提示已开启", face:"请让面部完整入镜", single:"请只保留一张脸", closer:"请靠近一点",
  front:"请移回正面", left:"相机向受拍者左侧移动", right:"相机向受拍者右侧移动",
  up:"请升高相机", down:"请降低相机", light:"请调整光线", focus:"请停稳并对焦",
  faceLeft:"请向左转脸", faceRight:"请向右转脸", faceUp:"请稍微抬头", faceDown:"请稍微低头",
  level:"请竖直握持手机", hold:"请保持稳定", ready:"很好，可以了",
  next:"已收录，请移至下一机位", done:"本组拍摄完成", retry:"未收录，请重拍", check:"请单独拍摄核验照",
  // Said by the device's own Mandarin voice; without one the picture says it.
  slower:"请转慢一点", back:"请离远一点", centre:"请移到画面中间",
});

// Never pass through free text, filenames, pixel data, or face measurements.
export function poseCue(result, stable, quick) {
  if (!result) return null;
  if (result.ok) return stable ? "ready" : "hold";
  const reason=result.reasons?.[0] || "";
  // Camera angles are measured in the subject's frame. When the camera is
  // fixed, rotating the head moves that frame in the opposite direction.
  if (reason.includes("受拍者左侧")) return quick ? "faceRight" : "left";
  if (reason.includes("受拍者右侧")) return quick ? "faceLeft" : "right";
  if (reason.includes("升高相机")) return quick ? "faceDown" : "up";
  if (reason.includes("降低相机")) return quick ? "faceUp" : "down";
  if (reason.includes("多张脸")) return "single";
  if (reason.includes("太小")) return "closer";
  if (reason.includes("竖直")) return "level";
  if (/太暗|过亮|照明|曝光/.test(reason)) return "light";
  if (/模糊|对焦/.test(reason)) return "focus";
  if (/未检测|完整保留|人脸定位/.test(reason)) return "face";
  if (/向正面|调整相机角度/.test(reason)) return "front";
  return null;
}

export function instruction(message,quick) {
  if (!quick) return message;
  const key=poseCue({ok:false,reasons:[message]},false,true);
  if (["faceLeft","faceRight","faceUp","faceDown"].includes(key)) {
    return phrases[key]+(message.match(/约\s*\d+°/)?.[0] || "");
  }
  if (message.includes("向正面移动")) return "角度过大，请将脸稍微转回正面";
  if (message.includes("调整相机角度")) return "面部定位不稳定，请将脸稍微转回正面";
  if (message.includes("再移动几度")) return "与已有照片角度过近，请再转动几度";
  if (message.includes("未检测到人脸")) return "未检测到人脸，请让面部完整入镜并调整光线";
  return message;
}

function localMandarin(env) {
  try {
    if (!env.SpeechSynthesisUtterance) return null;
    const voices=env.speechSynthesis.getVoices().filter(v=>v.localService===true &&
      /^(?:zh|cmn)(?:[-_](?:cmn|Hans|Hant|CN|TW|SG))*$/i.test(v.lang));
    return voices.find(v=>/CN|Hans/i.test(v.lang)) || voices[0] || null;
  } catch { return null; }
}

export function createVoice(status, {
  env=globalThis, load=()=>import("./voice_clips.js?v=front1"), now=()=>performance.now()
}={}) {
  let enabled=false, audible=false, voice=null, context=null, bank=null;
  let current=null, source=null, utterance=null, revision=0, watchdog;
  let prior=null, priorTime=-Infinity, candidate=null, since=0, afterReady=null;
  const buffers=new Map();

  function cancel() {
    revision++;
    clearTimeout(watchdog);
    current=null;
    if (source) {
      try { source.stop(); } catch { /* already ended */ }
      source=null;
    }
    if (utterance) {
      utterance=null;
      try { env.speechSynthesis.cancel(); } catch { /* synthesis unavailable */ }
    }
  }

  function disable(failed=false) {
    cancel();
    enabled=audible=false;
    candidate=prior=voice=afterReady=null; priorTime=-Infinity;
    if (context) {
      try { context.close().catch(()=>{}); } catch { /* already closed */ }
      context=null;
    }
    bank=null; buffers.clear();
    status(failed?"unavailable":"off");
  }

  function started(id) {
    if (id!==revision) return;
    clearTimeout(watchdog);
    watchdog=setTimeout(()=>{ if (id===revision) disable(true); },8000);
    priorTime=now();
    if (!audible) { audible=true; status("on"); }
  }

  function ended(id) {
    if (id!==revision) return;
    revision++;
    clearTimeout(watchdog);
    source=utterance=current=null;
    if (afterReady) {
      const result=afterReady;
      afterReady=null;
      play(result);
    }
  }

  async function clip(key,id) {
    if (id!==revision) return;
    const ctx=context;
    if (!ctx) { disable(true); return; }
    watchdog=setTimeout(()=>{ if (id===revision) disable(true); },6500);
    try {
      if (ctx.state!=="running") await ctx.resume();
      if (id!==revision) return;
      let buffer=buffers.get(key);
      if (!buffer) {
        const {clips}=await (bank??=load());
        if (id!==revision) return;
        if (!clips[key]) { ended(id); return; }
        const bytes=Uint8Array.from(atob(clips[key]),c=>c.charCodeAt(0));
        buffer=await ctx.decodeAudioData(bytes.buffer);
        if (id!==revision) return;
        buffers.set(key,buffer);
      }
      if (ctx.state!=="running") throw Error();
      source=ctx.createBufferSource();
      source.buffer=buffer;
      source.connect(ctx.destination);
      source.onended=()=>ended(id);
      source.start();
      started(id);
    } catch {
      if (id===revision) disable(true);
    }
  }

  function play(key) {
    if (!enabled || !Object.hasOwn(phrases,key)) return;
    cancel();
    const id=revision;
    current=prior=key;
    priorTime=now();
    if (!voice) { clip(key,id); return; }
    const fallback=()=>{
      if (id!==revision) return;
      cancel(); voice=null; current=key;
      clip(key,revision);
    };
    try {
      const u=utterance=new env.SpeechSynthesisUtterance(phrases[key]);
      u.voice=voice; u.lang=voice.lang;
      let begun=false;
      u.onstart=()=>{ begun=true; started(id); };
      u.onend=()=>begun ? ended(id) : fallback();
      u.onerror=fallback;
      watchdog=setTimeout(fallback,2000);
      env.speechSynthesis.speak(u);
    } catch { fallback(); }
  }

  // Called directly from a tap. Never start sound from the camera permission.
  function toggle() {
    if (enabled) { disable(); return; }
    enabled=true; status("pending");
    voice=localMandarin(env);
    try {
      const Audio=env.AudioContext || env.webkitAudioContext;
      context=new Audio();
      context.resume().catch(()=>{});
    } catch { /* A local speech engine can still work. */ }
    play("on");
  }

  function hush() {
    if (enabled && !audible) { disable(); return; }
    cancel();
    candidate=prior=afterReady=null; priorTime=-Infinity;
  }

  function guide(result, stable, quick) { cue(poseCue(result,stable,quick)); }

  // One catalogued prompt at a time, by name: the same pacing whether a pose or a video sweep chose it.
  function cue(key) {
    if (!audible) return;
    const time=now();
    // Announce the transition to green once, in the same update as the frame.
    // No cooldown can swallow it and no guidance can interrupt it.
    if (key==="ready") {
      if (candidate!=="ready" && current!=="ready") play("ready");
      candidate=key;
      return;
    }
    if (candidate!==key) {
      // Stop telling the photographer to move as soon as the pose changes.
      if (current===candidate && current && current!=="ready") cancel();
      candidate=key; since=time;
    }
    if (!key || current || time-since<380) return;
    if (time-priorTime<(key===prior ? 8000 : 2350)) return;
    play(key);
  }

  function beginCapture() {
    if (current!=="ready") hush();
    candidate=null;
  }

  function captured(ok,complete,check) {
    if (!audible) return;
    candidate=null;
    const result=!ok?"retry":complete?"done":check?"check":"next";
    if (current==="ready") afterReady=result;
    else play(result);
  }
  return {toggle, guide, cue, on:()=>enabled, beginCapture, captured, hush, disable:()=>disable()};
}
