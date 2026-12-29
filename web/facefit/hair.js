// Hair from the same views as the face. Hair has no surface to match: strands shine differently from every side. What a
// turning head does show, from dozens of directions, is where its hair ends against the background and against the
// skin. The volume that agrees with all those outlines is kept, its skin and air are taken off, and what is left is
// painted from the views. Runs on typed arrays, on the device.
//
// Units and cameras are the fitted face's (photometric.js): about a centimetre, x to the subject's left, y up, z out.
// `seen` on a vertex says a view saw it; the rest, usually the back of the head, closes the shape and is a guess.
const CELL=.4, LOW=[-17,-22,-23], HIGH=[17,23,13];
const SKULL={centre:[0,2.9,-4.1],radius:[7.6,9.3,9.5]};
const THIN=.35;                                       // hair closer to the scalp than this, cm, is not worth a surface

/** The part of a picture that holds a head and its hair, from the face's landmarks: a window and its scale. */
export function headWindow(landmarks,width,height,tall=420) {
  let l=1,t=1,r=0,b=0;
  for(let i=0;i<468;i++) {
    const {x,y}=landmarks[i];
    if(x<l) l=x; if(x>r) r=x; if(y<t) t=y; if(y>b) b=y;
  }
  const s=(b-t)*height, cx=(l+r)/2*width;
  const x0=Math.max(0,Math.floor(cx-1.45*s)),x1=Math.min(width,Math.ceil(cx+1.45*s));
  const y0=Math.max(0,Math.floor(t*height-.8*s)),y1=Math.min(height,Math.ceil(b*height+.75*s));
  if(!(x1-x0>=64 && y1-y0>=64)) return null;
  return {x0,y0,x1,y1,scale:Math.min(1,tall/(y1-y0))};
}

/** About `most` of the views, spread evenly over the directions they were taken from. */
export function spread(views,most=32) {
  if(views.length<=most) return [...views];
  const gap=(a,b)=>Math.hypot(a.yaw-b.yaw,a.pitch-b.pitch);
  const out=[views.reduce((a,b)=>Math.abs(a.yaw)+Math.abs(a.pitch)<Math.abs(b.yaw)+Math.abs(b.pitch)?a:b)];
  const near=views.map(v=>gap(v,out[0]));
  while(out.length<most) {
    let k=0;
    for(let i=1;i<views.length;i++) if(near[i]>near[k]) k=i;
    out.push(views[k]);
    for(let i=0;i<views.length;i++) near[i]=Math.min(near[i],gap(views[i],views[k]));
  }
  return out;
}

// A camera as twelve numbers: pixels of the head window from a point.
function lens({cam:{f,right,up,view,tx,ty,d,frame},picture:{x0,y0,scale}}) {
  const g=f*scale;
  return {right,up,view,tx,ty,d,g,cx:(frame.width/2-x0)*scale-.5,cy:(frame.height/2-y0)*scale-.5};
}
const place=(c,x,y,z,out)=>{
  const depth=c.d-c.view[0]*x-c.view[1]*y-c.view[2]*z;
  out[0]=c.cx+c.g*(c.right[0]*x+c.right[1]*y+c.right[2]*z+c.tx)/depth;
  out[1]=c.cy-c.g*(c.up[0]*x+c.up[1]*y+c.up[2]*z+c.ty)/depth;
  out[2]=depth;
};

// The nearest depth of a mesh on a grid `cell` picture pixels wide.
function depthMap(c,p,triangles,width,height,cell) {
  const w=Math.ceil(width/cell),h=Math.ceil(height/cell),n=p.length/3, out=new Float32Array(w*h).fill(Infinity), at=[0,0,0];
  const xs=new Float32Array(n),ys=new Float32Array(n),ds=new Float32Array(n);
  for(let i=0;i<n;i++) {place(c,p[3*i],p[3*i+1],p[3*i+2],at);xs[i]=at[0]/cell;ys[i]=at[1]/cell;ds[i]=at[2];}
  for(let q=0;q<triangles.length;q+=3) {
    const i=triangles[q],j=triangles[q+1],k=triangles[q+2];
    const ax=xs[i],ay=ys[i],ux=xs[j]-ax,uy=ys[j]-ay,vx=xs[k]-ax,vy=ys[k]-ay,det=ux*vy-vx*uy;
    if(Math.abs(det)<1e-9) continue;
    const x0=Math.max(0,Math.ceil(Math.min(ax,xs[j],xs[k]))),x1=Math.min(w-1,Math.floor(Math.max(ax,xs[j],xs[k])));
    const y0=Math.max(0,Math.ceil(Math.min(ay,ys[j],ys[k]))),y1=Math.min(h-1,Math.floor(Math.max(ay,ys[j],ys[k])));
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
      const u=((x-ax)*vy-(y-ay)*vx)/det,v=((y-ay)*ux-(x-ax)*uy)/det;
      if(u<-1e-6||v<-1e-6||u+v>1+1e-6) continue;
      const d=ds[i]+u*(ds[j]-ds[i])+v*(ds[k]-ds[i]);
      if(d<out[y*w+x]) out[y*w+x]=d;
    }
  }
  return {data:out,w,h,cell};
}
const depthAt=({data,w,h,cell},x,y)=>{
  const i=Math.round(x/cell),j=Math.round(y/cell);
  return i<0||j<0||i>=w||j>=h ? Infinity : data[j*w+i];
};

// The head under the hair: the fitted face, and behind it an egg and a neck that no picture measured.
function body(face) {
  const p=Array.from(face.positions), t=Array.from(face.triangles);
  const add=(rows,cols,at)=>{
    const o=p.length/3;
    for(let r=0;r<=rows;r++) for(let c=0;c<cols;c++) p.push(...at(r/rows,2*Math.PI*c/cols));
    for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
      const a=o+r*cols+c,b=o+r*cols+(c+1)%cols;t.push(a,b,a+cols,b,b+cols,a+cols);
    }
  };
  const {centre:[x,y,z],radius:[a,b,c]}=SKULL;
  add(14,24,(v,u)=>[x+a*Math.sin(Math.PI*v)*Math.cos(u),y+b*Math.cos(Math.PI*v),z+c*Math.sin(Math.PI*v)*Math.sin(u)]);
  add(4,16,(v,u)=>[5.1*Math.cos(u),-4-19*v,-4.6-1.5*v+5.1*Math.sin(u)]);
  return {p:Float32Array.from(p),t:Uint32Array.from(t)};
}
const insideSkull=(x,y,z,grow=0)=>{
  const {centre:c,radius:r}=SKULL;
  return ((x-c[0])/(r[0]+grow))**2+((y-c[1])/(r[1]+grow))**2+((z-c[2])/(r[2]+grow))**2<1;
};

// How much every cell of space agrees with the outlines: 1 hair or what hair hides, 0 air or skin.
function carve(views,face,thick) {
  const n=LOW.map((l,k)=>Math.round((HIGH[k]-l)/CELL)+1), [nx,ny,nz]=n, field=new Float32Array(nx*ny*nz);
  const under=body(face), lenses=views.map(lens);
  const block=views.map((v,k)=>depthMap(lenses[k],under.p,under.t,v.picture.width,v.picture.height,3));
  const open=views.length>=20?3:views.length>=8?2:1, at=[0,0,0], low=new Float32Array(3), {centre}=SKULL;
  let unsure=0;
  for(let k=0,i=0;k<nz;k++) for(let j=0;j<ny;j++) for(let h=0;h<nx;h++,i++) {
    const x=LOW[0]+h*CELL,y=LOW[1]+j*CELL,z=LOW[2]+k*CELL;
    const ox=x-centre[0],oy=y-centre[1],oz=z-centre[2],far=Math.hypot(ox,oy,oz)||1;
    low.fill(1);
    let count=0,bounded=0,hairy=0;
    for(let v=0;v<views.length;v++) {
      const c=lenses[v],{width,height}=views[v].picture,mask=views[v].mask;
      place(c,x,y,z,at);
      const u=at[0],w=at[1],iu=Math.floor(u),iw=Math.floor(w);
      if(!(iu>=1 && iw>=1 && iu<width-2 && iw<height-2)) continue;     // out of the picture: it says nothing
      const fx=u-iu,fy=w-iw,q=iw*width+iu;
      const m=((1-fy)*((1-fx)*mask[q]+fx*mask[q+1])+fy*((1-fx)*mask[q+width]+fx*mask[q+width+1]))/255;
      if(m<.5 && at[2]>depthAt(block[v],u,w)-.15) continue;             // behind skin: hidden
      count++;hairy+=m;
      if(Math.abs(c.view[0]*ox+c.view[1]*oy+c.view[2]*oz)<.55*far) bounded++;
      if(m<low[2]) {
        if(m<low[1]) {low[2]=low[1];if(m<low[0]) {low[1]=low[0];low[0]=m;} else low[1]=m;} else low[2]=m;
        if(low[open-1]<.02) break;
      }
    }
    let s=low[open-1];
    if(count<3) s=insideSkull(x,y,z) ? 1 : 0;
    else if(s>.02 && bounded<2 && !insideSkull(x,y,z,thick)) {s=0;unsure++;}
    field[i]=s;
  }
  return {field,n,unsure};
}

// Naive surface nets: one vertex in every cell the .5 level passes through, one quad across every edge it cuts.
export function surfaceNets(field,[nx,ny,nz],level=.5) {
  const id=new Int32Array(nx*ny*nz).fill(-1), p=[], t=[], step=[1,nx,nx*ny];
  const corner=[0,1,nx,nx+1,nx*ny,nx*ny+1,nx*ny+nx,nx*ny+nx+1];
  for(let k=0;k<nz-1;k++) for(let j=0;j<ny-1;j++) for(let i=0;i<nx-1;i++) {
    const o=k*nx*ny+j*nx+i;
    let sign=0;
    for(let c=0;c<8;c++) if(field[o+corner[c]]>level) sign|=1<<c;
    if(sign===0||sign===255) continue;
    let x=0,y=0,z=0,m=0;
    for(let a=0;a<8;a++) for(let b=0;b<3;b++) {
      const e=a^(1<<b);
      if(e<a || !((sign>>a^sign>>e)&1)) continue;
      const u=field[o+corner[a]],v=field[o+corner[e]],w=(level-u)/(v-u);
      x+=(a&1)+(b===0?w:0);y+=(a>>1&1)+(b===1?w:0);z+=(a>>2&1)+(b===2?w:0);m++;
    }
    id[o]=p.length/3;p.push(i+x/m,j+y/m,k+z/m);
  }
  for(let k=1;k<nz-1;k++) for(let j=1;j<ny-1;j++) for(let i=1;i<nx-1;i++) {
    const o=k*nx*ny+j*nx+i, here=field[o]>level;
    for(let b=0;b<3;b++) if(here!==field[o+step[b]]>level) {
      const u=step[(b+1)%3],v=step[(b+2)%3], a=id[o-u-v],c=id[o-v],d=id[o],e=id[o-u];
      here ? t.push(a,c,d,a,d,e) : t.push(a,d,c,a,e,d);
    }
  }
  return {p:Float32Array.from(p),t:Uint32Array.from(t)};
}

function rings(n,t) {
  const start=new Uint32Array(n+1);
  for(const i of t) start[i+1]+=2;
  for(let i=0;i<n;i++) start[i+1]+=start[i];
  const fill=start.slice(),index=new Uint32Array(2*t.length);
  for(let q=0;q<t.length;q+=3) for(let a=0;a<3;a++) {
    index[fill[t[q+a]]++]=t[q+(a+1)%3];index[fill[t[q+a]]++]=t[q+(a+2)%3];
  }
  return {start,index};
}
function smooth(p,{start,index},rounds) {               // Taubin: evens the grid's steps without shrinking
  const n=p.length/3;
  let q=p;
  for(let r=0;r<2*rounds;r++) {
    const s=r%2?-.53:.5,out=new Float32Array(3*n);
    for(let i=0;i<n;i++) for(let k=0;k<3;k++) {
      let m=0;
      for(let a=start[i];a<start[i+1];a++) m+=q[3*index[a]+k];
      const c=start[i+1]-start[i];
      out[3*i+k]=q[3*i+k]+(c?s*(m/c-q[3*i+k]):0);
    }
    q=out;
  }
  return q;
}
export function facing(p,t) {
  const n=new Float32Array(p.length);
  for(let q=0;q<t.length;q+=3) {
    const a=3*t[q],b=3*t[q+1],c=3*t[q+2];
    const ux=p[b]-p[a],uy=p[b+1]-p[a+1],uz=p[b+2]-p[a+2],vx=p[c]-p[a],vy=p[c+1]-p[a+1],vz=p[c+2]-p[a+2];
    const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
    for(const i of [a,b,c]) {n[i]+=x;n[i+1]+=y;n[i+2]+=z;}
  }
  for(let i=0;i<n.length;i+=3) {const s=Math.hypot(n[i],n[i+1],n[i+2])||1;n[i]/=s;n[i+1]/=s;n[i+2]/=s;}
  return n;
}
// Keep some triangles and only the vertices they use.
function pick(mesh,keep) {
  const n=mesh.p.length/3,to=new Int32Array(n).fill(-1),t=[],from=[];
  for(let q=0;q<mesh.t.length;q+=3) if(keep(mesh.t[q],mesh.t[q+1],mesh.t[q+2])) for(let a=0;a<3;a++) {
    const i=mesh.t[q+a];
    if(to[i]<0) {to[i]=from.length;from.push(i);}
    t.push(to[i]);
  }
  const p=new Float32Array(3*from.length);
  from.forEach((i,j)=>p.set(mesh.p.subarray(3*i,3*i+3),3*j));
  return {p,t:Uint32Array.from(t),from};
}
function largest(mesh) {
  const n=mesh.p.length/3,root=Int32Array.from({length:n},(_,i)=>i),find=i=>{while(root[i]!==i) i=root[i]=root[root[i]];return i;};
  for(let q=0;q<mesh.t.length;q+=3) for(let a=1;a<3;a++) {
    const x=find(mesh.t[q]),y=find(mesh.t[q+a]);if(x!==y) root[y]=x;
  }
  const size=new Uint32Array(n);
  for(let i=0;i<n;i++) size[find(i)]++;
  const most=size.reduce((a,b)=>Math.max(a,b),0);
  return pick(mesh,i=>size[find(i)]>=.12*most);
}

// Every triangle is painted from the one view that faces it best, so that strands stay strands. The views' pictures lie
// side by side in the atlas; beyond the hair each repeats its nearest hair, so that no background shows at an edge.
function paint(shell,views,lenses,cosines) {
  const few=spread(views.map((v,k)=>({k,yaw:v.yaw,pitch:v.pitch})),12).map(v=>v.k), {t,p,from}=shell, count=t.length/3;
  const cost=(k,q)=>1-(cosines[k][from[t[3*q]]]+cosines[k][from[t[3*q+1]]]+cosines[k][from[t[3*q+2]]])/3;
  const label=new Uint8Array(count), touching=Array.from({length:p.length/3},()=>[]);
  for(let q=0;q<count;q++) for(let a=0;a<3;a++) touching[t[3*q+a]].push(q);
  const data=few.map(k=>Float32Array.from({length:count},(_,q)=>cost(k,q)));
  for(let q=0;q<count;q++) for(let v=1;v<few.length;v++) if(data[v][q]<data[label[q]][q]) label[q]=v;
  // Neighbours prefer one view: fewer seams.
  const votes=new Float32Array(few.length);
  for(let r=0;r<12;r++) for(let q=0;q<count;q++) {
    votes.fill(0);let sum=0;
    for(let a=0;a<3;a++) for(const o of touching[t[3*q+a]]) {votes[label[o]]++;sum++;}
    let best=0,least=Infinity;
    for(let v=0;v<few.length;v++) {const c=data[v][q]-.9*votes[v]/sum;if(c<least) {least=c;best=v;}}
    label[q]=best;
  }
  const w=Math.max(...few.map(k=>views[k].picture.width)),h=Math.max(...few.map(k=>views[k].picture.height)),across=Math.min(4,few.length);
  const width=across*w,height=Math.ceil(few.length/across)*h,pixels=new Uint8ClampedArray(4*width*height).fill(255);
  few.forEach((k,v)=>{
    const {picture,mask}=views[k],tile=spill(picture,mask),x0=v%across*w,y0=Math.floor(v/across)*h;
    for(let y=0;y<picture.height;y++) pixels.set(tile.subarray(4*y*picture.width,4*(y+1)*picture.width),4*((y0+y)*width+x0));
  });
  const ids=new Map(),out=[],uvs=[],triangles=new Uint32Array(t.length),at=[0,0,0];
  for(let q=0;q<count;q++) for(let a=0;a<3;a++) {
    const i=t[3*q+a],v=label[q],key=i*16+v;
    let j=ids.get(key);
    if(j===undefined) {
      ids.set(key,j=out.length);out.push(i);
      const {width:tw,height:th}=views[few[v]].picture;
      place(lenses[few[v]],p[3*i],p[3*i+1],p[3*i+2],at);
      uvs.push((v%across*w+Math.min(tw-1.5,Math.max(1,at[0]))+.5)/width,(Math.floor(v/across)*h+Math.min(th-1.5,Math.max(1,at[1]))+.5)/height);
    }
    triangles[3*q+a]=j;
  }
  return {triangles,from:out,uvs:Float32Array.from(uvs),atlas:{pixels,width,height}};
}
function spill({data,width,height},mask) {
  const out=new Uint8ClampedArray(data), known=Uint8Array.from(mask,m=>m>150?1:0);
  let front=[];
  for(let i=0;i<known.length;i++) if(known[i]) front.push(i);
  while(front.length) {
    const next=[];
    for(const i of front) {
      const x=i%width;
      for(const j of [x?i-1:-1,x<width-1?i+1:-1,i-width,i+width]) if(j>=0 && j<known.length && !known[j]) {
        known[j]=1;out[4*j]=out[4*i];out[4*j+1]=out[4*i+1];out[4*j+2]=out[4*i+2];next.push(j);
      }
    }
    front=next;
  }
  return out;
}

/** Views: [{yaw, pitch, cam, picture:{data,width,height,x0,y0,scale}, mask}] with `cam` as fit_geometry.js describes it for the
 * final face, `mask` one byte of hair per picture pixel. face: {positions (flat), triangles (flat)}.
 * Resolves to {positions,normals,uvs,triangles,seen,atlas:{pixels,width,height},stats}, or null for a head with too
 * little hair to show. */
export function growHair(face,views) {
  const clock=()=>performance.now(), start=clock();
  const amount=views.reduce((s,{mask})=>s+mask.reduce((a,b)=>a+(b>127),0)/mask.length,0)/views.length;
  if(!(amount>.012)) return null;
  // How thick the hair is where outlines measure it decides how far it is let grow where nothing does.
  let thick=3, volume=carve(views,face,thick);
  const place3=i=>{const [nx,ny]=volume.n,x=i%nx,y=Math.floor(i/nx)%ny,z=Math.floor(i/nx/ny);return [LOW[0]+x*CELL,LOW[1]+y*CELL,LOW[2]+z*CELL];};
  let mesh=surfaceNets(volume.field,volume.n);
  for(let i=0;i<mesh.p.length;i++) mesh.p[i]=LOW[i%3]+mesh.p[i]*CELL;
  mesh=largest(mesh);
  mesh.p=smooth(mesh.p,rings(mesh.p.length/3,mesh.t),6);
  const carved=clock();
  const n=mesh.p.length/3, normal=facing(mesh.p,mesh.t), lenses=views.map(lens), at=[0,0,0];
  const best=new Int16Array(n).fill(-1), score=new Float32Array(n).fill(-9), hairy=new Float32Array(n), looks=new Float32Array(n);
  const cosines=views.map(()=>new Float32Array(n));
  views.forEach((v,k)=>{
    const c=lenses[k],{width,height}=v.picture,depth=depthMap(c,mesh.p,mesh.t,width,height,2);
    const eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    for(let i=0;i<n;i++) {
      const x=mesh.p[3*i],y=mesh.p[3*i+1],z=mesh.p[3*i+2];
      place(c,x,y,z,at);
      const iu=Math.round(at[0]),iw=Math.round(at[1]);
      if(iu<0||iw<0||iu>=width||iw>=height) {cosines[k][i]=-2;continue;}
      const ex=eye[0]-x,ey=eye[1]-y,ez=eye[2]-z;
      const cos=(ex*normal[3*i]+ey*normal[3*i+1]+ez*normal[3*i+2])/Math.hypot(ex,ey,ez);
      const visible=cos>.12 && at[2]<depthAt(depth,at[0],at[1])+.5;
      cosines[k][i]=visible ? cos : Math.min(cos,0)-1;
      if(visible) {looks[i]+=cos;hairy[i]+=cos*v.mask[iw*width+iu]/255;}
    }
  });
  const ring=rings(n,mesh.t);
  let hair=new Float32Array(n);
  for(let i=0;i<n;i++) hair[i]=looks[i]>.15 ? hairy[i]/looks[i] : -1;
  // Where no view looks, the hair goes on from what is next to it.
  for(let r=0;r<200;r++) {
    let left=0;const next=hair.slice();
    for(let i=0;i<n;i++) if(hair[i]<0) {
      let s=0,m=0;
      for(let a=ring.start[i];a<ring.start[i+1];a++) if(hair[ring.index[a]]>=0) {s+=hair[ring.index[a]];m++;}
      if(m) next[i]=s/m;else left++;
    }
    hair=next;if(!left) break;
  }
  const yes=i=>hair[i]>.5 && !insideSkull(mesh.p[3*i],mesh.p[3*i+1],mesh.p[3*i+2],THIN-.6);
  const shell=pick(mesh,(a,b,c)=>yes(a)+yes(b)+yes(c)>=2);
  if(shell.t.length<900) return null;
  const {triangles,from,uvs,atlas}=paint(shell,views,lenses,cosines);
  const flat=facing(shell.p,shell.t), m=from.length, positions=new Float32Array(3*m), normals=new Float32Array(3*m), seen=new Uint8Array(m);
  from.forEach((i,j)=>{
    for(let k=0;k<3;k++) {positions[3*j+k]=shell.p[3*i+k];normals[3*j+k]=flat[3*i+k];}
    seen[j]=looks[shell.from[i]]>.15 ? 1 : 0;
  });
  return {positions,normals,uvs,triangles,seen,atlas,
    stats:{views:views.length,seen:seen.reduce((a,b)=>a+b,0)/m,milliseconds:{carve:carved-start,total:clock()-start}}};
}
