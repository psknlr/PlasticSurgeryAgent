// The part of a photograph or video frame that holds the face, as pixels in memory. A face taller than LIMIT is
// reduced to it: finer skin than that costs time and memory and moves the surface by less than its own noise.
import {headWindow} from "./hair.js?v=clean1";
const LIMIT=960;

/** Where to cut: the landmarks' box and a margin, in photograph pixels, with the scale to keep it at. */
export function faceWindow(landmarks,width,height,limit=LIMIT) {
  let l=1,t=1,r=0,b=0;
  for(let i=0;i<468;i++) {
    const {x,y}=landmarks[i];
    if(x<l) l=x; if(x>r) r=x; if(y<t) t=y; if(y>b) b=y;
  }
  const margin=.08*Math.max((r-l)*width,(b-t)*height);
  const x0=Math.max(0,Math.floor(l*width-margin)),y0=Math.max(0,Math.floor(t*height-margin));
  const x1=Math.min(width,Math.ceil(r*width+margin)),y1=Math.min(height,Math.ceil(b*height+margin));
  if(!(x1-x0>=32 && y1-y0>=32)) return null;
  const scale=Math.min(1,limit/(y1-y0));
  return {x0,y0,x1,y1,scale};
}

let canvas;
function cut(source,{x0,y0,x1,y1,scale}) {
  const w=Math.floor((x1-x0)*scale),h=Math.floor((y1-y0)*scale);
  canvas??=document.createElement("canvas");
  if(canvas.width<w || canvas.height<h) {canvas.width=Math.max(w,canvas.width);canvas.height=Math.max(h,canvas.height);}
  const g=canvas.getContext("2d",{willReadFrequently:true});
  g.imageSmoothingQuality="high";
  g.drawImage(source,x0,y0,w/scale,h/scale,0,0,w,h);
  return {data:g.getImageData(0,0,w,h).data,width:w,height:h,x0,y0,scale};
}
/** Copy the face out of anything drawable (a video element, an image bitmap). */
export function cutFace(source,landmarks,width,height,limit) {
  const box=faceWindow(landmarks,width,height,limit);
  return box && cut(source,box);
}
/** The whole head and its hair, small: hair is found by its outline, not by its detail. */
export function cutHead(source,landmarks,width,height) {
  const box=headWindow(landmarks,width,height);
  return box && cut(source,box);
}
export function releaseCanvas() {
  if(canvas) canvas.width=canvas.height=0;
  canvas=undefined;
}
