// Pores, furrows and wrinkles. They are far finer than the mesh and too shallow for the views to disagree on where they
// lie, but not on how light they are: while a head turns under a lamp, the wall of a wrinkle that faced it turns away, and what
// was light grows dark. A freckle does not. From some dozens of close pictures each place of the skin tells the two apart: what
// stays the same is colour, what follows the light is slope. (Photometric stereo, with the turning head in place of many lamps.)
//
// Light that turns with the head, as when a phone is carried round a person who sits still, says nothing of slopes, and then none are made up.
// Pure, on typed arrays. Units and cameras are the fitted face's.
import {hierarchy,neighbours,textureAt,vertexNormals} from "./surface.js?v=front1";
import {visibilityOf} from "./photometric.js?v=front1";
import {fuse,painted} from "./fit_texture.js?v=front1";
import {unpack} from "./compact.js?v=front1";

const LINEAR=Float32Array.from({length:256},(_,i)=>{const v=i/255;return v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;});
const DARK=.012;                                      // added before taking logarithms: the noise of a dark pixel is no detail
const WIDEST=.24;                                     // cm: detail is what is finer than this
const LEAST=.12;                                      // the share of the light's changes that the turning explains, below which none is trusted
const GRAIN=.07;                                      // how far a good picture's detail is from the next one's

// The rims of the lids, by landmark.
const EYES=[[33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],[263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466]];
function boxes(a,w,h,r,rounds=2) {
  if(r<1) return a;
  let from=a,to=new Float32Array(a.length);
  for(let n=0;n<rounds;n++) {
    for(let y=0;y<h;y++) {
      let s=0,c=0;const o=y*w;
      for(let x=0;x<Math.min(r,w);x++) {s+=from[o+x];c++;}
      for(let x=0;x<w;x++) {if(x+r<w) {s+=from[o+x+r];c++;}if(x-r-1>=0) {s-=from[o+x-r-1];c--;}to[o+x]=s/c;}
    }
    [from,to]=[to,from===a ? new Float32Array(a.length) : from];
    const sum=new Float64Array(w);let c=0;
    for(let y=0;y<Math.min(r,h);y++) {for(let x=0;x<w;x++) sum[x]+=from[y*w+x];c++;}
    for(let y=0;y<h;y++) {
      if(y+r<h) {for(let x=0,o=(y+r)*w;x<w;x++) sum[x]+=from[o+x];c++;}
      if(y-r-1>=0) {for(let x=0,o=(y-r-1)*w;x<w;x++) sum[x]-=from[o+x];c--;}
      for(let x=0,o=y*w;x<w;x++) to[o+x]=sum[x]/c;
    }
    [from,to]=[to,from];
  }
  return from;
}

// Even light and its direction as a smooth function of where skin faces, nine numbers (spherical harmonics), in the camera's frame.
const shape=(x,y,z,o)=>{o[0]=1;o[1]=x;o[2]=y;o[3]=z;o[4]=x*y;o[5]=y*z;o[6]=x*z;o[7]=x*x-y*y;o[8]=3*z*z-1;return o;};
function solve(A,b,n) {
  for(let i=0;i<n;i++) {
    let p=i;for(let k=i+1;k<n;k++) if(Math.abs(A[k*n+i])>Math.abs(A[p*n+i])) p=k;
    if(Math.abs(A[p*n+i])<1e-12) return null;
    if(p!==i) {for(let j=0;j<n;j++) [A[i*n+j],A[p*n+j]]=[A[p*n+j],A[i*n+j]];[b[i],b[p]]=[b[p],b[i]];}
    for(let k=i+1;k<n;k++) {const f=A[k*n+i]/A[i*n+i];for(let j=i;j<n;j++) A[k*n+j]-=f*A[i*n+j];b[k]-=f*b[i];}
  }
  for(let i=n-1;i>=0;i--) {for(let j=i+1;j<n;j++) b[i]-=A[i*n+j]*b[j];b[i]/=A[i*n+i];}
  return b;
}
/** The room's light from how each corner's tone changes from view to view. tones[k][i]: linear, 0 where not seen. Returns the
 * nine numbers and `turns`, the share of that change it explains: near 0 where the light turned with the head. */
export function roomLight(cams,normal,tones) {
  const n=normal.length/3,own=new Float64Array(n),gain=cams.map(()=>1),c=new Float64Array(9),e=new Float64Array(9);c[0]=1;
  const facing=(k,i,o)=>{const {right:a,up:b,view:v}=cams[k],x=normal[3*i],y=normal[3*i+1],z=normal[3*i+2];return shape(a[0]*x+a[1]*y+a[2]*z,b[0]*x+b[1]*y+b[2]*z,v[0]*x+v[1]*y+v[2]*z,o);};
  const lit=(k,i)=>{facing(k,i,e);let s=0;for(let j=0;j<9;j++) s+=c[j]*e[j];return Math.max(.05,s);};
  const each=visit=>{for(let k=0;k<cams.length;k++) for(let i=k%3;i<n;i+=3) if(tones[k][i]>0) visit(k,i,tones[k][i]);};
  let turns=0;
  for(let round=0;round<7;round++) {
    const a=new Float64Array(n),b=new Float64Array(n);
    each((k,i,t)=>{const s=gain[k]*lit(k,i);a[i]+=t*s;b[i]+=s*s;});
    for(let i=0;i<n;i++) own[i]=b[i] ? a[i]/b[i] : 0;
    const A=new Float64Array(81),y=new Float64Array(9);
    each((k,i,t)=>{
      if(!own[i]) return;
      const s=gain[k]*own[i],r=t/s-lit(k,i),w=s*s/(1+(r/.2)**2);
      for(let p=0;p<9;p++) {y[p]+=w*e[p]*t/s;for(let q=0;q<9;q++) A[9*p+q]+=w*e[p]*e[q];}
    });
    let trace=0;for(let p=0;p<9;p++) trace+=A[10*p];
    for(let p=1;p<9;p++) A[10*p]+=1e-4*trace;
    const next=solve(A,y,9);if(!next || !(next[0]>0)) break;
    for(let p=0;p<9;p++) c[p]=next[p]/next[0];
    const g=cams.map(()=>[0,1e-9]);
    each((k,i,t)=>{if(own[i]) {const s=own[i]*lit(k,i);g[k][0]+=t*s;g[k][1]+=s*s;}});
    g.forEach(([p,q],k)=>{gain[k]=p/q;});
    const mid=gain.reduce((s,v)=>s+v,0)/gain.length;for(let k=0;k<gain.length;k++) gain[k]/=mid;
    if(round===6) {                                      // how much of what changes is the turning
      const m=new Float64Array(n),w=new Float64Array(n);let all=0,left=0;
      each((k,i,t)=>{m[i]+=Math.log(t/gain[k]);w[i]++;});
      each((k,i,t)=>{if(w[i]<4 || !own[i]) return;const v=Math.log(t/gain[k]);all+=Math.min(.1,(v-m[i]/w[i])**2);left+=Math.min(.1,(v-Math.log(own[i]*lit(k,i)))**2);});
      turns=Math.max(0,1-left/(all||1));
    }
  }
  return {c,turns,lit};
}

// The height whose steps to the right and down fit best what is known of them: M holds how surely (xx, xy, yy), q that times the
// steps. Conjugate gradients.
function level(M,q,known,size,rounds) {
  const S=size*size,h=new Float32Array(S),r=new Float32Array(S),z=new Float32Array(S),d=new Float32Array(S),a=new Float32Array(S),D=new Float32Array(S);
  const ok=i=>known[i] && known[i+1] && known[i+size];
  for(let i=0;i<S-size-1;i++) if(ok(i)) {
    r[i]-=q[2*i]+q[2*i+1];r[i+1]+=q[2*i];r[i+size]+=q[2*i+1];
    D[i]+=M[3*i]+2*M[3*i+1]+M[3*i+2];D[i+1]+=M[3*i];D[i+size]+=M[3*i+2];
  }
  let rz=0;for(let i=0;i<S;i++) if(D[i]>0) {z[i]=d[i]=r[i]/D[i];rz+=r[i]*z[i];}
  for(let k=0;k<rounds && rz>0;k++) {
    a.fill(0);
    for(let i=0;i<S-size-1;i++) if(ok(i)) {const x=d[i+1]-d[i],y=d[i+size]-d[i],u=M[3*i]*x+M[3*i+1]*y,v=M[3*i+1]*x+M[3*i+2]*y;a[i]-=u+v;a[i+1]+=u;a[i+size]+=v;}
    let da=0;for(let i=0;i<S;i++) da+=d[i]*a[i];
    const f=rz/da;let next=0;for(let i=0;i<S;i++) if(D[i]>0) {h[i]+=f*d[i];r[i]-=f*a[i];z[i]=r[i]/D[i];next+=r[i]*z[i];}
    const g=next/rz;rz=next;for(let i=0;i<S;i++) d[i]=z[i]+g*d[i];
  }
  return h;
}

const MOST=48, some=(views,most=MOST)=>Array.from({length:Math.min(most,views.length)},(_,k)=>views[Math.floor(k*Math.max(1,views.length/most))]);
// What is close by is as large as it was filmed; views without such a picture are left out where enough have one.
const nearest=cams=>{const close=cams.filter(c=>c.frame.close);return close.length>=20 ? close : cams;};
/** The views whose pictures of the face lookOf() reads; those of the others can go. */
export const lookedAt=cams=>new Set([...painted(cams),...some(nearest(cams))]);

/** mesh: {positions (flat, level 3), triangles (the cage's)}, uvs of the cage; views: refined cameras whose frame has `close` (or else `crop`), a
 * picture of the face as large as it was filmed. Resolves to {size, slopes (2 numbers a texel, along the texture's axes), known, turns (the
 * share of the light's changes that the turning explains)}, or null when there is too little to go by. */
export function readRelief({positions:p,cage,uvs},views,size=1024,most=MOST,rounds=60) {
  const levels=hierarchy(cage),{triangles:t}=levels[3],normal=vertexNormals(p,t),uv=textureAt(levels,uvs,3),n=p.length/3,ring=neighbours(levels[3]);
  if(views.length<8) return null;
  const cams=some(views,most);
  const seen=cams.map(({f,right,up,view,tx,ty,d,frame})=>{
    const cam={f,cx:frame.width/2,cy:frame.height/2,R:[...right,...up,...view],T:[tx,ty,d]};
    const cos=visibilityOf(cam,p,normal,levels[1].triangles,true),near=new Uint8Array(n);
    // Close to where the skin turns out of sight a picture's softness mixes it with what lies behind.
    let front=[];for(let i=0;i<n;i++) if(!cos[i]) {near[i]=1;front.push(i);}
    for(let r=0;r<2;r++) {const next=[];for(const i of front) for(let q=ring.start[i];q<ring.start[i+1];q++) {const j=ring.index[q];if(!near[j]) {near[j]=1;next.push(j);}}front=next;}
    for(let i=0;i<n;i++) if(near[i]) cos[i]=0;
    return cos;
  });
  const places=cams.map(({f,right:a,up:b,view:v,tx,ty,d,frame})=>{
    const {x0,y0,scale}=frame.close ?? frame.crop, out=new Float32Array(2*n);
    for(let i=0,q=0;i<n;i++,q+=3) {
      const z=d-v[0]*p[q]-v[1]*p[q+1]-v[2]*p[q+2];
      out[2*i]=(frame.width/2+f*(a[0]*p[q]+a[1]*p[q+1]+a[2]*p[q+2]+tx)/z-x0)*scale-.5;
      out[2*i+1]=(frame.height/2-f*(b[0]*p[q]+b[1]*p[q+1]+b[2]*p[q+2]+ty)/z-y0)*scale-.5;
    }
    return out;
  });
  // Each picture's detail, and its tone at the corners of the mesh.
  const detail=[],tones=[];
  cams.forEach((cam,k)=>{
    const {data,width:w,height:h,scale}=unpack(cam.frame.close ?? cam.frame.crop),l=new Float32Array(w*h),px=cam.f*scale/cam.d;
    for(let i=0,o=0;i<l.length;i++,o+=4) l[i]=.2*LINEAR[data[o]]+.6*LINEAR[data[o+1]]+.2*LINEAR[data[o+2]];
    const soft=boxes(l,w,h,Math.round(WIDEST*px*.85),3),out=new Float32Array(w*h),tone=new Float32Array(n);
    for(let i=0;i<l.length;i++) out[i]=Math.log((l[i]+DARK)/(soft[i]+DARK));
    const at=places[k];
    for(let i=0;i<n;i++) if(seen[k][i]>.3) {const x=Math.round(at[2*i]),y=Math.round(at[2*i+1]);if(x>2&&y>2&&x<w-3&&y<h-3) tone[i]=soft[y*w+x];}
    // In small steps: dozens of large pictures are kept until the light is known.
    detail.push({out:Int16Array.from(out,v=>v<-8 ? -32000 : v>8 ? 32000 : 4000*v),w,h});tones.push(tone);
  });
  const {c,turns}=roomLight(cams,normal,tones);
  // Which way the texture's axes run on the skin, at each corner.
  const T=new Float64Array(3*n),B=new Float64Array(3*n);
  for(let q=0;q<t.length;q+=3) {
    const [i,j,k]=[t[q],t[q+1],t[q+2]],a=uv[2*j]-uv[2*i],b=uv[2*j+1]-uv[2*i+1],d=uv[2*k]-uv[2*i],e=uv[2*k+1]-uv[2*i+1],det=a*e-d*b;
    if(Math.abs(det)<1e-12) continue;
    for(let m=0;m<3;m++) {const u=p[3*j+m]-p[3*i+m],v=p[3*k+m]-p[3*i+m],x=(u*e-v*b)/det,y=(v*a-u*d)/det;for(const o of [i,j,k]) {T[3*o+m]+=x*Math.abs(det);B[3*o+m]+=y*Math.abs(det);}}
  }
  for(let i=0;i<3*n;i+=3) {
    const N=[normal[i],normal[i+1],normal[i+2]];let s=T[i]*N[0]+T[i+1]*N[1]+T[i+2]*N[2],l=0;
    for(let m=0;m<3;m++) {T[i+m]-=s*N[m];l+=T[i+m]**2;}l=Math.sqrt(l)||1;for(let m=0;m<3;m++) T[i+m]/=l;
    const x=N[1]*T[i+2]-N[2]*T[i+1],y=N[2]*T[i]-N[0]*T[i+2],z=N[0]*T[i+1]-N[1]*T[i],way=x*B[i]+y*B[i+1]+z*B[i+2]>0 ? 1 : -1;
    B[i]=way*x;B[i+1]=way*y;B[i+2]=way*z;
  }
  const S=size*size,e=new Float64Array(9);
  // How the light on each corner changes, in every view, as the skin there tips along the texture's axes: 2 numbers a corner.
  const change=cams.map((cam,k)=>{
    const {right:a,up:b,view:v}=cam,cos=seen[k],g=new Float32Array(2*n);
    for(let i=0,o=0;i<n;i++,o+=3) {
      if(!cos[i]) continue;
      const turn=(q)=>[a[0]*q[o]+a[1]*q[o+1]+a[2]*q[o+2],b[0]*q[o]+b[1]*q[o+1]+b[2]*q[o+2],v[0]*q[o]+v[1]*q[o+1]+v[2]*q[o+2]];
      const [x,y,z]=turn(normal);shape(x,y,z,e);let s=0;for(let j=0;j<9;j++) s+=c[j]*e[j];s=Math.max(.12,s);
      const dx=c[1]+c[4]*y+c[6]*z+2*c[7]*x,dy=c[2]+c[4]*x+c[5]*z-2*c[7]*y,dz=c[3]+c[5]*y+c[6]*x+6*c[8]*z;
      // A slope along an axis tips the skin away from it: the light changes by minus its own slope that way.
      const [p0,p1,p2]=turn(T),[q0,q1,q2]=turn(B);g[2*i]=-(dx*p0+dy*p1+dz*p2)/s;g[2*i+1]=-(dx*q0+dy*q1+dz*q2)/s;
    }
    return g;
  });
  // visit(texel, the picture's detail there, how squarely it is seen, the two changes)
  const each=(k,visit)=>{
    const cos=seen[k],at=places[k],g=change[k],{out,w,h}=detail[k];
    for(let q=0;q<t.length;q+=3) {
      const i=t[q],j=t[q+1],m=t[q+2];if(!(cos[i]>.3 && cos[j]>.3 && cos[m]>.3)) continue;
      const ax=uv[2*i]*size-.5,ay=uv[2*i+1]*size-.5,bx=uv[2*j]*size-.5-ax,by=uv[2*j+1]*size-.5-ay,cx=uv[2*m]*size-.5-ax,cy=uv[2*m+1]*size-.5-ay,det=bx*cy-cx*by;if(Math.abs(det)<1e-7) continue;
      const x0=Math.max(0,Math.ceil(ax+Math.min(0,bx,cx))),x1=Math.min(size-1,Math.floor(ax+Math.max(0,bx,cx))),y0=Math.max(0,Math.ceil(ay+Math.min(0,by,cy))),y1=Math.min(size-1,Math.floor(ay+Math.max(0,by,cy)));
      for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
        const u=((x-ax)*cy-(y-ay)*cx)/det,v=((y-ay)*bx-(x-ax)*by)/det;if(u<0||v<0||u+v>1) continue;
        const s=1-u-v,X=s*at[2*i]+u*at[2*j]+v*at[2*m],Y=s*at[2*i+1]+u*at[2*j+1]+v*at[2*m+1],ix=X|0,iy=Y|0;
        if(ix<1||iy<1||ix>=w-2||iy>=h-2) continue;
        const f=X-ix,r=Y-iy,o=iy*w+ix;
        visit(y*size+x,((1-r)*((1-f)*out[o]+f*out[o+1])+r*((1-f)*out[o+w]+f*out[o+w+1]))/4000,s*cos[i]+u*cos[j]+v*cos[m],s*g[2*i]+u*g[2*j]+v*g[2*m],s*g[2*i+1]+u*g[2*j+1]+v*g[2*m+1]);
      }
    }
  };
  const slopes=new Float32Array(2*S),known=new Uint8Array(S),sum=Array.from({length:10},()=>new Float32Array(S)),[W,U,V,UU,UV,VV,R,RU,RV,RR]=sum;
  for(let k=0;k<cams.length;k++) each(k,(z,r,cs,a,b)=>{
    const l=cs*cs/(1+(r/.35)**2);
    W[z]+=l;U[z]+=l*a;V[z]+=l*b;UU[z]+=l*a*a;UV[z]+=l*a*b;VV[z]+=l*b*b;R[z]+=l*r;RU[z]+=l*r*a;RV[z]+=l*r*b;RR[z]+=l*r*r;
  });
  // A dim room's pictures differ by their grain: how far each place's looks disagree says how little of it to take for slope.
  const apart=new Float32Array(S);let all=0,many=0;for(let i=0;i<S;i++) if(W[i]>1.2) {apart[i]=Math.max(0,RR[i]/W[i]-(R[i]/W[i])**2);all+=apart[i];many++;}
  const mid=many ? all/many : 0;for(let i=0;i<S;i++) if(!(W[i]>1.2)) apart[i]=mid;
  const rough=boxes(apart,size,size,Math.round(size/64)),calm=i=>.3*Math.max(1,6*rough[i]/GRAIN**2);
  // Slopes of one skin belong together: going round any texel they lead back to the same height. A head that turns from side to side
  // tells much of the slopes across and little of those up and down; the height that fits both, each as far as it is known, tells the rest.
  const M=new Float32Array(3*S),q=new Float32Array(2*S);
  for(let i=0;i<S;i++) if(W[i]>1.2) {
    const m=1/W[i],hold=calm(i);known[i]=1;
    M[3*i]=UU[i]-U[i]*U[i]*m+hold;M[3*i+1]=UV[i]-U[i]*V[i]*m;M[3*i+2]=VV[i]-V[i]*V[i]*m+hold;
    q[2*i]=RU[i]-R[i]*U[i]*m;q[2*i+1]=RV[i]-R[i]*V[i]*m;
  }
  const height=level(M,q,known,size,rounds);
  for(let y=1;y<size-1;y++) for(let x=1;x<size-1;x++) {
    const i=y*size+x;
    if(known[i] && known[i-1] && known[i+1] && known[i-size] && known[i+size]) {slopes[2*i]=(height[i+1]-height[i-1])/2;slopes[2*i+1]=(height[i+size]-height[i-size])/2;}
  }
  // An eye is wet, clear and looks about: what changes there is no slope.
  for(const eye of EYES) {
    const x=eye.map(i=>uvs[i][0]*size-.5),y=eye.map(i=>uvs[i][1]*size-.5),n=eye.length;
    for(let v=Math.ceil(Math.min(...y));v<=Math.max(...y);v++) for(let u=Math.ceil(Math.min(...x));u<=Math.max(...x);u++) {
      let inside=false;for(let a=0,b=n-1;a<n;b=a++) if(y[a]>v!==y[b]>v && u<(x[b]-x[a])*(v-y[a])/(y[b]-y[a])+x[a]) inside=!inside;
      if(inside) slopes[2*(v*size+u)]=slopes[2*(v*size+u)+1]=0;
    }
  }
  return {size,slopes,known,turns,views:cams.length};
}
/** What the skin looks like: its colours, and its relief as a normal map, or null. skin: {positions, uvs, triangles, cams} as fuse() has it, and, where
 * the relief is wanted, `fine` {positions, cage, uvs, size}. */
export function lookOf({fine,...skin},size,progress=()=>{}) {
  const texture=fuse(skin,size,progress);let relief=null;
  if(fine) {
    progress("正在读取皮肤细纹…");
    try {relief=readRelief(fine,nearest(skin.cams),fine.size);} catch { /* The colours stand without it. */ }
  }
  return {texture,relief:relief && relief.turns>LEAST ? {...reliefPicture(relief),turns:relief.turns} : null};
}
/** The slopes as a picture for a renderer: a normal map as glTF has it, red along the texture's u and green against its v. */
export function reliefPicture({size,slopes},strength=1) {
  const pixels=new Uint8ClampedArray(4*size*size);
  for(let i=0;i<size*size;i++) {
    const x=-strength*slopes[2*i],y=strength*slopes[2*i+1],l=127.5/Math.hypot(x,y,1);
    pixels[4*i]=127.5+x*l;pixels[4*i+1]=127.5+y*l;pixels[4*i+2]=127.5+l;pixels[4*i+3]=255;
  }
  return {pixels,width:size,height:size};
}
