// Open eyes and where they look, from the detector's landmarks: a blink or a glance aside spoils a view's eyes.
const limit=v=>Math.max(0,Math.min(1,v));
const gap=(a,b,w,h)=>Math.hypot((a.x-b.x)*w,(a.y-b.y)*h);
const EYES=[[33,133,159,145,468],[362,263,386,374,473]];   // corners as they lie in the picture, lids, iris

const NARROW=.018;                                    // eyes that are never wider than this are shut all along: nothing to compare

/** How open the eyes are, as a share of the face's height, and where the irises stand between the corners (0 to 1) and
 * above the line through them (in eye widths). null without the iris landmarks. */
export function eyesOf(landmarks,width,height) {
  if(!(landmarks?.length>=478)) return null;
  const tall=gap(landmarks[10],landmarks[152],width,height), out=[];
  for(const [a,b,top,low,iris] of EYES) {
    const A=landmarks[a],B=landmarks[b],I=landmarks[iris], dx=(B.x-A.x)*width,dy=(B.y-A.y)*height,l=dx*dx+dy*dy||1;
    const ix=(I.x-A.x)*width,iy=(I.y-A.y)*height;
    out.push({open:gap(landmarks[top],landmarks[low],width,height)/tall,along:(ix*dx+iy*dy)/l,over:(ix*dy-iy*dx)/l,size:Math.sqrt(l)/tall});
  }
  // Of a turned head the nearer eye is seen better.
  const [p,q]=out, s=p.size+q.size, mix=k=>(p.size*p[k]+q.size*q[k])/s;
  return {open:mix("open"),along:mix("along"),over:mix("over")};
}

/** Marks views {yaw,pitch,landmarks,width,height} whose eyes are shut or look elsewhere than in most of them. Resolves
 * to a number for each: 0 is fine, 1 is no use for the eyes. A face whose eyes stay shut is taken as it is. */
export function eyeFaults(views) {
  const seen=views.map(v=>eyesOf(v.landmarks,v.width,v.height)), front=seen.filter((e,i)=>e && Math.abs(views[i].yaw)<32 && Math.abs(views[i].pitch)<16);
  const at=(list,q)=>list.length ? list.sort((a,b)=>a-b)[Math.min(list.length-1,Math.floor(q*list.length))] : NaN;
  const usual=at(front.map(e=>e.open),.7);
  // Eyes kept on the camera move in a turning head: the iris goes with the yaw. That line is found first.
  const ready=views.map((v,i)=>({v,e:seen[i]})).filter(({v,e})=>e && Math.abs(v.yaw)<32 && Math.abs(v.pitch)<16 && e.open>.7*usual);
  let slope=0,mid=at(ready.map(({e})=>e.along),.5);
  for(let k=0;k<6 && ready.length>5;k++) {
    let n=0,x=0,y=0,xx=0,xy=0;
    for(const {v,e} of ready) {const w=1/(1+((e.along-mid-slope*v.yaw)/.03)**2);n+=w;x+=w*v.yaw;y+=w*e.along;xx+=w*v.yaw*v.yaw;xy+=w*v.yaw*e.along;}
    const d=n*xx-x*x+1e-3*n*n;slope=(n*xy-x*y)/d;mid=(y-slope*x)/n;
  }
  const over=at(ready.map(({e})=>e.over),.5);
  return seen.map((e,i)=>{
    if(!e || !(usual>NARROW)) return 0;
    const shut=limit((.82-e.open/usual)/.35), near=Math.abs(views[i].yaw)<40;
    const away=near ? limit((Math.hypot(e.along-mid-slope*views[i].yaw,e.over-over)-.035)/.07) : 0;
    return Math.max(shut,away);
  });
}

/** The same judgement while the views still come: f(view) gives its fault against those before it, and learns from it. */
export function watchEyes(memory=240) {
  const past=[];
  let since=0, usual=0, level=0, slope=0, mid=0;
  const middle=(list,q=.5)=>list.sort((a,b)=>a-b)[Math.floor(q*(list.length-1))];
  function learn() {
    usual=middle(past.map(e=>e.open),.7);
    const open=past.filter(e=>e.open>.7*usual);
    level=middle(open.map(e=>e.over));
    // Theil and Sen's line through where the irises stand at each yaw: glances aside do not bend it.
    const slopes=[], by=open.length<60 ? 1 : 3;
    for(let i=0;i<open.length;i+=by) for(let j=i+1;j<open.length;j+=by) if(Math.abs(open[i].yaw-open[j].yaw)>6) slopes.push((open[i].along-open[j].along)/(open[i].yaw-open[j].yaw));
    slope=slopes.length>5 ? middle(slopes) : 0;mid=middle(open.map(e=>e.along-slope*e.yaw));
  }
  return view=>{
    const e=eyesOf(view.landmarks,view.width||3,view.height||4);
    if(!e || !(Math.abs(view.yaw)<40)) return 0;
    let fault=0;
    if(past.length>=12 && usual>NARROW) {
      const shut=limit((.82-e.open/usual)/.35), away=limit((Math.hypot(e.along-mid-slope*view.yaw,e.over-level)-.035)/.07);
      fault=Math.max(shut,away);
    }
    if(Math.abs(view.yaw)<32 && Math.abs(view.pitch)<16) {
      past.push({...e,yaw:view.yaw});if(past.length>memory) past.shift();
      if(past.length>=12 && (since++%8===0 || past.length<24)) learn();
    }
    return fault;
  };
}
