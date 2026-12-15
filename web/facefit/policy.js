// Camera angles relative to the subject. Intended slots are never metric calibration.
export function targets(mode) {
  const out=[];
  const add=(id,ring,yaw,pitch,ty,tp,view=null)=>out.push(Object.freeze({id,ring,yaw,pitch,
    role:view?"holdout":"capture",view,tol_yaw:ty,tol_pitch:tp}));
  if(mode==="quick"){
    add("quick-front","quick",0,0,15,17);
    for(const a of [30,55,75]) for(const sign of [-1,1])
      add("quick-"+(sign<0?"right":"left")+(a===30?"":a),"quick",sign*a,0,a===75?18:15,28);
    add("quick-low","quick",0,-20,16,13); add("quick-high","quick",0,23,16,13);
  } else if(mode==="full"){
    for(const [ring,p] of [["low",-16],["level",4],["high",24]]) for(let i=0;i<12;i++){
      const y=+(156*i/11-78).toFixed(1);
      add(ring+"-"+String(i+1).padStart(2,"0"),ring,y,p,Math.abs(y)>70?19:Math.abs(y)>48?15:9,Math.abs(y)>48?16:11);
    }
    add("check-front","holdout",0,10,12,14,"front");
    add("check-oblique","holdout",41,-7,13,14,"oblique");
    add("check-side","holdout",-74,12,17,18,"side");
  } else throw Error("请选择采集模式");
  return Object.freeze(out);
}
export function separation(a,b) {
  const r=Math.PI/180, x=a.pitch*r,y=b.pitch*r;
  const dot=Math.sin(x)*Math.sin(y)+Math.cos(x)*Math.cos(y)*Math.cos((a.yaw-b.yaw)*r);
  return Math.acos(Math.max(-1,Math.min(1,dot)))/r;
}
export function nearest(plan,rows,p) {
  return plan.filter(t=>t.role==="capture" && !rows.has(t.id) &&
    Math.abs(t.yaw-p.yaw)<=t.tol_yaw && Math.abs(t.pitch-p.pitch)<=t.tol_pitch)
    .sort((a,b)=>separation(a,p)-separation(b,p))[0];
}

// Acquisition hint only. The workstation independently determines low-ring
// membership from solved cameras, then tests direct support near the apex.
export function profileHints(mode,rows) {
  if(mode!=="full") return [];
  const low=rows.filter(f=>f.role==="capture" && f.ring==="low");
  return [-1,1].filter(sign=>!low.some(f=>sign*f.yaw>=70 && f.pitch < -6))
    .map(sign=>sign<0 ? {id:"low-01",label:"右侧 1 号位"} : {id:"low-12",label:"左侧 12 号位"});
}

export function evaluate(mode,rows) {
  const fitting=rows.filter(s=>s.role==="capture");
  const reasons=[],exportReasons=[];
  if(!fitting.some(f=>Math.abs(f.yaw)<=15 && Math.abs(f.pitch)<=17)) reasons.push("请补充平视正面照");
  for(const [sign,side] of [[-1,"右"],[1,"左"]])
    if(!fitting.some(f=>sign*f.yaw>=15 && sign*f.yaw<=65 && Math.abs(f.pitch)<=28))
      reasons.push(mode==="quick" ? "请向"+(sign<0?"左":"右")+"转脸约 30° 补拍" : "请补充受拍者"+side+"侧约 30° 的斜面照");
  if(fitting.length<3 && !reasons.length) reasons.push("至少需要三个不同角度");
  if(mode==="full") {
    if(fitting.length<30) exportReasons.push("拟合照至少还需 "+(30-fitting.length)+" 张");
    for(const [ring,label] of [["low","低位"],["level","平视"],["high","高位"]]){
      const yaw=fitting.filter(r=>r.ring===ring).map(r=>r.yaw).sort((a,b)=>a-b);
      if(yaw.length<9) exportReasons.push(label+"至少 9 张");
      else if(yaw[0]>-48 || yaw.at(-1)<48 || yaw.some((v,i)=> i && v-yaw[i-1]>36))
        exportReasons.push("请补齐"+label+"两侧和相邻机位");
    }
    if(![-1,1].every(sign=>fitting.some(t=>t.ring==="low" && t.pitch < -6 && sign*t.yaw>=2 && sign*t.yaw<38)))
      exportReasons.push("低位左右近鼻底各需一张");
    if(rows.filter(s=>s.role==="holdout").length!==3) exportReasons.push("请单独拍摄或导入三张核验照");
    if(fitting.length>=9 && fitting.every(s=>Number.isFinite(s.focus))){
      const sorted=fitting.map(s=>s.focus).sort((a,b)=>a-b);
      const ref=(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
      const soft=rows.filter(s=>s.focus<0.6*ref);
      if(soft.length)exportReasons.push("请重新对焦拍摄 "+soft.map(s=>s.id).join("、"));
    }
  }
  return {profiles:profileHints(mode,rows),ready:!reasons.length,reasons,exportReady:mode==="full"&&!exportReasons.length,exportReasons};
}
