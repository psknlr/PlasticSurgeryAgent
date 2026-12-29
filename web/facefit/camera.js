// Only the current session sees device IDs. They never go into the archive.
const lensLabel=label=>{
  if (/前置|前摄|前鏡|自拍|\b(front|selfie|facetime)\b/i.test(label)) return "user";
  if (/后置|後置|后摄|後鏡|\b(rear|back|environment|world)\b/i.test(label)) return "environment";
  return null;
};

export function describe(track) {
  const {deviceId,facingMode}=track.getSettings?.() || {};
  const facing=["user","environment"].includes(facingMode) ? facingMode : lensLabel(track.label || "");
  return {id:deviceId || "",facing};
}

export function release(media) {
  for (const track of media?.getTracks() || []) {
    track.onended=null;
    track.stop();
  }
}

export function cameraDenied(error) {
  return ["NotAllowedError","SecurityError"].includes(error?.name);
}

// A preference permits a single-camera device to start. An explicit live swap
// must change lenses. On older browsers use a *labelled* video input only.
export async function openCamera(devices, facing, {previous, pin, active, size={width:{ideal:3840},height:{ideal:2160}}}) {
  const video=size;
  async function attempt(selection, knownFacing=null) {
    if (!active()) return null;
    const media=await devices.getUserMedia({audio:false, video:{...video,...selection}});
    try {
      if (!active()) { release(media); return null; }
      const track=media.getVideoTracks()[0];
      if (!track || track.readyState==="ended") throw Error("Camera unavailable");
      const camera=describe(track);
      const exactId=selection.deviceId?.exact;
      if (exactId && camera.id && camera.id!==exactId) throw Error("Device mismatch");
      if (!camera.facing && knownFacing && camera.id===exactId) camera.facing=knownFacing;
      if (!camera.facing && selection.facingMode?.exact && devices.getSupportedConstraints?.().facingMode)
        camera.facing=selection.facingMode.exact;
      if (pin && ((pin.id && pin.id!==camera.id) ||
          (pin.facing && pin.facing!==camera.facing))) throw Error("Original camera unavailable");
      if (previous && ((previous.id && camera.id===previous.id) || camera.facing!==facing))
        throw Error("Lens did not change");
      return {media,track,camera};
    } catch (error) {
      release(media);
      throw error;
    }
  }
  if (pin?.id) return attempt({deviceId:{exact:pin.id}},pin.facing);
  if (pin?.facing) return attempt({facingMode:{exact:pin.facing}});
  if (!previous) return attempt({facingMode:{ideal:facing}});
  try {
    return await attempt({facingMode:{exact:facing}});
  } catch (error) {
    if (cameraDenied(error) || !active() || !devices.enumerateDevices) throw error;
    const devicesList=await devices.enumerateDevices();
    const other=devicesList.find(d=>d.kind==="videoinput" && d.deviceId &&
      d.deviceId!==previous.id && lensLabel(d.label)===facing);
    if (!other) throw error;
    return attempt({deviceId:{exact:other.deviceId}},facing);
  }
}
