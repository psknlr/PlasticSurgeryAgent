// Shared WebGL pieces for the 3D views: the renderer and its lifetime, studio lighting, colour ramps as vertex
// colours, and the skin shading patch (pre-integrated scattering + fine detail) applied to three.js's physical
// material. head.js (the reference-head studio) and mesh.js (R3/R5 surfaces) both build on these.
import * as THREE from "../vendor/three/three.min.js";
import { skinLut, detailNormals, sssKernel } from "./head_math.js";

export { THREE };

let _webgl = null;
/** WebGL 2 is required (three.js r163+ dropped WebGL 1). */
export function webglAvailable() {
  if (_webgl === null) {
    try { _webgl = Boolean(document.createElement("canvas").getContext("webgl2")); } catch { _webgl = false; }
  }
  return _webgl;
}

const dark = () => document.documentElement.dataset.theme === "dark";
export const stageBackground = () => (dark() ? 0x16181b : 0xd9d8d4);

/**
 * A renderer on `canvas` that renders on demand and frees itself once the canvas has left the page. `draw()` is
 * called for each frame that `request()` asked for (or while `animate()` returns true).
 */
export function createStage(canvas, { toneMapping = THREE.AgXToneMapping, exposure = 1, shadows = true } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = toneMapping;
  renderer.toneMappingExposure = exposure;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const stage = {
    renderer, draw: () => {}, animate: () => false, disposers: [], lost: false,
    _queued: false, _seen: false, _dead: false,
    request() {
      if (stage._queued || stage._dead) return;
      stage._queued = true;
      requestAnimationFrame(stage._frame);
    },
    _frame() {
      stage._queued = false;
      if (stage._dead) return;
      if (!canvas.isConnected) {
        // not yet in the page: wait for it; once it was and has gone, free the GPU context
        if (stage._seen) { stage.dispose(); return; }
        stage.request();
        return;
      }
      stage._seen = true;
      stage.resize();
      if (!stage.lost) stage.draw();
      if (stage.animate()) stage.request();
    },
    resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      const pr = renderer.getPixelRatio();
      if (canvas.width !== Math.round(w * pr) || canvas.height !== Math.round(h * pr)) {
        renderer.setSize(w, h, false);
        stage.onResize?.(w, h);
      }
    },
    dispose() {
      if (stage._dead) return;
      stage._dead = true;
      for (const d of stage.disposers) { try { d(); } catch { /* already gone */ } }
      renderer.dispose();
      renderer.forceContextLoss?.();
    },
  };
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stage.lost = true; });
  canvas.addEventListener("webglcontextrestored", () => { stage.lost = false; stage.request(); });
  // a stage that never makes it into the page (a view replaced before it rendered) is freed too
  const watch = setInterval(() => {
    if (stage._dead) return clearInterval(watch);
    if (stage._seen && !canvas.isConnected) { clearInterval(watch); stage.dispose(); }
  }, 2000);
  return stage;
}

/** Image-based ambient light from three.js's neutral room, prefiltered once per renderer. */
export function roomEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return env;
}

/** Key, fill and rim lights; the key casts a soft shadow over a box of `extent` around `target`. */
export function studioLights(scene, target, extent) {
  const key = new THREE.DirectionalLight(0xfff1e3, 2.4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 3;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.015 * extent;
  const cam = key.shadow.camera;
  cam.left = cam.bottom = -extent; cam.right = cam.top = extent; cam.near = 0.01; cam.far = 6 * extent;
  key.target.position.copy(target);
  const fill = new THREE.DirectionalLight(0xe6edff, 0.38);
  fill.target.position.copy(target);
  const rim = new THREE.DirectionalLight(0xffffff, 0.9);
  rim.target.position.copy(target);
  rim.position.copy(target).add(new THREE.Vector3(0, 0.9, -1.4).multiplyScalar(2 * extent));
  scene.add(key, key.target, fill, fill.target, rim, rim.target);
  const place = (azimuthDeg, elevationDeg) => {
    const az = THREE.MathUtils.degToRad(azimuthDeg), el = THREE.MathUtils.degToRad(elevationDeg), d = 3 * extent;
    key.position.set(target.x + d * Math.cos(el) * Math.sin(az), target.y + d * Math.sin(el), target.z + d * Math.cos(el) * Math.cos(az));
    fill.position.set(target.x - d * Math.sin(az) * 0.9, target.y + d * 0.1, target.z + d * 0.8);
    key.shadow.needsUpdate = true;
  };
  place(30, 28);
  return { key, fill, rim, place };
}

// ------------------------------------------------------------------------------------------------ colour ramps
function hexRgb(c) { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

/** Per-vertex colours (linear, for `vertexColors`) for `values` on a ramp of hex stops between lo and hi. */
export function rampColors(values, lo, hi, stops, { missing = "#9a9a9a" } = {}) {
  const rgb = stops.map(hexRgb), miss = hexRgb(missing), out = new Float32Array(values.length * 3), c = new THREE.Color();
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    let r, g, b;
    if (!Number.isFinite(v)) [r, g, b] = miss;
    else {
      const t = Math.max(0, Math.min(1, hi === lo ? 0.5 : (v - lo) / (hi - lo))) * (rgb.length - 1);
      const k = Math.min(rgb.length - 2, Math.floor(t)), f = t - k;
      r = rgb[k][0] + (rgb[k + 1][0] - rgb[k][0]) * f;
      g = rgb[k][1] + (rgb[k + 1][1] - rgb[k][1]) * f;
      b = rgb[k][2] + (rgb[k + 1][2] - rgb[k][2]) * f;
    }
    c.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    out[3 * i] = c.r; out[3 * i + 1] = c.g; out[3 * i + 2] = c.b;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ skin shading
export const LUT_MAX_CURVATURE = 0.5; // 1/mm: the lookup table's last row is a 2 mm radius

let _lut = null, _detail = null;
export function skinLutTexture() {
  if (!_lut) {
    const { data, width, height } = skinLut({ maxCurvature: LUT_MAX_CURVATURE });
    _lut = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
    _lut.colorSpace = THREE.SRGBColorSpace; // stored in the sRGB transfer; the GPU decodes it to linear
    _lut.minFilter = _lut.magFilter = THREE.LinearFilter;
    _lut.wrapS = _lut.wrapT = THREE.ClampToEdgeWrapping;
    _lut.generateMipmaps = false;
    _lut.needsUpdate = true;
  }
  return _lut;
}

export function detailNormalTexture() {
  if (!_detail) {
    const { data, size } = detailNormals(256);
    _detail = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    _detail.colorSpace = THREE.NoColorSpace;
    _detail.wrapS = _detail.wrapT = THREE.RepeatWrapping;
    _detail.minFilter = THREE.LinearMipmapLinearFilter;
    _detail.magFilter = THREE.LinearFilter;
    _detail.generateMipmaps = true;
    _detail.needsUpdate = true;
  }
  return _detail;
}

function swap(src, find, repl) {
  const n = src.split(find).length - 1;
  if (n !== 1) throw new Error(`three.js shader chunk changed (${n} × "${find.slice(0, 48)}")`);
  return src.replace(find, () => repl);
}

const AO_FRAGMENT = `
	float ambientOcclusion = mix( 1.0, clamp( vPcAO, 0.0, 1.0 ), pcAO );
	reflectedLight.indirectDiffuse *= ambientOcclusion;
	#if defined( USE_CLEARCOAT )
		clearcoatSpecularIndirect *= ambientOcclusion;
	#endif
	#if defined( USE_SHEEN )
		sheenSpecularIndirect *= ambientOcclusion;
	#endif
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
	#endif`;

/**
 * Skin shading on a MeshPhysicalMaterial (three.js 0.187 shader chunks, checked when the program is built):
 * - `scatter` (0–1): pre-integrated scattering (Penner 2011) — the diffuse term of direct lights is looked up per
 *   colour channel by N·L and the vertex attribute `pcCurvature` (0–1 of LUT_MAX_CURVATURE), with each channel's
 *   N·L taken from a blend of the mapped and the geometric normal (red softest: light travels furthest in skin in
 *   red), mixed with plain Lambert by `scatter`. No extra passes, so it suits any mesh; the head studio uses the
 *   screen-space scattering below instead where the browser can render to half-float targets.
 * - `detail` (0–1): a tiled micro-relief normal map added to the tangent-space normal map.
 * - `occlusion` (0–1): the vertex attribute `pcAO` (baked ambient occlusion) darkens the room's ambient light.
 * - `split`: adds the uniform `pcOutput` (0 all light, 1 diffuse only, 2 specular only with the view depth in alpha),
 *   which screenScattering() uses to blur only the light that entered the skin.
 * If the chunks do not match (a different three.js), the material renders without the patch and `onPatchError`
 * says so: the view degrades, it does not break.
 */
export function skinPatch(material, { scatter = 0, detail = 0, detailRepeat = 42, normalBlend = [0.75, 0.4, 0.15],
  occlusion = 0, split = false, onPatchError = null } = {}) {
  const flags = `${scatter > 0 ? "S" : ""}${detail > 0 ? "D" : ""}${occlusion > 0 ? "A" : ""}${split ? "P" : ""}`;
  if (!flags) return material;
  const uniforms = {
    pcSkinLut: { value: skinLutTexture() }, pcScatter: { value: scatter },
    pcNormalBlend: { value: new THREE.Vector3(...normalBlend) },
    pcDetailMap: { value: detailNormalTexture() }, pcDetail: { value: detail }, pcDetailRepeat: { value: detailRepeat },
    pcAO: { value: occlusion }, pcOutput: { value: 0 },
  };
  material.userData.pcUniforms = uniforms;
  material.customProgramCacheKey = () => `pc-skin-${flags}`;
  material.onBeforeCompile = (shader) => {
    const v0 = shader.vertexShader, f0 = shader.fragmentShader;
    try {
      Object.assign(shader.uniforms, uniforms);
      let vs = shader.vertexShader, fs = shader.fragmentShader, vDecl = "", vBody = "", fDecl = "";
      if (scatter > 0) {
        vDecl += "attribute float pcCurvature;\nvarying float vPcCurvature;\n";
        vBody += "vPcCurvature = pcCurvature;\n";
        const lights = swap(THREE.ShaderChunk.lights_physical_pars_fragment,
          "reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );",
          `vec3 pcNdl = mix( vec3( dot( geometryNormal, directLight.direction ) ), vec3( dot( pcGeomNormal, directLight.direction ) ), pcNormalBlend );
	vec3 pcLut = vec3(
		texture2D( pcSkinLut, vec2( pcNdl.r * 0.5 + 0.5, pcCurv ) ).r,
		texture2D( pcSkinLut, vec2( pcNdl.g * 0.5 + 0.5, pcCurv ) ).g,
		texture2D( pcSkinLut, vec2( pcNdl.b * 0.5 + 0.5, pcCurv ) ).b );
	vec3 pcIrradiance = mix( vec3( dotNL ), pcLut, pcScatter ) * directLight.color;
	reflectedLight.directDiffuse += pcIrradiance * diffuseBRDF * ( 1.0 - F );`);
        fs = swap(fs, "#include <lights_physical_pars_fragment>",
          `uniform sampler2D pcSkinLut;\nuniform float pcScatter;\nuniform vec3 pcNormalBlend;\nvarying float vPcCurvature;\nvec3 pcGeomNormal;\nfloat pcCurv;\n${lights}`);
        fs = swap(fs, "#include <normal_fragment_begin>",
          `${THREE.ShaderChunk.normal_fragment_begin}\npcGeomNormal = nonPerturbedNormal;\npcCurv = clamp( vPcCurvature, 0.0, 1.0 );`);
      }
      if (detail > 0) {
        const maps = swap(THREE.ShaderChunk.normal_fragment_maps, "mapN.xy *= normalScale;",
          `mapN.xy *= normalScale;
	vec3 pcD = texture2D( pcDetailMap, vNormalMapUv * pcDetailRepeat ).xyz * 2.0 - 1.0;
	mapN = vec3( mapN.xy + pcD.xy * pcDetail, mapN.z );`);
        fs = swap(fs, "#include <normal_fragment_maps>", maps);
        fDecl += "uniform sampler2D pcDetailMap;\nuniform float pcDetail;\nuniform float pcDetailRepeat;\n";
      }
      if (occlusion > 0) {
        vDecl += "attribute float pcAO;\nvarying float vPcAO;\n";
        vBody += "vPcAO = pcAO;\n";
        fDecl += "uniform float pcAO;\nvarying float vPcAO;\n";
        fs = swap(fs, "#include <aomap_fragment>", AO_FRAGMENT);
      }
      if (split) {
        fDecl += "uniform int pcOutput;\n";
        fs = swap(fs, "vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;",
          "vec3 outgoingLight = pcOutput == 1 ? totalDiffuse : pcOutput == 2 ? totalSpecular + totalEmissiveRadiance : totalDiffuse + totalSpecular + totalEmissiveRadiance;");
        fs = swap(fs, "#include <opaque_fragment>", "#include <opaque_fragment>\n\tif ( pcOutput == 2 ) gl_FragColor.a = vViewPosition.z;");
      }
      if (vDecl) {
        vs = swap(vs, "#include <common>", `#include <common>\n${vDecl}`);
        vs = swap(vs, "#include <begin_vertex>", `#include <begin_vertex>\n${vBody}`);
      }
      // file scope (the chunks themselves run inside main)
      shader.vertexShader = vs;
      shader.fragmentShader = fDecl + fs;
    } catch (err) {
      shader.vertexShader = v0;
      shader.fragmentShader = f0;
      onPatchError?.(err);
    }
  };
  return material;
}

// ------------------------------------------------------------------------------------------------ screen-space SSS
/** Whether the browser can render to half-float targets, which screenScattering() needs. */
export function canScatterOnScreen(renderer) {
  return renderer.extensions.has("EXT_color_buffer_float");
}

const QUAD_VS = `varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const BLUR_FS = (taps) => `uniform sampler2D tColor;   // diffuse light, premultiplied by coverage (alpha)
uniform sampler2D tDepth;   // alpha: view depth × coverage
uniform vec2 pcDir;         // texture step of one pixel along the blur axis
uniform float pcPxPerUnit;  // pixels per model unit at view depth 1
uniform float pcDepthTol;   // model units: a tap this much nearer or further is another surface
uniform vec4 pcKernel[ ${taps} ];
varying vec2 vUv;
float pcCoverage;
vec3 pcFetch( vec2 uv, out float depth ) {
	vec4 c = texture2D( tColor, uv );
	pcCoverage = c.a;
	depth = c.a > 0.0 ? texture2D( tDepth, uv ).a / c.a : 0.0;
	return c.a > 0.0 ? c.rgb / c.a : vec3( 0.0 );
}
void main() {
	float dM;
	vec3 cM = pcFetch( vUv, dM );
	float aM = pcCoverage;
	if ( aM <= 0.0 ) { gl_FragColor = vec4( 0.0 ); return; }
	float scale = pcPxPerUnit / max( dM, 1e-3 );
	vec3 acc = cM * pcKernel[ 0 ].rgb;
	for ( int i = 1; i < ${taps}; i ++ ) {
		float d;
		vec3 c = pcFetch( vUv + pcDir * pcKernel[ i ].w * scale, d );
		float off = pcCoverage > 0.0 ? clamp( abs( dM - d ) / pcDepthTol, 0.0, 1.0 ) : 1.0;
		acc += pcKernel[ i ].rgb * mix( c, cM, off );
	}
	gl_FragColor = vec4( acc * aM, aM );
}`;

const COMPOSITE_FS = `uniform sampler2D tDiffuse;
uniform sampler2D tBlurred;
uniform sampler2D tSpecular;
uniform float pcStrength;
varying vec2 vUv;
void main() {
	vec4 d = texture2D( tDiffuse, vUv );
	if ( d.a <= 0.002 ) discard;
	vec3 b = texture2D( tBlurred, vUv ).rgb;
	vec3 s = texture2D( tSpecular, vUv ).rgb;
	gl_FragColor = vec4( ( mix( d.rgb, b, pcStrength ) + s ) / d.a, d.a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

/**
 * Separable screen-space subsurface scattering (Jimenez et al. 2015) for one material made with skinPatch(…,
 * { split: true }): the scene's diffuse light is rendered on its own, blurred across and then down the screen with
 * the skin profile's kernel at its true size (millimetres → pixels at each pixel's depth; taps on another surface
 * fall back to the centre), mixed with the unblurred light by `strength` (the review's scattering weight) and
 * composited with the specular light, which stays sharp. Colour detail blurs with the light, as it does in skin.
 */
export function screenScattering(renderer, { mmPerUnit, strength = 0.38, samples = 25, depthToleranceMm = 3 }) {
  const kernel = sssKernel({ samples }).map((k) => new THREE.Vector4(k.r, k.g, k.b, k.offsetMm / mmPerUnit));
  const target = (msaa) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: msaa, depthBuffer: msaa > 0 });
  const diffuse = target(4), specular = target(4), across = target(0), down = target(0);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const blur = new THREE.ShaderMaterial({
    uniforms: { tColor: { value: null }, tDepth: { value: null }, pcDir: { value: new THREE.Vector2() }, pcPxPerUnit: { value: 1 },
      pcDepthTol: { value: depthToleranceMm / mmPerUnit }, pcKernel: { value: kernel } },
    vertexShader: QUAD_VS, fragmentShader: BLUR_FS(kernel.length), depthTest: false, depthWrite: false, toneMapped: false,
    blending: THREE.NoBlending,
  });
  const composite = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: diffuse.texture }, tBlurred: { value: down.texture }, tSpecular: { value: specular.texture },
      pcStrength: { value: strength } },
    vertexShader: QUAD_VS, fragmentShader: COMPOSITE_FS, depthTest: false, depthWrite: false, transparent: true,
  });
  const size = new THREE.Vector2(), keepClear = new THREE.Color();
  return {
    kernel,
    get strength() { return composite.uniforms.pcStrength.value; },
    set strength(v) { composite.uniforms.pcStrength.value = v; },
    /** Renders `scene` through `camera` to the current target (the screen), within the renderer's scissor. */
    render(scene, camera, material) {
      renderer.getDrawingBufferSize(size);
      for (const t of [diffuse, specular, across, down]) if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
      const out = renderer.getRenderTarget(), background = scene.background, alpha = renderer.getClearAlpha();
      renderer.getClearColor(keepClear);
      const u = material.userData.pcUniforms;
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      u.pcOutput.value = 1;
      renderer.setRenderTarget(diffuse); renderer.render(scene, camera);
      u.pcOutput.value = 2;
      renderer.setRenderTarget(specular); renderer.render(scene, camera);
      u.pcOutput.value = 0;
      quad.material = blur;
      blur.uniforms.pcPxPerUnit.value = size.y / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      blur.uniforms.tDepth.value = specular.texture;
      blur.uniforms.tColor.value = diffuse.texture; blur.uniforms.pcDir.value.set(1 / size.x, 0);
      renderer.setRenderTarget(across); renderer.render(quadScene, quadCam);
      blur.uniforms.tColor.value = across.texture; blur.uniforms.pcDir.value.set(0, 1 / size.y);
      renderer.setRenderTarget(down); renderer.render(quadScene, quadCam);
      renderer.setClearColor(keepClear, alpha);
      scene.background = background;
      renderer.setRenderTarget(out);
      quad.material = composite;
      quadScene.background = background;
      renderer.render(quadScene, quadCam);
      quadScene.background = null;
    },
    dispose() {
      for (const t of [diffuse, specular, across, down]) t.dispose();
      blur.dispose(); composite.dispose(); quad.geometry.dispose();
    },
  };
}
