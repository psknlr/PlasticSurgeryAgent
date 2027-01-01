// Shape and cameras from the photographs themselves. The landmark fit (fit_geometry.js) puts a face template
// roughly in place; its landmarks are guesses of a network and carry its idea of an average face. Here small skin
// patches of the fitted surface are matched between the views, the cameras, their shared focal length and the points
// are adjusted together, and the surface follows the points. Everything runs on typed arrays, on the device.
//
// Camera: x = (right.p+tx)/depth, y = (up.p+ty)/depth, depth = d-view.p, y up; pixels are f*x and f*y from the centre.
// Units are the canonical template's, about a centimetre. Nothing here knows a true length.
import {startKernel} from "./kernel.js?v=front1";
import {halfColour} from "./compact.js?v=front1";
import {laid,likeliest} from "./prior.js?v=front1";
import {follow,hierarchy,neighbours,refineTo,unfold,vertexNormals} from "./surface.js?v=front1";

const HALF=3, SIDE=2*HALF+1, AREA=SIDE*SIDE, WIDE=SIDE+2;
let K=null;                                             // the kernel of the face being refined, if there is one
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));

// Shading and highlights slide over skin when a head turns under a lamp; pores, hairs and lines stay. Matching sees
// only what is finer than a small neighbourhood: each level minus its own average over (2r+1) squared pixels.
function detail({data,width,height,...rest},r,gain=3) {
  const out=new Uint8Array(width*height), sums=new Float64Array(width);
  let rows=0;
  for(let y=-r;y<height;y++) {
    const add=y+r, drop=y-r-1;
    if(add<height) {rows++;for(let x=0,i=add*width;x<width;x++,i++) sums[x]+=data[i];}
    if(drop>=0) {rows--;for(let x=0,i=drop*width;x<width;x++,i++) sums[x]-=data[i];}
    if(y<0) continue;
    let s=0,n=0;
    for(let x=0;x<Math.min(r,width);x++) {s+=sums[x];n++;}
    for(let x=0,i=y*width;x<width;x++,i++) {
      if(x+r<width) {s+=sums[x+r];n++;}
      if(x-r-1>=0) {s-=sums[x-r-1];n--;}
      const v=128+gain*(data[i]-s/(n*rows));
      out[i]=v<0?0:v>255?255:v+.5;
    }
  }
  return {data:out,width,height,...rest};
}

/** What matching needs of a view, from a crop {data (RGBA), width, height, x0, y0, scale} or one kept small (compact.js): grey detail at three sizes and
 * the colours at half size, which one kept small is asked for each time: hundreds of them take much room and little work. (x0,y0) is the crop's
 * corner in the photograph, scale its pixels per photograph pixel. */
export function pyramid(picture,radius=4) {
  const {data,luma,width,height,x0,y0,scale}=picture, out=K ? quick(picture,radius) : slow(picture,radius);
  if(luma) Object.defineProperty(out,"color",{get:()=>halfColour(picture)});
  else out.color=halved(data,width,{width:width>>1,height:height>>1,x0,y0,scale:scale/2});
  return out;
}
function slow({data,luma,width,height,x0,y0,scale},radius) {
  const grey=luma ?? new Uint8Array(width*height);
  if(!luma) for(let i=0,k=0;i<grey.length;i++,k+=4) grey[i]=(77*data[k]+150*data[k+1]+29*data[k+2]+128)>>8;
  const levels=[{data:grey,width,height,x0,y0,scale}];
  for(let k=0;k<2;k++) levels.push(half(levels[k]));
  return levels.map(l=>detail(l,radius));
}
function half({data:from,width,height,x0,y0,scale},out=new Uint8Array((width>>1)*(height>>1))) {
  const w=width>>1, h=height>>1;
  for(let y=0;y<h;y++) for(let x=0,i=2*y*width,j=y*w;x<w;x++,i+=2,j++)
    out[j]=(from[i]+from[i+1]+from[i+width]+from[i+width+1]+2)>>2;
  return {data:out,width:w,height:h,x0,y0,scale:scale/2};
}
function halved(data,width,{width:w,height:h,...rest}) {
  const color=new Uint8Array(3*w*h), row=4*width;
  for(let y=0,j=0;y<h;y++) for(let x=0,i=2*y*row;x<w;x++,i+=8,j+=3) {
    color[j]=(data[i]+data[i+4]+data[i+row]+data[i+row+4]+2)>>2;
    color[j+1]=(data[i+1]+data[i+5]+data[i+row+1]+data[i+row+5]+2)>>2;
    color[j+2]=(data[i+2]+data[i+6]+data[i+row+2]+data[i+row+6]+2)>>2;
  }
  return {width:w,height:h,...rest,data:color};
}
// The same by the kernel, the levels staying in its memory: each has `at`, its address, in place of data.
function quick({data,luma,width,height,x0,y0,scale},radius,gain=3) {
  const out=[0,1,2].map(k=>({width:width>>k,height:height>>k,x0,y0,scale:scale/2**k}));
  let size=0;for(const l of out) size+=l.width*l.height;
  if(!luma) K.array("rgba",Uint8Array,data.length);
  K.array("greys",Uint8Array,size);K.array("sums",Int32Array,width);
  for(const l of out) l.at=K.room(l.width*l.height+4);
  const greys=K.array("greys",Uint8Array,size), grey=greys.byteOffset, sums=K.array("sums",Int32Array,width).byteOffset;
  if(luma) {
    greys.set(luma);
    let level={data:greys.subarray(0,luma.length),width,height},from=luma.length;
    for(let k=1;k<3;k++) {const n=out[k].width*out[k].height;level=half(level,greys.subarray(from,from+n));from+=n;}
  } else {const from=K.array("rgba",Uint8Array,data.length);from.set(data);K.greys(from.byteOffset,width,height,grey);}
  let at=grey;for(const l of out) {K.detail(at,l.width,l.height,radius,gain,l.at,sums);at+=l.width*l.height;}
  return out;
}

function camera(c) {
  return {f:c.f,cx:c.frame.width/2,cy:c.frame.height/2,R:[...c.right,...c.up,...c.view],T:[c.tx,c.ty,c.d]};
}
// The same camera as fit_geometry.js describes it, for the texture.
function described({f,R,T,centre:[x,y,z]},{frame}) {
  return {frame,f,right:R.slice(0,3),up:R.slice(3,6),view:R.slice(6,9),tx:T[0],ty:T[1],d:T[2],error:0,
    angle:Math.atan2(x,z)*180/Math.PI,pitch:Math.atan2(y,Math.hypot(x,z))*180/Math.PI};
}
const centre=({R,T})=>[0,1,2].map(k=>T[2]*R[6+k]-T[0]*R[k]-T[1]*R[3+k]);

// Which vertices a view sees: facing it and not behind the surface, from a small depth map.
const Z=192;
function drawn(xs,ys,ds,triangles) {
  const depth=new Float32Array(Z*Z).fill(Infinity);
  for(let q=0;q<triangles.length;q+=3) {
    const i=triangles[q],j=triangles[q+1],k=triangles[q+2];
    const ax=xs[i],ay=ys[i],ux=xs[j]-ax,uy=ys[j]-ay,vx=xs[k]-ax,vy=ys[k]-ay, det=ux*vy-vx*uy;
    if(Math.abs(det)<1e-9) continue;
    const x0=Math.ceil(Math.min(ax,xs[j],xs[k])),x1=Math.floor(Math.max(ax,xs[j],xs[k]));
    const y0=Math.ceil(Math.min(ay,ys[j],ys[k])),y1=Math.floor(Math.max(ay,ys[j],ys[k]));
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
      const u=((x-ax)*vy-(y-ay)*vx)/det, v=((y-ay)*ux-(x-ax)*uy)/det;
      if(u<0||v<0||u+v>1) continue;
      const d=ds[i]+u*(ds[j]-ds[i])+v*(ds[k]-ds[i]);
      if(d<depth[y*Z+x]) depth[y*Z+x]=d;
    }
  }
  return depth;
}
function visibility(cam,p,normal,triangles) {
  const n=p.length/3, {R,T,f}=cam, C=centre(cam), xs=new Float64Array(n),ys=new Float64Array(n),ds=new Float64Array(n);
  let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
  for(let i=0,k=0;i<n;i++,k+=3) {
    const d=T[2]-R[6]*p[k]-R[7]*p[k+1]-R[8]*p[k+2];
    const x=f*(R[0]*p[k]+R[1]*p[k+1]+R[2]*p[k+2]+T[0])/d, y=f*(R[3]*p[k]+R[4]*p[k+1]+R[5]*p[k+2]+T[1])/d;
    xs[i]=x;ys[i]=y;ds[i]=d;
    if(x<l)l=x; if(x>r)r=x; if(y<b)b=y; if(y>t)t=y;
  }
  const s=(Z-3)/Math.max(r-l,t-b);
  for(let i=0;i<n;i++) {xs[i]=(xs[i]-l)*s+1;ys[i]=(ys[i]-b)*s+1;}
  const depth=drawn(xs,ys,ds,triangles);
  const cos=new Float32Array(n);
  for(let i=0,k=0;i<n;i++,k+=3) {
    const x=C[0]-p[k],y=C[1]-p[k+1],z=C[2]-p[k+2];
    const c=(x*normal[k]+y*normal[k+1]+z*normal[k+2])/Math.hypot(x,y,z);
    if(c>.15 && ds[i]<=depth[Math.round(ys[i])*Z+Math.round(xs[i])]+.18+.12*Math.sqrt(1-c*c)/c) cos[i]=c;
  }
  return cos;
}

// Pixel position (in one pyramid level's grid) of a point, and its derivative along two directions.
const at=new Float64Array(6);
function locate(cam,img,x,y,z,e,o) {
  const {R,T,f,cx,cy}=cam, s=img.scale;
  const depth=T[2]-R[6]*x-R[7]*y-R[8]*z, g=f*s/depth;
  const u=(R[0]*x+R[1]*y+R[2]*z+T[0])/depth, v=(R[3]*x+R[4]*y+R[5]*z+T[1])/depth;
  at[0]=(cx+f*u-img.x0)*s-.5; at[1]=(cy-f*v-img.y0)*s-.5;
  for(let k=0;k<2;k++) {
    const a=e[o+3*k],b=e[o+3*k+1],c=e[o+3*k+2], w=R[6]*a+R[7]*b+R[8]*c;
    at[2+k]=g*(R[0]*a+R[1]*b+R[2]*c+u*w); at[4+k]=-g*(R[3]*a+R[4]*b+R[5]*c+v*w);
  }
}
// Bilinear samples of a side x side grid of surface points around the position in at[].
function sample(img,da,db,side,out) {
  const data=img.data,width=img.width,height=img.height,h=(side-1)/2, u=at[0],v=at[1],ua=at[2],ub=at[3],va=at[4],vb=at[5];
  const reach=h*(Math.abs(ua)+Math.abs(ub))+1, tall=h*(Math.abs(va)+Math.abs(vb))+1;
  const x0=u+da*ua+db*ub, y0=v+da*va+db*vb;
  if(!(x0-reach>=0 && y0-tall>=0 && x0+reach<width-1 && y0+tall<height-1)) return false;
  for(let b=-h,i=0;b<=h;b++) {
    let x=x0-h*ua+b*ub, y=y0-h*va+b*vb;
    for(let a=0;a<side;a++,i++,x+=ua,y+=va) {
      const ix=x|0,iy=y|0,fx=x-ix,fy=y-iy,k=iy*width+ix;
      out[i]=(1-fy)*((1-fx)*data[k]+fx*data[k+1])+fy*((1-fx)*data[k+width]+fx*data[k+width+1]);
    }
  }
  return true;
}
function normalise(v) {
  let m=0,s=0;
  for(let i=0;i<AREA;i++) m+=v[i];
  m/=AREA;
  for(let i=0;i<AREA;i++) {v[i]-=m;s+=v[i]*v[i];}
  s=Math.sqrt(s);
  for(let i=0;i<AREA;i++) v[i]/=s||1;
  return s;
}

// The patch of the reference view: normalised grey values and their gradients, free of brightness and contrast.
// Views taken within a few degrees of it show the same skin; averaging their patches takes the sensor's noise out,
// which is what the darkest and smoothest skin drowns in. Leaves at[] at the last of them.
const wide=new Float64Array(WIDE*WIDE),again=new Float64Array(WIDE*WIDE);
const T=new Float64Array(AREA),Ga=new Float64Array(AREA),Gb=new Float64Array(AREA),I=new Float64Array(AREA);
const H=new Float64Array(3);
function template(img,cams,images,level,friends,x,y,z,e,o) {
  if(K) {
    const take=(l,add)=>K.reference(l.at,l.width,l.height,at[0],at[1],at[2],at[3],at[4],at[5],add);
    if(!take(img,0)) return 0;
    let n=1;
    for(const k of friends) {locate(cams[k],images[k][level],x,y,z,e,o);n+=take(images[k][level],1);}
    const s=K.finish(n);
    if(s) {const a=K.answer();H[0]=a[0];H[1]=a[1];H[2]=a[2];}
    return s;
  }
  if(!sample(img,0,0,WIDE,wide)) return 0;
  if(friends.length) {
    let n=1;
    for(const k of friends) {
      locate(cams[k],images[k][level],x,y,z,e,o);
      if(sample(images[k][level],0,0,WIDE,again)) {n++;for(let q=0;q<wide.length;q++) wide[q]+=again[q];}
    }
    for(let q=0;q<wide.length;q++) wide[q]/=n;
  }
  for(let y=0,i=0;y<SIDE;y++) for(let x=0;x<SIDE;x++,i++) {
    const k=(y+1)*WIDE+x+1;
    T[i]=wide[k];Ga[i]=(wide[k+1]-wide[k-1])/2;Gb[i]=(wide[k+WIDE]-wide[k-WIDE])/2;
  }
  const s=normalise(T);
  if(s<AREA**.5*1.2) return 0;                       // a contrast of about one grey level: noise
  let ma=0,mb=0,ta=0,tb=0;
  for(let i=0;i<AREA;i++) {ma+=Ga[i];mb+=Gb[i];ta+=Ga[i]*T[i];tb+=Gb[i]*T[i];}
  ma/=AREA;mb/=AREA;
  H.fill(0);
  for(let i=0;i<AREA;i++) {
    const a=Ga[i]=(Ga[i]-ma-ta*T[i])/s, b=Gb[i]=(Gb[i]-mb-tb*T[i])/s;
    H[0]+=a*a;H[1]+=a*b;H[2]+=b*b;
  }
  return s;
}

// A view's patch, moved by a and b samples from at[], against the template: its contrast (below 0 when it leaves the
// picture), with the slopes along both directions and the squared difference in found.
const found=new Float64Array(3);
function probe(img,a,b) {
  if(K) {
    const s=K.probe(img.at,img.width,img.height,at[0]+a*at[2]+b*at[3],at[1]+a*at[4]+b*at[5],at[2],at[3],at[4],at[5]), r=K.answer();
    found[0]=r[0];found[1]=r[1];found[2]=r[2];
    return s;
  }
  if(!sample(img,a,b,SIDE,I)) return -1;
  const s=normalise(I);
  let ga=0,gb=0,err=0;
  for(let q=0;q<AREA;q++) {const r=T[q]-I[q];ga+=Ga[q]*r;gb+=Gb[q]*r;err+=r*r;}
  found[0]=ga;found[1]=gb;found[2]=err;
  return s;
}

// A patch sample is a pixel and a quarter of the level being matched, in template units.
const sampling=(cams,images,level)=>1.25*cams.reduce((s,c,k)=>s+c.T[2]/c.f/images[k][level].scale,0)/cams.length;
// Tangent frames, scaled to one patch sample.
function frames(normal,step) {
  const e=new Float64Array(2*normal.length);
  for(let i=0,o=0;i<normal.length;i+=3,o+=6) {
    const x=normal[i],y=normal[i+1],z=normal[i+2], s=step/(Math.hypot(z,x)||1);
    const ax=z*s,az=-x*s;
    e[o]=ax;e[o+2]=az;
    e[o+3]=y*az;e[o+4]=z*ax-x*az;e[o+5]=-y*ax;
  }
  return e;
}

// For each vertex its most frontal view, the views to compare with it (near enough to look alike, far enough apart
// to show depth), and its friends: views so near that they only serve to clean its patch.
function partners(cams,seen,p,i,limit,even=null) {
  let ref=-1,best=.35;
  for(let k=0;k<cams.length;k++) if(seen[k][i]>.35) {const v=even ? seen[k][i]*even[k][i] : seen[k][i];if(v>best || ref<0) {best=v;ref=k;}}
  if(ref<0) return null;
  const x=p[3*i],y=p[3*i+1],z=p[3*i+2], dir=k=>{const c=cams[k].centre,u=c[0]-x,v=c[1]-y,w=c[2]-z,n=Math.sqrt(u*u+v*v+w*w);return [u/n,v/n,w/n];};
  const a=dir(ref), list=[], near=[];
  for(let k=0;k<cams.length;k++) {
    const s=seen[k][i];
    if(k===ref || s<.3) continue;
    const b=dir(k), cos=a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    if(cos>CLOSE && s>=.35) near.push([-cos,k]);
    if(cos<.7) continue;
    list.push([Math.abs(Math.acos(Math.min(1,cos))-.32)-.2*s,k,b]);
  }
  list.sort((x,y)=>x[0]-y[0]);
  near.sort((x,y)=>x[0]-y[0]);
  // Dozens of views from one side say less than a few from several: each 4 degrees once, then the rest.
  const chosen=[], rest=[];
  for(const v of list) {
    if(chosen.length>=limit) break;
    const b=v[2];
    (chosen.some(({2:c})=>c[0]*b[0]+c[1]*b[1]+c[2]*b[2]>APART) ? rest : chosen).push(v);
  }
  // Where far more views crowd in than fit, neighbouring vertices take different ones, so that each is held by some.
  const room=limit-chosen.length, crowd=rest.length;
  if(cams.length>CROWD && crowd>room) {
    const pick=Array.from({length:room},(_,k)=>rest[Math.floor(7*i+k*crowd/room)%crowd]);
    rest.splice(0,crowd,...pick);
  }
  return {ref,others:chosen.concat(rest).slice(0,limit).map(x=>x[1]),friends:near.slice(0,FRIENDS).map(x=>x[1])};
}

// Match every candidate vertex between views and return tracks: observations in pixels from the image centre
// with 2 x 2 information matrices.
function match(cams,images,level,p,normal,seen,{limit,reach,least,count,stride,from=0,even=null}) {
  const spacing=sampling(cams,images,level);
  const e=frames(normal,spacing);
  const ids=[],start=[0],cam=[],U=[],V=[],W=[];
  for(let i=from;i<count;i+=stride) {
    const pair=partners(cams,seen,p,i,limit,even);
    if(!pair || pair.others.length<2) continue;
    const {ref,others,friends}=pair, x=p[3*i],y=p[3*i+1],z=p[3*i+2];
    locate(cams[ref],images[ref][level],x,y,z,e,6*i);
    const u0=at[0],v0=at[1];
    if(!template(images[ref][level],cams,images,level,level<2?friends:[],x,y,z,e,6*i)) continue;
    const det=H[0]*H[2]-H[1]*H[1], trace=H[0]+H[2];
    if(det<2e-3*trace*trace || det<1e-9) continue;
    const first=cam.length;
    for(const k of others) {
      const img=images[k][level];
      locate(cams[k],img,x,y,z,e,6*i);
      let a=0,b=0,ncc=-1,err=0,ok=false;
      for(let it=0;it<12;it++) {
        if(probe(img,a,b)<3) {ok=false;break;}
        const ga=found[0],gb=found[1];err=found[2];
        ncc=1-err/2;
        let sa=(H[2]*ga-H[1]*gb)/det,sb=(H[0]*gb-H[1]*ga)/det;
        const size=Math.hypot(sa,sb);
        if(size>1.5) {sa*=1.5/size;sb*=1.5/size;}
        a+=sa;b+=sb;
        if(Math.abs(a)>reach || Math.abs(b)>reach) {ok=false;break;}
        ok=true;
        if(size<.015) break;
      }
      if(!ok || ncc<least) continue;
      const u=at[0],v=at[1],ua=at[2],ub=at[3],va=at[4],vb=at[5], s=img.scale;
      // Covariance of the shift in patch samples, taken to full-size pixels, plus a floor for what NCC cannot see.
      const q=2*err/AREA/det, c0=q*H[2],c1=-q*H[1],c2=q*H[0], floor=(.12/s)**2;
      const xx=(ua*ua*c0+2*ua*ub*c1+ub*ub*c2)/s/s+floor, yy=(va*va*c0+2*va*vb*c1+vb*vb*c2)/s/s+floor;
      const xy=(ua*va*c0+(ua*vb+ub*va)*c1+ub*vb*c2)/s/s, dd=xx*yy-xy*xy;
      cam.push(k);
      U.push((u+a*ua+b*ub+.5)/s+img.x0-cams[k].cx);V.push(cams[k].cy-(v+a*va+b*vb+.5)/s-img.y0);
      const sure=even ? even[k][i]*even[ref][i] : 1;
      W.push(sure*yy/dd,sure*xy/dd,sure*xx/dd);                     // y points up here, hence the sign of the mixed term
    }
    if(cam.length-first<2) {cam.length=U.length=V.length=first;W.length=3*first;continue;}
    const img=images[ref][level], w=(img.scale/.12)**2;
    cam.push(ref);U.push((u0+.5)/img.scale+img.x0-cams[ref].cx);V.push(cams[ref].cy-(v0+.5)/img.scale-img.y0);W.push(w,0,w);
    ids.push(i);start.push(cam.length);
  }
  return {ids,start,cam,U,V,W};
}

function cholesky(A,b,n) {
  if(K) {
    // A is the kernel's own "matrix" already.
    K.array("vector",Float64Array,n).set(b);
    if(!K.cholesky(A.byteOffset,K.array("vector",Float64Array,n).byteOffset,n)) return null;
    b.set(K.array("vector",Float64Array,n));
    return b;
  }
  for(let j=0;j<n;j++) {
    let d=A[j*n+j];
    for(let k=0;k<j;k++) d-=A[j*n+k]**2;
    if(!(d>0)) return null;
    d=A[j*n+j]=Math.sqrt(d);
    for(let i=j+1;i<n;i++) {
      let s=A[i*n+j];
      for(let k=0;k<j;k++) s-=A[i*n+k]*A[j*n+k];
      A[i*n+j]=s/d;
    }
  }
  for(let i=0;i<n;i++) {let s=b[i];for(let k=0;k<i;k++) s-=A[i*n+k]*b[k];b[i]=s/A[i*n+i];}
  for(let i=n-1;i>=0;i--) {let s=b[i];for(let k=i+1;k<n;k++) s-=A[k*n+i]*b[k];b[i]=s/A[i*n+i];}
  return b;
}
function turned({R,T,...rest},w,t,scale) {
  const angle=Math.hypot(...w), [x,y,z]=w.map(v=>v/(angle||1)), c=Math.cos(angle),s=Math.sin(angle);
  const out=Array(9);
  for(let k=0;k<3;k++) {
    const a=R[k],b=R[3+k],d=R[6+k], m=(1-c)*(x*a+y*b+z*d);
    out[k]=c*a+s*(y*d-z*b)+m*x;out[3+k]=c*b+s*(z*a-x*d)+m*y;out[6+k]=c*d+s*(x*b-y*a)+m*z;
  }
  return {...rest,f:rest.f*scale,R:out,T:[T[0]+t[0],T[1]+t[1],T[2]-t[2]]};
}

// Bundle adjustment with the points eliminated: six unknowns per camera and one focal length for them all.
function adjust(cams,X,track,rounds) {
  const N=6*cams.length+1, m=track.ids.length, {start,cam,U,V,W}=track;
  function residual(c,x,y,z,o,out) {
    const {R,T,f}=c, dep=T[2]-R[6]*x-R[7]*y-R[8]*z;
    const u=(R[0]*x+R[1]*y+R[2]*z+T[0])/dep, v=(R[3]*x+R[4]*y+R[5]*z+T[1])/dep;
    const eu=U[o]-f*u,ev=V[o]-f*v, e=W[3*o]*eu*eu+2*W[3*o+1]*eu*ev+W[3*o+2]*ev*ev;
    out[0]=u;out[1]=v;out[2]=dep;out[3]=eu;out[4]=ev;out[5]=e;
    return e;
  }
  const o6=new Float64Array(6), doubt=9;              // doubt: squared Mahalanobis distance where doubt begins
  const total=(cs,x)=>{
    let sum=0;
    for(let j=0;j<m;j++) for(let o=start[j];o<start[j+1];o++) sum+=doubt*Math.log1p(residual(cs[cam[o]],x[3*j],x[3*j+1],x[3*j+2],o,o6)/doubt);
    return sum;
  };
  let cost=total(cams,X), damping=1e-3;
  const longest=start.reduce((a,s,i)=>i?Math.max(a,s-start[i-1]):0,0);
  // The kernel works on arrays inside its memory: ask for all of them, and only then take hold of any, since making room moves them.
  const sizes=[["vector",Float64Array,N],["matrix",Float64Array,N*N],["points",Float64Array,18*longest],["solved",Float64Array,18*longest],["which",Int32Array,longest]];
  if(K) for(const a of sizes) K.array(...a);
  const [,S,E,EC,which]=sizes.map(([name,Type,n])=>K ? K.array(name,Type,n) : new Type(n));
  const Ef=new Float64Array(3),g=new Float64Array(N),Ci=new Float64Array(6*m),gp=new Float64Array(3*m);
  const ju=new Float64Array(6),jv=new Float64Array(6),pu=new Float64Array(3),pv=new Float64Array(3);
  const Es=Array(m);
  for(let round=0;round<rounds;round++) {
    S.fill(0);g.fill(0);
    const diag=new Float64Array(N);
    for(let j=0;j<m;j++) {
      const x=X[3*j],y=X[3*j+1],z=X[3*j+2];
      let c0=0,c1=0,c2=0,c3=0,c4=0,c5=0,b0=0,b1=0,b2=0;
      Ef.fill(0);
      for(let o=start[j],s=0;o<start[j+1];o++,s+=18) {
        const c=cams[cam[o]],{R,T,f}=c, e2=residual(c,x,y,z,o,o6), u=o6[0],v=o6[1],dep=o6[2],eu=o6[3],ev=o6[4], w=1/(1+e2/doubt);
        const a=w*W[3*o],b=w*W[3*o+1],d=w*W[3*o+2], q=f/dep, X0=u*dep-T[0],Y0=v*dep-T[1],Z0=T[2]-dep;
        // Rows of d(u,v)/d(rotation, translation) and d(u,v)/d(point)
        ju[0]=q*u*Y0;ju[1]=q*(Z0-u*X0);ju[2]=-q*Y0;ju[3]=q;ju[5]=q*u;
        jv[0]=q*(-Z0+v*Y0);jv[1]=-q*v*X0;jv[2]=q*X0;jv[4]=q;jv[5]=q*v;
        for(let k=0;k<3;k++) {pu[k]=q*(R[k]+u*R[6+k]);pv[k]=q*(R[3+k]+v*R[6+k]);}
        const base=6*cam[o], ru=a*eu+b*ev,rv=b*eu+d*ev, fu=f*u,fv=f*v;
        for(let r=0;r<6;r++) {
          const wu=a*ju[r]+b*jv[r],wv=b*ju[r]+d*jv[r];
          for(let t=0;t<6;t++) S[(base+r)*N+base+t]+=wu*ju[t]+wv*jv[t];
          S[(N-1)*N+base+r]+=wu*fu+wv*fv;
          g[base+r]+=ju[r]*ru+jv[r]*rv;
          for(let t=0;t<3;t++) E[s+3*r+t]=wu*pu[t]+wv*pv[t];
        }
        const wu=a*fu+b*fv,wv=b*fu+d*fv;
        S[N*N-1]+=wu*fu+wv*fv;g[N-1]+=fu*ru+fv*rv;
        for(let t=0;t<3;t++) Ef[t]+=wu*pu[t]+wv*pv[t];
        const p0=a*pu[0]+b*pv[0],q0=b*pu[0]+d*pv[0],p1=a*pu[1]+b*pv[1],q1=b*pu[1]+d*pv[1],p2=a*pu[2]+b*pv[2],q2=b*pu[2]+d*pv[2];
        c0+=p0*pu[0]+q0*pv[0];c1+=p0*pu[1]+q0*pv[1];c2+=p0*pu[2]+q0*pv[2];
        c3+=p1*pu[1]+q1*pv[1];c4+=p1*pu[2]+q1*pv[2];c5+=p2*pu[2]+q2*pv[2];
        b0+=pu[0]*ru+pv[0]*rv;b1+=pu[1]*ru+pv[1]*rv;b2+=pu[2]*ru+pv[2]*rv;
      }
      const l=1+damping, extra=1e-3;
      c0=c0*l+extra;c3=c3*l+extra;c5=c5*l+extra;
      const i0=c3*c5-c4*c4,i1=c2*c4-c1*c5,i2=c1*c4-c2*c3,det=c0*i0+c1*i1+c2*i2;
      const inv=[i0/det,i1/det,i2/det,(c0*c5-c2*c2)/det,(c1*c2-c0*c4)/det,(c0*c3-c1*c1)/det];
      Ci.set(inv,6*j);gp[3*j]=b0;gp[3*j+1]=b1;gp[3*j+2]=b2;
      const [k0,k1,k2,k3,k4,k5]=inv, y0=k0*b0+k1*b1+k2*b2,y1=k1*b0+k3*b1+k4*b2,y2=k2*b0+k4*b1+k5*b2;
      const count=start[j+1]-start[j];
      for(let r=0;r<6*count;r++) {
        const a=E[3*r],b=E[3*r+1],d=E[3*r+2];
        EC[3*r]=a*k0+b*k1+d*k2;EC[3*r+1]=a*k1+b*k3+d*k4;EC[3*r+2]=a*k2+b*k4+d*k5;
      }
      if(K) {
        for(let s=0;s<count;s++) which[s]=cam[start[j]+s];
        K.eliminate(S.byteOffset,N,E.byteOffset,EC.byteOffset,which.byteOffset,count);
      }
      for(let s=0;s<count;s++) {
        const A=6*cam[start[j]+s];
        for(let r=0;r<6;r++) {
          const i=3*(6*s+r), a=EC[i],b=EC[i+1],d=EC[i+2], row=(A+r)*N;
          if(!K) for(let t=0;t<count;t++) {
            const B=6*cam[start[j]+t];
            if(B>A) continue;
            for(let q=0,k=18*t;q<6;q++,k+=3) S[row+B+q]-=a*E[k]+b*E[k+1]+d*E[k+2];
          }
          S[(N-1)*N+A+r]-=a*Ef[0]+b*Ef[1]+d*Ef[2];
          g[A+r]-=E[i]*y0+E[i+1]*y1+E[i+2]*y2;
        }
      }
      const f0=Ef[0]*k0+Ef[1]*k1+Ef[2]*k2,f1=Ef[0]*k1+Ef[1]*k3+Ef[2]*k4,f2=Ef[0]*k2+Ef[1]*k4+Ef[2]*k5;
      S[N*N-1]-=f0*Ef[0]+f1*Ef[1]+f2*Ef[2];g[N-1]-=Ef[0]*y0+Ef[1]*y1+Ef[2]*y2;
      Es[j]=[E.slice(0,18*count),Ef.slice()];
    }
    for(let i=0;i<N;i++) {diag[i]=S[i*N+i];S[i*N+i]=diag[i]*(1+damping)+1e-6;}
    const step=cholesky(S,g,N);
    if(!step) {damping*=10;if(damping>1e6) break;continue;}
    const next=cams.map((c,k)=>turned(c,step.subarray(6*k,6*k+3),step.subarray(6*k+3,6*k+6),Math.exp(Math.max(-.2,Math.min(.2,step[N-1])))));
    const moved=new Float64Array(3*m);
    for(let j=0;j<m;j++) {
      const [e,ef]=Es[j]; let a=gp[3*j]-ef[0]*step[N-1],b=gp[3*j+1]-ef[1]*step[N-1],d=gp[3*j+2]-ef[2]*step[N-1];
      for(let o=start[j],k=0;o<start[j+1];o++) for(let r=0;r<6;r++,k+=3) {
        const s=step[6*cam[o]+r];a-=e[k]*s;b-=e[k+1]*s;d-=e[k+2]*s;
      }
      const i=6*j;
      moved[3*j]=X[3*j]+Ci[i]*a+Ci[i+1]*b+Ci[i+2]*d;
      moved[3*j+1]=X[3*j+1]+Ci[i+1]*a+Ci[i+3]*b+Ci[i+4]*d;
      moved[3*j+2]=X[3*j+2]+Ci[i+2]*a+Ci[i+4]*b+Ci[i+5]*d;
    }
    const now=total(next,moved);
    if(now<cost) {
      const gain=(cost-now)/cost;
      cams=next;X=moved;cost=now;damping=Math.max(1e-7,damping*.2);
      if(gain<2e-3) break;
    } else {damping*=8;if(damping>1e6) break;}
  }
  return {cams,X,Ci};
}

// Best similarity taking points x to y (Horn's quaternion, by power iteration), weighted.
function similarity(x,y,w) {
  const mx=[0,0,0],my=[0,0,0],S=new Float64Array(9);
  let sum=0,vx=0,vy=0;
  for(let i=0;i<w.length;i++) {sum+=w[i];for(let k=0;k<3;k++) {mx[k]+=w[i]*x[3*i+k];my[k]+=w[i]*y[3*i+k];}}
  for(let k=0;k<3;k++) {mx[k]/=sum;my[k]/=sum;}
  for(let i=0;i<w.length;i++) for(let a=0;a<3;a++) {
    const u=x[3*i+a]-mx[a];
    vx+=w[i]*u*u;vy+=w[i]*(y[3*i+a]-my[a])**2;
    for(let b=0;b<3;b++) S[3*a+b]+=w[i]*u*(y[3*i+b]-my[b]);
  }
  const [xx,xy,xz,yx,yy,yz,zx,zy,zz]=S;
  const M=[[xx+yy+zz,yz-zy,zx-xz,xy-yx],[yz-zy,xx-yy-zz,xy+yx,zx+xz],[zx-xz,xy+yx,yy-xx-zz,yz+zy],[xy-yx,zx+xz,yz+zy,zz-xx-yy]];
  const shift=Math.max(...M.map(r=>r.reduce((s,v)=>s+Math.abs(v),0)));
  let q=[1,0,0,0];
  for(let k=0;k<200;k++) {
    const r=M.map((row,i)=>row.reduce((s,v,j)=>s+v*q[j],shift*q[i])), n=Math.hypot(...r);
    q=r.map(v=>v/n);
  }
  const [a,b,c,d]=q;
  const R=[a*a+b*b-c*c-d*d,2*(b*c-a*d),2*(b*d+a*c),2*(b*c+a*d),a*a-b*b+c*c-d*d,2*(c*d-a*b),2*(b*d-a*c),2*(c*d+a*b),a*a-b*b-c*c+d*d];
  const s=Math.sqrt(vy/vx);
  const t=[0,1,2].map(k=>my[k]-s*(R[3*k]*mx[0]+R[3*k+1]*mx[1]+R[3*k+2]*mx[2]));
  return {s,R,t};
}
const moveCamera=(c,{s,R,t})=>{
  const out=Array(9);
  for(let a=0;a<3;a++) for(let k=0;k<3;k++) out[3*a+k]=c.R[3*a]*R[3*k]+c.R[3*a+1]*R[3*k+1]+c.R[3*a+2]*R[3*k+2];
  const dot=a=>out[3*a]*t[0]+out[3*a+1]*t[1]+out[3*a+2]*t[2];
  return {...c,R:out,T:[s*c.T[0]-dot(0),s*c.T[1]-dot(1),s*c.T[2]+dot(2)]};
};

// Evens out what no two neighbours agree on, the grain of the matching: a tenth of a millimetre on average. On the
// rendered videos this turns the surface closer to the truth and leaves its distance as it was; more of it eats features.
const fair=(p,ring)=>{
  const n=p.length/3;
  return follow(p,new Float64Array(p.length),p,new Float64Array(n),new Float64Array(n).fill(1),ring,FAIR,1,40,1);
};

// One depth per vertex along its reference ray, from all its views at once.
function sweep(cams,images,level,p,normal,seen,limit,least,noise,before=null,even=null) {
  const n=p.length/3, spacing=sampling(cams,images,level);
  const e=frames(normal,spacing), {offset,weight,sure}=before||{offset:new Float64Array(n),weight:new Float64Array(n),sure:new Float64Array(n)};
  noise*=2**level;
  const reach=5*spacing, slot=Array.from({length:limit},()=>new Float64Array(8));
  for(let i=0;i<n;i++) {
    if(weight[i]) continue;
    const pair=partners(cams,seen,p,i,limit,even);
    if(!pair || pair.others.length<2) continue;
    const {ref,others,friends}=pair, c=cams[ref].centre, x=p[3*i],y=p[3*i+1],z=p[3*i+2];
    locate(cams[ref],images[ref][level],x,y,z,e,6*i);
    if(!template(images[ref][level],cams,images,level,friends,x,y,z,e,6*i)) continue;
    let rx=x-c[0],ry=y-c[1],rz=z-c[2];const len=Math.hypot(rx,ry,rz);
    const ray=[rx/len,ry/len,rz/len,0,0,0];
    others.forEach((k,s)=>{
      const img=images[k][level];
      locate(cams[k],img,x,y,z,ray,0);const du=at[2],dv=at[4];
      locate(cams[k],img,x,y,z,e,6*i);
      const det=at[2]*at[5]-at[3]*at[4];
      slot[s].set(at);slot[s][6]=(at[5]*du-at[3]*dv)/det;slot[s][7]=(at[2]*dv-at[4]*du)/det;
    });
    let h=0,info=0,used=0,left=0,tried=1,size=Infinity,bar=least-.25;
    for(let it=0;it<9;it++) {
      let num=0,den=0;used=0;left=0;tried=0;
      for(let s=0;s<others.length;s++) {
        at.set(slot[s].subarray(0,6));
        const qa=slot[s][6],qb=slot[s][7];
        if(probe(images[others[s]][level],h*qa,h*qb)<3) continue;
        tried++;const g=qa*found[0]+qb*found[1],err=found[2];
        const ncc=1-err/2;
        if(ncc<bar) continue;
        const w=(even ? even[others[s]][i] : 1)/(.04+err), hh=qa*qa*H[0]+2*qa*qb*H[1]+qb*qb*H[2];
        num+=w*g;den+=w*hh;used++;left+=err;
      }
      // Two views must look alike to be believed. In a grainy film none do, but a dozen that agree on one depth say as much.
      if(it===3 && used<MANY) bar=least;
      if(used<(bar<least && it>3 ? MANY : 2) || !(den>0)) {used=0;break;}
      const step=Math.max(-1.5*spacing,Math.min(1.5*spacing,num/den));
      h+=step;info=den;size=Math.abs(step);
      if(Math.abs(h)>reach) {used=0;break;}
      if(size<.01*spacing) break;
    }
    if(used<2 || size>.3*spacing) continue;
    const slope=-(ray[0]*normal[3*i]+ray[1]*normal[3*i+1]+ray[2]*normal[3*i+2]);
    offset[i]=-h*slope;
    // info is the curvature of the match in h, weighted by 1/(.04+residual).
    const variance=2*(left/used)/AREA/(info*(.04+left/used))*slope*slope;
    sure[i]=4**-level*noise*noise/(variance+noise*noise);
    weight[i]=sure[i]*Math.max(.02,Math.min(1,(used/tried-.1)/.4));   // the fewer agree, the less it is worth
  }
  return {offset,weight,sure};
}

// Occlusion is tested against the mesh one level coarser, whose vertices are the first of the finer one's.
function look(cams,p,normal,triangles) {
  for(const c of cams) c.centre=centre(c);
  if(!K) return cams.map(c=>visibility(c,p,normal,triangles));
  const n=p.length/3, held=[["points of the mesh",p,Float64Array],["normals",normal,Float64Array],["triangles",triangles,Uint32Array]];
  for(const [name,v,Type] of held) K.array(name,Type,v.length);
  for(const [name,,k,Type] of [["camera",0,16,Float64Array],["grid",0,Z*Z,Float32Array],["places",0,3*n,Float64Array],["cosine",0,n,Float32Array]]) K.array(name,Type,k);
  const [P,N,F]=held.map(([name,v,Type])=>{const a=K.array(name,Type,v.length);a.set(v);return a.byteOffset;});
  const lens=K.array("camera",Float64Array,16), grid=K.array("grid",Float32Array,Z*Z), places=K.array("places",Float64Array,3*n), cos=K.array("cosine",Float32Array,n);
  return cams.map(c=>{
    lens.set([...c.R,...c.T,c.f,...c.centre]);
    K.see(P,N,n,F,triangles.length,lens.byteOffset,grid.byteOffset,Z,places.byteOffset,cos.byteOffset);
    return cos.slice();
  });
}

// The profile. Seen from the side, forehead, nose, lips and chin end against the background, and that line owes
// nothing to skin texture or to highlights, which sit behind a shiny curved nose tip and would pull it in. Where the
// surface turns away from a side view with nothing behind it, look for the image edge along its normal.
const light=v=>230*((v/255+.055)/1.055)**2.4;         // a blurred edge lies in its middle in light, not in the picture's values
function profile(cams,images,p,normal,reach,strip,turnedBy,ring) {
  const n=p.length/3, found=Array.from({length:n},()=>[]);
  cams.forEach((cam,k)=>{
    const {R,T,f,cx,cy}=cam, side=R[2], up=R[5];
    if(Math.abs(side)<turnedBy) return;
    const img=images[k].color, s=img.scale, C=cam.centre, {width,height,data}=img;
    // Where the mesh covers the image, on a coarse grid whose cells are about as wide as the vertices are apart.
    const cell=4, gw=Math.ceil(width/cell)+3,gh=Math.ceil(height/cell)+3, mask=new Uint8Array(gw*gh);
    const xs=new Float64Array(n),ys=new Float64Array(n);
    for(let i=0,q=0;i<n;i++,q+=3) {
      const d=T[2]-R[6]*p[q]-R[7]*p[q+1]-R[8]*p[q+2];
      xs[i]=(cx+f*(R[0]*p[q]+R[1]*p[q+1]+R[2]*p[q+2]+T[0])/d-img.x0)*s-.5;
      ys[i]=(cy-f*(R[3]*p[q]+R[4]*p[q+1]+R[5]*p[q+2]+T[1])/d-img.y0)*s-.5;
      const x=Math.round(xs[i]/cell),y=Math.round(ys[i]/cell);
      if(x<1||y<1||x>=gw-1||y>=gh-1) continue;
      const o=y*gw+x;
      mask[o]=mask[o-1]=mask[o+1]=mask[o-gw]=mask[o+gw]=1;
    }
    const count=2*reach+7, line=new Float64Array(3*count);
    for(let i=0,q=0;i<n;i++,q+=3) {
      if(Math.abs(p[q])>strip) continue;
      const a=C[0]-p[q],b=C[1]-p[q+1],c=C[2]-p[q+2], nx=normal[q],ny=normal[q+1],nz=normal[q+2];
      const dist=Math.hypot(a,b,c);
      const lean=(a*nx+b*ny+c*nz)/dist;
      if(Math.abs(lean)>.17) continue;
      // The outline is not this vertex but the place beyond it where the surface has turned away altogether: how far that
      // stands out follows from how fast it curves along the line of sight.
      const vx=a/dist-lean*nx,vy=b/dist-lean*ny,vz=c/dist-lean*nz;
      let turn=0,way=0;
      for(let r=ring.start[i];r<ring.start[i+1];r++) {
        const j=3*ring.index[r], s=(p[j]-p[q])*vx+(p[j+1]-p[q+1])*vy+(p[j+2]-p[q+2])*vz;
        turn+=s*((normal[j]-nx)*vx+(normal[j+1]-ny)*vy+(normal[j+2]-nz)*vz);way+=s*s;
      }
      const past=lean*lean/2*way/turn;
      if(!(turn>.05*way && past<.1)) continue;
      let mx=R[0]*nx+R[1]*ny+R[2]*nz, my=-(R[3]*nx+R[4]*ny+R[5]*nz);const l=Math.hypot(mx,my);
      mx/=l;my/=l;
      if(mx*side-my*up<.35) continue;
      let open=true;
      for(let t=2.5;t<8 && open;t++) {
        const x=Math.round(xs[i]/cell+t*mx),y=Math.round(ys[i]/cell+t*my);
        if(x>=0&&y>=0&&x<gw&&y<gh&&mask[y*gw+x]) open=false;
      }
      if(!open) continue;
      let ok=true;
      for(let t=-reach-3,j=0;t<=reach+3;t++,j++) {
        let r=0,g=0,l=0;
        for(let o=-1;o<=1;o++) {
          const x=xs[i]+t*mx-o*my,y=ys[i]+t*my+o*mx, ix=Math.floor(x),iy=Math.floor(y);
          if(ix<0||iy<0||ix>=width-1||iy>=height-1) {ok=false;break;}
          const fx=x-ix,fy=y-iy,q=3*(iy*width+ix),d=q+3*width;
          const mix=c=>(1-fy)*((1-fx)*data[q+c]+fx*data[q+3+c])+fy*((1-fx)*data[d+c]+fx*data[d+3+c]);
          r+=mix(0);g+=mix(1);l+=mix(2);
        }
        if(!ok) break;
        line[3*j]=light(r/3);line[3*j+1]=light(g/3);line[3*j+2]=light(l/3);
      }
      if(!ok) continue;
      const step=(j,c)=>line[3*j+3+c]+line[3*j+6+c]-line[3*j-3+c]-line[3*j-6+c];
      const edge=j=>Math.hypot(step(j,0),step(j,1),step(j,2))/2;
      let best=0,where=0,mean=0;
      for(let j=2;j<count-2;j++) {
        const g=edge(j);mean+=g;
        if(g>best) {best=g;where=j;}
      }
      mean=(mean-best)/(count-5);
      if(best<5 || best<2.2*mean || where<4 || where>count-5) continue;
      const g0=edge(where-1),g1=edge(where+1), sub=(g0-g1)/(2*(g0-2*best+g1)||1);
      found[i].push((where+sub-reach-3)/s*dist/f-past);
    }
  });
  const offset=new Float64Array(n),weight=new Float64Array(n);
  found.forEach((v,i)=>{
    if(!v.length) return;
    v.sort((a,b)=>a-b);
    const m=v[v.length>>1], near=v.filter(x=>Math.abs(x-m)<.08);
    if(near.length<v.length/2) return;
    offset[i]=near.reduce((a,b)=>a+b,0)/near.length;weight[i]=.3*Math.min(1,.35*near.length);
  });
  return {offset,weight};
}

function landmarkShift(cams,p,normal) {
  const all=[];
  cams.forEach(({R,T,f,of})=>{
    const {xy,f:g,view}=of;
    for(let i=0,q=0;i<xy.length;i++,q+=3) {
      if(view[0]*normal[q]+view[1]*normal[q+1]+view[2]*normal[q+2]<.4) continue;
      const d=T[2]-R[6]*p[q]-R[7]*p[q+1]-R[8]*p[q+2];
      all.push(Math.hypot(f*(R[0]*p[q]+R[1]*p[q+1]+R[2]*p[q+2]+T[0])/d-g*xy[i][0],f*(R[3]*p[q]+R[4]*p[q+1]+R[5]*p[q+2]+T[1])/d-g*xy[i][1]));
    }
  });
  return all.sort((a,b)=>a-b)[all.length>>1];
}

// What of a view is light and not skin. A vertex keeps its colour while the head turns; what changes from view to view is
// the light on it, and where that changes from one vertex to the next within one view there is the edge of a shadow or
// of a highlight, which slides over the skin and would be matched as if it were a mark on it. For each view and vertex:
// how far it can be trusted, 1 in even light. Colours are read at half size.
const EDGE=.05;                                        // of a tone, from a vertex to the next: half trusted
const LINEAR=Float32Array.from({length:256},(_,i)=>{const v=i/255;return v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;});
function evenness(cams,images,p,seen,ring,far) {
  const n=p.length/3, m=cams.length, tone=cams.map(()=>new Float32Array(n));    // 0: not seen
  for(let k=0;k<m;k++) {
    const {R,T,f,cx,cy}=cams[k], {data,width,height,scale,x0,y0}=images[k].color, out=tone[k], cos=seen[k];
    for(let i=0,q=0;i<n;i++,q+=3) {
      if(!(cos[i]>.25)) continue;
      const d=T[2]-R[6]*p[q]-R[7]*p[q+1]-R[8]*p[q+2];
      const a=Math.floor((cx+f*(R[0]*p[q]+R[1]*p[q+1]+R[2]*p[q+2]+T[0])/d-x0)*scale);
      const b=Math.floor((cy-f*(R[3]*p[q]+R[4]*p[q+1]+R[5]*p[q+2]+T[1])/d-y0)*scale);
      if(a<1 || b<1 || a>=width-1 || b>=height-1) continue;
      let sum=0;
      for(let v=-1,o=3*((b-1)*width+a-1);v<=1;v++,o+=3*width-9) for(let u=0;u<3;u++,o+=3) sum+=.35*LINEAR[data[o]]+.65*LINEAR[data[o+1]];
      out[i]=Math.log(sum/9+.004) || 1e-6;
    }
  }
  // Per vertex its own tone, the middle of all views', and per view its exposure. Some forty views say what the middle is.
  const list=new Float32Array(m), exposure=new Float32Array(m), own=new Float32Array(n), step=Math.max(1,Math.floor(m/40));
  const middle=()=>{
    for(let i=0;i<n;i++) {
      let c=0;for(let k=i%step;k<m;k+=step) {const v=tone[k][i];if(v) list[c++]=v-exposure[k];}
      own[i]=c ? list.subarray(0,c).sort()[c>>1] : 0;
    }
  };
  middle();
  const spare=new Float32Array(n);
  for(let k=0;k<m;k++) {
    const t=tone[k];let c=0;
    for(let i=0;i<n;i+=3) if(t[i] && own[i]) spare[c++]=t[i]-own[i];
    exposure[k]=c ? spare.subarray(0,c).sort()[c>>1] : 0;
  }
  middle();
  const {start,index}=ring;
  return tone.map(t=>{
    let edge=new Float32Array(n), next=new Float32Array(n);
    for(let i=0;i<n;i++) {
      if(!t[i]) continue;
      const here=t[i]-own[i];
      let s=0,c=0;
      for(let q=start[i];q<start[i+1];q++) {const j=index[q];if(t[j]) {const e=t[j]-own[j]-here;s+=e*e;c++;}}
      edge[i]=c ? s/c : 0;
    }
    for(let r=0;r<far;r++) {
      for(let i=0;i<n;i++) {let e=edge[i];for(let q=start[i];q<start[i+1];q++) {const v=.8*edge[index[q]];if(v>e) e=v;}next[i]=e;}
      [edge,next]=[next,edge];
    }
    for(let i=0;i<n;i++) edge[i]=1/(1+edge[i]/EDGE**2);
    return edge;
  });
}

// Coarse to fine: the pyramid level matched in each round, the mesh level moved and how stiff it is. Tuned on four of the
// eight rendered videos of tools/face_video; the other four only report.
const ONWARD=3;                                         // the round before which the views without landmarks join
const ROUNDS=[[2,1,3],[1,1,1.5],[0,1,1.5],[0,2,3],[0,2,3]], NOISE=.02, CROWD=100, FAIR=60;
const PARTNERS=cams=>cams.length>CROWD ? 40 : 24;
const MANY=12, FRIENDS=8, CLOSE=Math.cos(12*Math.PI/180), APART=Math.cos(4*Math.PI/180);

const FEW=40, LEAST=10;                                         // points that hold a view well
// Two sets of tracks as one. A point found in both counts as two: each brings its own certainty.
function together(a,b) {
  const shift=a.cam.length;
  return {ids:a.ids.concat(b.ids),start:a.start.concat(b.start.slice(1).map(v=>v+shift)),cam:a.cam.concat(b.cam),U:a.U.concat(b.U),V:a.V.concat(b.V),W:a.W.concat(b.W)};
}

/** One round's cameras: match the level-1 vertices, adjust, and put the result back on the template's
 * axes, since the adjustment leaves position, turn and size free. Null when too little of the skin can be matched. */
function settle(cams,images,level,p,levels,fine,first) {
  const normal=vertexNormals(p,levels[fine].triangles), seen=look(cams,p,normal,levels[1].triangles);
  const even=first ? null : evenness(cams,images,p,seen,neighbours(levels[fine]),level);
  const stride=cams.length>40 ? 2 : 1;
  const at=(l,from=0)=>match(cams,images,l,p,normal,seen,{limit:PARTNERS(cams),reach:l?5:4,least:first||from?.7:.8,count:levels[1].n,stride,from,even});
  const held=t=>{const n=new Uint32Array(cams.length);t.cam.forEach(k=>n[k]++);return n;};
  let track=at(level), per=held(track);
  // A grainy or soft view shows nothing fine, yet it is not a bad one: what the next coarser size finds in it holds it as well.
  for(let l=level+1;l<3 && per.some(v=>v<FEW);l++) {track=together(track,at(l));per=held(track);}
  // Nor is one from far to the side, which shares little with the others: the vertices left out so far may hold it.
  if(stride>1 && per.some(v=>v<FEW/2)) {track=together(track,at(level,1));per=held(track);}
  const m=track.ids.length;
  if(m<120) return null;
  if(per.some(v=>v<LEAST)) {                            // smeared or badly placed views: go on without them
    const good=per.reduce((n,v)=>n+(v>=LEAST),0), fit=k=>per[k]>=LEAST;
    if(good<cams.length && good>=Math.max(3,.6*cams.length))
      return settle(cams.filter((_,k)=>fit(k)),images.filter((_,k)=>fit(k)),level,p,levels,fine,first);
    return null;
  }
  const home=new Float64Array(3*m), w=new Float64Array(m).fill(1);
  track.ids.forEach((i,j)=>home.set(p.subarray(3*i,3*i+3),3*j));
  const {cams:next,X}=adjust(cams,home.slice(),track,8);
  let S;
  for(let k=0;k<4;k++) {
    S=similarity(X,home,w);
    for(let j=0;j<m;j++) {
      let e=0;
      for(let a=0;a<3;a++) e+=(S.s*(S.R[3*a]*X[3*j]+S.R[3*a+1]*X[3*j+1]+S.R[3*a+2]*X[3*j+2])+S.t[a]-home[3*j+a])**2;
      w[j]=1/(1+e/.03);
    }
  }
  return {cams:next.map(c=>moveCamera(c,S)),images};
}

/** One round's surface: the profile first, then each vertex's depth, and the smoothest surface that meets both. */
function reshape(cams,images,level,p,rest,levels,fine,stiffness,least,prior) {
  const mesh=levels[fine], ring=neighbours(mesh), along=(a,b,n,i)=>
    (a[3*i]-b[3*i])*n[3*i]+(a[3*i+1]-b[3*i+1])*n[3*i+1]+(a[3*i+2]-b[3*i+2])*n[3*i+2];
  for(const c of cams) c.centre=centre(c);
  const outline=profile(cams,images,p,vertexNormals(p,mesh.triangles),[8,14,20][level],1.6,.75,ring);
  const start=p;
  p=follow(p,p,vertexNormals(p,mesh.triangles),outline.offset,outline.weight,ring,10,.1*2**level);
  const normal=vertexNormals(p,mesh.triangles), seen=look(cams,p,normal,levels[1].triangles);
  // Smooth skin shows nothing fine: what one level cannot place, the next coarser one tries.
  let found=null;
  const even=evenness(cams,images,p,seen,ring,level);
  for(let l=level;l<3;l++) found=sweep(cams,images,l,p,normal,seen,PARTNERS(cams),least-.05*(l-level),NOISE,found,even);
  const {offset,weight,sure}=found;
  for(let i=0;i<weight.length;i++) if(outline.weight[i]) {
    const left=outline.offset[i]-along(p,start,normal,i), w=2*outline.weight[i];
    offset[i]=(weight[i]*offset[i]+w*left)/(weight[i]+w);weight[i]+=w;sure[i]+=w;
  }
  // The surface so far says what kind of face this is; the likeliest one of that kind then takes the template's place.
  let next=follow(p,rest,normal,offset,weight,ring,stiffness,3*NOISE*2**level);
  const kin=prior && likeliest(prior,levels,next,weight,ring,fine,{kernel:K});
  let like=null;
  if(kin) {
    const to=kin.at(3);
    like=laid(next,vertexNormals(next,mesh.triangles),to,vertexNormals(to,levels[3].triangles),neighbours(levels[3]));
    next=follow(p,like,normal,offset,weight,ring,1.5*stiffness,3*NOISE*2**level);
  }
  return {p:next,weight:sure,like};
}

// ---- views in which no landmarks were found ------------------------------------------------------------------------------
// A detector of faces loses them some 70 degrees from the front, where the profile is still to come. Such a view is placed by the
// skin itself: small patches of the surface found so far are looked for in it, as they look in the views already placed, going out
// from the last of those a few degrees at a time.
const BOLD=[1,.5,0,1.6];                                // how much of the last turn to go on with, tried in this order
/** Where a view stands from patches seen in `placed` ones: {cam, count, like} or null. */
function resect(guess,img,placed,p,normal,triangles,many) {
  let cam=guess,like=0,count=0;
  levels: for(const [level,reach,least,rounds] of [[2,7,.55,3],[1,6,.6,2],[0,5,.6,2]]) for(let round=0;round<rounds;round++) {
    cam.centre=centre(cam);
    const seen=visibility(cam,p,normal,triangles), spacing=1.25*cam.T[2]/cam.f/img[level].scale, e=frames(normal,spacing);
    const rows=[];let all=0;
    const dir=(c,x,y,z)=>{const a=c[0]-x,b=c[1]-y,d=c[2]-z,n=Math.sqrt(a*a+b*b+d*d);return [a/n,b/n,d/n];};
    for(let i=0;i<many;i++) {
      if(!(seen[i]>.25)) continue;
      const x=p[3*i],y=p[3*i+1],z=p[3*i+2],v=dir(cam.centre,x,y,z);let ref=null,best=.25;
      for(const k of placed) {
        if(!(k.seen[i]>.3)) continue;
        const u=dir(k.cam.centre,x,y,z),c=u[0]*v[0]+u[1]*v[1]+u[2]*v[2];if(c<.8) continue;
        const s=k.seen[i]*(c-.7);if(ref===null || s>best) {best=s;ref=k;}
      }
      if(!ref) continue;
      locate(ref.cam,ref.img[level],x,y,z,e,6*i);
      if(!template(ref.img[level],null,null,level,[],x,y,z,e,6*i)) continue;
      const det=H[0]*H[2]-H[1]*H[1],trace=H[0]+H[2];if(det<2e-3*trace*trace || det<1e-9) continue;
      all++;locate(cam,img[level],x,y,z,e,6*i);
      let a=0,b=0,ncc=-1,ok=false;
      for(let it=0;it<10;it++) {
        if(probe(img[level],a,b)<3) {ok=false;break;}
        const ga=found[0],gb=found[1];ncc=1-found[2]/2;
        let sa=(H[2]*ga-H[1]*gb)/det,sb=(H[0]*gb-H[1]*ga)/det;const size=Math.hypot(sa,sb);if(size>1.5) {sa*=1.5/size;sb*=1.5/size;}
        a+=sa;b+=sb;ok=Math.abs(a)<reach && Math.abs(b)<reach;if(!ok || size<.02) break;
      }
      if(!ok || ncc<least) continue;
      const s=img[level].scale;
      rows.push([i,(at[0]+a*at[2]+b*at[3]+.5)/s+img[level].x0-cam.cx,cam.cy-(at[1]+a*at[4]+b*at[5]+.5)/s-img[level].y0,ncc]);
    }
    // A grainy or soft picture shows nothing fine: then the coarser sizes have said all there is.
    if(rows.length<60 || rows.length<.3*all) {if(level===2) return null;break levels;}
    // Six numbers from hundreds of places; what does not go with the rest counts for less and less.
    const sizes=[];
    for(let it=0;it<12;it++) {
      const A=new Float64Array(36),g=new Float64Array(6),{R,T,f}=cam,errs=[];
      const rest=rows.map(([i,U,V])=>{
        const x=p[3*i],y=p[3*i+1],z=p[3*i+2],dep=T[2]-R[6]*x-R[7]*y-R[8]*z,u=(R[0]*x+R[1]*y+R[2]*z+T[0])/dep,v=(R[3]*x+R[4]*y+R[5]*z+T[1])/dep,eu=U-f*u,ev=V-f*v;
        errs.push(Math.hypot(eu,ev));return [dep,u,v,eu,ev];});
      const mid=errs.slice().sort((a,b)=>a-b)[errs.length>>1]+.3/img[level].scale;sizes.push(mid);
      rest.forEach(([dep,u,v,eu,ev],k)=>{
        const w=rows[k][3]/(1+(errs[k]/(2*mid))**2)**2, q=f/dep,X0=u*dep-T[0],Y0=v*dep-T[1],Z0=T[2]-dep;
        const ju=[q*u*Y0,q*(Z0-u*X0),-q*Y0,q,0,q*u],jv=[q*(-Z0+v*Y0),-q*v*X0,q*X0,0,q,q*v];
        for(let r=0;r<6;r++) {g[r]+=w*(ju[r]*eu+jv[r]*ev);for(let t=0;t<6;t++) A[6*r+t]+=w*(ju[r]*ju[t]+jv[r]*jv[t]);}
      });
      for(let r=0;r<6;r++) A[7*r]*=1+1e-6;
      const kernel=K;K=null;const step=cholesky(A,g,6);K=kernel;if(!step) return null;
      cam=turned(cam,step.subarray(0,3),step.subarray(3,6),1);
      if(Math.hypot(...step)<1e-5) break;
    }
    if(level===2) {count=rows.length;like=count/Math.max(1,all);}
    cam.off=sizes.at(-1);
  }
  return {cam,count,like};
}
const between=(a,b)=>{                                 // the turn that takes one rotation to the other, as an axis times an angle
  const M=Array(9);for(let r=0;r<3;r++) for(let c=0;c<3;c++) M[3*r+c]=b[3*r]*a[3*c]+b[3*r+1]*a[3*c+1]+b[3*r+2]*a[3*c+2];
  const angle=Math.acos(Math.max(-1,Math.min(1,(M[0]+M[4]+M[8]-1)/2))),s=2*Math.sin(angle)||1;
  return [(M[7]-M[5])/s*angle,(M[2]-M[6])/s*angle,(M[3]-M[1])/s*angle];
};
// Near a profile the detector still finds landmarks, but may put them where the face is not, above all when hair hangs beside it. From STEEP
// (the sine of the angle) on, and wherever a view stands apart from those before and after it, the skin is asked instead.
const STEEP=.8;
/** Which of the views ({cam, time}, all with landmarks) have a place that is not to be relied on. */
export function doubtful(views) {
  const row=[...views].sort((a,b)=>a.time-b.time), far=(a,b)=>b && Math.abs(a.time-b.time)<700 && Math.hypot(...between(a.cam.R,b.cam.R))>.1+.0012*Math.abs(a.time-b.time);
  const steep=k=>Math.abs(k.cam.R[6]), apart=new Set(row.filter((k,i)=>steep(k)>.6 && (far(k,row[i-1]) || far(k,row[i+1]))));
  // There has to be something to start from on either side: if nothing better, the least steep.
  const out=new Set();
  for(const side of [1,-1]) {
    const own=row.filter(k=>side*k.cam.R[6]>.6).sort((a,b)=>apart.has(a)-apart.has(b) || steep(a)-steep(b));
    own.forEach((k,i)=>{if(i && (apart.has(k) || steep(k)>STEEP)) out.add(k);});
  }
  return out;
}
/** Places the `beyond` frames {crop, time, ...} among the cameras, and those anew whose landmarks are in doubt; gives {cams,images} with those that could be. */
function onward(cams,images,beyond,p,levels,fine) {
  const normal=vertexNormals(p,levels[fine].triangles),triangles=levels[1].triangles,many=levels[1].n;
  for(const c of cams) c.centre=centre(c);
  const timed=cams.map((cam,k)=>({cam,img:images[k],time:cam.of.frame.time})).filter(k=>Number.isFinite(k.time)), doubt=doubtful(timed), placed=timed.filter(k=>!doubt.has(k));
  const sides=placed.filter(k=>Math.abs(k.cam.R[6])>.6).map(k=>({...k,seen:visibility(k.cam,p,normal,triangles)})), left=[...beyond,...[...doubt].map(k=>({...k.cam.of.frame,landmarks:null,own:k}))], got=[], moved=new Set();
  while(left.length && sides.length) {
    // The one that is closest in time to a view that has its place.
    let who=0,from=null,gap=Infinity;
    left.forEach((f,i)=>{for(const k of sides) {const d=Math.abs(k.time-f.time);if(d<gap) {gap=d;who=i;from=k;}}});
    const [frame]=left.splice(who,1);if(gap>1500) break;
    const img=frame.own?.img ?? frame.pyramid ?? pyramid(frame.crop), way=Math.sign(frame.time-from.time)||1;
    // The turn so far, from the view before that one.
    const back=[...placed,...sides].filter(k=>way*(from.time-k.time)>30 && way*(from.time-k.time)<700).sort((a,b)=>way*(b.time-a.time))[0];
    const rate=back ? between(back.cam.R,from.cam.R).map(v=>v*gap/Math.abs(from.time-back.time)) : [0,0,0], slid=back ? from.cam.T.map((v,k)=>(v-back.cam.T[k])*gap/Math.abs(from.time-back.time)) : [0,0,0];
    let best=null;
    for(const bold of frame.own ? [...BOLD,null] : BOLD) {                      // at last from where its landmarks put it
      const base={...(bold===null ? frame.own.cam : from.cam),of:undefined};
      const start=turned(base,rate.map(v=>v*bold),[bold*slid[0],bold*slid[1],-bold*slid[2]],1);
      const r=resect(start,img,sides,p,normal,triangles,many);
      if(r && (!best || r.count*r.like>best.count*best.like)) best=r;
      if(best && best.like>.6 && best.count>120) break;
    }
    if(frame.own) moved.add(frame.own.cam);
    if(!best || best.count<60 || best.like<.3) continue;
    const same=frame.own && Math.hypot(...between(frame.own.cam.R,best.cam.R))<.06;           // then its landmarks are right as well
    const cam={...best.cam,of:same ? frame.own.cam.of : {frame:{...frame,own:null},xy:[],f:best.cam.f,view:[0,0,1]}};cam.centre=centre(cam);
    got.push({cam,img});sides.push({cam,img,time:frame.time,seen:visibility(cam,p,normal,triangles)});
  }
  const kept=cams.map((c,k)=>k).filter(k=>!moved.has(cams[k]));
  return {cams:kept.map(k=>cams[k]).concat(got.map(g=>g.cam)),images:kept.map(k=>images[k]).concat(got.map(g=>g.img))};
}

// ---- ears, jaw and neck -----------------------------------------------------------------------------------------------------
// The level matched, the largest step in centimetres, how stiff, in each round.
const EAR=1e-4;  // an ear is thin and folded: moved corner by corner it tears, so it goes along as it is
const FADE=30,BROAD=6;  // rounds of evening out with the neighbours: how the movement ends, and what of it is kept
const BESIDE=[[2,.45,3],[1,.25,3],[1,.15,2.5]];
/** The surface beside the face, once it is roughly in place, moved to where the views agree best, as the face was: flat `positions` (which are
 * left as they are), `triangles`, `first`: the first corner that is an ear's, `free` (0 to 1: how far each corner may go by what is found), u: a centimetre. views: [{cam,picture,mask,fine}] as hair.js has them.
 * Resolves to {positions, sure (0 to 1, by corner)}. */
export function refineBeside({positions,triangles,free,first},views,u,kernel=null) {
  K=startKernel(kernel);
  try {
    const n=positions.length/3, ring=neighbours({triangles,n}), rest=Float64Array.from(positions), images=views.map(v=>pyramid(v.fine||v.picture));
    const cams=views.map(v=>camera({...v.cam,frame:v.cam.frame})), sure=new Float32Array(n);let p=rest.slice();
    for(const [level,most,stiff] of BESIDE) {
      const normal=vertexNormals(p,triangles), seen=look(cams,p,normal,triangles).map((cos,k)=>{
        // What hair covers in a view is not skin there.
        const {mask,picture:{width:w,height:h,scale,x0,y0}}=views[k],{R,T,f,cx,cy}=cams[k],out=cos.slice();
        for(let i=0,q=0;i<n;i++,q+=3) {
          if(!free[i]) {out[i]=0;continue;}
          if(!out[i]) continue;
          const d=T[2]-R[6]*p[q]-R[7]*p[q+1]-R[8]*p[q+2],x=Math.round((cx+f*(R[0]*p[q]+R[1]*p[q+1]+R[2]*p[q+2]+T[0])/d-x0)*scale-.5),y=Math.round((cy-f*(R[3]*p[q]+R[4]*p[q+1]+R[5]*p[q+2]+T[1])/d-y0)*scale-.5);
          if(x<2 || y<2 || x>=w-2 || y>=h-2 || Math.max(mask[y*w+x],mask[y*w+x-2],mask[y*w+x+2],mask[(y-2)*w+x],mask[(y+2)*w+x])>90) out[i]=0;
        }
        return out;
      });
      const {offset,weight,sure:held}=sweep(cams,images,level,p,normal,seen,16,.72,NOISE);
      for(let i=0;i<n;i++) {
        if(Math.abs(offset[i])>most*u) weight[i]=0;
        weight[i]*=free[i]*(i<first ? 1 : EAR);
        if(free[i]<1) weight[i]+=30*(1-free[i])**3;       // held where it is
        sure[i]=Math.max(.5*sure[i],held[i]>.1 && weight[i]>0 ? free[i]*held[i] : 0);
      }
      // Towards what it was, so that what no view shows goes along with what is beside it.
      p=follow(p,rest,normal,offset,weight,ring,stiff,.05*u*2**level,40,3);
    }
    // What was found is taken as broad forms only, each place by how surely it was seen, and fades out towards where nothing may move: beside the
    // face a single wrong match is a bump in its outline, and the end of what was looked at a step.
    const blur=(v,k,times)=>{for(let t=0;t<times;t++) {const o=v.slice();for(let i=0;i<n;i++) {if(i>=first) continue;for(let c=0;c<k;c++) {let s=0;for(let a=ring.start[i];a<ring.start[i+1];a++) s+=ring.weight[a]*o[k*ring.index[a]+c];v[k*i+c]=.4*o[k*i+c]+.6*s;}}}return v;};
    const inside=blur(Float32Array.from({length:n},(_,i)=>i<first && free[i]>.5 ? 1 : 0),1,FADE), moved=new Float32Array(4*n);
    for(let i=0;i<first;i++) {const w=free[i] ? sure[i]**2 : 0;for(let k=0;k<3;k++) moved[4*i+k]=w*(p[3*i+k]-rest[3*i+k]);moved[4*i+3]=w;}
    blur(moved,4,BROAD);
    for(let i=0;i<n;i++) {const t=i<first && free[i] ? Math.min(1,free[i])*Math.max(0,2*inside[i]-1)/(moved[4*i+3]+.02) : 0;for(let k=0;k<3;k++) p[3*i+k]=rest[3*i+k]+t*moved[4*i+k];}
    unfold(p,rest,triangles,ring,i=>!free[i]);
    return {positions:Float32Array.from(p),sure};
  } finally {K=null;}
}

/** Refine a landmark fit against its views' crops (one pyramid per camera of the fit). `control` is the flat control
 * cage that draws the fitted surface. Resolves to {positions (level 3, flat), cams, focal (of the long side),
 * supported (share of the surface with evidence), medianReprojectionPx (of the landmarks)}, or to null when the
 * photographs show too little or the answer is not one a face and a camera can give. */
export async function refineFace(cage,control,images,progress=()=>{},{prior=null,kernel=null,beyond=[]}={}) {
  K=startKernel(kernel);
  try {return await refine(cage,control,images.map(v=>Array.isArray(v) ? v : pyramid(v)),progress,prior,beyond);} finally {K=null;}
}
async function refine(cage,control,images,progress,prior,beyond) {
  const levels=hierarchy(cage.triangles), rest=[control];
  for(let k=1;k<=3;k++) rest.push(refineTo(levels,rest[k-1],k-1,k));
  let cams=cage.cams.map(c=>({...camera(c),of:c})), fine=ROUNDS[0][1], p=rest[fine], weight, like=null;
  for(const [round,[level,next,stiffness]] of ROUNDS.entries()) {
    p=refineTo(levels,p,fine,next);like&&=refineTo(levels,like,fine,next);fine=next;
    progress(round/ROUNDS.length);
    await pause();
    if(round===ONWARD) try {({cams,images}=onward(cams,images,beyond,p,levels,fine));} catch(e) {if(e instanceof RangeError) throw e; /* No room: fewer of all, rather than none of the sides. Otherwise without them, as before. */ }
    const settled=settle(cams,images,level,p,levels,fine,round===0);
    if(!settled) {
      if(round<2) return null;
      break;                                         // too soft for the finest match: keep what the coarser ones found
    }
    ({cams,images}=settled);
    ({p,weight,like}=reshape(cams,images,level,p,like ?? rest[fine],levels,fine,stiffness,round===0?.6:.75,prior));
    // Early on, start the next round from the likeliest face itself: a dent once made would be matched from its bottom.
    if(like && round<3) p=like;
  }
  p=fair(refineTo(levels,p,fine,3),neighbours(levels[3]));
  // Nostrils, the corners of the mouth and of the eyes are where neighbouring corners may have been moved past each other.
  unfold(p,rest[3],levels[3].triangles,neighbours(levels[3]));
  // A match gone wrong must not pass for a face: the lens has to be one a camera can have, the surface near the
  // landmarks' own and the landmarks still about where the views show them.
  const {width,height}=cage.cams[0].frame, long=Math.max(width,height), focal=cams[0].f/long, from=rest[3];
  let furthest=0;
  for(let i=0;i<p.length;i+=3) furthest=Math.max(furthest,Math.hypot(p[i]-from[i],p[i+1]-from[i+1],p[i+2]-from[i+2]));
  const shift=landmarkShift(cams,p,vertexNormals(p,levels[3].triangles));
  if(!(focal>.45 && focal<3 && furthest<(prior?2.4:1.8) && shift<2.5*cage.medianReprojectionPx+.004*long)) return null;
  for(const c of cams) c.centre=centre(c);
  return {positions:p,cams:cams.map(c=>described(c,c.of)),focal,
    supported:weight.reduce((s,w)=>s+(w>.1),0)/weight.length,medianReprojectionPx:shift};
}

export const visibilityOf=visibility;
