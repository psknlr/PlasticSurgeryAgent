// Geometry and shading maths for the reference-head studio (head.js). No DOM and no three.js, so every
// function here runs under `node --test` (demo/js/head_math.test.mjs).
//
// What is computed, and why:
// - parseGlb: the one mesh of the vendored scan (positions, normals, UVs, indices), read without a loader.
// - weld: the scan's UV seams duplicate vertices; adjacency, curvature and edits work on the welded surface
//   (8,844 positions for the scan, the count the PlastiCraft 3D realism review reports after seam welding).
// - curvature: absolute normal curvature per vertex, the second axis of the pre-integrated skin lookup table.
// - skinLut: Penner's pre-integrated diffuse scattering (SIGGRAPH 2011) over d'Eon & Luebke's six-Gaussian skin
//   profile (GPU Gems 3, ch. 14): for each surface radius and light angle, the light a ring of skin returns.
// - sssKernel: the per-channel blur kernel of separable screen-space subsurface scattering (Jimenez 2015).
// - bakeOcclusion: per-vertex ambient occlusion from software depth maps, so the room light leaves the nostrils dark.
// - taubin: volume-preserving smoothing, the stand-in for "registration to a coarser template" in the
//   surface check.
// - noseFrame / noseEdit: landmarks found on the scan and an illustrative, reversible nose edit that moves each
//   vertex from its own original position — nothing is mirrored, so the scan's natural asymmetry stays.

// ------------------------------------------------------------------------------------------------ glTF binary
export function parseGlb(buf) {
  const dv = new DataView(buf);
  if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a glTF binary");
  let off = 12, json = null, bin = null;
  while (off + 8 <= dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true), start = off + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, start, len)));
    else if (type === 0x004e4942) bin = buf.slice(start, start + len); // a copy starts at 0: typed views align
    off = start + len;
  }
  if (!json || !bin) throw new Error("glTF binary without JSON or BIN chunk");
  if ((json.extensionsRequired || []).length) throw new Error(`glTF needs ${json.extensionsRequired.join(", ")}`);
  const prim = json.meshes[0].primitives[0];
  const read = (i, comps) => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const Ctor = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[a.componentType];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    if (!Ctor || n !== comps || (bv.byteStride && bv.byteStride !== n * Ctor.BYTES_PER_ELEMENT)) {
      throw new Error("unsupported glTF accessor layout");
    }
    return new Ctor(bin, (bv.byteOffset || 0) + (a.byteOffset || 0), a.count * n).slice();
  };
  const at = prim.attributes;
  return {
    positions: read(at.POSITION, 3), normals: read(at.NORMAL, 3), uvs: read(at.TEXCOORD_0, 2),
    indices: read(prim.indices, 1),
  };
}

// ------------------------------------------------------------------------------------------------ topology
/** Vertices at the same position become one: map[i] is vertex i's welded id. */
export function weld(positions, tolerance = 1e-6) {
  const n = positions.length / 3;
  const map = new Int32Array(n), ids = new Map(), first = [];
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(positions[3 * i] / tolerance)},${Math.round(positions[3 * i + 1] / tolerance)},${Math.round(positions[3 * i + 2] / tolerance)}`;
    let id = ids.get(k);
    if (id === undefined) { id = first.length; ids.set(k, id); first.push(i); }
    map[i] = id;
  }
  const count = first.length, pos = new Float32Array(count * 3);
  first.forEach((v, id) => pos.set(positions.subarray(3 * v, 3 * v + 3), 3 * id));
  return { map, count, positions: pos };
}

/** Welded triangles, without those a seam collapsed. */
export function weldedTriangles(indices, map) {
  const out = [];
  for (let t = 0; t < indices.length; t += 3) {
    const a = map[indices[t]], b = map[indices[t + 1]], c = map[indices[t + 2]];
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  }
  return Uint32Array.from(out);
}

/** Neighbour lists in compressed form: the neighbours of v are list[start[v] .. start[v + 1]). */
export function adjacency(tris, count) {
  const sets = Array.from({ length: count }, () => new Set());
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    sets[a].add(b).add(c); sets[b].add(a).add(c); sets[c].add(a).add(b);
  }
  const start = new Int32Array(count + 1);
  for (let v = 0; v < count; v++) start[v + 1] = start[v] + sets[v].size;
  const list = new Int32Array(start[count]);
  sets.forEach((s, v) => { let k = start[v]; for (const u of s) list[k++] = u; });
  return { start, list };
}

/** Area-weighted vertex normals of a welded surface. */
export function vertexNormals(pos, tris, count) {
  const nrm = new Float32Array(count * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const a = 3 * tris[t], b = 3 * tris[t + 1], c = 3 * tris[t + 2];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { nrm[i] += nx; nrm[i + 1] += ny; nrm[i + 2] += nz; }
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l;
  }
  return nrm;
}

/** Mean absolute normal curvature along each vertex's edges (1 / model unit), then `smooth` neighbour averages. */
export function curvature(pos, nrm, adj, { smooth = 2 } = {}) {
  const count = pos.length / 3;
  let k = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    let sum = 0, n = 0;
    for (let e = adj.start[v]; e < adj.start[v + 1]; e++) {
      const u = adj.list[e];
      const dx = pos[3 * v] - pos[3 * u], dy = pos[3 * v + 1] - pos[3 * u + 1], dz = pos[3 * v + 2] - pos[3 * u + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= 0) continue;
      const dn = (nrm[3 * v] - nrm[3 * u]) * dx + (nrm[3 * v + 1] - nrm[3 * u + 1]) * dy + (nrm[3 * v + 2] - nrm[3 * u + 2]) * dz;
      sum += Math.abs(dn / d2); n++;
    }
    k[v] = n ? sum / n : 0;
  }
  for (let s = 0; s < smooth; s++) k = neighbourMean(k, adj, 0.5);
  return k;
}

function neighbourMean(values, adj, self) {
  const out = new Float32Array(values.length);
  for (let v = 0; v < values.length; v++) {
    let sum = 0;
    const n = adj.start[v + 1] - adj.start[v];
    for (let e = adj.start[v]; e < adj.start[v + 1]; e++) sum += values[adj.list[e]];
    out[v] = n ? self * values[v] + (1 - self) * (sum / n) : values[v];
  }
  return out;
}

/** Taubin λ|μ smoothing: shrinks fine detail without shrinking the whole surface. */
export function taubin(pos, adj, { iterations = 12, lambda = 0.5, mu = -0.53 } = {}) {
  let p = Float32Array.from(pos);
  const step = (src, f) => {
    const out = new Float32Array(src.length);
    for (let v = 0; v < src.length / 3; v++) {
      const n = adj.start[v + 1] - adj.start[v];
      let sx = 0, sy = 0, sz = 0;
      for (let e = adj.start[v]; e < adj.start[v + 1]; e++) {
        const u = adj.list[e]; sx += src[3 * u]; sy += src[3 * u + 1]; sz += src[3 * u + 2];
      }
      for (let c = 0; c < 3; c++) {
        const mean = n ? [sx, sy, sz][c] / n : src[3 * v + c];
        out[3 * v + c] = src[3 * v + c] + f * (mean - src[3 * v + c]);
      }
    }
    return out;
  };
  for (let i = 0; i < iterations; i++) p = step(step(p, lambda), mu);
  return p;
}

// ------------------------------------------------------------------------------------------------ skin LUT
// d'Eon & Luebke's skin diffusion profile: six Gaussians, variance in mm², with red, green and blue weights.
export const SKIN_PROFILE = [
  [0.0064, 0.233, 0.455, 0.649],
  [0.0484, 0.100, 0.336, 0.344],
  [0.187, 0.118, 0.198, 0.0],
  [0.567, 0.113, 0.007, 0.007],
  [1.99, 0.358, 0.004, 0.0],
  [7.41, 0.078, 0.0, 0.0],
];

function profileAt(d) {
  const out = [0, 0, 0];
  for (const [v, r, g, b] of SKIN_PROFILE) {
    const w = Math.exp(-(d * d) / (2 * v)) / (2 * Math.PI * v);
    out[0] += r * w; out[1] += g * w; out[2] += b * w;
  }
  return out;
}

/**
 * Pre-integrated diffuse scattering: texel (x, y) holds, per colour channel, the light returned by a ring of skin of
 * curvature c = y / (height - 1) · maxCurvature (1/mm) lit at N·L = 2x / (width - 1) − 1. Row 0 (a flat surface) is
 * the plain clamped cosine. Returned as RGBA bytes in the sRGB transfer, so the dark end near the terminator keeps
 * its precision in 8 bits (the GPU decodes it to linear).
 */
export function skinLut({ width = 128, height = 64, maxCurvature = 0.5, steps = 256 } = {}) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const c = (y / (height - 1)) * maxCurvature;
    const r = c > 0 ? 1 / c : Infinity;
    const span = Math.min(Math.PI * r, 16); // in mm: the widest Gaussian (σ ≈ 2.7 mm) is negligible beyond 16 mm
    for (let x = 0; x < width; x++) {
      const ndl = (2 * x) / (width - 1) - 1;
      const theta = Math.acos(Math.max(-1, Math.min(1, ndl)));
      let val;
      if (!Number.isFinite(r)) {
        const v = Math.max(0, ndl);
        val = [v, v, v];
      } else {
        const num = [0, 0, 0], den = [0, 0, 0];
        for (let i = 0; i <= steps; i++) {
          const s = -span + (2 * span * i) / steps; // arc length along the ring, mm
          const a = s / r;                          // angle on the ring
          const w = profileAt(Math.abs(2 * r * Math.sin(a / 2)));
          const lit = Math.max(0, Math.cos(theta + a));
          for (let ch = 0; ch < 3; ch++) { num[ch] += lit * w[ch]; den[ch] += w[ch]; }
        }
        val = num.map((nm, ch) => (den[ch] > 0 ? nm / den[ch] : Math.max(0, ndl)));
      }
      const o = 4 * (y * width + x);
      for (let ch = 0; ch < 3; ch++) data[o + ch] = Math.round(srgbEncode(Math.max(0, Math.min(1, val[ch]))) * 255);
      data[o + 3] = 255;
    }
  }
  return { data, width, height, maxCurvature };
}

// ------------------------------------------------------------------------------------------------ fine detail
function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** A tileable micro-relief normal map (RGBA bytes): soft pores over two octaves of value noise. */
export function detailNormals(size = 256, seed = 11) {
  const hgt = new Float32Array(size * size);
  const noise = (cells, amp, s) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const g = (i, j) => hash2(((x0 + i) % cells + cells) % cells, ((y0 + j) % cells + cells) % cells, s);
      const top = g(0, 0) + (g(1, 0) - g(0, 0)) * sx, bot = g(0, 1) + (g(1, 1) - g(0, 1)) * sx;
      hgt[y * size + x] += amp * (top + (bot - top) * sy);
    }
  };
  noise(16, 0.5, seed); noise(48, 0.35, seed + 1);
  const pores = Math.round(size * size / 90);
  for (let p = 0; p < pores; p++) {
    const cx = hash2(p, 1, seed + 2) * size, cy = hash2(p, 2, seed + 2) * size, rad = 1.1 + hash2(p, 3, seed + 2) * 1.4;
    const reach = Math.ceil(rad * 3);
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const x = ((Math.floor(cx) + dx) % size + size) % size, y = ((Math.floor(cy) + dy) % size + size) % size;
      const d2 = (Math.floor(cx) + dx - cx) ** 2 + (Math.floor(cy) + dy - cy) ** 2;
      hgt[y * size + x] -= 0.9 * Math.exp(-d2 / (2 * rad * rad));
    }
  }
  const data = new Uint8Array(size * size * 4), k = 2.2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const hx = hgt[y * size + (x + 1) % size] - hgt[y * size + (x + size - 1) % size];
    const hy = hgt[((y + 1) % size) * size + x] - hgt[((y + size - 1) % size) * size + x];
    let nx = -hx * k, ny = -hy * k, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const o = 4 * (y * size + x);
    data[o] = Math.round((nx * 0.5 + 0.5) * 255); data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255); data[o + 3] = 255;
  }
  return { data, size };
}

// ------------------------------------------------------------------------------------------------ shadow edges
const erf = (x) => {
  // Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7)
  const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
};

/**
 * The 1D kernel of separable screen-space subsurface scattering (Jimenez et al., "Separable Subsurface
 * Scattering", Computer Graphics Forum 2015): `samples` taps (odd; the centre first) at offsets in millimetres, denser
 * near the centre, each weighted per colour channel by the share of d'Eon & Luebke's profile that falls in its cell.
 * Each channel's weights sum to 1. Two passes (horizontal, vertical) blur the diffuse light of skin on screen; red
 * reaches furthest. Returns [{ offsetMm, r, g, b }].
 */
export function sssKernel({ samples = 25, rangeMm = null, profile = SKIN_PROFILE } = {}) {
  const half = (samples - 1) / 2;
  const range = rangeMm ?? 3 * Math.sqrt(Math.max(...profile.map((p) => p[0])));
  const offs = [];
  for (let k = -half; k <= half; k++) { const t = k / half; offs.push(range * Math.sign(t) * t * t); }
  const cdf = (x, ch) => {
    if (x === Infinity) return 1;
    if (x === -Infinity) return 0;
    let num = 0, den = 0;
    for (const p of profile) { num += p[ch + 1] * 0.5 * (1 + erf(x / Math.sqrt(2 * p[0]))); den += p[ch + 1]; }
    return num / den;
  };
  const taps = offs.map((o, k) => {
    const lo = k === 0 ? -Infinity : (offs[k - 1] + o) / 2, hi = k === offs.length - 1 ? Infinity : (o + offs[k + 1]) / 2;
    return { offsetMm: o, r: cdf(hi, 0) - cdf(lo, 0), g: cdf(hi, 1) - cdf(lo, 1), b: cdf(hi, 2) - cdf(lo, 2) };
  });
  const centre = taps.splice(half, 1)[0];
  return [centre, ...taps];
}

/** Linear light to the sRGB transfer, for tables stored in 8 bits (dark values keep their precision). */
export function srgbEncode(u) {
  return u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055;
}

// ------------------------------------------------------------------------------------------------ occlusion
/**
 * Ambient occlusion per vertex: the mesh's depth is rendered (in software, `res` × `res`) from `directions`
 * directions spread evenly over the sphere, and each vertex counts, weighted by the cosine to its normal, the
 * directions of its upper hemisphere from which nothing hides it. 1 = open, 0 = enclosed. Nostrils, the corners of
 * the eyes and lips and the folds of the ear come out dark; this is what the room's ambient light cannot reach.
 */
export function bakeOcclusion(pos, tris, normals, { directions = 64, res = 320, adj = null, smooth = 2 } = {}) {
  const n = pos.length / 3;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const R = 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 1.001;
  const px = 2 * R / res;           // one depth texel, in model units
  const off = 1.5 * px;             // vertices are lifted off their own surface by this much before testing
  const depth = new Float32Array(res * res);
  const sx = new Float32Array(n), sy = new Float32Array(n), sz = new Float32Array(n);
  const vis = new Float64Array(n), tot = new Float64Array(n);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < directions; k++) {
    const dy = 1 - (2 * (k + 0.5)) / directions, rr = Math.sqrt(Math.max(0, 1 - dy * dy)), phi = k * golden;
    const d = [Math.cos(phi) * rr, dy, Math.sin(phi) * rr];
    const a = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [a[1] * d[2] - a[2] * d[1], a[2] * d[0] - a[0] * d[2], a[0] * d[1] - a[1] * d[0]];
    const lu = Math.hypot(u[0], u[1], u[2]); u = u.map((q) => q / lu);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    // project: screen x, y in texels; z grows toward the viewer, who looks along -d
    for (let i = 0; i < n; i++) {
      const X = pos[3 * i] - c[0], Y = pos[3 * i + 1] - c[1], Z = pos[3 * i + 2] - c[2];
      sx[i] = ((X * u[0] + Y * u[1] + Z * u[2]) + R) / px;
      sy[i] = ((X * v[0] + Y * v[1] + Z * v[2]) + R) / px;
      sz[i] = X * d[0] + Y * d[1] + Z * d[2];
    }
    depth.fill(-Infinity);
    for (let t = 0; t < tris.length; t += 3) {
      const A = tris[t], B = tris[t + 1], C = tris[t + 2];
      const ax = sx[A], ay = sy[A], bx = sx[B], by = sy[B], cx = sx[C], cy = sy[C];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      const ix0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), ix1 = Math.min(res - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
      const iy0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), iy1 = Math.min(res - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      const inv = 1 / area, za = sz[A], zb = sz[B], zc = sz[C];
      for (let iy = iy0; iy <= iy1; iy++) {
        const py = iy + 0.5;
        for (let ix = ix0; ix <= ix1; ix++) {
          const qx = ix + 0.5;
          const w0 = ((bx - qx) * (cy - py) - (by - py) * (cx - qx)) * inv;
          const w1 = ((cx - qx) * (ay - py) - (cy - py) * (ax - qx)) * inv;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const z = w0 * za + w1 * zb + w2 * zc, o = iy * res + ix;
          if (z > depth[o]) depth[o] = z;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const nx = normals[3 * i], ny = normals[3 * i + 1], nz = normals[3 * i + 2];
      const nd = nx * d[0] + ny * d[1] + nz * d[2];
      if (nd <= 0) continue;
      tot[i] += nd;
      const qx = sx[i] + (off * (nx * u[0] + ny * u[1] + nz * u[2])) / px;
      const qy = sy[i] + (off * (nx * v[0] + ny * v[1] + nz * v[2])) / px;
      const qz = sz[i] + off * nd;
      const ix = Math.floor(qx), iy = Math.floor(qy);
      if (ix < 0 || iy < 0 || ix >= res || iy >= res || qz >= depth[iy * res + ix] - 0.5 * px) vis[i] += nd;
    }
  }
  let ao = new Float32Array(n);
  for (let i = 0; i < n; i++) ao[i] = tot[i] > 0 ? vis[i] / tot[i] : 1;
  if (adj) {
    for (let it = 0; it < smooth; it++) {
      const nxt = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = ao[i], m = 1;
        for (let e = adj.start[i]; e < adj.start[i + 1]; e++) { s += ao[adj.list[e]]; m++; }
        nxt[i] = s / m;
      }
      ao = nxt;
    }
  }
  return ao;
}

// ------------------------------------------------------------------------------------------------ landmarks
/** Approximate millimetres per model unit of the vendored scan (vertex to chin ≈ 4.7 units ≈ 230 mm). Display only:
 * the scan has no clinical scale. */
export const MM_PER_UNIT = 48;

/**
 * Landmarks on a head looking down +z with +y up (the scan is a bust: head, neck and shoulders): the nasal tip
 * (pronasale), the deepest point of the midline profile between brow and nose (nasion), the deepest point under the
 * tip (subnasale) and the alar bases either side. Distances are relative to `span`, the height from the tip to the
 * top of the head, so the search does not depend on the scan's units. Values are welded vertex ids.
 */
export function noseFrame(pos) {
  const n = pos.length / 3;
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let v = 0; v < n; v++) {
    minX = Math.min(minX, pos[3 * v]); maxX = Math.max(maxX, pos[3 * v]); maxY = Math.max(maxY, pos[3 * v + 1]);
  }
  const midX = (minX + maxX) / 2;
  // pronasale: the most anterior point of the whole scan, which must lie near the midline
  let tip = -1;
  for (let v = 0; v < n; v++) if (tip < 0 || pos[3 * v + 2] > pos[3 * tip + 2]) tip = v;
  const tx = pos[3 * tip], ty = pos[3 * tip + 1], tz = pos[3 * tip + 2];
  const span = maxY - ty;
  const near = (v, band) => Math.abs(pos[3 * v] - tx) < band * span;
  // the anterior midline profile: for each height band, the most anterior point close to the midline (and in
  // front of the ears: the scan's back of the head is on the midline too)
  const profile = (y0, y1, bands = 16) => {
    const out = [];
    for (let b = 0; b < bands; b++) {
      const lo = y0 + ((y1 - y0) * b) / bands, hi = y0 + ((y1 - y0) * (b + 1)) / bands;
      let best = -1;
      for (let v = 0; v < n; v++) {
        const y = pos[3 * v + 1];
        if (!near(v, 0.06) || y < Math.min(lo, hi) || y > Math.max(lo, hi) || pos[3 * v + 2] < tz - 0.4 * span) continue;
        if (best < 0 || pos[3 * v + 2] > pos[3 * best + 2]) best = v;
      }
      if (best >= 0) out.push(best);
    }
    return out;
  };
  const mostAnterior = (vs) => vs.reduce((a, v) => (pos[3 * v + 2] > pos[3 * a + 2] ? v : a), vs[0]);
  // the deepest point of a profile below the straight line joining its two ends (in the y–z plane)
  const deepestBelow = (vs, a, b) => {
    const ay = pos[3 * a + 1], az = pos[3 * a + 2], by = pos[3 * b + 1], bz = pos[3 * b + 2];
    const len = Math.hypot(by - ay, bz - az) || 1;
    let best = vs[0], depth = -Infinity;
    for (const v of vs) {
      const y = pos[3 * v + 1], z = pos[3 * v + 2];
      if ((y - Math.min(ay, by)) * (y - Math.max(ay, by)) > 0) continue; // outside the span of the line
      const d = ((by - ay) * (z - az) - (bz - az) * (y - ay)) / len;   // signed distance, behind the line > 0
      const behind = (by > ay ? -d : d);
      if (behind > depth) { depth = behind; best = v; }
    }
    return best;
  };
  // nasion: deepest point between the tip and the glabella (the most anterior point of the lower forehead)
  const glabella = mostAnterior(profile(ty + 0.3 * span, ty + 0.62 * span));
  const nasion = deepestBelow(profile(ty + 0.08 * span, pos[3 * glabella + 1]), tip, glabella);
  // subnasale: deepest point between the tip and the upper lip (the most anterior point below the nose)
  const lip = mostAnterior(profile(ty - 0.36 * span, ty - 0.14 * span));
  const subnasale = deepestBelow(profile(pos[3 * lip + 1], ty - 0.02 * span), tip, lip);
  // alar bases: the nasal base is taken as 0.24 of `span` wide (about 33 mm at the scan's approximate scale) — a
  // proportion, not a detected crease, which this scan's sparse alar grooves do not give reliably. The markers are
  // the most anterior points at that width, halfway between tip and subnasale.
  const halfBase = 0.12 * span, ay = (ty + pos[3 * subnasale + 1]) / 2;
  const alar = (sign) => {
    let best = -1;
    for (let v = 0; v < n; v++) {
      if (Math.abs(pos[3 * v + 1] - ay) > 0.03 * span || Math.abs(pos[3 * v] - (tx + sign * halfBase)) > 0.03 * span) continue;
      if (best < 0 || pos[3 * v + 2] > pos[3 * best + 2]) best = v;
    }
    return best;
  };
  return { tip, nasion, subnasale, glabella, lip, alarLeft: alar(-1), alarRight: alar(1), halfBase, span, midX };
}

// ------------------------------------------------------------------------------------------------ the edit
export const NOSE_EDITS = {
  dorsum: { label: "Dorsal hump", unit: "mm", min: -4, max: 1, step: 0.25, hint: "negative lowers the bridge" },
  projection: { label: "Tip projection", unit: "mm", min: -3, max: 3, step: 0.25, hint: "positive brings the tip forward" },
  rotation: { label: "Tip rotation", unit: "°", min: -6, max: 12, step: 0.5, hint: "positive turns the tip up" },
  alar: { label: "Alar width", unit: "%", min: -15, max: 5, step: 0.5, hint: "negative narrows the base" },
};

const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * The illustrative edit: new positions from the original ones (never from an earlier edit, so every change is
 * exactly reversible), in model units, with `mmPerUnit` converting the sliders' millimetres. Weights fall smoothly to
 * zero away from the nose; outside them a vertex keeps its original position bit for bit.
 */
export function noseEdit(orig, frame, params, mmPerUnit) {
  const out = Float32Array.from(orig);
  const p = { dorsum: 0, projection: 0, rotation: 0, alar: 0, ...params };
  if (!p.dorsum && !p.projection && !p.rotation && !p.alar) return out;
  const P = (v) => [orig[3 * v], orig[3 * v + 1], orig[3 * v + 2]];
  const tip = P(frame.tip), nas = P(frame.nasion), sub = P(frame.subnasale);
  const halfBase = frame.halfBase;
  const noseLen = Math.hypot(tip[1] - nas[1], tip[2] - nas[2]);
  const sigX = halfBase * 0.9, mm = 1 / mmPerUnit;
  const pivot = [tip[0], sub[1], sub[2] - 0.15 * noseLen];
  const rot = (p.rotation * Math.PI) / 180;
  const n = orig.length / 3;
  for (let v = 0; v < n; v++) {
    const x = orig[3 * v], y = orig[3 * v + 1], z = orig[3 * v + 2];
    if (z < sub[2] - 0.35 * noseLen) continue;          // behind the nose: untouched
    const lat = Math.exp(-(((x - tip[0]) / sigX) ** 2));
    let dx = 0, dy = 0, dz = 0;
    // dorsum: along the bridge between nasion and tip, most in the middle third, only on the front of the nose
    if (p.dorsum) {
      const t = (y - nas[1]) / (tip[1] - nas[1]);
      if (t > 0 && t < 1.05) {
        const along = Math.sin(Math.PI * Math.min(1, t)) ** 1.4;
        const front = smoothstep(nas[2] - 0.1 * noseLen, nas[2] + 0.25 * noseLen, z);
        dz += p.dorsum * mm * along * lat * front;
      }
    }
    // tip region weight: distance to the pronasale
    const d2 = ((x - tip[0]) ** 2 + (y - tip[1]) ** 2 + (z - tip[2]) ** 2) / (0.45 * noseLen) ** 2;
    const wTip = Math.exp(-d2);
    if (p.projection) dz += p.projection * mm * wTip;
    if (p.rotation) {
      // rotate about the pivot in the y–z plane; a point in front of the pivot moves up for a positive angle
      const a = rot * wTip, ry = y - pivot[1], rz = z - pivot[2];
      dy += ry * Math.cos(a) + rz * Math.sin(a) - ry;
      dz += -ry * Math.sin(a) + rz * Math.cos(a) - rz;
    }
    // alar base: lateral scaling towards the midline around the base of the nose
    if (p.alar) {
      const wy = Math.exp(-(((y - (tip[1] + sub[1]) / 2) / (0.35 * noseLen)) ** 2));
      const wx = Math.exp(-(((Math.abs(x - tip[0]) - halfBase) / (0.6 * halfBase)) ** 2));
      const front = smoothstep(sub[2] - 0.3 * noseLen, sub[2], z);
      dx += (x - tip[0]) * (p.alar / 100) * wy * wx * front;
    }
    out[3 * v] = x + dx; out[3 * v + 1] = y + dy; out[3 * v + 2] = z + dz;
  }
  return out;
}

/** Per-vertex distance between two position sets, in the same units. */
export function displacement(a, b) {
  const out = new Float32Array(a.length / 3);
  for (let v = 0; v < out.length; v++) out[v] = Math.hypot(a[3 * v] - b[3 * v], a[3 * v + 1] - b[3 * v + 1], a[3 * v + 2] - b[3 * v + 2]);
  return out;
}

/**
 * Left–right asymmetry: for each vertex on one side, the distance to the nearest mirrored vertex of the other side
 * (a coarse grid makes it fast). Used to check that an edit keeps the scan's own asymmetry. With `partner` (an
 * Int32Array of the vertex count) the nearest mirrored vertex is recorded too: a vertex the edit did not move whose
 * partner it did not move either, before and after, keeps exactly its asymmetry.
 */
export function asymmetry(pos, midX, cell = 0.05, partner = null) {
  const n = pos.length / 3, grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let v = 0; v < n; v++) if (pos[3 * v] < midX) {
    const k = key(2 * midX - pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]);
    (grid.get(k) || grid.set(k, []).get(k)).push(v);
  }
  const out = new Float32Array(n).fill(NaN);
  for (let v = 0; v < n; v++) {
    if (pos[3 * v] < midX) continue;
    const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
    let best = Infinity, who = -1;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      for (const u of grid.get(`${cx + i},${cy + j},${cz + k}`) || []) {
        const d = Math.hypot(2 * midX - pos[3 * u] - x, pos[3 * u + 1] - y, pos[3 * u + 2] - z);
        if (d < best) { best = d; who = u; }
      }
    }
    if (best < Infinity) out[v] = best;
    if (partner) partner[v] = who;
  }
  return out;
}

/** Median and 95th percentile of the finite values at the given indices (or all). */
export function summary(values, idx = null) {
  const xs = [];
  if (idx) { for (const i of idx) if (Number.isFinite(values[i])) xs.push(values[i]); }
  else for (const x of values) if (Number.isFinite(x)) xs.push(x);
  xs.sort((a, b) => a - b);
  const q = (f) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(f * (xs.length - 1) + 0.5))] : NaN);
  return { n: xs.length, median: q(0.5), p95: q(0.95), max: xs.length ? xs[xs.length - 1] : NaN };
}
