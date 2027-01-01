// Loop subdivision of a fixed topology as sparse matrices. The connectivity of the face never changes, so its
// stencils are built once and a surface costs one matrix product per level. Positions are flat Float64Arrays.
export const flat=points=>points instanceof Float64Array ? points : Float64Array.from(points.flat());
export const unflat=p=>Array.from({length:p.length/3},(_,i)=>[p[3*i],p[3*i+1],p[3*i+2]]);

function csr(rows) {
  const start=new Uint32Array(rows.length+1);
  rows.forEach((r,i)=>{start[i+1]=start[i]+r.length;});
  const index=new Uint32Array(start.at(-1)), weight=new Float64Array(index.length);
  rows.forEach((r,i)=>r.forEach(([j,w],k)=>{index[start[i]+k]=j;weight[start[i]+k]=w;}));
  return {start,index,weight,n:rows.length};
}
export function apply({start,index,weight,n},x,width=3) {
  const out=new Float64Array(n*width);
  for(let i=0;i<n;i++) for(let k=start[i];k<start[i+1];k++) {
    const w=weight[k], j=index[k]*width;
    for(let c=0;c<width;c++) out[i*width+c]+=w*x[j+c];
  }
  return out;
}

// One level: the triangles after the split, the smoothing rule for positions and the midpoint rule for texture
// coordinates. Vertex order matches subdivide() in fit_geometry.js, so indices 0 to 467 stay the landmarks.
function split(triangles,n) {
  const edges=new Map(), ring=Array.from({length:n},()=>new Set()), rim=Array.from({length:n},()=>[]);
  const next=[];
  let count=n;
  const mid=(a,b,c)=>{
    const key=Math.min(a,b)*n+Math.max(a,b), e=edges.get(key);
    if(e) {e.d=c;return e.id;}
    ring[a].add(b);ring[b].add(a);
    edges.set(key,{a,b,c,id:count});
    return count++;
  };
  for(let t=0;t<triangles.length;t+=3) {
    const a=triangles[t],b=triangles[t+1],c=triangles[t+2], x=mid(a,b,c),y=mid(b,c,a),z=mid(c,a,b);
    next.push(a,x,z,b,y,x,c,z,y,x,y,z);
  }
  const rows=Array(count), tex=Array(count);
  for(const {a,b,c,d,id} of edges.values()) {
    if(d===undefined) {rim[a].push(b);rim[b].push(a);}
    rows[id]=d===undefined ? [[a,.5],[b,.5]] : [[a,.375],[b,.375],[c,.125],[d,.125]];
    tex[id]=[[a,.5],[b,.5]];
  }
  for(let i=0;i<n;i++) {
    const ns=rim[i].length?rim[i]:[...ring[i]], m=ns.length;
    const beta=rim[i].length ? .125 : (.625-(.375+.25*Math.cos(2*Math.PI/m))**2)/m;
    rows[i]=[[i,1-beta*m],...ns.map(j=>[j,beta])];
    tex[i]=[[i,1]];
  }
  return {triangles:Uint32Array.from(next),smooth:csr(rows),tex:csr(tex)};
}

function rings(triangles,n) {
  const ring=Array.from({length:n},()=>new Set());
  for(let t=0;t<triangles.length;t+=3) for(let k=0;k<3;k++) {
    const a=triangles[t+k],b=triangles[t+(k+1)%3];
    ring[a].add(b);ring[b].add(a);
  }
  return csr(ring.map(s=>[...s].map(j=>[j,1/s.size])));
}

const cache=new WeakMap();
/** Levels 0 (the cage) to 3 of a triangle list, built on first use and shared by every later face. */
export function hierarchy(triangles) {
  let levels=cache.get(triangles);
  if(!levels) {
    let t=Uint32Array.from(triangles.flat()), n=1+t.reduce((a,b)=>Math.max(a,b),0);
    levels=[{triangles:t,n}];
    for(let k=0;k<3;k++) {
      const step=split(t,n);
      t=step.triangles;n=step.smooth.n;
      levels.push({...step,n});
    }
    cache.set(triangles,levels);
  }
  return levels;
}
export const neighbours=level=>level.ring??=rings(level.triangles,level.n);
export function refineTo(levels,points,from,to) {
  for(let k=from+1;k<=to;k++) points=apply(levels[k].smooth,points);
  return points;
}
export function textureAt(levels,uvs,to) {
  let uv=Float64Array.from(uvs.flat());
  for(let k=1;k<=to;k++) uv=apply(levels[k].tex,uv,2);
  return uv;
}

export function vertexNormals(p,triangles) {
  const out=new Float64Array(p.length);
  for(let t=0;t<triangles.length;t+=3) {
    const a=3*triangles[t],b=3*triangles[t+1],c=3*triangles[t+2];
    const x1=p[b]-p[a],y1=p[b+1]-p[a+1],z1=p[b+2]-p[a+2],x2=p[c]-p[a],y2=p[c+1]-p[a+1],z2=p[c+2]-p[a+2];
    const x=y1*z2-z1*y2,y=z1*x2-x1*z2,z=x1*y2-y1*x2;
    for(const i of [a,b,c]) {out[i]+=x;out[i+1]+=y;out[i+2]+=z;}
  }
  for(let i=0;i<out.length;i+=3) {
    const s=Math.hypot(out[i],out[i+1],out[i+2])||1;
    out[i]/=s;out[i+1]/=s;out[i+2]/=s;
  }
  return out;
}

const crossing=(p,a,b,c,out)=>{
  const ux=p[3*b]-p[3*a],uy=p[3*b+1]-p[3*a+1],uz=p[3*b+2]-p[3*a+2],vx=p[3*c]-p[3*a],vy=p[3*c+1]-p[3*a+1],vz=p[3*c+2]-p[3*a+2];
  out[0]=uy*vz-uz*vy;out[1]=uz*vx-ux*vz;out[2]=ux*vy-uy*vx;return Math.hypot(out[0],out[1],out[2]);
};
/** Where a surface has been pushed over itself, as at a nostril, in the corner of the mouth or in an ear: some of its triangles face the other way
 * than in `base`, the same mesh before. There it takes over the base's shape again, and moves with what is round it. Changes p in place; `held(i)`
 * corners stay. Resolves to how many triangles were folded. */
export function unfold(p,base,triangles,ring,held=null,turns=6) {
  const n=p.length/3, now=[0,0,0], was=[0,0,0], {start,index,weight}=ring;let first=0;
  for(let turn=0;turn<turns;turn++) {
    let much=new Float32Array(n),bad=0;
    for(let q=0;q<triangles.length;q+=3) {
      const [a,b,c]=[triangles[q],triangles[q+1],triangles[q+2]], s=crossing(p,a,b,c,now),t=crossing(base,a,b,c,was);
      if(s<.08*t || now[0]*was[0]+now[1]*was[1]+now[2]*was[2]<.1*s*t) {bad++;much[a]=much[b]=much[c]=1;}
    }
    if(!turn) first=bad;
    if(!bad) break;
    for(let grow=0;grow<3+turn;grow++) {
      const next=much.slice();
      for(let i=0;i<n;i++) for(let k=start[i];k<start[i+1];k++) {const v=much[index[k]]-(grow<1+turn ? 0 : .33);if(v>next[i]) next[i]=v;}
      much=next;
    }
    const spots=[];for(let i=0;i<n;i++) if(much[i]>0 && !held?.(i)) spots.push(i);
    const to=new Float64Array(3*spots.length);
    for(let round=0;round<30;round++) {
      for(let s=0;s<spots.length;s++) {
        const i=spots[s];
        for(let r=0;r<3;r++) {let m=0;for(let k=start[i];k<start[i+1];k++) {const j=3*index[k]+r;m+=weight[k]*(p[j]-base[j]);}const d=p[3*i+r]-base[3*i+r];to[3*s+r]=base[3*i+r]+d+.8*much[i]*(m-d);}
      }
      for(let s=0;s<spots.length;s++) for(let r=0;r<3;r++) p[3*spots[s]+r]=to[3*s+r];
    }
  }
  return first;
}

// The surface that meets measured offsets along its normals and otherwise keeps the detail of `rest`, the surface
// the landmarks gave: conjugate gradients on the displacement from it. Weights are inverse variances; the
// smoothness term compares each vertex with its ring. Offsets that disagree with what their neighbours agree on
// lose their weight.
export function follow(p,rest,normal,offset,weight,ring,stiffness,scale,rounds=20,passes=2) {
  const n=weight.length, {start,index,weight:share}=ring, L=new Float64Array(n), out=new Float64Array(n);
  const r=new Float64Array(n),z=new Float64Array(n),d=new Float64Array(n), w=weight.slice(), moved=p.slice();
  const multiply=x=>{
    for(let i=0;i<n;i++) {let s=x[i];for(let k=start[i];k<start[i+1];k++) s-=share[k]*x[index[k]];L[i]=s;}
    for(let i=0;i<n;i++) out[i]=(w[i]+1e-4)*x[i]+stiffness*L[i];
    for(let i=0;i<n;i++) {const s=stiffness*L[i];for(let k=start[i];k<start[i+1];k++) out[index[k]]-=share[k]*s;}
  };
  for(let pass=0;pass<passes;pass++) {
    for(let axis=0;axis<3;axis++) {
      const x=new Float64Array(n);
      for(let i=0;i<n;i++) x[i]=moved[3*i+axis]-rest[3*i+axis];
      multiply(x);
      let rz=0,b2=0;
      for(let i=0;i<n;i++) {
        const b=w[i]*(p[3*i+axis]-rest[3*i+axis]+offset[i]*normal[3*i+axis]);
        r[i]=b-out[i];z[i]=d[i]=r[i]/(w[i]+1.2*stiffness);rz+=r[i]*z[i];b2+=b*b/(w[i]+1.2*stiffness);
      }
      for(let k=0;k<rounds && rz>1e-7*b2;k++) {
        multiply(d);
        let dAd=0,next=0;
        for(let i=0;i<n;i++) dAd+=d[i]*out[i];
        const a=rz/dAd;
        for(let i=0;i<n;i++) {x[i]+=a*d[i];r[i]-=a*out[i];z[i]=r[i]/(w[i]+1.2*stiffness);next+=r[i]*z[i];}
        const b=next/rz;rz=next;
        for(let i=0;i<n;i++) d[i]=z[i]+b*d[i];
      }
      for(let i=0;i<n;i++) moved[3*i+axis]=rest[3*i+axis]+x[i];
    }
    if(pass<passes-1) for(let i=0;i<n;i++) if(weight[i]) {
      const e=offset[i]-((moved[3*i]-p[3*i])*normal[3*i]+(moved[3*i+1]-p[3*i+1])*normal[3*i+1]+(moved[3*i+2]-p[3*i+2])*normal[3*i+2]);
      w[i]=weight[i]/(1+(e/scale)**2)**2;
    }
  }
  return moved;
}
