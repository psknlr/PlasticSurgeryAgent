// Fit the released JS implementation. All evaluation subjects are excluded from training.
// These are synthetic observations of a registered mesh, never calibrated photographs.
import {readFileSync,writeFileSync} from "node:fs";
import {fitWithPrior,fitViews} from "../../web/facefit/fit_geometry.js";
import {validateWeights} from "../../web/facefit/shape.js";
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const model=read(new URL('../../plasticraft/twin/data/canonical_face.json',import.meta.url));
const m=validateWeights(read(new URL('../../web/facefit/shape_prior.json',import.meta.url)));
const tests=read(process.argv[2]||new URL('../../var/face-prior/test.json',import.meta.url));
let seed=44811;
const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)+.5)/4294967296;
const gaussian=()=>Math.sqrt(-2*Math.log(rand()))*Math.cos(2*Math.PI*rand());
function project([x,y,z],yaw) {
  const a=yaw*Math.PI/180, f=2400/(55-Math.sin(a)*x-Math.cos(a)*z);
  return [f*(Math.cos(a)*x-Math.sin(a)*z),-f*y];
}
function take(p,yaw,noise){
  return {role:'capture',yaw,pitch:0,width:1440,height:1920,landmarks:p.map(v=>{
    const [u,w]=project(v,yaw);
    const dev=noise*(rand()<.018?6:1);
    return {x:.5+(u+gaussian()*dev)/1440,y:.5+(w+gaussian()*dev)/1920};
  })};
}
function score(p,truth) {
  const width=Math.hypot(...truth[33].map((v,j)=>v-truth[263][j]));
  const err=p.map((a,i)=>Math.hypot(...a.map((x,k)=>x-truth[i][k]))/width*100);
  const avg=v=>v.reduce((a,b)=>a+b,0)/v.length;
  return [avg(err),avg(err.filter((v,i)=>model.positions[i][2]>5.7&&Math.abs(model.positions[i][1])<2.5))];
}
let report={};
for (const noise of [0,2,5]) {
 const list=[];
 for(const {id,positions,morph} of tests){
  const frames=[-35,0,35].map(yaw=>take(positions,yaw,noise));
  const baseline=fitViews(model,frames);
  const trial=fitWithPrior(model,frames,m);
  list.push({id,morph,used:trial.usedPrior,old:score(baseline.positions,positions),now:score(trial.positions,positions)});
 }
 const avg=(key,i)=>list.reduce((s,r)=>s+r[key][i],0)/list.length;
 const row={n:list.length,accepted:list.filter(r=>r.used).length,referenceNME:avg('old',0),priorNME:avg('now',0),
  referenceNoseNME:avg('old',1),priorNoseNME:avg('now',1)};
 row.improved=list.filter(t=>t.now[0]<t.old[0]-1e-8).length;
 row.worse=list.filter(t=>t.now[0]>t.old[0]+1e-8).length;
 row.referenceP90=list.map(t=>t.old[0]).sort((a,b)=>a-b)[Math.ceil(.9*list.length)-1];
 row.priorP90=list.map(t=>t.now[0]).sort((a,b)=>a-b)[Math.ceil(.9*list.length)-1];
 report[noise]=row;
 console.log(noise,JSON.stringify(row));
}
if(process.argv[3]) writeFileSync(process.argv[3],JSON.stringify(report,null,2)+'\n');
