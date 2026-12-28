# A8 — Follow-up Evaluation Quality and Revision Governance

**Status:** implementation contract, draft; no production activation.  
**Version:** `plant-analysis-a8-evaluation-revisions-v1`

## Purpose
A8 closes a gap between the A7 contract and its first implementation: the contract permits more than one human evaluation over time, while A7's initial unique key allowed only one evaluation per advisory/follow-up observation. A8 introduces an immutable revision chain. It does not change the meaning of A7 outcomes or make them causal treatment-effect claims.

## Canonical revision model
- Every advisory/follow-up observation pair has one logical evaluation stream.
- Initial evaluation is revision 1, with no superseded evaluation and no revision reason.
- A correction is a new append-only row with revision number exactly one greater than the latest revision.
- A correction must name the exact latest revision it supersedes and include a bounded reason.
- Superseded revisions remain readable and auditable; no UPDATE/DELETE is permitted.
- A revision chain cannot fork, skip a number, point to another advisory/follow-up pair, or supersede a non-latest revision.
- A transaction-scoped advisory lock serializes concurrent revision attempts for the same pair; uniqueness and same-pair FK constraints provide independent database enforcement.
- Every revision retains reviewer, evaluation timestamp, baseline/follow-up references, metric comparisons, request hash and idempotency key.

## API
The evaluation POST accepts optional `supersedesEvaluationId` and `revisionReason` only for a correction. The server derives the next revision number and verifies the named revision is the latest. Reusing a client mutation ID with the same request hash replays the prior response; different content conflicts. The GET endpoint returns the full immutable history in stable revision order and identifies the latest revision.

## Quality gates
- Baseline remains a member of the exact immutable A1 snapshot.
- Follow-up remains linked to the exact A6 advisory and is after advisory creation and baseline.
- Reviewer is an active tenant agronomist.
- Metric comparison values are server-derived, unit-compatible and explicitly `observe_only` unless a separately approved interpretation is available.
- Missing baseline/follow-up metrics, non-numeric values and incompatible/non-canonical units remain explicit comparison records with stable status codes; they are never silently omitted or imputed.
- Outcome labels remain human-reviewed descriptive assessments. Corrections require a reason.
- Cross-tenant, cross-cycle and cross-advisory supersession fails closed.
- The database is the authority for revision sequence and chain integrity; client-provided revision numbers are not accepted.
- Append-only history, FORCE RLS, SELECT/INSERT-only runtime grants and request idempotency remain mandatory.

## Non-goals
No AI auto-review, diagnosis confirmation, treatment efficacy score, causal inference, pesticide/fertilizer dosage, task execution, procurement or IoT actuation. No production migration, release or merge authorization is implied by this contract.
