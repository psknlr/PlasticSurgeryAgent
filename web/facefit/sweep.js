// Which frames of a moving view to keep. A video shows a face from everywhere between two profiles, most of it many
// times over and some of it smeared; the reconstruction wants each direction once, sharp. Frames are offered as they
// come, from a file or a live camera, and only the few being kept exist in memory.
import {separation} from "./policy.js?v=video1";

export const APART=6.5, MOST=26;
const usable=s=>s?.ok!==false && [s?.yaw,s?.pitch,s?.roll,s?.sharpness].every(Number.isFinite) &&
  Math.abs(s.yaw)<=84 && Math.abs(s.pitch)<=40 && Math.abs(s.roll)<=28;
// The sharpness of the face crop, less what the head turned since the last look (a turning head is a smeared one).
const worth=s=>s.sharpness/(1+(s.speed||0)/40);

export function createSweep() {
  const kept=[];
  let last=null, offered=0;
  /** Consider a view {yaw,pitch,roll,sharpness,time (ms)}: returns null, or a slot to fill with its pixels. */
  function offer(view) {
    offered++;
    if(!usable(view)) {last=null;return null;}
    const gap=last ? Math.abs(view.time-last.time) : 0;
    const speed=gap>0 && gap<600 ? 1000*separation(view,last)/gap : 0;
    last={yaw:view.yaw,pitch:view.pitch,time:view.time};
    const candidate={...view,speed};
    const near=kept.filter(k=>separation(k,view)<APART);
    if(near.length>1) return null;                    // between two that are kept already
    if(near.length===1) {
      if(worth(candidate)<1.12*worth(near[0])) return null;
      kept.splice(kept.indexOf(near[0]),1);
    } else if(kept.length>=MOST) {
      // Full: give up the most crowded view, unless the newcomer is the crowded one. The ring at eye level carries the
      // shape, so a view from well above or below gives way sooner.
      const crowd=v=>Math.min(...kept.filter(k=>k!==v).map(k=>separation(k,v)))*(Math.abs(v.pitch)>14?.4:1);
      const tight=kept.reduce((a,b)=>crowd(a)<crowd(b)?a:b);
      if(crowd(candidate)<=crowd(tight)) return null;
      kept.splice(kept.indexOf(tight),1);
    }
    kept.push(candidate);
    return candidate;
  }
  const drop=slot=>{const i=kept.indexOf(slot);if(i>=0) kept.splice(i,1);};
  return {offer,drop,frames:()=>[...kept].sort((a,b)=>a.yaw-b.yaw),state:()=>coverage(kept),get offered(){return offered;}};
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
export function schedule(duration,most=64) {
  const n=Math.max(8,Math.min(most,Math.round(duration/.16)));
  return Array.from({length:n},(_,i)=>(i+.5)*duration/n);
}
export function between(looks,budget=36) {
  const seen=looks.filter(usable).sort((a,b)=>a.time-b.time), out=[];
  for(let i=1;i<seen.length;i++) {
    const a=seen[i-1],b=seen[i],gap=b.time-a.time, steps=Math.min(4,Math.floor(separation(a,b)/APART));
    if(gap<=60 || !steps) continue;
    for(let k=1;k<=steps;k++) out.push({time:a.time+gap*k/(steps+1),turn:separation(a,b)});
  }
  return out.sort((a,b)=>b.turn-a.turn).slice(0,budget).map(x=>x.time).sort((a,b)=>a-b);
}
