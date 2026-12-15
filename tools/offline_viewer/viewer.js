"use strict";
(async () => {
  const T=THREE, $=q=>document.querySelector(q);
  const canvas=$("canvas"), source=$("#data"), data=JSON.parse(source.textContent);
  source.remove();
  const bytes=key=>{
    const s=atob(data[key]), out=new Uint8Array(s.length);
    for(let i=0;i<s.length;i++) out[i]=s.charCodeAt(i);
    delete data[key];
    return out;
  };
  const f32=key=>new Float32Array(bytes(key).buffer);
  const p=f32("position"), n=f32("normal"), uv=f32("uv"), seen=f32("observed"), f=new Uint32Array(bytes("indices").buffer);
  if(p.length!==seen.length*3||uv.length!==seen.length*2||n.length!==p.length||!f.length||f.length%3||
      !p.every(Number.isFinite)||!n.every(Number.isFinite)||!uv.every(Number.isFinite)||!seen.every(v=>v===0||v===1)||
      !f.every(v=>v<seen.length)||seen.length<468) throw Error("Invalid face");
  const image=async (key,mime)=>{
    const bmp=await createImageBitmap(new Blob([bytes(key)],{type:mime}),{premultiplyAlpha:"none",colorSpaceConversion:key==="color"?"default":"none"});
    const t=new T.Texture(bmp);
    t.flipY=false; t.anisotropy=8;
    t.colorSpace=key==="color"?T.SRGBColorSpace:T.NoColorSpace;
    t.needsUpdate=true;
    return t;
  };
  const [map,orm]=await Promise.all([image("color","image/jpeg"),image("orm","image/png")]);
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:"high-performance"});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio||1));
  renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.toneMapping=T.AgXToneMapping;
  renderer.toneMappingExposure=1.08;
  const geo=new T.BufferGeometry(), color=new Float32Array(p.length),yes=new T.Color(0x258b84),no=new T.Color(0xe9a15c);
  seen.forEach((v,i)=>(v===1?yes:no).toArray(color,3*i));
  for(const [key,attr,width] of [["position",p,3],["normal",n,3],["uv",uv,2],["color",color,3]]) geo.setAttribute(key,new T.BufferAttribute(attr,width));
  geo.setIndex(new T.BufferAttribute(f,1));
  const materials={
    base:new T.MeshBasicMaterial({map,toneMapped:false}),
    skin:new T.MeshPhysicalMaterial({map,aoMap:orm,roughnessMap:orm,roughness:1,ior:1.4,metalness:0}),
    clay:new T.MeshStandardMaterial({color:0xdbcfc1,metalness:0,roughness:.73}),
    mask:new T.MeshBasicMaterial({vertexColors:true,toneMapped:false})
  };
  const mesh=new T.Mesh(geo,materials.base), scene=new T.Scene(),camera=new T.PerspectiveCamera(21,1,.02,20);
  const ambient=new T.HemisphereLight(0xfffaf3,0xdbe5ef,1.16);
  const keyLight=new T.DirectionalLight(0xfff4e8,2.2),fill=new T.DirectionalLight(0xdbe9ff,.56),edge=new T.DirectionalLight(0xfffaf6,1.35);
  fill.position.set(-.8,.25,.82);edge.position.set(-.6,.8,-1);
  scene.add(ambient,keyLight,fill,edge,mesh);
  const controls=new T.OrbitControls(camera,canvas);
  controls.enablePan=false;
  controls.minAzimuthAngle=-Math.PI/2; controls.maxAzimuthAngle=Math.PI/2;
  controls.minPolarAngle=.43; controls.maxPolarAngle=2.86;
  controls.minDistance=1.03;controls.maxDistance=9;controls.rotateSpeed=.58;controls.zoomSpeed=.78;
  let queued=false,flight=null,currentView="front",dragging=false,resizeFactor=1;
  const radians=T.MathUtils.degToRad;
  const aim=(target,distance,az,el)=>{
    controls.target.copy(target);
    camera.position.setFromSphericalCoords(distance,Math.PI/2-el,az).add(target);
    controls.update();
  };
  const frame=now=>{
    queued=false;
    if(flight){
      const k=Math.max(0,Math.min(1,(now-flight.start)/340)),t=k*k*(3-2*k);
      const {a,b,from,to}=flight;
      const lerp=i=>T.MathUtils.lerp(a[i],b[i],t);
      aim(new T.Vector3().lerpVectors(from,to,t),lerp(0),lerp(1),lerp(2));
      if(k===1)flight=null;else draw();
    }
    renderer.render(scene,camera);
  };
  function draw(){if(!queued){queued=true;requestAnimationFrame(frame)}}
  function light(){
    const a=radians(+$("#lighting input").value);
    keyLight.position.set(Math.sin(a),.45,Math.cos(a));draw();
  }
  $("#lighting input").oninput=light;
  light();
  const poses={
    front:[0,0,1],left45:[45,0,1],right45:[-45,0,1],left:[90,0,1],right:[-90,0,1],
    basal:[0,-56,.74,[1,2,129,358]],eyes:[0,0,.56,[33,263]],nose:[18,-5,.43,[1,2,168]],lips:[0,0,.39,[61,291]]
  };
  const chosen=(sel,attr,id)=>{
    let text="";
    document.querySelectorAll(sel+" button").forEach(button=>{
      const match=button.dataset[attr]===id;
      button.setAttribute("aria-pressed",String(match));
      if(match)text=button.textContent;
    });
    return text;
  };
  function setView(id,instant=false){
    currentView=id;
    $("#angle").textContent=chosen("#views","view",id);
    const [az,el,crop,ids]=poses[id],to=new T.Vector3();
    if(ids){
      for(const i of ids)to.add(new T.Vector3().fromArray(p,3*i));
      to.divideScalar(ids.length);
    }
    const dest=[3.48*resizeFactor*crop,radians(az),radians(el)];
    if(instant||matchMedia("(prefers-reduced-motion: reduce)").matches){
      flight=null;aim(to,...dest);
    } else {
      flight={a:[controls.getDistance(),controls.getAzimuthalAngle(),Math.PI/2-controls.getPolarAngle()],
        b:dest,from:controls.target.clone(),to,start:performance.now()};
    }
    draw();
  }
  function setMode(id){
    $("#name").textContent=chosen("#modes","mode",id);
    mesh.material=materials[id];
    $("#lighting").hidden=id!=="skin"&&id!=="clay";
    const text=$("#material");
    if(id==="mask"){
      text.innerHTML='<span><i class="seen"></i>有采样</span>　<span><i class="fill"></i>缺失或补色</span><br>颜色仅表示纹理来源，不能证明深度准确。';
    } else text.textContent={
      base:"显示照片融合后的纹理，部分区域已补色。",
      skin:"在纹理上模拟柔和光照，可调整主光方向。",
      clay:"移除面部颜色，用光影查看拟合轮廓。"
    }[id];
    draw();
  }
  function freeView(){
    flight=null;
    if(currentView){currentView="";chosen("#views","view","");$("#angle").textContent="自由视角"}
  }
  controls.addEventListener("start",()=>{flight=null;dragging=true});
  controls.addEventListener("end",()=>{dragging=false});
  controls.addEventListener("change",()=>{if(dragging&&!flight)freeView();draw()});
  function zoom(factor){
    flight=null;
    const offset=camera.position.clone().sub(controls.target);
    camera.position.copy(controls.target).addScaledVector(offset,factor);
    controls.update();draw();
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
    const previous=resizeFactor;
    resizeFactor=Math.max(1,1/camera.aspect);
    if(Math.abs(previous-resizeFactor)>.0001)zoom(resizeFactor/previous);
    draw();
  }
  document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>setView(b.dataset.view));
  document.querySelectorAll("[data-mode]").forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
  $("#plus").onclick=()=>zoom(.83);
  $("#minus").onclick=()=>zoom(1.2);
  $("#reset").onclick=()=>setView("front");
  canvas.addEventListener("keydown",e=>{
    if(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key)){
      freeView();
      const da={ArrowLeft:-1,ArrowRight:1}[e.key]||0,de={ArrowUp:1,ArrowDown:-1}[e.key]||0;
      aim(controls.target,controls.getDistance(),controls.getAzimuthalAngle()+da*.12,Math.PI/2-controls.getPolarAngle()+de*.12);
    } else if(e.key==="+"||e.key==="=")zoom(.83);
    else if(e.key==="-")zoom(1.2);
    else if(e.key==="Home")setView("front");
    else return;
    e.preventDefault();
  });
  resize();
  setView("front",true);
  setMode("base");
  renderer.render(scene,camera);
  new ResizeObserver(resize).observe(canvas);
  canvas.addEventListener("webglcontextrestored",draw);
  $("#loading").hidden=true;
})().catch(()=>{
 const msg=document.getElementById("loading");
 msg.textContent="无法显示三维模型。请用支持 WebGL 2 并开启硬件加速的桌面浏览器打开。";
 document.querySelectorAll("button,input").forEach(b=>b.disabled=true);
});
