# Implementation decisions

How this repository realizes the design, where it goes further, and where a production system would differ.
Page numbers refer to the design document (version 1.0, December 2026).

## Kept as designed

| Design element | Where | Notes |
|---|---|---|
| One supervisor owns the case state; subagents propose (p. 6) | `agents/supervisor.py` | Subagents receive one task envelope each and cannot publish. |
| Run states and resume rules (p. 5) | `domain.py` (`RunState`, `STATE_INFO`) | `CREATED` and lifecycle bookends added for the API. |
| Budgets: 6 rounds, 12 calls, 2 rewrites, 3 branches, one level (p. 4) | `budget.py`, `domain.py` | Repeated action hashes stop the loop; session limits stop task re-creation from bypassing budgets. |
| Effective tools = user rights ∩ policy ∩ task ∩ resource grants (p. 17) | `policy.py`, `tools/gateway.py` | Enforced on every call with an HMAC-scoped token. |
| Idempotency key from institution, task, revision, action, payload digest, destination (p. 17) | `agents/approvals.py` (`outbox_key`) | Tested component by component. |
| Approval digest bound to snapshot, output, purpose and expiry (p. 17) | `agents/approvals.py` (`approval_binding`) | Stale revision or digest → HTTP 409. |
| Tool registry with versions, schemas, permitted uses, hashes and fixed examples at startup (p. 18) | `tools/registry.py`, `registry.lock.json` | A tool without a self-test, or whose code differs from the lockfile, is disabled. |
| Risk takes priority; zero tool calls on a preset flag (p. 22) | `risk.py`, `agents/escalation.py` | Scenario `risk_preview`. |
| Pathway deployment per environment (p. 1) | `domain.py` (`PATHWAY_DEPLOYMENT`) | R3, R5, R7 research-only in the clinical environment; quality staff can suspend any pathway. |

## Beyond the design's offline demo

| Area | Design's demo (p. 22, 26) | This repository |
|---|---|---|
| Free-text risk | "The demo skips free-text risk detection and sends no alerts." | Rule-based risk scan of every chat message (English and Chinese), mock paging with essentials only, backup on missed deadlines or failed delivery. A validated classifier is still required (IT-22). |
| Image processing | None | Deterministic synthetic fixtures (faces, wounds, flaps, meshes, motion clips) with real geometry: landmarks derived from known synthetic parameters, calibrated areas, rigid alignment, phase segmentation, mesh distances. |
| Scenarios and tests | 12 scenarios, 16 unit tests | 23 scenarios with 144 named checks; discoverable tests in `demo/` including the independent review replay, plus Node tests of the 3D maths and the sign-in gateway. CI (`.github/workflows/ci.yml`) runs them on Python 3.11 and 3.13 with the API, and on 3.10 with the standard library alone, where the 14 API tests skip. It also builds and starts the container image. |
| Interfaces | Proposed endpoints | Working FastAPI service (`/v1/...`), server-sent events, a task API for external workers, and a web workspace. |
| Conversation | Not specified as a component | A risk-first chat front door that makes the same calls as the API for patients, proxies, clinicians, trainees and quality staff. |
| Sign-in and hosting | Not specified | One site, plasti.impf.ai, on one Cloudflare Worker (`deploy/cloudflare`): the public capture page at `/` for anyone, and the signed-in workspace at `/workspace`. The Worker signs people in with impf.ai accounts through the TaoChronos console, using the console's own flows and cookies, as chat.impf.ai does. It gates everything except the capture page, the sign-in page and static files, and forwards signed-in calls to the API in a container. The container answers the Worker's token alone. The first deploy moves the name from GitHub Pages, which served the capture page alone, and replaces no other DNS record. |
| Language models | On-premises instruction model (p. 18) | Rule planner by default; optional on-premises endpoint or Claude, both validated by the policy service and opt-in. Claude additionally needs `PLASTICRAFT_ALLOW_EXTERNAL_LLM=1` and receives only de-identified planning facts. |

## Deliberate substitutions for an offline prototype

| Production choice in the design | Prototype choice | Why, and how to swap |
|---|---|---|
| PostgreSQL for versioned state (p. 18) | SQLite (in memory by default, file via `PLASTICRAFT_DB`) | Same transactional outbox and run locks with no setup. Replace `store.py` behind the same methods. |
| Multilingual embeddings and a cross-encoder reranker (p. 18) | BM25 + hashed character n-gram vectors, reciprocal rank fusion (k = 60), concept-aware rerank, bilingual glossary rewrite | Offline and deterministic. The `KnowledgeBase.search` result shape stays the same when embeddings are swapped in. |
| Graph database "only if testing shows material gains" (p. 18) | In-memory knowledge graph with six relation types and passage-level provenance | Matches the design's own advice. |
| Hospital signatures | HMAC with a demo key (`PLASTICRAFT_SIGNING_SECRET`) | Replace `ApprovalService.sign` with the institution's signing service. |
| Hospital identity service | Synthetic token directory; behind the sign-in gateway, the impf.ai account decides, through `PLASTICRAFT_ACCOUNTS` (outside demo mode) | Replace `IdentityService.resolve`, or map accounts to users. The API already ignores privileges claimed in request bodies. |
| Paging and record write-back | Mock destinations with failure injection | Replace `MockDestination` and `Notifier`; receipts are only written after acknowledgment. |
| Wall-clock time | Simulated clock for scenarios and tests | Makes cutoffs, acknowledgment deadlines and token expiry reproducible. |

## Visual presentation

The workspace (`plasticraft/api/static/`) uses plain ES modules and SVG, so it ships without a build step. Its one
third-party library, three.js, is vendored as a single pinned, reproducible bundle (`tools/vendor_3d.sh`) and loads
only when a 3D view opens. Clinical views follow the pathways:

- R1: paired views with editable landmarks, measurement overlays and noise bands, plus links to the 3D studio's
  basal view and nasal close-up.
- R2: wound contours per site and the follow-up timeline.
- R3 and R5: WebGL surface viewers with shadows, ambient occlusion, signed-distance maps and a skin preview; a 2D
  fallback where WebGL 2 is missing.
- R4: bilateral trajectories with phase markers.
- R6: evidence cards with stance and locator.
- R7: previews behind a visible synthetic label, beside the original, and an on-demand 3D illustrative preview on a
  reference head scan.

The 3D studio (`#/studio`) implements the 3D realism review: the six-step material study with measured changes, the
light test, the basal and close-up views, the surface check and the reversible nose preview. It renders skin with
separable screen-space subsurface scattering. [3d_realism.md](3d_realism.md) records the research, the choices and
the licences.

Charts use one validated categorical palette per theme. Status colours always come with an icon and a label,
there is a table view for every chart, and dark mode has its own palette.

## Known limits

- No clinical accuracy is claimed. All data are synthetic and every tool is a stand-in for a validated model.
- The risk rules are illustrative and must not be used for triage.
- In the signed-in workspace, one container serves everyone who signs in. They share the demo's state, which lives in memory
  and returns to the seeded demo after 20 idle minutes.
- Retention, consent and cross-border rules (p. 21) are modelled only as far as the workflow needs them (withdrawal,
  purging previews, keeping data on site by default).
