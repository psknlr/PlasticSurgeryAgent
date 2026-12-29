// Trying a hairstyle on in the preview: the buttons, the strands' look, and the plain head under them.
// Nothing here changes the reconstruction or the download.
import {STYLES,COLORS,fitHead,makeBust,groom,wear} from "./styles.js?v=style1";

const vertex=`
attribute vec4 along; attribute vec4 tone; varying vec3 vN,vT; varying vec2 vTone;
void main() {
  vN=normalize((modelViewMatrix*vec4(normal,0.)).xyz); vT=normalize((modelViewMatrix*vec4(along.xyz,0.)).xyz);
  vTone=tone.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`;
// Light runs along a strand in two streaks, a sharp one of the light's colour and a wide one of the hair's
// (Kajiya and Kay's model). The light stays with the viewer.
const fragment=`
uniform vec3 color; uniform float plain; varying vec3 vN,vT; varying vec2 vTone;
float streak(vec3 t,vec3 n,vec3 h,float shift,float e) {float d=dot(normalize(t+shift*n),h);return pow(max(0.,1.-d*d),e);}
void main() {
  vec3 n=normalize(vN),t=normalize(vT),l=normalize(vec3(-.35,.75,.6)),h=normalize(l+vec3(0.,0.,1.));
  float lit=.42+.58*clamp(.5+.5*dot(n,l),0.,1.),front=clamp(.25+.9*dot(n,l),0.,1.),r=vTone.y-.5,k=vTone.x*vTone.x;
  vec3 base=color*(.78+.44*vTone.y);
  vec3 c=base*lit*1.15;
  if(plain<.5) c+=front*(streak(t,n,h,-.12+.16*r,45.)*(.05+.22*color)+streak(t,n,h,.14+.2*r,9.)*base*.9);
  gl_FragColor=vec4(k*c,1.);
  #include <colorspace_fragment>
}`;

const toneAt=(T,bitmap,uvs)=>{                        // the face's own colour at a landmark, softened
  const size=128, canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  const pen=canvas.getContext("2d",{willReadFrequently:true});
  pen.drawImage(bitmap,0,0,size,size);
  const {data}=pen.getImageData(0,0,size,size);
  return i=>{
    const at=v=>Math.max(0,Math.min(size-1,Math.floor(v*size))), o=4*(at(uvs[2*i+1])*size+at(uvs[2*i]));
    return [data[o]/255,data[o+1]/255,data[o+2]/255];
  };
};

/** `own` shows or hides the reconstructed hair; `reframe` tells the view what it has to hold. */
export function attachWig({T,$,g,bitmap,scene,hair,mode,reframe,draw,alive,template}) {
  const disposables=[], small=Math.min(screen.width,screen.height)<700;
  let bust=null, warp=null, worn=null, current=hair ? "own" : "none", tint=null, look="color", turn=0;
  const buttons=new Map(), tints=new Map();
  const button=(parent,id,label,note,press,list)=>{
    const b=document.createElement("button");
    b.type="button";b.dataset.hair=id;b.append(label);
    if(note) {const s=document.createElement("small");s.textContent=note;b.append(s);}
    b.onclick=press;$(parent).append(b);list.set(id,b);
  };
  const skin=new T.MeshBasicMaterial({vertexColors:true}), clay=new T.MeshStandardMaterial({color:0xe0dacf,roughness:.82});
  const strands=new T.ShaderMaterial({vertexShader:vertex,fragmentShader:fragment,side:T.DoubleSide,
    uniforms:{color:{value:new T.Color()},plain:{value:0}}});
  disposables.push(skin,clay,strands);

  async function base() {
    if(bust) return;
    const canonical=(await template()).positions.flat();
    if(!alive()) return;
    warp=fitHead(canonical,g.positions);
    const made=makeBust(canonical,warp,toneAt(T,bitmap,g.uvs)), geometry=new T.BufferGeometry();
    geometry.setAttribute("position",new T.BufferAttribute(made.positions,3));
    geometry.setAttribute("normal",new T.BufferAttribute(made.normals,3));
    geometry.setAttribute("color",new T.BufferAttribute(new Float32Array(made.colors.length),3));
    geometry.setIndex(new T.BufferAttribute(made.indices,1));
    geometry.computeBoundingSphere();
    disposables.push(geometry);
    bust={mesh:new T.Mesh(geometry,skin),made};
    bust.mesh.visible=false;scene.add(bust.mesh);
  }
  function paint() {                                    // the scalp under the hair takes its colour
    const [,rgb]=COLORS[tint], out=bust.mesh.geometry.attributes.color, c=new T.Color();
    strands.uniforms.color.value.setRGB(...(look==="color" ? rgb : look==="clay" ? [.30,.24,.19] : [.42,.42,.42]));
    strands.uniforms.plain.value=look==="color" ? 0 : 1;
    for(let i=0;i<bust.made.scalp.length;i++) {
      const w=bust.made.scalp[i];
      c.setRGB(bust.made.colors[3*i],bust.made.colors[3*i+1],bust.made.colors[3*i+2],T.SRGBColorSpace);
      if(look==="coverage") c.setRGB(.42,.42,.42);
      out.setXYZ(i,c.r*(1-w)+.6*w*rgb[0],c.g*(1-w)+.6*w*rgb[1],c.b*(1-w)+.6*w*rgb[2]);
    }
    out.needsUpdate=true;
    bust.mesh.material=look==="clay" ? clay : skin;
    tints.forEach((b,k)=>b.setAttribute("aria-pressed",String(k===tint)));
  }
  function mark() {
    const styled=!!STYLES[current];
    buttons.forEach((b,k)=>b.setAttribute("aria-pressed",String(k===current)));
    $("#tints").hidden=!styled;
    $("#wigNote").textContent=styled ? "试戴预览，不是本人的头发，也不代表剪发或造型后的效果。头颈为通用模型，下载的 GLB 不含试戴发型。" : "";
  }
  async function choose(id) {
    const mine=++turn, style=STYLES[id];
    if(style) {
      $("#wigNote").textContent="正在生成发型…";
      try {
        await base();
        await new Promise(r=>setTimeout(r,30));         // let the line above show first
        if(mine!==turn || !alive()) return;
        const start=performance.now(), made=wear(groom(id,{strands:small ? 6400 : 8200}),warp), geometry=new T.BufferGeometry();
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
    } else take();
    current=id;
    if(hair) hair.visible=id==="own";
    if(bust) bust.mesh.visible=!!style;
    if(style) paint();
    mark();
    reframe(style ? bust.mesh.geometry.boundingSphere.clone().union(worn.geometry.boundingSphere) : null);
    draw();
  }
  function take() {if(worn) {scene.remove(worn);worn.geometry.dispose();worn=null;}}

  if(hair) button("#ownHair","own","本人头发","",()=>choose("own"),buttons);
  button("#ownHair","none",hair ? "不显示" : "不试戴","",()=>choose("none"),buttons);
  for(const [id,{name,note}] of Object.entries(STYLES)) {
    const [from,who]=note.split(" · ");
    button(from==="日系" ? "#japan" : "#korea",id,name,who==="女" ? "女士" : "男士",()=>choose(id),buttons);
  }
  for(const [id,[name]] of Object.entries(COLORS)) button("#tints",id,name,"",()=>{tint=id;paint();draw();},tints);
  $("#hairChoice").hidden=false;
  if(hair) hair.visible=true;
  mark();
  return {
    mode(id) {look=id;if(STYLES[current]) {paint();draw();}},
    dispose() {turn++;take();for(const d of disposables) d.dispose();},
  };
}
