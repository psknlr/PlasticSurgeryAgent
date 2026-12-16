// Browser-local normalized preview. Only the static topology is requested.
// Landmark tuples, input images and face models never leave this context here.
import {fitViews,interpolating,subdivide,normals} from "./fit_geometry.js";
import {bake} from "./fit_texture.js";

const padded = n=>Math.ceil(n/4)*4;
export function encodeFace(mesh,texture,stats) {
  const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
  for (const p of mesh.positions) for (let j=0;j<3;j++) {
    min[j]=Math.min(min[j],p[j]); max[j]=Math.max(max[j],p[j]);
  }
  const extent=Math.max(...max.map((x,k)=>x-min[k]));
  if (!(extent>0 && Number.isFinite(extent))) throw Error("面部几何无效，请检查拍摄内容。");
  const positions=mesh.positions.map(p=>p.map((x,k)=>(x-(min[k]+max[k])*.5)/extent));
  const normal=normals(positions,mesh.triangles);
  const obs=Float32Array.from(mesh.uvs,([u,v])=>texture.seen[Math.floor(v*texture.size)*texture.size+Math.floor(u*texture.size)]);
  const n=positions.length;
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
    POSITION:add(new Float32Array(positions.flat()),3),
    NORMAL:add(new Float32Array(normal.flat()),3),
    TEXCOORD_0:add(new Float32Array(mesh.uvs.flat()),2),
    _OBSERVED:add(obs,1),_CONFIDENCE:add(new Float32Array(n),1),_PROVENANCE:add(new Float32Array(n).fill(1),1),
  };
  accessors[0].min=min.map((x,k)=>Math.fround((x-max[k])*.5/extent));
  accessors[0].max=max.map((x,k)=>Math.fround((x-min[k])*.5/extent));
  const indices=add(new Uint32Array(mesh.triangles.flat()),1,true);
  const image=put(texture.image);
  const doc={
    asset:{version:"2.0",generator:"PlastiCraft browser multiview fit",
      copyright:"Adapted and subdivided from the MediaPipe canonical face model (Apache-2.0, https://www.apache.org/licenses/LICENSE-2.0)"},
    scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0,name:"Inferred surface / no physical scale"}],
    meshes:[{primitives:[{attributes,indices,material:0}]}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:.8}}],
    textures:[{source:0}],images:[{mimeType:"image/jpeg",bufferView:image}],
    buffers:[{byteLength:offset}],bufferViews,accessors,
    extras:{units:"normalized",metric:false,vertices:n,level:3,geometry:"Inferred template fit with no physical scale.",
      appearance:"_OBSERVED=1 means sampled colour, never measured shape.",purpose:"Visual preview only. Not for clinical measurements."},
  };
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const length=padded(json.byteLength);
  const header=new Uint32Array([0x46546c67,2,28+length+offset,length,0x4e4f534a]);
  const binary=new Uint32Array([offset,0x004e4942]);
  return new Blob([header,json,new Uint8Array(length-json.byteLength).fill(32),binary,...parts],{type:"model/gltf-binary"});
}

export async function buildFace(frames,onProgress=()=>{}) {
  onProgress("正在拟合多视角人脸特征…");
  const response=await fetch(new URL("./canonical_face.json",import.meta.url),{mode:"same-origin",redirect:"error"});
  if (!response.ok) throw Error("无法载入面部拓扑，请检查连接。");
  const cage=fitViews(await response.json(),frames);
  const stats={views:cage.cams.length,medianReprojectionPx:cage.medianReprojectionPx};
  const texture=await bake(cage,1024,onProgress);
  onProgress("正在细分表面并导出 GLB…");
  await new Promise(resolve=>setTimeout(resolve,0));
  // The texture was sampled on the fitted cage; the dense surface is drawn through the same points.
  const dense=subdivide(subdivide(subdivide(interpolating(cage))));
  return {glb:encodeFace(dense,texture,stats),stats};
}
