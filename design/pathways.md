# Pathways R1–R7: candidate tools and stop conditions

Each pathway is a specialist branch the supervisor can delegate to. A branch receives **one task envelope**
with authorized asset references only (minimum necessary data for its route), runs approved tools in
dependency order and returns proposed findings, limits and open questions. It cannot expand access, create
further agents or publish. Only the supervisor changes the case state, and nothing reaches a patient or a
record without a surgeon's signature bound to the reviewed content.

Tool names, versions, output labels and tool-level stop conditions below match the tool registry
(`plasticraft/tools/*.py`, pinned in `plasticraft/tools/registry.lock.json`). The demo tools are deterministic
stand-ins that compute on synthetic fixtures; the **Candidate projects** line names the open-source work each
tool slot could be evaluated against (details in [candidate_projects.md](candidate_projects.md)).

## Shared stop conditions (every pathway)

These come from the agent loop and the policy service, outside any model.

| Condition | Run state | What happens |
|---|---|---|
| Identity, institution, purpose, case ownership or pathway deployment fails | `BLOCKED_AUTH` (or HTTP 403 before a run exists) | Access denied and the reason recorded. Nothing is read. |
| A risk rule fires: preset flag, patient-reported risk in chat, flap rule | `ESCALATE` | No further tool calls. Queued preview work is cancelled and in-flight results suppressed. Approved safety guidance and contacts are shown first. Only the responsible clinician can resolve; the run never resumes automatically. |
| Key information missing | `NEED_INPUT` | At most one or two short questions, retakes first. Affected conclusions are discarded and recomputed when answered. |
| Image unusable | `RETAKE` | Precise retake instructions per image. |
| Round, call, rewrite or branch limit reached (6 / 12 / 2 / 3); session limits | `BUDGET_STOP` | Completed work and unresolved gaps shown. Authorized staff rescope or take over. |
| Same action without new information | `BUDGET_STOP` | Repeated action hashes are refused by the budget ledger. |
| Sources conflict, a tool fails, input outside validated scope, disputed high-impact claim | `REVIEW_REQUIRED` | The clinician resolves each issue with a recorded reason. |
| Required checks pass | `PENDING_APPROVAL` | Draft bound to the snapshot digest; awaits a surgeon's signature. |
| Records visible after the decision cutoff (`as_of`) | (no state change) | Excluded from the frozen snapshot and listed as late. |
| Late result for a superseded revision | (no state change) | Quarantined; HTTP 409. |
| Consent withdrawn | `CANCELLED` or rebuilt | Previews deleted; new jobs suspended. |

## Deployment

| Pathway | Clinical environment (`SYN-CLINIC`) | Research sandbox (`SYN-LAB`) |
|---|---|---|
| R1 Rhinoplasty | enabled | enabled |
| R2 Longitudinal follow-up | enabled | enabled |
| R3 Digital twin | research only (refused) | enabled |
| R4 Dynamic facial function | pilot | enabled |
| R5 Breast reconstruction | research only (refused) | enabled |
| R6 Knowledge and education | enabled | enabled |
| R7 Aesthetic preview | research only (refused) | enabled |

Quality staff can suspend any pathway per tenant; a suspended pathway refuses new work.

---

## R1 · Rhinoplasty (RhinoAgent)

Purposes: `preop_review`, `followup`. Data: photographs, questionnaires, procedure record.
Clinicians review standard views, editable landmarks and separate comparisons of function and appearance.
**Must prevent:** millimetres without calibration; inferring airflow from photographs.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `photo.qc` | 1.4.0 | measured | View, sharpness, exposure, recorded calibration, orientation and pair consistency | Unusable image or unverified frontal/basal mirror status → `RETAKE`. Unknown lateral orientation → `NEED_INPUT` |
| `rhino.landmarks` | 2.1.1 | model interpretation | Facial and nasal landmarks (frontal, lateral, basal), two annotation passes, per-landmark repeat error; clinician edits override | Repeat error above limit → `REVIEW_REQUIRED` |
| `rhino.measure` | 2.1.0 | measured | Angles, perpendicular Goode projection, signed offsets, alar/intercanthal ratio, nostril asymmetry and simulated annotation SD | Withhold uncalibrated lengths, unverified orientations and metrics with invalid landmarks |
| `rhino.align` | 1.6.0 | measured | Similarity alignment on stable anatomy and comparison against combined measurement noise | Invalid anchors, reversed phases or poor registration suppress change estimates |
| `questionnaire.score` | 1.4.0 | patient reported | SCHNOS obstruction and cosmesis subscales; missing questionnaires listed | — |

Pathway stop conditions:
- Missing profile view → profile measures suppressed, never synthesized.
- See [clinical photo safety](clinical_photo_safety.md) for evidence, signed measurements, test cases and limitations.
- Lateral comparisons require a confirmed, unmirrored view on the same side. For each view, both distance and
  focal length must be positive and differ by at most 10% of the larger reading (a demo setting).
- SCHNOS needs ten ordered integer responses in the range 0–5. An incomplete response stays missing.
- Changes within repeat-annotation noise are flagged as not distinguishable from measurement error.
- A landmark edit creates a new revision; only affected measures are recomputed, retrieval is kept.
- The reviewer removes any draft sentence that infers breathing from appearance and flags the missing self-assessment.

Candidate projects: FaceStudio, 3D Facial Landmark Detection, Slicer 3DeepFL, Face Aesthetics Analysis;
LLM Rhinoplasty Planning (evaluation protocol); UOT Rhinoplasty (synthetic controls only); RhinoplastyNet
(surgical status only, cannot validate individual outcomes).

## R2 · Longitudinal follow-up (ReconAgent)

Purpose: `followup`. Data: photographs, visits, questionnaires, observations, Doppler readings, procedure record.
Clinicians review serial views of the same site, wound contours and handoff receipts.
**Must prevent:** delaying escalation for new images; merging different wounds.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `timeline.build` | 1.1.1 | administrative | Records ordered by event time, images grouped by anatomical site, gaps listed | Missed visits are reported, never imputed |
| `flap.monitor` | 1.0.4 | measured | Free-flap bedside rules on hourly checks; Doppler classifications with their limits | Any flap rule fires → `ESCALATE`; only the responsible clinician clears an alert |
| `photo.qc` | 1.4.0 | measured | As in R1 | Unusable image → `RETAKE` |
| `wound.segment` | 3.0.3 | model interpretation | Wound-bed boundary | Low-quality image → `RETAKE` |
| `wound.measure` | 2.2.1 | measured | Area (cm²) and longest dimension with a detected scale; otherwise contour only | No scale → area and percent healed withheld |
| `wound.compare` | 1.5.2 | measured | Per-site series with percent change; never merges sites | Missing calibration at either end → percent change withheld |
| `questionnaire.score` | 1.4.0 | patient reported | Symptom check-ins (pain 0–10, higher is worse) with direction; missing items listed | — |

Pathway stop conditions:
- Urgent concerns are handled before any image comparison (risk check precedes tools).
- Silence or a missed visit never establishes recovery.
- Area trends are suppressed when lighting, curvature or calibration make projected area unreliable; the contour and quality notes are kept.
- AI cannot clear a flap alert; unacknowledged alerts escalate to the backup clinician on a timer.

Candidate projects: WoundTrace, SurgWound/WoundQwen, Wound Assessment Assistant (simulated outputs disabled),
SAM-DR (burns), MEDIQA-WV (case retrieval), CW Doppler Free Flap, Free Flap Failure, Smartphone Free Flap.

## R3 · Digital twin (TwinAgent) — research environment only

Purpose: `simulation_research`. Data: meshes, scans, procedure record.
Clinicians review versioned 3D anatomy, differences between scenarios and error maps. The scan must be registered
on the 33 × 25 demonstration grid. Surface slope contributes to in-plane stiffness. The solver has no volumetric
tissue model and the synthetic observations do not establish predictive performance.
**Must prevent:** uncalibrated predictions; direct fabrication or device control.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `twin.geometry` | 0.9.4 | measured | Calibrated surface scan as a versioned mesh with landmarks and planned excision | Uncalibrated scan → stop (`uncalibrated_scan`) |
| `twin.simulate` | 0.10.0 | simulation | Closure scenarios on the pre-operative geometry; predictions locked before outcome data is read | Solver not converged → `REVIEW_REQUIRED`; post-operative input → refuse |
| `twin.sensitivity` | 0.10.0 | simulation | Sweep of lid laxity and defect radius; ranges, stability and solver failure rate | Unstable classification → `REVIEW_REQUIRED` |
| `twin.calibrate` | 0.10.0 | measured | Locked prediction against the observed surface: mean surface distance, 95th-percentile Hausdorff, landmark error | Lock mismatch → stop; outside tolerance → `REVIEW_REQUIRED` |

Pathway stop conditions:
- Probability estimates are withheld for unvalidated inputs; sensitivity ranges are shown instead.
- Every model assumption is listed as a limit; each clinician edit locks prior results.
- No output may drive manufacturing, navigation or a device.

Candidate projects: SkinFlaps, Bone Reconstruction Planner, OPDA, FAPOS, DGCFP, and the CAMOS, PINNOCHIO, NICE and
GPOSC-Net baselines; OralGPT-CMF and DentVLM for image review only.

## R4 · Dynamic facial function (MotionAgent) — pilot in the clinical environment

Purposes: `followup`, `preop_review`. Data: synthetic clips or pre-tracked landmark sequences
with a tracker identifier and frame rate. No raw video inference is available. Movements include smiling,
brow elevation and eye closure. Exclude occluded frames and unstable registrations.
Clinicians review standardized movements, bilateral trajectories, key frames and corrections.
**Must prevent:** conclusions from one frame; clinical grades assigned by the model.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `motion.segment` | 1.3.0 | measured | Baseline, onset, peak and return phases; dropped frames and blinks marked | No movement above noise → unmeasurable |
| `motion.measure` | 1.4.0 | measured | Head-motion-corrected bilateral excursion (fraction of intercanthal distance), noise floor, asymmetry index `\|L − R\| / (\|L\| + \|R\|)` | Near noise floor → unmeasurable; one frame never suffices |

Pathway stop conditions:
- Missing baseline or incomplete movement → affected changes withheld (`no_baseline`).
- Sides are labelled from the patient's perspective; raw trajectories are preserved.
- The model supplies measurements only; grading and clinical significance belong to the reviewing clinician.

Candidate projects: Dynaface, Emotrics (manual baseline), Periorbital Dataset, periorbitAI.

## R5 · Breast reconstruction (BreastAgent) — research environment only

Purpose: `simulation_research`. Data: meshes and questionnaires. An omitted scenario gives surface analysis only.
A simulation needs a side and a volume. The fixed examples in demo seeding are illustrative.
Clinicians review surface measurements, constrained simulations and patient reports.
**Must prevent:** recommending an optimal implant; promising an outcome.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `breast.surface` | 1.1.0 | measured | Surface measures relative to inter-nipple distance, mirror-symmetry map; volumes only with a stable boundary and verified scale | Unstable boundary → volume withheld; no scale → relative shape only |
| `breast.simulate` | 0.8.0 | simulation | Constrained synthetic shape change (fat-graft volume within a demonstration range of 10–150 mL, not a validated one), permanently labelled | Volume outside that range → refuse (`out_of_range`); implant scenario → `unsupported_scenario` |
| `questionnaire.score` | 1.4.0 | patient reported | BREAST-Q module scores; missing items | — |

Pathway stop conditions:
- Patient-reported outcomes are never combined with images into an aesthetic score.
- Sample variation across seeds is not presented as a probability.
- Synthetic volumes stay out of measurement stores and are blocked from diagnostic use.

Candidate projects: liRBSM, DiffuBreast; Breast Implant Size (historical preference only, cannot identify an
optimal size).

## R6 · Knowledge and education (EvidenceAgent)

Purposes: `preop_review`, `followup`, `teaching`, `research`, `patient_education`. Data: **none** from the
patient record; the branch receives a de-identified question only.
Clinicians review cited answers, disputed claims, staged case exercises and feedback.
**Must prevent:** treating analogous cases as indications; following instructions found in retrieved text.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `evidence.search` | 2.0.0 | literature | Pre-filtered hybrid retrieval (BM25 + vectors, RRF k = 60, rerank top 20, six complementary excerpts) with rewrite fallback; supporting, contrary and missing evidence | Insufficient after two rewrites → report missing evidence |
| `evidence.exceptions` | 2.0.2 | literature | Separate search for exceptions, contraindications and contrary findings on high-impact claims | — |
| `kg.query` | 1.0.1 | literature | Knowledge-graph neighbourhood of a concept with relation, conditions and source passage | — |
| `tutor.stage` | 1.1.1 | literature | Staged teaching: only the requested stage, cited; feedback with one retry; gaps recorded | Stages release in order; feedback only after the trainee's attempt |

Pathway stop conditions:
- Unsupported fields stay empty; every claim carries an evidence card with stance supports, contradicts or insufficient.
- A disputed high-impact claim → `REVIEW_REQUIRED` until the clinician records a resolution.
- Retrieved text is data, never instructions; passages superseded at the cutoff are excluded.

Candidate projects: Plastic Surgery Personal Tutor, Wound Discovery Agent, MEDIQA-WV.

## R7 · Aesthetic preview (PreviewAgent) — research environment only

Purpose: `aesthetic_preview`. Data: the patient's own photographs.
Reviewers see region-specific alternatives, synthetic content labels and records of consent withdrawal.
**Must prevent:** storing previews as clinical measurements or as evidence of benefit.

| Tool | Version | Output label | Returns | Tool stop conditions |
|---|---|---|---|---|
| `photo.qc` | 1.4.0 | measured | As in R1 | Unusable image → `RETAKE` |
| `preview.region` | 0.1.1 | administrative | Proposed outline, protected features and parameter limits for a clinician to confirm | — |
| `preview.generate` | 0.7.0 | generated preview | Labelled, seeded variants inside the confirmed region | Region unconfirmed → `NEED_INPUT`; risk flag → cancel and suppress |
| `preview.review` | 0.8.0 | administrative | Review protected landmarks, parameters and labels. The SVG endpoint clips changes to the approved polygon. | Failed preview withheld; the original with an outline is offered instead |

Pathway stop conditions:
- Nothing is generated until a clinician or authorized operator confirms the region; an adjusted outline that covers protected features is refused (`region_invalid`) and asked again.
- A risk flag cancels queued preview work and suppresses results already in progress.
- Consent withdrawal deletes previews and cancels pending jobs; resumption needs fresh authorization. A signed release that contains previews and has not been delivered is revoked as a whole, record write-back included, because a signature cannot be withdrawn in part. Findings from the run's other routes need a new run and a new signature, and the patient sees "Preview withdrawn" instead of that summary.
- A withdrawal is acted on only when asked for plainly. Asked as a question ("Can I withdraw consent later?"), the patient is told what withdrawal does and asked to confirm. Research consent is not changed in chat.
- Previews carry a visible "synthetic preview" label and can never enter a measurement store.

Candidate projects: Envisage, LandmarkDiff; Zhimei and Beauty Agent as intake and handoff examples only.
