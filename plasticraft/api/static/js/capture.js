// Guided phone capture for a 3D twin (plasticraft/twin, protocol face-rings-v1).
//
// Four steps: consent (who recorded it, for which uses), the printed kit, the photographs (three rings round the
// face and three hold-outs, every shot checked as it is taken) and the upload. Each photograph is re-encoded in the
// browser, which leaves its EXIF (location, device serials, rotation) behind, and hashed before it leaves the
// phone; the server checks every hash and reconstructs on its own CPU. Nothing is sent to a third party.
import { api, ApiError, h, s, icon, toast, errorText, fmtNum, humanize } from "./core.js";

const MAX_LONG = 4032;     // px: the long side a frame is sent at (the refinement and the texture use all of it)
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
  research: "Use them for the agreed research purpose",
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

/** Approximate the worker on decoded JPEG pixels. Count clipped pixels at full size: downscaling first
 * hides isolated highlights. Use 2x2 area means for focus; ignore an unpaired border for focus only. */
export function measure(source, w, hh) {
  const g = source.getContext("2d", { willReadFrequently: true });
  const W = Math.floor(w / 2), H = Math.floor(hh / 2), half = new Float32Array(W * H);
  const qW = Math.floor(W / 2), qH = Math.floor(H / 2), quarter = new Float32Array(qW * qH);
  let sum = 0, hi = 0;
  for (let row = 0; row < hh; row += 128) {
    const d = g.getImageData(0, row, w, Math.min(128, hh - row)).data;
    let i = 0;
    for (let y = row; y < Math.min(hh, row + 128); y++) {
      const base = Math.floor(y / 2) * W;
      for (let x = 0; x < w; x++, i += 4) {
        const v = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
        sum += v;
        if (v >= 254) hi++;
        if (x < 2 * W && y < 2 * H) half[base + (x >> 1)] += v / 4;
      }
    }
  }
  for (let y = 0; y < qH; y++) {
    for (let x = 0; x < qW; x++) {
      const i = 2 * (y * W + x);
      quarter[y * qW + x] = (half[i] + half[i + 1] + half[i + W] + half[i + W + 1]) / 4;
    }
  }
  const sharpness = laplacianVar(half, W, H) / Math.max(laplacianVar(quarter, qW, qH), 1e-6);
  return { sharpness, mean: sum / (w * hh), clipped: hi / (w * hh) };
}

/** Use only the training frames, never a validation view, to decide how sharp a training shot must be. */
export function focusReference(shots) {
  const a = shots.filter((x) => x.role === "capture").map((x) => x.qc.sharpness).sort((x, y) => x - y);
  if (a.length < 3) return null;
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 || 1;
}

export function judge(qc, ref) {
  const out = [];
  if (!qc.sharpness || (ref && qc.sharpness < SOFT * ref)) out.push("blurred: hold still, let the camera focus, and take it again");
  if (qc.clipped > CLIPPED) out.push("highlights clipped: soften or move the light");
  if (qc.mean < DARK) out.push("too dark: add light (no flash)");
  if (qc.mean > BRIGHT) out.push("too bright: less light, or move out of the sun");
  return out;
}

export function frameSize(w, h, limits) {
  const k = Math.min(1, Math.min(MAX_LONG, limits.max_side_px) / Math.max(w, h));
  const size = [Math.round(w * k), Math.round(h * k)];
  if (Math.min(...size) < limits.min_side_px) throw new Error('Short side must be at least ' + limits.min_side_px + ' px after resizing. Use the full-resolution camera.');
  return size;
}

async function encodedPhoto(file, limits) {
  const bmp = await createImageBitmap(file);
  try { return await encode(bmp, bmp.width, bmp.height, limits); }
  finally { bmp.close(); }
}

/** Scale, re-encode without EXIF, check the JPEG we will actually send and release the large canvas. */
async function encode(source, w, hh, limits) {
  const [W, H] = frameSize(w, hh, limits);
  const c = canvas(W, H), g = c.getContext("2d", { willReadFrequently: true });
  try {
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, W, H);
    const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("the browser could not encode the photograph"))), "image/jpeg", QUALITY));
    if (blob.type !== "image/jpeg" || blob.size > limits.max_frame_bytes) throw new Error("The encoded frame must be a JPEG within the upload limit.");
    const digest = await sha256(blob);
    const decoded = await createImageBitmap(blob);
    try {
      g.drawImage(decoded, 0, 0);
      return { blob, width: W, height: H, qc: measure(c, W, H), sha256: digest };
    } finally { decoded.close(); }
  } finally { c.width = 0; c.height = 0; }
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
  const session = api.token;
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
  function clearShots() {
    for (const x of st.shots) URL.revokeObjectURL(x.url);
    st.shots = []; st.at = 0; st.size = null; st.resume = null;
  }
  // A role switch may detach the page even when the hash is unchanged.
  const observer = new MutationObserver(() => {
    if (!root.isConnected) {
      observer.disconnect();
      st.upload?.abort();
      stopCamera();
      clearShots();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const go = (i) => { if (i !== 2) stopCamera(); st.step = i; render(); };
  const kept = () => st.shots.filter((x) => x.role !== "skip");
  const usable = () => kept().filter((x) => x.role === "capture" && !x.issues?.length).length;
  const available = () => st.protocol.toolchain?.available === true;
  const syntheticOnly = () => st.protocol.synthetic_only === true;
  const views = () => new Set(kept().filter((x) => x.role === "holdout").map((x) => x.view));

  function render() {
    head.replaceChildren(...steps.map((t, i) => h("li", { class: i === st.step ? "on" : i < st.step ? "done" : "" },
      h("span", { class: "n" }, i < st.step ? icon("check", 11) : String(i + 1)), t)));
    body.replaceChildren([consentStep, kitStep, photoStep, uploadStep][st.step]());
  }

  // ---------------------------------------------------------------- 1 consent
  function consentStep() {
    if (syntheticOnly()) {
      const next = h("button", { type: "button", class: "primary", disabled: !st.consent.confirmed,
        onclick: () => go(1) }, "Continue", icon("send", 13));
      return h("div", { class: "capture-card" },
        h("h2", "Shared demo · synthetic images only"),
        h("div", { class: "callout tone-warning" }, icon("alert", 14),
          "Never upload personal or patient photographs, even with consent. Other demo users may see the files and results."),
        h("p", "Use synthetic test renders only. Uploaded files stay on the shared server until deletion."),
        !available() ? h("p", "Reconstruction is unavailable here. This server can store a synthetic test capture only.") : null,
        h("label", { class: "check strong" }, h("input", { type: "checkbox", checked: st.consent.confirmed,
          onchange: (e) => { st.consent.confirmed = e.target.checked; next.disabled = !e.target.checked; } }),
          "I confirm that all images are synthetic test renders and contain no patient photographs."),
        h("div", { class: "capture-actions" }, h("a", { class: "btn-link ghost", href: "#/case/" + caseRef }, "Cancel"), next));
    }
    const allowed = () => available() || st.consent.scope.has("case_record");
    const next = h("button", { type: "button", class: "primary", disabled: !st.consent.confirmed || !allowed() || null,
      onclick: () => { st.consent.at ??= new Date().toISOString(); go(1); } }, "Continue", icon("send", 13));
    const confirmation = h("input", { type: "checkbox", checked: st.consent.confirmed, onchange: (e) => {
      st.consent.confirmed = e.target.checked; next.disabled = !e.target.checked || !allowed(); } });
    return h("div", { class: "capture-card" },
      h("h2", "Consent"),
      h("p", "This research prototype uses about 40 photographs. Face photographs, 3D models and validation images can identify the subject even after location and device metadata are removed."),
      !available() ? h("div", { class: "callout tone-warning" }, icon("alert", 14),
        "Reconstruction is unavailable on this server. Temporary uploads are disabled. Only store photographs here if the patient independently agreed to case-record retention.") : null,
      h("p", { class: "small" }, "With case-record consent, the server keeps the files until manual deletion. Otherwise, it discards original frames after reconstruction and clears temporary results or interrupted jobs after one hour. Active jobs are exempt until they finish."),
      h("fieldset", { class: "capture-scopes" }, h("legend", "The patient agreed to"),
        Object.entries(SCOPE_TEXT).map(([k, t]) => h("label", { class: "check" },
          h("input", { type: "checkbox", checked: st.consent.scope.has(k), disabled: k === "reconstruction" || null,
            onchange: (e) => {
              e.target.checked ? st.consent.scope.add(k) : st.consent.scope.delete(k);
              confirmation.checked = st.consent.confirmed = false;
              st.consent.at = null; next.disabled = true;
            } }), t))),
      h("label", { class: "check strong" }, confirmation, "The patient, or their proxy, gave this consent to me today."),
      h("p", { class: "small muted" }, `Recorded by ${me.display_name} (${me.user_id}) when you continue.`),
      h("div", { class: "capture-actions" }, h("a", { class: "btn-link ghost", href: `#/case/${caseRef}` }, "Cancel"), next));
  }

  // ---------------------------------------------------------------- 2 kit
  function kitStep() {
    const p = st.protocol;
    if (syntheticOnly()) {
      return h("div", { class: "capture-card" },
        h("h2", "Synthetic test capture"),
        h("p", "Use rendered views of one test head with the virtual scale card and check strip. The PlastiCraft bench generates 36 capture images and three hold-outs in its capture folder."),
        h("p", "Import the JPEG images and keep front, oblique and side views separate for validation."),
        h("div", { class: "capture-actions" },
          h("button", { type: "button", class: "ghost", onclick: () => go(0) }, "Back"),
          h("button", { type: "button", class: "primary", onclick: () => go(2) }, "Import synthetic images")));
    }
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
        onclick: () => { if (!st.busy && st.mode !== v) { st.mode = v; if (v !== "camera") stopCamera(); render(); } } }, icon(ic, 13), t)));
    const strip = h("div", { class: "capture-strip" });
    const counter = h("div", { class: "capture-counter" });
    const next = h("button", { type: "button", class: "primary", onclick: () => { stopCamera(); go(3); } }, "Review and upload", icon("send", 13));
    const clear = h("button", { type: "button", class: "ghost small", onclick: () => {
      if (st.busy || !window.confirm("Remove every photograph from this unsent capture?")) return;
      clearShots(); stopCamera(); render();
    } }, "Clear local photos");
    const refresh = () => {
      rejudge();
      const n = usable(), v = views();
      counter.replaceChildren(
        h("span", { class: n >= st.protocol.limits.min_capture_frames ? "ok-text" : "" }, `${n} usable capture photo${n === 1 ? "" : "s"}`),
        h("span", { class: "muted" }, ` (at least ${st.protocol.limits.min_capture_frames}; the protocol takes 36)`),
        h("span", " · hold-outs "), ...["front", "oblique", "side"].map((x) => h("span", { class: `badge ${v.has(x) ? "ok" : ""}` }, x)));
      const flagged = kept().filter((x) => x.issues.length).length;
      if (flagged) counter.append(h("span", { class: "warn-text" }, " · " + flagged + " flagged. Retake or leave out. The worker rechecks every frame."));
      next.disabled = st.busy || n < st.protocol.limits.min_capture_frames;
      clear.hidden = !st.shots.length;
      clear.disabled = st.busy;
      strip.replaceChildren(...st.shots.map((x, i) => thumb(x, i, refresh)));
    };
    wrap.append(h("div", { class: "row gap wrap" }, h("h2", syntheticOnly() ? "Synthetic images only" : "Photographs"), syntheticOnly() ? null : modes),
      !syntheticOnly() ? h("p", { class: "small muted" }, "Use one lens and one orientation throughout. Turn off filters, portrait blur and beauty modes. Keep the head still with a neutral expression. Include the full nose, chin and both printed targets wherever visible.") : h("p", { class: "warn-text" }, "Do not select personal or patient photographs. The shared demo accepts synthetic images only."),
      !syntheticOnly() && st.mode === "camera" ? cameraPane(refresh) : importPane(refresh), counter, strip, clear,
      h("div", { class: "capture-actions" }, h("button", { type: "button", class: "ghost", onclick: () => { if (!st.busy) go(1); } }, "Back"), next));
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
        for (const o of st.shots) if (o.role === "holdout" && o.view === view) o.role = "skip";
        x.role = "holdout"; x.view = view;
      } else { x.role = v; delete x.view; }
      refresh();
    } }, [["capture", "Capture"], ["holdout:front", "Hold-out: front"], ["holdout:oblique", "Hold-out: oblique"], ["holdout:side", "Hold-out: side"], ["skip", "Leave out"]]
      .map(([v, t]) => h("option", { value: v, selected: (x.role === "holdout" ? `holdout:${x.view}` : x.role) === v || null }, t)));
    return h("figure", { class: `capture-thumb ${x.role}${issues.length ? " warn" : ""}` },
      h("button", { type: "button", class: "ghost", style: { padding: "0", width: "100%" }, "aria-label": "Inspect " + label,
        disabled: st.busy, onclick: () => inspect(x, label) },
        h("img", { src: x.url, alt: label, loading: "lazy", style: { objectFit: "contain" } })),
      h("figcaption", {}, h("b", label), issues.length ? h("span", { class: "small warn-text", title: issues.join("; ") }, icon("alert", 11), issues[0].split(":")[0]) : h("span", { class: "small muted" }, `${x.width}×${x.height}`), pick));
  }

  /** Review the actual JPEG before upload. A crop in the thumbnail must never hide a missing target. */
  function inspect(x, label) {
    const img = h("img", { src: x.url, alt: label, style: { display: "block", width: "100%", maxWidth: "none" } });
    const viewport = h("div", { style: { overflow: "auto", maxHeight: "58vh" } }, img);
    const zoom = h("button", { type: "button", class: "small", onclick: () => {
      const full = img.style.width === "100%";
      img.style.width = full ? x.width + "px" : "100%";
      zoom.textContent = full ? "Fit image" : "Actual pixels";
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
      viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
    } }, "Actual pixels");
    const retake = st.mode === "camera" && Number.isInteger(x.slot) && x.slot !== st.at
      ? h("button", { type: "button", class: "small", onclick: () => {
        st.resume ??= st.at;
        st.at = x.slot;
        dialog.close();
        stopCamera(); render();
        body.querySelector(".capture-camera")?.scrollIntoView({ block: "center" });
      } }, "Retake this view") : null;
    const dialog = h("dialog", { class: "dialog", "aria-label": "Inspect " + label, onclose: () => dialog.remove() },
      h("h2", label + " · " + x.width + "×" + x.height),
      viewport,
      h("p", { class: "small muted" }, "Check focus on eyelids, nostril rims and lips. Inspect the scale card and check strip for glare, cropping or bending."),
      x.issues.map((issue) => h("p", { class: "warn-text small" }, issue)),
      h("div", { class: "capture-actions" }, zoom, retake,
        h("button", { type: "button", class: "small primary", onclick: () => dialog.close() }, "Close")));
    root.append(dialog);
    dialog.showModal();
  }

  function accept(fr, extra, replacing = -1) {
    if (replacing < 0 && st.shots.length >= st.protocol.limits.max_frames) throw new Error("Reached the frame limit.");
    if (st.shots.some((x, i) => i !== replacing && x.sha256 === fr.sha256))
      throw new Error("Duplicate photograph. Take a new view, including for hold-outs.");
    if (!st.size) st.size = [fr.width, fr.height];
    if (fr.width !== st.size[0] || fr.height !== st.size[1])
      throw new Error("Different frame size. Use " + st.size.join("×") + " px, the same lens and orientation.");
    if (extra.role === "holdout") {
      for (const x of st.shots) if (x.role === "holdout" && x.view === extra.view) x.role = "skip";
    }
    return { ...fr, ...extra, url: URL.createObjectURL(fr.blob) };
  }

  function rejudge() {
    const ref = focusReference(st.shots);
    for (const x of st.shots) x.issues = judge(x.qc, ref);
  }

  function cameraPane(refresh) {
    const video = h("video", { class: "capture-video", playsinline: true, muted: true, autoplay: true });
    const guide = h("div", { class: "capture-guide" });
    const say = h("div", { class: "capture-say", "aria-live": "polite" });
    const status = h("div", { class: "capture-status", "aria-live": "polite" });
    const shutter = h("button", { type: "button", class: "capture-shutter", "aria-label": "Take the photograph", onclick: () => shoot() }, h("span"));
    const advance = () => { st.at = st.resume ?? st.at + 1; st.resume = null; keep.hidden = true; };
    const keep = h("button", { type: "button", class: "small ghost", hidden: true, onclick: () => { advance(); status.textContent = ""; show(); } }, "Keep it anyway");
    const finish = h("button", { type: "button", class: "small ghost", onclick: () => {
      st.at = st.resume ?? st.plan.findIndex((p) => p.role === "holdout");
      st.resume = null; keep.hidden = true; status.textContent = ""; show();
    } }, "Skip to the hold-outs");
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
      finish.textContent = st.resume != null ? "Return to sequence" : "Skip to the hold-outs";
      finish.hidden = st.resume == null && (p.role !== "capture" || usable() < st.protocol.limits.min_capture_frames);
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
      st.busy = true; shutter.disabled = finish.disabled = keep.disabled = true; refresh(); status.textContent = "…";
      try {
        let photo;
        if (st.imageCapture) {
          try { photo = await st.imageCapture.takePhoto(); }
          catch { st.imageCapture = null; } // some cameras offer video only
        }
        const limits = st.protocol.limits;
        const fr = photo ? await encodedPhoto(photo, limits) : await encode(video, video.videoWidth, video.videoHeight, limits);
        if (!pane.isConnected) return;
        const prev = st.shots.findIndex((o) => o.slot === st.at);
        const shot = accept(fr, { ...p, slot: st.at }, prev);
        if (prev >= 0) { URL.revokeObjectURL(st.shots[prev].url); st.shots[prev] = shot; } else st.shots.push(shot);
        rejudge();
        if (shot.issues.length) {
          status.replaceChildren(icon("alert", 13), ` ${shot.issues.join("; ")}`);
          status.className = "capture-status warn-text";
          keep.hidden = false;
        } else {
          status.replaceChildren(icon("check", 13), " Sharp and well exposed.");
          status.className = "capture-status ok-text";
          advance();
        }
        show();
      } catch (e) {
        status.className = "capture-status warn-text";
        status.textContent = `The photograph failed: ${errorText(e)}`;
      } finally {
        st.busy = false;
        finish.disabled = keep.disabled = false;
        shutter.disabled = !st.plan[st.at];
        refresh();
      }
    }

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("this browser offers no camera on this page (it needs https)");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 4096 }, height: { ideal: 4096 } } });
      if (!pane.isConnected) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = st.stream = stream;
      await video.play().catch(() => {});
      if (stream !== st.stream || !pane.isConnected) return;
      const track = stream.getVideoTracks()[0];
      if ("ImageCapture" in window && track) st.imageCapture = new window.ImageCapture(track);
      show();
    })().catch((e) => {
      if (!pane.isConnected) return;
      stopCamera();
      pane.replaceChildren(h("div", { class: "callout tone-warning" }, icon("alert", 14),
        h("span", `The camera is not available here (${errorText(e)}). Take the photographs with the phone's camera app instead, following the same rings, and import them.`)));
    });
    return pane;
  }

  function importPane(refresh) {
    const input = h("input", { type: "file", accept: syntheticOnly() ? ".jpg,.jpeg,.png" : "image/*", multiple: true, class: "visually-hidden", onchange: async (e) => {
      const files = [...e.target.files].sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name));
      e.target.value = "";
      progress.textContent = `Reading ${files.length} photo${files.length === 1 ? "" : "s"}…`;
      input.disabled = st.busy = true;
      refresh();
      const skipped = new Map();
      try {
        for (const f of files) {
          if (!input.isConnected) return;
          try {
            const fr = await encodedPhoto(f, st.protocol.limits);
            if (!input.isConnected) return;
            const view = syntheticOnly() && /^h_(front|oblique|side)\.jpg$/.exec(f.name)?.[1];
            st.shots.push(accept(fr, view ? { role: "holdout", view } : { role: "capture" }));
          } catch (e) {
            const reason = e instanceof DOMException ? "Could not read image. Try exporting as JPEG." : errorText(e);
            skipped.set(reason, (skipped.get(reason) || 0) + 1);
          }
          refresh();
        }
        progress.textContent = [...skipped].map(([why, count]) => count + " skipped. " + why).join(" ");
      } finally {
        input.disabled = st.busy = false;
        refresh();
      }
    } });
    const progress = h("p", { class: "small muted", "aria-live": "polite" });
    return h("div", { class: "capture-import" },
      syntheticOnly() ? null : h("p", "Take three rings of 12 photographs each (camera at chin height, eye height and above the forehead), then separate front, oblique and profile photographs for the hold-outs."),
      h("label", { class: "btn-link primary" }, icon("image", 13), syntheticOnly() ? "Choose synthetic images" : "Choose photographs", input),
      progress,
      h("p", { class: "small muted" }, "Check the assignments below. Reserve one front, oblique and side image for validation. These views do not build the twin."));
  }

  // ---------------------------------------------------------------- 4 upload
  function uploadStep() {
    const ks = kept(), n = ks.filter((x) => x.role === "capture").length, v = views();
    const bytes = ks.reduce((a, x) => a + x.blob.size, 0);
    const warn = [];
    if (v.size < 3) warn.push(`Missing hold-out${3 - v.size > 1 ? "s" : ""}: ${["front", "oblique", "side"].filter((x) => !v.has(x)).join(", ")}. Without all three the twin cannot be checked, and is graded C (viewing only).`);
    if (usable() < 36) warn.push(`${n} capture photographs, ${usable()} usable: fewer than the protocol's 36, so parts of the face may be inferred rather than measured.`);
    const flagged = ks.filter((x) => x.issues?.length).length;
    if (flagged) warn.push(`${flagged} photograph(s) kept despite a warning. The server sets aside blurred or badly exposed frames from the surface measurement.`);
    if (ks.some((x) => x.role === "holdout" && x.issues.length)) warn.push("A flagged hold-out can invalidate measurement. Retake it before uploading.");
    if (!available()) warn.push("This upload only stores the photographs. The server cannot yet reconstruct a model.");
    const bar = h("progress", { max: 1, value: 0, class: "capture-progress", hidden: true });
    const phase = h("p", { class: "small", "aria-live": "polite" });
    const out = h("div");
    const send = h("button", { type: "button", class: "primary", onclick: async () => {
      send.disabled = true; back.disabled = true; bar.hidden = false;
      try { await upload({ bar, phase, out }); } catch (e) { phase.replaceChildren(h("span", { class: "warn-text" }, icon("alert", 13), ` ${errorText(e)}`)); send.disabled = false; back.disabled = false; }
    } }, icon("send", 13), syntheticOnly() ? "Upload synthetic images" : available() ? "Upload and reconstruct" : "Store photographs only");
    const back = h("button", { type: "button", class: "ghost", onclick: () => go(2) }, "Back");
    return h("div", { class: "capture-card" },
      h("h2", syntheticOnly() ? "Upload synthetic images to the shared demo" : "Upload"),
      syntheticOnly() ? h("p", { class: "warn-text" }, "Personal and patient photographs are prohibited. Other demo users may see these images.") : null,
      h("dl", { class: "kv" },
        h("dt", "Case"), h("dd", caseRef),
        h("dt", "Photographs"), h("dd", `${n} capture + ${v.size} hold-out · ${st.size ? `${st.size[0]}×${st.size[1]} px` : ""} · ${fmtNum(bytes / 2 ** 20, 1)} MB`),
        syntheticOnly() ? null : [h("dt", "Consent"), h("dd", [...st.consent.scope].map(humanize).join(", ") + " · recorded by " + me.display_name)],
        h("dt", "Retention"), h("dd", syntheticOnly() ? "Shared demo until deletion" : st.consent.scope.has("case_record") ? "Case record until manual deletion" : "Temporary processing. Results expire after one hour.")),
      warn.length ? h("div", { class: "callout tone-warning" }, icon("alert", 14), h("ul", {}, warn.map((w) => h("li", w)))) : null,
      bar, phase, out,
      h("div", { class: "capture-actions" }, back, send));
  }

  async function upload({ bar, phase, out }) {
    const ks = kept();
    if (usable() < st.protocol.limits.min_capture_frames) throw new Error("Too few usable frames.");
    if (!st.consent.confirmed || session !== api.token) throw new Error("Review the session and confirmation before uploading.");
    if (!syntheticOnly() && !available() && !st.consent.scope.has("case_record")) throw new Error("Temporary processing is unavailable.");
    const attempt = st.upload = new AbortController();
    let ci = 0;
    const names = ks.map((x) => (x.role === "holdout" ? `holdout_${x.view}.jpg` : `f${String(++ci).padStart(3, "0")}.jpg`));
    const stamp = new Date(st.consent.at || Date.now());
    const pad = (k) => String(k).padStart(2, "0");
    const manifest = {
      schema: st.protocol.capture_schema,
      capture_id: `${caseRef}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`,
      subject: syntheticOnly() ? { kind: "face", synthetic: true } : { kind: "face" },
      consent: syntheticOnly() ? { synthetic: true, scope: ["reconstruction"] }
        : { scope: [...st.consent.scope], recorded_by: me.user_id, recorded_at: st.consent.at, statement: CONSENT_TEXT },
      device: { model: syntheticOnly() ? "synthetic" : "phone (browser capture)", camera: st.mode === "camera" ? "browser camera" : "imported images", width: st.size[0], height: st.size[1] },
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
        if (attempt.signal.aborted || !root.isConnected || session !== api.token) throw new Error("Upload interrupted.");
        const [name, x] = queue.shift();
        const res = await fetch(`/v1/twins/${rec.twin_id}/frames/${encodeURIComponent(name)}`,
          { method: "PUT", headers: api.headers({ "Content-Type": "image/jpeg" }), body: x.blob, signal: attempt.signal });
        if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
        sent += x.blob.size; done++;
        bar.value = sent / total;
        phase.textContent = `Uploading: ${done} of ${ks.length} photographs`;
      }
    };
    try { await Promise.all(Array.from({ length: UPLOADS }, worker)); }
    catch (e) { attempt.abort(); throw e; }
    if (!root.isConnected || session !== api.token) return;
    if (!available()) {
      toast(syntheticOnly() ? "Synthetic images saved." : "Photographs saved to the case record.", "good");
      location.hash = "#/twin/" + rec.twin_id;
      return;
    }
    phase.textContent = "Starting the reconstruction…";
    try {
      await api.post(`/v1/twins/${rec.twin_id}/reconstruct`);
      if (!root.isConnected || session !== api.token) return;
      toast("Uploaded: the twin is being reconstructed.", "good");
      location.hash = `#/twin/${rec.twin_id}`;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 501 || !st.consent.scope.has("case_record")) throw e;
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
    if (syntheticOnly()) {
      steps.splice(0, 3, "Demo", "Bench", "Images");
      st.mode = "import";
    }
    st.plan = shotPlan(p.protocol);
    render();
  }).catch((e) => body.replaceChildren(h("div", { class: "callout tone-critical" }, icon("alert", 14), h("span", errorText(e)))));
  return root;
}
