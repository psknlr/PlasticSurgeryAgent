// Browser-only capture. JPEG pixels and result blobs stay in memory on this tab.
import { createVoice, instruction, phrases, poseCue } from "./voice.js?v=front1";
import { cameraDenied, openCamera, release } from "./camera.js?v=front1";
import { createSweepPanel } from "./sweep_panel.js?v=front1";

const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value || ""; };
const rings = {low:"低位", level:"平视", high:"高位", holdout:"核验"};
const checks = {front:"正面", oblique:"左斜面", side:"右侧面"};
const error = e => e?.message || "处理失败，请检查浏览器版本和可用内存。";

export function label(t) {
  if (t.role === "holdout") return "核验 · " + checks[t.view];
  if (t.ring !== "quick") return rings[t.ring] + " " + Number(t.id.split("-")[1]) + " 号位";
  if (!t.yaw) return t.pitch < 0 ? "抬头" : t.pitch > 0 ? "低头" : "正面";
  return t.yaw < 0 ? "左转" : "右转";
}

export function angle(n, vertical = false) {
  if (!Number.isFinite(n)) return "—";
  const v = Math.round(Math.abs(n));
  if (!v) return vertical ? "平视" : "正面";
  return (vertical ? (n > 0 ? "上" : "下") : (n > 0 ? "左" : "右")) + v + "°";
}

export function turn(t) {
  if (t.yaw) return t.yaw<0 ? phrases.faceLeft : phrases.faceRight;
  if (t.pitch) return t.pitch<0 ? phrases.faceUp : phrases.faceDown;
  return "请正对镜头";
}

export function chooseNext(state, previous = -1) {
  const back = state.targets.flatMap((t,i) => t.ring === "level" ? [i] : []);
  const order = state.targets.map((t,i) => t.ring === "level" ? back.pop() : i);
  const start = order.indexOf(previous);
  for (let k = 1; k <= order.length; k++) {
    const i = order[(start + k) % order.length];
    if (!state.shots[state.targets[i].id]) return i;
  }
  return Math.max(0,previous);
}

export function settle(samples, result, time) {
  if (!result?.ok || ![result.yaw,result.pitch,result.roll,time].every(Number.isFinite)) return [];
  const point = {yaw:result.yaw, pitch:result.pitch, roll:result.roll, time};
  const elapsed = time - samples.at(-1)?.time;
  if (!Number.isFinite(elapsed) || elapsed <= 0 || elapsed > 1600) return [point];
  const fresh = [...samples,point].filter(p => time - p.time <= 2600);
  for (const key of ["yaw","pitch","roll"]) {
    const a = fresh.map(p => p[key]);
    if (Math.max(...a) - Math.min(...a) > 3) return [point];
  }
  return fresh;
}

export const steady = samples => samples.length >= 3 && samples.at(-1).time - samples[0].time >= 500;

// The shutter fires by itself once the angle has been right and still for half a second (steady),
// unless the person turned it off, the slot already has a photograph (only a tap replaces one), the
// last shot was moments ago, or two automatic tries at this slot have just failed: then a tap is asked.
export const TRIES = 2;
export const autoShot = ({on, samples, now, cooldown, saved, misses}) =>
  !!on && !saved && misses < TRIES && now >= cooldown && steady(samples);

// Draw the public canonical mesh only, at the current target camera orientation.
// Camera pose is the inverse of the head turn shown in quick mode.
function drawTarget(mesh, t) {
  const canvas = $("head"), w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(2, devicePixelRatio || 1);
  canvas.width = w * scale; canvas.height = h * scale;
  const ctx = canvas.getContext("2d"); ctx.scale(scale,scale);
  const radius = Math.min(h * .35, w * .35);
  ctx.translate(w/2, h/2);
  ctx.strokeStyle = "#a4fae00e"; ctx.lineWidth = 1;
  for (let k = -18; k <= 18; k++) {
    ctx.beginPath(); ctx.moveTo(k*32,-h); ctx.lineTo(k*32,h);
    ctx.moveTo(-w,k*32); ctx.lineTo(w,k*32); ctx.stroke();
  }
  ctx.setLineDash([2,7]); ctx.strokeStyle = "#befee850";
  ctx.beginPath(); ctx.arc(0,0,1.14*radius,0,2*Math.PI); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = "#9fe7d1b0"; ctx.lineWidth = 1.8;
  for (const x of [-1,1]) for (const y of [-1,1]) {
    ctx.beginPath(); ctx.moveTo(x*radius*.8,y*radius*.88); ctx.lineTo(x*radius*.8,y*radius*1.02);
    ctx.lineTo(x*radius*.66,y*radius*1.02); ctx.stroke();
  }
  if (!mesh) {
    ctx.fillStyle="#d6fff0"; ctx.textAlign="center"; ctx.font="14px system-ui";
    ctx.fillText("拍摄时让脸部完整入镜",0,0); return;
  }
  const a = t.yaw*Math.PI/180, b = t.pitch*Math.PI/180, ca=Math.cos(a), sa=Math.sin(a), cb=Math.cos(b), sb=Math.sin(b);
  const pts = mesh.positions.map(([x,y,z]) => {
    const depth = sa*x + ca*(z-3);
    return [ca*x-sa*(z-3), y*cb-sb*depth,depth*cb+y*sb];
  });
  const middle = axis => (Math.max(...pts.map(p=>p[axis]))+Math.min(...pts.map(p=>p[axis])))/2;
  const ox=middle(0), oy=middle(1);
  const all = pts.map(([x,y,z]) => [(x-ox)*radius/9.8,(oy-y)*radius/9.8,z*radius/9.8]);
  const triangles = mesh.triangles.map(ids => ids.map(i=>all[i]));
  const depth = t => t.reduce((sum,p)=>sum+p[2],0);
  triangles.sort((a,b)=>depth(a)-depth(b));
  for (const [v,u,r] of triangles) {
    const [x,y,z] = u.map((s,i)=>s-v[i]), [X,Y,Z] = r.map((s,i)=>s-v[i]);
    const nx=y*Z-z*Y, ny=z*X-x*Z, nz=x*Y-y*X;
    if (nz >= 0) continue;
    const s = Math.max(0,(.5*nx+.57*ny-.65*nz)/Math.hypot(nx,ny,nz));
    ctx.fillStyle = "rgb(" + [21+46*s,60+103*s,61+86*s].map(Math.round) + ")";
    ctx.lineWidth = .58; ctx.strokeStyle = "#9ef3d8a8"; ctx.beginPath();
    ctx.moveTo(v[0],v[1]); ctx.lineTo(u[0],u[1]); ctx.lineTo(r[0],r[1]); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  ctx.fillStyle = "#e0ffed";
  for (const i of [33,263,1,61,291,152,10]) {
    const [x,y,z] = all[i]; if (z<0) continue;
    ctx.beginPath(); ctx.arc(x,y,2.1,0,2*Math.PI); ctx.fill();
  }
}

async function jpeg(img, min, max = 4032) {
  const w=img.videoWidth || img.width, h=img.videoHeight || img.height;
  if (!w || !h) throw Error("无法读取画面，请让相机完成对焦。");
  const c=document.createElement("canvas"), factor=Math.min(max/Math.max(w,h),1);
  c.width=Math.round(w*factor); c.height=Math.round(h*factor);
  try {
    if (Math.min(c.width,c.height) < min) throw Error("短边不足 " + min + " 像素，请导入更清晰的原图。");
    const g=c.getContext("2d", {alpha:false});
    g.imageSmoothingQuality="high"; g.drawImage(img,0,0,c.width,c.height);
    const blob=await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",min ? .96 : .87));
    if (!blob || blob.type !== "image/jpeg") throw Error("浏览器无法转换这张照片。");
    return blob;
  } finally { c.width=c.height=0; }
}

async function photo(file,min) {
  if (file.size > 40 * 1024 ** 2) throw Error("单张超过 40 MB，请选择较小的原图。");
  let bitmap;
  try { bitmap = await createImageBitmap(file, {imageOrientation:"from-image"}); }
  catch { throw Error("无法解码照片，请改用 JPEG 或 PNG。"); }
  try { return await jpeg(bitmap,min); }
  finally { bitmap.close(); }
}

// Only public replay thumbnails use the 2x display size. User imports always
// go through photo(), which checks their native dimensions before encoding.
async function demoPhoto(row,min) {
  if (row?.role!=="capture" || !row.ok || typeof row.data!=="string") throw Error("示例帧不可用");
  const data=Uint8Array.from(atob(row.data),c=>c.charCodeAt(0));
  const bitmap=await createImageBitmap(new Blob([data],{type:"image/jpeg"}));
  const canvas=document.createElement("canvas");
  try {
    if (bitmap.width!==378 || bitmap.height!==504) throw Error("示例帧尺寸不匹配");
    canvas.width=2*bitmap.width; canvas.height=2*bitmap.height;
    const ctx=canvas.getContext("2d",{alpha:false});
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return await jpeg(canvas,min);
  } finally { bitmap.close(); canvas.width=canvas.height=0; }
}

export function main(createSession, sweepTools) {
  let app=createSession("quick"), state=app.state(), index=0, mesh=null;
  let sampleMode=false, consent=false, waiting=false, busy=false, cancel=false, selected=false, sessionOpen=true;
  let epoch=0, stream=null, timer, history=[], cooldown=0, last=null, result=null, dispose=null;
  // Automatic capture is on unless the person turns it off; misses counts failed automatic tries at this slot.
  let automatic=true, misses=0;
  // Whether the detector has answered in this session: its first load takes a moment, later frames do not.
  let seen=false;
  // The page opens on the video tab; the two photograph modes keep their session underneath it.
  let filming=true, sweepBusy=false;
  const video=$("video"), dialog=$("confirm");
  let preference="user", camera=null, changing=false;
  const shotCameras=new Map();
  const pinned=()=>state.mode==="full" ? shotCameras.values().next().value : null;
  const lensName=side=>side==="user" ? "前置" : side==="environment" ? "后置" : "系统";
  const locked=()=>busy || waiting || sweepBusy || dialog.open;
  const active=()=>state.targets[index];
  const minSide=()=>state.mode === "quick" ? 540 : 960;
  const saved=()=>state.shots[active().id];
  // Keep internal camera coordinates unchanged for export. Quick mode displays
  // the subject's own motion in every diagram, instruction and angle readout.
  const displayed=degrees=>state.mode==="quick" && Number.isFinite(degrees) ? -degrees : degrees;

  const voice=createVoice(mode=>{
    const button=$("voice"), on=mode==="on", pending=mode==="pending";
    button.setAttribute("aria-pressed",String(on));
    button.setAttribute("aria-busy",String(pending));
    button.title=on || pending ? "关闭语音提示" : "点击试听并开启中文拍摄提示";
    text("voiceText",on ? "语音已开" : pending ? "试听中…" : "语音提示");
    $("voiceStatus").hidden=mode!=="unavailable";
    text("voiceStatus",mode==="unavailable" ? "语音未能播放。请按文字提示拍摄，也可点击语音提示重试。" : "");
  });
  $("voice").onclick=voice.toggle;

  function ask(title,description,cta,run,authorization=false) {
    if (locked()) return;
    stop();
    text("question",title); text("explanation",description); text("yes",cta);
    $("consent").hidden=!authorization; $("agree").checked=false;
    $("yes").disabled=authorization;
    $("agree").onchange=()=>{ $("yes").disabled=!$("agree").checked; };
    $("no").onclick=()=>dialog.close();
    $("yes").onclick=()=>{
      if (authorization && !$("agree").checked) return;
      if (authorization) consent=true;
      dialog.close(); run();
    };
    dialog.showModal();
  }

  function authorize(action,label) {
    if (consent) { action(); return; }
    ask("使用面部照片前","照片、视频和模型仅在本页处理，不上传到服务器，也不保存录像。刷新或关闭页面会清空进度，请及时保存需要的结果。",label,action,true);
  }

  function notice(value="",good=false) {
    $("notice").hidden=!value; text("notice",value); $("notice").classList.toggle("good",good);
  }

  function progress(msg="") {
    $("progress").hidden=!msg; text("progress",msg);
  }

  function clearLink(id) {
    const el=$(id);
    if (el.hasAttribute("href")) URL.revokeObjectURL(el.href);
    el.removeAttribute("href");
  }

  function back() {
    dispose?.(); dispose=null;
    $("model").replaceChildren(); $("review").hidden=true; $("tabs").hidden=false;
    $("captureArea").hidden=filming; $("sweepArea").hidden=!filming;
    if (!filming) drawTarget(mesh,active());
  }

  function invalidate() {
    result=null; clearLink("save"); clearLink("saveZip"); $("saveZip").hidden=true;
    progress();
  }

  // To and from the video tab nothing is cleared: photographs already taken wait in their own tab.
  function film(on) {
    if (locked() || filming===on) return;
    filming=on; voice.disable(); stop(); back(); render();
  }

  function switchMode(mode) {
    if (locked()) return;
    const change=()=>{
      stop(); app.close(); consent=false; sampleMode=false;
      shotCameras.clear();
      if (mode!==state.mode) preference=mode==="quick" ? "user" : "environment";
      invalidate(); $("errors").hidden=true; $("errorList").replaceChildren(); notice();
      app=createSession(mode); state=app.state(); index=0; selected=false; misses=0; seen=false; render();
    };
    if (!Object.keys(state.shots).length || sampleMode) return change();
    ask("清空当前照片？","继续将清空本页的照片和模型。已下载到设备的文件不会删除。","确认清空",change);
  }

  function controls() {
    const disabled=busy || waiting;
    const pin=pinned(), selectedLens=camera ? camera.facing : preference;
    $("lensBar").hidden=sampleMode;
    $("lensLock").hidden=!pin;
    text("lensState",waiting ? (changing ? "切换中…" : "开启中…") : pin ? "本组已锁定" : stream ? "切换镜头" : "选择镜头");
    for (const [id,lens] of [["frontLens","user"],["rearLens","environment"]]) {
      $(id).setAttribute("aria-pressed",String(selectedLens===lens));
      $(id).disabled=disabled || sampleMode || !!pin;
    }
    $("sweep").disabled=disabled || sweepBusy;
    for (const id of ["quick","full","import","remove"]) $(id).disabled=disabled || sweepBusy;
    $("reset").hidden=filming;
    $("reset").disabled=disabled || (!consent && !sampleMode && !Object.keys(state.shots).length);
    $("voice").hidden=sampleMode;
    $("sample").disabled=disabled;
    $("sample").hidden=state.mode!=="quick" || !!stream || !!(Object.keys(state.shots).length && !sampleMode);
    text("sample", sampleMode ? "退出试建" : "用公开头模试建");
    $("import").disabled=disabled || sampleMode;
    $("remove").disabled=disabled || sampleMode;
    $("capture").disabled=disabled || sampleMode || !!stream && video.readyState<2;
    text("cameraLabel",waiting ? (changing ? "切换中…" : "开启中…") : !stream ? "开启相机" : saved() ? "重拍此张" : steady(history) ? "拍摄" : "手动试拍");
    $("stop").hidden=!stream && !waiting; $("stop").disabled=busy;
    $("remove").hidden=!saved() || !!stream;
    $("toggle").hidden=!stream; $("auto").disabled=disabled; $("auto").checked=automatic;
    $("quality").hidden=!stream;
    $("usePrior").disabled=disabled;
    $("build").disabled=disabled || !state.ready;
    text("build",result ? "查看三维模型" : "生成三维模型");
    $("archive").disabled=disabled || !state.exportReady;
    $("importHint").hidden=!!stream;
    text("importHint",sampleMode ? "试建期间仅使用公开头模" : saved() ? "点选机位，可重拍或替换" : state.mode === "full" ? "单张按机位导入，多选仅匹配拟合照" : "可一次多选，按拍摄角度自动归位");
    for (const btn of $("targets").querySelectorAll("button")) btn.disabled=disabled;
  }

  function mark(el,yaw) {
    const a=yaw*Math.PI/180, x=113+98*Math.sin(a), y=22+98*Math.cos(a);
    el.setAttribute("cx",x); el.setAttribute("cy",y); return [x,y];
  }

  function box() {
    const el=$("box"), b=last?.face_box;
    el.hidden=!stream || !b || !video.videoWidth;
    if (el.hidden) return;
    const w=video.clientWidth,h=video.clientHeight,k=Math.min(w/video.videoWidth,h/video.videoHeight);
    const W=video.videoWidth*k, H=video.videoHeight*k;
    // Mirror the overlay with the preview, leaving raw image pixels and pose signs alone.
    const x=camera?.facing==="user" ? 1-b[0]-b[2] : b[0];
    Object.assign(el.style,{left:((w-W)/2+x*W)+"px",top:((h-H)/2+b[1]*H)+"px",width:b[2]*W+"px",height:b[3]*H+"px"});
    el.classList.toggle("good",last.ok && steady(history));
  }

  function updatePose(r) {
    last=r; const hold=steady(history), t=active(), obs=r || (!stream && saved()), quick=state.mode==="quick";
    text("yaw",angle(displayed(obs?.yaw))); text("pitch",angle(displayed(obs?.pitch),true));
    const valid=Number.isFinite(obs?.yaw);
    $("now").setAttribute("visibility",valid ? "visible" : "hidden");
    if (valid) mark($("now"),displayed(obs.yaw));
    $("quality").querySelectorAll("i").forEach((dot,i)=>dot.classList.toggle("on",hold || i<Math.min(2,history.length)));
    $("quality").classList.toggle("aligned",hold);
    $("stage").classList.toggle("aligned",hold);
    box();
    let title,tip;
    if (stream) {
      const armed=automatic && !saved() && misses<TRIES;
      title=!r ? "正在分析相机画面…" : !r.ok ? instruction(r.reasons?.[0] || "请调整机位",quick) : hold ? phrases.ready : "请保持稳定";
      tip=!r ? (seen ? "" : "首次使用需加载检测模型，请稍候。") :
        hold ? (armed ? "即将自动拍摄，请保持不动。" : saved() ? "此机位已有照片，点击「重拍此张」替换。" :
          automatic ? "自动拍摄未通过，请按提示调整后点击拍摄。" : "请保持不动，点击拍摄。") :
        r.ok ? (armed ? "角度已对准，保持不动即自动拍摄。" : "已到目标角度，请保持不动，等待绿框。") :
        r.reasons?.slice(1).map(s=>instruction(s,quick)).join(" · ") || (quick ? "以自己的左右为准，保持手机位置不变。" : "请保持头部不动，由拍摄者移动相机。");
    } else if (saved()) {
      title="已采集 · " + label(t);
      tip="估计方位 " + angle(displayed(saved().yaw)) + " ／ " + angle(displayed(saved().pitch),true) + "。可选择其他机位，或替换此张。";
    } else {
      title=quick ? turn(t)+(t.yaw || t.pitch ? "约 "+Math.abs(Math.round(t.yaw || t.pitch))+"°" : "") :
        t.role === "holdout" ? "单独拍摄" + checks[t.view] + "核验照" :
        "相机移至受拍者" + (t.yaw < 0 ? "右侧 " : "左侧 ") + Math.abs(Math.round(t.yaw)) + "°";
      tip=t.role === "holdout" ? "选择对应机位逐张导入。核验照不能复用拟合照。" :
        quick ? "距离约 45–70 厘米。固定手机，按自己的左右方向转脸。" :
        "距离约 45–70 厘米。头部和标定卡保持不动，移动相机。";
    }
    if (sampleMode) {
      title="公开头模试建";
      tip="本机使用公开头部扫描的五张渲染缩略图试建。放大仅用于演示，不增加照片细节。头模：Infinite, 3D Head Scan，Lee Perry-Smith / Infinite Realities，CC BY 3.0（creativecommons.org/licenses/by/3.0），经渲染与缩小。";
    }
    text("signal",title); text("hint",tip);
    controls();
  }

  function render() {
    const t=active(), count=Object.keys(state.shots).length, quick=state.mode==="quick";
    $("sweep").setAttribute("aria-pressed",String(filming));
    $("quick").setAttribute("aria-pressed",String(!filming && quick));
    $("full").setAttribute("aria-pressed",String(!filming && !quick));
    text("count",count+" / "+state.targets.length+" 张");
    $("bar").style.width=100*count/state.targets.length+"%";
    $("workstation").hidden=quick;
    text("modeGuide",filming ? "录一段转头视频，或导入已有视频，自动选帧并建模。" : quick ? "固定手机，按自己的左右方向转脸。绿框出现时保持不动。" : "头部、标定卡与检验条保持不动，由拍摄者移动相机。");
    text("order",quick ? "先拍正面，再向自己的左、右两侧各转脸约 30°，至少 3 张。可继续补拍至 9 张。" :
      "头部、标定卡与检验条保持不动，移动相机。低位从 1 到 12，平视反向，高位再从 1 到 12。另拍 3 张核验照。");
    text("poseTitle",quick ? "面部朝向" : "相机方位");
    text("poseNote",quick ? "以自己的左右为准" : "以受拍者左右为准");
    text("vertical",quick ? "俯仰" : "高度");
    text("arcRight",quick ? "右转" : "右侧"); text("arcLeft",quick ? "左转" : "左侧");
    $("arc").setAttribute("aria-label",(quick?"面部朝向":"相机方位")+"示意图，外圈为目标，橙点为实时方位");
    text("required",sampleMode && state.ready ? "公开头模示例。退出试建后可使用自己的照片。" : !count ? "常规预览没有长度标定，请勿用于医学测量。" : state.ready ? "可以生成无尺度外观模型。点选机位可查看或重拍。" : state.reasons.join(" · ") || "待补齐有效机位");
    text("zipHint",state.exportReady ? "可导出全部照片与采集清单。请私密保管。" : state.exportReasons?.join(" · "));
    const gaps=state.profiles || [];
    const lowCount=Object.keys(state.shots).filter(k=>k.startsWith("low-")).length;
    const showGaps=!quick && gaps.length>0 && (lowCount>=9 || count>=12);
    $("profileHint").hidden=quick;
    text("profileHint",showGaps
      ? "鼻尖视角可能不足。建议补拍低位"+gaps.map(g=>g.label).join("、")+"，镜头比平视低约 16°，侧向约 78°。仅为角度估计，最终以工作站检查为准。"
      : "鼻尖复核需要两侧低位侧面照。尽量拍齐低位 1 号和 12 号位，保持鼻尖轮廓清晰。");
    $("profileHint").classList.toggle("attention",showGaps);
    text("current",quick ? "目标 · "+label(t) : label(t));
    text("angle",quick ? Math.abs(Math.round(t.yaw || t.pitch))+"°" : angle(t.yaw)+" ／ "+angle(t.pitch,true));
    text("targetYaw",angle(displayed(t.yaw))); text("targetPitch",angle(displayed(t.pitch),true));
    $("targets").replaceChildren(); $("dots").replaceChildren();
    for (const ring of new Set(state.targets.map(x=>x.ring))) {
      const row=document.createElement("div");
      row.className="slots"+(ring==="quick" ? " quick" : ring==="holdout" ? " checks" : "");
      if (quick) $("targets").append(row);
      else {
        const group=document.createElement("div"); group.className="lane";
        group.append(rings[ring],row); $("targets").append(group);
      }
      let pos=0;
      state.targets.forEach((x,i)=>{
        if (x.ring!==ring) return;
        const done=!!state.shots[x.id], btn=document.createElement("button"); pos++;
        const desc=label(x)+" "+angle(displayed(x.yaw))+" "+angle(displayed(x.pitch),true)+(done ? " 已采集" : " 待采集");
        btn.title=desc; btn.setAttribute("aria-label",desc); btn.classList.toggle("saved",done);
        if (i===index) btn.setAttribute("aria-current","step");
        btn.dataset.slot=x.id;
        btn.textContent=quick ? label(x) : ring==="holdout" ? checks[x.view] : String(pos);
        if (quick) {
          const sub=document.createElement("small");
          sub.textContent=Math.round(Math.abs(x.yaw || x.pitch))+"°";
          btn.append(sub);
        }
        btn.onclick=()=>{ if (!locked()) { reset(); index=i; selected=true; misses=0; notice(); render(); schedule(); } };
        row.append(btn);
        if (ring === t.ring) {
          const dot=document.createElementNS("http://www.w3.org/2000/svg","circle");
          mark(dot,displayed(x.yaw)); dot.setAttribute("r","3"); dot.setAttribute("fill",done ? "#11816a" : "#b6c9c1");
          $("dots").append(dot);
        }
      });
    }
    const [x,y]=mark($("goal"),displayed(t.yaw));
    $("ray").setAttribute("x2",x); $("ray").setAttribute("y2",y);
    const still=$("still");
    if (still.hasAttribute("src")) { URL.revokeObjectURL(still.src); still.removeAttribute("src"); }
    still.hidden=!!stream || !saved();
    if (!still.hidden) still.src=URL.createObjectURL(saved().blob);
    video.hidden=!stream;
    $("head").hidden=!!stream || !still.hidden;
    if (!filming && !$("head").hidden) drawTarget(mesh,t);
    $("stage").classList.toggle("live",!!stream);
    text("mode",stream ? (camera?.facing==="user" ? "前置 · 镜像预览" : lensName(camera?.facing)+"相机") : saved() ? "本机照片" : "角度示意");
    text("pixel",stream ? video.videoWidth+" × "+video.videoHeight : saved() ? saved().width+" × "+saved().height : "");
    updatePose(null);
  }

  function reset(shooting=false) {
    epoch++; clearTimeout(timer); history=[]; last=null;
    if (shooting) voice.beginCapture(); else voice.hush();
  }

  function detach() {
    const previous=stream; stream=camera=null;
    release(previous);
    video.srcObject=null;
    video.classList.toggle("mirrored",false);
  }

  function stop(shooting=false) {
    reset(shooting);
    waiting=changing=false;
    detach();
    if (sessionOpen) render();
  }

  function schedule(delay=0) {
    clearTimeout(timer);
    if (stream && !locked() && !document.hidden) timer=setTimeout(preview,delay);
  }

  function chooseLens(side) {
    if (locked() || pinned() || sampleMode || camera?.facing===side) return;
    if (stream) return start(side);
    preference=side;
    notice(); controls();
  }
  $("frontLens").onclick=()=>chooseLens("user");
  $("rearLens").onclick=()=>chooseLens("environment");

  async function start(side=preference) {
    if (locked() || !consent || sampleMode || !sessionOpen || document.hidden) return;
    const devices=navigator.mediaDevices;
    if (!devices?.getUserMedia || !isSecureContext) {
      notice("当前浏览器不支持相机。请使用 HTTPS 并允许相机权限，或直接导入照片。"); return;
    }
    const previous=camera;
    // A new framing starts with no stable samples: the shutter waits for half a second of it.
    reset(); notice(); waiting=true; changing=!!previous; misses=0;
    // Release first: many mobile devices cannot use both cameras concurrently.
    detach(); render();
    const token=epoch, active=()=>token===epoch && sessionOpen && !document.hidden;
    async function connect(target,prior,pin) {
      const acquired=await openCamera(devices,target,{previous:prior,pin,active});
      if (!acquired) return false;
      const {media,track}=acquired;
      if (!active()) { release(media); return false; }
      stream=media; camera=acquired.camera;
      track.onended=()=>{ if (stream===media) { stop(); notice("相机已断开，请重新开启。"); } };
      video.classList.toggle("mirrored",camera.facing==="user");
      video.srcObject=media; video.hidden=false;
      await video.play();
      if (!active()) return false;
      if (track.readyState==="ended") throw Error("相机已断开");
      preference=camera.facing || target;
      render();
      return true;
    }
    try {
      if (!await connect(side,previous,pinned())) return;
      if (!camera.facing) notice("浏览器未提供镜头方向，正在使用系统相机。请确认取景。");
      else if (camera.facing!==side) notice(lensName(side)+"镜头不可用，已打开"+lensName(camera.facing)+"相机。");
      else if (previous) notice("已切换到"+lensName(side)+"相机。已拍照片保留，请重新对准。",true);
    } catch (e) {
      if (!active()) return;
      detach();
      if (previous && !cameraDenied(e)) {
        try {
          if (await connect(preference,null,previous))
            notice(lensName(side)+"镜头不可用，已恢复原相机。请确认取景后再拍摄。");
          return;
        } catch {
          if (!active()) return;
        }
      }
      stop();
      notice(cameraDenied(e) ? "相机访问被拒绝，请允许相机权限或直接导入照片。" :
        pinned() ? "原镜头不可用，请重新连接同一镜头。已拍照片仍保留。" :
        "无法打开相机。请检查设备或选择其他镜头，也可导入照片。");
    } finally {
      if (token===epoch) {
        waiting=changing=false;
        if (!active()) stop();
        else { controls(); schedule(); }
      }
    }
  }

  async function preview() {
    if (!stream || locked() || document.hidden) return;
    const token=epoch, sampled=performance.now();
    try {
      const data=await jpeg(video,0,1080);
      if (token!==epoch) return;
      const r=await app.inspect(data,active().id,{save:false,auto:false});
      if (token!==epoch) return;
      seen=true;
      const now=performance.now();
      history=now-sampled < 1400 ? settle(history,r,sampled) : [];
      updatePose(r);
      if (!document.hidden) voice.guide(r,steady(history),state.mode==="quick");
      if (autoShot({on:automatic,samples:history,now,cooldown,saved:!!saved(),misses})) {
        await take(undefined,photo,true); return;
      }
      schedule(Math.max(85,260-(now-sampled)));
    } catch (e) {
      if (token===epoch) { stop(); notice(error(e)); }
    }
  }

  async function snapshot() {
    if (window.ImageCapture) {
      let file;
      try { file=await new ImageCapture(stream.getVideoTracks()[0]).takePhoto(); }
      catch { /* video frame fallback */ }
      if (file) return photo(file,minSide());
    }
    return jpeg(video,minSide());
  }

  // A quick flash of the preview (and a tick on phones that vibrate) says a photograph was taken by itself.
  function flash() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    $("stage").animate?.([{filter:"brightness(1.8)"},{filter:"none"}],{duration:260,easing:"ease-out"});
    navigator.vibrate?.(35);
  }

  async function take(files,decode=photo,byItself=false) {
    if (locked() || (!stream && !files?.length)) return;
    const liveCamera=files ? null : camera;
    reset(!files); busy=true; cancel=false;
    const token=epoch, id=active().id, batch=files?.length>1;
    const auto=!!files && (batch || (state.mode === "quick" && !selected && !saved()));
    const list=files || [null], failures=[];
    let accepted=0;
    $("errors").hidden=true; $("errorList").replaceChildren(); $("cancel").hidden=!batch;
    notice(); controls();
    try {
      for (let i=0;i<list.length;i++) {
        if (cancel || token!==epoch) break;
        const item=list[i];
        notice(batch ? "正在核验第 " + (i+1) + " / " + list.length + " 张。已收录 " + accepted + " 张。" : "正在本机核验照片…");
        try {
          const bytes=await (item ? decode(item,minSide()) : snapshot());
          if (token!==epoch || cancel) break;
          const result=await app.inspect(bytes,id,{save:true,auto});
          if (!result.ok) throw Error(result.reasons?.map(s=>instruction(s,state.mode==="quick")).join(" · ") || "未满足当前机位条件，请重新拍摄。");
          accepted++;
          if (state.mode==="full") {
            if (liveCamera) shotCameras.set(result.id,liveCamera);
            else shotCameras.delete(result.id);
          }
          invalidate();
          state=app.state();
          const matched=state.targets.findIndex(t=>t.id===result.id);
          index=chooseNext(state,matched < 0 ? index : matched);
          selected=false; misses=0;
        } catch(e) {
          failures.push((batch ? "第 "+(i+1)+" 张　" : "")+error(e));
          if (byItself) misses++;
        }
        if (batch) await new Promise(resolve=>setTimeout(resolve,0));
      }
      if (!sessionOpen) return;
      if (byItself && accepted) flash();
      const announce=!files && stream && token===epoch && !document.hidden;
      if (saved()) stop(announce);
      render();
      if (announce) voice.captured(accepted>0,!!saved(),active().role==="holdout");
      if (batch) {
        notice((cancel||token!==epoch && accepted+failures.length<list.length ? "导入已停止。" : "")+"已收录 "+accepted+" 张，未收录 "+failures.length+" 张。",!!accepted);
        $("errors").hidden=!failures.length; $("errors").open=!accepted;
        text("errorTitle","查看未收录原因");
        for (const msg of failures) {
          const li=document.createElement("li"); li.textContent=msg; $("errorList").append(li);
        }
      } else if (failures.length) notice("未保存。" + failures[0] + (byItself && misses>=TRIES ? " 此机位暂停自动拍摄，调整后请点击拍摄。" : ""));
      else if (accepted) notice(state.ready ? "照片已收录，可生成预览或继续采集。" : "照片已收录，请移至下一机位。",true);
      else notice("本次采集已取消。");
    } finally {
      busy=false; $("cancel").hidden=true; cooldown=performance.now()+1500;
      controls(); schedule(350);
    }
  }

  // The one preview, for a set of photographs and for a video.
  async function present({glb,stats},origin="") {
    if (!sessionOpen) return;
    clearLink("save");
    $("save").href=URL.createObjectURL(glb);
    text("details",stats.single ? "单张照片 · 立体形状是按统计规律推测的，不是测量结果，侧面和鼻梁高度误差较大。录一段转头视频可得到按本人画面测得的形状。" :
      origin+stats.views+(filming ? " 个角度 · " : " 张拟合照 · ")+
      (stats.refined ? "已按皮肤细节校正，"+Math.round(100*stats.supported)+"% 的表面有多角度依据" :
        "仅按面部特征点拟合，形状较粗略，建议补充角度后重建")+
      (stats.thinned ? " · 本机内存不足，已自动减少照片" : "")+(stats.hair ? " · 含头发" : "")+
      (stats.usedPrior?" · 已应用统计先验":stats.priorRequested?" · 统计先验未采用":"")+(stats.experiment?"":" · 形变模型未加载"));
    $("tabs").hidden=true; $("captureArea").hidden=$("sweepArea").hidden=true; $("review").hidden=false;
    $("review").scrollIntoView?.({block:"start"});
    $("modelError").hidden=true; $("back").disabled=true;
    try {
      const {showModel}=await import("./viewer.js?v=front1");
      dispose=await showModel($("model"),glb,stats);
    } catch {
      text("modelError","无法在本机渲染。请使用支持 WebGL 2 的浏览器，或下载 GLB 查看。");
      $("modelError").hidden=false;
    } finally { $("back").disabled=false; }
  }

  async function build(archive=false) {
    if (locked() || (archive ? !state.exportReady : !state.ready)) return;
    stop(); busy=true; controls(); notice();
    progress(archive ? "正在打包本机照片…" : "正在生成面部模型…");
    try {
      if (archive) {
        const zip=await app.archive(progress);
        if (!sessionOpen) return;
        clearLink("saveZip");
        $("saveZip").href=URL.createObjectURL(zip);
        $("saveZip").hidden=false;
        progress("采集包已就绪。请点击「保存采集包」，文件含个人照片。");
      } else {
        if (!result) {
          result=await app.build(progress,$("usePrior").checked);
          if (!sessionOpen) return;
        }
        await present(result,sampleMode ? "公开头模（Lee Perry-Smith，CC BY 3.0）· 缩略图体验 · " : "");
        progress();
      }
    } catch(e) { progress(error(e)); }
    finally { busy=false; controls(); }
  }

  async function sample() {
    if (locked() || stream || state.mode!=="quick") return;
    if (sampleMode) { switchMode("quick"); return; }
    if (Object.keys(state.shots).length) return;
    voice.hush(); sampleMode=true; busy=true; controls(); updatePose(null);
    notice("正在加载公开头模缩略图…");
    try {
      const response=await fetch(new URL("./sample-views.json",import.meta.url),
        {mode:"same-origin",redirect:"error",credentials:"omit"});
      if (!response.ok) throw Error("示例暂时不可用");
      const views=await response.json();
      if (!Array.isArray(views) || views.length!==39) throw Error("示例机位不匹配");
      if (!sessionOpen) return;
      busy=false;
      await take([17,15,20,13,22].map(i=>views[i]),demoPhoto);
      if (sessionOpen && sampleMode && state.ready && !cancel) await build();
    } catch {
      notice("无法读取公开头模。请退出试建后重试，或查看上方示例回放。");
    } finally { busy=false; controls(); }
  }
  $("sample").onclick=sample;
  $("sweep").onclick=()=>film(true);
  $("quick").onclick=()=>{ film(false); if (state.mode!=="quick") switchMode("quick"); };
  $("full").onclick=()=>{ film(false); if (state.mode!=="full") switchMode("full"); };
  $("reset").onclick=()=>switchMode(state.mode);
  $("capture").onclick=()=>{
    if (!stream) authorize(start,"允许使用相机");
    else if (saved()) askReplace(()=>take());
    else take();
  };

  // A saved slot can only be replaced on explicit action. Capture the photo at the
  // time of the tap, without closing its camera under a confirmation dialog.
  function askReplace(run) {
    if (window.confirm("新照片通过检查后将替换当前机位并清除已有模型。继续吗？")) run();
  }

  $("import").onclick=()=>{
    const open=()=>{ stop(); $("photos").click(); };
    if (saved()) askReplace(open);
    else authorize(open,"选择照片");
  };
  $("photos").onchange=()=>{
    const list=Array.from($("photos").files);
    $("photos").value="";
    if (list.length && consent && !sampleMode) take(list);
  };
  $("remove").onclick=()=>ask("移除当前照片？","本机已生成的预览和采集包也会清空。已下载的文件不受影响。","移除",()=>{
    shotCameras.delete(active().id);
    app.remove(active().id); invalidate(); state=app.state(); selected=true; render(); notice();
  });
  // Switching it back on re-arms every slot; either way the shutter waits for a fresh half second.
  $("auto").onchange=()=>{ automatic=$("auto").checked; misses=0; history=[]; updatePose(last); };
  $("stop").onclick=()=>stop();
  $("cancel").onclick=()=>{ cancel=true; };
  $("usePrior").onchange=()=>{invalidate();controls();};
  $("build").onclick=()=>build();
  $("archive").onclick=()=>build(true);
  $("back").onclick=()=>{ back(); $(filming ? "sweepArea" : "captureArea").scrollIntoView({block:"start"}); };
  document.addEventListener("visibilitychange",()=>{
    if (!document.hidden) return sweeper.seen();
    voice.disable();
    if (stream || waiting) stop();
    sweeper.hide();
  });
  window.addEventListener("pagehide",()=>{
    sessionOpen=false; voice.disable(); stop(); sweeper.close(); dispose?.(); invalidate(); app.close();
    if ($("still").hasAttribute("src")) URL.revokeObjectURL($("still").src);
  });
  window.addEventListener("pageshow",e=>{ if (e.persisted) location.reload(); });
  video.onloadeddata=controls;
  video.onresize=()=>{ if (stream) {text("pixel",video.videoWidth+" × "+video.videoHeight);box();} };
  new ResizeObserver(()=>{ box(); if (!filming && !$("head").hidden) drawTarget(mesh,active()); }).observe($("stage"));
  const sweeper=createSweepPanel($,{authorize,present,voice,consented:()=>consent,cueFor:seen=>poseCue(seen,false,true),store:(()=>{try {return localStorage;} catch {return null;}})(),
    busy:on=>{ if (sweepBusy!==on) { sweepBusy=on; controls(); } }},sweepTools);
  $("boot").hidden=true; $("studio").hidden=false;
  render();
  fetch(new URL("./canonical_face.json",import.meta.url),{mode:"same-origin",redirect:"error"})
    .then(r=>r.json()).then(m=>{ mesh=m; if (!filming) drawTarget(mesh,active()); }).catch(()=>{});
}

if (typeof document!=="undefined") {
  import("./backend.js?v=front1").then(({createSession})=>main(createSession)).catch(()=>{
    $("studio").hidden=true; $("boot").hidden=false;
    text("boot","无法加载采集工具。请用新版浏览器刷新重试，也可先查看示例回放。");
  });
}
