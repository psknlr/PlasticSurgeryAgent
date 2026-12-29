// Hairstyles to try on over a fitted face. Every strand is grown here from a few numbers per style: no model, picture or
// download, and nothing taken from a person. A style is grown once on a head of the template's size and then moved to
// the fitted face, together with a plain head and neck that stand in for what the pictures did not measure.
//
// Units on the template's head: about a centimetre, x to the subject's left, y up, z out of the face.
import {surfaceNets,facing} from "./hair.js?v=style2";

const clamp=(v,a,b)=>v<a?a:v>b?b:v, mix=(a,b,t)=>a+t*(b-a);
const ease=(a,b,v)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
const along=(knots,x)=>{
  if(x<=knots[0][0]) return knots[0][1];
  for(let i=1;i<knots.length;i++) if(x<=knots[i][0]) {
    const [a,u]=knots[i-1],[b,v]=knots[i];return mix(u,v,(x-a)/(b-a));
  }
  return knots.at(-1)[1];
};
const dice=seed=>()=>{                                // mulberry32: the same style every time
  seed=seed+0x6d2b79f5|0;let t=Math.imul(seed^seed>>>15,1|seed);
  t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;
};

// ---- the stand-in head ------------------------------------------------------------------------------------------
const egg=(x,y,z,c,r)=>{
  const a=(x-c[0])/r[0],b=(y-c[1])/r[1],d=(z-c[2])/r[2],k=Math.hypot(a,b,d);
  return k*(k-1)/(Math.hypot(a/r[0],b/r[1],d/r[2])||1e-6);
};
const blend=(a,b,k)=>{const h=Math.max(k-Math.abs(a-b),0)/k;return Math.min(a,b)-h*h*k*.25;};
/** Signed distance to the skin of a plain head without ears or nose, on the template's scale. */
export function skin(x,y,z) {
  const skull=egg(x,y,z,[0,6.1,-5.7],[8.35,9.35,10.7]);
  const jaw=blend(egg(x,y,z,[0,-.6,-2.2],[7.55,8.1,6.6]),egg(x,y,z,[0,-6.4,1.7],[4.2,3.35,3.7]),1.6);
  const t=clamp((-3-y)/16,0,1), neck=Math.hypot(x,(z+8+1.6*t)*.92)-mix(5.7,6.3,t*t);
  return blend(blend(skull,jaw,3),Math.max(neck,y+1),2.6);
}
const ear=(x,y,z,shade=false)=>{
  const c=z+5.6-.16*(y-1),b=y-1.0-.10*c,a=Math.abs(x)-8.35+.32*c;           // turned out towards the back
  const shell=egg(a,b,c,[0,0,0],[1.0,3.0,1.8]), hollow=egg(a,b,c,[1.0,.35,.35],[.75,2.0,1.0]);
  if(shade) return 1-.30*ease(.25,-.12,hollow)*ease(.6,.2,shell)-.16*ease(1.1,.1,shell)*ease(.3,-1.2,c+1.4);
  return Math.max(shell,-hollow);
};
const slope=(x,y,z,out)=>{
  const h=.05,a=skin(x+h,y,z)-skin(x-h,y,z),b=skin(x,y+h,z)-skin(x,y-h,z),c=skin(x,y,z+h)-skin(x,y,z-h),n=Math.hypot(a,b,c)||1;
  out[0]=a/n;out[1]=b/n;out[2]=c/n;return out;
};
const FLOOR=-15.5;
let bald=null;
/** The stand-in head as a mesh, made once. */
function head() {
  if(bald) return bald;
  const cell=.42,low=[-11.2,-16.4,-17.6],n=[54,80,63],field=new Float32Array(n[0]*n[1]*n[2]);
  for(let k=0,i=0;k<n[2];k++) for(let j=0;j<n[1];j++) for(let h=0;h<n[0];h++,i++) {
    const x=low[0]+h*cell,y=low[1]+j*cell,z=low[2]+k*cell;
    field[i]=.5-Math.max(blend(skin(x,y,z),ear(x,y,z),.5),FLOOR-y)*.5;
  }
  const {p,t}=surfaceNets(field,n);
  for(let i=0;i<p.length;i++) p[i]=low[i%3]+cell*p[i];
  return bald={p,t,n:facing(p,t)};
}

// ---- from the template's head to this face --------------------------------------------------------------------------
export const RIM=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
const BROW=[9,151,108,337,69,299,104,333,68,298,71,301,107,336,105,334,63,293,70,300];
/** `model`: the template's 468 points; `points`: the same points of the fitted face, in any units and place. */
export function fitHead(model,points) {
  const ids=[...RIM,...BROW], m=ids.length, mean=q=>[0,1,2].map(k=>ids.reduce((s,i)=>s+q[3*i+k],0)/m);
  const a=mean(model),b=mean(points);
  // Its own width, height and depth, and the lean of the whole.
  const S=[0,1,2].map(r=>[0,1,2].map(c=>ids.reduce((s,i)=>s+(model[3*i+r]-a[r])*(model[3*i+c]-a[c]),0)));
  const Q=[0,1,2].map(r=>[0,1,2].map(c=>ids.reduce((s,i)=>s+(points[3*i+r]-b[r])*(model[3*i+c]-a[c]),0)));
  // Diagonal: a sheared head would lean its hair. Sizes stay near one another, since a face says little of its skull.
  const own=[0,1,2].map(k=>Q[k][k]/S[k][k]), even=Math.cbrt(own[0]*own[1]*own[2]);
  const size=own.map(v=>even*clamp(v/even,.9,1.1));
  const at=[0,1,2], place=(x,y,z,k)=>b[k]+size[k]*([x,y,z][k]-a[k]);
  // What is left at the rim and brow is passed on to what lies near it.
  const from=new Float32Array(3*m),left=new Float32Array(3*m),g=[0,0,0];
  ids.forEach((i,q)=>{
    let x=model[3*i],y=model[3*i+1],z=model[3*i+2];
    for(let s=0;s<4;s++) {const d=skin(x,y,z);slope(x,y,z,g);x-=d*g[0];y-=d*g[1];z-=d*g[2];}
    from.set([x,y,z],3*q);for(const k of at) left[3*q+k]=points[3*i+k]-place(x,y,z,k);
  });
  const R=2*2.1**2;
  return Object.assign((x,y,z,out)=>{
    let s=.05,u=0,v=0,w=0;
    for(let q=0;q<m;q++) {
      const d=(x-from[3*q])**2+(y-from[3*q+1])**2+(z-from[3*q+2])**2;
      if(d>40) continue;
      const e=Math.exp(-d/R);s+=e;u+=e*left[3*q];v+=e*left[3*q+1];w+=e*left[3*q+2];
    }
    out[0]=place(x,y,z,0)+u/s;out[1]=place(x,y,z,1)+v/s;out[2]=place(x,y,z,2)+w/s;return out;
  },{size:even});
}

/** The stand-in head on this face. `tone(point index)` gives the face's colour at a landmark, [r,g,b] in 0..1. */
export function makeBust(model,warp,tone) {
  const {p,t,n}=head(), count=p.length/3, at=[0,0,0], keep=[], moved=new Float32Array(p.length), colors=new Float32Array(p.length);
  const rim=RIM.map(i=>[model[3*i],model[3*i+1],model[3*i+2]]);
  const middle=(list,q=.5)=>[0,1,2].map(k=>list.map(c=>c[k]).sort((a,b)=>a-b)[list.length*q|0]);
  // The rim itself is seen at a slant and often has hair on it, so its tone is taken a little further in.
  const paint=rim.map(r=>middle(Array.from({length:468},(_,j)=>j).filter(j=>{
    const d=Math.hypot(model[3*j]-r[0],model[3*j+1]-r[1],model[3*j+2]-r[2]);return d>.7 && d<2.9;}).map(tone)));
  const usual=middle(paint,.6);
  for(let i=0;i<count;i++) {
    let [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]], s=.35, c=usual.map(v=>.35*v), near=Infinity;
    rim.forEach((r,q)=>{
      const d=(x-r[0])**2+(y-r[1])**2+(z-r[2])**2, e=Math.exp(-d/9);
      near=Math.min(near,d);s+=e;for(let k=0;k<3;k++) c[k]+=e*paint[q][k];
    });
    // Behind the face it steps back, so that only the face shows.
    const inside=z>-2.6 && inRim(x,y), deep=inside ? 1.3*ease(.1,1.6,Math.sqrt(near))*ease(-.1,.4,n[3*i+2]) : .04;
    x-=deep*n[3*i];y-=deep*n[3*i+1];z-=deep*n[3*i+2];
    warp(x,y,z,at);moved.set(at,3*i);
    const light=.90+.10*clamp(.45*n[3*i+1]+.6*n[3*i+2]+.4,0,1)-.22*ease(-7,-10,y)*ease(-9,-3,z), fold=light*ear(p[3*i],p[3*i+1],p[3*i+2],true);
    for(let k=0;k<3;k++) colors[3*i+k]=fold*c[k]/s;
  }
  for(let q=0;q<t.length;q+=3) keep.push(t[q],t[q+1],t[q+2]);
  const scalped=new Float32Array(count);
  const thin=new Float32Array(count);
  for(let i=0;i<count;i++) {
    scalped[i]=scalp(p[3*i],p[3*i+1],p[3*i+2]);
    thin[i]=.85*ease(-.2,3.2,inside(p[3*i],p[3*i+1],p[3*i+2]));
  }
  return {positions:moved,normals:facing(moved,Uint32Array.from(keep)),indices:Uint32Array.from(keep),colors,scalp:scalped,thin};
}
function inRim(x,y) {
  // The template's outline, seen from the front.
  const w=along([[-9.4,0],[-8.9,2.4],[-7.9,4.1],[-6.2,5.9],[-4.8,6.7],[-1,7.5],[2.4,7.7],[4.1,7.5],[5.4,7.1],[7.2,5],[8.2,2],[8.3,0]],y);
  return y>-9.4 && y<8.3 && Math.abs(x)<w;
}

// ---- where hair grows -------------------------------------------------------------------------------------------------
const degrees=(x,z)=>Math.atan2(Math.abs(x),z+5.7)*180/Math.PI;
const HAIRLINE=[[0,8.9],[14,8.9],[26,8.4],[38,7.4],[46,5.6],[56,4.6],[63,3.2],[67,.8],[70,.6],[74,3.9],[95,4.9],[108,3.4],[116,-.5],[128,-4],[150,-5.4],[180,-5.6]];
/** How surely hair grows at a point of the skin, 0..1. */
export function scalp(x,y,z) {return ease(-.5,.7,y-along(HAIRLINE,degrees(x,z)));}
// Combed back, the hairline itself is seen. It is uneven, a little higher in front, and thins out over a finger's width.
const inside=(x,y,z)=>{
  const a=degrees(x,z),s=x<0 ? 1.7 : 0;
  return y-along(HAIRLINE,a)-.55*ease(52,30,a)-.55*ease(16,34,a)*ease(50,38,a)
    -.30*Math.sin(.33*a+s)-.20*Math.sin(.81*a+2.3*s)-.12*Math.sin(1.9*a+s);
};
const thick=(x,y,z)=>.05+.95*ease(-.1,2.3,inside(x,y,z));

// ---- the styles ---------------------------------------------------------------------------------------------------------
// part: where the hair divides (x, cm), or null when it falls all round from the crown. ends: how far down it goes, by
// degrees round the head from the front. layer: how much shorter the shortest strands over them are. body: distance of
// the outer hair from the skin, by height; back: the same behind the head. flip: what the last centimetres do, [cm,
// degrees outwards]. wave: [cm, wavelength, from which share of the strand]. front: the fringe. zones: parts of the
// scalp whose hair has its own length or look. ties: where hair is gathered, and the tail or bun it goes on as.
// The shapes follow what salons in Japan and Korea list for 2026 and 2027; see design/browser_capture_zh.md.
export const STYLES={
  kubire:{name:"收腰中长发",note:"日系 · 女",part:.9,ends:[[0,-7],[55,-11],[80,-17],[180,-18.5]],layer:8,
    body:[[-18,2.6],[-13,1.6],[-9.5,.8],[-5,1.7],[0,1.8],[8,1.7],[15,1.5]],flip:[4.6,95],wave:[.28,11,.35],
    front:{end:2.6,wide:4.6,deep:1.2,share:.5,sides:.75,body:.9,flip:[1.6,40]},color:"brown"},
  tassel:{name:"流苏短发",note:"日系 · 女",part:.3,ends:[[0,-6],[60,-8.6],[90,-9.6],[180,-9.2]],layer:2.6,
    body:[[-10,2.5],[-6,1.7],[0,1.8],[8,1.65],[15,1.35]],flip:[2.2,38],wave:[.10,9,.4],
    front:{end:3.7,wide:5.2,deep:.4,share:.85,sides:.25,body:.8,flip:[1.2,-12]},color:"dark"},
  flick:{name:"外翘锁骨发",note:"日系 · 女",part:-1.4,ends:[[0,-6],[55,-10],[80,-12.5],[180,-13]],layer:4,
    body:[[-13,2.0],[-9,1.5],[-5,1.6],[0,1.7],[8,1.6],[15,1.4]],flip:[3.6,105],wave:[.08,9,.4],
    front:{end:3.4,wide:4.8,deep:.8,share:.5,sides:.5,body:.8,flip:[1.4,20]},color:"dark"},
  hush:{name:"Hush Cut 层次剪",note:"韩系 · 女",part:.5,ends:[[0,-3],[50,-6.5],[80,-14],[180,-17]],layer:15,
    body:[[-18,2.4],[-12,1.6],[-8,1.3],[-4,1.5],[1,2.0],[8,2.2],[15,2.1]],flip:[3.4,58],wave:[.22,8,.3],
    front:{end:3.2,wide:5.4,deep:.2,share:.8,sides:.45,body:1.0,flip:[1.4,25],ragged:1.6},color:"ash"},
  sharp:{name:"齐颌短发",note:"韩系 · 女",part:0,ends:[[0,-8.4],[60,-9],[180,-8.6]],layer:.7,
    body:[[-9.5,1.7],[-5,1.5],[1,1.45],[8,1.25],[15,.95]],flip:[2.4,-22],wave:[0,9,.4],front:null,blunt:true,color:"black"},
  waves:{name:"层次长卷发",note:"韩系 · 女",part:1.9,ends:[[0,-8],[55,-13],[80,-21],[180,-24]],layer:13,
    body:[[-25,3.2],[-17,3.0],[-10,2.0],[-4,1.9],[2,1.9],[9,1.9],[15,1.7]],flip:[3.5,35],wave:[1.0,8.5,.34],locks:210,tight:.22,loose:true,
    front:{end:-3.5,wide:3.8,deep:.8,share:.6,sides:1,body:1.5,flip:[2.6,60]},color:"brown"},
  wolf:{name:"蘑菇狼尾",note:"日系 · 男",part:null,ends:[[0,3.9],[45,3.0],[75,.2],[105,-1.5],[122,-8.5],[180,-11]],layer:9,
    body:[[-11,1.9],[-7,1.2],[-3,1.1],[2,1.4],[7,1.8],[12,1.8],[16,1.9]],flip:[2.4,42],wave:[.16,6,.3],
    front:{end:3.7,wide:5.8,deep:-1,share:1,sides:.15,body:1.2,flip:[1.2,-10],ragged:1},color:"dark"},
  feather:{name:"羽毛感短发",note:"日系 · 男",part:null,ends:[[0,6.2],[50,5.2],[80,2.8],[115,.5],[180,-4.4]],layer:5,
    body:[[-5,.45],[0,.6],[4,.9],[8,1.4],[13,2.0],[16,2.4]],flip:[2.6,75],wave:[.18,5,.25],
    front:{end:6.4,wide:5.6,deep:-1.5,share:1,sides:.7,body:2.6,flip:[2.4,70],up:true,ragged:1.4},color:"ash"},
  twist:{name:"螺旋烫",note:"日系 · 男",part:null,ends:[[0,4.0],[50,3.6],[80,2.6],[115,.2],[180,-4.8]],layer:5,
    body:[[-5,.5],[0,.8],[4,1.4],[8,1.9],[13,2.3],[16,2.5]],flip:[1.2,20],wave:[.42,2.3,.05],locks:460,tight:.16,loose:true,
    front:{end:4.6,wide:5.6,deep:-1,share:1,sides:.35,body:2.0,flip:[1,0],ragged:1.6},color:"black"},
  leaf:{name:"叶子剪",note:"韩系 · 男",part:.6,ends:[[0,-2],[50,-2.2],[80,-2.4],[110,-4],[180,-6.8]],layer:6,
    body:[[-7,.8],[-3,1.1],[2,1.8],[7,2.2],[12,2.2],[16,2.0]],flip:[2.6,48],wave:[.22,8,.3],
    front:{end:-.3,wide:5,deep:-1,share:1,sides:1.15,body:2.3,flip:[2.4,65],ragged:3.2},color:"black"},
  shadow:{name:"阴影烫",note:"韩系 · 男",part:null,ends:[[0,4.2],[50,3.8],[80,2.6],[115,.6],[180,-4.6]],layer:5,
    body:[[-5,.5],[0,.75],[4,1.3],[8,1.9],[13,2.2],[16,2.4]],flip:[1.5,20],wave:[.42,5,.12],locks:420,tight:.34,loose:true,
    front:{end:4.2,wide:5.6,deep:-1,share:1,sides:.2,body:2.0,flip:[1.2,0],ragged:1.2},color:"dark"},
  comma:{name:"逗号刘海",note:"韩系 · 男",part:-2.8,ends:[[0,2],[50,3.4],[80,2.4],[115,.4],[180,-4.6]],layer:4.5,
    body:[[-5,.45],[0,.7],[4,1.25],[8,1.9],[13,2.1],[16,1.9]],flip:[2,10],wave:[.12,7,.3],
    front:{end:3.3,wide:5.2,deep:-1.2,share:1,sides:.85,body:2.0,flip:[3,0],hook:1},color:"black"},
  // Women's looks with a more marked shape. Added at the end, so that the ones above keep growing as they did.
  hime:{name:"姬发式",note:"日系 · 女",part:0,ends:[[0,-12],[60,-18],[180,-21]],layer:3,sweep:1.7,
    body:[[-22,1.6],[-12,1.5],[-5,1.5],[1,1.5],[8,1.35],[15,1.0]],flip:[2,12],wave:[0,9,.4],
    front:{end:3.1,wide:5.3,deep:.2,share:1,sides:.06,body:.75,flip:[1,-8],ragged:.15,blunt:true,even:true},
    zones:[{has:(x,y,z,a)=>a>40 && a<78 && y<9.6,end:-4.6,ragged:.12,body:.8,flip:[1,-10],blunt:true,inset:.9}],color:"black"},
  jelly:{name:"水母头",note:"日系 · 女",part:.2,ends:[[0,-3.2],[60,-3.8],[180,-3.6]],layer:.6,blunt:true,
    body:[[-22,1.2],[-9,1.1],[-5,2.1],[-2,2.3],[2,2.2],[8,1.7],[15,1.2]],flip:[2.6,-42],wave:[0,9,.4],
    front:{end:3.3,wide:5.5,deep:0,share:1,sides:.08,body:.9,flip:[1.2,-14],ragged:.2,blunt:true,even:true},
    zones:[{has:(x,y,z,a)=>a>84 && y<2.6,end:-20,ragged:7,body:.62,flip:[3,34]}],color:"ash"},
  handsome:{name:"帅气短发",note:"日系 · 女",part:-2.6,ends:[[0,1],[50,-1.4],[78,-.6],[100,-1.2],[125,-3.6],[180,-5.6]],layer:5,
    body:[[-6,.35],[-3,.6],[0,1.2],[4,2.1],[9,2.2],[15,1.7]],flip:[2.2,-14],wave:[.10,8,.3],
    front:{end:1.2,wide:5.2,deep:-.6,share:1,sides:1.25,body:1.7,flip:[2.4,38],ragged:2.4},color:"dark"},
  wide:{name:"宽刘海波波头",note:"日系 · 女",part:0,ends:[[0,-6],[60,-6.6],[180,-6.2]],layer:.5,blunt:true,
    body:[[-8,1.7],[-4,2.0],[0,2.0],[5,1.8],[9,1.6],[15,1.2]],flip:[2,-30],wave:[0,9,.4],
    front:{end:2.9,wide:7.4,deep:-2.4,share:1,sides:.05,body:.95,flip:[1.2,-12],ragged:.12,blunt:true,even:true},color:"chestnut"},
  curlbob:{name:"圆弧卷波波",note:"日系 · 女",part:1.2,ends:[[0,-4],[60,-5.6],[180,-5.8]],layer:4,
    body:[[-8,2.0],[-5,2.8],[-1,3.1],[4,2.6],[9,2.1],[15,1.7]],flip:[3.4,-95],wave:[.62,6.2,.18],locks:300,tight:.24,loose:true,rows:22,
    front:{end:2.4,wide:4.8,deep:.4,share:.7,sides:.6,body:1.2,flip:[1.8,-20],ragged:1},color:"lavender"},
  twinbuns:{name:"双丸子头",note:"日系 · 女",part:0,ends:[[0,-6],[180,-6]],layer:2,
    body:[[-8,1],[0,.8],[8,.7],[15,.6]],flip:[2,20],wave:[.06,8,.4],rows:34,strands:5200,soft:true,
    front:{end:3.5,wide:4.6,deep:1.2,share:.95,sides:.18,body:.7,flip:[1.2,-8],ragged:.6},
    zones:[{has:(x,y,z,a,v)=>a>44 && a<66 && y<8 && v<.35,end:-4.5,ragged:3,body:.7,flip:[2.4,-20],inset:.8}],
    ties:[{at:[5.4,14.6,-6.6],has:x=>x>=0,bun:2.7,way:[.55,.8,-.1]},{at:[-5.4,14.6,-6.6],has:x=>x<0,bun:2.7,way:[-.55,.8,-.1]}],color:"brown"},
  bixie:{name:"Bixie 精灵波波",note:"韩系 · 女",part:2.4,ends:[[0,1.5],[50,.6],[75,-1.6],[95,-.6],[120,-3.2],[180,-6]],layer:7,
    body:[[-7,.5],[-3,.7],[0,1.1],[4,1.9],[9,2.3],[15,2.1]],flip:[2.4,46],wave:[.16,6,.2],
    front:{end:3.4,wide:5.4,deep:-.8,share:1,sides:.9,body:1.9,flip:[2,40],ragged:2},color:"chestnut"},
  micro:{name:"湿发感微卷短波波",note:"韩系 · 女",part:.8,ends:[[0,-.6],[60,-1.6],[95,-2],[130,-3.2],[180,-4]],layer:2.4,
    body:[[-5,1.0],[-2,1.6],[1,1.9],[5,1.7],[9,1.4],[15,1.0]],flip:[1.8,-12],wave:[.34,4.2,.1],locks:260,tight:.14,loose:true,rows:20,
    front:{end:2.9,wide:5.5,deep:0,share:.95,sides:.14,body:.9,flip:[1,0],ragged:1.1},color:"black"},
  hippie:{name:"嬉皮卷",note:"韩系 · 女",part:.6,ends:[[0,-7],[55,-11],[80,-17],[180,-19]],layer:10,
    body:[[-20,4.0],[-12,3.9],[-6,3.4],[0,2.9],[7,2.2],[15,1.6]],flip:[2,30],wave:[.72,3.3,.02],locks:330,tight:.15,loose:true,rows:40,strands:4600,
    front:{end:2.6,wide:4.6,deep:.6,share:.6,sides:.5,body:1.2,flip:[1.4,0],ragged:1.4},color:"dark"},
  pony:{name:"高马尾",note:"韩系 · 女",part:null,ends:[[0,-7],[180,-7]],layer:1,
    body:[[-8,.4],[0,.45],[8,.55],[15,.8]],flip:[2.6,40],wave:[.32,10,.55],rows:32,strands:6000,soft:true,front:null,
    zones:[{has:(x,y,z,a,v)=>a>46 && a<62 && y<7.5 && v<.16,end:-5.5,ragged:3,body:.8,flip:[2.6,30],inset:.6}],
    ties:[{at:[0,15.4,-12.6],has:()=>true,tail:27,way:[0,.62,-.78]}],color:"black"},
  halfup:{name:"浪漫半扎发",note:"韩系 · 女",part:.3,ends:[[0,-9],[60,-14],[180,-20]],layer:7,
    body:[[-22,3.1],[-12,2.7],[-5,1.9],[1,1.5],[8,1.4],[15,1.3]],flip:[3,40],wave:[.8,7.5,.3],locks:300,tight:.22,loose:true,rows:30,strands:6200,soft:true,
    front:{end:3.0,wide:4.8,deep:1,share:.6,sides:.35,body:.9,flip:[1.4,10],ragged:1},
    ties:[{at:[0,13.4,-14.2],has:(x,y,z)=>y>(z>-2 ? 6.6 : 7.8),tail:18,way:[0,.22,-.98],flat:.3,puff:.9}],color:"brown"},
  topbun:{name:"高丸子头",note:"韩系 · 女",part:null,ends:[[0,-6],[180,-6]],layer:1,
    body:[[-8,.4],[0,.5],[8,.7],[15,1.0]],flip:[2,20],wave:[.10,7,.4],rows:36,strands:5600,soft:true,
    front:{end:3.4,wide:4.4,deep:1.6,share:.85,sides:.3,body:.7,flip:[1.4,-6],ragged:.8},
    zones:[{has:(x,y,z,a,v)=>a>44 && a<66 && y<8 && v<.28,end:-5,ragged:4,body:.7,flip:[2.4,-14],inset:.8}],
    ties:[{at:[0,16.0,-8.2],has:()=>true,bun:3.7,way:[0,.97,-.22]}],color:"dark"},
};
export const COLORS={black:["自然黑",[.022,.019,.019]],dark:["深棕",[.056,.034,.025]],brown:["奶茶棕",[.185,.108,.068]],ash:["灰棕",[.098,.080,.070]],chestnut:["橘棕",[.120,.053,.029]],lavender:["薰衣草棕",[.128,.084,.098]]};

// Hair that belongs to no fringe stays beside the face: half the width kept free, by height.
const OPEN=[[-12,3.6],[-9,5.6],[-5,6.9],[0,7.5],[4,7.2],[6.2,5.6],[8,2.4],[9.2,0]];

function plant(style,random,count) {
  const {p,t}=head(), sum=[], pick=[];
  let total=0;
  for(let q=0;q<t.length;q+=3) {
    const c=[0,1,2].map(k=>(p[3*t[q]+k]+p[3*t[q+1]+k]+p[3*t[q+2]+k])/3);
    if(Math.abs(c[0])>8.55 && c[1]<4.6 && c[2]>-9 || !(scalp(...c)>.5)) continue;                       // an ear
    const u=[0,1,2].map(k=>p[3*t[q+1]+k]-p[3*t[q]+k]),v=[0,1,2].map(k=>p[3*t[q+2]+k]-p[3*t[q]+k]);
    total+=Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]);
    sum.push(total);pick.push(q);
  }
  const spot=()=>{
    const want=random()*total;
    let a=0,b=sum.length-1;
    while(a<b) {const m=a+b>>1;if(sum[m]<want) a=m+1;else b=m;}
    let u=random(),v=random();if(u+v>1) {u=1-u;v=1-v;}
    const q=pick[a],r=[0,1,2].map(k=>p[3*t[q]+k]+u*(p[3*t[q+1]+k]-p[3*t[q]+k])+v*(p[3*t[q+2]+k]-p[3*t[q]+k]));
    return r;
  };
  return Array.from({length:count},()=>{
    let r=spot();
    if(style.soft) for(let k=0;k<12 && random()>thick(...r);k++) r=spot();
    const f=style.front, [x,y,z]=r;
    const side=style.part===null ? Math.sign(x)||1 : x<style.part*ease(-10,-3,z) ? -1 : 1;
    const fringe=!!f && y>6.5 && z>f.deep && Math.abs(x)<f.wide && random()<f.share;
    if(fringe) return {r,side,fringe,zone:null,tie:null};
    const chance=style.zones && random(), zone=style.zones?.find(q=>q.has(x,y,z,degrees(x,z),chance))||null;
    return {r,side,fringe,zone,tie:zone ? null : style.ties?.find(q=>q.has(x,y,z))||null};
  });
}

const STEP=.55, MOST=72;
// Hair that falls past the ears lies over them.
const overEar=(style,p,o)=>{
  if(along(style.ends,80)>-3 || Math.abs(p[o])<7) return;
  for(let k=0;k<3;k++) {const d=.2-ear(p[o],p[o+1],p[o+2]);if(d<=0) return;p[o]+=Math.sign(p[o])*Math.min(d,.5);}
};
// One lock, from its root to its end, as points `STEP` apart.
function lay(style,{r,side,fringe,zone},random,phase) {
  const f=fringe ? style.front : null, u=random()**.7, g=[0,0,0], out=[...r];
  let [x,y,z]=r, arc=0, tail=0;
  slope(x,y,z,g);
  const v=random(), high=ease(2,15,y), up=f?.up, [flip,bend]=(f||zone||style).flip;
  const own=f||zone, cut=own ? own.end+(random()-.4)*(own.ragged??.5) : null, shorter=style.layer*(style.blunt ? v*high : v**1.6*(.35+.65*high));
  const lean=(random()-.5)*(style.blunt||own?.blunt ? .1 : .3), stray=[random()-.5,random()-.5];
  const d=[g[0],g[1],g[2]];
  const size=Math.hypot(x,z+8.5)||1;
  for(let k=1;k<MOST;k++) {
    const here=skin(x,y,z), a=degrees(x,z);
    slope(x,y,z,g);
    const outer=f ? mix(f.body,along(style.body,y),ease(7,1,y)) : along(style.body,y)*(zone?.body??1);
    const want=outer*(.18+.82*u)*(1-Math.exp(-arc/1.3));
    // Which way it is combed: from the part to its side, from the crown all round, the fringe forward.
    let cx,cz;
    if(f) {cx=(f.even ? 0 : side*f.sides)+(style.part===null ? 0.07*x : .05*x);cz=1;}
    else if(style.part===null) {               // at the whorl itself hair lies every way, or it would leave a dent
      const w=2.6*Math.exp(-size*size/14);cx=x/size+w*stray[0];cz=(z+8.5)/size+w*stray[1];
    } else {const back=ease(-5.5,-11,r[2]+4*stray[0]);cx=mix(side,.13*x+stray[1],back);cz=mix(-.28-.10*Math.max(0,z)-(zone ? 0 : (style.sweep||0)*ease(84,58,degrees(r[0],r[2]))),-1,back);}
    const near=ease(4.5,.5,here-want), flat=ease(.35,.95,g[1]);       // combing matters on top, where hair can't hang
    let tx=cx*(.35+flat)*near+lean,ty=-(up ? .25 : 1)*(1-.75*flat),tz=cz*(.25+flat)*near;
    if(up) {const s=ease(4.5,1,arc);ty+=1.5*s;tz+=.2*s;tx+=.7*side*(1-s);}
    const end=own ? cut : along(style.ends,a)+shorter, last=y-end<flip && (arc>2.5 || y<end+1);
    if(!last) {const s=clamp((want-here)*1.3,-2.6,1.6);tx+=s*g[0];ty+=s*g[1];tz+=s*g[2];}
    else {
      tail+=STEP;
      const w=bend*Math.PI/180*Math.min(1,tail/flip), h=Math.hypot(g[0],g[2])||1;
      tx=g[0]/h*Math.sin(w)+(f?.hook ? -1.25*side*Math.min(1,tail/flip) : 0)+.4*lean;ty=-Math.cos(w);tz=g[2]/h*Math.sin(w);
      if(tail>flip || y<end-1.5) break;
    }
    const turn=last ? .5 : .42, m=Math.hypot(tx,ty,tz)||1;
    for(const [i,q] of [tx,ty,tz].entries()) d[i]=mix(d[i],q/m,turn);
    const l=Math.hypot(...d)||1;d[0]/=l;d[1]/=l;d[2]/=l;
    x+=STEP*d[0];y+=STEP*d[1];z+=STEP*d[2];arc+=STEP;
    if(!f && z>-3.2) {
      const w=along(OPEN,y)-(zone?.inset??0)-(1.0*v), miss=w-side*x;
      if(miss>0 && miss<6) x+=side*Math.min(.5*miss,.42);
    }
    const deep=.12+.10*u-skin(x,y,z);
    if(deep>0) {slope(x,y,z,g);x+=deep*g[0];y+=deep*g[1];z+=deep*g[2];}
    if(!last) {                                          // no lock leaves the outline it belongs to
      const over=skin(x,y,z)-1.12*want-.12;
      if(over>0) {slope(x,y,z,g);const e=Math.min(.4*over,.4);x-=e*g[0];y-=e*g[1];z-=e*g[2];}
    }
    out.push(x,y,z);
  }
  return finish(style,{u,side,fringe,zone,tie:null,r},out,phase,f ? .6 : 1);
}

// The wave, in step with the locks beside it, and each point's way out of the head.
function finish(style,lock,out,phase,much,knot=0) {
  const n=out.length/3, [high0,long,from]=style.wave, g=[0,0,0];
  if(high0) for(let i=1;i<n;i++) {
    const s=i/n, w=much*high0*ease(from*.5,from+.25,s)*(knot ? ease(knot,knot+8,i) : 1), q=2*Math.PI*i*STEP/long+phase;
    slope(out[3*i],out[3*i+1],out[3*i+2],g);
    const h=Math.hypot(g[0],g[2])||1, o=w*Math.sin(q), b=.8*w*Math.cos(q);
    out[3*i]+=o*g[0]/h+b*g[2]/h;out[3*i+2]+=o*g[2]/h-b*g[0]/h;out[3*i+1]+=.2*o;
  }
  for(let i=1;i<n;i++) overEar(style,out,3*i);
  const normals=new Float32Array(out.length);
  for(let i=0;i<n;i++) normals.set(slope(out[3*i],out[3*i+1],out[3*i+2],g),3*i);
  return {...lock,p:out,n,normals,knot};
}

// A lock that is gathered: over the head to the tie, then on as a tail that falls or as a bun wound round itself.
function bind(style,{r,side,tie},random,phase) {
  const u=random(), g=[0,0,0], out=[...r], to=tie.at, room=mix(.12,1,u), d=[0,0,0];
  let [x,y,z]=r, knot=0;
  slope(x,y,z,d);
  for(let k=1;k<60;k++) {
    const v=[to[0]-x,to[1]-y,to[2]-z], far=Math.hypot(...v);
    if(far<1.1) break;
    slope(x,y,z,g);
    const here=skin(x,y,z), dot=v[0]*g[0]+v[1]*g[1]+v[2]*g[2], want=(along(style.body,y)*(tie.flat??1)+(tie.puff||0)*ease(6,14,y)*ease(2,7,far))*room;
    const flat=ease(1,5,far), lift=clamp((want*ease(0,style.soft ? 7 : 2.5,k*STEP)-here)*.9,-.8,.8)*flat;      // keep to the head until the tie is near
    const t=[0,1,2].map(q=>(v[q]-flat*dot*g[q])/far+lift*g[q]), m=Math.hypot(...t)||1;
    for(let q=0;q<3;q++) d[q]=mix(d[q],t[q]/m,.55);
    const l=Math.hypot(...d)||1;x+=STEP*d[0]/l;y+=STEP*d[1]/l;z+=STEP*d[2]/l;
    const deep=.12+.1*u-skin(x,y,z);
    if(deep>0) {slope(x,y,z,g);x+=deep*g[0];y+=deep*g[1];z+=deep*g[2];}
    out.push(x,y,z);
  }
  knot=out.length/3;
  const w=tie.way, a=Math.abs(w[0])<.9 ? [1,0,0] : [0,1,0];                 // two directions across the tie's
  let e=[w[1]*a[2]-w[2]*a[1],w[2]*a[0]-w[0]*a[2],w[0]*a[1]-w[1]*a[0]];const le=Math.hypot(...e);e=e.map(q=>q/le);
  const h=[w[1]*e[2]-w[2]*e[1],w[2]*e[0]-w[0]*e[2],w[0]*e[1]-w[1]*e[0]];
  const angle=6.283*random();
  if(tie.bun) {
    // Wound round a ball beyond the tie, each lock at its own height, so that turns cross and cover one another.
    const R=tie.bun*(.62+.38*Math.sqrt(random())), tilt=(random()-.5)*1.5, slant=.5*(random()-.5), way=random()<.8 ? 1 : -1;
    const lean=1.1*(random()-.5)*2, about=6.283*random(), steps=Math.round(1.6*6.283*R*.8/STEP);
    for(let k=1;k<=steps;k++) {
      const s=k/steps, turn=angle+way*s*1.6*6.283, up=clamp(-1.15+2.4*ease(0,.35,s)*.5+tilt*ease(.1,.5,s)+slant*Math.sin(turn),-1.3,1.35);
      // Its circle leans its own way, so that the top is covered too.
      let c=R*Math.cos(up)*Math.cos(turn),q=R*Math.cos(up)*Math.sin(turn),v=R*Math.sin(up);
      const l=lean*ease(.08,.4,s),ca=Math.cos(about),sa=Math.sin(about),across=c*ca+q*sa,turned=across*Math.cos(l)-v*Math.sin(l);
      v=across*Math.sin(l)+v*Math.cos(l)+.86*tie.bun;c+=(turned-across)*ca;q+=(turned-across)*sa;
      const near=ease(0,.12,s);
      const aim=[0,1,2].map(i=>to[i]+c*e[i]+q*h[i]+v*w[i]);
      out.push(mix(x,aim[0],near),mix(y,aim[1],near),mix(z,aim[2],near));
    }
  } else {
    const spread=.55*Math.sqrt(random()), dir=[0,1,2].map(i=>w[i]+spread*(Math.cos(angle)*e[i]+Math.sin(angle)*h[i]));
    const long=tie.tail*(.62+.38*random()), wide=1.5+1.5*random();
    for(let s=0;s<long;s+=STEP) {
      const l=Math.hypot(...dir)||1;
      x+=STEP*dir[0]/l;y+=STEP*dir[1]/l;z+=STEP*dir[2]/l;
      dir[1]-=.105*ease(1,5,s);                          // it stands, bends over and falls
      dir[0]*=.985;dir[2]*=.955;
      const deep=wide*ease(0,4,s)-skin(x,y,z);
      if(deep>0) {slope(x,y,z,g);const q=Math.min(.35,deep);x+=q*g[0];y+=q*g[1]*.3;z+=q*g[2];dir[2]+=.05*g[2];}
      out.push(x,y,z);
    }
  }
  return finish(style,{u,side,fringe:false,zone:null,tie,r},out,phase,tie.bun ? .5 : 1,knot);
}

// A lock that is the mean of its neighbours, nearer ones first: a blunt edge has no gaps between locks.
function between(close,far) {
  close.sort((a,b)=>a[0]-b[0]);
  const parts=close.map(([d,l])=>[1/(d+.35+.3*far),l]), sum=parts.reduce((t,[w])=>t+w,0), n=Math.min(...parts.map(([,l])=>l.n));
  const p=new Float32Array(3*n),normals=new Float32Array(3*n),r=[0,0,0];
  for(const [w,l] of parts) {
    const e=w/sum;
    for(const k of [0,1,2]) r[k]+=e*l.r[k];
    for(let i=0;i<n;i++) {const j=i*(l.n-1)/(n-1),a=Math.min(l.n-2,j|0),f=j-a;for(const k of [0,1,2]) {
      p[3*i+k]+=e*mix(l.p[3*a+k],l.p[3*a+3+k],f);normals[3*i+k]+=e*mix(l.normals[3*a+k],l.normals[3*a+3+k],f);}}
  }
  return {...close[0][1],p,normals,n,r};
}

// A fine short hair at the edge of the scalp, too short to be tied: it follows the others for a little and strays.
function wisp(style,random,rows,{P,W,N,T,tone}) {
  const {p}=head(), g=[0,0,0];
  let q=null;
  for(let k=0;k<400 && !q;k++) {
    const i=3*(random()*p.length/3|0), v=inside(p[i],p[i+1],p[i+2]);
    if(v>-.45 && v<.9 && !(Math.abs(p[i])>8.4 && p[i+2]>-9 && p[i+1]<4.4)) q=[p[i]+.3*(random()-.5),p[i+1]+.4*(random()-.5),p[i+2]];
  }
  if(!q) return 0;
  const to=(style.ties.find(t=>t.has(...q))||style.ties[0]).at, long=1.2+3.2*random()**2, stray=[random()-.5,random()-.5,random()-.5];
  const lift=.05+.35*random(), tint=random(), w=.020+.014*random();
  let [x,y,z]=q;
  const d=[0,1,2].map(k=>to[k]-q[k]), m=Math.hypot(...d);
  for(const k of [0,1,2]) d[k]=d[k]/m+.6*stray[k];
  for(let i=0;i<rows;i++) {
    const r=i/(rows-1), step=long/(rows-1);
    slope(x,y,z,g);
    const off=lift*Math.sin(Math.PI*Math.min(1,.15+.7*r))+.03-skin(x,y,z), dot=d[0]*g[0]+d[1]*g[1]+d[2]*g[2];
    const t=[0,1,2].map(k=>d[k]-dot*g[k]), l=Math.hypot(...t)||1;
    for(const k of [0,1,2]) t[k]/=l;
    const at=[x+off*g[0],y+off*g[1],z+off*g[2]], b=[t[1]*g[2]-t[2]*g[1],t[2]*g[0]-t[0]*g[2],t[0]*g[1]-t[1]*g[0]], e=w*mix(.5,1,ease(0,.2,r))*(1-.85*ease(.35,1,r));
    P.push(...at);T.push(...t);N.push(...g);tone.push(.72,tint);for(const k of [0,1,2]) W.push(e*b[k]);
    x=at[0]+step*t[0];y=at[1]+step*t[1];z=at[2]+step*t[2];d[1]-=.35*step*r;
  }
  return 1;
}

/** Grow a style on the template's head: ribbons as rows of `rows` points with a direction across and a shade. */
export function groom(id,{share:amount=1}={}) {
  const style=STYLES[id], locks=style.locks??560, rows=style.rows??15, strands=Math.round(amount*(style.strands??8200)), random=dice(1+Object.keys(STYLES).indexOf(id)*101);
  const seeds=plant(style,random,locks), all=seeds.map(s=>{
    const a=Math.atan2(s.r[0],s.r[2]+6);
    return (s.tie ? bind : lay)(style,s,random,style.loose ? 6.28*random() : 1.2*Math.sin(2*a)+.8*Math.sin(3*a+s.r[1]*.4)+.5*random());
  });
  const roots=plant(style,random,strands), P=[], W=[], N=[], T=[], tone=[];
  const g=[0,0,0];
  let made=0;
  for(const s of roots) {
    let best=null,far=Infinity;
    const even=s.fringe ? style.front.even : s.zone?.blunt, close=[];
    for(const l of all) {
      if(!s.tie && !(even && s.fringe) && l.side!==s.side && Math.abs(s.r[0])>.2 || l.fringe!==s.fringe || l.zone!==s.zone || l.tie!==s.tie || l.n<4) continue;
      const d=(l.r[0]-s.r[0])**2+(l.r[1]-s.r[1])**2+(l.r[2]-s.r[2])**2;
      if(d<far) {far=d;best=l;}
      if(even) {close.push([d,l]);if(close.length>5) {close.sort((a,b)=>a[0]-b[0]);close.length=5;}}
    }
    if(!best || far>20) continue;
    if(even) best=between(close,far);
    const l=best, blunt=l.fringe ? style.front.blunt||style.blunt : l.zone ? l.zone.blunt : style.blunt;
    const share=(blunt ? .97+.03*random() : .80+.20*random())*(l.n-1), q=l.p, tint=random();
    const off=[0,1,2].map(k=>s.r[k]-l.r[k]), fuzz=[random()-.5,random()-.5,random()-.5], tight=even ? 1 : style.tight??(blunt ? .75 : .38), edge=style.soft ? .45+.55*ease(0,2.4,inside(...s.r)) : 1;
    // The offset keeps its place across and over the lock as the lock bends.
    let b0=0,n0=0;
    const turn=(random()-.5)*1.1;
    for(let i=0;i<rows;i++) {
      const v=share*i/(rows-1), j=Math.min(l.n-2,v|0), e=v-j, at=[0,1,2].map(k=>mix(q[3*j+k],q[3*j+3+k],e));
      const c=Math.max(0,j-1),f=Math.min(l.n-1,j+2), t=[0,1,2].map(k=>q[3*f+k]-q[3*c+k]), m=Math.hypot(...t)||1;
      for(const k of [0,1,2]) t[k]/=m;
      for(const k of [0,1,2]) g[k]=mix(l.normals[3*j+k],l.normals[3*j+3+k],e);
      const dot=g[0]*t[0]+g[1]*t[1]+g[2]*t[2], n=g.map((w,k)=>w-dot*t[k]), h=Math.hypot(...n);
      if(h<.15) {n[0]=t[1];n[1]=-t[0];n[2]=0;}
      const hh=Math.hypot(...n)||1;for(const k of [0,1,2]) n[k]/=hh;
      const b=[t[1]*n[2]-t[2]*n[1],t[2]*n[0]-t[0]*n[2],t[0]*n[1]-t[1]*n[0]];
      if(i===0) {b0=off[0]*b[0]+off[1]*b[1]+off[2]*b[2];n0=off[0]*n[0]+off[1]*n[1]+off[2]*n[2];}
      const r=i/(rows-1), s1=l.knot ? v<l.knot ? mix(1,.10,ease(0,l.knot,v)) : mix(.10,l.tie.bun ? .16 : .42,ease(l.knot,l.knot+9,v)) : mix(1,tight,ease(.15,1,r));
      const loose=l.knot ? .22*ease(l.knot,l.knot+12,v) : .32*r;
      for(const k of [0,1,2]) at[k]+=s1*(b0*b[k]+n0*n[k])+loose*fuzz[k]+(i===0 ? s.r[k]-l.r[k]-b0*b[k]-n0*n[k] : 0);
      const cover=skin(at[0],at[1],at[2]);
      if(i && cover<.08) for(const k of [0,1,2]) at[k]+=(.08-cover)*g[k];
      if(i) overEar(style,at,0);
      const outer=along(style.body,at[1])*(l.zone?.body??1)+.2;
      let shade=clamp(.34+.66*ease(.05,.9,cover/outer),0,1)*(.86+.14*ease(0,.3,r));
      if(l.knot) shade=mix(.62+.38*l.u,1,.35)*(1-.45*Math.exp(-(((v-l.knot)/3)**2)));   // darkest where it is tied

      const w=.062*Math.sqrt(8200/strands)*(blunt ? 1-.35*ease(.9,1,r) : 1-.75*ease(.7,1,r));
      const w1=w*edge*(style.soft ? mix(.3,1,ease(0,.10,r)) : 1), co=Math.cos(turn),si=Math.sin(turn);
      P.push(...at);T.push(...t);N.push(...(h<.15 ? n : g));tone.push(shade,tint);
      for(const k of [0,1,2]) W.push(w1*(co*b[k]+si*n[k]));
    }
    made++;
  }
  if(style.soft) for(let i=0;i<300;i++) made+=wisp(style,random,rows,{P,W,N,T,tone});
  return {id,rows,strands:made,points:Float32Array.from(P),across:Float32Array.from(W),normals:Float32Array.from(N),
    along:Float32Array.from(T),tone:Float32Array.from(tone)};
}

/** The grown style on a fitted face, as triangles. */
export function wear({rows,strands,points,across,normals,along:way,tone},warp) {
  const n=2*rows*strands, position=new Float32Array(3*n), normal=new Int8Array(4*n), tangent=new Int8Array(4*n), shade=new Uint8Array(4*n);
  const index=new Uint32Array(6*(rows-1)*strands), at=[0,0,0];
  for(let i=0;i<rows*strands;i++) {
    warp(points[3*i],points[3*i+1],points[3*i+2],at);
    for(let s=0;s<2;s++) {
      const o=2*i+s;
      for(let k=0;k<3;k++) {
        position[3*o+k]=at[k]+(s ? 1 : -1)*warp.size*across[3*i+k];
        normal[4*o+k]=127*normals[3*i+k];tangent[4*o+k]=127*way[3*i+k];
      }
      shade[4*o]=255*tone[2*i];shade[4*o+1]=255*tone[2*i+1];
    }
  }
  for(let s=0,q=0;s<strands;s++) for(let r=0;r<rows-1;r++) {
    const o=2*(s*rows+r);index.set([o,o+1,o+2,o+1,o+3,o+2],q);q+=6;
  }
  return {position,normal,tangent,shade,index};
}
