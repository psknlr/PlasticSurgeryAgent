// Which frames of a moving view to keep. A video shows a face from everywhere between two profiles, most of it many
// times over and some of it smeared; the reconstruction wants each direction once, sharp. Frames are offered as they
// come, from a file or a live camera, and only the few being kept exist in memory.
import {separation} from "./policy.js?v=sides1";

// `apart`: degrees between two kept views; `most`: how many are kept; `every`, `looks`, `extra`: how finely a file is
// searched for them (seconds between looks, the first pass's limit, the second's); `tall`: the largest face crop.
// Dense keeps every direction several times over, so that noise averages out. It asks more of a phone's memory and time.
export const FAST={apart:6.5,most:26,every:.16,looks:64,extra:36,tall:960};
export const DENSE={apart:1.2,most:81,every:.065,looks:220,extra:80,tall:640};
// Twice as many again, for a computer: on the rendered videos of tools/face_video they come out as close as 81 do.
export const FINEST={apart:.5,most:162,every:.065,looks:340,extra:160,tall:640};
const PATIENCE=2500;                                  // ms of filming that adds no view, after which enough is enough
// Not every neck or detector reaches 58 degrees or a tilt. From SIDES on both sides on, STUCK ms without a
// degree more in any direction count as every direction; otherwise filming would never end by itself.
const SIDES=45, STUCK=10000;
const usable=s=>s?.ok!==false && [s?.yaw,s?.pitch,s?.roll,s?.sharpness].every(Number.isFinite) &&
  Math.abs(s.yaw)<=84 && Math.abs(s.pitch)<=40 && Math.abs(s.roll)<=28;
// The sharpness of the face crop, less what the head turned since the last look (a turning head is a smeared one).
const worth=s=>s.sharpness/(1+(s.speed||0)/40);

export function createSweep(plan=FAST) {
  if(plan.adaptive) return adaptiveSweep(plan);
  const {apart,most}=plan;
  const kept=[];
  let last=null, offered=0, grown=0, now=0, widest=[0,0,0,0], wider=0;
  /** Consider a view {yaw,pitch,roll,sharpness,time (ms)}: returns null, or a slot to fill with its pixels. */
  function offer(view) {
    offered++;
    now=view?.time ?? now;
    if(!usable(view)) {last=null;return null;}
    const gap=last ? Math.abs(view.time-last.time) : 0;
    const speed=gap>0 && gap<600 ? 1000*separation(view,last)/gap : 0;
    last={yaw:view.yaw,pitch:view.pitch,time:view.time};
    const candidate={...view,speed};
    const near=kept.filter(k=>separation(k,view)<apart);
    if(near.length>1) return null;                    // between two that are kept already
    if(near.length===1) {
      if(worth(candidate)<1.12*worth(near[0])) return null;
      kept.splice(kept.indexOf(near[0]),1);
    } else if(kept.length>=most) {
      // Full: give up the most crowded view, unless the newcomer is the crowded one. The ring at eye level carries the
      // shape, so a view from well above or below gives way sooner.
      const crowd=v=>Math.min(...kept.filter(k=>k!==v).map(k=>separation(k,v)))*(Math.abs(v.pitch)>14?.4:1);
      const tight=kept.reduce((a,b)=>crowd(a)<crowd(b)?a:b);
      if(crowd(candidate)<=crowd(tight)) return null;
      kept.splice(kept.indexOf(tight),1);
    } else grown=now;
    kept.push(candidate);
    const {left,right,low,high}=coverage(kept), reach=[left,right,-low,high];
    if(reach.some((v,i)=>v>widest[i]+1)) {widest=widest.map((v,i)=>Math.max(v,reach[i]));wider=now;}
    return candidate;
  }
  const drop=slot=>{const i=kept.indexOf(slot);if(i>=0) kept.splice(i,1);};
  // Every direction seen is enough for the fast sweep. The dense one also wants its views, or no more to be coming.
  const full=()=>kept.length>=most || most<=FAST.most || now-grown>PATIENCE;
  const stuck=s=>s.ready && Math.min(s.left,s.right)>=SIDES && now-wider>STUCK;
  const state=()=>{const s=coverage(kept);return {...s,most,complete:(s.complete || stuck(s)) && full()};};
  return {offer,drop,frames:()=>[...kept].sort((a,b)=>a.yaw-b.yaw),state,get offered(){return offered;}};
}

/** How far round the views reach, whether that makes a model, whether more would help, and where to turn next. */
export function coverage(views) {
  const level=views.filter(v=>Math.abs(v.pitch)<=18).map(v=>v.yaw).sort((a,b)=>a-b);
  const front=level.some(y=>Math.abs(y)<=12);
  // The furthest yaw on one side that is reached from the front without a gap the matching cannot bridge.
  const reach=sign=>{
    let at=0;
    for(const y of level.map(v=>sign*v).sort((a,b)=>a-b)) if(y>at) {if(y-at>22) break;at=y;}
    return front?at:0;
  };
  const left=reach(1),right=reach(-1);
  const low=Math.min(0,...views.map(v=>v.pitch)),high=Math.max(0,...views.map(v=>v.pitch));
  const ready=front && left>=28 && right>=28 && views.length>=5;
  const complete=ready && left>=58 && right>=58 && low<=-11 && high>=11;
  const steps=[[front,"front"],[right>=58,"right"],[left>=58,"left"],[low<=-11,"low"],[high>=11,"high"]];
  return {count:views.length,left,right,low,high,ready,complete,
    next:steps.find(([done])=>!done)?.[1] ?? null,progress:steps.filter(([done])=>done).length/steps.length};
}

/** Times to look at in a file, evenly first; then `between` finds where the head moved too far between two looks. */
export function schedule(duration,{every,looks}=FAST) {
  const n=Math.max(8,Math.min(looks,Math.round(duration/every)));
  return Array.from({length:n},(_,i)=>(i+.5)*duration/n);
}
export function between(looks,{apart,extra}=FAST) {
  const seen=looks.filter(usable).sort((a,b)=>a.time-b.time), out=[];
  for(let i=1;i<seen.length;i++) {
    const a=seen[i-1],b=seen[i],gap=b.time-a.time, steps=Math.min(4,Math.floor(separation(a,b)/apart));
    if(gap<=60 || !steps) continue;
    for(let k=1;k<=steps;k++) out.push({time:a.time+gap*k/(steps+1),turn:separation(a,b)});
  }
  return out.sort((a,b)=>b.turn-a.turn).slice(0,extra).map(x=>x.time).sort((a,b)=>a-b);
}

// An opt-in plan. Unknown capabilities use the phone budget. No device fingerprint or measurements leave the page.
export function adaptivePlan({deviceMemory:gb,hardwareConcurrency:cores}=globalThis.navigator??{},
  desktop=globalThis.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) {
  const small=gb<=4 || cores<=4;
  const large=!small && desktop && gb>=8 && cores>=6;
  // most limits retained pairs (face and head). enough is a live stopping target, never a quota.
  const [most,enough,apart,every,looks,extra,tall]=small ? [40,34,3.4,.12,120,24,512] :
    large ? [81,62,1.9,.075,200,48,640] : [56,44,2.6,.1,150,32,640];
  return {adaptive:true,most,enough,apart,every,looks,extra,tall};
}

const level=v=>Math.abs(v.pitch)<=18;
const profile=v=>level(v) && Math.abs(v.yaw)>=48;
const radius=(v,plan)=>plan.apart*(profile(v) ? .72 : level(v) ? 1 : 1.35);
const merit=v=>Math.min(22,v.sharpness)/(1+Math.min(v.speed,120)/85) /
  (1+Math.min(.045,Math.max(0,v.reprojection||0))*18);

// Preserve each occupied 6-degree horizontal sector and both tilts, then favour distinct, sharp profiles.
// A cell holds a representative, not every near-duplicate. At most 29 horizontal and two tilt anchors.
function anchors(rows) {
  const best=new Map();
  function put(key,v,value) {
    if(!best.has(key) || value>best.get(key).value) best.set(key,{v,value});
  }
  for(const v of rows) {
    if(level(v)) put(Math.round(v.yaw/6),v,merit(v)/(1+Math.abs(v.pitch)/30));
    if(Math.abs(v.pitch)>=11) put(v.pitch>0?"high":"low",v,Math.abs(v.pitch)+.2*merit(v));
  }
  return new Set([...best.values()].map(a=>a.v));
}

function victims(kept,candidate) {
  const pool=kept.concat(candidate), fixed=anchors(pool);
  const ranked=[];
  for(const v of pool) {
    if(fixed.has(v)) continue;
    let near=Infinity;
    for(const k of pool) if(k!==v) near=Math.min(near,(k.yaw-v.yaw)**2+(k.pitch-v.pitch)**2);
    const score=near*(profile(v)?1.7:level(v)?1:.55)*(.5+Math.min(1,merit(v)/12));
    ranked.push({v,score});
  }
  return ranked.reverse().sort((a,b)=>a.score-b.score).map(r=>r.v);
}

// Never exchange the last bridge to a profile, frontal anchor or tilt for a sharper duplicate.
function safeSwap(before,after) {
  return (!before.ready || after.ready) && (before.next==="front" || after.next!=="front") &&
    after.left>=Math.min(68,before.left) && after.right>=Math.min(68,before.right) &&
    after.high>=Math.min(15,before.high) && after.low<=Math.max(-15,before.low);
}

export function supported(rows) {
  const s=coverage(rows);
  if(!s.complete || Math.min(s.left,s.right)<63) return false;
  const ring=rows.filter(v=>level(v) && v.sharpness>=4).map(v=>v.yaw).sort((a,b)=>a-b);
  return [-1,1].every(sign=>{
    const path=ring.map(y=>sign*y).filter(y=>y>0).sort((a,b)=>a-b);
    let at=0, first=null;
    for(const y of path) {
      if(y-at>11) break;
      at=y;
      if(y>=52) first??=y;
      if(y>=63 && first!==null && y-first>=5) return true;
    }
    return false;
  });
}

function adaptiveSweep(plan) {
  const {most,enough}=plan, kept=[];
  let offered=0, last=null, now=0, grown=0, wider=0, widest=[0,0,0,0], undo=null;
  function offer(view) {
    offered++;undo=null;
    if(Number.isFinite(view?.time)) now=Math.max(now,view.time);
    if(!usable(view) || !Number.isFinite(view.time) || view.sharpness<2) {last=null;return null;}
    const dt=last ? view.time-last.time : 0;
    const speed=dt>0 && dt<600 ? separation(view,last)*1000/dt : 0;
    last={time:view.time,pitch:view.pitch,yaw:view.yaw};
    const slot={...view,speed};
    const close=kept.filter(k=>separation(k,slot)<Math.min(radius(k,plan),radius(slot,plan)));
    if(close.length>1) return null;
    let old=close[0];
    if(old) {
      if(merit(slot)<1.08*merit(old)) return null;
    } else if(kept.length>=most) {
      const before=coverage(kept);
      for(const v of victims(kept,slot)) {
        if(v===slot) return null;
        if(safeSwap(before,coverage(kept.map(k=>k===v?slot:k)))) {old=v;break;}
      }
      if(!old) return null;
    }
    const i=old ? kept.indexOf(old) : kept.length;
    const next=kept.slice();next[i]=slot;
    const s=coverage(next);
    if(close.length && !safeSwap(coverage(kept),s)) return null;
    // take() can reject the crop immediately. Keep the previous slot only until commit or the next offer.
    undo={slot,i,old,grown,wider,widest};
    kept[i]=slot;
    if(!old) grown=now;
    const reach=[s.left,s.right,-s.low,s.high];
    if(reach.some((v,k)=>v>widest[k]+1)) {widest=widest.map((v,k)=>Math.max(v,reach[k]));wider=now;}
    return slot;
  }
  function drop(slot) {
    if(undo && undo.slot===slot) {
      if(undo.old) kept[undo.i]=undo.old; else kept.pop();
      ({grown,wider,widest}=undo);
    } else {
      const i=kept.indexOf(slot);if(i>=0) kept.splice(i,1);
    }
    undo=null;
  }
  function state() {
    const s=coverage(kept);
    const strong=s.count>=enough && supported(kept);
    const stuck=s.ready && Math.min(s.left,s.right)>=SIDES && now-wider>STUCK;
    return {...s,most,strong,complete:strong || (s.complete && now-Math.max(grown,wider)>PATIENCE) || stuck};
  }
  return {offer,drop,commit(){undo=null;},state,frames:()=>kept.slice().sort((a,b)=>a.yaw-b.yaw),
    get offered(){return offered;}};
}

// A single bounded second pass. Seek into uncovered arcs, even if front-facing duplicates filled the budget.
// Interpolation ranks times only; only actual, detected views can count towards coverage.
export function fillGaps(looks,rows,plan) {
  if(rows.length>=plan.enough && supported(rows)) return [];
  const seen=looks.filter(usable).sort((a,b)=>a.time-b.time), out=[];
  for(let i=1;i<seen.length;i++) {
    const a=seen[i-1],b=seen[i],dt=b.time-a.time;
    if(dt<70) continue;
    const n=Math.min(4,Math.floor(dt/35)-1,Math.ceil(separation(a,b)/plan.apart));
    for(let k=1;k<=n;k++) {
      const t=k/(n+1),v={yaw:a.yaw+t*(b.yaw-a.yaw),pitch:a.pitch+t*(b.pitch-a.pitch)},time=a.time+t*dt;
      if(looks.some(x=>Math.abs(x.time-time)<30)) continue;
      const gap=Math.min(30,...rows.map(r=>separation(r,v)));
      if(gap>=radius(v,plan)) out.push({time,rank:gap*(profile(v)?1.4:1)});
    }
  }
  return out.sort((a,b)=>b.rank-a.rank).slice(0,plan.extra).map(x=>x.time).sort((a,b)=>a-b);
}
