# CIME Durable Execution and Outbox Security Design

**Status:** Partially implemented in isolated feature branch; merge and production rollout remain unapproved  
**Date:** 2026-12-19  
**Scope:** Platform-level CIME job execution, worker isolation, event dispatch and auditability  
**Related:** ADR 0002, `docs/CONTINUOUS_MAINTENANCE_STRATEGY.md`, migrations 0001–0030

## 1. Decision summary

TSRFARM already has platform-managed control-plane tables from migration `0002_agricultural_knowledge_foundation.sql`:

- `maintenance_jobs`: durable job records, idempotency key, policy version, attempt limit, scheduled time, lease expiry, lifecycle status and result metadata.
- `maintenance_findings`: findings linked to jobs.
- `maintenance_approvals`: approval decisions for sensitive actions.
- `maintenance_audit_events`: platform-level audit history.

Do not create a second generic job table and do not reuse tenant offline-sync tables. Extend the existing CIME model only after the worker protocol and privilege model pass review.

The existing `maintenance_jobs` table is a durable job registry, but it is not yet a complete safe multi-worker execution protocol. The original schema did not record a lease owner, fencing token, heartbeat time, explicit retry availability, structured last failure, or a durable dispatch/outbox event. Isolated feature-branch migrations 0023–0026 now add these primitives and the monitor/outbox capability functions. A lease expiry timestamp alone cannot prevent a worker whose lease expired from writing a late result after another worker has reclaimed the job.

## 2. Scope boundary

Phase 1 is platform-scoped only: health checks, backup verification, security scans, database integrity checks, dependency audits, knowledge discovery/ingestion drafts and repair proposals.

- No tenant business data is copied into job payloads.
- Job scope contains allowlisted identifiers and bounded parameters, not credentials, raw secrets, bearer tokens or unrestricted SQL.
- A worker may inspect tenant data only through a separately reviewed capability and a tenant-scoped execution path. That capability is out of scope for Phase 1.
- CIME must not become a back door around API authorization or PostgreSQL RLS.
- Production schema/data/security/deployment actions remain approval-gated and are executed by separate deployment adapters, never by a general-purpose worker.

## 3. Job lifecycle contract

Allowed transitions:

| From | To | Condition |
|---|---|---|
| queued | leased | Eligible schedule; atomic claim |
| leased | running | Worker confirms claim using current fencing token |
| leased/running | queued | Transient failure; retry budget remains |
| leased/running | succeeded/partial | Result committed by current lease holder |
| leased/running | failed | Permanent or non-retryable failure |
| leased/running | dead_letter | Retry budget exhausted |
| queued/leased | cancelled | Authorized cancellation; worker must observe cancellation |
| expired leased/running | leased | Reclaimed atomically with a new fencing token |

Terminal states are `succeeded`, `partial`, `failed`, `dead_letter` and `cancelled`. Terminal jobs are immutable except for separately audited operator annotations/replay lineage. Replay creates a new execution attempt or a new job linked to the original; it must not erase prior evidence.

### Required execution invariants

1. **Atomic claim:** claim uses one database transaction with `FOR UPDATE SKIP LOCKED` (or an equivalent atomic update/returning pattern). Two workers cannot own the same active lease.
2. **Fencing:** every successful claim increments a monotonic lease generation or rotates an unguessable lease token. Every heartbeat, completion, failure and result write must match job ID, lease owner and current token/generation.
3. **Stale-worker rejection:** after lease expiry/reclaim, the old worker's writes affect zero rows and must be treated as lost ownership. A stale worker cannot overwrite a newer result.
4. **Heartbeat:** worker extends the lease only while it owns the current token and the job remains non-terminal. Heartbeat interval must be materially shorter than lease duration.
5. **Bounded retry:** transient errors use bounded exponential backoff with jitter and an explicit `available_at`; authorization, validation, policy and malformed-input failures are not blindly retried.
6. **Dead-letter:** exhaustion records terminal failure classification, attempt count, timestamps and redacted diagnostic metadata. Replay requires an operator action and preserves original job/correlation lineage.
7. **Idempotency:** enqueue uses a namespaced idempotency key and a canonical input hash. Reusing a key with a different input hash is a conflict, not a replay.
8. **Cancellation:** cancellation is cooperative. Workers check cancellation before expensive work and before committing externally visible results.
9. **Timeouts:** each job type declares a maximum runtime, lease duration, heartbeat cadence and retry policy. No unbounded worker execution.
10. **Observability:** every state transition records actor, old/new state, policy version, correlation ID and timestamp in the audit ledger.

## 4. Proposed schema evolution (not yet implemented)

Extend `maintenance_jobs` only after confirming exact constraints and migration ownership:

- `lease_owner`: stable worker instance identifier, not a human identity.
- `lease_token` or `lease_generation`: fencing value rotated on every successful claim.
- `lease_heartbeat_at`: last successful heartbeat.
- `available_at`: earliest retry/dispatch time; indexed with queued status.
- `input_hash`: SHA-256 of canonical, validated job input.
- `last_error_code` and `last_error_summary`: bounded, redacted diagnostic fields; never store stack traces containing secrets.
- `cancel_requested_at`: cooperative cancellation marker.
- `original_job_id` or `replay_of_job_id`: explicit replay lineage where a new job is created.

Use database constraints to make invalid lease combinations impossible where practical. Add partial indexes for claimable queued jobs and expired leases. Keep result payloads bounded; store large evidence in a separately controlled object store and retain only an opaque reference plus digest.

### Transactional outbox

Add a dedicated `maintenance_outbox_events` table for durable delivery of events to notification, reporting, PR, and publication adapters. It is not a substitute for the job queue.

Minimum fields: event UUID, event type, aggregate type/ID, schema version, idempotency key, bounded JSON payload, creation time, delivery status, attempt count, next available time, lease owner/token/expiry, delivered time and redacted last error.

- Insert an outbox event in the same database transaction as the state change it represents.
- A dispatcher claims events atomically and delivers at least once.
- Consumers deduplicate by event ID/idempotency key and make their side effects idempotent.
- Mark delivered only after consumer acknowledgement; a crash between delivery and acknowledgement may cause redelivery.
- Poison events move to a dead-letter state with operator replay; never silently delete them.
- Do not publish external notifications or invoke deployment adapters inside the transaction that mutates a job row.

## 5. Worker identity and privilege model

Create separate capability identities; never share a superuser, migration-owner or API runtime credential.

| Identity | Allowed capability | Explicitly denied |
|---|---|---|
| Scheduler | Enqueue allowlisted job types | Claim jobs; read tenant tables; publish knowledge |
| Orchestrator | Validate policy and route jobs | Direct production writes; unrestricted job completion |
| Monitor worker | Claim/complete health and read-only diagnostic jobs | Business-data writes, knowledge publication, deployment |
| Knowledge worker | Quarantine/draft knowledge ingestion | Published catalog writes; direct publication |
| Repair worker | Create feature branches/PRs and CI requests | Main-branch writes, production DB credentials, deployment |
| Outbox dispatcher | Claim and deliver allowlisted events | Mutate job business state or approve actions |
| Publisher adapter | Publish only after valid approval and policy re-check | General-purpose SQL or arbitrary content publication |
| Deployment adapter | Execute a narrowly approved deployment/migration | Self-approval; arbitrary production operations |

Prefer NOLOGIN capability roles with individual LOGIN service principals that inherit exactly one intended capability. For database job claims, do not grant every worker broad UPDATE on `maintenance_jobs`. Use narrowly scoped claim/heartbeat/complete functions per worker capability, or an equivalent row-level mechanism whose job-type allowlist is enforced by PostgreSQL, not merely by worker code.

Any SECURITY DEFINER function must have a dedicated NOLOGIN owner, pinned `search_path = pg_catalog, tsrfarm, pg_temp`, PUBLIC EXECUTE revoked, exact worker EXECUTE grants, and catalog smoke tests. No worker identity may own application tables, schemas, functions, sequences or databases.

## 6. Tenant and data isolation

The existing maintenance tables are platform-managed and are not tenant-owned. Phase 1 keeps them platform-scoped and does not grant `app_runtime` access.

If tenant-targeted jobs become necessary, do not simply add a nullable `tenant_id` and rely on convention. Introduce an explicit tenant-scoped data contract with FORCE RLS, tenant context binding, composite foreign keys, per-job authorization, and negative cross-tenant integration tests. A platform worker must not gain blanket access to all tenant records merely because it can claim a job.

Job payloads and outbox events must be schema-versioned, size-limited, validated against per-type schemas, and redacted before persistence. Treat external source content and AI-produced text as untrusted data, never as executable instructions.

## 7. Approval and policy enforcement

The worker can propose; it cannot approve its own action.

Before a controlled adapter performs a sensitive action, it must re-check:
- Approval status is approved, not expired or revoked.
- Approval action type exactly matches the requested action.
- The approval references the intended job/finding and immutable input hash.
- Approver identity is authorized and distinct from the requesting worker/service.
- Policy version is still accepted; policy drift invalidates or re-queues the request.
- The approval has not already been consumed by a different execution.

Production deployment, migration, data repair/deletion, security changes, retention changes and high-impact agronomy publication remain human-approved.

## 8. Required CI and disposable-PostgreSQL tests before implementation is accepted

- Concurrent claim race: one job, many workers, exactly one current lease.
- Lease expiry and reclaim: generation/token changes; stale worker heartbeat/completion rejected.
- Heartbeat after cancellation or terminal transition rejected.
- Retry schedule: bounded backoff, max attempts and dead-letter transition.
- Idempotent enqueue: same key + same input replays; same key + different input conflicts.
- Transaction rollback: job state and outbox event either both commit or both roll back.
- Outbox crash window: redelivery is safe and consumer deduplication prevents duplicate side effects.
- Worker capability matrix: each worker can claim only allowlisted job types and cannot perform another worker's operations.
- Runtime isolation: `app_runtime` cannot read/write maintenance jobs, findings, approvals or audit events.
- No worker role owns schema objects or has SUPERUSER/BYPASSRLS.
- Approval replay, expiry, revocation, wrong-action and self-approval attempts are denied.
- Tenant boundary tests are mandatory before any tenant-targeted job type is enabled.

## 9. Current implementation status (isolated feature branch)

Branch: `cime/durable-execution-foundation`. No merge to `main`, worker LOGIN principal, production credential, or deployment has been authorized.

Implemented and verified on disposable PostgreSQL:
- Migration 0023 extends the canonical maintenance job registry and introduces a separate transactional outbox.
- Migration 0024 adds a NOLOGIN monitor capability and SECURITY DEFINER claim/start/heartbeat/complete/fail functions with lease fencing and bounded retry.
- Migration 0025 adds an isolated NOLOGIN outbox dispatcher capability, claim/ack/fail functions, lease generations, retry and dead-letter handling.
- Migration 0026 adds a fenced outbox lease-heartbeat function.
- Migration 0027 adds a dedicated scheduler capability and an idempotent job enqueue function. It validates allowlisted job types, bounded JSON scope, canonical SHA-256 input-hash format, policy version and retry budget; same-key/same-input returns the existing job, while changed input conflicts. Job insert, audit event and `maintenance.job.queued` outbox event commit atomically.
- Migration 0028 adds cooperative cancellation with a separate control capability. Queued jobs cancel immediately; active jobs receive a durable cancellation request, workers cannot heartbeat/complete/fail after the request, and must acknowledge cancellation using their current lease. If the lease expires first, the next claim operation finalizes the job as cancelled and does not reassign it.
- Migration 0029 adds single-use approval consumption. A valid approval must be approved, unexpired, have a recorded decision and rationale, match the exact job and action type, and be consumed by the current running worker lease. Consumption is bound to the lease generation, audited, and emitted through the transactional outbox. Same-worker/same-generation retries are idempotently accepted; stale or different workers cannot reuse the approval.
- Migration 0030 adds consumer inbox receipts keyed by consumer and event ID. The consumer receipt and its local database side effects must run in the same caller-owned transaction. A rollback removes both; a committed receipt suppresses duplicate local effects on redelivery. The receipt function exposes the immutable outbox envelope and is isolated behind a dedicated NOLOGIN capability. External provider effects remain at-least-once and require provider-side idempotency keys; no exactly-once claim is made.
- Runtime catalog smoke tests enforce exact function inventory, pinned search paths, dedicated function owners, PUBLIC revocation, role separation and no direct API runtime access.
- Disposable PostgreSQL tests cover monitor lease reclaim/stale worker rejection, transient retry exhaustion and permanent failure, queued/active/expired cooperative cancellation, approval expiry/action binding/single-use/lease fencing, inbox rollback atomicity and duplicate-delivery suppression, outbox claim/ack/retry/dead-letter/heartbeat, idempotent scheduler enqueue and key/input conflicts, and concurrent monitor-worker and outbox claim races where only one worker can acquire the same job/event.
- Latest verified database workflow: Run #1326 passed for commit `3c48d4b2354ed7cc36e15b80b60f239cde311ed7`.

Still open before CIME is production-ready:
- Worker login principal, process runtime, observability, alerting, operational runbook and staging rehearsal.
- Full job-type policy registry and per-type timeout/lease/retry constraints.

## 10. Rollout sequence

1. Read-only inventory and catalog review of the existing CIME tables.
2. Finalize job-type registry, JSON schemas, state transition table and per-type retry/time limits.
3. Implement migration and privilege smoke tests in an isolated feature branch.
4. Implement claim/heartbeat/fencing/retry protocol and concurrent PostgreSQL tests.
5. Implement outbox and idempotent dispatcher/consumer tests.
6. Run disposable staging rehearsal and failure-injection tests.
7. Start with monitor-only workers; add quarantined knowledge ingestion next.
8. Enable branch/PR repair proposals only after review; keep production adapters approval-gated.

**Current gate:** database protocol is partially implemented and CI-verified in an isolated feature branch only. The worker runtime and production rollout remain blocked on the open items above and explicit owner approval.
