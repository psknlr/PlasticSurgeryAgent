# Calibrated 3D face reconstruction from phone photographs

PlastiCraft estimates the visible facial surface from overlapping photographs of a still subject.
The calibrated workflow uses a printed scale card, a separate check strip and three independent views for
quality assessment. The output is a partial face mesh with a research report. It cannot show internal
anatomy, predict postoperative appearance or establish clinical accuracy.

For **ordinary photographs without a scale card**, use the [separate local preview](photo_preview.md).
It requires 3–12 views including the front and both obliques and produces a normalized GLB with
`extras.metric=false`. All geometry there is inferred. Unit extent has no physical interpretation.
That tool does not produce a grade, a measurement table or a calibrated twin.

[Current validation record](validation_zh.md) · [Two-dimensional nasal measurements](clinical_photo_safety.md) ·
[Historical synthetic results](#7-historical-synthetic-benchmark)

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

**Reading a report.** Start with the actual capture, software versions and validation views. A grade is a
screening result under this project's engineering criteria. Only grade A can unlock research chords, subject
to local support and integrity checks. B and C are for visual inspection. A valid export can still include
unobserved skin, unsupported landmarks and texture filled from neighbouring samples.

![Historical example of the viewer with a synthetic public reference head](figures/twin_viewer.jpg)

*The screenshot shows the earlier viewer. The seeded GLB retains its previous geometry. Reanalysis of a
saved report cannot rerun capture, pose estimation, surface refinement or the new contact checks.*

## 1. Output and interpretation

The full GLB has 28,881 vertices, 57,472 triangles, fixed UVs and physically based materials. Two reduced
meshes add normal maps baked from that surface. GLBs use metres and the full PLY uses millimetres. The
production-quality rendering goal includes skin scattering, lighting control, close-ups and predictable
export. These visual properties do not measure geometric fidelity.

The template omits hair, ears, the back of the head and the interiors of the nostrils, mouth and eyes.
A fixed topology gives comparable vertex identifiers across reconstructions. An identifier approximates a
landmark and can slide over the skin. Repeated acquisitions still need registration, a region-specific
comparison and independent anatomical references.

## 2. Interpretation of evidence

1. **Shape and appearance are separate.** Photometric support, confidence and colour coverage have
   separate fields. Baking appearance leaves the final positions unchanged.
2. **Keep validation views separate.** Capture views set the sharpness baseline, the scale fit, the
   template and the colours. Hold-out cameras are localized against the fitted model. The check strip's
   known length is excluded from scale fitting. The bench reference is used only for evaluation.
3. **Inspect local support.** A high overall grade cannot qualify a vertex that depends on inference.
   Confidence is a heuristic score in [0, 1]. It has no calibrated probability or millimetre interpretation.
4. **Keep sensitive files private.** Command-line reconstruction runs on the local CPU. The capture page
   uploads JPEGs to its configured server. Face meshes, textures, reports and validation panels remain
   identifiable even if all original metadata is removed.
5. **Reproduce from verified inputs.** The worker checks frame digests, binds caches to the capture and
   records software versions. The bundled synthetic assets and software entries reflect their original run.
   See section 11 for the current environment.

## 3. What the 24 projects contribute

The original survey, *Multi-view 3D reconstruction with a smartphone* (14 December 2026), covers phone apps,
photogrammetry, face capture, avatars, neural reconstruction and developer tools.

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

The calibrated workflow uses COLMAP, MediaPipe's canonical face and its own photometric refinement.
The table preserves the original survey of 24 projects. Licensing and benchmark entries describe that
historical survey. Check the exact code, model and data licences before adopting an adapter.

| The guide | Here |
|---|---|
| Three passes at low, middle and high angles; at least 70 % overlap; one lens; diffuse light | Protocol `face-rings-v1`: three rings (pitch −16°, +4°, +24°), 12 shots each from ear to ear in steps of about 14°, one lens, no flash |
| Faces: steady expression, hair aside, consent, local processing | Subject instructions, a consent step, reconstruction on the site's CPU |
| Hold back a front, an oblique and a side view | Three hold-outs, never used to build; each is rendered against, measured by parallax and graded |
| Calibrate with one known length and verify with another | The ChArUco card sets the scale; a separate check strip, two markers 120 mm apart, verifies it |
| Capture three times and compare key regions | `python -m plasticraft.twin compare` reports surface spread, vertex spread and jointly eligible chords |
| Mannequin study: two apps' exports needed rescaling | Scale is measured in every capture and reported with its error |

The implementation uses stills from one lens. The shorter working distance and high pixel density
help sample fine texture. Pixel pitch on the face depends on the actual camera and working distance.
It does not bound the reconstruction error.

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
generator's output is traced into vector paths in millimetres. Check the printed size independently.

The card sets the scale and the world frame, and a target cannot check itself. The strip is a second length
elsewhere in the scene, used only to verify the first. It catches errors in how the scale was measured: a bent
card, a misdetected corner, drift across the scene. It cannot catch a sheet printed at the wrong size, because the
card and the strip would shrink together. That is what the ruler check on the 100 mm rule is for.

### The capture page

In an appropriately configured private installation, surgeons and follow-up staff can open
`#/capture/<case>` for cases they can access. Confirm the consent scope, check the kit, collect or
import the photographs, then review their roles before upload. The browser re-encodes JPEGs at quality
0.92 with a maximum long side of 4,032 pixels. It checks the encoded image, computes its SHA-256, sends
the manifest first and uses up to three concurrent frame uploads.

Aim for 36 capture views plus three hold-outs. The manifest accepts at least 20 capture frames and at most
240 frames in total. Each hold-out label may occur at most once. A capture with fewer than three hold-outs
can be stored, but any resulting twin will be grade C. Passing intake does not guarantee a usable fit.

### Consent, privacy and access

| Operation | Behaviour |
|---|---|
| Shared gateway demo | The protocol returns `synthetic_only=true`. The page offers import of synthetic test renders and disables live personal capture. Real uploads are prohibited. The server checks the declaration and cannot prove the identity or origin of the pixels. Demo identities are shared. |
| Private capture | Consent must include `reconstruction`. For non-synthetic records the uploader must match `recorded_by` and supply a time-zone-aware `recorded_at`. Synthetic consent is accepted only in demo mode. Optional scopes include `case_record`, `research` and `teaching`. Recording a scope does not implement all institutional authorization checks. |
| Create, upload and queue | Requires surgeon or follow-up staff role and access to the case. An open clinical escalation on the case blocks these operations with HTTP 409. This check does not cancel a job already in flight. |
| List and read | Requires tenant and case access. Clinical roles can see eligible twins. Researchers can see synthetic twins only. Other roles, including patients and proxies, cannot use the twin endpoints to view the model. Reports and file responses request private, no-store caching. |
| Temporary processing | A non-synthetic capture without `case_record` requires an available worker. Its directory expires after one hour, including abandoned uploads. Queued and running jobs are exempt while active. On success the server removes source frames and the work cache, then starts a new one-hour window for the resulting identifiable files. |
| Retention and erasure | Synthetic and case-record captures have no automatic expiry under this policy. The API removes expired directories on startup and checks periodically while running. A surgeon may delete a twin outside queued/running states. Downloads, backups and audit records are separate. Local CLI files require separate cleanup. |
| Audit | The API records creation, queuing, report viewing, GLB and PLY retrieval and manual deletion. Avoid identifiers in capture IDs, filenames and free-text fields. |

File checks include allowed manifest keys, plain JPEG filenames, distinct names and digests, dimensions
matching one device profile, 960–8,192 pixels per side and a 25 MiB file limit. Both API and CLI validate
the digest, declared byte count when supplied, and the JPEG container through the end marker. EXIF,
comments, unrecognized application metadata and trailing bytes are rejected. Restricted JFIF, ICC and
Adobe segments can remain. The worker decodes image pixels again and checks their dimensions.

Keep the storage root private and outside the static web tree. Metadata controls, checksums and consent
fields cannot anonymize a face or enforce the handling of separately downloaded assets. An offline
installation needs the worker packages and verified model file staged in advance.

## 5. Reconstruction

```text
capture/manifest.json + frames
  → qc → kit → sfm → scale → landmarks → fit → refine → surface → bake → qa → export
  → twin.glb, twin_lod1.glb, twin_lod2.glb, twin.ply, twin.json, textures/, qa/
```

| Stage | What it does | The choice that matters |
|---|---|---|
| `qc` | Frame quality and near duplicates | Only fitting images contribute to the sharpness reference. Flagged frames stay out of photometry. |
| `kit` | Detects card and strip | Calibration from fitting views can provide a focal prior. If unavailable, use the generic prior and still require a triangulated scale card. |
| `sfm` | COLMAP via pycolmap, SIFT, exhaustive matching and incremental mapping | A shared `SIMPLE_RADIAL` camera, whose principal point is estimated once the frames are mapped (5.2). Hold-outs are localized separately. Matching runs in separate processes and every random draw has a fixed seed, so one capture gives the same cameras on every run ([one capture, one twin](#one-capture-one-twin)). |
| `scale` | Metric scale and world frame | Match triangulated corners to the printed board with a similarity transform. The independent strip length checks the result. |
| `landmarks` | MediaPipe face detections | Of 478 detector points, 468 correspond to the canonical template. Triangulate rigid pose points first, then use template visibility for the rest. |
| `fit` | Places the template on the landmarks and the sparse points | A similarity, then a smooth non-rigid fit. The face outline is down-weighted, because silhouette landmarks are uncertain (3–9 mm bias on the historical bench). `--hold-landmarks` settles where the vertices sit along the fitted surface (5.3; experimental) |
| `refine` | Moves every vertex along its normal to where the photographs agree | Quadric patches, coarse to fine at an image scale that follows the search step, search windows that follow a peak on their edge, confidence-weighted smoothing (5.4) |
| `surface` | Local orientation and contact checks | Bounded correction on inferred vertices, unresolved contacts excluded from measured provenance |
| `bake` | Appearance in the UV layout | Per-frame gains, a two-band blend that resists glints, cautious delighting (5.6) |
| `qa` | Hold-outs, parallax depth, landmarks, the strip, the bench's truth, the grade | Section 6 |
| `export` | GLB in three levels of detail, PLY, the report | Section 5.7 |

### Cache safety and repeat runs

`pipeline.Run` binds both output and work roots to the verified manifest via `.capture.sha256`.
Choose new directories for a different manifest or for legacy outputs without the binding. The default
CLI work directory is `OUT/_work`. Never import an untrusted stage cache. Its pickle files are private
worker data, and dependency stamps control reuse without authenticating an arbitrary pickle.

The worker combines the capture digest, installed worker package versions and the content of declared
stage dependencies in execution order. Before recomputing a stage it invalidates its own and later stamps
on disk. An explicit option such as `--refresh refine` repeats that stage and the following stages. QA and
export always run again so changing the truth data or output files cannot silently reuse a cached score.
The worker writes the final report by atomic replacement and disallows non-finite JSON numbers.

### One capture, one twin

Reconstructing a capture again gives the same twin to the last bit, at any thread count. On the bench a second
run of one capture, runs of two others with one and with two threads in place of four, and a second run of a
12-megapixel capture each reproduced the SHA-256 of all eleven output files and every stage's stored result.
The first of those captures, uploaded over the API and reconstructed by the server's worker, came back as the same
eleven files.
That holds on one machine with one set of packages; another processor or library build can round differently.

Three things make it so.

- **Features.** COLMAP numbers frames in the order its extraction threads finish. A first pass on one thread
  enters the frames in a fixed order, and the full pass fills in their features.
- **Matching.** The pairs are matched in separate processes with one matcher thread each (`matching.py`), and
  pair verification draws its samples from a fixed seed, not from the clock. COLMAP's matcher threads share the
  OpenBLAS built into the pycolmap wheel, a single-threaded build whose buffer allocator takes no lock, so two
  threads can be handed the same scratch buffer. That is the likely cause of what the bench showed in about one
  run in 25 on a busy machine: one frame's matches came out short, 2 of the 741 pairs lost up to a third of
  theirs, and the twin differed from every other run of that capture, by 0.04 mm at the median vertex and
  1.2 mm at the worst. A pair's matches depend on its two frames alone, so the number of processes does not
  change them.
- **Mapping, refinement and bake.** The mapper runs on one thread from a fixed seed, and so do the adjustments
  and the triangulation that follow it (5.2). The refinement and the bake split their work by block of vertices
  and by frame, and gather it in a fixed order.

A grade therefore belongs to the capture. Before, the cameras of two runs differed slightly, and a fact near a
limit could fall on either side of it.

### 5.1 Frame quality

Sharpness is the variance of the half-resolution Laplacian divided by the quarter-resolution variance.
The baseline is the median of **capture frames only**. A frame is flagged below 0.6 times that baseline,
outside mean grey 45–215 or when over 2% of pixels reach grey level 254 or above. The browser approximates
the worker on re-encoded pixels. Minor implementation differences can change borderline results.

The worker also compares all photographs, including hold-outs, using 128 × 128 luminance thumbnails.
An RMS difference of at most one 8-bit level is rejected as a likely duplicate. A distinct digest alone
cannot prove an independent viewpoint. This heuristic can miss shifted duplicates.

At least 20 usable fitting frames must pass before structure from motion and again among registered views.
Flagged fitting frames may still contribute to camera estimation. Only usable registered capture frames
enter photometric refinement and texture baking. A flagged hold-out disqualifies the validation set.

### 5.2 Cameras, scale and the check

The camera model is COLMAP's `SIMPLE_RADIAL`: one focal length, the principal point and one radial term. Pixel
centres are at +0.5, and poses map world to camera with OpenCV's axes. The card's focal length seeds bundle
adjustment, which also estimates the distortion: the card is small in the frame, but features cover the whole
image.

**Features.** Every frame is doubled before SIFT, which is COLMAP's default, after a frame longer than 3,200 px
is reduced to that length. Whether the doubling earns its cost was measured on the bench, whose frames sample the
face as a 12-megapixel photograph does, at about 0.2 mm a pixel.

| Frames given to SIFT | Keypoints a frame, median | Verified matches in a capture | All vertices: median / mean | Measured vertices: 95th percentile |
|---|---|---|---|---|
| Doubled (adopted) | 5,400–5,800 | 98,000–154,000 | 0.054–0.066 / 0.095–0.119 mm | 0.17–0.22 mm |
| Reduced to three quarters, then doubled | 3,400–3,700 | 82,000–116,000 | 0.058–0.069 / 0.109–0.122 mm | 0.18–0.23 mm |
| As they are | 1,600–1,900 | 55,000–64,000 | 0.075–0.086 / 0.114–0.136 mm | 0.22–0.26 mm |

All twelve twins graded A. Frames used as they are raised the median error by 17–45 % on every capture. The
middle row raised it by 1–8 %, and the mean by up to 15 % on one capture. The three rows share every other stage
as it stood before the principal point was estimated (below).

**A 12-megapixel photograph is read at 3,200 px.** The bench's frames hold a quarter of a phone's pixels. Four
captures were therefore rendered at a phone's own frame, 3024 × 4032 px with a focal length of 3,000 px: about
0.18 mm a pixel on the face, in a field of view 1.7 times as wide. Each was reconstructed with its features read
from the whole frame and from the frame reduced to 3,200 px, everything else the same.

| 12-megapixel capture | All vertices, median: whole frame → 3,200 px | All vertices, mean | Measured vertices, 95th percentile |
|---|---|---|---|
| Handheld, seed 1 | 0.0580 → 0.0584 mm | 0.1085 → 0.1072 mm | 0.196 → 0.212 mm |
| Handheld, seed 2 | 0.0587 → 0.0582 mm | 0.1091 → 0.1093 mm | 0.190 → 0.199 mm |
| Handheld, principal point 39 px off | 0.0581 → 0.0571 mm | 0.1083 → 0.1084 mm | 0.194 → 0.189 mm |
| Tripod | 0.0465 → 0.0458 mm | 0.0909 → 0.0920 mm | 0.173 → 0.165 mm |

All eight twins graded A. The median stays within 2 % and the mean within 1.3 %. The 95th percentile over the
measured vertices is 5–8 % higher on two captures and 3–5 % lower on the other two. Read whole, the one capture
timed both ways took 429 s against 316 s, and peaked at 7.5 GiB against 7.2 GiB.

Only the features are read from the reduced frame. The refinement and the texture read every pixel.

The doubling is paid for in memory. One extraction thread peaks at about 300 bytes for each pixel of the frame it
reads: 0.85 GiB for a bench frame and 2.15 GiB for a 12-megapixel photograph reduced to 3,200 px (3.4 GiB when it
was read whole; measured). Extraction therefore runs only as many threads as fit in half the memory the worker
may use, the machine's or a container's limit: on the bench machine's 15.7 GiB, three for a 12-megapixel capture
and all four for a bench one. Fewer threads cost time and leave the twin as it is.

**The principal point.** The mapper holds the principal point at the image centre, which keeps its first
registrations stable. A phone's lies some pixels away. The cameras then turn to make up for it, and a turn makes
up for it exactly only at the centre of the frame: towards the edges of a wide lens what is left warps the
scene. Three steps follow the mapper and take the warp out.

1. A bundle adjustment with the principal point free finds the point.
2. The points are triangulated again from the stored matches, at the adjusted cameras. The mapper built and
   filtered its points under the warp, and an adjustment cannot bring back an observation the filter dropped.
3. A second adjustment, everything free again, settles cameras and points together.

| Capture, and how far its principal point lies from the centre | As mapped | After step 1 | After all three |
|---|---|---|---|
| 12-megapixel, handheld, 39 px | 7.08 mm, 1.58° | 0.33 mm, 0.073° | 0.036 mm, 0.005° |
| 12-megapixel, handheld, 5 px (two captures) | 0.50–0.57 mm, 0.16–0.17° | 0.052–0.075 mm, 0.008–0.014° | 0.033–0.035 mm, 0.002–0.003° |
| 12-megapixel, tripod, 0 px | 0.024 mm, 0.001° | 0.022 mm, 0.001° | 0.023 mm, 0.001° |
| Bench frame, handheld, 5 px (three captures) | 0.11–0.13 mm, 0.10–0.11° | 0.07–0.10 mm, 0.005–0.014° | 0.10–0.11 mm, 0.007–0.018° |
| Bench frame, tripod, 0 px | 0.035 mm, 0.003° | 0.035 mm, 0.004° | 0.042 mm, 0.006° |

The figures are the camera centres' distance from the bench's true cameras (RMS, after the best similarity) and
the mean rotation error, read while each capture's mapping was run again; every replay ended on the cameras its
twin was built from. At a phone's frame the three steps find the principal point within 0.15 px, at (+23.95,
−30.86) px for a true (+24, −31), and the capture 39 px off ends with cameras as close to the truth as those of
the captures 5 px off. With step 1 alone its twin had a median error of 0.089 mm over all vertices and a 95th
percentile of 0.28 mm over the measured ones; with all three, 0.057 mm and 0.19 mm.

The bench's own frame sees a field of view 1.7 times narrower, and there step 1 already removes what a 5 px offset
leaves. Steps 2 and 3 then cost a little: the cameras end 0.01–0.04 mm further from the truth and the check strip
reads up to 0.03 mm higher. The twins' mean errors differ by −7 to +2 %, lower on two captures and higher on two.
On the 12-megapixel tripod capture, whose principal point is at the centre, the twin's mean error is 0.092 mm
with all three steps and 0.090 mm with the first alone; on the two handheld captures 5 px off it is 0.107 and
0.109 mm, against 0.106 and 0.110 mm. The steps run on every capture all the same: a phone's
lens is the wide one, and a rule that skipped them would have been tuned on eight synthetic captures.

A point found further from the centre than 3 % of the frame's longer side, at either adjustment, is one the
capture does not settle, and so is a triangulation that leaves no points. The model is then used as the mapper
wrote it, and the report says `principal_point: "image centre"` in place of `"estimated"`.

The second step runs on the mapper's own settings: one thread, a fixed seed, and the capture frames only. The
last matters. The feature database also holds the hold-outs' matches, and a hold-out that is merely loaded
changes which matches COLMAP counts as a track of two views: with the three hold-outs loaded, one bench capture
came out with 9,142 points in place of 7,577. A test pins the frames the triangulation is shown.

Triangulation tests distinct camera centres, a bearing separation greater than 2° and below 178°,
positive depth and finite reprojection residuals. The pixel RMS uses the squared two-dimensional
Euclidean error per observation. Coincident views can have tiny pixel errors and still supply no depth.

At least six ChArUco corners must triangulate for the metric fit. Each accepted card corner needs three
views and at most 1.0 px RMS. The separate strip uses two or more views per centre and at most 1.5 px
RMS. A failed card fit stops reconstruction. A missing strip prevents grade A or B. The bootstrap reports
`null` when there are too few successful replicates. The original four synthetic runs reported a spread
of 0.003–0.005 mm per 100 mm and a strip error of 0.02–0.10 mm. Those are historical values.

The mapper checks that only capture frames registered in its fitting model. A separate absolute pose solve
localizes each hold-out and requires at least 12 inliers. Section 6 describes the pose check against the
declared view.

### 5.3 Template and fit

The template is MediaPipe's canonical face mesh (Apache-2.0), extracted from the landmarker bundle by
`tools/twin_canonical_face.py`. It has 468 vertices and 898 triangles, with UVs.

Loop subdivision makes it dense:

| Level | Vertices | Triangles | Role |
|---|---|---|---|
| 1 | 1,833 | 3,592 | Lowest level of detail |
| 2 | 7,257 | 14,368 | Middle level of detail |
| 3 | 28,881 | 57,472 | Full mixed-provenance surface with measured and inferred vertices |

The first 468 vertex IDs retain the canonical landmark indexing and UVs at every level. Seven
regions are defined once on the template: nose, eyes, lips, chin, forehead, cheeks and other.

The fit's unknowns are the displacements of the placed template's vertices. Three quadratic terms act on them:

- inner-face landmarks;
- the SfM points on the face, point-to-plane with a robust weight, re-matched to the surface each iteration;
- the squared Laplacian of the displacement.

**Where a vertex sits along the surface.** A sparse point says how far the surface lies along its normal, not
which vertex belongs under it. Where a vertex sits *along* the surface is left to what the smoothness makes of
the points the matcher happened to find, and the refinement moves vertices along their normals only. Two captures
of one face therefore agree better on the surface than on where its landmark vertices are. Between the four
bench twins the surfaces lie 0.14 mm apart (median of the six pairs' medians) and the vertices stand 0.26 mm
apart (median); mouth width, a distance between two landmark vertices, has a standard deviation of 0.45 mm.

`--hold-landmarks` settles the placement at the end of the fit. It is experimental and off by default. The last
solve is repeated with each vertex's sideways position tied to where the landmarks and the smoothness alone put
it, and the fitted vertices are then slid along the fitted surface to that solution's placement. The surface the
points fitted keeps its shape; the vertices change place on it. On the bench the option trades a little accuracy
for steadier distances:

| Four bench captures | Default | `--hold-landmarks` |
|---|---|---|
| Vertex spread between the four twins: median / 95th percentile | 0.259 / 0.557 mm | 0.170 / 0.316 mm |
| Surface distance between twins, median of the six pairs' medians | 0.140 mm | 0.102 mm |
| Size, spread against the mean shape | 0.26 % | 0.12 % |
| Standard deviation of mouth width / nasal tip projection / lower face height | 0.45 / 0.23 / 0.12 mm | 0.13 / 0.07 / 0.13 mm |
| Reported chords: largest residual against the nearest-surface comparator | 0.21–0.48 mm | 0.13–0.22 mm |
| Hold-out landmark residual (grade A allows 3.0 mm) | 2.16–2.98 mm | 1.97–2.39 mm |
| All vertices: mean error | 0.096–0.116 mm | 0.098–0.117 mm (0 to +5 % a capture) |
| Measured vertices: 95th percentile / largest error | 0.18–0.22 / 0.78–1.30 mm | 0.18–0.23 / 0.92–1.86 mm |
| Eyes: 95th percentile | 0.32–0.41 mm | 0.39–0.44 mm (+8 to +24 % a capture) |
| Most forward nose point against the reference tip | 0.43–0.76 mm | 0.50–1.07 mm |
| Research chords reported, of 32 | 22 | 15 |

Each column's spread is taken over the vertices that all four of its own twins measure (18,457 and 18,199). The
comparison with the previous version under [current bench results](#current-bench-results) uses the smaller set
that all eight twins measure, where the default's spread reads 0.239 mm.

All eight twins grade A. The chords that go missing are at the eyes: with the option the left inner eye corner is
inferred on all four captures, and no twin reports the intercanthal width. The bench head's eyes are closed and
the template's are open. The landmarks' placement draws the lid vertices together, which is the likely cause, and
the bench cannot show what open eyes would do. On the one 12-megapixel capture tried, the mean error rose from
0.107 to 0.115 mm, the 95th percentile at the lips from 0.59 to 0.79 mm, and the landmark residual fell from 2.80
to 2.31 mm. That is why the option is a choice and not the default.

A twin built with the option says so in its report (`fit.landmark_hold`), and the stage cache keys it apart from
a default run from the fit onwards. Compare repeat twins that were built the same way.

The worker rejects detections of multiple faces and requires a face in at least three registered
capture frames. It excludes insufficient or degenerate landmark configurations. Face count cannot establish
that all photographs depict the same subject. The operator must check identity, timing and neutral expression.

The fit and each refinement update test the proposed triangle normals against the previous surface.
Local relaxation and step reduction limit reversals and collapse. A deformation that cannot meet the
orientation constraint fails. The final contact check is independent of these stepwise tests.

### 5.4 Photometric refinement: the precision step

For each vertex, the most frontal frame that sees it (within 60°) is the reference, and up to six other frames that
see it (within 65°) are witnesses. The rays from a vertex to the selected camera centres must differ by more than 3° from one another. A 7 × 7 patch, about 1.5 pixels apart in the reference, is slid along the
vertex's normal. At each offset the patch is projected into every frame, and the witnesses' normalised
cross-correlation with the reference is averaged over the strongest two thirds, rounded up. At least two valid witnesses are required at the chosen offset. The best offset
is refined by a parabola through its neighbours. Its confidence (how high and how distinct the peak is) weights a
smoothing solve, `(C + λ LᵀL) d = C δ`, so vertices on textureless skin take their neighbours' motion instead of
noise. The green channel is used, because skin texture is sharpest there; red is softened by subsurface scattering.
Visibility is a z-buffer of the current surface, recomputed every pass.

| Pass | Search | Step | Image scale on the bench | Smoothing λ |
|---|---|---|---|---|
| 1 | ±4 mm | 0.5 mm | ⅓ | 30 |
| 2 | ±2 mm | 0.25 mm | 1 | 10 |
| 3 | ±1 mm | 0.125 mm | 1 | 3 |
| 4 | ±0.5 mm | 0.0625 mm | 1 | 3 |
| 5 | ±0.25 mm | 0.03125 mm | 1 | 3 |

**The image scale follows the step.** Each pass reads the photographs reduced by a whole factor *n*: the largest
for which one reduced pixel covers at most 1.5 search steps on the face, held within 1–8. The size of a pixel on
the face comes from the cameras' distance and focal length, so a pass behaves alike on a 3- and a 12-megapixel
capture. On the bench a pixel covers 0.20–0.21 mm, which gives ⅓ in the first pass and full resolution after it.

The earlier schedule fixed the scales at ¼, ¼, ½, 1 and 1, which suits a pixel of about 0.1 mm on the face. On
the bench's photographs the ±2 mm and ±1 mm passes were then read at 3.3 steps to the pixel, too blurred to place
the surface, and the two finest passes search too short a range to recover what the middle ones had missed. The
coarser the photographs, the more that costs: with the bench's frames halved, the fixed scales gave a mean error
of 0.30 mm and the rule 0.17 mm.

**The search follows the peak, in company.** A best offset on the edge of its window says that the surface lies
further that way. The window is moved past that edge, with one step of overlap, and searched again: up to twice
in a pass, and by at most 8 mm. Before, such a vertex was left to its neighbours. The fitted template needs
this most at the nose, where its tip starts 3.3 mm inside the true one on the bench.

A window moves only where at least half of the vertex's two-ring neighbourhood peaks on the same edge. A whole
patch of skin pressing on one edge is a surface that lies further that way. One vertex doing so among neighbours
that found their peaks is noise, and following it roughens smooth skin.

The table isolates each rule. All columns start from the same fit and cameras, and the figures are means over the
four bench captures.

| Refinement alone, four captures | Before | Scale rule off | Following off | Every vertex follows | Adopted |
|---|---|---|---|---|---|
| All vertices: mean | 0.193 mm | 0.147 mm | 0.119 mm | 0.122 mm | 0.112 mm |
| All vertices: 95th percentile | 0.86 mm | 0.58 mm | 0.45 mm | 0.43 mm | 0.39 mm |
| Vertices over 1 mm | 3.8 % | 1.9 % | 1.2 % | 1.0 % | 0.8 % |
| Surface measured | 70.8 % | 73.2 % | 78.1 % | 76.6 % | 78.4 % |
| Measured vertices: 95th percentile | 0.247 mm | 0.241 mm | 0.203 mm | 0.226 mm | 0.205 mm |
| Nose: 95th percentile | 0.90 mm | 0.77 mm | 0.41 mm | 0.57 mm | 0.44 mm |
| Lips: 95th percentile | 1.61 mm | 1.09 mm | 0.85 mm | 0.80 mm | 0.71 mm |
| Forehead: 95th percentile | 0.98 mm | 0.36 mm | 0.69 mm | 0.27 mm | 0.36 mm |

Following in company costs a little at the top of the forehead, where every vertex following did better, and
gains at the nose, the lips and in the measured vertices' tail. With every vertex following, the nose's normals
stood 11.5° from the true ones; in company, 8.7°.

**Historical comparison of planar and curved patches.** In the first version, the patch lay in the vertex's tangent
plane. At the coarse passes of that version a patch spanned about ±4 mm, not much less than the nasal tip's radius
of curvature (about 6 mm), and a flat patch on the tip correlates best when pushed into the skin. The tip ended about 1.5 mm inside the true surface, *with full
confidence*. Across the four captures, the nose's 90th-percentile error was 1.1–1.4 mm, and the nasal bridge length
(n–prn) came out 1.4–1.6 mm short. That is a systematic, confident error, the worst kind for planning a rhinoplasty.

Each pass now fits every vertex's second fundamental form, `z = a u² + 2b uv + c v²` in its tangent frame, to the
neighbours within six rings, and samples the patch on that quadric. The original four-run comparison reported the following values.

- The nose's 90th percentile was 0.52–0.66 mm.
- The n–prn nearest-surface chord residual was +0.01 to +0.14 mm.
- The nasal base-to-tip chord (sn–prn) was within ±0.07 mm of its nearest-surface comparator.

`demo/test_twin.py` checks the quadric fit on a sphere cap.

### 5.5 Confidence and provenance

The score combines peak correlation, texture and the number of witnesses. Coarse passes also use peak
distinctness. Support is evaluated at the selected candidate. A bracketed peak may drive displacement.
An edge peak can retain support only when the preceding pass supplied direct evidence. The deformation
limiter and suspected local normal reversals can remove support.

A vertex must also stand where its own evidence points. The smoothing solve can overrule a vertex's best
offset. Where the move it was given differs from that offset by more than 0.125 mm, its evidence is scaled
down, to nothing at 0.375 mm: it moved with its neighbours and is not measured where it stands. The rule
changes labels, not geometry. On the bench it takes 2.6 % of the surface from measured to inferred, and the
measured vertices' 95th percentile falls from 0.213 mm to 0.205 mm.

A vertex needs valid direct evidence above 0.2, fewer than half of the vertices in its two-ring
neighbourhood peaking at a search boundary, and a two-ring confidence greater than 0.5 to count as measured.
Invalid neighbours contribute zero. Smoothing alone cannot promote a point with no usable observations.
The `measured_fraction` is a fraction of vertices, without area weighting.

**Historical comparison.** The earlier single-subject experiment compared a per-vertex rule with the
original two-ring method. Its numbers predate the present central-evidence and geometry checks.

| On four captures | Each vertex alone (cut at 0.2) | Two-ring rule (cut at 0.5) |
|---|---|---|
| Rank correlation of confidence with true accuracy (Spearman) | 0.34–0.40 | 0.40–0.48 |
| Surface measured | 70–80 % | 71–81 % |
| Error of measured vertices: 90th percentile | 0.17–0.22 mm | 0.16–0.20 mm |
| Error of measured vertices: 99th percentile | 0.85–0.99 mm | 0.46–0.60 mm |
| Inferred islands of ten vertices or fewer | 441–843 | 12–16 |

These thresholds are engineering choices informed by a synthetic case. They still need evaluation on
independent reference surfaces with varied anatomy, skin appearance, lighting, devices and motion.

![The demo twin's confidence under each rule, side by side, from the same camera](figures/twin_confidence_rule.jpg)

*Confidence on the demo twin under each rule, from white (0: inferred only) to dark blue (1: the photographs agree sharply). The surface is the same in both; only the rule differs.*

**Choosing between two refinements (December 2026).** The earlier refinement (main at `2eb01fe`) and the
current one ran on the same four bench captures from the same fitted template, scored by one evaluator.
The current geometry was also relabelled without its central-evidence gate, the rule that a vertex's own
direct evidence must exceed 0.2.

| Four bench captures, same fit | Earlier refinement | Current, without the gate | Current (adopted) |
|---|---|---|---|
| Surface measured | 71–81 % | 70–79 % | 67–78 % |
| Error of measured vertices: 95th percentile | 0.22–0.28 mm | 0.22–0.27 mm | 0.21–0.26 mm |
| Error of all vertices: 95th percentile | 0.87–0.90 mm | 0.85–0.89 mm | 0.85–0.89 mm |
| Suspect triangles left after the surface stage | 7–22 | 1–6 | 0–4 |

The gate changes labels, not geometry. It moves about 3 % of vertices from measured to inferred and
shortens the measured tail. It also leaves most chord endpoints inferred on these captures, so grade A
twins report 0–2 of the 8 research chords. The current refinement was kept for its accuracy and its
cleaner surface; [the bench results](#current-bench-results) give the full comparison.

### Surface corrections and exclusions

After refinement, `surface.stabilise` checks triangle normals against their neighbouring vertex normals.
It can relax **inferred vertices only**, for up to 16 iterations, using at most two additional rings
and a 0.4 mm total displacement cap from the incoming position. It retains the best iteration.
It checks non-adjacent triangles for contact, including coplanar overlap. The test skips triangles
sharing a vertex, so this check cannot prove a watertight or globally intersection-free mesh.

Any moved vertex receives zero confidence. Vertices on remaining suspect triangles or contact faces
are removed from measured support and assigned zero confidence. The `surface` entry in
`refine.passes` records affected triangles, contacts, movement and exclusions. Inspect it before
interpreting individual regions.

### 5.6 Appearance

Appearance is baked into the template's UV layout at 2048 × 2048 in five steps.

1. **Gains.** Phones drift in exposure and white balance, so each frame gets an RGB gain, solved by least squares
   over texels that several frames see. In the historical bench runs the gains spanned 0.83–1.21.
2. **Outlier checks and two-band blending.** A texel with three or more views can reject an isolated
   glint or deep shadow using gain-corrected linear luminance. A difference from the median must exceed
   0.025 and the ratio must be outside the range 1/3 to 3. The low band combines the surviving views
   with a weighted power mean of exponent −3. The high band draws from a selected sharp view. Gap filling
   keeps the atlas continuous, including where no photograph supplied the colour. Artefacts can remain.
3. **Delighting, cautiously.** Ambient plus one directional term (first-order spherical harmonics) is fitted against
   the twin's normals and divided out. The correction is held within 0.7–1.4. That removes the key light's broad
   gradient without inventing colour in creases. Cast shadows and occlusion stay in the albedo, and the report says
   so.
4. **Maps.**
   - Ambient occlusion from the twin itself, from depth maps rendered from 64 directions.
   - Tangent-space normal maps that carry the full surface onto the lower levels of detail.
   - Roughness and specular as regional skin priors. These are not measured, and the report and the material's
     extras say so.
5. **Viewing.** The WebGL 2 viewer has nine presets covering the front, both obliques, both profiles,
   nasal base, nose, eyes and lips. It offers up to eight displays depending on available attributes.

| Display | Interpretation |
|---|---|
| Photoreal | Studio lighting with adjustable key direction and optional skin scattering |
| Photo blend | Fused colour with gaps filled, without studio shading |
| Shape | Clay shading to inspect contours |
| Compare | Move the divider over the same geometry to compare photoreal and clay shading |
| Confidence | Per-vertex heuristic score |
| Provenance | Geometric support, including inferred vertices |
| Regions | Seven anatomical template regions with subject-relative sides |
| Colour source | Vertex samples of the UV coverage mask, available on new full-resolution exports |

### 5.7 Files

| File | Contents |
|---|---|
| `twin.glb` | Level 3 in metres. Face axes point up (+y), outward (+z) and toward the subject's left (+x). The material includes albedo, ORM, specular and IOR extensions and skin scattering metadata. Full exports carry `_CONFIDENCE`, `_PROVENANCE`, `_REGION` and `_OBSERVED`. |
| `twin_lod1.glb`, `twin_lod2.glb` | Levels 2 and 1 with baked tangent-space normal maps. Display only. |
| `twin.ply` | Level 3 in millimetres, including normals, colour, confidence, provenance, region and observed-colour flag |
| `twin.json` | `plasticraft.twin/1` report with grade, evidence, timings, software, model hashes and SHA-256 entries for generated mesh, texture and evidence files |
| `textures/` | `albedo.jpg`, `observed.jpg`, `orm.png` and `coverage.png`. White coverage pixels mark photographed texels and black covers gaps or unused atlas space. |
| `qa/` | Evidence panels where available. These can contain the original subject's face. |

The `_OBSERVED` attribute tracks colour at the vertex's UV sample. It cannot promote an inferred point
to measured provenance. General glTF viewers can ignore these attributes and cannot enforce PlastiCraft's
measurement policy. The seeded legacy GLB lacks `_OBSERVED`.

## 6. Verification and grade

### Hold-out photographs

The absolute pose of each hold-out is evaluated in the **fitted face frame**. Absolute yaw must be
0–20° for front, 25–59° for oblique and 60–100° for side. Absolute pitch is limited to 30°.
Unlocalized, out-of-band and quality-flagged frames record rejection reasons. A mislabeled profile
cannot satisfy the requirement for a distinct frontal view.

The worker renders the colour blend into each hold-out camera and computes greyscale SSIM over the
interior face mask. The separate colour residual uses per-channel exposure compensation. In the
historical bench runs, SSIM medians were 0.94–0.96. On one oblique view, the raw and corrected colour
differences were 12.3 and 1.9 grey levels. Exposure compensation affects colour comparison only.

![The demo twin's oblique hold-out: photograph, twin, colour difference and parallax depth, with its numbers](figures/twin_holdout_oblique.jpg)

*The demo twin's oblique hold-out, as the viewer shows it. From the left:*

- *the photograph;*
- *the twin rendered into the photograph's camera;*
- *their colour difference after the exposure correction, black where they agree;*
- *the parallax depth error (next section). It is light grey near zero, red where the twin stands proud of the photographed surface and blue where it lies behind it, saturating at 1 mm. Where the test has no parallax or texture to work with, the darkened photograph shows through.*

### Parallax depth

The worker estimates a depth residual through parallax against usable fitting photographs. This is
an image-based consistency check with assumptions about visibility, texture and motion.

1. Pick capture frames about 25° from the hold-out (between 12° and 40°).
2. Warp each of them into the hold-out camera through the twin's surface: a hold-out pixel goes to a surface point,
   and the surface point to a source pixel.
3. Suppose the true surface lies δ mm further along the hold-out ray. Then the photograph shows, at pixel *p*, what
   the warp shows at *p* + *e*δ. Here *e* is the source's epipolar motion per millimetre of depth, carried back
   through the warp: hold-out pixels per mm.
4. Compute dense optical flow (DIS) from the photograph to the warp. Projected on *e*, it gives δ per pixel.
5. The flow across *e*, which no depth error can cause, gives the test's own noise floor.

The implementation requires parallax of at least 0.5 px/mm, forward-backward flow mismatch below 0.5 px,
local texture of at least 1.5 grey levels and an unoccluded source. It projects the ray displacement onto
the surface normal before calculating the absolute median and p90 and the signed median. The report
also records coverage and a noise estimate.

The historical four-run bench reported noise floors of 0.04–0.05 mm, median depth residuals of 0.04–0.07 mm
and 72–97% coverage. Across 72 region–view pairs the original comparison against the reference gave
r = 0.876 and a median estimate-to-reference ratio of 0.92. One profile lip region measured 0.72 mm
against a 1.49 mm reference, and one oblique nose region measured 0.28 mm against 0.51 mm.
These examples show why a parallax residual provides no upper bound on true error.

### Landmarks and the check strip

A hold-out landmark error is a 2D reprojection residual scaled by depth and focal length. Only visible
non-boundary template points contribute. This provides a gross fit check and shares the detector's
potential biases. The check strip independently tests a length of 120 mm under the standard kit.
The measured and expected lengths must be positive, and their difference must match the reported
signed error within 0.00011 mm to account for numerical rounding.

### The grade

The worker requires exactly one usable, localized hold-out for each of front, oblique and side. Each
needs at least 500 valid parallax pixels. Each graded region needs a qualifying observation of at least
200 pixels somewhere across the views. A region hidden in one view can be supported in another.
Landmark checks are required for front and oblique. A side landmark residual is reported but not graded. At
60–100° of yaw the face detector returns landmarks on some captures and none on others. On the bench, a
profile residual of 5.06 mm turned one of four otherwise equivalent captures to C when grading counted it.

| Fact | Grade A | Grade B |
|---|---|---|
| Absolute check strip error | ≤ 0.5 mm | ≤ 1.0 mm |
| Largest per-view median absolute depth residual | ≤ 0.5 mm | ≤ 1.0 mm |
| Largest regional depth p90 among reported nose, eyes, lips and chin observations | ≤ 1.0 mm | ≤ 2.0 mm |
| Lowest per-view SSIM | ≥ 0.80 | ≥ 0.70 |
| Larger of the front and oblique median landmark residuals | ≤ 3.0 mm | ≤ 4.0 mm |
| Fraction of full-resolution vertices classed as measured | ≥ 60% | ≥ 40% |
| Fraction of fitting frames with a registered camera pose | ≥ 90% | ≥ 75% |

All seven facts must meet a grade's limits. The higher passing grade wins. Missing, rejected or invalid
required evidence prevents A and B. The remaining grade C allows viewing only. The grader evaluates the
stored observations without an additional rounding step at the decision boundary. Some upstream
observations already have finite reporting precision. Limits and reasons travel with the report.

### When a distance is available

- Only **grade A** permits the report to include numerical research chords. B and C suppress all such
  measurements. Scale, QA and synthetic bench diagnostics may still have numbers in millimetres.
- Each of the eight candidate template pairs requires two measured endpoints with confidence at least
  0.5 and a positive finite straight-line distance. The report gives exclusions under `withheld_distances`.
  The legacy key `nasal_tip_projection (sn–prn)` is a nasal base-to-tip chord. It differs from the
  perpendicular projection used in the [R1 Goode ratio](clinical_photo_safety.md).
- The viewer checks the GLB SHA-256 against the report, units, topology, coordinate ordering, current
  grade limits, fractions, strip and per-view evidence. Missing WebCrypto leaves measurement disabled.
  An asset digest mismatch raises a load error. Use HTTPS or localhost for the verification step.
- Picking two points requires every vertex of both hit triangles to be measured and to meet the
  confidence threshold. The landmark table checks the two exact vertices and verifies the displayed
  chord against the report within 0.001 mm. That tolerance checks serialization consistency only.
- Downloads retain file units. The viewer cannot prevent measurement in a third-party application.
  A research grade does not authorize patient care or surgical planning.

### Precision, recall and F-score on the synthetic bench

`qa.bench` compares geometry in the scale-card frame without fitting a transform to the face.
`MeshDistance` uses radius bounds to expand the search beyond a fixed number of nearest centroids
and resolves degenerate triangles against their segments. The old nearest-24 shortcut could miss
long triangles with more distant centroids.

For each threshold **t = 0.5, 1.0 or 2.0 mm**, the worker reports vertex-weighted statistics.

| Output | Definition |
|---|---|
| `accuracy_mm`, `precision` | For every reconstructed vertex, find the nearest reference triangle. Precision P is the fraction of these distances strictly below t. |
| `reference_support` | Include reference vertices whose nearest reconstructed triangle contains no boundary vertex and is less than 5 mm away. The report gives both included and total reference counts. |
| `completeness_mm`, `recall_in_footprint` | For the included reference vertices, use distances to the reconstructed surface. Recall R is the fraction strictly below t. This restricted denominator can omit large holes and remote errors. |
| `f_score` | Harmonic mean 2PR/(P+R), with zero when both fractions are zero. Empty reference support produces null recall and F-score. |
| `chamfer_mm` | Half the sum of the two directional means using the same restricted reference support. Empty support yields null. |
| `surface_chord_residuals_mm` | Compare template chords with chords between the nearest reference surface points. These residuals cannot test independent anatomical landmark placement. |
| `pronasale_error_mm` | Euclidean error of the most forward reconstructed nose vertex against the bench's reference tip. |

In the earlier code, `f_score` held only P. Its values cannot be converted to current F-scores without
the reverse-direction data. Report the reference support and both directions with any new F-score.
None of these synthetic truth metrics enters the photograph-based grade.

### Repeatability

`python -m plasticraft.twin compare TWIN TWIN [TWIN …]` accepts at least two independent captures of
one face in one visit. Verify subject and visit identity before comparison. The command checks PLY digests,
millimetre units, agreement between grade records and the recomputed grade. It requires identical triangle
indices and finite geometry. A rigid fit to the mean shape uses common measured vertices at least four
rings inside the boundary without rescaling. At least 100 common eligible vertices and a shared measured
triangle are required.

The report includes bidirectional distances on common measured triangles, per-vertex RMS spread by
region and scale spread. Only vertices of those triangles are queried. A measured vertex whose triangles
all have an inferred corner would otherwise be scored against a distant measured patch. On the bench this
inflated the largest pair distance from about 1 mm to 6.4 mm. Chord means, sample SDs and ranges require eligible endpoints in **every**
repeat. A low repeatability error alone cannot exclude a systematic bias.

### Current bench results

Four synthetic captures of the public head scan (`final1`, `handheld2`, `handheld3`, `tripod1`) were
reconstructed with the previous version (main at `7ac4cf0`) and with the current one: one 4-core machine, one
twin at a time, MediaPipe 0.10.32. One evaluator (`qa.bench`, two-way F-score) scored them. The current version
changes the refinement (5.4, 5.5), how matching is run ([one capture, one twin](#one-capture-one-twin)) and what
follows the mapper (5.2). The other stages compute what they did before, in less time.

| Range over four captures | Previous (`7ac4cf0`) | Current |
|---|---|---|
| Grade | A on all four | A on all four |
| Time for one twin | 334–360 s | 122–133 s |
| All vertices: median / mean / 95th percentile | 0.065–0.080 / 0.18–0.20 / 0.86–0.90 mm | 0.054–0.063 / 0.10–0.12 / 0.34–0.44 mm |
| Vertices more than 1 mm from the reference | 3.8–4.2 % | 0.6–0.9 % |
| Surface measured | 67–78 % | 75–86 % |
| Measured vertices: 95th / 99th percentile | 0.21–0.26 / 0.44–0.54 mm | 0.18–0.22 / 0.32–0.37 mm |
| Measured vertices: largest error | 0.96–1.96 mm | 0.78–1.30 mm |
| Inferred vertices: 95th percentile | 1.49–1.66 mm | 0.82–0.94 mm |
| 95th percentile: nose / eyes / lips | 0.83–0.95 / 0.58–0.72 / 1.54–1.68 mm | 0.37–0.49 / 0.32–0.41 / 0.64–0.77 mm |
| 95th percentile: forehead / cheeks / chin | 0.84–1.36 / 0.15–0.20 / 0.14–0.16 mm | 0.26–0.41 / 0.14–0.19 / 0.13–0.15 mm |
| F-score at 0.5 mm / 1 mm (two-way) | 0.757–0.775 / 0.838–0.840 | 0.823–0.827 / 0.865–0.868 |
| Chamfer distance | 0.52–0.54 mm | 0.45–0.46 mm |
| Size against the reference | −0.05 to 0.00 % | −0.01 to +0.01 % |
| Most forward nose point against the reference tip | 1.80–2.41 mm | 0.43–0.76 mm |
| Captures with enough evidence at the nasal tip | 0 of 4 | 4 of 4 |
| Research chords reported | 1–2 of 8 | 5–7 of 8 |
| Hold-out depth: worst graded region, 90th percentile | 0.27–0.81 mm | 0.15–0.28 mm |
| Hold-out landmark residual (grade A allows 3.0 mm) | 2.15–2.91 mm | 2.16–2.98 mm |
| Check strip over its 120 mm (grade A allows 0.5 mm) | 0.02–0.09 mm | 0.03–0.17 mm |

**What a camera sees.** Nearest-surface distances say nothing about how a surface shades. Both versions and the
reference head were rendered from the front and the oblique hold-out cameras and compared pixel by pixel: the
depth along the ray, and the angle between the shading normals. The figures are means over the four captures.

| Region in the image | Depth difference, mean: previous → current | Normal angle, mean: previous → current |
|---|---|---|
| Whole face | 0.21 → 0.14 mm | 3.6° → 2.9° |
| Nose | 0.27 → 0.18 mm | 5.2° → 4.2° |
| Eyes | 0.24 → 0.18 mm | 5.4° → 4.8° |
| Mouth | 0.34 → 0.15 mm | 10.0° → 6.7° |
| Forehead | 0.35 → 0.18 mm | 3.6° → 2.4° |

**Repeatability.** The four twins of each version were compared as repeat captures (`compare`), on the 15,395
vertices measured in all eight.

| Four twins of one head | Previous | Current |
|---|---|---|
| Vertices measured in all four | 16,461 | 19,356 |
| Vertex spread (RMS from the mean position): median / 95th percentile | 0.239 / 0.513 mm | 0.239 / 0.516 mm |
| Surface distance between twins, median of the six pairs' medians | 0.158 mm | 0.159 mm |
| Size, spread against the mean shape | 0.25 % | 0.26 % |

Repeatability is where it was: what the current version gains in accuracy, all four twins gain alike. Three chords
are now reported by all four twins, where it was one. Lower face height has a standard deviation of 0.12 mm
(previous 0.07 mm), nasal tip projection 0.23 mm and mouth width 0.45 mm, with a range of 1.0 mm. Most of that
spread is where the landmark vertices sit along the surface, which `--hold-landmarks` settles at a price (5.3).

**Time.** Seconds for each stage, as a range over the four captures.

| Stage | Previous | Current | What changed |
|---|---|---|---|
| Frame checks and kit | 2.2–3.9 | 1.8–2.2 | |
| Structure from motion | 86–101 | 61–71 | Features on every core, matching in as many processes; the three steps after the mapper add 2–4 s |
| Scale | 17–19 | 1.7–1.8 | Every two-view hypothesis triangulated in one batch |
| Landmarks | 14–18 | 3.1–3.6 | The same batch triangulation |
| Fit | 6.5–7.3 | 5.8–6.9 | |
| Refinement | 108–133 | 14–15 | Blocks of vertices on worker threads; no image read finer than its pass needs |
| Surface | 2.4–3.0 | 1.9–2.2 | |
| Bake | 67–70 | 15–17 | Frames sampled and filtered on worker threads |
| QA and export | 15–18 | 14–15 | |
| Sum | 334–360 | 122–133 | |

By the clock a twin took 123–134 s, and the worker peaked at 3.6–3.9 GiB of memory. With
`PLASTICRAFT_TWIN_THREADS=1` one capture took 277 s and with two threads another took 173 s, both on a machine
that was doing other work at the time, and both gave the same twin to the last bit.
During matching each process holds about 200 MB and its own copy of the feature database (38 MB on the bench).

**At a phone's frame size.** The four 12-megapixel captures of 5.2 are handheld with seeds 1 and 2, a tripod
capture, and a handheld one whose principal point lies 39 px from the centre in place of 5 px.

| | Previous, handheld seed 1 | Current, handheld seed 1 | Current, handheld seed 2 | Current, handheld 39 px | Current, tripod |
|---|---|---|---|---|---|
| Grade | A | A | A | A | A |
| Principal point, px from the centre (true) | held at 0, 0 (+3, −4) | +3.03, −4.12 (+3, −4) | +2.97, −3.99 (+3, −4) | +23.95, −30.86 (+24, −31) | −0.01, −0.05 (0, 0) |
| All vertices: median / mean / 95th percentile | 0.165 / 0.239 / 0.76 mm | 0.058 / 0.107 / 0.38 mm | 0.058 / 0.109 / 0.40 mm | 0.057 / 0.108 / 0.38 mm | 0.046 / 0.092 / 0.34 mm |
| Vertices more than 1 mm from the reference | 2.8 % | 0.6 % | 0.8 % | 0.9 % | 0.9 % |
| Surface measured | 67 % | 76 % | 76 % | 77 % | 86 % |
| Measured vertices: 95th percentile / largest | 0.44 / 1.22 mm | 0.21 / 1.08 mm | 0.20 / 0.93 mm | 0.19 / 0.92 mm | 0.16 / 1.22 mm |
| Inferred vertices: 95th percentile | 1.18 mm | 0.76 mm | 0.84 mm | 0.90 mm | 1.08 mm |
| 95th percentile: nose / eyes / lips | 0.69 / 0.93 / 1.11 mm | 0.54 / 0.36 / 0.59 mm | 0.51 / 0.35 / 0.65 mm | 0.52 / 0.33 / 0.74 mm | 0.35 / 0.31 / 0.77 mm |
| 95th percentile: forehead / cheeks / chin | 1.07 / 0.41 / 0.32 mm | 0.36 / 0.18 / 0.14 mm | 0.36 / 0.16 / 0.15 mm | 0.33 / 0.17 / 0.15 mm | 0.23 / 0.14 / 0.13 mm |
| F-score at 0.5 mm / 1 mm (two-way) | 0.750 / 0.847 | 0.828 / 0.868 | 0.824 / 0.864 | 0.822 / 0.865 | 0.829 / 0.864 |
| Chamfer distance | 0.58 mm | 0.46 mm | 0.46 mm | 0.46 mm | 0.45 mm |
| Size against the reference | −0.11 % | 0.00 % | 0.00 % | 0.00 % | +0.01 % |
| Most forward nose point against the reference tip | 1.55 mm | 0.95 mm | 0.71 mm | 0.37 mm | 0.68 mm |
| Research chords reported | 2 of 8 | 6 of 8 | 6 of 8 | 6 of 8 | 5 of 8 |
| Hold-out depth: worst graded region, 90th percentile | 0.62 mm | 0.24 mm | 0.23 mm | 0.23 mm | 0.15 mm |
| Hold-out landmark residual (grade A allows 3.0 mm) | 2.79 mm | 2.80 mm | 2.11 mm | 2.69 mm | 2.47 mm |
| Check strip over its 120 mm (grade A allows 0.5 mm) | 0.21 mm | 0.006 mm | 0.001 mm | 0.022 mm | 0.014 mm |
| Structure from motion / whole twin | 296 / 544 s | 183 / 269 s | 196 / 288 s | 230 / 316 s | 237 / 337 s |
| Peak memory | 7.5 GiB | 7.2 GiB | 7.2 GiB | 7.2 GiB | 7.2 GiB |

The current version makes a grade A twin of all four in 4.5–5.6 minutes, with errors like the bench frame's.
Structure from motion is about 70 % of the time: 88–98 s to read the features, 47–59 s to match them, 35–78 s to
map and 11–20 s for the three steps that follow.

The previous version was run on two of the captures. Of the first it made a grade A twin with nearly three times
the median error, in twice the time; the machine was doing other work for about three minutes of its 544 s. That
version uses the cameras as the mapper leaves them, with the principal point at the image centre. At the bench's
frame the mapper leaves a handheld capture's cameras 0.11–0.13 mm from the truth, and the previous version's
median error was 0.065–0.080 mm; it leaves this capture's 0.50 mm away (5.2). Of the capture 39 px off the previous
version made no twin. The run stopped after 334 s at the scale stage, because the scale card could not be
triangulated from the cameras as they were mapped.

The nose's 95th percentile on the three handheld captures, 0.51–0.54 mm, is above the bench frame's 0.37–0.49 mm.
On the first capture, nearly all the nose vertices more than 0.5 mm from the reference lie at the base of the
nose, within 10 mm of a nostril, and nine in ten of them are inferred. The 95th percentile sits at the edge of
that group and moves with its size: it ranged from 0.42 to 0.54 mm over four variants of the pipeline (the first
camera step alone, all three, features from the whole frame, landmarks held), while the nose's median stayed at
0.054–0.058 mm.

**What did not improve.**

- **The landmark residual.** It rose by 0.02–0.10 mm on all four bench captures. On `final1` it is 2.975 mm
  against the limit of 3.0 mm, where it was 2.905 mm. The residual compares the detector's landmarks with template
  vertices, and the detector's own error dominates it. The limits were not changed. A capture this close to a
  limit can grade B on another day's photographs: with the first camera step alone, one 12-megapixel capture read
  3.04 mm and did. `--hold-landmarks` brings the four residuals down to 1.97–2.39 mm (5.3).
- **Repeatability between captures**, in the table above: the spread of the vertices, of the twins' size and of
  the chords is what it was.
- **The check strip** reads 0.03–0.17 mm on the bench captures, where it read 0.02–0.09 mm. Estimating the
  principal point moved the strip's two markers differently. One is seen in 22–24 frames and came closer to its
  true place (0.02–0.04 mm, from 0.05–0.07 mm). The other is seen in only 6–8 frames and went further on two
  captures (0.20 and 0.29 mm, from 0.06 and 0.16 mm). The bench distorts its images about the principal point, so
  the camera model fits them exactly. In the 12-megapixel captures both markers are seen in 22–26 frames, and the
  strip reads within 0.022 mm.
- **The lips** are still the weakest region: a 95th percentile of 0.64–0.77 mm. The template's lips stand 5.5 mm
  apart with a sheet across the opening, the head's are closed, and the fit leaves them about 2.5 mm apart. A move
  along the normal cannot close that seam. Closing it in the fit made the refinement worse, and one capture fell
  to grade B. Excluding the sheet from the refinement was tried and not adopted: per-vertex figures barely moved,
  and from the camera the mouth read slightly worse.
- **Contacts and suspect triangles.** The surface stage found 724–882 contact pairs (previous 651–885) and left
  0–3 suspect triangles (previous 0–2). Nearly all are at that seam. Vertices on contacts stay inferred.
- **The top of the forehead** does slightly better when every vertex follows its peak (5.4).
- **The outer eye corners.** The biocular chord differs from its nearest-surface comparator by 0.07–0.48 mm
  (previous 0.07–0.25 mm). Two twins withhold that chord, because an endpoint is inferred. One that reports it
  is 0.48 mm off, the largest residual among the reported chords (previous 0.26 mm).
- **Cameras at the bench's narrow frame** end slightly further from the truth than one adjustment leaves them
  (5.2).

The bench's landmarks are geometric definitions, not anatomical annotations. The tip is the most anterior point,
and nasion and subnasale are profile minima. The alar points sit a fixed proportion of the head's height apart.
A chord's value therefore depends on how its landmarks are defined, at the millimetre level. That is one reason
the chords stay research-only.

### Earlier comparison

In December 2026 the combined version (`7ac4cf0`, the previous version above) was compared with main at
`2eb01fe` on the same four captures, with two threads. Its geometry was the refinement of that time; it changed
only grading and the repeatability statistic.

| Range over four captures | Main (`2eb01fe`) | Combined |
|---|---|---|
| Grade | A on all four | A on all four |
| All vertices: median / 95th percentile | 0.065–0.080 / 0.90–0.95 mm | 0.065–0.081 / 0.85–0.89 mm |
| Measured vertices: 95th / 99th percentile | 0.24–0.29 / 0.54–0.60 mm | 0.21–0.26 / 0.43–0.52 mm |
| Measured vertices: largest error | 1.10–2.19 mm | 0.92–1.42 mm |
| Surface measured | 71–82 % | 67–78 % |
| F-score at 1 mm (two-way) / chamfer | 0.836–0.840 / 0.52–0.55 mm | 0.838–0.842 / 0.52–0.54 mm |
| Most forward nose point against the reference tip | 1.52–2.29 mm | 1.62–1.98 mm |
| Research chords reported | 8 of 8 | 0–2 of 8 |

Main reported all eight chords because it did not check whether their endpoints were measured. Repeatability
was compared on the 15,020 vertices measured in all eight twins. The combined version spreads slightly more
between captures. The median pair surface distance is 0.159 mm against 0.144 mm, and the median vertex spread
0.237 mm against 0.212 mm. Scale spread is 0.23 % against 0.19 %.

Both versions' template proxies lay 0.9–1.3 mm from the bench's nasion, 2.3–2.5 mm from its subnasale and
4.1–5.1 mm from its tip.

## 7. Historical synthetic benchmark

**Archived experiment.** All figures in this section come from the previous four-run implementation,
before the current checks on camera separation, local support, triangle contact, hold-out poses,
worst-view grading and distance evaluation. The table preserves the earlier results for comparison.
See the [current validation record](validation_zh.md) for the revised workflow. Re-running the current
worker on the same seeds can give different geometry, scores, eligible measurements and grades.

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
| One-way precision at 0.5 / 1 / 2 mm (legacy field `f_score`) | 0.887 / 0.957 / 0.995 | 0.880 / 0.954 / 0.994 | 0.894 / 0.962 / 0.997 | 0.902 / 0.959 / 0.996 |
| Historical Chamfer distance, restricted reference support (mm) | 0.540 | 0.547 | 0.530 | 0.520 |
| Size error (similarity needed to match truth) | −0.042 % | −0.049 % | −0.026 % | +0.002 % |
| Surface measured | 73.4 % | 71.1 % | 74.4 % | 81.1 % |
| Measured vertices: median / 90th / 95th (mm) | 0.061 / 0.20 / 0.30 | 0.057 / 0.19 / 0.28 | 0.059 / 0.20 / 0.28 | 0.053 / 0.16 / 0.23 |
| Inferred vertices: median / 90th (mm) | 0.33 / 1.30 | 0.35 / 1.31 | 0.34 / 1.21 | 0.48 / 1.37 |
| 90th percentile by region: nose / eyes / lips / chin / cheeks / forehead (mm) | 0.66 / 0.50 / 1.34 / 0.12 / 0.14 / 0.44 | 0.58 / 0.54 / 1.38 / 0.12 / 0.14 / 0.50 | 0.52 / 0.50 / 1.20 / 0.12 / 0.16 / 0.53 | 0.53 / 0.45 / 1.20 / 0.12 / 0.11 / 0.39 |
| Surface chord residuals for n–prn and sn–prn (mm) | +0.03 / +0.07 | +0.09 / +0.02 | +0.01 / −0.07 | +0.14 / −0.01 |
| Largest of eight nearest-surface chord residuals (mm) | 0.31 | 0.33 | 0.32 | 0.27 |
| Check strip error over 120 mm (mm) | 0.019 | 0.092 | 0.099 | 0.031 |
| Hold-out depth, median / worst graded region, 90th percentile (mm) | 0.059 / 0.36 (eyes) | 0.066 / 0.72 (lips) | 0.055 / 0.85 (lips) | 0.041 / 0.28 (eyes) |
| Hold-out SSIM, median | 0.941 | 0.952 | 0.954 | 0.958 |
| Original grade using earlier medians | A | A | A | A |

In these historical runs the measured subset had smaller residuals than the inferred subset.
Nearest-point comparison can hide displacement along the skin, especially at the rounded nasal tip.
The historical per-chord residuals use nearest surface points without independent landmark annotations.

### Repeatability

The four twins of the one head were compared as repeat captures. The rigid alignment used 17,381 vertices
measured in all four.

| | Spread |
|---|---|
| Surface distance between twins, median of the six pairs' medians | 0.13 mm |
| Vertex spread (RMS from the mean position): median / 90th / 95th | 0.25 / 0.45 / 0.53 mm |
| Vertex spread by region, median: nose / eyes / lips / chin | 0.26 / 0.33 / 0.27 / 0.14 mm |
| Template chords, SD over the original four twins | 0.05–0.35 mm (n–prn 0.25, sn–prn 0.29, al–al 0.21) |
| Size, spread against the mean shape | 0.19 % |

The size spread is larger than the true size errors (−0.049 % to +0.002 %), because it is fitted on shape that
differs slightly between twins.

The original SDs describe repeat variation for one rigid head only. Applying them as patient uncertainty
intervals would overlook pose, expression, acquisition and population differences.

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

These datasets and evaluation protocols differ too much to support a ranking.

### Historical runtime

On a 4-core machine with 15 GB of memory, two twins at a time with two threads each, each earlier reconstruction took 4.2–4.4 minutes.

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

Numerical examples below refer to the earlier experiment in section 7 unless they name the current bench results.

1. **The bench is synthetic and has one subject.** It is a rigid head, rendered. It has no sway, breathing, blinks,
   expression changes or hair. It lacks the variety of real skin, and the phone's own computational photography:
   multi-frame HDR, local tone mapping, noise reduction, beauty filters. All of these matter, and errors on real
   captures remain unquantified. The refinement's rules and their constants (5.4, 5.5), the frame size features
   are read at and the steps after the mapper (5.2) were chosen on captures of this one head, so the current
   bench results describe a method fitted to its own test.
2. **The head must not move relative to the card.** The card is on the chest. If the head turns relative to the
   torso during the minute of capture, the scene is not rigid, and the bench cannot show what that does. A
   headrest, a shorter capture, or a pose estimated per frame from the face itself would address it.
3. **The template has limits.** Its mouth and nostrils are closed, so the inner nostrils, the mouth and the eyes
   themselves are not measured. Ears and the back of the head are outside it.
4. **The lips are the weakest region.** In the current bench results their 95th percentile is 0.64–0.77 mm, and
   nearly all contacts between non-adjacent triangles are there. The fit leaves closed lips about 2.5 mm apart,
   and the refinement moves vertices along their normals, which cannot close that seam. Vertices on contacts
   stay inferred. The forehead near the hairline also depends on inference. The bench head's eyes and mouth are
   closed, so open ones are untested.
5. **The parallax gate under-reads** by up to a factor of two in places, and it can only judge textured pixels with
   parallax (section 6).
6. **Consistent offsets in the four historical runs.** Relative to the nearest-surface comparator, the al–al
   chord was longer by 0.22–0.32 mm and sn–gn by 0.24–0.31 mm. The most prominent nasal point lay
   1.6–2.3 mm from the reference pronasale. These offsets illustrate the risk of relying on a single vertex.
7. **Scale depends on the print.** The strip cannot catch a sheet printed at the wrong size, so the 100 mm rule must
   be checked with a ruler. The card must also be flat: mount it on card stock.
8. **The camera is assumed to stay one camera.** At 0.45 m a phone's wide aperture leaves only a few centimetres in
   focus. Autofocus and image stabilisation also change the intrinsics a little from frame to frame, while the
   pipeline assumes a single camera. The bench moves the principal point by up to 39 px, but by the same amount in
   every frame of a capture.
9. **Time, memory and disk.** On a 4-core machine one twin took about two minutes from the bench's 3-megapixel
   frames, and 4.5–5.6 minutes within 7.2 GiB from 12-megapixel ones (section 6). Measure the full pipeline on
   your hardware. Matching starts one process per thread; each holds about 200 MB and a copy of the feature
   database for the half minute it runs.
10. **A landmark vertex's place along the surface varies between captures** by a few tenths of a millimetre, and a
    distance between two such vertices carries that spread (5.3). `--hold-landmarks` reduces it at a cost in
    accuracy, and is not the default.
11. **Not a medical device.** Nothing here establishes clinical accuracy or safety.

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
| `GET /v1/twins/protocol` | Protocol, kit, limits, grades, worker availability and `synthetic_only` |
| `POST /v1/twins` | `{case_ref, manifest}` → the twin, and the frames still to upload |
| `PUT /v1/twins/{id}/frames/{file}` | One JPEG; its SHA-256 must match the manifest. 413 over 25 MiB, counted as the bytes arrive; 507 when the frame would leave the server's disk with less than 1 GiB free |
| `POST /v1/twins/{id}/reconstruct` | Queue the job; 501 when this server has no reconstruction toolchain |
| `GET /v1/twins[?case_ref=]` | Role-filtered results within the tenant and granted cases |
| `GET /v1/twins/{id}` | State, stage, progress, grade |
| `GET /v1/twins/{id}/report` | `twin.json` |
| `GET /v1/twins/{id}/files/{path}` | `twin.glb`, `twin_lod1.glb`, `twin_lod2.glb`, `twin.ply`, `textures/…`, `qa/…` |
| `DELETE /v1/twins/{id}` | Erase the capture and the twin (surgeons) |

An API-only deployment can serve existing twins, accept synthetic test imports and, where eligible,
retain explicitly authorized case-record captures. The reconstruction route and temporary non-synthetic
captures return HTTP 501 without an available worker. The shared gateway demo accepts only synthetic
test inputs. See [access and retention](#consent-privacy-and-access).

The schemas in `contracts/` describe the wire format. Runtime checks also enforce cross-field constraints,
unique image digests, JPEG structure and evidence rules. Run the following from the repository root.

```bash
python -B contracts/verify.py
(cd demo && python -B -m unittest -v test_twin test_twin_api test_twin_quality test_capture_quality test_surface_fidelity test_photo_preview)
node --test demo/js/capture.test.mjs demo/js/twin_evidence.test.mjs
```

Numerical and worker-specific tests need their optional packages. API tests use a stand-in worker for
job lifecycle checks. Exercise a real reconstruction separately.

## 11. Reproduce

Use a clean CPython 3.12 environment on x86-64 Linux. The worker lock pins NumPy 2.5.5, SciPy 1.18.1,
OpenCV contrib 5.1.0.95, pycolmap 4.2.1 and MediaPipe 0.10.32. Install only one OpenCV wheel in that
environment. Software recorded in the historical demo report belongs to its original run.
Debian-family system libraries include `libgl1`, `libglib2.0-0`, `libegl1` and `libgles2`.

The bench renderer uses Node with Playwright and Chromium. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`
to use an existing compatible Chromium executable, otherwise install Playwright's browser.
Package installation and the first verified model download require network access.

```bash
python -m pip install --require-hashes -r deploy/requirements-twin.txt
python -m plasticraft.twin fetch-models
python -m plasticraft.twin.bench --out bench1 --seed 1 --scenario handheld
python -m plasticraft.twin run bench1/capture --out twin1 --truth bench1/truth
```

For a repeatability study, generate additional captures and reconstruct each in a fresh output directory.
Omit `--truth` outside a benchmark with a compatible reference. The earlier synthetic runs used handheld
seeds 1, 2 and 3 plus tripod seed 1.

```bash
for i in 2 3; do
  python -m plasticraft.twin.bench --out "bench$i" --seed "$i" --scenario handheld
  python -m plasticraft.twin run "bench$i/capture" --out "twin$i" --truth "bench$i/truth"
done
python -m plasticraft.twin compare twin1 twin2 twin3 --out compare.json
```

The captures at a phone's frame size (5.2, section 6) are rendered with the frame and the focal length given,
and one of them with its principal point moved. Rendering and reconstructing them takes more memory and time
(section 8).

```bash
python -m plasticraft.twin.bench --out bench12 --seed 1 --scenario handheld --width 3024 --height 4032 --focal 3000
python -m plasticraft.twin.bench --out bench12o --seed 3 --scenario handheld --width 3024 --height 4032 --focal 3000 \
  --principal-offset 24 -31
python -m plasticraft.twin run bench12/capture --out twin12 --truth bench12/truth
```

`--hold-landmarks` on `run` builds the experimental variant of 5.3. Give it its own output directory.

The [uncalibrated preview instructions](photo_preview.md) cover the separate workflow without a printed kit.
