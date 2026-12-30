// Work handed to a worker with its pictures. They move instead of being copied, which would need their room twice; so
// they are handed over only once the worker has said that it is there, and a worker that never starts costs nothing.
export const helper=()=>{
  try {return new Worker(new URL("./reconstruct_worker.js?v=guide1",import.meta.url),{type:"module"});} catch {return null;}
};
const PATIENCE=20000;
/** Resolves to the worker's result, or to here()'s when it does not start. onBegun is called once the worker has the task:
 * whoever goes on to work without a break has to wait for that, or the worker's word that it is ready is never heard. */
export async function assign(worker,task,buffers,here,onProgress=()=>{},{onBegun=()=>{},patience=PATIENCE}={}) {
  if(!worker) return here();
  let timer;
  try {
    const answer=await new Promise((resolve,reject)=>{
      let begun=false;
      timer=setTimeout(()=>{if(!begun) resolve(null);},patience);
      worker.onmessage=({data})=>{
        if(data.ready) {if(begun) return;begun=true;worker.postMessage(task,[...new Set(buffers.filter(Boolean))]);onBegun();}
        else if(data.progress) onProgress(data.progress);
        else if(data.error) reject(Error(data.error));
        else resolve(data);
      };
      worker.onerror=event=>{event.preventDefault?.();if(begun) reject(Error("处理失败，请检查可用内存。"));else resolve(null);};
    });
    return answer ? answer.result : await here();
  } finally {clearTimeout(timer);worker.terminate();}
}
