// The outline that helps someone film themselves: how large the face should be and where, when it has been there long
// enough to begin, and whether the head turns too fast. It only looks at what the detector says; pictures never come here.
import {separation} from "./policy.js?v=guide1";

// The face from its hairline to its chin, as the detector's box has it: about what a phone sees at 45 cm. That is large
// enough for the skin to be seen, and leaves room for the hair and for a head seen from the side, which is wider.
export function aimFor(width,height) {
  return {x:.5,y:.47,tall:.48*Math.min(width,height)/height};
}
const HOLD=700;                                       // ms the face stays in the outline before filming begins
const WINDOW=450, QUICK=60, CALM=40;                  // ms over which a turn is measured; degrees a second that are too many, and fine again
const between=(v,a,b)=>v>=a && v<=b;

export function createGuide() {
  let begun=false, waived=false, since=null, quick=false, past=[], size="", last=0;
  // Where the face is against the outline. Before filming the limits are the outline's own, afterwards wider: a head that
  // turns moves in the picture, and advice that comes and goes helps no one.
  function place(box,width,height) {
    if(!box) return "face";
    const aim=aimFor(width,height), [l,t,w,h]=box, ratio=h/aim.tall;
    const near=begun && size!=="back" ? 1.55 : 1.4, far=begun && size!=="closer" ? .6 : .68;
    size=ratio<far ? "closer" : ratio>near ? "back" : "";
    if(size) return size;
    if(begun) return l<.03 || l+w>.97 || t<.03 || t+h>.97 ? "centre" : null;
    return Math.hypot((l+w/2-aim.x)*width,(t+h/2-aim.y)*height)>.24*aim.tall*height ? "centre" : null;
  }
  function speed(seen,time) {
    if(!Number.isFinite(seen.yaw) || !Number.isFinite(seen.pitch)) {past=[];return 0;}
    past.push({yaw:seen.yaw,pitch:seen.pitch,time});
    while(past.length>2 && time-past[1].time>=WINDOW) past.shift();
    const gap=time-past[0].time;
    return gap>=.6*WINDOW && gap<3*WINDOW ? 1000*separation(past[0],past.at(-1))/gap : 0;
  }
  return {
    /** One look: {yaw,pitch,roll,ok,face_box} from the detector, the picture's size, the time in ms. Returns {begun, held (0 to
     * 1, how much of the wait is over), place ("face", "closer", "back", "centre" or null), quick, keep (begun, or about to: the still looks at
     * the front are the best there are), poor (too quick or too far off for a good view), side (gone from sight
     * because it turned so far, which is no fault), speed}. */
    look(seen,width,height,time) {
      const turning=speed(seen,time), where=place(seen.face_box,width,height);
      quick=turning>(quick ? CALM : QUICK);
      const front=seen.ok && between(seen.yaw,-14,14) && between(seen.pitch,-17,17) && between(seen.roll,-12,12);
      if(Number.isFinite(seen.yaw)) last=seen.yaw;
      if(!begun) {
        if(where || !front || turning>QUICK) since=null;
        else {since??=time;begun=time-since>=HOLD;}
      }
      return {begun,held:begun ? 1 : since===null ? 0 : Math.min(1,(time-since)/HOLD),place:where,front,quick,keep:begun || since!==null,poor:quick || where==="closer" && !waived,side:begun && !seen.face_box && Math.abs(last)>50,speed:turning};
    },
    /** Begin without waiting for the outline. */
    skip() {begun=waived=true;},
  };
}

export const SAY={
  face:["face","请让面部完整入镜","坐到画面中间，光线均匀一些。"],
  closer:["closer","请靠近一点","让脸和轮廓一样大。"],
  back:["back","请离远一点","让脸和轮廓一样大。"],
  centre:["centre","请移到画面中间","让脸落在轮廓里。"],
  front:["front","请看向镜头","脸正对镜头，保持片刻。"],
  hold:["hold","很好，请保持不动","马上自动开始录制。"],
  slower:["slower","请转慢一点","转得慢，画面才清晰。"],
};
/** The one thing to say before filming begins, or a correction while it goes on; null when there is nothing to correct. */
export function correction(look) {
  if(look.begun) return look.place && look.place!=="face" ? SAY[look.place] : look.quick ? SAY.slower : null;
  return SAY[look.place || (look.front ? "hold" : "front")];
}
