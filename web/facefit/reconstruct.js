// One face from its views: the landmark fit, then the photographs' own evidence, then the texture. No canvas, no
// network and no page: the same function runs in a worker, on the page and in Node.
import {fitWithPrior,interpolating} from "./fit_geometry.js?v=front1";
import {denseSurface,experiment} from "./shape.js?v=front1";
import {refineFace} from "./photometric.js?v=front1";
import {flat,unflat,hierarchy,refineTo} from "./surface.js?v=front1";
import {fromOne} from "./prior.js?v=front1";
import {lookedAt,lookOf} from "./relief.js?v=front1";
import {growHair,hairless,plainSkin} from "./hair.js?v=front1";
import {hairline} from "./hairline.js?v=front1";
import {wholeHead} from "./head.js?v=front1";
import {measureSides,colourSides,underHair} from "./sides.js?v=front1";
import {paintSkin} from "./side_skin.js?v=front1";
import {unpack} from "./compact.js?v=front1";

const threes=t=>Array.from({length:t.length/3},(_,i)=>[t[3*i],t[3*i+1],t[3*i+2]]);
// One photograph: the template's mesh, moved to where the statistics put this face.
function alone(model,prior,frame) {
  const levels=hierarchy(model.triangles), {control,cam}=fromOne(prior,levels,frame), positions=refineTo(levels,control,1,3);
  return {positions,cage:{...model,positions:unflat(positions.slice(0,3*levels[0].n)),cams:[cam],medianReprojectionPx:cam.error,baselinePx:cam.error,usedPrior:false}};
}

/** frames: [{yaw,pitch,width,height,landmarks,role,crop:{data,width,height,x0,y0,scale}, head?:{picture,mask}}]; the
 * views with a head window and its hair mask (hair.js) also give the hair, or null when there is none to show.
 * With `prior` (prior.js) what the views show poorly is filled in as faces are, and a single frame is enough for a guess;
 * `kernel` (kernel.js) is the same work done faster. `aside(skin,size,begun)`, where given, has the skin's look (relief.js) made elsewhere and calls begun() when that is under way.
 * `relief` is the size of the picture of its fine relief and `strands` how many hairs are drawn; 0 leaves them out. `comb(task,buffers,begun)`, where given,
 * has them drawn elsewhere, while this goes on. `spend`: the pictures are nobody else's, and go as soon as nothing more is read from them. */
export async function reconstruct({model,weights,frames,beyond=[],usePrior,prior=null,kernel=null,size=1024,relief=0,strands=0,spend=false},progress=()=>{},aside=null,comb=null) {
  const clock=()=>performance.now(), times={}, start=clock();
  progress("正在拟合多视角人脸特征…");
  const lone=frames.length===1 && prior ? alone(model,prior,frames[0]) : null, cage=lone?.cage ?? fitWithPrior(model,frames,usePrior?weights:null);
  const stats={views:cage.cams.length,medianReprojectionPx:cage.medianReprojectionPx,baselinePx:cage.baselinePx,
    usedPrior:cage.usedPrior,priorRequested:!!usePrior,refined:false,...lone && {single:true},learned:!!prior,compiled:!!kernel};
  times.landmarks=clock()-start;
  let dense=denseSurface(cage), skin=cage, refined=null, t=clock();
  if(lone) {
    dense={...dense,positions:unflat(lone.positions)};
    const coarse=hierarchy(cage.triangles)[2];
    skin={positions:dense.positions.slice(0,coarse.n),uvs:dense.uvs.slice(0,coarse.n),cams:cage.cams,triangles:threes(coarse.triangles)};
  } else if(frames.every(f=>f.crop)) {
    progress("正在比对各角度的皮肤细节…");
    // Hundreds of pictures may be more than a device has room for: then with every second of them, or every fourth.
    for(let step=1;step<=4 && !refined;step*=2) {
      const cams=cage.cams.filter((_,i)=>i%step===0);
      if(step>1) {if(cams.length<40) break;stats.thinned=step;}
      try {
        refined=await refineFace({...cage,cams},flat(interpolating(cage).positions),cams.map(c=>c.frame.crop),
          done=>progress("正在校正镜头与面部形状 · "+Math.round(100*done)+"%"),{prior,kernel,beyond:beyond.filter((_,i)=>i%step===0)});
        break;                                         // null: the pictures do not agree, which fewer would not mend
      } catch { /* The landmark fit stands on its own. */ }
    }
  }
  times.photometric=clock()-t;t=clock();
  if(refined) {
    dense={...dense,positions:unflat(refined.positions)};
    // Colours are sampled on the level below: a quarter of the triangles, on the same surface.
    const coarse=hierarchy(cage.triangles)[2];
    skin={positions:dense.positions.slice(0,coarse.n),uvs:dense.uvs.slice(0,coarse.n),cams:refined.cams,
      triangles:threes(coarse.triangles),...relief && {fine:{positions:refined.positions,cage:cage.triangles,uvs:cage.uvs,size:relief}}};
    Object.assign(stats,{refined:true,views:refined.cams.length,supported:refined.supported,focal:refined.focal,
      medianReprojectionPx:refined.medianReprojectionPx});
  }
  if(spend) {
    const read=new Set([...lookedAt(skin.cams)].map(c=>c.frame));
    for(const f of new Set([...frames,...beyond,...cage.cams.map(c=>c.frame),...skin.cams.map(c=>c.frame)])) {
      if(f.crop && !(read.has(f) && !f.close)) {const {width,height,x0,y0,scale}=f.crop;f.crop={width,height,x0,y0,scale};}
      if(!read.has(f)) delete f.close;
    }
  }
  const heads=[...frames,...beyond].filter(f=>f.head), near=heads.filter(f=>f.landmarks);
  if(near.length && hairless(near.map(f=>f.head.mask))) for(const f of heads) f.head={...f.head,mask:new Uint8Array(f.head.mask.length)};
  // A cheek in deep shadow is no hair, though one picture alone can look like it.
  else if(refined && frames.some(f=>f.head)) try {
    const cams=refined.cams.filter(c=>c.frame.head), mid=hierarchy(cage.triangles)[2];
    if(cams.length>=12) plainSkin({positions:refined.positions.slice(0,3*mid.n),triangles:mid.triangles},cams.map(cam=>({cam,yaw:cam.angle,pitch:cam.pitch,...cam.frame.head})))
      .forEach(({mask,plain},k)=>{cams[k].frame.head={...cams[k].frame.head,mask,plain};});
  } catch { /* The masks as they are. */ }
  // The colours need nothing of the hair nor it of them: with a helper to hand they are made side by side.
  let painting=null;
  if(aside && refined && frames.some(f=>f.head)) await new Promise(go=>{painting=aside(skin,size,go);painting.then(go,go);});
  let look=painting ? null : lookOf(skin,size,progress);
  times.texture=clock()-t;t=clock();
  let hair=null, beside=[];
  if(refined && frames.some(f=>f.head)) {
    progress("正在重建头发…");
    const views=refined.cams.filter(c=>c.frame.head).map(cam=>({cam,yaw:cam.angle,pitch:cam.pitch,...cam.frame.head}));
    const mid=hierarchy(cage.triangles)[2];
    beside=views;
    // Whoever is to draw the hairs must have the task before this goes on: a busy thread hears no messages.
    let begun=null;const elsewhere=comb && ((task,buffers)=>{let drawn;begun=new Promise(go=>{drawn=comb(task,buffers,go);drawn.then(go,go);});return drawn;});
    try {if(views.length>=5) hair=growHair({positions:refined.positions.slice(0,3*mid.n),triangles:mid.triangles},views,{strands,elsewhere});await begun;}
    catch { /* The face stands without it. */ }
    stats.hair=hair?.stats ?? null;
  }
  // What lies beside the hair is read with the masks the views agreed on.
  if(hair) {beside=beside.map((v,k)=>({...v,mask:hair.masks[k]}));delete hair.masks;}
  times.hair=clock()-t;t=clock();
  if(painting) {look=await painting;times.texture+=clock()-t;t=clock();}
  const {texture}=look;stats.relief=look.relief ? {turns:look.relief.turns} : null;
  let head=null;
  for(const v of beside) if(v.fine) v.fine=unpack(v.fine);
  progress("正在测量耳朵和颈部…");
  // Ears and neck as the views show them, on a stand-in for the rest: the face stands without it.
  const surface={positions:flat(dense.positions),uvs:flat(dense.uvs),triangles:flat(dense.triangles)};let film=null;
  if(hair) try {film=hairline(hair,beside,surface,texture);} catch { /* The edge of the hair stays as it is drawn. */ }
  try {head=wholeHead({model:model.positions.flat(),positions:flat(dense.positions),uvs:dense.uvs.slice(0,468).flat(),
    triangles:Uint32Array.from(dense.triangles.flat()),texture,hair,measure:measureSides(beside,!!hair,kernel),colour:colourSides(beside),paint:paintSkin(beside),film,hide:underHair(beside)});} catch {head=null;}
  // The face's picture stays clean, for other hair or none. Under their own, the forehead is shown as it was filmed: a second picture.
  let dressed=null;
  if(film) try {dressed={...texture,pixels:texture.pixels.slice()};if(!film(dressed,surface)) dressed=null;} catch {dressed=null;}
  stats.head=head?.measured ?? null;
  times.head=clock()-t;t=clock();
  if(hair) try {hair.strands=await hair.strands;} catch {hair.strands=null;}
  times.strands=clock()-t;t=clock();
  if(weights) {
    progress("准备本机形变对照…");
    try {stats.experiment=await experiment(cage,dense,weights);} catch {stats.experiment=null;}
  }
  times.controls=clock()-t;
  stats.milliseconds={...times,total:clock()-start};
  return {dense,texture,dressed,relief:look.relief,hair,head,stats};
}
