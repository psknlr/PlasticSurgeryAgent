import {generateFace} from "./fit.js?v=shape1";
import {showModel} from "./viewer.js?v=shape1";

const get=id=>document.getElementById(id);
let dispose,link;
function reset() {
  dispose?.();dispose=null;
  if(link) URL.revokeObjectURL(link);
  link=null;
  get("download").removeAttribute("href");get("download").hidden=true;
}
async function run(){
  const seed=get("seed").valueAsNumber;
  if(!Number.isInteger(seed)||seed<0||seed>999999){
    get("status").textContent="请输入 0 至 999999 之间的整数。";return;
  }
  reset();
  const controls=["seed","generate","random"].map(get);
  controls.forEach(c=>c.disabled=true);
  get("status").textContent="正在本机生成表面…";
  try{
    const {glb,stats}=await generateFace(seed);
    link=URL.createObjectURL(glb);
    Object.assign(get("download"),{href:link,download:"PlastiCraft_Synthetic_"+seed+".glb",hidden:false});
    dispose=await showModel(get("surface"),glb,stats);
    get("status").textContent="";
  }catch{
    get("status").textContent=link?"WebGL 预览暂不可用，仍可下载模型。":"生成失败，请确认本机服务及模型文件完整。";
  }finally{controls.forEach(c=>c.disabled=false);}
}
get("generate").onclick=run;
get("random").onclick=()=>{get("seed").value=crypto.getRandomValues(new Uint32Array(1))[0]%1000000;run();};
get("seed").onchange=()=>{reset();get("status").textContent="点击生成以应用新种子。";};
window.addEventListener("pagehide",reset);
window.addEventListener("pageshow",e=>{if(e.persisted)run();});
run();
