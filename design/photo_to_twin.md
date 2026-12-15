# Photo to twin: measured 3D faces from phone photographs

PlastiCraft turns about forty photographs from an ordinary phone into a *twin*: a metric 3D model of the patient's
face. Every twin comes with the evidence that says how far to trust it. This note explains what "high precision" and
"AAA quality" mean for a clinical face model, and the principles behind the design. It reviews what the 24 projects
in *Multi-view 3D reconstruction with a smartphone* (14 December 2026) contribute, and then describes the capture,
the reconstruction, the verification and the grade. It reports the results on a synthetic bench with exact ground
truth, and the limits that remain.

| Part | Where |
|---|---|
| Reconstruction (CPU, on site) | `plasticraft/twin/`: one module per stage, `python -m plasticraft.twin run …` |
| Synthetic bench with ground truth | `plasticraft/twin/bench/`: `python -m plasticraft.twin.bench …` |
| API, jobs and storage | `plasticraft/api/twins.py`, `plasticraft/twin/jobs.py` |
| Capture page and twin viewer | `plasticraft/api/static/js/capture.js`, `twin.js` (`#/capture/<case>`, `#/twin/<id>`) |
| Printed kit | `tools/twin_kit.py` → `plasticraft/api/static/kit/plasticraft-capture-kit.svg` |
| Contracts | `contracts/capture.schema.json`, `contracts/twin.schema.json`, checks C23–C34 in `contracts/verify.py` |
| Packages for the worker | `deploy/requirements-twin.txt` (hash-locked) and `python -m plasticraft.twin fetch-models` |
| Demo twin | `plasticraft/api/static/models/twin-demo/`, seeded for case SYN-01 |

**Results in brief.** The bench reconstructed four synthetic phone captures of a public head scan: three handheld and
one on a tripod, each with 36 photographs and 3 hold-outs. Errors were measured against the exact surface, in the
scale card's frame, with no alignment fitted:

- median surface error 0.07–0.08 mm, 95th percentile 0.88–0.95 mm, F-score at 1 mm 0.95–0.96;
- size right to within 0.05 %;
- each of eight clinical distances within 0.33 mm.

All four twins graded A, and each took about 4 minutes on a 4-core CPU. The bench is synthetic, with one subject who
never moves, so it favours the method. Section 8 lists what it cannot show.

![The twin viewer showing the demo twin in the left oblique view, with its grade and evidence](figures/twin_viewer.jpg)

*The twin viewer (`#/twin/<id>`) with the demo twin, which is one of the bench captures. It shows the photoreal rendering in the left oblique view, and the grade with the facts that decided it.*

## 1. What the goal means here

**High precision** means metric geometry with a stated error. The error is checked against things the reconstruction
never used: photographs held out from it, and a second printed length.

**AAA quality** is the games industry's term for production-grade assets. Here it means a deliverable that a
real-time engine or a clinical viewer can use as it is:

- one clean, fixed topology with a UV layout;
- levels of detail with normal maps baked from the full surface;
- physically based materials: delit albedo, occlusion-roughness-metal texture, the glTF specular and IOR extensions,
  and a skin scattering profile;
- glTF 2.0 in metres for viewing, and PLY in millimetres for measurement.

The two goals pull apart in one place: texture can make a wrong surface look right. So the order is fixed. First
measure the surface and say how well it is measured. Only then make it beautiful, without touching the measurement.

## 2. Principles

1. **Measured first, beautiful second.** The surface is a measurement with an error bar. Appearance is baked onto it
   afterwards and never moves a vertex.
2. **Every vertex says where it came from.** A vertex is *measured* where the photographs agree on it, and
   *inferred* where the template carried it from measured neighbours. Each also has a confidence from 0 to 1. The
   viewer shows both, and the grade counts them.
3. **Capture is the product.** A guided protocol, a printed kit, live checks on every shot and three hold-out
   photographs do more for accuracy than any later stage. No algorithm recovers what was never photographed.
4. **One topology for every twin.** Vertex *i* is the same anatomical point on every twin. Before-and-after and
   left-and-right comparisons therefore need no registration step to argue about.
5. **Judge on what was not used.** The hold-outs, the check strip and, on the bench, the ground truth never shape
   the twin. The grade follows fixed limits, and missing evidence fails a limit.
6. **Licence-clean by default.** The default stack is BSD, Apache-2.0 and MIT: COLMAP, OpenCV, MediaPipe, NumPy and
   SciPy. GPL, AGPL and non-commercial projects may only ever be adapters, and none is installed.
7. **Private by construction.** Everything runs on the clinic's own CPU. The manifest has no field for a name, a
   place or a device serial, and it refuses unknown keys. The browser re-encodes every photograph, which leaves its
   EXIF behind, and the server refuses a frame that still carries EXIF. Consent is part of the capture.
8. **Reproducible.** Every frame and every file carries a SHA-256. Stage results are cached and can be resumed, and
   the bench is seeded.

## 3. What the 24 projects contribute

The guide reviews phone apps, photogrammetry, face capture, avatars, neural reconstruction and developer tools. The
licences below are as the guide states them.

| # | Project | What it does | Licence | What this design takes | Status |
|---|---|---|---|---|---|
| 1 | Scaniverse Classic | On-device phone scan to mesh or splat | Closed app | Keep faces on the device or site; GLB for exchange | Not used |
| 2 | RealityScan Mobile | Guided capture with live coverage; cloud processing | Closed app, cloud terms | Coverage guidance: the shot plan and per-shot checks | Not used: faces would leave the site |
| 3 | KIRI Engine | Photos to textured mesh in the cloud | Closed service | The mannequin study: exports needed rescaling, so scale is measured and verified | Not used |
| 4 | Heges | TrueDepth or LiDAR scanner | Closed app | "Measure actual error independently" | Not used; a future depth input |
| 5 | Meshroom + AliceVision | Node-graph photogrammetry | MPL-2.0 (dependencies differ) | Separate stages whose cached results can be inspected | Design reference |
| 6 | COLMAP | Structure from motion and multi-view stereo | BSD | Camera poses: SIFT, exhaustive matching, incremental mapping, one shared camera; hold-outs registered afterwards | **Used** (pycolmap) |
| 7 | OpenMVS | Densify, mesh, refine and texture | AGPL-3.0 | Photometric refinement of a mesh, rebuilt here on the template | Adapter candidate, out of process; not built |
| 8 | Apple Object Capture | Guided capture and local reconstruction | Apple SDK | Coverage feedback during capture | Not used: Apple devices only |
| 9 | UVFaceFusion | Fixed-topology face from 16 frames | GPLv3; Pixel3DMM CC BY-NC; VGGT weights separate | Fixed topology; replace blurred frames with sharp ones | Not used (licences); benchmark reference |
| 10 | STFR | Phone video to mesh on a shared topology with UV texture | GPLv3; Wrap, FLAME and 2DGS terms | Register to one topology, then bake UV textures | Not used: GPL, GPU (about 21 min for 80 frames on an RTX 3090) |
| 11 | MV-HRN | Face fitting from a few views | Apache-2.0; Basel Face Model assets | A coarse multi-view fit as a starting shape | Not used: BFM terms; landmarks and SfM points seed the fit instead |
| 12 | StandardCyborgCocoa | TrueDepth depth fusion SDK | Varies by directory | Close-range depth fusion | Not used; a future depth input |
| 13 | UP2You | Clothed full-body avatar | MIT code; weights separate | — | Out of scope |
| 14 | Vid2Avatar | Body avatar from video | SMPL terms | — | Out of scope |
| 15 | Pixal3D | Generated object from a few photos | MIT | "Mark surfaces the model had to infer": provenance | Not used: generated geometry is never measured geometry |
| 16 | Hunyuan3D-2mv | Generated mesh from labelled views | Tencent Hunyuan Community License | Same lesson as Pixal3D | Not used |
| 17 | MILo | Mesh-in-the-loop Gaussian splatting | Parts under the Gaussian-Splatting licence | — | Reference only (DTU Chamfer 0.68) |
| 18 | Neuralangelo | Neural surface reconstruction | NVIDIA, non-commercial | An offline geometry reference | Reference only (DTU 0.61, over 12 h) |
| 19 | 2D Gaussian Splatting | Surfels with mesh extraction | Commercial use restricted | — | Reference only (DTU 0.80) |
| 20 | Nerfstudio Splatfacto | Splats for walk-around viewing | Apache-2.0 | Viewing, never measurement | Adapter candidate; not built |
| 21 | VGGT | Poses, depth and points in one pass | Default and VGGT-1B-Commercial weights differ | Starting poses when SIFT fails | Adapter candidate (commercial weights); not built |
| 22 | MapAnything | Poses and depth, using intrinsics if given | Apache weights offered | Use a phone's own intrinsics and poses | Adapter candidate; not built |
| 23 | Depth Anything 3 | Multi-view depth and poses | Base and Small Apache-2.0; Large and Giant CC BY-NC | Coverage preview while capturing | Adapter candidate (Base or Small); not built |
| 24 | OOOSplat | Desktop splat app (FFmpeg, COLMAP, Brush) | Apache-2.0 | — | Not used |

None of the face methods could be the core, for two reasons. The ones that fit a fixed topology from a few frames
are GPL or depend on non-commercial weights. And their published errors are measured after a similarity transform
and a rigid registration, which hides exactly the scale error that a clinical measurement must not have. The design
therefore keeps COLMAP's geometry, a permissive template (MediaPipe's canonical face) and its own photometric
refinement. The rest of the guide's projects remain references or candidate adapters (section 9).

The guide's capture and evaluation advice is adopted almost word for word:

| The guide | Here |
|---|---|
| Three passes at low, middle and high angles; at least 70 % overlap; one lens; diffuse light | Protocol `face-rings-v1`: three rings (pitch −16°, +4°, +24°), 12 shots each from ear to ear in steps of about 14°, one lens, no flash |
| Faces: steady expression, hair aside, consent, local processing | Subject instructions, a consent step, reconstruction on the site's CPU |
| Hold back a front, an oblique and a side view | Three hold-outs, never used to build; each is rendered against, measured by parallax and graded |
| Calibrate with one known length and verify with another | The ChArUco card sets the scale; a separate check strip, two markers 120 mm apart, verifies it |
| Capture three times and compare key regions | `python -m plasticraft.twin compare`: surface and per-vertex spread, regions, clinical distances |
| Mannequin study: two apps' exports needed rescaling | Scale is measured in every capture and reported with its error |

One choice departs from the guide's face protocol. The guide follows UVFaceFusion: 1080p video from 0.8–1.5 m,
16 frames. That suits a fitted face at about a millimetre. Photometric refinement needs pixels on the skin, though.
At 0.55 m a phone's 12-megapixel stills give about 0.2 mm per pixel, against about 0.9 mm for 1080p video at 1.2 m.
Stills also avoid video compression and rolling-shutter motion. The protocol therefore takes stills at 0.45–0.7 m.

## 4. Capture

### Protocol and kit

`GET /v1/twins/protocol` serves the protocol, `face-rings-v1`, and the capture page follows it.

- **Subject.** Seated, head upright and still, eyes closed or fixed on one point, neutral expression, hair off the
  forehead and ears, no glasses. Even, diffuse light and no flash.
- **Kit placement.** The scale card on the chest below the chin, facing forward and up; the check strip on the
  shoulder.
- **Rings.** The camera stays 0.45–0.7 m from the face and takes three rings of 12 shots each, ear to ear (yaw −78°
  to +78°):

  | Ring | Camera | Pitch |
  |---|---|---|
  | Low | At chin height, tilted up | −16° |
  | Level | At eye height | +4° |
  | High | Above the forehead, tilted down | +24° |

- **Hold-outs.** Three more photographs: front (straight on, eye height), oblique (about 40°, slightly below eye
  height) and side (about 75°, eye height). They check the twin and never build it.
- **Repeats.** For measurement, capture three times in one visit. The spread between the twins is reported.

The kit is one A4 vector sheet, printed at 100 %, with three items:

- **The ChArUco scale card:** 7 × 5 squares of 15 mm, 11 mm markers, dictionary `DICT_4X4_50`.
- **The check strip:** ArUco markers 40 and 41, 20 mm wide, centres 120 mm apart, on a 36 × 160 mm card of its own.
- **A 100 mm rule** for checking the print with a ruler.

`tools/twin_kit.py` draws the patterns with OpenCV's own generator. Every module is a whole number of pixels, and the
generator's output is traced into one filled path in millimetres, so the sheet is exact at any printer resolution.

The card sets the scale and the world frame, and a target cannot check itself. The strip is a second length
elsewhere in the scene, used only to verify the first. It catches errors in how the scale was measured: a bent
card, a misdetected corner, drift across the scene. It cannot catch a sheet printed at the wrong size, because the
card and the strip would shrink together. That is what the ruler check on the 100 mm rule is for.

### The capture page

The capture page (`#/capture/<case>`, for surgeons and follow-up staff) has four steps:

1. **Consent.** Who recorded it (the signed-in clinician) and for which uses. Reconstruction is required; keeping
   the photographs in the case record, research and teaching are optional.
2. **Kit.** Print the sheet and confirm the 100 mm rule.
3. **Photographs.** Either the camera with the shot plan (ring, angle, what to say to the patient) or an import from
   the phone's gallery. Each frame is checked on arrival against the server's own measures:
   - sharpness against the whole set's median;
   - too dark, too bright, or clipped;
   - the frame size.
   Flagged shots are retaken or skipped.
4. **Upload.** Each photograph is re-encoded at no more than 4032 px (JPEG quality 0.92), which drops its EXIF, and
   hashed with SHA-256. The manifest goes first, then the frames, three at a time. The server checks every digest
   and size, and refuses any frame with EXIF.

**Reconstruct** then queues the job. The page follows its stage and, at the end, its grade.

### Consent, privacy and access

- **Consent.** The consent record must include reconstruction. For a real subject, it must name who recorded it,
  which must be the uploader, and when. Synthetic consent is accepted only in demo mode.
- **The manifest.** It refuses unknown keys at every level. Frame names are plain (`[A-Za-z0-9][A-Za-z0-9_.-]*.jpg`).
  Every frame carries a digest, all frames have one size, sides are 960–8192 px, and a frame is at most 25 MiB.
  `contracts/capture.schema.json` states the same rules, and `demo/test_twin.py` checks that the schema and the server
  agree on 22 variants.
- **Who may do what.**
  - Capturing, uploading and reconstructing are for the clinical roles.
  - Viewing is for anyone who may see the case, except that researchers without access to originals see only
    synthetic twins.
  - Only surgeons erase. Erasing removes the capture and the twin from disk.
  - Every creation, reconstruction, report or model download, and erasure is audited.
- **Processing.** Faces never leave the site: nothing calls a third-party service, and the single model file
  (MediaPipe's face landmarker, Apache-2.0) is fetched once and checked against its pinned SHA-256.

## 5. Reconstruction

```text
capture/manifest.json + frames
  → qc → kit → sfm → scale → landmarks → fit → refine → bake → qa → export
  → twin.glb, twin_lod1.glb, twin_lod2.glb, twin.ply, twin.json, textures/, qa/
```

| Stage | What it does | The choice that matters |
|---|---|---|
| `qc` | Sharpness, exposure and clipping per frame | Sharpness is a ratio across scales, judged against the capture's own median. A soft or clipped frame still helps the camera poses, but it is kept out of the surface and the skin |
| `kit` | Finds the card and the strip in every frame; a focal-length prior | The card doubles as a calibration target: Zhang's method on its views fixes the focal length |
| `sfm` | COLMAP through pycolmap: SIFT, exhaustive matching, incremental mapping | One shared `SIMPLE_RADIAL` camera, seeded with the card's focal length. Hold-outs are localised afterwards and never shape the model |
| `scale` | Metric scale and the world frame | The card's corners are triangulated and matched to the printed board (Umeyama). A bootstrap over frames gives the uncertainty, and the strip verifies the result |
| `landmarks` | MediaPipe's 478 points in every frame, triangulated | Two passes: the rigid pose points first, then each landmark only from frames that see it (within 70°, not hidden by the placed template) |
| `fit` | Places the template on the landmarks and the sparse points | A similarity, then a smooth non-rigid fit. The face outline is down-weighted, because the landmark model guesses it from the silhouette (biased by 3–9 mm on the bench) |
| `refine` | Moves every vertex along its normal to where the photographs agree | Quadric patches, coarse to fine, confidence-weighted smoothing (5.4) |
| `bake` | Appearance in the UV layout | Per-frame gains, a two-band blend that resists glints, cautious delighting (5.6) |
| `qa` | Hold-outs, parallax depth, landmarks, the strip, the bench's truth, the grade | Section 6 |
| `export` | GLB in three levels of detail, PLY, the report | Section 5.7 |

Each stage's result is cached under `work/stages/` together with its time. A re-run resumes where the last one
stopped, and recomputing a stage invalidates the stages after it.

### 5.1 Frame quality

Sharpness is the variance of the Laplacian at half resolution over its variance at quarter resolution. Blur removes
fine detail before coarse detail, so the ratio falls with blur, while the amount of texture in the frame (a
cluttered wall behind a bald profile) largely cancels out. A frame is *soft* below 0.6 times the median over all its
capture's frames, hold-outs included. What counts as sharp depends on the phone, so the capture is its own
reference. Frames are flagged *dark* below a mean grey of 45, *bright* above 215, and *clipped* when more than 2 % of
pixels are saturated.

The browser applies the same measures to the same whole-set median before upload, so a capture flags the same frames
on the phone and on the server. On the bench, both flagged frames 22 and 36 of the first handheld capture.

### 5.2 Cameras, scale and the check

The camera model is COLMAP's `SIMPLE_RADIAL`: one focal length, the principal point and one radial term. Pixel
centres are at +0.5, and poses map world to camera with OpenCV's axes. The card's focal length seeds bundle
adjustment, which also estimates the distortion: the card is small in the frame, but features cover the whole
image.

The card's corners, triangulated from every frame that sees them, are matched to the printed board. That match gives
millimetres and a world frame. Re-estimating the scale from frames resampled with replacement gives its spread,
0.003–0.005 mm per 100 mm on the bench. The strip's length, measured in the twin's frame, came out within
0.02–0.10 mm of its 120 mm.

### 5.3 Template and fit

The template is MediaPipe's canonical face mesh (Apache-2.0), extracted from the landmarker bundle by
`tools/twin_canonical_face.py`. It has 468 vertices and 898 triangles, with UVs.

Loop subdivision makes it dense:

| Level | Vertices | Triangles | Role |
|---|---|---|---|
| 1 | 1,833 | 3,592 | Lowest level of detail |
| 2 | 7,257 | 14,368 | Middle level of detail |
| 3 | 28,881 | 57,472 | The measured surface, vertices about 0.9 mm apart |

Subdivision keeps the original vertices and their UVs, so vertex *i* < 468 is landmark *i* at every level. Seven
regions are defined once on the template: nose, eyes, lips, chin, forehead, cheeks and other.

The fit's unknowns are the displacements of the placed template's vertices. Three quadratic terms act on them:

- inner-face landmarks;
- the SfM points on the face, point-to-plane with a robust weight, re-matched to the surface each iteration;
- the squared Laplacian of the displacement.

Each iteration is therefore one sparse solve. The fitted surface is as good as the landmarks, about 2.6 mm RMS on
the inner face. Precision comes in the next stage.

### 5.4 Photometric refinement: the precision step

For each vertex, the most frontal frame that sees it (within 60°) is the reference, and up to six other frames that
see it (within 65°) are witnesses. A 7 × 7 patch, about 1.5 pixels apart in the reference, is slid along the
vertex's normal. At each offset the patch is projected into every frame, and the witnesses' normalised
cross-correlation with the reference is averaged, dropping the worst (an occluding nostril, a glint). The best offset
is refined by a parabola through its neighbours. Its confidence (how high and how distinct the peak is) weights a
smoothing solve, `(C + λ LᵀL) d = C δ`, so vertices on textureless skin take their neighbours' motion instead of
noise. The green channel is used, because skin texture is sharpest there; red is softened by subsurface scattering.
Visibility is a z-buffer of the current surface, recomputed every pass.

| Pass | Image scale | Search | Step | Smoothing λ |
|---|---|---|---|---|
| 1 | ¼ | ±4 mm | 0.5 mm | 30 |
| 2 | ¼ | ±2 mm | 0.25 mm | 10 |
| 3 | ½ | ±1 mm | 0.125 mm | 3 |
| 4 | 1 | ±0.5 mm | 0.0625 mm | 3 |
| 5 | 1 | ±0.25 mm | 0.03125 mm | 3 |

**Finding: a flat patch sinks into a curved nose.** In the first version, the patch lay in the vertex's tangent
plane. At the coarse passes a patch spans ±6 mm, about the nasal tip's radius of curvature, and a flat patch on the
tip correlates best when pushed into the skin. The tip ended about 1.5 mm inside the true surface, *with full
confidence*. Across the four captures, the nose's 90th-percentile error was 1.1–1.4 mm, and the nasal bridge length
(n–prn) came out 1.4–1.6 mm short. That is a systematic, confident error, the worst kind for planning a rhinoplasty.

Each pass now fits every vertex's second fundamental form, `z = a u² + 2b uv + c v²` in its tangent frame, to the
neighbours within six rings, and samples the patch on that quadric. With this change:

- the nose's 90th percentile is 0.52–0.66 mm;
- n–prn is within +0.01 to +0.14 mm;
- tip projection (sn–prn) is within ±0.07 mm.

`demo/test_twin.py` checks the quadric fit on a sphere cap.

### 5.5 Confidence and provenance

The last pass gives every vertex its evidence, the product of four terms:

- how high the correlation peak is: `clip((peak − 0.4) / 0.4, 0, 1)`;
- how distinct it is;
- how much texture the patch has;
- how many witnesses saw it.

A peak on the edge of the search range moves nothing in that pass, since the true peak may lie beyond it.

**Finding: judge a neighbourhood, not a vertex.** In the last pass (±0.25 mm, about half a pixel of parallax),
19–28 % of the vertices peak on the edge, mostly at random. Judged one by one, these vertices speckled the confidence
map with hundreds of small "inferred" islands, yet the bench measured them as accurate as their neighbours. The
surface is decided at the scale of a neighbourhood: each vertex sits on a quadric fitted over six rings, and the
smoothing couples neighbours. So the confidence is read at that scale too:

1. the edge test is decided by majority over the vertex's two-ring;
2. the evidence is averaged over the two-ring;
3. a vertex is *measured* where that mean exceeds one half.

The table compares the two rules on the pipeline's own last pass, against truth, on the four captures.

| On four captures | Each vertex alone (cut at 0.2) | Two-ring rule (cut at 0.5) |
|---|---|---|
| Rank correlation of confidence with true accuracy (Spearman) | 0.34–0.40 | 0.40–0.48 |
| Surface measured | 70–80 % | 71–81 % |
| Error of measured vertices: 90th percentile | 0.17–0.22 mm | 0.16–0.20 mm |
| Error of measured vertices: 99th percentile | 0.85–0.99 mm | 0.46–0.60 mm |
| Inferred islands of ten vertices or fewer | 441–843 | 12–16 |

The rule is better on every row: a little more surface counts as measured, with a much tighter tail and a clean map.
The rule is `refine.neighbourhood_confidence`, and `demo/test_twin.py` checks it on the template. The cut at one half
was chosen on this bench, which has one subject. Real captures should choose it again, against reference scans
(section 9).

![The demo twin's confidence under each rule, side by side, from the same camera](figures/twin_confidence_rule.jpg)

*Confidence on the demo twin under each rule, from white (0: inferred only) to dark blue (1: the photographs agree sharply). The surface is the same in both; only the rule differs.*

### 5.6 Appearance

Appearance is baked into the template's UV layout at 2048 × 2048 in five steps.

1. **Gains.** Phones drift in exposure and white balance, so each frame gets an RGB gain, solved by least squares
   over texels that several frames see. On the bench the gains spanned 0.83–1.21.
2. **Two-band blend.** Low frequencies combine every frame that sees a texel, favouring frontal, near and sharp views
   away from the frame's edge. The combination is a power mean with exponent −3, which leans towards the darker
   samples, so a glint seen in one or two frames barely moves it. High frequencies come from the single best frame
   that does not show a glint there, so pores stay sharp and nothing ghosts.
3. **Delighting, cautiously.** Ambient plus one directional term (first-order spherical harmonics) is fitted against
   the twin's normals and divided out. The correction is held within 0.7–1.4. That removes the key light's broad
   gradient without inventing colour in creases. Cast shadows and occlusion stay in the albedo, and the report says
   so.
4. **Maps.**
   - Ambient occlusion from the twin itself, from depth maps rendered from 64 directions.
   - Tangent-space normal maps that carry the full surface onto the lower levels of detail.
   - Roughness and specular as regional skin priors. These are not measured, and the report and the material's
     extras say so.
5. **Viewing.** The viewer's *photoreal* display renders the albedo under studio light, with pre-integrated skin
   scattering. *As photographed* shows the blended photographs unlit, and *shape* shows clay, for judging the
   surface alone.

### 5.7 Files

| File | Contents |
|---|---|
| `twin.glb` | Level 3 in metres, in the face's frame: +y up, +z out of the face, +x to the subject's left. Base colour (the delit albedo, sRGB JPEG), an ORM texture, `KHR_materials_specular`, `KHR_materials_ior` (1.4), and the skin's scattering profile in the material's extras (mean free path 3.67, 1.37 and 0.68 mm for red, green and blue). Custom vertex attributes `_CONFIDENCE`, `_PROVENANCE` and `_REGION`, which other viewers ignore |
| `twin_lod1.glb`, `twin_lod2.glb` | Levels 2 and 1, each with a normal map baked from level 3 |
| `twin.ply` | Level 3 in millimetres: normals, albedo colour, confidence, provenance, region |
| `twin.json` | The report (`plasticraft.twin/1`): grade, evidence, provenance, timings, software versions, and a SHA-256 for every file |
| `textures/`, `qa/` | Albedo, the observed blend, ORM; one evidence panel per hold-out |

## 6. Verification and grade

### Hold-out photographs

COLMAP localises each hold-out against the finished model, without changing the model. The twin, with its observed
texture, is rendered into the hold-out camera and compared with the photograph in two ways:

- **SSIM** over the face: 0.94–0.96 on the bench.
- **Colour difference**, after correcting for the hold-out's own exposure. On one oblique hold-out the raw difference
  was 12.3 grey levels and the corrected one 1.9. The raw difference was the exposure, not the twin.

![The demo twin's oblique hold-out: photograph, twin, colour difference and parallax depth, with its numbers](figures/twin_holdout_oblique.jpg)

*The demo twin's oblique hold-out, as the viewer shows it. From the left:*

- *the photograph;*
- *the twin rendered into the photograph's camera;*
- *their colour difference after the exposure correction, black where they agree;*
- *the parallax depth error (next section). It is light grey near zero, red where the twin stands proud of the photographed surface and blue where it lies behind it, saturating at 1 mm. Where the test has no parallax or texture to work with, the darkened photograph shows through.*

### Parallax depth

The hold-outs are also used to measure depth. This is the test that measures the surface itself, on views the
reconstruction never used:

1. Pick capture frames about 25° from the hold-out (between 12° and 40°).
2. Warp each of them into the hold-out camera through the twin's surface: a hold-out pixel goes to a surface point,
   and the surface point to a source pixel.
3. Suppose the true surface lies δ mm further along the hold-out ray. Then the photograph shows, at pixel *p*, what
   the warp shows at *p* + *e*δ. Here *e* is the source's epipolar motion per millimetre of depth, carried back
   through the warp: hold-out pixels per mm.
4. Compute dense optical flow (DIS) from the photograph to the warp. Projected on *e*, it gives δ per pixel.
5. The flow across *e*, which no depth error can cause, gives the test's own noise floor.

A pixel counts only if it has enough parallax (|*e*| ≥ 0.5 px/mm), texture, consistent flow in both directions, and
an unoccluded source. The output for each hold-out is the median and 90th percentile of |δ| over the face, the
signed offset along the normal, statistics per region, and an image for the evidence panel. On the bench the noise
floor was 0.04–0.05 mm, the median depth error 0.04–0.07 mm, and 72–97 % of face pixels were covered.

**Is the gate right?** Over 72 region–view pairs from the four twins, the gate's 90th percentile per region was
compared with the true one over the same pixels. The correlation is r = 0.876, and the median ratio of gate to truth
is 0.92. It ranked the lips worst where the truth did. In places it under-reads by up to a factor of two: side-view
lips 0.72 against 1.49 mm, and an oblique nose 0.28 against 0.51 mm. The likely cause is that dense flow averages
over its patches where the error changes within a few pixels. The gate is therefore a good ranking and a fair
typical value, but not an upper bound. The limits below allow for that.

### Landmarks and the check strip

- **Landmarks.** MediaPipe's landmarks, found in each hold-out, are compared with the twin's landmark vertices
  projected there: a median of 1.9–2.4 mm on the bench. The detector's own noise is about 2 mm, so this only guards
  against a gross misfit.
- **The check strip.** Its length, measured in the twin's metric frame, is compared with 120 mm.

### The grade

| Fact | Grade A (measurement) | Grade B (planning) |
|---|---|---|
| Check strip error | ≤ 0.5 mm | ≤ 1.0 mm |
| Hold-out depth error, median over hold-outs | ≤ 0.5 mm | ≤ 1.0 mm |
| Worst graded region (nose, eyes, lips, chin) at its worst hold-out, 90th percentile | ≤ 1.0 mm | ≤ 2.0 mm |
| Hold-out SSIM, median | ≥ 0.80 | ≥ 0.70 |
| Hold-out landmark distance, median | ≤ 3.0 mm | ≤ 4.0 mm |
| Surface measured | ≥ 60 % | ≥ 40 % |
| Capture frames with a camera pose | ≥ 90 % | ≥ 75 % |

Everything else is grade C, for viewing only.

- **Missing evidence fails a limit.** For example, a graded region that no hold-out measured fails it.
- **Facts are rounded** to four decimals before they are judged, so a reader re-checking the report agrees with it.
- **The limits travel with the report**, together with the list of facts judged "at least", so a report stays
  readable if the policy changes later. `contracts/verify.py` (C32 and C33) and `demo/test_twin.py` pin them.
- **The viewer acts on the grade.** It states the grade's meaning, and it refuses to measure on a grade C twin.

### Repeatability

`python -m plasticraft.twin compare TWIN TWIN [TWIN …]` reads repeat twins of one face. It aligns them rigidly (no
scaling: size is part of what is compared) to their mean shape, on vertices that every twin measured, away from the
border. It reports:

- the surface distance between every pair;
- each vertex's RMS distance from its mean position, which also counts a point sliding along the surface;
- the same per region;
- every clinical distance with its SD and range;
- the spread of size.

## 7. Results on the bench

### The bench

`python -m plasticraft.twin.bench` renders the public head scan (*Infinite, 3D Head Scan* by Lee Perry-Smith, CC BY
3.0) in headless Chromium, with the 3D studio's skin. The camera follows `face-rings-v1` with jitter.

A phone's image pipeline is then applied, with every parameter drawn from a seed and recorded:

- lens distortion;
- optical softness and the odd shaken frame;
- exposure and white-balance drift;
- shot and read noise in linear light;
- sharpening;
- JPEG.

The tripod scenario has less blur, no shaken frames, and less drift and noise. Frames are 1512 × 2016 px with a
focal length of about 2,600 px, so a pixel covers about 0.2 mm at 0.55 m, as a 12-megapixel still does.

The reconstruction reads only `capture/`, and the evaluation reads `truth/`. Errors are measured in the scale card's
frame with nothing fitted, so scale and placement errors are part of every number.

### Accuracy

| | Handheld 1 | Handheld 2 | Handheld 3 | Tripod |
|---|---|---|---|---|
| Surface error: median / 90th / 95th percentile (mm) | 0.079 / 0.56 / 0.92 | 0.079 / 0.59 / 0.95 | 0.079 / 0.53 / 0.89 | 0.066 / 0.49 / 0.88 |
| F-score at 0.5 / 1 / 2 mm | 0.887 / 0.957 / 0.995 | 0.880 / 0.954 / 0.994 | 0.894 / 0.962 / 0.997 | 0.902 / 0.959 / 0.996 |
| Chamfer distance, symmetric mean (mm) | 0.540 | 0.547 | 0.530 | 0.520 |
| Size error (similarity needed to match truth) | −0.042 % | −0.049 % | −0.026 % | +0.002 % |
| Surface measured | 73.4 % | 71.1 % | 74.4 % | 81.1 % |
| Measured vertices: median / 90th / 95th (mm) | 0.061 / 0.20 / 0.30 | 0.057 / 0.19 / 0.28 | 0.059 / 0.20 / 0.28 | 0.053 / 0.16 / 0.23 |
| Inferred vertices: median / 90th (mm) | 0.33 / 1.30 | 0.35 / 1.31 | 0.34 / 1.21 | 0.48 / 1.37 |
| 90th percentile by region: nose / eyes / lips / chin / cheeks / forehead (mm) | 0.66 / 0.50 / 1.34 / 0.12 / 0.14 / 0.44 | 0.58 / 0.54 / 1.38 / 0.12 / 0.14 / 0.50 | 0.52 / 0.50 / 1.20 / 0.12 / 0.16 / 0.53 | 0.53 / 0.45 / 1.20 / 0.12 / 0.11 / 0.39 |
| Nasal bridge length n–prn / tip projection sn–prn, error (mm) | +0.03 / +0.07 | +0.09 / +0.02 | +0.01 / −0.07 | +0.14 / −0.01 |
| Largest error of the eight clinical distances (mm) | 0.31 | 0.33 | 0.32 | 0.27 |
| Check strip error over 120 mm (mm) | 0.019 | 0.092 | 0.099 | 0.031 |
| Hold-out depth, median / worst graded region, 90th percentile (mm) | 0.059 / 0.36 (eyes) | 0.066 / 0.72 (lips) | 0.055 / 0.85 (lips) | 0.041 / 0.28 (eyes) |
| Hold-out SSIM, median | 0.941 | 0.952 | 0.954 | 0.958 |
| Grade | A | A | A | A |

The *measured* vertices hold the precision: a 90th percentile of 0.16–0.20 mm. The *inferred* vertices carry the
template between measured regions, and their error is several times larger. That is why the viewer shows provenance
and why the grade counts it.

For each clinical distance, the truth is taken between the points on the true surface closest to the twin's
landmark vertices. So it checks the surface along the distance, not where the landmark sits on it. The vertex
spread in the repeatability report covers sliding.

### Repeatability

The four twins of the one head were compared as repeat captures. The rigid alignment used 17,381 vertices
measured in all four.

| | Spread |
|---|---|
| Surface distance between twins, median of the six pairs' medians | 0.13 mm |
| Vertex spread (RMS from the mean position): median / 90th / 95th | 0.25 / 0.45 / 0.53 mm |
| Vertex spread by region, median: nose / eyes / lips / chin | 0.26 / 0.33 / 0.27 / 0.14 mm |
| Clinical distances, SD over the four twins | 0.05–0.35 mm (n–prn 0.25, sn–prn 0.29, al–al 0.21) |
| Size, spread against the mean shape | 0.19 % |

The size spread is larger than the true size errors (−0.049 % to +0.002 %), because it is fitted on shape that
differs slightly between twins.

Clinical distances vary more between repeat twins (SD up to 0.35 mm) than their error against the true surface
suggests. Their landmark vertices slide along the surface, and that sliding does not count as surface error. The SD
from repeat captures is the figure to quote with a measurement.

### Against published numbers

The guide's face table reports mean Chamfer distances with 16 views on H3DS and NeRSemble:

| Method | H3DS | NeRSemble |
|---|---|---|
| UVFaceFusion | 1.12 mm | 0.91 mm |
| VGGTFace | 1.18 mm | 0.98 mm |
| HRN | 1.46 mm | 1.49 mm |

Those errors are measured after a similarity transform and a rigid registration. The bench's twins reach 0.52–0.55
mm with no alignment at all, but the numbers are not comparable:

- the bench's subject is synthetic, rigid and rendered;
- the capture has 36 views, not 16;
- the stills are taken closer.

All the comparison says is that, on clean data, the method is not what limits accuracy. Real captures will be worse
(section 8).

### Time

On a 4-core machine with 15 GB of memory, two twins at a time with two threads each, a twin takes 4.2–4.4 minutes:

| Stage | Time |
|---|---|
| Structure from motion | 46–54 s |
| Scale | 17–19 s |
| Landmarks | 15–16 s |
| Fit | 5 s |
| Refinement | 96–100 s |
| Bake | 54–58 s |
| QA and export | 14 s |

Four twins at once ran out of memory. For comparison, the guide quotes about 21 minutes for STFR with 80 frames on an
RTX 3090.

## 8. Limitations

1. **The bench is synthetic and has one subject.** It is a rigid head, rendered. It has no sway, breathing, blinks,
   expression changes or hair. It lacks the variety of real skin, and the phone's own computational photography:
   multi-frame HDR, local tone mapping, noise reduction, beauty filters. All of these matter, and errors on real
   captures will be larger.
2. **The head must not move relative to the card.** The card is on the chest. If the head turns relative to the
   torso during the minute of capture, the scene is not rigid, and the bench cannot show what that does. A
   headrest, a shorter capture, or a pose estimated per frame from the face itself would address it.
3. **The template has limits.** Its mouth and nostrils are closed, so the inner nostrils, the mouth and the eyes
   themselves are not measured. Ears and the back of the head are outside it.
4. **The lips are the weakest region.** Their 90th percentile is 1.2–1.4 mm, mostly on inferred vertices: the
   vermilion has little texture, and the template's lip line carries it. The forehead's border with the hairline is
   inferred too.
5. **The parallax gate under-reads** by up to a factor of two in places, and it can only judge textured pixels with
   parallax (section 6).
6. **Some biases are systematic.** On all four twins, alar width (al–al) is 0.22–0.32 mm too wide and lower face
   height (sn–gn) 0.24–0.31 mm too long. With one subject, the cause is not settled. The most prominent nasal point
   lands 1.6–2.3 mm from the true pronasale, sliding over the tip's dome even though the surface there is accurate.
   Point landmarks on a twin need definitions that do not hinge on one vertex.
7. **Scale depends on the print.** The strip cannot catch a sheet printed at the wrong size, so the 100 mm rule must
   be checked with a ruler. The card must also be flat: mount it on card stock.
8. **The camera is assumed to stay one camera.** At 0.45 m a phone's wide aperture leaves only a few centimetres in
   focus. Autofocus and image stabilisation also change the intrinsics a little from frame to frame, while the
   pipeline assumes a single camera.
9. **Time.** About 4 minutes of CPU per twin, at most two at a time on a 4-core, 15 GB machine.
10. **Not a medical device.** Nothing here establishes clinical accuracy or safety.

## 9. Adapters and the way to clinical use

**Adapters.** None of these is built. Each would run out of process, off by default, and be recorded in the
report's provenance:

| Use | Candidates |
|---|---|
| Starting poses when SIFT fails (little texture, few frames) | VGGT-1B-Commercial or MapAnything (Apache weights), written in COLMAP's format, then bundle adjustment as now |
| Dense geometry outside the template (ears, neck) | OpenMVS, after a licence review (AGPL-3.0) |
| Coverage preview while capturing | Depth Anything 3 Base or Small (Apache-2.0) |
| Walk-around viewing | Splatfacto (Apache-2.0), labelled as never for measurement |
| Depth as an extra input on phones with depth sensors | TrueDepth or LiDAR (StandardCyborgCocoa, Heges) |
| Research comparisons only | UVFaceFusion and STFR (GPLv3); Neuralangelo, 2DGS and MILo (non-commercial terms) |

**Before any clinical use:**

1. **Mannequin heads** with a structured-light or CT reference. Measure accuracy per region, scale and
   repeatability across phones and across the staff who capture.
2. **Consenting volunteers**, with reference scans from a clinical stereophotogrammetry system. Take three captures
   per visit, and compare clinical distances by Bland–Altman. Calibrate the parallax gate against the reference on
   real skin.
3. **Re-choose** the confidence cut and the grade limits on that data, and publish them with the version.
4. **Track failures:** frames left without a camera pose, cards not found, sway, retake rates and time.

## 10. Interfaces

| Endpoint | Purpose |
|---|---|
| `GET /v1/twins/protocol` | The protocol, the kit, the limits, the grades, and whether this server can reconstruct |
| `POST /v1/twins` | `{case_ref, manifest}` → the twin, and the frames still to upload |
| `PUT /v1/twins/{id}/frames/{file}` | One JPEG; its SHA-256 must match the manifest. 413 over 25 MiB, counted as the bytes arrive; 507 when the frame would leave the server's disk with less than 1 GiB free |
| `POST /v1/twins/{id}/reconstruct` | Queue the job; 501 when this server has no reconstruction toolchain |
| `GET /v1/twins[?case_ref=]` | Twins of the cases you can see |
| `GET /v1/twins/{id}` | State, stage, progress, grade |
| `GET /v1/twins/{id}/report` | `twin.json` |
| `GET /v1/twins/{id}/files/{path}` | `twin.glb`, `twin_lod1.glb`, `twin_lod2.glb`, `twin.ply`, `textures/…`, `qa/…` |
| `DELETE /v1/twins/{id}` | Erase the capture and the twin (surgeons) |

- **The API server needs none of the reconstruction packages.** Without them it still accepts, checks and keeps
  captures, and serves finished twins. A reconstruction request then gets 501, with the install line. The packages
  are in `deploy/requirements-twin.txt`: NumPy, SciPy, OpenCV (contrib), pycolmap and MediaPipe, hash-locked for
  CPython 3.12 on x86-64 Linux.
- **Contracts.** `contracts/capture.schema.json` and `contracts/twin.schema.json`, with checks C23–C34 in
  `contracts/verify.py`.
- **Tests.**
  - `demo/test_twin.py`: the contract against the server; and, with the toolchain, the camera model, the fixed
    topology, quadrics on a sphere, the neighbourhood confidence rule, frame QC, JPEG headers, model files and
    repeatability.
  - `demo/test_twin_api.py`: the API end to end, with a stand-in reconstruction.

## 11. Reproduce

```bash
pip install --require-hashes -r deploy/requirements-twin.txt
```

```bash
apt-get install libgl1 libglib2.0-0 libegl1 libgles2
```

```bash
python -m plasticraft.twin fetch-models
```

```bash
python -m plasticraft.twin.bench --out bench1 --seed 1 --scenario handheld
```

```bash
python -m plasticraft.twin run bench1/capture --out twin1 --truth bench1/truth
```

```bash
python -m plasticraft.twin compare twin1 twin2 twin3 --out compare.json
```

Rendering the bench needs Node with Playwright and Chromium. The other three captures used `--seed 2` and `--seed 3`,
and `--scenario tripod --seed 1`.
