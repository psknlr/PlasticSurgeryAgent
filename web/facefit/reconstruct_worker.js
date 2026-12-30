// Runs one reconstruction away from the page. Messages stay between this page and its own worker.
import {reconstruct} from "./reconstruct.js?v=quiet1";
self.onmessage=async({data})=>{
  try {
    const result=await reconstruct(data,text=>self.postMessage({progress:text}));
    const {texture,hair,head}=result;
    self.postMessage({result},[texture.pixels.buffer,texture.seen.buffer,...hair?[hair.atlas.pixels.buffer]:[],...head?[head.positions.buffer]:[]]);
  } catch(e) {self.postMessage({error:e?.message || "处理失败，请检查可用内存。"});}
};
