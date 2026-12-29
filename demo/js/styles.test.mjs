// The hairstyles to try on: grown from numbers, so everything about them can be checked without a picture.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {STYLES,COLORS,groom,wear} from "../../web/facefit/styles.js";
import {RIM,fitHead,makeBust,skin} from "../../web/facefit/head.js";

const model=JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));
const flat=model.positions.flat(), grown=Object.fromEntries(Object.keys(STYLES).map(id=>[id,groom(id)]));
const each=(g,f)=>{for(let i=0;i<g.points.length;i+=3) f(g.points[i],g.points[i+1],g.points[i+2],(i/3)%g.rows);};
const at=(warp,p)=>warp(p[0],p[1],p[2],[0,0,0]);
// Other people: broader, longer, and one side of the jaw fuller than the other.
const people={
  same:p=>p, wide:([x,y,z])=>[1.12*x,y,z], long:([x,y,z])=>[x,1.1*y,.96*z],
  uneven:([x,y,z])=>[x+(x>0 && y<0 ? .7*Math.exp(-((x-6)**2+(y+5)**2)/12) : 0),y,z],
  tiny:([x,y,z])=>[x/40+.1,y/40-.02,z/40],
};

test("24 styles, 18 for women and 6 for men, half Japanese and half Korean, with names and colours",()=>{
  const notes=Object.values(STYLES).map(s=>s.note);
  assert.equal(notes.length,24);
  for(const [k,n] of [["日系 · 女",9],["韩系 · 女",9],["日系 · 男",3],["韩系 · 男",3]]) assert.equal(notes.filter(v=>v===k).length,n,k);
  assert.equal(new Set(Object.values(STYLES).map(s=>s.name)).size,24);
  for(const s of Object.values(STYLES)) assert.ok(COLORS[s.color],s.color);
});

test("every style is grown whole, the same each time, on the outside of the head",()=>{
  for(const [id,g] of Object.entries(grown)) {
    assert.ok(g.strands>.97*(STYLES[id].strands||8200),id+" "+g.strands);
    const tied=STYLES[id].ties;
    let inside=0,off=0;
    each(g,(x,y,z)=>{
      if(!Number.isFinite(x+y+z)) throw Error(id);
      const d=skin(x,y,z);
      if(d<-.05) inside++;
      if(d>6.5 && !tied) off++;
    });
    const n=g.points.length/3;
    assert.ok(inside/n<.012,id+" in the head "+inside/n);
    assert.ok(off/n<.004,id+" flies off "+off/n);
  }
  assert.deepEqual(groom("leaf").points,grown.leaf.points);
});

test("the shapes are what their names say",()=>{
  const low=(g,pick,q=.02)=>{const v=[];each(g,(x,y,z,r)=>{if(r===g.rows-1 && pick(x,y,z)) v.push(y);});v.sort((a,b)=>a-b);return v[v.length*q|0];};
  const back=(x,y,z)=>z<-10, end=id=>low(grown[id],back);
  assert.ok(end("sharp")<-7.5 && end("sharp")>-11,"chin length");
  assert.ok(end("tassel")<-7.5 && end("tassel")>-11.5);
  assert.ok(end("kubire")<-15 && end("hush")<-13 && end("waves")<-20,"long");
  assert.ok(end("wolf")<-9 && end("wolf")>-13,"a long nape");
  for(const id of ["feather","shadow","comma","twist","bixie","handsome","micro"]) assert.ok(end(id)>-7,id+" is short: "+end(id));
  // A see-through waist: closer to the neck than the hair above and below it.
  const reach=(id,a,b)=>{const v=[];each(grown[id],(x,y,z)=>{if(y>a && y<b && z<-6) v.push(Math.abs(x));});v.sort((p,q)=>p-q);return v[v.length*.95|0];};
  assert.ok(reach("kubire",-10.5,-8.5)<reach("kubire",0,3)-1.5);
  // Eyes: no style covers both. A blunt bob without a fringe leaves the forehead free.
  for(const [id,g] of Object.entries(grown)) {
    let left=0,right=0,brow=0;
    each(g,(x,y,z)=>{if(z>2 && y>.6 && y<3) {if(x>1.5 && x<5) left++;if(x<-1.5 && x>-5) right++;}if(z>3 && y>4.5 && y<6.5 && Math.abs(x)<2) brow++;});
    assert.ok(Math.min(left,right)<900,id+" hides the eyes "+left+" "+right);
    if(["sharp","feather"].includes(id)) assert.ok(brow<700,id+" forehead "+brow);
  }
});

test("hair that is gathered goes to its tie, and only the rest hangs",()=>{
  for(const id of ["twinbuns","pony","topbun","halfup"]) {
    const {ties}=STYLES[id], g=grown[id];
    let through=0;
    for(let s=0;s<g.strands;s++) {
      let near=9;
      for(let r=0;r<g.rows;r++) for(const {at:[x,y,z]} of ties) {const o=3*(s*g.rows+r);near=Math.min(near,Math.hypot(g.points[o]-x,g.points[o+1]-y,g.points[o+2]-z));}
      if(near<2.2) through++;
    }
    assert.ok(through/g.strands>(id==="halfup" ? .3 : .75),id+" "+(through/g.strands).toFixed(2));
    let low=0,high=0;each(g,(x,y,z)=>{if(y<-7) low++;if(y>16.5) high++;});
    assert.equal(low>300,id==="halfup",id+" hangs "+low);
    if(id!=="halfup") assert.ok(high>2000,id+" stands "+high);
  }
});

test("cuts in steps keep their steps",()=>{
  // The hime cut's side pieces end at the jaw while the back is long; the jellyfish cut is a bowl over long, thin hair.
  const ends=(id,where)=>{const v=[];const g=grown[id];for(let i=(g.rows-1);i<g.points.length/3;i+=g.rows) {const p=[g.points[3*i],g.points[3*i+1],g.points[3*i+2]];if(where(...p)) v.push(p[1]);}return v;};
  const panel=ends("hime",(x,y,z)=>z>-3 && Math.abs(x)>6 && y>-7 && y<-3), back=ends("hime",(x,y,z)=>y<-14);
  assert.ok(panel.length>250 && back.length>3000,panel.length+" "+back.length);
  const bowl=ends("jelly",(x,y,z)=>y>-7 && y<-1.5).length, trail=ends("jelly",(x,y,z)=>y<-11).length, between=ends("jelly",(x,y,z)=>y<=-7 && y>=-11).length;
  assert.ok(bowl>3500 && trail>700 && between<.1*bowl,[bowl,trail,between].join());
});

test("hair that falls past the ears covers them",()=>{
  // On a level through the ear, some strand is further out than the ear's rim (9.6 from the middle) on both sides.
  for(const id of ["kubire","tassel","flick","hush","sharp","waves","jelly","wide","curlbob","hippie"]) for(const s of [1,-1]) {
    let out=0;each(grown[id],(x,y,z)=>{if(s*x>9.3 && y>-.5 && y<2.5 && z>-7.5 && z<-4) out++;});
    assert.ok(out>150,id+" "+s+" "+out);
  }
});

test("a style and its head follow the face they are put on",()=>{
  for(const [who,change] of Object.entries(people)) {
    const points=model.positions.map(change), warp=fitHead(flat,points.flat()), unit=warp.size;
    if(who==="same") assert.ok(Math.abs(unit-1)<.01);
    if(who==="tiny") assert.ok(Math.abs(unit-1/40)<.001);
    const face={positions:points.flat(),triangles:Uint32Array.from(model.triangles.flat())};
    const bust=makeBust(flat,warp,()=>[.8,.6,.5],{face}), used=new Set(bust.indices);
    assert.ok(bust.positions.every(Number.isFinite) && bust.colors.every(v=>v>=0 && v<=1));
    // The head meets the face along the face's edge: no gap that the background shows through.
    let worst=0;
    for(const i of RIM) {
      const p=points[i];let best=Infinity;
      for(let k=0;k<bust.positions.length;k+=3) if(used.has(k/3)) best=Math.min(best,Math.hypot(bust.positions[k]-p[0],bust.positions[k+1]-p[1],bust.positions[k+2]-p[2]));
      worst=Math.max(worst,best/unit);
    }
    assert.ok(worst<.75,who+" rim gap "+worst.toFixed(2));
    // And no nose, eye or lip is buried in it.
    for(const i of [1,4,33,263,61,291,0,17,159,386]) {
      const p=points[i];let front=-Infinity;
      for(let k=0;k<bust.positions.length;k+=3) if(used.has(k/3) && Math.hypot(bust.positions[k]-p[0],bust.positions[k+1]-p[1])<.5*unit) front=Math.max(front,bust.positions[k+2]);
      assert.ok(front<p[2],who+" "+i+" is behind the stand-in head");
    }
    const w=wear(grown.kubire,warp);
    assert.equal(w.index.length,6*14*grown.kubire.strands);
    assert.ok(Math.max(...w.index.subarray(-6))<w.position.length/3 && w.position.every(Number.isFinite));
  }
  const a=at(fitHead(flat,model.positions.map(people.wide).flat()),[9,3,-6]);
  assert.ok(a[0]>9.4 && a[0]<10.4,"a broader face gets a broader head");
});
