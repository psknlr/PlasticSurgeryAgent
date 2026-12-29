// Hair from outlines, on a head drawn here: an egg of hair of known size round the template's face. No assets.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {growHair,headWindow,spread,surfaceNets,facing} from "../../web/facefit/hair.js";
import {hierarchy,refineTo,flat} from "../../web/facefit/surface.js";
import {encodeFace} from "../../web/facefit/fit.js";
import {parseTwinGlb} from "../../plasticraft/api/static/js/twin_evidence.js";

const model=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
const levels=hierarchy(model.triangles), face={positions:refineTo(levels,flat(model.positions),0,1),triangles:levels[1].triangles};
const W=300,H=400,F=420,far=60;
// The hair: a ball about the skull with everything below the brow in front taken out, brown on grey.
const C=[0,5,-5.6],R=[10.6,12.8,13.1];
const inBall=(x,y,z)=>((x-C[0])/R[0])**2+((y-C[1])/R[1])**2+((z-C[2])/R[2])**2<1 && !(y<7.5 && z>-3.5) && y>-6;
function look(yaw,pitch,bald=false) {
  const [a,b]=[yaw,pitch].map(v=>v*Math.PI/180), view=[Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)];
  const right=[Math.cos(a),0,-Math.sin(a)], up=[view[1]*right[2]-view[2]*right[1],view[2]*right[0]-view[0]*right[2],view[0]*right[1]-view[1]*right[0]];
  const data=new Uint8ClampedArray(4*W*H).fill(255), mask=new Uint8Array(W*H), eye=view.map(v=>far*v);
  if(!bald) for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
    const u=(x+.5-W/2)/F,v=(H/2-y-.5)/F, ray=[0,1,2].map(k=>u*right[k]+v*up[k]-view[k]);
    let hit=0;
    for(let s=far-22;s<far+26 && !hit;s+=.6) {
      const p=eye.map((e,k)=>e+s*ray[k]);
      if(inBall(...p)) hit=1;
      // The face and neck in front hide what is behind them.
      else if((p[0]/7.4)**2+((p[1]+.5)/9)**2+((p[2]+.5)/6.5)**2<1 || p[0]**2+(p[2]+7.5)**2<36 && p[1]<2) hit=2;
    }
    const i=y*W+x;
    data.set(hit===1?[90,60,40,255]:hit===2?[200,160,140,255]:[120,130,140,255],4*i);
    mask[i]=hit===1?255:0;
  }
  return {yaw,pitch,cam:{f:F,right,up,view,tx:0,ty:0,d:far,frame:{width:W,height:H}},picture:{data,width:W,height:H,x0:0,y0:0,scale:1},mask};
}
const ring=[];
for(let y=-70;y<=70;y+=7) ring.push([y,2*Math.sin(y)]);
for(const p of [-20,-13,13,20]) ring.push([0,p]);
const views=ring.map(a=>look(...a));

test("surface nets close a ball, facing out, at the level asked for",()=>{
  const n=[24,24,24],field=Float32Array.from({length:24**3},(_,i)=>{
    const x=i%24,y=Math.floor(i/24)%24,z=Math.floor(i/576);return Math.max(0,Math.min(1,.5+(8-Math.hypot(x-11.5,y-11.5,z-11.5))/2));});
  const {p,t}=surfaceNets(field,n), normal=facing(p,t), edges=new Map();
  for(let i=0;i<p.length;i+=3) {
    const v=[p[i]-11.5,p[i+1]-11.5,p[i+2]-11.5],r=Math.hypot(...v);
    assert.ok(Math.abs(r-8)<.35,String(r));
    assert.ok((v[0]*normal[i]+v[1]*normal[i+1]+v[2]*normal[i+2])/r>.8,"outwards");
  }
  for(let q=0;q<t.length;q+=3) for(let a=0;a<3;a++) {const e=[t[q+a],t[q+(a+1)%3]].sort((x,y)=>x-y).join();edges.set(e,(edges.get(e)||0)+1);}
  assert.ok([...edges.values()].every(c=>c===2),"no hole");
});

test("outlines give back the hair they were drawn from, painted in its colour, and the back is marked as a guess",()=>{
  const hair=growHair(face,views);
  assert.ok(hair);
  const m=hair.positions.length/3;
  let off=0,count=0,back=0,backSeen=0;
  for(let i=0;i<m;i++) {
    const [x,y,z]=hair.positions.subarray(3*i,3*i+3), s=Math.hypot((x-C[0])/R[0],(y-C[1])/R[1],(z-C[2])/R[2]);
    if(hair.seen[i] && y>9) {off+=Math.abs(s-1)*12;count++;}
    if(z<-16 && Math.abs(x)<4) {back++;backSeen+=hair.seen[i];}
    assert.ok(z>-24 && z<14 && Math.abs(x)<16);
  }
  assert.ok(count>500 && off/count<.8,`${off/count} cm over ${count}`);
  assert.ok(back>50 && backSeen<.1*back,`${backSeen} of ${back}`);
  const {pixels,width,height}=hair.atlas;let brown=0;
  for(let i=0;i<m;i++) {
    const k=4*(Math.floor(hair.uvs[2*i+1]*height)*width+Math.floor(hair.uvs[2*i]*width));
    brown+=Math.abs(pixels[k]-90)+Math.abs(pixels[k+1]-60)<30;
  }
  assert.ok(brown>.93*m,`${brown} of ${m}: neither skin nor wall`);
  assert.ok(hair.triangles.every(i=>i<m) && hair.uvs.every(v=>v>=0&&v<=1));
});

test("one wrong mask is outvoted; a head without hair gives none",()=>{
  const wrong=views.map((v,i)=>i===6?{...v,mask:new Uint8Array(W*H)}:v), good=growHair(face,views), bad=growHair(face,wrong);
  assert.ok(Math.abs(bad.triangles.length/good.triangles.length-1)<.25);
  assert.equal(growHair(face,ring.slice(0,14).map(a=>look(...a,true))),null);
});

test("the head window holds the hair and stays in the picture; views are spread evenly",()=>{
  const marks=Array.from({length:478},(_,i)=>({x:i%2?.4:.6,y:i%3?.4:.6})), w=headWindow(marks,1080,1920);
  assert.ok(w.x0<=200 && w.x1>=880 && w.y0<500 && w.y1>1400 && (w.y1-w.y0)*w.scale<=420.01);
  const many=Array.from({length:81},(_,i)=>({yaw:i-40,pitch:0})), few=spread(many,9).map(v=>v.yaw).sort((a,b)=>a-b);
  assert.equal(few.length,9);
  assert.ok(few[0]===-40 && few.at(-1)===40 && few.slice(1).every((y,i)=>y-few[i]<=14));
});

test("the file carries hair as a second mesh in the face's units, and reads back",async()=>{
  const mesh={positions:model.positions,triangles:model.triangles,uvs:model.uvs}, jpg=new Uint8Array([255,216,255,217,0]);
  const hair={positions:Float32Array.from([0,9,0,1,9,0,0,10,0]),normals:Float32Array.from([0,1,0,0,1,0,0,1,0]),uvs:new Float32Array(6),
    triangles:Uint32Array.from([0,1,2]),seen:Uint8Array.from([1,0,1]),image:jpg};
  const texture={size:4,seen:new Uint8Array(16).fill(1),image:jpg,textureViews:3};
  const read=async h=>parseTwinGlb(await encodeFace(mesh,texture,{},h).arrayBuffer());
  const g=await read(hair), top=model.positions[10];
  assert.deepEqual(Array.from(g.hair.observed),[1,0,1]);
  const unit=(g.hair.positions[3]-g.hair.positions[0]);                  // one centimetre of the template
  assert.ok(Math.abs((g.hair.positions[1]-g.positions[31])-unit*(9-top[1]))<1e-5);
  assert.equal((await read(null)).hair,undefined);
});
