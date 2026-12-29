// One face from its views: the landmark fit, then the photographs' own evidence, then the texture. No canvas, no
// network and no page: the same function runs in a worker, on the page and in Node.
import {fitWithPrior,interpolating} from "./fit_geometry.js?v=sides1";
import {denseSurface,experiment} from "./shape.js?v=sides1";
import {pyramid,refineFace} from "./photometric.js?v=sides1";
import {flat,unflat,hierarchy} from "./surface.js?v=sides1";
import {fuse} from "./fit_texture.js?v=sides1";
import {growHair} from "./hair.js?v=sides1";
import {wholeHead} from "./head.js?v=sides1";
import {measureSides,colourSides} from "./sides.js?v=sides1";

/** frames: [{yaw,pitch,width,height,landmarks,role,crop:{data,width,height,x0,y0,scale}, head?:{picture,mask}}]; the
 * views with a head window and its hair mask (hair.js) also give the hair, or null when there is none to show. */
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
  let hair=null, beside=[];
  if(refined && frames.some(f=>f.head)) {
    progress("正在重建头发…");
    const views=refined.cams.filter(c=>c.frame.head).map(cam=>({cam,yaw:cam.angle,pitch:cam.pitch,...cam.frame.head}));
    const mid=hierarchy(cage.triangles)[2];
    beside=views;
    try {if(views.length>=5) hair=growHair({positions:refined.positions.slice(0,3*mid.n),triangles:mid.triangles},views);}
    catch { /* The face stands without it. */ }
    stats.hair=hair?.stats ?? null;
  }
  times.hair=clock()-t;t=clock();
  let head=null;
  progress("正在测量耳朵和颈部…");
  // Ears and neck as the views show them, on a stand-in for the rest: the face stands without it.
  try {head=wholeHead({model:model.positions.flat(),positions:flat(dense.positions),uvs:dense.uvs.slice(0,468).flat(),
    triangles:Uint32Array.from(dense.triangles.flat()),texture,hair,measure:measureSides(beside,!!hair),colour:colourSides(beside)});} catch {head=null;}
  stats.head=head?.measured ?? null;
  times.head=clock()-t;t=clock();
  if(weights) {
    progress("准备本机形变对照…");
    try {stats.experiment=await experiment(cage,dense,weights);} catch {stats.experiment=null;}
  }
  times.controls=clock()-t;
  stats.milliseconds={...times,total:clock()-start};
  return {dense,texture,hair,head,stats};
}
