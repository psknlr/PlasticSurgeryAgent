// Guided phone capture for a 3D twin (plasticraft/twin, protocol face-rings-v1).
//
// Four steps: consent (who recorded it, for which uses), the printed kit, the photographs (three rings round the
// face and three hold-outs, every shot checked as it is taken) and the upload. Each photograph is re-encoded in the
// browser, which leaves its EXIF (location, device serials, rotation) behind, and hashed before it leaves the
// phone; the server checks every hash and reconstructs on its own CPU. Nothing is sent to a third party.
import { api, ApiError, h, s, icon, toast, errorText, fmtNum, humanize } from "./core.js";

const MAX_LONG = 4032;     // px: the long side a frame is sent at (feature extraction reads at most 4096)
const QUALITY = 0.92;      // JPEG quality of the re-encode
// the server's limits (plasticraft/twin/qc.py): a frame outside them is kept for camera poses but not for the surface
const SOFT = 0.6;          // sharpness ratio below this fraction of the capture's median: soft
const DARK = 45, BRIGHT = 215, CLIPPED = 0.02;
const UPLOADS = 3;         // frames in flight at once
const CONSENT_TEXT = "The patient (or their proxy) agreed that the photographs may be taken and used as ticked, "
  + "processed on this site's server only.";
const SCOPE_TEXT = {
  reconstruction: "Build a 3D model of the face from the photographs (required)",
  case_record: "Keep the photographs and the model in the case record",
  research: "Use them, de-identified, in research",
  teaching: "Use them in teaching",
};

// ------------------------------------------------------------------------------------------------ the shot plan
/** The protocol's shots in order: each ring ear to ear, then the hold-outs. */
export function shotPlan(protocol) {
  const out = [];
  protocol.rings.forEach((ring, ri) => {
    for (let j = 0; j < ring.shots; j++) {
      const yaw = ring.yaw_deg[0] + (j * (ring.yaw_deg[1] - ring.yaw_deg[0])) / Math.max(1, ring.shots - 1);
      out.push({ role: "capture", ring: ring.name, ringIndex: ri, rings: protocol.rings.length, index: j, of: ring.shots,
        yaw, say: ring.say });
    }
  });
  for (const ho of protocol.holdouts) out.push({ role: "holdout", view: ho.view, say: ho.say });
  return out;
}

export const aroundText = (yaw) => (Math.abs(yaw) < 6 ? "straight on" : `${Math.round(Math.abs(yaw))}° to the subject's ${yaw < 0 ? "right" : "left"}`);

// ------------------------------------------------------------------------------------------------ pixels
function canvas(w, hh) {
  const c = document.createElement("canvas");
  c.width = w; c.height = hh;
  return c;
}

function grey(source, W, H) {
  const g = canvas(W, H).getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(source, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data, y = new Float32Array(W * H);
  for (let i = 0, p = 0; i < y.length; i++, p += 4) y[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  return y;
}

/** Variance of OpenCV's 3 × 3 Laplacian ([2 0 2; 0 -8 0; 2 0 2]) over the image's interior. */
function laplacianVar(y, W, H) {
  let s1 = 0, s2 = 0, n = 0;
  for (let r = 1; r < H - 1; r++) {
    for (let q = 1, i = r * W + 1; q < W - 1; q++, i++) {
      const L = 2 * (y[i - W - 1] + y[i - W + 1] + y[i + W - 1] + y[i + W + 1]) - 8 * y[i];
      s1 += L; s2 += L * L; n++;
    }
  }
  return n ? s2 / n - (s1 / n) ** 2 : 0;
}

/** The server's frame checks (plasticraft/twin/qc.py), run on the frame as it will be sent: the sharpness ratio
 * (the Laplacian's variance at half resolution over quarter resolution: blur removes fine detail first, while the
 * amount of texture in view largely cancels), the mean level and the fraction clipped white. */
export function measure(source, w, hh) {
  const half = grey(source, Math.max(8, Math.round(w / 2)), Math.max(8, Math.round(hh / 2)));
  const qW = Math.max(8, Math.round(w / 4)), qH = Math.max(8, Math.round(hh / 4));
  const quarter = grey(source, qW, qH);
  const fine = laplacianVar(half, Math.max(8, Math.round(w / 2)), Math.max(8, Math.round(hh / 2)));
  const coarse = laplacianVar(quarter, qW, qH);
  let sum = 0, hi = 0;
  for (let i = 0; i < quarter.length; i++) { sum += quarter[i]; if (quarter[i] >= 254) hi++; }
  return { sharpness: fine / Math.max(coarse, 1e-6), mean: sum / quarter.length, clipped: hi / quarter.length };
}

const median = (v) => { if (!v.length) return null; const a = [...v].sort((x, y) => x - y); return a[a.length >> 1]; };

/** What is wrong with a shot by the server's limits (empty when it is fine). ``ref`` is the median sharpness
 * ratio of the capture, as the server takes it (every photograph, hold-outs included), or null while there are
 * too few photographs to tell. */
export function judge(qc, ref) {
  const out = [];
  if (ref && qc.sharpness < SOFT * ref) out.push("blurred: hold still, let the camera focus, and take it again");
  if (qc.clipped > CLIPPED) out.push("highlights clipped: soften or move the light");
  if (qc.mean < DARK) out.push("too dark: add light (no flash)");
  if (qc.mean > BRIGHT) out.push("too bright: less light, or move out of the sun");
  return out;
}

/** Re-encode (which drops EXIF), at most MAX_LONG on the long side, and check. */
async function encode(source, w, hh) {
  const k = Math.min(1, MAX_LONG / Math.max(w, hh)), W = Math.round(w * k), H = Math.round(hh * k);
  const c = canvas(W, H), g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(source, 0, 0, W, H);
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("the browser could not encode the photograph"))), "image/jpeg", QUALITY));
  return { blob, width: W, height: H, qc: measure(c, W, H), url: URL.createObjectURL(blob) };
}

async function sha256(blob) {
  if (!crypto.subtle) throw new Error("hashing needs a secure (https) page");
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------------------------------------ the page
/** The capture workflow for one case. */
export function capturePage(caseRef, { me }) {
  const root = h("div", { class: "capture" });
  const st = {
    step: 0, protocol: null, plan: [], mode: "camera",
    consent: { scope: new Set(["reconstruction"]), confirmed: false, at: null },
    kit: new Set(), shots: [], at: 0, size: null, stream: null, imageCapture: null, busy: false,
  };
  const steps = ["Consent", "Kit", "Photographs", "Upload"];
  const head = h("ol", { class: "capture-steps" });
  const body = h("div", { class: "capture-body" });
  root.append(head, body);

  const stopCamera = () => {
    st.stream?.getTracks().forEach((t) => t.stop());
    st.stream = null; st.imageCapture = null;
  };
  // leaving the page (another route replaced it) releases the camera
  const onHash = () => setTimeout(() => {
    if (!root.isConnected) { stopCamera(); window.removeEventListener("hashchange", onHash); }
  }, 0);
  window.addEventListener("hashchange", onHash);

  const go = (i) => { if (i !== 2) stopCamera(); st.step = i; render(); };
  const kept = () => st.shots.filter((x) => x.role !== "skip");
  const captureCount = () => kept().filter((x) => x.role === "capture").length;
  const views = () => new Set(kept().filter((x) => x.role === "holdout").map((x) => x.view));

  function render() {
    head.replaceChildren(...steps.map((t, i) => h("li", { class: i === st.step ? "on" : i < st.step ? "done" : "" },
      h("span", { class: "n" }, i < st.step ? icon("check", 11) : String(i + 1)), t)));
    body.replaceChildren([consentStep, kitStep, photoStep, uploadStep][st.step]());
  }

  // ---------------------------------------------------------------- 1 consent
  function consentStep() {
    const next = h("button", { type: "button", class: "primary", disabled: !st.consent.confirmed || null, onclick: () => { st.consent.at = new Date().toISOString(); go(1); } },
      "Continue", icon("send", 13));
    return h("div", { class: "capture-card" },
      h("h2", "Consent"),
      h("p", "A 3D twin is built from about forty photographs of the face. They are processed on this site's own server, never by a third party."),
      h("fieldset", { class: "capture-scopes" }, h("legend", "The patient agreed to"),
        Object.entries(SCOPE_TEXT).map(([k, t]) => h("label", { class: "check" },
          h("input", { type: "checkbox", checked: st.consent.scope.has(k), disabled: k === "reconstruction" || null,
            onchange: (e) => { e.target.checked ? st.consent.scope.add(k) : st.consent.scope.delete(k); } }), t))),
      h("label", { class: "check strong" }, h("input", { type: "checkbox", checked: st.consent.confirmed, onchange: (e) => {
        st.consent.confirmed = e.target.checked; next.disabled = !e.target.checked; } }),
        "The patient, or their proxy, gave this consent to me today."),
      h("p", { class: "small muted" }, `Recorded by ${me.display_name} (${me.user_id}) when you continue.`),
      h("div", { class: "capture-actions" }, h("a", { class: "btn-link ghost", href: `#/case/${caseRef}` }, "Cancel"), next));
  }

  // ---------------------------------------------------------------- 2 kit
  function kitStep() {
    const p = st.protocol;
    const items = [
      ["rule", "The 100 mm rule on the printed sheet measures 100 mm (printed at 100 %, not “fit to page”)."],
      ["place", p.protocol.kit],
      ["subject", p.protocol.subject],
    ];
    const next = h("button", { type: "button", class: "primary", onclick: () => go(2) }, "Start the photographs", icon("camera", 13));
    const sync = () => { next.disabled = items.some(([k]) => !st.kit.has(k)) || null; };
    sync();
    return h("div", { class: "capture-card" },
      h("h2", "The kit and the subject"),
      h("div", { class: "capture-kit" },
        h("a", { href: p.kit_sheet, target: "_blank", rel: "noopener", class: "capture-sheet", title: "Open the sheet to print it" },
          h("img", { src: p.kit_sheet, alt: "The capture kit: a ChArUco scale card, a check strip with two markers 120 mm apart, and a 100 mm rule" })),
        h("div", {},
          h("p", "The card sets the scale; the strip checks it, never used to set it. Print the sheet on A4 at 100 %, cut out the card and the strip, and keep them flat."),
          h("a", { class: "btn-link small", href: p.kit_sheet, target: "_blank", rel: "noopener" }, icon("file", 13), "Open the sheet to print"),
          h("ul", { class: "capture-checks" }, items.map(([k, t]) => h("li", {}, h("label", { class: "check" },
            h("input", { type: "checkbox", checked: st.kit.has(k), onchange: (e) => { e.target.checked ? st.kit.add(k) : st.kit.delete(k); sync(); } }), t)))),
          h("p", { class: "small muted" }, `Hold the phone ${p.protocol.distance_m[0] * 100}–${p.protocol.distance_m[1] * 100} cm from the face. ${p.protocol.overlap}`))),
      h("div", { class: "capture-actions" }, h("button", { type: "button", class: "ghost", onclick: () => go(0) }, "Back"), next));
  }

  // ---------------------------------------------------------------- 3 photographs
  function photoStep() {
    const wrap = h("div", { class: "capture-card wide" });
    const modes = h("div", { class: "segmented", role: "group", "aria-label": "How to take the photographs" },
      [["camera", "Guided camera", "camera"], ["import", "Import photos", "image"]].map(([v, t, ic]) => h("button", {
        type: "button", class: st.mode === v ? "on" : "", "aria-pressed": String(st.mode === v),
        onclick: () => { if (st.mode !== v) { st.mode = v; if (v !== "camera") stopCamera(); render(); } } }, icon(ic, 13), t)));
    const strip = h("div", { class: "capture-strip" });
    const counter = h("div", { class: "capture-counter" });
    const next = h("button", { type: "button", class: "primary", onclick: () => { stopCamera(); go(3); } }, "Review and upload", icon("send", 13));
    const refresh = () => {
      rejudge();
      const n = captureCount(), v = views();
      counter.replaceChildren(
        h("span", { class: n >= st.protocol.limits.min_capture_frames ? "ok-text" : "" }, `${n} capture photo${n === 1 ? "" : "s"}`),
        h("span", { class: "muted" }, ` (at least ${st.protocol.limits.min_capture_frames}; the protocol takes 36)`),
        h("span", " · hold-outs "), ...["front", "oblique", "side"].map((x) => h("span", { class: `badge ${v.has(x) ? "ok" : ""}` }, x)));
      next.disabled = n < st.protocol.limits.min_capture_frames || null;
      strip.replaceChildren(...st.shots.map((x, i) => thumb(x, i, refresh)));
    };
    wrap.append(h("div", { class: "row gap wrap" }, h("h2", "Photographs"), modes),
      st.mode === "camera" ? cameraPane(refresh) : importPane(refresh), counter, strip,
      h("div", { class: "capture-actions" }, h("button", { type: "button", class: "ghost", onclick: () => go(1) }, "Back"), next));
    refresh();
    return wrap;
  }

  function thumb(x, i, refresh) {
    const issues = x.issues || [];
    const label = x.role === "holdout" ? `hold-out · ${x.view}` : x.role === "skip" ? "left out" : x.ring ? `${x.ring} ${x.index + 1}` : `photo ${i + 1}`;
    const pick = h("select", { "aria-label": `Use of ${label}`, onchange: (e) => {
      const v = e.target.value;
      if (v.startsWith("holdout:")) {
        const view = v.slice(8);
        for (const o of st.shots) if (o.role === "holdout" && o.view === view) o.role = "capture";
        x.role = "holdout"; x.view = view;
      } else { x.role = v; delete x.view; }
      refresh();
    } }, [["capture", "Capture"], ["holdout:front", "Hold-out: front"], ["holdout:oblique", "Hold-out: oblique"], ["holdout:side", "Hold-out: side"], ["skip", "Leave out"]]
      .map(([v, t]) => h("option", { value: v, selected: (x.role === "holdout" ? `holdout:${x.view}` : x.role) === v || null, disabled: (v !== "skip" && x.wrongSize) || null }, t)));
    return h("figure", { class: `capture-thumb ${x.role}${issues.length ? " warn" : ""}` },
      h("img", { src: x.url, alt: label, loading: "lazy" }),
      h("figcaption", {}, h("b", label), issues.length ? h("span", { class: "small warn-text", title: issues.join("; ") }, icon("alert", 11), issues[0].split(":")[0]) : h("span", { class: "small muted" }, `${x.width}×${x.height}`), pick));
  }

  function accept(fr, extra) {
    const shot = { ...fr, ...extra };
    if (!st.size) st.size = [fr.width, fr.height];
    shot.wrongSize = fr.width !== st.size[0] || fr.height !== st.size[1];
    if (shot.wrongSize) shot.role = "skip";
    return shot;
  }

  /** Judge every photograph against the whole set, as the server will: sharpness is relative to the set's median,
   * so a photograph that looked fine early on can turn out soft once the rest are in (and the other way round). */
  function rejudge() {
    const same = st.shots.filter((x) => !x.wrongSize);
    const ref = same.filter((x) => x.role !== "skip").length >= 3 ? median(same.filter((x) => x.role !== "skip").map((x) => x.qc.sharpness)) : null;
    for (const x of st.shots) x.issues = x.wrongSize
      ? [`a different size (${x.width}×${x.height}): every photo must come from the same camera, held the same way`]
      : judge(x.qc, ref);
  }

  function cameraPane(refresh) {
    const video = h("video", { class: "capture-video", playsinline: true, muted: true, autoplay: true });
    const guide = h("div", { class: "capture-guide" });
    const say = h("div", { class: "capture-say", "aria-live": "polite" });
    const status = h("div", { class: "capture-status", "aria-live": "polite" });
    const shutter = h("button", { type: "button", class: "capture-shutter", "aria-label": "Take the photograph", onclick: () => shoot() }, h("span"));
    const keep = h("button", { type: "button", class: "small ghost", hidden: true, onclick: () => { st.at++; keep.hidden = true; status.textContent = ""; show(); } }, "Keep it anyway");
    const finish = h("button", { type: "button", class: "small ghost", onclick: () => { st.at = st.plan.findIndex((p) => p.role === "holdout"); show(); } }, "Skip to the hold-outs");
    const pane = h("div", { class: "capture-camera" }, h("div", { class: "capture-viewport" }, video, guide), say, status,
      h("div", { class: "capture-controls" }, finish, shutter, keep));

    function show() {
      const p = st.plan[st.at];
      if (!p) {
        say.replaceChildren(h("b", "All shots taken."), " Review them below, then upload.");
        shutter.disabled = true; finish.hidden = true;
        guide.replaceChildren();
        return;
      }
      shutter.disabled = false;
      finish.hidden = p.role !== "capture" || captureCount() < st.protocol.limits.min_capture_frames;
      if (p.role === "capture") {
        say.replaceChildren(h("b", `Ring ${p.ringIndex + 1} of ${p.rings} (${p.ring}) · shot ${p.index + 1} of ${p.of}`), h("br"),
          `${p.say} Now: ${aroundText(p.yaw)}.`);
        guide.replaceChildren(dial(p));
      } else {
        say.replaceChildren(h("b", `Hold-out · ${p.view}`), h("br"), p.say);
        guide.replaceChildren(dial(p));
      }
    }

    function dial(p) {
      // top-down: the subject faces up the screen; the dots are where the camera stands on this ring
      const R = 44, dots = p.role === "capture" ? st.plan.filter((q) => q.role === "capture" && q.ringIndex === p.ringIndex) : [];
      const at = (yaw) => [-R * Math.sin((yaw * Math.PI) / 180), -R * Math.cos((yaw * Math.PI) / 180)];
      const yawOf = { front: 0, oblique: -40, side: -75 };
      return s("svg", { viewBox: "-56 -56 112 72", class: "capture-dial", "aria-hidden": "true" },
        s("circle", { cx: 0, cy: 0, r: 13, class: "head" }), s("path", { d: "M-4 -12.5 0 -18 4 -12.5", class: "head" }),
        dots.map((q) => { const [x, y] = at(q.yaw); return s("circle", { cx: x, cy: y, r: q === p ? 5 : 3,
          class: q === p ? "now" : st.plan.indexOf(q) < st.at ? "done" : "todo" }); }),
        p.role === "holdout" ? (() => { const [x, y] = at(yawOf[p.view] ?? 0); return s("circle", { cx: x, cy: y, r: 5, class: "now" }); })() : null);
    }

    async function shoot() {
      if (st.busy || !st.stream) return;
      const p = st.plan[st.at];
      if (!p) return;
      st.busy = true; shutter.disabled = true; status.textContent = "…";
      try {
        let fr = null;
        if (st.imageCapture) {
          try {
            const bmp = await createImageBitmap(await st.imageCapture.takePhoto());
            fr = await encode(bmp, bmp.width, bmp.height);
            bmp.close();
          } catch { st.imageCapture = null; }      // some cameras refuse stills: use the video from now on
        }
        if (!fr) fr = await encode(video, video.videoWidth, video.videoHeight);
        const shot = accept(fr, p.role === "holdout" ? { role: "holdout", view: p.view } : { role: "capture", ring: p.ring, index: p.index });
        // a retake replaces the last shot of the same slot
        const prev = st.shots.findIndex((o) => o.slot === st.at);
        shot.slot = st.at;
        if (prev >= 0) { URL.revokeObjectURL(st.shots[prev].url); st.shots[prev] = shot; } else st.shots.push(shot);
        rejudge();
        if (shot.issues.length) {
          status.replaceChildren(icon("alert", 13), ` ${shot.issues.join("; ")}`);
          status.className = "capture-status warn-text";
          keep.hidden = shot.wrongSize;
        } else {
          status.replaceChildren(icon("check", 13), " Sharp and well exposed.");
          status.className = "capture-status ok-text";
          keep.hidden = true;
          st.at++;
        }
        show();
        refresh();
      } catch (e) {
        status.textContent = `The photograph failed: ${errorText(e)}`;
      } finally {
        st.busy = false;
        shutter.disabled = !st.plan[st.at];
      }
    }

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("this browser offers no camera on this page (it needs https)");
      st.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 4096 }, height: { ideal: 4096 } } });
      video.srcObject = st.stream;
      await video.play().catch(() => {});
      const track = st.stream.getVideoTracks()[0];
      if ("ImageCapture" in window && track) st.imageCapture = new window.ImageCapture(track);
      show();
    })().catch((e) => {
      pane.replaceChildren(h("div", { class: "callout tone-warning" }, icon("alert", 14),
        h("span", `The camera is not available here (${errorText(e)}). Take the photographs with the phone's camera app instead, following the same rings, and import them.`)));
    });
    return pane;
  }

  function importPane(refresh) {
    const input = h("input", { type: "file", accept: "image/*", multiple: true, class: "visually-hidden", onchange: async (e) => {
      const files = [...e.target.files].sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name));
      e.target.value = "";
      progress.textContent = `Reading ${files.length} photo${files.length === 1 ? "" : "s"}…`;
      let bad = 0;
      for (const f of files) {
        try {
          const bmp = await createImageBitmap(f);      // applies the photo's own rotation, then the re-encode drops it
          const fr = await encode(bmp, bmp.width, bmp.height);
          bmp.close();
          st.shots.push(accept(fr, { role: "capture", source: f.name }));
        } catch { bad++; }
        rejudge();
        refresh();
      }
      progress.textContent = bad ? `${bad} file(s) could not be read (HEIC opens in Safari only: export as JPEG).` : "";
    } });
    const progress = h("p", { class: "small muted", "aria-live": "polite" });
    return h("div", { class: "capture-import" },
      h("p", "Take the photographs with the phone's own camera app, following the protocol: three rings round the face, ear to ear in 12 steps each (camera at chin height, eye height and above the forehead), then a front, an oblique and a profile photograph for the hold-outs. Keep the phone the same way up throughout."),
      h("label", { class: "btn-link primary" }, icon("image", 13), "Choose photographs", input),
      progress,
      h("p", { class: "small muted" }, "Then mark three photographs as the hold-outs (front, oblique, side) below. Hold-outs are not used to build the twin: they check it."));
  }

  // ---------------------------------------------------------------- 4 upload
  function uploadStep() {
    const ks = kept(), n = captureCount(), v = views();
    const bytes = ks.reduce((a, x) => a + x.blob.size, 0);
    const warn = [];
    if (v.size < 3) warn.push(`Missing hold-out${3 - v.size > 1 ? "s" : ""}: ${["front", "oblique", "side"].filter((x) => !v.has(x)).join(", ")}. Without all three the twin cannot be checked, and is graded C (viewing only).`);
    if (n < 36) warn.push(`${n} capture photographs: fewer than the protocol's 36, so parts of the face may be inferred rather than measured.`);
    const flagged = ks.filter((x) => x.issues?.length).length;
    if (flagged) warn.push(`${flagged} photograph(s) kept despite a warning; the server sets aside blurred or badly exposed frames from the surface measurement.`);
    const bar = h("progress", { max: 1, value: 0, class: "capture-progress", hidden: true });
    const phase = h("p", { class: "small", "aria-live": "polite" });
    const out = h("div");
    const send = h("button", { type: "button", class: "primary", onclick: async () => {
      send.disabled = true; back.disabled = true; bar.hidden = false;
      try { await upload({ bar, phase, out }); } catch (e) { phase.replaceChildren(h("span", { class: "warn-text" }, icon("alert", 13), ` ${errorText(e)}`)); send.disabled = false; back.disabled = false; }
    } }, icon("send", 13), "Upload and reconstruct");
    const back = h("button", { type: "button", class: "ghost", onclick: () => go(2) }, "Back");
    return h("div", { class: "capture-card" },
      h("h2", "Upload"),
      h("dl", { class: "kv" },
        h("dt", "Case"), h("dd", caseRef),
        h("dt", "Photographs"), h("dd", `${n} capture + ${v.size} hold-out · ${st.size ? `${st.size[0]}×${st.size[1]} px` : ""} · ${fmtNum(bytes / 2 ** 20, 1)} MB`),
        h("dt", "Consent"), h("dd", `${[...st.consent.scope].map(humanize).join(", ")} · recorded by ${me.display_name}`),
        h("dt", "Processing"), h("dd", "On this site's server, about five minutes on its CPU")),
      warn.length ? h("div", { class: "callout tone-warning" }, icon("alert", 14), h("ul", {}, warn.map((w) => h("li", w)))) : null,
      bar, phase, out,
      h("div", { class: "capture-actions" }, back, send));
  }

  async function upload({ bar, phase, out }) {
    const ks = kept();
    phase.textContent = "Hashing the photographs…";
    for (const x of ks) x.sha256 = x.sha256 || await sha256(x.blob);
    let ci = 0;
    const names = ks.map((x) => (x.role === "holdout" ? `holdout_${x.view}.jpg` : `f${String(++ci).padStart(3, "0")}.jpg`));
    const stamp = new Date(st.consent.at || Date.now());
    const pad = (k) => String(k).padStart(2, "0");
    const manifest = {
      schema: st.protocol.capture_schema,
      capture_id: `${caseRef}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`,
      subject: { kind: "face" },
      consent: { scope: [...st.consent.scope], recorded_by: me.user_id, recorded_at: st.consent.at, statement: CONSENT_TEXT },
      device: { model: "phone (browser capture)", camera: st.mode === "camera" ? "browser camera" : "imported photographs", width: st.size[0], height: st.size[1] },
      kit: st.protocol.kit,
      protocol: st.protocol.protocol.id,
      frames: ks.map((x, i) => ({ file: names[i], sha256: x.sha256, bytes: x.blob.size, role: x.role, ...(x.role === "holdout" ? { holdout_view: x.view } : {}) })),
    };
    phase.textContent = "Creating the capture…";
    let rec;
    try { rec = await api.post("/v1/twins", { case_ref: caseRef, manifest }); } catch (e) {
      if (e instanceof ApiError && e.body?.errors) throw new Error(`the server refused the capture: ${e.body.errors.join("; ")}`);
      throw e;
    }
    const total = ks.reduce((a, x) => a + x.blob.size, 0);
    let sent = 0, done = 0;
    const queue = ks.map((x, i) => [names[i], x]);
    const worker = async () => {
      while (queue.length) {
        const [name, x] = queue.shift();
        const res = await fetch(`/v1/twins/${rec.twin_id}/frames/${encodeURIComponent(name)}`,
          { method: "PUT", headers: api.headers({ "Content-Type": "image/jpeg" }), body: x.blob });
        if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
        sent += x.blob.size; done++;
        bar.value = sent / total;
        phase.textContent = `Uploading: ${done} of ${ks.length} photographs`;
      }
    };
    await Promise.all(Array.from({ length: UPLOADS }, worker));
    phase.textContent = "Starting the reconstruction…";
    try {
      await api.post(`/v1/twins/${rec.twin_id}/reconstruct`);
      toast("Uploaded: the twin is being reconstructed.", "good");
      location.hash = `#/twin/${rec.twin_id}`;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 501) throw e;
      const tc = e.body?.toolchain || {};
      phase.textContent = "";
      out.replaceChildren(h("div", { class: "callout tone-warning" }, icon("alert", 14), h("div", {},
        h("p", h("b", "The photographs are stored with the case, but this server cannot reconstruct them yet.")),
        h("p", `Missing: ${[...(tc.missing_packages || []), tc.face_model ? null : "the face landmark model"].filter(Boolean).join(", ") || "the reconstruction toolchain"}. ${tc.install || ""}`),
        h("p", h("a", { href: `#/twin/${rec.twin_id}` }, "Open the capture"), " to start the reconstruction once it is installed."))));
    }
  }

  // ---------------------------------------------------------------- start
  body.append(h("div", { class: "loading" }, "Loading the protocol…"));
  api.get("/v1/twins/protocol").then((p) => {
    st.protocol = p;
    st.plan = shotPlan(p.protocol);
    render();
  }).catch((e) => body.replaceChildren(h("div", { class: "callout tone-critical" }, icon("alert", 14), h("span", errorText(e)))));
  return root;
}
