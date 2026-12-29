import { dot, normals, project } from "./fit_geometry.js?v=sides1";

// Use a bounded subset of the fitting views for texture.
function sources(cams) {
  const targets = [[0,0],[-34,0],[34,0],[-66,0],[66,0],[0,-18],[0,18],[-42,-16],[42,-16],[-42,20],[42,20]];
  return [...new Set(targets.map(([y,p])=>{
    const score = c=>Math.hypot(y-c.angle,p-c.pitch)+18*c.error;
    return cams.reduce((a,b)=>score(a)<score(b)?a:b);
  }))];
}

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
function projectCage(cam,mesh,N,primary) {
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
    const stable=1/(1+(err/.65)**2);
    const feature=Math.abs(p[0])<5.4 && ((p[1]>1.15 && p[1]<4.1) || (Math.abs(p[0])<3.4 && p[1]<-3 && p[1]>-5.9));
    const weight=cos**4*stable*(primary ? (feature?25:3) : 1)/(1+10*cam.error**2);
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

function contribute(cam,mesh,N,uv,values,size,primary) {
  const {pv,depths}=projectCage(cam,mesh,N,primary);
  // The crop of the photograph around the face: its corner and its pixels per photograph pixel.
  const {data,width,height,x0,y0,scale}=cam.frame.crop, W=cam.frame.width*scale,H=cam.frame.height*scale;
  for (const [i,j,k] of mesh.triangles) {
    const a=pv[i],b=pv[j],c=pv[k];
    // A front-facing triangle in image space (positive y down) has negative area.
    if ((b.u-a.u)*(c.v-a.v)-(c.u-a.u)*(b.v-a.v)>=0 || a.weight+b.weight+c.weight<.012) continue;
    raster(size,uv[i],uv[j],uv[k],(idx,u,v,w)=>{
      const weight=u*a.weight+v*b.weight+w*c.weight;
      if (weight<.004) return;
      const x=W*(u*a.u+v*b.u+w*c.u)-x0*scale-.5;
      const y=H*(u*a.v+v*b.v+w*c.v)-y0*scale-.5;
      if (x<0 || y<0 || x>=width-1 || y>=height-1) return;
      const zx=Math.round(u*a.z[0]+v*b.z[0]+w*c.z[0]);
      const zy=Math.round(u*a.z[1]+v*b.z[1]+w*c.z[1]);
      if (zx<0 || zy<0 || zx>=Z || zy>=Z || u*a.d+v*b.d+w*c.d>depths[zy*Z+zx]+.25) return;
      const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy;
      const off=(iy*width+ix)*4,row=width*4;
      for (let k=0;k<3;k++) {
        const s=off+k;
        const color=(1-dy)*((1-dx)*data[s]+dx*data[s+4])+dy*((1-dx)*data[s+row]+dx*data[s+row+4]);
        values[4*idx+k]+=weight*color;
      }
      values[4*idx+3]+=weight;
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
    const j=4*((y>>1)*(n>>1)+(x>>1));
    for(let k=0;k<3;k++) values[i+k]=small[j+k];
  }
}

/** Blend the views' colours in texture space. Every camera's frame carries its face crop. Pure: no canvas. */
export function fuse(mesh,size,onProgress=()=>{}) {
  const views=sources(mesh.cams), N=normals(mesh.positions,mesh.triangles);
  const uv=mesh.uvs.map(([u,v])=>[u*size-.5,v*size-.5]);
  const values=new Float32Array(4*size*size);
  for (let n=0;n<views.length;n++) {
    onProgress("正在融合可见纹理 · "+(n+1)+" / "+views.length);
    contribute(views[n],mesh,N,uv,values,size,n===0);
  }
  const seen=new Uint8Array(size*size);
  let count=0;
  for(let i=0;i<values.length;i+=4) if (values[i+3]>.004) {
    seen[i>>2]=1;count++;
    for(let k=0;k<3;k++) values[i+k]/=values[i+3];
  }
  if (count<.3*size*size) throw Error("可见纹理不足，请补拍正面和左右斜面。");
  fill(values,size);
  const pixels=new Uint8ClampedArray(4*size*size);
  for(let i=0;i<values.length;i+=4) {
    for(let k=0;k<3;k++) pixels[i+k]=values[i+k];
    pixels[i+3]=255;
  }
  return {pixels,size,seen,textureViews:views.length};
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
