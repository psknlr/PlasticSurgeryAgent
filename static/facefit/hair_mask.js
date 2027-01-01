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
// asked twice, the second time with the strands run together. Without them a smooth cheek in shadow passes for hair too: what only the second answer calls
// hair counts as far as strands are to be seen there.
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

/** How much of it is strands, 0 to 1 a pixel: how far a picture differs from its softened self, next to how light it is there. */
export function stranded({data,width,height},{data:soft}) {
  const n=width*height, light=(a,o)=>.3*a[o]+.59*a[o+1]+.11*a[o+2];let e={data:new Uint8ClampedArray(4*n),width,height};
  for(let o=0;o<4*n;o+=4) {const l=light(soft,o);e.data[o]=400*Math.abs(light(data,o)-l)/(l+12);}
  for(let r=0;r<2;r++) e=softened(e);
  return Float32Array.from({length:n},(_,i)=>{const t=Math.max(0,Math.min(1,(e.data[4*i]/400-.030)/.022));return t*t*(3-2*t);});
}

/** In place: a smooth spot of the second answer's hair with hair all round it, as in deep black hair, is hair too. */
export function filled(mask,soft,width) {
  const n=mask.length, out=new Uint8Array(n), open=[];
  const go=k=>{if(!out[k] && mask[k]<128) {out[k]=1;open.push(k);}};
  for(let k=0;k<n;k++) if(soft[k]<90) go(k);
  while(open.length) {const k=open.pop(),x=k%width;if(x>0) go(k-1);if(x<width-1) go(k+1);if(k>=width) go(k-width);if(k<n-width) go(k+width);}
  for(let k=0;k<n;k++) if(!out[k] && soft[k]>mask[k]) mask[k]=soft[k];
  return mask;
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
        const calm=softened(picture), mask=ask(data), soft=ask(calm.data), strands=stranded(picture,calm);
        if(mask.length!==width*height) throw Error("mask size");
        for(let k=0;k<mask.length;k++) if(soft[k]>mask[k]) mask[k]+=strands[k]*(soft[k]-mask[k]);
        filled(mask,soft,width);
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
