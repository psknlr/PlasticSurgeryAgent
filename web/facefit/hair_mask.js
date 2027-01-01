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
        const {confidenceMasks}=segmenter.segment(new ImageData(data,width,height)), last=confidenceMasks.at(-1);
        const mask=Uint8Array.from(last.getAsFloat32Array(),v=>Math.max(0,Math.min(255,Math.round(255*v))));
        confidenceMasks.forEach(m=>m.close());
        if(mask.length!==width*height) throw Error("mask size");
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
