// Hair from outlines, on a head drawn here: an egg of hair of known size round the template's face. No assets.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {agreedMasks,growHair,headWindow,spread,surfaceNets,facing,hairless} from "../../web/facefit/hair.js";
import {pack} from "../../web/facefit/compact.js";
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

test("the large pictures of the hair may be kept small",()=>{
  const large=({picture:{data,width:w,height:h,...rest}})=>{
    const out=new Uint8ClampedArray(16*w*h);for(let y=0;y<2*h;y++) for(let x=0;x<2*w;x++) out.set(data.subarray(4*((y>>1)*w+(x>>1)),4*((y>>1)*w+(x>>1))+4),4*(2*y*w+x));
    return {...rest,data:out,width:2*w,height:2*h,scale:2*rest.scale};
  };
  const [a,b]=[v=>v,pack].map(keep=>growHair(face,views.map(v=>({...v,fine:keep(large(v))})),{strands:200}));
  assert.ok(a && b);assert.equal(a.positions.length,b.positions.length);
  let d=0;for(let i=0;i<a.atlas.pixels.length;i++) d+=Math.abs(a.atlas.pixels[i]-b.atlas.pixels[i]);assert.ok(d/a.atlas.pixels.length<2,String(d/a.atlas.pixels.length));
});
test("one wrong mask is outvoted; a head without hair gives none",()=>{
  const wrong=views.map((v,i)=>i===6?{...v,mask:new Uint8Array(W*H)}:v), good=growHair(face,views), bad=growHair(face,wrong);
  assert.ok(Math.abs(bad.triangles.length/good.triangles.length-1)<.25);
  assert.equal(growHair(face,ring.slice(0,14).map(a=>look(...a,true))),null);
});

test("what most masks call hair settles the pictures where one missed half of it or took skin for it",()=>{
  const cut=views.map((v,i)=>{
    if(i!==5 && i!==12) return v;
    const mask=v.mask.slice(),{data}=v.picture;
    for(let k=0;k<mask.length;k++) if(i===5) {if(k%W>W/2) mask[k]=0;} else if(data[4*k]===200 && k>W*H/2) mask[k]=200;
    return {...v,mask};
  });
  const wrong=(a,b)=>a.reduce((s,v,k)=>s+(v>127!==b[k]>127),0), made=agreedMasks(cut);
  for(const i of [5,12]) assert.ok(wrong(cut[i].mask,views[i].mask)>600 && wrong(made[i].mask,views[i].mask)<.25*wrong(cut[i].mask,views[i].mask),`${wrong(made[i].mask,views[i].mask)} of ${wrong(cut[i].mask,views[i].mask)}`);
  assert.ok(wrong(made[0].mask,views[0].mask)<.02*W*H);
  assert.equal(cut[5].mask[0],0);
});

test("strands follow the lines of the pictures, start in the hair's colour and end soft; the shell under them ends before its edge",()=>{
  // Hair combed straight down: lines at equal angles round the head, as every view sees them.
  const combed=views.map(v=>{
    const data=v.picture.data.slice(),{right,up,view}=v.cam;
    for(let y=0;y<H;y++) for(let x=0;x<W;x++) if(v.mask[y*W+x]) {
      const u=(x+.5-W/2)/F,w=(H/2-y-.5)/F,ray=[0,1,2].map(k=>u*right[k]+w*up[k]-view[k]);let p=null;
      for(let s=far-22;s<far+26 && !p;s+=.3) {const q=view.map((e,k)=>far*e+s*ray[k]);if(inBall(...q)) p=q;}
      if(p) {const l=Math.sin(46*Math.atan2(p[0]-C[0],p[2]-C[2])) ,o=4*(y*W+x);data[o]+=24*l;data[o+1]+=17*l;data[o+2]+=11*l;}
    }
    return {...v,picture:{...v.picture,data}};
  });
  const hair=growHair(face,combed,{strands:1500}),{points,colors,starts,seen}=hair.strands,plain=growHair(face,combed);
  assert.equal(points.length/3,starts.at(-1));assert.equal(colors.length/4,starts.at(-1));
  assert.ok(starts.length>1400);
  const turned=[];let bright=0;
  for(let s=0;s+1<starts.length;s++) {
    const a=starts[s],b=starts[s+1]-1,m=a+b>>1,at=k=>points.subarray(3*k,3*k+3);
    assert.ok(colors[4*b+3]<.4*65535,"the tip is soft");
    const p=at(m),d=at(m+1).map((v,k)=>v-at(m-1)[k]),l=Math.hypot(...d);
    if(seen[s]>.6 && p[1]<12 && p[1]>-2) turned.push(Math.acos(Math.min(1,Math.abs(d[1])/l))*180/Math.PI);
    bright+=colors[4*m]/65535;
  }
  turned.sort((a,b)=>a-b);
  assert.ok(turned.length>300 && turned[turned.length>>1]<22,`${turned[turned.length>>1]} degrees off over ${turned.length}`);
  assert.ok(Math.abs(bright/(starts.length-1)-.1)<.06,"brown");
  const area=({positions:p,triangles:t})=>{let s=0;for(let q=0;q<t.length;q+=3) {const [a,b,c]=[0,1,2].map(k=>p.subarray(3*t[q+k],3*t[q+k]+3)),u=b.map((v,k)=>v-a[k]),w=c.map((v,k)=>v-a[k]);s+=Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]);}return s;};
  assert.ok(area(hair)<.99*area(plain) && area(hair)>.8*area(plain));
});

test("the head window holds the hair and stays in the picture; views are spread evenly",()=>{
  const marks=Array.from({length:478},(_,i)=>({x:i%2?.4:.6,y:i%3?.4:.6})), w=headWindow(marks,1080,1920);
  assert.ok(w.x0<=200 && w.x1>=880 && w.y0<500 && w.y1>1400 && (w.y1-w.y0)*w.scale<=420.01);
  const many=Array.from({length:81},(_,i)=>({yaw:i-40,pitch:0})), few=spread(many,9).map(v=>v.yaw).sort((a,b)=>a-b);
  assert.equal(few.length,9);
  assert.ok(few[0]===-40 && few.at(-1)===40 && few.slice(1).every((y,i)=>y-few[i]<=14));
});

test("a shaded cheek in a few masks does not give a bald head hair",()=>{
  const masks=Array.from({length:32},(_,k)=>Uint8Array.from({length:10000},(_,i)=>k%8===0 && i<1500 || i<80 ? 255 : 0));
  assert.equal(hairless(masks),true);assert.equal(hairless(views.map(v=>v.mask)),false);assert.equal(growHair(face,views.map(v=>({...v,mask:new Uint8Array(v.mask.length)}))),null);
});

test("the file carries hair as a second mesh in the face's units, and reads back",async()=>{
  const mesh={positions:model.positions,triangles:model.triangles,uvs:model.uvs}, jpg=new Uint8Array([255,216,255,217,0]), skinOf=()=>new Uint8Array(3);
  const hair={positions:Float32Array.from([0,9,0,1,9,0,0,10,0]),normals:Float32Array.from([0,1,0,0,1,0,0,1,0]),uvs:new Float32Array(6),
    triangles:Uint32Array.from([0,1,2]),seen:Uint8Array.from([1,0,1]),image:jpg};
  const texture={size:4,seen:new Uint8Array(16).fill(1),image:jpg,textureViews:3};
  const read=async h=>parseTwinGlb(await encodeFace(mesh,texture,{},h).arrayBuffer());
  const g=await read(hair), top=model.positions[10];
  assert.deepEqual(Array.from(g.hair.observed),[1,0,1]);
  const unit=(g.hair.positions[3]-g.hair.positions[0]);                  // one centimetre of the template
  assert.ok(Math.abs((g.hair.positions[1]-g.positions[31])-unit*(9-top[1]))<1e-5);
  assert.equal((await read(null)).hair,undefined);
  assert.deepEqual([g.hair.curl,(await read({...hair,curl:.5})).hair.curl],[0,.5]);      // how curly it is, for the light on it
  const strands={points:Float32Array.from([0,9,0,0,10,0,1,9,0,1,10,0,1,11,0]),colors:Uint16Array.from({length:20},(_,i)=>i%4===3 ? 65535 : 6000),starts:Uint32Array.of(0,2,5),seen:Float32Array.of(1,0)};
  const head={positions:hair.positions,normals:hair.normals,uvs:hair.uvs,colors:new Float32Array(9),seen:new Float32Array(3),triangles:hair.triangles,grain:{span:1,image:jpg},measured:{left:0,right:0,neck:0}};
  const all=parseTwinGlb(await encodeFace(mesh,texture,{},{...hair,strands},head,{image:jpg}).arrayBuffer());
  assert.deepEqual(Array.from(all.strands.indices),[0,1,2,3,3,4]);
  assert.deepEqual(Array.from(all.strands.observed),[1,1,0,0,0]);
  assert.equal(all.strands.colors[3],1);
  assert.ok(Math.abs(all.strands.positions[1]-all.hair.positions[1])<1e-6);
  // Under their own hair the face has a second picture, with the hair's edge as filmed; the file's first one stays clean.
  const long=new Uint8Array([255,216,1,2,3,255,217]), worn=parseTwinGlb(await encodeFace(mesh,{...texture,dressed:long},{},{...hair,strands},head,{image:skinOf()}).arrayBuffer());
  assert.deepEqual([worn.dressed.size,worn.albedo.size,worn.relief.size,all.dressed],[long.length,jpg.length,3,null]);
  assert.equal(all.relief.type,"image/jpeg");assert.equal(all.head.grain,1);assert.ok(!g.relief && !g.strands);
  assert.equal(all.head.map,null);
  // How much of an ear the hair covers goes along, for a page that shows that hair.
  const half=parseTwinGlb(await encodeFace(mesh,texture,{},hair,{...head,hid:Float32Array.of(0,.5,1)},null).arrayBuffer());
  assert.deepEqual([Array.from(half.head.hid),all.head.hid],[[0,.5,1],null]);
  // A head painted from the views: its own picture, and beside it the tones and the grain of one without the hair's marks.
  const four=a=>Float32Array.from([...a,...a.subarray(0,a.length/3)]), skin=new Uint8Array([255,216,1,255,217]);
  const painted=parseTwinGlb(await encodeFace(mesh,texture,{},hair,{...head,colors:new Float32Array(9).fill(.5),positions:four(head.positions),normals:four(head.normals),seen:four(head.seen),places:new Float32Array(8).fill(.25),corners:3,map:{image:skin}}).arrayBuffer()).head;
  assert.equal(painted.corners,3);assert.equal(painted.positions.length,12);assert.deepEqual(Array.from(painted.colors),[...Array(9).fill(.5),0,0,0]);
  assert.deepEqual([painted.map.size,painted.albedo.size],[skin.length,jpg.length]);assert.equal(painted.uvs[0],.25);
});

test("a head is joined to the face: under its edge, closed all round, with ears, and it moves with the face",async()=>{
  const {wholeHead,carrier,edgeOf,skin,unitOf}=await import("../../web/facefit/head.js");
  const {denseSurface}=await import("../../web/facefit/shape.js"), {vertexNormals}=await import("../../web/facefit/surface.js");
  const dense=denseSurface({positions:model.positions,triangles:model.triangles,uvs:model.uvs});
  const positions=Float64Array.from(dense.positions.flat()), triangles=Uint32Array.from(dense.triangles.flat());
  const size=256, pixels=new Uint8ClampedArray(4*size*size).map((_,i)=>[200,160,140,255][i%4]);
  const h=wholeHead({model:model.positions.flat(),positions,uvs:model.uvs.flat(),triangles,texture:{pixels,size},hair:null});
  const n=h.positions.length/3;
  assert.ok(h.positions.every(Number.isFinite) && h.normals.every(Number.isFinite) && Math.max(...h.triangles)===n-1);
  assert.ok(h.colors.every(v=>v>=0 && v<=1) && h.grain.pixels.length===4*h.grain.size**2 && h.grain.span>.5 && h.grain.span<20);
  // Its picture is drawn at its own size in pixels, whatever it covers in centimetres.
  const {encodeTexture}=await import("../../web/facefit/fit_texture.js"), drawn=[];
  globalThis.document={createElement:()=>{const c={getContext:()=>({createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),putImageData(){drawn.push([c.width,c.height]);}}),
    toBlob:(done,type)=>done(new Blob(["x"],{type}))};return c;}};
  await encodeTexture(h.grain);delete globalThis.document;
  assert.deepEqual(drawn,[[h.grain.size,h.grain.size]]);
  // Even skin in, even skin out: the tone goes on, and the grain changes nothing.
  assert.ok(h.grain.pixels.every((v,i)=>i%4===3 || Math.abs(v-250)<=1));
  // Every point of the face's edge has the head close under it.
  let gap=0;
  for(const i of edgeOf(triangles)) {
    let best=Infinity;
    for(let q=0;q<3*n;q+=3) best=Math.min(best,Math.hypot(h.positions[q]-positions[3*i],h.positions[q+1]-positions[3*i+1],h.positions[q+2]-positions[3*i+2]));
    gap=Math.max(gap,best);
  }
  assert.ok(gap<.45,"gap at the edge "+gap);
  // Nothing of it comes out through the face: seen from the front, the face is ahead of it.
  const up=vertexNormals(positions,triangles);let out=0;
  for(let q=0;q<3*n;q+=21) {
    if(h.positions[q+2]<-3) continue;
    let best=Infinity,at=0;
    for(let i=0;i<positions.length;i+=12) {const d=(h.positions[q]-positions[i])**2+(h.positions[q+1]-positions[i+1])**2+(h.positions[q+2]-positions[i+2])**2;if(d<best) {best=d;at=i;}}
    if(best<.09) out=Math.max(out,[0,1,2].reduce((s,k)=>s+(h.positions[q+k]-positions[at+k])*up[at+k],0));
  }
  assert.ok(out<.08,"above the face by "+out);
  let left=0,right=0;
  for(let q=0;q<3*n;q+=3) {const x=h.positions[q],y=h.positions[q+1],z=h.positions[q+2];if(y>-2.5 && y<4.6 && z<-3 && z>-9 && skin(x,y,z)>.8) x>0 ? left++ : right++;}
  assert.ok(left>300 && right>300,"ears "+left+" "+right);
  assert.ok(Math.abs(unitOf(positions)-1)<.05);
  const pull=carrier(positions,h.positions,1), moved=positions.map((v,i)=>i%3===1 ? v-.3 : v), after=h.positions.slice();
  pull(moved,after);
  const shift=Array.from({length:n},(_,i)=>after[3*i+1]-h.positions[3*i+1]);
  assert.ok(Math.min(...shift)<-.28 && Math.max(...shift)===0);
  pull(positions,after);
  assert.ok(after.every((v,i)=>Math.abs(v-h.positions[i])<1e-6),"and back");
  // In the file it is a mesh of its own, called what it is.
  const jpg=new Uint8Array([255,216,255,217,0]), texture={size:4,seen:new Uint8Array(16).fill(1),image:jpg,textureViews:3};
  const read=async(hair)=>parseTwinGlb(await encodeFace(model,texture,{},hair,{...h,grain:{...h.grain,image:jpg}}).arrayBuffer());
  const g=await read(null);
  assert.equal(g.head.positions.length,3*n);assert.equal(g.hair,undefined);assert.match(g.extras.head,/0 is an estimate/);
  assert.ok(g.head.observed.length===n && g.head.observed.every(v=>v===0));assert.deepEqual(g.head.measured,{left:false,right:false,neck:0});
  const hair={positions:Float32Array.from([0,9,0,1,9,0,0,10,0]),normals:Float32Array.from([0,1,0,0,1,0,0,1,0]),uvs:new Float32Array(6),
    triangles:Uint32Array.from([0,1,2]),seen:Uint8Array.from([1,0,1]),image:jpg};
  const both=await read(hair);
  assert.ok(both.hair && both.head && both.head.albedo && both.hair.albedo);
});

test("the edge of the hair comes down onto the skin and closes its small holes",async()=>{
  const {tuck}=await import("../../web/facefit/head.js");
  // A sheet of hair 1 cm over a plain, and the plain.
  const grid=(m,step,y)=>{
    const p=[],t=[];
    for(let a=0;a<m;a++) for(let b=0;b<m;b++) p.push(a*step,y,b*step);
    for(let a=0;a<m-1;a++) for(let b=0;b<m-1;b++) {const i=a*m+b;t.push(i,i+1,i+m,i+1,i+m+1,i+m);}
    return {positions:Float32Array.from(p),normals:Float32Array.from(p,(_,i)=>i%3===1 ? 1 : 0),triangles:Uint32Array.from(t)};
  };
  const hair=grid(21,.5,1), ground=grid(41,.4,0);
  tuck(hair,[ground],1);
  const at=(a,b)=>hair.positions[3*(a*21+b)+1];
  assert.ok(Math.abs(at(0,10)-.05)<.01 && at(1,10)<.6 && Math.abs(at(10,10)-1)<1e-6,[at(0,10),at(1,10),at(10,10)].join());
});

test("where hair meets the forehead the skin is painted as it was filmed",async()=>{
  const {hairline}=await import("../../web/facefit/hairline.js");
  const hair=growHair(face,views), S=256, at=i=>face.positions[i];
  // The face seen straight on, in a picture of plain skin of another tone than the film's.
  const uvs=Float64Array.from({length:face.positions.length/3*2},(_,i)=>i%2 ? (12-at(3*(i>>1)+1))/24 : (at(3*(i>>1))+10)/20);
  const plain=()=>{const a=new Uint8ClampedArray(4*S*S);for(let i=0;i<S*S;i++) a.set([180,150,130,255],4*i);return a;};
  const picture={pixels:plain(),size:S}, mesh={positions:face.positions,uvs,triangles:face.triangles}, film=hairline(hair,views,mesh,picture);
  assert.ok(film(picture,mesh)>200);
  const row=y=>{const o=4*(Math.round((12-y)/24*S)*S+S/2);return [...picture.pixels.subarray(o,o+3)];};
  assert.deepEqual(row(1),[180,150,130],"far from the hair nothing changes");
  const near=row(7);near.forEach((v,c)=>assert.ok(Math.abs(v-[180,150,130][c])<12,"filmed skin has the finished skin's tone: "+near));
  assert.ok(Math.min(...[7.6,7.9,8.1].map(y=>row(y)[0]))<140,"and hair is filmed hair: "+[7.6,7.9,8.1,8.3].map(row));
  // Nothing to go by: nothing is painted, and nothing breaks.
  const none={pixels:plain(),size:S};hairline(hair,[views[0]].map(v=>({...v,mask:v.mask.slice().fill(255)})),mesh,none)(none,mesh);
  assert.ok(none.pixels.every(Number.isFinite));
});

test("a cheek in deep shadow is not taken for hair, and hair stays hair",async()=>{
  const {plainSkin}=await import("../../web/facefit/hair.js");
  // Busy hair, smooth skin; from one side the segmenter also calls the lower face hair.
  let seed=1;const noise=()=>(seed=seed*16807%2147483647)/2147483647;
  const filmed=views.map(v=>{
    const data=v.picture.data.slice(),mask=v.mask.slice();let wrong=0;
    for(let i=0;i<mask.length;i++) {
      if(mask[i]>127) {const f=.5+noise();for(let c=0;c<3;c++) data[4*i+c]*=f;}
      else if(data[4*i]===200 && v.yaw<-45) {for(let c=0;c<3;c++) data[4*i+c]*=.35;mask[i]=230;wrong++;}
    }
    return {...v,picture:{...v.picture,data},mask,wrong,hair:v.mask};
  });
  const cleared=plainSkin(face,filmed);
  cleared.forEach((v,k)=>{
    const {hair,wrong}=filmed[k];let left=0,kept=0,all=0;
    for(let i=0;i<hair.length;i++) if(hair[i]>127) {all++;if(v.mask[i]>127) kept++;} else if(v.mask[i]>127) left++;
    assert.ok(kept>.93*all,"hair stays hair: "+v.yaw+" "+kept/all);
    if(wrong) assert.ok(left<.25*wrong,"the shadow goes: "+v.yaw+" "+left/wrong);
  });
});

// Hair of colour `own` as a phone films it: a veil over everything, strands a few pixels wide of which every third shines in the lamp's colour.
const filmed=(own,{veil=.03,shine=.12}={})=>{
  const lin=v=>(v/=255)<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4, out=v=>255*(v<=.0031308 ? 12.92*v : 1.055*v**(1/2.4)-.055);
  return views.map(v=>{
    const data=v.picture.data.slice();
    for(let i=0;i<W*H;i++) {
      const hair=v.mask[i]>128, x=i%W, y=i/W|0, lit=(x+(y>>4))%3===0 ? shine : 0, rgb=hair ? own : [...data.subarray(4*i,4*i+3)];
      if(!hair && x>=W/2-3 && x<W/2+3 && y>=H/2 && y<H/2+40) rgb.fill(0);                      // something black in the picture, as a pupil is
      for(let c=0;c<3;c++) data[4*i+c]=out(lin(rgb[c])+veil+(hair ? lit : 0));
    }
    return {...v,picture:{...v.picture,data}};
  });
};
const middle=hair=>{
  const {pixels,width,height}=hair.atlas,m=hair.positions.length/3,all=[[],[],[]];
  for(let i=0;i<m;i++) {const k=4*(Math.floor(hair.uvs[2*i+1]*height)*width+Math.floor(hair.uvs[2*i]*width));for(let c=0;c<3;c++) all[c].push(pixels[k+c]);}
  return all.map(l=>l.sort((a,b)=>a-b)[m>>1]);
};
test("black hair that shines stays black, dark-yellow hair yellow, and gray hair gray",()=>{
  const black=middle(growHair(face,filmed([30,28,27]))), yellow=middle(growHair(face,filmed([168,136,83]))), gray=middle(growHair(face,filmed([166,165,161])));
  assert.ok(Math.max(...black)<62,`black came out ${black}`);                                    // the mean of the film is 84
  assert.ok(yellow[0]>135 && yellow[0]-yellow[2]>62,`dark yellow came out ${yellow}`);           // in the film 75 apart without the shine, 58 with it
  assert.ok(Math.min(...gray)>135 && Math.max(...gray)-Math.min(...gray)<14,`gray came out ${gray}`);
});
test("the model is asked for hair twice, the second time with the strands run together",async()=>{
  const {findHair,softened,filled}=await import("../../web/facefit/hair_mask.js");
  const striped=new Uint8ClampedArray(4*40*40).fill(255);for(let i=0;i<1600;i++) for(let c=0;c<3;c++) striped[4*i+c]=i%40%2 ? 200 : 0;
  const soft=softened({data:striped,width:40,height:40}).data;assert.ok(soft.every((v,o)=>o%4===3 ? v===255 : Math.abs(v-100)<20));
  globalThis.ImageData??=class {constructor(data,width,height) {Object.assign(this,{data,width,height});}};
  // Hair of fine strands on the left half, smooth skin on the right; the plain answer misses most of both, the second calls both hair.
  const picture=()=>({data:Uint8ClampedArray.from({length:4*60*80},(_,o)=>o%4===3 ? 255 : (o>>2)%60<30 ? ((o>>2)%3 ? 60 : 160) : 150),width:60,height:80,x0:0,y0:0,scale:1});
  let asked=0;const load=async()=>({close() {},segment({width,height}) {const second=asked++%2;
    return {confidenceMasks:[{close() {},getAsFloat32Array:()=>Float32Array.from({length:width*height},(_,i)=>i<2*width ? 0 : second ? .9 : .2)}]};}});
  const frames=await findHair(Array.from({length:20},(_,k)=>({yaw:8*k-76,pitch:0,time:k,picture:picture()})),()=>{},load);
  const {mask}=frames.find(f=>f.head).head;assert.ok(mask[40*60+10]>220,`strands ${mask[40*60+10]}`);assert.ok(mask[40*60+50]<60,`smooth skin ${mask[40*60+50]}`);assert.equal(asked%2,0);
  const hole=Uint8Array.from({length:400},(_,k)=>k%20>7&&k%20<12&&k>140&&k<240 ? 10 : 250);hole[0]=0;assert.ok(filled(hole,Uint8Array.from(hole,(v,k)=>k ? 250 : 0),20).slice(1).every(v=>v===250));
});
