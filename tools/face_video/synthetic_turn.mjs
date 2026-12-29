// Standalone smoke fixture. No downloaded assets or detector. Never pool these results with the scan bench.
// node tools/face_video/synthetic_turn.mjs DIR [noiseSeed] [shapeSeed]
import {mkdirSync,writeFileSync,readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {sampleShape,denseSurface} from "../../web/facefit/shape.js";
const [dir,seed="101",shape="53"]=process.argv.slice(2);
mkdirSync(dir,{recursive:true});
const read=name=>JSON.parse(readFileSync(new URL("../../"+name,import.meta.url)));
const model=read("plasticraft/twin/data/canonical_face.json"), weights=read("web/facefit/shape_prior.json");
const mesh=denseSurface(sampleShape(model,weights,+shape));
const {positions:P,triangles:F}=mesh, width=640,height=720,focal=900,fps=30,n=13*fps;
let s=123;
const u=()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)/4294967296)-.5;
// Fixed pigment on the surface, interpolated between dense vertices.
const colour=P.map(([x,y,z])=>155+12*Math.sin(2*x+z)+7*Math.cos(3*y-z)+58*u());
s=+seed;
const frames=[],knots=[[0,0,0],[.06,0,0],[.24,-72,3],[.30,-72,3],[.58,72,-3],[.64,72,-3],[.76,0,0],[.82,0,-20],[.91,0,22],[1,0,0]];
const encoder=spawn("ffmpeg",["-loglevel","error","-y","-f","rawvideo","-pix_fmt","gray","-s",width+"x"+height,"-r",String(fps),"-i","-","-c:v","libx264","-threads","3","-preset","veryfast","-crf","16","-pix_fmt","yuv420p",dir+"/video.mp4"],{stdio:["pipe","ignore","inherit"]});
const exit=once(encoder,"close");
const X=new Float64Array(P.length),Y=X.slice(),Z=X.slice(),depth=new Float32Array(width*height),img=Buffer.alloc(depth.length);
for(let i=0;i<n;i++) {
  const t=i/(n-1),j=Math.max(1,knots.findIndex(k=>k[0]>=t)),a=knots[j-1],b=knots[j];
  const rad=k=>(a[k]+(b[k]-a[k])*(t-a[0])/(b[0]-a[0])+.6*u())*Math.PI/180;
  const yaw=rad(1),pitch=rad(2),c=Math.cos(yaw),d=Math.sin(yaw),e=Math.cos(pitch),h=Math.sin(pitch);
  const dist=43+Math.sin(5*t),tx=2*u(),ty=2*u();
  for(let v=0;v<P.length;v++) {
    const [x,y,z]=P[v],r=d*x+c*z;
    Z[v]=dist-e*r-h*y;
    X[v]=width/2+tx+focal*(c*x-d*z)/Z[v];
    Y[v]=height/2+ty-focal*(e*y-h*r)/Z[v];
  }
  frames.push(P.slice(0,468).map((_,v)=>[(X[v]+1.4*u())/width,(Y[v]+1.4*u())/height]));
  img.fill(52);depth.fill(Infinity);
  for(const [p,q,r] of F) {
    const x=X[p],y=Y[p],dx=X[q]-x,dy=Y[q]-y,ex=X[r]-x,ey=Y[r]-y,det=dx*ey-dy*ex;
    if(Math.abs(det)<1e-6) continue;
    const x0=Math.max(0,Math.ceil(Math.min(x,X[q],X[r])-.5)),x1=Math.min(width-1,Math.floor(Math.max(x,X[q],X[r])-.5));
    const y0=Math.max(0,Math.ceil(Math.min(y,Y[q],Y[r])-.5)),y1=Math.min(height-1,Math.floor(Math.max(y,Y[q],Y[r])-.5));
    for(let row=y0;row<=y1;row++) for(let col=x0;col<=x1;col++) {
      const A=((col+.5-x)*ey-(row+.5-y)*ex)/det,B=((row+.5-y)*dx-(col+.5-x)*dy)/det,C=1-A-B;
      if(Math.min(A,B,C)<0) continue;
      const k=row*width+col,z=A*Z[q]+B*Z[r]+C*Z[p];
      if(z>=depth[k]) continue;
      depth[k]=z;img[k]=A*colour[q]+B*colour[r]+C*colour[p]+6*u();
    }
  }
  if(!encoder.stdin.write(Buffer.from(img))) await once(encoder.stdin,"drain");
}
encoder.stdin.end();
if((await exit)[0]) throw Error("encoding failed");
const save=(name,v)=>writeFileSync(dir+"/"+name+".json",JSON.stringify(v));
save("landmarks",{width,height,fps,frames});
save("truth",{focal,seed,shape,vertices:P.map(p=>p.map(x=>10*x)),triangles:F,tip:P[1].map(x=>10*x)});
