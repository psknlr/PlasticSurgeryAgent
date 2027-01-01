// The skin beside the face: ears, temples, jaw and neck as they were filmed, in one picture for the whole head. The corners of the
// head carry soft tones that all the views agree on (sides.js); what is finer than those comes from the view that sees a
// place best. Where none does, the tone goes on with the grain of this face's skin. Pure, on typed arrays.
import {lens,place,depthMap} from "./hair.js?v=front1";
import {head,skin,ease,mix,clamp} from "./head.js?v=front1";
import {ZONE,OFF,cast,deepIn,placed,usual} from "./sides.js?v=front1";

const TAU=2*Math.PI, AXIS=-5.7, PAD=6;
// Centimetres a texel: of the skin, of an ear as seen from its side, and of what is hidden in its folds and behind it.
const FINE=.026, EAR=.0155, BACK=.05;
const SIDE=125*Math.PI/180, TOP=8, LOW=-13.2, LOOSE=3;  // where the skin is drawn finely: so far round from the front, and between these heights

let plan=null;
/** How the head's surface lies in its picture, made once: {width, height, uvs (texture units), from (the head's corner that a drawn one
 * is), triangles, charts: [{x,y,w,h,texel}], chart (of each triangle)}. Seams double corners; the first ones are the head's own. */
export function layout() {
  if(plan) return plan;
  const {p,t,n,first}=head(), count=p.length/3;
  // Down the head a place is known by the way along the skin, not by its height: under the jaw the skin runs level.
  const A=180,B=640,y0=17,dy=.052, way=new Float32Array((A+1)*B);
  for(let a=0;a<=A;a++) {
    const turn=a/A*Math.PI,s=Math.sin(turn),c=Math.cos(turn);let r=null,sum=0;
    for(let b=0;b<B;b++) {
      const y=y0-b*dy;let far=13;
      for(let k=0;k<40;k++) {const d=skin(far*s,y,AXIS+far*c);if(d<.004 || far<.3) break;far-=Math.min(.6,.6*d);}
      far=Math.max(far,.3);
      if(r!==null) sum+=Math.min(1.2,Math.hypot(far-r,dy));
      r=far;way[a*B+b]=sum;
    }
  }
  // Side by side the ways should run level: each starts where the skin is TOP high.
  const at=(turn,y)=>{
    const a=Math.min(A-.001,Math.abs(turn)/Math.PI*A),b=clamp((y0-y)/dy,0,B-1.001),i=a|0,j=b|0,f=a-i,g=b-j,w=(i,j)=>way[i*B+j];
    return (1-f)*((1-g)*w(i,j)+g*w(i,j+1))+f*((1-g)*w(i+1,j)+g*w(i+1,j+1));
  };
  const round=turn=>{const a=Math.abs(turn),l=Math.min(a,SIDE)+Math.max(0,a-SIDE)/LOOSE;return Math.sign(turn)*8.3*l;};
  const down=(turn,y)=>{const top=at(turn,TOP),end=at(turn,LOW),v=at(turn,y);return v<top ? (v-top)/LOOSE : v>end ? end-top+(v-end)/LOOSE : v-top;};
  const plane=new Float32Array(2*count), turn=new Float32Array(first);
  for(let i=0;i<first;i++) {turn[i]=Math.atan2(p[3*i],p[3*i+2]-AXIS);plane[2*i]=round(turn[i]);plane[2*i+1]=down(turn[i],p[3*i+1]);}
  // An ear is drawn as it is seen from straight beside it.
  for(let i=first;i<count;i++) {const c=p[3*i+2]+5.6-.16*(p[3*i+1]-1);plane[2*i]=c;plane[2*i+1]=-(p[3*i+1]-1-.1*c);}
  const half=(count-first)/2, kind=new Uint8Array(t.length/3), tops=[0,1].map(()=>new Float32Array(200*200).fill(-Infinity));
  const samples=[[1/3,1/3,1/3],[.7,.15,.15],[.15,.7,.15],[.15,.15,.7]], out=i=>Math.abs(p[3*i]);
  const spot=(q,[a,b,c])=>{const v=k=>a*plane[2*t[q]+k]+b*plane[2*t[q+1]+k]+c*plane[2*t[q+2]+k];return [Math.floor((v(0)+4)/.045),Math.floor((v(1)+4.5)/.045),a*out(t[q])+b*out(t[q+1])+c*out(t[q+2])];};
  for(const pass of [0,1]) for(let q=0;q<t.length;q+=3) {
    if(t[q]<first) continue;
    const side=t[q]<first+half ? 0 : 1, top=tops[side];
    if(!pass) {for(const s of samples) {const [x,y,d]=spot(q,s),o=y*200+x;if(d>top[o]) top[o]=d;}continue;}
    const faces=[0,1,2].reduce((s,k)=>s+Math.sign(p[3*t[q+k]])*n[3*t[q+k]],0)/3;let clear=0;
    for(const s of samples) {const [x,y,d]=spot(q,s);let most=-Infinity;for(let b=-1;b<=1;b++) for(let a=-1;a<=1;a++) most=Math.max(most,top[(y+b)*200+x+a]);if(d>most-.16) clear++;}
    kind[q/3]=1+2*side+(faces>.08 && clear>=2 ? 0 : 1);
  }
  // Each kind of triangle gets a part of the picture. A corner that two kinds share, or that lies on both ends of the seam behind, is doubled.
  const from=Array.from({length:count},(_,i)=>i), uv=Array.from(plane), own=new Int8Array(count).fill(-1), twins=new Map(), T=new Uint32Array(t.length);
  const twin=(i,k,u)=>{const key=i*16+k;if(!twins.has(key)) {twins.set(key,from.length);from.push(i);uv.push(u,plane[2*i+1]);}return twins.get(key);};
  for(let q=0;q<t.length;q+=3) {
    const k=kind[q/3], back=!k && Math.max(turn[t[q]],turn[t[q+1]],turn[t[q+2]])-Math.min(turn[t[q]],turn[t[q+1]],turn[t[q+2]])>Math.PI;
    for(let a=0;a<3;a++) {
      const i=t[q+a];
      if(back && turn[i]<0) {T[q+a]=twin(i,8,round(Math.PI)+Math.min(3,round(Math.PI)+plane[2*i]));continue;}
      if(own[i]<0) own[i]=k;
      T[q+a]=own[i]===k ? i : twin(i,k,plane[2*i]);
    }
  }
  const box=Array.from({length:5},()=>[Infinity,Infinity,-Infinity,-Infinity]);
  for(let q=0;q<T.length;q++) {const b=box[kind[q/3|0]],u=uv[2*T[q]],v=uv[2*T[q]+1];b[0]=Math.min(b[0],u);b[1]=Math.min(b[1],v);b[2]=Math.max(b[2],u);b[3]=Math.max(b[3],v);}
  const charts=box.map((b,k)=>{const texel=k ? k%2 ? EAR : BACK : FINE;return {texel,w:Math.ceil((b[2]-b[0])/texel)+2*PAD,h:Math.ceil((b[3]-b[1])/texel)+2*PAD,box:b};});
  const [S,l,lb,r,rb]=charts;
  Object.assign(S,{x:0,y:0});Object.assign(l,{x:S.w,y:0});Object.assign(r,{x:S.w,y:l.h});
  Object.assign(lb,{x:S.w+Math.max(l.w,r.w),y:0});Object.assign(rb,{x:lb.x,y:lb.h});
  const width=Math.ceil(Math.max(lb.x+lb.w,rb.x+rb.w)/16)*16, height=Math.ceil(Math.max(S.h,r.y+r.h,rb.y+rb.h)/16)*16;
  const uvs=new Float32Array(uv.length), seen=new Int8Array(from.length).fill(-1);
  for(let q=0;q<T.length;q++) {
    const i=T[q];if(seen[i]>=0) continue;
    const c=charts[kind[q/3|0]];seen[i]=1;
    uvs[2*i]=(c.x+PAD+(uv[2*i]-c.box[0])/c.texel)/width;uvs[2*i+1]=(c.y+PAD+(uv[2*i+1]-c.box[1])/c.texel)/height;
  }
  return plan={width,height,uvs,from:Uint32Array.from(from),triangles:T,charts,chart:kind,own:count};
}

// The mean of what is known round every texel, a wide soft one, at a quarter of the size. a: 4 numbers each, the last the weight.
function soft(a,w,h,radius) {
  let from=a.slice(),to=new Float32Array(a.length);
  const row=4*w;
  for(let pass=0;pass<2;pass++) {
    for(let y=0;y<h;y++) for(let c=0;c<4;c++) {
      let s=0;const o=y*row+c;for(let x=0;x<Math.min(radius,w);x++) s+=from[o+4*x];
      for(let x=0;x<w;x++) {if(x+radius<w) s+=from[o+4*(x+radius)];if(x>radius) s-=from[o+4*(x-radius-1)];to[o+4*x]=s;}
    }
    [from,to]=[to,from];
    for(let k=0;k<row;k++) {
      let s=0;for(let y=0;y<Math.min(radius,h);y++) s+=from[y*row+k];
      for(let y=0;y<h;y++) {if(y+radius<h) s+=from[(y+radius)*row+k];if(y>radius) s-=from[(y-radius-1)*row+k];to[y*row+k]=s;}
    }
    [from,to]=[to,from];
  }
  return from;
}
const raster=(ax,ay,bx,by,cx,cy,w,h,visit)=>{
  const det=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay);if(Math.abs(det)<1e-9) return;
  const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx))),x1=Math.min(w-1,Math.floor(Math.max(ax,bx,cx))),y0=Math.max(0,Math.ceil(Math.min(ay,by,cy))),y1=Math.min(h-1,Math.floor(Math.max(ay,by,cy)));
  for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
    const v=((x-ax)*(cy-ay)-(y-ay)*(cx-ax))/det,e=((y-ay)*(bx-ax)-(x-ax)*(by-ay))/det;
    if(v>=-1e-5 && e>=-1e-5 && v+e<=1.00001) visit(y*w+x,1-v-e,v,e);
  }
};

const WANTED=[[-86,0],[-74,0],[-60,0],[-46,0],[-32,0],[-16,0],[0,0],[16,0],[32,0],[46,0],[60,0],[74,0],[86,0],[0,18],[0,-18],[-40,14],[40,14],[-60,12],[60,12]];
/** Which of the views to take the skin from: for each wanted direction the nearest, larger pictures first. */
export function choose(views) {
  const out=new Set();
  for(const [yaw,pitch] of WANTED) {
    let best=null,least=16;
    for(const v of views) {const s=Math.hypot(v.yaw-yaw,v.pitch-pitch)+(v.light ? 0 : 4);if(s<least) {least=s;best=v;}}
    if(best) out.add(best);
  }
  return [...out];
}

const SHARP=4, LEAST=.26;
/** Paints the head. bust: makeBust's, finished (its corners' tones in `colors`, 0 to 1, `cover`: how much of a corner hair hides); face, solids:
 * {positions,triangles}, which may stand before it; grain: head.js's {pixels,size,span} with `LEVEL` the grey that changes nothing.
 * Resolves to {pixels (RGBA), width, height, seen: the share of the ears, and of the skin beside the face, that was filmed}. */
export function paintSides(views,bust,face,solids,u,grain,LEVEL) {
  const L=layout(), {width:W,height:H,uvs,from,triangles:T,charts,chart}=L, {positions:p,normals:N,colors,all,first}=bust, size=W*H;
  const kept=new Uint8Array(all.length/3);
  for(let q=0;q<all.length;q+=3) kept[q/3]=bust.drop?.[all[q]] || bust.drop?.[all[q+1]] || bust.drop?.[all[q+2]] ? 0 : 1;
  const base=new Float32Array(4*size), sum=new Float32Array(4*size), X=i=>uvs[2*i]*W-.5,Y=i=>uvs[2*i+1]*H-.5;
  // The tones of the corners, and the grain over them.
  const {size:G,span,pixels:tile}=grain, fold=v=>{v=Math.abs(v)%2;return v>1 ? 2-v : v;};
  const grit=new Float32Array(size).fill(1);
  for(let q=0;q<T.length;q+=3) {
    if(!kept[q/3]) continue;
    const [a,b,c]=[T[q],T[q+1],T[q+2]],[i,j,k]=[from[a],from[b],from[c]],g=bust.uvs;
    raster(X(a),Y(a),X(b),Y(b),X(c),Y(c),W,H,(o,s,v,e)=>{
      for(let r=0;r<3;r++) base[4*o+r]=255*(s*colors[3*i+r]+v*colors[3*j+r]+e*colors[3*k+r]);base[4*o+3]=1;
      const x=Math.min(G-1,G*fold((s*g[2*i]+v*g[2*j]+e*g[2*k])/span)|0),y=Math.min(G-1,G*fold((s*g[2*i+1]+v*g[2*j+1]+e*g[2*k+1])/span)|0);
      grit[o]=tile[4*(y*G+x)]/LEVEL;
    });
  }
  // A quarter of the size, part by part: tones compared there are wider than the corners are apart.
  const small=charts.map(({x,y,w,h,texel},k)=>{
    const sw=Math.ceil(w/4),sh=Math.ceil(h/4);return {x,y,w,h,sw,sh,r:Math.max(1,Math.round((k ? .13 : .30)/texel/4))};});
  const reduce=(a,{x,y,w,h,sw,sh})=>{
    const out=new Float32Array(4*sw*sh);
    for(let b=0;b<h;b++) for(let c=0;c<w;c++) {const o=4*((y+b)*W+x+c),m=a[o+3];if(!(m>0)) continue;const s=4*((b>>2)*sw+(c>>2));for(let r=0;r<3;r++) out[s+r]+=m*a[o+r];out[s+3]+=m;}
    return out;
  };
  const one=new Float32Array(4*size), cover=bust.cover, plain=head().p;
  // An ear whose shape was not found is not where the pictures show one: neither it nor the skin round it is read from them.
  const half=(p.length/3-first)/2, lost=[0,1].map(k=>{for(let i=first+k*half;i<first+(k+1)*half;i++) if(bust.seen[i]>0) return false;return true;});
  const where=placed(bust), deep=Uint8Array.from({length:p.length/3-first},(_,k)=>deepIn(first+k) ? 1 : 0);
  const open=Float32Array.from({length:p.length/3},(_,i)=>{
    const side=i<first ? plain[3*i]>0 ? 0 : 1 : i<first+half ? 0 : 1;
    if(lost[side] && (i>=first || ZONE(plain[3*i],plain[3*i+1],plain[3*i+2]))) return 0;
    if(i>=first) return 1;
    return where[i]*(cover ? 1-ease(.1,.6,cover[i]) : 1);
  });
  const chosen=choose(views);let worked=0;
  for(const v of chosen) {
    const c=lens(v), near=v.fine||v.picture, C=lens({cam:v.cam,picture:near}), big=v.light, B=big && lens({cam:v.cam,picture:big}), eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    const w=near.width,h=near.height,d=near.data, own=depthMap(C,p,all,w,h,1).data, over=new Float32Array(w*h).fill(Infinity), skinOnly=depthMap(C,p,bust.skinTriangles,w,h,1).data;
    for(const m of [face,...solids]) {const z=depthMap(C,m.positions,m.triangles,w,h,1).data;for(let i=0;i<z.length;i++) if(z[i]<over[i]) over[i]=z[i];}
    // Where skin may be read: not at the outline of the head, where the room shines in, nor beside an ear, which is never found to a hair.
    const cm=C.g*u/C.d, rim=Math.max(1,Math.round(.12*cm)), by=Math.max(1,Math.round(.3*cm)), M=v.mask,mw=v.picture.width,mh=v.picture.height,mk=v.picture.scale/near.scale;
    const hairy=(x,y)=>{const a=Math.round((x+.5)*mk-.5),b=Math.round((y+.5)*mk-.5);if(a<2||b<2||a>=mw-2||b>=mh-2) return 255;const o=b*mw+a;return Math.max(M[o],M[o-2],M[o+2],M[o-2*mw],M[o+2*mw]);};
    const dot=(i,x,y,z)=>{const a=eye[0]-x,b=eye[1]-y,e=eye[2]-z;return (a*N[3*i]+b*N[3*i+1]+e*N[3*i+2])/Math.hypot(a,b,e);};
    // A collar, or what is behind, has another cast than the face's skin.
    const Q=v.picture, face3=depthMap(c,face.positions,face.triangles,mw,mh,1).data, tone=usual(Q,i=>face3[i]<Infinity && M[i]<40), c2=[0,0];
    // And short hair that the mask missed is far darker than even the shaded part of the face, or than the folds of an ear.
    const bright=k=>.3*Q.data[k]+.59*Q.data[k+1]+.11*Q.data[k+2], few=[];for(let i=0;i<mw*mh;i+=7) if(face3[i]<Infinity && M[i]<40) few.push(bright(4*i));
    const shade=few.length>100 ? few.sort((a,b)=>a-b)[Math.floor(.25*few.length)] : 0;
    const strange=(x,y)=>{const a=Math.round((x+.5)*mk-.5),b=Math.round((y+.5)*mk-.5);cast(Q.data,4*(b*mw+a),c2);
      let dark=0;if(shade && a>3 && b>3 && a<mw-4 && b<mh-4) {let s=0;for(let j=-4;j<=4;j+=4) for(let i=-4;i<=4;i+=4) s+=bright(4*((b+j)*mw+a+i));dark=ear0 ? ease(.5,.36,s/9/shade) : ease(.68,.48,s/9/shade);}
      return Math.max(dark,tone ? Math.max(ease(.7*OFF,OFF,Math.hypot(c2[0]-tone[0],c2[1]-tone[1])),ease(.015,.03,tone[0]-c2[0]),ease(.035,.06,tone[0]-tone[1]-c2[0]+c2[1])) : 0);};let ear0=false;
    one.fill(0);const at=[0,0,0],far=[0,0,0];let any=0;
    for(let q=0;q<T.length;q+=3) {
      if(!kept[q/3]) continue;
      const [a,b,e]=[T[q],T[q+1],T[q+2]],[i,j,k]=[from[a],from[b],from[e]], f=[i,j,k].map(m=>dot(m,p[3*m],p[3*m+1],p[3*m+2]));
      if(Math.max(...f)<LEAST) continue;
      const ear=i>=first;ear0=ear && deep[i-first];const bare=[open[i],open[j],open[k]];if(!(Math.max(...bare)>0)) continue;
      const slack=(ear ? .14 : .3)*u;
      raster(X(a),Y(a),X(b),Y(b),X(e),Y(e),W,H,(o,s,g,m)=>{
        const cos=s*f[0]+g*f[1]+m*f[2];if(cos<LEAST) return;
        const x=s*p[3*i]+g*p[3*j]+m*p[3*k],y=s*p[3*i+1]+g*p[3*j+1]+m*p[3*k+1],z=s*p[3*i+2]+g*p[3*j+2]+m*p[3*k+2];
        place(C,x,y,z,at);const px=at[0],py=at[1],ix=px|0,iy=py|0,n=iy*w+ix;
        if(!(px>rim+1 && py>rim+1 && ix<w-rim-2 && iy<h-rim-2)) return;
        if(at[2]>own[n]+slack || over[n]<at[2]-.02*u && over[n]<own[n]) {if(!(over[n]>at[2]-.25*u && at[2]<=own[n]+slack)) return;}
        if(own[n-rim]===Infinity || own[n+rim]===Infinity || own[n-rim*w]===Infinity || own[n+rim*w]===Infinity) return;
        if(!ear) for(const z of [n-by,n+by,n-by*w,n+by*w]) if(own[z]<skinOnly[z]-.1*u) return;
        const hair=hairy(px,py);if(hair>(ear ? 120 : 70)) return;
        const odd=strange(px,py);if(odd>.99) return;
        const fx=px-ix,fy=py-iy,r=4*w,A=4*n,k0=(1-fy)*(1-fx),k1=(1-fy)*fx,k2=fy*(1-fx),k3=fy*fx,get=q=>k0*d[A+q]+k1*d[A+4+q]+k2*d[A+r+q]+k3*d[A+r+4+q];
        const R=get(0),K=get(1),V=get(2);let sharp=1;
        if(big) {
          place(B,x,y,z,far);const X=far[0]|0,Y=far[1]|0;
          if(X>0&&Y>0&&X<big.width-1&&Y<big.height-1) {
            const l=big.luma,O=Y*big.width+X,a=far[0]-X,b=far[1]-Y,fine=(1-b)*((1-a)*l[O]+a*l[O+1])+b*((1-a)*l[O+big.width]+a*l[O+big.width+1]);
            sharp=clamp((fine+3)/(.299*R+.587*K+.114*V+3),.5,2);}
        }
        const weight=cos**3*(s*bare[0]+g*bare[1]+m*bare[2])*(1-.9*ease(232,252,Math.max(R,K,V)*sharp))*(1-odd)*(1-.8*ease(20,70,hair));
        one[4*o]=R*sharp;one[4*o+1]=K*sharp;one[4*o+2]=V*sharp;one[4*o+3]=weight;any++;
      });
    }
    if(!any) continue;
    worked++;
    // What this view shows, brought to the tones that all of them agree on, place by place.
    for(const s of small) {
      const a=reduce(one,s),b=new Float32Array(a.length);
      for(let y=0;y<s.h;y++) for(let x=0;x<s.w;x++) {const o=4*((s.y+y)*W+s.x+x),m=one[o+3];if(!(m>0)) continue;const z=4*((y>>2)*s.sw+(x>>2));for(let r=0;r<3;r++) b[z+r]+=m*base[o+r];b[z+3]+=m;}
      const lows=soft(a,s.sw,s.sh,s.r),want=soft(b,s.sw,s.sh,s.r), rate=new Float32Array(3*s.sw*s.sh);
      for(let i=0;i<s.sw*s.sh;i++) if(lows[4*i+3]>1e-4) for(let r=0;r<3;r++) rate[3*i+r]=clamp((want[4*i+r]/want[4*i+3]+3)/(lows[4*i+r]/lows[4*i+3]+3),.3,3.5);
      for(let y=0;y<s.h;y++) for(let x=0;x<s.w;x++) {
        const o=4*((s.y+y)*W+s.x+x);if(!(one[o+3]>0)) continue;
        const cx=clamp((x+.5)/4-.5,0,s.sw-1.001),cy=clamp((y+.5)/4-.5,0,s.sh-1.001),ix=cx|0,iy=cy|0,fx=cx-ix,fy=cy-iy,i=3*(iy*s.sw+ix),n=3*s.sw,g=[0,0,0];
        for(let r=0;r<3;r++) {const q=(a,b)=>a>0 ? b>0 ? 0 : 1 : 2, A=rate[i+r]||1,B=rate[i+3+r]||A,C=rate[i+n+r]||A,D=rate[i+n+3+r]||C;g[r]=(1-fy)*((1-fx)*A+fx*B)+fy*((1-fx)*C+fx*D);}
        const k=one[o+3]**SHARP;
        for(let r=0;r<3;r++) sum[o+r]+=k*g[r]*one[o+r];sum[o+3]+=k;
      }
    }
  }
  // Together. What only a slanting view saw gives way softly to the plain tone.
  const pixels=new Uint8ClampedArray(4*size), known=new Uint8Array(size);let ears=0,ear1=0,beside=0,side1=0;
  const sure=new Float32Array(size);for(let o=0;o<size;o++) sure[o]=sum[4*o+3]>0 ? ease(.0000005,.0002,sum[4*o+3]) : 0;
  const edge=erode(sure,W,H,5);
  for(let o=0;o<size;o++) {
    if(!(base[4*o+3]>0)) continue;
    const a=edge[o],g=grit[o];known[o]=1;
    for(let r=0;r<3;r++) {const plain=base[4*o+r]*g;pixels[4*o+r]=a>0 ? mix(plain,clamp(sum[4*o+r]/sum[4*o+3],.3*base[4*o+r],2.4*base[4*o+r]+8),a) : plain;}
    pixels[4*o+3]=255;
    if(o%W>=charts[0].w) {ears++;ear1+=a;} else {beside++;side1+=a;}
  }
  spill(pixels,known,W,H);
  return {pixels,width:W,height:H,layout:L,views:worked,seen:{ears:ears ? ear1/ears : 0,beside:beside ? side1/beside : 0}};
}
// Softly smaller than what is known, so that it has no hard end.
function erode(a,w,h,r) {
  const pass=(a,step,n,m,jump)=>{const out=new Float32Array(a.length);
    for(let y=0;y<m;y++) {let s=0;const o=y*jump;for(let x=0;x<r;x++) s+=a[o+x*step];for(let x=0;x<n;x++) {if(x+r<n) s+=a[o+(x+r)*step];if(x>r) s-=a[o+(x-r-1)*step];out[o+x*step]=s/(2*r+1);}}return out;};
  const b=pass(pass(a,1,w,h,w),w,h,w,1);
  return b.map((v,i)=>Math.min(a[i],ease(.5,1,v)));
}
// Colours run on over the borders of the parts, so that none shows when the picture is drawn small.
function spill(pixels,known,w,h) {
  let front=[];
  for(let o=0;o<known.length;o++) if(known[o]) {const x=o%w;if(x && !known[o-1] || x<w-1 && !known[o+1] || o>=w && !known[o-w] || o<w*(h-1) && !known[o+w]) front.push(o);}
  for(let r=0;r<12;r++) {
    const next=[];
    for(const o of front) {const x=o%w;for(const n of [x ? o-1 : -1,x<w-1 ? o+1 : -1,o-w,o+w<known.length ? o+w : -1]) if(n>=0 && !known[n]) {known[n]=1;pixels.copyWithin(4*n,4*o,4*o+4);next.push(n);}}
    front=next;
  }
  for(let o=0;o<known.length;o++) if(!known[o]) {pixels[4*o]=120;pixels[4*o+1]=95;pixels[4*o+2]=82;pixels[4*o+3]=255;}
}

/** What wholeHead asks for last. */
export const paintSkin=views=>(bust,face,solids,u,grain,level)=>views.length<8 ? null : paintSides(views,bust,face,solids,u,grain,level);
