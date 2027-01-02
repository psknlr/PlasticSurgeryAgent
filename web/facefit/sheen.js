// The look of the person's own hair in the preview: light runs along hair, so a lock shines where it bends towards the light, and the shine moves as
// the head is turned. The colours are the file's, taken from the film with its light and shade evened out; nothing here changes the file.

/** Which way the hair runs at each corner of its shell, and how the shell stands at each joint of the strands: {along (3 a corner), normals, tangents (3 a
 * joint), first (joints that begin a strand)}. hair: {positions,normals}; strands: {positions,indices} or nothing; unit: a centimetre. */
export function comb(hair,strands,unit) {
  const {positions:p,normals:N}=hair,n=p.length/3,cell=.7*unit,map=new Map();
  const key=(x,y,z)=>(Math.floor(x/cell)+128)*65536+(Math.floor(y/cell)+128)*256+Math.floor(z/cell)+128;
  // Each small cube keeps the sum of what lies in it: the shell's normals (0 to 2) and the strands' directions (3 to 5), turned all one way.
  const at=k=>{let c=map.get(k);if(!c) map.set(k,c=new Float32Array(6));return c;};
  for(let i=0;i<n;i++) {const c=at(key(p[3*i],p[3*i+1],p[3*i+2]));for(let k=0;k<3;k++) c[k]+=N[3*i+k];}
  const q=strands?.positions||new Float32Array(0),m=q.length/3,tangents=new Float32Array(3*m),normals=new Float32Array(3*m),first=new Uint8Array(m).fill(1);
  const {indices=[]}=strands||{};
  for(let s=0;s<indices.length;s+=2) {const a=indices[s],b=indices[s+1];first[b]=0;for(let k=0;k<3;k++) {const d=q[3*b+k]-q[3*a+k];tangents[3*a+k]+=d;tangents[3*b+k]+=d;}}
  for(let i=0;i<m;i++) {
    const x=tangents[3*i],y=tangents[3*i+1],z=tangents[3*i+2],l=Math.hypot(x,y,z)||1;tangents[3*i]=x/l;tangents[3*i+1]=y/l;tangents[3*i+2]=z/l;
    const c=at(key(q[3*i],q[3*i+1],q[3*i+2])),way=c[3]*x+c[4]*y+c[5]*z<0 ? -1/l : 1/l;c[3]+=way*x;c[4]+=way*y;c[5]+=way*z;
  }
  const sum=new Float32Array(6),look=(x,y,z,from)=>{                 // over the cubes round a place, the nearer ones more
    for(let wide=1;wide<4;wide++) {
      sum.fill(0);
      for(let a=-wide;a<=wide;a++) for(let b=-wide;b<=wide;b++) for(let c=-wide;c<=wide;c++) {
        const found=map.get(key(x+a*cell,y+b*cell,z+c*cell));if(!found) continue;
        const w=1/(1+a*a+b*b+c*c),turn=from && sum[3]*found[3]+sum[4]*found[4]+sum[5]*found[5]<0 ? -w : w;
        for(let k=0;k<3;k++) {sum[k]+=w*found[k];sum[k+3]+=turn*found[k+3];}
      }
      if(Math.hypot(sum[from],sum[from+1],sum[from+2])>1e-6) return true;
    }
    return false;
  };
  const cache=new Map();
  for(let i=0;i<m;i++) {
    const k=key(q[3*i],q[3*i+1],q[3*i+2]);let v=cache.get(k);
    if(!v) {look(q[3*i],q[3*i+1],q[3*i+2],0);const l=Math.hypot(sum[0],sum[1],sum[2])||1;cache.set(k,v=[sum[0]/l,sum[1]/l,sum[2]/l]);}
    normals.set(v,3*i);
  }
  const along=new Float32Array(3*n);
  for(let i=0;i<n;i++) {
    const X=N[3*i],Y=N[3*i+1],Z=N[3*i+2];let t=[0,-1,0];if(m && look(p[3*i],p[3*i+1],p[3*i+2],3)) t=[sum[3],sum[4],sum[5]];
    const l=Math.hypot(...t)||1;for(let k=0;k<3;k++) along[3*i+k]=t[k]/l;
    if(m) continue;                                                  // without strands, hair is taken to hang along the shell
    const o=along[3*i]*X+along[3*i+1]*Y+along[3*i+2]*Z;along[3*i]-=o*X;along[3*i+1]-=o*Y;along[3*i+2]-=o*Z;
    const s=Math.hypot(along[3*i],along[3*i+1],along[3*i+2]);if(s>1e-4) for(let k=0;k<3;k++) along[3*i+k]/=s;else along[3*i]=1;
  }
  return {along,normals,tangents,first};
}

// Two streaks, after Kajiya and Kay: a sharp one of the light's colour and a wide one of the hair's own. And single hairs (`r`, -.5 to .5) that glint. Coils
// (`curl`, 0 to 1) turn every way: they glint all over and have no streak. What lies under other hair shines less. The
// light stands over the viewer's shoulder. `mean` is how light the hair is as a whole. `gleam` is how much of the light's own colour there is: what lies
// between the strands has none, or dark hair turns gray, and even that of a strand leans to the hair's colour.
const shine=`
uniform float mean,gleam,curl;
float streak(vec3 t,vec3 n,vec3 h,float shift,float e) {float d=dot(normalize(t+shift*n),h);return pow(max(0.,1.-d*d),e);}
vec3 lit(vec3 base,vec3 N,vec3 T,vec3 P,float r,float own) {
  vec3 n=normalize(N),t=normalize(T),l=normalize(vec3(-.35,.75,.6)),h=normalize(normalize(-P)+l);
  float nl=dot(n,l),along=dot(t,h),front=clamp(.25+.9*nl,0.,1.),open=clamp(dot(base,vec3(.3333))/mean,.35,1.6);
  vec3 light=mix(vec3(1.,.98,.95),base/max(max(base.r,base.g),max(base.b,1e-4)),.35)*gleam*own;
  return base*(.50+.62*clamp(.5+.5*nl,0.,1.))+front*open*(.55*(1.-.7*curl)*base*streak(t,n,h,.12+.2*r,5.)
    +light*(.05*(1.-curl)*streak(t,n,h,-.10+.14*r,35.)+.10*(1.+.8*curl)*pow(.5+r,3.)*sqrt(max(0.,1.-along*along))));
}`;
const CLAY="vec3(.353,.262,.195)";
// how: 0 in its colours, 1 plain, 2 by whether a view saw it.
const say=`
vec3 shown(vec3 base,vec3 N,vec3 T,vec3 P,float r,float seen,float own) {
  if(how>1.5) return seen>.5 ? vec3(.0024,.2122,.1812) : vec3(.7758,.3613,.0782);
  vec3 c=how>.5 ? ${CLAY}*clamp(.35+.65*dot(base,vec3(.3333))/mean,.45,1.5) : base;
  return lit(c,N,T,P,r,own);
}`;
const shellVertex=`
attribute vec3 along; attribute float seen; varying vec3 vN,vT,vP; varying vec2 vUv; varying float vSeen;
void main() {
  vec4 p=modelViewMatrix*vec4(position,1.);vP=p.xyz;vN=(modelViewMatrix*vec4(normal,0.)).xyz;vT=(modelViewMatrix*vec4(along,0.)).xyz;
  vUv=uv;vSeen=seen;gl_Position=projectionMatrix*p;
}`;
const shellFragment=`
uniform sampler2D map; uniform float how; varying vec3 vN,vT,vP; varying vec2 vUv; varying float vSeen;${shine}${say}
void main() {
  gl_FragColor=vec4(shown(texture2D(map,vUv).rgb,vN,vT,vP,-.1,vSeen,0.),1.);
  #include <colorspace_fragment>
}`;
// A strand is a ribbon that faces the viewer: as wide as a small lock, and never thinner than a pixel. One copy of a four-cornered piece a joint,
// from that joint to the next (a, b); where a strand ends, the piece is put out of sight. It is drawn a little nearer than it is, or the shell it
// lies on would cut it to pieces.
const strandVertex=`
attribute vec3 a,b; attribute vec4 inkA,inkB,normA,normB,wayA,wayB; attribute float seenA;
uniform vec2 size; uniform float wide,lift; varying vec3 vN,vT,vP; varying vec4 vInk; varying float vR,vSeen;
void main() {
  if(normB.w<.5) {gl_Position=vec4(2.,2.,2.,1.);return;}
  float e=position.y;vec4 p=modelViewMatrix*vec4(mix(a,b,e),1.);
  vT=(modelViewMatrix*vec4(mix(wayA.xyz,wayB.xyz,e),0.)).xyz;vN=(modelViewMatrix*vec4(mix(normA.xyz,normB.xyz,e),0.)).xyz;
  vP=p.xyz;vInk=mix(inkA,inkB,e);vR=.5*wayA.w;vSeen=seenA;
  vec4 q=projectionMatrix*p,far=projectionMatrix*(p+vec4(normalize(vT)*wide,0.));
  vec2 d=(far.xy/far.w-q.xy/q.w)*size;d=length(d)>1e-5 ? normalize(d) : vec2(0.,1.);
  p.z+=lift;q=projectionMatrix*p;
  float thick=max(wide*projectionMatrix[1][1]*size.y/q.w,1.15);        // in pixels, across
  q.xy+=vec2(-d.y,d.x)*position.x*thick/size*q.w;gl_Position=q;
}`;
const strandFragment=`
uniform float how; varying vec3 vN,vT,vP; varying vec4 vInk; varying float vR,vSeen;${shine}${say}
void main() {
  if(vInk.a<.06) discard;
  gl_FragColor=vec4(shown(vInk.rgb,vN,vT,vP,vR,vSeen,1.),vInk.a);
  #include <colorspace_fragment>
}`;

/** The hair's mesh, its strands on it, in the page's three.js `T`: {mesh, show(id), resize(width,height in pixels)}. paint: the shell's picture as a texture. */
export function hairOf(T,hair,strands,paint,unit,owned) {
  const {along,normals,tangents,first}=comb(hair,strands,unit),shape=new T.BufferGeometry();
  for(const [name,data,size] of [["position",hair.positions,3],["normal",hair.normals,3],["uv",hair.uvs,2],["along",along,3],["seen",Float32Array.from(hair.observed),1]])
    shape.setAttribute(name,new T.BufferAttribute(data,size));
  shape.setIndex(new T.BufferAttribute(hair.indices,1));
  shape.computeBoundingSphere();
  const both={mean:{value:.05},gleam:{value:Math.min(1,Math.max(.5,(hair.shine ?? 0)/.018))},curl:{value:Math.min(1,1.6*(hair.curl||0))},how:{value:0}};
  const look=new T.ShaderMaterial({vertexShader:shellVertex,fragmentShader:shellFragment,uniforms:{...both,map:{value:paint}},side:T.DoubleSide,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-8});             // where hair and scalp all but touch, the hair is in front
  const mesh=new T.Mesh(shape,look),size={value:new T.Vector2(1,1)};owned.push(shape,look);
  const m=strands ? strands.positions.length/3 : 0;
  if(m>1) {
    const ink=new Uint16Array(4*m),norm=new Int8Array(4*m),way=new Int8Array(4*m);let sum=0,w=0,r=0;
    for(let i=0;i<m;i++) {
      if(first[i]) r=((i*2654435761>>>0)%255)-127;
      for(let k=0;k<4;k++) ink[4*i+k]=65535*strands.colors[4*i+k];
      for(let k=0;k<3;k++) {norm[4*i+k]=Math.round(127*normals[3*i+k]);way[4*i+k]=Math.round(127*tangents[3*i+k]);sum+=strands.colors[4*i+k]*strands.colors[4*i+3];w+=strands.colors[4*i+3];}
      norm[4*i+3]=first[i] ? 0 : 127;way[4*i+3]=r;
    }
    both.mean.value=Math.max(.002,sum/(w||1));
    const piece=new T.InstancedBufferGeometry(),pair=(data,size,a,b,even)=>{
      const all=new T.InstancedInterleavedBuffer(data,size,1);piece.setAttribute(a,new T.InterleavedBufferAttribute(all,size,0,even));if(b) piece.setAttribute(b,new T.InterleavedBufferAttribute(all,size,size,even));};
    piece.setAttribute("position",new T.BufferAttribute(new Float32Array([-1,0,0, 1,0,0, -1,1,0, 1,1,0]),3));
    piece.setIndex([0,1,2,2,1,3]);
    pair(strands.positions,3,"a","b",false);pair(ink,4,"inkA","inkB",true);pair(norm,4,"normA","normB",true);pair(way,4,"wayA","wayB",true);pair(Uint8Array.from(strands.observed),1,"seenA",null,false);
    piece.instanceCount=m-1;piece.boundingSphere=shape.boundingSphere;
    const thread=new T.ShaderMaterial({vertexShader:strandVertex,fragmentShader:strandFragment,transparent:true,side:T.DoubleSide,
      uniforms:{...both,size,wide:{value:.028*unit},lift:{value:.13*unit}}});
    const lines=new T.Mesh(piece,thread);lines.renderOrder=1;mesh.add(lines);owned.push(piece,thread);
  }
  return {mesh,show:id=>{both.how.value=["color","clay","coverage"].indexOf(id);},resize:(w,h)=>size.value.set(w,h)};
}
