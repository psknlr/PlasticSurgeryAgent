// Pictures kept small. A camera's own video holds light at every pixel and colour at every fourth, so a picture taken from it loses nothing
// by being kept that way, in three eighths of the room. Dozens of large ones then fit a phone. Pure, on typed arrays.
const byte=v=>v<0 ? 0 : v>255 ? 255 : v+.5|0;

/** {data (RGBA), width, height, ...} to {luma, chroma, width, height, ...}. */
export function pack({data,width:w,height:h,...rest}) {
  const luma=new Uint8Array(w*h),W=w+1>>1,H=h+1>>1,chroma=new Uint8Array(2*W*H);
  for(let i=0,o=0;i<luma.length;i++,o+=4) luma[i]=.299*data[o]+.587*data[o+1]+.114*data[o+2]+.5;
  for(let y=0,c=0;y<H;y++) for(let x=0;x<W;x++,c+=2) {
    const l=2*x,r=Math.min(l+1,w-1),t=2*y*w,b=Math.min(2*y+1,h-1)*w;let R=0,G=0,B=0;
    for(const i of [t+l,t+r,b+l,b+r]) {R+=data[4*i];G+=data[4*i+1];B+=data[4*i+2];}
    chroma[c]=byte(128+(-.168736*R-.331264*G+.5*B)/4);chroma[c+1]=byte(128+(.5*R-.418688*G-.081312*B)/4);
  }
  return {luma,chroma,width:w,height:h,...rest};
}
/** Its colours at half the size, red, green and blue: what is matched of them. */
export function halfColour({luma,chroma,width:w,height:h,x0,y0,scale}) {
  const W=w>>1,H=h>>1,wide=w+1>>1,data=new Uint8ClampedArray(3*W*H);
  for(let y=0,j=0;y<H;y++) for(let x=0,i=2*y*w,c=2*y*wide;x<W;x++,i+=2,c+=2,j+=3) {
    const l=(luma[i]+luma[i+1]+luma[i+w]+luma[i+w+1])/4,u=chroma[c]-128,v=chroma[c+1]-128;
    data[j]=l+1.402*v;data[j+1]=l-.344136*u-.714136*v;data[j+2]=l+1.772*u;
  }
  return {width:W,height:H,x0,y0,scale:scale/2,data};
}
/** A picture as RGBA again, whichever way it was kept. */
export function unpack(picture) {
  if(!picture.luma) return picture;
  const {luma,chroma,width:w,height:h,...rest}=picture,data=new Uint8ClampedArray(4*w*h),W=w+1>>1;
  for(let y=0,i=0,o=0;y<h;y++) for(let x=0;x<w;x++,i++,o+=4) {
    const c=2*((y>>1)*W+(x>>1)),u=chroma ? chroma[c]-128 : 0,v=chroma ? chroma[c+1]-128 : 0,l=luma[i];
    data[o]=l+1.402*v;data[o+1]=l-.344136*u-.714136*v;data[o+2]=l+1.772*u;data[o+3]=255;
  }
  return {data,width:w,height:h,...rest};
}
/** Only how light it is: what the direction of hair is read from. */
export function light({data,width,height,...rest}) {
  const luma=new Uint8Array(width*height);for(let i=0,o=0;i<luma.length;i++,o+=4) luma[i]=.299*data[o]+.587*data[o+1]+.114*data[o+2]+.5;
  return {luma,width,height,...rest};
}
export const buffersOf=picture=>picture ? [picture.data?.buffer,picture.luma?.buffer,picture.chroma?.buffer] : [];
