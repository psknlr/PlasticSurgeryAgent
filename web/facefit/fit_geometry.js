// Uncalibrated visual fit. The prior, camera translation and smoothness all use
// the canonical mesh's internal coordinate system, never patient dimensions.
export const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const unit = (v) => {
  const n = Math.hypot(...v);
  if (!(n > 1e-10)) throw Error("未能稳定定位面部，请检查侧面照和面部遮挡。");
  return v.map(x => x/n);
};
function median(v) {
  if (!v.length) return Infinity;
  v.sort((a,b) => a-b);
  return .5*(v[(v.length-1)>>1]+v[v.length>>1]);
}
const faceNormal = (p, a,b,c) => cross(sub(p[b],p[a]),sub(p[c],p[a]));
export function normals(p, triangles) {
  const sum = p.map(() => [0,0,0]);
  for (const tri of triangles) {
    const n = faceNormal(p,...tri);
    for (const i of tri) for (let k=0; k<3; k++) sum[i][k] += n[k];
  }
  return sum.map(unit);
}

// Small damped normal equations, used by both pose (6 unknowns) and shape (3).
function equations(n, lambda) {
  return Array.from({length:n}, (_,i) => {
    const row = new Float64Array(n+1);
    row[i] = lambda;
    return row;
  });
}
function accumulate(A, row, residual, weight) {
  const n = row.length;
  for (let i=0; i<n; i++) {
    const s = row[i]*weight;
    for (let j=0; j<n; j++) A[i][j] += s*row[j];
    A[i][n] += s*residual;
  }
}
function solve(A) {
  const n = A.length;
  for (let k=0; k<n; k++) {
    const div = A[k][k];
    for (let j=k; j<=n; j++) A[k][j] /= div;
    for (let i=0; i<n; i++) if (k!==i) {
      const d = A[i][k];
      for (let j=k; j<=n; j++) A[i][j] -= A[k][j]*d;
    }
  }
  return A.map(row => row[n]);
}

function camera(frame, vertices) {
  const {yaw,pitch,width:w,height:h,landmarks} = frame;
  if (![yaw,pitch,w,h].every(Number.isFinite) || w < 1 || h < 1 || w > 8192 || h > 8192 ||
      Math.abs(yaw)>93 || Math.abs(pitch)>50 || !landmarks || landmarks.length < vertices.length)
    throw Error("有照片缺少完整的角度或人脸信息，请重新拍摄。");
  const a = yaw*Math.PI/180, e = pitch*Math.PI/180;
  const view = [Math.sin(a)*Math.cos(e), Math.sin(e), Math.cos(a)*Math.cos(e)];
  const right = [Math.cos(a),0,-Math.sin(a)], up = cross(view,right);
  const f = 1.25*Math.max(w,h);
  const xy = vertices.map((v,i) => {
    const pt = landmarks[i];
    if (![pt?.x,pt?.y].every(x => Number.isFinite(x) && x>=-0.3 && x<=1.3))
      throw Error("人脸关键点超出画面，请检查取景。");
    return [(pt.x-0.5)*w/f, (0.5-pt.y)*h/f];
  });
  const span = (v) => Math.max(...v)-Math.min(...v);
  const scale = span(xy.map(p=>p[1]));
  if (scale*f < .13*Math.min(w,h)) throw Error("面部过小，请靠近后重拍。");
  const d = span(vertices.map(p=>dot(up,p))) / scale + 4;
  const offset = (row,k) => median(vertices.map((p,i)=>(d-dot(view,p))*xy[i][k]-dot(row,p)));
  return {frame,xy,f,right,up,view,d,tx:offset(right,0),ty:offset(up,1)};
}

export function project(cam,p) {
  const depth = cam.d-dot(cam.view,p);
  return [(dot(cam.right,p)+cam.tx)/depth,(dot(cam.up,p)+cam.ty)/depth,depth];
}
const residual = (cam,p,i) => {
  const [x,y,d] = project(cam,p);
  return d*Math.hypot(cam.xy[i][0]-x,cam.xy[i][1]-y);
};

// Gauss-Newton in the tangent space of the current camera. Reorthogonalise
// the axes every iteration. The regressed landmark Z is never used as depth.
function optimise(cam, vertices, N, anchors, steps) {
  for (let pass=0; pass<steps; pass++) {
    const A = equations(6,.002);
    for (let i=0; i<vertices.length; i++) {
      const front = dot(N[i],cam.view);
      if (front < .04) continue;
      const p=vertices[i], [u,v,depth]=project(cam,p), z=cam.d-depth;
      const ex=(cam.xy[i][0]-u)*depth, ey=(cam.xy[i][1]-v)*depth;
      const x=dot(cam.right,p), y=dot(cam.up,p);
      const w=(anchors.has(i) ? 4 : 1)*Math.sqrt(front)/(1+(ex*ex+ey*ey)/.32);
      accumulate(A,[u*y,z-u*x,-y,1,0,-u],ex,w);
      accumulate(A,[-z+v*y,-v*x,x,0,1,-v],ey,w);
    }
    const [x,y,z,dx,dy,dd] = solve(A);
    const t=Math.min(1,.13/(Math.hypot(x,y,z)+1e-9),.2*cam.d/(Math.abs(dd)+1e-9));
    const {right,up,view}=cam;
    cam.right=unit(right.map((r,i)=>r+t*(y*view[i]-z*up[i])));
    cam.view=unit(cross(cam.right,up.map((r,i)=>r+t*(z*right[i]-x*view[i]))));
    cam.up=cross(cam.view,cam.right);
    cam.tx+=t*dx; cam.ty+=t*dy; cam.d+=t*dd;
    if (!(cam.d>12 && cam.d<400)) throw Error("无法估计相机位置，请保持镜头和焦距不变。");
  }
  const vis = vertices.flatMap((p,i)=>dot(N[i],cam.view)>.3 ? [residual(cam,p,i)] : []);
  cam.error=median(vis);
  const centre = cam.view.map((x,i)=>cam.d*x-cam.tx*cam.right[i]-cam.ty*cam.up[i]);
  cam.angle=Math.atan2(centre[0],centre[2])*180/Math.PI;
  cam.pitch=Math.atan2(centre[1],Math.hypot(centre[0],centre[2]))*180/Math.PI;
}

const usable=x=>x.error < .7 && Math.abs(x.angle)<96 && Math.abs(x.pitch)<52;
function distributed(views) {
  const selected=[];
  for (const v of views.filter(usable)
    .sort((a,b)=>a.error-b.error)) {
    if (!selected.some(a=>Math.hypot(a.angle-v.angle,a.pitch-v.pitch)<4)) selected.push(v);
  }
  if (!selected.some(v=>Math.abs(v.angle)<=16) || !selected.some(v=>v.angle>=15) ||
      !selected.some(v=>v.angle<=-15) || selected.length<3) {
    throw Error("有效视角不足。请补拍正面及左右各一张约 35° 的斜面照。");
  }
  return selected;
}

// Resolve each displacement against its individual camera rays, a zero prior
// and neighbouring displacements. Hidden or badly registered observations
// should not force the surface towards an invisible far-side cheek.
function displace(base, vertices, N, neighbours, cams) {
  const pass=vertices.map((p,i)=>{
    const A=equations(3,.06), scale=6/cams.length;
    for (const cam of cams) {
      const cos=dot(N[i],cam.view);
      if (cos<.12) continue;
      const w=scale*Math.min(1,(cos-.12)/.55)/(1+(residual(cam,p,i)/.5)**2);
      const [u,v]=cam.xy[i];
      const x=cam.right.map((s,j)=>s+u*cam.view[j]);
      const y=cam.up.map((s,j)=>s+v*cam.view[j]);
      accumulate(A,x,u*cam.d-cam.tx-dot(x,base[i]),w);
      accumulate(A,y,v*cam.d-cam.ty-dot(y,base[i]),w);
    }
    return A;
  });
  let delta=vertices.map((p,i)=>sub(p,base[i]));
  for (let step=0; step<10; step++) {
    delta=delta.map((d,i)=>{
      const A = pass[i].map(row=>row.slice());
      for (let k=0;k<3;k++) {
        const weight=2.5;
        A[k][k]+=weight;
        for (const j of neighbours[i]) A[k][3]+=weight*delta[j][k]/neighbours[i].size;
      }
      const result=solve(A);
      const t=Math.min(1,1.7/(Math.hypot(...result)+1e-9));
      return result.map(x=>x*t);
    });
  }
  return delta;
}

// Preserve local orientation of the control cage; a failed update is damped
// locally. This is not a test for global self-intersection or clinical validity.
export function regularise(base, triangles, delta) {
  const p=base.map((v,i)=>v.map((x,k)=>x+delta[i][k]));
  for (let iter=0; iter<20; iter++) {
    const bad=new Set();
    for (const tri of triangles) {
      const a=faceNormal(base,...tri), b=faceNormal(p,...tri);
      if (dot(a,b)<.18*dot(a,a)) for(const i of tri) bad.add(i);
    }
    if (!bad.size) return p;
    for (const i of bad) p[i]=base[i].map((x,k)=>x+(p[i][k]-x)*.75);
  }
  throw Error("照片中的面部形状差异过大。请保持表情和相机焦距不变。");
}

// Camera-conditioned shape prior. Estimate bounded PCA coefficients from
// visible rays, then retain non-parametric residuals around that population fit.
// The extra canonical mode lets the optimizer ignore a biased population mean.
function populationFit(base,p,cams,N,m) {
  const offset=base.flat().map((x,i)=>m.mean[i]-x);
  const modes=[offset,...m.basis];
  for (const {id,gain} of m.controls) modes.push(m.directions[id].map(x=>x*gain*.55));
  const A=equations(modes.length,.38);
  for (let i=0;i<p.length;i++) for(const c of cams){
    const cos=dot(N[i],c.view);
    if(cos<.15) continue;
    const w=(3/cams.length)*Math.min(1,(cos-.15)/.5)/(1+(residual(c,p[i],i)/.35)**2);
    const [u,v]=c.xy[i];
    for(const [axis,s,t] of [[c.right,u,c.tx],[c.up,v,c.ty]]) {
      const d=axis.map((x,k)=>x+s*c.view[k]);
      const row=modes.map(a=>a[3*i]*d[0]+a[3*i+1]*d[1]+a[3*i+2]*d[2]);
      accumulate(A,row,s*c.d-t-dot(base[i],d),w);
    }
  }
  const beta=solve(A).map((x,i)=>i===0?Math.min(1,Math.max(0,x)):Math.min(2,Math.max(-2,x)));
  const delta=base.map((_,i)=>[0,1,2].map(k=>modes.reduce((s,v,j)=>s+beta[j]*v[3*i+k],0)));
  return delta.map(d=>d.map(x=>x*Math.min(1,1.2/(Math.hypot(...d)+1e-9))));
}

export function fitViews(model,frames,prior=null) {
  const {positions:base,triangles}=model;
  const anchors=new Set(model.procrustes_landmarks.map(p=>p[0]));
  const neighbours=base.map(()=>new Set());
  for(const tri of triangles) for(const i of tri) for(const j of tri) if (i!==j) neighbours[i].add(j);
  let p=base, cams=frames.filter(x=>x.role==="capture").map(x=>camera(x,base));
  const everyone=cams;
  if (cams.length < 3) throw Error("至少需要三张拟合照片，另拍的核验照不会用于建模。");
  for (let round=0;round<5;round++) {
    const N=normals(p,triangles);
    for (const c of cams) optimise(c,p,N,anchors,round?3:8);
    cams=distributed(cams);
    if (round<4) {
      let reference=base;
      if(prior){
        const learned=populationFit(base,p,cams,N,prior);
        reference=base.map((v,i)=>v.map((x,k)=>x+.8*learned[i][k]));
      }
      const step=displace(reference,p,N,neighbours,cams);
      const total=step.map((v,i)=>{
        const d=v.map((x,k)=>x+reference[i][k]-base[i][k]);
        const t=Math.min(1,1.7/(Math.hypot(...d)+1e-9));
        return d.map(x=>x*t);
      });
      p=regularise(base,triangles,prior?total:step);
    }
  }
  // The landmarks' shape came from views at least 4 degrees apart, so that a head held still does not count for more
  // than a head seen once. The views between them are placed on that shape, for the matching of the skin that follows.
  const kept=new Set(cams), last=normals(p,triangles);
  for (const c of everyone) if (!kept.has(c)) {
    try {optimise(c,p,last,anchors,8);} catch {continue;}
    if (usable(c)) cams.push(c);
  }
  // In-sample residual on the cage in original image pixels, not an accuracy
  // estimate for the dense, smoothed geometry or any held-out cameras.
  const N=normals(p,triangles);
  const errors=[];
  for (const c of cams) for (let i=0;i<p.length;i++) {
    if (dot(N[i],c.view)<=.3) continue;
    const [u,v]=project(c,p[i]);
    errors.push(c.f*Math.hypot(u-c.xy[i][0],v-c.xy[i][1]));
  }
  const medianReprojectionPx=median(errors);
  return {positions:p,triangles,uvs:model.uvs,cams,medianReprojectionPx};
}

// Loop subdivision draws its surface inside the convex parts of its control cage: about 1.4 mm at the nasal
// tip of the canonical face. The fitted points estimate the surface itself, so move the control points until
// the surface's limit position for each one is the fitted point (progressive interpolation). A few rounds
// recover the broad shape; the finest ripples, where landmark noise lives, converge last and are left behind.
export function interpolating(mesh, rounds=3) {
  const {positions:target,triangles}=mesh, n=target.length;
  const count=new Map(), ring=target.map(()=>new Set()), rim=target.map(()=>[]);
  for (const tri of triangles) for (let k=0;k<3;k++) {
    const a=tri[k], b=tri[(k+1)%3], key=Math.min(a,b)*n+Math.max(a,b);
    count.set(key,(count.get(key)||0)+1);
    ring[a].add(b); ring[b].add(a);
  }
  for (const [key,faces] of count) if (faces===1) {
    const a=Math.floor(key/n), b=key%n;
    rim[a].push(b); rim[b].push(a);
  }
  // The limit position is the point plus a weighted pull towards its ring (rim neighbours on the boundary).
  const pull=target.map((_,i)=>{
    const ns=rim[i].length ? rim[i] : [...ring[i]], m=ns.length;
    const beta=(.625-(.375+.25*Math.cos(2*Math.PI/m))**2)/m;
    return {ns,w:rim[i].length ? 1/6 : 1/(m+3/(8*beta))};
  });
  let control=target;
  for (let round=0;round<rounds;round++) {
    control=control.map((c,i)=>c.map((x,k)=>{
      const {ns,w}=pull[i];
      return x+target[i][k]-(x+w*ns.reduce((s,j)=>s+control[j][k]-x,0));
    }));
  }
  return {...mesh,positions:control};
}

// Loop subdivision of the control cage, linear UV interpolation. Original
// landmark indices remain at the beginning of each resolution.
export function subdivide(mesh) {
  const {positions:p,triangles:faces,uvs}=mesh;
  const vertices=p.map(()=>new Set()), bounds=p.map(()=>[]);
  const edges=new Map(), triangles=[], tex=uvs.slice();
  function mid(a,b,c) {
    const key=Math.min(a,b)*p.length+Math.max(a,b);
    if (edges.has(key)) {
      const e=edges.get(key); e.d=c; return e.id;
    }
    vertices[a].add(b); vertices[b].add(a);
    const id=tex.length;
    tex.push(uvs[a].map((v,k)=>(v+uvs[b][k])/2));
    edges.set(key,{a,b,c,id});
    return id;
  }
  for(const [a,b,c] of faces) {
    const x=mid(a,b,c), y=mid(b,c,a), z=mid(c,a,b);
    triangles.push([a,x,z],[b,y,x],[c,z,y],[x,y,z]);
  }
  const pos=p.slice();
  for (const {a,b,c,d,id} of edges.values()) {
    if(d===undefined) {bounds[a].push(b);bounds[b].push(a);}
    pos[id]=p[a].map((v,k)=>d===undefined ? .5*(v+p[b][k]) :
      .375*(v+p[b][k])+.125*(p[c][k]+p[d][k]));
  }
  for(let i=0;i<p.length;i++) {
    const ns=bounds[i].length ? bounds[i] : [...vertices[i]];
    const n=ns.length;
    const beta=bounds[i].length ? .125 : (.625-(.375+.25*Math.cos(2*Math.PI/n))**2)/n;
    pos[i]=p[i].map((v,k)=>v+beta*ns.reduce((s,j)=>s+p[j][k]-v,0));
  }
  return {positions:pos,triangles,uvs:tex};
}

// The reference fit is mandatory. Do not make a failed acquisition acceptable
// through the learned population model, or let it discard difficult views.
export function fitWithPrior(model,frames,prior) {
  const original=fitViews(model,frames);
  if(prior) {
    try {
      const fit=fitViews(model,frames,prior);
      const same=fit.cams.length===original.cams.length &&
        original.cams.every(a=>fit.cams.some(b=>b.frame===a.frame));
      if (same && Number.isFinite(fit.medianReprojectionPx) &&
          fit.medianReprojectionPx<=original.medianReprojectionPx+1e-7) {
        return {...fit,usedPrior:true,baselinePx:original.medianReprojectionPx};
      }
    } catch { /* Fail back to an independently valid reference fit. */ }
  }
  return {...original,usedPrior:false,baselinePx:original.medianReprojectionPx};
}
