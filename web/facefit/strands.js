// Hair as hair. The shell (hair.js) says where it ends; here each view says which way it runs. A strand seen in a picture lies in the plane
// through the camera and its line in that picture; two views' planes cross in the direction it really has. That is asked of every place of the
// shell and every view that sees it, and strands are then drawn along the answer, a little under and over the shell and past its rim, so
// that hair ends in hair and not in an edge. Where no view looked they go on as their neighbours do. Pure, on typed arrays.
import {lens,place} from "./hair.js?v=front1";
import {fall} from "./hair_paint.js?v=front1";

const clamp=(v,a,b)=>v<a?a:v>b?b:v, ease=(a,b,v)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
const MIX=1.4;
const STEP=.45, LONG=5.2;                             // cm between a strand's joints; how long one runs at most
const noise=seed=>()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;};

/** Which way the lines of a picture run: for squares of `cell` pixels the products of its slopes, xx, xy, yy, and how light it is there. */
export function grain({data,luma,width,height},cell=4) {
  const w=Math.ceil(width/cell),h=Math.ceil(height/cell),l=new Float32Array(width*height),out=new Float32Array(5*w*h),count=new Uint16Array(w*h);
  for(let i=0;i<l.length;i++) l[i]=lightAt({data,luma},i);
  for(let y=1;y<height-1;y++) for(let x=1;x<width-1;x++) {
    const i=y*width+x;
    const gx=(l[i-width+1]+2*l[i+1]+l[i+width+1]-l[i-width-1]-2*l[i-1]-l[i+width-1])/8,gy=(l[i+width-1]+2*l[i+width]+l[i+width+1]-l[i-width-1]-2*l[i-width]-l[i-width+1])/8;
    const q=(y/cell|0)*w+(x/cell|0),k=5*q;out[k]+=gx*gx;out[k+1]+=gx*gy;out[k+2]+=gy*gy;out[k+3]+=l[i];out[k+4]+=l[i]*l[i];count[q]++;
  }
  for(let q=0;q<w*h;q++) if(count[q]) for(let c=0;c<5;c++) out[5*q+c]/=count[q];
  // Over some three squares each way: a lock, not a strand, has a direction that can be trusted.
  let from=out,to=new Float32Array(out.length);
  for(let r=0;r<2;r++) {
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) for(let c=0;c<5;c++) {const o=5*(y*w+x)+c;to[o]=.5*from[o]+.25*(from[x ? o-5 : o]+from[x<w-1 ? o+5 : o]);}
    [from,to]=[to,from];
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) for(let c=0;c<5;c++) {const o=5*(y*w+x)+c;to[o]=.5*from[o]+.25*(from[y ? o-5*w : o]+from[y<h-1 ? o+5*w : o]);}
    [from,to]=[to,from];
  }
  return {data:from,w,h,cell};
}
const LOG=Float32Array.from({length:256},(_,v)=>Math.log(v+6));
const lightAt=({data,luma},i)=>luma ? LOG[luma[i]] : Math.log(.3*data[4*i]+.59*data[4*i+1]+.11*data[4*i+2]+6);

// The axis a symmetric 3 x 3 (xx,xy,xz,yy,yz,zz) is smallest along, and how much smaller than along the next one: 0 to 1.
export function least(a,b,c,d,e,f,out) {
  const m=(a+d+f)/3,p=Math.sqrt(((a-m)**2+(d-m)**2+(f-m)**2+2*(b*b+c*c+e*e))/6)||1e-12;
  const A=(a-m)/p,B=b/p,C=c/p,D=(d-m)/p,E=e/p,F=(f-m)/p,r=clamp((A*(D*F-E*E)-B*(B*F-E*C)+C*(B*E-D*C))/2,-1,1),t=Math.acos(r)/3;
  const top=m+2*p*Math.cos(t),low=m+2*p*Math.cos(t+2*Math.PI/3),mid=3*m-top-low;
  const x=[a-low,b,c],y=[b,d-low,e],z=[c,e,f-low],cross=(u,v)=>[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  let best=null,big=0;for(const v of [cross(x,y),cross(y,z),cross(z,x)]) {const s=v[0]*v[0]+v[1]*v[1]+v[2]*v[2];if(s>big) {big=s;best=v;}}
  if(!best) {out[0]=0;out[1]=1;out[2]=0;return 0;}
  const s=1/Math.sqrt(big);for(let k=0;k<3;k++) out[k]=best[k]*s;
  return clamp((mid-low)/(top+1e-12),0,1);
}

// What the views say of the direction at each corner of the shell {p,t,from}: A, the planes' normals squared and summed (its smallest axis is the
// direction), `wild`, how unruly the hair looks there, over `looks`, how well it was seen; and each view with its lens and its light and dark.
function direction(shell,views,lensOf,cosines) {
  const n=shell.p.length/3,{p,from}=shell,A=new Float64Array(6*n),wild=new Float32Array(n),looks=new Float32Array(n),at=[0,0,0];
  const sights=views.map((v,k)=>{
    const f=v.light||v.fine||v.picture,c=lensOf(v,f),g=grain(f,Math.max(2,Math.round(f.height/420))),m=v.picture.scale/f.scale,mask=v.mask,W=v.picture.width,H=v.picture.height,cos=cosines[k];
    const eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    for(let i=0;i<n;i++) {
      const s=cos[from[i]];if(!(s>.2)) continue;
      const x=p[3*i],y=p[3*i+1],z=p[3*i+2];place(c,x,y,z,at);
      const a=Math.round(at[0]*m),b=Math.round(at[1]*m);if(a<3||b<3||a>=W-3||b>=H-3) continue;
      const q=b*W+a;if(Math.min(mask[q],mask[q-3],mask[q+3],mask[q-3*W],mask[q+3*W])<170) continue;
      const o=5*((at[1]/g.cell|0)*g.w+(at[0]/g.cell|0)),xx=g.data[o],xy=g.data[o+1],yy=g.data[o+2],turn=Math.hypot(xx-yy,2*xy),all=xx+yy;
      if(!(all>1e-5)) continue;
      const sharp=turn/all,angle=.5*Math.atan2(2*xy,xx-yy),gx=Math.cos(angle),gy=-Math.sin(angle);     // across the strands; y up
      // The plane through the eye and the line in the picture stands square to: that way across, tipped so that the ray lies in it.
      const rx=x-eye[0],ry=y-eye[1],rz=z-eye[2],d=Math.sqrt(rx*rx+ry*ry+rz*rz);
      let nx=gx*c.right[0]+gy*c.up[0],ny=gx*c.right[1]+gy*c.up[1],nz=gx*c.right[2]+gy*c.up[2];
      const r=(nx*rx+ny*ry+nz*rz)/d/d;nx-=r*rx;ny-=r*ry;nz-=r*rz;const l=1/Math.sqrt(nx*nx+ny*ny+nz*nz);nx*=l;ny*=l;nz*=l;
      const w=s*sharp*sharp;
      const u=6*i;A[u]+=w*nx*nx;A[u+1]+=w*nx*ny;A[u+2]+=w*nx*nz;A[u+3]+=w*ny*ny;A[u+4]+=w*ny*nz;A[u+5]+=w*nz*nz;wild[i]+=s*(1-sharp);looks[i]+=s;
    }
    const mean=new Float32Array(2*g.w*g.h);for(let i=0;i<g.w*g.h;i++) {mean[2*i]=g.data[5*i+3];mean[2*i+1]=g.data[5*i+4];}
    return {c,f,g:{w:g.w,cell:g.cell,mean}};
  });
  return {A,wild,looks,sights};
}

// A strand of coily hair that stands free shows its turns: the joints from `from` on become a winding line, four pieces for each one, `r` wide.
function wind(points,colors,from,r,turn) {
  const p=points.splice(3*from),c=colors.splice(4*from),m=p.length/3;
  for(let b=0;b<m;b++) {
    const i=Math.min(b,m-2),x=p[3*i+3]-p[3*i],y=p[3*i+4]-p[3*i+1],z=p[3*i+5]-p[3*i+2],l=Math.hypot(x,y,z)||1,w=Math.hypot(x,z)||1,ax=z/w,az=-x/w,bx=y*az/l,by=(z*ax-x*az)/l,bz=-y*ax/l;
    for(let k=0;k<(b<m-1 ? 4 : 1);k++) {
      const f=k/4,a=turn+(b+f)*5.3,s=r*Math.cos(a),t=r*Math.sin(a);
      points.push(p[3*i]+(b-i+f)*x+s*ax+t*bx,p[3*i+1]+(b-i+f)*y+t*by,p[3*i+2]+(b-i+f)*z+s*az+t*bz);
      for(let h=0;h<4;h++) colors.push(c[4*b+h]);
    }
  }
}

/** All that growStrands() needs, as plain data without the pictures' colours where their light alone is there: it can go to a worker, `buffers` with it. */
export function strandTask(shell,normal,ring,views,cosines,tone,many,scalp=null,matt=1,curl=0) {
  const small=views.map(({cam:{f,right,up,view,tx,ty,d,frame:{width,height}},picture,mask,light,fine})=>
    ({cam:{f,right,up,view,tx,ty,d,frame:{width,height}},picture:{...picture,data:null},mask,...light ? {light} : {fine:fine||picture}}));
  return {task:{shell:{p:shell.p,t:shell.t,from:shell.from},normal,ring,views:small,cosines,tone,many,scalp,matt,curl},buffers:small.map(v=>v.light?.luma.buffer)};
}
/** Strands over a shell, from what strandTask() gathers: {points (3 a joint), colors (4 a joint, 16 bits, linear), starts (first joint of each strand, and one
 * past the last), seen (how much of each a view saw, 0 to 1)}. */
export function growStrands({shell,normal:N,ring,views,cosines,tone,many=16000,seed=7,scalp=null,matt=1,curl:winds=0}) {
  const HOLD=.04, lensOf=(v,picture)=>lens({cam:v.cam,picture});
  const n=shell.p.length/3,{p,t,from}=shell,{start,index}=ring;
  const {A,wild,looks,sights}=direction(shell,views,lensOf,cosines);
  // Neighbours settle it together. Views from one height cannot tell hair that stands off the head from hair that lies along it where both
  // run level: there it is taken to lie, as most hair does, by a little weight that clear evidence outvotes.
  let B=A.slice();
  for(let r=0;r<2;r++) {const next=B.slice();for(let i=0;i<n;i++) for(let k=start[i];k<start[i+1];k++) for(let c=0;c<6;c++) next[6*i+c]+=.35*B[6*index[k]+c];B=next;}
  const way=new Float32Array(3*n),clear=new Float32Array(n),e=[0,0,0],down=[0,0,0],q0=[0,0,0],q1=[0,0,0];
  const prior=(x,y,z)=>{                               // where hair would run by itself: away from the whorl, then down
    fall(x,y,z,q0);const h=.05;let g=[0,0,0];
    for(let k=0;k<3;k++) {fall(x+(k===0?h:0),y+(k===1?h:0),z+(k===2?h:0),q1);g[k]=(q1[1]-q0[1])/h;}
    const l=Math.hypot(...g)||1;for(let k=0;k<3;k++) down[k]=g[k]/l;return down;
  };
  for(let i=0;i<n;i++) {
    const o=6*i,s=B[o]+B[o+3]+B[o+5],x=N[3*i],y=N[3*i+1],z=N[3*i+2],w=HOLD*s+1e-9;
    const c=least(B[o]+w*x*x,B[o+1]+w*x*y,B[o+2]+w*x*z,B[o+3]+w*y*y,B[o+4]+w*y*z,B[o+5]+w*z*z,e);
    clear[i]=s>.25 ? ease(.02,.25,c)*ease(.25,1.2,s) : 0;
    const d=prior(p[3*i],p[3*i+1],p[3*i+2]),out=e[0]*x+e[1]*y+e[2]*z;
    // Root to tip: hair leaves the head, and hair that lies runs as it falls.
    const f=1.5*out+e[0]*d[0]+e[1]*d[1]+e[2]*d[2]<0 ? -1 : 1;
    for(let k=0;k<3;k++) way[3*i+k]=clear[i]>0 ? f*e[k] : d[k];
    if(clear[i]>0) continue;
    const r=way[3*i]*x+way[3*i+1]*y+way[3*i+2]*z;way[3*i]-=r*x;way[3*i+1]-=r*y;way[3*i+2]-=r*z;
  }
  // Which end is the root the pictures do not say. Neighbours agree on it, by majority, beginning from there.
  for(let r=0;r<8;r++) for(let i=0;i<n;i++) {
    let s=0;for(let k=start[i];k<start[i+1];k++) {const j=3*index[k];s+=(.2+clear[index[k]])*(way[3*i]*way[j]+way[3*i+1]*way[j+1]+way[3*i+2]*way[j+2]);}
    const out=way[3*i]*N[3*i]+way[3*i+1]*N[3*i+1]+way[3*i+2]*N[3*i+2];
    if(s<0 && !(out>.5) || out<-.4) for(let k=0;k<3;k++) way[3*i+k]*=-1;
  }
  let field=way.slice(),known=clear.slice();
  for(let r=0;r<50;r++) {                              // from what was seen out over what was not, by how it stands to the head and not to the room
    const next=field.slice(),more=known.slice();
    for(let i=0;i<n;i++) {
      if(known[i]>.6 && r>2) continue;
      const own=.05+4*clear[i],s=[own*field[3*i],own*field[3*i+1],own*field[3*i+2]];let w=own,best=0;
      const X=N[3*i],Y=N[3*i+1],Z=N[3*i+2];
      for(let k=start[i];k<start[i+1];k++) {
        const j=index[k],g=known[j]*(r<3 ? .5 : 1);if(!(g>.02)) continue;
        const x=N[3*j],y=N[3*j+1],z=N[3*j+2],a=field[3*j],b=field[3*j+1],c=field[3*j+2],out=a*x+b*y+c*z,flat=(a-out*x)*X+(b-out*y)*Y+(c-out*z)*Z;
        s[0]+=g*(a-out*x-flat*X+out*X);s[1]+=g*(b-out*y-flat*Y+out*Y);s[2]+=g*(c-out*z-flat*Z+out*Z);w+=g;if(known[j]>best) best=known[j];
      }
      const l=Math.hypot(...s)||1;for(let c=0;c<3;c++) next[3*i+c]=s[c]/l;
      if(r>2) more[i]=Math.max(known[i],.93*best);
    }
    field=next;known=more;
  }
  let sum=0,told=1e-9;for(let i=0;i<n;i++) if(looks[i]>.3) {sum+=wild[i];told+=looks[i];}
  for(let i=0;i<n;i++) wild[i]=looks[i]>.3 ? wild[i]/looks[i] : told>1 ? sum/told : .5;            // curly in front, curly behind

  // Where: evenly over the shell.
  const rnd=noise(seed),area=new Float64Array(t.length/3+1);
  for(let q=0;q<t.length;q+=3) {const [i,j,k]=[3*t[q],3*t[q+1],3*t[q+2]],u=[0,1,2].map(c=>p[j+c]-p[i+c]),v=[0,1,2].map(c=>p[k+c]-p[i+c]);area[q/3+1]=area[q/3]+Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])/2;}
  const total=area[t.length/3],cell=.6,map=new Map(),key=(x,y,z)=>(Math.floor(x/cell)+64)*16384+(Math.floor(y/cell)+64)*128+Math.floor(z/cell)+64;
  for(let i=0;i<n;i++) {const k=key(p[3*i],p[3*i+1],p[3*i+2]);if(map.has(k)) map.get(k).push(i);else map.set(k,[i]);}
  const near=[];                                       // corners round a point, with their shares
  const around=(x,y,z,wide=0)=>{
    near.length=0;const FAR=wide ? 4.5 : .5,RINGS=wide ? 3 : 1;let sum=0,best=Infinity;
    for(let a=-RINGS;a<=RINGS;a++) for(let b=-RINGS;b<=RINGS;b++) for(let c=-RINGS;c<=RINGS;c++) {const l=map.get(key(x+a*cell,y+b*cell,z+c*cell));if(l) for(const i of l) {
      const d=(p[3*i]-x)**2+(p[3*i+1]-y)**2+(p[3*i+2]-z)**2;if(d>FAR) continue;if(d<best) best=d;const w=(1-d/FAR)**2;near.push(i,w);sum+=w;}}
    for(let k=1;k<near.length;k+=2) near[k]/=sum||1;
    return best;
  };
  const flow=[0,0,0],up=[0,0,0],on=[0,0,0],hue=[0,0,0];let unruly=0,main=0;
  const bald=()=>{let s=0;for(let k=0;k<near.length;k+=2) s+=near[k+1]*scalp[near[k]];return s;};
  const read=(x,y,z)=>{
    let d=around(x,y,z);if(!near.length) d=around(x,y,z,1);if(!near.length) return Infinity;
    flow.fill(0);up.fill(0);on.fill(0);hue.fill(0);unruly=0;let most=0;
    for(let k=0;k<near.length;k+=2) {const i=3*near[k],w=near[k+1];unruly+=w*wild[near[k]];if(w>most) {most=w;main=near[k];}for(let c=0;c<3;c++) {hue[c]+=w*tone[4*near[k]+c];flow[c]+=w*field[i+c];up[c]+=w*N[i+c];on[c]+=w*p[i+c];}}
    const l=Math.hypot(...up)||1,f=Math.hypot(...flow)||1;for(let c=0;c<3;c++) {up[c]/=l;flow[c]/=f;}
    return d;
  };
  const points=[],colors=[],starts=[0],seen=[],spot=[0,0,0],half=Math.ceil(LONG/STEP/2);
  const LINEAR=v=>{v=clamp(v/255,0,1);return v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;};
  for(let s=0;s<many;s++) {
    const a=(s+rnd())/many*total;let lo=0,hi=t.length/3;while(hi-lo>1) {const m=lo+hi>>1;if(area[m]<=a) lo=m;else hi=m;}
    let u=rnd(),v=rnd();if(u+v>1) {u=1-u;v=1-v;}
    const [i,j,k]=[t[3*lo],t[3*lo+1],t[3*lo+2]],seat=[0,1,2].map(c=>(1-u-v)*p[3*i+c]+u*p[3*j+c]+v*p[3*k+c]);
    const deep=-.42*rnd()**1.4+.10,length=(.55+.45*rnd())*half,own=Math.sqrt(-2*Math.log(1-rnd()))*Math.cos(6.283*rnd()),phase=6.3*rnd(),turn=6.3*rnd(),long=.5+.6*rnd(),parts=[],free=rnd(),loose=free<.035 ? .75*(.3+rnd()) : 0,hang=seat[1]<-4 ? 3.5*(long-.5)/.6 : 0;
    for(const dir of [-1,1]) {
      let [x,y,z]=seat,past=0,under=deep;const list=[];
      for(let m=0;m<(dir<0 ? length+2 : length);m++) {
        const d=read(x,y,z);
        if(d===Infinity || past && !near.length) {if(!list.length) break;const l=list.at(-1);if(++past>1+3*long+hang) break;x+=STEP*l[3];y+=STEP*l[4];z+=STEP*l[5];list.push([x,y,z,...l.slice(3,9),past,...l.slice(10)]);continue;}
        const off=(x-on[0])*up[0]+(y-on[1])*up[1]+(z-on[2])*up[2],stands=flow[0]*up[0]+flow[1]*up[1]+flow[2]*up[2];
        // Lying hair keeps its depth. Hair that stands comes up from the scalp and ends a little above the shell.
        if(d-off*off>.16) {past++;if(past>(dir>0 ? 1+3*long+hang : 2)) break;}
        else if(Math.abs(stands)<.35 || dir>0 && off>under) {const k=(under-off)*(1-ease(.35,.7,Math.abs(stands)));x+=k*up[0];y+=k*up[1];z+=k*up[2];}
        if(dir>0 && stands>.3 && off>.05+.35*long*long) break;
        if(dir<0 && off<-1.9) break;
        list.push([x,y,z,dir*flow[0],dir*flow[1],dir*flow[2],up[0],up[1],up[2],past,unruly,hue[0],hue[1],hue[2],main,scalp ? bald() : 0]);
        x+=dir*STEP*flow[0];y+=dir*STEP*flow[1];z+=dir*STEP*flow[2];
      }
      parts.push(list);
    }
    const line=parts[0].slice(1).reverse().concat(parts[1]);if(line.length<4) continue;
    const m=line.length,coil=winds>.5 && free<.2 && line[m>>1][10]>.5;let shown=0;
    for(let b=0;b<m;b++) {
      const [x,y,z,,,,ux,uy,uz,past,bad,...told]=line[b],f=b/(m-1),next=line[Math.min(m-1,b+1)],last=line[Math.max(0,b-1)];
      const wx=next[0]-last[0],wy=next[1]-last[1],wz=next[2]-last[2],l=Math.hypot(wx,wy,wz)||1;
      const sx=(uy*wz-uz*wy)/l,sy=(uz*wx-ux*wz)/l,sz=(ux*wy-uy*wx)/l;     // sideways
      // Hair whose pictures show no direction is curly: it winds, and stands off the outline by more.
      const frizz=Math.max(ease(.5,.78,bad),.8*winds),curl=.02+.14*frizz,jolt=.26*frizz,stray=(.06+.5*frizz)*long*long+loose;
      const swing=curl*Math.sin(phase+b*STEP*2.4/long)+jolt*(rnd()-.5),lift=curl*Math.cos(turn+b*STEP*2.1/long)+jolt*(rnd()-.5)+stray*ease(.45,1,f);
      points.push(x+swing*sx+lift*ux,y+swing*sy+lift*uy,z+swing*sz+lift*uz);
      // Its colour: the hair's own there, times how much lighter or darker the picture that sees it best has it than what is round it.
      const c=told.slice(0,3),i=told[3];
      {
        let best=-1,most=.3;
        for(let k=0;k<sights.length;k++) if(cosines[k][from[i]]>most) {most=cosines[k][from[i]];best=k;}
        let much=Math.exp(.2*own);
        if(best>=0) {
          const {c:lens,f:pic,g}=sights[best];place(lens,x,y,z,spot);const X=Math.round(spot[0]),Y=Math.round(spot[1]);
          if(X>1&&Y>1&&X<pic.width-2&&Y<pic.height-2) {const o=2*((Y/g.cell|0)*g.w+(X/g.cell|0)),m=g.mean[o],apart=Math.sqrt(Math.max(0,g.mean[o+1]-m*m));
            // Strands differ from their neighbours as much as they do in the picture; which is which at one spot matters less.
            much=Math.exp(clamp(matt*(.5*(lightAt(pic,Y*pic.width+X)-m)+MIX*apart*own),-1,.1+.9*matt*matt));shown++;}
        }
        {const j=3*i,off=(x-p[j])*N[j]+(y-p[j+1])*N[j+1]+(z-p[j+2])*N[j+2];much*=1-.62*ease(0,-.9,off);}                    // what lies under other hair is darker
        for(let k=0;k<3;k++) c[k]=65535*LINEAR(c[k]*much);
      }
      const fade=Math.min(1,ease(-.02,.22,f),1-ease(.86,1.02,f))*(past>1 ? .8 : 1), none=1-ease(.25,.6,told[4]||0);
      colors.push(c[0],c[1],c[2],65535*Math.max(.12,fade)*none);
    }
    if(coil) wind(points,colors,starts.at(-1),.07+.07*rnd(),phase);
    starts.push(points.length/3);seen.push(shown/m);
  }
  return {points:Float32Array.from(points),colors:Uint16Array.from(colors,v=>clamp(v+.5,0,65535)),starts:Uint32Array.from(starts),seen:Float32Array.from(seen)};
}
