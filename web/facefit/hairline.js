// The hairline on the skin. The face's picture leaves hair out and the hair's own surface ends at the skin; between the two lie the ends of the
// strands. Close to where hair lies on the skin they are painted on it just as they were filmed. Pure, on typed arrays.
import {lens,place} from "./hair.js?v=front1";
import {unpack} from "./compact.js?v=front1";

const ease=(a,b,v)=>{const t=Math.max(0,Math.min(1,(v-a)/(b-a)));return t*t*(3-2*t);};
const NEAR=1.1, FAR=1.9;                              // cm from the hair up to which the film is shown, and where it has gone over into the skin
const WAYS=[[0,0],[-22,0],[22,0],[-45,0],[45,0],[-68,0],[68,0],[-88,0],[88,0]];

// How much of what is round each texel was not seen.
const soft=(seen,w,h,r)=>{
  let a=Float32Array.from(seen,v=>v ? 0 : 1),b=new Float32Array(a.length);
  for(const [step,n,jump,m] of [[1,w,w,h],[w,h,1,w]]) {
    for(let k=0;k<m;k++) {let s=0;const o=k*jump;for(let x=0;x<r;x++) s+=a[o+x*step];for(let x=0;x<n;x++) {if(x+r<n) s+=a[o+(x+r)*step];if(x>r) s-=a[o+(x-r-1)*step];b[o+x*step]=s/(2*r+1);}}
    [a,b]=[b,a];
  }
  return a;
};
// How surely a picture shows hair there, and not its outline against the room.
const sure=(mask,{width:w,height:h},x,y)=>{if(x<5||y<5||x>=w-5||y>=h-5) return 0;const o=y*w+x;return Math.min(mask[o],mask[o-5],mask[o+5],mask[o-5*w],mask[o+5*w])/255;};
/** What paints the hairline: f(picture, mesh) => how many of its texels were painted. hair {positions (flat)}; views as growHair's; the views' skin is
 * brought to the tone of the finished face: face {positions,uvs (flat)} with its picture {pixels (RGBA), size}, read here and not kept.
 * picture {pixels, size or width and height} is painted on in place; mesh {positions,uvs,triangles (flat)}. */
export function hairline(hair,views,face,{pixels:skin,size}) {
  const q=hair.positions, map=new Map(), key=(a,b,c)=>((a+256)*512+b+256)*512+c+256, cell=v=>Math.floor(v/FAR);
  for(let i=0;i<q.length;i+=3) {const k=key(cell(q[i]),cell(q[i+1]),cell(q[i+2]));if(map.has(k)) map.get(k).push(i);else map.set(k,[i]);}
  const nearOf=p=>{
    const near=new Float32Array(p.length/3);
    for(let j=0;j<near.length;j++) {
      const x=p[3*j],y=p[3*j+1],z=p[3*j+2],a=cell(x),b=cell(y),c=cell(z);let d=FAR*FAR;
      for(let u=-1;u<2;u++) for(let v=-1;v<2;v++) for(let w=-1;w<2;w++) for(const i of map.get(key(a+u,b+v,c+w))||[]) {const s=(q[i]-x)**2+(q[i+1]-y)**2+(q[i+2]-z)**2;if(s<d) d=s;}
      near[j]=ease(FAR,NEAR,Math.sqrt(d))*ease(2.5,4.5,y)*ease(95,80,Math.abs(Math.atan2(x,z+5.7))*180/Math.PI);
    }
    return near;
  };
  const few=[...new Set(WAYS.map(([yaw,pitch])=>views.reduce((a,b)=>Math.hypot(b.yaw-yaw,b.pitch-pitch)<Math.hypot(a.yaw-yaw,a.pitch-pitch) ? b : a)))].map(v=>{
    const f=unpack(v.fine||v.picture),c=lens({cam:v.cam,picture:f});
    return {f,c,yaw:v.yaw,hair:[1,1,1],light:1e9,m:v.picture.scale/f.scale,low:v.picture,mask:v.mask,eye:[0,1,2].map(a=>c.d*c.view[a]-c.tx*c.right[a]-c.ty*c.up[a])};
  });
  // The film's hair is brought to the tone that the model's has.
  if(hair.atlas) {
    const {pixels:a,width:w,height:h}=hair.atlas,own=[0,0,0];let m=0;
    for(let i=0;i<hair.uvs.length;i+=6) {const o=4*(Math.min(h-1,hair.uvs[i+1]*h|0)*w+Math.min(w-1,hair.uvs[i]*w|0));m++;for(let c=0;c<3;c++) own[c]+=a[o+c];}
    for(const v of few) {
      const s=[0,0,0];let n=0;const k=1/v.m;
      for(let y=2;y<v.low.height-2;y+=3) for(let x=2;x<v.low.width-2;x+=3) if(v.mask[y*v.low.width+x]>230) {const o=4*(Math.min(v.f.height-1,y*k|0)*v.f.width+Math.min(v.f.width-1,x*k|0));n++;for(let c=0;c<3;c++) s[c]+=v.f.data[o+c];}
      if(n>50) v.light=(s[0]+s[1]+s[2])/n;
      v.hair=s.map((t,c)=>n>50 ? Math.max(.5,Math.min(1.6,own[c]/m/(t/n+1))) : 1);
    }
  }
  // Beside the hair, where neither shows hair, the face as each view has it is held against the finished one.
  const at=[0,0,0], beside=nearOf(face.positions), {positions:f3,uvs:fuv}=face;
  for(const v of few) {
    const seat=[],rate=[];
    for(let i=0;i<beside.length && seat.length<1200;i+=2) {
      const x=f3[3*i],y=f3[3*i+1],z=f3[3*i+2];if(!(beside[i]<.5 && y>1.5) || Math.abs(y-3.2)<1.3 && Math.abs(x)<5.5 || Math.abs(y+4.2)<1.5 && Math.abs(x)<3) continue;
      place(v.c,x,y,z,at);const a=Math.round(at[0]),b=Math.round(at[1]);if(a<1||b<1||a>=v.f.width-1||b>=v.f.height-1 || Math.abs(Math.atan2(x,z+5.7)*180/Math.PI-v.yaw)>50) continue;
      const mx=Math.min(v.low.width-1,Math.round(at[0]*v.m)),my=Math.min(v.low.height-1,Math.round(at[1]*v.m));if(v.mask[my*v.low.width+mx]>40) continue;
      const o=4*(Math.min(size-1,Math.floor(fuv[2*i+1]*size))*size+Math.min(size-1,Math.floor(fuv[2*i]*size))),e=4*(b*v.f.width+a);
      seat.push(x,y,z);for(let c=0;c<3;c++) rate.push(Math.log((skin[o+c]+4)/(v.f.data[e+c]+4)));
    }
    v.seat=seat;v.rate=rate;v.mean=[0,1,2].map(c=>rate.reduce((s,g,q)=>q%3===c ? s+g : s,0)/(rate.length/3||1));
  }
  return ({pixels,size,width:W=size,height:H=size,seen=null},{positions:p,uvs,triangles:t,under=false})=>{
    const n=p.length/3, near=nearOf(p), had=seen?.length===W*H ? seen : null;
    // What lies under the face's edge, and shows through at it, has no good skin of its own: there the film shows all over the front. And an
    // ear or a temple that hair lies over shows that hair.
    const veil=new Float32Array(n), turn=i=>Math.atan2(p[3*i],p[3*i+2]+5.7)*180/Math.PI;
    if(under) for(let i=0;i<n;i++) {
      const y=p[3*i+1],side=Math.abs(turn(i));
      near[i]=Math.max(near[i],ease(3,4.5,y)*ease(80,68,side));veil[i]=ease(-7,-5,y)*ease(130,115,side)*ease(25,40,side);
    }
    const N=new Float32Array(3*n);
    for(let o=0;o<t.length;o+=3) {
      const [i,j,k]=[3*t[o],3*t[o+1],3*t[o+2]],ax=p[j]-p[i],ay=p[j+1]-p[i+1],az=p[j+2]-p[i+2],bx=p[k]-p[i],by=p[k+1]-p[i+1],bz=p[k+2]-p[i+2];
      for(const v of [i,j,k]) {N[v]+=ay*bz-az*by;N[v+1]+=az*bx-ax*bz;N[v+2]+=ax*by-ay*bx;}
    }
    for(let i=0;i<n;i++) {const l=Math.hypot(N[3*i],N[3*i+1],N[3*i+2])||1;for(let c=0;c<3;c++) N[3*i+c]/=l;}
    const square=few.map(({eye})=>Float32Array.from({length:n},(_,i)=>{
      const x=eye[0]-p[3*i],y=eye[1]-p[3*i+1],z=eye[2]-p[3*i+2];return Math.max(0,(x*N[3*i]+y*N[3*i+1]+z*N[3*i+2])/Math.hypot(x,y,z));}));
    // Where hair lay over the forehead its skin was made up: there too the film is the better witness, single hairs and all.
    const made=had && soft(had,W,H,Math.max(2,Math.round(W/200)));
    const front=i=>had && p[3*i+1]>3 && Math.abs(turn(i))<95, mine=Uint8Array.from({length:n},(_,i)=>near[i]>0 || veil[i]>0 || front(i) ? 1 : 0);
    const wanted=[];for(let i=0;i<n;i++) if(mine[i]) wanted.push(i);
    const gains=few.map(({seat,rate,mean})=>{
      if(seat.length<60) return null;
      const out=new Float32Array(3*n);
      for(const i of wanted) {
        const g=[0,0,0];let all=.5;
        for(let q=0;q<seat.length;q+=3) {const d=((p[3*i]-seat[q])**2+(p[3*i+1]-seat[q+1])**2+(p[3*i+2]-seat[q+2])**2)/3;if(d>9) continue;const w=Math.exp(-d);all+=w;for(let c=0;c<3;c++) g[c]+=w*rate[q+c];}
        for(let c=0;c<3;c++) out[3*i+c]=Math.exp(Math.max(-.7,Math.min(.7,(g[c]+.5*mean[c])/all)));
      }
      return out;
    });
    const share=few.map((v,k)=>Float32Array.from({length:n},(_,i)=>mine[i] && gains[k] ? near[i]>=.5 || !veil[i] ? Math.exp(-(((turn(i)-v.yaw)/7)**2))*ease(.2,.45,square[k][i])+1e-12 : square[k][i]**10+1e-8*Math.exp(-(((turn(i)-v.yaw)/12)**2))+1e-14 : 0));
    let count=0;const done=new Uint8Array(W*H), shares=new Float64Array(few.length);
    for(let o=0;o<t.length;o+=3) {
      const [i,j,k]=[t[o],t[o+1],t[o+2]];if(!(mine[i] && mine[j] && mine[k])) continue;
      const A=[uvs[2*i]*W-.5,uvs[2*i+1]*H-.5],B=[uvs[2*j]*W-.5,uvs[2*j+1]*H-.5],C=[uvs[2*k]*W-.5,uvs[2*k+1]*H-.5],det=(B[0]-A[0])*(C[1]-A[1])-(C[0]-A[0])*(B[1]-A[1]);if(Math.abs(det)<1e-9) continue;
      for(let y=Math.max(0,Math.ceil(Math.min(A[1],B[1],C[1])));y<=Math.min(H-1,Math.max(A[1],B[1],C[1]));y++) for(let x=Math.max(0,Math.ceil(Math.min(A[0],B[0],C[0])));x<=Math.min(W-1,Math.max(A[0],B[0],C[0]));x++) {
        const u=((x-A[0])*(C[1]-A[1])-(y-A[1])*(C[0]-A[0]))/det,v=((y-A[1])*(B[0]-A[0])-(x-A[0])*(B[1]-A[1]))/det,w=1-u-v,r=y*W+x;if(Math.min(u,v,w)<-1e-4 || done[r]) continue;
        done[r]=1;const mix=(a,s,c)=>w*a[s*i+c]+u*a[s*j+c]+v*a[s*k+c], bare=Math.max(mix(near,1,0),made ? ease(.05,.5,made[r])*ease(3,4.5,mix(p,3,1)) : 0),over=mix(veil,1,0);if(!(Math.max(bare,over)>.01)) continue;
        const X=mix(p,3,0),Y=mix(p,3,1),Z=mix(p,3,2),sum=[0,0,0];let all=0,hairy=0;
        let most=0;for(let a=0;a<few.length;a++) {shares[a]=mix(share[a],1,0);if(shares[a]>most) most=shares[a];}
        if(!(most>1e-11)) continue;
        for(let a=0;a<few.length;a++) {
          const z=shares[a];if(!(z>.002*most)) continue;
          const {f,c,m,low,mask,hair:tint,light}=few[a],g=gains[a],d=f.data;
          place(c,X,Y,Z,at);const ix=Math.floor(at[0]),iy=Math.floor(at[1]);if(ix<0||iy<0||ix>=f.width-1||iy>=f.height-1) continue;
          const fx=at[0]-ix,fy=at[1]-iy,e=4*(iy*f.width+ix),h=e+4*f.width, X2=Math.round(at[0]*m),Y2=Math.round(at[1]*m), sureHair=over ? sure(mask,low,X2,Y2)*(d[e]+d[e+1]+d[e+2]<2.4*light ? 1 : 0) : 0, of=mask[Math.min(low.height-1,Y2)*low.width+Math.min(low.width-1,X2)]/255;
          all+=z;hairy+=z*sureHair;
          for(let b=0;b<3;b++) {
            let by=mix(g,3,b);by+=of*(tint[b]-by);
            sum[b]+=z*by*((1-fy)*((1-fx)*d[e+b]+fx*d[e+4+b])+fy*((1-fx)*d[h+b]+fx*d[h+4+b]));
          }
        }
        if(!(all>1e-11)) continue;
        const much=Math.max(bare,over*ease(.3,.6,hairy/all));if(!(much>.01)) continue;
        count++;for(let b=0;b<3;b++) pixels[4*r+b]+=much*(sum[b]/all-pixels[4*r+b]);
      }
    }
    return count;
  };
}
