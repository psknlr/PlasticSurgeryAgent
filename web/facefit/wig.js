// Trying a hairstyle on in the preview: the buttons, the strands' look, and the plain head under them.
// Nothing here changes the reconstruction or the download.
import {STYLES,COLORS,groom,wear} from "./styles.js?v=real1";
import {asMeasured,fitHead,headNote,makeBust,mixed,skinned} from "./head.js?v=real1";

const vertex=`
attribute vec4 along; attribute vec4 tone; varying vec3 vN,vT; varying vec2 vTone;
void main() {
  vN=normalize((modelViewMatrix*vec4(normal,0.)).xyz); vT=normalize((modelViewMatrix*vec4(along.xyz,0.)).xyz);
  vTone=tone.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`;
// Light runs along a strand in two streaks, a sharp one of the light's colour and a wide one of the hair's
// (Kajiya and Kay's model). The light stays with the viewer. The sharp one is faint and a little warm: more of it, and
// dark hair turns to a washed-out grey.
const fragment=`
uniform vec3 color; uniform float plain; varying vec3 vN,vT; varying vec2 vTone;
float streak(vec3 t,vec3 n,vec3 h,float shift,float e) {float d=dot(normalize(t+shift*n),h);return pow(max(0.,1.-d*d),e);}
void main() {
  vec3 n=normalize(vN),t=normalize(vT),l=normalize(vec3(-.35,.75,.6)),h=normalize(l+vec3(0.,0.,1.));
  float lit=.42+.58*clamp(.5+.5*dot(n,l),0.,1.),front=clamp(.25+.9*dot(n,l),0.,1.),r=vTone.y-.5,k=vTone.x*vTone.x;
  vec3 base=color*(.80+.40*vTone.y);
  vec3 c=base*lit*1.15;
  if(plain<.5) c+=front*(streak(t,n,h,-.12+.16*r,60.)*(vec3(.014,.012,.010)+.30*color)+streak(t,n,h,.14+.2*r,9.)*base*.8);
  gl_FragColor=vec4(k*c,1.);
  #include <colorspace_fragment>
}`;

const toneAt=(T,bitmap,uvs,size=128)=>{               // the face's own colour at a landmark, softened
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  const pen=canvas.getContext("2d",{willReadFrequently:true});
  pen.drawImage(bitmap,0,0,size,size);
  const {data}=pen.getImageData(0,0,size,size);
  return i=>{
    const at=v=>Math.max(0,Math.min(size-1,Math.floor(v*size))), o=4*(at(uvs[2*i+1])*size+at(uvs[2*i]));
    return [data[o]/255,data[o+1]/255,data[o+2]/255];
  };
};

/** hair: the reconstructed hair, to show or hide; head: the file's generic head, {mesh,looks,grain}, which gives way to one
 * without the hair's marks; `reframe` tells the view what it has to hold; `follows` ties a head to the face's edge. */
export function attachWig({T,$,g,bitmap,prints={},scene,hair,head,follows,reframe,draw,ownHair=()=>{},alive,template}) {
  const disposables=[], small=Math.min(screen.width,screen.height)<700;
  let bust=null, warp=null, worn=null, current=hair ? "own" : "none", dressed=null, tint=null, look="color", turn=0;
  const buttons=new Map(), tints=new Map();
  const button=(parent,id,label,press,list)=>{
    const b=document.createElement("button");
    b.type="button";b.dataset.hair=id;b.append(label);
    b.onclick=press;$(parent).append(b);list.set(id,b);
  };
  const skin=head ? head.plain : new T.MeshBasicMaterial({vertexColors:true}), clay=new T.MeshStandardMaterial({color:0xe0dacf,roughness:.82});
  const strands=new T.ShaderMaterial({vertexShader:vertex,fragmentShader:fragment,side:T.DoubleSide,
    uniforms:{color:{value:new T.Color()},plain:{value:0}}});
  disposables.push(clay,strands,...head ? [] : [skin]);

  async function base() {
    if(bust) return;
    const canonical=(await template()).positions.flat();
    if(!alive()) return;
    warp=fitHead(canonical,g.positions);
    const made=makeBust(canonical,warp,toneAt(T,bitmap,g.uvs),{face:{positions:g.positions,triangles:g.indices}}), geometry=new T.BufferGeometry();
    if(head) warp=asMeasured(made,warp,head.shape);    // its ears and neck as in the file, and the hair around them
    geometry.setAttribute("position",new T.BufferAttribute(made.positions,3));
    geometry.setAttribute("normal",new T.BufferAttribute(made.normals,3));
    geometry.setAttribute("color",new T.BufferAttribute(new Float32Array(made.colors.length),3));
    if(head) geometry.setAttribute("uv",new T.BufferAttribute(made.uvs.map(v=>v/head.grain),2));
    geometry.setIndex(new T.BufferAttribute(made.indices,1));
    geometry.computeBoundingSphere();
    disposables.push(geometry);
    bust={mesh:new T.Mesh(geometry,skin),made};
    bust.mesh.visible=false;bust.mesh.renderOrder=-2;scene.add(bust.mesh);follows(geometry);
    if(head?.looks.color.map && made.own) bust.skin=filmed(made);
  }
  // Where the views show skin it is the photographs' own here as well: the file's head over this one, fading out at the hairline.
  function filmed(made) {
    const {shape}=head,count=shape.positions.length/3,tint=new Float32Array(4*count).fill(1),geometry=new T.BufferGeometry(),same=new Map(),key=k=>shape.positions.subarray(3*k,3*k+3).join();
    for(let k=0;k<shape.corners;k++) {tint[4*k+3]=0;same.set(key(k),k);}
    for(const [i,k] of made.seat) tint[4*k+3]=made.own[4*i+3];
    for(let k=shape.corners;k<count;k++) tint[4*k+3]=tint[4*(same.get(key(k))??0)+3];
    // What their own hair covers of an ear was filmed with that hair on it: there it is the plain ear.
    if(shape.hid) for(let k=0;k<count;k++) tint[4*k+3]*=1-Math.min(1,Math.max(0,(shape.hid[k]-.06)/.14));
    // Nor is hair painted on the head behind it skin.
    if(prints.hair && prints.head) {
      const mean=(at,list)=>{const c=[0,0,0];for(const i of list) at(i).forEach((v,r)=>{c[r]+=v/list.length;});return c;}, every=Array.from({length:500},(_,i)=>Math.floor(i*g.hair.uvs.length/1000));
      const at=toneAt(T,prints.head,shape.uvs,1024), colours=new Float32Array(3*count);
      for(let k=0;k<count;k++) colours.set(at(k),3*k);
      const joined=Uint32Array.from(shape.indices,k=>k<shape.corners ? k : same.get(key(k))??k), is=skinned(colours,mean(toneAt(T,prints.hair,g.hair.uvs),every),mean(toneAt(T,bitmap,g.uvs),[50,280,205,425]),joined);
      for(let k=0;k<count;k++) tint[4*k+3]*=is[k<shape.corners ? k : same.get(key(k))??k];
    }
    for(const [name,data,size] of [["position",Float32Array.from(shape.positions),3],["normal",shape.normals,3],["uv",shape.uvs,2],["color",tint,4]]) geometry.setAttribute(name,new T.BufferAttribute(data,size));
    geometry.setIndex(new T.BufferAttribute(shape.indices,1));
    const look=new T.MeshBasicMaterial({map:head.looks.color.map,vertexColors:true,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}),mesh=new T.Mesh(geometry,look);
    look.onBeforeCompile=head.looks.color.onBeforeCompile;look.customProgramCacheKey=head.looks.color.customProgramCacheKey;
    mesh.visible=false;mesh.renderOrder=-1;disposables.push(geometry,look);scene.add(mesh);follows(geometry);
    return mesh;
  }
  function paint() {                                    // the scalp under the hair takes its colour
    const style=STYLES[current], rgb=style ? COLORS[tint][1] : [0,0,0], out=bust.mesh.geometry.attributes.color, c=new T.Color();
    strands.uniforms.color.value.setRGB(...(look==="color" ? rgb : look==="clay" ? [.30,.24,.19] : [.42,.42,.42]));
    strands.uniforms.plain.value=look==="color" ? 0 : 1;
    const {colors,thin,scalp,own}=bust.made, roots=style?.soft ? thin : scalp, rate=head ? mixed : v=>c.setRGB(v,v,v,T.SRGBColorSpace).r;
    if(head && look==="coverage") {
      const c0=new T.Color(0x9aa5a2);for(let i=0;i<out.count;i++) out.setXYZ(i,c0.r,c0.g,c0.b);
      if(bust.made.seat) for(const [i,k] of bust.made.seat) out.setXYZ(i,...head.sure.subarray(3*k,3*k+3));
    } else for(let i=0;i<roots.length;i++) {
      // Under a style the scalp is all but the hair's own colour: it has gaps. The skin is the person's, as in the file.
      const w=style ? style.soft ? roots[i] : Math.min(1,1.15*roots[i]) : 0, mine=own ? own[4*i+3] : 0;
      out.setXYZ(i,...[0,1,2].map(k=>(mine*(own ? own[4*i+k] : 0)+(1-mine)*Math.min(1,rate(colors[3*i+k])*(own ? bust.made.rate[k] : 1)))*(1-w)+.6*w*rgb[k]));
    }
    out.needsUpdate=true;
    bust.mesh.material=look==="clay" ? clay : look==="coverage" && head ? head.looks.coverage : skin;
    if(bust.skin) bust.skin.visible=bust.mesh.visible && look==="color";
    tints.forEach((b,k)=>b.setAttribute("aria-pressed",String(k===tint)));
  }
  function mark() {
    const styled=!!STYLES[current];
    buttons.forEach((b,k)=>b.setAttribute("aria-pressed",String(k===current)));
    $("#tints").hidden=!styled;
    $("#wigNote").textContent=styled ? "试戴预览，不是本人的头发，也不代表剪发或造型后的效果。下载的 GLB 不含试戴发型。" :
      current!=="face" && (head || bust) ? headNote(head?.measured)+"。点「仅面部」只看面部。" : "";
  }
  async function choose(id) {
    const mine=++turn, style=STYLES[id], plain=id==="none" && !!hair && !!head;       // its own scalp is dyed like the hair
    if(style) {
      $("#wigNote").textContent="正在生成发型…";
      try {
        await base();
        await new Promise(r=>setTimeout(r,30));         // let the line above show first
        if(mine!==turn || !alive()) return;
        const start=performance.now(), made=wear(groom(id,{share:small ? .78 : 1}),warp), geometry=new T.BufferGeometry();
        geometry.setAttribute("position",new T.BufferAttribute(made.position,3));
        geometry.setAttribute("normal",new T.BufferAttribute(made.normal,4,true));
        geometry.setAttribute("along",new T.BufferAttribute(made.tangent,4,true));
        geometry.setAttribute("tone",new T.BufferAttribute(made.shade,4,true));
        geometry.setIndex(new T.BufferAttribute(made.index,1));
        geometry.computeBoundingSphere();
        take();
        worn=new T.Mesh(geometry,strands);scene.add(worn);
        $("#wigs").dataset.ms=Math.round(performance.now()-start);
        tint=style.color;
      } catch {
        if(mine===turn) $("#wigNote").textContent="无法生成发型，请稍后重试。";
        return;
      }
    } else {
      if(plain) try {await base();} catch {}
      if(mine!==turn || !alive()) return;
      take();
    }
    current=id;
    const dummy=!!bust && (!!style || plain);
    if(hair) {hair.visible=id==="own";ownHair(hair.visible);}
    if(bust) bust.mesh.visible=dummy;
    if(bust?.skin) bust.skin.visible=dummy && look==="color";
    if(head) head.mesh.visible=!dummy && id!=="face";
    if(dummy) paint();
    dressed=dummy ? bust.mesh : null;
    mark();
    const round=mesh=>mesh.geometry.boundingSphere;
    reframe(style ? round(bust.mesh).clone().union(round(worn)) : id!=="own" && head ? round(dressed || head.mesh) : null,id==="face");
    draw();
  }
  function take() {if(worn) {scene.remove(worn);worn.geometry.dispose();worn=null;}}

  if(hair) button("#ownHair","own","本人头发",()=>choose("own"),buttons);
  button("#ownHair","none",head ? "不加头发" : hair ? "不显示" : "不试戴",()=>choose("none"),buttons);
  if(head) button("#ownHair","face","仅面部",()=>choose("face"),buttons);
  for(const [id,{name,note}] of Object.entries(STYLES)) {
    const [from,who]=note.split(" · ");
    button((from==="日系" ? "#japan" : "#korea")+(who==="女" ? "Women" : "Men"),id,name,()=>choose(id),buttons);
  }
  for(const [id,[name]] of Object.entries(COLORS)) button("#tints",id,name,()=>{tint=id;paint();draw();},tints);
  $("#hairChoice").hidden=false;
  if(hair) hair.visible=true;
  mark();
  return {
    mode(id) {look=id;if(dressed) {paint();draw();}},
    dispose() {turn++;take();for(const d of disposables) d.dispose();},
  };
}
