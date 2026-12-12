# Realistic 3D: research and design

The workspace's first 3D views drew flat-shaded triangles with a painter's algorithm on a 2D canvas (R3, R5) or
SVG drawings (R1, R7). Nothing modelled skin, light or shadow, so the results looked synthetic. This note records how
the PlastiCraft 3D realism review (14 pages, December 2026) was turned into working views. It also covers the
approaches surveyed, the licences involved and what remains.

The review's design decision drives the order of work: **check the nasal base before refining the skin.** First keep
the measured surface. Then build a separate skin material that responds to moving light. Judge it from the views
where reconstructions fail, not from a flattering portrait.

## What was built

| Element | Technique | Where |
|---|---|---|
| Renderer | three.js r187 (WebGL 2), physically based materials, AgX tone mapping for skin, Khronos PBR Neutral for data colours | `static/js/gl3d.js`, `static/vendor/three/` |
| Reference subject | Lee Perry-Smith's *Infinite* head scan, seams welded to 8,844 vertices and 17,684 triangles (the review's counts) | `static/models/lee-perry-smith/`, `head_math.js` |
| Lighting | Neutral room as image-based ambient light, a broad key with a filtered shadow, a cool fill and a rim light | `gl3d.js` (`studioLights`, `roomEnvironment`) |
| Material study | The review's six steps, one change at a time across a movable divider (below) | `static/js/head.js` |
| Skin scattering | Separable screen-space subsurface scattering at physical scale; pre-integrated scattering as a fallback and for R3/R5 | `gl3d.js` (`screenScattering`, `skinPatch`) |
| Ambient occlusion | Baked per vertex from software depth maps (64 directions, 320 × 320) | `head_math.js` (`bakeOcclusion`) |
| Light test | One key light swept from the subject's right to left; lit shading moves, baked shading stays | `head.js` |
| Views | Front, oblique, both profiles, basal (inferior) and the review's nasal close-up (38° azimuth, −6° elevation) | `head.js` (`VIEWS`) |
| Surface check | Observed scan against a Taubin-smoothed copy standing in for template registration; median and P95 per region | `head.js`, `head_math.js` |
| Illustrative preview | Four reversible nose edits (dorsum, tip projection, rotation, alar base) with a source toggle and "what moved" map | `head.js`, `head_math.js` (`noseEdit`) |
| R3 and R5 surfaces | WebGL viewer: shadowed and occluded data colours, hover read-out interpolated per triangle, landmarks that dim when hidden, and a skin preview | `static/js/mesh3d.js` (2D fallback in `mesh.js`) |
| R1 and R7 | R1 links to the basal view and nasal close-up; R7 opens the compact preview on demand | `static/js/routes.js` |

### The material study

The review's methods page defines the sequence. PlastiCraft follows it with the same parameters:

| Step | Change | Parameters |
|---|---|---|
| A | Uniform base | The colour map's mean, in linear light |
| B | Colour | The sRGB colour map |
| B1 | Surface normals | The scan's tangent-space normal map at 0.93 |
| B2 | Reflectance | The specular map remapped to roughness 0.57 → 0.325 and specular level 0.21–0.53 |
| B3 | Fine bump | A tileable procedural micro-relief map (pores over two octaves of value noise) |
| C | Scattering | Subsurface scattering mixed at weight 0.38 |

Mesh, camera, exposure and lights stay fixed, and ambient occlusion is applied at every step: it is lighting, not
material. The panel measures what each step changes, as the review does. It reports the mean absolute difference
in 8-bit display RGB over the nose's bounding box on screen, recomputed for the current view and light.

| Step | Review (its renders) | PlastiCraft (oblique view, key at 30°) |
|---|---|---|
| B Colour | 8.51 | 7.6 |
| B1 Normals | 1.64 | 1.0 |
| B2 Reflectance | 0.76 | 0.66 |
| B3 Fine bump | 0.27 | 0.54 |
| C Scattering | 2.63 | 0.39 |

The numbers measure change, not realism. Step C differs most, and on purpose. PlastiCraft scatters with a measured
skin profile at the scan's approximate millimetre scale. The review's offline renderer used a subsurface radius
that blurs much more. A larger kernel would raise the number and make the skin look waxy.

### Skin scattering

Light enters skin, travels under it, red furthest, and leaves elsewhere. Skin rendering has to model that.

- **Separable screen-space subsurface scattering** (Jimenez et al., *Computer Graphics Forum* 2015). The head
  studio uses it for step C. The diffuse light of the skin is rendered on its own, into half-float targets with
  4× multisampling. It is then blurred across and down the screen with a 25-tap kernel per colour channel. Each tap's
  weight is the share of d'Eon and Luebke's six-Gaussian skin profile (*GPU Gems 3*, ch. 14) that falls in the tap's
  cell. Offsets are in millimetres and converted to pixels at each pixel's depth. A tap that lands on another
  surface falls back to the centre colour. The blurred light is mixed with the sharp light at weight 0.38 and
  composited with the specular light, which stays sharp.
  - Colour detail blurs with the light, as it does in skin.
  - Shadow edges warm, because red crosses them.
  - The paper's acknowledgements thank Infinite Realities and Lee Perry-Smith for the head model. This is the
    same scan.
- **Pre-integrated skin shading** (Penner and Borshukov, *GPU Pro 2*, 2011). A lookup table over N·L and surface
  curvature gives each channel the light a ring of skin returns. Each channel uses its own blend of the mapped and
  geometric normal.
  - It needs no extra passes, so it shades the R3 and R5 skin previews.
  - It is also step C's fallback where a browser cannot render to half-float targets.
  - The table is generated at load (about 0.3 s) and stored in the sRGB transfer, so the dark end near the
    terminator keeps its precision in 8 bits.
- **Considered and not used.**
  - Texture-space diffusion (d'Eon and Luebke 2007) needs several passes per mesh in UV space.
  - A pre-integrated penumbra table (Penner) assumes a much wider filtered shadow than a broad key light gives.
    When tried on this scan, the table came out close to the plain ramp.

### Surface before skin

The surface check and the basal view come from the review's main warning: fitting a capture to a coarser template
removes detail first at the nasal tip, alar rims and lips, and a frontal portrait hides it.

- **Surface check.** The difference map shows that loss on the scan. The per-region P95 chart shows where it is
  largest.
- **Light test.** A shadow that stays on the wrong side of the nose while the light moves is baked into the colour
  map. It must not be read as shape.

### Illustrative preview

The edits move every vertex from its own original position:

- zero restores the scan exactly;
- edits compose without drift;
- no point is mirrored.

The panel proves the last claim on every change. Each vertex the edit left in place, whose nearest mirrored partner
it also left in place before and after, must keep exactly its distance to its mirror image. Node tests check the
same claim. Every view is labelled **illustrative, not a surgical prediction**. Tissue response, healing and skin
thickness are not modelled.

## Approaches surveyed

| Approach | What it gives | Fit for PlastiCraft now |
|---|---|---|
| Physically based mesh rendering (three.js) with skin scattering | A measured surface that can be relit, rotated and edited in any browser with WebGL 2 | **Chosen.** Keeps geometry and appearance separate, as the review asks |
| Path tracing (Blender Cycles, RenderMan) | Reference images, as in the review | Offline only; used as the review's target, not in the workspace |
| 3D Gaussian splatting (e.g. Spark for three.js, MIT, r180 or later) | Photoreal captured appearance at interactive rates | Lighting is baked in, so the light test fails by design, and there is no mesh to measure or edit. A candidate for showing a patient's own capture beside the mesh, later |
| Animatable Gaussian avatars (GaussianAvatars) | Photoreal heads driven by a face model | Research licence (non-commercial); not shipped |
| Relightable avatars and appearance models (GTAvatar, CoRA, Digital Emily 2) | Captured reflectance and scattering | Research code or data under restrictive terms; worth a licensed pilot for R7 |
| Face models and datasets (ICT FaceKit, FaceScape, FLAME-based fitting) | Topology, blendshapes and fitting for real scans | Licence review needed before use; ICT FaceKit's terms were not confirmed and commercial use requires contacting USC |
| Physics for tissue (SOFA and SlicerSOFA, ArtiSynth, iMSTK) | Soft-tissue response for R3 and R5 | Kept for the simulation pathways; the preview stays geometric and labelled |
| WebGL skin research (arXiv 2611.14451, Babylon.js) | A recent browser skin renderer | Consistent with the approach here; no code taken |

## Licences

| Component | Licence | Use |
|---|---|---|
| three.js 0.187.0, OrbitControls, RoomEnvironment | MIT | Bundled and minified by `tools/vendor_3d.sh` (pinned version and SHA-512) |
| *Infinite, 3D Head Scan* by Lee Perry-Smith (Infinite Realities), from the three.js examples | CC BY 3.0 | Attributed in every view and in `models/lee-perry-smith/README.md`; changes listed there. The licence notes the work is based on one at triplegangers.com |
| d'Eon and Luebke skin profile, Jimenez kernel construction, Penner pre-integration, Taubin smoothing | Published methods | Re-implemented from the papers; no code copied |

## Limits and next steps

- **Patient data.** Patient scans need consent, de-identification and on-site storage before any real case enters a
  3D view. The R3 and R5 meshes, and the reference head, are synthetic or public.
- **Scale.** The head's millimetre scale (48 mm per unit, from head height) is approximate, so the view is not for
  measurement. Calibrated captures would carry their own scale.
- **Missing anatomy.** Eyes, lashes, hair and teeth are not modelled. The scan's eyes are closed and its brows are
  painted.
- **Validation.** Realism should be validated with clinicians: blinded ratings of renders against photographs in
  matched views. Then report the review's scorecard (median and P95 by region) on held-out views.
- **Performance.** On low-end mobile GPUs, use the pre-integrated fallback for step C and turn shadows off.

## Sources

- PlastiCraft 3D realism review (December 2026): methods, material sequence, views, scorecard and project directory.
- J. Jimenez et al., "Separable Subsurface Scattering", *Computer Graphics Forum* 34(6), 2015:
  <https://graphics.unizar.es/papers/Separable-Subsurface-Scattering.pdf>, <https://iryoku.com/separable-sss>
- E. Penner, G. Borshukov, "Pre-Integrated Skin Shading", *GPU Pro 2*, 2011; a walk-through:
  <https://simonstechblog.blogspot.com/2015/02/pre-integrated-skin-shading.html>
- E. d'Eon, D. Luebke, "Advanced Techniques for Realistic Real-Time Skin Rendering", *GPU Gems 3*, ch. 14, 2007.
- G. Taubin, "A Signal Processing Approach to Fair Surface Design", SIGGRAPH 1995.
- The head scan and its licence notice, as distributed with three.js:
  <https://github.com/mrdoob/three.js/tree/r187/examples/models/gltf/LeePerrySmith>. RenderMan's and Unreal
  Engine's skin documentation use the same scan.
- Spark (Gaussian splatting for three.js): <https://github.com/sparkjsdev/spark>
- GaussianAvatars: <https://github.com/shenhanqian/gaussianavatars>
- ICT FaceKit: <https://vgl.ict.usc.edu/Data/ICTFaceModel/>
- arXiv 2611.14451: <https://arxiv.org/abs/2611.14451>
