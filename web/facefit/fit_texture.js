import { dot, normals, project } from "./fit_geometry.js";

// Use a bounded subset of the fitting views for texture. The UI retains
// compressed blobs; one decoded view at a time bounds mobile memory.
function sources(cams) {
  const targets = [[0,0],[-34,0],[34,0],[-66,0],[66,0],[0,-18],[0,18],[-42,-16],[42,-16],[-42,20],[42,20]];
  return [...new Set(targets.map(([y,p])=>{
    const score = c=>Math.hypot(y-c.angle,p-c.pitch)+18*c.error;
    return cams.reduce((a,b)=>score(a)<score(b)?a:b);
  }))];
}

async function decode(frame) {
  const image=await createImageBitmap(frame.blob);
  const canvas=document.createElement("canvas");
  try {
    if (image.width !== frame.width || image.height !== frame.height) throw Error("照片与取景信息不一致，请重新拍摄。");
    const s=Math.min(1,1920/Math.max(frame.width,frame.height));
    canvas.width=Math.round(image.width*s); canvas.height=Math.round(image.height*s);
    const g=canvas.getContext("2d",{willReadFrequently:true});
    g.drawImage(image,0,0,canvas.width,canvas.height);
    return g.getImageData(0,0,canvas.width,canvas.height);
  } finally {
    image.close(); canvas.width=0; canvas.height=0;
  }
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
    const [x,y]=cam.xy[i];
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

function contribute(img,cam,mesh,N,uv,values,size,primary) {
  const {pv,depths}=projectCage(cam,mesh,N,primary);
  const {data,width,height}=img;
  for (const [i,j,k] of mesh.triangles) {
    const a=pv[i],b=pv[j],c=pv[k];
    // A front-facing triangle in image space (positive y down) has negative area.
    if ((b.u-a.u)*(c.v-a.v)-(c.u-a.u)*(b.v-a.v)>=0 || a.weight+b.weight+c.weight<.012) continue;
    raster(size,uv[i],uv[j],uv[k],(idx,u,v,w)=>{
      const weight=u*a.weight+v*b.weight+w*c.weight;
      if (weight<.004) return;
      const x=width*(u*a.u+v*b.u+w*c.u)-.5;
      const y=height*(u*a.v+v*b.v+w*c.v)-.5;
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

export async function bake(mesh,size,onProgress) {
  const views=sources(mesh.cams), N=normals(mesh.positions,mesh.triangles);
  const uv=mesh.uvs.map(([u,v])=>[u*size-.5,v*size-.5]);
  const values=new Float32Array(4*size*size);
  for (let n=0;n<views.length;n++) {
    onProgress("正在融合可见纹理 · "+(n+1)+" / "+views.length);
    const img=await decode(views[n].frame);
    contribute(img,views[n],mesh,N,uv,values,size,n===0);
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  const seen=new Uint8Array(size*size);
  for(let i=0;i<values.length;i+=4) if (values[i+3]>.004) {
    seen[i>>2]=1;
    for(let k=0;k<3;k++) values[i+k]/=values[i+3];
  }
  if (seen.reduce((a,b)=>a+b,0)<.3*size*size) throw Error("可见纹理不足，请补拍正面和左右斜面。");
  fill(values,size);
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  try {
    const ctx=canvas.getContext("2d");
    const pixels=ctx.createImageData(size,size);
    for(let i=0;i<values.length;i+=4) {
      for(let k=0;k<3;k++) pixels.data[i+k]=values[i+k];
      pixels.data[i+3]=255;
    }
    ctx.putImageData(pixels,0,0);
    const jpg=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.95));
    if (!jpg || jpg.type!=="image/jpeg") throw Error("未能导出 JPEG 贴图。");
    return {image:new Uint8Array(await jpg.arrayBuffer()),size,seen,textureViews:views.length};
  } finally {canvas.width=0;canvas.height=0;}
}
