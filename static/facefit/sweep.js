// Which frames of a moving view to keep. A video shows a face from everywhere between two profiles, most of it many
// times over and some of it smeared; the reconstruction wants each direction once, sharp. Frames are offered as they
// come, from a file or a live camera, and only the few being kept exist in memory.
import {separation} from "./policy.js?v=front1";
import {watchEyes} from "./eyes.js?v=front1";

// `apart`: degrees between two kept views; `most`: how many are kept; `every`, `looks`, `extra`: how finely a file is
// searched for them (seconds between looks, the first pass's limit, the second's); `tall`: the largest face crop; `head`:
// the largest picture of the whole head. Those are kept from every few degrees only, large ones being large.
// Dense keeps every direction several times over, so that noise averages out. It asks more of a phone's memory and time.
export const FAST={apart:6.5,most:26,every:.16,looks:64,extra:36,tall:960,head:640};
// `close` and `light`: the largest picture of the face for its skin and of the head for the direction of its hair, where the camera gives that much.
export const DENSE={apart:1.2,most:81,every:.065,looks:220,extra:80,tall:640,head:640,close:1280,light:1600,guard:true,beyond:12};
// Twice as many again, for a computer: on the rendered videos of tools/face_video they come out as close as 81 do.
export const FINEST={apart:.5,most:162,every:.065,looks:340,extra:160,tall:640,head:840,close:1280,light:1600,guard:true,beyond:24};
// And twice that, with up to 48 of a head on either side so far turned that only its profile shows.
export const FULLEST={apart:.35,most:326,every:.04,looks:560,extra:160,tall:640,head:840,close:1280,light:1600,guard:true,beyond:48};
// `beyond`: how many of `most` may be views past the last landmarks, on either side.
// `guard`: the last view of a direction is never given up for a crowded one elsewhere. A turn slow enough to fill every
// place before it is over would otherwise lose the far side again (from the research kit's stress test: 40 turns of 12
// to 56 seconds, of which 4 ended with a gap). Nine degrees of yaw make a direction, looking up and down one each.
const direction=({yaw,pitch})=>{
  if(Math.abs(yaw)<=24 && Math.abs(pitch)>=11) return pitch>0 ? "up" : "down";
  if(Math.abs(pitch)>18) return null;
  const a=Math.abs(yaw);
  return Math.sign(yaw)*(a>=58 ? 7+Math.floor((a-58)/9) : Math.round(a/9));
};
const PATIENCE=2500;                                  // ms of filming that adds no view, after which enough is enough
// Not every neck or detector reaches 58 degrees or a tilt. From SIDES on both sides on, STUCK ms without a
// degree more in any direction count as every direction; otherwise filming would never end by itself.
const SIDES=45, STUCK=10000;
// Enough for a face: on the rendered videos a turn of 22 degrees to each side comes within a tenth of a full one.
// The ears and the side of the head need the whole turn, which is what the page keeps asking for.
export const LEAST=20;
const usable=s=>s?.ok!==false && [s?.yaw,s?.pitch,s?.roll,s?.sharpness].every(Number.isFinite) &&
  Math.abs(s.yaw)<=84 && Math.abs(s.pitch)<=40 && Math.abs(s.roll)<=28;
// The sharpness of the face crop, less what the head turned since the last look (a turning head is a smeared one), and less for eyes
// that are shut or look aside: a view with open, steady eyes from nearly the same place is the better one.
const worth=s=>s.sharpness/(1+(s.speed||0)/40)*(1-.6*(s.fault||0))*(s.poor ? .5 : 1);

// Past some 70 degrees no landmarks are found, and that is where the profile is. What comes right after such a turn, until the face
// is found again, is kept by time alone: photometric.js finds out from the skin where it was taken from.
const SIDEWAYS=50, GONE=4500;                          // degrees a face must have reached before it was lost; ms after which it is not on its way any more
const PROFILES=5, TURNING=4000;                       // views from there that make a side complete; ms after which it is without them
function createBeyond(many) {
  const kept=[];let last=null;
  return {
    found(view) {last=view;},
    /** Consider a moment {time (ms), sharpness} without landmarks: null, or a slot to fill, with the view it came after in `after`. */
    offer(view) {
      if(!many || !last || Math.abs(last.yaw)<SIDEWAYS || !(view.time-last.time>0 && view.time-last.time<GONE)) return null;
      const side=Math.sign(last.yaw), mine=kept.filter(k=>k.side===side), near=mine.filter(k=>Math.abs(k.time-view.time)<60), slot={...view,side,after:last};
      if(near.length>1 || near.length && view.sharpness<1.12*near[0].sharpness) return null;
      if(near.length) kept.splice(kept.indexOf(near[0]),1);
      else if(mine.length>=many) {
        const crowd=v=>{const d=mine.filter(k=>k!==v).map(k=>Math.abs(k.time-v.time)).sort((a,b)=>a-b);return (d[0]+d[1])*(.6+.4*Math.min(1,v.sharpness/(most||1)));}, most=Math.max(...mine.map(k=>k.sharpness),view.sharpness);
        const tight=mine.reduce((a,b)=>crowd(a)<crowd(b) ? a : b);
        if(crowd(slot)<=crowd(tight)) return null;
        kept.splice(kept.indexOf(tight),1);
      }
      kept.push(slot);
      return slot;
    },
    drop(slot) {const i=kept.indexOf(slot);if(i>=0) kept.splice(i,1);},
    frames:()=>[...kept].sort((a,b)=>a.time-b.time),
    get count() {return kept.length;},
    /** Whether the head has just turned out of the detector's sight, at `time`, and how many views past that there are of a side (the sign of its yaw). */
    away:time=>!!last && many>0 && Math.abs(last.yaw)>=SIDEWAYS && time-last.time<GONE,
    of:side=>kept.filter(k=>k.side===side).length,
  };
}

export function createSweep({apart,most,guard=false,beyond=0}=FAST) {
  const kept=[], eyes=watchEyes(), past=createBeyond(beyond), room=()=>most-past.count;
  const since=[null,null];                              // when either side was reached
  let last=null, offered=0, grown=0, now=0, widest=[0,0,0,0], wider=0;
  /** Consider a view {yaw,pitch,roll,sharpness,time (ms)}: returns null, or a slot to fill with its pixels. */
  function offer(view) {
    offered++;
    now=view?.time ?? now;
    if(!usable(view)) {last=null;return null;}
    past.found(view);
    const gap=last ? Math.abs(view.time-last.time) : 0;
    const speed=gap>0 && gap<600 ? 1000*separation(view,last)/gap : 0;
    last={yaw:view.yaw,pitch:view.pitch,time:view.time};
    // A poor one (guide.js: turned too fast, too far off) fills its direction only until a good one comes.
    const candidate={...view,speed,fault:view.landmarks ? eyes(view) : 0};
    const held=new Map(), mine=guard ? direction(view) : null;
    if(guard) for(const k of kept) {const d=direction(k);held.set(d,(held.get(d)||0)+1);}
    const spare=k=>{const d=guard ? direction(k) : null;return d===null || d===mine || held.get(d)>1;};
    const near=kept.filter(k=>separation(k,view)<apart);
    if(near.length>1) return null;                    // between two that are kept already
    if(near.length===1) {
      if(!spare(near[0]) || worth(candidate)<1.12*worth(near[0])) return null;
      kept.splice(kept.indexOf(near[0]),1);
    } else if(kept.length>=room()) {
      // Full: give up the most crowded view, unless the newcomer is the crowded one. The ring at eye level carries the
      // shape, so a view from well above or below gives way sooner, and so does one that caught a blink.
      const crowd=v=>Math.min(...kept.filter(k=>k!==v).map(k=>separation(k,v)))*(Math.abs(v.pitch)>14?.4:1)*(1-.6*(v.fault||0));
      const free=kept.filter(spare);
      if(!free.length) return null;
      const tight=free.reduce((a,b)=>crowd(a)<crowd(b)?a:b), first=mine!==null && !held.has(mine);
      if(!first && crowd(candidate)<=crowd(tight)) return null;
      kept.splice(kept.indexOf(tight),1);
    } else grown=now;
    kept.push(candidate);
    const {left,right,low,high}=reached(), reach=[left,right,-low,high];
    for(const k of [0,1]) if(reach[k]>=58) since[k]??=now;
    if(reach.some((v,i)=>v>widest[i]+1)) {widest=widest.map((v,i)=>Math.max(v,reach[i]));wider=now;}
    return candidate;
  }
  // Poor views make a model, but no direction counts as done by them: the head is asked there again, more slowly.
  const reached=()=>{
    const all=coverage(kept), good=kept.filter(v=>!v.poor);
    return good.length===kept.length ? all : {...coverage(good),count:all.count,ready:all.ready};
  };
  /** Consider a moment without landmarks {time, sharpness}: null, or a slot to fill. Past the detector's sight a turn goes on to the profile. */
  function aside(view) {
    now=view.time;
    const slot=past.offer(view);
    if(!slot) return null;
    grown=now;
    // They count among the views: the most crowded of the others gives way.
    while(kept.length>Math.max(room(),1)) {
      const lone=v=>Math.min(...kept.filter(k=>k!==v).map(k=>separation(k,v)));
      kept.splice(kept.indexOf(kept.reduce((a,b)=>lone(a)<lone(b) ? a : b)),1);
    }
    return slot;
  }
  const drop=slot=>{const i=kept.indexOf(slot);if(i>=0) kept.splice(i,1);};
  // Every direction seen is enough for the fast sweep. The dense one also wants its views, or no more to be coming.
  const full=()=>kept.length>=room() || most<=FAST.most || now-grown>PATIENCE;
  const stuck=s=>s.ready && Math.min(s.left,s.right)>=SIDES && now-wider>STUCK;
  // A side is done once the head has turned on to its profile as well, or has not got there in a while: some necks, and some
  // cameras that go round a head, do not.
  const profiles=s=>{
    if(!beyond) return s;
    const waits=[[1,s.left],[-1,s.right]].map(([side,far],k)=>{
      if(far<58) return false;
      return past.of(side)<PROFILES && now-(since[k] ?? now)<TURNING;});
    const steps=["front","right","left","low","high"], missing=steps.filter(k=>k===s.next || (k==="right" && waits[1]) || (k==="left" && waits[0]));
    return waits[0] || waits[1] ? {...s,complete:false,next:missing[0],progress:Math.max(0,s.progress-.1*(waits[0]+waits[1]))} : s;
  };
  const state=()=>{const s=profiles(reached());return {...s,count:s.count+past.count,most,complete:(s.complete || stuck(s)) && full()};};
  return {offer,aside,drop,beyond:past,frames:()=>[...kept].sort((a,b)=>a.yaw-b.yaw),state,get offered(){return offered;}};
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
  const ready=front && left>=LEAST && right>=LEAST && views.length>=5;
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
