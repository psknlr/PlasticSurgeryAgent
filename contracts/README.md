# Contracts

This directory holds three things: two JSON Schemas (Draft 2020-12) for the messages that pass between the
supervisor and its workers, the design's two synthetic samples (p. 17), and `verify.py` with 22 checks. It stands
apart from the `plasticraft` package and needs only `jsonschema` 4.18 or later. That version is the first with the
`referencing` registry, which resolves the evidence card's `$ref`s into the envelope schema.

```bash
python3 -B verify.py      # add -v to see why each negative case is rejected
```

| File | What it fixes |
|---|---|
| `task_envelope.schema.json` | The assignment one branch receives. **Required:** run, institution, case, purpose, revision, decision cutoff (`as_of`), route, allowed tools, artifacts and budget. **Optional:** task id, snapshot, objective, question, pinned tool versions, issue and expiry times. No other properties are allowed. Each route accepts only its own purposes and tools, R6 receives no patient artifacts, and budgets cannot exceed 6 rounds, 12 calls or 2 rewrites. |
| `evidence_card.schema.json` | One piece of evidence for one claim: its source and locator, source family, producing version (`tool@semver`, `vN` or a date), stance, applicability, timing (`event_at`, `visible_at`, `as_of`), review status and action. If a critical claim's support is insufficient or contradicted, the card must be suppressed or sent for review. A pending or disputed card must be reviewed, and a suppression must name what it suppresses. |
| `samples/task_envelope.json` | The design's sample envelope: SYN-02, R2 follow-up, revision 1, `photo.qc` only, budget 6/12/2. |
| `samples/evidence_card.json` | The SYN-02 photo has no scale. Support for the area claim is insufficient, so the area and percent-healed values are suppressed. |

Some rules compare timestamps or compare the two documents, which JSON Schema cannot express: visibility before
the cutoff, an event before its visibility, the same run, revision and cutoff in both documents, and artifacts
that belong to the envelope's case. `verify.py` checks these in code (`semantic_card_errors`,
`semantic_envelope_errors`).

| Area | Checks |
|---|---|
| Structure | C01–C04: both schemas are valid, both samples validate, and shared definitions resolve across the two schemas |
| Timing | C05–C10: naive and calendar-invalid timestamps, evidence visible after the cutoff or before its event, cards bound to another cutoff or revision |
| Scope | C11–C17: tools outside the route, patient assets sent to R6, purposes a route does not serve, claimed privileges, artifacts from another case, budgets over the limits |
| Versions | C18–C20: versioned `$id`s, a pinned tool version on the evidence, unpinned or missing versions |
| Evidence | C21–C22: insufficient support suppresses the area value, and a critical claim without sufficient support is never reported |

The contract is strict where the server is forgiving. If an envelope claims privileges (`"is_admin": true`), the
contract rejects it (C15). `POST /v1/tasks` instead strips the claim, records it in `stripped_claims` and
continues with the caller's real rights (`demo/test_access.py`, `demo/test_api.py`).
