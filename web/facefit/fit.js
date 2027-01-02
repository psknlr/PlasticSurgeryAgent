// Browser-local normalized preview. Only static geometry and shape weights are fetched.
// Landmark tuples, input images and face models never leave this context here.
import {weights,denseSurface,experiment,sampleShape} from "./shape.js?v=real1";
import {encodeTexture} from "./fit_texture.js?v=real1";
import {cutFace,releaseCanvas} from "./crop.js?v=real1";
import {assign,helper} from "./handover.js?v=real1";
import {findHair} from "./hair_mask.js?v=real1";
import {flat,vertexNormals} from "./surface.js?v=real1";
import {buffersOf} from "./compact.js?v=real1";

const STRANDS=20000;                                  // hairs drawn over the shell of the hair
const padded = n=>Math.ceil(n/4)*4;
/** `hair` (hair.js, with its atlas as a JPEG) becomes a second mesh in the same units, so that either can be hidden;
 * `head` (head.js, with its grain as a JPEG) a further one: ears and neck, measured where the views show them, and a generic rest.
 * `relief` (relief.js, as a JPEG) is the skin's normal map. */
export function encodeFace(mesh,texture,stats,hair=null,head=null,relief=null) {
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
    accessors.push({bufferView:put(arr,indices?34963:34962),componentType:indices?5125:arr instanceof Uint16Array?5123:5126,count:arr.length/size,
      type:["","SCALAR","VEC2","VEC3","VEC4"][size],...arr instanceof Uint16Array && {normalized:true}});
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
    more.meshes.push({name:"hair",...(hair.curl>0 || hair.shine>0) && {extras:{curl:+(hair.curl||0).toFixed(3),shine:+(hair.shine||0).toFixed(4)}},primitives:[{attributes:mine,indices:add(hair.triangles,1,true),material:1}]});
    more.materials.push({pbrMetallicRoughness:{baseColorTexture:{index:1},metallicFactor:0,roughnessFactor:.7},doubleSided:true});
    more.textures.push({source:1});more.images.push({mimeType:"image/jpeg",bufferView:put(hair.image)});
  }
  if(head) {
    const k=more.meshes.length+1;
    const {left,right,neck}=head.measured, some=left || right || neck>.2;
    more.nodes.push({mesh:k,name:some ? "Ears and neck / measured where the video shows them, the rest generic" : "Generic head, ears and neck / not measured"});
    // Painted from the views, it has a picture of its own. The corners' tones and the grain stay with it, for a head that is shown without the
    // hair's marks; corners past `corners` are doubles at the picture's seams.
    const {map,corners}=head, tones=map ? Float32Array.from({length:head.positions.length},(_,i)=>head.colors[i]??0) : head.colors;
    more.meshes.push({name:"head",extras:{grain:head.grain.span,measured:{left,right,neck},...map && {corners,tile:k}},primitives:[{attributes:{POSITION:place(head.positions),NORMAL:add(head.normals,3),
      TEXCOORD_0:add(map ? head.places : head.uvs,2),[map ? "_TONE" : "COLOR_0"]:add(tones,3),_OBSERVED:add(head.seen,1),...head.hid && {_HID:add(head.hid,1)}},indices:add(head.triangles,1,true),material:k}]});
    more.materials.push({pbrMetallicRoughness:{baseColorTexture:{index:map ? k+1 : k},metallicFactor:0,roughnessFactor:.8}});
    more.textures.push({source:k,sampler:0});more.images.push({mimeType:"image/jpeg",bufferView:put(head.grain.image)});
    if(map) {more.textures.push({source:k+1});more.images.push({mimeType:"image/jpeg",bufferView:put(map.image)});}
  }
  const {strands}=hair || {}, count=strands ? strands.starts.length-1 : 0;
  if(count) {
    const {points,colors,starts,seen}=strands,lines=new Uint32Array(2*(points.length/3-count)),sure=new Float32Array(points.length/3);
    for(let s=0,o=0;s<count;s++) for(let k=starts[s];k<starts[s+1];k++) {sure[k]=seen[s]>.5 ? 1 : 0;if(k+1<starts[s+1]) {lines[o++]=k;lines[o++]=k+1;}}
    more.nodes.push({mesh:more.meshes.length+1,name:"Hair / single strands along the direction the views show, partly guessed"});
    more.meshes.push({name:"strands",primitives:[{mode:1,attributes:{POSITION:place(points),COLOR_0:add(colors,4),_OBSERVED:add(sure,1)},indices:add(lines,1,true),material:more.materials.length+1}]});
    more.materials.push({pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:.7},alphaMode:"BLEND",extensions:{KHR_materials_unlit:{}}});
  }
  if(relief) {more.textures.push({source:more.images.length+1});more.images.push({mimeType:"image/jpeg",bufferView:put(relief.image)});}
  // With the person's own hair on, its edge and single hairs as filmed on the skin. Other viewers show the clean one.
  const shown=texture.dressed ? more.textures.length+1 : 0;
  if(shown) {more.textures.push({source:more.images.length+1});more.images.push({mimeType:"image/jpeg",bufferView:put(texture.dressed)});}
  const doc={
    asset:{version:"2.0",generator:stats.synthetic?"PlastiCraft synthetic PCA":"PlastiCraft browser multiview fit",
      copyright:"Adapted and subdivided from the MediaPipe canonical face model (Apache-2.0, https://www.apache.org/licenses/LICENSE-2.0)"},
    scene:0,scenes:[{nodes:[0,...more.nodes.map((_,i)=>i+1)]}],nodes:[{mesh:0,name:"Inferred surface / no physical scale"},...more.nodes],
    meshes:[{...shown && {extras:{dressed:shown}},primitives:[{attributes,indices,material:0}]},...more.meshes],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:.8},...relief && {normalTexture:{index:more.textures.length-(shown ? 1 : 0)}}},...more.materials],
    textures:[{source:0},...more.textures],images:[{mimeType:"image/jpeg",bufferView:image},...more.images],
    ...count && {extensionsUsed:["KHR_materials_unlit"]},
    ...head && {samplers:[{wrapS:33648,wrapT:33648,minFilter:9987,magFilter:9729}]},
    buffers:[{byteLength:offset}],bufferViews,accessors,
    extras:{units:"normalized",metric:false,vertices:n,level:3,geometry:stats.synthetic?"Synthetic head generated from PCA modes, no physical scale.":
        stats.refined?"Template surface moved to agree with the photographs' skin detail and profiles"+(stats.learned ? ", and where they show little filled in as faces are" : "")+", no physical scale.":
        stats.single ? "Guessed from one photograph: the likeliest face with these landmarks. Depth is statistical, not measured." :
        "Inferred template fit with no physical scale.",
      synthetic:!!stats.synthetic,shapePrior:stats.synthetic||stats.usedPrior?"plasticraft.synthetic-shape.v1":null,
      simulationIncluded:false,...!stats.synthetic && {learned:!!stats.learned,compiled:!!stats.compiled},
      ...hair && {hair:"Volume inside the hair's outlines, painted from the views. _OBSERVED=0 was seen by no view and is a guess."},
      ...head && {head:"A plain head bent to meet the face, painted with the skin the views show. _OBSERVED says how surely the views placed a corner of the ears or the neck, 0 to 1; 0 is an estimate, as the skull always is. _HID: how much of it the hair covers."},
      ...count && {strands:"Drawn along the directions in which the views show the hair to run, in its colours. No strand is a particular hair."},
      ...relief && {relief:"Skin slopes finer than the mesh, from how the light on each place changed as the head turned. An appearance, not a measured shape."},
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
  const pictures=[...job.frames,...job.beyond||[]].flatMap(f=>[...buffersOf(f.crop),f.head?.picture.data.buffer,f.head?.mask.buffer,...buffersOf(f.head?.fine),...buffersOf(f.close),...buffersOf(f.head?.light)]);
  return assign(helper(),{job},pictures,async()=>{
    const [{reconstruct},{loadKernel},{loadPrior}]=await Promise.all([import("./reconstruct.js?v=real1"),import("./kernel.js?v=real1"),import("./prior.js?v=real1")]);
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

const LARGE=1536;                                      // the face's picture where it was filmed in 4K: an iris is then some fifty of its pixels wide
/** `lean`: one thing after the other, where the device has little memory. */
export async function buildFace(frames,onProgress=()=>{},usePrior=false,{lean=false}={}) {
  onProgress("正在读取各角度的面部细节…");
  const [response,m]=await Promise.all([
    fetch(new URL("./canonical_face.json",import.meta.url),{mode:"same-origin",redirect:"error"}),weights().catch(()=>null)]);
  if (!response.ok) throw Error("无法载入面部拓扑，请检查连接。");
  const model=await response.json();
  // Only what the fit reads crosses to the worker: no file, no thumbnail.
  const all=(await findHair(await withCrops(frames),onProgress)).map(({yaw,pitch,width,height,role,landmarks,crop,close,head,time,sharpness})=>
    ({yaw,pitch,width,height,role,crop,time,sharpness,...close && {close},...head && {head},landmarks:landmarks?.length ? landmarks.map(({x,y})=>({x,y})) : null}));
  // Those without landmarks are of a head turned further than any are found (sweep.js).
  const views=all.filter(v=>v.landmarks), beyond=all.filter(v=>!v.landmarks);
  const {dense,texture,dressed,relief,hair,head,stats}=await compute({model,weights:m,frames:views,beyond,usePrior,lean,size:!lean && views.some(f=>f.close) ? LARGE : 1024,relief:1024,strands:STRANDS},onProgress);
  onProgress("正在导出 GLB…");
  const image=await encodeTexture(texture);
  return {glb:encodeFace(dense,{...texture,image,...dressed && {dressed:await encodeTexture(dressed)}},stats,hair && {...hair,image:await encodeTexture(hair.atlas)},
    head && {...head,grain:{...head.grain,image:await encodeTexture(head.grain)},...head.map && {map:{...head.map,image:await encodeTexture(head.map)}}},relief && {image:await encodeTexture(relief,.95)}),stats};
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
