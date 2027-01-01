// Browser-local pose guidance. Angles are provisional estimates, never a calibration.
// Axes: +x subject's left, +y up, +z outward. A positive yaw means that the
// camera is on the subject's left (the viewer's right in a frontal photo).
const DEG = 180 / Math.PI;
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const minus = (a,b) => a.map((x,i) => x-b[i]);
const length = a => Math.hypot(...a);
const unit = a => a.map(x => x/(length(a) || 1));
const transpose = m => m[0].map((_,i) => m.map(row => row[i]));
const round = x => Math.round(x*100)/100;
const asset = name => new URL(name, import.meta.url).href;

// Tiny dense systems (4x4 affine initialisation, 6x6 pose updates) with partial pivoting.
function solve(m, rhs) {
  const a = m.map((row, i) => [...row, rhs[i]]);
  for (let i = 0; i < a.length; i++) {
    let best = i;
    for (let j = i+1; j < a.length; j++) if (Math.abs(a[j][i]) > Math.abs(a[best][i])) best = j;
    [a[best], a[i]] = [a[i], a[best]];
    const d = a[i][i];
    if (!Number.isFinite(d) || Math.abs(d) < 1e-10) return null;
    for (let k = i; k <= a.length; k++) a[i][k] /= d;
    for (let j = 0; j < a.length; j++) if (j !== i) {
      const s = a[j][i];
      for (let k = i; k <= a.length; k++) a[j][k] -= s * a[i][k];
    }
  }
  return a.map(row => row[a.length]);
}
function system(n) {
  const m = Array.from({length:n}, () => Array(n).fill(0)), b = Array(n).fill(0);
  return {
    m,b,
    add(row, target, weight) {
      for (let i = 0; i < n; i++) {
        const v = row[i]*weight;
        b[i] += v*target;
        for (let j = 0; j < n; j++) m[i][j] += v*row[j];
      }
    },
  };
}

export function prepareModel(canonical) {
  const xyz = canonical.positions;
  const ids = canonical.procrustes_landmarks.map(([id]) => id);
  if (xyz.length !== 468 || ids.length < 8) throw Error("无法载入面部定位模板。");
  const normal = xyz.map(() => [0,0,0]);
  for (const [a,b,c] of canonical.triangles) {
    const n = cross(minus(xyz[b],xyz[a]), minus(xyz[c],xyz[a]));
    for (const id of [a,b,c]) for (let j=0; j<3; j++) normal[id][j] += n[j];
  }
  // Matching canonical reflections preserves anatomical point identities after a detector retry.
  const lookup = new Map(xyz.map((p,i) => [p.join(),i]));
  const mirror = xyz.map(([x,y,z]) => lookup.get([-x,y,z].join()));
  if (mirror.some(i => i === undefined)) throw Error("无法核对模板左右方向。");
  mirror.push(473,476,475,474,477,468,471,470,469,472);
  return { xyz, ids, normals:normal.map(unit), mirror };
}
function startPose({xyz, ids}, uv, f) {
  const u = system(4), v = system(4);
  for (const i of ids) {
    const row = [...xyz[i],1];
    u.add(row,uv[i][0],1);
    v.add(row,uv[i][1],1);
  }
  const x = solve(u.m,u.b), y = solve(v.m,v.b);
  if (!x || !y) return null;
  const tx=x.pop(), ty=y.pop();
  const pxPerCm = (length(x) + length(y))/2;
  if (pxPerCm < 1 || length(cross(x,y)) < .08*pxPerCm**2) return null;
  const right = unit(x), forward = unit(cross(x,y));
  return { R:[right, cross(forward,right), forward], t:[tx/pxPerCm,ty/pxPerCm,f/pxPerCm] };
}
function update(pose, delta) {
  const w = delta.slice(0,3), angle = length(w);
  const axis = unit(w), c = Math.cos(angle), s = Math.sin(angle);
  // Rodrigues rotation in the camera frame. There is no Euler singularity at a profile.
  const columns = transpose(pose.R).map(col => {
    const v = cross(axis,col), d = dot(axis,col);
    return col.map((x,i) => c*x + s*v[i] + (1-c)*d*axis[i]);
  });
  return {R:transpose(columns), t:pose.t.map((t,i) => t+delta[i+3])};
}
function cameraCentre(pose) {
  return transpose(pose.R).map(col => -dot(col,pose.t));
}
function angles(pose) {
  const [x,y,z]=cameraCentre(pose);
  return [Math.atan2(x,z)*DEG, Math.atan2(y,Math.hypot(x,z))*DEG, Math.atan2(pose.R[0][1],-pose.R[1][1])*DEG];
}
function refine(pose, xyz, uv, f, span, anchors, others=[]) {
  const ids = anchors.concat(others), cutoff = span*.035;
  function evaluate({R,t}, equations, errors) {
    let cost=0;
    for (let j=0; j<ids.length; j++) {
      const i=ids[j], p=xyz[i];
      const x=dot(R[0],p), y=dot(R[1],p), z=dot(R[2],p), depth=z+t[2];
      if (depth < 1.) return Infinity;
      const q=f/depth, a=(x+t[0])/depth, b=(y+t[1])/depth;
      const du=uv[i][0]-a*f, dv=uv[i][1]-b*f;
      const e2=du*du+dv*dv, relative=e2/(cutoff*cutoff);
      const weight=j<anchors.length ? 1 : .25;
      cost += weight * Math.log1p(relative); // Cauchy, suppress occlusions and regressed far-side landmarks
      if (errors) errors[i]=Math.sqrt(e2)/span;
      if (!equations) continue;
      const w=weight*q*q/(1+relative);
      equations.add([-a*y,z+a*x,-y,1,0,-a],du/q,w);
      equations.add([-z-b*y,b*x,x,0,1,-b],dv/q,w);
    }
    return cost;
  }
  let damping=.002;
  for (let k=0; k<18; k++) {
    const eq=system(6), cost=evaluate(pose,eq);
    if (!Number.isFinite(cost)) return null;
    for (let i=0;i<6;i++) eq.m[i][i] *= 1+damping;
    const delta=solve(eq.m,eq.b);
    if (!delta) return null;
    const candidate=update(pose,delta), next=evaluate(candidate);
    if (next<cost) {
      pose=candidate;
      if (cost-next < 1e-7) break;
      damping=Math.max(1e-7,damping*.35);
    } else damping*=6;
    if (damping>1e5) break;
  }
  const errors=[];
  evaluate(pose,null,errors);
  return {pose,errors};
}

/** Normalized MediaPipe landmarks to provisional, unmirrored camera angles. */
export function estimatePose(model, points, width, height, focal=1.25*Math.max(width,height)) {
  if (!(points?.length >= 468 && [width,height,focal].every(x => Number.isFinite(x) && x>0))) return null;
  const uv=points.slice(0,468).map(p => [(p.x-.5)*width,(p.y-.5)*height]);
  if (!uv.every(p => p.every(Number.isFinite))) return null;
  const span=Math.max(...transpose(uv).map(a => Math.max(...a)-Math.min(...a)));
  if (span < 24 || span > 2*Math.max(width,height)) return null;
  const {xyz,ids,normals}=model;
  const init=startPose(model,uv,focal);
  if (!init) return null;
  const rigid=refine(init,xyz,uv,focal,span,ids);
  if (!rigid) return null;
  const centre=cameraCentre(rigid.pose), others=[];
  for (let i=0;i<xyz.length;i++) {
    const ray=minus(centre,xyz[i]);
    if (dot(ray,normals[i]) > .15*length(ray)) others.push(i);
  }
  let result=rigid;
  if (others.length>=60) {
    const extended=refine(rigid.pose,xyz,uv,focal,span,ids,others);
    if (extended && minus(angles(extended.pose),angles(rigid.pose)).every(a => Math.abs(a)<12)) result=extended;
  }
  const errors=ids.map(i=>result.errors[i]).sort((a,b)=>a-b);
  const fraction=errors.filter(e=>e<=.06).length/errors.length;
  const residual=errors[Math.floor(errors.length/2)];
  const [yaw,pitch,roll]=angles(result.pose);
  if (![yaw,pitch,roll,residual].every(Number.isFinite) || residual>.045 || fraction<.67) return null;
  return {yaw:round(yaw),pitch:round(pitch),roll:round(roll),reprojection:residual,inlier_fraction:fraction};
}

function faceBox(points) {
  const p=points.slice(0,468);
  const x=p.map(a=>a.x), y=p.map(a=>a.y);
  const l=Math.min(...x), t=Math.min(...y);
  return [l,t,Math.max(...x)-l,Math.max(...y)-t];
}

const W=240,H=288;
// Fixed-resolution detail metric over an interior ellipse. Do not reward a sharp,
// textured background for an out-of-focus face.
export function quality(pixels) {
  if (pixels.length !== 4*W*H) throw Error("面部区域解码失败");
  const gray = new Float32Array(W*H);
  for (let i=0; i<gray.length; i++) gray[i]=Math.round(.299*pixels[4*i]+.587*pixels[4*i+1]+.114*pixels[4*i+2]);
  let samples=0, sum=0, bright=0, dark=0, high=0, gradient=0;
  for (let y=1;y<H-1;y++) for (let x=1;x<W-1;x++) {
    if (((x-W/2)/(.39*W))**2+((y-H/2)/(.4*H))**2>1) continue;
    const i=y*W+x, a=gray[i-W-1],b=gray[i-W],c=gray[i-W+1],d=gray[i-1],v=gray[i],
      f=gray[i+1],g=gray[i+W-1],h=gray[i+W],j=gray[i+W+1];
    high+=(2*(a+c+g+j)-8*v)**2;
    gradient+=(c-a+2*(f-d)+j-g)**2+(g-a+2*(h-b)+j-c)**2;
    sum+=v; bright+=Number(v>=254); dark+=Number(v<=1); samples++;
  }
  const mean=sum/samples, clipped_high=bright/samples, clipped_low=dark/samples;
  const detail=Math.sqrt(high/samples), sharpness=high/Math.max(gradient,1e-6);
  const reasons=[];
  if (mean<45) reasons.push("面部太暗，请增加均匀照明");
  if (mean>215) reasons.push("面部过亮，请降低曝光");
  if (clipped_high>.02 || clipped_low>.04) reasons.push("面部高光或阴影丢失，请调整照明");
  if (detail<4 || sharpness<.085) reasons.push("面部模糊，请停稳并等候对焦");
  return {mean,clipped_high,clipped_low,detail,sharpness,reasons};
}

const blank=reason=>({ok:false,reasons:reason?[reason]:[],yaw:null,pitch:null,roll:null,
  landmarks:[],face_box:null,card_corners:null,check_markers:null});

// `least`: the smallest share of the long side a face may take up. A film keeps dozens of views and wants the hair in
// the picture too, so its face may be smaller than a single photograph's.
function assess(model, points, image, tile, least=.22) {
  if (points.length!==478 || points.some(p=>![p.x,p.y,p.z].every(Number.isFinite))) return blank("人脸定位不稳定");
  const out=blank(), {width,height}=image, pixels=image.image || image;
  const [x,y,w,h]=out.face_box=faceBox(points);
  if (x<.018 || y<.018 || x+w>.982 || y+h>.982) out.reasons.push("请完整保留前额、下颌和面部轮廓");
  if (h*height < Math.max(145,least*Math.max(width,height))) out.reasons.push("面部太小，请保持焦段并向前靠近");
  if (out.reasons.length) return out;
  const pose=estimatePose(model,points,width,height);
  if (!pose) { out.reasons.push("面部定位不稳定，请调整相机角度"); return out; }
  if (Math.abs(pose.yaw)>89 || Math.abs(pose.pitch)>47) out.reasons.push("角度过大，请向正面移动");
  if (Math.abs(pose.roll)>15) out.reasons.push("请竖直握持手机，避免画面倾斜");
  tile.drawImage(pixels,x*width,y*height,w*width,h*height,0,0,W,H);
  const {reasons,...stats}=quality(tile.getImageData(0,0,W,H).data);
  out.reasons.push(...reasons);
  return {...out,...pose,...stats,landmarks:points,ok:out.reasons.length===0};
}

// A rotated or horizontally reflected retry may recover a profile. Transform
// all output coordinates back to the source image and undo reflected indexing.
function unwarp(landmarks, matrix, flip, model, width, height) {
  const inv=matrix.inverse();
  return landmarks.map((_,i)=>{
    const p=landmarks[flip ? model.mirror[i] : i];
    const x=p.x*width, y=p.y*height;
    return {x:(inv.a*x+inv.c*y+inv.e)/width,y:(inv.b*x+inv.d*y+inv.f)/height,z:p.z};
  });
}

export async function createEstimator({moving=false}={}) {
  const [{FilesetResolver, FaceLandmarker},model] = await Promise.all([
    import("./vision_bundle.mjs"),
    fetch(asset("./canonical_face.json"),{mode:"same-origin",redirect:"error"}).then(r=>{
      if (!r.ok) throw Error("面部定位模板下载失败");
      return r.json();
    }).then(prepareModel),
  ]);
  const files=await FilesetResolver.forVisionTasks(asset("./wasm"));
  const task=await FaceLandmarker.createFromOptions(files,{
    baseOptions:{modelAssetPath:asset("./face_landmarker.task"),delegate:"CPU"},
    runningMode:moving ? "VIDEO" : "IMAGE",numFaces:moving ? 1 : 2,minFaceDetectionConfidence:.26,minFacePresenceConfidence:.34,
  });
  const canvas=document.createElement("canvas"), ctx=canvas.getContext("2d",{willReadFrequently:true});
  const tile=document.createElement("canvas");
  tile.width=W; tile.height=H;
  const tileCtx=tile.getContext("2d",{willReadFrequently:true});
  tileCtx.imageSmoothingQuality="high";
  let closed=false;
  let ticks=0, box=null;                                // where the face last was
  return {
    /** One look at a moving view (a video element or a bitmap of width x height). The detector follows the face from
     * the look before, one inference in place of up to twelve. Blur is reported, not refused: the caller compares. */
    look(source,sourceWidth,sourceHeight) {
      if (closed || !moving) throw Error("检测器不可用");
      const s=Math.min(1,960/Math.max(sourceWidth,sourceHeight));
      const width=Math.round(sourceWidth*s), height=Math.round(sourceHeight*s);
      if (canvas.width!==width || canvas.height!==height) {canvas.width=width;canvas.height=height;}
      ctx.resetTransform();
      ctx.drawImage(source,0,0,width,height);
      const face=task.detectForVideo(canvas,ticks+=33).faceLandmarks[0];   // its clock must rise even when a seek goes back
      if (!face || face.length!==478) {
        const gone=blank("未检测到人脸，请调整光线并让面部完整入镜");
        if (!box) return gone;
        // A head that has turned on past the detector's sight is still there, and how sharp it is can be said.
        const [x,y,w,h]=box;
        tileCtx.drawImage(canvas,x*width,y*height,w*width,h*height,0,0,W,H);
        return {...gone,sharpness:quality(tileCtx.getImageData(0,0,W,H).data).detail};
      }
      const seen=assess(model,face.map(({x,y,z})=>({x,y,z})),{image:canvas,width,height},tileCtx,.15);
      box=seen.yaw!=null ? seen.face_box : box;
      const blocking=seen.reasons.filter(reason=>!/模糊/.test(reason));
      return {...seen,ok:seen.yaw!=null && !blocking.length,reasons:blocking,sharpness:seen.detail};
    },
    async inspect(image) {
      if (closed) throw Error("检测器已关闭");
      if (!image || Math.min(image.width,image.height)<240) return blank("图像过小，请使用原始照片");
      const s=Math.min(1,1080/Math.max(image.width,image.height));
      const width=canvas.width=Math.round(image.width*s), height=canvas.height=Math.round(image.height*s);
      let rejected;
      for (const [flip,deg] of [[false,0],[true,0],[false,-15],[false,15],[true,15],[true,-15]]) {
        ctx.resetTransform();
        ctx.clearRect(0,0,width,height);
        ctx.translate(width/2,height*.4);
        ctx.rotate(-deg/DEG);
        ctx.scale(flip ? -1 : 1,1);
        ctx.translate(-width/2,-height*.4);
        ctx.drawImage(image,0,0,width,height);
        const faces=task.detect(canvas).faceLandmarks;
        if (faces.length>1) return blank("画面中有多张脸，请只保留受拍者");
        const face=faces[0];
        if (!face || face.length!==478) continue;
        const points=unwarp(face,ctx.getTransform(),flip,model,width,height);
        const result=assess(model,points,image,tileCtx);
        if (result.yaw!=null) return {...result,recovered:flip || deg!==0};
        if (!rejected) rejected=result;
      }
      return rejected || blank("未检测到人脸，请移回半侧面并调整光线");
    },
    close() {
      if (closed) return;
      closed=true;
      canvas.width=canvas.height=tile.width=tile.height=0;
      task.close();
    },
  };
}
