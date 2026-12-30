// Browser-local normalized preview. Only static geometry and shape weights are fetched.
// Landmark tuples, input images and face models never leave this context here.
import {weights,denseSurface,experiment,sampleShape} from "./shape.js?v=learn1";
import {encodeTexture} from "./fit_texture.js?v=learn1";
import {cutFace,releaseCanvas} from "./crop.js?v=learn1";
import {assign,helper} from "./handover.js?v=learn1";
import {findHair} from "./hair_mask.js?v=learn1";
import {flat,vertexNormals} from "./surface.js?v=learn1";

const padded = n=>Math.ceil(n/4)*4;
/** `hair` (hair.js, with its atlas as a JPEG) becomes a second mesh in the same units, so that either can be hidden;
 * `head` (head.js, with its grain as a JPEG) a further one: ears and neck, measured where the views show them, and a generic rest. */
export function encodeFace(mesh,texture,stats,hair=null,head=null) {
  const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
  for (const p of mesh.positions) for (let j=0;j<3;j++) {
    min[j]=Math.min(min[j],p[j]); max[j]=Math.max(max[j],p[j]);
  }
  const extent=Math.max(...max.map((x,k)=>x-min[k]));
  if (!(extent>0 && Number.isFinite(extent))) throw Error("面部几何无效，请检查拍摄内容。");
  const positions=flat(mesh.positions).map((x,i)=>(x-(min[i%3]+max[i%3])*.5)/extent);
  const triangles=Uint32Array.from(mesh.triangles.flat());
  const obs=Float32Array.from(mesh.uvs,([u,v])=>texture.seen[Math.floor(v*texture.size)*texture.size+Math.floor(u*texture.size)]);
  const n=mesh.positions.length;
  Object.assign(stats,{vertices:n,triangles:mesh.triangles.length,observedFraction:obs.reduce((s,x)=>s+x,0)/n,
    textureSize:texture.size,textureViews:texture.textureViews,metric:false});
  const bufferViews=[],accessors=[],parts=[];
  let offset=0;
  function put(arr,target) {
    const bufferView=bufferViews.length;
    bufferViews.push({buffer:0,byteOffset:offset,byteLength:arr.byteLength,target});
    parts.push(arr,new Uint8Array(padded(arr.byteLength)-arr.byteLength));
    offset+=padded(arr.byteLength);
    return bufferView;
  }
  function add(arr,size,indices=false) {
    const id=accessors.length;
    accessors.push({bufferView:put(arr,indices?34963:34962),componentType:indices?5125:5126,count:arr.length/size,
      type:["","SCALAR","VEC2","VEC3"][size]});
    return id;
  }
  const attributes={
    POSITION:add(new Float32Array(positions),3),
    NORMAL:add(new Float32Array(vertexNormals(positions,triangles)),3),
    TEXCOORD_0:add(new Float32Array(mesh.uvs.flat()),2),
    _OBSERVED:add(obs,1),_CONFIDENCE:add(new Float32Array(n),1),_PROVENANCE:add(new Float32Array(n).fill(1),1),
  };
  accessors[0].min=min.map((x,k)=>Math.fround((x-max[k])*.5/extent));
  accessors[0].max=max.map((x,k)=>Math.fround((x-min[k])*.5/extent));
  const indices=add(triangles,1,true);
  const image=put(texture.image);
  const more={nodes:[],meshes:[],materials:[],textures:[],images:[]};
  const place=points=>{
    const at=points.map((x,i)=>(x-(min[i%3]+max[i%3])*.5)/extent), box=[[],[]];
    const corner=k=>at.filter((_,i)=>i%3===k).reduce(([a,b],x)=>[Math.min(a,x),Math.max(b,x)],[Infinity,-Infinity]);
    for(let k=0;k<3;k++) {const [a,b]=corner(k);box[0].push(a);box[1].push(b);}
    const id=add(at,3);
    Object.assign(accessors[id],{min:box[0],max:box[1]});
    return id;
  };
  if(hair) {
    const mine={POSITION:place(hair.positions),NORMAL:add(hair.normals,3),TEXCOORD_0:add(hair.uvs,2),_OBSERVED:add(Float32Array.from(hair.seen),1)};
    more.nodes.push({mesh:1,name:"Hair / outline of the hair, partly guessed"});
    more.meshes.push({name:"hair",primitives:[{attributes:mine,indices:add(hair.triangles,1,true),material:1}]});
    more.materials.push({pbrMetallicRoughness:{baseColorTexture:{index:1},metallicFactor:0,roughnessFactor:.7},doubleSided:true});
    more.textures.push({source:1});more.images.push({mimeType:"image/jpeg",bufferView:put(hair.image)});
  }
  if(head) {
    const k=more.meshes.length+1;
    const {left,right,neck}=head.measured, some=left || right || neck>.2;
    more.nodes.push({mesh:k,name:some ? "Ears and neck / measured where the video shows them, the rest generic" : "Generic head, ears and neck / not measured"});
    more.meshes.push({name:"head",extras:{grain:head.grain.span,measured:{left,right,neck}},primitives:[{attributes:{POSITION:place(head.positions),NORMAL:add(head.normals,3),
      TEXCOORD_0:add(head.uvs,2),COLOR_0:add(head.colors,3),_OBSERVED:add(head.seen,1)},indices:add(head.triangles,1,true),material:k}]});
    more.materials.push({pbrMetallicRoughness:{baseColorTexture:{index:k},metallicFactor:0,roughnessFactor:.8}});
    more.textures.push({source:k,sampler:0});more.images.push({mimeType:"image/jpeg",bufferView:put(head.grain.image)});
  }
  const doc={
    asset:{version:"2.0",generator:stats.synthetic?"PlastiCraft synthetic PCA":"PlastiCraft browser multiview fit",
      copyright:"Adapted and subdivided from the MediaPipe canonical face model (Apache-2.0, https://www.apache.org/licenses/LICENSE-2.0)"},
    scene:0,scenes:[{nodes:[0,...more.nodes.map((_,i)=>i+1)]}],nodes:[{mesh:0,name:"Inferred surface / no physical scale"},...more.nodes],
    meshes:[{primitives:[{attributes,indices,material:0}]},...more.meshes],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:.8}},...more.materials],
    textures:[{source:0},...more.textures],images:[{mimeType:"image/jpeg",bufferView:image},...more.images],
    ...head && {samplers:[{wrapS:33648,wrapT:33648,minFilter:9987,magFilter:9729}]},
    buffers:[{byteLength:offset}],bufferViews,accessors,
    extras:{units:"normalized",metric:false,vertices:n,level:3,geometry:stats.synthetic?"Synthetic head generated from PCA modes, no physical scale.":
        stats.refined?"Template surface moved to agree with the photographs' skin detail and profiles"+(stats.learned ? ", and where they show little filled in as faces are" : "")+", no physical scale.":
        stats.single ? "Guessed from one photograph: the likeliest face with these landmarks. Depth is statistical, not measured." :
        "Inferred template fit with no physical scale.",
      synthetic:!!stats.synthetic,shapePrior:stats.synthetic||stats.usedPrior?"plasticraft.synthetic-shape.v1":null,
      simulationIncluded:false,...!stats.synthetic && {learned:!!stats.learned,compiled:!!stats.compiled},
      ...hair && {hair:"Volume inside the hair's outlines, painted from the views. _OBSERVED=0 was seen by no view and is a guess."},
      ...head && {head:"A plain head bent to meet the face and coloured from its skin. _OBSERVED says how surely the views placed a corner of the ears or the neck, 0 to 1; 0 is an estimate, as the skull always is."},
      appearance:"_OBSERVED=1 means sampled colour, never measured shape.",purpose:"Visual preview only. Not for clinical measurements."},
  };
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const length=padded(json.byteLength);
  const header=new Uint32Array([0x46546c67,2,28+length+offset,length,0x4e4f534a]);
  const binary=new Uint32Array([offset,0x004e4942]);
  return new Blob([header,json,new Uint8Array(length-json.byteLength).fill(32),binary,...parts],{type:"model/gltf-binary"});
}

// Reconstruction in a worker keeps the page responsive. A browser without module workers does it here.
async function compute(job,onProgress) {
  const pictures=job.frames.flatMap(f=>[f.crop?.data.buffer,f.head?.picture.data.buffer,f.head?.mask.buffer,f.head?.fine?.data.buffer]);
  return assign(helper(),{job},pictures,async()=>{
    const [{reconstruct},{loadKernel},{loadPrior}]=await Promise.all([import("./reconstruct.js?v=learn1"),import("./kernel.js?v=learn1"),import("./prior.js?v=learn1")]);
    const [kernel,prior]=await Promise.all([loadKernel(),loadPrior()]);
    return reconstruct({...job,kernel,prior},onProgress);
  },onProgress);
}

async function withCrops(frames) {
  const out=[];
  try {
    for(const f of frames) {
      if(f.crop) {out.push(f);continue;}
      const image=await createImageBitmap(f.blob);                  // one decoded photograph at a time bounds memory
      try {
        if(image.width!==f.width || image.height!==f.height) throw Error("照片与取景信息不一致，请重新拍摄。");
        out.push({...f,crop:cutFace(image,f.landmarks,f.width,f.height)});
      } finally {image.close();}
    }
  } finally {releaseCanvas();}
  return out;
}

export async function buildFace(frames,onProgress=()=>{},usePrior=false) {
  onProgress("正在读取各角度的面部细节…");
  const [response,m]=await Promise.all([
    fetch(new URL("./canonical_face.json",import.meta.url),{mode:"same-origin",redirect:"error"}),weights().catch(()=>null)]);
  if (!response.ok) throw Error("无法载入面部拓扑，请检查连接。");
  const model=await response.json();
  // Only what the fit reads crosses to the worker: no file, no thumbnail.
  const views=(await findHair(await withCrops(frames),onProgress)).map(({yaw,pitch,width,height,role,landmarks,crop,head})=>
    ({yaw,pitch,width,height,role,crop,...head && {head},landmarks:landmarks.map(({x,y})=>({x,y}))}));
  const {dense,texture,hair,head,stats}=await compute({model,weights:m,frames:views,usePrior},onProgress);
  onProgress("正在导出 GLB…");
  const image=await encodeTexture(texture);
  return {glb:encodeFace(dense,{...texture,image},stats,hair && {...hair,image:await encodeTexture(hair.atlas)},
    head && {...head,grain:{...head.grain,image:await encodeTexture(head.grain)}}),stats};
}

// Standalone, photo-free generation. The plain material is synthetic;
// mark every texture vertex as unobserved in the exported GLB.
export async function generateFace(seed) {
  const [m,r]=await Promise.all([weights(),fetch(new URL("./canonical_face.json",import.meta.url),
    {mode:"same-origin",redirect:"error",credentials:"omit"})]);
  if(!r.ok) throw Error("无法读取标准拓扑。");
  const cage=sampleShape(await r.json(),m,seed);
  const mesh=denseSurface(cage);
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=16;
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#d8d3c7";
  ctx.fillRect(0,0,16,16);
  const jpg=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.93));
  if(!jpg) throw Error("浏览器不支持 JPEG。");
  const stats={views:0,synthetic:true,experiment:await experiment(cage,mesh,m)};
  const texture={image:new Uint8Array(await jpg.arrayBuffer()),size:16,seen:new Uint8Array(256),textureViews:0};
  return {glb:encodeFace(mesh,texture,stats),stats};
}
