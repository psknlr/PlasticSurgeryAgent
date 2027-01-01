// The part of a photograph or video frame that holds the face, as pixels in memory. A face taller than LIMIT is
// reduced to it: finer skin than that costs time and memory and moves the surface by less than its own noise.
import {headWindow} from "./hair.js?v=front1";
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

/** The same for a head that has turned further since its landmarks were last found: all of it, with room to go on turning. As large as the face
 * would be in a picture `limit` high. */
export function turnedWindow(landmarks,width,height,limit=LIMIT) {
  let l=1,t=1,r=0,b=0;
  for(let i=0;i<468;i++) {const {x,y}=landmarks[i];if(x<l) l=x; if(x>r) r=x; if(y<t) t=y; if(y>b) b=y;}
  const s=(b-t)*height,cx=(l+r)/2*width;
  const x0=Math.max(0,Math.floor(cx-.8*s)),x1=Math.min(width,Math.ceil(cx+.8*s)),y0=Math.max(0,Math.floor(t*height-.2*s)),y1=Math.min(height,Math.ceil(b*height+.3*s));
  if(!(x1-x0>=64 && y1-y0>=64)) return null;
  return {x0,y0,x1,y1,scale:Math.min(1,limit/(1.16*s))};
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
export function cutTurned(source,landmarks,width,height,limit) {
  const box=turnedWindow(landmarks,width,height,limit);
  return box && cut(source,box);
}
/** The whole head and its hair. Hair is found by its outline, in a small copy; its strands and the ears are drawn from this. */
export function cutHead(source,landmarks,width,height,tall) {
  const box=headWindow(landmarks,width,height,tall);
  return box && cut(source,box);
}
/** A picture no taller than `tall`, each pixel the mean of those it covers. */
export function smaller(picture,tall=420) {
  const {data,width,height,x0,y0,scale}=picture, k=tall/height;
  if(k>=1) return picture;
  const w=Math.floor(width*k),h=Math.floor(height*k),out=new Uint8ClampedArray(4*w*h);
  for(let y=0,o=0;y<h;y++) for(let x=0;x<w;x++,o+=4) {
    const l=Math.floor(x/k),r=Math.max(l+1,Math.floor((x+1)/k)),t=Math.floor(y/k),b=Math.max(t+1,Math.floor((y+1)/k)),n=(r-l)*(b-t);
    for(let c=0;c<3;c++) {let s=0;for(let j=t;j<b;j++) for(let i=l;i<r;i++) s+=data[4*(j*width+i)+c];out[o+c]=s/n;}
    out[o+3]=255;
  }
  return {data:out,width:w,height:h,x0,y0,scale:scale*k};
}
export function releaseCanvas() {
  if(canvas) canvas.width=canvas.height=0;
  canvas=undefined;
}
