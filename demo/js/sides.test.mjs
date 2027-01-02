// Ears and a neck that differ from the plain head's, drawn here with a speckled skin from a dozen and a half sides, are
// found again. No assets.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {asMeasured,fitHead,head,headNote,makeBust,wholeHead} from "../../web/facefit/head.js";
import {measureSides,colourSides,agree,throat} from "../../web/facefit/sides.js";
import {refineBeside} from "../../web/facefit/photometric.js";
import {layout,paintSkin} from "../../web/facefit/side_skin.js";
import {depthMap,facing,lens} from "../../web/facefit/hair.js";
import {denseSurface} from "../../web/facefit/shape.js";

const model=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
const dense=denseSurface({positions:model.positions,triangles:model.triangles,uvs:model.uvs}), flat=model.positions.flat();
const face={positions:Float64Array.from(dense.positions.flat()),triangles:Uint32Array.from(dense.triangles.flat())};
const W=330,H=400,F=560,far=60, warp=fitHead(flat,face.positions), tone=()=>[.8,.62,.54];
const plain=makeBust(flat,warp,tone,{face}), {p,first}=head();
// The person: a neck 1 cm further forward and thicker, ears 0.8 cm further forward and a tenth taller.
const real=Float64Array.from(plain.positions);
const smooth=(a,b,v)=>{const t=Math.max(0,Math.min(1,(v-a)/(b-a)));return t*t*(3-2*t);};
for(let i=0;i<real.length/3;i++) {
  const [x,y,z]=[p[3*i],p[3*i+1],p[3*i+2]];
  if(i>=first) {real[3*i+1]+=.1*(y-1);real[3*i+2]+=.8;}
  else if(!plain.under[i]) {const w=smooth(-3.5,-7,y);real[3*i]+=w*.08*x;real[3*i+2]+=w*(1+.05*(z+7.5));}
}
const whole={positions:Float64Array.from([...face.positions,...real]),triangles:Uint32Array.from([...face.triangles,...plain.indices.map(i=>i+face.positions.length/3)])};
const speck=(x,y,z)=>{                                 // freckles of some millimetres, fixed to the skin
  let s=0;
  for(const [k,a] of [[1.9,1],[3.7,.8],[6.1,.6]]) s+=a*Math.sin(k*x+2.1*Math.sin(k*.7*y))*Math.sin(k*y+1.7*Math.sin(k*.8*z))*Math.sin(k*z+1.9*Math.sin(k*.6*x)+1);
  return s;
};
function look(yaw,pitch,covered=false) {
  const [a,b]=[yaw,pitch].map(v=>v*Math.PI/180), view=[Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)];
  const right=[Math.cos(a),0,-Math.sin(a)], up=[view[1]*right[2]-view[2]*right[1],view[2]*right[0]-view[0]*right[2],view[0]*right[1]-view[1]*right[0]];
  const v={yaw,pitch,cam:{f:F,right,up,view,tx:0,ty:0,d:far,frame:{width:W,height:H}},picture:{width:W,height:H,x0:0,y0:0,scale:1},mask:new Uint8Array(W*H)};
  const c=lens(v), depth=depthMap(c,whole.positions,whole.triangles,W,H,1).data, data=v.picture.data=new Uint8ClampedArray(4*W*H).fill(255);
  for(let y=0,i=0;y<H;y++) for(let x=0;x<W;x++,i++) {
    const d=depth[i];if(d===Infinity) {data.set([90,110,120],4*i);continue;}
    const e=(x-c.cx)/c.g*d,f=-(y-c.cy)/c.g*d, q=[0,1,2].map(k=>right[k]*e+up[k]*f+view[k]*(far-d)), s=28*speck(...q);
    // Hair over the upper half of the left ear.
    if(covered && q[0]>6.5 && q[1]>.4 && q[2]<-1.5) {data.set([60,45,35],4*i);v.mask[i]=255;}
    else data.set([195+s,150+.8*s,130+.7*s],4*i);
  }
  return v;
}
const turn=[];for(let y=-72;y<=72;y+=8) turn.push([y,1.5*Math.sin(y)]);
const texture={size:128,pixels:new Uint8ClampedArray(4*128*128).map((_,i)=>[205,158,138,255][i%4])};
const build=measure=>wholeHead({model:flat,positions:face.positions,uvs:dense.uvs.slice(0,468).flat(),triangles:face.triangles,texture,hair:null,measure});
// How far the drawn skin is from a head's corners, in cm: ears, and the front and sides of the neck.
const off=(h,pick)=>{
  let s=0,m=0;
  for(let i=0;i<real.length/3;i+=pick.step) if(pick(i)) {
    let best=9;
    for(let j=0;j<h.positions.length;j+=3) best=Math.min(best,(h.positions[j]-real[3*i])**2+(h.positions[j+1]-real[3*i+1])**2+(h.positions[j+2]-real[3*i+2])**2);
    s+=Math.sqrt(best);m++;
  }
  return s/m;
};
const kept=new Set(plain.indices);
const ears=Object.assign(i=>kept.has(i) && i>=first && Math.abs(p[3*i])>8.6,{step:7}), neck=Object.assign(i=>kept.has(i) && i<first && p[3*i+1]<-7.5 && p[3*i+1]>-13 && p[3*i+2]>-7,{step:7});

test("ears and neck come from the pictures, and what no picture shows stays an estimate",()=>{
  const views=turn.map(a=>look(...a)), before=build(null), after=build(measureSides(views,false));
  assert.deepEqual(before.measured,{left:false,right:false,neck:0});assert.ok(before.seen.every(v=>v===0));
  assert.ok(after.measured.left && after.measured.right && after.measured.neck>.5,JSON.stringify(after.measured));
  const was=[off(before,ears),off(before,neck)], is=[off(after,ears),off(after,neck)];
  assert.ok(is[0]<.22 && is[0]<.6*was[0],`ears ${was[0]} -> ${is[0]}`);
  assert.ok(is[1]<.25 && is[1]<.4*was[1],`neck ${was[1]} -> ${is[1]}`);
  assert.equal(after.seen.length,after.positions.length/3);assert.ok(after.seen.every(v=>v>=0 && v<=1));
  assert.ok(after.positions.every(Number.isFinite) && after.normals.every(Number.isFinite));
  // Under the face, where the two overlap, nothing has moved.
  assert.equal(before.positions.length,after.positions.length);
  let c=0;for(const i of kept) {if(plain.under[i]) for(let k=0;k<3;k++) assert.ok(Math.abs(after.positions[3*c+k]-before.positions[3*c+k])<1e-4);c++;}
  // The head that a hairstyle is tried on gets the same ears, and the hair goes along with them.
  const bust=makeBust(flat,warp,tone,{face}), way=asMeasured(bust,warp,after), at=[0,0,0], at0=[0,0,0];
  assert.ok(off({positions:bust.positions},ears)<.22);assert.equal(way.size,warp.size);
  way(9.3,1,-6,at);warp(9.3,1,-6,at0);assert.ok(at[2]-at0[2]>.3,"hair by the ear moves "+(at[2]-at0[2]));
  way(0,15,-6,at);warp(0,15,-6,at0);assert.ok(Math.hypot(at[0]-at0[0],at[1]-at0[1],at[2]-at0[2])<.02);
  assert.equal(asMeasured(bust,warp,{positions:new Float32Array(9),normals:new Float32Array(9)}),warp);
});

test("the line down the throat is drawn to its outline in the views from the side, and stays where none shows it",()=>{
  const line=[...kept].filter(i=>i<first && Math.abs(p[3*i])<.5 && p[3*i+1]<-10 && p[3*i+1]>-13.5 && p[3*i+2]>-3.5), n=plain.positions.length/3, free=Float32Array.from({length:n},(_,i)=>i<first && !plain.under[i] ? 1 : 0);
  const far=q=>line.reduce((s,i)=>s+Math.abs(q[3*i+2]-real[3*i+2]),0)/line.length, near=Float64Array.from(real,(v,i)=>v+.3*(plain.positions[i]-v)), start=()=>({positions:near.slice(),triangles:plain.all,first,free,held:new Float32Array(n)});
  const a=start(), share=throat(a,face,[-88,-82,-76,-70,70,76,82,88].map(y=>look(y,0)),warp.size);
  assert.ok(share>.3 && far(near)>.3 && far(a.positions)<.12,`${share}: ${far(near)} -> ${far(a.positions)}`);
  for(let i=0;i<n;i++) if(!free[i]) assert.equal(a.positions[3*i+2],near[3*i+2]);
  const b=start();assert.equal(throat(b,face,turn.filter(([y])=>Math.abs(y)<60).map(v=>look(...v)),warp.size),0);assert.deepEqual(b.positions,near);
});

test("what matching moves beside the face it moves in broad forms, and leaves no step where it ends",()=>{
  const n=plain.positions.length/3, all=plain.all, near=Float64Array.from(real,(v,i)=>v+.2*(plain.positions[i]-v)), free=Float32Array.from({length:n},(_,i)=>i<first && !plain.under[i] && p[3*i+1]<-8 ? 1 : 0);
  const {positions}=refineBeside({positions:near,triangles:all,free,first},turn.map(a=>look(...a)),warp.size), way=i=>[0,1,2].map(k=>positions[3*i+k]-near[3*i+k]);
  let step=0,most=0,ends=0;
  for(let q=0;q<all.length;q+=3) for(let e=0;e<3;e++) {const i=all[q+e],j=all[q+(e+1)%3];if(i>=first || j>=first) continue;const a=way(i),b=way(j);most=Math.max(most,Math.hypot(...a));const d=Math.hypot(...a.map((v,k)=>v-b[k]));step=Math.max(step,d);if(free[i]!==free[j]) ends=Math.max(ends,d);}
  assert.ok(most>.06,String(most));assert.ok(step<.07 && ends<.04,`${step}, ${ends} where it ends`);
});

test("the skin beside the face is painted with the marks the pictures show, and its picture folds round the head without a gap",()=>{
  const L=layout();
  assert.ok(L.uvs.every(v=>v>=0 && v<=1) && L.from.every(i=>i<p.length/3));
  for(let i=0;i<p.length/3;i++) assert.equal(L.from[i],i,"the head's own corners come first");
  const views=[...turn,[-84,0],[84,0]].map(a=>look(...a)), h=wholeHead({model:flat,positions:face.positions,uvs:dense.uvs.slice(0,468).flat(),triangles:face.triangles,texture,hair:null,
    measure:measureSides(views,false),colour:colourSides(views),paint:paintSkin(views)});
  const {map,places,corners}=h, n=h.positions.length/3;
  assert.equal(places.length,2*n);assert.equal(h.seen.length,n);assert.equal(h.colors.length,3*corners);assert.ok(corners<n && h.triangles.every(i=>i<n));
  assert.ok(map.seen.beside>.35 && map.seen.ears>.5,JSON.stringify(map.seen));
  // Jaw and upper neck: what the picture says at a corner against the speckles drawn there.
  const a=[],b=[];
  for(let i=0;i<corners;i++) {
    const [x,y,z]=h.positions.subarray(3*i,3*i+3);if(!(Math.abs(x)>4 && y<-3.5 && y>-9 && z>-5)) continue;
    const o=4*(Math.floor(places[2*i+1]*map.height)*map.width+Math.floor(places[2*i]*map.width));a.push(map.pixels[o+1]);b.push(speck(x,y,z));
  }
  const mean=l=>l.reduce((s,v)=>s+v,0)/l.length, A=mean(a),B=mean(b), cov=mean(a.map((v,i)=>(v-A)*(b[i]-B))), r=cov/Math.sqrt(mean(a.map(v=>(v-A)**2))*mean(b.map(v=>(v-B)**2)));
  assert.ok(a.length>100 && r>.5,`marks ${r} over ${a.length}`);
  // A style can still be tried on: the doubled corners do not count.
  const bust=makeBust(flat,warp,tone,{face});assert.notEqual(asMeasured(bust,warp,h),warp);assert.ok(bust.own.every(Number.isFinite));
});

test("an ear half under hair counts as hidden: it is estimated from the other one",()=>{
  const got=build(measureSides(turn.map(a=>look(...a,true)),true));
  assert.equal(got.measured.left,false);assert.equal(got.measured.right,true);
  for(let i=0;i<got.seen.length;i++) if(got.seen[i]>0) assert.ok(!(got.positions[3*i]>9.4 && got.positions[3*i+1]>-1),"the hidden ear is not called seen");
  assert.ok(off(got,ears)<.3);
  assert.match(headNote(got.measured),/^右耳和(部分)?颈部按视频测量；左耳、头骨为估计/);
  assert.match(headNote({left:true,right:true,neck:.9}),/^双耳和颈部按视频测量；头骨为估计/);
  assert.match(headNote(null),/^耳朵、颈部、头骨为估计/);
});

test("too few pictures, or none that agree, leave the plain head",()=>{
  const views=turn.map(a=>look(...a));
  assert.equal(measureSides(views.slice(0,5),false)(plain,face,warp.size),null);
  for(const v of views) for(let i=0;i<v.picture.data.length;i+=4) v.picture.data.set([180,140,120],i);
  assert.deepEqual(build(measureSides(views,false)).measured,{left:false,right:false,neck:0});
});

test("matching along eight ways with two rows in hand gives, bit for bit, what whole pictures gave",()=>{
  const L=20;
  const whole=({W,H,cost,on},P1=.06,P2=.45)=>{
    const sum=new Float32Array(cost.length);
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]]) {
      const path=new Float32Array(cost.length);
      for(let yy=0;yy<H;yy++) for(let xx=0;xx<W;xx++) {
        const x=dx<0 ? W-1-xx : xx,y=dy<0 ? H-1-yy : yy,i=y*W+x,a=x-dx,b=y-dy,j=b*W+a;
        if(!on[i]) continue;
        const from=a>=0 && b>=0 && a<W && b<H && on[j] ? path.subarray(j*L,j*L+L) : null, low=from ? Math.min(...from) : 0;
        for(let l=0;l<L;l++) path[i*L+l]=from ? Math.min(from[l],l ? from[l-1]+P1 : Infinity,l<L-1 ? from[l+1]+P1 : Infinity,low+P2)+cost[i*L+l]-low : cost[i*L+l];
      }
      for(let i=0;i<sum.length;i++) sum[i]+=path[i];
    }
    return sum;
  };
  let seed=5;const random=()=>((seed=seed*48271%2147483647)/2147483647);
  for(let k=0;k<12;k++) {
    const W=1+Math.floor(random()*30),H=1+Math.floor(random()*30);
    const job={W,H,cost:Float32Array.from({length:W*H*L},()=>2*random()),on:Uint8Array.from({length:W*H},()=>random()<[.4,.8,1][k%3])};
    assert.deepEqual(agree(job),whole(job));
  }
});

// A plate for a head, and an oval ear beside it at x 7 to 9 whose upper half is under hair. In the pictures the ear sits elsewhere than was guessed.
function besideAPlate({out=0,up=0}={}) {
  const now=[],T=[],turns=40,rings=8;
  for(let a=0;a<turns;a++) for(let r=0;r<=rings;r++) now.push(8+r/rings*Math.cos(a*Math.PI/20),1+3*r/rings*Math.sin(a*Math.PI/20),-5.6);
  for(let a=0;a<turns;a++) for(let r=0;r<rings;r++) {const i=a*(rings+1)+r,j=(a+1)%turns*(rings+1)+r;T.push(i,i+1,j,i+1,j+1,j);}
  const solid={p:Float32Array.from([-7,-9,-5.6, 7,-9,-5.6, 7,12,-5.6, -7,12,-5.6]),t:Uint32Array.from([0,1,2,0,2,3])};
  const W=400,H=400,F=600,far=60,views=[-9,-6,-3,0,3,6,9,12,15,18].map(yaw=>{
    const a=yaw*Math.PI/180,right=[Math.cos(a),0,-Math.sin(a)],view=[Math.sin(a),0,Math.cos(a)],mask=new Uint8Array(W*H),data=new Uint8ClampedArray(4*W*H);
    for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
      const d=far+5.6*view[2]-7.5*view[0],X=((x+.5-W/2)/F*d+5.6*right[2])/right[0],Y=(H/2-y-.5)/F*d;
      const skin=Math.abs(X)<7 && Y>-9 && Y<12 || Y<1 && (X-8-out)**2+((Y-1-up)/3)**2<1;
      data.set(skin ? [196,150,128,255] : [40,34,30,255],4*(y*W+x));mask[y*W+x]=skin ? 0 : 255;
    }
    return {yaw,pitch:0,cam:{f:F,right,up:[0,1,0],view,tx:0,ty:0,d:far,frame:{width:W,height:H}},picture:{data,width:W,height:H,x0:0,y0:0,scale:1},mask};
  });
  return {views,ear:{now,T,mid:[8,1,-5.6],side:0},solid};
}
test("an ear half under hair is set where the skin seen of it lies",async()=>{
  const {seated}=await import("../../web/facefit/sides.js"),{views,ear,solid}=besideAPlate({out:.5,up:-.6}),to=seated(views,ear,solid,1);
  const mean=(p,k)=>p.reduce((s,v,i)=>i%3===k ? s+v : s,0)/(p.length/3);
  const x=mean(to,0)-mean(ear.now,0),y=mean(to,1)-mean(ear.now,1);
  assert.ok(Math.abs(x-.5)<.3,`${x} cm out`);assert.ok(Math.abs(y+.6)<.45,`${y} cm up`);
  const still=besideAPlate(),same=seated(still.views,still.ear,still.solid,1);
  assert.ok(Math.abs(mean(same,0)-mean(still.ear.now,0))<.25 && Math.abs(mean(same,1)-mean(still.ear.now,1))<.35);
  // All hair: nothing to say.
  assert.equal(seated(views.map(v=>({...v,mask:new Uint8Array(v.mask.length).fill(255)})),ear,solid,1),null);
});
test("what of an ear the film shows under hair is known corner by corner",async()=>{
  const {underHair}=await import("../../web/facefit/sides.js"),{views,ear,solid}=besideAPlate();
  const first=4,positions=Float32Array.from([...solid.p,...ear.now]),all=Uint32Array.from([...solid.t,...ear.T.map(i=>i+first)]),normals=new Float32Array(positions.length);for(let i=2;i<normals.length;i+=3) normals[i]=1;
  const plate={positions:solid.p.map((v,k)=>k%3===2 ? v+.01 : v),triangles:solid.t},hid=underHair(views)({positions,normals,all,first},plate,1);
  let over=[0,0],under=[0,0];for(let i=first;i<hid.length;i++) {const y=positions[3*i+1];if(y>2) {over[0]+=hid[i];over[1]++;}else if(y<0) {under[0]+=hid[i];under[1]++;}}
  assert.ok(over[0]/over[1]>.85,String(over[0]/over[1]));assert.ok(under[0]/under[1]<.15,String(under[0]/under[1]));
  assert.ok(hid.subarray(0,first).every(v=>v===0));assert.ok(underHair([])({positions,normals,all,first},plate,1).every(v=>v===0));
});

test("the skin's grain has a width at every size of the face's picture, or the finished head could not be opened",async()=>{
  const {skinGrain}=await import("../../web/facefit/head.js?v=front1"), {readFileSync}=await import("node:fs");
  const face=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
  const uvs=face.uvs.slice(0,468).flat(), points=face.positions.slice(0,468).flat();
  const widths=[1024,1536,2048].map(size=>size*skinGrain(new Uint8ClampedArray(4*size*size).fill(128),size,uvs,points).span);
  for(const w of widths) assert.ok(w>2000 && Math.abs(w/widths[0]-1)<.05,String(widths));
});
