"""Exercise the pinned public head with real browser landmark inference.

Fit five views. On three other views estimate only pose using the canonical
anchor set, then score the remaining common front-facing landmarks. This
checks detector consistency on one rendered asset, not physical accuracy.
"""
import argparse
from pathlib import Path
import json
import subprocess
import sys
import cv2
import numpy as np
from playwright.sync_api import sync_playwright

SCRIPT = """
async () => {
 const {createEstimator}=await import('./static/facefit/pose.js');
 const {fitViews,fitWithPrior,normals}=await import('./static/facefit/fit_geometry.js');
 const {weights}=await import('./static/facefit/shape.js');
 const base=await (await fetch('static/facefit/canonical_face.json')).json();
 const views=await (await fetch('static/facefit/sample-views.json')).json();
 const estimator=await createEstimator();
 const frames=[];
 for(const i of [17,15,20,13,22,36,37,38]){
   const row=views[i], cn=document.createElement("canvas");
   cn.width=756;cn.height=1008;
   const b=Uint8Array.from(atob(row.data),c=>c.charCodeAt(0));
   const src=await createImageBitmap(new Blob([b],{type:'image/jpeg'}));
   cn.getContext('2d').drawImage(src,0,0,756,1008);
   src.close();
   const bmp=await createImageBitmap(await new Promise(r=>cn.toBlob(r,"image/jpeg",.96)));
   const r=await estimator.inspect(bmp);
   bmp.close();
   if(!r.landmarks?.length) throw Error("Missing landmarks: "+i);
   frames.push({...r,role:row.role,name:row.name,width:756,height:1008});
 }
 estimator.close();
 const train=frames.filter(v=>v.role==='capture');
 const ref=fitViews(base,train);
 const alt=fitWithPrior(base,train,await weights());
 return {old:ref.positions,trial:alt.positions,used:alt.usedPrior,
   anchors:base.procrustes_landmarks.map(r=>r[0]),normals:normals(base.positions,base.triangles),
   hold:frames.filter(v=>v.role==="holdout").map(v=>({name:v.name,
     xy:v.landmarks.slice(0,468).map(p=>[p.x*756,p.y*1008]),yaw:v.yaw,pitch:v.pitch}))};
}
"""

def score(bundle):
    result=dict(usedPrior=bundle['used'],views=[])
    K=np.array([[1260.,0,378],[0,1260.,504],[0,0,1]])
    for view in bundle['hold']:
        a,b=np.deg2rad([view['yaw'],view['pitch']])
        direction=[np.sin(a)*np.cos(b),np.sin(b),np.cos(a)*np.cos(b)]
        cos=np.asarray(bundle['normals'])@direction
        y=np.asarray(view['xy'])
        anchors=np.array(bundle['anchors'])
        use=anchors[cos[anchors]>.12]
        score=cos>.25
        score[anchors]=False
        row={'name':view['name'],'anchorCount':len(use),'pointCount':int(score.sum())}
        if len(use)<6 or score.sum()<10:
            raise ValueError('Insufficient common observations')
        for key in ('old','trial'):
            x=np.asarray(bundle[key])*[1,-1,-1]
            ok,rv,tv=cv2.solvePnP(x[use],y[use],K,None,flags=cv2.SOLVEPNP_SQPNP)
            if not ok:
                raise ValueError("Invalid camera pose")
            rv,tv=cv2.solvePnPRefineLM(x[use],y[use],K,None,rv,tv)
            xy=cv2.projectPoints(x,rv,tv,K,None)[0].reshape(-1,2)
            err=np.linalg.norm(xy[score]-y[score],axis=1)
            row[key]={'medianPx':float(np.median(err)),'p90Px':float(np.percentile(err,90))}
        result['views'].append(row)
    return result

def main():
    p=argparse.ArgumentParser()
    p.add_argument('preview',type=Path,help='Path to the local preview.py launcher')
    p.add_argument('--chromium',type=Path)
    args=p.parse_args()
    proc=subprocess.Popen([sys.executable,'-I','-B',str(args.preview),'--no-browser'],stdout=subprocess.PIPE,text=True)
    try:
        url=proc.stdout.readline().strip()
        if not url.startswith("http://127.0.0.1:"):
            raise RuntimeError("Unexpected local preview address")
        with sync_playwright() as pw:
            b=pw.chromium.launch(executable_path=str(args.chromium.resolve()) if args.chromium else None)
            page=b.new_page()
            page.goto(url)
            report=score(page.evaluate(SCRIPT))
            print(json.dumps(report,indent=2,ensure_ascii=False))
            b.close()
    finally:
        proc.terminate()
        proc.wait()
if __name__=='__main__':
    main()
