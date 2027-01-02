// The published page in a real Chrome, from a video to a downloaded model: once by importing the file, once by
// "filming" it through a pretend camera. Checks what Node cannot: decoding, the detector's WebAssembly, the worker
// under the page's own content policy, and the preview.
//   node tools/face_video/browser_check.mjs --site DIST --dir DIR [--chrome google-chrome] [--limit 90] [--ways file,live,fast,finest,fullest,filmed,photo | --ways guide [--phone]] [--hair] [--old]
// filmed is live with 326 photographs; --phone is a phone's screen and its touch. DIR holds render.py's video.mp4. Writes DIR/browser_file.json and browser_live.json (meshes for score.py),
// screenshots, and prints times; with --hair the video has some and the model must too, --sides
// asks for both ears and the neck measured, --shows that the single hairs and a relief on the skin reach the screen, and --styles tries every hairstyle on and pictures it. Needs Chrome and ffmpeg, no npm package.
import {createServer} from "node:http";
import {spawn,execFileSync} from "node:child_process";
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {extname,join,normalize,resolve} from "node:path";
import {parseArgs} from "node:util";
import {parseTwinGlb} from "../../plasticraft/api/static/js/twin_evidence.js";

const {values:o}=parseArgs({options:{site:{type:"string"},dir:{type:"string"},chrome:{type:"string",default:"google-chrome"},
  limit:{type:"string",default:"90"},hair:{type:"boolean",default:false},styles:{type:"boolean",default:false},
  sides:{type:"boolean",default:false},ways:{type:"string",default:"file,live,fast,finest,photo"},old:{type:"boolean",default:false},phone:{type:"boolean",default:false},print:{type:"boolean",default:false},shows:{type:"boolean",default:false}}});
const site=resolve(o.site), dir=resolve(o.dir), work=mkdtempSync(join(tmpdir(),"facefit-")), limit=1000*Number(o.limit);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const TYPES={".html":"text/html; charset=utf-8",".js":"text/javascript",".mjs":"text/javascript",".css":"text/css",
  ".json":"application/json",".wasm":"application/wasm"};
const outside=[];
const server=createServer((req,res)=>{
  const path=normalize(decodeURIComponent(new URL(req.url,"http://x").pathname)), file=join(site,path.endsWith("/")?path+"index.html":path);
  if(!file.startsWith(site) || !existsSync(file)) {res.writeHead(404).end();return;}
  if(req.method!=="GET") outside.push(req.method+" "+path);
  res.writeHead(200,{"content-type":TYPES[extname(file)]||"application/octet-stream"});res.end(readFileSync(file));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const home=`http://127.0.0.1:${server.address().port}/`;
// The pretend camera is a computer's: a landscape picture with the head and shoulders in the middle.
execFileSync("ffmpeg",["-y","-loglevel","error","-i",join(dir,"video.mp4"),"-vf","crop=1080:1240,scale=-2:1080,pad=1920:1080:-1:-1:gray","-c:v","mjpeg","-q:v","3","-an",join(work,"camera.mjpeg")]);
const chrome=spawn(o.chrome,["--headless=new","--no-sandbox","--no-first-run","--disable-gpu-sandbox","--enable-unsafe-swiftshader",
  "--window-size=1200,1000","--remote-debugging-port=0",`--user-data-dir=${join(work,"profile")}`,"--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",`--use-file-for-fake-video-capture=${join(work,"camera.mjpeg")}`,"about:blank"],{stdio:"ignore"});
// (guide) Someone who sits too far off, then beside the middle, then well, turns away too fast and in the end as they should.
if(o.ways==="guide") {
  const put=(t,filter,more)=>`[0:v]trim=${t},setpts=${more}*(PTS-STARTPTS),${o.phone ? "" : "crop=900:1010,"}${filter},fps=30,setsar=1`;
  const [small,beside,well]=o.phone ? ["scale=-2:1100,pad=1080:1920:-1:-1:gray","crop=840:1920:240:0,pad=1080:1920:0:0:gray","null"] :
    ["scale=-2:560,pad=1920:1080:-1:-1:gray","scale=-2:1080,pad=1920:1080:60:-1:gray","scale=-2:1080,pad=1920:1080:-1:-1:gray"];
  const turned=.2*Number(execFileSync("ffprobe",["-v","error","-show_entries","format=duration","-of","csv=p=0",join(dir,"video.mp4")]));
  execFileSync("ffmpeg",["-y","-loglevel","error","-i",join(dir,"video.mp4"),"-filter_complex",
    put("0:0.4",small,"7")+"[a];"+put("0:0.4",beside,"6")+"[b];"+
    put("0:0.4",well,"5")+"[c];"+put(`0.4:${turned.toFixed(2)}`,well,".35")+"[d];"+put("0:99",well,"1.7")+"[e];[d]split=3[d][f][g];[f]reverse[f];[a][b][c][d][f][g][e]concat=n=7:v=1[v]",
    "-map","[v]","-r","30","-c:v","mjpeg","-q:v","5",join(work,"camera.mjpeg")]);
}
// One frame from the middle of the front view, for the page's guess from a single photograph.
execFileSync("ffmpeg",["-y","-loglevel","error","-i",join(dir,"video.mp4"),"-frames:v","1","-q:v","2",join(work,"photo.jpg")]);
// The memory the page's own process and its workers hold: they share one process. `own` leaves out what it only maps, as the browser's program.
const profile=join(work,"profile");
const held=()=>{
  let all=0,own=0;
  for(const p of readdirSync("/proc")) if(/^\d+$/.test(p)) try {
    const line=readFileSync(`/proc/${p}/cmdline`,"utf8");
    if(!line.includes("--type=renderer") || !line.includes(profile)) continue;
    const status=readFileSync(`/proc/${p}/status`,"utf8"), of=key=>Number(new RegExp(key+":\\s+(\\d+)").exec(status)?.[1]||0)/1024;
    if(of("VmRSS")>all) {all=of("VmRSS");own=of("RssAnon");}
  } catch { /* gone meanwhile */ }
  return [Math.round(all),Math.round(own)];
};
let failed=0;
try {
  const portFile=join(work,"profile/DevToolsActivePort");
  for(let i=0;i<150 && !existsSync(portFile);i++) await sleep(200);
  await sleep(300);
  const port=readFileSync(portFile,"utf8").split("\n")[0];
  const target=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==="page");
  const socket=new WebSocket(target.webSocketDebuggerUrl), waiting=new Map(), complaints=[];
  await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j;});
  let id=0;
  socket.onmessage=({data})=>{
    const m=JSON.parse(data);
    if(m.id) {const {yes,no}=waiting.get(m.id);waiting.delete(m.id);m.error?no(Error(m.error.message)):yes(m.result);}
    if(m.method==="Runtime.exceptionThrown") complaints.push("exception: "+(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text));
    if(m.method==="Runtime.consoleAPICalled" && m.params.type==="error") complaints.push("console: "+m.params.args.map(a=>a.value ?? a.description).join(" ").slice(0,400));   // a shader that does not compile
    if(m.method==="Log.entryAdded" && m.params.entry.level==="error") complaints.push(m.params.entry.text+" "+(m.params.entry.url||""));
    if(m.method==="Network.requestWillBeSent") {const u=m.params.request.url;if(!/^(blob:|data:)/.test(u) && !u.startsWith(home)) outside.push(u);}
  };
  const send=(method,params={})=>new Promise((yes,no)=>{waiting.set(++id,{yes,no});socket.send(JSON.stringify({id,method,params}));});
  const ask=async expression=>{
    const r=await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true,userGesture:true});
    if(r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  const until=async(expression,what,ms=limit)=>{
    for(const end=Date.now()+ms;Date.now()<end;await sleep(100)) {const v=await ask(expression);if(v) return v;}
    throw Error("timed out: "+what);
  };
  const shot=async name=>{
    writeFileSync(join(dir,name),Buffer.from((await send("Page.captureScreenshot",{format:"png"})).data,"base64"));
    if(o.print) console.log("SHOT",name,(await send("Page.captureScreenshot",{format:"jpeg",quality:45})).data);
  };
  // Every hairstyle on this face: the time each takes, one of them on a slowed processor, and pictures from three sides.
  // The whole head from three sides, with and without its hair, as it is and as plain clay.
  const headShots=async way=>{
    const press=q=>ask(`document.getElementById("model").shadowRoot.querySelector('${q}').click()`);
    for(const [name,hair,mode] of [["own","own","color"],["clay","own","clay"],["bare","none","color"],["bareclay","none","clay"],["face","face","color"],["evidence","none","coverage"]]) {
      if(hair==="own" && !o.hair) continue;
      await press(`[data-hair="${hair}"]`);await press(`[data-mode="${mode}"]`);await sleep(900);
      for(const side of ["front","left45","left",...name==="own" ? ["back","eyes"] : []]) {await press(`[data-view="${side}"]`);await sleep(350);await shot(`head_${way}_${name}_${side}.png`);}
    }
    await press('[data-hair="own"],[data-hair="none"]');await press('[data-mode="color"]');await press('[data-view="front"]');
  };
  // Whether the hairs and the skin's relief reach the screen: the model once more without them, and how much of the picture changes.
  // render.py's heads have no fine skin detail, so their own relief is close to flat: ripples are drawn in its place.
  const without=(bytes,what)=>{
    const long=bytes.readUInt32LE(12),doc=JSON.parse(bytes.subarray(20,20+long)),out=Buffer.from(bytes);
    if(what==="strands") doc.meshes.find(m=>m.name==="strands").name="-";
    else if(what==="relief") delete doc.materials[0].normalTexture;
    else {
      const view=doc.bufferViews[doc.images[doc.textures[doc.materials[0].normalTexture.index].source].bufferView];
      const ripples=execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","nullsrc=s=256x256,format=gbrp,geq=r='128+40*sin(X/3)':g='128':b='245'","-frames:v","1","-q:v","6","-f","mjpeg","-"]);
      if(ripples.length>view.byteLength) throw new Error("no room for the ripples");
      ripples.copy(out,28+long+(view.byteOffset||0));view.byteLength=ripples.length;
    }
    const text=Buffer.from(JSON.stringify(doc));out.fill(32,20,20+long);text.copy(out,20);return out;
  };
  const shows=async bytes=>{
    const picture=async(glb,mode)=>{
      await ask(`(async()=>{const {showModel}=await import(new URL("static/facefit/viewer.js?v=front1",location.href).href),el=document.getElementById("model");
        await showModel(el,new Blob([Uint8Array.from(atob("${glb.toString("base64")}"),c=>c.charCodeAt(0))]),{});
        el.shadowRoot.querySelector('[data-mode="${mode}"]').click();el.shadowRoot.querySelector("canvas").scrollIntoView({block:"start"});
        for(let i=0;i<3;i++) await new Promise(requestAnimationFrame);})()`);
      await sleep(2500);
      const clip=await ask(`(()=>{const b=document.getElementById("model").shadowRoot.querySelector("canvas").getBoundingClientRect();return {x:b.x+scrollX,y:b.y+scrollY,width:b.width,height:b.height,scale:1};})()`);
      if(o.print) console.log("SHOT",mode,(await send("Page.captureScreenshot",{format:"jpeg",quality:72,clip:{...clip,scale:.75}})).data);
      return execFileSync("ffmpeg",["-loglevel","error","-f","png_pipe","-i","-","-f","rawvideo","-pix_fmt","rgb24","-"],{input:Buffer.from((await send("Page.captureScreenshot",{format:"png",clip})).data,"base64"),maxBuffer:2**28});
    };
    const changed=async(mode,what,from=bytes)=>{const a=await picture(from,mode),b=await picture(without(bytes,what),mode);let n=0;for(let i=0;i<a.length;i+=3) n+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>9;return Math.round(1000*n/(a.length/3))/10;};
    return {hairs:await changed("color","strands"),relief:await changed("clay","relief",without(bytes,"ripples")),ownRelief:await changed("clay","relief")};
  };
  const tryStyles=async()=>{
    const inside=code=>ask(`(()=>{const r=document.getElementById("model").shadowRoot, press=q=>r.querySelector(q).click();${code}})()`);
    const ids=await inside(`return [...r.querySelectorAll("#wigs button")].map(b=>b.dataset.hair)`), times={};
    let wrong=ids.length===24 ? 0 : 1;
    const wearing=async id=>{
      await inside(`delete r.querySelector("#wigs").dataset.ms;press('[data-hair="${id}"]')`);
      return Number(await until(`(()=>{const r=document.getElementById("model").shadowRoot,w=r.querySelector("#wigs"),p=r.querySelector("#wigNote").textContent;
        if(p.includes("无法")) throw Error(p);return p.includes("试戴预览") && w.dataset.ms;})()`,"the style "+id,30000));
    };
    await inside(`r.querySelector("canvas").scrollIntoView({block:"start"})`);
    const clip=await inside(`const b=r.querySelector("canvas").getBoundingClientRect();return {x:b.x+scrollX,y:b.y+scrollY,width:b.width,height:b.height,scale:1}`);
    for(const id of ids) {
      times[id]=await wearing(id);
      for(const side of ["front","left45","back"]) {
        await inside(`press('[data-view="${side}"]')`);await sleep(500);
        writeFileSync(join(dir,`style_${id}_${side}.png`),Buffer.from((await send("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
        if(o.print) console.log("SHOT",`style_${id}_${side}`,(await send("Page.captureScreenshot",{format:"jpeg",quality:72,clip:{...clip,scale:.75}})).data);
      }
    }
    for(const look of ["clay","coverage","color"]) {
      await inside(`press('[data-mode="${look}"]')`);await sleep(400);
      if(look!=="color") writeFileSync(join(dir,`style_look_${look}.png`),Buffer.from((await send("Page.captureScreenshot",{format:"png",clip})).data,"base64"));
    }
    await send("Emulation.setCPUThrottlingRate",{rate:4});
    const slow=await wearing("topbun");
    await send("Emulation.setCPUThrottlingRate",{rate:1});
    await inside(`press('[data-hair="face"]');press('[data-view="front"]')`);await sleep(300);
    const left=await inside(`return r.querySelector("#wigNote").textContent+r.querySelector("#tints").hidden`);
    await inside(`press('[data-hair="own"],[data-hair="none"]')`);
    if(left!=="true") wrong++;
    const all=Object.values(times).sort((a,b)=>a-b);
    console.log(JSON.stringify({styles:ids.length,milliseconds:{median:all[all.length>>1],most:all.at(-1),fourTimesSlower:slow}}));
    if(wrong) console.error("styles problems:",ids,left);
    return wrong;
  };
  for(const m of ["Page","Runtime","Log","Network","DOM"]) await send(m+".enable");
  if(o.phone) {
    await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  }
  await send("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:work});

  for(const way of o.ways.split(",")) {     // the last two: the file again, in the other modes
    const from=complaints.length;let peak=0,stage="page";const most={};   // by stage, in megabytes: of its own, and with what it shares or maps
    const watch=setInterval(()=>{const [all,own]=held();peak=Math.max(peak,all);most[stage]=[own,all].map((v,k)=>Math.max(v,most[stage]?.[k]||0));},250);
    try {
      await send("Page.navigate",{url:home});
      await until(`!document.getElementById("studio")?.hidden && !!document.getElementById("sweepRecord")`,"the page");
      if(way==="file") await shot("browser_page.png");
      await ask(`document.getElementById("${{fast:"sweepFast",finest:"sweepFinest",fullest:"sweepFullest",filmed:"sweepFullest"}[way]||"sweepDense"}").click()`);
      if(way==="live" || way==="filmed") await ask(`document.getElementById("sweepGuide").click()`);   // the outline is on unless unticked
      if(way==="guide") {
        await shot("guide_ready.png");
      }
      const start=Date.now();
      await ask(`document.getElementById("${way==="live" || way==="filmed" || way==="guide"?"sweepRecord":"sweepImport"}").click()`);
      await ask(`(()=>{const a=document.getElementById("agree");a.checked=true;a.onchange();document.getElementById("yes").click();})()`);
      if(way!=="live" && way!=="filmed" && way!=="guide") {
        const {root}=await send("DOM.getDocument"), {nodeId}=await send("DOM.querySelector",{nodeId:root.nodeId,selector:"#sweepFile"});
        await send("DOM.setFileInputFiles",{nodeId,files:[way==="photo" ? join(work,"photo.jpg") : join(dir,"video.mp4")]});
      }
      const look=`(()=>{const $=id=>document.getElementById(id), v=$("sweepVideo");
        if(/生成三维|推测面部/.test($("sweepSignal").textContent)) globalThis.__b??=Date.now();
        return {guide:!$("sweepOutline")?.hidden && [$("sweepOutline").dataset.state,$("sweepSay").textContent,$("sweepCount").textContent],done:!$("review").hidden && $("details").textContent,notice:!$("sweepNotice").hidden && $("sweepNotice").textContent,
          says:[$("sweepSignal").textContent,$("sweepHint").textContent,$("sweepCount").textContent,v.videoWidth+"x"+v.videoHeight].join(" | ")};})()`;
      let seen,said="";const story=[], began={}, told=[];       // when each stage of the building was first named
      for(const end=Date.now()+limit;Date.now()<end;await sleep(150)) {
        seen=await ask(look);
        if(seen.says!==said) story.push(((Date.now()-start)/1000).toFixed(1)+"s "+(said=seen.says));
        for(const [stage,name] of Object.entries({refine:/比对|镜头与面部/,texture:/光照|纹理/,hair:/重建头发/,head:/耳朵和颈部/,file:/准备本机|写入|导出/})) if(name.test(seen.says)) began[stage]??=((Date.now()-start)/1000).toFixed(1);
        stage=Object.keys(began).at(-1) || (/生成三维|推测面部/.test(seen.says) ? "build" : "look");
        if(way==="guide" && seen.guide && told.at(-1)?.[1]!==seen.guide[1]) {
          told.push(seen.guide);
          if(!told.slice(0,-1).some(g=>g[1]===seen.guide[1])) await shot(`guide_${told.length}.png`);
        }
        if(seen.done || seen.notice) break;
      }
      if(!seen.done && !seen.notice) throw Error("timed out. It said:\n  "+story.slice(-25).join("\n  "));
      if(seen.notice) throw Error("the page said: "+seen.notice);
      const building=await ask("globalThis.__b||0");
      const total=Date.now()-start;
      await until(`!document.getElementById("back").disabled`,"the preview",30000);
      await sleep(600);await shot(`browser_${way}.png`);
      const failedPreview=await ask(`!document.getElementById("modelError").hidden`);
      for(const f of readdirSync(work)) if(f.endsWith(".glb")) rmSync(join(work,f));
      await ask(`document.getElementById("save").click()`);
      let glb;
      for(let i=0;i<100 && !glb;i++) {await sleep(100);glb=readdirSync(work).find(f=>f.endsWith(".glb"));}
      const bytes=readFileSync(join(work,glb)), mesh=parseTwinGlb(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
      const triples=v=>Array.from({length:v.length/3},(_,i)=>Array.from(v.subarray(3*i,3*i+3)));
      writeFileSync(join(dir,`browser_${way}.json`),JSON.stringify({positions:triples(mesh.positions).map(p=>p.map(x=>20*x)),triangles:triples(mesh.indices)}));
      writeFileSync(join(dir,`browser_${way}_skin.jpg`),Buffer.from(await mesh.albedo.arrayBuffer()));
      const {hair}=mesh, seenHair=hair ? hair.observed.reduce((a,b)=>a+b,0)/hair.observed.length : 0;
      if(hair) writeFileSync(join(dir,`browser_${way}_hair.json`),JSON.stringify({positions:Array.from(hair.positions,x=>20*x),
        triangles:Array.from(hair.indices),seen:Array.from(hair.observed)}));
      if(mesh.head) writeFileSync(join(dir,`browser_${way}_head.json`),JSON.stringify({positions:Array.from(mesh.head.positions,x=>20*x),
        triangles:Array.from(mesh.head.indices),seen:Array.from(mesh.head.observed),measured:mesh.head.measured}));
      if(mesh.head?.map) writeFileSync(join(dir,`browser_${way}_head.jpg`),Buffer.from(await mesh.head.map.arrayBuffer()));
      if(o.hair && hair) {
        await ask(`document.getElementById("model").shadowRoot.querySelector('[data-view="left45"]').click()`);
        await sleep(400);await shot(`browser_${way}_hair.png`);
      }
      if((o.hair || o.sides) && (way==="file" || way==="fullest")) await headShots(way);
      if(o.styles && way==="file") failed+=await tryStyles();
      if(o.shows && mesh.strands && mesh.relief) {const seen=await shows(bytes);console.log(JSON.stringify({percentOfThePictureChangedBy:seen}));if(!(seen.hairs>3 && seen.relief>1.5)) {failed++;console.error("hairs or relief do not show");}}
      const guess=way==="photo", refined=guess ? /Guessed from one/.test(mesh.extras.geometry) : /skin detail/.test(mesh.extras.geometry), plain=!o.old && !(mesh.extras.learned && mesh.extras.compiled);
      console.log(JSON.stringify({way,seconds:total/1000,building:building?(start+total-building)/1000:null,began,peakMB:peak,ownMB:most,page:seen.done,refined,learned:mesh.extras.learned,compiled:mesh.extras.compiled,hair:Math.round(100*seenHair)/100,preview:!failedPreview,sides:mesh.head?.measured,painted:!!mesh.head?.map,strands:mesh.strands ? mesh.strands.positions.length/3 : 0,relief:!!mesh.relief,MB:Math.round(bytes.length/1e5)/10,
        facts:await ask(`document.getElementById("model").shadowRoot.querySelector("#facts").textContent`)}));
      // The dense mode must build from the views it shows as kept, not from a few of them.
      const views=Number(/(\d+) 个角度/.exec(seen.done)?.[1]), few=way==="file" && !(views>=60) || way==="finest" && !(views>=100) || way==="fullest" && !(views>=200), bald=o.hair && !guess && !(seenHair>.3), coarse=!o.old && !guess && (o.hair && !mesh.strands || way!=="fast" && !mesh.relief), headless=!mesh.head || o.sides && !guess && !mesh.head.map, m=mesh.head?.measured, unmeasured=o.sides && !guess && !(m?.left && m.right && m.neck>.5);
      if(way==="guide") {
        // It has to have said what was wrong, kept nothing meanwhile, and begun by itself.
        console.log(JSON.stringify({told}));
        const says=told.map(g=>g[1]), missing=["请靠近一点","请移到画面中间","很好，请保持不动","请转慢一点"].filter(s=>!says.includes(s));
        const early=told.slice(0,says.indexOf("很好，请保持不动")).filter(g=>g[2]);
        if(missing.length || early.length) {failed++;console.error("guide problems:",{missing,early});}
      }
      const errors=complaints.slice(from).filter(c=>!/favicon|^console: INFO/.test(c));
      if(!refined || plain || few || bald || coarse || headless || unmeasured || failedPreview || errors.length) {failed++;console.error(way,"problems:",{refined,plain,coarse,views,seenHair,headless,measured:m,failedPreview,errors});}
    } catch(e) {failed++;console.error(way,"FAILED:",e.message,complaints.slice(from));await shot(`browser_${way}.png`).catch(()=>{});}
    finally {clearInterval(watch);}
  }
  if(outside.length) {failed++;console.error("requests beyond reading this site:",outside);}
  socket.close();
} finally {
  chrome.kill();server.close();
  await new Promise(r=>{chrome.exitCode!==null?r():chrome.once("exit",r);setTimeout(r,5000);});
  // Chrome's helper processes can outlive it for a moment and still write to the profile. A folder left behind in the
  // temporary directory says nothing about the page, so it doesn't fail the check.
  // (rmSync's own maxRetries retries at every level of the folder, and can take minutes.)
  for(let i=0;i<10 && existsSync(work);i++) {
    try {rmSync(work,{recursive:true,force:true});} catch {await sleep(300);}
  }
  if(existsSync(work)) console.warn("left behind:",work);
}
process.exitCode=failed?1:0;
