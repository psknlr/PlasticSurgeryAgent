// Hair from the same views as the face. Hair has no surface to match: strands shine differently from every side. What a
// turning head does show, from dozens of directions, is where its hair ends against the background and against the
// skin. The volume that agrees with all those outlines is kept, its skin and air are taken off, and what is left is
// painted from the views. Runs on typed arrays, on the device.
//
// Units and cameras are the fitted face's (photometric.js): about a centimetre, x to the subject's left, y up, z out.
// `seen` on a vertex says a view saw it; the rest, usually the back of the head, closes the shape and is a guess.
import {paint} from "./hair_paint.js?v=real1";
import {growStrands,strandTask} from "./strands.js?v=real1";
const CELL=.45, LOW=[-20,-24,-27], HIGH=[20,26,15];
export const SKULL={centre:[0,5,-5.6],radius:[8.3,10.5,10.8]};          // a head behind a face of the template's size
const HOLE=36;                                        // open corners round a gap that is closed, about a walnut's width
const GAP=3;                                          // cells: gaps up to twice this are closed behind the ears
const BARE=.6;                                      // cm along the hair's edge that strands alone show
const UNDER=.94;                                      // how light the hair under the strands is, next to them
const THIN=.35;                                       // hair closer to the scalp than this, cm, is not worth a surface

/** The part of a picture that holds a head and its hair, from the face's landmarks: a window and its scale. */
export function headWindow(landmarks,width,height,tall=420) {
  let l=1,t=1,r=0,b=0;
  for(let i=0;i<468;i++) {
    const {x,y}=landmarks[i];
    if(x<l) l=x; if(x>r) r=x; if(y<t) t=y; if(y>b) b=y;
  }
  const s=(b-t)*height, cx=(l+r)/2*width;
  const x0=Math.max(0,Math.floor(cx-1.45*s)),x1=Math.min(width,Math.ceil(cx+1.45*s));
  const y0=Math.max(0,Math.floor(t*height-.8*s)),y1=Math.min(height,Math.ceil(b*height+.75*s));
  if(!(x1-x0>=64 && y1-y0>=64)) return null;
  return {x0,y0,x1,y1,scale:Math.min(1,tall/(y1-y0))};
}

/** About `most` of the views, spread evenly over the directions they were taken from. */
export function spread(views,most=32) {
  if(views.length<=most) return [...views];
  const gap=(a,b)=>Math.hypot(a.yaw-b.yaw,a.pitch-b.pitch);
  const out=[views.reduce((a,b)=>Math.abs(a.yaw)+Math.abs(a.pitch)<Math.abs(b.yaw)+Math.abs(b.pitch)?a:b)];
  const near=views.map(v=>gap(v,out[0]));
  while(out.length<most) {
    let k=0;
    for(let i=1;i<views.length;i++) if(near[i]>near[k]) k=i;
    out.push(views[k]);
    for(let i=0;i<views.length;i++) near[i]=Math.min(near[i],gap(views[i],views[k]));
  }
  return out;
}

// A camera as twelve numbers: pixels of the head window from a point.
export function lens({cam:{f,right,up,view,tx,ty,d,frame},picture:{x0,y0,scale}}) {
  const g=f*scale;
  return {right,up,view,tx,ty,d,g,cx:(frame.width/2-x0)*scale-.5,cy:(frame.height/2-y0)*scale-.5};
}
export const place=(c,x,y,z,out)=>{
  const depth=c.d-c.view[0]*x-c.view[1]*y-c.view[2]*z;
  out[0]=c.cx+c.g*(c.right[0]*x+c.right[1]*y+c.right[2]*z+c.tx)/depth;
  out[1]=c.cy-c.g*(c.up[0]*x+c.up[1]*y+c.up[2]*z+c.ty)/depth;
  out[2]=depth;
};

// The nearest depth of a mesh on a grid `cell` picture pixels wide.
export function depthMap(c,p,triangles,width,height,cell) {
  const w=Math.ceil(width/cell),h=Math.ceil(height/cell),n=p.length/3, out=new Float32Array(w*h).fill(Infinity), at=[0,0,0];
  const xs=new Float32Array(n),ys=new Float32Array(n),ds=new Float32Array(n);
  for(let i=0;i<n;i++) {place(c,p[3*i],p[3*i+1],p[3*i+2],at);xs[i]=at[0]/cell;ys[i]=at[1]/cell;ds[i]=at[2];}
  for(let q=0;q<triangles.length;q+=3) {
    const i=triangles[q],j=triangles[q+1],k=triangles[q+2];
    const ax=xs[i],ay=ys[i],ux=xs[j]-ax,uy=ys[j]-ay,vx=xs[k]-ax,vy=ys[k]-ay,det=ux*vy-vx*uy;
    if(Math.abs(det)<1e-9) continue;
    const x0=Math.max(0,Math.ceil(Math.min(ax,xs[j],xs[k]))),x1=Math.min(w-1,Math.floor(Math.max(ax,xs[j],xs[k])));
    const y0=Math.max(0,Math.ceil(Math.min(ay,ys[j],ys[k]))),y1=Math.min(h-1,Math.floor(Math.max(ay,ys[j],ys[k])));
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
      const u=((x-ax)*vy-(y-ay)*vx)/det,v=((y-ay)*ux-(x-ax)*uy)/det;
      if(u<-1e-6||v<-1e-6||u+v>1+1e-6) continue;
      const d=ds[i]+u*(ds[j]-ds[i])+v*(ds[k]-ds[i]);
      if(d<out[y*w+x]) out[y*w+x]=d;
    }
  }
  return {data:out,w,h,cell};
}
export const depthAt=({data,w,h,cell},x,y)=>{
  const i=Math.round(x/cell),j=Math.round(y/cell);
  return i<0||j<0||i>=w||j>=h ? Infinity : data[j*w+i];
};

// The head under the hair: the fitted face, and behind it an egg and a neck that no picture measured. They are wide
// enough to hold the temples and ears, since what is behind skin must not be taken for air.
function body(face) {
  const p=Array.from(face.positions), t=Array.from(face.triangles);
  const add=(rows,cols,at)=>{
    const o=p.length/3;
    for(let r=0;r<=rows;r++) for(let c=0;c<cols;c++) p.push(...at(r/rows,2*Math.PI*c/cols));
    for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
      const a=o+r*cols+c,b=o+r*cols+(c+1)%cols;t.push(a,b,a+cols,b,b+cols,a+cols);
    }
  };
  const {centre:[x,y,z],radius:[a0,b,c]}=SKULL, a=a0+1.7;
  add(14,24,(v,u)=>[x+a*Math.sin(Math.PI*v)*Math.cos(u),y+b*Math.cos(Math.PI*v),z+c*Math.sin(Math.PI*v)*Math.sin(u)]);
  add(4,16,(v,u)=>[7.4*Math.cos(u),-1-22*v,-7.5-1.2*v+7.4*Math.sin(u)]);
  return {p:Float32Array.from(p),t:Uint32Array.from(t)};
}
const ease=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
const insideSkull=(x,y,z,grow=0)=>{
  const {centre:c,radius:r}=SKULL;
  return ((x-c[0])/(r[0]+grow))**2+((y-c[1])/(r[1]+grow))**2+((z-c[2])/(r[2]+grow))**2<1;
};

// What the views say of every cell of space, settled together: 1 is hair or what hair hides, 0 is air. An outline
// that cuts a cell off is strong evidence of air. Hair seen there from a side, where the outline would show if the
// hair ended earlier, is evidence of hair; hair seen in front of it is not, since the cell may lie behind. Between
// them the field is smooth, and where nothing speaks it leans to a head with hair as thick as was measured.
function carve(views,face) {const TOP=.3;
  const n=LOW.map((l,k)=>Math.round((HIGH[k]-l)/CELL)+1), [nx,ny,nz]=n, size=nx*ny*nz;
  const target=new Float32Array(size), weight=new Float32Array(size), {centre,radius}=SKULL, at=[0,0,0];
  const under=body(face), lenses=views.map(lens);
  const eyes=lenses.map(c=>[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]));
  const block=views.map((v,k)=>depthMap(lenses[k],under.p,under.t,v.picture.width,v.picture.height,3));
  // Below the ears a neck, a jaw, shoulders and what they wear hide hair, wider than the body made up here. What has their colours is no
  // sign of air behind it.
  const front=views.map(({picture:{width:w,height:h},mask},k)=>{const f=new Int8Array(w*h);for(let i=0;i<f.length;i++) f[i]=mask[i]>80 ? -1 : depthAt(block[k],i%w,i/w|0)<Infinity ? 1 : 0;return f;});
  const table=odds(views,k=>{const f=front[k];return i=>f[i];});
  const flesh=views.map(({picture},k)=>reading(table,picture,i=>front[k][i]>=0));
  for(let k=0,i=0;k<nz;k++) for(let j=0;j<ny;j++) for(let h=0;h<nx;h++,i++) {
    const x=LOW[0]+h*CELL,y=LOW[1]+j*CELL,z=LOW[2]+k*CELL;
    const ox=x-centre[0],oy=y-centre[1],oz=z-centre[2],far=Math.hypot(ox,oy,oz)||1;
    let forIt=0,against=0;
    for(let v=0;v<views.length;v++) {
      const c=lenses[v],{width,height}=views[v].picture,mask=views[v].mask;
      place(c,x,y,z,at);
      const u=at[0],w=at[1],iu=Math.floor(u),iw=Math.floor(w);
      if(!(iu>=1 && iw>=1 && iu<width-2 && iw<height-2)) continue;     // out of the picture: it says nothing
      const fx=u-iu,fy=w-iw,q=iw*width+iu;
      const m=((1-fy)*((1-fx)*mask[q]+fx*mask[q+1])+fy*((1-fx)*mask[q+width]+fx*mask[q+width+1]))/255;
      if(m<.5 && at[2]>depthAt(block[v],u,w)-.15) continue;             // behind skin: hidden
      const [ex,ey,ez]=eyes[v],over=ease(TOP,TOP+.4,oy/far);
      const side=(1-over)*Math.abs(c.view[0]*ox+c.view[1]*oy+c.view[2]*oz)/far+over*Math.abs((ex-x)*ox+(ey-y)*oy+(ez-z)*oz)/far/Math.hypot(ex-x,ey-y,ez-z);
      const behind=y<2 ? ease(2,-2,y)*ease(0,2.5,at[2]-(c.d-c.view[1]*y+c.view[2]*7.5)+3) : 0;
      against+=(1-m)*(1-(behind>0 ? behind*ease(.1,1,flesh[v][q]) : 0));
      if(side<.36) forIt+=m*(1-side/.36);
      if(against>6) break;
    }
    // One air for certain outweighs any number of views that hair elsewhere may explain; one and a half
    // are what a mask or two may get wrong.
    forIt=Math.min(.8,4*forIt/views.length);against=2.5*Math.max(0,against*Math.min(2,32/views.length)-1.5);
    if(against+forIt>0) {target[i]=forIt/(against+forIt);weight[i]=against+forIt;}
  }
  // How thick is it, where outlines measure it: outwards from the scalp to the first air, over the crown and sides.
  const found=[],above=[];                             // and over the crown alone, where it lies closer than at the sides
  for(let a=-100;a<=100;a+=8) for(let e=5;e<=80;e+=8) {
    const A=a*Math.PI/180,E=e*Math.PI/180,d=[Math.sin(A)*Math.cos(E),Math.sin(E),Math.cos(A)*Math.cos(E)];
    if(Math.abs(a)<60 && e<45) continue;               // the face
    const r0=1/Math.hypot(d[0]/radius[0],d[1]/radius[1],d[2]/radius[2]);
    for(let r=r0-1;r<r0+9;r+=.2) {
      const q=[0,1,2].map(k=>Math.round((centre[k]+r*d[k]-LOW[k])/CELL)),i=q[2]*nx*ny+q[1]*nx+q[0];
      if(q.some((v,k)=>v<0||v>=n[k])) break;
      if(weight[i]>1 && target[i]<.4) {found.push(r-r0);if(e>52) above.push(r-r0);break;}
    }
  }
  found.sort((a,b)=>a-b);
  const thick=Math.max(.3,Math.min(8,found[found.length>>1] ?? 2)), crown=above.length<8 ? thick : Math.max(.3,Math.min(thick,above.sort((a,b)=>a-b)[above.length>>1]));
  // And how wide, at each height below the crown: hair that hangs at both sides is taken to hang behind as well.
  const wide=Array.from({length:ny},(_,j)=>{
    const sides=[-1,1].map(way=>{
      const all=[];
      for(let z=-11;z<=-1;z+=CELL) {
        let far=0;
        for(let x=2;x<18;x+=CELL) {
          const i=Math.round((z-LOW[2])/CELL)*nx*ny+j*nx+Math.round((way*x-LOW[0])/CELL);
          if(weight[i]>.1 && target[i]>.5) far=x;
        }
        all.push(far);
      }
      return all.sort((a,b)=>a-b)[Math.floor(.7*all.length)];
    });
    return Math.min(...sides);
  });
  const field=new Float32Array(size), LEAN=.12, STIFF=.35;
  for(let k=0,i=0;k<nz;k++) for(let j=0;j<ny;j++) for(let h=0;h<nx;h++,i++) {
    const x=LOW[0]+h*CELL,y=LOW[1]+j*CELL,z=LOW[2]+k*CELL, t=thick+(crown-thick)*ease(.3,.8,(y-centre[1])/(Math.hypot(x-centre[0],y-centre[1],z-centre[2])||1));
    const r=Math.hypot((x-centre[0])/(radius[0]+t),(y-centre[1])/(radius[1]+t),(z-centre[2])/(radius[2]+t));
    let lean=Math.max(0,Math.min(1,.5+(1-r)*10)),out=r;
    if(y<centre[1] && z<centre[2]+3 && wide[j]>4) {
      const back=Math.min(radius[2]+t,1.2*wide[j]);
      out=Math.hypot(x/wide[j],(z-centre[2])/back);lean=Math.max(lean,Math.min(1,.5+(1-out)*10));
    }
    // Hair that hangs to the shoulders is hidden by them lower down. It is taken to end there, and not to spread over them.
    const firm=insideSkull(x,y,z,-1) ? 2 : LEAN+.6*ease(-3,-6,y)*ease(.5,.05,weight[i])*ease(1.1,1.4,out);
    target[i]=(weight[i]*target[i]+firm*lean)/(weight[i]+firm);weight[i]+=firm;
    field[i]=target[i];
  }
  const step=[1,nx,nx*ny];
  for(let round=0;round<14;round++) for(let odd=0;odd<2;odd++)
    for(let k=1;k<nz-1;k++) for(let j=1;j<ny-1;j++) for(let h=1+(k+j+odd&1);h<nx-1;h+=2) {
      const i=k*step[2]+j*nx+h;
      const near=field[i-1]+field[i+1]+field[i-nx]+field[i+nx]+field[i-step[2]]+field[i+step[2]];
      field[i]=(weight[i]*target[i]+STIFF*near)/(weight[i]+6*STIFF);
    }
  // Hair behind the ears has no holes a finger wide; an ear's or a mask's edge can cut one. Grow, then shrink back.
  const reach=(f,much)=>{
    let from=field;
    for(const [axis,by] of step.entries()) {
      const out=from.slice();
      for(let i=0;i<size;i++) {
        const c=axis===0 ? i%nx : axis===1 ? Math.floor(i/nx)%ny : Math.floor(i/step[2]);
        let v=from[i];
        for(let d=1;d<=much;d++) {if(c>=d) v=f(v,from[i-d*by]);if(c<n[axis]-d) v=f(v,from[i+d*by]);}
        out[i]=v;
      }
      from=out;
    }
    return from;
  };
  const open=field.slice();
  field.set(reach(Math.max,GAP));field.set(reach(Math.min,GAP));
  for(let i=0;i<size;i++) {
    const back=Math.max(0,Math.min(1,(centre[2]-1-(LOW[2]+Math.floor(i/step[2])*CELL))/2));
    field[i]=open[i]+back*Math.max(0,field[i]-open[i]);
  }
  return {field,n,block,thick,wide};
}

// Naive surface nets: one vertex in every cell the .5 level passes through, one quad across every edge it cuts.
export function surfaceNets(field,[nx,ny,nz],level=.5) {
  const id=new Int32Array(nx*ny*nz).fill(-1), p=[], t=[], step=[1,nx,nx*ny];
  const corner=[0,1,nx,nx+1,nx*ny,nx*ny+1,nx*ny+nx,nx*ny+nx+1];
  for(let k=0;k<nz-1;k++) for(let j=0;j<ny-1;j++) for(let i=0;i<nx-1;i++) {
    const o=k*nx*ny+j*nx+i;
    let sign=0;
    for(let c=0;c<8;c++) if(field[o+corner[c]]>level) sign|=1<<c;
    if(sign===0||sign===255) continue;
    let x=0,y=0,z=0,m=0;
    for(let a=0;a<8;a++) for(let b=0;b<3;b++) {
      const e=a^(1<<b);
      if(e<a || !((sign>>a^sign>>e)&1)) continue;
      const u=field[o+corner[a]],v=field[o+corner[e]],w=(level-u)/(v-u);
      x+=(a&1)+(b===0?w:0);y+=(a>>1&1)+(b===1?w:0);z+=(a>>2&1)+(b===2?w:0);m++;
    }
    id[o]=p.length/3;p.push(i+x/m,j+y/m,k+z/m);
  }
  for(let k=1;k<nz-1;k++) for(let j=1;j<ny-1;j++) for(let i=1;i<nx-1;i++) {
    const o=k*nx*ny+j*nx+i, here=field[o]>level;
    for(let b=0;b<3;b++) if(here!==field[o+step[b]]>level) {
      const u=step[(b+1)%3],v=step[(b+2)%3], a=id[o-u-v],c=id[o-v],d=id[o],e=id[o-u];
      here ? t.push(a,c,d,a,d,e) : t.push(a,d,c,a,e,d);
    }
  }
  return {p:Float32Array.from(p),t:Uint32Array.from(t)};
}

function rings(n,t) {
  const start=new Uint32Array(n+1);
  for(const i of t) start[i+1]+=2;
  for(let i=0;i<n;i++) start[i+1]+=start[i];
  const fill=start.slice(),index=new Uint32Array(2*t.length);
  for(let q=0;q<t.length;q+=3) for(let a=0;a<3;a++) {
    index[fill[t[q+a]]++]=t[q+(a+1)%3];index[fill[t[q+a]]++]=t[q+(a+2)%3];
  }
  return {start,index};
}
function smooth(p,{start,index},rounds) {               // Taubin: evens the grid's steps without shrinking
  const n=p.length/3;
  let q=p;
  for(let r=0;r<2*rounds;r++) {
    const s=r%2?-.53:.5,out=new Float32Array(3*n);
    for(let i=0;i<n;i++) for(let k=0;k<3;k++) {
      let m=0;
      for(let a=start[i];a<start[i+1];a++) m+=q[3*index[a]+k];
      const c=start[i+1]-start[i];
      out[3*i+k]=q[3*i+k]+(c?s*(m/c-q[3*i+k]):0);
    }
    q=out;
  }
  return q;
}
export function facing(p,t) {
  const n=new Float32Array(p.length);
  for(let q=0;q<t.length;q+=3) {
    const a=3*t[q],b=3*t[q+1],c=3*t[q+2];
    const ux=p[b]-p[a],uy=p[b+1]-p[a+1],uz=p[b+2]-p[a+2],vx=p[c]-p[a],vy=p[c+1]-p[a+1],vz=p[c+2]-p[a+2];
    const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
    for(const i of [a,b,c]) {n[i]+=x;n[i+1]+=y;n[i+2]+=z;}
  }
  for(let i=0;i<n.length;i+=3) {const s=Math.hypot(n[i],n[i+1],n[i+2])||1;n[i]/=s;n[i+1]/=s;n[i+2]/=s;}
  return n;
}
// Keep some triangles and only the vertices they use.
function pick(mesh,keep) {
  const n=mesh.p.length/3,to=new Int32Array(n).fill(-1),t=[],from=[];
  for(let q=0;q<mesh.t.length;q+=3) if(keep(mesh.t[q],mesh.t[q+1],mesh.t[q+2])) for(let a=0;a<3;a++) {
    const i=mesh.t[q+a];
    if(to[i]<0) {to[i]=from.length;from.push(i);}
    t.push(to[i]);
  }
  const p=new Float32Array(3*from.length);
  from.forEach((i,j)=>p.set(mesh.p.subarray(3*i,3*i+3),3*j));
  return {p,t:Uint32Array.from(t),from};
}
/** The part of a mesh where `level` (one number a corner) is above 0, cut through its triangles, so that the edge runs
 * where the level does and not along the grid. `from` names an old corner for every new one. */
export function cutAlong(mesh,level) {
  const n=mesh.p.length/3,p=[],t=[],from=[],seat=new Map();
  const corner=i=>{let k=seat.get(i);if(k===undefined) {seat.set(i,k=from.length);from.push(i);p.push(mesh.p[3*i],mesh.p[3*i+1],mesh.p[3*i+2]);}return k;};
  const between=(a,b)=>{
    const key=-1-(Math.min(a,b)*n+Math.max(a,b));let k=seat.get(key);
    if(k===undefined) {
      // Not quite to a corner: slivers have no direction of their own.
      const w=Math.max(.08,Math.min(.92,level[a]/(level[a]-level[b])));
      seat.set(key,k=from.length);from.push(level[a]>0 ? a : b);
      for(let c=0;c<3;c++) p.push(mesh.p[3*a+c]+w*(mesh.p[3*b+c]-mesh.p[3*a+c]));
    }
    return k;
  };
  for(let q=0;q<mesh.t.length;q+=3) {
    const v=[mesh.t[q],mesh.t[q+1],mesh.t[q+2]],on=v.map(i=>level[i]>0),many=on[0]+on[1]+on[2];
    if(!many) continue;
    if(many===3) {t.push(...v.map(corner));continue;}
    const k=many===1 ? on.indexOf(true) : on.indexOf(false),a=v[k],b=v[(k+1)%3],c=v[(k+2)%3],ab=()=>key2(a,b),ac=()=>key2(a,c),key2=(x,y)=>level[x]>0 ? between(x,y) : between(y,x);
    if(many===1) t.push(corner(a),ab(),ac());
    else {const x=ab(),y=ac(),B=corner(b),C=corner(c);t.push(x,B,C,x,C,y);}
  }
  return {p:Float32Array.from(p),t:Uint32Array.from(t),from};
}
// A gap that hair surrounds is a glint or a mask's mistake where it is small, and where no view looked, as on a crown that
// was never filmed, it is no gap at all. A bald patch that was seen stays one.
function patched(level,{start,index},looks,p) {
  const done=new Uint8Array(level.length);
  for(let i=0;i<level.length;i++) if(!(level[i]>0) && !done[i]) {
    const patch=[i];done[i]=1;let seen=0,high=0;
    for(let q=0;q<patch.length;q++) {
      const v=patch[q];if(looks[v]>.6) seen++;if(p[3*v+1]>6) high++;
      for(let a=start[v];a<start[v+1];a++) {const j=index[a];if(!done[j] && !(level[j]>0)) {done[j]=1;patch.push(j);}}
    }
    if(patch.length<110 || high>.9*patch.length && seen<.35*patch.length) for(const v of patch) level[v]=.25;
  }
}
// Strips and tongues narrower than twice `wide` corners are errors along an outline, not hair: they are taken off.
function opened(level,{start,index},wide) {
  const n=level.length, walk=(front,depth)=>{
    for(let d=1;front.length;d++) {
      const next=[];for(const i of front) for(let a=start[i];a<start[i+1];a++) {const j=index[a];if(depth[j]<0) {depth[j]=d;next.push(j);}}
      front=next;
    }
    return depth;
  };
  const from=test=>{const depth=new Int32Array(n).fill(-1),front=[];for(let i=0;i<n;i++) if(test(i)) {depth[i]=0;front.push(i);}return walk(front,depth);};
  const deep=from(i=>!(level[i]>0)), core=from(i=>level[i]>0 && (deep[i]<0 || deep[i]>=wide));
  for(let i=0;i<n;i++) if(level[i]>0 && !(core[i]>=0 && core[i]<wide)) level[i]=Math.min(level[i],core[i]===wide ? .02 : -.2);
}
function largest(mesh) {
  const n=mesh.p.length/3,root=Int32Array.from({length:n},(_,i)=>i),find=i=>{while(root[i]!==i) i=root[i]=root[root[i]];return i;};
  for(let q=0;q<mesh.t.length;q+=3) for(let a=1;a<3;a++) {
    const x=find(mesh.t[q]),y=find(mesh.t[q+a]);if(x!==y) root[y]=x;
  }
  const size=new Uint32Array(n);
  for(let i=0;i<n;i++) size[find(i)]++;
  const most=size.reduce((a,b)=>Math.max(a,b),0);
  return pick(mesh,i=>size[find(i)]>=.12*most);
}

// The hair's edge: loops of corners along open sides. Small ones are holes nothing asks for and are closed; the others
// run in the grid's steps, which are evened out along the edge itself.
function trim(shell) {
  const n=shell.p.length/3, edges=new Map(), next=new Map();
  for(let q=0;q<shell.t.length;q+=3) for(let a=0;a<3;a++) edges.set(shell.t[q+a]*n+shell.t[q+(a+1)%3],1);
  for(const key of edges.keys()) {const a=Math.floor(key/n),b=key%n;if(!edges.has(b*n+a)) next.set(b,a);}
  const p=Array.from(shell.p),t=Array.from(shell.t),from=shell.from.slice(),done=new Set(),beside=new Map();
  for(const begin of next.keys()) {
    if(done.has(begin)) continue;
    const loop=[];
    for(let i=begin;i!==undefined && !done.has(i);i=next.get(i)) {done.add(i);loop.push(i);}
    if(next.get(loop.at(-1))!==begin || loop.length<3) continue;
    if(loop.length<=HOLE) {
      const mid=[0,1,2].map(k=>loop.reduce((m,i)=>m+shell.p[3*i+k],0)/loop.length), c=p.length/3;
      p.push(...mid);from.push(from[loop[0]]);
      loop.forEach((i,k)=>t.push(i,loop[(k+1)%loop.length],c));
    } else loop.forEach((i,k)=>beside.set(i,[loop[(k+1)%loop.length],loop.at(k-1)]));
  }
  const all=rings(p.length/3,t), start=new Uint32Array(p.length/3+1), index=[];
  for(let i=0;i<p.length/3;i++) {
    if(beside.has(i)) index.push(...beside.get(i));
    else for(let a=all.start[i];a<all.start[i+1];a++) index.push(all.index[a]);
    start[i+1]=index.length;
  }
  return {p:smooth(Float32Array.from(p),{start,index},7),t:Uint32Array.from(t),from};
}

/** The views whose outline of the hair fits that of the views beside them. One picture that moved, or whose mask failed,
 * would cut a dent where all the others see hair. How far the hair reaches from the middle of the head, in cm, in
 * directions over its upper half, is held against the middle one of its nearest views. */
export function agreeing(views) {
  if(views.length<12) return views;
  const ways=Array.from({length:19},(_,k)=>k*Math.PI/18), at=[0,0,0];
  const reach=views.map(v=>{
    const c=lens(v),{width,height}=v.picture;place(c,...SKULL.centre,at);
    const [x0,y0,depth]=at, cm=depth/c.g;
    return ways.map(a=>{
      let far=NaN;
      for(let r=2/cm;r<24/cm;r+=1) {
        const x=Math.round(x0+r*Math.cos(a)),y=Math.round(y0-r*Math.sin(a));
        if(x<1||y<1||x>=width-1||y>=height-1) {far=v.mask[Math.max(0,Math.min(height-1,y))*width+Math.max(0,Math.min(width-1,x))]>127 ? NaN : far;break;}
        if(v.mask[y*width+x]>127) far=r*cm;
      }
      return far;
    });
  });
  const middle=l=>l.sort((a,b)=>a-b)[l.length>>1];
  const off=views.map((v,k)=>{
    const near=views.map((w,j)=>[Math.hypot(v.yaw-w.yaw,v.pitch-w.pitch),j]).filter(([,j])=>j!==k).sort((a,b)=>a[0]-b[0]).slice(0,6).map(([,j])=>j);
    const d=ways.map((_,a)=>{const l=near.map(j=>reach[j][a]).filter(Number.isFinite);return l.length>3 && Number.isFinite(reach[k][a]) ? Math.abs(reach[k][a]-middle(l)) : NaN;}).filter(Number.isFinite);
    return d.length>5 ? d.sort((a,b)=>a-b)[Math.floor(.65*d.length)] : 0;
  });
  const limit=Math.max(1.2,3.5*middle([...off])), order=[...off].sort((a,b)=>b-a)[Math.floor(.25*off.length)], kept=views.filter((_,k)=>off[k]<=Math.max(limit,order));
  return kept.length>=10 ? kept : views;
}

// A picture's colours as places in a small table: how light, how red, how blue.
const BINS=24;
const bin=(d,o)=>{
  const l=d[o]+2*d[o+1]+d[o+2]+12,q=v=>v<0 ? 0 : v>BINS-1 ? BINS-1 : v|0;
  return (q(Math.log2(l/12)/6.5*BINS)*BINS+q((d[o]/l-.1)/.4*BINS))*BINS+q((d[o+2]/l-.05)/.4*BINS);
};
// How much likelier each colour is among what `which` calls 1 than among what it calls 0, as a logarithm; by how often each is met there, not by
// how much of either there is.
function odds(views,which,most=2.6) {
  const on=new Float32Array(BINS**3),off=new Float32Array(BINS**3);
  views.forEach(({picture:{data}},k)=>{const f=which(k);for(let i=0,n=data.length/4;i<n;i++) {const w=f(i);if(w===1) on[bin(data,4*i)]++;else if(w===0) off[bin(data,4*i)]++;}});
  const blur=f=>{for(const by of [1,BINS,BINS*BINS]) {const g=f.slice();for(let i=by;i<f.length-by;i++) f[i]=.5*g[i]+.25*(g[i-by]+g[i+by]);}};
  blur(on);blur(off);const all=f=>f.reduce((a,b)=>a+b,0)||1,a=all(on),b=all(off);
  return Float32Array.from(on,(v,i)=>Math.max(-most,Math.min(most,Math.log((v/a+2e-5)/(off[i]/b+2e-5)))));
}
// That table read over a picture, softened by a few pixels: worked out in squares of two by two. `at(i)` false leaves a pixel out (0).
function reading(table,{data,width:w,height:h},at=null) {
  const W=w+1>>1,H=h+1>>1;let from=new Float32Array(W*H),to=new Float32Array(W*H);
  for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) if(!at || at(i)) from[(y>>1)*W+(x>>1)]+=.25*table[bin(data,4*i)];
  for(let r=0;r<2;r++) for(const by of [1,W]) {to.set(from);for(let i=by;i<W*H-by;i++) to[i]=(from[i-by]+from[i]+from[i+by])/3;[from,to]=[to,from];}
  const out=new Float32Array(w*h);for(let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i++) out[i]=from[(y>>1)*W+(x>>1)];
  return out;
}
/** Masks without the shaded skin that the segmenter took for hair. A place on the face that most of the views which see it call skin is skin, and
 * where the picture there is as smooth as skin and not as busy as the hair is, nothing hangs in front of it either. New masks, the given ones untouched. */
export function plainSkin(face,views) {
  const {positions:p,triangles:t}=face,n=p.length/3,N=facing(p,t),at=[0,0,0],says=Array.from({length:n},()=>[]);
  const sights=views.map(v=>{
    const c=lens(v),{width:w,height:h}=v.picture,depth=depthMap(c,p,t,w,h,2),eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    for(let i=0;i<n;i++) {
      const x=p[3*i],y=p[3*i+1],z=p[3*i+2],a=eye[0]-x,b=eye[1]-y,e=eye[2]-z,cos=(a*N[3*i]+b*N[3*i+1]+e*N[3*i+2])/Math.hypot(a,b,e);if(cos<.3) continue;
      place(c,x,y,z,at);const X=Math.round(at[0]),Y=Math.round(at[1]);if(X<0||Y<0||X>=w||Y>=h||at[2]>depthAt(depth,at[0],at[1])+.4) continue;
      says[i].push(v.mask[Y*w+X]/255);
    }
    return {c,w,h};
  });
  // Hair in three views of ten may be a lock that lies over it there, or a shadow: below that it is plain skin.
  const skin=Float32Array.from(says,l=>l.length<6 ? 0 : ease(.6,.3,l.sort((a,b)=>a-b)[Math.floor(.3*l.length)]));
  const soft=[],busy=views.map(({picture:{data,width:w,height:h}},k)=>{
    const c=sights[k].c,r=Math.max(2,Math.round(.25*c.g/c.d)),l=new Float32Array(w*h);for(let i=0;i<l.length;i++) l[i]=Math.log(.3*data[4*i]+.59*data[4*i+1]+.11*data[4*i+2]+8);
    const m=boxed(l,w,h,r);soft.push(boxed(l,w,h,1));const d=boxed(l.map((v,i)=>(v-m[i])**2),w,h,r);return d.map(Math.sqrt);
  });
  const some=[];views.forEach(({mask},k)=>{for(let i=k%37;i<mask.length;i+=37) if(mask[i]>230) some.push(busy[k][i]);});
  const usual=some.sort((a,b)=>a-b)[some.length>>1]||1;
  return views.map((v,k)=>{
    const {c,w,h}=sights[k],mask=v.mask.slice(),z=new Float32Array(w*h).fill(Infinity),q=new Float32Array(3*n);
    for(let i=0;i<n;i++) {place(c,p[3*i],p[3*i+1],p[3*i+2],at);q.set(at,3*i);}
    const on=new Float32Array(w*h);
    for(let o=0;o<t.length;o+=3) {
      const [i,j,l]=[3*t[o],3*t[o+1],3*t[o+2]],ux=q[j]-q[i],uy=q[j+1]-q[i+1],vx=q[l]-q[i],vy=q[l+1]-q[i+1],det=ux*vy-vx*uy;if(Math.abs(det)<1e-9) continue;
      for(let y=Math.max(0,Math.ceil(Math.min(q[i+1],q[j+1],q[l+1])));y<=Math.min(h-1,Math.max(q[i+1],q[j+1],q[l+1]));y++) for(let x=Math.max(0,Math.ceil(Math.min(q[i],q[j],q[l])));x<=Math.min(w-1,Math.max(q[i],q[j],q[l]));x++) {
        const a=((x-q[i])*vy-(y-q[i+1])*vx)/det,b=((y-q[i+1])*ux-(x-q[i])*uy)/det;if(a<-1e-6||b<-1e-6||a+b>1+1e-6) continue;
        const d=q[i+2]+a*(q[j+2]-q[i+2])+b*(q[l+2]-q[i+2]),r=y*w+x;if(d<z[r]) {z[r]=d;on[r]=(1-a-b)*skin[i/3]+a*skin[j/3]+b*skin[l/3];}
      }
    }
    // From there on to the jaw and the neck, which few views see: as far as the picture stays smooth and no edge is crossed.
    const plain=new Uint8Array(w*h),l=soft[k],front=[],T=.05;
    for(let i=0;i<plain.length;i++) if(on[i]>.5 && busy[k][i]<.55*usual) {plain[i]=1;front.push(i);}
    while(front.length) {
      const i=front.pop(),x=i%w,y=i/w|0;if(x<1||y<1||x>=w-1||y>=h-1) continue;
      for(const j of [i-1,i+1,i-w,i+w]) if(!plain[j] && busy[k][j]<.55*usual && Math.abs(l[j]-l[i])<T) {plain[j]=1;front.push(j);}
    }
    if(plain.some(v=>v)) {
      // Stubble and the jaw's own edge leave specks and threads: what is mostly plain skin round it is skin.
      const r=Math.max(2,Math.round(.35*c.g/c.d)),round=boxed(Float32Array.from(plain),w,h,r),hair=boxed(Float32Array.from(mask,(v,i)=>v>127 && !plain[i] ? 1 : 0),w,h,r);
      for(let i=0;i<plain.length;i++) {
        if(!plain[i]) {if(busy[k][i]<usual && (round[i]>.55 || round[i]>.15 && hair[i]<.35)) plain[i]=1;}
        else if(hair[i]>.5) plain[i]=0;
      }
    }
    for(let i=0;i<mask.length;i++) if(plain[i]) mask[i]=0;
    return {...v,mask,plain};
  });
}
// The mean over squares of 2r+1.
function boxed(a,w,h,r) {
  const row=new Float32Array(w*h),out=new Float32Array(w*h);
  for(let y=0;y<h;y++) for(let x=-r,s=0,m=0;x<w;x++) {if(x+r<w) {s+=a[y*w+x+r];m++;}if(x>r) {s-=a[y*w+x-r-1];m--;}if(x>=0) row[y*w+x]=s/m;}
  for(let x=0;x<w;x++) for(let y=-r,s=0,m=0;y<h;y++) {if(y+r<h) {s+=row[(y+r)*w+x];m++;}if(y>r) {s-=row[(y-r-1)*w+x];m--;}if(y>=0) out[y*w+x]=s/m;}
  return out;
}
const CERTAIN=Float32Array.from({length:256},(_,m)=>Math.max(-2.2,Math.min(2.2,Math.log((m+12)/(267-m)))));
const settle=(mask,say,near)=>{const m=CERTAIN[mask],c=near>.2 || say<0 ? say : say*ease(.03,.2,near);return 1/(1+Math.exp(-2*(m+1.25*(c+.6*Math.min(0,m)*(c>0 ? 0 : 1)))));};
/** Masks settled with the colours of all the views together. A segmenter that sees one small picture misses hair behind a jaw and
 * takes a shaded neck for hair; over dozens of views it is right far more often than wrong, so what it calls hair says which colours hair
 * has here, and what it does not says which colours the room, the clothes and the skin have. New masks, the given ones untouched. */
export function agreedMasks(views,rounds=2,grow=4) {
  let masks=views.map(v=>v.mask);
  for(let r=0;r<rounds;r++) {
    const table=odds(views,k=>{const m=masks[k];return i=>m[i]>200 ? 1 : m[i]<50 ? 0 : -1;});
    masks=views.map(({picture:{width:w,height:h}},k)=>{
      const mask=masks[k],n=w*h,say=reading(table,views[k].picture);
      // Colour alone makes no hair of a brown door: it counts where hair is within reach, and from there on. In blocks of four pixels.
      const W=w+3>>2,H=h+3>>2,R=Math.max(1,Math.round(h*.015)),share=new Float32Array(W*H),row=new Float32Array(W*H),near=new Float32Array(W*H),out=new Uint8Array(n);
      const block=new Uint32Array(n);for(let i=0;i<n;i++) block[i]=((i/w|0)>>2)*W+(i%w>>2);
      for(let g=0;g<grow;g++) {
        share.fill(0);row.fill(0);
        if(!g) for(let i=0;i<n;i++) share[block[i]]+=mask[i]/4080;
        else for(let i=0;i<n;i++) share[block[i]]+=settle(mask[i],say[i],near[block[i]])/16;
        for(let y=0;y<H;y++) for(let x=0,s=0;x<W+R;x++) {if(x<W) s+=share[y*W+x];if(x>2*R) s-=share[y*W+x-2*R-1];if(x>=R) row[y*W+x-R]=s;}
        for(let x=0;x<W;x++) for(let y=0,s=0;y<H+R;y++) {if(y<H) s+=row[y*W+x];if(y>2*R) s-=row[(y-2*R-1)*W+x];if(y>=R) near[(y-R)*W+x]=s/(2*R+1)**2;}
      }
      for(let i=0;i<n;i++) out[i]=views[k].plain?.[i] ? 0 : 255*settle(mask[i],say[i],near[block[i]]);
      return out;
    });
  }
  return views.map((v,k)=>({...v,mask:masks[k]}));
}

// How far, in cm, every corner is from the mesh's open sides, along its edges, up to `most`.
function fromRim({p,t},{start,index},most) {
  const n=p.length/3,far=new Float32Array(n).fill(most),edges=new Set();let front=[];
  for(let q=0;q<t.length;q+=3) for(let a=0;a<3;a++) edges.add(t[q+a]*n+t[q+(a+1)%3]);
  for(const key of edges) {const a=Math.floor(key/n),b=key%n;if(!edges.has(b*n+a)) for(const i of [a,b]) if(far[i]) {far[i]=0;front.push(i);}}
  while(front.length) {
    const next=[];
    for(const i of front) for(let a=start[i];a<start[i+1];a++) {
      const j=index[a],d=far[i]+Math.hypot(p[3*i]-p[3*j],p[3*i+1]-p[3*j+1],p[3*i+2]-p[3*j+2]);
      if(d<far[j]-1e-4) {far[j]=d;next.push(j);}
    }
    front=next;
  }
  return far;
}
// A painted mesh without its outermost strip, `level` below 0: strands end there instead.
function pared({positions,normals,uvs,triangles,seen},level) {
  const P=[],N=[],U=[],S=[],T=[],seat=new Map();
  const put=(a,b=a)=>{
    const key=a<b ? a*level.length+b : b*level.length+a;let k=seat.get(key);
    if(k===undefined) {
      seat.set(key,k=S.length);const w=a===b ? 0 : clamp01(level[a]/(level[a]-level[b]));S.push(seen[a]&seen[b]);
      for(let c=0;c<3;c++) {P.push(positions[3*a+c]+w*(positions[3*b+c]-positions[3*a+c]));N.push(normals[3*a+c]+w*(normals[3*b+c]-normals[3*a+c]));}
      for(let c=0;c<2;c++) U.push(uvs[2*a+c]+w*(uvs[2*b+c]-uvs[2*a+c]));
    }
    return k;
  };
  for(let q=0;q<triangles.length;q+=3) {
    const v=[...triangles.subarray(q,q+3)],ring=[];
    for(let k=0;k<3;k++) {const a=v[k],b=v[(k+1)%3];if(level[a]>0) ring.push(put(a));if(level[a]>0!==level[b]>0) ring.push(level[a]>0 ? put(a,b) : put(b,a));}
    for(let k=2;k<ring.length;k++) T.push(ring[0],ring[k-1],ring[k]);
  }
  return {positions:Float32Array.from(P),normals:Float32Array.from(N),uvs:Float32Array.from(U),triangles:Uint32Array.from(T),seen:Uint8Array.from(S)};
}
const clamp01=v=>Math.max(0,Math.min(1,v));

const BALD=.045;                                       // of a picture: a bald head gets .01 to .03, brows, shadows and errors along its edge
const amountOf=masks=>masks.reduce((s,mask)=>s+mask.reduce((a,b)=>a+(b>127),0)/mask.length,0)/masks.length;
/** Whether the masks are of a head without hair. What they mark on it then, a shaded cheek for one, is skin. */
export const hairless=masks=>!(amountOf(masks)>BALD);

/** Views: [{yaw, pitch, cam, picture:{data,width,height,x0,y0,scale}, mask}] with `cam` as fit_geometry.js describes it for the
 * final face, `mask` one byte of hair per picture pixel. face: {positions (flat), triangles (flat)}.
 * `strands` hairs are drawn over it (strands.js), or by elsewhere(task,buffers), whose answer is passed on as it is.
 * Resolves to {positions,normals,uvs,triangles,seen,atlas:{pixels,width,height},curl (0 straight to 1 coily),masks (the views' own, settled together),stats}, or null for a head with too
 * little hair to show. */
export function growHair(face,views,{strands:many=0,elsewhere=null}={}) {
  const clock=()=>performance.now(), start=clock();
  const amount=amountOf(views.map(v=>v.mask));
  if(!(amount>BALD)) return null;
  const agreed=agreedMasks(views), masks=agreed.map(v=>v.mask);
  views=agreeing(agreed);
  const volume=carve(views,face);
  let mesh=surfaceNets(volume.field,volume.n);
  for(let i=0;i<mesh.p.length;i++) mesh.p[i]=LOW[i%3]+mesh.p[i]*CELL;
  mesh=largest(mesh);
  mesh.p=smooth(mesh.p,rings(mesh.p.length/3,mesh.t),14);
  const carved=clock();
  const n=mesh.p.length/3, normal=facing(mesh.p,mesh.t), lenses=views.map(lens), at=[0,0,0];
  const best=new Int16Array(n).fill(-1), score=new Float32Array(n).fill(-9), hairy=new Float32Array(n), looks=new Float32Array(n);
  const cosines=views.map(()=>new Float32Array(n));
  views.forEach((v,k)=>{
    const c=lenses[k],{width,height}=v.picture,depth=depthMap(c,mesh.p,mesh.t,width,height,2);
    const eye=[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a]);
    for(let i=0;i<n;i++) {
      const x=mesh.p[3*i],y=mesh.p[3*i+1],z=mesh.p[3*i+2];
      place(c,x,y,z,at);
      const iu=Math.round(at[0]),iw=Math.round(at[1]);
      if(iu<0||iw<0||iu>=width||iw>=height) {cosines[k][i]=-2;continue;}
      const ex=eye[0]-x,ey=eye[1]-y,ez=eye[2]-z;
      const cos=(ex*normal[3*i]+ey*normal[3*i+1]+ez*normal[3*i+2])/Math.hypot(ex,ey,ez);
      const visible=cos>.12 && at[2]<depthAt(depth,at[0],at[1])+.5;
      cosines[k][i]=visible ? cos : Math.min(cos,0)-1;
      if(!visible) continue;
      // Skin beside it says it is not hair. Air beside it only says that the outline here is a little generous.
      const m=v.mask[iw*width+iu]/255, w=m>.5||depthAt(volume.block[k],at[0],at[1])<Infinity ? cos : .05*cos;
      looks[i]+=w;hairy[i]+=w*m;
    }
  });
  const ring=rings(n,mesh.t);
  let hair=new Float32Array(n);
  for(let i=0;i<n;i++) {
    const behind=mesh.p[3*i+2]<SKULL.centre[2]-2 && volume.wide[Math.round((mesh.p[3*i+1]-LOW[1])/CELL)]>4;
    hair[i]=looks[i]>.15 ? hairy[i]/looks[i] : behind ? 1 : -1;
  }
  // Where no view looks, the hair goes on from what is next to it.
  for(let r=0;r<200;r++) {
    let left=0;const next=hair.slice();
    for(let i=0;i<n;i++) if(hair[i]<0) {
      let s=0,m=0;
      for(let a=ring.start[i];a<ring.start[i+1];a++) if(hair[ring.index[a]]>=0) {s+=hair[ring.index[a]];m++;}
      if(m) next[i]=s/m;else left++;
    }
    hair=next;if(!left) break;
  }
  for(let r=0;r<4;r++) {                               // a speck of the other kind is a mask's error
    const next=hair.slice();
    for(let i=0;i<n;i++) {let s=2*hair[i],m=2;for(let a=ring.start[i];a<ring.start[i+1];a++) {s+=hair[ring.index[a]];m++;}next[i]=s/m;}
    hair=next;
  }
  // Above the ears nothing but hair stands off the head by more than half a centimetre. And hair is hair however close it
  // lies: the skull here is a guess, and where hair was seen, or goes on over a crown that no view saw, it is the skull
  // that has to give way (head.js), not the hair.
  let level=new Float32Array(n);
  const sector=(x,z)=>Math.floor((Math.atan2(x,z-SKULL.centre[2])/Math.PI+1)*29.999), low=new Float32Array(60).fill(99);
  for(let i=0;i<n;i++) {const s=sector(mesh.p[3*i],mesh.p[3*i+2]);if(mesh.p[3*i+1]<low[s]) low[s]=mesh.p[3*i+1];}
  const foot=low.map((v,s)=>Math.min(v,low[(s+1)%60],low[(s+59)%60]));
  for(let i=0;i<n;i++) {
    const x=mesh.p[3*i],y=mesh.p[3*i+1],z=mesh.p[3*i+2], o=(k,grow)=>((k===0?x:k===1?y:z)-SKULL.centre[k])/(SKULL.radius[k]+grow);
    const off=Math.hypot(o(0,.5),o(1,.5),o(2,.5))-1, up=Math.min(1,(y-5.5)/1.5,(6.5-z)/1.5), deep=Math.hypot(o(0,THIN-.6),o(1,THIN-.6),o(2,THIN-.6))-1;
    const stands=up>0 ? Math.min(.5,6*off)*up : -1, sunk=y>3 ? -9*deep-1.2 : -9*deep;
    // Nor is skin that many views plainly show hair, however far off the guessed skull it is.
    const bare=looks[i]>.15 ? ease(.5,.25,hairy[i]/looks[i])*ease(2,5,looks[i]) : 0;
    level[i]=Math.min(Math.max(hair[i]-.5,bare>0 ? stands*(1-bare)-.4*bare : stands),sunk>0 ? -sunk : .5);
    // Hair that hangs is open below: it ends in its strands, not in a lid. A ledge with more hair under it is no end.
    if(y<-3.5) level[i]=Math.min(level[i],.5-1.2*ease(-3.5,-5.5,y)*ease(-.2,-.6,normal[3*i+1])*ease(5,2.5,y-foot[sector(x,z)]));
  }
  for(let r=0;r<3;r++) {
    const next=level.slice();
    for(let i=0;i<n;i++) {let s=2*level[i],m=2;for(let a=ring.start[i];a<ring.start[i+1];a++) {s+=level[ring.index[a]];m++;}next[i]=s/m;}
    level=next;
  }
  patched(level,ring,looks,mesh.p);
  opened(level,ring,2);
  let shell=cutAlong(mesh,level);
  const {from:outer}=shell;
  shell=largest(shell);shell.from=shell.from.map(i=>outer[i]);
  if(shell.t.length<900) return null;
  shell=trim(shell);
  // A parting: skin that many views plainly show between hair, too narrow for the surface to leave open. It is painted as the skin it is, and no hair drawn over it.
  const near=rings(shell.p.length/3,shell.t), rim=fromRim(shell,near,1.2);
  const scalp=Float32Array.from(shell.from,(i,j)=>looks[i]>.15 && shell.p[3*j+1]>5 ? ease(.6,.3,hairy[i]/looks[i])*ease(2,5,looks[i])*ease(.1,.7,rim[j]) : 0);
  const {triangles,from,uvs,atlas,tone,matt,curl,shine}=paint(shell,views,lenses,cosines,scalp,many ? UNDER : 1), flat=facing(shell.p,shell.t), painted=clock();
  const ringed=many ? rings(shell.p.length/3,shell.t) : null, work=many ? strandTask(shell,flat,ringed,views,cosines,tone,many,scalp,matt,curl) : null, strands=work ? (elsewhere ?? growStrands)(work.task,work.buffers) : null;
  const m=from.length, positions=new Float32Array(3*m), normals=new Float32Array(3*m), seen=new Uint8Array(m);
  from.forEach((i,j)=>{
    for(let k=0;k<3;k++) {positions[3*j+k]=shell.p[3*i+k];normals[3*j+k]=flat[3*i+k];}
    seen[j]=looks[shell.from[i]]>.15 ? 1 : 0;
  });
  let coat={positions,normals,uvs,triangles:Uint32Array.from(triangles),seen};
  const share=seen.reduce((a,b)=>a+b,0)/m;
  if(strands) {const far=fromRim(shell,ringed,BARE+.3);coat=pared(coat,Float32Array.from(from,i=>far[i]-BARE));}
  return {...coat,atlas,strands,masks,curl,shine,
    stats:{views:views.length,thick:volume.thick,seen:share,milliseconds:{carve:carved-start,strands:clock()-painted,total:clock()-start}}};
}
