import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {fitWithPrior,fitViews} from "../../web/facefit/fit_geometry.js";
import {sampleShape,validateWeights,experiment,denseSurface} from "../../web/facefit/shape.js";

const data=readFileSync(new URL("../../plasticraft/twin/data/canonical_face.json",import.meta.url));
const model=JSON.parse(data);
const weights=JSON.parse(readFileSync(new URL("../../web/facefit/shape_prior.json",import.meta.url)));
test("model dimensions, source topology and identity separation",()=>{
  validateWeights(weights);
  assert.equal(weights.templateSHA256,createHash('sha256').update(data).digest('hex'));
  assert.equal(weights.identityCount,16);
  assert.equal(weights.trainingVariants,743);
  assert.throws(()=>validateWeights({...weights,metric:true}));
  assert.throws(()=>validateWeights({...weights,mean:Array(1404).fill(Infinity)}));
  assert.throws(()=>validateWeights({...weights,vertices:467}));
  assert.throws(()=>validateWeights({...weights,controls:[{}]}));
});
test("generation is deterministic and nonconstant, with finite dense preview controls",async()=>{
  const shape=sampleShape(model,weights,108);
  assert.deepEqual(shape,sampleShape(model,weights,108));
  assert.notDeepEqual(shape.positions,sampleShape(model,weights,203).positions);
  assert.ok(shape.positions.flat().every(Number.isFinite));
  assert.throws(()=>sampleShape(model,weights,NaN));
  const dense=denseSurface(shape);
  const fields=await experiment(shape,dense,weights);
  assert.equal(fields.controls.length,6);
  for (const field of fields.controls){
    assert.equal(field.delta.length,28881*3);
    assert.ok(field.delta.every(x=>Number.isFinite(x)&&Math.abs(x)<.08));
    assert.ok(field.delta.some(x=>Math.abs(x)>.001));
  }
});
function frames(points){
  return [-35,0,35].map(yaw=>{
    const a=yaw*Math.PI/180;
    const landmarks=points.map(([x,y,z])=>{
      const f=2400/(55-Math.sin(a)*x-Math.cos(a)*z);
      return {x:.5+(Math.cos(a)*x-Math.sin(a)*z)*f/1440,y:.5-y*f/1920};
    });
    return {width:1440,height:1920,role:'capture',yaw,pitch:0,landmarks};
  });
}
test("experimental fit keeps independent frames private, retains reference coverage and input safeguards",()=>{
  const inputs=frames(sampleShape(model,weights,777).positions);
  inputs.push({role:"holdout",get landmarks(){throw Error("accessed holdout");}});
  const old=fitViews(model,inputs);
  const fit=fitWithPrior(model,inputs,weights);
  assert.ok(fit.medianReprojectionPx<=old.medianReprojectionPx+1.e-7);
  assert.equal(fit.cams.length,old.cams.length);
  assert.ok(fit.usedPrior);
  assert.deepEqual(fitWithPrior(model,inputs,null).positions,old.positions);
  assert.deepEqual(fitWithPrior(model,inputs,{}).positions,old.positions);
  assert.throws(()=>fitWithPrior(model,inputs.slice(1),weights),/至少/);
});
