// The preview's own looks: hair that shines along its strands, and eyes that are found and lit anew.
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../../plasticraft/api/static/vendor/three/three.min.js";
import {comb,hairOf} from "../../web/facefit/sheen.js";
import {findEyes,gleam,glow,still} from "../../web/facefit/gaze.js";

// Hair round an upright post: a shell, and strands that run down it.
function post() {
  const positions=[],normals=[],at=[],indices=[];
  for(let y=0;y<20;y++) for(let a=0;a<40;a++) {const x=Math.cos(a*Math.PI/20),z=Math.sin(a*Math.PI/20);positions.push(6*x,y*.5,6*z);normals.push(x,0,z);}
  for(let s=0;s<60;s++) for(let j=0;j<8;j++) {const a=s*Math.PI/30;if(j) indices.push(at.length/3-1,at.length/3);at.push(6.05*Math.cos(a),8-j*.45,6.05*Math.sin(a));}
  const n=positions.length/3,m=at.length/3;
  return {hair:{positions:Float32Array.from(positions),normals:Float32Array.from(normals),uvs:new Float32Array(2*n),indices:new Uint32Array([0,1,40]),observed:new Float32Array(n).fill(1)},
    strands:{positions:Float32Array.from(at),colors:new Float32Array(4*m).fill(.1),indices:Uint32Array.from(indices),observed:new Float32Array(m).fill(1)}};
}
test("hair knows which way it runs: along its strands on the shell, and outwards at every strand",()=>{
  const {hair,strands}=post(),{along,normals,tangents,first}=comb(hair,strands,1);
  assert.equal(first.reduce((s,v)=>s+v),60);
  for(let i=0;i<along.length/3;i++) assert.ok(Math.abs(along[3*i+1])>.99);
  for(let i=0;i<first.length;i++) {
    const q=strands.positions.subarray(3*i,3*i+3),out=(q[0]*normals[3*i]+q[2]*normals[3*i+2])/Math.hypot(q[0],q[2]);
    assert.ok(out>.97 && Math.abs(tangents[3*i+1])>.99);
  }
  const plain=comb(hair,null,1);                       // without strands it hangs along the shell
  assert.ok(plain.along.every(Number.isFinite) && Math.abs(plain.along[1])>.99);
});
test("a strand is drawn a piece a joint and never across to the next strand",()=>{
  const {hair,strands}=post(),owned=[],made=hairOf(T,hair,strands,new T.Texture(),1,owned),lines=made.mesh.children[0].geometry,{normA,normB}=lines.attributes;
  assert.equal(lines.instanceCount,strands.positions.length/3-1);
  let hidden=0;for(let i=0;i<lines.instanceCount;i++) {if(normB.getW(i)<.5) hidden++;assert.ok(Math.abs(normB.getX(i)-normA.getX(i+1))<1e-6);}
  assert.equal(hidden,59);                             // the breaks between sixty strands
  made.show("clay");assert.equal(made.mesh.material.uniforms.how.value,1);assert.equal(lines.attributes.a.count,strands.positions.length/3);
  for(const o of owned) o.dispose();
});

// A flat face with a drawn pair of eyes: 22 px a centimetre.
function face({spot=true,shut=false}={}) {
  const size=512,N=41,PER=22,positions=[],uvs=[],indices=[],px=new Uint8ClampedArray(4*size*size);
  const put=(x,y)=>{positions.push(x,y,0);uvs.push((size/2+x*PER)/size,(size/2-y*PER)/size);};
  const marks={33:[-4.6,0],133:[-1.7,0],159:[-3.2,.5],145:[-3.2,-.5],362:[1.7,0],263:[4.6,0],386:[3.2,.5],374:[3.2,-.5]};
  for(let i=0;i<468;i++) put(...marks[i]||[(i%20-10)*.9,Math.floor(i/20)*.7-8]);
  const from=positions.length/3;for(let j=0;j<N;j++) for(let i=0;i<N;i++) put((i/(N-1)-.5)*20,(j/(N-1)-.5)*16);
  for(let j=0;j<N-1;j++) for(let i=0;i<N-1;i++) {const a=from+j*N+i;indices.push(a,a+1,a+N,a+1,a+N+1,a+N);}
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const X=(x+.5-size/2)/PER,Y=(size/2-y-.5)/PER;let c=[190,140,115];
    for(const [cx,s] of [[-3.1,1],[3.1,-1]]) {
      const a=X-cx,d=Math.hypot(a,Y-.03);
      if(shut || !(Y<.5-.22*a*a && Y>-.48+.2*a*a)) continue;
      c=d<.6 ? d<.22 ? [20,18,18] : [90,60,40] : [225,225,228];
      if(spot && Math.hypot(a-.18*s,Y-.22)<.09) c=[255,255,255];
    }
    px.set([...c,255],4*(y*size+x));
  }
  return {positions:Float32Array.from(positions),uvs:Float32Array.from(uvs),indices:Uint32Array.from(indices),px,size};
}
test("an eye is found in the face's picture: its iris, and where the lids end",()=>{
  const f=face(),eyes=findEyes(f,f.px,f.size,1);
  assert.equal(eyes.length,2);
  eyes.forEach((e,k)=>{
    assert.ok(Math.hypot(e.at[0]-[-3.1,3.1][k],e.at[1]-.03)<.08 && Math.abs(e.r-.6)<.06);
    assert.ok(Math.abs(e.at[1]+e.top[0]-.5)<.08 && Math.abs(e.at[1]+e.low[0]+.48)<.08 && e.top[2]<-.1 && e.low[2]>.1);
  });
  const shut=face({shut:true});assert.equal(findEyes(shut,shut.px,shut.size,1).length,0);
});
test("the film's light is taken off the iris and nothing else is touched",()=>{
  const f=face(),clean=face({spot:false}),eyes=findEyes(f,f.px,f.size,1);
  assert.ok(still(eyes,f,f.px,f.size,1)>10);
  let most=0,beyond=0;
  for(let i=0;i<f.px.length;i+=4) {const d=Math.abs(f.px[i]-clean.px[i]),x=(i/4%f.size-256)/22,y=(256-Math.floor(i/4/f.size))/22;
    if(Math.min(Math.hypot(x+3.1,y),Math.hypot(x-3.1,y))<.5) most=Math.max(most,Math.hypot(x+3.1-.18,y-.22)<.06||Math.hypot(x-3.1+.18,y-.22)<.06 ? d : 0);else if(d) beyond++;}
  assert.ok(most<75,String(most));              // it was 165; what is left is the edge of the pupil, which the iris found here misses by a hairassert.equal(beyond,0);
});
test("the eyes' light finds its places in the face's shader",()=>{
  const shader={uniforms:{},vertexShader:T.ShaderLib.basic.vertexShader,fragmentShader:T.ShaderLib.basic.fragmentShader};
  gleam(T,[],1)(shader);
  const material={onBeforeCompile:gleam(T,[],1)},both={uniforms:{},vertexShader:T.ShaderLib.basic.vertexShader,fragmentShader:T.ShaderLib.basic.fragmentShader};
  glow(material);material.onBeforeCompile(both);       // the skin's light first, then the eyes'
  assert.ok(both.fragmentShader.indexOf("=glow(diffuseColor")>0 && both.fragmentShader.indexOf("=glow(diffuseColor")<both.fragmentShader.indexOf("=wet(wet("));
  assert.ok(shader.vertexShader.includes("vAt=position;") && shader.fragmentShader.includes("wet(wet(diffuseColor.rgb") && shader.uniforms.eyes.value.length===2);
});

test("hair painted on a filmed head is told from its skin, whatever the two colours", async () => {
  const {skinned} = await import("../../web/facefit/head.js");
  // A strip of corners: skin, then skin in the shade, then hair.
  const strip = (skin, hair) => Float32Array.from({ length: 90 }, (_, i) => i < 30 ? skin[i % 3] : i < 60 ? .6 * skin[i % 3] : hair[i % 3]);
  const triangles = Uint32Array.from({ length: 84 }, (_, i) => Math.floor(i / 3) + i % 3);
  for (const [skin, hair] of [[[.81, .60, .55], [.17, .15, .12]], [[.74, .60, .63], [.44, .49, .53]], [[.87, .70, .68], [.54, .41, .26]], [[.45, .30, .24], [.12, .10, .10]]]) {
    const is = skinned(strip(skin, hair), hair, skin, triangles);
    assert.ok(is.subarray(0, 16).every((v) => v > .9), `skin stays, ${[...is]}`);
    assert.ok(is.subarray(21).every((v) => v < .05), "hair goes");
  }
  const alike = skinned(strip([.6, .5, .4], [.58, .49, .38]), [.58, .49, .38], [.6, .5, .4], triangles);
  assert.ok(alike.every((v) => v === 1), "too much alike to tell apart");
});

test("only single hairs take the light's own colour, and as much of it as the film showed", () => {
  const unit=1,h=post();
  const of=shine=>{const o=[],{mesh}=hairOf(T,{...h.hair,shine},h.strands,new T.Texture(),unit,o);return [mesh.material,mesh.children[0].material];};
  const [shell,thread]=of(.0077);
  assert.match(shell.fragmentShader,/shown\([^;]*vSeen,0\.\)/);      // what lies between the hairs stays its own dark colour
  assert.match(thread.fragmentShader,/shown\([^;]*vSeen,1\.\)/);
  const gleam=[undefined,.0077,.0156,.07].map(v=>of(v)[1].uniforms.gleam.value);
  assert.deepEqual([gleam[0],gleam[1],gleam[3]],[.5,.5,1]);assert.ok(gleam[2]>.8 && gleam[2]<.9);
});
