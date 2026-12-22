# TSRFARM Canonical Migration Ledger

**Status:** Integration proposal — Draft, not an execution authorization  
**Date:** 2026-12-22  
**Scope:** PR #29, #30, #32 and #34; PostgreSQL migration sequence only

## 1. Decision objective

Maintain one monotonic, deterministic migration stream. A migration number is globally unique within the application schema and may represent only one semantic change. Parallel PRs must not independently allocate the same number and later be stacked without reconciliation.

This document is an integration contract and inventory. It does not apply migrations, alter a database, merge a PR, or authorize deployment.

## 2. Canonical allocation proposal

The sequence below preserves the already established CIME foundation from PR #29 and the coherent agriculture/agronomy sequence from PRs #32 and #34. CIME capabilities from PR #30 that extend the foundation are assigned after the agriculture/agronomy sequence and must be ported to the canonical schema and worker identity contract.

| Canonical migration | Source PR / original file | Canonical responsibility | Integration disposition |
|---|---|---|---|
| 0001–0022 | Existing baseline | Existing core, tenant identity, sync, knowledge and security foundation | Preserve; no renumbering |
| 0023 | #29: `0023_cime_lease_metadata_and_transactional_outbox.sql` | Durable job lease metadata and base transactional outbox relation | Preserve as canonical base |
| 0024 | #29: `0024_cime_monitor_claim_and_lease_fencing.sql` | Monitor worker claim, heartbeat, completion/failure and generation fencing | Preserve as canonical worker identity/fencing baseline |
| 0025 | #29: `0025_cime_cancellation_recovery.sql` | Lease recovery, retry exhaustion and cancellation recovery | Preserve; reconcile cooperative cancellation extension below |
| 0026 | #32: `0026_care_treatment_harvest_economics.sql` | Care tasks, treatments, harvest and farm economics ledger | Preserve |
| 0027 | #34: `0027_knowledge_evidence_readiness_views.sql` | Claim/revision evidence readiness read models | Preserve only after evidence/review semantics and publication-guard parity are fixed |
| 0028 | #32: `0028_care_task_cancellation_activity.sql` | Care-task cancellation and append-only activity history | Preserve |
| 0029 | #30: originally `0025_cime_transactional_outbox_dispatcher.sql` | Outbox claim/ack/fail dispatcher functions | Port onto PR #29's outbox schema; do not copy SQL unchanged |
| 0030 | #30: originally `0026_cime_outbox_lease_heartbeat.sql` | Outbox lease heartbeat and fencing | Port onto the canonical outbox lease representation |
| 0031 | #30: originally `0027_cime_idempotent_job_enqueue.sql` | Idempotent scheduler enqueue and input-conflict detection | Port onto canonical maintenance_jobs schema and idempotency policy |
| 0032 | #30: originally `0028_cime_cooperative_cancellation_protocol.sql` | Durable cooperative cancellation request/acknowledgement | Reconcile with PR #29 cancellation recovery; authenticate worker through canonical principal and fencing contract |
| 0033 | #30: originally `0029_cime_single_use_approval_consumption.sql` | Single-use, action/job/lease-bound approval consumption | Port after canonical lease and approval model review |
| 0034 | #30: originally `0030_cime_transactional_inbox_receipts.sql` | Consumer inbox receipts and duplicate-delivery suppression | Port after canonical event identity/schema contract is selected |

## 2.1 Verified branch inventory and migration-number collision

The branch inventory was rechecked against the Git tree at the following exact heads on 2026-12-22:

| Branch | Head | Migration files after 0025 |
|---|---|---|
| `security/tenant-authorization-rls-audit` | `f6011268529d13dea3042679f2228c093139c984` | `0026_cime_outbox_dispatcher_fenced.sql` |
| `workstream/core-agriculture` | `9bb9de3a96d2873b90cbfb80cd8e8b0054bfa3f8` | `0026_care_treatment_harvest_economics.sql`, `0028_care_task_cancellation_activity.sql` |
| `workstream/agronomy-intelligence` | `11cdb688c18e2540e48466fff9b3437b14b2baa8` | `0027_knowledge_evidence_readiness_views.sql` |
| `integration/canonical-migration-ledger` | `360195ec83a9ed2b4b2f1d5af32e939dd6a3e133` | No migration after 0025 |

**Confirmed collision:** migration number 0026 has two different meanings on two open workstream branches: CIME outbox dispatcher on PR #29 and care/treatment/harvest/economics on PR #32. The migration stream in the table above is therefore a proposed integrated sequence, not the current state of any one branch.

**Required resolution:** the integrated branch must retain the agriculture sequence as 0026–0028, relocate the PR #29 dispatcher SQL and its smoke-test/workflow references to 0029, and then run every migration runner from the same ordered manifest. Do not cherry-pick either 0026 migration into a shared branch before this renumbering and dependency review is complete. PR #29's current green CI validates its isolated branch only; it does not prove the proposed integrated migration stream.

## 3. Non-negotiable schema reconciliation

PR #29 and PR #30 currently define incompatible CIME foundations. The following are not file-name differences and cannot be fixed by renumbering alone.

### 3.1 Outbox relation

PR #29's base relation uses `aggregate_id text`, `attempt`, and a lease-owner/generation contract. PR #30's alternative foundation uses `aggregate_id uuid`, `attempt_count`, lease tokens and different constraints. The integration must preserve the PR #29 canonical relation unless a separately reviewed ADR explicitly supersedes it.

Dispatcher, heartbeat, retry and inbox functions must be rewritten and tested against the selected canonical column names, types, constraints, indexes and idempotency-key semantics.

### 3.2 Worker identity and fencing

PR #29's monitor functions bind ownership to PostgreSQL `session_user` and lease generation. PR #30's monitor functions accept a caller-supplied `p_worker_id` and use UUID lease tokens. A supplied worker ID is untrusted input unless independently bound to the authenticated database principal.

The integration contract is:
- authenticated worker identity comes from the database principal (`session_user`), not a free-form caller-supplied identifier;
- lease generation is monotonically increased on every claim/reclaim;
- lease token may be added as an additional unguessable capability, but never replaces principal authentication or generation fencing;
- heartbeat, completion, failure and cancellation acknowledgement require matching principal, job, generation/token, active lease and allowed state;
- stale or impersonated workers must have no state or audit side effects.

### 3.3 Cancellation

PR #29 already provides cancellation recovery behavior. PR #30's cooperative cancellation functions must be an additive extension of that protocol, not a second competing claim/failure state machine. Define queued cancellation, active cancellation request, worker acknowledgement, lease-expiry recovery, retry exhaustion and outbox event emission in one state-transition table.

### 3.4 Agronomy evidence readiness

Before migration 0027 is accepted:
- only eligible `supports` evidence may satisfy positive evidence requirements;
- contradictory evidence must be visible and must not count as support;
- inactive/withdrawn sources and unavailable document versions must not satisfy current evidence requirements;
- review supersession/revocation semantics must be explicit and match the database publication guard;
- claim validity windows and applicability must be represented in the editorial read model;
- fixture tests must prove parity between read-model readiness and publication-trigger decisions.

## 4. Integration sequence

1. Create an isolated integration branch from the current security baseline.
2. Integrate PR #29's 0023–0025 canonical foundation first.
3. Integrate PR #32's 0026 agriculture lifecycle.
4. Integrate PR #34's 0027 only after evidence semantics are corrected and tested.
5. Integrate PR #32's 0028 care-task cancellation/activity.
6. Port PR #30's remaining capabilities as 0029–0034. Rework their SQL, grants, callers, migration runners, tests and ADR references to the canonical contracts.
7. Update every migration runner (CI database workflow, API integration setup, local staging rehearsal, developer setup and documented manual sequence) from the same ordered manifest. Prefer one machine-readable migration manifest or a shared runner over duplicated handwritten lists.
8. Run migration-from-empty and upgrade-path rehearsals against PostgreSQL 16, then execute concurrency, RLS, ACL, idempotency and failure-injection tests on the exact integration head.

## 5. Required acceptance evidence

| Gate | Required proof | Status |
|---|---|---|
| Migration uniqueness | No duplicate migration number or duplicate semantic migration in the integrated tree | OPEN |
| Empty-database install | Apply every migration in order to an empty PostgreSQL 16 database | OPEN |
| Upgrade rehearsal | Upgrade a representative pre-integration schema through the complete sequence | OPEN |
| Worker authentication | Impersonation attempt fails; authenticated principal is recorded | OPEN |
| Lease fencing | Old generation/token cannot heartbeat, complete, fail or acknowledge cancellation | OPEN |
| Outbox atomicity | Domain mutation and event insertion commit/rollback together | OPEN |
| Outbox concurrency | Concurrent dispatchers claim disjoint events; lease expiry is recoverable | OPEN |
| Idempotent enqueue | Same key + same canonical payload is stable; same key + different payload is rejected | OPEN |
| Cancellation races | Request/acknowledgement/lease-expiry/retry-exhaustion transitions are deterministic | OPEN |
| Approval consumption | Approval is single-use and bound to intended action, job and lease generation | OPEN |
| Inbox atomicity | Duplicate delivery cannot repeat consumer side effects | OPEN |
| Tenant isolation | Forced RLS, runtime ACL and cross-tenant denial tests pass | OPEN |
| Agronomy parity | Evidence readiness read model and publication guard agree on adversarial fixtures | OPEN |
| CI coverage | API, database, web and staging workflows run as PR events on the integration PR head | OPEN |

## 6. Safety boundaries

- All work remains on an isolated feature/integration branch.
- No PR is merged as part of this proposal.
- No migration is applied to production or any shared live database.
- No production credentials, worker LOGIN users or secrets are provisioned.
- No deployment, external side effect or paid infrastructure change is authorized.
- PRs remain Draft until their own scope and the combined integration stream meet acceptance evidence.

## 7. Source PRs

- PR #29 — Security audit: tenant authorization and RLS hardening.
- PR #30 — CIME durable execution, approval and inbox contracts.
- PR #32 — Core agriculture operational lifecycle.
- PR #34 — Agronomy intelligence evidence governance.

This ledger is the single proposed numbering reference for the integration branch. Changes require updating this document and all migration runners in the same reviewed change.
