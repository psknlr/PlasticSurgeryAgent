// What faces are like, learned from thousands of them: Google's GNM Head (Apache-2.0), its identity space carried over
// to this page's face mesh by tools/learned_face/build.py. The photographs decide the shape wherever they show it; where
// they show little (a shadow beside the nose, a shiny tip, the corner of an eye) the surface goes on as a face with the
// same rest would, and not as the template's average one.
import {apply,refineTo,vertexNormals} from "./surface.js?v=guide1";

/** The file: vertices, components, how many of them are identity (the others are a hint of expression), the mean, each
 * component's step, then the components in steps. Components are scaled to a standard deviation of one. */
export function readPrior(buffer) {
  const [n,count,identity]=new Uint32Array(buffer,0,3), v=3*n;
  if(buffer.byteLength!==12+4*v+4*count+count*v) throw Error("面部形状模型不匹配。");
  const mean=Float64Array.from(new Float32Array(buffer,12,v)), step=new Float32Array(buffer,12+4*v,count);
  const q=new Int8Array(buffer,12+4*v+4*count), basis=new Float32Array(count*v);
  for(let c=0;c<count;c++) for(let i=0;i<v;i++) basis[c*v+i]=q[c*v+i]*step[c];
  return {n,count,identity,mean,basis};
}

// Closest vertex of p to a point, walking over the mesh from a first guess.
function walk(p,ring,x,y,z,i) {
  const at=j=>(p[3*j]-x)**2+(p[3*j+1]-y)**2+(p[3*j+2]-z)**2;
  let best=at(i);
  for(let go=0;go<40;go++) {
    let to=i;
    for(let k=ring.start[i];k<ring.start[i+1];k++) {const d=at(ring.index[k]);if(d<best) {best=d;to=ring.index[k];}}
    if(to===i) break;
    i=to;
  }
  return i;
}

const ease=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};

/** p moved along its normals onto another surface of the same mesh, `to`: the shape is that one's, while every vertex stays
 * at its own feature of the face, where the landmarks put it. ring: neighbours in `to`. */
export function laid(p,normal,to,toNormal,ring) {
  const out=p.slice();
  for(let i=0,q=0;q<p.length;i++,q+=3) {
    const j=3*walk(to,ring,p[q],p[q+1],p[q+2],i), a=toNormal[j],b=toNormal[j+1],c=toNormal[j+2];
    const facing=normal[q]*a+normal[q+1]*b+normal[q+2]*c;
    if(!(facing>.3)) continue;                       // the two say different things here: it stays, by degrees
    let h=((to[j]-p[q])*a+(to[j+1]-p[q+1])*b+(to[j+2]-p[q+2])*c)/facing;
    h*=ease(.3,.6,facing)*ease(1,.5,Math.abs(h));
    for(let k=0;k<3;k++) out[q+k]+=h*normal[q+k];
  }
  return out;
}

function solve(A,b,n) {                              // symmetric and positive, by Cholesky; the upper half is given
  for(let j=0;j<n;j++) {
    for(let k=0;k<j;k++) {const f=A[k*n+j];if(f) for(let i=j;i<n;i++) A[j*n+i]-=f*A[k*n+i];}
    const d=A[j*n+j];
    if(!(d>0)) return null;
    const s=1/Math.sqrt(d);
    for(let i=j;i<n;i++) A[j*n+i]*=s;
  }
  for(let i=0;i<n;i++) {let s=b[i];for(let k=0;k<i;k++) s-=A[k*n+i]*b[k];b[i]=s/A[i*n+i];}
  for(let i=n-1;i>=0;i--) {let s=b[i];for(let k=i+1;k<n;k++) s-=A[i*n+k]*b[k];b[i]=s/A[i*n+i];}
  return b;
}

// The turn about an axis by its length, and one turn after another, row by row.
function turn(x,y,z) {
  const a=Math.hypot(x,y,z)||1e-12, c=Math.cos(a),u=Math.sin(a)/a,h=(1-c)/a**2;
  return [c+h*x*x,h*x*y-u*z,h*x*z+u*y,h*x*y+u*z,c+h*y*y,h*y*z-u*x,h*x*z-u*y,h*y*z+u*x,c+h*z*z];
}
const times=(q,r)=>[0,1,2].flatMap(i=>[0,1,2].map(j=>q[3*i]*r[j]+q[3*i+1]*r[3+j]+q[3*i+2]*r[6+j]));

/** The likeliest face of the model given a surface p (level `level`, flat) known as well as `weight` says per vertex:
 * returns its control points at level 1. `sigma`: how far a fully trusted vertex may be off, in template units. */
export function likeliest(prior,levels,p,weight,ring,level,{sigma=.06,rounds=6,strength=1,kernel=null}={}) {
  const {n,count,mean,basis}=prior, v=3*n, N=count+7, normal=vertexNormals(p,levels[level].triangles);
  // Values on the surface at the control points' own vertices, one subdivision on.
  const S=levels[2].smooth, own={...S,n}, on=prior.on??=(()=>{
    const out=new Float32Array(count*v);
    for(let c=0;c<count;c++) out.set(apply(own,basis.subarray(c*v,(c+1)*v)),c*v);
    return {mean:apply(own,mean),basis:out};
  })();
  const z=new Float64Array(count), shape=Float64Array.from(on.mean), near=Uint32Array.from({length:n},(_,i)=>i);
  let s=1,R=[1,0,0,0,1,0,0,0,1],t=[0,0,0];            // model to p
  const sizes=[["equations",Float64Array,N*N],["right side",Float64Array,N],["row",Float32Array,N]];
  if(kernel) for(const a of sizes) kernel.array(...a);
  const [A,b,J]=sizes.map(([name,Type,n])=>kernel ? kernel.array(name,Type,n) : new Type(n));
  for(let round=0;round<rounds;round++) {
    A.fill(0);b.fill(0);
    for(let i=0,q=0;i<n;i++,q+=3) {
      const X=shape[q],Y=shape[q+1],Z=shape[q+2];
      const x=s*(R[0]*X+R[1]*Y+R[2]*Z)+t[0],y=s*(R[3]*X+R[4]*Y+R[5]*Z)+t[1],w=s*(R[6]*X+R[7]*Y+R[8]*Z)+t[2];
      const j=near[i]=round ? walk(p,ring,x,y,w,near[i]) : i, o=3*j;
      if(!(weight[j]>0)) continue;
      const nx=normal[o],ny=normal[o+1],nz=normal[o+2], r=(p[o]-x)*nx+(p[o+1]-y)*ny+(p[o+2]-w)*nz;
      const far=Math.hypot(p[o]-x,p[o+1]-y,p[o+2]-w);
      if(round>1 && far>.6) continue;
      const g=weight[j]/(1+(r/(round<2?.4:.05))**2)/sigma**2;
      const a=s*(R[0]*nx+R[3]*ny+R[6]*nz),c=s*(R[1]*nx+R[4]*ny+R[7]*nz),d=s*(R[2]*nx+R[5]*ny+R[8]*nz);
      for(let k=0,m=q;k<count;k++,m+=v) J[k]=a*on.basis[m]+c*on.basis[m+1]+d*on.basis[m+2];
      J[count]=y*nz-w*ny;J[count+1]=w*nx-x*nz;J[count+2]=x*ny-y*nx;J[count+3]=nx;J[count+4]=ny;J[count+5]=nz;
      J[count+6]=x*nx+y*ny+w*nz;
      let e=r;for(let k=0;k<count;k++) e+=J[k]*z[k];
      if(kernel) kernel.gather(A.byteOffset,b.byteOffset,J.byteOffset,N,g,e);
      else for(let k=0;k<N;k++) {const f=g*J[k], row=k*N;b[k]+=f*e;for(let m=k;m<N;m++) A[row+m]+=f*J[m];}
    }
    for(let k=0;k<count;k++) A[k*N+k]+=strength*n/1000;
    for(let k=count;k<N;k++) A[k*N+k]+=1e-3;
    if(!solve(A,b,N)) return null;
    z.set(b.subarray(0,count));
    shape.set(on.mean);
    for(let k=0,m=0;k<count;k++) for(let i=0;i<v;i++,m++) shape[i]+=z[k]*on.basis[m];
    const [wx,wy,wz,tx,ty,tz,more]=b.subarray(count), Q=turn(wx,wy,wz), grow=1+more, T=t;
    R=times(Q,R);s*=grow;
    t=[0,1,2].map(i=>grow*(Q[3*i]*T[0]+Q[3*i+1]*T[1]+Q[3*i+2]*T[2])+[tx,ty,tz][i]);
  }
  const out=new Float64Array(v), full=Float64Array.from(mean);
  for(let k=0,m=0;k<count;k++) for(let i=0;i<v;i++,m++) full[i]+=z[k]*basis[m];
  for(let q=0;q<v;q+=3) for(let i=0;i<3;i++) out[q+i]=s*(R[3*i]*full[q]+R[3*i+1]*full[q+1]+R[3*i+2]*full[q+2])+t[i];
  return {control:out,z,at:k=>refineTo(levels,out,1,k)};
}

let loading;
/** The file from beside this one, once. Null when it cannot be had: every face can be fitted without it. */
export function loadPrior() {
  loading??=fetch(new URL("./face_prior.bin?v=guide1",import.meta.url),{mode:"same-origin",redirect:"error",credentials:"omit"})
    .then(async r=>r.ok ? readPrior(await r.arrayBuffer()) : null).catch(()=>null).then(p=>{if(!p) loading=undefined;return p;});
  return loading;
}

/** A face from one picture: the likeliest one whose landmarks fall where the picture's do. Depth is what faces with such
 * an outline have, not a measurement. Returns {control (level 1), cam}, the camera as fit_geometry.js describes one. */
export function fromOne(prior,levels,frame,{rounds=25,strength=1,sigma=.12}={}) {
  const {width,height,landmarks}=frame, f=1.25*Math.max(width,height), {n,count,mean,basis}=prior, v=3*n, N=count+6, points=levels[0].n;
  if(!(landmarks?.length>=points)) throw Error("照片缺少完整的人脸信息，请换一张正面照。");
  const xs=Array.from({length:points},(_,i)=>(landmarks[i].x-.5)*width/f), ys=Array.from({length:points},(_,i)=>(.5-landmarks[i].y)*height/f);
  const own={...levels[2].smooth,n:points}, base=apply(own,mean), on=new Float32Array(count*3*points);
  for(let c=0;c<count;c++) on.set(apply(own,basis.subarray(c*v,(c+1)*v)),c*3*points);
  const high=Math.max(...ys)-Math.min(...ys);
  let R=[1,0,0,0,1,0,0,0,1], t=[0,0,17/high];
  const z=new Float64Array(count), shape=base.slice(), A=new Float64Array(N*N), b=new Float64Array(N), J=new Float64Array(N);
  let miss=[];
  for(let round=0;round<rounds;round++) {
    A.fill(0);b.fill(0);miss=[];
    const normal=vertexNormals(shape,levels[0].triangles);
    for(let i=0,q=0;i<points;i++,q+=3) {
      if(R[6]*normal[q]+R[7]*normal[q+1]+R[8]*normal[q+2]<.15) continue;
      const X=shape[q],Y=shape[q+1],Z=shape[q+2], x=R[0]*X+R[1]*Y+R[2]*Z,y=R[3]*X+R[4]*Y+R[5]*Z,w=R[6]*X+R[7]*Y+R[8]*Z;
      const d=t[2]-w,u=(x+t[0])/d,h=(y+t[1])/d, ex=(xs[i]-u)*d,ey=(ys[i]-h)*d, g=1/(1+(ex*ex+ey*ey)/.06)/sigma**2;
      miss.push(Math.hypot(ex,ey)/d*f);
      for(let way=0;way<2;way++) {
        const a=way ? 0 : 1,c=way,k=way ? h : u, e=way ? ey : ex;      // moving a point by (dx, dy, dz) moves its picture by a dx + c dy + k dz
        const jx=a*R[0]+c*R[3]+k*R[6],jy=a*R[1]+c*R[4]+k*R[7],jz=a*R[2]+c*R[5]+k*R[8];
        let r=e;
        for(let m=0,o=q;m<count;m++,o+=3*points) {J[m]=jx*on[o]+jy*on[o+1]+jz*on[o+2];r+=J[m]*z[m];}
        J[count]=-c*w+k*y;J[count+1]=a*w-k*x;J[count+2]=-a*y+c*x;J[count+3]=a;J[count+4]=c;J[count+5]=-k;
        for(let m=0;m<N;m++) {const s=g*J[m], row=m*N;b[m]+=s*r;for(let o=m;o<N;o++) A[row+o]+=s*J[o];}
      }
    }
    for(let k=0;k<count;k++) A[k*N+k]+=strength*points/50;
    for(let k=count;k<N;k++) A[k*N+k]+=1e-2;
    if(!solve(A,b,N)) break;
    z.set(b.subarray(0,count));shape.set(base);
    for(let k=0,m=0;k<count;k++) for(let i=0;i<3*points;i++,m++) shape[i]+=z[k]*on[m];
    const q=turn(b[count],b[count+1],b[count+2]);
    R=times(q,R);for(let k=0;k<3;k++) t[k]+=b[count+3+k];
  }
  miss.sort((a,b)=>a-b);
  const error=miss[miss.length>>1], out=Float64Array.from(mean);
  if(!(error<.02*Math.max(width,height) && t[2]>12 && t[2]<400)) throw Error("无法从这张照片估计面部形状，请换一张正面、无遮挡的照片。");
  for(let k=0,m=0;k<count;k++) for(let i=0;i<v;i++,m++) out[i]+=z[k]*basis[m];
  const [right,up,view]=[R.slice(0,3),R.slice(3,6),R.slice(6,9)], at=view.map((x,k)=>t[2]*x-t[0]*right[k]-t[1]*up[k]);
  return {control:out,cam:{frame,f,right,up,view,tx:t[0],ty:t[1],d:t[2],error,
    angle:Math.atan2(at[0],at[2])*180/Math.PI,pitch:Math.atan2(at[1],Math.hypot(at[0],at[2]))*180/Math.PI}};
}
