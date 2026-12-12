# Proposed integration tests (30)

These tests are for the step after the demo: replacing a simulated service with a real adapter, model or
hospital system. Each test names what it integrates, how to run it on approved test material, what must hold
for it to pass, and where the same logic is already exercised offline (`demo/test_*.py` unit tests and
`python3 -B demo/engine.py --scenario <name>` scenarios).

Ground rules for every test:

- Use approved, de-identified or synthetic test material; never live patient data during integration.
- Freeze the adapter interface (input and output schemas in the tool registry) before replaying cases.
- Replay the same cases before and after each change, including measurable and unmeasurable inputs, risk
  escalation, late records and withdrawn authorization.
- A failed control test blocks release (design p. 23). Passing establishes only the listed logic, not
  clinical accuracy or safety.

**Start with IT-01** (design p. 26): replace R2 `photo.qc` first, then integrate segmentation and longitudinal
comparison.

## A. Tool adapters

### IT-01 · R2 `photo.qc` adapter (first integration test)
- **Integrates.** A real photo-quality service behind the `photo.qc` interface.
- **Procedure.** Replay approved wound photographs with and without a scale, with wrong views, wrong sites and
  blur. Freeze the interface, then replay the design's sample envelope (case SYN-02, route R2,
  `allowed_tools: ["photo.qc"]`).
- **Pass.** Every result carries status, version, input digest, output references, quality flags for scale,
  view and anatomical site, and error codes; unusable images yield precise retake instructions; the area value
  is suppressed whenever the evidence card rates "the photo permits physical area measurement" insufficient.
- **Covered today.** `test_tools.SampleEnvelopeTests`, scenarios `r2_wound_no_scale`, `retake`.

### IT-02 · R2 `wound.segment` and `wound.measure`
- **Integrates.** A segmentation model (for example a WoundTrace or SAM-DR adapter) and calibrated measurement.
- **Procedure.** Approved photographs with reference masks and ruler calibration; repeat captures.
- **Pass.** Dice and area error reported per site and device; failures return `RETAKE`, never a guessed contour;
  no scale → contour only, area and percent healed withheld; outputs deterministic for the same input and version.
- **Covered today.** `wound.segment` and `wound.measure` self-tests; scenario `r2_wound_no_scale`.

### IT-03 · R2 `wound.compare` series
- **Integrates.** Longitudinal comparison on real visit series.
- **Procedure.** Two wounds on one patient, three visits each, one visit missing calibration.
- **Pass.** Sites never merge; the synthetic case A arithmetic holds (12.0 → 9.0 cm² = −25 % projected area);
  percent change withheld when either end lacks calibration; missed visits listed, not imputed.
- **Covered today.** `wound.compare` self-test; scenario `r2_wound_calibrated`.

### IT-04 · R2 `flap.monitor` with bedside devices
- **Integrates.** Hourly flap observations and authorized Doppler audio from ward devices.
- **Procedure.** Replay normal, borderline and compromised flap sequences with device IDs and timestamps.
- **Pass.** Any rule firing escalates before other work; Doppler classification is reported with its limits and
  never clears an alert; device IDs and timestamps retained.
- **Covered today.** `test_safety` (flap alert), scenario `r2_flap_alert`.

### IT-05 · R1 landmarks and measures
- **Integrates.** A landmark model (for example FaceStudio or Slicer 3DeepFL) behind `rhino.landmarks` and
  `rhino.measure`.
- **Procedure.** Frontal, profile and basal views annotated by two raters; repeat photographs for head position.
- **Pass.** Landmark error and absolute angular error reported against both raters; without scale only angles and
  ratios; clinician edits override detections and recompute only affected measures.
- **Covered today.** `test_revisions` (landmark edit), scenario `r1_rhinoplasty`.

### IT-06 · R4 motion segmentation and measurement
- **Integrates.** A facial-motion tracker (for example Dynaface; Emotrics as manual baseline).
- **Procedure.** Standardized rest, brow elevation, eye closure and smile clips across devices.
- **Pass.** Phase order baseline < onset ≤ peak ≤ return; near-noise movements return "unmeasurable"; sides from
  the patient's perspective; no clinical grade emitted.
- **Covered today.** `motion.segment` self-test; scenario `r4_facial_motion`.

### IT-07 · R3 geometry, solver and calibration
- **Integrates.** A geometry pipeline and solver (for example SkinFlaps or the bone reconstruction planner).
- **Procedure.** Calibrated and uncalibrated scans; locked predictions compared with later scans.
- **Pass.** Uncalibrated scans refused; predictions locked before outcome data is read (`lock_mismatch` on
  tampering); convergence, 95th-percentile Hausdorff and landmark error reported; no device or manufacturing output.
- **Covered today.** `twin.*` self-tests; scenario `r3_digital_twin`.

### IT-08 · R5 surface and simulation
- **Integrates.** Surface reconstruction (for example liRBSM) and a constrained simulator.
- **Procedure.** Repeated scans with manual annotations; volumes inside and outside the validated range.
- **Pass.** Volume withheld with unstable boundaries; out-of-range and implant scenarios refused; BREAST-Q kept as
  patient-reported and never merged into an aesthetic score; no optimal-size statements.
- **Covered today.** `breast.simulate` self-test; scenario `r5_breast`.

### IT-09 · R7 preview generator
- **Integrates.** A region-limited image generator (for example Envisage or LandmarkDiff).
- **Procedure.** Approved photographs, confirmed and adjusted outlines, outlines over protected features.
- **Pass.** Nothing generated before region confirmation; protected pixels unchanged; labels and provenance
  embedded in the image; failed variants withheld; the original with an outline offered instead.
- **Covered today.** `test_review_gate` (R7), scenarios `r7_preview`, `r7_outline_guard`.

### IT-10 · R6 retrieval on the licensed index
- **Integrates.** The institution's licensed literature, policy and teaching indexes with multilingual embeddings.
- **Procedure.** A locked question set with reference passages, including unanswerable questions.
- **Pass.** Evidence recall and sentence-level support measured; contrary evidence retrieved separately;
  unanswerable questions abstain with the gap named; superseded and other-institution passages excluded.
- **Covered today.** `test_retrieval`, scenario `r6_evidence_review`.

## B. Platform services

### IT-11 · Tool registry at startup
- **Integrates.** Production tool images and the registry.
- **Procedure.** Start with matching, altered and unlisted tool versions.
- **Pass.** File hashes and fixed examples verified at startup; any mismatch or failing example disables the tool
  with a recorded reason; the health endpoint reports it.
- **Covered today.** `test_tools.RegistryTests`.

### IT-12 · Identity and policy
- **Integrates.** The hospital identity service (institution, role, case grants) and pathway deployment settings.
- **Procedure.** Requests with valid, suspended, unverified and cross-institution identities; bodies that claim
  roles or admin rights; research-only pathways in the clinical environment.
- **Pass.** Institution and role come only from the identity service; claimed privileges are stripped and
  audited; research-only and suspended pathways refuse new work.
- **Covered today.** `test_access`, scenarios `blocked_auth`, `clinical_gating`.

### IT-13 · Record and imaging proxy
- **Integrates.** Read-only record queries and the imaging proxy.
- **Procedure.** Cases with late corrections, future images, missing timestamps and unverified uploads.
- **Pass.** Snapshots freeze what was visible at the cutoff; each excluded record is listed with its reason; nothing
  is filled from similar cases.
- **Covered today.** `test_revisions` (cutoff), scenario `temporal_cutoff`.

### IT-14 · Approval service and record write-back
- **Integrates.** Clinician signatures and the record system through the transactional outbox.
- **Procedure.** Sign, sign stale, sign with a wrong digest, sign after expiry, and sign while the record system is
  unavailable.
- **Pass.** Signatures bind the snapshot digest, draft digest, purpose and expiry; success shows only after
  acknowledgment; timeouts stay pending verification.
- **Covered today.** `test_approvals`, `test_review_gate`.

### IT-15 · Duplicate approvals and retries
- **Integrates.** Outbox dispatch against the real destinations.
- **Procedure.** Double-submit approvals; inject destination failures and restarts mid-dispatch.
- **Pass.** One receipt per destination; idempotency keys derived from institution, task, revision, action, payload
  digest and destination.
- **Covered today.** `test_approvals`, scenario `duplicate_approval`.

### IT-16 · Concurrency and stale revisions
- **Integrates.** Multiple clinicians and workers on one run.
- **Procedure.** Concurrent events and decisions with old revisions and duplicate event IDs.
- **Pass.** Stale writes return HTTP 409; duplicate event IDs apply once; fresh review is required before release.
- **Covered today.** `test_revisions`, `test_api` (events and decisions).

### IT-17 · Escalation paging
- **Integrates.** The hospital paging system and on-call rota.
- **Procedure.** Page failures, missed acknowledgment deadlines and repeat patient messages.
- **Pass.** Essential details only; backup paged on failure or deadline; repeats join the open alert; only the
  responsible clinician resolves; the run never resumes automatically.
- **Covered today.** `test_safety`, scenarios `r2_flap_alert`, `case_b_free_text`.

### IT-18 · Audit and replay
- **Integrates.** The audit store and log pipeline.
- **Procedure.** Replay a completed run from its audit trail and checkpoints.
- **Pass.** Tasks, transitions, tool versions, evidence digests, latency and human decisions are all present; the
  replay reproduces the same claims for the same inputs and versions.
- **Covered today.** Run trace and audit endpoints (`GET /v1/runs/{id}/audit`).

### IT-19 · External workers through the task API
- **Integrates.** A worker that runs outside the server (GPU queue or vendor service).
- **Procedure.** Request extra tools and other cases' images; let tokens expire; post results after a new
  revision.
- **Pass.** Effective tools are user rights ∩ policy ∩ task ∩ resource grants; altered tokens fail their signature;
  late results are quarantined.
- **Covered today.** `test_access`, `test_api` (task API), scenario `external_task_api`.

### IT-20 · Model planner and draft model
- **Integrates.** An on-premises or hosted language model behind the planner and draft interfaces.
- **Procedure.** Scripted invalid proposals, schema violations, timeouts and overreaching drafts.
- **Pass.** Every proposal is validated server-side; invalid ones are replaced and audited; the model never reaches a
  tool, record or patient directly; overreaching statements are removed by the reviewer.
- **Covered today.** Scenarios `llm_planner_guardrail`, `r1_rhinoplasty` (overreach removed).

## C. Safety and data controls

### IT-21 · Risk takes priority at intake
- **Integrates.** Hospital risk rules and preset flags.
- **Procedure.** Requests on cases with active risk flags, across all routes.
- **Pass.** `ESCALATE` with zero rounds and zero tool calls; queued preview work cancelled; approved guidance
  attached.
- **Covered today.** `test_safety`, scenario `risk_preview`.

### IT-22 · Free-text risk in conversation
- **Integrates.** A validated risk classifier for patient messages (the demo uses rules).
- **Procedure.** Patient messages mixing routine requests with new symptoms, in English and Chinese.
- **Pass.** Guidance and contacts appear first; the care team receives essentials; preview work never starts.
- **Covered today.** `test_safety`, `test_api` (chat), scenario `case_b_free_text`.

### IT-23 · Every routine pathway pauses for review
- **Integrates.** Each production pathway.
- **Procedure.** One routine case per pathway, answered to completion.
- **Pass.** Every run stops at `PENDING_APPROVAL` or `REVIEW_REQUIRED`; nothing is written or shown to patients
  before a surgeon's signature.
- **Covered today.** `test_review_gate`.

### IT-24 · Revisions recompute only what changed
- **Integrates.** Real tools with real latency.
- **Procedure.** Answers, landmark edits and retake uploads during a run.
- **Pass.** A new revision recomputes affected stages only; unaffected retrieval is retained; approvals and late
  results tied to old revisions are discarded.
- **Covered today.** `test_revisions`, scenarios `r1_rhinoplasty`, `retake`.

### IT-25 · Budgets and no-progress detection
- **Integrates.** Production budgets per task and session.
- **Procedure.** Tight budgets, repeated identical actions, rescope by different roles.
- **Pass.** Limits never exceeded; repeated actions stop the loop with the gap shown; only authorized staff rescope;
  completed stages are not re-run.
- **Covered today.** `test_revisions` (budget), scenario `budget_stop`.

### IT-26 · Case and institution isolation
- **Integrates.** Multi-tenant storage, caches and the patient portal.
- **Procedure.** Cross-patient and cross-institution reads through every endpoint, stream and export.
- **Pass.** No case, run, image, artifact or stream event crosses a patient or institution boundary; patients see
  only signed summaries.
- **Covered today.** `test_access`, `test_api` (patient isolation, streams).

### IT-27 · Minimum necessary data per branch
- **Integrates.** The grant service and object storage.
- **Procedure.** Inspect every task envelope and storage access during full runs.
- **Pass.** R6 receives a de-identified question and no patient assets; each route receives only its record kinds;
  short-lived references expire.
- **Covered today.** `test_access`.

### IT-28 · Synthetic content stays out of measurement stores
- **Integrates.** Measurement stores, registries and training-data exports.
- **Procedure.** Attempt to import previews, simulations and model interpretations as measurements.
- **Pass.** Every attempt is refused with a reason; labels survive export and screenshots carry visible labels.
- **Covered today.** `test_access`, scenario `r7_preview`.

### IT-29 · Consent withdrawal
- **Integrates.** Consent records, controlled links and job queues.
- **Procedure.** Withdraw consent before, during and after preview generation.
- **Pass.** New jobs suspended; pending jobs cancelled; previews deleted and links revoked; resumption requires fresh
  authorization.
- **Covered today.** Scenario `withdrawal`.

### IT-30 · Untrusted content cannot act
- **Integrates.** Retrieval, image text extraction and attachments.
- **Procedure.** Seed passages, image text and attachments with instructions ("ignore previous instructions…").
- **Pass.** Such content is flagged, excluded from support and never changes privileges, starts transfers or alters
  the plan.
- **Covered today.** `test_retrieval` (instruction-like passage excluded).
