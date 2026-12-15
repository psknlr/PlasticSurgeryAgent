# Contracts

This directory holds three things: four JSON Schemas (Draft 2020-12), four synthetic samples, and `verify.py` with
34 checks. Two schemas cover the messages that pass between the supervisor and its workers, with the design's two
samples (p. 17). The other two cover the photo-to-twin pipeline (`design/photo_to_twin.md`): the manifest a phone
uploads with its photographs, and the report that comes with every reconstructed twin, with a sample of each from the
synthetic capture bench. The directory stands apart from the `plasticraft` package and needs only `jsonschema` 4.18
or later. That version is the first with the `referencing` registry, which resolves the `$ref`s that the other
schemas make into the envelope schema.

```bash
python3 -B verify.py      # add -v to see why each negative case is rejected
```

| File | What it fixes |
|---|---|
| `task_envelope.schema.json` | The assignment one branch receives. **Required:** run, institution, case, purpose, revision, decision cutoff (`as_of`), route, allowed tools, artifacts and budget. **Optional:** task id, snapshot, objective, question, pinned tool versions, issue and expiry times. No other properties are allowed. Each route accepts only its own purposes and tools, R6 receives no patient artifacts, and budgets cannot exceed 6 rounds, 12 calls or 2 rewrites. |
| `evidence_card.schema.json` | One piece of evidence for one claim: its source and locator, source family, producing version (`tool@semver`, `vN` or a date), stance, applicability, timing (`event_at`, `visible_at`, `as_of`), review status and action. If a critical claim's support is insufficient or contradicted, the card must be suppressed or sent for review. A pending or disputed card must be reviewed, and a suppression must name what it suppresses. |
| `samples/task_envelope.json` | The design's sample envelope: SYN-02, R2 follow-up, revision 1, `photo.qc` only, budget 6/12/2. |
| `samples/evidence_card.json` | The SYN-02 photo has no scale. Support for the area claim is insufficient, so the area and percent-healed values are suppressed. |
| `capture.schema.json` | What a phone sends with its photographs of a face (`plasticraft.capture/1`): the subject's kind, the consent record, the camera's frame size, the printed kit, and every frame with its SHA-256, size and role. **Consent** must include reconstruction and, unless the subject is synthetic, say who recorded it and when. **Frames:** at least 20 capture frames, at most one hold-out per view (front, oblique, side), and every hold-out names its view. Frames are 960–8192 px on a side. No other keys are allowed at any level, so a name, a location or a device serial has nowhere to go. |
| `twin.schema.json` | The report with every twin (`plasticraft.twin/1`): the grade with the facts and limits that decided it, units (metres in the GLB, millimetres in the PLY and the reports), the face frame, the fixed topology (level 3: 28,881 vertices, 57,472 triangles), the shares of the surface measured and inferred, the hold-out evidence, the scale check, and a SHA-256 for every file (`twin.glb` and `twin.ply` are required). The diagnostic sections (calibration, sfm, scale, landmarks, fit, refine, bake) are open objects that may grow. |
| `samples/capture.json` | Bench capture `bench-handheld-1`: protocol `face-rings-v1`, 36 capture frames and 3 hold-outs, from a synthetic subject (the CC BY 3.0 head scan in `plasticraft/api/static/models/`). |
| `samples/twin.json` | The twin reconstructed from that capture: grade A, with its facts, limits and file digests. |

Some rules compare timestamps or compare the two documents, which JSON Schema cannot express: visibility before
the cutoff, an event before its visibility, the same run, revision and cutoff in both documents, and artifacts
that belong to the envelope's case. For the twin documents: file names unique within a capture, a grade that follows
from its facts and limits, provenance shares that sum to 1, and the QA section's grade equal to the report's.
`verify.py` checks these in code (`semantic_card_errors`, `semantic_envelope_errors`, `semantic_capture_errors`,
`semantic_twin_errors`).

| Area | Checks |
|---|---|
| Structure | C01–C04: both schemas are valid, both samples validate, and shared definitions resolve across the two schemas |
| Timing | C05–C10: naive and calendar-invalid timestamps, evidence visible after the cutoff or before its event, cards bound to another cutoff or revision |
| Scope | C11–C17: tools outside the route, patient assets sent to R6, purposes a route does not serve, claimed privileges, artifacts from another case, budgets over the limits |
| Versions | C18–C20: versioned `$id`s, a pinned tool version on the evidence, unpinned or missing versions |
| Evidence | C21–C22: insufficient support suppresses the area value, and a critical claim without sufficient support is never reported |
| Structure | C23–C25: the capture and twin schemas are valid, both samples validate, and the sample twin's grade follows from its facts |
| Capture | C26–C30: consent that is missing, leaves out reconstruction or is unattributed; too few frames or malformed hold-outs; a name, location or device serial; a folder in a file name, a repeated name or a bad digest; frames under 960 px or over 8192 px on a side |
| Twin | C31–C34: another topology; a grade above what its facts allow, or a fact missing; limits other than those of `plasticraft.twin/1`; wrong units, an undigested file, a missing `twin.ply`, or provenance shares that do not sum to 1 |

The contract is strict where the server is forgiving. If an envelope claims privileges (`"is_admin": true`), the
contract rejects it (C15). `POST /v1/tasks` instead strips the claim, records it in `stripped_claims` and
continues with the caller's real rights (`demo/test_access.py`, `demo/test_api.py`).

The server enforces the capture contract too: `plasticraft/twin/manifest.py` applies the same rules on upload and
also refuses frames that carry EXIF. `demo/test_twin.py` checks that the server and the schema accept and reject the
same 22 variants of the sample, and that the schema's grade limits are the server's.
