import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fitViews, interpolating, subdivide } from "../../web/facefit/fit_geometry.js";
import { encodeFace } from "../../web/facefit/fit.js";
import { bake } from "../../web/facefit/fit_texture.js";
import { parseTwinGlb } from "../../plasticraft/api/static/js/twin_evidence.js";

const model = JSON.parse(readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url)));

// Generate noiseless 2D correspondences from a known asymmetric camera set.
// Z is deliberately unusable. The fitter must solve for shape using XY alone.
function capture(yaw, pitch=0, positions=model.positions) {
  const [a,b]=[yaw,pitch].map(deg=>deg*Math.PI/180);
  const landmarks=positions.map(([x,y,z])=>{
    const X=Math.cos(a)*x-Math.sin(a)*z;
    const depth=Math.sin(a)*x+Math.cos(a)*z;
    const Y=Math.cos(b)*y-Math.sin(b)*depth;
    const s=2500/(55-Math.sin(b)*y-Math.cos(b)*depth);
    return {x:.5+s*X/1500,y:.5-s*Y/2000,z:NaN};
  });
  return {role:"capture",yaw,pitch,width:1500,height:2000,landmarks};
}

test("calibrated test projections recover camera poses and shape, excluding all holdouts",()=>{
  const frames=[capture(-46,-12),capture(0),capture(36,18)];
  frames.push({role:"holdout", get landmarks(){throw Error("holdout was read");}});
  const fit=fitViews(model,frames);
  assert.equal(fit.cams.length,3);
  assert.ok(fit.medianReprojectionPx<1e-5);
  for (const c of fit.cams) {
    assert.ok(Math.abs(c.angle-c.frame.yaw)<1e-5);
    assert.ok(Math.abs(c.pitch-c.frame.pitch)<1e-5);
  }
  for (const [i,p] of fit.positions.entries()) {
    assert.ok(p.every((v,j)=>Math.abs(v-model.positions[i][j])<1e-5));
  }
});

test("2D views change local shape and one large outlier cannot dominate it",()=>{
  const [x0,y0,z0]=model.positions[1];
  const changed=model.positions.map(([x,y,z])=>[x,y,z+.48*Math.exp(-((x-x0)**2+(y-y0)**2)/2)]);
  const frames=[-60,-35,0,35,60].map(a=>capture(a,0,changed));
  frames[2].landmarks[1].x+=.16;
  const fit=fitViews(model,frames);
  assert.ok(fit.positions[1][2]>z0+.15 && fit.positions[1][2]<z0+.52);
  assert.ok(Math.abs(fit.positions[1][0]-x0)<.1);
  assert.ok(fit.medianReprojectionPx<1.6);
});

test("missing coverage, repeated views with invented yaw, and invalid landmarks fail closed",()=>{
  assert.throws(()=>fitViews(model,[capture(-30),capture(0),{...capture(32),role:"holdout"}]),/至少/);
  assert.throws(()=>fitViews(model,[capture(0),capture(31),capture(51)]),/视角不足/);
  assert.throws(()=>fitViews(model,[capture(0),{...capture(0),yaw:-25},{...capture(0),yaw:25}]),/视角不足/);
  const broken=capture(-30);
  broken.landmarks[47].x=Infinity;
  assert.throws(()=>fitViews(model,[broken,capture(0),capture(30)]),/关键点/);
});

test("UV fusion samples multiple views and keeps cosmetic fill out of the observed mask",async(t)=>{
  // Substitute only browser JPEG decoding/encoding: red on one side, green
  // centrally and blue on the opposite side of a known synthetic surface.
  const frames=[capture(-60),capture(0),capture(60)];
  frames.forEach((f,k)=>{ f.blob=k; });
  const fit=fitViews(model,frames);
  let result;
  const context={
    drawImage(image){this.camera=image.camera;},
    getImageData(){
      const data=new Uint8ClampedArray(64*64*4);
      for(let i=this.camera;i<data.length;i+=4) data[i]=255;
      return {data,width:64,height:64};
    },
    createImageData(w,h){return {data:new Uint8ClampedArray(4*w*h)};},
    putImageData(image){result=image.data;},
  };
  const createElement=()=>({
    getContext:()=>context,
    toBlob:callback=>callback(new Blob([result],{type:"image/jpeg"})),
  });
  const previous={document:globalThis.document,createImageBitmap:globalThis.createImageBitmap};
  t.after(()=>{
    for (const [k,v] of Object.entries(previous)) {
      if(v===undefined) delete globalThis[k]; else globalThis[k]=v;
    }
  });
  globalThis.document={createElement};
  globalThis.createImageBitmap=async camera=>({camera,width:1500,height:2000,close(){}});
  const texture=await bake(fit,128,()=>{});
  assert.equal(texture.textureViews,3);
  assert.equal(texture.seen[0],0);
  assert.ok(result[0]+result[1]+result[2]>250,"border texel is filled without claiming observation");
  for (let k=0;k<3;k++) {
    assert.ok(texture.seen.some((v,i)=>v===1 && result[4*i+k]>170),"each camera contributes in its most visible region");
  }
});

test("the dense surface passes through the fitted points instead of shrinking inside them",()=>{
  const dense=mesh=>subdivide(subdivide(subdivide(mesh)));
  const gap=mesh=>model.positions.map((p,i)=>Math.hypot(...p.map((x,k)=>x-mesh.positions[i][k])));
  const mean=v=>v.reduce((s,x)=>s+x,0)/v.length;
  const plain=dense(model), through=dense(interpolating(model));
  // Canonical units are centimetres: plain subdivision draws the nasal tip (vertex 1) in by over a millimetre.
  assert.ok(gap(plain)[1]>.12 && mean(gap(plain))>.08);
  assert.ok(gap(through)[1]<.02 && mean(gap(through))<.02);
  assert.ok(Math.max(...gap(through))<.1);
  // Only positions change: the texture layout and the topology are those of the plain surface.
  assert.deepEqual(through.uvs,plain.uvs);
  assert.deepEqual(through.triangles,plain.triangles);
  // Each further round closes more of what is left, and no round at all is the cage itself.
  assert.ok(mean(gap(dense(interpolating(model,6))))<mean(gap(through)));
  assert.deepEqual(interpolating(model,0).positions,model.positions);
});

test("dense embedded GLB remains an unscaled inferred preview with a separate texture mask",async()=>{
  const dense=subdivide(subdivide(subdivide(model)));
  assert.deepEqual(dense.uvs.slice(0,468),model.uvs);
  const image=readFileSync(new URL("../../plasticraft/api/static/models/twin-demo/textures/observed.jpg",import.meta.url));
  const seen=new Uint8Array(64*64).fill(1,0,64*32);
  const stats={};
  const glb=encodeFace(dense,{size:64,seen,image,textureViews:3},stats);
  assert.equal(glb.type,"model/gltf-binary");
  const mesh=parseTwinGlb(await glb.arrayBuffer());
  assert.equal(mesh.positions.length,28881*3);
  assert.equal(mesh.indices.length,57472*3);
  assert.equal(stats.vertices,28881);
  assert.equal(stats.triangles,57472);
  assert.equal(mesh.extras.metric,false);
  assert.equal(mesh.extras.units,"normalized");
  assert.ok(mesh.positions[3*133]<0 && mesh.positions[3*362]>0);
  assert.ok(mesh.positions[3*10+1]>mesh.positions[3*152+1]);
  assert.ok(mesh.positions.every(x=>Math.abs(x)<=.5));
  for (let i=0;i<mesh.normals.length;i+=3) {
    assert.ok(Math.abs(Math.hypot(...mesh.normals.subarray(i,i+3))-1)<1e-5);
  }
  assert.ok(mesh.provenance.every(x=>x===1));
  assert.ok(mesh.confidence.every(x=>x===0));
  assert.ok(stats.observedFraction>0 && stats.observedFraction<1);
  assert.ok(mesh.observed.every((value,i)=>value===Number(dense.uvs[i][1]<.5)));
  assert.equal(mesh.albedo.type,"image/jpeg");
  assert.deepEqual(Buffer.from(await mesh.albedo.arrayBuffer()),image);
});
