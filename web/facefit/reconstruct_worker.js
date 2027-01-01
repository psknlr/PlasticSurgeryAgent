// Runs one reconstruction away from the page. Messages stay between this page and its own workers. It says when it is
// ready: only then does the page hand over the pictures, which move here and are not copied.
import {reconstruct} from "./reconstruct.js?v=front1";
import {lookOf} from "./relief.js?v=front1";
import {buffersOf} from "./compact.js?v=front1";
import {growStrands} from "./strands.js?v=front1";
import {loadKernel} from "./kernel.js?v=front1";
import {loadPrior} from "./prior.js?v=front1";
import {assign,helper} from "./handover.js?v=front1";

const hand=(message,buffers)=>self.postMessage(message,[...new Set(buffers.filter(Boolean))]);
// Of a head's picture the colours need to know where the hair is; its pixels stay here, for the hair.
const outline=head=>head && {mask:head.mask,picture:{...head.picture,data:null}};
self.onmessage=async({data:{job,skin,size,hairs}})=>{
  try {
    if(skin) {const look=lookOf(skin,size);hand({result:look},[look.texture.pixels.buffer,look.texture.seen.buffer,look.relief?.pixels.buffer]);return;}
    if(hairs) {const strands=growStrands(hairs);hand({result:strands},[strands.points.buffer,strands.colors.buffer]);return;}
    const [kernel,prior]=await Promise.all([loadKernel(),loadPrior()]);
    // Four cores or more, and room for it: the colours in a second worker, whose pictures of the face are needed nowhere else by then.
    const aside=!job.lean && navigator.hardwareConcurrency>=4 ? (skin,size,onBegun)=>{
      const bare={...skin,cams:skin.cams.map(c=>({...c,of:null,frame:{...c.frame,head:outline(c.frame.head)}}))};
      return assign(helper(),{skin:bare,size},bare.cams.flatMap(c=>[...buffersOf(c.frame.crop),...buffersOf(c.frame.close)]),()=>lookOf(bare,size),undefined,{onBegun,patience:4000});
    } : null;
    // And the single hairs in a third, while the ears and neck are measured here.
    const comb=aside && ((task,buffers,onBegun)=>assign(helper(),{hairs:task},buffers,()=>growStrands(task),undefined,{onBegun,patience:4000}));
    const result=await reconstruct({...job,kernel,prior,spend:true},text=>self.postMessage({progress:text}),aside,comb);
    const {texture,dressed,relief,hair,head}=result;
    hand({result},[texture.pixels.buffer,texture.seen.buffer,dressed?.pixels.buffer,relief?.pixels.buffer,hair?.atlas.pixels.buffer,hair?.strands?.points.buffer,hair?.strands?.colors.buffer,head?.positions.buffer,head?.map?.pixels.buffer]);
  } catch(e) {self.postMessage({error:e?.message || "处理失败，请检查可用内存。"});}
};
self.postMessage({ready:true});
