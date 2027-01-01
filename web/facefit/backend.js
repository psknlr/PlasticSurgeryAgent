// Local browser session. Pixels are read from in-memory blobs only. The three
// independent checks are kept aside even when the operator builds a preview.
import {evaluate, nearest, separation, targets} from "./policy.js?v=front1";
import {createEstimator} from "./pose.js?v=front1";
import {captureArchive} from "./archive.js?v=front1";
import {buildFace} from "./fit.js?v=front1";
import {measure} from "./pixels.js?v=front1";

function fingerprint(image,check) {
  const c=document.createElement("canvas");
  const g=c.getContext("2d",{willReadFrequently:true});
  let qc=null;
  if(check) {
    c.width=image.width; c.height=image.height;
    g.drawImage(image,0,0);
    qc=measure(c,c.width,c.height);
  }
  c.width=c.height=128;
  g.imageSmoothingQuality="high";
  g.drawImage(image,0,0,128,128);
  const rgba=g.getImageData(0,0,128,128).data;
  const thumb=new Uint8Array(128*128);
  for(let i=0;i<thumb.length;i++) thumb[i]=Math.round(.299*rgba[4*i]+.587*rgba[4*i+1]+.114*rgba[4*i+2]);
  c.width=c.height=0;
  return {qc,thumb};
}
function duplicate(a,b){
  let v=0;
  for(let i=0;i<a.length && v<=a.length;i++) v+=(a[i]-b[i])**2;
  return v<=a.length;
}
function rejected(id,why,seen={}) {
  return {...seen,id,ok:false,reasons:[why]};
}
export function createSession(mode="quick") {
  const plan=targets(mode),rows=new Map();
  let detector,closed=false,recorded=null,revision=0;
  const session=()=>{
    if(closed) throw Error("本组已关闭，请重新拍摄");
  };
  const list=()=>plan.map(t=>rows.get(t.id)).filter(Boolean);
  function state() {
    const frames=list();
    const shots=Object.fromEntries(frames.map(({id,yaw,pitch,width,height,blob})=>[id,{yaw,pitch,width,height,blob}]));
    return {mode,targets:plan,shots,...evaluate(mode,frames)};
  }
  async function inspect(blob,id,{save=false,auto=false}={}) {
    session();
    recorded??=new Date().toISOString();
    const version=revision;
    if(!blob || blob.type!=="image/jpeg" || blob.size>25*1024*1024) return rejected(id,"请选择清晰的 JPEG 照片（单张不超过 25 MB）");
    const image=await createImageBitmap(blob);
    try {
      const {width,height}=image,full=mode==="full",minSize=full?960:540;
      if(save && (Math.max(width,height)>4032 || Math.min(width,height)<minSize))
        return rejected(id,"照片短边至少需要 "+minSize+" 像素，长边最多 4032 像素");
      detector??=createEstimator().catch(()=>{detector=null;throw Error("无法加载本机识别组件。请确认网络畅通，使用新版 Chrome、Safari 或 Edge 后重试。");});
      const estimator=await detector;
      session();
      const {landmarks,...seen}=await estimator.inspect(image);
      if(!seen.ok || !landmarks?.length || ![seen.yaw,seen.pitch,seen.roll].every(Number.isFinite))
        return {...seen,id,ok:false,reasons:seen.reasons?.length?seen.reasons:["请调整光照和机位，保持完整面部入镜"]};
      const t=auto?nearest(plan,rows,seen):plan.find(t=>t.id===id);
      if(!t) return rejected(id,"没有可用的匹配机位，请选择指定角度单独补拍",seen);
      id=t.id;
      // Checked once the slot is known: only the photo being replaced may differ in size.
      if(save && full && list().some(r=>r.id!==id && (r.width!==width||r.height!==height)))
        return rejected(id,"请保持同一镜头、方向与分辨率",seen);
      const dy=t.yaw-seen.yaw, dp=t.pitch-seen.pitch;
      if(Math.abs(dy)>t.tol_yaw) return rejected(id,"相机向受拍者"+(dy>0?"左":"右")+"侧移动约 "+Math.round(Math.abs(dy))+"°",seen);
      if(Math.abs(dp)>t.tol_pitch) return rejected(id,"请"+(dp>0?"升高":"降低")+"相机约 "+Math.round(Math.abs(dp))+"°",seen);
      const similar=list().find(other=>other.id!==id && separation(other,seen)<3);
      if(similar) return rejected(id,"与已有机位角度过近，请再移动几度",seen);
      if(!save) return {...seen,id};
      const {qc,thumb}=fingerprint(image,full);
      if(qc && (qc.sharpness<=0 || qc.mean<45 || qc.mean>215 || qc.clipped>.02))
        return rejected(id,"整幅画面失焦或曝光异常，请调整光线并重新对焦",seen);
      if(list().some(other=>other.id!==id && duplicate(thumb,other.thumb)))
        return rejected(id,"这张照片已用过，请独立拍摄",seen);
      session();
      if(version!==revision) return rejected(id,"当前照片组已发生变化，请重新选择",seen);
      rows.set(id,{...t,...seen,id,blob,thumb,width,height,landmarks,focus:qc?.sharpness});
      revision++;
      return {...seen,id};
    } finally { image.close(); }
  }
  async function generate(archive,progress,usePrior=false) {
    session();
    const version=revision;
    const snapshot=state();
    if(archive?!snapshot.exportReady:!snapshot.ready) throw Error((archive?snapshot.exportReasons:snapshot.reasons).join("；")||"请先补齐机位");
    const deliver=text=>{session();if(version!==revision) throw Error("照片已变化，请重新生成");progress?.(text);};
    const frames=list();
    const result=archive?await captureArchive(frames,recorded,deliver):await buildFace(frames.filter(r=>r.role==="capture"),deliver,usePrior);
    session();
    if(version!==revision) throw Error("照片已变化，请重新生成");
    return result;
  }
  return { state,inspect, remove(id){rows.delete(id);revision++;},
    archive:progress=>generate(true,progress),build:(progress,usePrior)=>generate(false,progress,usePrior),
    close(){closed=true; revision++; rows.clear(); detector?.then(obj=>obj.close(),()=>{});detector=null;} };
}
