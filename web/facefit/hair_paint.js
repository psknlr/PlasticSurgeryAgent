// The hair's colours: one picture over the whole shell, from every view that sees a place, going over softly into strands
// drawn in the same colours where no view looked. Runs on typed arrays, on the device.
import {unpack} from "./compact.js?v=real1";
import {lens,place,spread,facing,SKULL} from "./hair.js?v=real1";

const clamp=(v,a,b)=>v<a?a:v>b?b:v, ease=(a,b,v)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
const TEXEL=.036, COARSE=.065, WIDTH=2048, TALL=1400, TALLEST=2048, PAD=3;      // cm; the picture's size in texels
const BLEND=6;                                        // corners (about 3 cm) over which what was filmed goes over into what is drawn
const lum=(a,o)=>.3*a[o]+.59*a[o+1]+.11*a[o+2];

function rings(n,t) {
  const start=new Uint32Array(n+1);
  for(const i of t) start[i+1]+=2;
  for(let i=0;i<n;i++) start[i+1]+=start[i];
  const fill=start.slice(),index=new Uint32Array(2*t.length);
  for(let q=0;q<t.length;q+=3) for(let a=0;a<3;a++) {index[fill[t[q+a]]++]=t[q+(a+1)%3];index[fill[t[q+a]]++]=t[q+(a+2)%3];}
  return {start,index};
}
const soften=(a,ch,{start,index},rounds)=>{
  for(let r=0;r<rounds;r++) {
    const next=a.slice();
    for(let i=0;i<start.length-1;i++) for(let c=0;c<ch;c++) {let s=a[ch*i+c],m=1;for(let k=start[i];k<start[i+1];k++) {s+=a[ch*index[k]+c];m++;}next[ch*i+c]=s/m;}
    a=next;
  }
  return a;
};
/** How many corners each corner is from the nearest one that passes `test`; `far` where none is reached. */
function steps(n,{start,index},test,far=255) {
  const d=new Uint8Array(n).fill(far);let front=[];
  for(let i=0;i<n;i++) if(test(i)) {d[i]=0;front.push(i);}
  for(let k=1;front.length && k<far;k++) {
    const next=[];for(const i of front) for(let a=start[i];a<start[i+1];a++) {const j=index[a];if(d[j]===far && test(j)===false) {d[j]=k;next.push(j);}}
    front=next;
  }
  return d;
}

// ---- strands where nothing was filmed ------------------------------------------------------------------------------------
const hash=(a,b,c)=>{let h=Math.imul(a,374761393)^Math.imul(b,668265263)^Math.imul(c,1274126177);h=Math.imul(h^h>>>13,1103515245);return ((h^h>>>16)>>>0)/2147483648-1;};
const WHORL=[.10,.80,-.59];                             // where hair turns out from, seen from the middle of the skull
const AXIS=(()=>{const [x,y,z]=WHORL,l=Math.hypot(x,y,z);return {tilt:Math.acos(y/l),x:-z/Math.hypot(x,z),z:x/Math.hypot(x,z)};})();
/** Where a point lies in the fall of the hair: [turn round the head (radians), cm along the strand, cm from the axis the
 * strands turn round]. Strands leave the whorl in all directions and hang straight down further below, so neither a line
 * down the middle nor rings can show. */
export function fall(x,y,z,out) {
  x-=SKULL.centre[0];y-=SKULL.centre[1];z-=SKULL.centre[2];
  const r=Math.hypot(x,y,z)||1;
  // The whorl is turned up to the top, the more so the nearer it is.
  const w=(x*WHORL[0]+y*WHORL[1]+z*WHORL[2])/r, by=AXIS.tilt*ease(-.35,.75,w), c=Math.cos(by),s=Math.sin(by), {x:ax,z:az}=AXIS;
  const d=(x*ax+z*az)*(1-c), px=x*c-az*y*s+ax*d, py=y*c+(az*x-ax*z)*s, pz=z*c+ax*y*s+az*d, hang=ease(2,-4,y);
  out[0]=Math.atan2(px,pz);out[2]=Math.max(.05,Math.hypot(px,pz));
  out[1]=(1-hang)*11*Math.acos(clamp(py/r,-1,1))+hang*(5.5*Math.PI-y);
  return out;
}
/** How much lighter or darker the strands are at a point of `fall`, about -1 to 1. */
export function strand([turn,along,round]) {
  let sum=0;
  // Fine hairs, locks and tresses. The number of each round the head grows with the head's width in whole doublings, and
  // one doubling goes over into the next, so that their width stays about the same everywhere.
  for(const [wide,long,much] of [[.11,1.8,.55],[.28,3.6,.36],[.9,8,.20]]) {
    const level=Math.log2(Math.max(4,2*Math.PI*round/wide)), low=Math.floor(level), f=ease(.2,.8,level-low);
    for(const [l,share] of [[low,1-f],[low+1,f]]) {
      if(!share) continue;
      const n=2**l, a=(turn/(2*Math.PI)+.5)*n, i=Math.floor(a), g=ease(0,1,a-i);let v=0;
      for(const [k,w] of [[i,1-g],[i+1,g]]) {
        const q=((k%n)+n)%n, b=along/long+7*hash(q,l,3), j=Math.floor(b), h=ease(0,1,b-j);
        v+=w*((1-h)*hash(q,j,l)+h*hash(q,j+1,l));
      }
      sum+=share*much*v;
    }
  }
  return 1.9*sum;
}

// ---- the hair's own colour -----------------------------------------------------------------------------------------------
// A phone's picture of hair is not its colour. Over it lie a veil (light scattered in the lens, shadows lifted by the phone) and the hair's shine, which has
// the lamp's colour and not the hair's: on black hair both are far stronger than the hair itself, and a mean of it all is gray.
const LINEAR=Float32Array.from({length:256},(_,v)=>(v/=255)<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4), shown=v=>255*(v<=.0031308 ? 12.92*Math.max(0,v) : 1.055*v**(1/2.4)-.055);
const CRISP=1.2;                                      // taken from a picture and laid on the shell, strands lose some of their contrast
const DARK=.9;                                      // how much lighter matt hair is than the darkest quarter of its strands
/** The veil over a view, in linear light: what its darkest places (pupils, nostrils, gaps in the hair) still show. Where the hair has a colour, so have its
 * gaps, and only what is gray in them is veil. */
function veilOf({picture:{data,width,height},mask}) {
  const count=new Uint32Array(1024), sums=new Float64Array(4096), hair=[0,0,0];let n=0;
  for(let y=1;y<height;y+=2) for(let x=1;x<width;x+=2) {
    const i=y*width+x,o=4*i;if(data[o+3]===0) continue;
    const l=4*lum(data,o)|0;count[l]++;n++;for(let c=0;c<3;c++) {const v=LINEAR[data[o+c]];sums[4*l+c]+=v;if(mask[i]>=216 && l<940) hair[c]+=v;}
  }
  const dark=[0,0,0];let m=0;for(let l=0;l<1024 && m<.0015*n;l++) if(count[l]) {m+=count[l];for(let c=0;c<3;c++) dark[c]+=sums[4*l+c];}
  const least=Math.min(...dark)/(m||1), most=Math.max(...dark)/(m||1), gray=Math.min(...hair)/(Math.max(...hair)||1);
  const g=Math.min(gray,.7);return Math.max(0,mixed(Math.min(least,(least-g*most)/(1-g)),.9*least,ease(.45,.7,gray)));
}
const mixed=(a,b,k)=>a+k*(b-a);
/** How the hair's own colour is made up, [r,g,b] with a lightness of 1, and how far it is from gray (0 to 1): from the lightnesses at which it is purest. */
function hueOf(views,veils) {
  const bins=Array.from({length:40},()=>[0,0,0,0]);let all=0;
  views.forEach(({picture:{data,width,height},mask},k)=>{
    for(let i=0;i<width*height;i+=3) {
      if(mask[i]<216) continue;const l=lum(data,4*i);if(l>235) continue;
      const b=bins[Math.min(39,Math.log2(1+l)*5|0)];for(let c=0;c<3;c++) b[c]+=LINEAR[data[4*i+c]]-veils[k];b[3]++;all++;
    }
  });
  const pure=bins.filter(b=>b[3]>.02*all && lum(b,0)>0).map(b=>{const l=lum(b,0);return {hue:[0,1,2].map(c=>Math.max(.02,b[c]/l)),n:b[3]};});
  const far=({hue})=>1-Math.min(...hue)/Math.max(...hue);pure.sort((a,b)=>far(b)-far(a));
  const sum=[0,0,0];let m=1e-9;for(const {hue,n} of pure) {if(m>.35*all) break;for(let c=0;c<3;c++) sum[c]+=n*hue[c];m+=n;}
  const hue=sum.map(v=>v/m);return {hue,far:m>1 ? far({hue}) : 0};
}
/** A place's own colour (linear, no veil any more) from its mean [r,g,b] and its darkest strands' lightness. */
function unshone(r,g,b,dark,{hue,far},out) {
  const l=Math.max(1e-5,.3*r+.59*g+.11*b), matt=Math.min(1,DARK*Math.max(0,dark)/l), k=1+ease(.45,.18,l)*(matt-1);
  // Gray and black hair: shine lies on the strands that catch it, and those beside them stay dark.
  out[0]=r*k;out[1]=g*k;out[2]=b*k;
  const colourful=ease(.3,.55,far);if(!colourful) return out;
  // Hair with a colour: what is not of its colour is shine. r,g,b = a*hue + s.
  let hh=0,h1=0,hm=0,m1=0;[r,g,b].forEach((v,c)=>{hh+=hue[c]**2;h1+=hue[c];hm+=hue[c]*v;m1+=v;});
  const s=clamp((hh*m1-h1*hm)/(3*hh-h1*h1),0,.8*l), a=Math.max(0,(hm-s*h1)/hh);
  for(let c=0;c<3;c++) out[c]+=colourful*(a*hue[c]-out[c]);
  return out;
}

// ---- what the views show ---------------------------------------------------------------------------------------------------
// Each view's own low tones at the corners it sees, [r,g,b,weight]; hair only, a little inside its outline. `pure`: the same as the hair's own colour.
function lowTones(p,from,n,view,camera,cosine,veil,hue) {
  const {picture:{data,width,height},mask}=view, w=width>>2,h=height>>2, raw=new Float32Array(4*w*h), own=new Float32Array(4*n), at=[0,0,0];
  const a=raw, light=new Float32Array(4*w*h), pure=new Float32Array(4*n), least=new Float32Array(4*w*h).fill(9), is=[0,0,0];
  for(let y=1;y<4*h-1;y++) for(let x=1;x<4*w-1;x++) {
    const i=y*width+x;if(mask[i]<216) continue;
    const o=4*((y>>2)*w+(x>>2)), l=lum(data,4*i);
    if(l>235) continue;                               // burnt out: no colour left
    for(let c=0;c<3;c++) {a[o+c]+=data[4*i+c];light[o+c]+=LINEAR[data[4*i+c]]-veil;}a[o+3]++;
    let v=.3*LINEAR[data[4*i]]+.59*LINEAR[data[4*i+1]]+.11*LINEAR[data[4*i+2]]-veil;
    for(let q=0;q<4;q++) if(v<least[o+q]) {const t=least[o+q];least[o+q]=v;v=t;}         // the four darkest of sixteen
  }
  for(let o=0;o<a.length;o+=4) {const m=a[o+3];light[o+3]=m<4 ? 0 : m*(least[o]+least[o+1]+least[o+2]+least[o+3])/4;}
  for(const a of [raw,light]) for(let r=0;r<2;r++) for(const by of [4,4*w]) {
    const b=a.slice();
    for(let i=0;i<a.length;i++) {let s=0;for(let q=-3;q<=3;q++) s+=b[i+q*by]||0;a[i]=s;}
  }
  let shine=0,all=0;
  for(let i=0;i<n;i++) {
    const cos=cosine[from[i]];if(!(cos>.05)) continue;
    place(camera,p[3*i],p[3*i+1],p[3*i+2],at);
    const X=Math.round(at[0]),Y=Math.round(at[1]);if(X<4||Y<4||X>=width-4||Y>=height-4) continue;
    const q=Y*width+X, on=ease(150,235,Math.min(mask[q],mask[q-3],mask[q+3],mask[q-3*width],mask[q+3*width]));
    const o=4*(Math.min(h-1,Y>>2)*w+Math.min(w-1,X>>2));if(!(a[o+3]>200) || !on) continue;
    for(let c=0;c<3;c++) own[4*i+c]=a[o+c]/a[o+3];own[4*i+3]=on*ease(.08,.55,cos)*cos;
    const m=a[o+3];unshone(light[o]/m,light[o+1]/m,light[o+2]/m,light[o+3]/m,hue,is);for(let c=0;c<3;c++) pure[4*i+c]=shown(is[c]);pure[4*i+3]=own[4*i+3];
    shine+=own[4*i+3]*(.3*(light[o]/m-is[0])+.59*(light[o+1]/m-is[1])+.11*(light[o+2]/m-is[2]));all+=own[4*i+3];
  }
  return {own,pure,shine,all};
}
// One tone for every corner. The head turned under the light, so each view has the hair in another shade: a gain for each
// view first, then a mean in which a glint or a mask's mistake counts for little.
function tones(own,n,ring) {
  const gain=own.map(()=>1), sum=new Float32Array(4*n);
  for(let round=0;round<4;round++) {
    const before=sum.slice();sum.fill(0);
    own.forEach((a,k)=>{for(let i=0;i<n;i++) {
      let w=a[4*i+3];if(!w) continue;
      if(round && before[4*i+3]) {const d=Math.log((gain[k]*lum(a,4*i)+3)/(lum(before,4*i)/before[4*i+3]+3));w/=1+(d/.25)**2*(d>0 ? 2 : 1);}
      for(let c=0;c<3;c++) sum[4*i+c]+=w*gain[k]*a[4*i+c];sum[4*i+3]+=w;}});
    own.forEach((a,k)=>{
      let s=0,m=1e-9;
      for(let i=0;i<n;i++) if(a[4*i+3] && sum[4*i+3]) {const w=a[4*i+3];s+=w*Math.log((lum(sum,4*i)/sum[4*i+3]+3)/(gain[k]*lum(a,4*i)+3));m+=w;}
      gain[k]*=Math.exp(clamp(s/m,-.7,.7));
    });
    const middle=gain.slice().sort((a,b)=>a-b)[gain.length>>1];for(let k=0;k<gain.length;k++) gain[k]/=middle;
  }
  const mean=[0,0,0];let all=1e-9;for(let i=0;i<n;i++) {for(let c=0;c<3;c++) mean[c]+=sum[4*i+c];all+=sum[4*i+3];}
  for(let c=0;c<3;c++) mean[c]/=all;
  // Out from what is well seen to what is not: the colour goes on from the hair beside it, never to a colour of our own.
  const known=Uint8Array.from({length:n},(_,i)=>sum[4*i+3]>.35 ? 1 : 0), out=new Float32Array(4*n), {start,index}=ring;
  if(!known.some(v=>v)) for(let i=0;i<n;i++) known[i]=sum[4*i+3]>0 ? 1 : 0;
  let front=[];
  for(let i=0;i<n;i++) if(known[i]) {for(let c=0;c<3;c++) out[4*i+c]=sum[4*i+c]/sum[4*i+3];out[4*i+3]=1;front.push(i);}
  const seen=soften(out,4,ring,10);for(const i of front) for(let c=0;c<3;c++) out[4*i+c]=seen[4*i+c]/seen[4*i+3];
  while(front.length) {
    const next=[];
    for(const i of front) for(let a=start[i];a<start[i+1];a++) {const j=index[a];if(out[4*j+3]===0) {out[4*j+3]=-1;next.push(j);}}
    const put=next.map(j=>{const s=[0,0,0];let m=0;for(let a=start[j];a<start[j+1];a++) {const q=index[a];if(out[4*q+3]===1) {m++;for(let c=0;c<3;c++) s[c]+=out[4*q+c];}}return s.map(v=>v/m);});
    next.forEach((j,k)=>{for(let c=0;c<3;c++) out[4*j+c]=put[k][c];out[4*j+3]=1;});
    front=next;
  }
  for(let i=0;i<n;i++) if(!(out[4*i+3]===1)) {for(let c=0;c<3;c++) out[4*i+c]=mean[c];out[4*i+3]=1;}
  let field=out;
  for(let round=0;round<60;round++) {
    field=soften(field,4,ring,1);
    for(let i=0;i<n;i++) if(known[i]) for(let c=0;c<3;c++) field[4*i+c]=.5*field[4*i+c]+.5*out[4*i+c];
  }
  // Hair is mostly of one colour: half of what is left between places is taken for light.
  for(let i=0;i<n;i++) for(let c=0;c<3;c++) field[4*i+c]=Math.sqrt(Math.max(.5,field[4*i+c])*Math.max(.5,mean[c]));
  return field;
}

// How the filmed strands run, 0 straight to 1 in curls: over squares of a few millimetres, how far their slopes keep to one direction.
function winding(film,trust,width,height) {
  const B=10;let s=0,m=1e-9;const light=o=>.3*film[3*o]+.59*film[3*o+1]+.11*film[3*o+2];
  for(let y=1;y+B<height;y+=B) for(let x=1;x+B<width;x+=B) {
    if(trust[y*width+x]<.9 || trust[(y+B-1)*width+x+B-1]<.9 || trust[(y+B-1)*width+x]<.9 || trust[y*width+x+B-1]<.9) continue;
    let xx=0,xy=0,yy=0;
    for(let b=0;b<B;b++) for(let a=0;a<B;a++) {const o=(y+b)*width+x+a,gx=light(o+1)-light(o-1),gy=light(o+width)-light(o-width);xx+=gx*gx;xy+=gx*gy;yy+=gy*gy;}
    const all=xx+yy;if(all<1e-4) continue;s+=Math.hypot(xx-yy,2*xy)/all;m++;
  }
  return m>40 ? ease(.405,.365,s/m) : 0;             // coils give .35 to .37; short, near-black straight hair .39 and up
}

// Curls have no direction to draw: a piece of the filmed ones is laid side by side with its mirror image, twice over at two sizes of step, so that it
// does not show. Null where no piece is large enough; else (x,y) -> how much lighter it is there, about -1 to 1.
function patchOf(film,trust,width,height) {
  const sum=new Uint32Array((width+1)*(height+1));
  for(let y=0;y<height;y++) for(let x=0,row=0;x<width;x++) {row+=trust[y*width+x]>.9 ? 1 : 0;sum[(y+1)*(width+1)+x+1]=sum[y*(width+1)+x+1]+row;}
  for(let P=220;P>=60;P=P*.8|0) for(let y=0;y+P<=height;y+=8) for(let x=0;x+P<=width;x+=8) {
    const W=width+1;if(sum[(y+P)*W+x+P]-sum[y*W+x+P]-sum[(y+P)*W+x]+sum[y*W+x]<.995*P*P) continue;
    const l=new Float32Array(P*P).fill(NaN);let a=0,b=0,n=0;
    for(let i=0;i<P*P;i++) {const o=3*((y+(i/P|0))*width+x+i%P),v=.3*film[o]+.59*film[o+1]+.11*film[o+2];if(v>.05) {l[i]=Math.log(v);a+=l[i];b+=l[i]**2;n++;}}
    a/=n||1;for(let i=0;i<P*P;i++) if(!(l[i]===l[i])) l[i]=a;const wide=Math.sqrt(Math.max(1e-6,b/(n||1)-a*a)),fold=v=>{v=((v%(2*P))+2*P)%(2*P);return v<P ? v|0 : 2*P-1-v|0;};
    const at=(u,v)=>(l[fold(v)*P+fold(u)]-a)/wide;
    return (X,Y)=>{const k=.5+.5*Math.sin(X*.021+2*Math.sin(Y*.017)),f=Math.sqrt(k*k+(1-k)*(1-k));return .5*(k*at(X,Y)+(1-k)*at(.6*X+.8*Y+37,.8*X-.6*Y+91))/f;};
  }
  return null;
}

// Seen from nowhere: six more directions to lay the unseen parts out from.
const beyond=()=>[[0,0,-1],[0,1,.01],[.8,.1,-.6],[-.8,.1,-.6],[1,0,.05],[-1,0,.05],[0,.7,-.7],[0,-1,.01]].map(v=>{
  const l=Math.hypot(...v),view=v.map(x=>x/l),s=Math.hypot(view[0],view[2]),right=[view[2]/s,0,-view[0]/s];
  const up=[view[1]*right[2]-view[2]*right[1],view[2]*right[0]-view[0]*right[2],view[0]*right[1]-view[1]*right[0]], far=70;
  return {right,up,view,tx:0,ty:0,d:far-5.6*view[2]+5*view[1],g:100,cx:0,cy:0};
});

/** Paints a shell {p (flat), t, from (its corners in the mesh)} from the views. cosines[k][corner of the mesh]: how squarely
 * view k sees it, below 0 if not. Returns {triangles,from,uvs,atlas:{pixels,width,height}}: corners are doubled where
 * the picture is cut. */
export function paint(shell,views,lenses,cosines,scalp=null,under=1) {
  const few=spread(views.map((v,k)=>({k,yaw:v.yaw,pitch:v.pitch})),20).map(v=>v.k), {t,p,from}=shell, n=p.length/3, count=t.length/3, at=[0,0,0];
  const ring=rings(n,t), N=facing(p,t), veils=few.map(k=>veilOf(views[k])), hue=hueOf(few.map(k=>views[k]),veils);
  const low=few.map((k,a)=>lowTones(p,from,n,views[k],lenses[k],cosines[k],veils[a],hue)), own=low.map(v=>v.own), tone=tones(low.map(v=>v.pure),n,ring);
  // What share of the light on the hair was its own: where much of it was shine, so is the difference between the strands.
  let told=0,was=1e-9;low.forEach(({own,pure})=>{for(let i=0;i<n;i++) {const w=own[4*i+3];if(w) {told+=w*lum(pure,4*i);was+=w*lum(own,4*i);}}});
  // And how bright that shine was, in linear light, 0 to 1.
  const shine=Math.max(0,low.reduce((s,v)=>s+v.shine,0)/Math.max(1e-9,low.reduce((s,v)=>s+v.all,0)));
  const matt=clamp(told/was,.3,1), most=1.15+.65*matt**2;
  // How surely a place was filmed, going down over a few corners towards what was not.
  let best=new Float32Array(n);
  own.forEach((a,k)=>{for(let i=0;i<n;i++) {const c=cosines[few[k]][from[i]], v=a[4*i+3] ? ease(.12,.5,c)*Math.min(1,a[4*i+3]/(ease(.08,.55,c)*c+1e-6)) : 0;if(v>best[i]) best[i]=v;}});
  best=soften(best,1,ring,2);
  const deep=steps(n,ring,i=>best[i]<.35), sure=soften(Float32Array.from(deep,v=>ease(0,BLEND,Math.min(v,BLEND))),1,ring,2);

  // As fine as the film has it, where the picture stays small enough.
  const sharp=Math.min(...few.map(k=>{const f=views[k].light||views[k].fine||views[k].picture,c=lenses[k];return c.d/c.g*views[k].picture.scale/f.scale;}));
  // Laid out: every triangle as one direction sees it, neighbours by the same one.
  const more=beyond(), ways=[...few.map(k=>lenses[k]),...more], eye=ways.map(c=>[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]));
  const cost=(k,q)=>{
    let s=0;
    for(let a=0;a<3;a++) {
      const i=t[3*q+a];
      if(k<few.length) s+=cosines[few[k]][from[i]];
      else {const x=eye[k][0]-p[3*i],y=eye[k][1]-p[3*i+1],z=eye[k][2]-p[3*i+2];s+=(x*N[3*i]+y*N[3*i+1]+z*N[3*i+2])/Math.hypot(x,y,z)-.12;}
    }
    return 1-s/3;
  };
  const data=ways.map((_,k)=>Float32Array.from({length:count},(_,q)=>cost(k,q))), label=new Uint8Array(count), touching=Array.from({length:n},()=>[]);
  for(let q=0;q<count;q++) {for(let a=0;a<3;a++) touching[t[3*q+a]].push(q);for(let k=1;k<ways.length;k++) if(data[k][q]<data[label[q]][q]) label[q]=k;}
  const votes=new Float32Array(ways.length);
  for(let r=0;r<14;r++) for(let q=0;q<count;q++) {
    votes.fill(0);let sum=0;
    for(let a=0;a<3;a++) for(const o of touching[t[3*q+a]]) {votes[label[o]]++;sum++;}
    let to=label[q],least=Infinity;
    for(let k=0;k<ways.length;k++) {const c=data[k][q]>.92 ? data[k][q]+2 : data[k][q]-1.1*votes[k]/sum;if(c<least) {least=c;to=k;}}
    label[q]=to;
  }
  const root=Int32Array.from({length:count},(_,q)=>q), find=q=>{while(root[q]!==q) q=root[q]=root[root[q]];return q;};
  for(const list of touching) for(let a=1;a<list.length;a++) for(let b=0;b<a;b++) if(label[list[a]]===label[list[b]]) {const x=find(list[a]),y=find(list[b]);if(x!==y) root[y]=x;break;}
  const flat=new Float32Array(6*count), parts=new Map();
  for(let q=0;q<count;q++) {
    const c=ways[label[q]], id=find(q);let part=parts.get(id);
    if(!part) parts.set(id,part={x0:Infinity,y0:Infinity,x1:-Infinity,y1:-Infinity,list:[]});
    part.list.push(q);
    for(let a=0;a<3;a++) {
      const i=t[3*q+a];place(c,p[3*i],p[3*i+1],p[3*i+2],at);
      const s=(c.d-c.view[1]*5+c.view[2]*5.6)/c.g, x=flat[6*q+2*a]=at[0]*s, y=flat[6*q+2*a+1]=at[1]*s;      // cm
      if(x<part.x0) part.x0=x;if(x>part.x1) part.x1=x;if(y<part.y0) part.y0=y;if(y>part.y1) part.y1=y;
    }
  }
  const pieces=[...parts.values()].sort((a,b)=>(b.y1-b.y0)-(a.y1-a.y0));let texel=Math.min(COARSE,Math.max(TEXEL,sharp)),height=0;
  for(;;texel*=1.15) {
    let x=PAD,y=PAD,row=0,fits=true;
    for(const b of pieces) {
      const w=Math.ceil((b.x1-b.x0)/texel)+2*PAD+1,h=Math.ceil((b.y1-b.y0)/texel)+2*PAD+1;if(w>WIDTH-2*PAD) {fits=false;break;}
      if(x+w>WIDTH) {x=PAD;y+=row;row=0;}
      b.x=x+PAD;b.y=y+PAD;x+=w;row=Math.max(row,h);
    }
    height=4*Math.ceil((y+row+PAD)/4);if(fits && height<=(texel<COARSE ? TALL : TALLEST)) break;
  }

  // Painted: the soft tone of the place, times what the views' strands add to their own soft tone there.
  const near=own.map(a=>{let b=a.slice();for(let i=0;i<n;i++) for(let c=0;c<3;c++) b[4*i+c]*=b[4*i+3];
    b=soften(b,4,ring,6);for(let i=0;i<n;i++) {const w=b[4*i+3];for(let c=0;c<3;c++) b[4*i+c]=w>1e-5 ? b[4*i+c]/w : tone[4*i+c];}return b;});
  const sight=few.map(k=>{const f=unpack(views[k].fine||views[k].picture);return {f,c:lens({cam:views[k].cam,picture:f}),m:views[k].picture.scale/f.scale,...views[k].light && {light:views[k].light,finer:views[k].light.scale/f.scale}};});
  const top1=new Float32Array(n);for(const a of own) for(let i=0;i<n;i++) top1[i]=Math.max(top1[i],a[4*i+3]);
  // Strands that two views show do not lie on each other to a hair: nearly all of a place is the one view's that sees it best.
  const share=own.map(a=>Float32Array.from({length:n},(_,i)=>top1[i]>1e-3 ? (a[4*i+3]/top1[i])**48 : 0));
  const size=WIDTH*height, pixels=new Uint8ClampedArray(4*size), done=new Uint8Array(size), film=new Float32Array(3*size), drawn=new Float32Array(size), at3=new Float32Array(3*size), trust=new Float32Array(size), base=new Float32Array(3*size);
  const bare=new Float32Array(scalp ? size : 0),skinny=new Uint8ClampedArray(scalp ? 3*size : 0),square=few.map(k=>Float32Array.from(from,i=>cosines[k][i]));
  const uv=new Float32Array(6*count), spot=[0,0,0], where=[0,0,0], order=few.map((_,k)=>k), power=new Float32Array(few.length);
  for(const b of pieces) for(const q of b.list) {
    const P=[0,1,2].map(a=>[(flat[6*q+2*a]-b.x0)/texel+b.x,(flat[6*q+2*a+1]-b.y0)/texel+b.y]), [i,j,k]=[t[3*q],t[3*q+1],t[3*q+2]];
    P.forEach(([x,y],a)=>{uv[6*q+2*a]=(x+.5)/WIDTH;uv[6*q+2*a+1]=(y+.5)/height;});
    const [A,B,C]=P, det=(B[0]-A[0])*(C[1]-A[1])-(C[0]-A[0])*(B[1]-A[1]);if(Math.abs(det)<1e-6) continue;
    for(let v=0;v<few.length;v++) power[v]=share[v][i]+share[v][j]+share[v][k];
    const top=order.filter(v=>power[v]>1e-4).sort((x,y)=>power[y]-power[x]).slice(0,4);
    const slack=1.2*Math.max(Math.hypot(B[0]-A[0],B[1]-A[1]),Math.hypot(C[0]-A[0],C[1]-A[1]),Math.hypot(C[0]-B[0],C[1]-B[1]))/Math.abs(det);
    const x0=Math.floor(Math.min(A[0],B[0],C[0]))-1,x1=Math.ceil(Math.max(A[0],B[0],C[0]))+1,y0=Math.floor(Math.min(A[1],B[1],C[1]))-1,y1=Math.ceil(Math.max(A[1],B[1],C[1]))+1;
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
      const u=((x-A[0])*(C[1]-A[1])-(y-A[1])*(C[0]-A[0]))/det,v=((y-A[1])*(B[0]-A[0])-(x-A[0])*(B[1]-A[1]))/det,w=1-u-v, least=Math.min(u,v,w);
      if(least<-slack) continue;
      const o=y*WIDTH+x, state=least>=-1e-6 ? 2 : 1;if(done[o]>=state) continue;
      done[o]=state;
      const mix=(a,s,c)=>w*a[s*i+c]+u*a[s*j+c]+v*a[s*k+c];
      const X=mix(p,3,0),Y=mix(p,3,1),Z=mix(p,3,2);
      let r=0,g=0,l=0,sum=0;
      for(const v of top) {
        const s=mix(share[v],1,0);if(!(s>1e-5)) continue;
        const {f,c,light,finer}=sight[v];place(c,X,Y,Z,spot);
        const ix=Math.floor(spot[0]),iy=Math.floor(spot[1]);if(ix<1||iy<1||ix>=f.width-2||iy>=f.height-2) continue;
        const fx=spot[0]-ix,fy=spot[1]-iy,e=4*(iy*f.width+ix),h=e+4*f.width,d=f.data, take=c=>(1-fy)*((1-fx)*d[e+c]+fx*d[e+4+c])+fy*((1-fx)*d[h+c]+fx*d[h+4+c]);
        const r0=take(0),g0=take(1),l0=take(2);let more=1;
        if(light) {                                      // how light it is was kept twice as fine as the colour
          const a=spot[0]*finer,b=spot[1]*finer,jx=Math.floor(a),jy=Math.floor(b);
          if(jx>0&&jy>0&&jx<light.width-1&&jy<light.height-1) {
            const tx=a-jx,ty=b-jy,q=jy*light.width+jx,l=light.luma,w=light.width;
            more=clamp(((1-ty)*((1-tx)*l[q]+tx*l[q+1])+ty*((1-tx)*l[q+w]+tx*l[q+w+1])+3)/(.299*r0+.587*g0+.114*l0+3),.4,2.2);
          }
        }
        const soft=near[v], R=more*(r0+3)/(mix(soft,4,0)+3),G=more*(g0+3)/(mix(soft,4,1)+3),L=more*(l0+3)/(mix(soft,4,2)+3), up=.3*R+.59*G+.11*L;
        // Scalp and glints between the strands are far lighter than the hair: they are brought near its own tone.
        const hold=up>most ? (most+.2*(up-most))/up : 1, grey=ease(1.8,3,up);
        sum+=s;r+=s*hold*(R+grey*(up-R));g+=s*hold*(G+grey*(up-G));l+=s*hold*(L+grey*(up-L));
      }
      for(let c=0;c<3;c++) base[3*o+c]=mix(tone,4,c);
      trust[o]=sum>1e-5 ? clamp(mix(sure,1,0),0,1) : 0;
      if(sum>1e-5) {film[3*o]=r/sum;film[3*o+1]=g/sum;film[3*o+2]=l/sum;}
      const skin=scalp ? mix(scalp,1,0) : 0;
      if(skin>.05) {
        let R=0,G=0,L=0,sum=0,hair=0,all=0;
        for(let v=0;v<few.length;v++) {
          const s=mix(square[v],1,0);if(!(s>.3)) continue;
          const {f,c,m}=sight[v],{mask,picture:low}=views[few[v]];place(c,X,Y,Z,spot);const ix=Math.round(spot[0]),iy=Math.round(spot[1]);if(ix<1||iy<1||ix>=f.width-1||iy>=f.height-1) continue;
          const on=mask[Math.min(low.height-1,Math.round(spot[1]*m))*low.width+Math.min(low.width-1,Math.round(spot[0]*m))]/255,w=s**6,e=4*(iy*f.width+ix);all+=w;hair+=w*on;
          const q=w*(1.02-on);sum+=q;R+=q*f.data[e];G+=q*f.data[e+1];L+=q*f.data[e+2];
        }
        if(sum>1e-6) {bare[o]=ease(.1,.5,skin)*ease(.7,.35,hair/all);skinny.set([R/sum,G/sum,L/sum],3*o);}
      }
      if(trust[o]<1) {at3[3*o]=X;at3[3*o+1]=Y;at3[3*o+2]=Z;}
    }
  }
  // Where nothing was filmed the hair is as curly as where it was: how far the strands that were keep to one direction says so.
  const curl=winding(film,trust,WIDTH,height), cut=curl>0 ? patchOf(film,trust,WIDTH,height) : null;
  for(let o=0;o<size;o++) if(done[o] && trust[o]<1) {
    const plain=strand(fall(at3[3*o],at3[3*o+1],at3[3*o+2],where));
    drawn[o]=cut ? plain+curl*(1.6*cut(o%WIDTH,o/WIDTH|0)-plain) : plain;
  }
  // The drawn strands differ from one another as much as the filmed ones do.
  let a=0,b=0,c=0,m=1e-9,z=1e-9;
  for(let o=0;o<size;o+=7) if(done[o]) {if(trust[o]>.9) {const v=Math.log(Math.max(.05,.3*film[3*o]+.59*film[3*o+1]+.11*film[3*o+2]));a+=v;b+=v*v;m++;}if(trust[o]<1) {c+=drawn[o]**2;z++;}}
  const much=clamp(Math.sqrt(Math.max(0,b/m-(a/m)**2))/Math.sqrt(c/z+1e-6),.06,.34), level=m>50 ? Math.exp(a/m) : 1;
  for(let o=0;o<size;o++) {
    pixels[4*o+3]=255;if(!done[o]) continue;
    const s=trust[o], d=level*Math.exp(much*drawn[o]);
    // In between the stronger of the two patterns shows, not the mean of both, which would look like mist.
    for(let c=0;c<3;c++) {const f=film[3*o+c];pixels[4*o+c]=(base[3*o+c]+3)*(s<=0 ? d : Math.exp(s*CRISP*Math.log(Math.max(.03,f))+(1-s)*Math.log(d)))*under-3;}
  }
  if(scalp) for(let o=0;o<size;o++) if(bare[o]>0) for(let c=0;c<3;c++) pixels[4*o+c]+=bare[o]*(skinny[3*o+c]-pixels[4*o+c]);
  for(let r=0;r<PAD;r++) {
    const add=[];
    for(let y=1;y<height-1;y++) for(let x=1;x<WIDTH-1;x++) {const o=y*WIDTH+x;if(done[o]) continue;for(const q of [o-1,o+1,o-WIDTH,o+WIDTH]) if(done[q]) {add.push(o,q);break;}}
    for(let k=0;k<add.length;k+=2) {const [o,q]=[4*add[k],4*add[k+1]];done[add[k]]=1;for(let c=0;c<3;c++) pixels[o+c]=pixels[q+c];}
  }
  const plain=tone.subarray(0,3);for(let o=0;o<size;o++) if(!done[o]) for(let c=0;c<3;c++) pixels[4*o+c]=plain[c];

  const ids=new Map(),out=[],uvs=[],triangles=new Uint32Array(t.length);
  for(let q=0;q<count;q++) {const id=find(q);for(let a=0;a<3;a++) {
    const i=t[3*q+a],key=id*n+i;let j=ids.get(key);
    if(j===undefined) {ids.set(key,j=out.length);out.push(i);uvs.push(uv[6*q+2*a],uv[6*q+2*a+1]);}
    triangles[3*q+a]=j;
  }}
  return {triangles,from:out,uvs:Float32Array.from(uvs),atlas:{pixels,width:WIDTH,height},unseen:Float32Array.from(out,i=>1-sure[i]),tone,matt,curl,shine};
}
