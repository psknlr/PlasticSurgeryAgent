// Conditional statistical shape model. Only cohorts of synthetic heads enter training.
import {subdivide,interpolating,regularise} from "./fit_geometry.js?v=shape1";

const count=468, schema="plasticraft.synthetic-shape.v1";
const vector=v=>Array.isArray(v)&&v.length===count*3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<20);
const points=flat=>Array.from({length:count},(_,i)=>flat.slice(i*3,3*i+3));

export function validateWeights(m) {
  if(m?.schema!==schema || m.metric!==false || m.vertices!==count || !vector(m.mean) ||
    !Array.isArray(m.basis) || m.basis.length!==10 || !m.basis.every(vector) ||
    !m.directions || Object.keys(m.directions).length!==13 || !Object.values(m.directions).every(vector) ||
    !Array.isArray(m.controls) || m.controls.length!==6 ||
    !m.controls.every(c=>c && typeof c.label==="string" && Object.hasOwn(m.directions,c.id) &&
      Number.isFinite(c.gain) && c.gain>0 && c.gain<=1)) throw Error("实验模型不匹配。");
  return m;
}

let loading;
export function weights() {
  if(!loading) loading=fetch(new URL("./shape_prior.json",import.meta.url), {
    mode:"same-origin",redirect:"error",credentials:"omit"
  }).then(async r=>{
    if(!r.ok) throw Error("无法加载合成形态模型。");
    return validateWeights(await r.json());
  }).catch(err=>{loading=undefined;throw err;});
  return loading;
}

// Sample a new normalized mesh without acquiring or conditioning on a photograph.
export function sampleShape(canonical, m, seed=1) {
  validateWeights(m);
  if(!Number.isSafeInteger(seed)) throw Error("无效种子。");
  let s=seed>>>0;
  const u=()=>((s=(Math.imul(s,1664525)+1013904223)>>>0)+.5)/4294967296;
  const xyz=m.mean.slice();
  for (const mode of m.basis) {
    const z=Math.max(-1.65,Math.min(1.65,Math.sqrt(-2*Math.log(u()))*Math.cos(2*Math.PI*u())));
    for(let k=0;k<xyz.length;k++) xyz[k]+=mode[k]*z;
  }
  const delta=points(xyz).map((p,i)=>p.map((x,k)=>x-canonical.positions[i][k]));
  return {...canonical,positions:regularise(canonical.positions,canonical.triangles,delta)};
}

export const denseSurface=cage=>subdivide(subdivide(subdivide(interpolating(cage))));

// Interpolating subdivision is linear. Reuse its action on the six displacement
// fields, with one shared cache, so sliders never recompute the dense hierarchy.
let memo;
export async function experiment(cage, dense, m) {
  if(!memo || memo.model!==m) {
    const fields=[];
    for(const c of m.controls) {
      await new Promise(resolve=>setTimeout(resolve,0));
      const delta=denseSurface({...cage,positions:points(m.directions[c.id])}).positions;
      fields.push(Float32Array.from(delta.flat(),x=>x*c.gain));
    }
    memo={model:m,fields};
  }
  let extent=0;
  for(let k=0;k<3;k++){
    let lo=Infinity,hi=-Infinity;
    for(const p of dense.positions){lo=Math.min(lo,p[k]);hi=Math.max(hi,p[k]);}
    extent=Math.max(extent,hi-lo);
  }
  if(!(extent>0 && Number.isFinite(extent))) throw Error("表面范围异常。");
  return {name:"统计形变 · 16 个合成底模 · 仅供几何研究",controls:
    m.controls.map((c,i)=>({id:c.id,label:c.label,delta:memo.fields[i].map(x=>x/extent)}))};
}
