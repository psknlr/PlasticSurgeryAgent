import { test } from "node:test";
import assert from "node:assert/strict";
import { targets, nearest, evaluate, separation } from "../../web/facefit/policy.js";
import { captureArchive, crc32 } from "../../web/facefit/archive.js";

test("quick fitting requires a front and both obliques, without consuming check frames",()=>{
  const front=targets("quick").slice(0,3);
  assert.equal(evaluate("quick",front).ready,true);
  assert.equal(evaluate("quick",front).exportReady,false);
  for(const id of front.map(t=>t.id)){
    assert.equal(evaluate("quick",front.map(t=>t.id===id?{...t,role:"holdout"}:t)).ready,false);
  }
});

test("automatic assignment never uses or overwrites the independent photographs",()=>{
  const plan=targets("full"), used=new Map(plan.slice(0,36).map(t=>[t.id,t]));
  for(const t of plan) assert.equal(nearest(plan,used,t),undefined);
  assert.ok(Math.abs(separation(plan[0],plan[0]))<1e-5);
  const t=plan[5];
  used.delete(t.id);
  assert.equal(nearest(plan,used,t).id,t.id);
});

test("archive gate requires three checks, low views, angular coverage and relative sharpness",()=>{
  const plan=targets("full").map(t=>({...t,focus:100}));
  assert.equal(evaluate("full",plan).exportReady,true);
  for(const missing of plan.slice(-3)){
    assert.equal(evaluate("full",plan.filter(t=>t!==missing)).exportReady,false);
  }
  const noLow=plan.filter(t=>!(t.ring==="low" && t.yaw>0 && t.yaw<38));
  assert.equal(evaluate("full",noLow).exportReady,false);
  assert.equal(evaluate("full",plan.slice(4)).exportReady,false);
  plan.at(-1).focus=59;
  assert.equal(evaluate("full",plan).exportReady,false);
});

test("ZIP CRC-32, file role, hash, safe names and camera metadata",async()=>{
  const b=new TextEncoder().encode("123456789");
  assert.equal(crc32(b),0xcbf43926);
  const rows=targets("full").map(t=>({...t,blob:new Blob([b]),width:1512,height:2016}));
  const zip=await captureArchive(rows,"2026-12-15T00:00:00Z");
  const bytes=new Uint8Array(await zip.arrayBuffer()),v=new DataView(bytes.buffer);
  const eocd=bytes.length-22;
  assert.equal(v.getUint32(eocd,true),0x06054b50);
  assert.equal(v.getUint16(eocd+10,true),40);
  let p=v.getUint32(eocd+16,true),manifest;
  const decode=(start,len)=>new TextDecoder().decode(bytes.slice(start,start+len));
  for(let i=0;i<40;i++){
    const offset=v.getUint32(p+42,true),len=v.getUint16(p+28,true);
    assert.equal(v.getUint32(p,true),0x02014b50);
    assert.equal(v.getUint32(offset,true),0x04034b50);
    const filename=decode(p+46,len);
    assert.equal(filename,decode(offset+30,len));
    if(filename==="manifest.json") manifest=JSON.parse(decode(offset+30+len,v.getUint32(p+20,true)));
    p+=46+len;
  }
  assert.equal(p,eocd);
  assert.deepEqual(manifest.device,{width:1512,height:2016});
  assert.equal(manifest.frames[0].sha256,"15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225");
  assert.deepEqual(manifest.frames.filter(t=>t.role==="holdout").map(t=>t.holdout_view),["front","oblique","side"]);
  await assert.rejects(captureArchive([{...rows[0],id:"../photo"}],"x"),/机位/);
});

test("low-profile hints follow estimated pose, exclude checks and never grant scale or veto export",()=>{
  const all=targets("full");
  const partial=all.filter(t=>t.id!=="low-12");
  const advice=rows=>evaluate("full",rows).profiles.map(p=>p.id);
  assert.deepEqual(advice(all),[]);
  assert.deepEqual(advice(partial),["low-12"]);
  assert.equal(evaluate("full",partial).exportReady,true);
  const variants=all.map(t=>t.id==="low-01"?{...t,yaw:-69}:t.id==="low-12"?{...t,pitch:0}:t);
  assert.deepEqual(advice([...variants,{ring:"low",role:"holdout",yaw:-78,pitch:-16}]),["low-01","low-12"]);
  assert.deepEqual(evaluate("quick",[]).profiles,[]);
});
