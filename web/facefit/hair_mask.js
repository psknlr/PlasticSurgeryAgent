// Which pixels of a head are hair: MediaPipe's hair segmenter, on the device, from the files this site serves.
import {spread} from "./hair.js?v=front1";
import {smaller} from "./crop.js?v=front1";
import {unpack} from "./compact.js?v=front1";

export const ENOUGH=12;                                // fewer views than this cannot outline a head of hair
const asset=name=>new URL(name,import.meta.url).href;
const open=async()=>{
  const {FilesetResolver,ImageSegmenter}=await import("./vision_bundle.mjs");
  return ImageSegmenter.createFromOptions(await FilesetResolver.forVisionTasks(asset("./wasm")),{
    baseOptions:{modelAssetPath:asset("./hair_segmenter.tflite"),delegate:"CPU"},
    runningMode:"IMAGE",outputConfidenceMasks:true,outputCategoryMask:false});
};

// Of the views past the last landmarks a few on either side, evenly in time.
const SIDE=8;
const sides=able=>[1,-1].flatMap(side=>able.filter(f=>f.side===side).sort((a,b)=>a.time-b.time).filter((_,k,l)=>Math.floor(k*SIDE/l.length)!==Math.floor((k-1)*SIDE/l.length)));

// Hair as a phone shows it, every strand sharpened, throws the model off: of black hair that shines, of fair and of gray hair it then finds scraps. It is
// asked twice, the second time with the strands run together, and what either finds is hair.
const ROUND=3;                                         // pixels either side, twice over, in a picture about 420 tall
export function softened({data,width,height}) {
  let from=Float32Array.from(data), to=new Float32Array(data.length);const wide=2*ROUND+1;
  for(let r=0;r<2;r++) for(const [n,m,step,next] of [[height,width,4,4*width],[width,height,4*width,4]]) {
    for(let a=0;a<n;a++) for(let c=0;c<3;c++) {
      const at=k=>a*next+c+step*(k<0 ? -k-1 : k>=m ? 2*m-k-1 : k);let s=0;
      for(let k=-ROUND;k<=ROUND;k++) s+=from[at(k)];
      for(let k=0;k<m;k++) {to[at(k)]=s/wide;s+=from[at(k+ROUND+1)]-from[at(k-ROUND)];}
    }
    [from,to]=[to,from];
  }
  const out=new Uint8ClampedArray(from.length);for(let o=0;o<out.length;o+=4) {out[o]=from[o];out[o+1]=from[o+1];out[o+2]=from[o+2];out[o+3]=255;}
  return {data:out,width,height};
}

/** Give some thirty of the frames, evenly spread, a `head` {picture (small), mask, fine (as it was taken), light (larger, only how light it is)}; drop the pictures of the others. Without
 * the model, or with too few views, no frame has one and the face is built without hair. */
export async function findHair(frames,progress=()=>{},load=open) {
  const able=frames.filter(f=>f.picture), near=able.filter(f=>Number.isFinite(f.yaw)), chosen=near.length>=ENOUGH ? [...spread(near),...sides(able)] : [];
  let segmenter;
  try {
    if(chosen.length) {
      progress("正在识别头发…");
      segmenter=await load();
      for(const [i,f] of chosen.entries()) {
        const picture=smaller(unpack(f.picture)), {data,width,height}=picture;
        const ask=pixels=>{
          const {confidenceMasks}=segmenter.segment(new ImageData(pixels,width,height)), last=confidenceMasks.at(-1);
          const mask=Uint8Array.from(last.getAsFloat32Array(),v=>Math.max(0,Math.min(255,Math.round(255*v))));
          confidenceMasks.forEach(m=>m.close());return mask;
        };
        const mask=ask(data), soft=ask(softened(picture).data);
        if(mask.length!==width*height) throw Error("mask size");
        for(let k=0;k<mask.length;k++) if(soft[k]>mask[k]) mask[k]=soft[k];
        f.head={picture,mask,fine:f.picture,...f.light && {light:f.light}};
        if(i%4===3) {
          progress("正在识别头发 · "+Math.round(100*(i+1)/chosen.length)+"%");
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
    }
  } catch {for(const f of frames) delete f.head;}
  finally {
    try {segmenter?.close();} catch { /* Already gone. */ }
    for(const f of frames) {delete f.picture;delete f.light;}
  }
  return frames;
}
