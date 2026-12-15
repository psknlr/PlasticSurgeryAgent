import { test } from "node:test";
import assert from "node:assert/strict";
import { openCamera, release } from "../../web/facefit/camera.js";

const active=()=>true;
function feed(id,facingMode,label="") {
  const track={label,getSettings:()=>({deviceId:id,facingMode}),readyState:"live",
    stop(){this.readyState="ended";}};
  return {track,getTracks:()=>[track],getVideoTracks:()=>[track]};
}

test("a preference reports the actual camera, leaving an unidentified webcam unmirrored",async()=>{
  for (const [label,expected] of [["后置相机","environment"],["Front Camera","user"],["USB Camera",null]]) {
    const result=await openCamera({getUserMedia:async()=>feed("id",undefined,label)},"user",{active});
    assert.equal(result.camera.facing,expected);
    release(result.media);
  }
});

test("on ignored facing constraints only a matching video input may be used for the retry",async()=>{
  const previous={id:"selfie",facing:"user"},wrong=feed("selfie","user"),right=feed("rear",undefined);
  const log=[];
  const devices={
    async getUserMedia(request) {
      log.push(request);
      return request.video.deviceId ? right : wrong;
    },
    async enumerateDevices() {
      assert.equal(wrong.track.readyState,"ended");
      return [
        {kind:"audioinput",deviceId:"mic",label:"Rear microphone"},
        {kind:"videoinput",deviceId:"other",label:"USB Camera"},
        {kind:"videoinput",deviceId:"rear",label:"Back Camera"},
      ];
    },
  };
  const acquired=await openCamera(devices,"environment",{previous,active});
  assert.equal(log.length,2);
  assert.ok(log.every(request=>request.audio===false));
  assert.deepEqual(log[1].video.deviceId,{exact:"rear"});
  assert.deepEqual(acquired.camera,{id:"rear",facing:"environment"});
  release(acquired.media);
});

test("camera denial never triggers device enumeration or repeated permission requests",async()=>{
  const devices={
    getUserMedia:async()=>{ throw new DOMException("denied","NotAllowedError"); },
    enumerateDevices:async()=>assert.fail("unexpected device access"),
  };
  await assert.rejects(openCamera(devices,"user",{previous:{id:"other"},active}),{name:"NotAllowedError"});
});

test("same facing direction with a different device ID cannot replace a pinned camera",async()=>{
  const pin={id:"rear",facing:"environment"},other=feed("wide","environment");
  const devices={async getUserMedia(req){
    assert.deepEqual(req.video.deviceId,{exact:pin.id});
    return other;
  }};
  await assert.rejects(openCamera(devices,"environment",{pin,active}),/mismatch/);
  assert.equal(other.track.readyState,"ended");
});

test("leaving the page while enumerating cameras prevents a later second request",async()=>{
  let visible=true,calls=0;
  const devices={
    async getUserMedia(){calls++;throw new DOMException("missing","OverconstrainedError");},
    async enumerateDevices(){visible=false;return [{kind:"videoinput",label:"Rear camera",deviceId:"back"}];},
  };
  const result=await openCamera(devices,"environment",{previous:{id:"front"},active:()=>visible});
  assert.equal(result,null);
  assert.equal(calls,1);
});
