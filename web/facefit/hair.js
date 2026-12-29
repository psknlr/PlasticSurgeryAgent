// Hair from the same views as the face. Hair has no surface to match: strands shine differently from every side. What a
// turning head does show, from dozens of directions, is where its hair ends against the background and against the
// skin. The volume that agrees with all those outlines is kept, its skin and air are taken off, and what is left is
// painted from the views. Runs on typed arrays, on the device.
//
// Units and cameras are the fitted face's (photometric.js): about a centimetre, x to the subject's left, y up, z out.
// `seen` on a vertex says a view saw it; the rest, usually the back of the head, closes the shape and is a guess.
const CELL=.45, LOW=[-20,-24,-27], HIGH=[20,26,15];
const SKULL={centre:[0,5,-5.6],radius:[8.3,10.5,10.8]};          // a head behind a face of the template's size
const HOLE=36;                                        // open corners round a gap that is closed, about a walnut's width
const GAP=3;                                          // cells: gaps up to twice this are closed behind the ears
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
const insideSkull=(x,y,z,grow=0)=>{
  const {centre:c,radius:r}=SKULL;
  return ((x-c[0])/(r[0]+grow))**2+((y-c[1])/(r[1]+grow))**2+((z-c[2])/(r[2]+grow))**2<1;
};

// What the views say of every cell of space, settled together: 1 is hair or what hair hides, 0 is air. An outline
// that cuts a cell off is strong evidence of air. Hair seen there from a side, where the outline would show if the
// hair ended earlier, is evidence of hair; hair seen in front of it is not, since the cell may lie behind. Between
// them the field is smooth, and where nothing speaks it leans to a head with hair as thick as was measured.
function carve(views,face) {
  const n=LOW.map((l,k)=>Math.round((HIGH[k]-l)/CELL)+1), [nx,ny,nz]=n, size=nx*ny*nz;
  const target=new Float32Array(size), weight=new Float32Array(size), {centre,radius}=SKULL, at=[0,0,0];
  const under=body(face), lenses=views.map(lens);
  const block=views.map((v,k)=>depthMap(lenses[k],under.p,under.t,v.picture.width,v.picture.height,3));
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
      const side=Math.abs(c.view[0]*ox+c.view[1]*oy+c.view[2]*oz)/far;
      against+=1-m;
      if(side<.36) forIt+=m*(1-side/.36);
      if(against>6) break;
    }
    // One air for certain outweighs any number of views that hair elsewhere may explain; one and a half
    // are what a mask or two may get wrong.
    forIt=Math.min(.8,4*forIt/views.length);against=2.5*Math.max(0,against*Math.min(2,32/views.length)-1.5);
    if(against+forIt>0) {target[i]=forIt/(against+forIt);weight[i]=against+forIt;}
  }
  // How thick is it, where outlines measure it: outwards from the scalp to the first air, over the crown and sides.
  const found=[];
  for(let a=-100;a<=100;a+=8) for(let e=5;e<=80;e+=8) {
    const A=a*Math.PI/180,E=e*Math.PI/180,d=[Math.sin(A)*Math.cos(E),Math.sin(E),Math.cos(A)*Math.cos(E)];
    if(Math.abs(a)<60 && e<45) continue;               // the face
    const r0=1/Math.hypot(d[0]/radius[0],d[1]/radius[1],d[2]/radius[2]);
    for(let r=r0-1;r<r0+9;r+=.2) {
      const q=[0,1,2].map(k=>Math.round((centre[k]+r*d[k]-LOW[k])/CELL)),i=q[2]*nx*ny+q[1]*nx+q[0];
      if(q.some((v,k)=>v<0||v>=n[k])) break;
      if(weight[i]>1 && target[i]<.4) {found.push(r-r0);break;}
    }
  }
  found.sort((a,b)=>a-b);
  const thick=Math.max(.3,Math.min(8,found[found.length>>1] ?? 2));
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
    const x=LOW[0]+h*CELL,y=LOW[1]+j*CELL,z=LOW[2]+k*CELL, t=thick;
    const r=Math.hypot((x-centre[0])/(radius[0]+t),(y-centre[1])/(radius[1]+t),(z-centre[2])/(radius[2]+t));
    let lean=Math.max(0,Math.min(1,.5+(1-r)*10));
    if(y<centre[1] && z<centre[2]+3 && wide[j]>4) {
      const back=Math.min(radius[2]+t,1.2*wide[j]);
      lean=Math.max(lean,Math.min(1,.5+(1-Math.hypot(x/wide[j],(z-centre[2])/back))*10));
    }
    const firm=insideSkull(x,y,z,-1) ? 2 : LEAN;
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

// Every triangle is painted from the one view that faces it best, so that strands stay strands. The views' pictures lie
// side by side in the atlas; beyond the hair each repeats its nearest hair, so that no background shows at an edge.
function paint(shell,views,lenses,cosines) {
  const few=spread(views.map((v,k)=>({k,yaw:v.yaw,pitch:v.pitch})),12).map(v=>v.k), {t,p,from}=shell, count=t.length/3;
  // The unseen back takes its colour from a side view's own hair: any hair rather than the smear beyond an outline.
  const spot=[0,0,0], cost=(k,q)=>{
    const a=t[3*q],b=t[3*q+1],c=t[3*q+2],{picture:{width:w,height:h},mask}=views[k], mid=n=>(p[3*a+n]+p[3*b+n]+p[3*c+n])/3;
    place(lenses[k],mid(0),mid(1),mid(2),spot);
    const x=Math.round(spot[0]),y=Math.round(spot[1]), on=x>2&&y>2&&x<w-3&&y<h-3&&Math.min(mask[y*w+x],mask[y*w+x-3],mask[y*w+x+3],mask[(y-3)*w+x],mask[(y+3)*w+x])>200;
    return 1-(cosines[k][from[a]]+cosines[k][from[b]]+cosines[k][from[c]])/3+(on?0:1.2);
  };
  const label=new Uint8Array(count), touching=Array.from({length:p.length/3},()=>[]);
  for(let q=0;q<count;q++) for(let a=0;a<3;a++) touching[t[3*q+a]].push(q);
  const data=few.map(k=>Float32Array.from({length:count},(_,q)=>cost(k,q)));
  for(let q=0;q<count;q++) for(let v=1;v<few.length;v++) if(data[v][q]<data[label[q]][q]) label[q]=v;
  // Neighbours prefer one view: fewer seams.
  const votes=new Float32Array(few.length);
  for(let r=0;r<12;r++) for(let q=0;q<count;q++) {
    votes.fill(0);let sum=0;
    for(let a=0;a<3;a++) for(const o of touching[t[3*q+a]]) {votes[label[o]]++;sum++;}
    let best=0,least=Infinity;
    for(let v=0;v<few.length;v++) {const c=data[v][q]-.9*votes[v]/sum;if(c<least) {least=c;best=v;}}
    label[q]=best;
  }
  // What none of these views shows is not smeared from an outline: it gets strands in this hair's own tone, from the crown down.
  const bare=new Uint8Array(count);for(let q=0;q<count;q++) bare[q]=data[label[q]][q]>1.02 ? 1 : 0;
  const {change:shades,tone}=evenLight(shell,views,lenses,cosines,few,label), swatch=bare.some(v=>v) ? strandsLike(views,few,tone) : null;
  const w=Math.max(...few.map(k=>views[k].picture.width)),h=Math.max(...few.map(k=>views[k].picture.height)),across=Math.min(4,few.length);
  const width=across*w,height=Math.ceil((few.length+(swatch ? 1 : 0))/across)*h,pixels=new Uint8ClampedArray(4*width*height).fill(255);
  few.forEach((k,v)=>{
    const {picture,mask}=views[k],tile=spill(picture,mask);shades(v,tile);
    const x0=v%across*w,y0=Math.floor(v/across)*h;
    for(let y=0;y<picture.height;y++) pixels.set(tile.subarray(4*y*picture.width,4*(y+1)*picture.width),4*((y0+y)*width+x0));
  });
  const S=swatch ? Math.min(swatch.size,w,h) : 0, sx=few.length%across*w,sy=Math.floor(few.length/across)*h;
  if(swatch) for(let y=0;y<S;y++) pixels.set(swatch.pixels.subarray(4*y*swatch.size,4*(y*swatch.size+S)),4*((sy+y)*width+sx));
  const fold=v=>{const m=((v%(2*S-4))+2*S-4)%(2*S-4);return 1+(m<S-2 ? m : 2*S-4-m);};      // back and forth across the piece
  const ids=new Map(),out=[],uvs=[],triangles=new Uint32Array(t.length),at=[0,0,0];
  for(let q=0;q<count;q++) for(let a=0;a<3;a++) {
    const i=t[3*q+a],v=swatch && bare[q] ? 15 : label[q],key=i*16+v;
    let j=ids.get(key);
    if(j===undefined) {
      ids.set(key,j=out.length);out.push(i);
      if(v===15) {
        const x=p[3*i]-SKULL.centre[0],y=p[3*i+1]-SKULL.centre[1],z=p[3*i+2]-SKULL.centre[2], down=Math.acos(Math.max(-1,Math.min(1,y/(Math.hypot(x,y,z)||1)))), round=Math.atan2(x,z);
        uvs.push((sx+fold(110*round*Math.sin(down))+.5)/width,(sy+fold(110*down)+.5)/height);
        triangles[3*q+a]=j;continue;
      }
      const {width:tw,height:th}=views[few[v]].picture;
      place(lenses[few[v]],p[3*i],p[3*i+1],p[3*i+2],at);
      uvs.push((v%across*w+Math.min(tw-1.5,Math.max(1,at[0]))+.5)/width,(Math.floor(v/across)*h+Math.min(th-1.5,Math.max(1,at[1]))+.5)/height);
    }
    triangles[3*q+a]=j;
  }
  return {triangles,from:out,uvs:Float32Array.from(uvs),atlas:{pixels,width,height}};
}
// The head turned under the light, so each view has the hair in another shade. Low tones are brought together over the
// whole head; the strands stay as each view shows them. Returns f(which of `few`, its picture) that changes the picture.
function evenLight({p,t,from},views,lenses,cosines,few,label) {
  const n=p.length/3, at=[0,0,0], tones=[], sum=new Float32Array(4*n), ring=rings(n,t);
  for(const k of few) {
    const {picture:{data,width,height},mask}=views[k], w=width>>2,h=height>>2, a=new Float32Array(4*w*h), own=new Float32Array(4*n);
    for(let y=0;y<4*h;y++) for(let x=0;x<4*w;x++) {
      const i=y*width+x;if(mask[i]<216) continue;
      const o=4*((y>>2)*w+(x>>2));for(let c=0;c<3;c++) a[o+c]+=data[4*i+c];a[o+3]++;
    }
    for(let r=0;r<2;r++) for(const by of [4,4*w]) {
      const b=a.slice();
      for(let i=0;i<a.length;i++) {let s=0;for(let q=-3;q<=3;q++) s+=b[i+q*by]||0;a[i]=s;}
    }
    for(let i=0;i<n;i++) {
      const cos=cosines[k][from[i]];if(!(cos>.05)) continue;
      place(lenses[k],p[3*i],p[3*i+1],p[3*i+2],at);
      const x=Math.round((at[0]-1.5)/4),y=Math.round((at[1]-1.5)/4);if(x<0||y<0||x>=w||y>=h) continue;
      const o=4*(y*w+x);if(!(a[o+3]>200)) continue;
      for(let c=0;c<3;c++) own[4*i+c]=a[o+c]/a[o+3];own[4*i+3]=cos*cos;
      for(let c=0;c<4;c++) sum[4*i+c]+=(c<3 ? own[4*i+c] : 1)*cos*cos;
    }
    tones.push(own);
  }
  const mean=[0,1,2,3].map(c=>{let s=0;for(let i=0;i<n;i++) s+=sum[4*i+c];return s;});
  let soft=Float32Array.from(sum,(v,i)=>i%4===3 ? sum[i]+.004 : v+.004*mean[i%4]/(mean[3]||1));
  for(let r=0;r<24;r++) {
    const next=soft.slice();
    for(let i=0;i<n;i++) for(let c=0;c<4;c++) {let s=soft[4*i+c],m=1;for(let a=ring.start[i];a<ring.start[i+1];a++) {s+=soft[4*ring.index[a]+c];m++;}next[4*i+c]=s/m;}
    soft=next;
  }
  // Hair is mostly of one colour: half of what is left between places is taken for light.
  for(let i=0;i<n;i++) for(let c=0;c<3;c++) soft[4*i+c]=soft[4*i+3]*Math.sqrt(soft[4*i+c]/soft[4*i+3]*mean[c]/(mean[3]||1));
  const change=(v,tile)=>{
    const {picture:{width,height}}=views[few[v]], w=Math.ceil(width/2),h=Math.ceil(height/2), gain=new Float32Array(4*w*h), aim=new Float32Array(w*h), own=tones[v];
    // A view's own low tones where it does not see a corner well: from its neighbours.
    let near=own.slice();for(let i=0;i<n;i++) for(let c=0;c<3;c++) near[4*i+c]*=near[4*i+3];
    for(let r=0;r<10;r++) {
      const next=near.slice();
      for(let i=0;i<n;i++) for(let c=0;c<4;c++) {let s=near[4*i+c],m=1;for(let a=ring.start[i];a<ring.start[i+1];a++) {s+=near[4*ring.index[a]+c];m++;}next[4*i+c]=s/m;}
      near=next;
    }
    for(let q=0;q<t.length;q+=3) if(label[q/3]===v) {
      const c=[0,1,2].map(a=>{
        const i=t[q+a];place(lenses[few[v]],p[3*i],p[3*i+1],p[3*i+2],at);
        const g=near[4*i+3]>1e-5 ? [0,1,2].map(k=>Math.max(.4,Math.min(2.5,(soft[4*i+k]/soft[4*i+3]+4)/(near[4*i+k]/near[4*i+3]+4)))) : [1,1,1];
        return [at[0]/2,at[1]/2,...g,(.3*soft[4*i]+.59*soft[4*i+1]+.11*soft[4*i+2])/soft[4*i+3]];
      });
      const [A,B,C]=c,det=(B[0]-A[0])*(C[1]-A[1])-(C[0]-A[0])*(B[1]-A[1]);if(Math.abs(det)<1e-6) continue;
      const x0=Math.max(0,Math.floor(Math.min(A[0],B[0],C[0]))-1),x1=Math.min(w-1,Math.ceil(Math.max(A[0],B[0],C[0]))+1);
      const y0=Math.max(0,Math.floor(Math.min(A[1],B[1],C[1]))-1),y1=Math.min(h-1,Math.ceil(Math.max(A[1],B[1],C[1]))+1);
      for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
        const u=((x-A[0])*(C[1]-A[1])-(y-A[1])*(C[0]-A[0]))/det,z=((y-A[1])*(B[0]-A[0])-(x-A[0])*(B[1]-A[1]))/det;
        if(u<-.5||z<-.5||u+z>1.5) continue;
        const a=Math.max(0,Math.min(1,u)),b=Math.max(0,Math.min(1-a,z)),o=4*(y*w+x);
        for(let k=0;k<3;k++) gain[o+k]+=(1-a-b)*A[2+k]+a*B[2+k]+b*C[2+k];gain[o+3]++;aim[y*w+x]+=(1-a-b)*A[5]+a*B[5]+b*C[5];
      }
    }
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const o=4*((y>>1)*w+(x>>1)),i=4*(y*width+x);
      if(!gain[o+3]) continue;
      for(let k=0;k<3;k++) tile[i+k]*=gain[o+k]/gain[o+3];
      // Scalp that shines between the strands is far lighter than the hair: it is brought near the hair's own tone.
      const want=aim[o/4]/gain[o+3]+6, much=(.3*tile[i]+.59*tile[i+1]+.11*tile[i+2]+6)/want;
      if(much>1.7) {
        const to=(1.7+.15*(much-1.7))/much, j=Math.min(1,(much-1.7)/.8);
        for(let k=0;k<3;k++) tile[i+k]=tile[i+k]*to*(1-j)+j*mean[k]/mean[3]*(want/((.3*mean[0]+.59*mean[1]+.11*mean[2])/mean[3]+6))*(1.7+.15*(much-1.7));
      }
    }
  };
  return {change,tone:mean.map(v=>v/(mean[3]||1))};
}
// A square of strands in the hair's mean tone, as uneven as the hair in the views is, that repeats without a seam:
// {pixels, size}. The same every time.
function strandsLike(views,few,tone) {
  const T=128, field=new Float32Array(T*T), mean=.3*tone[0]+.59*tone[1]+.11*tone[2];
  let seed=7, wild=[];const random=()=>(seed=(seed*48271)%2147483647)/2147483647;
  for(const [wide,long,much] of [[1,16,.5],[2,32,.6],[4,64,.45]]) {
    const n=T/wide,m=T/long, grid=Float32Array.from({length:n*m},()=>2*random()-1);
    for(let y=0;y<T;y++) for(let x=0;x<T;x++) {
      const a=x/wide,b=y/long+.37*(a|0), i=a|0,j=b|0,f=a-i,g=b-j,s=g*g*(3-2*g), at=(p,q)=>grid[(q%m)*n+p%n];
      field[y*T+x]+=much*((1-f)*((1-s)*at(i,j)+s*at(i,j+1))+f*((1-s)*at(i+1,j)+s*at(i+1,j+1)));
    }
  }
  for(const k of few) {                                 // how much neighbouring pixels of hair differ
    const {picture:{data,width,height},mask}=views[k];
    for(let y=6;y<height-6;y+=9) for(let x=6;x<width-6;x+=9) {
      const i=y*width+x;if(Math.min(mask[i-6],mask[i+6],mask[i-6*width],mask[i+6*width])<240) continue;
      const l=o=>.3*data[4*o]+.59*data[4*o+1]+.11*data[4*o+2];wild.push(Math.abs(l(i)-l(i+3))/(l(i)+l(i+3)+12));
    }
  }
  const rough=Math.max(.08,Math.min(.30,2*(wild.sort((a,b)=>a-b)[wild.length>>1]||.1))), pixels=new Uint8ClampedArray(4*T*T).fill(255);
  for(let i=0;i<T*T;i++) for(let c=0;c<3;c++) pixels[4*i+c]=(tone[c]+.02*mean)*(1+rough*Math.max(-1,Math.min(1.4,1.3*field[i])));
  return {pixels,size:T};
}
function spill({data,width,height},mask) {
  const out=new Uint8ClampedArray(data), sure=Uint8Array.from(mask,m=>m>215?1:0), known=new Uint8Array(mask.length);
  // The outermost strands are mixed with the background: start two pixels in.
  for(let y=2;y<height-2;y++) for(let x=2;x<width-2;x++) {
    const i=y*width+x;
    known[i]=sure[i]&sure[i-2]&sure[i+2]&sure[i-2*width]&sure[i+2*width];
  }
  let front=[];
  for(let i=0;i<known.length;i++) if(known[i]) front.push(i);
  while(front.length) {
    const next=[];
    for(const i of front) {
      const x=i%width;
      for(const j of [x?i-1:-1,x<width-1?i+1:-1,i-width,i+width]) if(j>=0 && j<known.length && !known[j]) {
        known[j]=1;out[4*j]=out[4*i];out[4*j+1]=out[4*i+1];out[4*j+2]=out[4*i+2];next.push(j);
      }
    }
    front=next;
  }
  return out;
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

/** Views: [{yaw, pitch, cam, picture:{data,width,height,x0,y0,scale}, mask}] with `cam` as fit_geometry.js describes it for the
 * final face, `mask` one byte of hair per picture pixel. face: {positions (flat), triangles (flat)}.
 * Resolves to {positions,normals,uvs,triangles,seen,atlas:{pixels,width,height},stats}, or null for a head with too
 * little hair to show. */
export function growHair(face,views) {
  const clock=()=>performance.now(), start=clock();
  const amount=views.reduce((s,{mask})=>s+mask.reduce((a,b)=>a+(b>127),0)/mask.length,0)/views.length;
  if(!(amount>.045)) return null;                       // a bald head gets .01 to .03: brows and errors along its edge
  views=agreeing(views);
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
  for(let i=0;i<n;i++) {
    const x=mesh.p[3*i],y=mesh.p[3*i+1],z=mesh.p[3*i+2], o=(k,grow)=>((k===0?x:k===1?y:z)-SKULL.centre[k])/(SKULL.radius[k]+grow);
    const off=Math.hypot(o(0,.5),o(1,.5),o(2,.5))-1, up=Math.min(1,(y-5.5)/1.5,(6.5-z)/1.5), deep=Math.hypot(o(0,THIN-.6),o(1,THIN-.6),o(2,THIN-.6))-1;
    const stands=up>0 ? Math.min(.5,6*off)*up : -1, sunk=y>3 ? -9*deep-1.2 : -9*deep;
    level[i]=Math.min(Math.max(hair[i]-.5,stands),sunk>0 ? -sunk : .5);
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
  const {triangles,from,uvs,atlas}=paint(shell,views,lenses,cosines);
  const flat=facing(shell.p,shell.t), m=from.length, positions=new Float32Array(3*m), normals=new Float32Array(3*m), seen=new Uint8Array(m);
  from.forEach((i,j)=>{
    for(let k=0;k<3;k++) {positions[3*j+k]=shell.p[3*i+k];normals[3*j+k]=flat[3*i+k];}
    seen[j]=looks[shell.from[i]]>.15 ? 1 : 0;
  });
  return {positions,normals,uvs,triangles,seen,atlas,
    stats:{views:views.length,thick:volume.thick,seen:seen.reduce((a,b)=>a+b,0)/m,milliseconds:{carve:carved-start,total:clock()-start}}};
}
