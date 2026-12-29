// Runs one reconstruction away from the page. Messages stay between this page and its own worker.
import {reconstruct} from "./reconstruct.js?v=dense1";
self.onmessage=async({data})=>{
  try {
    const result=await reconstruct(data,text=>self.postMessage({progress:text}));
    self.postMessage({result},[result.texture.pixels.buffer,result.texture.seen.buffer]);
  } catch(e) {self.postMessage({error:e?.message || "处理失败，请检查可用内存。"});}
};
