// Run the page's own reconstruction on a rendered video, in Node.
//   node tools/face_video/run.mjs DIR [--stills N | --one] [--fast | --finest] [--plain] [--look PER_SECOND] [--live | --guide]
// DIR holds video.mp4, truth.json (render.py) and landmarks.json (detect.py). Frames are picked by the page's
// sweep.js (--live: as while filming, which ends once there is enough; --guide: with the outline of guide.js as well), or, with --stills, are the N photographs its guided mode would take. Writes DIR/<method>.json (the mesh)
// with its hair and head) and DIR/<method>.png (its texture) and prints what it cost. ffmpeg only decodes the frames that are used.
import {existsSync,openSync,readFileSync,readSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {parseArgs} from "node:util";
import {estimatePose,prepareModel,quality} from "../../web/facefit/pose.js";
import {createSweep,DENSE,FAST,FINEST} from "../../web/facefit/sweep.js";
import {createGuide} from "../../web/facefit/guide.js";
import {targets} from "../../web/facefit/policy.js";
import {faceWindow} from "../../web/facefit/crop.js";
import {reconstruct} from "../../web/facefit/reconstruct.js";
import {loadKernel} from "../../web/facefit/kernel.js";
import {readPrior} from "../../web/facefit/prior.js";
import {spread} from "../../web/facefit/hair.js";
import {wholeHead} from "../../web/facefit/head.js";

const {values:o,positionals:[dir]}=parseArgs({allowPositionals:true,options:{stills:{type:"string"},one:{type:"boolean"},plain:{type:"boolean"},fast:{type:"boolean"},finest:{type:"boolean"},look:{type:"string"},live:{type:"boolean"},guide:{type:"boolean"}}});
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const model=read(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url));
const weights=read(new URL("../../web/facefit/shape_prior.json",import.meta.url));
const lm=read(dir+"/landmarks.json"), {width:W,height:H,fps}=lm, prepared=prepareModel(model);

function decode(ids) {
  const sorted=[...new Set(ids)].sort((a,b)=>a-b);
  const raw=execFileSync("ffmpeg",["-loglevel","error","-i",dir+"/video.mp4","-vf",
    `select='${sorted.map(i=>`eq(n\\,${i})`).join("+")}'`,"-fps_mode","passthrough","-f","rawvideo","-pix_fmt","rgba","-"],{maxBuffer:2**32});
  return i=>raw.subarray(4*W*H*sorted.indexOf(i),4*W*H*(sorted.indexOf(i)+1));
}
function cut(rgba,box) {
  const w=box.x1-box.x0,h=box.y1-box.y0,data=new Uint8Array(4*w*h);
  for(let y=0;y<h;y++) data.set(rgba.subarray(4*((box.y0+y)*W+box.x0),4*((box.y0+y)*W+box.x1)),4*y*w);
  return {data,width:w,height:h,x0:box.x0,y0:box.y0,scale:1};
}
const views=lm.frames.map((f,i)=>{
  if(!f) return null;
  // What pose.js refuses while filming: a face cut off by the edge, or too small.
  const xs=f.slice(0,468).map(p=>p[0]),ys=f.slice(0,468).map(p=>p[1]), tall=Math.max(...ys)-Math.min(...ys);
  if(Math.min(...xs,...ys)<.018 || Math.max(...xs,...ys)>.982 || tall*H<.15*Math.max(W,H)) return null;
  const landmarks=f.map(([x,y])=>({x,y})), pose=estimatePose(prepared,landmarks,W,H);
  return pose && {i,time:1000*i/fps,...pose,landmarks,width:W,height:H,role:"capture"};
}).filter(Boolean);
let picked;
if(o.one) picked=[views.reduce((a,b)=>Math.hypot(b.yaw,b.pitch)<Math.hypot(a.yaw,a.pitch) ? b : a)];
else if(o.stills) {
  picked=[];
  for(const t of targets("quick").slice(0,Number(o.stills))) {
    const far=v=>Math.hypot(v.yaw-t.yaw,v.pitch-t.pitch);
    const best=views.filter(v=>Math.abs(v.yaw-t.yaw)<=t.tol_yaw && Math.abs(v.pitch-t.pitch)<=t.tol_pitch && !picked.includes(v))
      .sort((a,b)=>far(a)-far(b))[0];
    if(best) picked.push(best);
  }
} else {
  const plan=o.fast?FAST:o.finest?FINEST:DENSE, every=Math.max(1,Math.round(fps/Number(o.look||(o.fast?7:15)))), looks=views.filter(v=>v.i%every===0), get=decode(looks.map(v=>v.i));
  const sweep=createSweep(plan), W0=240,H0=288, guide=o.guide ? createGuide() : null;let ended=null;
  for(const v of looks) {
    // The page's own sharpness measure, on its 240 x 288 tile (nearest samples here, the canvas's filter there).
    const rgba=get(v.i),x=v.landmarks.slice(0,468).map(p=>p.x*W),y=v.landmarks.slice(0,468).map(p=>p.y*H);
    const l=Math.min(...x),t=Math.min(...y),w=Math.max(...x)-l,h=Math.max(...y)-t,tile=new Uint8Array(4*W0*H0);
    for(let r=0;r<H0;r++) for(let c=0;c<W0;c++) {
      const s=4*(Math.floor(t+(r+.5)*h/H0)*W+Math.floor(l+(c+.5)*w/W0));
      tile.set(rgba.subarray(s,s+4),4*(r*W0+c));
    }
    const seen={...v,ok:true,sharpness:quality(tile).detail,face_box:[l/W,t/H,w/W,h/H]}, look=guide?.look(seen,W,H,v.time);
    if(!guide || look.begun) sweep.offer(guide ? {...seen,poor:look.poor} : seen);
    if((o.live || guide) && sweep.state().complete) {ended=v.time/1000;break;}
  }
  picked=sweep.frames();
  console.log(JSON.stringify({looks:looks.length,ended,poor:picked.filter(v=>v.poor).length,kept:picked.length,...sweep.state()}));
}
const get=decode(picked.map(v=>v.i));
const frames=picked.map(v=>({...v,crop:cut(get(v.i),faceWindow(v.landmarks,W,H,Infinity))}));
if(existsSync(dir+"/heads.json") && !o.stills && !o.one) {        // segment.py has been here: the hair, as the page does it
  const rows=read(dir+"/heads.json"),bin=openSync(dir+"/heads.bin");
  for(const f of spread(frames)) {
    const {at,width,height,x0,y0,scale}=rows[f.i],data=new Uint8Array(4*width*height);
    readSync(bin,data,0,data.length,at);
    const mask=Uint8Array.from({length:width*height},(_,i)=>data[4*i+3]);
    for(let i=3;i<data.length;i+=4) data[i]=255;
    f.head={picture:{data,width,height,x0,y0,scale},mask};
  }
}
const file=n=>readFileSync(new URL("../../web/facefit/"+n,import.meta.url)), bytes=file("face_prior.bin");
// As the page's worker calls it; --plain is what a browser without SIMD does, and without the learned faces.
const more=o.plain ? {} : {kernel:await loadKernel(file("kernel.wasm")),prior:readPrior(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))};
const {dense,texture,hair,head,stats}=await reconstruct({model,weights,frames,usePrior:false,...more});
const name=o.one?"one":o.plain?"plain":o.stills?"stills"+o.stills:o.fast?"fast":o.finest?"finest":o.guide?"guided":o.live?"live":"video";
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
console.log(JSON.stringify({run:name,frames:picked.length,...stats,trueFocal:read(dir+"/truth.json").focal/H}));
