// Run the page's own reconstruction on a rendered video, in Node.
//   node tools/face_video/run.mjs DIR [--stills N] [--fast | --finest | --adaptive small|phone|desktop] [--look PER_SECOND]
// DIR holds video.mp4, truth.json (render.py) and landmarks.json (detect.py). Frames are picked by the page's
// sweep.js, or, with --stills, are the N photographs its guided mode would take. Writes DIR/<method>.json (the mesh)
// with its hair and head) and DIR/<method>.png (its texture) and prints what it cost. ffmpeg only decodes the frames that are used.
import {existsSync,openSync,readFileSync,readSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {parseArgs} from "node:util";
import {estimatePose,prepareModel,quality} from "../../web/facefit/pose.js";
import {createSweep,adaptivePlan,schedule,fillGaps,DENSE,FAST,FINEST} from "../../web/facefit/sweep.js";
import {targets} from "../../web/facefit/policy.js";
import {faceWindow} from "../../web/facefit/crop.js";
import {reconstruct} from "../../web/facefit/reconstruct.js";
import {spread} from "../../web/facefit/hair.js";
import {wholeHead} from "../../web/facefit/head.js";

const {values:o,positionals:[dir]}=parseArgs({allowPositionals:true,options:{selectOnly:{type:"boolean"},adaptive:{type:"string"},stills:{type:"string"},fast:{type:"boolean"},finest:{type:"boolean"},look:{type:"string"}}});
const plans={small:adaptivePlan({deviceMemory:4},false),phone:adaptivePlan({},false),
  desktop:adaptivePlan({deviceMemory:8,hardwareConcurrency:8},true)};
if(o.adaptive!==undefined && (!Object.hasOwn(plans,o.adaptive) || o.stills || o.fast || o.finest || o.look))
  throw Error("Use --adaptive small|phone|desktop alone.");
const plan=o.adaptive?plans[o.adaptive]:o.fast?FAST:o.finest?FINEST:DENSE;
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const model=read(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url));
const weights=read(new URL("../../web/facefit/shape_prior.json",import.meta.url));
const lm=read(dir+"/landmarks.json"), {width:W,height:H,fps}=lm, prepared=prepareModel(model);

function decode(ids) {
  const sorted=[...new Set(ids)].sort((a,b)=>a-b);
  if(!sorted.length) return ()=>null;
  // Long flat sums exceed the expression parser depth in some ffmpeg releases.
  const sum=ids=>ids.length<=24 ? ids.map(i=>"eq(n,"+i+")").join("+") :
    "("+sum(ids.slice(0,ids.length>>1))+")+("+sum(ids.slice(ids.length>>1))+")";
  const raw=execFileSync("ffmpeg",["-loglevel","error","-i",dir+"/video.mp4","-vf",
    `select='${sum(sorted)}'`,"-fps_mode","passthrough","-f","rawvideo","-pix_fmt","rgba","-"],{maxBuffer:2**32});
  return i=>raw.subarray(4*W*H*sorted.indexOf(i),4*W*H*(sorted.indexOf(i)+1));
}
function cut(rgba,box) {
  const w=box.x1-box.x0,h=box.y1-box.y0,data=new Uint8Array(4*w*h);
  for(let y=0;y<h;y++) data.set(rgba.subarray(4*((box.y0+y)*W+box.x0),4*((box.y0+y)*W+box.x1)),4*y*w);
  return {data,width:w,height:h,x0:box.x0,y0:box.y0,scale:1};
}
const views=lm.frames.map((f,i)=>{
  if(!f) return null;
  const landmarks=f.map(([x,y])=>({x,y})), pose=estimatePose(prepared,landmarks,W,H);
  return pose && {i,time:1000*i/fps,...pose,landmarks,width:W,height:H,role:"capture"};
}).filter(Boolean);
let picked;
if(o.stills) {
  picked=[];
  for(const t of targets("quick").slice(0,Number(o.stills))) {
    const far=v=>Math.hypot(v.yaw-t.yaw,v.pitch-t.pitch);
    const best=views.filter(v=>Math.abs(v.yaw-t.yaw)<=t.tol_yaw && Math.abs(v.pitch-t.pitch)<=t.tol_pitch && !picked.includes(v))
      .sort((a,b)=>far(a)-far(b))[0];
    if(best) picked.push(best);
  }
} else {
  const every=Math.max(1,Math.round(fps/Number(o.look||(o.fast?7:15))));
  const sweep=createSweep(plan), W0=240,H0=288;
  const seen=[], tried=new Set(), byId=new Map(views.map(v=>[v.i,v]));
  const ids=times=>times.map(t=>Math.min(lm.frames.length-1,Math.floor(t*fps)));
  function sample(indices) {
    const batch=[...new Set(indices)].filter(i=>!tried.has(i));
    batch.forEach(i=>tried.add(i));
    const looks=batch.map(i=>byId.get(i)).filter(Boolean), get=decode(looks.map(v=>v.i));
    for(const v of looks) {
      // The page's own sharpness measure, on its 240 x 288 tile (nearest samples here, the canvas's filter there).
      const rgba=get(v.i),x=v.landmarks.slice(0,468).map(p=>p.x*W),y=v.landmarks.slice(0,468).map(p=>p.y*H);
      const l=Math.min(...x),t=Math.min(...y),w=Math.max(...x)-l,h=Math.max(...y)-t,tile=new Uint8Array(4*W0*H0);
      for(let r=0;r<H0;r++) for(let c=0;c<W0;c++) {
        const s=4*(Math.floor(t+(r+.5)*h/H0)*W+Math.floor(l+(c+.5)*w/W0));
        tile.set(rgba.subarray(s,s+4),4*(r*W0+c));
      }
      const row={...v,sharpness:quality(tile).detail};
      sweep.offer(row);
      seen.push(row);
    }
  }
  if(plan.adaptive) {
    sample(ids(schedule(lm.frames.length/fps,plan)));
    sample(ids(fillGaps(seen,sweep.frames(),plan).map(t=>t/1000)));
  } else sample(views.filter(v=>v.i%every===0).map(v=>v.i));
  picked=sweep.frames();
  console.log(JSON.stringify({looks:seen.length,kept:picked.length,indices:picked.map(v=>v.i),angles:picked.map(v=>[v.yaw,v.pitch]),...sweep.state()}));
}
if(o.selectOnly) process.exit(0);
if(!picked.length) throw Error("No usable frames");
const get=decode(picked.map(v=>v.i));
const frames=picked.map(v=>({...v,crop:cut(get(v.i),faceWindow(v.landmarks,W,H,Infinity))}));
if(existsSync(dir+"/heads.json") && !o.stills) {        // segment.py has been here: the hair, as the page does it
  const rows=read(dir+"/heads.json"),bin=openSync(dir+"/heads.bin");
  for(const f of spread(frames)) {
    const {at,width,height,x0,y0,scale}=rows[f.i],data=new Uint8Array(4*width*height);
    readSync(bin,data,0,data.length,at);
    const mask=Uint8Array.from({length:width*height},(_,i)=>data[4*i+3]);
    for(let i=3;i<data.length;i+=4) data[i]=255;
    f.head={picture:{data,width,height,x0,y0,scale},mask};
  }
}
const {dense,texture,hair,head,stats}=await reconstruct({model,weights,frames,usePrior:false});
const name=o.adaptive?"adaptive_"+o.adaptive:o.stills?"stills"+o.stills:o.fast?"fast":o.finest?"finest":"video";
writeFileSync(`${dir}/${name}.json`,JSON.stringify({positions:dense.positions,triangles:dense.triangles}));
execFileSync("ffmpeg",["-y","-loglevel","error","-f","rawvideo","-pix_fmt","rgba","-s","1024x1024","-i","-",`${dir}/${name}.png`],{input:Buffer.from(texture.pixels)});
if(hair) {
  const {positions,uvs,triangles,seen,atlas}=hair;
  writeFileSync(`${dir}/${name}_hair.json`,JSON.stringify({positions:Array.from(positions),uvs:Array.from(uvs),triangles:Array.from(triangles),seen:Array.from(seen)}));
  execFileSync("ffmpeg",["-y","-loglevel","error","-f","rawvideo","-pix_fmt","rgba","-s",atlas.width+"x"+atlas.height,"-i","-",`${dir}/${name}_hair.png`],{input:Buffer.from(atlas.pixels),maxBuffer:2**28});
}
if(head) {                                              // the ears and neck as measured, and as they would be without the pictures
  const plain=wholeHead({model:model.positions.flat(),positions:Float64Array.from(dense.positions.flat()),uvs:dense.uvs.slice(0,468).flat(),
    triangles:Uint32Array.from(dense.triangles.flat()),texture,hair:null});
  writeFileSync(`${dir}/${name}_head.json`,JSON.stringify({positions:Array.from(head.positions),triangles:Array.from(head.triangles),
    seen:Array.from(head.seen),measured:head.measured,...plain.positions.length===head.positions.length && {plain:Array.from(plain.positions)}}));
}
delete stats.experiment;
console.log(JSON.stringify({run:name,frames:picked.length,cropBytes:frames.reduce((n,f)=>n+f.crop.data.byteLength,0),...stats,trueFocal:read(dir+"/truth.json").focal/H}));
