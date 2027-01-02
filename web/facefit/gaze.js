// The light on eyes and skin in the preview. The film's picture of an eye is flat and keeps the light of one moment on it; an eye is wet and round, and its light moves as the
// head does. Here each eye is found in the finished face: where its iris is and how wide, and where the lids end. The light the film left on the iris
// is taken out, and the viewer puts a moving one in. Only the preview's look: neither the shape nor the file changes. Pure, on typed arrays.
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const EYES=[[33,133,159,145],[362,263,386,374]];       // the corners from the picture's left to its right, the lids' middles
const PER=64, WIDE=3.9, TALL=2.5;                      // points a centimetre, and centimetres, of the flat picture an eye is looked for in
const middle=l=>{const s=Array.from(l).sort((a,b)=>a-b);return s[s.length>>1];};

// The eye from straight before it: {data (RGB), texel (where in the face's picture each point comes from), w, h, at, right, up, out}.
function flat({positions:p,uvs,indices:t},pixels,size,ids,unit) {
  const q=i=>[p[3*i],p[3*i+1],p[3*i+2]],[a,b,c,d]=ids.map(q),norm=v=>{const l=Math.hypot(...v)||1;return v.map(x=>x/l);},cross=(x,y)=>[x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]];
  const right=norm(b.map((v,k)=>v-a[k])),out=norm(cross(right,[0,1,0])),up=cross(out,right),at=[0,1,2].map(k=>(a[k]+b[k])/2);
  const w=Math.round(WIDE*PER),h=Math.round(TALL*PER),n=p.length/3,data=new Float32Array(3*w*h),texel=new Float32Array(2*w*h).fill(-1),deep=new Float32Array(w*h).fill(-1e9);
  const X=new Float32Array(3*n).fill(NaN);
  for(let i=0;i<n;i++) {
    const x=p[3*i]-at[0],y=p[3*i+1]-at[1],z=p[3*i+2]-at[2],r=(x*right[0]+y*right[1]+z*right[2])/unit,u=(x*up[0]+y*up[1]+z*up[2])/unit,o=(x*out[0]+y*out[1]+z*out[2])/unit;
    if(Math.abs(r)<WIDE && Math.abs(u)<TALL && Math.abs(o)<3) {X[3*i]=w/2+r*PER;X[3*i+1]=h/2-u*PER;X[3*i+2]=o;}
  }
  for(let o=0;o<t.length;o+=3) {
    const i=t[o],j=t[o+1],k=t[o+2],x0=X[3*i],y0=X[3*i+1],ux=X[3*j]-x0,uy=X[3*j+1]-y0,vx=X[3*k]-x0,vy=X[3*k+1]-y0,det=ux*vy-vx*uy;if(!(Math.abs(det)>1e-6)) continue;
    for(let y=Math.max(0,Math.ceil(Math.min(y0,y0+uy,y0+vy)));y<=Math.min(h-1,Math.max(y0,y0+uy,y0+vy));y++) for(let x=Math.max(0,Math.ceil(Math.min(x0,x0+ux,x0+vx)));x<=Math.min(w-1,Math.max(x0,x0+ux,x0+vx));x++) {
      const f=((x-x0)*vy-(y-y0)*vx)/det,g=((y-y0)*ux-(x-x0)*uy)/det;if(f<-.001||g<-.001||f+g>1.001) continue;
      const z=X[3*i+2]*(1-f-g)+X[3*j+2]*f+X[3*k+2]*g,r=y*w+x;if(z<=deep[r]) continue;deep[r]=z;
      for(let c=0;c<2;c++) texel[2*r+c]=size*(uvs[2*i+c]*(1-f-g)+uvs[2*j+c]*f+uvs[2*k+c]*g)-.5;
    }
  }
  for(let r=0;r<w*h;r++) {
    if(texel[2*r]<0) continue;
    const x=clamp(texel[2*r],0,size-1.001),y=clamp(texel[2*r+1],0,size-1.001),a=x|0,b=y|0,f=x-a,g=y-b,o=4*(b*size+a),s=4*size;
    for(let c=0;c<3;c++) data[3*r+c]=(pixels[o+c]*(1-f)+pixels[o+4+c]*f)*(1-g)+(pixels[o+s+c]*(1-f)+pixels[o+s+4+c]*f)*g;
  }
  return {data,texel,w,h,at,right,up,out};
}

// The iris: the circle whose edge turns most from dark to light, to its left and right, where no lid is (after Daugman).
function iris({data,w,h}) {
  const lum=new Float32Array(w*h);for(let i=0;i<w*h;i++) lum[i]=Math.min(170,.3*data[3*i]+.59*data[3*i+1]+.11*data[3*i+2]);
  const rays=[];for(const side of [0,Math.PI]) for(let a=-50;a<=35;a+=5) rays.push([Math.cos(side)*Math.cos(a*Math.PI/180),-Math.sin(a*Math.PI/180)]);
  const read=(x,y)=>lum[clamp(Math.round(y),0,h-1)*w+clamp(Math.round(x),0,w-1)];
  let best=null,most=0;
  for(const step of [3,1]) {
    const from=best,X0=from ? from[0]-4 : w/2-.85*PER,X1=from ? from[0]+4 : w/2+.85*PER,Y0=from ? from[1]-4 : h/2-.6*PER,Y1=from ? from[1]+4 : h/2+.45*PER,R0=from ? from[2]-3 : .46*PER,R1=from ? from[2]+3 : .80*PER;
    for(let y=Y0;y<=Y1;y+=step) for(let x=X0;x<=X1;x+=step) for(let r=R0;r<=R1;r+=step) {
      const side=[0,0];rays.forEach(([a,b],k)=>{side[k<rays.length/2 ? 0 : 1]+=clamp(read(x+a*(r+3),y+b*(r+3))-read(x+a*(r-3),y+b*(r-3)),-10,60);});
      // Both edges count, and the inside is dark.
      const s=2*Math.min(...side)+Math.max(...side)-.06*rays.length*(read(x-.5*r,y+.1*r)+read(x+.5*r,y+.1*r))/2;
      if(s>most) {most=s;best=[x,y,r];}
    }
    if(!best) return null;
  }
  return most>18*rays.length*.5 ? best : null;
}

// A parabola through the points [x,y], twice with what lies far off left out.
function parabola(points) {
  let use=points,c=null;
  for(let round=0;round<3;round++) {
    if(use.length<8) return null;
    const A=Array.from({length:3},()=>[0,0,0,0]);
    for(const [x,y] of use) {const v=[1,x,x*x];for(let i=0;i<3;i++) {for(let j=0;j<3;j++) A[i][j]+=v[i]*v[j];A[i][3]+=v[i]*y;}}
    for(let i=0;i<3;i++) A[i][i]+=1e-4*use.length;
    for(let i=0;i<3;i++) for(let r=0;r<3;r++) if(r!==i) {const f=A[r][i]/A[i][i];for(let k=i;k<4;k++) A[r][k]-=f*A[i][k];}
    c=A.map((r,i)=>r[3]/r[i]);const off=use.map(([x,y])=>Math.abs(c[0]+c[1]*x+c[2]*x*x-y)),far=Math.max(.05,2.2*middle(off));use=use.filter((_,i)=>off[i]<far);
  }
  return c;
}

// Where the lids end above and below, as parabolas over the eye in centimetres from the middle of the iris: {top,low}, or null.
function lids({data,w,h},[cx,cy,r]) {
  const rgb=(x,y)=>{const o=3*(clamp(Math.round(y),0,h-1)*w+clamp(Math.round(x),0,w-1));return [data[o],data[o+1],data[o+2]];};
  const over=(x0,x1,y0,y1)=>{const l=[[],[],[]];for(let y=y0;y<=y1;y+=2) for(let x=x0;x<=x1;x+=2) rgb(x,y).forEach((v,c)=>l[c].push(v));return l.map(middle);};
  const skin=over(cx-1.1*r,cx+1.1*r,cy+1.75*r,cy+2.2*r), sides=[-1,1].map(s=>over(...[cx+s*1.22*r,cx+s*1.5*r].sort((a,b)=>a-b),cy-.15*r,cy+.25*r));
  const dark=over(cx-.75*r,cx+.75*r,cy-.1*r,cy+.45*r), far=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  const top=[],low=[];
  for(const [k,s] of [[0,-1],[1,1]]) {
    const white=sides[k];if(far(white,skin)<24) continue;
    const d=white.map((v,c)=>v-skin[c]),l=d.reduce((s,v)=>s+v*v,0),is=(x,y)=>{const q=rgb(x,y),f=q.reduce((s,v,c)=>s+(v-skin[c])*d[c],0)/l;return f>.5 && q[0]-q[2]<.5*(skin[0]-skin[2]+white[0]-white[2])+6;};
    for(let f=1.12;f<2.9;f+=.05) {
      const x=cx+s*f*r;let y=cy+.05*r,gap=0;if(!is(x,y)) {y+=.25*r;if(!is(x,y)) break;}
      let a=y,b=y;for(;a>cy-1.6*r && gap<3;a--) gap=is(x,a) ? 0 : gap+1;a+=gap;gap=0;for(;b<cy+1.6*r && gap<3;b++) gap=is(x,b) ? 0 : gap+1;b-=gap;
      if(b-a<.12*r) break;
      if(a>cy-1.55*r) top.push([(x-cx)/PER,(cy-a)/PER]);if(b<cy+1.55*r) low.push([(x-cx)/PER,(cy-b)/PER]);
    }
  }
  // Under the iris, where the dark gives way to skin.
  if(far(dark,skin)>40) for(let f=-.7;f<=.7;f+=.1) {let y=cy+.3*r;while(y<cy+1.2*r && far(rgb(cx+f*r,y),dark)<far(rgb(cx+f*r,y),skin)) y++;if(y<cy+1.15*r) low.push([f*r/PER,(cy-y)/PER]);}
  const one=parabola(top),two=parabola(low);if(!one||!two||one[2]>.05||two[2]<-.1||Math.abs(one[1])>.3||Math.abs(two[1])>.3) return null;
  return one[0]-two[0]>.35 && one[0]-two[0]<1.7 ? {top:one,low:two} : null;
}

/** The eyes of a face {positions,uvs,indices} with its picture (RGBA, size x size): of each that is found, {at: the middle of its iris, right, up, out: its own
 * directions, r: the iris's radius, top, low: the lids' edges as parabolas}, lengths in centimetres but `at` in the face's. unit: a centimetre. */
export function findEyes(face,pixels,size,unit) {
  const seen=EYES.map(ids=>{
    const tile=flat(face,pixels,size,ids,unit),ring=iris(tile);return ring && ring[2]>.45*PER ? {ids,tile,ring,edge:lids(tile,ring)} : null;});
  // Hair across one eye can hide its lids: then they are taken to be the other's, mirrored, if the two irises are alike.
  const [a,b]=seen,turned=({top,low})=>({top:[top[0],-top[1],top[2]],low:[low[0],-low[1],low[2]]});
  if(a && b && Math.abs(a.ring[2]-b.ring[2])<.15*a.ring[2]) {if(a.edge && !b.edge) b.edge=turned(a.edge);else if(b.edge && !a.edge) a.edge=turned(b.edge);}
  const found=[];
  for(const eye of seen) {
    if(!eye?.edge) continue;
    const {ids,tile,ring,edge}=eye,[x,y,r]=ring,sx=(x-tile.w/2)/PER*unit,sy=(tile.h/2-y)/PER*unit;
    found.push({at:tile.at.map((v,k)=>v+sx*tile.right[k]+sy*tile.up[k]),right:tile.right,up:tile.up,out:tile.out,r:r/PER,...edge,ids,ring});
  }
  return found;
}

/** Takes the light the film left on each iris out of the picture, in place: what is far lighter than its ring of the iris becomes as the ring is. Returns how many
 * of the picture's points changed. eyes: findEyes's, of this face in this or another picture of it. */
export function still(eyes,face,pixels,size,unit) {
  let changed=0;
  for(const {ids,ring:[cx,cy,r],top,low} of eyes) {
    const {data,texel,w,h}=flat(face,pixels,size,ids,unit);
    const rings=Array.from({length:12},()=>[[],[],[],[]]),open=(x,y)=>{const a=(x-cx)/PER,b=(cy-y)/PER;return b<top[0]+top[1]*a+top[2]*a*a && b>low[0]+low[1]*a+low[2]*a*a;};
    const each=f=>{for(let y=Math.max(0,Math.floor(cy-r));y<=Math.min(h-1,cy+r);y++) for(let x=Math.max(0,Math.floor(cx-r));x<=Math.min(w-1,cx+r);x++) {const d=Math.hypot(x-cx,y-cy)/r;if(d<.97) f(y*w+x,d,x,y);}};
    const light=i=>.3*data[3*i]+.59*data[3*i+1]+.11*data[3*i+2];
    each((i,d,x,y)=>{if(open(x,y)) {const l=rings[Math.floor(d*12)];for(let c=0;c<3;c++) l[c].push(data[3*i+c]);l[3].push(light(i));}});
    const usual=rings.map(l=>l[3].length>5 ? l.map(middle) : null);
    // The spot, and a little round it: its edge is half light.
    const spot=new Uint8Array(w*h);let n=0;
    each((i,d,x,y)=>{const u=usual[Math.floor(d*12)];if(u && d<.85 && open(x,y-5) && open(x,y+5) && light(i)>u[3]+38+.35*u[3]) {spot[i]=1;n++;}});
    if(!n || n>.35*Math.PI*r*r) continue;
    const wide=new Float32Array(w*h),R=5;each(i=>{if(spot[i]) for(let a=-R;a<=R;a++) for(let b=-R;b<=R;b++) {const s=clamp((R+1-Math.hypot(a,b))/2.5,0,1),j=i+a*w+b;if(j>=0&&j<w*h&&s>wide[j]) wide[j]=s;}});
    const done=new Set();
    each((i,d)=>{
      if(!wide[i] || texel[2*i]<0) return;const u=usual[Math.floor(d*12)],v=usual[clamp(Math.floor(d*12-.5),0,11)]||u;if(!u) return;const t=clamp((d*12)%1,0,1);
      for(let b=0;b<2;b++) for(let a=0;a<2;a++) {
        const o=4*((Math.floor(texel[2*i+1])+b)*size+Math.floor(texel[2*i])+a);if(o<0||o>=pixels.length||done.has(o)) continue;done.add(o);changed++;
        const grain=((o*2654435761>>>0)%9)-4;for(let c=0;c<3;c++) pixels[o+c]=clamp((1-wide[i])*pixels[o+c]+wide[i]*((1-t)*v[c]+t*u[c]+grain*.6),0,255);
      }
    });
  }
  return changed;
}

// In the shader of the face: over the open eye the light of a lamp over the viewer's shoulder, on a clear dome over the iris (steeper than a real one, so that it keeps its light as the head turns) and a flatter ball round it; the
// upper lid's shade; and the far side of the iris lit through the dome. Lengths in centimetres from the middle of the iris.
const code=`
struct Eye {vec3 at,right,up,front,top,low; float r;};
uniform Eye eyes[2]; uniform float cm; varying vec3 vAt;
vec3 wet(vec3 c,Eye e) {
  if(e.r<=0.) return c;
  vec3 q=(vAt-e.at)/cm;float x=dot(q,e.right),y=dot(q,e.up);if(abs(x)>2.3||abs(y)>1.4) return c;
  float above=e.top.x+e.top.y*x+e.top.z*x*x-y,below=y-e.low.x-e.low.y*x-e.low.z*x*x,open=smoothstep(.01,.07,min(above,below));if(open<=0.) return c;
  float d2=x*x+y*y,d=sqrt(d2)/e.r;
  vec3 dome=e.front*sqrt(max(.27-d2,.02))+e.right*x+e.up*y,ball=e.front*sqrt(max(2.2-d2,.1))+e.right*x+e.up*y,n=normalize(mix(normalize(dome),normalize(ball),smoothstep(.88,1.15,d)));
  vec3 v=normalize(cameraPosition-vAt),l=normalize((vec4(-.55,.70,.46,0.)*viewMatrix).xyz),k=normalize((vec4(.6,-.25,.75,0.)*viewMatrix).xyz);
  float on=1.-smoothstep(.85,1.05,d),gloss=dot(n,normalize(l+v)),lamp=on*smoothstep(.983,.989,gloss)+.10*(1.-on)*pow(max(gloss,0.),60.),second=.12*on*smoothstep(.992,.998,dot(n,normalize(k+v))),rim=.25*pow(1.-clamp(dot(n,v),0.,1.),4.);
  vec3 s=c*mix(.74,1.,smoothstep(0.,.34,above))*mix(.84,1.,smoothstep(1.9,.9,abs(x)));
  float far=clamp(-dot(vec2(x,y)/max(sqrt(d2),.01),normalize(vec2(dot(l,e.right),dot(l,e.up)))),0.,1.);
  s*=1.+.55*far*smoothstep(.40,.62,d)*(1.-smoothstep(.86,1.,d));
  return mix(c,s+vec3(.95,.97,1.)*(lamp+second)+vec3(.10)*rim,open);
}`;
/** Gives a face's material the eyes' light: a hook for its onBeforeCompile. T: the page's three.js. */
export function gleam(T,eyes,unit) {
  const none=new T.Vector3(),v=a=>new T.Vector3(...a);
  const list=[0,1].map(i=>{const e=eyes[i];return e ? {at:v(e.at),right:v(e.right),up:v(e.up),front:v(e.out),top:v(e.top),low:v(e.low),r:e.r} : {at:none,right:none,up:none,front:none,top:none,low:none,r:0};});
  return shader=>{
    shader.uniforms.eyes={value:list};shader.uniforms.cm={value:unit};
    shader.vertexShader=shader.vertexShader.replace("void main() {","varying vec3 vAt;\nvoid main() {\nvAt=position;");
    shader.fragmentShader=shader.fragmentShader.replace("void main() {",code+"\nvoid main() {").replace("#include <color_fragment>","#include <color_fragment>\ndiffuseColor.rgb=wet(wet(diffuseColor.rgb,eyes[0]),eyes[1]);");
  };
}

// Skin shines a little where it turns the light to the viewer: broadly, and in the small on what stands between the pores. `relief` holds its fine slopes.
const skinLight=`
uniform sampler2D relief; uniform float fine; varying vec3 vSkinN,vSkinP; varying vec2 vSkinUv;
vec3 glow(vec3 c) {
  vec3 n=normalize(vSkinN);
  if(fine>0.) {
    vec3 a=cross(dFdy(vSkinP),n),b=cross(n,dFdx(vSkinP));vec2 s=dFdx(vSkinUv),t=dFdy(vSkinUv);
    vec3 x=a*s.x+b*t.x,y=a*s.y+b*t.y,m=texture2D(relief,vSkinUv).xyz*2.-1.;float d=max(dot(x,x),dot(y,y));
    if(d>0.) n=normalize((x*m.x-y*m.y)*fine*inversesqrt(d)+n*m.z);
  }
  vec3 l=normalize(vec3(-.35,.75,.6));float nl=dot(n,l),h=max(0.,dot(n,normalize(l+normalize(-vSkinP)))),broad=pow(h,14.);
  return c*(.92+.15*nl)+.10*clamp(nl,0.,1.)*(.25*broad+.75*broad*broad*broad*broad);
}`;
/** The light on skin: a hook for a material's onBeforeCompile, after the one it has. relief: a texture, or nothing. */
export function glow(material,relief=null) {
  const first=material.onBeforeCompile;
  material.onBeforeCompile=(shader,renderer)=>{
    first?.(shader,renderer);
    Object.assign(shader.uniforms,{relief:{value:relief},fine:{value:relief ? 1 : 0}});
    shader.vertexShader=shader.vertexShader.replace("void main() {","varying vec3 vSkinN,vSkinP; varying vec2 vSkinUv;\nvoid main() {\nvSkinN=normalMatrix*normal;vSkinP=(modelViewMatrix*vec4(position,1.)).xyz;vSkinUv=uv;");
    shader.fragmentShader=shader.fragmentShader.replace("void main() {",skinLight+"\nvoid main() {").replace("#include <color_fragment>","#include <color_fragment>\ndiffuseColor.rgb=glow(diffuseColor.rgb);");
  };
  const key=relief ? "skin+relief" : "skin";material.customProgramCacheKey=()=>key+(first ? first.toString() : "");
}
