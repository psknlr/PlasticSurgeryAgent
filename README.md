# PlastiCraft

Supervised multimodal agents for plastic and reconstructive surgery. One supervisor coordinates seven clinical
pathways: rhinoplasty, wound and flap follow-up, digital twins, facial motion, breast reconstruction, evidence and
teaching, and aesthetic previews. Routine clinical reports require independent review and a surgeon's signature before
release. Reconstruction files have separate access controls and do not constitute signed reports. You can work with it three ways:

- **in conversation**: patients, proxies, clinicians, trainees and quality staff, in the terminal or the browser;
- **through a REST API**: server-sent events, plus a task API for external workers;
- **in a visual clinical workspace**: landmark overlays, wound series, flap monitoring, lit 3D surface maps,
  motion trajectories, evidence graphs and labelled previews, plus a 3D studio that renders skin realistically and
  metric 3D twins of the face reconstructed from phone photographs.

The [public capture page](https://plasti.impf.ai/) runs face detection and preview generation in the browser.
From one video of a head turning, recorded there or imported, it picks the frames and builds the model by itself.
The same video gives the hair, from its outlines and drawn as single strands along the direction the pictures show; the part no view saw
is marked as a guess. The page films in 4K where the camera can, for the strands and for the skin's fine lines.
A head with ears and a neck is joined to the face's edge, in its own skin tone. The ears and the neck are measured from
the same video where it shows them; what hair or the angle hides, and the skull, is generic and marked as an estimate.
Twenty-four Japanese and Korean hairstyles can be tried on over the fitted face, as a preview only.
Its photograph mode takes each picture by itself once the head has been at the right angle and still for half a second.
The [synthetic face lab](https://plasti.impf.ai/static/facefit/generator.html) generates a surface without a camera.
You can compare six shape edits and export a separate, unscaled OBJ. The [experimental shape prior](tools/face_prior/README.md)
is opt-in for multiview reconstruction. These previews cannot predict surgical outcomes.
The clinical workspace and API are on the same site, behind sign-in, at `/workspace` ([deployment](#sign-in-and-deployment)).

> **Research prototype.** The demo uses synthetic cases and passages, a public 3D reference scan, and simulated
> notifications and write-back. Do not enter real patient data into the shared demo. Clinical accuracy and safety
> have not been established. The offline study reader processes only files supplied locally.

[三维重建验证记录](design/validation_zh.md) · [鼻整形评估修订](design/clinical_photo_safety.md) ·
[临床流程复核](design/clinical_review_zh.md) · [Repeat the original 25 checks](tools/replay_review.py) ·
[Offline study example](demo/study_example.json)

![Architecture](figures/architecture.svg)

The implementation follows the design document *PlastiCraft: A Multimodal Agent Workflow for Plastic and
Reconstructive Surgery* (v1.0, December 2026). [`design/decisions.md`](design/decisions.md) records what was kept,
what goes further than the design's offline demo, and what a production deployment would replace.

## Pathways

| Route | Agent | What it analyses | Clinical environment (`SYN-CLINIC`) |
|---|---|---|---|
| R1 | RhinoAgent | Standardised photographs: landmarks, nasal ratios and angles, change since surgery, SCHNOS | enabled |
| R2 | ReconAgent | Calibrated wound series per site, free-flap monitoring with escalation, symptom check-ins | enabled |
| R3 | TwinAgent | Mesh-based closure simulation: scenario comparison, sensitivity, calibration against the observed scan | research only |
| R4 | MotionAgent | Facial motion clips: phase segmentation, displacement trajectories, asymmetry | pilot |
| R5 | BreastAgent | Surface scans: volumes, constrained simulation, BREAST-Q | research only |
| R6 | EvidenceAgent | Cited answers from literature, institutional policy and teaching cases; staged teaching | enabled |
| R7 | PreviewAgent | Labelled aesthetic previews after region confirmation and consent | research only |

In the research environment (`SYN-LAB`) every pathway is enabled. Quality staff can suspend any pathway at runtime.

## Quick start

The engine, agents, tools, retrieval and terminal chat use only the Python standard library (3.10 or later). The
REST API and web workspace need the `api` extra.

```bash
python3 -m pip install -e ".[api]"
```

```bash
plasticraft serve
```

Open <http://127.0.0.1:8000> and choose a synthetic user. `plasticraft tokens` lists them all: surgeons, follow-up
staff, patients, a proxy, a researcher, a quality lead, a trainee, an external surgeon and an unverified account.
Interactive API documentation is at <http://127.0.0.1:8000/docs>.

With nothing installed, run the chat or the scenarios straight from a checkout:

```bash
python3 -m plasticraft chat --as syn-surgeon-lin --time 2026-12-01T09:00:00+08:00
```

```bash
python3 -m plasticraft scenarios --all
```

## Offline research replay

Run `python -m plasticraft.study demo/study_example.json` to see a coded intake, time-limited retrieval and
longitudinal outcome report. The optional `study` extra adds local image reading, scale calibration, mask comparison
and paired landmark measurements. The CLI does not upload data or write to a case. The source labels, clinical
authorization, annotations, reference masks and externally scored domains must come from the study team.
[Manifest fields, limits and example commands](design/clinical_review_zh.md).

## 3D studio

`#/studio` in the workspace implements the PlastiCraft 3D realism review on a public reference head scan:

- a six-step material study (uniform → colour → normals → reflectance → fine bump → scattering), compared across a
  divider and measured in the nasal patch;
- a light test and the basal and close-up views, so the nasal base is checked before the skin;
- a surface check against a smoothed stand-in for template fitting;
- a labelled, reversible nose preview that never mirrors one side onto the other.

Skin uses separable screen-space subsurface scattering with a measured skin profile, plus baked ambient occlusion.
The R3 and R5 surfaces use the same renderer, with a skin preview, and R7 opens the preview on demand.
[design/3d_realism.md](design/3d_realism.md) covers the research, the choices and the licences.

The head is *Infinite, 3D Head Scan* by Lee Perry-Smith (CC BY 3.0, via three.js). three.js is MIT. Both are
vendored by `tools/vendor_3d.sh`, which pins versions and checksums.

## 3D twins from phone photographs

Choose a workflow based on the photographs you have. Both produce a **facial surface**. Hair, ears, the
back of the head, teeth, nasal cavities and deeper anatomy are outside the fitted template. Neither workflow
predicts a surgical result. A single photograph cannot provide the views these tools require.

| Available input | Entry point | Output and limits |
|---|---|---|
| Ordinary photographs without the printed kit | [Local preview](design/photo_preview.md) · `tools/photo_preview.py` | 3–12 JPEG or PNG views, ideally 5–9. Includes a frontal view and both obliques. A textured GLB with inferred geometry, normalized to unit extent. No metric grade or physical measurements. |
| One lens, printed ChArUco card and separate 120 mm check strip | [Calibrated reconstruction](design/photo_to_twin.md) · `#/capture/<case>` or `python -m plasticraft.twin run` | Target 36 fitting photographs plus 3 independent validation views. Full and reduced GLBs, PLY, textures and an evidence report. Only verified grade A surfaces with sufficient local support can yield research distances. |
| No new capture | `#/studio` or the seeded SYN-01 twin in demo mode | Public reference head or a historical synthetic reconstruction. Suitable for learning the controls and comparing material and shape. |

**Protect the files.** A face can identify someone after EXIF removal. The browser sends each selected JPEG
to the configured API. The shared gateway demo accepts declared synthetic test renders only. Its demo
identities are shared. Never upload personal or patient photographs there. The two command-line workflows
process files locally after installation and model download. Keep their inputs, outputs and working directories private.

### Public, device-local capture · 网页采集

[Open PlastiCraft Face](https://plasti.impf.ai/) on a phone or desktop. Tap 语音提示 for Mandarin audio cues.
Select 前置自拍 (front) or 后置拍摄 (rear) above the viewfinder. Quick capture starts with the front camera
and preserves photos on a switch. Only the selfie preview is mirrored. Three-ring capture starts with the rear
camera and keeps the same lens after the first accepted live shot to preserve the single-camera calibration.
Quick capture prompts you to turn your head. The three-ring protocol asks the photographer to move instead.
When framing and pose are stable, the indicator turns green and the page says “很好，可以了” once.
Choose 用公开头模试建 to try five rendered thumbnails of a public head scan (a real person, CC BY 3.0). Only the demo scales
those thumbnails to twice their original dimensions. Personal inputs retain the native resolution checks.
The separate static app uses on-device detection,
multi-view fitting, matching of skin detail and profiles between the views, and texture projection
([how close it comes](tools/face_video/README.md), on rendered videos only). Photos and video stay in this tab, and a
recording is never stored; the user saves the model.
The GLB is an **unscaled, inferred surface**. For reconstruction with physical references, export a
three-ring capture with three independent checks and run it on the private workstation.
See [capture steps, limitations and build instructions](design/browser_capture_zh.md).

### Private guided capture · 中文引导拍摄

[Set up a single-session local capture station](design/guided_capture_zh.md) with the reconstruction dependencies
and FastAPI. Start it from the repository root with `python -m plasticraft.twin.station --out ~/PlastiCraft-private`.
Use the complete URL printed by the process. A phone on the LAN requires a trusted HTTPS connection.
The Chinese UI offers pose feedback, automatic capture once the camera is on target and steady (on by default),
full-size rechecking, targeted retakes,
and a rotatable result. The browser sends frames to this workstation. Files stay there until the operator removes them.
This is a separate local process and is not enabled on the shared demo.

New reconstructions recheck the camera distribution after registration. Insufficient coverage forces grade C.
Even a global A cannot authorize unsupported nasal tip readings. Experimental profile refinement is off by default.

### Calibrated capture and review

1. Print the [kit](plasticraft/api/static/kit/plasticraft-capture-kit.svg) at actual size and verify its 100 mm
   rule independently. Keep the subject still under diffuse illumination. At 45–70 cm take three rings of
   12 photographs and reserve separate frontal, oblique and profile images. Use the [capture guide](design/photo_to_twin.md#4-capture)
   for camera angles, consent and retake criteria.
2. The worker needs at least 20 usable fitting images both before and after registration. It rejects duplicate
   or nearly identical frames, verifies camera geometry, fits and refines the face, checks surface conflicts,
   then bakes appearance. The report distinguishes geometric support from colour coverage.
3. Open `#/twin/<id>` with WebGL 2. The nine camera presets include the nasal base, nose, eyes and lips.
   Up to eight displays are available. Compare uses the same geometry under studio lighting and clay shading.
   Use Confidence and Provenance for shape, and Colour source for photographed versus filled colour on new exports.
   Older meshes can lack the latter attribute.
4. **B and C are for viewing only.** A also requires matching geometry, units, SHA-256 and quality evidence.
   Each endpoint must be directly supported with confidence ≥ 0.5. For a picked point, all three triangle vertices
   have to pass. The values are straight-line chords between surface points. The template's nasal base-to-tip
   chord is distinct from the perpendicular projection ratio in R1. A small surface residual cannot establish
   the accuracy of an anatomical landmark.

[Current validation notes](design/validation_zh.md) · [Grading, precision, recall and F-score](design/photo_to_twin.md#6-verification-and-grade)

The [historical four-run benchmark](design/photo_to_twin.md#7-historical-synthetic-benchmark) used a single rigid
public head. Its original median point-to-surface distances of 0.07–0.08 mm and four A grades belong to the
earlier implementation. Its old `f_score` was one-way precision. Current reports separate precision, recall
within the evaluated footprint and their harmonic mean. The older demo GLB is retained for illustration.
On four bench captures, the current version graded A on all four. Its whole-face 95th percentile was 0.34–0.44 mm
and its two-way F-score at 1 mm was 0.865–0.868. Each twin reported 5–7 of the 8 research chords, because the
rest had an inferred endpoint. A twin took about two minutes on four cores, and a second run of the same capture
gave the same files, byte for byte. Four more captures rendered at a phone's 12 megapixels, one with its
principal point 39 px off the centre, also graded A, in 4.5–5.6 minutes and within 7.2 GiB of memory. These are
captures of one synthetic head, not a clinical validation.
See [current bench results](design/photo_to_twin.md#current-bench-results).
`run --hold-landmarks` is an experimental variant that trades a little surface accuracy for steadier distances
between repeat captures ([5.3](design/photo_to_twin.md#53-template-and-fit)).

### Worker setup and local example

The [worker lockfile](deploy/requirements-twin.txt) targets CPython 3.12 on x86-64 Linux with NumPy 2.5.5,
SciPy 1.18.1, OpenCV contrib 5.1.0.95, pycolmap 4.2.1 and MediaPipe 0.10.32. Use an isolated environment with
one OpenCV distribution. Linux system libraries include `libgl1`, `libglib2.0-0`, `libegl1` and `libgles2`.
These commands assume the repository root. The first two steps use the network. The model download is
verified against the pinned SHA-256.

```bash
python -m pip install --require-hashes -r deploy/requirements-twin.txt
python -m plasticraft.twin fetch-models
```

For a local preview, use only an authorized set of images. Use a new output filename.

```bash
python tools/photo_preview.py --authorized --out preview.glb front.jpg left25.jpg left40.jpg right25.jpg right40.jpg
python tools/offline_viewer/pack.py preview.glb review.html
```

For a calibrated synthetic example, install Node, Playwright and its Chromium browser for the bench renderer.
Use fresh output directories for each capture. The truth directory is used only in evaluation.

```bash
python -m plasticraft.twin.bench --out bench1 --seed 1 --scenario handheld
python -m plasticraft.twin run bench1/capture --out twin1 --truth bench1/truth
```

The server can display existing twins without the worker. Reconstruction and temporary non-synthetic
capture requests return HTTP 501 when the worker is unavailable. The capture page distinguishes storage
from reconstruction. See [access and retention](design/photo_to_twin.md#consent-privacy-and-access) for
temporary processing, case-record consent and deletion.

## Engineering kit

These are the design's commands (p. 26). Each directory stands on its own.

```bash
cd demo
python3 -B engine.py --all
python3 -B engine.py --scenario risk_preview
python3 -B -m unittest -v
cd ../contracts
python3 -B verify.py
```

| Directory | Contents | Result |
|---|---|---|
| [`contracts/`](contracts) | Four JSON Schemas (task envelope, evidence card, capture manifest, twin report), four synthetic samples, and `verify.py` with 34 checks of timing, scope, versions, evidence status, captures and twins. Needs `jsonschema` 4.18 or later. | 34/34 |
| [`design/`](design) | Candidate tools and stop conditions for the seven pathways, role instructions, 30 proposed integration tests, an index of 43 candidate projects with access and licence notes, and the photo-to-twin design. | — |
| [Demo and tests](demo) | Workflow, review, delivery, retrieval, API, identity and offline study regressions. | 23 scenarios with 144 checks. Run discovery above for the current test count. API and image tests require their optional dependencies. |
| [Independent replay](tools/replay_review.py) | Run from the repository root using `python -B tools/replay_review.py --strict`. This is also one test in the API suite. | 25 synthetic checks in groups A–H. |
| [`figures/`](figures) | Editable SVGs: architecture, agent loop, retrieval. | — |

## Conversation

The same conversation agent serves the browser and the terminal, and makes the same calls as the API. It checks
every message for risk before anything else. This terminal session runs Case A from the design: the surgeon starts
a review, answers its one question, then signs. Afterwards the patient sees only the signed summary.

```text
surgeon> review SYN-01 R1 R2 R6 follow-up question: what changed after rhinoplasty?
  Started RUN-SYN-01-001 (R1, R2, R6, followup).
  ▸ RUN-SYN-01-001 NEED_INPUT · revision 1 · rounds 2 · calls 7
  ? [GAP-MIRROR-SYN-01-PHOTO-POST-PROFILE] Was the side photo mirrored?  (Not mirrored, right side; …)

surgeon> right side, not mirrored
  Recorded (answered GAP-MIRROR-SYN-01-PHOTO-POST-PROFILE). RUN-SYN-01-001 is now PENDING_APPROVAL, revision 2.

surgeon> approve
  RUN-SYN-01-001 revision 2: 17 supported, 0 removed by the reviewer, 0 flag(s). The signature
  covers this version only. To sign, reply: sign 36c1d607

surgeon> sign 36c1d607
  Signed and released RUN-SYN-01-001 (revision 2). Outbox: ehr_writeback, patient_portal.

surgeon> /as syn-patient-01
patient> Show me my results
  Summary signed by Dr. Lin (synthetic surgeon) on 2026-12-01:
  • Measured on your photographs, the width of the base of your nose is narrower than before surgery
    (about 3 mm).
  …
  • Measured on your photographs, the angle between your nose and upper lip is larger than before
    surgery (about 12 degrees).
  …
  • Photographs show the shape of your nose. They cannot show how well you breathe; your care team
    may ask you to complete a short breathing questionnaire.
```

When a risk rule fires, safety guidance takes priority. The simulator records primary and backup delivery attempts
separately from acknowledgement. A failed delivery or missed acknowledgement may require manual intervention.
An unresolved alert blocks further routine work for that case. No real clinician is paged.

## REST API

The local demo uses bearer tokens. A configured gateway also requires server-verified account headers.
The server ignores privileges claimed in a request body. The examples use the local demo and `jq`.

```bash
B=http://127.0.0.1:8000
AUTH="Authorization: Bearer syn-surgeon-lin"
RUN=$(curl -s -X POST $B/v1/runs -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"case_ref":"SYN-03","purpose":"followup","routes":["R2"]}' | jq -r .run.run_id)
curl -s $B/v1/runs/$RUN/review -H "$AUTH" > review.json   # draft, claims, revision, approval_digest
curl -s -X POST $B/v1/runs/$RUN/decisions -H "$AUTH" -H 'Content-Type: application/json' \
  -d "$(jq -c '{decision: "approve", revision, digest: .approval_digest}' review.json)" | jq -c '{state: .run.state, dispatch}'
```

```json
{"state":"RELEASED","dispatch":[{"outbox_id":"OUT-RUN-SYN-03-002-r1-ehr_writeback","status":"delivered","receipt":"RCPT-OUT-RUN-SYN-03-002-r1-ehr_writeback"}]}
```

A decision is bound to the revision and digest of the draft the surgeon reviewed. A stale revision or a changed
draft returns `409`, and a repeated approval returns `idempotent_replay` without a second receipt. A signature is
valid for 15 minutes unless the signer asks for less; an `expires_at` more than 30 minutes ahead is refused. Write-backs go
through a transactional outbox keyed by institution, task, revision, action, payload digest and destination.

| Group | Endpoints |
|---|---|
| Runs | `POST /v1/runs`, `GET /v1/runs`, `GET /v1/runs/{id}`, `POST /v1/runs/{id}/events` (answers, edits, retakes; `event_id` deduplicates, `expected_revision` or `If-Match` refuses stale writes), `POST /v1/runs/{id}/advance`, `GET /v1/runs/{id}/results`, `/audit`, `/outbox` |
| Review | `GET /v1/runs/{id}/review`, `POST /v1/runs/{id}/decisions` |
| Streams | `GET /v1/runs/{id}/stream`, `GET /v1/stream` (server-sent events; `follow=false` replays and closes; patients receive state changes only) |
| Conversation | `POST /v1/conversations`, `POST /v1/conversations/{id}/messages`, `GET /v1/conversations/{id}` |
| External workers | `POST /v1/tasks` (a task envelope), `POST /v1/tasks/{id}/calls` (scoped tool calls), `POST /v1/tasks/{id}/results` |
| Knowledge | `GET /v1/knowledge/search`, `GET /v1/knowledge/graph` |
| Safety and governance | `GET /v1/escalations`, `POST /v1/escalations/{id}/acknowledge`, `/resolve`, `GET /v1/pathways`, `PUT /v1/pathways/{route}`, `GET /v1/tools`, `GET /v1/tools/{name}` |
| Cases and media | `GET /v1/cases`, `GET /v1/cases/{ref}`, `GET /v1/records/{ref}`, `GET /v1/artifacts/{id}`, `GET /v1/assets/{ref}.svg`, `GET /v1/runs/{id}/previews/{variant}.svg` |
| Twins | `GET /v1/twins/protocol`, `POST /v1/twins` (a capture manifest), `PUT /v1/twins/{id}/frames/{file}`, `POST /v1/twins/{id}/reconstruct` (`501` without the reconstruction packages), `GET /v1/twins`, `GET /v1/twins/{id}`, `/report`, `/files/{path}`, `DELETE /v1/twins/{id}` (surgeons) |
| Service | `GET /v1/healthz`, `/v1/meta`, `/v1/metrics`, `/v1/whoami`, `/v1/clock`, `/v1/scenarios`; demo only: `/v1/directory`, `POST /v1/clock`, `POST /v1/scenarios/{name}/run`, `POST /v1/demo/capture` |

External workers receive a task envelope (see [`contracts/task_envelope.schema.json`](contracts/task_envelope.schema.json))
and a signed token. The token grants only the tools that remain after intersecting user rights, policy, the task
and resource grants. With the design's sample envelope, `photo.qc` 1.4.0 reports `no_scale` and the ruler retake
instruction, while any other tool is refused:

```json
{"tool":"wound.measure","ok":false,"error":{"code":"scope_denied","message":"tool_not_in_scope"}}
```

## Clinical workspace

The browser workspace at `/` shows one view per run. Every view has the agent loop, evidence cut-off and audit
trail, and the patient sees a separate portal. The pathway panels:

- **R1** synthetic landmarks, image quality, in-plane calibration, signed offsets, perpendicular Goode projection and SCHNOS. [Scope and safety checks](design/clinical_photo_safety.md).
- **R2** wound timeline with the evidence cut-off, calibrated areas per site, free-flap monitoring, patient reports.
- **R3** surface-strain maps for each closure scenario, sensitivity, assumptions, prediction error against the observed scan.
- **R4** displacement trajectories synchronised with the video frame, peaks per side, asymmetry index.
- **R5** volumes, constrained simulation, BREAST-Q.
- **R6** cited evidence with contrary passages and exceptions, the knowledge graph, staged teaching cases.
- **R7** preview outline with protected features, pre-generation checks, labelled previews.

The report view shows each claim with its label (*measured*, *patient-reported*, *simulation*, *generated preview*
and so on), its sources and the reviewer's verdict. It also has the signing control. The workspace has light and
dark themes, and its measurement charts can switch to a data table.

## Language models

Planning and drafting are deterministic and run offline by default. Two optional providers fit behind the same
interfaces. Whichever one is used, the policy service validates every plan it proposes, and the independent
reviewer checks every statement it drafts.

| Provider | Enable with | Notes |
|---|---|---|
| Rules (default) | — | Offline and deterministic. |
| On-premises endpoint | `PLASTICRAFT_PLANNER=local`, `PLASTICRAFT_DRAFT_MODEL=local`, `PLASTICRAFT_LOCAL_LLM_URL`, `PLASTICRAFT_LOCAL_LLM_MODEL`, optional `PLASTICRAFT_LOCAL_LLM_KEY` | Any chat-completions endpoint inside the institution; standard library only. |
| Claude | `pip install ".[claude]"`, `PLASTICRAFT_ALLOW_EXTERNAL_LLM=1`, `PLASTICRAFT_PLANNER=claude` and/or `PLASTICRAFT_DRAFT_MODEL=claude` | Model `claude-opus-5-5` (override with `PLASTICRAFT_CLAUDE_MODEL`). Uses structured outputs, adaptive thinking and server-side refusal fallbacks. Receives only de-identified planning facts and coded claim summaries, never images, names or record text. |

Credentials for Claude:

```bash
ant auth login   # or set ANTHROPIC_API_KEY
```

If a provider is unavailable or refuses, the supervisor records the fallback. Model interpretations require review.
The health endpoint distinguishes requested and configured providers. Per-run metadata also records fallbacks.
When model adapters are enabled, startup skips the preloaded demo runs to avoid sending any requests during seeding.

## Sign-in and deployment

One site, [plasti.impf.ai](https://plasti.impf.ai/), served by one [Cloudflare Worker](deploy/cloudflare/README.md):

| Address | What | Who |
|---|---|---|
| `/` | The capture page (`web/facefit`) | Anyone, with no sign-in. Photos stay on the device. |
| `/static/…` | The files of both: the capture page's under `static/facefit/` (with the sample viewer and the guide), the workspace's beside them | Anyone |
| `/signin` | The sign-in page | Anyone |
| `/workspace` | The clinical workspace | Signed-in people |
| `/v1/…`, `/docs` | The API, in a container | Signed-in people |

- **The capture page** has no clinical API. `python tools/build_browser.py --workspace --out <dir>` builds the
  Worker's files: the capture page from source, with the workspace's files beside it. The MediaPipe runtime comes from
  its npm package, checked against npm's integrity value, and the face model from the URL the twin worker pins. The
  guide and the public-scan sample come from the `gh-pages` branch, so keep that branch. Every file must match
  `web/facefit/assets.lock.json`. Without `--workspace` the tool builds the capture page alone, a static site for any
  host (`--cname` adds a GitHub Pages custom domain).
- **One account.** You sign in with the same impf.ai account as at console.impf.ai and chat.impf.ai. The sign-in page
  (`/signin`) offers a password, an emailed code, a passkey, recovery codes and password reset, using the console's
  own steps. The Worker passes `/auth/…` and `/account/…` on to the console.
- **Signed in only.** Apart from the capture page, the sign-in page and the static files, nothing answers without a
  session: pages go to `/signin` and API calls get `401 {"error": "sign_in"}`.
- **The API server trusts the Worker alone.** It runs in a container that answers only requests carrying the
  Worker's token (`PLASTICRAFT_GATEWAY_TOKEN`). Each request also names the signed-in account (`X-PC-Account`),
  which the Worker takes from the console and never from the browser.
- **Who you are inside.** In demo mode, a signed-in person picks one of the synthetic identities. Otherwise
  the gateway maps accounts to identities in the configured directory. The default non-demo directory, case
  store and knowledge base are empty. A mapping alone cannot create a clinician account. Use separate databases.

`.github/workflows/deploy.yml` deploys from `main` once `ci.yml` passes. It needs two repository secrets,
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, from the account the console runs in. The address is
`https://plasti.impf.ai` unless the repository variable `SITE_URL` names another. Until the first deploy, GitHub Pages
serves the capture page alone at plasti.impf.ai. That deploy moves the name to the Worker: it replaces that one DNS
record (a CNAME to `psknlr.github.io`) and stops at any other record it did not make. The console must list
`https://plasti.impf.ai` in `CONSOLE_ORIGIN`, and its Turnstile widget must list the hostname. The deployment README
covers each step, and `bash deploy/cloudflare/dev.sh` runs the whole thing locally with a stand-in console.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PLASTICRAFT_DB` | in memory | SQLite file for runs, audit, outbox and receipts |
| `PLASTICRAFT_DEMO` | `1` | Use demo identities, cases, clock and endpoints. Setting 0 disables those fixtures. Institution adapters must be supplied separately. |
| `PLASTICRAFT_SIGNING_SECRET` | random per process | HMAC key for approval signatures (a stand-in for the hospital's signing service) |
| `PLASTICRAFT_TOKEN_SECRET` | random per process | HMAC key for scoped tool tokens |
| `PLASTICRAFT_DEV_UNLOCKED` | off | Development only: skip the tool lockfile check. Tools without a passing self-test stay disabled. |
| `PLASTICRAFT_TWIN_DIR` | a new temporary directory | Private worker storage for captures, stage results and twins. Keep the root outside the static web tree. |
| `PLASTICRAFT_TWIN_MODELS` | `~/.cache/plasticraft/twin` | Where `python -m plasticraft.twin fetch-models` puts the face landmark model |
| `PLASTICRAFT_TWIN_THREADS` | the cores the worker may use | Threads for structure from motion, the refinement and the texture bake (a whole number, 1 or more; the refinement and the bake use at most eight). Feature extraction runs fewer when they would not fit in half the memory: a thread needs about 2.2 GiB for 12-megapixel frames. The twin is the same at any count. |
| `PLASTICRAFT_PLANNER`, `PLASTICRAFT_DRAFT_MODEL` | `rules`, `offline` | Model providers (see above) |
| `PLASTICRAFT_GATEWAY_TOKEN` | off | Behind the sign-in gateway: answer only requests with this token in `X-PC-Gateway` and a signed-in account in `X-PC-Account` (32+ characters; the Worker sets it) |
| `PLASTICRAFT_ACCOUNTS` | none | Outside demo mode behind the gateway: a JSON object mapping each impf.ai account to a user of the institution's directory, `{"usr_…": "<user id>"}`. Outside demo mode the directory starts empty (the synthetic `U-SURG-01` exists only in demo mode), so a mapping alone signs nobody in; other accounts are refused with `403 no_role` |

`plasticraft serve` accepts `--host`, `--port`, `--db`, `--time` (simulated clock start) and `--no-seed`.

## Safety properties and where they are tested

| Property | Tests |
|---|---|
| Every routine pathway stops for review; nothing is written back without a signature on the current draft | `demo/test_review_gate.py`, scenario `duplicate_approval` |
| Risk takes priority: a preset flag means zero tool calls; free-text risk puts guidance first and pages with essentials only | `demo/test_safety.py`, scenarios `risk_preview`, `case_b_free_text`, `r2_flap_alert` |
| A model cannot clear an escalation; a missed deadline reaches the backup; a resolved run never resumes on its own | `demo/test_safety.py` |
| Duplicate approvals and retried deliveries produce one receipt per destination | `demo/test_approvals.py` |
| Late, stale and duplicate events are quarantined or refused; records visible after the cutoff are excluded | `demo/test_revisions.py`, scenario `temporal_cutoff` |
| Claimed privileges are stripped; tools are the intersection of rights, policy, task and resource grants | `demo/test_access.py`, `demo/test_api.py` |
| Tools without a self-test, or whose code differs from the approved lockfile, are disabled | `demo/test_tools.py` |
| Retrieval reports contrary evidence and exceptions, and refuses out-of-scope, superseded and injected passages | `demo/test_retrieval.py` |
| Frame checks, consent, clinical holds, role restrictions and capture retention | `demo/test_capture_quality.py`, `demo/test_twin_api.py`, `demo/js/capture.test.mjs` |
| Pose, surface integrity, withheld measurements, camera and grade evidence | `demo/test_twin.py`, `demo/test_surface_fidelity.py`, `demo/test_twin_quality.py`, `demo/js/twin_evidence.test.mjs` |
| Nonmetric preview and clinical photo safeguards | `demo/test_photo_preview.py`, `demo/test_clinical_photo_safety.py` |
| A video becomes a model on the device, with few enough frames, refusal of weak evidence and no upload | `demo/js/sweep.test.mjs`, `demo/js/photometric.test.mjs`, CI jobs `capture-page`, `capture-most` |
| Only signed-in impf.ai accounts reach the workspace and API; the server answers its gateway alone, and a browser cannot name the account | `demo/test_signin.py`, `deploy/cloudflare/test/gate.test.mjs` |

## Repository layout

```text
plasticraft/            the package (engine: standard library only)
  agents/               supervisor, intake, specialists R1–R7, reviewer, writer, approvals, escalation, conversation
  tools/                25 versioned tools, gateway, registry and its lockfile (registry.lock.json)
  retrieval/            BM25 + hashed n-gram vectors, rank fusion, rerank, exceptions, knowledge graph
  synthetic/            synthetic cases, images, meshes and motion clips with real geometry
  llm/                  rules, on-premises and Claude providers
  twin/                 3D twins from phone photographs: capture rules and jobs (standard library), the
                        reconstruction stages (deploy/requirements-twin.txt), bench/ (synthetic captures with
                        ground truth)
  api/                  FastAPI service, the web workspace and its sign-in page (static/)
demo/  contracts/  design/  figures/    the engineering kit (see above)
tools/                  vendor_3d.sh (the 3D studio's assets), twin_kit.py (the printed capture kit),
                        twin_canonical_face.py (template topology), photo_preview.py (nonmetric local preview)
deploy/                 hashed lockfiles (requirements-twin.txt: the reconstruction worker's); cloudflare/: the
                        optional workspace Worker, its tests and deploy script
Dockerfile              the API server's image, as the Worker runs it
.github/workflows/      ci.yml (tests, the image), deploy.yml (Cloudflare, from main)
```

Development checks:

```bash
python3 -m pip install -e ".[dev]"
python3 -m pyflakes plasticraft demo contracts tools
```

```bash
node --test demo/js/*.test.mjs deploy/cloudflare/test/*.test.mjs
```

The Node tests (Node 20 or later) cover the 3D maths: weld counts, landmarks, the skin tables, ambient occlusion
and the reversibility of the nose edits.

After an intentional change to a tool, re-approve its version with `plasticraft tools --lock` and commit the updated
lockfile.
