// Video in, views out. A file is read by seeking a hidden player to a few dozen moments; a live camera is watched as
// the head turns. Neither is recorded, copied or sent: sweep.js keeps the face crops of the best frames in memory.
import {createSweep,schedule,between,FAST} from "./sweep.js?v=front1";
import {cutFace,cutHead,cutTurned} from "./crop.js?v=front1";
import {separation} from "./policy.js?v=front1";
import {light,pack} from "./compact.js?v=front1";

const LARGE=4.5;                                      // and between two that both keep the large ones
const HEADS=3.5;                                      // degrees between two views that both keep a picture of the head
export const LONGEST=300, LARGEST=2*1024**3;
const LOOKS=8, SLOW=150;                              // looks that are timed, and the ms one may take
const settled=(target,good,bad=["error"],limit=15000)=>new Promise((resolve,reject)=>{
  const end=fn=>value=>{clearTimeout(timer);good.forEach(n=>target.removeEventListener(n,yes));bad.forEach(n=>target.removeEventListener(n,no));fn(value);};
  const yes=end(resolve), no=end(()=>reject(Error("无法读取这段视频。请改用 MP4（H.264）或直接录制。")));
  const timer=setTimeout(no,limit);
  good.forEach(n=>target.addEventListener(n,yes));bad.forEach(n=>target.addEventListener(n,no));
});

// A head turned on past where landmarks are found: what there is round the place where they were last. All kept small, there being many.
const small=picture=>picture && pack(picture), same=picture=>picture;
const PROFILES=170;                                   // ms between two of them that both keep a picture of the head
function aside(sweep,source,width,height,time,seen,{tall,head,close,light:hairs}) {
  const slot=sweep.aside?.({time,sharpness:seen.sharpness});
  if(sweep.beyond?.away(time)) seen={...seen,away:true};
  if(!slot) return seen;
  const {landmarks}=slot.after, crop=cutTurned(source,landmarks,width,height,tall);
  delete slot.after;
  if(!crop) {sweep.beyond.drop(slot);return seen;}
  Object.assign(slot,{width,height,role:"capture",crop:pack(crop)});
  const alone=(key,gap)=>!sweep.beyond.frames().some(k=>k[key] && k!==slot && Math.abs(k.time-time)<gap);
  if(alone("picture",PROFILES)) slot.picture=small(cutHead(source,landmarks,width,height,head));
  if(close && crop.scale<.85 && alone("close",3*PROFILES)) slot.close=pack(cutTurned(source,landmarks,width,height,close));
  if(hairs && slot.picture?.scale<.85 && alone("light",2*PROFILES)) slot.light=light(cutHead(source,landmarks,width,height,hairs));
  return seen;
}

/** Consider one frame; keep its face if the sweep wants it. Pixels and landmarks come from the same instant. `judge(seen)`
 * may refuse it (null), or say that it is `poor`: kept while there is no better. */
export function take(sweep,estimator,source,width,height,time,{tall,head,close,light:hairs}={},judge=null) {
  const seen=estimator.look(source,width,height);
  if(!seen.landmarks?.length && Number.isFinite(seen.sharpness)) return aside(sweep,source,width,height,time,seen,{tall,head,close,light:hairs});
  const verdict=judge ? judge(seen,width,height,time) : {};
  if(!verdict) return seen;
  const slot=sweep.offer({...seen,...verdict,time,width,height});
  if(slot) {
    slot.crop=cutFace(source,seen.landmarks,width,height,tall);
    if(!slot.crop) sweep.drop(slot);
    else {
      const near=slot.crop.scale<.85;
      Object.assign(slot,{width,height,role:"capture"});
      if(!sweep.frames().some(k=>k.picture && k!==slot && separation(k,slot)<HEADS)) slot.picture=(close ? small : same)(cutHead(source,seen.landmarks,width,height,head));
      // The skin's finest detail and the hair's lines, as large as they were filmed, where that is more than the pictures above hold.
      const alone=key=>!sweep.frames().some(k=>k[key] && k!==slot && separation(k,slot)<LARGE);
      if(close && near && alone("close")) slot.close=pack(cutFace(source,seen.landmarks,width,height,close));
      if(hairs && slot.picture?.scale<.85 && alone("light")) slot.light=light(cutHead(source,seen.landmarks,width,height,hairs));
      if(close) slot.crop=pack(slot.crop);            // hundreds of them are kept
    }
  }
  return seen;
}

/** Read a video file. onLook(fraction, sweep state) runs after each frame; `stopped()` ends it early. */
export async function readVideo(file,estimator,{onLook=()=>{},stopped=()=>false,plan=FAST}={}) {
  if(!file?.size || file.size>LARGEST) throw Error("请选择 2 GB 以内的视频。");
  const player=document.createElement("video"), url=URL.createObjectURL(file);
  Object.assign(player,{muted:true,playsInline:true,preload:"auto"});
  player.setAttribute("playsinline","");
  try {
    const loaded=settled(player,["loadeddata"]);
    player.src=url;player.load();
    player.play?.()?.then(()=>player.pause(),()=>{});  // iPhones decode a first frame only once asked to play
    await loaded;
    player.pause();
    if(!Number.isFinite(player.duration)) {          // recordings made by a browser do not state their length
      const known=settled(player,["durationchange","seeked"]);
      player.currentTime=1e7;await known;
    }
    const {duration,videoWidth:width,videoHeight:height}=player;
    if(!(duration>=1 && Number.isFinite(duration))) throw Error("视频太短。请从正面开始，缓慢转向左右两侧。");
    if(duration>LONGEST) throw Error("视频超过 5 分钟，请截取转头的部分。");
    if(Math.min(width,height)<480) throw Error("视频短边至少需要 480 像素。");
    const sweep=createSweep(plan), looks=[];
    let times=schedule(duration,plan), done=0, planned=times.length;
    for(let pass=0;pass<3 && times.length;pass++) {
      for(const t of times) {
        if(stopped()) return null;
        const there=settled(player,["seeked"]);
        player.currentTime=Math.min(t,duration-.02);
        await there;
        const seen=take(sweep,estimator,player,width,height,1000*t,plan);
        looks.push({...seen,landmarks:null,time:1000*t});
        onLook(Math.min(1,++done/planned),sweep.state());
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      if(plan.most>FAST.most && sweep.frames().length>=plan.most) break;
      times=between(looks,plan).map(t=>t/1000);
      planned+=times.length;
    }
    return sweep;
  } finally {
    player.removeAttribute("src");player.load();
    URL.revokeObjectURL(url);
  }
}

const TURNED=20;                                      // degrees from the front beyond which a single picture says too little
/** One photograph: the view it gives, for a guess at the face. Read and dropped like a frame of a video. */
export async function readPhoto(file,estimator,{tall,head}=FAST) {
  if(!file?.size || file.size>64*1024**2) throw Error("请选择 64 MB 以内的照片。");
  let image;
  try {image=await createImageBitmap(file,{imageOrientation:"from-image"});} catch {throw Error("无法读取这张照片。请改用 JPEG 或 PNG。");}
  try {
    const {width,height}=image;
    if(Math.min(width,height)<480) throw Error("照片短边至少需要 480 像素。");
    let seen;for(let k=0;k<3;k++) seen=estimator.look(image,width,height);   // the detector settles on a face it has seen before
    if(!seen.landmarks) throw Error("没有找到清晰的人脸。请换一张光线均匀、整张脸入镜的照片。");
    if(!(Math.abs(seen.yaw)<=TURNED && Math.abs(seen.pitch)<=TURNED)) throw Error("请使用正面照：脸正对镜头，不要侧脸、仰头或低头。");
    const crop=cutFace(image,seen.landmarks,width,height,tall);
    if(!crop) throw Error("照片中的人脸太小，请换一张更近的照片。");
    return {...seen,width,height,role:"capture",crop,picture:cutHead(image,seen.landmarks,width,height,head)};
  } finally {image.close();}
}

/** Watch a live camera until every direction is in, `finished()` says enough, or the camera stops. `aim(seen,width,height,time)`,
 * where given, judges every look as take() has it. `slow()` is called once if the first looks take so long that a turning head would be missed: it may ask
 * the camera for smaller pictures, and what was kept until then is dropped. */
export async function watchCamera(video,estimator,{onLook,finished,live,aim=null,plan=FAST,slow=null}) {
  let sweep=createSweep(plan), looks=0, spent=0;
  while(live() && !finished()) {
    if(video.readyState>=2 && video.videoWidth) {
      const frame=await createImageBitmap(video), time=performance.now();  // hold still what is looked at
      try {
        if(!live()) break;
        const seen=take(sweep,estimator,frame,frame.width,frame.height,time,plan,aim), state=sweep.state();
        onLook(seen,state);
        spent+=performance.now()-time;
        if(slow && ++looks===LOOKS+2) {if(spent/LOOKS>SLOW) {await slow();sweep=createSweep(plan);}slow=null;}
        if(looks===2) spent=0;                          // the first two also load the model
        if(state.complete) return sweep;
      } finally {frame.close();}
    }
    await new Promise(resolve=>setTimeout(resolve,12));
  }
  return finished() ? sweep : null;
}
