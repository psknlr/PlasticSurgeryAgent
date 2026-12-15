// Local station. Only sampled, metadata-free JPEGs go to the operator's own service.
const rings = { low: "低位", level: "平视", high: "高位", holdout: "核验" };
const check = { front: "正面", oblique: "斜面", side: "侧面" };
const limit = 4032;

export function stableSamples(history, result, ms) {
  if (!result?.ok || ![ms, result.yaw, result.pitch, result.roll].every(Number.isFinite)) return [];
  const point = { yaw: result.yaw, pitch: result.pitch, roll: result.roll, ms };
  const last = history.at(-1);
  if (!last || ms - last.ms > 1600 || ms <= last.ms) return [point];
  // Don't mistake an in-tolerance sweep across the target for a stationary camera.
  const samples = [...history, point].filter((x) => ms - x.ms <= 2600);
  for (const angle of ["yaw", "pitch", "roll"]) {
    const a = samples.map((x) => x[angle]);
    if (Math.max(...a) - Math.min(...a) > 3) return [point];
  }
  return samples;
}

export function stable(history) {
  return history.length >= 3 && history.at(-1).ms - history[0].ms >= 500;
}

// The shutter fires by itself once the camera has been on target and still for half a second, unless the
// operator turned it off, the slot already has a photograph (only a tap replaces one), the last shot was
// moments ago, or two automatic tries at this slot have just failed: then the operator takes it by hand.
export const TRIES = 2;
export function autoShot({ on, history, now, cooldown, saved, misses }) {
  return !!on && !saved && misses < TRIES && now >= cooldown && stable(history);
}

export function nextTarget(state, previous = -1) {
  // Keep the slot IDs and the on-screen map in anatomical order; walk back along the middle ring.
  const levels = state.targets.flatMap((target, i) => target.ring === "level" ? [i] : []);
  const order = state.targets.map((target, i) => target.ring === "level" ? levels.pop() : i);
  const start = order.indexOf(previous);
  for (let i = 1; i <= order.length; i++) {
    const idx = order[(start + i) % order.length];
    if (!state.shots[state.targets[idx].id]) return idx;
  }
  return Math.max(0, previous);
}

export function advice(t, r) {
  if (!Number.isFinite(r?.yaw) || !Number.isFinite(r.pitch)) return "";
  const h = t.yaw - r.yaw, v = t.pitch - r.pitch;
  const move = [];
  if (Math.abs(h) > t.tol_yaw) move.push("向受拍者" + (h < 0 ? "右" : "左") + "侧绕行 " + Math.round(Math.abs(h)) + "°");
  if (Math.abs(v) > t.tol_pitch) move.push((v < 0 ? "降低" : "抬高") + "机位约 " + Math.round(Math.abs(v)) + "°");
  return move.join("，");
}

function angle(n, vertical = false) {
  if (!Number.isFinite(n)) return "—";
  const v = Math.round(Math.abs(n));
  if (!v) return vertical ? "平视" : "正面";
  return (vertical ? (n > 0 ? "上" : "下") : (n > 0 ? "左" : "右")) + v + "°";
}

function dot(el, yaw) {
  const a = yaw * Math.PI / 180;
  const x = 155 + 128 * Math.sin(a), y = 25 + 93 * Math.cos(a);
  el.setAttribute("cx", x);
  el.setAttribute("cy", y);
  return [x, y];
}

async function jpeg(source, cap) {
  const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
  if (!w || !h) throw Error("相机尚未提供画面，请稍候。");
  const c = document.createElement("canvas");
  const k = Math.min(1, cap / Math.max(w, h));
  c.width = Math.round(k * w);
  c.height = Math.round(k * h);
  try {
    if (cap === limit && Math.min(c.width, c.height) < 960) throw Error("短边不足 960 像素，请换用高分辨率相机或导入原图。");
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, c.width, c.height);
    const bytes = await new Promise((resolve) => c.toBlob(resolve, "image/jpeg", cap === limit ? 0.96 : 0.86));
    if (!bytes || bytes.type !== "image/jpeg") throw Error("无法生成 JPEG，请再试一次。");
    return bytes;
  } finally { c.width = c.height = 0; }
}

async function photo(file) {
  if (file.size > 35 * 1024 * 1024) throw Error("照片过大，请选择 35 MB 以内的原图。");
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  try { return await jpeg(bmp, limit); }
  finally { bmp.close(); }
}

function main() {
  const $ = (id) => document.getElementById(id);
  const video = $("video"), intro = $("intro");
  const token = location.hash.slice(1);
  let state, index = 0, stream, history = [], last = null;
  let busy = false, asking = false, epoch = 0, timer, poll, cooldown = 0;
  // Automatic capture is on unless the operator turns it off; misses counts failed automatic tries at this slot.
  let automatic = true, misses = 0;
  const active = () => state.targets[index];
  const running = () => state.job.status === "running";
  const locked = () => busy || asking || running();
  const text = (id, s) => { $(id).textContent = s || ""; };
  const error = (e) => e.name === "AbortError" ? "请求超时，请检查本地服务并刷新核对保存状态。" :
    e.name === "TypeError" ? "连接失败，请确认本地服务正常后刷新。" : e.message;

  async function api(path, body, asBlob = false) {
    if (!token) throw Error("缺少访问密钥。请使用采集服务启动时给出的完整链接。");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), asBlob ? 120000 : 30000);
    try {
      const headers = { Authorization: "Bearer " + token };
      const options = { headers, signal: controller.signal, cache: "no-store", redirect: "error", mode: "same-origin" };
      if (body !== undefined) {
        options.method = "POST";
        if (body instanceof Blob) options.body = body;
        else if (body !== null) {
          headers["Content-Type"] = "application/json";
          options.body = JSON.stringify(body);
        }
      }
      const res = await fetch("/api/" + path, options);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw Error(typeof data.detail === "string" ? data.detail : "服务返回错误 " + res.status + "，请重新打开采集链接。");
      }
      if (asBlob) return await res.blob();
      return res.status === 204 ? null : await res.json();
    } finally { clearTimeout(timeout); }
  }

  function notice(message = "", success = false) {
    text("notice", message);
    $("notice").hidden = !message;
    $("notice").classList.toggle("success", success);
  }

  function controls() {
    const saved = !!state.shots[active().id];
    $("capture").disabled = locked() || (stream && video.readyState < 2);
    text("capture", asking ? "请求相机权限…" : busy ? "正在核验…" : !stream ? "开启相机" :
      (saved ? "重拍此机位" : stable(history) ? "拍摄此机位" : "手动试拍"));
    $("stop").hidden = !stream;
    $("stop").disabled = busy;
    $("auto").disabled = locked();
    $("auto").checked = automatic;
    $("import").disabled = $("help").disabled = locked();
    $("build").disabled = locked() || !state.ready || state.job.status === "done";
    text("build", running() ? "重建进行中…" : state.job.status === "done" ? "模型已生成" :
      state.job.status === "failed" ? "重新尝试重建" : "开始三维重建");
    for (const b of $("targets").querySelectorAll("button")) b.disabled = locked();
  }

  function updatePose(r) {
    last = r;
    const hold = stable(history);
    $("stability").querySelectorAll("i").forEach((el, i) => el.classList.toggle("on", hold || i < Math.min(history.length, 2)));
    text("actualYaw", angle(r?.yaw));
    text("actualPitch", angle(r?.pitch, true));
    const yawOK = Number.isFinite(r?.yaw);
    $("now").setAttribute("visibility", yawOK ? "visible" : "hidden");
    if (yawOK) dot($("now"), r.yaw);
    text("quality", r ? "板角 " + (r.card_corners ?? 0) + " · 检验标记 " + (r.check_markers ?? 0) + "/2" : "");
    $("hint").hidden = !stream;
    text("hint", "目标 " + angle(active().yaw) + " / " + angle(active().pitch, true) +
      (yawOK ? "　当前 " + angle(r.yaw) + " / " + angle(r.pitch, true) : ""));
    frameBox();
    const t = active(), saved = state.shots[t.id];
    let title = saved ? "已采集，可重新拍摄" : "准备拍摄";
    let tip = saved ? "已采 " + angle(saved.yaw) + "，" + angle(saved.pitch, true) +
      "。新照片通过后替换，之前的重建结果随之失效。" :
      t.role === "holdout" ? "单独拍摄核验照，不参与表面拟合。请勿重复使用已拍照片。" : "相机朝向面部中心，保持同一镜头与焦距。";
    if (running()) { title = "正在重建"; tip = "请保留采集服务运行，完成后可下载模型。"; }
    else if (state.job.status === "done" && !stream) {
      title = "重建完成";
      tip = "请先下载结果。如需重拍，点选下方机位再拍摄或导入。新照片通过后，现有结果将失效。";
    }
    else if (stream) {
      title = !r ? "正在分析取景" : hold ? "保持不动，已对准" : r.ok ? "请保持机位稳定" :
        advice(t, r) || "请调整取景";
      const armed = automatic && !saved && misses < TRIES;
      tip = r?.reasons?.join(" · ") || (hold ? (armed ? "即将自动拍摄，请保持不动。" :
        saved ? "此机位已有照片，按「重拍此机位」替换。" :
        automatic ? "自动拍摄未通过，请按提示调整后按下快门。" : "可按下快门，照片将再次检查。") :
        armed && r?.ok ? "已对准，保持稳定即自动拍摄。" : "保持人物静止，相机朝向面部中心。");
      if (r && !yawOK) tip += "。可点「手动试拍」用全分辨率照片重新检查。";
      if (r?.ok && !hold && !history.length) tip = "取景反馈较慢，请手动试拍，按原图核验。";
      if (saved || state.job.status === "done") tip += " 新照片通过后将替换所选机位并使旧结果失效。";
    }
    text("signal", title);
    text("prompt", tip);
    controls();
  }

  function frameBox() {
    const el = $("box"), box = last?.face_box;
    el.hidden = !stream || !box || !video.videoWidth;
    if (el.hidden) return;
    const w = video.clientWidth, h = video.clientHeight;
    const k = Math.min(w / video.videoWidth, h / video.videoHeight);
    const W = video.videoWidth * k, H = video.videoHeight * k;
    const [x, y, bw, bh] = box;
    Object.assign(el.style, { left: ((w - W) / 2 + x * W) + "px", top: ((h - H) / 2 + y * H) + "px",
      width: (bw * W) + "px", height: (bh * H) + "px" });
    el.classList.toggle("good", last.ok);
  }

  function render() {
    const t = active();
    const slots = state.targets.filter((x) => x.ring === t.ring);
    const pos = slots.indexOf(t) + 1;
    const path = t.ring === "holdout" ? "" : t.ring === "level" ? " ← " : " → ";
    text("lane", rings[t.ring] + path + " " + pos + " 号位");
    text("route", t.ring === "holdout" ? "核验照独立拍摄，不复用拟合照片。" :
      t.ring === "level" ? "平视圈反向走，从受拍者左侧向右侧拍摄（12 → 1 号位）。" :
      "从受拍者右侧向左侧拍摄（1 → 12 号位），始终朝向面部。");
    text("target", (check[t.view] ? check[t.view] + " · " : "") + angle(t.yaw) + "　" + angle(t.pitch, true));
    text("count", Object.keys(state.shots).length + " / " + state.targets.length + " 张");
    text("yaw", angle(t.yaw) + " ±" + t.tol_yaw + "°");
    text("pitch", angle(t.pitch, true) + " ±" + t.tol_pitch + "°");
    $("ticks").replaceChildren();
    for (const x of slots) {
      const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("fill", state.shots[x.id] ? "#15866d" : "#acbfb7");
      c.setAttribute("r", "3.5");
      dot(c, x.yaw);
      $("ticks").append(c);
    }
    const [x, y] = dot($("goal"), t.yaw);
    $("toward").setAttribute("x2", x);
    $("toward").setAttribute("y2", y);
    $("targets").replaceChildren();
    for (const [ring, label] of Object.entries(rings)) {
      const group = document.createElement("div"), row = document.createElement("div");
      group.className = "group"; row.className = "slots";
      group.append(label, row);
      let n = 0;
      state.targets.forEach((target, idx) => {
        if (target.ring !== ring) return;
        n++;
        const btn = document.createElement("button");
        const saved = state.shots[target.id];
        btn.className = "slot" + (saved ? " saved" : "");
        if (idx === index) btn.setAttribute("aria-current", "step");
        btn.textContent = check[target.view] || String(n);
        btn.title = label + " " + btn.textContent + " (" + target.id + ")，" + angle(target.yaw) + "，" + angle(target.pitch, true) +
          (saved ? "，已采集，可重拍" : "，待采集");
        btn.setAttribute("aria-label", btn.title);
        btn.onclick = () => {
          if (locked()) return;
          index = idx; misses = 0; notice(); reset(); render(); schedule();
          $("stage").scrollIntoView({ block: "nearest" });
        };
        row.append(btn);
      });
      $("targets").append(group);
    }
    const remaining = state.targets.length - Object.keys(state.shots).length;
    text("todo", state.reasons?.join(" · ") || (remaining ? "建议补齐全部机位，尚余 " + remaining + " 张。" : "已完成全部机位。"));
    const job = state.job;
    $("job").hidden = job.status === "idle";
    text("job", [job.stage, job.message, job.grade ? "内部等级 " + job.grade + "，不代表临床精度。" : ""].filter(Boolean).join(" · "));
    $("viewer").hidden = job.status !== "done";
    if (job.status === "done") $("viewer").href = "/model?v=" + encodeURIComponent(job.version) + "#" + token;
    else $("viewer").removeAttribute("href");
    $("downloads").replaceChildren();
    for (const item of job.downloads || []) {
      const b = document.createElement("button");
      b.textContent = item.label;
      b.onclick = () => download("files/" + encodeURIComponent(item.file) + "?v=" + encodeURIComponent(job.version), item.file, b);
      $("downloads").append(b);
    }
    updatePose(null);
  }

  function reset() {
    epoch++;
    clearTimeout(timer);
    history = [];
    last = null;
  }

  function closeCamera() {
    reset();
    const old = stream;
    stream = null;
    old?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    video.hidden = true;
    $("standby").hidden = false;
    $("stage").classList.remove("live");
    text("mode", "未开启相机");
    text("pixels", "使用后置主摄");
    if (state) updatePose(null);
  }

  function schedule(delay = 0) {
    clearTimeout(timer);
    if (stream && !document.hidden && !locked() && !intro.open) timer = setTimeout(preview, delay);
  }

  async function start() {
    if (locked()) return;
    if (!navigator.mediaDevices?.getUserMedia || !isSecureContext) {
      notice("相机需要本机 localhost 或可信 HTTPS。也可逐张导入原始照片。");
      return;
    }
    reset();
    const current = epoch;
    asking = true; misses = 0; controls(); notice();
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: {
        facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 },
      }, audio: false });
      if (current !== epoch || document.hidden) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      const track = media.getVideoTracks()[0];
      track.onended = () => { if (stream === media) { closeCamera(); notice("相机已断开，请重新开启。"); } };
      video.srcObject = media;
      video.hidden = false;
      $("standby").hidden = true;
      await video.play();
      if (current !== epoch) return;
      $("stage").classList.add("live");
      text("mode", track.getSettings().facingMode === "user" ? "前置相机 · 建议换后置" : "实时取景");
      text("pixels", video.videoWidth + " × " + video.videoHeight);
      updatePose(null);
    } catch (e) {
      if (current === epoch) {
        closeCamera();
        notice("无法开启相机，请检查权限和设备占用。也可导入原始照片。");
      }
    } finally { asking = false; controls(); schedule(); }
  }

  async function preview() {
    if (!stream || locked() || document.hidden) return;
    const current = epoch;
    const sampled = performance.now();
    try {
      const data = await jpeg(video, 1080);
      if (current !== epoch) return;
      const r = await api("preview/" + active().id, data);
      if (current !== epoch) return;
      const now = performance.now();
      history = now - sampled < 1400 ? stableSamples(history, r, sampled) : [];
      updatePose(r);
      if (autoShot({ on: automatic, history, now, cooldown, saved: !!state.shots[active().id], misses })) {
        await shoot(undefined, true); return;
      }
      schedule(Math.max(90, 280 - (now - sampled)));
    } catch (e) {
      if (current !== epoch) return;
      closeCamera(); notice(error(e));
    }
  }

  async function fullFrame() {
    // Prefer a sensor still, with full-size video as a fallback on browsers without ImageCapture.
    if (window.ImageCapture) {
      let blob;
      try { blob = await new ImageCapture(stream.getVideoTracks()[0]).takePhoto(); }
      catch { /* no still capture support on this device */ }
      if (blob) return photo(blob);
    }
    return jpeg(video, limit);
  }

  // A quick flash of the preview (and a tick on phones that vibrate) says a photograph was taken by itself.
  function flash() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    $("stage").animate?.([{ filter: "brightness(1.8)" }, { filter: "none" }], { duration: 260, easing: "ease-out" });
    navigator.vibrate?.(35);
  }

  async function shoot(file, byItself = false) {
    if (locked() || (!stream && !file)) return;
    reset();
    const current = epoch, id = active().id;
    busy = true; controls(); notice();
    const paused = () => byItself && misses >= TRIES ? " 此机位暂停自动拍摄，调整后请按下快门。" : "";
    try {
      const image = await (file ? photo(file) : fullFrame());
      if (current !== epoch || document.hidden) return;
      const r = await api("shoot/" + id, image);
      if (!r.ok) {
        if (byItself) misses++;
        notice("未保存，请重拍。" + (r.reasons?.join(" · ") || advice(active(), r)) + paused());
        return;
      }
      if (byItself) flash();
      misses = 0;
      state = await api("state");
      index = nextTarget(state, index);
      if (state.shots[active().id]) closeCamera();
      render();
      notice("已保存 " + id + "。 " + (state.shots[active().id] ?
        (state.ready ? "可开始重建或选机位重拍。" : "请查看下方补拍要求。") :
        active().ring === "level" ? "平视圈反向，从 12 号位拍到 1 号位。" : "请移至下一机位。"), true);
    } catch (e) {
      if (byItself) misses++;
      notice(error(e) + paused());
    } finally {
      busy = false;
      cooldown = performance.now() + 1500;
      updatePose(null); schedule(300);
    }
  }

  async function download(path, name, el) {
    el.disabled = true;
    try {
      const data = await api(path, undefined, true);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(data); a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) {
      if (intro.open) { text("introError", error(e)); $("introError").hidden = false; }
      else { text("job", error(e)); $("job").hidden = false; }
    } finally { el.disabled = false; }
  }

  async function refresh() {
    clearTimeout(poll);
    try {
      state = await api("state");
      render();
      if (running()) poll = setTimeout(refresh, 2000);
    } catch (e) {
      $("job").hidden = false;
      text("job", error(e) + " 正在重试…");
      poll = setTimeout(refresh, 4000);
    }
  }

  async function build() {
    if (locked() || !state.ready || state.job.status === "done") return;
    closeCamera(); busy = true; controls(); notice();
    try {
      await api("build", null);
      await refresh();
    } catch (e) {
      $("job").hidden = false; text("job", error(e));
    } finally { busy = false; controls(); }
  }

  function instructions() {
    closeCamera();
    $("approval").hidden = !!state.consent;
    $("begin").disabled = !state.consent && !$("agree").checked;
    $("kit").hidden = !state.kit_pdf;
    text("begin", state.consent ? "返回采集" : "确认并进入采集");
    $("introError").hidden = true;
    intro.showModal();
  }

  $("help").disabled = true;
  $("help").onclick = instructions;
  $("kit").onclick = () => download("kit.pdf", "PlastiCraft_拍摄指南与标定卡.pdf", $("kit"));
  $("agree").onchange = () => { $("begin").disabled = !$("agree").checked; };
  $("begin").onclick = async () => {
    if (state.consent) { intro.close(); return; }
    if (!$("agree").checked) return;
    $("agree").disabled = $("begin").disabled = true;
    try {
      await api("consent", { accepted: true });
      await load();
    } catch (e) {
      text("introError", error(e)); $("introError").hidden = false;
    } finally { $("agree").disabled = $("begin").disabled = false; }
  };
  $("capture").onclick = () => stream ? shoot() : start();
  $("stop").onclick = closeCamera;
  // Switching it back on re-arms every slot; either way the shutter waits for a fresh half second.
  $("auto").onchange = () => { automatic = $("auto").checked; misses = 0; history = []; updatePose(last); };
  $("import").onclick = () => { closeCamera(); $("file").click(); };
  $("file").onchange = () => {
    const file = $("file").files[0];
    $("file").value = "";
    if (file) shoot(file);
  };
  $("build").onclick = build;
  video.onloadeddata = () => { if (state) controls(); };
  window.addEventListener("resize", frameBox);
  document.addEventListener("visibilitychange", () => { if (document.hidden) closeCamera(); });
  window.addEventListener("pagehide", () => { closeCamera(); clearTimeout(poll); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

  async function load() {
    state = await api("state");
    $("help").disabled = false;
    if (!state.consent) {
      text("loading", "请阅读拍摄指南并确认授权，才会启用图像采集。");
      if (!intro.open) instructions();
      return;
    }
    intro.close();
    $("loading").hidden = true;
    $("app").hidden = false;
    index = nextTarget(state);
    render();
    if (running()) poll = setTimeout(refresh, 2000);
  }
  load().catch((e) => text("loading", error(e)));
}

if (typeof document !== "undefined") main();
