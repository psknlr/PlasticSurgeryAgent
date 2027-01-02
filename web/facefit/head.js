// A plain head for a fitted face: skull, ears and neck from a few numbers, moved to the face, joined to its edge and
// coloured from its skin. No picture shows what is behind that edge well enough to measure, so this part is a stand-in
// for every person, kept apart from the reconstruction. The styles (styles.js) grow on the same head.
//
// Units on the template's head: about a centimetre, x to the subject's left, y up, z out of the face.
import {surfaceNets,facing} from "./hair.js?v=real1";
import {follow,neighbours,vertexNormals} from "./surface.js?v=real1";

export const clamp=(v,a,b)=>v<a?a:v>b?b:v, mix=(a,b,t)=>a+t*(b-a);
export const ease=(a,b,v)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
export const along=(knots,x)=>{
  if(x<=knots[0][0]) return knots[0][1];
  for(let i=1;i<knots.length;i++) if(x<=knots[i][0]) {
    const [a,u]=knots[i-1],[b,v]=knots[i];return mix(u,v,(x-a)/(b-a));
  }
  return knots.at(-1)[1];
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
  return blend(blend(skull,jaw,3),-blend(-neck,-(y+1),3.5),2.6);
}
// The ear's own frame: `a` away from the head, `b` up, `c` towards the face. It is turned out towards the back.
const earFrame=(x,y,z)=>{const c=z+5.6-.16*(y-1);return [Math.abs(x)-8.35+.32*c,y-1.0-.10*c,c];};
/** A plain egg round the ear, for hair to go around. */
export const ear=(x,y,z)=>{const [a,b,c]=earFrame(x,y,z);return egg(a,b,c,[0,0,0],[1.0,3.0,1.8]);};
// The ear itself: a thin bowl with a rolled rim, the forked fold inside it, the hollow, the two knobs at it and the lobe.
// Lines on it are [c, b, a, thickness] corners, rounded.
const rounded=(line,closed,fine)=>{
  const n=line.length, at=i=>closed ? line[(i+n)%n] : line[clamp(i,0,n-1)], out=[];
  for(let i=0;i<(closed ? n : n-1);i++) for(let f=0;f<fine;f++) {
    const s=f/fine,[p,q,r,o]=[at(i-1),at(i),at(i+1),at(i+2)];
    out.push(q.map((v,k)=>v+.5*s*(r[k]-p[k]+s*(2*p[k]-5*v+4*r[k]-o[k]+s*(3*(v-r[k])+o[k]-p[k])))));
  }
  if(!closed) out.push(line.at(-1));
  return out;
};
const OUTLINE=rounded([[1.3,.45],[1.4,1.35],[1.12,2.2],[.35,2.76],[-.65,2.82],[-1.45,2.25],[-1.78,1.35],[-1.7,.2],[-1.35,-.9],[-.8,-1.85],[-.2,-2.6],[.5,-2.98],[1.1,-2.75],[1.3,-2.1],[1.2,-1.3],[1.25,-.5]],true,2);
const HELIX=rounded([[.45,-.25,-.12,.13],[.95,.12,.02,.2],[1.25,.75,-.04,.22],[1.2,1.55,-.02,.22],[.85,2.2,.07,.23],[.2,2.62,.17,.25],[-.65,2.62,.25,.26],[-1.28,2.05,.27,.25],[-1.54,1.25,.27,.24],[-1.47,.2,.25,.22],[-1.16,-.8,.2,.2],[-.68,-1.65,.1,.16],[-.2,-2.2,0,.12]],false,2);
const FOLD=rounded([[.05,1.85,-.02,.14],[-.5,1.35,.07,.2],[-.86,.6,.12,.23],[-.88,-.25,.13,.23],[-.55,-1.0,.12,.22],[-.05,-1.42,.12,.22]],false,2), FORK=rounded([[-.72,.95,.08,.18],[-.2,.98,.03,.17],[.45,1.12,-.08,.13]],false,2);
const tube=(line,a,b,c)=>{
  let best=Infinity;
  for(let i=1;i<line.length;i++) {
    const p=line[i-1],q=line[i],u=q[0]-p[0],v=q[1]-p[1],w=q[2]-p[2];
    const t=clamp(((c-p[0])*u+(b-p[1])*v+(a-p[2])*w)/(u*u+v*v+w*w),0,1);
    best=Math.min(best,Math.hypot(c-p[0]-t*u,b-p[1]-t*v,a-p[2]-t*w)-mix(p[3],q[3],t));
  }
  return best;
};
// How far outside the outline a place is, seen from the side.
const beyond=(b,c)=>{
  let best=Infinity,within=false;
  for(let i=0,j=OUTLINE.length-1;i<OUTLINE.length;j=i++) {
    const p=OUTLINE[j],q=OUTLINE[i],u=q[0]-p[0],v=q[1]-p[1],t=clamp(((c-p[0])*u+(b-p[1])*v)/(u*u+v*v),0,1);
    best=Math.min(best,(c-p[0]-t*u)**2+(b-p[1]-t*v)**2);
    if(p[1]>b!==q[1]>b && c<(q[0]-p[0])*(b-p[1])/(q[1]-p[1])+p[0]) within=!within;
  }
  return (within ? -1 : 1)*Math.sqrt(best);
};
const auricle=(x,y,z)=>{
  const [a,b,c]=earFrame(x,y,z), rough=egg(a,b,c,[-.3,0,-.1],[1.5,3.4,2.1]);
  if(rough>1) return rough;
  const out=beyond(b,c), deep=clamp(-out/1.5,0,1), low=ease(-1.5,-2.3,b);
  const sheet=Math.abs(a-mix(.10-.34*(1-(1-deep)**2),.02,low))-mix(.15,.21,low);
  let d=-blend(-sheet,-out,.3);
  d=blend(d,tube(HELIX,a,b,c),.2);
  d=blend(d,Math.min(tube(FOLD,a,b,c),tube(FORK,a,b,c)),.3);
  d=blend(d,egg(a,b,c,[.02,-2.3,.45],[.27,.62,.75]),.45);                                      // lobe
  d=blend(d,egg(a,b,c,[.02,-.62,1.12],[.28,.52,.36]),.3);                                       // the knob in front
  d=blend(d,egg(a,b,c,[.10,-1.5,.25],[.24,.27,.36]),.25);                                       // and the one below
  d=-blend(-d,egg(a,b,c,[.20,-.55,.38],[.62,.72,.74]),.18);                                     // the hollow
  return blend(d,egg(a,b,c,[-1.05,-.1,.2],[1.05,1.9,1.15]),.5);                                  // what it grows from
};
export const slope=(x,y,z,out)=>{
  const h=.05,a=skin(x+h,y,z)-skin(x-h,y,z),b=skin(x,y+h,z)-skin(x,y-h,z),c=skin(x,y,z+h)-skin(x,y,z-h),n=Math.hypot(a,b,c)||1;
  out[0]=a/n;out[1]=b/n;out[2]=c/n;return out;
};
const FLOOR=-15.5, EAR=.12;
let bald=null;
const solid=(f,low,cell,n)=>{
  const field=new Float32Array(n[0]*n[1]*n[2]);
  for(let k=0,i=0;k<n[2];k++) for(let j=0;j<n[1];j++) for(let h=0;h<n[0];h++,i++)
    field[i]=.5-clamp(f(low[0]+h*cell,low[1]+j*cell,low[2]+k*cell)*.21/cell,-1,1);
  const {p,t}=surfaceNets(field,n);
  for(let i=0;i<p.length;i++) p[i]=low[i%3]+cell*p[i];
  return {p,t};
};
/** The stand-in head as a mesh, made once: {p, t, n, shade (light that reaches a corner), first (index of the ears)}.
 * The ears are finer pieces that end just under the skin they grow from. */
export function head() {
  if(bald) return bald;
  const plain=solid((x,y,z)=>Math.max(skin(x,y,z),FLOOR-y),[-11.2,-16.4,-17.6],.42,[54,80,63]), first=plain.p.length/3;
  const whole=(x,y,z)=>blend(skin(x,y,z),auricle(x,y,z),.35), left=solid(whole,[5.6,-3.0,-9.0],EAR,[5.4,8.7,6.9].map(v=>Math.ceil(v/EAR)));
  const out=[], seat=new Int32Array(left.p.length/3).fill(-1), p=Array.from(plain.p), t=Array.from(plain.t), shade=new Array(first).fill(1);
  const stands=i=>out[i]??=skin(left.p[3*i],left.p[3*i+1],left.p[3*i+2]);
  const keep=[];
  for(let q=0;q<left.t.length;q+=3) if([0,1,2].some(k=>stands(left.t[q+k])>.012)) keep.push(left.t[q],left.t[q+1],left.t[q+2]);
  const g=[0,0,0], used=[];
  for(const i of keep) if(seat[i]<0) {
    seat[i]=used.length;used.push(i);
    let [x,y,z]=[left.p[3*i],left.p[3*i+1],left.p[3*i+2]];
    const h=.05;
    for(const [k,[u,v,w]] of [[1,0,0],[0,1,0],[0,0,1]].entries()) g[k]=whole(x+h*u,y+h*v,z+h*w)-whole(x-h*u,y-h*v,z-h*w);
    const l=Math.hypot(...g)||1;
    // Folds see less of the sky: how much closer the surface is, a step out, than on an open one.
    let open=0;for(const r of [.25,.55,.95]) open+=clamp(whole(x+r*g[0]/l,y+r*g[1]/l,z+r*g[2]/l)/r,0,1)/3;
    shade.push(mix(.60,1.03,ease(.15,1,open)));
    const sink=ease(.10,0,stands(i))*.03;
    p.push(x-sink*g[0]/l,y-sink*g[1]/l,z-sink*g[2]/l);
  }
  const lit=shade.slice(first);
  for(const i of used) p.push(-p[3*(first+seat[i])],p[3*(first+seat[i])+1],p[3*(first+seat[i])+2]);
  shade.push(...lit);
  for(let q=0;q<keep.length;q+=3) t.push(first+seat[keep[q]],first+seat[keep[q+1]],first+seat[keep[q+2]]);
  for(let q=0;q<keep.length;q+=3) t.push(...[0,2,1].map(k=>first+used.length+seat[keep[q+k]]));
  const P=Float32Array.from(p),T=Uint32Array.from(t);
  return bald={p:P,t:T,n:facing(P,T),shade:Float32Array.from(shade),first};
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
  const R=2*2.1**2, FAR=Math.exp(-60/R);
  return Object.assign((x,y,z,out)=>{
    let s=.05,u=0,v=0,w=0;
    for(let q=0;q<m;q++) {
      const d=(x-from[3*q])**2+(y-from[3*q+1])**2+(z-from[3*q+2])**2;
      if(d>60) continue;
      const e=Math.exp(-d/R)-FAR;s+=e;u+=e*left[3*q];v+=e*left[3*q+1];w+=e*left[3*q+2];
    }
    out[0]=place(x,y,z,0)+u/s;out[1]=place(x,y,z,1)+v/s;out[2]=place(x,y,z,2)+w/s;return out;
  },{size:even});
}

// ---- joined to a face --------------------------------------------------------------------------------------------------
/** The corners of a surface's open edge. */
export function edgeOf(triangles) {
  const count=new Map(), n=triangles.reduce((a,b)=>Math.max(a,b),0)+1;
  for(let q=0;q<triangles.length;q+=3) for(let k=0;k<3;k++) {
    const a=triangles[q+k],b=triangles[q+(k+1)%3],key=Math.min(a,b)*n+Math.max(a,b);
    count.set(key,(count.get(key)||0)+1);
  }
  const out=new Set();
  for(const [key,c] of count) if(c===1) {out.add(Math.floor(key/n));out.add(key%n);}
  return [...out];
}
// The same for a mesh whose corners are doubled where its picture changes: they are told apart by place alone.
const alike=p=>{
  const name=new Map(), one=new Uint32Array(p.length/3);
  for(let i=0;i<one.length;i++) {const k=p[3*i]+","+p[3*i+1]+","+p[3*i+2];if(!name.has(k)) name.set(k,i);one[i]=name.get(k);}
  return one;
};
const openEdge=(p,triangles)=>{
  const one=alike(p), edge=new Set(edgeOf(Uint32Array.from(triangles,i=>one[i])));
  return {has:i=>edge.has(one[i])};
};
/** Finds the nearest of some points quickly: a search in boxes. Returns f(x,y,z) => index, with f.d the distance. */
export function finder(p,ids,cell) {
  const at=v=>Math.floor(v/cell), m=ids.length, low=[Infinity,Infinity,Infinity], high=[-Infinity,-Infinity,-Infinity];
  for(let q=0;q<m;q++) for(let k=0;k<3;k++) {const a=at(p[3*ids[q]+k]);if(a<low[k]) low[k]=a;if(a>high[k]) high[k]=a;}
  // The boxes lie in one row, each a stretch of `list`: far quicker to look up than by name.
  const [A,B,C]=m ? low.map((l,k)=>high[k]-l+1) : [0,0,0];
  if(!(A*B*C<3e7)) throw Error("finder: points too far apart");
  const start=new Uint32Array(A*B*C+1), box=new Uint32Array(m), list=new Uint32Array(m);
  for(let q=0;q<m;q++) {const i=3*ids[q];box[q]=((at(p[i])-low[0])*B+at(p[i+1])-low[1])*C+at(p[i+2])-low[2];start[box[q]+1]++;}
  for(let k=0;k<A*B*C;k++) start[k+1]+=start[k];
  const next=start.slice();for(let q=0;q<m;q++) list[next[box[q]]++]=ids[q];
  const f=(x,y,z,far=6)=>{
    const a=at(x)-low[0],b=at(y)-low[1],c=at(z)-low[2];let best=Infinity,who=-1;
    for(let r=0;r<=far;r++) {
      if(best<=((r-1)*cell)**2 && r) break;
      for(let u=Math.max(-r,-a);u<=r && a+u<A;u++) for(let v=Math.max(-r,-b);v<=r && b+v<B;v++) {
        const row=((a+u)*B+b+v)*C, side=u===r || u===-r || v===r || v===-r;
        for(let w=-r;w<=r;w+=side || !r ? 1 : 2*r) {
          if(c+w<0 || c+w>=C) continue;
          for(let k=start[row+c+w],end=start[row+c+w+1];k<end;k++) {
            const i=list[k],o=3*i,d=(p[o]-x)**2+(p[o+1]-y)**2+(p[o+2]-z)**2;if(d<best) {best=d;who=i;}
          }
        }
      }
    }
    f.d=Math.sqrt(best);return who;
  };
  f.near=(x,y,z)=>{
    const out=[],a=at(x)-low[0],b=at(y)-low[1],c=at(z)-low[2];
    for(let u=Math.max(0,a-1);u<=a+1 && u<A;u++) for(let v=Math.max(0,b-1);v<=b+1 && v<B;v++) for(let w=Math.max(0,c-1);w<=c+1 && w<C;w++)
      for(let k=start[(u*B+v)*C+w],end=start[(u*B+v)*C+w+1];k<end;k++) out.push(list[k]);
    return out;
  };
  return f;
}
/** How opaque the face is towards its edge, 0..1 by vertex: over the last `width` it gives way to the head under it. */
export function edgeFade(positions,triangles,width) {
  const edge=finder(positions,edgeOf(triangles),width);
  return Float32Array.from({length:positions.length/3},(_,i)=>{
    edge(positions[3*i],positions[3*i+1],positions[3*i+2],2);return ease(.05,1,Math.min(edge.d/width,1));});
}

const BAND=1.5, UNDER=.03, REACH=6;                   // overlap with the face, its depth there, how far it is bent to fit
/** Bends the head so that it runs on from the face, and stays under the person's own hair. */
function join(p,t,first,scalps,deep,u,face,hair) {
  const n=p.length/3, rest=Float64Array.from(p), aim=rest.slice(), weight=new Float64Array(n), drop=new Uint8Array(n), under=new Uint8Array(n);
  const v=face.positions, many=v.length/3, skinN=vertexNormals(v,face.triangles), edge=edgeOf(face.triangles);
  const toEdge=finder(v,edge,u);
  const depth=Float32Array.from({length:many},(_,i)=>{toEdge(v[3*i],v[3*i+1],v[3*i+2],2);return Math.min(9,toEdge.d/u);});
  const toFace=finder(v,Array.from({length:many},(_,i)=>i),1.2*u), fromEdge=finder(v,edge,3.2*u);
  const nearFace=new Int32Array(n).fill(-1), away=new Float32Array(n);
  for(let i=0;i<n;i++) {
    const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]], f=toFace(x,y,z,3);
    fromEdge(x,y,z,2);away[i]=Math.min(9,fromEdge.d/u);
    if(i<first && f>=0 && depth[f]>.2) {
      under[i]=1;
      if(depth[f]>BAND+.3) {drop[i]=1;continue;}
      const q=3*f;
      const off=(x-v[q])*skinN[q]+(y-v[q+1])*skinN[q+1]+(z-v[q+2])*skinN[q+2]+UNDER*u;
      for(let k=0;k<3;k++) aim[3*i+k]=p[3*i+k]-off*skinN[q+k];
      weight[i]=1;nearFace[i]=f;
    } else weight[i]=.5*ease(.35*REACH,REACH,away[i])**2;
  }
  const cover=new Float32Array(n), gap=new Float32Array(n).fill(99), dye=new Float32Array(3*n), past=new Float32Array(n);
  if(hair) {
    const h=hair.positions, rim=openEdge(h,hair.triangles), toHair=finder(h,Array.from({length:h.length/3},(_,j)=>j),1.5*u);
    for(let i=0;i<n;i++) if(!drop[i]) {
      const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]], j=toHair(x,y,z,7), near=j<0 ? [] : [...toHair.near(x,y,z),j], d=toHair.d;
      if(!near.length) continue;
      gap[i]=d/u;past[i]=rim.has(j) ? ease(.25,.7,d/u) : 0;       // past the hair's edge
      // Well inside the hairline all of it, since even thick hair has gaps; past the hair's edge hardly any.
      cover[i]=Math.max(ease(1.35,.35,d/u)*(rim.has(j) ? ease(.9,.25,d/u) : 1),i<first ? deep[i]*ease(10,6,d/u) : 0)*scalps[i];
      let s=0;
      for(const q of near) {const w=Math.exp(-((h[3*q]-p[3*i])**2+(h[3*q+1]-p[3*i+1])**2+(h[3*q+2]-p[3*i+2])**2)/(u*u));
        s+=w;for(let k=0;k<3;k++) dye[3*i+k]+=w*hair.colors[3*q+k];}
      for(let k=0;k<3;k++) dye[3*i+k]/=s||1;
      const out=[0,1,2].reduce((q,k)=>q+(p[3*i+k]-h[3*j+k])*hair.normals[3*j+k],0)/u+.3;
      if(out>0 && out<3 && !under[i] && i<first && scalps[i]>.5) {
        for(let k=0;k<3;k++) aim[3*i+k]=p[3*i+k]-out*u*hair.normals[3*j+k];
        weight[i]=1;
      }
    }
  }
  const shift=new Float64Array(3*n), zero=new Float64Array(3*n), ring=neighbours({triangles:t,n});
  for(let i=0;i<shift.length;i++) shift[i]=aim[i]-rest[i];
  const bent=follow(shift,zero,zero,new Float64Array(n),weight,ring,40,1,120,1);
  // An ear goes where the skin round it went.
  const round=[];
  const toEar=finder(p,Array.from({length:n-first},(_,i)=>first+i),1.5*u);
  for(let i=0;i<first;i++) if(!drop[i] && toEar(p[3*i],p[3*i+1],p[3*i+2],2)>=0 && toEar.d<2*u) round.push(i);
  for(let i=first;i<n;i++) {
    let s=1e-9;const m=[0,0,0];
    for(const q of round) {
      const d=((p[3*i]-p[3*q])**2+(p[3*i+1]-p[3*q+1])**2+(p[3*i+2]-p[3*q+2])**2)/(u*u);
      if(d<16) {const w=Math.exp(-d/.8);s+=w;for(let k=0;k<3;k++) m[k]+=w*bent[3*q+k];}
    }
    for(let k=0;k<3;k++) bent[3*i+k]=m[k]/s;
  }
  for(let i=0;i<bent.length;i++) bent[i]+=rest[i];
  // Where it lies under the face it has to stay there, whatever its neighbours want.
  for(let i=0;i<n;i++) if(nearFace[i]>=0) for(let k=0;k<3;k++) bent[3*i+k]=.15*bent[3*i+k]+.85*aim[3*i+k];
  return {bent,drop,away,cover,dye,gap,past,under};
}

const TILE=128, LEVEL=250;                              // the grain picture's width, and the grey that changes nothing: bright skin must fit under it
/** The fine grain of this face's skin, as a picture that repeats by mirroring: `pixels` is the face's texture (RGBA,
 * `size` wide), `uvs` and `points` belong to the landmarks. Taken where the skin is plainest. `span`: how many cm it covers. */
export function skinGrain(pixels,size,uvs,points) {
  const m=TILE+48, spots=[151,9,50,280,205,425,101,330,117,346], at=(x,y)=>{
    const o=4*(clamp(y,0,size-1)*size+clamp(x,0,size-1));return .3*pixels[o]+.59*pixels[o+1]+.11*pixels[o+2];};
  let best=null;
  for(const i of spots) {
    const x0=Math.round(uvs[2*i]*size-m/2),y0=Math.round(uvs[2*i+1]*size-m/2), g=new Float32Array(m*m);
    for(let y=0;y<m;y++) for(let x=0;x<m;x++) g[y*m+x]=at(x0+x,y0+y);
    let soft=g.slice();
    for(let r=0;r<3;r++) for(const step of [1,m]) {
      const s=soft.slice(),R=6;
      for(let a=0;a<m;a++) {
        const o=a*(step===1 ? m : 1);let sum=0;
        const v=k=>s[o+step*clamp(k,0,m-1)];
        for(let k=-R;k<=R;k++) sum+=v(k);
        for(let k=0;k<m;k++) {soft[o+step*k]=sum/(2*R+1);sum+=v(k+R+1)-v(k-R);}
      }
    }
    const tile=new Float32Array(TILE*TILE);
    let wild=0;
    for(let y=0;y<TILE;y++) for(let x=0;x<TILE;x++) {
      const o=(y+24)*m+x+24, r=g[o]/Math.max(1,soft[o])-1;
      tile[y*TILE+x]=r;wild+=Math.max(0,Math.abs(r)-.05);
    }
    if(!best || wild<best.wild) best={wild,tile,i};
  }
  const out=new Uint8ClampedArray(4*TILE*TILE);
  best.tile.forEach((r,o)=>{for(let k=0;k<3;k++) out[4*o+k]=LEVEL*(1+clamp(r,-.1,.1));out[4*o+3]=255;});
  // How many centimetres the piece is wide: from the landmarks around it.
  let cm=0,px=0;
  const far=Float64Array.from({length:468},(_,j)=>j===best.i ? Infinity : Math.hypot(uvs[2*j]-uvs[2*best.i],uvs[2*j+1]-uvs[2*best.i+1])*size), near=Math.max(.088*size,1.01*Math.min(...far));
  for(let j=0;j<468;j++) {
    const a=far[j];
    if(a<near) {px+=a;cm+=Math.hypot(...[0,1,2].map(k=>points[3*j+k]-points[3*best.i+k]));}
  }
  return {pixels:out,size:TILE,span:TILE*cm/(px||1)};
}
const linear=v=>v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;

/** The stand-in head on this face. `tone(point index)` gives the face's colour at a landmark, [r,g,b] in 0..1.
 * `face`: {positions,triangles}, the fitted surface in the warp's units, to be joined to its edge; `hair`: {positions,
 * normals,colors}, the person's own, to stay under and to shade the scalp with. */
export function makeBust(model,warp,tone,{face=null,hair=null}={}) {
  const {p,t,n,shade,first}=head(), count=p.length/3, at=[0,0,0], colors=new Float32Array(p.length);
  let moved=new Float32Array(p.length);
  const rim=RIM.map(i=>[model[3*i],model[3*i+1],model[3*i+2]]);
  const middle=(list,q=.5)=>[0,1,2].map(k=>list.map(c=>c[k]).sort((a,b)=>a-b)[list.length*q|0]);
  // The rim itself is seen at a slant and often has hair on it, so its tone is taken a little further in.
  const paint=rim.map(r=>middle(Array.from({length:468},(_,j)=>j).filter(j=>{
    const d=Math.hypot(model[3*j]-r[0],model[3*j+1]-r[1],model[3*j+2]-r[2]);return d>1.2 && d<3.5;}).map(tone)));
  // Elsewhere the skin is as on the cheeks and the forehead, not as in the shadow under the jaw or in a beard.
  const usual=middle([151,9,108,337,50,280,101,330,117,346,118,347].map(tone)), scalped=new Float32Array(count), thin=new Float32Array(count), uvs=new Float32Array(2*count);
  for(let i=0;i<count;i++) {
    let [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]];
    x-=.04*n[3*i];y-=.04*n[3*i+1];z-=.04*n[3*i+2];
    warp(x,y,z,at);moved.set(at,3*i);
    scalped[i]=scalp(p[3*i],p[3*i+1],p[3*i+2]);
    thin[i]=.85*ease(-.2,3.2,inside(p[3*i],p[3*i+1],p[3*i+2]));
    uvs[2*i]=8.5*Math.abs(Math.atan2(x,z+5.7));uvs[2*i+1]=y;  // cm; the same from both sides, so no seam behind
  }
  let joined=null, keep=t, deep=null;
  if(face) {
    deep=scalped.map((_,i)=>ease(1.2,3,inside(p[3*i],p[3*i+1],p[3*i+2]))*Math.max(ease(5.5,7.5,p[3*i+1]),ease(-8,-10,p[3*i+2])));
    joined=join(moved,t,first,scalped.map((v,i)=>ease(-1.7,-.2,p[3*i+1]-along(HAIRLINE,degrees(p[3*i],p[3*i+2])))), deep,warp.size,face,hair);
    moved=Float32Array.from(joined.bent);
    const {drop}=joined;
    keep=[];
    for(let q=0;q<t.length;q+=3) if(!drop[t[q]] && !drop[t[q+1]] && !drop[t[q+2]]) keep.push(t[q],t[q+1],t[q+2]);
    keep=Uint32Array.from(keep);
  }
  // Close to the face its own tone goes on: that of the nearest skin a little way in from its edge.
  const inner=[], bare=new Float32Array(p.length);
  if(face) {
    const edge=new Set(RIM);
    for(let j=0;j<468;j++) {
      const d=Math.min(...rim.map(r=>Math.hypot(model[3*j]-r[0],model[3*j+1]-r[1],model[3*j+2]-r[2])));
      if(!edge.has(j) && d>.9 && d<3.2) inner.push([face.positions[3*j],face.positions[3*j+1],face.positions[3*j+2],...tone(j)]);
    }
  }
  for(let i=0;i<count;i++) {
    const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]];
    let s=.35, c=usual.map(v=>.35*v);
    rim.forEach((r,q)=>{
      const e=Math.exp(-((x-r[0])**2+(y-r[1])**2+(z-r[2])**2)/9);s+=e;for(let k=0;k<3;k++) c[k]+=e*paint[q][k];
    });
    c=c.map(v=>v/s);
    if(inner.length) {
      // Further from the edge more of it is averaged, and it gives way to the usual tone over a hand's width.
      const out=joined.under[i] ? 0 : joined.away[i], width=(1.3+.7*out)*warp.size, m=[0,0,0];let w=1e-12;
      if(out<7) for(const q of inner) {
        const e=Math.exp(-((moved[3*i]-q[0])**2+(moved[3*i+1]-q[1])**2+(moved[3*i+2]-q[2])**2)/width**2);
        w+=e;for(let k=0;k<3;k++) m[k]+=e*q[3+k];
      }
      const far=ease(-1.5,7,out);
      c=usual.map((v,k)=>mix(m[k]/w,v,far));
    }
    // The face's own light goes over into a plain one away from it.
    const plain=.90+.08*clamp(.45*n[3*i+1]+.6*n[3*i+2]+.4,0,1)-.13*ease(-7,-10,y)*ease(-9,-3,z);
    const light=joined ? mix(1,plain,joined.under[i] ? 0 : ease(.2,4,joined.away[i])) : plain, fold=light*shade[i];
    for(let k=0;k<3;k++) {
      const own=joined ? joined.cover[i] : 0;bare[3*i+k]=fold*c[k];
      colors[3*i+k]=mix(fold*c[k],own ? .72*joined.dye[3*i+k] : 0,own);
    }
  }
  return {positions:moved,normals:facing(moved,Uint32Array.from(t)),indices:Uint32Array.from(keep),colors,scalp:scalped,thin,uvs,first,all:t,under:joined?.under,drop:joined?.drop,away:joined?.away,cover:joined?.cover,dye:joined?.dye,gap:joined?.gap,past:joined?.past,deep,bare,skinTriangles:t.subarray(0,3*t.findIndex((_,q)=>q%3===0 && t[q]>=first)/3)};
}
/** Lets the hair's edge run down onto the skin, where skin is near, so that it does not end in a lip above it.
 * `hair`: {positions,normals,triangles}; the skins: [{positions,normals}]. Changes the hair in place. */
export function tuck(hair,skins,u) {
  const {positions:p,triangles:t}=hair, n=p.length/3, one=alike(p);
  const whole=Uint32Array.from(t,i=>one[i]), toEdge=finder(p,edgeOf(whole),u);
  const at=[],up=[];
  for(const s of skins) for(let i=0;i<s.positions.length;i++) {at.push(s.positions[i]);up.push(s.normals[i]);}
  const toSkin=finder(at,Array.from({length:at.length/3},(_,i)=>i),.8*u), moved=Float32Array.from(p);
  for(let i=0;i<n;i++) {
    const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]];
    toEdge(x,y,z,2);
    const far=toEdge.d/u;if(far>1.5) continue;
    const q=toSkin(x,y,z,3);if(q<0) continue;
    const pull=ease(1.5,0,far)*ease(2.1,1.1,toSkin.d/u);
    const off=(x-at[3*q])*up[3*q]+(y-at[3*q+1])*up[3*q+1]+(z-at[3*q+2])*up[3*q+2]-.05*u;
    for(let k=0;k<3;k++) moved[3*i+k]-=pull*off*up[3*q+k];
  }
  const even=facing(moved,whole);
  p.set(moved);
  for(let i=0;i<n;i++) for(let k=0;k<3;k++) hair.normals[3*i+k]=even[3*one[i]+k];
}
/** Keeps the scalp clear of the hair over it, by a quarter of a centimetre where there is room: surfaces that touch show
 * through one another. Moves the head's corners, not the hair's. */
export function clear(bust,hair,u,room=.25) {
  const {positions:p,normals:N,first,drop,under}=bust, {positions:h,normals:up}=hair, plain=head().p, rim=openEdge(h,hair.triangles);
  const to=finder(h,Array.from({length:h.length/3},(_,i)=>i),1*u), toRim=finder(h,Array.from({length:h.length/3},(_,i)=>i).filter(i=>rim.has(i)),1*u);let moved=0;
  for(let pass=0;pass<3;pass++) for(let i=0;i<first;i++) {
    if(drop?.[i] || under?.[i] || plain[3*i+1]<along(HAIRLINE,degrees(plain[3*i],plain[3*i+2]))-1.5) continue;
    const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]], j=to(x,y,z,3);if(j<0) continue;
    toRim(x,y,z,2);
    const want=room*ease(0,1,Math.min(9,toRim.d/u))*u;
    // How far this place is under the hair, by the hair's corners round it.
    let s=0,gap=0;const n=[0,0,0];
    for(const q of to.near(x,y,z)) {
      const e=Math.exp(-((h[3*q]-x)**2+(h[3*q+1]-y)**2+(h[3*q+2]-z)**2-to.d**2)/(.12*u*u));if(e<.02) continue;
      s+=e;for(let k=0;k<3;k++) {n[k]+=e*up[3*q+k];gap+=e*(h[3*q+k]-p[3*i+k])*up[3*q+k];}
    }
    const l=Math.hypot(...n);if(!(l>.3*s)) continue;
    // At its lower edge the hair's own surface turns under and in: to keep clear of that would be to come out.
    if((n[0]*N[3*i]+n[1]*N[3*i+1]+n[2]*N[3*i+2])<.25*l) continue;
    gap/=s;if(gap>=want || gap<-1.6*u) continue;
    for(let k=0;k<3;k++) p[3*i+k]-=(want-gap)*n[k]/l;
    moved++;
  }
  return moved;
}
/** The face's soft tone at a landmark, from its texture (RGBA, `size` wide): f(index) => [r,g,b] in 0..1. */
export const toneOf=(pixels,size,uvs)=>i=>{
  const x=Math.floor(uvs[2*i]*size),y=Math.floor(uvs[2*i+1]*size),R=Math.max(1,Math.round(size/170)),step=Math.max(1,R/3|0),s=[0,0,0];
  let n=0;
  for(let b=-R;b<=R;b+=step) for(let a=-R;a<=R;a+=step) {
    const o=4*(clamp(y+b,0,size-1)*size+clamp(x+a,0,size-1));n++;for(let k=0;k<3;k++) s[k]+=pixels[o+k];
  }
  return s.map(v=>v/n/255);
};
/** The whole head round a fitted face, for the file. model: the template's points, flat; positions, uvs, triangles: the
 * face's, flat; texture: {pixels,size}; hair: growHair's result or null, whose edge is let down onto the skin. */
export function wholeHead({model,positions,uvs,triangles,texture:{pixels,size},hair,measure=null,colour=null,paint=null,film=null,hide=null}) {
  const warp=fitHead(model,positions), tone=toneOf(pixels,size,uvs);
  let own=null;
  if(hair) {
    const {pixels:a,width:w,height:h}=hair.atlas;
    own={positions:hair.positions,normals:hair.normals,triangles:hair.triangles,colors:Float32Array.from({length:hair.positions.length},(_,i)=>{
      const j=i/3|0;return a[4*(Math.min(h-1,Math.floor(hair.uvs[2*j+1]*h))*w+Math.min(w-1,Math.floor(hair.uvs[2*j]*w)))+i%3]/255;})};
  }
  const bust=makeBust(model,warp,tone,{face:{positions,triangles},hair:own}), grain=skinGrain(pixels,size,uvs,positions);
  let sides=null;
  try {sides=measure?.(bust,{positions,triangles},warp.size)||null;} catch { /* The plain head stands without it. */ }
  if(sides) {bust.positions=sides.positions;bust.normals=facing(sides.positions,bust.all);}
  bust.seen=sides ? sides.seen : new Float32Array(bust.positions.length/3);
  // And the colours that the views show there; where they show none, those beside run on.
  if(colour) try {colour(bust,{positions,triangles},hair ? [hair] : [],tone,warp.size);} catch { /* The plain tones stand. */ }
  if(hair) {
    tuck(hair,[bust,{positions,normals:vertexNormals(positions,triangles)}],warp.size);
    if(clear(bust,hair,warp.size)) bust.normals=facing(bust.positions,bust.all);
  }
  let map=null;
  if(paint && colour) try {map=paint(bust,{positions,triangles},hair ? [hair] : [],warp.size,grain,LEVEL);} catch { /* The corners' tones stand. */ }
  if(film && hair && map) try {
    const {uvs,from,triangles}=map.layout,keep=[];
    for(let q=0;q<bust.all.length;q+=3) if(!(bust.drop?.[bust.all[q]] || bust.drop?.[bust.all[q+1]] || bust.drop?.[bust.all[q+2]])) keep.push(triangles[q],triangles[q+1],triangles[q+2]);
    film(map,{positions:Float32Array.from({length:3*from.length},(_,o)=>bust.positions[3*from[o/3|0]+o%3]),uvs,triangles:keep,under:true},hair);
  } catch { /* The plain skin stands. */ }
  if(hide && hair) try {bust.hid=hide(bust,{positions,triangles},warp.size);} catch { /* The whole ear is shown. */ }
  return {...compact(bust,grain.span),...map && painted(bust,map),grain,measured:sides?.measured||{left:false,right:false,neck:0}};
}
/** Carries what lies near a face along when the face is moved: f(the face's points now, the points to write). */
export function carrier(face,points,u) {
  const from=Float32Array.from(face), rest=Float32Array.from(points), to=finder(from,Array.from({length:from.length/3},(_,i)=>i),1.5*u);
  const who=[],much=[],mine=[];
  for(let i=0;i<rest.length/3;i++) {
    const f=to(rest[3*i],rest[3*i+1],rest[3*i+2],2), w=f<0 ? 0 : ease(3,0,to.d/u);
    if(w>0) {mine.push(i);who.push(f);much.push(w);}
  }
  return (now,out)=>mine.forEach((i,q)=>{for(let k=0;k<3;k++) out[3*i+k]=rest[3*i+k]+much[q]*(now[3*who[q]+k]-from[3*who[q]+k]);});
}
/** About a centimetre in a fitted face's own units: the template's is 17.7 from the hairline to the chin. */
export const unitOf=p=>Math.hypot(p[30]-p[456],p[31]-p[457],p[32]-p[458])/17.7;
/** A head's colours (0..1, as seen) as a renderer mixes them with the grain picture. */
/** What of the head was measured, in words. measured: {left, right, neck: 0 to 1}, or null for none of it. */
export function headNote(measured) {
  const {left=false,right=false,neck=0}=measured||{}, on=[], off=[];
  if(left && right) on.push("双耳");else if(left || right) {on.push(left ? "左耳" : "右耳");off.push(left ? "右耳" : "左耳");} else off.push("耳朵");
  (neck>.2 ? on : off).push(neck>.2 && neck<.7 ? "部分颈部" : "颈部");
  return (on.length ? on.join("和")+"按视频测量；" : "")+[...off,"头骨"].join("、")+"为估计，不是本人的形状";
}
export const mixed=v=>Math.min(1,linear(v)/linear(LEVEL/255));
/** The same head for a file: only the corners in use, colours as a renderer mixes them, `span` cm to a grain picture. */
export function used(indices) {                          // the corners in the order in which the triangles come to them
  const seat=new Map();
  for(const i of indices) if(!seat.has(i)) seat.set(i,seat.size);
  return seat;
}
export function compact({positions,normals,indices,colors,uvs,seen,hid},span) {
  const seat=used(indices), corners=[...seat.keys()], triangles=indices.map(i=>seat.get(i));
  const take=(a,k,f=v=>v)=>Float32Array.from({length:k*corners.length},(_,o)=>f(a[k*corners[o/k|0]+o%k]));
  return {positions:take(positions,3),normals:take(normals,3),triangles,colors:take(colors,3,mixed),uvs:take(uvs,2,v=>v/span),seen:take(seen,1),...hid && {hid:take(hid,1)}};
}
/** What a painted head has in a file besides: corners doubled at the seams of its picture, after the others, and where all of them lie in it.
 * map: {pixels,width,height,layout} (side_skin.js). */
function painted({positions,normals,indices,all,drop,seen,hid},{layout:{uvs,from,triangles,own},...map}) {
  const seat=used(indices), extra=new Map(), out=[], n=seat.size;
  for(let q=0;q<all.length;q+=3) {
    if(drop?.[all[q]] || drop?.[all[q+1]] || drop?.[all[q+2]]) continue;
    for(let k=0;k<3;k++) {const i=triangles[q+k];if(i<own) {out.push(seat.get(i));continue;}if(!extra.has(i)) extra.set(i,n+extra.size);out.push(extra.get(i));}
  }
  const corners=[...seat.keys(),...extra.keys()], take=(a,k)=>Float32Array.from({length:k*corners.length},(_,o)=>a[k*from[corners[o/k|0]]+o%k]);
  return {positions:take(positions,3),normals:take(normals,3),seen:take(seen,1),...hid && {hid:take(hid,1)},triangles:Uint32Array.from(out),places:Float32Array.from({length:2*corners.length},(_,o)=>uvs[2*corners[o>>1]+o%2]),corners:n,map};
}
// ---- where hair grows -------------------------------------------------------------------------------------------------
export const degrees=(x,z)=>Math.atan2(Math.abs(x),z+5.7)*180/Math.PI;
export const HAIRLINE=[[0,8.9],[14,8.9],[26,8.4],[38,7.4],[46,5.6],[56,4.6],[63,3.2],[67,.8],[70,.6],[74,3.9],[95,4.9],[108,3.4],[116,-.5],[128,-4],[150,-5.4],[180,-5.6]];
/** How surely hair grows at a point of the skin, 0..1. */
export function scalp(x,y,z) {return ease(-.5,.7,y-along(HAIRLINE,degrees(x,z)));}
// Combed back, the hairline itself is seen. It is uneven, a little higher in front, and thins out over a finger's width.
export const inside=(x,y,z)=>{
  const a=degrees(x,z),s=x<0 ? 1.7 : 0;
  return y-along(HAIRLINE,a)-.55*ease(52,30,a)-.55*ease(16,34,a)*ease(50,38,a)
    -.30*Math.sin(.33*a+s)-.20*Math.sin(.81*a+2.3*s)-.12*Math.sin(1.9*a+s);
};
export const thick=(x,y,z)=>.05+.95*ease(-.1,2.3,inside(x,y,z));


/** How much of each corner of a filmed head is skin and not hair, 0 to 1, by its colour: colours, hair and skin (0 to 1
 * each) as on screen. Where the two are much alike nothing is told apart. What hair covers was filmed with that hair on it. */
export function skinned(colours,hair,skin,triangles) {
  const as=c=>{const s=c[0]+c[1]+c[2]+.03;return [Math.log(s/3+.02),7*c[0]/s,7*c[2]/s];}, apart=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]), h=as(hair), s=as(skin), n=colours.length/3;
  let now=new Float32Array(n).fill(1);if(apart(h,s)<.5) return now;
  for(let i=0;i<n;i++) {const c=as(colours.subarray(3*i,3*i+3)), a=apart(c,h);now[i]=ease(.34,.52,a/(a+apart(c,s)));}
  // Its rim goes as well, and softly.
  const near=rim=>{
    const next=now.slice(), sum=new Float32Array(2*n);
    for(let t=0;t<triangles.length;t+=3) for(let k=0;k<3;k++) {
      const a=triangles[t+k], b=triangles[t+(k+1)%3];for(const [i,j] of [[a,b],[b,a]]) {if(rim) next[i]=Math.min(next[i],now[j]);else {sum[2*i]+=now[j];sum[2*i+1]++;}}
    }
    if(!rim) for(let i=0;i<n;i++) if(sum[2*i+1]) next[i]=Math.min(now[i],.5*now[i]+.5*sum[2*i]/sum[2*i+1]);
    now=next;
  };
  near(true);near(false);
  return now;
}

/** Gives a plain head (makeBust's, on the same face) the ears and neck of the one in a file, and resolves to a warp that
 * takes hair along. shape: the file's head {positions, normals}. A file with another set of corners changes nothing. */
export function asMeasured(bust,warp,shape) {
  const seat=used(bust.indices), {p}=head();
  if(seat.size!==(shape.corners ?? shape.positions.length/3)) return warp;
  const CELL=1, REACH=2.4, low=[-15,-19,-20], size=[31,36,33], sum=new Float32Array(size[0]*size[1]*size[2]), move=new Float32Array(3*sum.length);
  for(const [i,k] of seat) {
    const w=i<bust.first ? ease(6.8,4.8,p[3*i+1]) : 1;     // above, the file's head was drawn in under its own hair
    if(!w) continue;
    const d=[0,1,2].map(r=>w*(shape.positions[3*k+r]-bust.positions[3*i+r])), c=[0,1,2].map(r=>(p[3*i+r]-low[r])/CELL);
    for(let r=0;r<3;r++) {bust.positions[3*i+r]+=d[r];bust.normals[3*i+r]=mix(bust.normals[3*i+r],shape.normals[3*k+r],w);}
    const from=c.map(v=>Math.max(0,Math.ceil(v-REACH))), to=c.map((v,r)=>Math.min(size[r]-1,Math.floor(v+REACH)));
    for(let z=from[2];z<=to[2];z++) for(let y=from[1];y<=to[1];y++) for(let x=from[0];x<=to[0];x++) {
      const e=((x-c[0])**2+(y-c[1])**2+(z-c[2])**2)/(REACH*REACH);if(e>=1) continue;
      const s=(1-e)**3, o=(z*size[1]+y)*size[0]+x;sum[o]+=s;for(let r=0;r<3;r++) move[3*o+r]+=s*d[r];
    }
  }
  bust.seat=seat;
  // The colours in the file are the person's own below the hairline; above it they are dyed, and the plain ones go on.
  if(shape.colors) {
    const own=new Float32Array(4*p.length/3), rate=[0,0,0];let all=0;
    for(const [i,k] of seat) {
      const w=i<bust.first ? ease(-1.7,-2.4,p[3*i+1]-along(HAIRLINE,degrees(p[3*i],p[3*i+2]))) : 1;
      for(let r=0;r<3;r++) own[4*i+r]=shape.colors[3*k+r];own[4*i+3]=w;
      if(w===1 && i<bust.first && p[3*i+1]>-4) {all++;for(let r=0;r<3;r++) rate[r]+=own[4*i+r]/Math.max(.01,mixed(bust.colors[3*i+r]));}
    }
    bust.own=own;bust.rate=rate.map(v=>all ? clamp(v/all,.5,1.6) : 1);
  }
  for(let o=0;o<sum.length;o++) for(let r=0;r<3;r++) move[3*o+r]/=sum[o]+.5;
  const bent=(x,y,z,at)=>{
    warp(x,y,z,at);
    const c=[(x-low[0])/CELL,(y-low[1])/CELL,(z-low[2])/CELL], i=c.map(Math.floor);
    if(i.some((v,r)=>v<0 || v>=size[r]-1)) return at;
    for(let q=0;q<8;q++) {
      const g=[q&1,q>>1&1,q>>2], w=g.reduce((s,v,r)=>s*(v ? c[r]-i[r] : 1-c[r]+i[r]),1), o=3*(((i[2]+g[2])*size[1]+i[1]+g[1])*size[0]+i[0]+g[0]);
      for(let r=0;r<3;r++) at[r]+=w*move[o+r];
    }
    return at;
  };
  bent.size=warp.size;
  return bent;
}
