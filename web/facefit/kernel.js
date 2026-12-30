// The matching's inner loops in WebAssembly with SIMD (tools/kernel/kernel.c), several times as fast as the same loops
// in JavaScript. A browser that cannot run it, or a copy that fails to load, leaves the plain loops to do the work.
let module;
/** Compiles kernel.wasm once: from `bytes` (Node), or from beside this file. Resolves to null where it cannot run. */
export async function loadKernel(bytes=null) {
  try {
    if(!module) {
      if(!bytes) {
        const r=await fetch(new URL("./kernel.wasm?v=guide1",import.meta.url),{mode:"same-origin",redirect:"error",credentials:"omit"});
        if(!r.ok) return null;
        bytes=await r.arrayBuffer();
      }
      module=await WebAssembly.compile(bytes);
    }
    return module;
  } catch {return null;}
}

/** An instance to work with, or null. What it holds stays until the instance is let go: `room` gives an address once and
 * for all, `array` a named array as large as was ever asked for. Either may move the memory, so take views last. */
export function startKernel(module) {
  if(!module) return null;
  try {
    const page=65536, memory=new WebAssembly.Memory({initial:16});
    const f=new WebAssembly.Instance(module,{env:{memory}}).exports, held=new Map(), answers=f.answers();
    let top=f.heap()+15&~15;
    const room=n=>{
      const at=top;top=top+n+15&~15;
      const short=top-memory.buffer.byteLength;
      if(short>0) memory.grow(Math.ceil(Math.max(short,memory.buffer.byteLength/8)/page));
      return at;
    };
    const array=(name,Type,n)=>{
      let h=held.get(name);
      if(!h || h.bytes<n*Type.BYTES_PER_ELEMENT) held.set(name,h={bytes:n*Type.BYTES_PER_ELEMENT,at:room(n*Type.BYTES_PER_ELEMENT)});
      return new Type(memory.buffer,h.at,n);
    };
    let last=null;
    const answer=()=>last?.length ? last : last=new Float64Array(memory.buffer,answers,8);   // a moved memory empties the view
    return {...f,room,array,answer};
  } catch {return null;}
}
