// "视频建模": one take, or one file, becomes a model without choosing or approving single photographs.
import {cameraDenied,openCamera,release} from "./camera.js?v=front1";
import {phrases} from "./voice.js?v=front1";
import {aimFor,correction,createGuide} from "./guide.js?v=front1";
import {DENSE,FAST,FINEST,FULLEST,LEAST} from "./sweep.js?v=front1";

// Four times the pixels of full HD where the camera has them: skin and single hairs are finer than HD shows. A camera without them gives what it
// has, and one whose pictures take this device too long is asked for the smaller ones.
const UHD={width:{ideal:3840},height:{ideal:2160},frameRate:{ideal:30}}, HD={width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}};
const FINISH="就用这些角度建模", why=e=>e?.message || "处理失败，请检查浏览器版本和可用内存。";
// Coverage is kept in the camera's frame. A person filming themselves turns the other way.
const PLANS={sweepFullest:FULLEST,sweepFinest:FINEST,sweepDense:DENSE,sweepFast:FAST};
// A phone, or a computer with little memory: there the work is done one thing after the other (fit.js).
const small=()=>!!globalThis.matchMedia?.("(pointer: coarse)")?.matches || globalThis.navigator?.deviceMemory<8;

// A browser short of memory closes the page without a word to it. So the number of photographs in work is noted in the browser while it
// lasts, nothing else, and not while the page is out of sight, where it may be closed for other reasons. A note found on arrival says
// that so many were too many: the next smaller number is set, until another is chosen.
const NOTE="plasticraft.sweep";
export function createMemory(store) {
  const read=()=>{try {return JSON.parse(store?.getItem(NOTE)) || {};} catch {return {};}};
  const write=note=>{try {if(Object.keys(note).length) store?.setItem(NOTE,JSON.stringify(note));else store?.removeItem(NOTE);} catch { /* Then without. */ }};
  const byMost=most=>Object.values(PLANS).find(p=>p.most===most);
  const was=read(), plans=Object.values(PLANS);
  let at=null, fell=null, plan=byMost(was.use) ?? FULLEST;
  if(byMost(was.working)) {fell=byMost(was.working);plan=plans[Math.min(plans.indexOf(fell)+1,plans.length-1)];write({use:plan.most});}
  const save=()=>write({...plan!==FULLEST && {use:plan.most},...at && {working:at.most}});
  return {plan,fell,
    choose(p) {plan=p;at=null;save();},
    begin(p) {at=p;save();},end() {if(at) {at=null;save();}},
    sight(seen,p) {at=seen ? p : null;save();}};
}
const TURN={
  user:{front:"front",right:"faceLeft",left:"faceRight",low:"faceUp",high:"faceDown"},
  environment:{front:"front",right:"right",left:"left",low:"down",high:"up"},
};
const HOW={front:"先看着镜头，让整张脸入镜。",right:"慢慢转，转到只看得见一侧脸为止。",left:"再慢慢转到另一侧。",
  low:"回到正面，稍微抬头露出鼻底。",high:"最后低头，让镜头看到头顶。"};

export function advice(state,facing) {
  const key=TURN[facing==="environment"?"environment":"user"][state.next];
  return state.next ? {key,title:phrases[key],tip:HOW[state.next]} : {key:"done",title:"角度已齐",tip:"正在开始建模。"};
}

// Which way the arrow beside the outline points: a mirror shows a person's left on the left, and a camera that moves to
// someone's right moves to the left as well.
const ARROW={right:180,left:0,low:-90,high:90};

const loadTools=async()=>{
  const [{createEstimator},video,{buildFace}]=await Promise.all([import("./pose.js?v=front1"),import("./video.js?v=front1"),import("./fit.js?v=front1")]);
  return {estimator:await createEstimator({moving:true}),video,buildFace};
};

/** The panel's controller. `page` supplies what it shares with the photograph modes: consent, voice, the preview. */
export function createSweepPanel($,page,tools=loadTools) {
  const memory=createMemory(page.store);
  let phase="idle", token=0, facing="user", plan=memory.plan, media=null, enough=false, ready=null, ok=false, large=false;
  let guide=null, look=null;                          // the outline's judge while filming with it, and what it last said
  const text=(id,v)=>{$(id).textContent=v||"";};
  const video=$("sweepVideo");
  const load=()=>ready??=tools().catch(()=>{
    ready=null;throw Error("无法加载本机识别组件。请确认网络畅通，使用新版 Chrome、Safari 或 Edge 后重试。");
  });

  function notice(message="") {$("sweepNotice").hidden=!message;text("sweepNotice",message);}
  function gauge(state) {
    const side=(id,v,full)=>{$(id).style.width=Math.round(100*Math.min(1,v/full))+"%";};
    side("reachRight",state?.right||0,58);side("reachLeft",state?.left||0,58);
    side("reachLow",-(state?.low||0),11);side("reachHigh",state?.high||0,11);
    // The bars name the subject's own movement, as every instruction does.
    text("sweepCount",state?.count ? "已选 "+state.count+(plan===FAST ? " 个角度" : " / "+plan.most+" 张")+(large ? " · 4K" : "") : "");
  }
  // The outline over the picture, in the picture's own pixels, so that it stays right however the page shows it.
  function outline(width,height,state) {
    $("sweepOutline").hidden=!look;
    if(!look) return;
    const aim=aimFor(width,height), wrong=correction(look), turn=look.begun && !wrong ? ARROW[state?.next] : undefined;
    $("sweepFrame").setAttribute("viewBox",`0 0 ${width} ${height}`);
    $("sweepAim").setAttribute("transform",`translate(${aim.x*width} ${aim.y*height}) scale(${aim.tall*height/100})`);
    $("sweepOutline").setAttribute("data-state",look.begun ? wrong ? "warn" : "film" : look.held>0 ? "good" : "wait");
    const part=look.begun ? state?.progress||0 : look.held;
    $("sweepWait").setAttribute("stroke-dasharray",`${100*part} 100`);
    $("sweepWait").setAttribute("visibility",part>0 ? "visible" : "hidden");
    $("sweepArrow").setAttribute("visibility",turn===undefined ? "hidden" : "visible");
    $("sweepArrow").setAttribute("transform",`rotate(${turn||0})${turn===90 ? " translate(-32 0)" : ""}`);
  }
  function show(next) {
    phase=next;
    const live=phase==="live", busy=phase!=="idle";
    page.busy(busy);
    $("sweepRecord").hidden=live;$("sweepRecord").disabled=busy;
    $("sweepImport").disabled=busy;$("sweepImport").hidden=live;
    $("sweepFinish").hidden=!live;$("sweepFinish").disabled=!ok;
    $("sweepStop").hidden=!busy || phase==="building";
    $("sweepLens").disabled=$("sweepGuide").disabled=busy;
    text("sweepRecord",$("sweepGuide").checked ? "对准后自动录制" : "开始录制");text("sweepFinish",FINISH);
    $("sweepOutline").hidden=true;text("sweepSay","");
    for(const [id,p] of Object.entries(PLANS)) {$(id).disabled=busy;$(id).setAttribute("aria-pressed",String(plan===p));}
    $("sweepLens").setAttribute("aria-pressed",String(facing==="environment"));
    text("sweepLensText",facing==="user" ? "前置自拍" : "后置由他人拍摄");
    video.hidden=!live;$("sweepIdle").hidden=live;
    $("sweepStage").classList.toggle("live",live);
    if(!busy) {
      text("sweepSignal","录一段转头视频，直接得到三维模型");
      const time=plan===FULLEST ? "约 40 秒，两侧都慢慢转到正侧面；精度与 162 张相近，计算时间更长。" : plan===FINEST ? "约 30 秒，越慢越清晰，计算时间约为 81 张的两倍。" : plan===DENSE ? "约 20 秒，越慢越清晰。" : "约 15 秒。";
      text("sweepHint",facing==="user" ? "固定手机，先看镜头，再慢慢向左、向右转头，最后抬头、低头。"+time :
        "请受拍者保持不动，由拍摄者拿着手机绕脸走半圈，再从高处和低处各拍一下。"+time);
      gauge(null);
    }
  }
  function off() {
    release(media);media=null;
    video.srcObject=null;video.classList.toggle("mirrored",false);
  }
  function stop() {token++;off();memory.end();if(phase!=="idle") {page.voice.disable();show("idle");}}

  const rest=()=>{ready?.then(({estimator})=>estimator.close(),()=>{});ready=null;};
  async function build(sweep,buildFace,mine) {
    const state=sweep.state();
    if(!state.ready) throw Error(!state.count ? "没有找到清晰的人脸。请在光线均匀处重拍，让整张脸入镜。" :
      !(Math.max(state.left,state.right)>=LEAST) ? "转头角度不够。请从正面慢慢转向左右两侧，各至少 "+LEAST+"°，再试一次。" :
      "缺少"+(state.right<LEAST?"左转":"右转")+"的画面。两侧都要转到，中间不要跳过。");
    show("building");
    text("sweepSignal","正在生成三维模型…");
    // The faces are found: what found them goes before the heavy part begins, and comes back from the browser's own store when it is needed.
    rest();
    const result=await buildFace([...sweep.frames(),...sweep.beyond.frames()],message=>{if(mine===token) text("sweepHint",message);},false,{lean:small()});
    if(mine!==token) return;
    show("idle");
    await page.present(result,"视频 · ");
  }
  // Every run owns a token. Stopping, leaving or hiding the page takes it away, and a late answer changes nothing.
  async function run(work) {
    if(phase!=="idle") return;
    const mine=++token;
    ok=enough=large=false;guide=look=null;notice();
    show("loading");
    text("sweepSignal","正在准备识别组件…");text("sweepHint","首次使用需下载约 16 MB，之后会快很多。");
    memory.begin(plan);
    try {await work(mine);}
    catch(e) {if(mine===token) {off();show("idle");notice(why(e));}}
    finally {if(phase==="idle") memory.end();}
  }
  const current=mine=>mine===token;

  const record=()=>run(async mine=>{
    const devices=navigator.mediaDevices;
    if(!devices?.getUserMedia || !isSecureContext) throw Error("当前浏览器不支持相机。请使用 HTTPS 并允许相机权限，或导入视频。");
    const loading=load();loading.catch(()=>{});
    let camera;
    try {camera=await openCamera(devices,facing,{active:()=>current(mine),size:plan.close ? UHD : HD});}
    catch(e) {throw Error(cameraDenied(e) ? "相机访问被拒绝，请允许相机权限或导入视频。" : "无法打开相机。请检查设备，或导入视频。");}
    if(!camera) return;
    if(!current(mine)) {release(camera.media);return;}
    media=camera.media;
    const {width=0,height=0}=camera.track.getSettings?.() || {};large=!!plan.close && width*height>7e6;
    camera.track.onended=()=>{if(current(mine)) {stop();notice("相机已断开，请重新录制。");}};
    if(camera.camera.facing) facing=camera.camera.facing;
    video.srcObject=media;video.classList.toggle("mirrored",facing==="user");
    await video.play();
    const {estimator,video:reader,buildFace}=await loading;
    if(!current(mine)) return;
    show("live");
    guide=$("sweepGuide").checked ? createGuide() : null;
    const aim=guide && ((seen,width,height,time)=>{
      look=guide.look(seen,width,height,time);look.size=[width,height];
      return look.keep ? {poor:look.poor} : null;
    });
    const sweep=await reader.watchCamera(video,estimator,{plan,live:()=>current(mine),finished:()=>enough,aim,
      slow:plan.close ? ()=>{large=false;return camera.track.applyConstraints?.(HD).catch(()=>{});} : null,onLook(seen,state) {
      if(guide) outline(...look.size,state);
      if(guide && !look.begun) {                      // not yet: say how to get into the outline
        const [key,title,tip]=correction(look);
        ok=true;$("sweepFinish").disabled=false;text("sweepFinish","直接开始录制");
        text("sweepSignal",title);text("sweepSay",title);text("sweepHint",tip);page.voice.cue(key);
        return;
      }
      if(guide && $("sweepFinish").textContent!==FINISH) {text("sweepFinish",FINISH);page.voice.cue("ready");}
      ok=state.ready;$("sweepFinish").disabled=!ok;
      gauge(state);
      // Every direction is in, but not yet the number of views: keep moving.
      const more=!state.next && !state.complete;
      const next=more ? {key:"done",title:"再慢慢转一遍",tip:"角度已齐，正在补足清晰的画面。"} : advice(state,facing), lost=!seen.ok && !seen.away && !(guide && look.side) && seen.reasons?.[0], wrong=guide && !lost && correction(look);
      text("sweepSignal",lost || wrong?.[1] || next.title);
      text("sweepHint",lost ? "" : wrong?.[2] || next.tip);
      if(guide) text("sweepSay",$("sweepSignal").textContent);
      if(!more || lost || wrong) page.voice.cue(lost ? page.cueFor(seen) : wrong?.[0] || next.key);
    }});
    if(!sweep || !current(mine)) return;
    off();
    await build(sweep,buildFace,mine);
  });

  const read=file=>run(async mine=>{
    const {estimator,video:reader,buildFace}=await load();
    if(!current(mine)) return;
    show("reading");
    text("sweepSignal","正在从视频中挑选清晰的角度…");
    const sweep=await reader.readVideo(file,estimator,{plan,stopped:()=>!current(mine),onLook(done,state) {
      if(!current(mine)) return;
      gauge(state);text("sweepHint","已看完 "+Math.round(100*done)+"%");
    }});
    if(!sweep || !current(mine)) return;
    await build(sweep,buildFace,mine);
  });

  const guess=file=>run(async mine=>{
    const {estimator,video:reader,buildFace}=await load();
    if(!current(mine)) return;
    const frame=await reader.readPhoto(file,estimator,plan);
    if(!current(mine)) return;
    show("building");
    text("sweepSignal","正在按这张照片推测面部形状…");
    const result=await buildFace([frame],message=>{if(current(mine)) text("sweepHint",message);},false);
    if(!current(mine)) return;
    show("idle");
    await page.present(result,"");
  });

  $("sweepRecord").onclick=()=>page.authorize(()=>{if(!page.voice.on()) page.voice.toggle();record();},"允许使用相机");
  $("sweepImport").onclick=()=>page.authorize(()=>$("sweepFile").click(),"选择视频或照片");
  $("sweepFile").onchange=()=>{
    const [file]=$("sweepFile").files;
    $("sweepFile").value="";
    if(file && page.consented()) (/^image\//.test(file.type) ? guess : read)(file);
  };
  $("sweepFinish").onclick=()=>{if(guide && !look?.begun) guide.skip();else {enough=true;$("sweepFinish").disabled=true;}};
  $("sweepGuide").onchange=()=>show(phase);
  $("sweepStop").onclick=stop;
  $("sweepLens").onclick=()=>{facing=facing==="user"?"environment":"user";show("idle");};
  for(const [id,p] of Object.entries(PLANS)) $(id).onclick=()=>{plan=p;memory.choose(p);notice();show("idle");};
  show("idle");
  if(memory.fell) notice("上次用 "+memory.fell.most+" 张时浏览器中途关闭了页面，可能是内存不足，"+(plan===memory.fell ? "请关闭其他页面后重试。" : "已自动改为 "+plan.most+" 张，请重新录制或导入。"));
  // Leaving the page ends filming; reading a file and building carry on.
  return {hide(){if(phase==="live" || phase==="loading" && media) stop();else if(phase!=="idle") memory.sight(false);},
    seen(){if(phase!=="idle") memory.sight(true,plan);},
    stop,active:()=>phase!=="idle",
    close(){stop();rest();}};
}
