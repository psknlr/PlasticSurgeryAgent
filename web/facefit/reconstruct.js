// One face from its views: the landmark fit, then the photographs' own evidence, then the texture. No canvas, no
// network and no page: the same function runs in a worker, on the page and in Node.
import {fitWithPrior,interpolating} from "./fit_geometry.js?v=dense1";
import {denseSurface,experiment} from "./shape.js?v=dense1";
import {pyramid,refineFace} from "./photometric.js?v=dense1";
import {flat,unflat,hierarchy} from "./surface.js?v=dense1";
import {fuse} from "./fit_texture.js?v=dense1";

/** frames: [{yaw,pitch,width,height,landmarks,role,crop:{data,width,height,x0,y0,scale}}] */
export async function reconstruct({model,weights,frames,usePrior,size=1024},progress=()=>{}) {
  const clock=()=>performance.now(), times={}, start=clock();
  progress("正在拟合多视角人脸特征…");
  const cage=fitWithPrior(model,frames,usePrior?weights:null);
  const stats={views:cage.cams.length,medianReprojectionPx:cage.medianReprojectionPx,baselinePx:cage.baselinePx,
    usedPrior:cage.usedPrior,priorRequested:!!usePrior,refined:false};
  times.landmarks=clock()-start;
  let dense=denseSurface(cage), skin=cage, refined=null, t=clock();
  if(frames.every(f=>f.crop)) {
    progress("正在比对各角度的皮肤细节…");
    try {
      const images=cage.cams.map(c=>pyramid(c.frame.crop));
      refined=await refineFace(cage,flat(interpolating(cage).positions),images,
        done=>progress("正在校正镜头与面部形状 · "+Math.round(100*done)+"%"));
    } catch { /* The landmark fit stands on its own. */ }
  }
  times.photometric=clock()-t;t=clock();
  if(refined) {
    dense={...dense,positions:unflat(refined.positions)};
    // Colours are sampled on the level below: a quarter of the triangles, on the same surface.
    const coarse=hierarchy(cage.triangles)[2], t2=coarse.triangles;
    skin={positions:dense.positions.slice(0,coarse.n),uvs:dense.uvs.slice(0,coarse.n),cams:refined.cams,
      triangles:Array.from({length:t2.length/3},(_,i)=>[t2[3*i],t2[3*i+1],t2[3*i+2]])};
    Object.assign(stats,{refined:true,views:refined.cams.length,supported:refined.supported,focal:refined.focal,
      medianReprojectionPx:refined.medianReprojectionPx});
  }
  const texture=fuse(skin,size,progress);
  times.texture=clock()-t;t=clock();
  if(weights) {
    progress("准备本机形变对照…");
    try {stats.experiment=await experiment(cage,dense,weights);} catch {stats.experiment=null;}
  }
  times.controls=clock()-t;
  stats.milliseconds={...times,total:clock()-start};
  return {dense,texture,stats};
}
