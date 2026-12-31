# CIME Durable Execution and Outbox Security Design

**Status:** Isolated CIME outbox dispatcher, care-task producer, consumer inbox/receipt persistence, and worker/consumer runtimes are implemented on the feature branch. Disposable PostgreSQL CI at commit `900e10dbc955ad0b45533efd3ce98da27e4c4185` passed database migration/RLS, PostGIS, API build/unit, API PostgreSQL integration, browser sync E2E, container image, and local staging rehearsal. The restart-recovery test validates receipt persistence before simulated worker crash, lease expiry/reclaim, idempotent replay, and fenced ACK. Evidence is branch/CI-only; production rollout remains approval-gated.  
**Date:** 2026-12-19  
**Scope:** Platform-level CIME job execution, worker isolation, event dispatch and auditability  
**Related:** ADR 0002, `docs/CONTINUOUS_MAINTENANCE_STRATEGY.md`, migrations 0001–0023

## 1. Decision summary

TSRFARM already has platform-managed control-plane tables from migration `0002_agricultural_knowledge_foundation.sql`:

- `maintenance_jobs`: durable job records, idempotency key, policy version, attempt limit, scheduled time, lease expiry, lifecycle status and result metadata.
- `maintenance_findings`: findings linked to jobs.
- `maintenance_approvals`: approval decisions for sensitive actions.
- `maintenance_audit_events`: platform-level audit history.

Do not create a second generic job table and do not reuse tenant offline-sync tables. Extend the existing CIME model only after the worker protocol and privilege model pass review.

The existing `maintenance_jobs` table is a durable job registry, but it is not yet a complete safe multi-worker execution protocol. The current schema does not record a lease owner, a fencing token, heartbeat time, explicit retry availability, structured last failure, or a durable dispatch/outbox event. A lease expiry timestamp alone cannot prevent a worker whose lease expired from writing a late result after another worker has reclaimed the job.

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

## 4. Schema evolution and runtime protocol

Migration `0023_cime_lease_metadata_and_transactional_outbox.sql` now adds the following additive metadata to the canonical `maintenance_jobs` registry:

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

Migration 0023 adds a dedicated `maintenance_outbox_events` table for durable delivery of events to notification, reporting, PR, and publication adapters. It is not a substitute for the job queue.

Minimum fields: event UUID, event type, aggregate type/ID, schema version, idempotency key, bounded JSON payload, creation time, delivery status, attempt count, next available time, lease owner/token/expiry, delivered time and redacted last error.

- Insert an outbox event in the same database transaction as the state change it represents.
- A dispatcher claims events atomically and delivers at least once.
- Consumers deduplicate by event ID/idempotency key and make their side effects idempotent.
- Mark delivered only after consumer acknowledgement; a crash between delivery and acknowledgement may cause redelivery.
- Poison events move to a dead-letter state with operator replay; never silently delete them.
- Do not publish external notifications or invoke deployment adapters inside the transaction that mutates a job row.

### Transactional business producer (migration 0056)

The care-task completion route invokes `tsrfarm.cime_enqueue_care_task_completed(tenant_id, planting_cycle_id, care_task_id, correlation_id)` inside the same PostgreSQL transaction as the care-task state change, activity and audit writes. The SECURITY DEFINER function is owned by `cime_control_owner`, validates the completed task against its tenant and planting cycle, and inserts a schema-versioned `care_task.completed` outbox event using a deterministic tenant/task idempotency key. PUBLIC EXECUTE is revoked; EXECUTE is granted to `app_runtime`. The API runtime receives no direct outbox table privilege. The producer is a business API capability, not a monitor-worker capability.

This establishes the producer boundary for this event only. It does not establish a worker process, delivery adapter, consumer idempotency, or end-to-end completion.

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

## 9. Rollout sequence

1. Read-only inventory and catalog review of the existing CIME tables.
2. Finalize job-type registry, JSON schemas, state transition table and per-type retry/time limits.
3. Implement migration and privilege smoke tests in an isolated feature branch.
4. Implement claim/heartbeat/fencing/retry protocol and concurrent PostgreSQL tests.
5. Implement outbox and idempotent dispatcher/consumer tests.
6. Run disposable staging rehearsal and failure-injection tests.
7. Start with monitor-only workers; add quarantined knowledge ingestion next.
8. Enable branch/PR repair proposals only after review; keep production adapters approval-gated.

**Current gate (reconciled 2026-12-31):** migrations 0023–0060 establish the outbox/consumer protocol and one `care_task.completed` event path. Worker and consumer runtimes, capability-separated LOGIN roles, fenced claim/ACK/fail operations, consumer inbox/receipt persistence, replay handling, and restart recovery are implemented on the isolated feature branch. At commit `900e10dbc955ad0b45533efd3ce98da27e4c4185`, all registered CI workflows passed: database migration/RLS, PostGIS, API build/unit, API PostgreSQL integration, browser sync E2E, container image build, and disposable local staging rehearsal. The restart-recovery scenario asserts one inbox and one receipt after worker crash and lease reclaim, and delivery under generation 2. This does not certify production credentials, production deployment, additional event types, broader CIME job orchestration, or operational SLOs; those remain out of scope and approval-gated.


## 10. Implemented schema foundation — migration 0023

Migration `0023_cime_lease_metadata_and_transactional_outbox.sql` introduces the first additive schema stage:

- Extends the existing canonical `maintenance_jobs` registry with lease owner/generation, heartbeat, retry availability, canonical input hash, bounded failure metadata, cooperative cancellation timestamp and replay lineage.
- Adds partial indexes for queued work and expired-lease recovery.
- Adds a dedicated `maintenance_outbox_events` table with event schema version, idempotency key, bounded JSON payload, delivery attempts, availability, lease generation and delivery/error metadata.
- Adds database constraints for valid outbox lease and delivered-state combinations.
- Explicitly revokes outbox table access from PUBLIC and tenant API runtime principals.

This is schema groundwork only. It does not yet implement atomic claim, heartbeat/fencing functions, worker capability roles, dispatcher, retries, or worker processes. No application runtime access is granted. CI/disposable PostgreSQL validation is required before this migration is considered accepted; no production database was changed.


## 11. Monitor capability protocol — migration 0024

Migration `0024_cime_monitor_claim_and_lease_fencing.sql` adds the first executable worker capability, limited to monitor-class job types:

- Creates `cime_control_owner` as a NOLOGIN SECURITY DEFINER owner and `cime_monitor_worker` as a NOLOGIN capability role. Neither role has SUPERUSER, BYPASSRLS, database creation, role creation or login privileges.
- Grants the monitor role schema USAGE and EXECUTE on four narrowly scoped functions only. It receives no direct SELECT/UPDATE on `maintenance_jobs` and no INSERT on the audit ledger.
- `cime_claim_monitor_jobs` claims eligible work with `FOR UPDATE SKIP LOCKED`, binds the lease owner to PostgreSQL `session_user`, increments the fencing generation, and recovers expired leases. Expired leases at the attempt limit move to dead-letter.
- Heartbeat/start, completion and failure operations require the matching session identity, job ID, current generation and unexpired lease. A stale generation affects zero rows and cannot complete or heartbeat a reclaimed job.
- Retryable failures use bounded exponential delay and the existing per-job attempt budget. Permanent failures become `failed`; exhausted retryable failures become `dead_letter`.
- Claim, start, completion, failure and lease-exhaustion transitions write to the platform audit ledger in the same transaction.

The initial smoke suite checks function-only ACLs, stale-generation rejection, lease reclaim, bounded retry/dead-letter behavior and the monitor job-type allowlist. The smoke suite currently uses `SET ROLE` under the disposable database owner; it does not yet prove a separately provisioned LOGIN worker principal or a true concurrent multi-session claim race.

**Still not implemented:** worker service/runtime, per-capability LOGIN provisioning, scheduler/knowledge/repair/outbox capabilities, outbox dispatch and consumer deduplication, explicit cancellation operation, failure-injection across process crash windows, and production/target DB ACL certification. Tenant data remains outside the monitor capability.


## 12. Cancellation recovery and worker acknowledgement — migration 0025

Migration `0025_cime_cancellation_recovery.sql` closes the cancellation gap in the monitor claim protocol:

- New claims explicitly exclude every job with `cancel_requested_at` set.
- During claim recovery, queued cancellation requests and expired leased/running cancellation requests transition to terminal `cancelled`, clear lease metadata and write a same-transaction audit event. This path does not increment the attempt counter.
- An active monitor worker may acknowledge cancellation only when PostgreSQL `session_user`, job ID, current lease generation and unexpired lease all match.
- Heartbeat and successful completion continue to reject cancellation-requested jobs. The worker must stop its work and acknowledge cancellation; if it disappears, the expired-lease recovery path finalizes cancellation.
- The acknowledgement function is SECURITY DEFINER, owned by `cime_control_owner`, revoked from PUBLIC and executable only by `cime_monitor_worker`.

The disposable smoke suite covers queued cancellation without attempt consumption, audit evidence, active-worker acknowledgement, heartbeat rejection and lease clearing. Runtime security smoke explicitly inventories the new privileged function and its grants.

This migration does not create a public cancellation-request API or grant tenant runtime access to CIME control-plane tables. A separately authenticated administrative cancellation workflow remains a distinct authorization decision. LOGIN worker identity and true concurrent multi-session claim race remain open.


## 13. Status reconciliation — 2026-12-29

This section supersedes earlier status statements in this ADR where they describe the state before migrations 0024, 0025 and 0049. Sections 10–12 remain historical implementation notes and should be read with this reconciliation.

### Verified database capabilities

- Migration 0023 creates the platform outbox table and durable lease metadata.
- Migration 0024 implements monitor-job claim, heartbeat, completion and failure functions with lease-generation fencing and a NOLOGIN capability role.
- Migration 0025 implements cancellation recovery and worker cancellation acknowledgement.
- Migration 0049 implements outbox claim, acknowledgement, retry and dead-letter functions, with a NOLOGIN capability role and function-only grants.
- Staging scripts exercise actual LOGIN identities and concurrent multi-session claim behavior for monitor jobs and outbox events.
- Disposable PostgreSQL CI validates migration/RLS, PostGIS capability, API integration and staging rehearsal.

### Remaining end-to-end gaps

The database protocol is not equivalent to a running CIME service. The following are not yet evidenced as implemented:

1. A production-shaped worker process that polls the outbox, dispatches only allowlisted event types, heartbeats/handles lease loss, shuts down gracefully and reports bounded operational metrics.
2. Business producers that insert outbox events in the same transaction as the business state transition they represent.
3. Consumer-side deduplication and side-effect idempotency across redelivery and crash-after-side-effect/before-ack windows.
4. End-to-end tests proving the producer → outbox → worker → consumer path and transaction rollback invariants.

The offline sync route reviewed for the 2026-12-29 evidence snapshot persists observations, observation metrics, audit rows and sync operation receipts, but does not currently insert an outbox event. Do not infer an atomic producer from the presence of the outbox table or dispatcher functions.

### Acceptance gate

CIME must remain classified as **database protocol implemented; end-to-end runtime incomplete** until the gaps above have implementation and automated evidence. Any producer contract must define event type, schema version, aggregate identity, idempotency key, payload minimization, consumer authorization and transaction boundary before code is added. Tenant identifiers and business payloads must not be exposed to a platform worker without a separately reviewed tenant-scoped capability.

No production credentials, deployment adapter, production migration or deployment is authorized by this status reconciliation.

## 12. Runtime implementation and disposable crash-window evidence — 2026-12-31

The isolated branch now contains a worker process (apps/api/src/cime-worker.ts) and an HTTP consumer (apps/api/src/cime-consumer.ts) for the single approved event type, care_task.completed, schema version 1.

- The worker uses a dedicated LOGIN inheriting only cime_monitor_worker; it has function-only outbox access, bounded polling/batch/timeouts, HTTPS delivery outside development localhost, bearer authentication, retry classification and generation-fenced ACK/failure calls.
- The consumer uses a dedicated LOGIN inheriting only cime_event_consumer; it has INSERT/SELECT access to its durable inbox and receipt tables, with forced RLS on tenant-owned receipts and a narrowly scoped service policy.
- Inbox and care-task completion receipt are committed in one PostgreSQL transaction. A replay with identical event identity and payload is acknowledged as duplicate; a conflicting payload under an existing event/idempotency key is rejected.
- The disposable crash-window rehearsal deliberately drops the first HTTP response after the consumer commits. The worker retries delivery; the consumer records no second receipt; the worker ACKs using the reclaimed lease generation. The test asserts delivered state, attempt 2, lease generation 2, one inbox row and one receipt row.
- The dispatcher database smoke test separately verifies stale-generation ACK rejection, current-generation ACK success, post-ACK failure rejection, bounded retry and dead-letter audit.

CI evidence for commit 07451a797d94115725bd2d9ffb47b4b22e7f9a45: API checks, database checks and local disposable PostgreSQL staging rehearsal all completed successfully. This is not production deployment evidence and does not authorize enabling new event types or production secrets.

## 14. CIME care-task event path acceptance reconciliation — 2026-12-31

This section supersedes the end-to-end gap and acceptance-gate statements in section 13 for the single `care_task.completed` schema-version-1 path only. Historical sections remain as dated implementation history.

### Verified on the isolated feature branch

For commit `a0a54975c169e5cd5d273c5bd1ad3fc55b2c503f`, GitHub Actions completed successfully:

- API checks: API build/test, PostgreSQL integration, container image build and browser sync E2E all succeeded.
- Database checks: PostgreSQL migration/RLS and PostGIS capability smoke both succeeded.
- Local staging rehearsal: disposable PostgreSQL rehearsal succeeded.

The passing API PostgreSQL integration includes the producer collision probe. Its transaction sets the tenant RLS context, alters the existing event payload identity only inside a transaction, verifies the producer rejects the mismatched planting-cycle identity with SQLSTATE `23505`, then rolls back and confirms the canonical event remains intact.

The care-task completion route locks the task row with `FOR UPDATE`, checks assignment and allowed source states, updates completion state, writes the care-task activity and audit record, then invokes the restricted producer within the same tenant transaction. A producer failure therefore rolls back the business transition and its accompanying records. Concurrent completion requests serialize on the task row; the second request observes a terminal state and is rejected rather than creating a second completion event.

The worker/consumer crash-window rehearsal previously passed on commit `07451a797d94115725bd2d9ffb47b4b22e7f9a45`: the consumer committed inbox and receipt, deliberately dropped the first response, worker retried, consumer deduplicated, and worker ACKed using the reclaimed lease generation. The rehearsal asserted one inbox row, one receipt, attempt 2, generation 2 and delivered outbox status.

### Scope and remaining limitations

This evidence accepts one narrow CIME event path in disposable CI only. It does not establish production deployment readiness, production secret provisioning, operational alerting/monitoring, backup/restore certification, or correctness of additional event types. No production credentials or deployment are authorized. Keep the event allowlist restricted to `care_task.completed` schema version 1 until each additional producer/consumer contract receives its own authorization, migration, isolation tests and failure-window evidence.


## 15. CIME operational metrics acceptance — 2026-12-31

Migration 0059 adds the read-only aggregate function `cime_get_outbox_operational_metrics()`. It returns queued, leased, delivered and dead-letter counts, oldest queued age in seconds, expired lease count and retry count. The function is owned by `cime_control_owner`; PUBLIC execution is revoked; only `cime_monitor_worker` receives EXECUTE. The worker and `app_runtime` receive no direct SELECT privilege on the platform outbox table.

The worker samples the function at most once per minute and emits structured logs. Metrics-read errors are caught and logged without blocking event polling, delivery, ACK, retry or lease recovery. The database smoke test exercises the metrics capability as `cime_monitor_worker` and asserts that queued, delivered, dead-letter and retry metrics reflect fixture transitions.

CI evidence for commit `0459b7f2ec5f3fa935e7aa51b661c7cbf9bceb89`: Database checks, API checks and disposable local PostgreSQL staging rehearsal completed successfully, including migration/RLS, PostGIS capability, API build/test, PostgreSQL integration, browser sync E2E, container image build and outbox metrics smoke assertions.

This is a bounded operational baseline, not a complete alerting or SLO system. Thresholds, notification routing, retention policy, production dashboards and capacity/performance certification remain unimplemented and require separate review. The current aggregate query scans the outbox table; do not claim it is certified for high-volume production until representative-volume benchmarks and query-plan review are completed.


## 16. Disposable outbox query-plan benchmark — 2026-12-31

The new disposable benchmark inserts 20,000 synthetic outbox rows in a transaction, runs ANALYZE, captures `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)` for the metrics aggregate and dispatcher candidate selection, and rolls back all fixtures.

Observed PostgreSQL CI results on the test runner:

- Metrics aggregate: sequential scan of 20,002 rows, 636 shared buffer hits, approximately 6.5–8.3 ms execution time across two workflow executions.
- Dispatcher candidate selection: bitmap heap scan using both `idx_maintenance_outbox_claimable` and `idx_maintenance_outbox_expired_lease`, top-N heapsort, approximately 2.0–2.7 ms execution time, with 666 shared buffer hits.
- The plan used the existing partial indexes for claimable queued rows and expired leases. No additional index is justified by this limited synthetic run alone.

These numbers are disposable CI observations, not production SLOs or a capacity certification. The test dataset is small, cache-resident and synthetic; it does not represent long-lived event retention, skewed status distributions, concurrent writers, storage latency, or production hardware. Before production capacity acceptance, repeat at larger scales (including 100k and 1M rows), with cold/warm cache distinctions, concurrent claimers and realistic status/age distributions. Review write amplification and vacuum behavior before adding indexes.

For commit `4adbef009e2e11c46692f2b0204953d919166855`, Database checks completed successfully, including the benchmark. API PostgreSQL integration and disposable staging were still running at the time of this evidence update; their results must be checked separately.


### 100k-row scale run — disposable CI

Commit `f7044f9c14f71837c7369385b44b8c49c05c4754` completed Database checks, API checks and disposable local staging successfully. The 100k benchmark ran in Database checks and staging.

Observed results on the CI runner:

| Query | 20k rows | 100k rows |
|---|---:|---:|
| Metrics aggregate | 7.66 ms | 23.34 ms |
| Aggregate shared buffer hits | 636 | 3,852 |
| Dispatcher candidate selection | 2.38 ms | 13.70 ms |
| Dispatcher shared buffer hits | 666 | 3,982 |

The 100k aggregate switched to a parallel sequential scan with two workers. Dispatcher selection continued using the existing partial claimable and expired-lease indexes, then bitmap heap scan and top-N heapsort. No new index is introduced based on this evidence.

The 100k dataset and all fixtures were created in a disposable transaction and rolled back. Results are specific to this CI runner and warm-cache synthetic distribution; they are not an SLO, production throughput claim, or a substitute for concurrency and cold-cache tests.


## 17. Worker shutdown and replay rehearsal — 2026-12-31

Commit `e26a5d03053baea99e5dee53eca2519b588f90fb` completed all three workflow groups successfully:

- Database checks: PostgreSQL migration/RLS and PostGIS capability smoke.
- API checks: API build/test, PostgreSQL integration, browser sync E2E and container image build.
- Local staging rehearsal: disposable PostgreSQL rehearsal.

The staging rehearsal runs `scripts/staging/test-cime-worker-crash-window-replay.sh`. It starts the worker and consumer using separate LOGIN identities, makes the consumer commit its inbox and completion receipt but drop the first HTTP response, then verifies the worker retries and the consumer deduplicates the replay. Assertions require one inbox row, one receipt, outbox status `delivered`, attempt 2, lease generation 2 and the expected first-attempt network error classification.

After delivery, the test sends SIGTERM while the worker is in its polling lifecycle and asserts a clean process exit plus the structured `Shutdown drain complete.` log. This verifies shutdown wake-up/drain after delivery and the durable response-loss replay path.

**Not yet proven:** SIGTERM arriving while the HTTP request is actively in flight; forced lease expiry while the old worker is still delivering; a second worker reclaiming that lease and rejecting the old worker's ACK; and PostgreSQL disconnect/reconnect during claim or ACK. These remain separate acceptance cases. The existing test's shutdown signal is sent after the event reaches `delivered`, so it must not be described as an in-flight shutdown test.

Evidence is limited to disposable CI. It does not authorize production deployment, production credentials, or enabling additional event types.


## 18. In-flight delivery shutdown acceptance — 2026-12-31

Commit `e91c9b31bfbf853853a56f401f44e3d006c8f6a1` completed Database checks, API checks and local staging rehearsal successfully. The crash-window rehearsal now configures a bounded test-only 2-second delay after the consumer commits its receipt, waits until the second delivery attempt has one durable receipt while the outbox remains leased, and sends SIGTERM while the worker is awaiting the HTTP response.

The test then requires the worker to drain and exit, and verifies the outbox is delivered with attempt 2 and lease generation 2, exactly one inbox row, exactly one completion receipt, and the expected first-attempt network error classification. The response delay is disabled in production by the consumer's NODE_ENV guard.

This closes the in-flight HTTP shutdown acceptance case for the tested response-delay path. It does not prove all network partitions or PostgreSQL failover scenarios. In particular, database connection interruption during claim/ACK and recovery after server-side connection termination remain separate tests. The lease-reclaim test uses two actual LOGIN roles and validates generation advancement, stale ACK rejection and current-owner ACK; that test is included in the same disposable staging pipeline.

No production rollout is implied by this evidence.


## 19. PostgreSQL idle pooled-backend recovery — 2026-12-31

Commit `bdcb663b502334c0fb094af90e9cec19e3fe0c7c` completed API checks, Database checks and local staging rehearsal successfully. The disposable staging crash-window test now selects exactly one idle backend belonging to the CIME worker (matching its application_name and LOGIN identity) and terminates that backend. It does not terminate every worker connection.

The worker has a Pool-level idle-client error listener. After the targeted backend termination, the in-flight delivery response completes and the worker's ACK query obtains a replacement connection from node-postgres Pool. The test requires the event to reach `delivered`, attempt 2, lease generation 2, one consumer inbox row and one completion receipt, and then requires clean SIGTERM drain.

This proves recovery from one terminated idle pooled backend in the tested disposable CI topology. It does not prove PostgreSQL server restart, primary failover, network partition during an active SQL statement, or process restart with an outstanding lease. Those remain outside this acceptance result.


## 20. Worker process restart after durable consumer commit — 2026-12-31

Commit `b1d859403e5bceb7db419a421be1fbbeefd9e5c3` completed all API checks, Database checks and local staging rehearsal successfully. The restart recovery rehearsal uses a 15-second lease, matching the lower bound enforced by `cime_claim_outbox_events(integer,integer)`.

The test starts Worker A, waits for the consumer's durable inbox and completion receipt while the outbox remains leased, then sends SIGKILL to Worker A before its ACK. After lease expiry, Worker B starts and re-delivers the same event. The consumer deduplicates the replay. Assertions require outbox `delivered`, attempt 2, lease generation 2, exactly one inbox row and exactly one completion receipt, followed by a clean SIGTERM drain of Worker B.

This is disposable PostgreSQL CI evidence for process-crash recovery after consumer commit and before outbox ACK. It does not establish host-level restart orchestration, PostgreSQL primary failover, or network partition recovery during an active SQL statement.

## 14. Runtime and consumer implementation evidence — 2026-12-31

The isolated feature branch now contains executable outbox worker and HTTP consumer processes. This section reconciles the earlier remaining-gap list; it does not authorize production rollout.

### Runtime entrypoints

- `apps/api/src/cime-worker.ts` polls the fenced PostgreSQL outbox claim function, accepts only `care_task.completed` schema version 1, sends the event with the stable idempotency key, rejects redirects, applies a bounded request timeout, ACKs using the claimed lease generation, and records retryable/non-retryable failures through the fenced failure function.
- The worker validates HTTPS for non-local delivery endpoints, requires a delivery token of at least 32 characters, bounds poll/batch/timeout/lease settings, emits bounded operational metrics, observes pool idle errors, and drains active delivery before shutdown.
- `apps/api/src/cime-consumer.ts` exposes a bounded HTTP endpoint, uses constant-time bearer-token comparison, caps request body size, validates the event envelope and deterministic idempotency key, and persists inbox plus receipt atomically in one PostgreSQL transaction.
- Duplicate delivery is accepted only when event ID, idempotency key, type, schema version and canonical payload match; mismatched reuse returns HTTP 409. Persistence failure returns HTTP 503 so the dispatcher can retry.
- Package scripts expose `start:cime-worker` and `start:cime-consumer`.

### Disposable runtime failure-injection evidence

The staging suite includes:
- `test-cime-consumer-http-replay.sh`: missing token rejection, first delivery, exact duplicate replay and payload conflict.
- `test-cime-consumer-http-contract.sh`: duplicate 200, payload conflict 409 and forced persistence failure 503.
- `test-cime-consumer-login-idempotency.sh`: separate LOGIN identity, least-privilege inbox/receipt access, concurrent insert dedupe and receipt/inbox identity binding.
- `test-cime-worker-crash-window-replay.sh`: consumer commits receipt then drops/delays response; worker retries; exactly one inbox and receipt remain; current lease is ACKed and worker drains on SIGTERM.
- `test-cime-worker-restart-recovery.sh`: worker A is killed after durable consumer commit and before ACK; lease expires; worker B reclaims with generation 2; replay leaves exactly one inbox and receipt and marks event delivered.
- `test-cime-outbox-login-concurrency.sh`: actual LOGIN workers race claims, wrong owner ACK is rejected, lease reclaim increments generation, stale ACK is rejected and current owner ACK succeeds.

### Scope qualification

The current consumer's durable effect is the idempotent inbox plus `cime_care_task_completion_receipts` record. It does not yet perform an additional downstream business action such as notification, agronomy workflow mutation or external publication. Therefore the tests prove durable event acceptance and duplicate-safe receipt persistence across the outbox crash window, not exactly-once execution of arbitrary downstream business side effects.

The worker/consumer protocol is implemented for one allowlisted event type only. Additional event types, production secret provisioning, production deployment, live provider certification, operational SLOs and broader maintenance-job orchestration remain separate approval-gated work.

### Exact-head CI evidence

At PR #293 head `848c42ea6e9789ed489ec1e896e3f274b891fbe0`, the pull_request workflows all completed successfully: Web Application Checks (52902356741), API checks (52902356751), Database checks (52902356787), and Local staging rehearsal (52902356836). API jobs included build/unit, PostgreSQL integration, browser sync E2E and container image build; all passed. This verifies the branch head only and is not production acceptance.

## 15. Container packaging and operational boundary — 2026-12-31

The repository root `Dockerfile` builds the API TypeScript project into `/app/dist` and uses `node dist/server.js` as its default command. Because the TypeScript project emits `dist/cime-worker.js` and `dist/cime-consumer.js`, the same immutable image can technically run the two CIME processes by overriding the container command:

- API: `node dist/server.js`
- CIME worker: `node dist/cime-worker.js`
- CIME consumer: `node dist/cime-consumer.js`

This is an image capability, not proof of an operational deployment. The inspected repository tree did not contain a canonical Compose/orchestrator service definition for the three processes. Therefore the following remain OPEN before production readiness:

1. Define three separate service instances from the same pinned image digest, each with its own command and least-privilege database login.
2. Supply independent secrets: API runtime credentials, CIME worker delivery bearer token, and consumer database credentials/token. Never pass the worker DB password or consumer bearer token to the API container.
3. Configure restart policy, resource limits, read-only root filesystem where compatible, dropped Linux capabilities, non-root UID, bounded logs, and private service networking.
4. Add worker liveness/readiness semantics that distinguish process alive from DB claim capability; the consumer `/healthz` currently reports process liveness and does not prove DB readiness.
5. Do not publish the consumer port to the public internet. Allow only the worker-to-consumer network path, with TLS or a trusted private transport and secret rotation.
6. Document graceful shutdown and lease sizing as operational settings; preserve the worker's timeout/lease invariant.

Do not mark CIME deployment readiness from Docker image build success alone. A disposable three-service container rehearsal and security inspection of the effective runtime environment are required before any production rollout.

## 16. Disposable three-service staging topology — 2026-12-31

Added `compose.cime.staging.yml` with three distinct processes built from the same API image:

- API service runs `dist/server.js`, publishes only to host loopback `127.0.0.1:8080`, and receives only its dedicated API database URL.
- Consumer runs `dist/cime-consumer.js`, has no published host port, receives a separate consumer database URL and bearer token, and exposes `/readyz` only on the private container network.
- Worker runs `dist/cime-worker.js`, receives a separate worker database URL and the delivery token, depends on consumer readiness, and uses an explicit non-production staging flag for HTTP on the isolated internal network. The worker rejects this HTTP exception when `NODE_ENV=production`; production delivery remains HTTPS-only.

All three services use a read-only root filesystem, non-root image user, dropped Linux capabilities, `no-new-privileges`, bounded tmpfs, and restart policy. The network is marked internal; only API is bound to host loopback. Secrets are injected through required environment variables and no secret values are committed.

The consumer now exposes `/readyz`, which checks a real PostgreSQL query and returns 503 when the database is unavailable. `/healthz` remains process liveness only.

The API workflow now validates Compose interpolation and topology using placeholder credentials. This is static configuration validation only. It does not yet prove that the three containers start together, that the supplied database logins have the intended grants, or that private HTTP transport is suitable for any environment beyond disposable local staging. Do not use this staging Compose file as a production manifest.

## 17. CI finding — explicit staging transport opt-in in worker failure-injection tests

The first Compose/readiness branch CI run passed database checks, web checks, API build/unit tests, browser sync E2E and container image build, but failed both API PostgreSQL integration and local staging rehearsal at the worker crash-window tests. The worker correctly rejected the test's loopback HTTP endpoint because the new guard requires `CIME_ALLOW_PRIVATE_HTTP_FOR_STAGING=true` in every non-production process that uses the explicit staging exception.

Both disposable worker failure-injection scripts now set this opt-in flag for their localhost endpoint. The production guard remains unchanged: when `NODE_ENV=production`, the flag cannot permit HTTP. The test scripts use disposable localhost transport only and do not alter production network policy.

The failing exact-head run was `d659aa3ddd658611f2c0c461a2534d103365ffaa`; corrections are in commits `efffe26c1b29e80f37ab40ab74982dd493610801` and `a831f9e0ae29826e31bed2f9c9a2f78cdff5eb35`. Fresh exact-head CI is required before treating crash-window/restart tests as passing with the new transport guard.

## 18. Transport-guard correction verified by exact-head CI — 2026-12-31

The corrected commit `01f174205bb0cfaee04a3239359e17ba9cb7e54a` completed all pull_request workflows successfully:

| Workflow | Run ID | Result |
|---|---:|---|
| API checks | 52904244347 | success |
| Local staging rehearsal | 52904244453 | success |
| Web Application Checks | 52904244419 | success |
| Database checks | 52904244432 | success |

The API jobs passed: API PostgreSQL integration (including CIME consumer HTTP contract, crash-window replay and worker restart recovery), API build/unit tests, container image build plus Compose static validation, and browser sync E2E. The disposable PostgreSQL rehearsal also passed.

This verifies the explicit private-HTTP staging opt-in correction and the new readiness/Compose configuration validation at this exact branch head. It does not establish that the three services were started together through Compose: the workflow currently validates Compose configuration statically and separately executes the worker/consumer failure-injection scripts as local Node processes. A full Compose runtime rehearsal with distinct database logins and network isolation remains OPEN. Production deployment and production secret provisioning remain unapproved.

## 19. Disposable three-container runtime rehearsal added — 2026-12-31

Added `scripts/staging/rehearse-cime-compose-runtime.sh` and wired it into `scripts/staging/rehearse-local-postgres.sh` after the dedicated LOGIN identities are provisioned by the existing CIME worker/consumer tests.

The rehearsal:
- Builds the API image once and starts API, worker and consumer as three separate containers from that same image.
- Uses separate disposable database LOGIN URLs: `app_runtime_ci`, `cime_outbox_worker_ci`, and `cime_event_consumer_ci`.
- Uses an ephemeral random consumer bearer token generated at runtime; no token is stored in Git.
- Waits for API process health and consumer PostgreSQL-backed readiness.
- Waits for worker startup and a successful outbox operational metrics query, proving the worker's database capability is usable.
- Verifies consumer has no published host port and all three service containers are running.
- Uses an internal Compose network, loopback-only API host binding, read-only filesystems, dropped capabilities and automatic cleanup of the isolated project.

The Compose file maps `host.docker.internal` to the Docker host gateway for the disposable local PostgreSQL instance. This is strictly a staging bridge to the loopback-bound disposable database, not a production topology. The API process health probe is liveness only; consumer readiness and worker metrics provide database-backed checks for their respective processes.

This is now an executable runtime rehearsal in the local staging pipeline, not merely static Compose config validation. It has not yet passed on CI: the latest change requires fresh local staging rehearsal and API workflow results. The rehearsal verifies startup/connectivity/isolation basics, not end-to-end event delivery inside Compose; crash-window and restart-recovery remain covered by the existing separate HTTP/worker failure-injection scripts.
