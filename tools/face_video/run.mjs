// Run the page's own reconstruction on a rendered video, in Node.
//   node tools/face_video/run.mjs DIR [--stills N | --one] [--fast | --finest | --fullest] [--plain] [--look PER_SECOND] [--live | --guide]
// DIR holds video.mp4, truth.json (render.py) and landmarks.json (detect.py). Frames are picked by the page's
// sweep.js (--live: as while filming, which ends once there is enough; --guide: with the outline of guide.js as well), or, with --stills, are the N photographs its guided mode would take. Writes DIR/<method>.json (the mesh)
// with its hair and head) and DIR/<method>.png (its texture) and prints what it cost. ffmpeg only decodes the frames that are used.
import {existsSync,mkdirSync,openSync,readFileSync,readSync,writeFileSync} from "node:fs";
import {execFileSync,spawn} from "node:child_process";
import {parseArgs} from "node:util";
import {estimatePose,prepareModel,quality} from "../../web/facefit/pose.js";
import {createSweep,DENSE,FAST,FINEST,FULLEST} from "../../web/facefit/sweep.js";
import {createGuide} from "../../web/facefit/guide.js";
import {targets} from "../../web/facefit/policy.js";
import {faceWindow,turnedWindow} from "../../web/facefit/crop.js";
import {reconstruct} from "../../web/facefit/reconstruct.js";
import {loadKernel} from "../../web/facefit/kernel.js";
import {readPrior} from "../../web/facefit/prior.js";
import {headWindow,spread} from "../../web/facefit/hair.js";
import {light,pack} from "../../web/facefit/compact.js";
import {separation} from "../../web/facefit/policy.js";
import {wholeHead} from "../../web/facefit/head.js";

const {values:o,positionals:[dir]}=parseArgs({allowPositionals:true,options:{stills:{type:"string"},one:{type:"boolean"},plain:{type:"boolean"},fast:{type:"boolean"},finest:{type:"boolean"},fullest:{type:"boolean"},look:{type:"string"},live:{type:"boolean"},guide:{type:"boolean"},only:{type:"boolean"}}});
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const model=read(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url));
const weights=read(new URL("../../web/facefit/shape_prior.json",import.meta.url));
const lm=read(dir+"/landmarks.json"), {width:W,height:H,fps}=lm, prepared=prepareModel(model);

// Frame by frame, one in memory at a time: a 4K film would not fit. visit(number, its RGBA) may return false to stop.
async function watch(ids,visit) {
  const sorted=[...new Set(ids)].sort((a,b)=>a-b), size=4*W*H, frame=Buffer.allocUnsafe(size);
  const tool=spawn("ffmpeg",["-loglevel","error","-i",dir+"/video.mp4","-vf",`select='${sorted.map(i=>`eq(n\\,${i})`).join("+")}'`,
    "-fps_mode","passthrough","-f","rawvideo","-pix_fmt","rgba","-"],{stdio:["ignore","pipe","inherit"]});
  let at=0,k=0;
  for await(const part of tool.stdout) for(let from=0;from<part.length;) {
    const n=Math.min(size-at,part.length-from);part.copy(frame,at,from,from+n);at+=n;from+=n;
    if(at===size) {at=0;if(visit(sorted[k++],frame)===false) {tool.kill();return;}}
  }
}
// The face out of a frame, no taller than `tall`, as the page's canvas would give it.
function cut(rgba,box,tall=Infinity) {
  if(!box) return null;
  const w=box.x1-box.x0,h=box.y1-box.y0,data=new Uint8ClampedArray(4*w*h);
  for(let y=0;y<h;y++) data.set(rgba.subarray(4*((box.y0+y)*W+box.x0),4*((box.y0+y)*W+box.x1)),4*y*w);
  return reduced({data,width:w,height:h,x0:box.x0,y0:box.y0,scale:1},tall);
}
// Each pixel the mean of those it covers, parts of pixels as parts: a canvas does about this.
function reduced(p,tall) {
  const k=tall/p.height;if(!(k<1)) return p;
  const w=Math.floor(p.width*k),h=Math.floor(p.height*k),W0=p.width,mid=new Float32Array(3*w*p.height),out=new Uint8ClampedArray(4*w*h).fill(255);
  const span=(n,m)=>Array.from({length:m},(_,x)=>{const a=x/k,b=Math.min(n,(x+1)/k),l=[];for(let i=Math.floor(a);i<b;i++) l.push(i,(Math.min(i+1,b)-Math.max(i,a))/(b-a));return l;}),sx=span(W0,w),sy=span(p.height,h);
  for(let y=0;y<p.height;y++) for(let x=0;x<w;x++) {const l=sx[x],o=3*(y*w+x);for(let q=0;q<l.length;q+=2) for(let c=0;c<3;c++) mid[o+c]+=l[q+1]*p.data[4*(y*W0+l[q])+c];}
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) for(let c=0;c<3;c++) {let v=0;const l=sy[y];for(let q=0;q<l.length;q+=2) v+=l[q+1]*mid[3*(l[q]*w+x)+c];out[4*(y*w+x)+c]=v;}
  return {data:out,width:w,height:h,x0:p.x0,y0:p.y0,scale:k};
}
const turnedTall=(at,tall)=>{const b=turnedWindow(at,W,H,tall);return Math.floor((b.y1-b.y0)*b.scale);};
const views=lm.frames.map((f,i)=>{
  if(!f) return null;
  // What pose.js refuses while filming: a face cut off by the edge, or too small.
  const xs=f.slice(0,468).map(p=>p[0]),ys=f.slice(0,468).map(p=>p[1]), tall=Math.max(...ys)-Math.min(...ys);
  if(Math.min(...xs,...ys)<.018 || Math.max(...xs,...ys)>.982 || tall*H<.15*Math.max(W,H)) return null;
  const landmarks=f.map(([x,y])=>({x,y})), pose=estimatePose(prepared,landmarks,W,H);
  return pose && {i,time:1000*i/fps,...pose,landmarks,width:W,height:H,role:"capture"};
}).filter(Boolean);
let picked, beyond=[], plan=DENSE;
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
  plan=o.fast?FAST:o.finest?FINEST:o.fullest?FULLEST:DENSE;const every=Math.max(1,Math.round(fps/Number(o.look||(o.fast?7:15)))), looks=views.filter(v=>v.i%every===0), at=new Map(looks.map(v=>[v.i,v]));
  const all=Array.from({length:lm.frames.length},(_,i)=>i).filter(i=>i%every===0);let last=null;
  const sweep=createSweep(plan), W0=240,H0=288, guide=o.guide ? createGuide() : null;let ended=null;
  await watch(o.only ? looks.map(v=>v.i) : all,(i,rgba)=>{
    const lost=!at.has(i), v=at.get(i) ?? last;if(!v) return;
    // The page's own sharpness measure, on its 240 x 288 tile (nearest samples here, the canvas's filter there).
    const x=v.landmarks.slice(0,468).map(p=>p.x*W),y=v.landmarks.slice(0,468).map(p=>p.y*H);
    const l=Math.min(...x),t=Math.min(...y),w=Math.max(...x)-l,h=Math.max(...y)-t,tile=new Uint8Array(4*W0*H0);
    for(let r=0;r<H0;r++) for(let c=0;c<W0;c++) {
      const s=4*(Math.floor(t+(r+.5)*h/H0)*W+Math.floor(l+(c+.5)*w/W0));
      tile.set(rgba.subarray(s,s+4),4*(r*W0+c));
    }
    if(lost) {sweep.aside({i,time:1000*i/fps,sharpness:quality(tile).detail});return;}
    last=v;
    const seen={...v,ok:true,sharpness:quality(tile).detail,face_box:[l/W,t/H,w/W,h/H]}, look=guide?.look(seen,W,H,v.time);
    if(!guide || look.keep) sweep.offer(guide ? {...seen,poor:look.poor} : seen);
    if((o.live || guide) && sweep.state().complete) {ended=v.time/1000;return false;}
  });
  picked=sweep.frames();beyond=sweep.beyond.frames();
  console.log(JSON.stringify({looks:looks.length,ended,poor:picked.filter(v=>v.poor).length,kept:picked.length,beyond:beyond.length,...sweep.state()}));
}
// What the page keeps of each view: the face, and from every few degrees the large pictures of its skin and of the hair's lines.
const byNumber=new Map(picked.map(v=>[v.i,v])), hasHeads=existsSync(dir+"/heads.json") && !o.stills && !o.one;
const large=key=>{const kept=[];for(const v of picked) if(!kept.some(k=>separation(k,v)<4.5)) kept.push(v);return new Set(plan[key] && !o.stills && !o.one ? kept : []);}, close=large("close"), lines=large("light");
await watch(picked.map(v=>v.i),(i,rgba)=>{
  const v=byNumber.get(i),box=faceWindow(v.landmarks,W,H,Infinity),head=hasHeads && headWindow(v.landmarks,W,H,Infinity);
  v.crop=cut(rgba,box,plan.tall);
  if(close.has(v) && v.crop.scale<.85) v.close=pack(cut(rgba,box,plan.close));
  if(plan.close) v.crop=pack(v.crop);
  if(head) {v.fine=cut(rgba,head,plan.head);if(lines.has(v) && v.fine.scale<.85) v.light=light(cut(rgba,head,plan.light));}
});
await watch(beyond.map(v=>v.i),(i,rgba)=>{
  const v=beyond.find(v=>v.i===i), at=v.after.landmarks, head=hasHeads && headWindow(at,W,H,Infinity);
  Object.assign(v,{width:W,height:H,role:"capture",crop:pack(cut(rgba,turnedWindow(at,W,H),turnedTall(at,plan.tall)))});
  if(head) {v.fine=cut(rgba,head,plan.head);if(plan.light && v.fine.scale<.85) v.light=light(cut(rgba,head,plan.light));}
});
const frames=picked.map(v=>({...v}));
if(hasHeads) {                                          // segment.py has been here: the hair, as the page does it
  const rows=read(dir+"/heads.json"),bin=openSync(dir+"/heads.bin");
  for(const f of spread(frames)) {
    const {at,width,height,x0,y0,scale}=rows[f.i],data=new Uint8Array(4*width*height);
    readSync(bin,data,0,data.length,at);
    const mask=Uint8Array.from({length:width*height},(_,i)=>data[4*i+3]);
    for(let i=3;i<data.length;i+=4) data[i]=255;
    f.head={picture:{data,width,height,x0,y0,scale},mask,fine:f.fine,...f.light && {light:f.light}};
  }
}
const file=n=>readFileSync(new URL("../../web/facefit/"+n,import.meta.url)), bytes=file("face_prior.bin");
// As the page's worker calls it; --plain is what a browser without SIMD does, and without the learned faces.
const more=o.plain ? {} : {kernel:await loadKernel(file("kernel.wasm")),prior:readPrior(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))};
const {dense,texture,relief,hair,head,stats}=await reconstruct({model,weights,frames,beyond,usePrior:false,relief:1024,strands:20000,...more});
const name=o.one?"one":o.plain?"plain":o.stills?"stills"+o.stills:o.fast?"fast":o.finest?"finest":o.fullest?"fullest":o.guide?"guided":o.live?"live":"video";
writeFileSync(`${dir}/${name}.json`,JSON.stringify({positions:dense.positions,triangles:dense.triangles,uvs:dense.uvs}));
execFileSync("ffmpeg",["-y","-loglevel","error","-f","rawvideo","-pix_fmt","rgba","-s","1024x1024","-i","-",`${dir}/${name}.png`],{input:Buffer.from(texture.pixels)});
if(relief) execFileSync("ffmpeg",["-y","-loglevel","error","-f","rawvideo","-pix_fmt","rgba","-s",relief.width+"x"+relief.height,"-i","-",`${dir}/${name}_relief.png`],{input:Buffer.from(relief.pixels),maxBuffer:2**28});
if(hair?.strands) for(const [k,v] of Object.entries(hair.strands)) if(["points","colors","starts","seen"].includes(k)) {
  mkdirSync(`${dir}/${name}_strands`,{recursive:true});writeFileSync(`${dir}/${name}_strands/s_${k}`,Buffer.from(v.buffer,v.byteOffset,v.byteLength));
}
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
