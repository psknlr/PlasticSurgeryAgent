# Adaptive video sampling

**This mode is opt-in. Testing on real people and physical phones is still pending.**
Choose **自适应** (Adaptive) in the video panel. Switching back to Quick, Standard or Finest restores the
previous sampler. The starting selection and guided still capture are unchanged.

## Why test a smaller view budget?

On the [seven synthetic scan videos](README.md#162-views-and-a-smoother-surface-29-december-2026)
the mean error after fairing was 0.343 mm with 81 views and 0.345 mm with 162. Three clips improved and
four got worse. Calculation took 10.6 and 24 seconds, respectively. Above 100 cameras, the photometric
stage also raises the per-vertex comparison limit from 24 to 40. These figures come from the existing
benchmark. The experiment below uses different inputs and cannot establish equivalence on those seven clips.

## Selection and stopping rules

| Device hints | View cap | Minimum for early completion | Initial / extra file looks | Max face crop height |
|---|---:|---:|---:|---:|
| Reported memory ≤4 GB or ≤4 logical CPUs | 40 | 34 | 120 / 24 | 512 px |
| Other devices, including those with incomplete hints | 56 | 44 | 150 / 32 | 640 px |
| Hover and fine pointer, ≥8 GB and ≥6 logical CPUs | 81 | 62 | 200 / 48 | 640 px |

Browser hints can be rounded or absent. These budgets are provisional and do not track free memory or temperature.

- Score candidates by image detail, angular speed and pose reprojection residual. At absolute yaw ≥48° and
  absolute pitch ≤18°, reduce spacing to 72% of the plan's normal spacing.
- When the pool fills, protect representatives of occupied 6° horizontal sectors and both tilts. Try the
  most crowded, lower-quality views first. Skip an eviction if it breaks the path to a profile or loses
  required coverage. Restore the previous slot if the replacement crop fails.
- For a strong live finish, require the front, both tilts, the minimum count, and sharp views reaching
  at least 63° on each side with gaps ≤11°. Each side needs two views at or beyond 52° separated by
  at least 5° in yaw. The existing patience rules and manual finish can accept weaker coverage.
- For files, inspect the whole timeline once, then revisit likely gaps in one bounded pass.
  Interpolated poses only rank seek times. Only detected frames contribute to the reconstruction.

## Paired synthetic check

Run the [reproduction commands](README.md#adaptive-sampling-trial) from the repository root.
The fixture renders a single synthetic shape (seed 53) twice with fixed texture and different disturbance
seeds (101 and 202). Both recordings are 13 s, 640 × 720, grayscale H.264 at 30 fps with turns to about
±72° and two tilts. Projected landmarks have up to 0.7 px of perturbation per axis. The runs use the
project's pose estimation, detail measurement, sweep, photometric refinement, texture fusion and whole-head
completion. The generator and fitter share a model family, which can make absolute errors optimistic.
The fixture bypasses MediaPipe, hair segmentation and measurement of the ears and neck.

| Mode | Looks per clip | Kept A / B | Face mean (mm) | Profile mean (mm) | Head repeat P95 (mm) | Face crops (MiB) |
|---|---:|---:|---:|---:|---:|---:|
| Standard | 195 | 81 / 81 | 0.2060 | 0.2238 | 0.1516 | 50.0 |
| Finest at 15 Hz | 195 | 132 / 132 | 0.2130 | 0.2513 | 0.1309 | 82.0 |
| Finest at 30 Hz | 390 | 162 / 162 | 0.2130 | 0.2392 | 0.0977 | 100.1 |
| Adaptive small | 108 | 40 / 39 | 0.1720 | 0.2022 | 0.1552 | 24.2 |
| Adaptive phone | 130 | 53 / 52 | 0.2045 | 0.2170 | 0.0984 | 32.2 |
| Adaptive desktop | 173 | 66 / 68 | 0.2070 | 0.2444 | 0.2055 | 41.2 |

The phone plan reduced mean retained face crop storage by about 36% relative to Standard. Its profile
error rose from 0.2227 to 0.2523 mm on A and fell from 0.2249 to 0.1816 mm on B. The desktop plan had
higher mean profile error and worse outline repeatability than Standard. A single pair is too little
evidence to change the defaults. The runner uses 30 Hz for Finest to fill the pool. For the additional
15 Hz result, run `node tools/face_video/run.mjs DIR --finest` in separate copies of the two fixture
directories and repeat the scoring commands to avoid overwriting the 30 Hz results.

### What the measurements cover

- **Face** averages the two per-clip means from `score.py` over 28,881 vertices after similarity alignment.
  The per-clip measurements are rounded to three decimal places before averaging.
- **Profile** measures the absolute front edge error at 61 horizontal slices, 2 mm apart, after aligning
  corresponding face vertices. The orthographic azimuths are −90°, −75°, 75° and 90°. The two fully
  lateral projections coincide in this metric. It cannot measure skin texture or ear detail.
- **Head repeatability** compares the two completed heads after face-only alignment. At 36 azimuths,
  10° apart, compare 24 in-plane support directions per projection. Report the 95th percentile of the
  864 absolute differences. A stable template can hide inaccurate unseen surfaces. This check cannot
  establish actual back-of-head geometry, the absence of local dents or interactive rendering smoothness.
- **Crop storage** counts retained RGBA face buffers in Node at native resolution. Browser height caps
  apply only in the browser. Decoder buffers, head windows, image pyramids and GPU memory are excluded.

### Runtime and browser checks

A separate sequential rerun of clip A on a shared AMD EPYC 9V74 host took 27.88 s (Standard), 18.02 s
(Adaptive phone), 19.24 s (Adaptive small) and 75.35 s (Finest at 30 Hz) inside `reconstruct`. All four
face and head meshes matched the initial runs byte for byte. Load varied and a browser check overlapped
the Standard run. These single timings exclude decoding, detection, selection and export. They cannot
predict phone latency. The test environment used Node 24.24.0, ffmpeg 7.1.6, NumPy 2.3.5 and SciPy 1.17.0.

A headless Chromium 141 run used clip A transcoded to WebM, projected landmarks and a fixed detail score
of 10. File import retained 53 of 130 looks. Simulated live playback retained 47 of 319 looks.
Both reached about 72° on each side and met the strong completion rule. This exercised seeks, bitmap
reads and canvas crops. It did not exercise a physical camera or the full published page through GLB export.

## Before changing defaults

Repeat the scan benchmark on the held-out and stress clips with matched look rates. Include hair and
ear/neck cases and track when a part falls back to the template. With consent, collect repeated captures
and independent reference profiles across lighting, skin tones, facial motion, facial hair and glasses.
Use independent scans for metric shape comparisons. On low-, mid- and high-end Android and iOS devices,
measure cold and sustained runs, peak memory, thermal behaviour, dropped frames, failures and time from
capture to interactive preview. Inspect seams and local deformation through a full rotation.
