"""Exercise real seeks, bitmap reads and crops in Chromium. Inject synthetic observations, no detector/camera."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import sync_playwright


def check(src, chrome):
    root = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        movie = Path(tmp) / "sample.webm"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(src/"video.mp4"), "-c:v", "libvpx",
                        "-threads", "3", "-deadline", "realtime", "-b:v", "2M", str(movie)], check=True)
        browser = pw.chromium.launch(executable_path=chrome)
        page = browser.new_page(viewport={"width": 360, "height": 740})
        def serve(route):
            path = route.request.url.split("https://fixture.invalid/")[-1].split("?")[0]
            if not path:
                route.fulfill(content_type="text/html", body='<input type="file">')
            elif path in ("model", "tracks"):
                route.fulfill(content_type="application/json", path=src/"landmarks.json" if path == "tracks"
                              else root/"plasticraft/twin/data/canonical_face.json")
            elif path in ("video.js", "sweep.js", "policy.js", "crop.js", "hair.js", "pose.js"):
                route.fulfill(content_type="text/javascript", path=root/"web/facefit"/path)
            else:
                route.abort()
        page.route("**/*", serve)
        page.goto("https://fixture.invalid/")
        page.set_input_files("input", movie)
        rows = page.evaluate("""async ()=>{
          const {readVideo,watchCamera}=await import('/video.js'),{adaptivePlan}=await import('/sweep.js');
          const {prepareModel,estimatePose}=await import('/pose.js');
          const m=prepareModel(await (await fetch('/model')).json()),lm=await (await fetch('/tracks')).json();
          const file=document.querySelector('input').files[0], results=[];
          for(const live of [false,true]) {
            const plan=adaptivePlan({},false), player=document.createElement('video');
            const start=performance.now();
            const estimate={look(src,w,h){
              const time=live?player.currentTime:src.currentTime;
              const landmarks=lm.frames[Math.min(lm.frames.length-1,Math.floor(time*lm.fps))].map(([x,y])=>({x,y}));
              return {landmarks,...estimatePose(m,landmarks,w,h),ok:true,sharpness:10};
            }};
            let progress=0, sweep;
            if(live) {
              player.src=URL.createObjectURL(file);player.muted=true;await player.play();
              try {
                sweep=await watchCamera(player,estimate,{plan,live:()=>performance.now()-start<45000,finished:()=>player.ended,onLook(){}});
              } finally {player.pause();URL.revokeObjectURL(player.src);}
            } else {
              sweep=await readVideo(file,estimate,{plan,onLook(v){
                if(v<progress || v>1) throw Error('progress'); progress=v;
              }});
              if(progress!==1 || sweep.offered>plan.looks+plan.extra) throw Error('seek budget');
            }
            if(!sweep) throw Error("capture timeout");
            const frames=sweep.frames();
            if(!sweep.state().ready || frames.length>plan.most ||
               frames.some(f=>!f.crop?.data.length || f.crop.height>plan.tall || !f.picture?.data.length)) throw Error('capture');
            results.push({live,offers:sweep.offered,...sweep.state(),
              rgbaBytes:frames.reduce((n,f)=>n+f.crop.data.byteLength+f.picture.data.byteLength,0)});
          }
          return results;
        }""")
        print(json.dumps(dict(chromium=browser.version, results=rows)))
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src", type=Path)
    parser.add_argument("--chrome")
    args = parser.parse_args()
    check(args.src, args.chrome)
