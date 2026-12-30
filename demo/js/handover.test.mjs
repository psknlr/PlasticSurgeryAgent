// Work given to a worker: pictures move only to one that has said it is there, and one that never starts costs nothing.
import {test} from "node:test";
import assert from "node:assert/strict";
import {assign,helper} from "../../web/facefit/handover.js";

const worker=behave=>({ended:false,sent:[],postMessage(task,moved){this.sent.push([task,moved]);behave.work?.(this);},terminate(){this.ended=true;},start(){queueMicrotask(()=>behave.start?.(this));return this;}});

test("the pictures are handed over once the worker is ready, each buffer once, and the worker is let go",async()=>{
  const a=new ArrayBuffer(8), w=worker({start:w=>w.onmessage({data:{ready:true}}),work:w=>{w.onmessage({data:{progress:"half"}});w.onmessage({data:{result:42}});}}).start(), heard=[];
  assert.equal(await assign(w,{job:1},[a,undefined,a],()=>assert.fail("done here as well"),m=>heard.push(m)),42);
  assert.deepEqual(w.sent,[[{job:1},[a]]]);
  assert.deepEqual([heard,w.ended],[["half"],true]);
});
test("whoever asked learns when the worker has the task, before its answer",async()=>{
  const heard=[], w=worker({start:w=>w.onmessage({data:{ready:true}}),work:w=>queueMicrotask(()=>w.onmessage({data:{result:heard.slice()}}))}).start();
  assert.deepEqual(await assign(w,{},[],()=>assert.fail(),undefined,{onBegun:()=>heard.push("begun")}),["begun"]);
});
test("a worker that cannot start leaves the pictures and the work here",async()=>{
  const w=worker({start:w=>w.onerror({})}).start();
  assert.equal(await assign(w,{},[new ArrayBuffer(8)],()=>"here"),"here");
  assert.deepEqual([w.sent.length,w.ended],[0,true]);
  assert.equal(await assign(null,{},[],()=>"here"),"here");
  assert.equal(helper(),null,"and there are none in this place");
});
test("once the pictures have moved a failure is said, not repeated without them",async()=>{
  for(const work of [w=>w.onerror({}),w=>w.onmessage({data:{error:"内存不足"}})])
    await assert.rejects(assign(worker({start:w=>w.onmessage({data:{ready:true}}),work}).start(),{},[],()=>"here"),/内存/);
});
