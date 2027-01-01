import {unpack} from "./compact.js?v=front1";
import { dot, normals, project } from "./fit_geometry.js?v=front1";
import { eyeFaults } from "./eyes.js?v=front1";
import { spread } from "./hair.js?v=front1";

// Barycentric rasterizer in pixel-centre coordinates.
function raster(size,a,b,c,visit) {
  const x0=Math.max(0,Math.ceil(Math.min(a[0],b[0],c[0])));
  const x1=Math.min(size-1,Math.floor(Math.max(a[0],b[0],c[0])));
  const y0=Math.max(0,Math.ceil(Math.min(a[1],b[1],c[1])));
  const y1=Math.min(size-1,Math.floor(Math.max(a[1],b[1],c[1])));
  const dx1=b[0]-a[0],dy1=b[1]-a[1],dx2=c[0]-a[0],dy2=c[1]-a[1];
  const det=dx1*dy2-dx2*dy1;
  if (Math.abs(det)<1e-7) return;
  const du=dy2/det, dv=-dy1/det;
  for (let y=y0;y<=y1;y++) {
    let u=((x0-a[0])*dy2-(y-a[1])*dx2)/det;
    let v=((y-a[1])*dx1-(x0-a[0])*dy1)/det;
    for (let x=x0;x<=x1;x++,u+=du,v+=dv) {
      if (u>=-1e-6 && v>=-1e-6 && u+v<=1.000001) visit(y*size+x,1-u-v,u,v);
    }
  }
}

const Z=384;
function projectCage(cam,mesh,N,{zone,primary=false,even=false}) {
  const {frame:{width,height},f}=cam;
  const pv=mesh.positions.map((p,i)=>{
    const [u,v,d]=project(cam,p);
    const px=.5+u*f/width, py=.5-v*f/height;
    // Refined cameras and surface already meet the photographs. Only the landmark fit is pulled to its landmarks.
    const [x,y]=cam.xy?.[i] || [u,v];
    const err=d*Math.hypot(x-u,y-v);
    // Anchor facial features to image landmarks, but cap far-side hallucinations.
    const t=Math.min(1,.62/Math.max(.001,err));
    const cos=Math.max(0,dot(N[i],cam.view));
    const stable=1/(1+(err/.65)**2), {eye,mouth}=zone[i], own=Math.max(eye,mouth);
    // `even`: for low tones, where a wide, soft share of every view evens out their light.
    const weight=(even ? cos**1.5 : cos**4*(primary ? 3+60*own : 1-own))*stable/(1+10*cam.error**2);
    return {u:px+t*(x-u)*f/width,v:py-t*(y-v)*f/height,z:[px*Z-.5,py*Z-.5],d,weight};
  });
  // Visibility against the fitted cage, not against the possibly regressed
  // far side of the face in an oblique image.
  const depths=new Float32Array(Z*Z).fill(Infinity);
  for (const [i,j,k] of mesh.triangles) {
    const a=pv[i],b=pv[j],c=pv[k];
    raster(Z,a.z,b.z,c.z,(idx,u,v,w)=>{
      const d=u*a.d+v*b.d+w*c.d;
      if (d<depths[idx]) depths[idx]=d;
    });
  }
  return {pv,depths};
}

// Calls add(texel, weight, r, g, b, hair) for every texel of the texture that this view shows.
function contribute(cam,mesh,N,uv,size,add,how,wanted=null) {
  const {pv,depths}=projectCage(cam,mesh,N,how), near=how.even ? .3 : .25;
  // The crop of the photograph around the face: its corner and its pixels per photograph pixel.
  const {data,width,height,x0,y0,scale}=unpack(cam.frame.close ?? cam.frame.crop), W=cam.frame.width*scale,H=cam.frame.height*scale, head=cam.frame.head;
  for (const [i,j,k] of mesh.triangles) {
    const a=pv[i],b=pv[j],c=pv[k];
    // A front-facing triangle in image space (positive y down) has negative area.
    if ((b.u-a.u)*(c.v-a.v)-(c.u-a.u)*(b.v-a.v)>=0 || a.weight+b.weight+c.weight<.012) continue;
    raster(size,uv[i],uv[j],uv[k],(idx,u,v,w)=>{
      const weight=u*a.weight+v*b.weight+w*c.weight;
      if (weight<.004 || wanted && !wanted(idx,weight)) return;
      const su=u*a.u+v*b.u+w*c.u, sv=u*a.v+v*b.v+w*c.v, x=W*su-x0*scale-.5, y=H*sv-y0*scale-.5;
      if (x<0 || y<0 || x>=width-1 || y>=height-1) return;
      const zx=Math.round(u*a.z[0]+v*b.z[0]+w*c.z[0]);
      const zy=Math.round(u*a.z[1]+v*b.z[1]+w*c.z[1]);
      if (zx<0 || zy<0 || zx>=Z || zy>=Z || u*a.d+v*b.d+w*c.d>depths[zy*Z+zx]+near) return;
      const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy;
      const off=(iy*width+ix)*4,row=width*4, e=(1-dy)*(1-dx),f=(1-dy)*dx,g=dy*(1-dx),h=dy*dx;
      const at=s=>e*data[s]+f*data[s+4]+g*data[s+row]+h*data[s+row+4];
      let hair=0;
      if(head) {
        const q=head.picture, mx=Math.round((su*cam.frame.width-q.x0)*q.scale-.5),my=Math.round((sv*cam.frame.height-q.y0)*q.scale-.5);
        if(mx>=0&&my>=0&&mx<q.width&&my<q.height) hair=head.mask[my*q.width+mx]/255;
      }
      add(idx,weight,at(off),at(off+1),at(off+2),hair);
    });
  }
}

// Push-pull fill is cosmetic only. Freeze the direct colour mask beforehand.
function fill(values,n) {
  if (n===1) return;
  const small=new Float32Array(n*n);
  for (let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const i=4*(y*n+x),j=4*((y>>1)*(n>>1)+(x>>1));
    if (!values[i+3]) continue;
    for(let k=0;k<3;k++) small[j+k]+=values[i+k];
    small[j+3]++;
  }
  for(let i=0;i<small.length;i+=4) if (small[i+3]) {
    for(let k=0;k<3;k++) small[i+k]/=small[i+3];
  }
  fill(small,n>>1);
  for (let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const i=4*(y*n+x);
    if (values[i+3]) continue;
    // Between the four coarse texels round it, so that no blocks show at the edge of what was seen.
    const m=n>>1, cx=(x-.5)/2,cy=(y-.5)/2, x0=Math.max(0,Math.floor(cx)),y0=Math.max(0,Math.floor(cy)), x1=Math.min(m-1,x0+1),y1=Math.min(m-1,y0+1);
    const fx=Math.max(0,cx-x0),fy=Math.max(0,cy-y0), a=4*(y0*m+x0),b=4*(y0*m+x1),c=4*(y1*m+x0),d=4*(y1*m+x1);
    for(let k=0;k<3;k++) values[i+k]=(1-fy)*((1-fx)*small[a+k]+fx*small[b+k])+fy*((1-fx)*small[c+k]+fx*small[d+k]);
  }
}

// ---- which views, and how much of each ----------------------------------------------------------------------------------
// Use a bounded subset of the fitting views for texture. A view whose hair was marked can keep the hair off the skin; one
// with open eyes that look where they mostly look serves the eyes.
const MORE=16;
function sources(cams) {
  const targets = [[0,0],[-34,0],[34,0],[-66,0],[66,0],[0,-18],[0,18],[-42,-16],[42,-16],[-42,20],[42,20],[-84,0],[84,0]];
  const fault=eyeFaults(cams.map(c=>({yaw:c.angle,pitch:c.pitch,landmarks:c.frame.landmarks,width:c.frame.width,height:c.frame.height})));
  const marked=cams.filter(c=>c.frame.head).length>=12, sharp=cams.map(c=>c.frame.sharpness||0), most=Math.max(...sharp)||1;
  const chosen=targets.map(([y,p],k)=>{
    const score = (c,i)=>Math.hypot(y-c.angle,p-c.pitch)+18*c.error+(marked && !c.frame.head ? 25 : 0)+(k ? 6 : 30)*fault[i]+4*(1-sharp[i]/most);
    let best=0;
    for(let i=1;i<cams.length;i++) if(score(cams[i],i)<score(cams[best],best)) best=i;
    return best;
  });
  const main=[...new Set(chosen)], rest=cams.map((c,i)=>({i,yaw:c.angle,pitch:c.pitch})).filter(({i})=>!main.includes(i) && fault[i]<.5);
  return {views:main.map(i=>({cam:cams[i],fault:fault[i]})),more:spread(rest,MORE).map(({i})=>({cam:cams[i],fault:fault[i]}))};
}
/** The views whose pictures the texture is made of. */
export const painted=cams=>{const {views,more}=sources(cams);return [...views,...more].map(v=>v.cam);};
const step=(a,b,v)=>{const t=Math.max(0,Math.min(1,(v-a)/(b-a)));return t*t*(3-2*t);};
const RIM=[127,162,21,54,103,67,109,10,338,297,332,284,251,389,356];   // the face's edge over forehead and temples

/** Of every corner: how much it belongs to an eye or the mouth (0 to 1, with a soft edge), whose detail comes from one
 * view alone, and to a brow, which is no hair that hangs and stays as it is. */
function regions(p) {
  const mid=ids=>[0,1,2].map(k=>ids.reduce((s,i)=>s+p[i][k],0)/ids.length), far=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  const right=mid([33,133,159,145]),left=mid([263,362,386,374]),mouth=mid([61,291,0,17]);
  const unit=far(right,left)/6.34;                      // the template's centimetre on this face
  const oval=(q,c,a,b)=>Math.hypot((q[0]-c[0])/(a*unit),(q[1]-c[1])/(b*unit));
  return p.map(q=>({
    eye:Math.max(...[right,left].map(c=>step(1,.55,oval(q,c,2.25,1.5)))),
    mouth:step(1,.55,oval(q,mouth,3.7,2.1)),
    brow:Math.max(...BROWS.map(b=>step(.55,0,toStrip(q,b,p)/unit))),
  }));
}
// The brows as the detector places them: a strip each, [upper edge], [lower edge], from the temple to the nose.
const BROWS=[[[70,63,105,66,107],[46,53,52,65,55]],[[300,293,334,296,336],[276,283,282,295,285]]];
// How far a point is from the strip between two edges; 0 inside. Seen from the front.
function toStrip(q,[up,low],p) {
  const ring=[...up,...low.slice().reverse()].map(i=>p[i]);let best=Infinity,inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const a=ring[j],b=ring[i],x=b[0]-a[0],y=b[1]-a[1],t=Math.max(0,Math.min(1,((q[0]-a[0])*x+(q[1]-a[1])*y)/(x*x+y*y||1)));
    best=Math.min(best,Math.hypot(q[0]-a[0]-t*x,q[1]-a[1]-t*y));
    if(a[1]>q[1]!==b[1]>q[1] && q[0]<x*(q[1]-a[1])/y+a[0]) inside=!inside;
  }
  return inside ? 0 : best;
}

// ---- light and hair, at a quarter of the texture's size -------------------------------------------------------------------
// Each view's own low tones: colour sums and weight per texel, and how much of what it shows there is hair.
function lowTones(view,mesh,N,uv,zone,size) {
  const sum=new Float32Array(4*size*size), hair=new Float32Array(size*size);
  contribute(view,mesh,N,uv,size,(idx,weight,r,g,b,h,z)=>{
    sum[4*idx]+=weight*r;sum[4*idx+1]+=weight*g;sum[4*idx+2]+=weight*b;sum[4*idx+3]+=weight;hair[idx]+=weight*h;
  },{zone,even:true});
  return {sum,hair};
}
function blur(a,n,channels,radius,rounds=3) {
  let out=a.slice(), to=new Float32Array(a.length);
  const row=n*channels, sum=new Float64Array(row), by=1/(2*radius+1), first=Math.min(n,radius);
  for(let round=0;round<rounds;round++) {
    for(let y=0,o=0;y<n;y++,o+=row) for(let c=0;c<channels;c++) {
      let s=0;for(let i=0;i<first;i++) s+=out[o+i*channels+c];
      for(let i=0,k=o+c;i<n;i++,k+=channels) {if(i+radius<n) s+=out[k+radius*channels];if(i>radius) s-=out[k-(radius+1)*channels];to[k]=s*by;}
    }
    [out,to]=[to,out];
    sum.fill(0);                                         // down, a whole row at a time: the next number is always the next in memory
    for(let y=0;y<first;y++) for(let k=0,o=y*row;k<row;k++) sum[k]+=out[o+k];
    for(let y=0;y<n;y++) {
      const o=y*row;
      if(y+radius<n) for(let k=0,q=o+radius*row;k<row;k++) sum[k]+=out[q+k];
      if(y>radius) for(let k=0,q=o-(radius+1)*row;k<row;k++) sum[k]-=out[q+k];
      for(let k=0;k<row;k++) to[o+k]=sum[k]*by;
    }
    [out,to]=[to,out];
  }
  return out;
}

/** What is hair on the face's texture: hair that hangs down from the face's edge, not a brow or a beard. The mask finds the
 * mass of it; the thin ends below it, which the mask calls skin, show as streaks from side to side in one sharp view, or
 * as much darker than the skin. 0 to 1. */
function hairOn(tones,uvs,brow,feature,skinny,size) {
  const h=new Float32Array(size*size).fill(-1), dark=new Float32Array(size*size), streak=new Float32Array(size*size), l=new Float32Array(size*size);
  const front=tones[0].sum, luma=(a,i)=>(.3*a[4*i]+.59*a[4*i+1]+.11*a[4*i+2])/a[4*i+3];
  let any=false;
  for(let i=0;i<h.length;i++) {
    let s=0,m=0,c=0,w=0;
    for(const t of tones) {const v=t.sum[4*i+3];if(!(v>.02)) continue;if(t.marked) {s+=t.hair[i];m+=v;}c+=v*luma(t.sum,i);w+=v;}
    if(m>.02) {h[i]=s/m;any=true;}
    dark[i]=w ? c/w : -1;l[i]=front[4*i+3]>.02 ? luma(front,i) : -1;
  }
  const none={on:new Float32Array(size*size),count:0};
  if(!any) return none;
  for(let y=0;y<size;y++) for(let x=2;x<size-2;x++) {
    const i=y*size+x;if(l[i-2]<0||l[i-1]<0||l[i]<0||l[i+1]<0||l[i+2]<0) continue;
    streak[i]=Math.abs(2*l[i]-l[i-1]-l[i+1])/(l[i-2]+l[i+2]+2*l[i]+40);
  }
  const busy=blur(streak,size,1,Math.max(1,Math.round(size/100)),2);
  const cheek=[50,280,101,330,36,266,205,425].map(r=>dark[Math.round(uvs[r][1]*size-.5)*size+Math.round(uvs[r][0]*size-.5)]).filter(v=>v>0).sort((a,b)=>a-b);
  const skin=cheek[cheek.length>>1]||128, top=Math.round(uvs[10][1]*size), low=Math.round(uvs[9][1]*size), far=Math.round(.17*size);
  const calm=[];for(let i=0;i<h.length;i++) if(l[i]>0 && h[i]>=0 && h[i]<.05 && skinny[i] && !feature[i] && !brow[i]) calm.push(busy[i]);
  const usual=calm.sort((a,b)=>a-b)[calm.length>>1]||0;
  const on=new Uint8Array(h.length), past=new Uint8Array(h.length), stack=[], steps=new Uint8Array(h.length);
  const enter=(i,from)=>{
    if(past[i] || !skinny[i]) return;
    // A brow is no hair that hangs, though the mask often takes one for it, a fair one above all: it is passed over.
    const mass=h[i]>.30, ends=steps[from]<far && i>=0 && Math.floor(i/size)<low+4 && !(feature[i]>.2) &&
      (h[i]>.10 || busy[i]>Math.max(.012,2.6*usual) || dark[i]>=0 && dark[i]<.45*skin);
    if(mass || ends) {past[i]=1;if(!(brow[i]>.3)) on[i]=1;steps[i]=mass ? 0 : steps[from]+1;stack.push(i);}
  };
  for(const r of RIM) {
    const x=Math.round(uvs[r][0]*size-.5),y=Math.round(uvs[r][1]*size-.5);
    for(let b=-4;b<=9;b++) for(let a=-7;a<=7;a++) if(x+a>=0&&x+a<size&&y+b>=0&&y+b<size) {
      const i=(y+b)*size+x+a;if(h[i]>.30 || h[i]>.04 && busy[i]>Math.max(.018,4*usual)) enter(i,i);}
  }
  for(let q=0;q<stack.length;q++) {const i=stack[q],x=i%size;if(x) enter(i-1,i);if(x<size-1) enter(i+1,i);if(i>=size) enter(i-size,i);if(i<size*(size-1)) enter(i+size,i);}
  const count=on.reduce((a,b)=>a+b,0);
  return count<.0004*size*size ? none : {on:Float32Array.from(on),count};
}

/** Blend the views' colours in texture space. Every camera's frame carries its face crop. Pure: no canvas.
 *
 * The views were lit differently, since the head turned under the light. Their low tones are brought together first, over
 * wide soft borders; fine detail then comes mostly from the view that sees a place best, and that of the eyes and the mouth
 * from one view alone. Nothing changes from one texel to the next because another view takes over. Hair that hangs over
 * the forehead is left out, with its shadow: the skin goes on under it. */
const SHARP=4, TEXEL=1, CRISP=1.2;
export function fuse(mesh,size,onProgress=()=>{}) {
  const {views,more}=sources(mesh.cams), N=normals(mesh.positions,mesh.triangles), zone=regions(mesh.positions);
  const small=size>=256 ? size>>2 : size, place=n=>mesh.uvs.map(([u,v])=>[u*n-.5,v*n-.5]), uvLow=place(small), uv=place(size), cells=small*small;
  onProgress("正在统一各角度的光照…");
  const tones=[...views,...more].map(v=>({...lowTones(v.cam,mesh,N,uvLow,zone,small),marked:!!v.cam.frame.head,fault:v.fault}));
  const brows=new Float32Array(cells), feature=new Float32Array(cells), skinny=new Float32Array(cells);
  for(const [i,j,k] of mesh.triangles) raster(small,uvLow[i],uvLow[j],uvLow[k],(idx,u,v,w)=>{
    const f=q=>u*zone[i][q]+v*zone[j][q]+w*zone[k][q];feature[idx]=Math.max(f("eye"),.8*f("mouth"));brows[idx]=f("brow");skinny[idx]=1;});
  const hair=hairOn(tones,mesh.uvs,brows,feature,skinny,small), wide=Math.max(1,Math.round(small/64));
  // Hair with a margin, soft: strands beyond the mask and the darkest of their shadow.
  const near=hair.count ? blur(hair.on,small,1,wide,2) : hair.on, off=Float32Array.from(near,(v,i)=>step(.01,.13,v)*(1-step(.05,.75,brows[i])));
  // Low tones of each view, mostly from plain skin: eyes and lips would colour what is round them, and hair says nothing of skin.
  const lows=tones.map(({sum,fault})=>{
    const a=new Float32Array(4*cells);
    for(let i=0;i<cells;i++) {const k=(1-(.6+.4*fault)*feature[i])*(1-.5*brows[i])*(1-off[i]);for(let c=0;c<4;c++) a[4*i+c]=k*sum[4*i+c];}
    return blur(a,small,4,Math.max(1,Math.round(small/32)),3);
  });
  // One gain per view and colour first, against the front view where both see skin; then what differs from place to place.
  // A highlight wanders over the skin while the head turns: a view that is much lighter somewhere than the others are there,
  // and paler, shows the lamp and not the skin, and says little of it.
  const total=new Float32Array(4*cells), gains=lows.map(()=>[1,1,1]), EPS=1e-3, glint=lows.map(()=>new Float32Array(cells).fill(1));
  for(let round=0;round<6;round++) {
    total.fill(0);
    lows.forEach((a,v)=>{for(let i=0;i<cells;i++) if(a[4*i+3]>EPS) {
      const g=glint[v][i];for(let c=0;c<3;c++) total[4*i+c]+=g*gains[v][c]*a[4*i+c];total[4*i+3]+=g*a[4*i+3];}});
    if(round<4) {
      lows.forEach((a,v)=>{
        const s=[0,0,0];let m=1e-9;
        for(let i=0;i<cells;i++) if(a[4*i+3]>EPS && total[4*i+3]>EPS) {
          const w=a[4*i+3];m+=w;for(let c=0;c<3;c++) s[c]+=w*Math.log((total[4*i+c]/total[4*i+3]+1)/(gains[v][c]*a[4*i+c]/a[4*i+3]+1));}
        for(let c=0;c<3;c++) gains[v][c]*=Math.exp(s[c]/m);
      });
      const base=gains[0].slice();for(const g of gains) for(let c=0;c<3;c++) g[c]/=base[c];
    }
    if(round>0) lows.forEach((a,v)=>{for(let i=0;i<cells;i++) if(a[4*i+3]>EPS && total[4*i+3]>EPS) {
      const q=k=>(gains[v][k]*a[4*i+k]/a[4*i+3]+2)/(total[4*i+k]/total[4*i+3]+2), up=.3*q(0)+.59*q(1)+.11*q(2), pale=Math.max(0,q(2)/q(0)-1);
      glint[v][i]=1/(1+(Math.max(0,up-1.05+pale)/.12)**2);
    }});
  }
  const light=new Float32Array(4*cells);
  for(let i=0;i<cells;i++) for(let c=0;c<4;c++) light[4*i+c]=!(total[4*i+3]>EPS && off[i]<.5) ? 0 : c<3 ? total[4*i+c]/total[4*i+3] : 1;
  flow(light,small);
  even(light,skinny,small);
  if(hair.count) lift(light,near,skinny,mesh.uvs,small);
  const shades=lows.map((a,v)=>{                       // what a view's colour is multiplied by, place by place
    const g=new Float32Array(4*cells);
    for(let i=0;i<cells;i++) if(a[4*i+3]>EPS) {for(let c=0;c<3;c++) g[4*i+c]=Math.max(.45,Math.min(2.4,(light[4*i+c]+1)/(a[4*i+c]/a[4*i+3]+1)));g[4*i+3]=1;}
    flow(g,small);
    return blur(g,small,4,Math.max(1,Math.round(small/64)),1);
  });

  const values=new Float32Array(4*size*size), scale=small/size;
  // Middle tones, down to about a millimetre, from all the views at once: what the lamp does to one of them is lost among the
  // others. Only the eyes and the mouth, which move, are the front view's.
  const middle=new Float32Array(4*cells), plain=tones.map(({sum})=>{const a=new Float32Array(sum.length);for(let i=0;i<cells;i++) if(sum[4*i+3]>EPS) {for(let c=0;c<3;c++) a[4*i+c]=sum[4*i+c]/sum[4*i+3];a[4*i+3]=1;}return a;});
  tones.forEach(({sum,hair:h,marked},v)=>{
    const a=plain[v],g=shades[v];
    for(let i=0;i<cells;i++) if(a[4*i+3]) {
      const q=c=>(a[4*i+c]*g[4*i+c]+2)/(light[4*i+c]+2), up=.3*q(0)+.59*q(1)+.11*q(2), pale=Math.max(0,q(2)/q(0)-1), own=feature[i], share=sum[4*i+3];
      let w=share*glint[v][i]/(1+(Math.max(0,up-1.12+.6*pale)/.12)**2);
      if(marked && hair.count && off[i]>.001) w*=1-.98*step(.1,.4,h[i]/share);
      w*=v ? (1-own)**2+1e-4 : 1+8*own;
      for(let c=0;c<3;c++) middle[4*i+c]+=w*a[4*i+c]*g[4*i+c];middle[4*i+3]+=w;
    }
  });
  for(let i=0;i<cells;i++) if(middle[4*i+3]>1e-6) {for(let c=0;c<3;c++) middle[4*i+c]/=middle[4*i+3];middle[4*i+3]=1;} else middle[4*i]=middle[4*i+1]=middle[4*i+2]=middle[4*i+3]=0;
  fill(middle,small);
  const soft=blur(middle,small,4,TEXEL,2);plain.length=views.length;
  for(let v=0;v<plain.length;v++) {fill(plain[v],small);plain[v]=blur(plain[v],small,4,TEXEL,2);}
  // How well the best view sees each place: the others need not be looked at there.
  const best=new Float32Array(cells);
  views.forEach(({cam},n)=>contribute(cam,mesh,N,uvLow,small,(idx,weight)=>{if(weight>best[idx]) best[idx]=weight;},{zone,primary:n===0}));
  const sample=(a,ch,c,x,y)=>{                         // a small map between its texels
    x=Math.max(0,Math.min(small-1.001,(x+.5)*scale-.5));y=Math.max(0,Math.min(small-1.001,(y+.5)*scale-.5));
    const ix=x|0,iy=y|0,fx=x-ix,fy=y-iy,o=ch*(iy*small+ix)+c,r=ch*small;
    return (1-fy)*((1-fx)*a[o]+fx*a[o+ch])+fy*((1-fx)*a[o+r]+fx*a[o+r+ch]);
  };
  for (let n=0;n<views.length;n++) {
    onProgress("正在融合可见纹理 · "+(n+1)+" / "+views.length);
    const g=shades[n], marked=tones[n].marked, wide=small/size;
    contribute(views[n].cam,mesh,N,uv,size,(idx,weight,r,gr,b,h)=>{
      const x=idx%size,y=(idx-x)/size;
      if(hair.count) {const o=sample(off,1,0,x,y);if(o>.995) return;if(marked && o>.001) weight*=1-.98*step(.1,.4,h);}
      // Finer than that, how a view differs from its own middle tones there: the one that sees the place best says it. The
      // mean of several would be a soft, waxy skin.
      const own=plain[n], R=(r+2)/(sample(own,4,0,x,y)+2),G=(gr+2)/(sample(own,4,1,x,y)+2),B=(b+2)/(sample(own,4,2,x,y)+2);
      const lit=(r*sample(g,4,0,x,y)+gr*sample(g,4,1,x,y)+2)/(sample(soft,4,0,x,y)+sample(soft,4,1,x,y)+2);
      const w=weight**SHARP/(1+(Math.max(0,lit-1.25)/.15)**2);
      values[4*idx]+=w*R;values[4*idx+1]+=w*G;values[4*idx+2]+=w*B;values[4*idx+3]+=w;
    },{zone,primary:n===0},(idx,weight)=>weight>.35*best[((idx/size|0)*wide|0)*small+((idx%size)*wide|0)]);
  }
  // Bangs throw thin shadows on the skin below them, and those are none of its marks: fine detail is
  // held back there, but not where a brow is dark.
  const under=hair.count ? blur(hair.on,small,1,5*wide,3) : null, shade=under && Float32Array.from(under,(v,i)=>step(.002,.04,v)*(1-step(.6,1,brows[i])*step(.96,.86,(middle[4*i]+middle[4*i+1])/(light[4*i]+light[4*i+1]+1)))*(1-step(.02,.3,feature[i])));
  const seen=new Uint8Array(size*size);
  let count=0;
  for(let i=0;i<values.length;i+=4) if (values[i+3]>1e-9) {
    seen[i>>2]=1;count++;
    const x=(i>>2)%size,y=((i>>2)-x)/size;
    const held=shade ? sample(shade,1,0,x,y) : 0, least=.3+.67*held, most=2.4-1.37*held;
    for(let k=0;k<3;k++) values[i+k]=(sample(soft,4,k,x,y)+2)*Math.max(least,Math.min(most,(values[i+k]/values[i+3])**CRISP))-2;
  } else values[i+3]=values[i]=values[i+1]=values[i+2]=0;
  if (count<.3*size*size*(mesh.cams.length===1 ? .4 : hair.count ? .8 : 1)) throw Error("可见纹理不足，请补拍正面和左右斜面。");
  fill(values,size);
  // Skin that hair hid gets the light of its place and the fine grain of this face's plainest skin.
  if(hair.count) patch(values,seen,onwards(values,seen,off,size,small),off,blur(hair.on,small,1,3*wide,2),mesh.uvs,sample,size);
  const pixels=new Uint8ClampedArray(4*size*size);
  for(let i=0;i<values.length;i+=4) {
    for(let k=0;k<3;k++) pixels[i+k]=values[i+k];
    pixels[i+3]=255;
  }
  return {pixels,size,seen,textureViews:views.length,covered:hair.count/Math.max(1,skinny.reduce((a,b)=>a+b,0))};
}

// One side of a face is much like the other, so a wide difference between them is the lamp's: most of it is taken out. A
// mark or a mole is far smaller than what is compared here and stays.
function even(light,skinny,n) {
  const a=new Float32Array(4*n*n);
  for(let i=0;i<n*n;i++) if(skinny[i]) {for(let c=0;c<3;c++) a[4*i+c]=light[4*i+c];a[4*i+3]=1;}
  const soft=blur(a,n,4,Math.max(1,Math.round(n/14)),3);
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const i=4*(y*n+x),j=4*(y*n+n-1-x);if(!(soft[i+3]>.02 && soft[j+3]>.02)) continue;
    for(let c=0;c<3;c++) light[i+c]*=Math.max(.6,Math.min(1.7,((soft[j+c]/soft[j+3]+6)/(soft[i+c]/soft[i+3]+6))**.4));
  }
}
// Hair casts a shadow on the skin beside it. The low tones there are raised towards those of the middle of the face, the
// more the closer the hair is.
function lift(light,near,skinny,uvs,n) {
  const at=i=>4*(Math.round(uvs[i][1]*n-.5)*n+Math.round(uvs[i][0]*n-.5)), lum=o=>.3*light[o]+.59*light[o+1]+.11*light[o+2];
  const plain=[4,5,195,50,280,101,330,36,266,205,425,117,346].map(at).sort((a,b)=>lum(a)-lum(b)), mid=plain.slice(4,-2);
  const want=[0,1,2].map(c=>mid.reduce((s,o)=>s+light[o+c],0)/mid.length), bright=.3*want[0]+.59*want[1]+.11*want[2];
  const reach=blur(near,n,1,Math.max(1,Math.round(n/14)),3);let most=0;for(const v of reach) most=Math.max(most,v);
  for(let i=0;i<n*n;i++) {
    const w=.85*step(.02,.35,reach[i]/(most||1));if(!w) continue;
    const l=lum(4*i), up=Math.max(1,Math.min(1.7,bright/(l+1)));
    for(let c=0;c<3;c++) {
      // Shadow is a little bluer than light: part of the way the colour is brought back too.
      const same=light[4*i+c]*up, own=want[c];
      light[4*i+c]+=w*((up>1 ? .65*same+.35*own : light[4*i+c])-light[4*i+c]);
    }
  }
}
// The low tones of the finished skin, carried on smoothly to where hair hid it.
function onwards(values,seen,off,size,small) {
  const a=new Float32Array(4*small*small), k=size/small;
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const i=y*size+x,j=(y/k|0)*small+(x/k|0);if(!seen[i] || off[j]>.4) continue;
    for(let c=0;c<3;c++) a[4*j+c]+=values[4*i+c];a[4*j+3]++;
  }
  const soft=blur(a,small,4,Math.max(1,Math.round(small/64)),2);
  for(let i=0;i<soft.length;i+=4) {const w=soft[i+3], on=w>.2*k*k && off[i>>2]<.4;for(let c=0;c<3;c++) soft[i+c]=on ? soft[i+c]/w : 0;soft[i+3]=on ? 1 : 0;}
  flow(soft,small);
  return soft;
}
// Skin under hair: the light of its place with the grain of plain skin elsewhere on the face, repeated by mirroring.
// `beside`: how near the hair is. There light that fell between two strands is brought down to the skin round it.
function patch(values,seen,light,off,beside,uvs,sample,size) {
  const T=Math.max(4,Math.round(size/11)), rows=[151,50,280,205,425,101,330,117,346].map(r=>{
    const x0=Math.round(uvs[r][0]*size-T/2),y0=Math.round(uvs[r][1]*size-T/2), tile=new Float32Array(3*T*T);
    let wild=0;
    for(let y=0;y<T;y++) for(let x=0;x<T;x++) {
      const a=x0+x,b=y0+y,i=b*size+a;
      if(a<3||b<3||a>=size-3||b>=size-3||!seen[i]||sample(off,1,0,a,b)>.02) {wild+=9;continue;}
      for(let c=0;c<3;c++) {
        let soft=0;for(let v=-3;v<=3;v+=1) for(let u=-3;u<=3;u+=1) soft+=values[4*(i+v*size+u)+c];
        const d=values[4*i+c]/(soft/49+1)-1;tile[3*(y*T+x)+c]=Math.max(-.12,Math.min(.12,d));wild+=Math.abs(d);
      }
    }
    return {wild,tile};
  });
  const {tile}=rows.reduce((a,b)=>a.wild<b.wild ? a : b), fold=v=>{const m=v%(2*T);return m<T ? m : 2*T-1-m;};
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const i=y*size+x, o=sample(off,1,0,x,y), ring=step(0,.04,sample(beside,1,0,x,y));
    if(ring) for(let c=0;c<3;c++) values[4*i+c]-=ring*Math.max(0,values[4*i+c]-1.03*sample(light,4,c,x,y));
    if(!o) continue;
    const g=3*(fold(y)*T+fold(x)), own=seen[i] ? o : 1;
    for(let c=0;c<3;c++) values[4*i+c]+=own*(sample(light,4,c,x,y)*(1+tile[g+c])-values[4*i+c]);
    if(own>.5) seen[i]=0;
  }
}
/** Goes on smoothly from the known texels of a small map (4 numbers each, the last one above 0 where known). */
function flow(a,n) {
  const known=Uint8Array.from({length:n*n},(_,i)=>a[4*i+3]>0 ? 1 : 0);
  fill(a,n);
  for(const r of [n>>4,n>>5,n>>5,n>>6,n>>6,2,2,1,1]) {
    const soft=blur(a,n,4,Math.max(1,r),1);
    for(let i=0;i<known.length;i++) if(!known[i]) for(let c=0;c<3;c++) a[4*i+c]=soft[4*i+c];
  }
}

export async function encodeTexture({pixels,size,width=size,height=size}) {
  const canvas=document.createElement("canvas");
  canvas.width=width;canvas.height=height;
  try {
    const ctx=canvas.getContext("2d"), image=ctx.createImageData(width,height);
    image.data.set(pixels);
    ctx.putImageData(image,0,0);
    const jpg=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.95));
    if (!jpg || jpg.type!=="image/jpeg") throw Error("未能导出 JPEG 贴图。");
    return new Uint8Array(await jpg.arrayBuffer());
  } finally {canvas.width=0;canvas.height=0;}
}
