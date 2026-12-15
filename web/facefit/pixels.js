// Quality check shared with the full Python capture protocol.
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
