// The photographs' own evidence, on a face drawn here: the template with a different nose and jaw, a skin made of
// noise, and landmarks that lie the way a network's do. No assets, no browser.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {hierarchy,neighbours,refineTo,apply,textureAt,flat,vertexNormals,unfold} from "../../web/facefit/surface.js";
import {fitViews,interpolating,subdivide} from "../../web/facefit/fit_geometry.js";
import {pyramid,refineFace} from "../../web/facefit/photometric.js";
import {loadKernel} from "../../web/facefit/kernel.js";
import {readPrior,likeliest,fromOne,laid} from "../../web/facefit/prior.js";
import {fuse} from "../../web/facefit/fit_texture.js";
import {reconstruct} from "../../web/facefit/reconstruct.js";
import {readRelief} from "../../web/facefit/relief.js";
import {pack} from "../../web/facefit/compact.js";

const model=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
const levels=hierarchy(model.triangles);

test("the sparse subdivision is the recursive one, positions and texture coordinates alike",()=>{
  const slow=subdivide(subdivide(model)), fast=refineTo(levels,flat(model.positions),0,2), uv=textureAt(levels,model.uvs,2);
  assert.deepEqual(Array.from(levels[2].triangles),slow.triangles.flat());
  slow.positions.flat().forEach((x,i)=>assert.ok(Math.abs(x-fast[i])<1e-12));
  slow.uvs.flat().forEach((x,i)=>assert.ok(Math.abs(x-uv[i])<1e-12));
  assert.equal(hierarchy(model.triangles),levels,"built once for a topology");
  const ones=apply(levels[1].smooth,new Float64Array(levels[0].n*3).fill(1));
  assert.ok(ones.every(x=>Math.abs(x-1)<1e-12));
});

// Someone else: a longer nose, a wider jaw, one fuller cheek. Centimetres, like the template.
const bumps=[[[0,-1.1,7.6],[0,.1,1],.55,1.5],[[5.2,-5,3],[1,0,.2],.6,2.2],[[-5.2,-5,3],[-1,0,.2],.6,2.2],[[4,-1,4.5],[.7,0,.7],.45,1.8]];
const person=model.positions.map(p=>{
  const out=p.slice();
  for(const [c,way,size,radius] of bumps) {
    const g=size*Math.exp(-c.reduce((s,x,k)=>s+(p[k]-x)**2,0)/(2*radius**2));
    for(let k=0;k<3;k++) out[k]+=g*way[k];
  }
  return out;
});
const truth=refineTo(levels,flat(person),0,2), L2=levels[2];
let seed=7;
const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)+.5)/4294967296;
const gauss=()=>Math.sqrt(-2*Math.log(random()))*Math.cos(2*Math.PI*random());
const lattice=Float64Array.from({length:4096},random);
const at=(x,y,z)=>lattice[((x*73^y*179^z*283)&4095)>>>0];
function noise(x,y,z) {
  const i=Math.floor(x),j=Math.floor(y),k=Math.floor(z),u=x-i,v=y-j,w=z-k;
  let s=0;
  for(let a=0;a<2;a++) for(let b=0;b<2;b++) for(let c=0;c<2;c++) s+=(a?u:1-u)*(b?v:1-v)*(c?w:1-w)*at(i+a+50,j+b+50,k+c+50);
  return s;
}
const skin=(x,y,z)=>150+26*noise(1.3*x,1.3*y,1.3*z)+46*(noise(6*x,6*y,6*z)-.5)+30*(noise(13*x,13*y,13*z)-.5);

const W=480,H=640,F=560;                              // a lens at 0.875 of the long side, not the fit's assumed 1.25
function photograph(yaw,pitch,drawn=true) {
  const [a,b]=[yaw,pitch].map(v=>v*Math.PI/180), view=[Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)];
  const right=[Math.cos(a),0,-Math.sin(a)], up=[view[1]*right[2]-view[2]*right[1],view[2]*right[0]-view[0]*right[2],view[0]*right[1]-view[1]*right[0]];
  const dot=(u,p,i)=>u[0]*p[i]+u[1]*p[i+1]+u[2]*p[i+2], far=24;
  const place=(p,i)=>{const d=far-dot(view,p,i);return [W/2+F*dot(right,p,i)/d,H/2-F*dot(up,p,i)/d,d];};
  const data=new Uint8ClampedArray(4*W*H);
  if(drawn) {
    const depth=new Float64Array(W*H).fill(Infinity), t=L2.triangles;
    for(let i=0;i<W*H;i++) data.set([60,80,110,255],4*i);
    for(let q=0;q<t.length;q+=3) {
      const [i,j,k]=[3*t[q],3*t[q+1],3*t[q+2]],A=place(truth,i),B=place(truth,j),C=place(truth,k);
      const det=(B[0]-A[0])*(C[1]-A[1])-(C[0]-A[0])*(B[1]-A[1]);
      if(det>=0) continue;
      for(let y=Math.ceil(Math.min(A[1],B[1],C[1])-.5);y+.5<=Math.max(A[1],B[1],C[1]);y++)
        for(let x=Math.ceil(Math.min(A[0],B[0],C[0])-.5);x+.5<=Math.max(A[0],B[0],C[0]);x++) {
          const v=((x+.5-A[0])*(C[1]-A[1])-(y+.5-A[1])*(C[0]-A[0]))/det,w=((y+.5-A[1])*(B[0]-A[0])-(x+.5-A[0])*(B[1]-A[1]))/det,u=1-v-w;
          if(u<0||v<0||w<0||x<0||y<0||x>=W||y>=H) continue;
          const z=1/(u/A[2]+v/B[2]+w/C[2]);
          if(z>=depth[y*W+x]) continue;
          depth[y*W+x]=z;
          const p=[0,1,2].map(m=>z*(u*truth[i+m]/A[2]+v*truth[j+m]/B[2]+w*truth[k+m]/C[2]));
          const g=skin(...p)+1.5*gauss();
          data.set([g*1.15,g*.9,g*.8,255],4*(y*W+x));
        }
    }
  }
  // The landmarks lean towards the average face and shake.
  const landmarks=person.map((p,i)=>{
    const m=p.map((x,k)=>.45*x+.55*model.positions[i][k]), [x,y]=place(m,0);
    return {x:(x+.9*gauss())/W,y:(y+.9*gauss())/H};
  });
  return {role:"capture",yaw,pitch,width:W,height:H,landmarks,crop:{data,width:W,height:H,x0:0,y0:0,scale:1}};
}
const angles=[[0,0],[-14,1],[-28,0],[-42,-1],[-56,0],[14,0],[28,1],[42,0],[56,0],[0,-16],[0,16]];
const frames=angles.map(a=>photograph(...a));

// Mean distance to the true surface after the best similarity, along the surface normal, in template centimetres.
function gap(p) {
  const n=L2.n, x=p.slice(0,3*n), normal=vertexNormals(truth,L2.triangles);
  let sum=0;
  // Small similarity by least squares on the normal distances: 3 turns, 3 shifts, 1 scale, a few rounds.
  for(let round=0;round<6;round++) {
    const A=Array.from({length:7},()=>new Float64Array(8));
    sum=0;
    for(let i=0;i<3*n;i+=3) {
      const [a,b,c]=[normal[i],normal[i+1],normal[i+2]],[u,v,w]=[x[i],x[i+1],x[i+2]];
      const e=a*(truth[i]-u)+b*(truth[i+1]-v)+c*(truth[i+2]-w);sum+=Math.abs(e);
      const row=[c*v-b*w,a*w-c*u,b*u-a*v,a,b,c,a*u+b*v+c*w];
      for(let r=0;r<7;r++) {for(let s=0;s<7;s++) A[r][s]+=row[r]*row[s];A[r][7]+=row[r]*e;}
    }
    for(let k=0;k<7;k++) {const d=A[k][k];for(let j=k;j<8;j++) A[k][j]/=d;
      for(let i=0;i<7;i++) if(i!==k) {const f=A[i][k];for(let j=k;j<8;j++) A[i][j]-=f*A[k][j];}}
    const [rx,ry,rz,tx,ty,tz,s]=A.map(r=>r[7]);
    for(let i=0;i<3*n;i+=3) {
      const [u,v,w]=[x[i],x[i+1],x[i+2]];
      x[i]+=ry*w-rz*v+tx+s*u;x[i+1]+=rz*u-rx*w+ty+s*v;x[i+2]+=rx*v-ry*u+tz+s*w;
    }
  }
  return sum/n;
}

test("skin detail and profiles pull the surface from the landmarks' average face to this one, and find the lens",async()=>{
  const cage=fitViews(model,frames), control=flat(interpolating(cage).positions);
  const refined=await refineFace(cage,control,cage.cams.map(c=>pyramid(c.frame.crop)));
  assert.ok(refined,"accepted");
  const before=gap(refineTo(levels,control,0,3)), after=gap(refined.positions);
  assert.ok(after<.5*before,`${after} against ${before}`);
  assert.ok(Math.abs(refined.focal/(F/H)-1)<.05,String(refined.focal));
  assert.ok(refined.supported>.5);
  assert.equal(refined.cams.length,cage.cams.length);
});

test("blank skin gives no evidence: the landmark fit is returned as it was, never a guess dressed as a measurement",async()=>{
  const plain=frames.map(f=>({...f,crop:{...f.crop,data:new Uint8ClampedArray(4*W*H).fill(140)}}));
  const cage=fitViews(model,plain);
  assert.equal(await refineFace(cage,flat(interpolating(cage).positions),cage.cams.map(c=>pyramid(c.frame.crop))),null);
  const {stats,dense}=await reconstruct({model,weights:null,frames:plain,usePrior:false,size:64});
  assert.equal(stats.refined,false);
  assert.equal(dense.positions.length,28881);
});

test("where there is no room for all the pictures it goes on with every second of them, and says so",async()=>{
  const plain=Array.from({length:8},()=>frames).flat().map(f=>({...f,crop:{...f.crop,data:new Uint8ClampedArray(4*W*H).fill(140)}}));
  let asked=0;Object.defineProperty(plain[50].crop,"data",{get(){if(!asked++) throw RangeError("Array buffer allocation failed");return new Uint8ClampedArray(4*W*H).fill(140);}});
  const {stats}=await reconstruct({model,weights:null,frames:plain,usePrior:false,size:64});
  assert.ok(asked>0);assert.equal(stats.thinned,2);assert.equal((await reconstruct({model,weights:null,frames:plain.slice(0,11),usePrior:false,size:64})).stats.thinned,undefined);
});

test("views close together all take part, and a smeared one is left out without ending the refinement",async()=>{
  const more=[...frames,...[1.5,3,-1.5,-3].map(yaw=>photograph(yaw,0))];
  assert.equal(fitViews(model,more).cams.length,more.length,"none is dropped for being near another");
  const blank=photograph(20,-6,false), {stats,dense}=await reconstruct({model,weights:null,frames:[...more,blank],usePrior:false,size:64});
  assert.equal(stats.refined,true);
  assert.equal(stats.views,more.length,"what is reported is what was used");
  assert.ok(gap(flat(dense.positions))<.5*gap(refineTo(levels,flat(interpolating(fitViews(model,frames)).positions),0,3)));
});

test("a soft, grainy view that shows only its coarser detail is kept, not thrown out for want of pores",async()=>{
  const soften=f=>{
    let from=Float32Array.from(f.crop.data);
    for(let round=0;round<3;round++) for(const by of [4,4*W]) {const to=from.slice();for(let i=2*by;i<to.length-2*by;i++) to[i]=(from[i-2*by]+from[i-by]+from[i]+from[i+by]+from[i+2*by])/5;from=to;}
    const data=new Uint8ClampedArray(from.length);for(let i=0;i<data.length;i+=4) {const e=7*gauss();for(let c=0;c<3;c++) data[i+c]=from[i+c]+e;data[i+3]=255;}
    return {...f,crop:{...f.crop,data}};
  };
  const cage=fitViews(model,frames.map((f,i)=>i===3 || i===8 ? soften(f) : f));
  const refined=await refineFace(cage,flat(interpolating(cage).positions),cage.cams.map(c=>pyramid(c.frame.crop)));
  assert.equal(refined?.cams.length,frames.length);
});

test("views turned past the last landmarks are placed by the skin, one after the other, and a picture of nothing is not",async()=>{
  // As sweep.js hands them over: without landmarks or an angle, only when they were taken. The head turns on from 56 to 84 degrees and back.
  const timed=frames.map((f,i)=>({...f,time:i===4 ? 8000 : i===3 ? 7000 : 100*i})), turns=[63,70,77,84,80,73,66];
  const beyond=turns.map((yaw,k)=>{const {landmarks,yaw:_,pitch,...v}=photograph(-yaw,0);return {...v,true:-yaw,time:8100+100*k};}), blank={...beyond[3],crop:photograph(0,0,false).crop,true:null,time:8850};
  timed[3].time=7900;
  const cage=fitViews(model,timed), control=flat(interpolating(cage).positions), crops=cage.cams.map(c=>c.frame.crop);
  const refined=await refineFace(cage,control,crops,undefined,{beyond:[...beyond,blank]}), placed=refined.cams.filter(c=>!c.frame.landmarks);
  assert.equal(placed.length,turns.length);assert.ok(placed.every(c=>c.frame.true!==null));
  const front=refined.cams.find(c=>c.frame===timed[0]);
  for(const c of placed) assert.ok(Math.abs(c.angle-front.angle-c.frame.true)<2.5,`${c.frame.true}: ${c.angle-front.angle}`);
  const without=await refineFace(cage,control,crops);
  assert.ok(gap(refined.positions)<1.1*gap(without.positions));
});

test("a view near the profile whose landmarks were put in the wrong place is put right by the skin",async()=>{
  const timed=frames.map((f,i)=>({...f,time:i===4 ? 8000 : i===3 ? 7000 : 100*i}));timed[3].time=7900;
  const wrong={...photograph(-74,0),landmarks:photograph(-50,0).landmarks,true:-74,time:8300}, between=[-48,-64].map((yaw,k)=>({...photograph(yaw,0),true:yaw,time:7500+650*k}));
  const cage=fitViews(model,[...timed,...between,wrong]), off=c=>Math.abs(c.angle-cage.cams.find(c=>c.frame===timed[0]).angle+74);
  assert.ok(off(cage.cams.find(c=>c.frame===wrong))>15,"the landmarks say something else");
  const refined=await refineFace(cage,flat(interpolating(cage).positions),cage.cams.map(c=>c.frame.crop)), c=refined.cams.find(c=>c.frame.true===-74), front=refined.cams.find(c=>c.frame===timed[0]);
  assert.ok(Math.abs(c.angle-front.angle+74)<2.5,String(c.angle-front.angle));assert.equal(c.frame.landmarks,null);
  assert.ok(refined.cams.find(c=>c.frame.true===-64).frame.landmarks,"good ones are kept");
});

test("one call reconstructs a face from its views and says what it rests on",async()=>{
  const messages=[];
  const {dense,texture,stats}=await reconstruct({model,weights:null,frames,usePrior:false,size:128},m=>messages.push(m));
  assert.equal(stats.refined,true);
  assert.equal(stats.views,frames.length);
  assert.equal(dense.positions.length,28881);
  assert.ok(dense.positions.flat().every(Number.isFinite));
  assert.equal(texture.pixels.length,4*128*128);
  assert.ok(texture.seen.some(Boolean));
  assert.ok(messages.some(m=>/皮肤/.test(m)) && stats.milliseconds.total>0);
  const again=await reconstruct({model,weights:null,usePrior:false,size:64,frames});
  assert.deepEqual(again.dense.positions,dense.positions,"the same views give the same face");
});

const file=name=>readFileSync(new URL("../../web/facefit/"+name,import.meta.url));
const kernel=await loadKernel(file("kernel.wasm")), bytes=file("face_prior.bin");
const prior=readPrior(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
const furthest=(a,b)=>{let m=0;for(let i=0;i<a.length;i+=3) m=Math.max(m,Math.hypot(a[i]-b[i],a[i+1]-b[i+1],a[i+2]-b[i+2]));return m;};
const cut=cage=>cage.cams.map(c=>c.frame.crop);

test("the compiled loops and the plain ones find the same face; the learned faces do not stand in the photographs' way",async()=>{
  const cage=fitViews(model,frames), control=flat(interpolating(cage).positions), start=gap(refineTo(levels,control,0,3));
  const slow=await refineFace(cage,control,cut(cage)), fast=await refineFace(cage,control,cut(cage),()=>{},{kernel});
  assert.ok(furthest(slow.positions,fast.positions)<.05,String(furthest(slow.positions,fast.positions)));
  assert.ok(Math.abs(slow.focal/fast.focal-1)<.005);
  assert.ok(gap(fast.positions)<.5*start);
  // This face is no one's: bumps on the template, which no statistics know. It still comes out as photographed.
  const learned=await refineFace(cage,control,cut(cage),()=>{},{kernel,prior}), bare=await refineFace(cage,control,cut(cage),()=>{},{prior});
  assert.ok(gap(learned.positions)<.5*start,`${gap(learned.positions)} against ${start}`);
  // At the folds of the lips the last hair's breadth is open; everywhere else the two agree.
  const apart=Array.from({length:bare.positions.length/3},(_,i)=>furthest(learned.positions.slice(3*i,3*i+3),bare.positions.slice(3*i,3*i+3))).sort((a,b)=>a-b);
  assert.ok(apart[Math.floor(.9*apart.length)]<.03 && apart.at(-1)<.25,`${apart[Math.floor(.9*apart.length)]}, at most ${apart.at(-1)}`);
});

test("the edge of a shadow that stays while the head turns is not taken for a mark on the skin",async()=>{
  const shaded=frames.map(f=>{
    const data=f.crop.data.slice();
    for(let y=0;y<H;y++) for(let x=0;x<W;x++) if(x>W*.56+.12*(y-H/2)) for(let c=0;c<3;c++) data[4*(y*W+x)+c]*=.62;
    return {...f,crop:{...f.crop,data}};
  });
  const cage=fitViews(model,shaded), control=flat(interpolating(cage).positions), refined=await refineFace(cage,control,cut(cage),()=>{},{kernel,prior});
  assert.equal(refined?.cams.length,frames.length);
  assert.ok(gap(refined.positions)<.55*gap(refineTo(levels,control,0,3)));
});

// Someone the statistics know: every component at a value of its own.
const known=(()=>{
  const p=Float64Array.from(prior.mean);
  for(let c=0;c<prior.identity;c++) {const z=.9*gauss();for(let i=0;i<p.length;i++) p[i]+=z*prior.basis[c*p.length+i];}
  return p;
})();

test("what no view shows is filled in as faces are, from what the rest of this one says",()=>{
  const p=refineTo(levels,known,1,2), n=levels[2].n, weight=new Float64Array(n).fill(1), told=p.slice();
  const hidden=[];for(let i=0;i<n;i++) if(Math.hypot(p[3*i]-p[3*50],p[3*i+1]-p[3*50+1],p[3*i+2]-p[3*50+2])<1.6) {hidden.push(i);weight[i]=0;told[3*i+2]-=.6;}
  assert.ok(hidden.length>30,String(hidden.length));
  const like=likeliest(prior,levels,told,weight,neighbours(levels[2]),2,{kernel:null}).at(2);
  const off=hidden.map(i=>Math.hypot(like[3*i]-p[3*i],like[3*i+1]-p[3*i+1],like[3*i+2]-p[3*i+2]));
  assert.ok(off.reduce((a,b)=>a+b)/off.length<.15,String(off.reduce((a,b)=>a+b)/off.length));
});

test("a likely shape is taken over without moving any feature of the face along it",()=>{
  const p=refineTo(levels,known,1,2), normal=vertexNormals(p,levels[2].triangles), to=p.slice(), ring=neighbours(levels[2]);
  // The same surface a millimetre further out, but with every vertex slid three millimetres down it.
  for(let i=0;i<to.length;i+=3) {const n=normal.subarray(i,i+3);for(let k=0;k<3;k++) to[i+k]+=.1*n[k]-.3*((k===1?1:0)-n[1]*n[k]);}
  const out=laid(p,normal,to,vertexNormals(to,levels[2].triangles),ring), out_=[], along=[];
  for(let i=0;i<p.length;i+=3) {
    if(Math.abs(p[i])>5 || Math.abs(p[i+1])>6) continue;
    const d=[0,1,2].map(k=>out[i+k]-p[i+k]), h=d[0]*normal[i]+d[1]*normal[i+1]+d[2]*normal[i+2];
    out_.push(h);along.push(Math.hypot(...d.map((v,k)=>v-h*normal[i+k])));
  }
  assert.ok(Math.max(...along)<1e-9);
  out_.sort((a,b)=>a-b);assert.ok(Math.abs(out_[out_.length>>1]-.1)<.03,String(out_[out_.length>>1]));
});

test("one photograph gives a face with these landmarks, and it says that it is a guess",async()=>{
  const p=refineTo(levels,known,1,2), d=60, f=1.25*H, place=(x,y,z)=>({x:.5+f*x/(d-z)/W,y:.5-f*y/(d-z)/H});
  const landmarks=Array.from({length:478},(_,i)=>i<468 ? place(p[3*i],p[3*i+1],p[3*i+2]) : {x:.5,y:.5});
  const {control,cam}=fromOne(prior,levels,{width:W,height:H,landmarks});
  assert.ok(cam.error<2,String(cam.error));
  const got=refineTo(levels,control,1,2), mean=refineTo(levels,Float64Array.from(prior.mean),1,2), spread=q=>{let s=0;for(let i=0;i<q.length;i++) s+=(q[i]-p[i])**2;return Math.sqrt(s/q.length*3);};
  assert.ok(spread(got)<.75*spread(mean),`${spread(got)} against ${spread(mean)}`);
  const {stats,dense,texture,hair}=await reconstruct({model,weights:null,frames:[frames[0]],usePrior:false,size:128,prior});
  assert.deepEqual([stats.single,stats.refined,stats.views,hair],[true,false,1,null]);
  assert.equal(dense.positions.length,28881);
  assert.ok(texture.seen.some(Boolean));
  await assert.rejects(reconstruct({model,weights:null,frames:[frames[0]],usePrior:false,size:64}),/至少需要三张/,"without the statistics one picture says too little");
  await assert.rejects(reconstruct({model,weights:null,frames:[{...frames[0],landmarks:frames[0].landmarks.map(()=>({x:.5,y:.5}))}],usePrior:false,size:64,prior}));
});

test("a damaged or foreign file of statistics is refused",()=>{
  assert.throws(()=>readPrior(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length-1)),/不匹配/);
  assert.deepEqual([prior.n,prior.identity,prior.count],[levels[1].n,100,116]);
});

test("the colours can be made elsewhere at the same time, from the same surface",async()=>{
  const headed=frames.map(f=>({...f,head:{picture:{...f.crop},mask:new Uint8Array(W*H)}}));let asked=0;
  const {texture}=await reconstruct({model,weights:null,frames:headed,usePrior:false,size:64},()=>{},async(skin,size)=>{asked++;return {texture:fuse(skin,size),relief:null};});
  const plain=await reconstruct({model,weights:null,frames:headed,usePrior:false,size:64});
  assert.equal(asked,1);
  assert.deepEqual(texture.pixels,plain.texture.pixels);
});

test("fine slopes come from light that changes as the head turns, marks do not become slopes, and light that turns along gives none",()=>{
  // Skin with dents across and freckles, lit from a side by a lamp that stands in the room, or one that goes with the head.
  const {triangles}=levels[3],p=refineTo(levels,flat(model.positions),0,3),normal=vertexNormals(p,triangles),n=p.length/3,uv=textureAt(levels,model.uvs,3);
  const w=700,h=900,f=1100,far=32,lamp=[-.72,.35,.6],l=Math.hypot(...lamp);
  const dent=(x,y)=>.35*Math.cos(9*x+1.5*Math.sin(2*y)), freckle=(x,y)=>noise(5*x+20,5*y+20,3)>.72 ? .72 : 1;
  const take=(yaw,along)=>{
    const a=yaw*Math.PI/180,view=[Math.sin(a),0,Math.cos(a)],right=[Math.cos(a),0,-Math.sin(a)],up=[0,1,0],data=new Uint8ClampedArray(4*w*h).fill(255),depth=new Float32Array(w*h).fill(1e9),P=new Float64Array(3*n);
    const light=along ? lamp.map(v=>v/l) : [0,1,2].map(k=>(right[k]*lamp[0]+up[k]*lamp[1]+view[k]*lamp[2])/l);
    for(let i=0;i<n;i++) {const q=p.subarray(3*i,3*i+3),dot=u=>u[0]*q[0]+u[1]*q[1]+u[2]*q[2],d=far-dot(view);P[3*i]=w/2+f*dot(right)/d;P[3*i+1]=h/2-f*dot(up)/d;P[3*i+2]=d;}
    for(let q=0;q<triangles.length;q+=3) {
      const [i,j,k]=[triangles[q],triangles[q+1],triangles[q+2]],ax=P[3*i],ay=P[3*i+1],bx=P[3*j]-ax,by=P[3*j+1]-ay,cx=P[3*k]-ax,cy=P[3*k+1]-ay,det=bx*cy-cx*by;if(det>=0) continue;
      for(let y=Math.max(0,Math.ceil(ay+Math.min(0,by,cy)-.5));y<Math.min(h,ay+Math.max(0,by,cy)-.5);y++) for(let x=Math.max(0,Math.ceil(ax+Math.min(0,bx,cx)-.5));x<Math.min(w,ax+Math.max(0,bx,cx)-.5);x++) {
        const u=((x+.5-ax)*cy-(y+.5-ay)*cx)/det,v=((y+.5-ay)*bx-(x+.5-ax)*by)/det,s=1-u-v;if(u<0||v<0||s<0) continue;
        const z=s*P[3*i+2]+u*P[3*j+2]+v*P[3*k+2],o=y*w+x;if(z>=depth[o]) continue;depth[o]=z;
        const at=c=>s*p[3*i+c]+u*p[3*j+c]+v*p[3*k+c],m=[0,1,2].map(c=>s*normal[3*i+c]+u*normal[3*j+c]+v*normal[3*k+c]),X=at(0),Y=at(1);
        m[0]-=dent(X,Y)*m[2];const e=Math.hypot(...m),lit=.25+.75*Math.max(0,(m[0]*light[0]+m[1]*light[1]+m[2]*light[2])/e),g=Math.min(1,.45*lit*freckle(X,Y))**(1/2.2)*255;
        data[4*o]=data[4*o+1]=data[4*o+2]=g+.8*gauss();
      }
    }
    const frame={width:w,height:h,crop:{data,width:w,height:h,x0:0,y0:0,scale:1}};
    return {f,right,up,view,tx:0,ty:0,d:far,frame:yaw%8 ? frame : {...frame,close:pack(frame.crop)}};
  };
  const turn=Array.from({length:15},(_,i)=>-42+6*i),size=512;
  const read=along=>readRelief({positions:p,cage:model.triangles,uvs:model.uvs},turn.map(a=>take(a,along)),size);
  const good=read(false);assert.ok(good.turns>.5,String(good.turns));
  let xy=0,xx=0,yy=0,fx=0,ff=0,count=0;
  for(let i=0;i<n;i++) {
    const X=p[3*i],Y=p[3*i+1];if(normal[3*i+2]<.8 || Math.abs(X)>5 || Math.abs(Y)>7) continue;
    const o=Math.round(uv[2*i+1]*size-.5)*size+Math.round(uv[2*i]*size-.5);if(!good.known[o]) continue;
    const s=good.slopes[2*o],t=dent(X,Y),m=freckle(X,Y)-.95;xy+=s*t;xx+=s*s;yy+=t*t;fx+=s*m;ff+=m*m;count++;
  }
  assert.ok(count>1500 && Math.abs(xy)/Math.sqrt(xx*yy)>.6,`${xy/Math.sqrt(xx*yy)} over ${count}`);
  assert.ok(Math.abs(fx)/Math.sqrt(xx*ff)<.15,`marks: ${fx/Math.sqrt(xx*ff)}`);
  assert.ok(read(true).turns<.12);
  const lid=Math.round((model.uvs[159][1]+model.uvs[145][1])/2*size-.5)*size+Math.round((model.uvs[33][0]+model.uvs[133][0])/2*size-.5);
  assert.equal(good.slopes[2*lid],0);
});

test("a surface pushed over itself is opened again in the shape it had, and the rest of it does not move",()=>{
  const size=21, rest=new Float64Array(3*size*size), triangles=[], id=(x,y)=>y*size+x;
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {rest.set([x,y,.3*Math.sin(x/3)],3*id(x,y));if(x && y) triangles.push(id(x-1,y-1),id(x,y-1),id(x,y),id(x-1,y-1),id(x,y),id(x-1,y));}
  const ring=neighbours({triangles:Uint32Array.from(triangles),n:size*size}), p=rest.map((v,k)=>k%3===2 ? v+2 : v);
  for(const [x,y] of [[10,10],[11,10],[10,11]]) p[3*id(x,y)]-=2.5;          // three corners dragged past their neighbours
  const before=p.slice();
  assert.ok(unfold(p,rest,triangles,ring)>0);assert.equal(unfold(p,rest,triangles,ring),0);
  assert.ok(Math.abs(p[3*id(10,10)]-10)<.9 && Math.abs(p[3*id(10,10)+2]-rest[3*id(10,10)+2]-2)<.05);
  assert.deepEqual(p.slice(0,30),before.slice(0,30));
});
