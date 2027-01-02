// What a head-turn shows beside the face: the ears, the neck and the sides of the head. The cameras are known from the
// face, so a point beside it can be found where several pictures agree about it. In some pictures taken from evenly
// spread directions, every pixel is tried at a range of depths about a plain head; at the right one, the neighbouring
// pictures look the same there. Depths that a second direction confirms are kept as points with a normal and a colour.
import {lens,place,depthMap} from "./hair.js?v=front1";
import {head,finder,ease,mix,skin} from "./head.js?v=front1";
import {follow,neighbours,vertexNormals} from "./surface.js?v=front1";
import {refineBeside} from "./photometric.js?v=front1";

export const OFF=.07;                                         // how far in cast from the face something may be and still be skin
const LOOK=[-84,-66,-46,-24,0,24,46,66,84];                 // directions, degrees, whose nearest picture is searched
const NEAR=3.6,DEEP=2,TOP=5.8,STEP=.3,LABELS=Math.round((NEAR+DEEP)/STEP)+1, HALF=3;  // cm before and behind the plain head; window

const grey=({data,width,height})=>{
  const out=new Float32Array(width*height);
  for(let i=0,k=0;i<out.length;i++,k+=4) out[i]=.3*data[k]+.59*data[k+1]+.11*data[k+2];
  return out;
};
// Sums over a window of 2 HALF+1, in place of a w x h picture.
function box(a,w,h,tmp) {
  for(let y=0;y<h;y++) {
    let s=0;const o=y*w;
    for(let x=0;x<HALF;x++) s+=a[o+x];
    for(let x=0;x<w;x++) {if(x+HALF<w) s+=a[o+x+HALF];if(x-HALF-1>=0) s-=a[o+x-HALF-1];tmp[o+x]=s;}
  }
  for(let x=0;x<w;x++) {
    let s=0;
    for(let y=0;y<HALF;y++) s+=tmp[y*w+x];
    for(let y=0;y<h;y++) {if(y+HALF<h) s+=tmp[(y+HALF)*w+x];if(y-HALF-1>=0) s-=tmp[(y-HALF-1)*w+x];a[y*w+x]=s;}
  }
  return a;
}

/** Depth at every pixel of one picture beside the face. */
function search(ref,others,base,skip,u) {
  const {c,g,w,h}=ref; let x0=w,x1=0,y0=h,y1=0;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) if(!skip[y*w+x]) {x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
  x0=Math.max(0,x0-HALF);y0=Math.max(0,y0-HALF);x1=Math.min(w-1,x1+HALF);y1=Math.min(h-1,y1+HALF);
  const W=x1-x0+1,H=y1-y0+1,n=W*H;
  if(!(W>20 && H>20)) return null;
  const R=new Float32Array(n),M=new Float32Array(n),D=new Float32Array(n),tmp=new Float32Array(n),on=new Uint8Array(n);
  for(let y=0,i=0;y<H;y++) for(let x=0;x<W;x++,i++) {const o=(y+y0)*w+x+x0;R[i]=g[o];D[i]=base[o];on[i]=D[i]<Infinity && !skip[o] ? 1 : 0;}
  const mean=box(R.slice(),W,H,tmp).slice(),square=box(R.map(v=>v*v),W,H,tmp).slice();
  const count=box(Float32Array.from({length:n},()=>1),W,H,tmp).slice();
  // A pixel's ray meets another picture on a line: where, for depth d, is (A+dB) divided through.
  const e=[c.right,c.up,c.view], ways=others.map(({c:o})=>{
    const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2], T=[o.right,o.up,o.view].map(r=>e.map(q=>dot(r,q)));
    const back=T.map(r=>-r[0]*c.tx-r[1]*c.ty+r[2]*c.d);
    return {T,back};
  });
  const cost=new Float32Array(n*LABELS).fill(1), all=others.map(()=>new Float32Array(n)), I=new Float32Array(n),II=new Float32Array(n),IR=new Float32Array(n),bad=new Float32Array(n);
  const line=new Float32Array(others.length), wanted=[];for(let i=0;i<n;i++) if(on[i]) wanted.push(i);
  for(let l=0;l<LABELS;l++) {
    others.forEach((o,q)=>{
      const {T,back}=ways[q],{right,up,view,tx,ty,d:od,g:og,cx,cy}=o.c, pic=o.g, ow=o.w, oh=o.h;
      I.fill(0);II.fill(0);IR.fill(0);bad.fill(1);
      for(const i of wanted) {
        const x=i%W,y=(i-x)/W, a=(x+x0-c.cx)/c.g,b=-(y+y0-c.cy)/c.g, d=D[i]-(l*STEP-DEEP)*u;
        // In the reference's axes the point is (a d - tx, b d - ty, c.d - d).
        const X=a*d,Y=b*d, px=T[0][0]*X+T[0][1]*Y-T[0][2]*d+back[0], py=T[1][0]*X+T[1][1]*Y-T[1][2]*d+back[1], pz=T[2][0]*X+T[2][1]*Y-T[2][2]*d+back[2];
        const z=od-pz, xx=cx+og*(px+tx)/z, yy=cy-og*(py+ty)/z, ix=Math.floor(xx),iy=Math.floor(yy);
        if(!(ix>=0&&iy>=0&&ix<ow-1&&iy<oh-1)) continue;
        const fx=xx-ix,fy=yy-iy,k=iy*ow+ix;
        const v=(1-fy)*((1-fx)*pic[k]+fx*pic[k+1])+fy*((1-fx)*pic[k+ow]+fx*pic[k+ow+1]);
        I[i]=v;II[i]=v*v;IR[i]=v*R[i];bad[i]=0;
      }
      box(I,W,H,tmp);box(II,W,H,tmp);box(IR,W,H,tmp);box(bad,W,H,tmp);
      const out=all[q];
      for(const i of wanted) {
        if(bad[i]>0) {out[i]=1;continue;}
        const m=count[i], vr=square[i]-mean[i]*mean[i]/m, vi=II[i]-I[i]*I[i]/m;
        out[i]=vr>m*1.5 && vi>m*1.5 ? 1-(IR[i]-mean[i]*I[i]/m)/Math.sqrt(vr*vi) : 1;
      }
    });
    const half=Math.max(2,Math.ceil(others.length/2));
    for(const i of wanted) {
      const m=all.length;
      for(let q=0;q<m;q++) {const v=all[q][i];let k=q;while(k>0 && line[k-1]>v) {line[k]=line[k-1];k--;}line[k]=v;}
      let s=0;for(let q=0;q<half;q++) s+=line[q];
      cost[i*LABELS+l]=Math.min(1,s/half);
    }
  }
  return {W,H,x0,y0,D,on,cost,rough:Float32Array.from(square,(v,i)=>Math.sqrt(Math.max(0,v/count[i]-(mean[i]/count[i])**2)))};
}

// Neighbouring pixels are mostly neighbours in space: costs are passed along eight ways across the picture, a step in
// depth costing a little and a jump more (semi-global matching).
export function agree({W,H,cost,on},P1=.06,P2=.45) {
  const L=LABELS,sum=new Float32Array(cost.length);
  // A path looks back one pixel or one row only: two rows of it are kept, not the picture. What was not matched is asked
  // for first, so nothing left over from an earlier row is ever read.
  const path=new Float32Array(2*W*L),least=new Float32Array(2*W);
  for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]]) {
    for(let yy=0;yy<H;yy++) for(let xx=0;xx<W;xx++) {
      const x=dx<0 ? W-1-xx : xx,y=dy<0 ? H-1-yy : yy,i=y*W+x,o=i*L,a=x-dx,b=y-dy;
      if(!on[i]) continue;
      const row=(y&1)*W+x,t=row*L;
      let m=Infinity;
      if(a<0||b<0||a>=W||b>=H||!on[b*W+a]) for(let l=0;l<L;l++) {const v=path[t+l]=cost[o+l];if(v<m) m=v;}
      else {
        const j=(b&1)*W+a,q=j*L,low=least[j],top=low+P2;
        for(let l=0;l<L;l++) {
          let v=path[q+l];
          if(l>0 && path[q+l-1]+P1<v) v=path[q+l-1]+P1;
          if(l<L-1 && path[q+l+1]+P1<v) v=path[q+l+1]+P1;
          if(top<v) v=top;
          v+=cost[o+l]-low;path[t+l]=v;if(v<m) m=v;
        }
      }
      least[row]=m;
      for(let l=0;l<L;l++) sum[o+l]+=path[t+l];
    }
  }
  return sum;
}

export const cast=(data,k,out)=>{const s=data[k]+data[k+1]+data[k+2]+1e-6;out[0]=data[k]/s;out[1]=data[k+1]/s;return s;};
// The cast of a picture's skin, from the face.
export function usual({data,width,height},on) {
  const a=[],b=[],c=[0,0];
  for(let i=0;i<width*height;i+=5) if(on(i) && cast(data,4*i,c)>120) {a.push(c[0]);b.push(c[1]);}
  const middle=l=>l.sort((x,y)=>x-y)[l.length>>1];
  return a.length>200 ? [middle(a),middle(b)] : null;
}

/** views: those with a head window {cam,yaw,pitch,picture,mask}; plain: {positions,triangles}, a head without ears that
 * meets the face; face: {positions,triangles}; u: a centimetre in their units; haired: whether the head has hair, since the
 * hair masks of a bald one are the segmenter's mistakes. Resolves to {points,normals,colors,
 * trust}, flat arrays, or null. */
export function lookBeside(views,plain,face,u,haired=true) {
  const able=views.map(v=>({...v,c:lens(v),g:grey(v.picture),w:v.picture.width,h:v.picture.height}));
  const level=able.filter(v=>Math.abs(v.pitch)<14), refs=[];
  for(const yaw of LOOK) {
    const best=level.reduce((a,b)=>Math.abs(a.yaw-yaw)<=Math.abs(b.yaw-yaw) ? a : b,level[0]);
    if(best && Math.abs(best.yaw-yaw)<13 && !refs.includes(best)) refs.push(best);
  }
  // Above the ears there is hair, or a bald scalp without much to match: that stays as it is.
  const height=head().p, low=plain.triangles.filter((_,q)=>height[3*plain.triangles[q-q%3]+1]<TOP);
  const maps=[];
  for(const ref of refs) {
    const away=v=>Math.hypot((v.yaw-ref.yaw)*Math.cos(ref.pitch*Math.PI/180),v.pitch-ref.pitch);
    const others=able.filter(v=>v!==ref && away(v)>4 && away(v)<30).sort((a,b)=>Math.abs(away(a)-13)-Math.abs(away(b)-13)).slice(0,4);
    if(others.length<2) continue;
    const {w,h,c}=ref, body=depthMap(c,plain.positions,plain.triangles,w,h,1).data, lower=depthMap(c,plain.positions,low,w,h,1).data, front=depthMap(c,face.positions,face.triangles,w,h,1).data;
    const base=body.slice(), skip=new Uint8Array(w*h), want=new Uint8Array(w*h);
    for(let i=0;i<base.length;i++) {base[i]=Math.min(body[i],front[i]);want[i]=lower[i]<Infinity && lower[i]<=body[i]+.01*u ? 1 : 0;}
    // What stands out past the plain head's outline is looked for as well.
    let rim=[];
    const inside=i=>{const x=i%w;return x>0 && x<w-1 && i>=w && i<w*(h-1);};
    for(let i=0;i<w*h;i++) if(base[i]===Infinity && inside(i) && (base[i-1]<Infinity || base[i+1]<Infinity || base[i-w]<Infinity || base[i+w]<Infinity)) rim.push(i);
    for(let r=0;r<16;r++) {
      const depths=[], wants=[], next=new Set();
      for(const i of rim) {
        let s=0,m=0,q=0;for(const j of [i-1,i+1,i-w,i+w]) if(base[j]<Infinity) {s+=base[j];m++;q+=want[j];}
        depths.push(s/m);wants.push(2*q>=m ? 1 : 0);
      }
      rim.forEach((i,k)=>{base[i]=depths[k];want[i]=wants[k];});
      for(const i of rim) for(const j of [i-1,i+1,i-w,i+w]) if(base[j]===Infinity && inside(j)) next.add(j);
      rim=[...next];
    }
    for(let i=0;i<skip.length;i++) skip[i]=!want[i] || base[i]===Infinity || haired && ref.mask[i]>110 || front[i]<=body[i]+.3*u && front[i]<Infinity ? 1 : 0;
    const found=search(ref,others,base,skip,u);
    if(!found) continue;
    const sum=agree(found), {W,H,x0,y0,D,on,cost,rough}=found, depth=new Float32Array(w*h).fill(Infinity), trust=new Float32Array(w*h);
    for(let y=0,i=0;y<H;y++) for(let x=0;x<W;x++,i++) {
      if(!on[i]) continue;
      const o=i*LABELS;let l=0;
      for(let k=1;k<LABELS;k++) if(sum[o+k]<sum[o+l]) l=k;
      if(l<1||l>LABELS-2) continue;
      const a=sum[o+l-1],b=sum[o+l],d=sum[o+l+1], at=l+(a-d)/(2*(a-2*b+d)||1), j=(y+y0)*w+x+x0;
      depth[j]=D[i]-(at*STEP-DEEP)*u;
      trust[j]=skip[j] || rough[i]<1.2 ? 0 : Math.max(0,1-cost[o+l]);
    }
    maps.push({ref,depth,trust,skip,tone:usual(ref.picture,i=>front[i]<Infinity && front[i]<=body[i]+.3*u)});
  }
  return maps;
}

/** One set of points from the depths of all directions, without those that leave(view, point) says to: {points,normals,colors,trust,count}, flat. A point stands when
 * another direction puts the surface at the same place, or when its own match is very good and none contradicts it. */
export function merge(maps,u,leave=null) {
  const points=[],normals=[],colors=[],trust=[],at=[0,0,0],c2=[0,0],CELL=.12*u, seats=new Map();
  for(const m of maps) {
    const {ref:{c,w,h,picture:{data}},depth,trust:t,skip,tone}=m;
    const spot=(x,y,d)=>{
      const a=(x-c.cx)/c.g*d-c.tx,b=-(y-c.cy)/c.g*d-c.ty,e=c.d-d;
      return [0,1,2].map(k=>c.right[k]*a+c.up[k]*b+c.view[k]*e);
    };
    for(let y=3;y<h-3;y++) for(let x=3;x<w-3;x++) {
      const i=y*w+x;
      if(!(t[i]>.45) || skip[i]) continue;
      if(tone && cast(data,4*i,c2)>60 && Math.hypot(c2[0]-tone[0],c2[1]-tone[1])>OFF) continue;   // a collar, not skin
      const d=depth[i],l=depth[i-2],r=depth[i+2],o=depth[i-2*w],b=depth[i+2*w];
      if(!(Math.max(Math.abs(l-d),Math.abs(r-d),Math.abs(o-d),Math.abs(b-d))<.9*u)) continue;   // the edge of something nearer
      const p=spot(x,y,d);let same=0,against=0;if(leave?.(m.ref,p)) continue;
      for(const n of maps) if(n!==m) {
        place(n.ref.c,p[0],p[1],p[2],at);
        const ix=Math.round(at[0]),iy=Math.round(at[1]);
        if(ix<0||iy<0||ix>=n.ref.w||iy>=n.ref.h) continue;
        const j=iy*n.ref.w+ix;if(!(n.trust[j]>.4) || n.skip[j]) continue;
        const off=n.depth[j]-at[2];
        if(Math.abs(off)<.28*u) same++;else if(off>.6*u) against++;           // it looks through the point
      }
      if(against>same || !same && t[i]<.8) continue;
      const A=spot(x-2,y,l),B=spot(x+2,y,r),C=spot(x,y-2,o),D=spot(x,y+2,b);
      const e=[0,1,2].map(k=>B[k]-A[k]),f=[0,1,2].map(k=>C[k]-D[k]);
      const q=[e[1]*f[2]-e[2]*f[1],e[2]*f[0]-e[0]*f[2],e[0]*f[1]-e[1]*f[0]],z=Math.hypot(...q)||1;
      const key=((Math.floor(p[0]/CELL)+2048)*4096+Math.floor(p[1]/CELL)+2048)*4096+Math.floor(p[2]/CELL)+2048, g=t[i]*(1+same);
      let s=seats.get(key);if(!s) seats.set(key,s=new Float64Array(11));
      for(let k=0;k<3;k++) {s[k]+=g*p[k];s[3+k]+=g*q[k]/z;s[6+k]+=g*data[4*i+k]/255;}
      s[9]+=g;s[10]++;
    }
  }
  for(const s of seats.values()) {
    const n=Math.hypot(s[3],s[4],s[5]);if(!(n>.5*s[9])) continue;
    for(let k=0;k<3;k++) {points.push(s[k]/s[9]);normals.push(s[3+k]/n);colors.push(s[6+k]/s[9]);}
    trust.push(Math.min(1,s[9]/2));
  }
  return {points:Float32Array.from(points),normals:Float32Array.from(normals),colors:Float32Array.from(colors),trust:Float32Array.from(trust),count:trust.length};
}

// ---- the plain head bent to what was found ---------------------------------------------------------------------------------
const dot=(a,i,b,j)=>a[3*i]*b[3*j]+a[3*i+1]*b[3*j+1]+a[3*i+2]*b[3*j+2];
// Solves the symmetric system A x = b in place (n small).
function solve(A,b,n) {
  for(let j=0;j<n;j++) {
    let best=j;for(let i=j+1;i<n;i++) if(Math.abs(A[i*n+j])>Math.abs(A[best*n+j])) best=i;
    if(best!==j) {for(let k=0;k<n;k++) [A[j*n+k],A[best*n+k]]=[A[best*n+k],A[j*n+k]];[b[j],b[best]]=[b[best],b[j]];}
    const d=A[j*n+j]||1e-12;
    for(let i=j+1;i<n;i++) {const f=A[i*n+j]/d;if(f) {for(let k=j;k<n;k++) A[i*n+k]-=f*A[j*n+k];b[i]-=f*b[j];}}
  }
  for(let i=n-1;i>=0;i--) {for(let k=i+1;k<n;k++) b[i]-=A[i*n+k]*b[k];b[i]/=A[i*n+i]||1e-12;}
  return b;
}

const FIT=30,BENDS=15,BENT=.1,STIFF=.01;                           // rounds of settling an ear, and of bending it; how unwillingly it bends
const ASTRAY=1.3;                                              // cm the outline of an ear half hidden may move it
const SMOOTH=30, HUGS=5;
export const ZONE=(x,y,z)=>{const c=z+5.6,b=y-1.0;return Math.abs(x)>4 && (c/3.9)**2+(b/4.6)**2<1;};    // where an ear may be, generously

/** Where the skin was pushed over itself, as in the corner between chin and neck, it is drawn out again. */
function unfold(p,base,tri,ring,keep) {
  const n=ring.start.length-1, N=vertexNormals(p,tri), cross=(p,a,b,c)=>{
    const e=[0,1,2].map(k=>p[3*b+k]-p[3*a+k]),f=[0,1,2].map(k=>p[3*c+k]-p[3*a+k]);return [e[1]*f[2]-e[2]*f[1],e[2]*f[0]-e[0]*f[2],e[0]*f[1]-e[1]*f[0]];};
  let much=new Float64Array(n);
  for(let q=0;q<tri.length;q+=3) {
    const v=[tri[q],tri[q+1],tri[q+2]], now=cross(p,...v), size=Math.hypot(...now), along=Math.min(...v.map(i=>(now[0]*N[3*i]+now[1]*N[3*i+1]+now[2]*N[3*i+2])/(size||1)));
    if(size<.3*Math.hypot(...cross(base,...v)) || along<.2) for(const i of v) much[i]=1;
  }
  for(let grow=0;grow<9;grow++) {
    const next=much.slice();
    for(let i=0;i<n;i++) for(let a=ring.start[i];a<ring.start[i+1];a++) next[i]=Math.max(next[i],much[ring.index[a]]-(grow<5 ? 0 : .2));
    much=next;
  }
  const spots=[];for(let i=0;i<n;i++) if(much[i]>0 && !keep(i)) spots.push(i);
  for(let round=0;round<200;round++) {
    const to=new Float64Array(3*spots.length);
    spots.forEach((i,s)=>{for(let r=0;r<3;r++) {let m=0;for(let a=ring.start[i];a<ring.start[i+1];a++) m+=ring.weight[a]*p[3*ring.index[a]+r];to[3*s+r]=p[3*i+r]+.8*much[i]*(m-p[3*i+r]);}});
    spots.forEach((i,s)=>{for(let r=0;r<3;r++) p[3*i+r]=to[3*s+r];});
  }
  return p;
}
/** The skin without the ears: each corner goes along its normal to the points before it, smoothly. `free(i)` says how much
 * of what is found counts there. */
function drape(base,start,tri,ring,cloud,toPoint,u,passes,hold,free,seen) {
  const n=base.length/3, q=cloud.points;let p=start;
  for(const [reach,stiff,scale,rounds] of passes) {
    const normal=vertexNormals(p,tri), offset=new Float64Array(n),weight=new Float64Array(n);
    for(let i=0;i<n;i++) {
      seen[i]=0;
      const h=hold(i);if(h>=0) {weight[i]=h;continue;}
      const much=free(i);if(!(much>0)) continue;
      let s=0,o=0;const X=p[3*i],Y=p[3*i+1],Z=p[3*i+2],a=normal[3*i],b=normal[3*i+1],c=normal[3*i+2];
      toPoint.along(X,Y,Z,a,b,c,reach*u,j=>{
        const x=q[3*j]-X,y=q[3*j+1]-Y,z=q[3*j+2]-Z, far=x*a+y*b+z*c;
        if(far>reach*u||far<-reach*u) return;
        const side=x*x+y*y+z*z-far*far;if(side>.25*u*u || dot(cloud.normals,j,normal,i)<.45) return;
        const w=cloud.trust[j]*Math.exp(-side/(.09*u*u));s+=w;o+=w*far;
      });
      if(s>.4) {offset[i]=o/s;weight[i]=much*Math.min(1,s/4);seen[i]=much*Math.min(1,s/3);}
    }
    p=unfold(follow(p,base,normal,offset,weight,ring,stiff,scale*u,rounds,2),base,tri,ring,i=>hold(i)>=0);
  }
  return p;
}

// An ear's bend: a polynomial of the place in the generic one, M terms for each of the three directions.
const M=8;
const powers=(e,a,mid,u,at)=>{
  const x=(e[3*a]-mid[0])/u,y=(e[3*a+1]-mid[1])/u,z=(e[3*a+2]-mid[2])/u;
  at[0]=x;at[1]=y;at[2]=z;at[3]=1;at[4]=y*y/3;at[5]=z*z/3;at[6]=y*z/3;at[7]=y*y*y/9;
};
const bent=(e,mid,B,u,out)=>{
  const at=new Float64Array(M);
  for(let a=0;a<e.length/3;a++) {
    powers(e,a,mid,u,at);
    for(let r=0;r<3;r++) {let v=0;for(let c=0;c<M;c++) v+=B[M*r+c]*at[c];out[3*a+r]=mid[r]+u*v;}
  }
};

/** Keeps an ear from being pressed flat or drawn long: in no direction may it be smaller or larger than the generic one
 * beyond what people's ears are. B: the bend, changed in place. */
export function keepFull(B,least=.68,most=1.5) {
  const A=[0,1,2].map(r=>[B[M*r],B[M*r+1],B[M*r+2]]), S=[0,1,2].map(i=>[0,1,2].map(j=>A[0][i]*A[0][j]+A[1][i]*A[1][j]+A[2][i]*A[2][j])), V=[[1,0,0],[0,1,0],[0,0,1]];
  for(let sweep=0;sweep<12;sweep++) for(const [i,j] of [[0,1],[0,2],[1,2]]) {           // Jacobi's rotations
    if(Math.abs(S[i][j])<1e-12) continue;
    const f=.5*Math.atan2(2*S[i][j],S[i][i]-S[j][j]),c=Math.cos(f),s=Math.sin(f);
    for(let k=0;k<3;k++) {const a=S[k][i],b=S[k][j];S[k][i]=c*a+s*b;S[k][j]=c*b-s*a;}
    for(let k=0;k<3;k++) {const a=S[i][k],b=S[j][k];S[i][k]=c*a+s*b;S[j][k]=c*b-s*a;}
    for(let k=0;k<3;k++) {const a=V[k][i],b=V[k][j];V[k][i]=c*a+s*b;V[k][j]=c*b-s*a;}
  }
  const size=[0,1,2].map(i=>Math.sqrt(Math.max(1e-9,S[i][i])));
  const to=size.map(v=>Math.max(least,Math.min(most,v))/v);
  if(to.every(v=>v===1)) return;
  const W=[0,1,2].map(i=>[0,1,2].map(j=>V[i][0]*to[0]*V[j][0]+V[i][1]*to[1]*V[j][1]+V[i][2]*to[2]*V[j][2]));
  for(let r=0;r<3;r++) for(let c=0;c<3;c++) B[M*r+c]=A[r][0]*W[0][c]+A[r][1]*W[1][c]+A[r][2]*W[2][c];
}

// The outline of an ear (corners `now`, triangles T) in one picture: for each corner on it, the brightness along a line outwards
// from -.45 to `reach` centimetres, and whether hair lies there. rims: the corners that stand clear of the head.
function outline({f,c,v,m},now,T,rims,u,reach) {
  const n=now.length/3, w=f.width, h=f.height, d=f.data, xy=new Float32Array(3*n), at=[0,0,0], out=[];let x0=w,x1=0,y0=h,y1=0;
  for(let a=0;a<n;a++) {place(c,now[3*a],now[3*a+1],now[3*a+2],at);xy.set(at,3*a);x0=Math.min(x0,at[0]);x1=Math.max(x1,at[0]);y0=Math.min(y0,at[1]);y1=Math.max(y1,at[1]);}
  const cm=c.g*u/xy[2];x0=Math.floor(x0)-9;y0=Math.floor(y0)-9;const W=Math.ceil(x1)+9-x0,H=Math.ceil(y1)+9-y0;
  if(x0<1||y0<1||x0+W>=w-1||y0+H>=h-1) return {out,cm};
  const on=new Uint8Array(W*H);
  for(let q=0;q<T.length;q+=3) {
    const a=3*T[q],b=3*T[q+1],e=3*T[q+2],ax=xy[a]-x0,ay=xy[a+1]-y0,bx=xy[b]-x0,by=xy[b+1]-y0,ex=xy[e]-x0,ey=xy[e+1]-y0;
    const X0=Math.ceil(Math.min(ax,bx,ex)),X1=Math.max(ax,bx,ex),Y1=Math.max(ay,by,ey);
    for(let y=Math.ceil(Math.min(ay,by,ey));y<=Y1;y++) for(let x=X0;x<=X1;x++) {
      const i=(bx-ax)*(y-ay)-(by-ay)*(x-ax),j=(ex-bx)*(y-by)-(ey-by)*(x-bx),k=(ax-ex)*(y-ey)-(ay-ey)*(x-ex);
      if(i>=0&&j>=0&&k>=0 || i<=0&&j<=0&&k<=0) on[y*W+x]=1;}
  }
  let soft=Float32Array.from(on);const t=new Float32Array(W*H);
  for(let k=0;k<2;k++) {
    t.fill(0);
    for(let y=0;y<H;y++) for(let x=3;x<W-3;x++) {const o=y*W+x;t[o]=(soft[o-3]+soft[o-2]+soft[o-1]+soft[o]+soft[o+1]+soft[o+2]+soft[o+3])/7;}
    for(let y=3;y<H-3;y++) for(let x=0;x<W;x++) {const o=y*W+x;soft[o]=(t[o-3*W]+t[o-2*W]+t[o-W]+t[o]+t[o+W]+t[o+2*W]+t[o+3*W])/7;}
  }
  const G=(x,y)=>{x=Math.max(1,Math.min(w-3,x));y=Math.max(1,Math.min(h-3,y));const X=x|0,Y=y|0,fx=x-X,fy=y-Y,k=4*(Y*w+X),r=4*w;let s=0;
    for(let q=0;q<3;q++) s+=(q===0 ? .3 : q===1 ? .59 : .11)*((1-fy)*((1-fx)*d[k+q]+fx*d[k+4+q])+fy*((1-fx)*d[k+r+q]+fx*d[k+r+4+q]));return s;};
  const from=-.45*cm-3, count=Math.round((reach+.45)*cm)+7;
  for(const a of rims) {
    const x=xy[3*a],y=xy[3*a+1],k=(Math.round(y)-y0)*W+Math.round(x)-x0;
    if(on[k-2]&&on[k+2]&&on[k-2*W]&&on[k+2*W]) continue;
    let nx=soft[k-1]-soft[k+1],ny=soft[k-W]-soft[k+W];const l=Math.hypot(nx,ny);if(l<.02) continue;nx/=l;ny/=l;
    const my=Math.round((y+.5)*m-.5),mx=Math.round((x+.5)*m-.5), line=new Float32Array(count);
    for(let q=0;q<count;q++) {const t=from+q;let s=0;for(let i=-3;i<=3;i+=1.5) s+=G(x+t*nx-i*ny,y+t*ny+i*nx);line[q]=s/5;}
    out.push({a,nx,ny,line,from,hid:v.mask[my*v.picture.width+mx]>150});
  }
  return {out,cm};
}
// How strong an edge the line crosses at q, against its brightness.
const crossing=(l,q)=>Math.min(.4,Math.abs(l[q+1]+l[q+2]+l[q+3]-l[q-1]-l[q-2]-l[q-3])/3/(l[q]+25));
/** Draws an ear's rim to its outline in the views from its side, in place (B and now). Beside the outline of
 * the ear as it is, each picture is searched for the edge it shows; what most views say of a stretch of the rim counts.
 * Resolves to {share: how much of the rim was found, hidden: how much of it hair covers, top: and of its upper end}. */
const evenly=(views,most)=>{const l=[...views].sort((a,b)=>a.yaw-b.yaw);return l.filter((_,k)=>Math.floor(k*most/l.length)!==Math.floor((k-1)*most/l.length) || l.length<=most);};
function hug(views,{now,T,e,mid,B,u,high,held,lost=false}) {
  const n=now.length/3, WAYS=36, looks=evenly(views.filter(v=>Math.abs(v.pitch)<16),14).map(v=>{
    const f=v.fine||v.picture;return {v,f,c:lens({cam:v.cam,picture:f}),m:v.picture.scale/f.scale};});
  if(looks.length<4) return {share:0,hidden:1,top:1};
  // Which stretch of the rim a corner belongs to: its direction from the middle of the ear, in the generic one.
  const way=Int16Array.from({length:n},(_,a)=>Math.floor((Math.atan2(e[3*a+1]-mid[1],e[3*a+2]-mid[2])/Math.PI+1)/2*WAYS)%WAYS), rims=[];
  for(let a=0;a<n;a++) if(high(a)>.45) rims.push(a);
  if(lost) {                                            // where it is has to be found first: where its outline runs along the strongest edges
    const few=looks.filter((_,k)=>k%2===0), thin=rims.filter((_,k)=>k%2===0), was=B.slice();let most=-1,best=null;
    for(const size of [.88,1,1.14]) for(let dy=-1.5;dy<1;dy+=.5) for(let dz=-1;dz<=1.5;dz+=.5) {
      for(let r=0;r<3;r++) for(let c=0;c<M;c++) B[M*r+c]=was[M*r+c]*(c===3 ? 1 : size);
      B[M+3]+=dy;B[2*M+3]+=dz;bent(e,mid,B,u,now);
      let s=0,m=0;
      for(const look of few) for(const {line,from,hid} of outline(look,now,T,thin,u,.2).out) {
        m++;if(hid) {s+=.04;continue;}
        const o=Math.round(-from);let b=0;for(let q=o-2;q<=o+2;q++) b=Math.max(b,crossing(line,q));s+=b;}
      s=s/(m||1)-.004*(dy*dy+dz*dz);
      if(s>most) {most=s;best=B.slice();}
    }
    B.set(best);bent(e,mid,B,u,now);
  }
  const pw=new Float64Array(M);let share=0,hidden=1,top=1;
  for(let round=0;round<HUGS;round++) {
    const seen=[], wide=round<3;let under=0,looked=0,high0=0,high1=0;const shift=wide ? .2 : 0, about=wide ? .8 : .45;
    for(const look of looks) {
      const {out,cm}=outline(look,now,T,rims,u,wide ? 1.3 : .7), {c}=look;
      for(const {a,nx,ny,line,from,hid} of out) {
        const up=e[3*a+1]>mid[1]+1.6*u;looked++;if(up) high1++;if(hid) {under++;if(up) high0++;continue;}
        let best=0,where=0;
        for(let q=3;q<line.length-3;q++) {const t=(from+q)/cm, off=(t-shift)/about, s=crossing(line,q)*Math.exp(-off*off);if(s>best) {best=s;where=t;}}
        if(best>.05) seen.push({a,t:where,s:best,d:[0,1,2].map(r=>nx*c.right[r]-ny*c.up[r]),look});
      }
    }
    // What the views say of each stretch: the middle one, and how far they lie apart.
    const parts=Array.from({length:WAYS},()=>[]);for(const s of seen) parts[way[s.a]].push(s);
    const said=parts.map(l=>{if(l.length<8 || new Set(l.map(s=>s.look)).size<3) return null;const t=l.map(s=>s.t).sort((a,b)=>a-b);return {t:t[t.length>>1],wide:t[Math.floor(.75*t.length)]-t[Math.floor(.25*t.length)]};});
    share=said.filter(p=>p && p.wide<.5).length/WAYS;
    const m1=round<HUGS-3 ? 4 : M, n1=3*m1, S=new Float64Array(n1*n1),g=new Float64Array(n1);
    let all=0;
    for(const s of seen) {
      const part=said[way[s.a]];if(!part || part.wide>.7) continue;
      const w=s.s/(parts[way[s.a]].length)/(1+((s.t-part.t)/.12)**2)/(1+(part.wide/.25)**2);all+=w;
      powers(e,s.a,mid,u,pw);
      for(let y=0;y<3;y++) for(let c=0;c<m1;c++) {const l=m1*y+c, q=w*pw[c]*s.d[y];g[l]+=q*s.t;for(let z=0;z<3;z++) for(let d=0;d<m1;d++) S[n1*l+m1*z+d]+=q*s.d[z]*pw[d];}
    }
    if(!(all>0)) return {share:0,hidden:1,top:1};
    hidden=under/looked;top=high1 ? high0/high1 : 1;
    // Where points were found, or no outline speaks, the ear stays as it was.
    for(let a=0;a<n;a+=7) {powers(e,a,mid,u,pw);const w=(.03+3*held(a))*all*7/n;for(let y=0;y<3;y++) for(let c=0;c<m1;c++) for(let d=0;d<m1;d++) S[n1*(m1*y+c)+m1*y+d]+=w*pw[c]*pw[d];}
    for(let k=0;k<n1;k++) S[(n1+1)*k]+=1e-3*all*(k%m1>3 ? 60 : 1);
    const step=solve(S,g,n1);
    for(let r=0;r<3;r++) for(let c=0;c<m1;c++) B[M*r+c]+=step[m1*r+c];
    keepFull(B);bent(e,mid,B,u,now);
  }
  return {share,hidden,top};
}

/** How much further out (below 0: less far) than `now` an ear half under hair shows from the front, and how much lower its lobe ends, [out, down] in centimetres: in each picture
 * from about the front, row by row, the skin beside the face ends where the hair behind the ear begins. Hair may also hang before an ear, so the larger
 * answers count. */
export function flare(views,{now,e,mid,side},high,u) {
  const BINS=7, said=Array.from({length:BINS},()=>[]), lows=[], at=[0,0,0], n=now.length/3;
  for(const v of views) {
    const show=side ? -v.yaw : v.yaw;if(!(show>-12 && show<40) || Math.abs(v.pitch)>16) continue;
    const {picture:{width:w,height:h},mask}=v,c=lens(v), cos=Math.cos(show*Math.PI/180), far=new Map(), near=new Map(), foot=new Map();
    let sum=0,depth=0;for(let a=0;a<n;a+=5) {place(c,now[3*a],now[3*a+1],now[3*a+2],at);sum+=at[0];depth+=at[2];}
    place(c,0,mid[1],mid[2],at);const o=Math.sign(sum/Math.ceil(n/5)-at[0]), cm=c.g*u/(depth/Math.ceil(n/5));
    for(let a=0;a<n;a++) {
      place(c,now[3*a],now[3*a+1],now[3*a+2],at);const y=Math.round(at[1]),x=o*at[0];
      if(!near.has(y) || x<near.get(y)) near.set(y,x);
      if(high(a)>.3) {const X=Math.round(x);if(!(foot.get(X)>at[1])) foot.set(X,at[1]);const was=far.get(y);if(!was || x>was[0]) far.set(y,[x,(e[3*a+1]-mid[1])/u]);}
    }
    for(const [y,[x,up]] of far) {
      const bin=Math.floor((up+3)/6*BINS);if(y<2||y>=h-2||bin<0||bin>=BINS) continue;
      const on=x=>{const q=Math.round(o*x);return q<2||q>=w-2 ? -1 : mask[y*w+q];};
      let t=near.get(y)+.15*cm;const most=x+2.6*cm;if(!(on(t)>=0 && on(t)<90)) continue;
      while(t<most && on(t)>=0 && on(t)<128) t+=.5;
      if(t>=most || on(t)<0 || Math.min(on(t+1),on(t+2),on(t+3))<140) continue;
      said[bin].push((t-.5-x)/cm/cos);
    }
    // Down from the outer half of the lobe, clear of the jaw.
    const end=Math.max(...foot.values());
    for(const [x,y] of foot) {
      if(y<end-.8*cm) continue;const row=Math.round(y-.5*cm),X=Math.round(o*x);if(!near.has(row) || !far.has(row) || x<.5*(near.get(row)+far.get(row)[0]) || X<2||X>=w-2||row<2) continue;
      let t=row;if(!(mask[t*w+X]<90)) continue;const most=Math.min(h-4,y+2.6*cm);while(t<most && mask[t*w+X]<128) t++;
      if(t<most && Math.min(mask[(t+1)*w+X],mask[(t+2)*w+X])>140) lows.push((t-.5-y)/cm);
    }
  }
  // Higher up the hair lies over the ear's rim: the lobe and what is next to it say most.
  const rest=said.filter(l=>l.length>=5).map(l=>l.sort((a,b)=>a-b)), most=q=>{const l=rest.map(l=>l[Math.floor(q*l.length)]).sort((a,b)=>b-a);return (l[0]+l[1])/2;};
  const out=rest.length<2 ? 0 : most(.7)>0 ? most(.7) : lows.length<12 ? 0 : most(.5);        // drawn in only where the lobe itself is clear of hair
  lows.sort((a,b)=>a-b);
  return [Math.max(-1.2,Math.min(1.8,out)),lows.length<12 ? 0 : Math.max(-.5,Math.min(2,lows[lows.length*.6|0]))];
}

/** Where an ear that hair half hides sits: the ordinary ear `now` (`T` its triangles), moved, turned and sized until what is seen of it lies on what
 * the pictures show as skin beside the head, and not on hair or on the room. Seen skin that no ear explains counts against it, and so does a place
 * or size that is far from the ordinary. solid: the head and face without ears, {p,t}. Resolves to the ear's corners, or null where too little is seen. */
export function seated(views,{now,T,mid,side},solid,u,tried=null) {
  const way=side ? -1 : 1, n=now.length/3, at=[0,0,0], c2=[0,0], looks=[];
  const able=views.filter(v=>Math.abs(v.pitch)<14 && way*v.yaw>-16 && way*v.yaw<80);
  let root=Infinity;for(let a=0;a<n;a++) root=Math.min(root,way*now[3*a]);
  for(const v of evenly(able,11)) {
    const c=lens(v),{data,width:w,height:h}=v.picture,depth=depthMap(c,solid.p,solid.t,w,h,1).data;
    // The square of the picture where an ear may be.
    let x0=w,y0=h,x1=0,y1=0;for(let a=0;a<n;a+=3) {place(c,now[3*a],now[3*a+1],now[3*a+2],at);x0=Math.min(x0,at[0]);x1=Math.max(x1,at[0]);y0=Math.min(y0,at[1]);y1=Math.max(y1,at[1]);}
    const cm=c.g*u/at[2];x0=Math.max(2,Math.floor(x0-1.8*cm));y0=Math.max(2,Math.floor(y0-1.5*cm));x1=Math.min(w-3,Math.ceil(x1+1.8*cm));y1=Math.min(h-3,Math.ceil(y1+2*cm));
    const W=x1-x0+1,H=y1-y0+1;if(!(W>8 && H>8)) continue;
    const face=usual(v.picture,i=>depth[i]<Infinity && v.mask[i]<30);if(!face) continue;
    // +1: skin that the head without ears does not reach; -: hair, or what is not skin at all.
    const say=new Float32Array(W*H), deep=new Float32Array(W*H);let room=0;
    for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
      const o=(y+y0)*w+x+x0,lum=cast(data,4*o,c2),off=Math.hypot(c2[0]-face[0],c2[1]-face[1]),hair=v.mask[o]/255;
      const skin=(1-ease(.25,.6,hair))*ease(1.9*OFF,1.1*OFF,off);deep[y*W+x]=depth[o];
      if(depth[o]<Infinity) say[y*W+x]=hair>.5 ? -(globalThis.HH??.15) : 0;            // over the head itself: only hair speaks, and hair may hang before an ear
      else {say[y*W+x]=skin>.5 ? skin : hair>.5 ? -(globalThis.HO??.25) : -.9;if(skin>.5) room++;}
    }
    looks.push({c,x0,y0,W,H,say,deep,cm,room});
  }
  if(looks.length<4 || looks.reduce((s,l)=>s+l.room/l.cm**2,0)<1.5) return null;
  const E=new Float64Array(3*n), q=new Float32Array(3*n);
  const put=([out,up,back,size,turn,lean])=>{
    const k=1+size,co=Math.cos(turn),si=Math.sin(turn),cl=Math.cos(lean),sl=Math.sin(lean);
    for(let a=0;a<n;a++) {
      let x=way*now[3*a]-root,y=(now[3*a+1]-mid[1])*k,z=(now[3*a+2]-mid[2])*k;x*=k;
      const front=1.4*u;                              // it turns on a hinge in front of it
      [x,z]=[co*x-si*(z-front),si*x+co*(z-front)+front];[y,z]=[cl*y-sl*z,sl*y+cl*z];
      E[3*a]=way*(x+root+out*u);E[3*a+1]=y+mid[1]+up*u;E[3*a+2]=z+mid[2]+back*u;
    }
    return E;
  };
  const cost=m=>{
    const e=put(m);let all=0;
    for(const {c,x0,y0,W,H,say,deep,cm} of looks) {
      for(let a=0;a<n;a++) {place(c,e[3*a],e[3*a+1],e[3*a+2],at);q[3*a]=at[0]-x0;q[3*a+1]=at[1]-y0;q[3*a+2]=at[2];}
      const hit=new Uint8Array(W*H);let s=0;
      for(let o=0;o<T.length;o+=3) {
        const i=3*T[o],j=3*T[o+1],k=3*T[o+2],ux=q[j]-q[i],uy=q[j+1]-q[i+1],vx=q[k]-q[i],vy=q[k+1]-q[i+1],det=ux*vy-vx*uy;if(Math.abs(det)<1e-6) continue;
        const X0=Math.max(0,Math.ceil(Math.min(q[i],q[j],q[k]))),X1=Math.min(W-1,Math.max(q[i],q[j],q[k])),Y0=Math.max(0,Math.ceil(Math.min(q[i+1],q[j+1],q[k+1]))),Y1=Math.min(H-1,Math.max(q[i+1],q[j+1],q[k+1]));
        for(let y=Y0;y<=Y1;y++) for(let x=X0;x<=X1;x++) {
          const r=y*W+x;if(hit[r]) continue;const f=((x-q[i])*vy-(y-q[i+1])*vx)/det,g=((y-q[i+1])*ux-(x-q[i])*uy)/det;if(f<-.01||g<-.01||f+g>1.01) continue;
          if(q[i+2]>deep[r]+.1*u) continue;
          hit[r]=1;s+=say[r];
        }
      }
      all+=s/cm**2;
    }
    const [out,up,back,size,turn,lean]=m;
    return -all/looks.length+.30*(out/.8)**2+.30*(up/.9)**2+.30*(back/.9)**2+.35*(size/.14)**2+.25*(turn/.35)**2+.25*(lean/.25)**2;
  };
  let best=[0,0,0,0,0,0],least=cost(best);const first=least, step=[.5,.6,.5,.09,.2,.16];
  for(let round=0;round<5;round++) {
    for(let twice=0;twice<2;twice++) for(let k=0;k<6;k++) for(const way of [1,-1]) for(;;) {
      const next=best.slice();next[k]+=way*step[k];const v=cost(next);if(!(v<least-1e-4)) break;best=next;least=v;
    }
    for(let k=0;k<6;k++) step[k]*=.55;
  }
  tried?.(best,first,least);
  return Float64Array.from(put(best));
}

/** Bends a joined plain head to the points found beside the face. bust: makeBust's, with a face; cloud: merge's; u: a
 * centimetre. Resolves to {positions, seen: how surely each corner was found (0 to 1), ears: whether each was}. */
export function bend(bust,cloud,u,haired=false,views=[],face=null) {
  const plainly=(B,at)=>{B.fill(0);for(let k=0;k<3;k++) {B[M*k+k]=1;B[M*k+3]=at[k]/u;}};      // the generic ear, put there
  const {all:t,first,under,drop,away,skinTriangles:skinT}=bust, n=bust.positions.length/3, plain=head().p, q=cloud.points, m=cloud.count;
  const rest=Float64Array.from(bust.positions), base=rest.slice(0,3*first), ring=neighbours({triangles:skinT,n:first}), seen=new Float32Array(n);
  const toPoint=finder(q,Array.from({length:m},(_,i)=>i),.5*u), mark=new Uint32Array(m);let turn=0;
  toPoint.along=(x,y,z,a,b,c,reach,f)=>{
    turn++;
    for(let s=-reach;s<=reach;s+=.5*u) for(const j of toPoint.near(x+s*a,y+s*b,z+s*c)) if(mark[j]!==turn) {mark[j]=turn;f(j);}
  };
  // Above the ears nothing is measured, and under hair the skull was drawn in on purpose: there it stays as it is.
  const low=Float32Array.from({length:first},(_,i)=>ease(9.5,4.2,plain[3*i+1])*(1-ease(3.8,5.5,plain[3*i+1])*ease(-5,-1.5,plain[3*i+2])));
  const hold=i=>under[i] ? drop[i] ? 0 : 50 : low[i] ? -1 : 50, edge=i=>low[i]*ease(0,1.4,away[i]);
  const zone=Uint8Array.from({length:first},(_,i)=>ZONE(plain[3*i],plain[3*i+1],plain[3*i+2]) ? 1 : 0);
  // First without the ears: from both sides of where they may be, the skin is guessed to run on under them.
  let p=drape(base,base.slice(),skinT,ring,cloud,toPoint,u,[[2.6,40,.35,90],[1.3,20,.2,90]],hold,i=>zone[i] ? 0 : edge(i),seen);
  let skinN=vertexNormals(p,skinT);const kept=Array.from({length:first},(_,i)=>i).filter(i=>!drop[i]);
  let toSkin=finder(p,kept,u);
  const stand=(x,y,z)=>{const k=toSkin(x,y,z,3);return k<0 ? 9 : ((x-p[3*k])*skinN[3*k]+(y-p[3*k+1])*skinN[3*k+1]+(z-p[3*k+2])*skinN[3*k+2])/u;};
  const half=(n-first)/2, ears=[], out=new Float64Array(3*n), shapes=[];
  for(const side of [0,1]) {
    const from=first+side*half, mid=[0,0,0], shift=[0,0,0];let near=0;
    for(let i=from;i<from+half;i++) for(let k=0;k<3;k++) mid[k]+=rest[3*i+k]/half;
    for(let i=0;i<first;i++) if(zone[i]) {
      const w=Math.exp(-((rest[3*i]-mid[0])**2+(rest[3*i+1]-mid[1])**2+(rest[3*i+2]-mid[2])**2)/(2.5*u)**2);
      near+=w;for(let k=0;k<3;k++) shift[k]+=w*(p[3*i+k]-base[3*i+k]);
    }
    const e=new Float64Array(3*half);
    for(let a=0;a<half;a++) for(let k=0;k<3;k++) e[3*a+k]=rest[3*(from+a)+k]+shift[k]/(near||1);
    for(let k=0;k<3;k++) mid[k]+=shift[k]/(near||1);
    const tri=[];for(let k=skinT.length;k<t.length;k+=3) if(t[k]>=from && t[k]<from+half) tri.push(t[k]-from,t[k+1]-from,t[k+2]-from);
    const T=Uint32Array.from(tri), mine=[];
    for(let j=0;j<m;j++) {
      const x=q[3*j],y=q[3*j+1],z=q[3*j+2];
      if(Math.abs(y-mid[1])<4.6*u && Math.abs(z-mid[2])<4*u && Math.abs(x-mid[0])<3.5*u && stand(x,y,z)>.45) mine.push(j);
    }
    let found=mine.length>250, start=null;let B=null;
    let now=e.slice();
    if(found) {
      const pick=mine.filter((_,i)=>i%Math.ceil(mine.length/900)===0), toMine=finder(q,mine,.6*u);
      // Where to start: the place and size whose nearest corners are closest to the points, tried on a grid.
      const N0=vertexNormals(e,T), outer=Array.from({length:half},(_,a)=>a).filter(a=>a%3===0 && skin(plain[3*(from+a)],plain[3*(from+a)+1],plain[3*(from+a)+2])>.3 && Math.abs(N0[3*a])+N0[3*a+2]>.3);
      let least=Infinity;const few=pick.filter((_,i)=>i%4===0);
      for(const size of [.85,1,1.17]) for(const turn of [0,.45]) {
       const s=side ? -1 : 1, co=size*Math.cos(turn), si=size*Math.sin(turn), pose=[co,0,-s*si,0,size,0,s*si,0,co];
       for(let dy=-1.2;dy<=1.21;dy+=.6) for(let dz=-1.2;dz<=2.41;dz+=.6) {
        const test=[0,dy*u,dz*u];let sum=0;
        const E=Float64Array.from({length:3*outer.length},(_,k)=>{const a=outer[k/3|0],c=k%3;let v=mid[c]+test[c];for(let r=0;r<3;r++) v+=pose[3*c+r]*(e[3*a+r]-mid[r]);return v;});
        const to=finder(E,outer.map((_,k)=>k),.8*u);
        for(const j of few) {const a=to(q[3*j],q[3*j+1],q[3*j+2],1);sum+=a<0 ? 1 : Math.min(1,(to.d/(.8*u))**2);}
        let back=0;for(let k=0;k<outer.length;k+=3) {const a=toMine(E[3*k],E[3*k+1],E[3*k+2],1);back+=a<0 ? 1 : Math.min(1,(toMine.d/(.8*u))**2);}
        sum=sum/few.length+back/Math.ceil(outer.length/3)+.05*(dy*dy+dz*dz)+(size!==1 ? .02 : 0)+(turn ? .02 : 0);
        if(sum<least) {least=sum;start=[pose,test,size,turn];}
       }
      }
      // Then its place, size and lean are settled, and at last a slight bend: a polynomial of the place in the generic ear.
      B=new Float64Array(3*M);const at=new Float64Array(M), put=()=>bent(e,mid,B,u,now);
      for(let r=0;r<3;r++) {for(let c=0;c<3;c++) B[M*r+c]=start[0][3*r+c];B[M*r+3]=start[1][r]/u;}
      put();
      for(let it=0;it<FIT+BENDS;it++) {
        const m1=it<FIT ? 4 : M, n1=3*m1, N=vertexNormals(now,T), toEar=finder(now,Array.from({length:half},(_,a)=>a),.6*u), most=Math.max(.6,1-.04*it)*u, H=new Float64Array(n1*n1),g=new Float64Array(n1);
        const add=(a,j,w)=>{
          // Corner a should come onto the plane of point j, and a little towards the point itself.
          powers(e,a,mid,u,at);
          const r=[0,1,2].map(k=>(q[3*j+k]-now[3*a+k])/u), v=[0,1,2].map(k=>cloud.normals[3*j+k]), over=v[0]*r[0]+v[1]*r[1]+v[2]*r[2];
          for(let y=0;y<3;y++) for(let c=0;c<m1;c++) {
            const l=m1*y+c;g[l]+=w*at[c]*(v[y]*over+.25*r[y]);
            for(let z=0;z<3;z++) {const f=w*at[c]*(v[y]*v[z]+(y===z ? .25 : 0));for(let d=0;d<m1;d++) H[n1*l+m1*z+d]+=f*at[d];}
          }
        };
        for(let a=0;a<half;a+=2) {
          const j=toMine(now[3*a],now[3*a+1],now[3*a+2],2);
          if(j>=0 && toMine.d<most && dot(cloud.normals,j,N,a)>.3) add(a,j,.5/(1+(toMine.d/(.25*u))**2));
        }
        for(const j of pick) {
          const a=toEar(q[3*j],q[3*j+1],q[3*j+2],2);
          if(a>=0 && toEar.d<most && dot(cloud.normals,j,N,a)>.1) add(a,j,1/(1+(toEar.d/(.25*u))**2));
        }
        // It stays an ear: its shape gives way less than its place.
        const stiff=STIFF*pick.length*(1+4*Math.exp(-it/5)), even=(B[0]+B[M+1]+B[2*M+2])/3;
        for(let r=0;r<3;r++) for(let c=0;c<m1;c++) {
          const k=m1*r+c, hold=c===3 ? 1 : c<3 ? stiff : BENT*pick.length;
          H[(n1+1)*k]+=hold;if(c!==3) g[k]-=hold*(B[M*r+c]-(r===c ? .5*even+.5 : 0));
        }
        const step=solve(H,g,n1);
        for(let r=0;r<3;r++) for(let c=0;c<m1;c++) B[M*r+c]+=step[m1*r+c];
        if(it>8) keepFull(B);
        put();
      }
      const close=()=>{for(let a=0;a<half;a++) {
        const j=toMine(now[3*a],now[3*a+1],now[3*a+2],3);
        seen[from+a]=Math.max(seen[from+a],j<0 ? 0 : ease(.45,.2,toMine.d/u));
      }};
      seen.fill(0,from,from+half);close();
      // Of an ear half under hair the size is not known: it counts as hidden.
      const part=f=>{const l=outer.filter(a=>f(e[3*a+1]-mid[1]));return l.reduce((n,a)=>n+seen[from+a],0)/l.length;};
      const tall=outer.reduce(([l,h],a)=>[Math.min(l,now[3*a+1]),Math.max(h,now[3*a+1])],[Infinity,-Infinity]);
      if(tall[1]-tall[0]<(haired ? 4.4 : 4.2)*u || haired && least>.78 && tall[1]-tall[0]<5.2*u || part(()=>true)<.45 || part(y=>y>.7*u)<.7) {
        // Its place is, about: the generic ear is put there.
        found=false;plainly(B,start[1]);put();seen.fill(0,from,from+half);}
    }
    ears.push(found);shapes.push({now,found,from,e,mid,B,T,side,at:start?.[1]});
  }
  const rimOf=(s,now,B,lost)=>hug(views.filter(v=>(s.side ? -v.yaw : v.yaw)>28),{...s,now,B,u,lost,held:a=>seen[s.from+a],
    high:a=>skin(plain[3*(s.from+a)],plain[3*(s.from+a)+1],plain[3*(s.from+a)+2])});
  // Points alone can take the lower half of an ear for a small one that leans. Where the hair hides much of its outline
  // that is what it is, and neither its lean nor its size may be passed on to the other ear.
  if(haired && views.length) for(const s of shapes) if(s.found) {
    const rim=rimOf(s,s.now.slice(),s.B.slice(),false);
    if(rim.share<.2 || rim.hidden<=.33) continue;
    s.found=ears[s.side]=false;plainly(s.B,s.at);bent(s.e,s.mid,s.B,u,s.now);seen.fill(0,s.from,s.from+half);
  }
  // An ear that is hidden is taken to be like the other one, or at least to be in the same place.
  for(const [one,other] of [[0,1],[1,0]]) if(!shapes[one].found && (shapes[other].found || !shapes[one].B && shapes[other].B)) {
    const s=shapes[one];s.B=shapes[other].B.map((v,k)=>(k<M)!==(k%M===0) ? -v : v);bent(s.e,s.mid,s.B,u,s.now);
  }
  // The points are few at an ear's thin rim, and end before it. Where the rim is, its outline in the pictures says.
  const lost=!ears[0] && !ears[1], pointed=ears.slice();
  if(views.length) for(const s of shapes) {
    const now=s.now.slice(),B=s.B?.slice() || Float64Array.from({length:3*M},(_,k)=>k%(M+1)===0 ? 1 : 0), rim=rimOf(s,now,B,lost);
    if(rim.share<.2) continue;
    if(rim.top>.3) {
      // The edge of the hair passes for the top of an ear that goes on under it: from the lobe up it is given an ordinary height.
      const span=a=>{let l=Infinity,h=-Infinity;for(let k=1;k<a.length;k+=3) {l=Math.min(l,a[k]);h=Math.max(h,a[k]);}return [l,h];}, [l,h]=span(now),[from,to]=span(s.e), k=1.1*(to-from)/(h-l);
      if(k>1) for(let a=1;a<now.length;a+=3) now[a]=l+k*(now[a]-l);
    }
    // An outline only corrects a place that is about right: one that carries the ear far off was of something else, a strand or the edge of the hair.
    let off=0;for(let a=0;a<now.length;a+=3) off+=Math.hypot(now[a]-s.now[a],now[a+1]-s.now[a+1],now[a+2]-s.now[a+2])*3/now.length;
    if(off>(rim.hidden>.33 ? ASTRAY : 2)*u) continue;
    if(!ears[s.side] && rim.hidden>.33) {if(lost) s.now.set(now);continue;}      // of an ear partly under hair, the rest says where it is, not how large
    s.now.set(now);s.B=B;ears[s.side]=true;for(let a=0;a<half;a++) seen[s.from+a]=Math.max(seen[s.from+a],.8);
  }
  // A person's ears stand out much alike. One that does so far more than the other took what is behind it for its rim: it is drawn to the other.
  if(ears[0] && ears[1] && shapes.every(s=>s.B)) {
    const far=shapes.map(({now})=>{const l=[];for(let a=0;a<half;a+=3) {const k=toSkin(now[3*a],now[3*a+1],now[3*a+2],4);if(k>=0) l.push(((now[3*a]-p[3*k])*skinN[3*k]+(now[3*a+1]-p[3*k+1])*skinN[3*k+1]+(now[3*a+2]-p[3*k+2])*skinN[3*k+2])/u);}l.sort((a,b)=>a-b);return l[Math.floor(.95*l.length)] ?? 0;});
    const i=far[0]>far[1] ? 0 : 1, by=.9*ease(.45,.85,far[i]-far[1-i]), s=shapes[i], o=shapes[1-i].B.map((v,k)=>(k<M)!==(k%M===0) ? -v : v);
    if(by>0) {for(let k=0;k<s.B.length;k++) s.B[k]+=by*(o[k]-s.B[k]);bent(s.e,s.mid,s.B,u,s.now);}
  }
  // An ear that hair half hides is set where the skin that is seen of it lies.
  if(haired && views.length && face) {
    const solid={p:Float32Array.from([...p,...face.positions]),t:Uint32Array.from([...skinT,...Array.from(face.triangles,i=>i+first)])};
    for(const s of shapes) if(!ears[s.side]) {const to=seated(views,s,solid,u,globalThis.FL && ((...a)=>globalThis.FL.push(s.side+" "+a[0].map(v=>v.toFixed(2))+" cost "+a[1].toFixed(2)+" > "+a[2].toFixed(2))));if(to) {s.now=to;for(let a=0;a<half;a++) seen[s.from+a]=.3;}}
  }
  // Now that the ears have their place, the skin close to them is looked at as well.
  const bits=[];for(const s of shapes) for(let a=0;a<half;a++) bits.push(s.now[3*a],s.now[3*a+1],s.now[3*a+2]);
  const toEars=finder(bits,Array.from({length:bits.length/3},(_,i)=>i).filter(a=>{const i=first+a;return skin(plain[3*i],plain[3*i+1],plain[3*i+2])>.12;}),.6*u);
  p=drape(base,p,skinT,ring,cloud,toPoint,u,[[.8,16,.15,40],[.5,12,.1,40]],hold,i=>{
    if(!zone[i]) return edge(i);
    if(!pointed[plain[3*i]>0 ? 0 : 1]) return 0;
    toEars(p[3*i],p[3*i+1],p[3*i+2],2);return edge(i)*ease(.5,1.1,Math.min(9,toEars.d/u));},seen);
  // Small ripples are pressed out, without the whole growing thinner.
  for(let k=0;k<2*SMOOTH;k++) {
    const next=p.slice(), much=k%2 ? -.52 : .5;
    for(let i=0;i<first;i++) {
      const w=under[i] ? 0 : much*edge(i);if(!w) continue;
      for(let r=0;r<3;r++) {let m=0;for(let a=ring.start[i];a<ring.start[i+1];a++) m+=ring.weight[a]*p[3*ring.index[a]+r];next[3*i+r]+=w*(m-p[3*i+r]);}
    }
    p=next;
  }
  skinN=vertexNormals(p,skinT);toSkin=finder(p,kept,u);
  // What lies under the face stays just where it was, or it would come through.
  for(let i=0;i<first;i++) if(under[i] || !low[i]) for(let r=0;r<3;r++) p[3*i+r]=rest[3*i+r];
  out.set(p);
  // An ear's root keeps to the skin.
  for(const {now,from} of shapes) for(let a=0;a<half;a++) {
    const i=from+a, stands=skin(plain[3*i],plain[3*i+1],plain[3*i+2]), w=ease(.45,0,stands);
    if(w>0) {
      const k=toSkin(now[3*a],now[3*a+1],now[3*a+2],3);
      if(k>=0) {
        const off=(now[3*a]-p[3*k])*skinN[3*k]+(now[3*a+1]-p[3*k+1])*skinN[3*k+1]+(now[3*a+2]-p[3*k+2])*skinN[3*k+2], want=(stands-.03*ease(.1,0,stands))*u;
        for(let r=0;r<3;r++) now[3*a+r]+=w*(want-off)*skinN[3*k+r];
      }
    }
    out.set(now.subarray(3*a,3*a+3),3*i);
  }
  // How far each corner may still be moved by what the views show: none under the face, nor an ear that was not found.
  const free=Float32Array.from({length:n},(_,i)=>i>=first ? +ears[i<first+half ? 0 : 1] : under[i] || !low[i] || drop[i] ? 0 : edge(i));
  return {positions:Float32Array.from(out),seen,ears,free};
}

/** Whether a corner of the head lies deep in an ear, where it is dark, and not on its rim. */
export const deepIn=i=>{const {p}=head();return skin(p[3*i],p[3*i+1],p[3*i+2])<.5;};
/** How far what a picture shows at each corner of the skin is that skin, 0 to 1. Behind the ears the neck is as wide as necks are unless the
 * views have placed it: there the room behind could be taken for it. */
export function placed({seen,first,skinTriangles}) {
  const ring=neighbours({triangles:skinTriangles,n:first}), plain=head().p;let near=Float32Array.from({length:first},(_,i)=>Math.min(1,seen[i]));
  for(let k=0;k<4;k++) near=near.map((v,i)=>{let s=0;for(let a=ring.start[i];a<ring.start[i+1];a++) s+=ring.weight[a]*near[ring.index[a]];return .5*v+.5*s;});
  return near.map((v,i)=>mix(1,ease(.02,.2,v),ease(-6.5,-8,plain[3*i+2])));
}

/** The colours of the ears, the neck and the sides of the head as the views show them, on the finished head: a flat array
 * [r,g,b,sure] by corner, 0 to 1. Each view is first brought to the light of the face's own texture, `tone(landmark)`;
 * what hair, a collar or the face covers is left out. `solids`: [{positions,triangles}] that may hide the skin. */
export function colourBeside(views,bust,face,solids,tone,u) {
  const {positions:p,normals:N,all}=bust, n=p.length/3, sum=new Float64Array(5*n), at=[0,0,0], c2=[0,0], looks=[];
  const fN=vertexNormals(face.positions,face.triangles);
  for(const v of views) {
    if(Math.abs(v.pitch)>32) continue;
    const c=lens(v),{data,width:w,height:h}=v.picture, eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    const depth=[{positions:p,triangles:all},face,...solids].map(m=>depthMap(c,m.positions,m.triangles,w,h,1).data), own=depth[0].slice();
    for(const d of depth.slice(1)) for(let i=0;i<own.length;i++) if(d[i]<own[i]) own[i]=d[i];
    const cosAt=(q,m,i)=>{const x=eye[0]-q[3*i],y=eye[1]-q[3*i+1],z=eye[2]-q[3*i+2];return (x*m[3*i]+y*m[3*i+1]+z*m[3*i+2])/Math.hypot(x,y,z);};
    const rates=[0,1,2].map(()=>[[],[],[]]);           // over the whole face, its right half and its left
    for(let i=0;i<468;i++) {
      if(cosAt(face.positions,fN,i)<.45) continue;
      place(c,face.positions[3*i],face.positions[3*i+1],face.positions[3*i+2],at);
      const x=Math.round(at[0]),y=Math.round(at[1]);if(x<1||y<1||x>=w-1||y>=h-1||v.mask[y*w+x]>40||at[2]>own[y*w+x]+.3*u) continue;
      const k=4*(y*w+x),t=tone(i),half=face.positions[3*i]<0 ? 1 : 2;for(let r=0;r<3;r++) {const v=(t[r]*255+4)/(data[k+r]+4);rates[0][r].push(v);rates[half][r].push(v);}
    }
    if(rates[0][0].length<40) continue;
    // The lamp is on one side: each half of the face says how its own side was lit.
    const middle=rates.map(q=>q.map(l=>l.sort((a,b)=>a-b)[l.length>>1])), gain=[1,2].map(q=>rates[q][0].length<30 ? middle[0] : middle[q]), usualCast=usual(v.picture,i=>depth[1][i]<Infinity && depth[1][i]<=depth[0][i]+.3*u && v.mask[i]<40);
    // An ear is never found to a hair: what is close to its outline may be the ear itself, and says nothing of the skin behind.
    const near=v.fine||v.picture, ears=depthMap(c,p,all.subarray(bust.skinTriangles.length),w,h,1).data, wing=new Uint8Array(w*h), far=Math.round(.7*c.g*u/(c.d||1));
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) if(ears[y*w+x]<Infinity) for(let b=-far;b<=far;b+=far) for(let a=-far;a<=far;a+=far) {const X=x+a,Y=y+b;if(X>=0&&Y>=0&&X<w&&Y<h) wing[Y*w+X]=1;}
    looks.push({v,c,own,gain,cosAt,usualCast,data,w,h,near,wing,close:lens({cam:v.cam,picture:near})});
  }
  if(looks.length<5) return null;
  // Several times: what differs much from the rest (a strand, a shadow that wandered) counts for less and less. A lamp's glint
  // wanders too, and never makes skin darker: what is lighter than the rest, paler, or as light as the camera can tell, says
  // least. The first time the darker views speak loudest, or a glint seen by most of them would pass for the skin.
  const mean=new Float32Array(4*n), LOOKS=4;
  const face3=[0,1,2].map(r=>{const l=Array.from({length:468},(_,j)=>tone(j)[r]).sort((a,b)=>a-b);return l[Math.floor(.7*l.length)];}), usualLight=.3*face3[0]+.59*face3[1]+.11*face3[2];
  const told=looks.map(({v,c,own,gain,cosAt,usualCast,data,w,h,near,wing,close})=>{
    const told=[], a2=[0,0,0], d2=near.data, w2=near.width, h2=near.height;
    for(let i=0;i<n;i++) {
      if(bust.under[i] && bust.drop[i]) continue;
      const cos=cosAt(p,N,i);if(cos<.3) continue;
      place(c,p[3*i],p[3*i+1],p[3*i+2],at);
      const x=Math.floor(at[0]),y=Math.floor(at[1]);if(x<5||y<5||x>=w-6||y>=h-6) continue;
      const o=y*w+x, ear=i>=bust.first;if(!ear && wing[o]) continue;
      if(own[o-5]===Infinity || own[o+5]===Infinity || own[o-4*w]===Infinity || own[o+4*w]===Infinity) continue;      // the background shines in
      if(at[2]>Math.max(own[o],own[o+1],own[o+w],own[o+w+1])+(ear ? .12 : .3)*u) continue;
      const by=ear ? 2 : 5;if(Math.max(v.mask[o],v.mask[o-by],v.mask[o+by],v.mask[o-by*w],v.mask[o+by*w])>(ear ? 110 : 60)) continue;
      cast(data,4*o,c2);if(usualCast && (Math.hypot(c2[0]-usualCast[0],c2[1]-usualCast[1])>OFF || c2[0]<usualCast[0]-.03 || c2[0]-c2[1]<usualCast[0]-usualCast[1]-.05)) continue;   // a collar, or what is behind
      place(close,p[3*i],p[3*i+1],p[3*i+2],a2);
      const X=Math.floor(a2[0]),Y=Math.floor(a2[1]);if(X<0||Y<0||X>=w2-1||Y>=h2-1) continue;
      const q=4*(Y*w2+X),fx=a2[0]-X,fy=a2[1]-Y,left=ease(-3.5,3.5,p[3*i]/u);let top=0;
      const e=[0,1,2].map(r=>{
        const l=(1-fy)*((1-fx)*d2[q+r]+fx*d2[q+4+r])+fy*((1-fx)*d2[q+4*w2+r]+fx*d2[q+4*w2+4+r]);top=Math.max(top,l);
        return (gain[0][r]*(1-left)+gain[1][r]*left)*l/255;});
      told.push(i,...e,cos**3*(1-.95*ease(236,252,top)));
    }
    return Float32Array.from(told);
  });
  for(let round=0;round<LOOKS;round++) {
    sum.fill(0);
    for(const l of told) for(let k=0;k<l.length;k+=5) {
      const i=l[k], R=l[k+1],G=l[k+2],B=l[k+3], lum=.3*R+.59*G+.11*B;let g=l[k+4];
      if(!round) g/=(lum+.05)**3;
      else {
        const a=mean[4*i],b=mean[4*i+1],c=mean[4*i+2],up=lum-(.3*a+.59*b+.11*c),pale=Math.max(0,(B+.02)/(R+.02)-(c+.02)/(a+.02)), d=Math.hypot(R-a,G-b,B-c);
        g/=1+(d/(up>0 ? .055 : .09))**2+(up>0 ? (pale/.10)**2 : 0);
      }
      for(let r=0;r<3;r++) sum[5*i+r]+=g*l[k+1+r];sum[5*i+3]+=g;if(!round) mean[4*i+3]+=l[k+4];else if(round===1) sum[5*i+4]++;
    }
    for(let i=0;i<n;i++) {const m=sum[5*i+3];for(let r=0;r<3;r++) mean[4*i+r]=m ? sum[5*i+r]/m : 0;if(round===1) mean[4*i+3]=sum[5*i+4]>1 ? ease(.05,.7,mean[4*i+3]) : 0;}
  }
  // Skin beside the face is seldom lighter than the face. What stays so after all that was lit by the lamp in every picture:
  // most of the excess is taken off, and the paler it is, the more it gets of the skin's own cast.
  for(let i=0;i<n;i++) if(mean[4*i+3]>0) {
    const lum=.3*mean[4*i]+.59*mean[4*i+1]+.11*mean[4*i+2], over=lum/usualLight;
    mean[4*i+3]*=i<bust.first ? ease(.3,.55,over) : deepIn(i) ? ease(.26,.42,over) : ease(.42,.62,over);    // a lock of hair that the masks missed
    if(over<1.02) continue;
    const to=1.02+.12*(1-Math.exp(-(over-1.02)/.12)), w=ease(1.05,1.45,over);
    for(let r=0;r<3;r++) mean[4*i+r]=mix(mean[4*i+r]*to/over,face3[r]*to,w);
  }
  return mean;
}
/** Lets the colours that were seen run on over a surface to where none were: how far they are from the `plain` ones is
 * carried on from corner to corner and fades by `fade` at each. ring: surface.js's; seen: [r,g,b,sure] by corner. */
export function runOn(seen,plain,ring,rounds=260,fade=.004,exact=.8) {
  const n=ring.start.length-1, rate=(i,r)=>Math.max(.3,Math.min(3,(seen[4*i+r]+.02)/(plain[3*i+r]+.02)));
  const known=Float32Array.from({length:3*n},(_,k)=>seen[4*(k/3|0)+3]>0 ? rate(k/3|0,k%3) : 1);let c=known.slice();
  for(let round=0;round<rounds;round++) {
    const next=c.slice();
    for(let i=0;i<n;i++) {
      const w=6*seen[4*i+3];
      for(let r=0;r<3;r++) {let m=0;for(let a=ring.start[i];a<ring.start[i+1];a++) m+=ring.weight[a]*c[3*ring.index[a]+r];
        next[3*i+r]=(w*known[3*i+r]+m+fade)/(w+1+fade);}
    }
    c=next;
  }
  return c.map((v,k)=>{const i=k/3|0,w=seen[4*i+3];return Math.min(1,mix(v*(plain[k]+.02)-.02,seen[4*i+k%3],exact*w));});
}

// From the chin back to the throat and down the neck, centimetres on the generic head; nothing for the rest of it.
const DOWN=.5, along=(x,y,z)=>Math.abs(x)<2.2 && y<-8.9 && y>-15 && z>-3.6 ? Math.max(0,Math.min(5.6,3.5-z))+Math.max(0,-9.8-y) : -1;
/** The line under the jaw and down the throat, drawn to where the views from the side show it against the room behind: no light falls there, and no
 * view looks at it. Moves `positions` in place; free: how far each corner may go. Gives the share of the line that was found. */
export function throat({positions:p,triangles,first,free,held},face,views,u) {
  const plain=head().p, n=p.length/3, sides=evenly(views.filter(v=>Math.abs(v.yaw)>62 && Math.abs(v.pitch)<16),16);
  if(sides.length<4) return 0;
  const looks=sides.map(v=>{const f=v.fine||v.picture;return {v,f,c:lens({cam:v.cam,picture:f}),low:lens(v),m:v.picture.scale/f.scale};});
  const arc=Float32Array.from({length:n},(_,i)=>i<first && free[i]>.3 ? along(plain[3*i],plain[3*i+1],plain[3*i+2]) : -1), rims=[];for(let i=0;i<first;i++) if(arc[i]>=0) rims.push(i);
  const WAYS=Math.ceil(11/DOWN), ring=neighbours({triangles,n}), at=[0,0,0];let share=0;
  for(const about of [.6,.45,.3,.2]) {
    const normal=vertexNormals(p,triangles), parts=Array.from({length:WAYS},()=>[]);
    looks.forEach(({v,f,c,low,m},k)=>{
      const w=v.picture.width,h=v.picture.height, body=depthMap(low,p,triangles,w,h,1).data, front=depthMap(low,face.positions,face.triangles,w,h,1).data, solid=(x,y)=>{const o=y*w+x;return body[o]<Infinity || front[o]<Infinity;};
      for(const i of rims) {
        const a=normal[3*i],b=normal[3*i+1],d=normal[3*i+2];if(Math.abs(a*c.view[0]+b*c.view[1]+d*c.view[2])>.4) continue;
        let nx=a*c.right[0]+b*c.right[1]+d*c.right[2],ny=-(a*c.up[0]+b*c.up[1]+d*c.up[2]);const l=Math.hypot(nx,ny);nx/=l;ny/=l;
        place(low,p[3*i],p[3*i+1],p[3*i+2],at);const far=.16*low.g*u/at[2]+1.5, X=Math.round(at[0]+far*nx),Y=Math.round(at[1]+far*ny), x1=Math.round(at[0]-2*nx),y1=Math.round(at[1]-2*ny);
        const reach=Math.ceil(.9*low.g*u/at[2])+2;if(Math.min(at[0],at[1])<reach || at[0]>w-reach-1 || at[1]>h-reach-1) continue;
        if(solid(X,Y) || !solid(x1,y1) || v.mask[y1*w+x1]>90 || v.mask[Y*w+X]>90) continue;
        // The corner may lie a little within the outline of the model as it is: how far is part of what is measured.
        let own=0;while(own<far && solid(Math.round(at[0]+(own+.25)*nx),Math.round(at[1]+(own+.25)*ny))) own+=.25;own*=at[2]/(low.g*u);
        place(c,p[3*i],p[3*i+1],p[3*i+2],at);const cm=c.g*u/at[2], from=Math.round(-.8*cm), count=Math.round(1.6*cm), line=new Float32Array(3*count), W=4*f.width;
        for(let q=0;q<count;q++) for(let e=-4;e<=4;e+=2) {const o=Math.round(at[1]+(from+q)*ny+e*nx)*W+4*Math.round(at[0]+(from+q)*nx-e*ny);if(o>=0 && o<f.data.length) for(let r=0;r<3;r++) line[3*q+r]+=f.data[o+r]/5;}
        let best=0,where=0;
        for(let q=4;q<count-4;q++) {
          let s=0,t=60;for(let r=0;r<3;r++) {let g=0;for(let e=1;e<=3;e++) {g+=line[3*(q+e)+r]-line[3*(q-e)+r];t+=(line[3*(q+e)+r]+line[3*(q-e)+r])/6;}s+=Math.abs(g)/3;}
          s=Math.min(.6,s/t)*Math.exp(-((((from+q)/cm-own)/about)**2));if(s>best) {best=s;where=(from+q)/cm-own;}
        }
        if(best>.04) parts[Math.min(WAYS-1,arc[i]/DOWN|0)].push({t:where/l,s:best,k});
      }
    });
    // What most views say of each stretch. The room behind moves past as the head turns, the skin's edge does not.
    const said=parts.map(l=>{if(new Set(l.map(s=>s.k)).size<4) return null;const t=l.map(s=>s.t).sort((a,b)=>a-b), mid=t[t.length>>1];return {t:mid,wide:t[Math.floor(.75*t.length)]-t[Math.floor(.25*t.length)]};});
    const offset=new Float32Array(n),weight=new Float32Array(n);share=said.filter(s=>s && s.wide<.3).length/WAYS;
    for(let i=0;i<n;i++) {
      const x=Math.abs(plain[3*i]);
      if(arc[i]>=0 && x<1.2) {const s=said[Math.min(WAYS-1,arc[i]/DOWN|0)];if(s && s.wide<.4) {offset[i]=s.t*u;weight[i]=1/(1+(s.wide/.15)**2);}}
      else if(arc[i]<0 || x>2) weight[i]=(1-free[i])*30+.1+held[i];
    }
    const to=follow(p,p,normal,offset,weight,ring,2,.05*u,40,2);for(let i=0;i<n;i++) if(free[i]) for(let k=0;k<3;k++) p[3*i+k]+=free[i]*(to[3*i+k]-p[3*i+k]);
  }
  return share;
}

/** What wholeHead asks for: bends its joined plain head to what the views show. Returns null when they show nothing.
 * Resolves to {positions, seen, measured: {left, right (the person's own), neck: the share of its front and sides}}. */
export function measureSides(views,haired,kernel=null) {
  return (bust,face,u)=>{
    if(views.length<8) return null;
    const maps=lookBeside(views,{positions:bust.positions,triangles:bust.skinTriangles},face,u,haired);
    if(!maps.length) return null;
    // From straight beside it an ear hides the head behind it, and the shadow it throws there passes for its rim: round the ears only the other views are asked.
    const e=bust.positions.slice(3*bust.first), ear=finder(e,Array.from({length:e.length/3},(_,i)=>i).filter(i=>i%5===0),1.5*u);
    const cloud=merge(maps,u,(ref,p)=>Math.abs(ref.yaw)>64 && ear(p[0],p[1],p[2],1)>=0 && ear.d<1.5*u);
    if(cloud.count<400) return null;
    const bent=bend(bust,cloud,u,haired,views,face), {seen,ears:[left,right]}=bent, {p,n}=head();let {positions}=bent;
    // Now that everything is about in place, each corner is looked for in the large pictures, as the face's were.
    try {
      const finer=refineBeside({positions,triangles:bust.all,free:bent.free,first:bust.first},views,u,kernel);
      positions=finer.positions;for(let i=0;i<seen.length;i++) seen[i]=Math.max(seen[i],Math.min(1,finer.sure[i]));
    } catch { /* It stands as it was. */ }
    try {const line=Float64Array.from(positions);throat({positions:line,triangles:bust.all,first:bust.first,free:bent.free,held:seen},face,views,u);positions=Float32Array.from(line);} catch { /* It stands as it was. */ }
    let all=0,found=0;
    for(let i=0;i<bust.first;i++) if(!bust.under[i] && p[3*i+1]<-5 && p[3*i+1]>-14 && n[3*i+2]>-.3) {all++;found+=seen[i];}
    return {positions,seen,measured:{left,right,neck:Math.round(100*found/all)/100}};
  };
}

/** What wholeHead asks for next: paints its head with the views' own colours, in place. */
export function colourSides(views) {
  return (bust,face,solids,tone,u)=>{
    if(views.length<8) return;
    const seen=colourBeside(views,bust,face,solids,tone,u);if(!seen) return;
    const n=bust.positions.length/3,{first,cover,dye,gap,past,deep,colors,seen:shaped}=bust, plain=bust.bare;
    // An ear whose shape was not found is not where the pictures show one.
    for(let i=first;i<n;i++) if(!(shaped[i]>0)) seen[4*i+3]=0;
    const sure=placed(bust);for(let i=0;i<first;i++) seen[4*i+3]*=sure[i];
    for(let i=0;i<n;i++) if(cover[i]) cover[i]*=1-mix(1,ease(1.5,3,gap[i]),deep[i]*(1-past[i]))*ease(.1,.6,seen[4*i+3]);   // bare skin was seen there, not a gap in the hair
    const ring=neighbours({triangles:bust.all,n}), done=runOn(seen,plain,ring);
    // Where it meets the face it takes the face's own tone, and gives that up over the next few centimetres.
    const tones=Array.from({length:468},(_,j)=>tone(j)), meet=new Float32Array(4*n), here=new Float32Array(3*n);
    for(let i=0;i<n;i++) {
      for(let r=0;r<3;r++) here[3*i+r]=done[3*i+r];
      if(i>=first || !(bust.under[i] || bust.away[i]<.8) || cover[i]>.3) continue;
      let w=0;
      for(let j=0;j<468;j++) {
        const d=((face.positions[3*j]-bust.positions[3*i])**2+(face.positions[3*j+1]-bust.positions[3*i+1])**2+(face.positions[3*j+2]-bust.positions[3*i+2])**2)/(u*u);
        if(d<6) {const e=Math.exp(-d/.9);w+=e;for(let r=0;r<3;r++) meet[4*i+r]+=e*tones[j][r];}
      }
      if(w>.05) {for(let r=0;r<3;r++) meet[4*i+r]/=w;meet[4*i+3]=1;}
    }
    done.set(runOn(meet,here,ring,60,.03,0));
    for(let i=0;i<n;i++) for(let r=0;r<3;r++) colors[3*i+r]=done[3*i+r]*(1-cover[i])+.72*cover[i]*dye[3*i+r];
  };
}

/** Which of an ear the film shows under hair: f(bust, face, u) => a number per corner, 1 where the views that look at it see hair, or what is behind
 * the head, in its place. With their own hair on, that part is left out: an ear whose shape is only guessed then shows where the film shows skin. */
export function underHair(views) {
  return ({positions:p,normals:N,all,first},face,u)=>{
    const n=p.length/3,hid=new Float32Array(n),sum=new Float32Array(2*n),at=[0,0,0],c2=[0,0];
    if(views.length<8) return hid;
    for(const v of views) {
      if(Math.abs(v.pitch)>20) continue;
      const c=lens(v),{data,width:w,height:h}=v.picture,eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
      const own=depthMap(c,p,all,w,h,1).data,front=depthMap(c,face.positions,face.triangles,w,h,1).data, skin=usual(v.picture,i=>front[i]<Infinity && front[i]<=own[i]+.3*u && v.mask[i]<40);
      for(let i=first;i<n;i++) {
        const a=eye[0]-p[3*i],b=eye[1]-p[3*i+1],e=eye[2]-p[3*i+2],cos=(a*N[3*i]+b*N[3*i+1]+e*N[3*i+2])/Math.hypot(a,b,e);if(cos<.15) continue;
        place(c,p[3*i],p[3*i+1],p[3*i+2],at);const x=Math.round(at[0]),y=Math.round(at[1]);if(x<1||y<1||x>=w-1||y>=h-1) continue;
        const o=y*w+x;if(at[2]>Math.min(own[o],front[o])+.25*u) continue;
        const lum=cast(data,4*o,c2), strange=skin ? ease(1.6*OFF,2.6*OFF,Math.hypot(c2[0]-skin[0],c2[1]-skin[1]))*(lum>90 ? 1 : 0) : 0;
        sum[2*i]+=cos*Math.max(v.mask[o]/255,strange);sum[2*i+1]+=cos;
      }
    }
    // Hardly looked at, a corner goes by those beside it; and the edge of it all is a line, not a row of triangles.
    const ring=neighbours({triangles:all,n});let now=Float32Array.from({length:n},(_,i)=>i<first ? 0 : sum[2*i+1] ? sum[2*i]/sum[2*i+1] : .5);
    for(let r=0;r<6;r++) {
      const next=now.slice();
      for(let i=first;i<n;i++) {const own=Math.min(3,sum[2*i+1])+.05;let s=own*now[i],m=own;for(let a=ring.start[i];a<ring.start[i+1];a++) {const j=ring.index[a];if(j<first) continue;s+=.25*now[j];m+=.25;}next[i]=s/m;}
      now=next;
    }
    return now;
  };
}
