# PlastiCraft

Supervised multimodal agents for plastic and reconstructive surgery. One supervisor coordinates seven clinical
pathways: rhinoplasty, wound and flap follow-up, digital twins, facial motion, breast reconstruction, evidence and
teaching, and aesthetic previews. Every result passes an independent review and a surgeon's signature before it
leaves the system. You can work with it three ways:

- **in conversation**: patients, proxies, clinicians, trainees and quality staff, in the terminal or the browser;
- **through a REST API**: server-sent events, plus a task API for external workers;
- **in a visual clinical workspace**: landmark overlays, wound series, flap monitoring, lit 3D surface maps,
  motion trajectories, evidence graphs and labelled previews, plus a 3D studio that renders skin realistically and
  metric 3D twins of the face reconstructed from phone photographs.

It deploys to **https://plasti.impf.ai**, where people sign in with their impf.ai account (the TaoChronos console's
accounts); see [Sign-in and deployment](#sign-in-and-deployment).

> **Research prototype.** Every case, person, image, record and passage in this repository is synthetic. Nothing
> here establishes clinical accuracy or safety, and it is not a medical device. Outputs require clinician review.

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

A *twin* is a metric 3D model of a patient's face. It is reconstructed on the clinic's own CPU from about forty
photographs taken with an ordinary phone, and it reports how far it can be trusted.
[design/photo_to_twin.md](design/photo_to_twin.md) explains the design and what the 24 public projects in
*Multi-view 3D reconstruction with a smartphone* contribute to it. It also reports the measured results.

![The twin viewer showing a bench twin with its grade and evidence](design/figures/twin_viewer.jpg)

- **Capture** (`#/capture/<case>`). Consent comes first. The printed kit has a ChArUco scale card and a separate
  check strip (`tools/twin_kit.py`). The photographs are three rings of 12 stills at 0.45–0.7 m plus three
  hold-outs, and each one is checked for sharpness and exposure as it arrives. The browser re-encodes every
  photograph, which drops its EXIF, and hashes it. The server refuses a frame that still carries EXIF or that the
  manifest does not name.
- **Reconstruction** (`plasticraft/twin/`, one module per stage):
  - frame quality, then camera poses with COLMAP (pycolmap) and the metric scale from the card;
  - MediaPipe landmarks, which place one fixed-topology face template, so vertex *i* is the same anatomical point
    on every twin;
  - photometric refinement on quadric patches, then the appearance bake;
  - export as GLB in three levels of detail, PLY and `twin.json`.
- **Evidence and grade.** The hold-out photographs and the check strip never shape the twin. They set its grade (A,
  B or C) against fixed limits on:
  - the strip's error;
  - depth and image similarity against the hold-out photographs;
  - landmark distance;
  - the share of frames the cameras registered;
  - the share of the surface the photographs measured.

  Each vertex is marked *measured* or *inferred* and has a confidence.
- **Viewer** (`#/twin/<id>`):
  - six renderings: photoreal, as photographed, shape, confidence, provenance and regions;
  - seven standard views;
  - a measuring tool, which refuses a grade C twin;
  - each hold-out photograph beside the twin rendered from the same camera, with their colour difference and the
    parallax depth;
  - the grade with its evidence.

  The demo seeds a finished twin for case SYN-01, so the viewer works without the toolchain.

The bench has exact ground truth: four synthetic phone captures of a public head scan, three handheld and one on a
tripod. On it:

- the median surface error was 0.07–0.08 mm, and the 95th percentile 0.88–0.95 mm;
- size was right to within 0.05 %;
- every twin graded A, in about 4 minutes on a 4-core CPU.

The bench has one subject who never moves, so it favours the method. The design note lists what it cannot show.

The API server needs none of the reconstruction packages. Without them it still accepts and checks captures and
serves finished twins, and it answers a reconstruction request with `501`. The worker's packages are NumPy, SciPy,
OpenCV, pycolmap and MediaPipe (BSD and Apache-2.0), hash-locked for CPython 3.12 on x86-64 Linux. OpenCV and
MediaPipe also load `libgl1`, `libglib2.0-0`, `libegl1` and `libgles2`. To install them, fetch the face landmark
model (checked against its pinned SHA-256), render a bench capture and reconstruct it:

```bash
pip install --require-hashes -r deploy/requirements-twin.txt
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

Rendering the bench needs Node with Playwright and Chromium. To measure repeatability, reconstruct three captures
of one face and run `python -m plasticraft.twin compare twin1 twin2 twin3`.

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
| [`demo/`](demo) | Scenario engine (`engine.py --list` shows all 23) and 73 unit tests. They cover the review gate on all seven routine pathways, risk priority, one receipt for duplicate approvals, revisions, access, tools, retrieval, the API, sign-in, this kit and the 3D twins: their contracts, their API and the reconstruction's maths. | 23 scenarios, 144 checks; 73 tests pass on Python 3.10, 3.11 and 3.13. Without FastAPI the 28 API, sign-in and twin API tests skip. Without the reconstruction packages the 8 twin maths tests skip, and without `jsonschema` one schema test skips. |
| [`contracts/`](contracts) | Four JSON Schemas (task envelope, evidence card, capture manifest, twin report), four synthetic samples, and `verify.py` with 34 checks of timing, scope, versions, evidence status, captures and twins. Needs `jsonschema` 4.18 or later. | 34/34 |
| [`design/`](design) | Candidate tools and stop conditions for the seven pathways, role instructions, 30 proposed integration tests, an index of 43 candidate projects with access and licence notes, and the photo-to-twin design. | — |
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

If a patient writes that they suddenly feel worse, safety guidance comes first, the care team is paged with the
essentials only, and no tool runs. A backup clinician is paged when the deadline passes. Only a clinician can clear
an alert.

## REST API

Identity comes only from the bearer token. Privileges claimed in a request body are ignored. These examples use the
demo server and `jq`.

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
and resource grants. With the design's sample envelope, `photo.qc` 1.2.0 reports `no_scale` and the ruler retake
instruction, while any other tool is refused:

```json
{"tool":"wound.measure","ok":false,"error":{"code":"scope_denied","message":"tool_not_in_scope"}}
```

## Clinical workspace

The browser workspace at `/` shows one view per run. Every view has the agent loop, evidence cut-off and audit
trail, and the patient sees a separate portal. The pathway panels:

- **R1** photographs with detected landmarks, photo quality and calibration, change since surgery, SCHNOS.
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

If a provider is unavailable or refuses, the system falls back to the rules and records the reason.

## Sign-in and deployment

At https://plasti.impf.ai a Cloudflare Worker ([`deploy/cloudflare`](deploy/cloudflare/README.md)) serves the
workspace. Sign-in uses TaoChronos's console, which is also how chat.impf.ai signs people in:

- **One account.** You sign in with the same impf.ai account as at console.impf.ai and chat.impf.ai. The sign-in page
  (`/signin`) offers a password, an emailed code, a passkey, recovery codes and password reset, using the console's
  own steps. The Worker passes `/auth/…` and `/account/…` on to the console.
- **Signed in only.** Nothing else answers without a session: pages go to `/signin` and API calls get
  `401 {"error": "sign_in"}`.
- **The API server trusts the Worker alone.** It runs in a container that answers only requests carrying the
  Worker's token (`PLASTICRAFT_GATEWAY_TOKEN`). Each request also names the signed-in account (`X-PC-Account`),
  which the Worker takes from the console and never from the browser.
- **Who you are inside.** In demo mode, a signed-in person picks one of the synthetic identities. Otherwise
  `PLASTICRAFT_ACCOUNTS` decides which PlastiCraft user each account is.

`.github/workflows/deploy.yml` deploys from `main` once `ci.yml` passes. It needs two repository secrets:
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, from the account the console runs in. The console must also list
`https://plasti.impf.ai` in its `CONSOLE_ORIGIN`, and its Turnstile widget must list the hostname. The deployment
README covers each step, and `bash deploy/cloudflare/dev.sh` runs the whole thing locally with a stand-in console.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PLASTICRAFT_DB` | in memory | SQLite file for runs, audit, outbox and receipts |
| `PLASTICRAFT_DEMO` | `1` | Demo endpoints: token directory, clock control, scenarios, synthetic capture |
| `PLASTICRAFT_SIGNING_SECRET` | random per process | HMAC key for approval signatures (a stand-in for the hospital's signing service) |
| `PLASTICRAFT_TOKEN_SECRET` | random per process | HMAC key for scoped tool tokens |
| `PLASTICRAFT_DEV_UNLOCKED` | off | Development only: skip the tool lockfile check. Tools without a passing self-test stay disabled. |
| `PLASTICRAFT_TWIN_DIR` | a new temporary directory | Where captures, stage results and twins are kept |
| `PLASTICRAFT_TWIN_MODELS` | `~/.cache/plasticraft/twin` | Where `python -m plasticraft.twin fetch-models` puts the face landmark model |
| `PLASTICRAFT_PLANNER`, `PLASTICRAFT_DRAFT_MODEL` | `rules`, `offline` | Model providers (see above) |
| `PLASTICRAFT_GATEWAY_TOKEN` | off | Behind the sign-in gateway: answer only requests with this token in `X-PC-Gateway` and a signed-in account in `X-PC-Account` (32+ characters; the Worker sets it) |
| `PLASTICRAFT_ACCOUNTS` | none | Outside demo mode behind the gateway: a JSON object mapping each impf.ai account to a PlastiCraft user, `{"usr_…": "U-SURG-01"}`; other accounts are refused |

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
| A twin's grade follows from its own facts under fixed limits, and a missing fact fails its limit. A capture is refused without consent to reconstruct, with a field the manifest does not define (a name, a place, a device serial), or with a frame that carries EXIF or that the manifest does not name. Only surgeons erase a twin | `demo/test_twin.py`, `demo/test_twin_api.py`, `contracts/verify.py` C23–C34 |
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
                        twin_canonical_face.py (the twin's template topology)
deploy/                 hashed lockfiles (requirements-twin.txt: the reconstruction worker's); cloudflare/: the
                        plasti.impf.ai Worker, its tests and deploy script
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
