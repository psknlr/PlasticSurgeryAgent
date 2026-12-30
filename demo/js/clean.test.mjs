// What keeps a model clean: views with shut or wandering eyes, hair on the skin, light that wandered, pressed ears. No assets.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eyeFaults,eyesOf,watchEyes} from "../../web/facefit/eyes.js";
import {createSweep,FAST} from "../../web/facefit/sweep.js";
import {fuse} from "../../web/facefit/fit_texture.js";
import {fitViews} from "../../web/facefit/fit_geometry.js";
import {agreeing,cutAlong} from "../../web/facefit/hair.js";
import {keepFull,runOn} from "../../web/facefit/sides.js";
import {smaller} from "../../web/facefit/crop.js";
import {neighbours} from "../../web/facefit/surface.js";

const model=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
const W=1500,H=2000,F=2100;
// 478 landmarks of the template from one side, with irises: `lids` closes the eyes, `aside` moves the gaze (eye widths).
function view(yaw,{pitch=0,lids=1,aside=0,...rest}={}) {
  const [a,b]=[yaw,pitch].map(v=>v*Math.PI/180);
  const right=[Math.cos(a),0,-Math.sin(a)],up=[-Math.sin(a)*Math.sin(b),Math.cos(b),-Math.cos(a)*Math.sin(b)],out=[Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)];
  const p=model.positions.map(q=>[...q]), mid=(i,j,t)=>[0,1,2].map(k=>p[i][k]+t*(p[j][k]-p[i][k]));
  for(const [top,low] of [[159,145],[386,374]]) p[top]=mid(low,top,lids);
  // An eye on the camera: the iris goes against the turn.
  const at=.5-.006*yaw+aside;
  p.push(...Array.from({length:5},()=>mid(33,133,at)),...Array.from({length:5},()=>mid(362,263,at)));
  const landmarks=p.map(q=>{const dot=v=>v[0]*q[0]+v[1]*q[1]+v[2]*q[2],d=42-dot(out);return {x:.5+dot(right)*F/d/W,y:.5-dot(up)*F/d/H,z:0};});
  return {yaw,pitch,roll:0,landmarks,width:W,height:H,role:"capture",sharpness:300,ok:true,...rest};
}

test("a blink and a glance aside are told from open eyes that stay on the camera while the head turns",()=>{
  const turn=[];for(let y=-60;y<=60;y+=4) turn.push(view(y,{lids:y===0 ? .15 : 1,aside:y===12 ? .2 : 0}));
  const faults=eyeFaults(turn), at=y=>faults[turn.findIndex(v=>v.yaw===y)];
  assert.ok(at(0)>.8 && at(12)>.8);
  assert.ok(turn.every((v,i)=>v.yaw===0 || v.yaw===12 || faults[i]<.05));
  // Eyes that are always narrow, or shut, are that person's; without irises nothing is said.
  assert.ok(eyeFaults(turn.map(v=>view(v.yaw,{lids:.35}))).every(f=>f<.05));
  assert.equal(eyesOf(turn[0].landmarks.slice(0,468),W,H),null);
});

test("while filming, a view with open eyes takes the place of a blink from the same direction",()=>{
  const judge=watchEyes();
  for(let k=0;k<30;k++) assert.ok(judge(view(-15+k))<.05);
  assert.ok(judge(view(3,{lids:.1}))>.8);
  const sweep=createSweep(FAST);let time=0;
  for(let k=0;k<40;k++) sweep.offer(view(-30+.5*k,{time:time+=1000}));
  assert.ok(sweep.offer(view(10,{lids:.1,time:time+=1000})));
  assert.ok(sweep.offer(view(10.5,{time:time+=1000})),"as sharp, but with open eyes");
  assert.ok(!sweep.frames().some(v=>v.fault>.5));
});

test("hair over the forehead and its shadow stay off the skin, and light that wandered leaves no border",()=>{
  const plain=[205,160,140], hair=[45,34,28];
  const frames=[-62,-44,-34,-22,-11,0,11,22,34,44,62,5,-5].map(yaw=>{
    const f=view(yaw), w=375,h=500, data=new Uint8ClampedArray(4*w*h), mask=new Uint8Array(w*h);
    const brow=Math.min(f.landmarks[105].y,f.landmarks[334].y)*h-14, gain=1-.006*yaw;     // lit from one side
    for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) {
      const on=y<brow-8, c=on ? hair : plain, dim=y<brow ? .5 : 1;
      data.set([c[0]*gain*dim,c[1]*gain*dim,c[2]*gain*dim,255],4*i);mask[i]=on ? 255 : 0;
    }
    f.crop={data,width:w,height:h,x0:0,y0:0,scale:.25};
    f.head={picture:{data,width:w,height:h,x0:0,y0:0,scale:.25},mask};
    return f;
  });
  const size=256,{pixels,seen,covered}=fuse(fitViews(model,frames),size), at=i=>4*(Math.floor(model.uvs[i][1]*size)*size+Math.floor(model.uvs[i][0]*size));
  assert.ok(covered>.03);
  const near=(o,c)=>[0,1,2].every(k=>Math.abs(pixels[o+k]-c[k])<45);
  for(const i of [10,151,109,338]) assert.ok(near(at(i),[...pixels.slice(at(9),at(9)+3)]),"forehead "+i+" is skin");
  assert.equal(seen[at(10)/4],0);                        // and marked as not seen
  // Across the cheeks and the nose no step from one texel to the next.
  for(const row of [195,5,205].map(i=>Math.floor(model.uvs[i][1]*size))) for(let x=70;x<186;x++) {
    const o=4*(row*size+x);assert.ok(Math.abs(pixels[o]-pixels[o+4])<9,"row "+row+" at "+x);
  }
});

// The template filmed from a dozen sides, coloured by `skin(place in the picture, view, brow)`; brow: whether that is on a brow.
const film=(skin,hairy=()=>false)=>[-62,-44,-34,-22,-11,0,11,22,34,44,62,5,-5].map(yaw=>{
  const f=view(yaw), w=375,h=500, data=new Uint8ClampedArray(4*w*h), mask=new Uint8Array(w*h);
  const at=i=>[f.landmarks[i].x*w,f.landmarks[i].y*h];
  const rings=[[70,63,105,66,107,55,65,52,53,46],[300,293,334,296,336,285,295,282,283,276]].map(r=>r.map(at));
  const inside=(x,y,r)=>{let on=false;for(let i=0,j=r.length-1;i<r.length;j=i++) if(r[i][1]>y!==r[j][1]>y && x<(r[j][0]-r[i][0])*(y-r[i][1])/(r[j][1]-r[i][1])+r[i][0]) on=!on;return on;};
  for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) {
    const brow=rings.some(r=>inside(x,y,r));
    data.set([...skin({x,y,at,yaw,brow}),255],4*i);mask[i]=hairy({x,y,at,yaw,brow}) ? 255 : 0;
  }
  f.crop={data,width:w,height:h,x0:0,y0:0,scale:.25};
  f.head={picture:{data,width:w,height:h,x0:0,y0:0,scale:.25},mask};
  return f;
});
const texture=(frames,size=256)=>{const {pixels}=fuse(fitViews(model,frames),size);return (i,j=i)=>{const [u,v]=[0,1].map(k=>Math.floor((model.uvs[i][k]+model.uvs[j][k])/2*size)), o=4*(v*size+u);return [...pixels.slice(o,o+3)];};};

test("bangs are taken off the skin and the brows below them stay, though the mask calls them hair",()=>{
  const bangs=({y,at})=>y<Math.min(at(105)[1],at(334)[1])-9;
  const at=texture(film(o=>bangs(o) ? [45,34,28] : o.brow ? [120,85,70] : [205,160,140],o=>bangs(o) || o.brow));
  for(const [i,j] of [[63,53],[105,52],[66,65],[293,283],[334,282],[296,295]]) assert.ok(at(i,j)[0]<150,"brow "+i+" "+at(i,j));
  assert.ok(at(151)[0]>170,"forehead "+at(151));
});

test("a highlight that wanders over the skin while the head turns is not painted on it",()=>{
  // It stays where it is in the picture, near the middle of the cheek, and is there in some views only.
  const lamp=({x,y,at,yaw})=>yaw>8 && yaw<40 && Math.hypot(x-at(425)[0],y-at(425)[1])<13, plain=film(()=>[190,140,120]), shiny=film(o=>lamp(o) ? [250,246,244] : [190,140,120]);
  const was=texture(plain)(425), is=texture(shiny)(425);
  assert.ok(is.every((v,k)=>Math.abs(v-was[k])<14),was+" -> "+is);
});

test("a smaller picture keeps its place in the photograph and the mean of what it covers",()=>{
  const width=60,height=90,data=new Uint8ClampedArray(4*width*height);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) data.set([(x&1)*200,y,100,255],4*(y*width+x));
  const p={data,width,height,x0:7,y0:9,scale:.5}, s=smaller(p,30);
  assert.deepEqual([s.width,s.height,s.x0,s.y0],[20,30,7,9]);assert.ok(Math.abs(s.scale-.5/3)<1e-9);
  assert.ok(Math.abs(s.data[2]-100)<1 && s.data[0]>60 && s.data[0]<140);
  assert.equal(smaller(p,90),p);
});

test("a mesh is cut where a level passes 0, not along its triangles, and stays whole",()=>{
  const n=9,p=[],t=[];
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) p.push(x,y,0);
  for(let y=0;y<n-1;y++) for(let x=0;x<n-1;x++) {const a=y*n+x;t.push(a,a+1,a+n,a+1,a+n+1,a+n);}
  const level=Float32Array.from({length:n*n},(_,i)=>3.3-Math.hypot(p[3*i]-4,p[3*i+1]-4)), cut=cutAlong({p:Float32Array.from(p),t:Uint32Array.from(t)},level);
  let area=0;
  for(let q=0;q<cut.t.length;q+=3) {
    const [a,b,c]=[0,1,2].map(k=>3*cut.t[q+k]), s=.5*((cut.p[b]-cut.p[a])*(cut.p[c+1]-cut.p[a+1])-(cut.p[c]-cut.p[a])*(cut.p[b+1]-cut.p[a+1]));
    assert.ok(s>0);area+=s;
  }
  assert.ok(Math.abs(area-Math.PI*3.3**2)<1.2);
  const count=new Map();for(let q=0;q<cut.t.length;q+=3) for(let k=0;k<3;k++) {const a=cut.t[q+k],b=cut.t[q+(k+1)%3],e=Math.min(a,b)+","+Math.max(a,b);count.set(e,(count.get(e)||0)+1);}
  for(const [e,m] of count) if(m===1) for(const i of e.split(",")) assert.ok(Math.abs(Math.hypot(cut.p[3*i]-4,cut.p[3*i+1]-4)-3.3)<.25);
});

test("an ear is never pressed flat, and one of an ordinary size is left alone",()=>{
  const bend=(x,y,z)=>{const B=new Float64Array(24);B[0]=x;B[9]=y;B[18]=z;return B;};
  const flat=bend(.1,1.1,1);keepFull(flat);
  assert.ok(Math.abs(flat[0]-.68)<1e-6 && Math.abs(flat[9]-1.1)<1e-6);
  const fine=bend(.9,1.1,1);keepFull(fine);assert.deepEqual([...fine],[...bend(.9,1.1,1)]);
});

test("seen colours run on over the skin beside them and fade into the plain ones",()=>{
  const n=30,t=[];for(let x=0;x<n-1;x++) t.push(2*x,2*x+2,2*x+1,2*x+1,2*x+2,2*x+3);
  const plain=new Float32Array(6*n).fill(.6), seen=new Float32Array(8*n);
  for(const i of [0,1,2,3]) seen.set([.3,.3,.3,1],4*i);
  const out=runOn(seen,plain,neighbours({triangles:Uint32Array.from(t),n:2*n}));
  assert.ok(out[0]<.36 && out[3*10]<.5);
  for(let i=2;i<2*n-2;i+=2) assert.ok(out[3*i+6]>=out[3*i]-1e-4 && out[3*i+6]-out[3*i]<.08);
});

test("a picture whose hair mask slipped or failed has no say in the hair's shape",()=>{
  const w=300,h=300,turn=(yaw,slip=0,size=11)=>{
    const a=yaw*Math.PI/180,mask=new Uint8Array(w*h),g=600,d=60;
    const right=[Math.cos(a),0,-Math.sin(a)],view=[Math.sin(a),0,Math.cos(a)], c=[0,5,-5.6], depth=d-view[2]*c[2]-view[0]*c[0];
    const x0=w/2-.5+g*(right[2]*c[2])/depth,y0=h/2-.5-g*5/depth+slip,r=size*g/depth;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) if((x-x0)**2+(y-y0)**2<r*r && y<y0+20) mask[y*w+x]=255;
    return {yaw,pitch:0,mask,picture:{width:w,height:h,x0:0,y0:0,scale:1},cam:{f:g,right,up:[0,1,0],view,tx:0,ty:0,d,frame:{width:w,height:h}}};
  };
  const good=[];for(let y=-70;y<=70;y+=7) good.push(turn(y,0,11+.01*y));
  assert.equal(agreeing(good).length,good.length);
  const mixed=good.map((v,k)=>k===6 ? turn(v.yaw,38) : k===14 ? turn(v.yaw,0,7) : v), kept=agreeing(mixed);
  assert.deepEqual(mixed.filter(v=>!kept.includes(v)),[mixed[6],mixed[14]]);
});
