# Phase 6.1.16 — Bootstrap Quota, Snapshot Budget and Cleanup Design

**Status:** design plus partial schema/API implementation; numerical quota enforcement and cleanup remain pending.  
**Branch:** `feature/phase-6-1-19a-bootstrap-completion`  
**Scope:** offline bootstrap session creation, retained snapshot storage, concurrency and cleanup.

## 1. Verified implementation baseline

Reviewed `apps/api/src/routes/bootstrap.ts` and `apps/api/src/auth/tenant-context.ts` on the feature branch.

Current behavior:
- Bootstrap creation runs inside the transaction opened by `withTenantContext`.
- The route locks the tenant row using `SELECT ... FOR UPDATE`, reads the maximum visible `sync_changes.change_cursor`, creates a session, and copies six tenant data families into `sync_bootstrap_items`.
- The six copied families are farms, plots, planting cycles, planting-cycle events, observations and observation metrics.
- The route now performs a PostgreSQL-side preflight over the fixed six-table allowlist before creating a session or inserting items. It estimates total item count and logical serialized JSON bytes, rejects counts that exceed the current `INTEGER` schema representation, then materializes the snapshot and compares actual item/byte totals against the preflight estimate before commit. A mismatch throws and rolls back the enclosing tenant transaction. The stored `item_count` and `payload_bytes` are populated only after the comparison succeeds.
- Migration `0012_bootstrap_quota_lifecycle.sql` adds `payload_bytes`, `completed_at`, `invalidated_at`, mutually exclusive terminal-state checks, a partial active-session index, and narrowly scoped runtime UPDATE privileges. Existing payload byte counts are backfilled.
- Pagination excludes completed and invalidated sessions as well as expired sessions.
- The route does not currently enforce approved active-session, item-count, byte-size, or tenant-storage quotas. The only current preflight rejection is the hard representational ceiling imposed by the existing `INTEGER` `item_count` column; this is not a configurable capacity policy.
- Phase 6.1.19A adds a device-bound completion/acknowledgement endpoint on the dedicated draft branch; it validates server-side item count and final item cursor under a session row lock, writes one audit event, and supports idempotent retry. CI acceptance remains pending.
- Pagination is bounded to a maximum of 200 items per request.
- Item retrieval rejects missing or expired sessions, but this does not delete their stored rows.
- The tenant row lock serializes bootstrap-creation transactions for the same tenant because every creation takes the same lock. It is not an explicit quota and does not provide a durable storage budget.
- `withTenantContext` uses the default PostgreSQL transaction isolation level unless changed; the bootstrap handler does not currently request a repeatable-read snapshot.

Migration `0010_offline_bootstrap_snapshots.sql` sets the default TTL to 24 hours and defines `sync_bootstrap_items.session_id` with `ON DELETE CASCADE`. The existing `(tenant_id, session_id, item_cursor)` index supports tenant-scoped pagination. Migration `0012` adds lifecycle/accounting metadata but does not create a cleanup worker or grant DELETE privileges.

## 2. Resource model and quota definitions

Keep the quota dimensions explicit. A session limit alone does not bound the size of one snapshot.

| Dimension | Proposed initial ceiling | Meaning |
|---|---:|---|
| Active sessions per tenant | 2 | Sessions with `expires_at > now()` and not completed/invalidated |
| Concurrent creation per tenant | 1 | Only one snapshot build for a tenant at a time |
| Items per session | 25,000 | Total rows copied across all six entity families |
| Snapshot payload bytes per session | 32 MiB | Sum of the JSONB text representation in the database encoding, not compressed storage bytes |
| Retained items per tenant | 50,000 | Sum of item counts for unexpired sessions |
| Retained payload bytes per tenant | 64 MiB | Sum of stored payload byte estimates for unexpired sessions |
| Session TTL | 24 hours | Preserve current default as the initial policy |
| Cleanup batch size | 500 sessions | Maximum expired parent sessions selected per cleanup transaction |
| Cleanup cadence | Every 15 minutes | Operational target, not an API request hook |

These are conservative **starting proposals**, not measured production capacity or immutable constants. Keep them configurable per deployment, record them in the capacity decision, and validate them against realistic tenant fixtures before acceptance. If real tenant data regularly approaches the limits, run a measured capacity exercise before raising ceilings.

## 3. Admission control and race safety

### Verified existing serialization contract

Migration 0009 defines `record_sync_change()`, which locks the tenant row with `FOR UPDATE` before allocating a change-feed cursor. Migration 0010 attaches that trigger to farms and plots. The same trigger covers planting-cycle inserts/updates and observation/event/metric inserts. The current bootstrap route also locks that same tenant row before reading the watermark and copying the six snapshot families.

For the currently exposed mutation routes, this creates a per-tenant write fence:
- a write already holding the tenant row lock must finish before bootstrap acquires it;
- after bootstrap acquires it, writes whose change-feed triggers use that lock wait until bootstrap commits;
- cursor allocation for the tracked changes is serialized behind the same tenant lock, so per-tenant cursor order follows transaction completion order.

Therefore, the existing tenant lock is not merely incidental: it is part of the current commit-consistent watermark protocol and already serializes bootstrap creation for the same tenant. Do not replace it with an advisory lock or separate quota row without preserving this write-fence invariant.

### Required behavior

1. Authenticate OIDC actor and verify active tenant membership plus `sync:pull`.
2. Acquire the existing tenant-row `FOR UPDATE` lock before any watermark or snapshot data read.
3. Re-evaluate active session count and retained item/byte usage while holding that lock.
4. Reject if the active-session or tenant-retention ceiling would be exceeded.
5. Calculate expected item count and payload bytes before inserting the snapshot.
6. Reject an oversized snapshot before materializing all items.
7. Insert the session and items, store final item/byte totals, and commit atomically.
8. Release the tenant lock automatically at transaction end.

The tenant lock also serializes relevant writes for the duration of snapshot creation. Measure lock wait and snapshot duration under realistic data volumes. If the lock becomes too expensive, redesign the change-feed write fence and bootstrap snapshot protocol together; do not optimize quota admission in isolation.

### Snapshot consistency and mandatory regression coverage

The current route uses PostgreSQL's default READ COMMITTED isolation, but the reviewed schema has an explicit tenant-lock protocol: all currently exposed mutations of the six copied entity families are expected to execute a trigger that locks the same tenant row before inserting a change cursor. This means the current bootstrap lock can provide a stable view for those mutations even though separate READ COMMITTED statements normally may see different snapshots.

This guarantee is conditional and must be tested:
- verify every insert/update route that can mutate farms, plots, planting cycles, planting-cycle events, observations and observation metrics fires a trigger that acquires the same tenant row lock;
- verify there are no untracked DELETE or UPDATE paths for snapshot source tables;
- verify a concurrent write that started first completes before bootstrap watermark capture;
- verify a write started after bootstrap acquires the lock cannot commit until after snapshot commit and is therefore delivered by the subsequent change feed;
- verify per-tenant cursor allocation follows commit order under concurrent writers.

Do not change to REPEATABLE READ merely as a substitute for these tests. If future write paths bypass the trigger/tenant-lock protocol, either bring them into the protocol or adopt a stronger snapshot/isolation design with a proven cursor contract.

## 4. Preflight item and byte estimation

The six entity families must be counted and measured using one fixed allowlist; never accept table names from a request.

For each source family, estimate:
- row count;
- logical serialized JSON payload bytes, using PostgreSQL-side measurement such as `octet_length(to_jsonb(src)::text)`;
- aggregate item count and aggregate payload bytes.

Reject before inserting if:
- the per-session item ceiling is exceeded;
- the per-session byte ceiling is exceeded;
- tenant retained item/byte budgets would be exceeded.

Persist `item_count` and a byte-accounting field such as `payload_bytes` on the session. Define precisely whether the byte measure covers logical serialized JSON representation only or total table/index/storage overhead. The proposed limit above covers logical serialized JSON representation only; it is not a promise about physical disk usage.

The preflight estimate and actual inserted totals must be compared before commit. If actual totals differ from the admitted estimate or exceed a ceiling, abort the entire transaction. This prevents committed over-limit sessions. The implementation must also prove that estimation itself cannot cause unbounded memory allocation; aggregation stays inside PostgreSQL.

## 5. Session lifecycle

Proposed lifecycle:
- **active:** created and readable until expiry;
- **completed:** client explicitly acknowledges that the snapshot was fully applied;
- **expired:** expiry timestamp has passed;
- **invalidated:** administrative or security action terminates access before expiry.

The Phase 6.1.19A draft implementation adds `POST /api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/complete`. It requires active tenant membership with `sync:pull` plus the enrolled device credential bound to the session creator. Under `SELECT ... FOR UPDATE`, the API compares the database item count and maximum `item_cursor` with both the session metadata and client acknowledgement. A mismatch returns `409 BOOTSTRAP_COMPLETION_MISMATCH`; a first successful transition sets `completed_at` and writes one audit event. Repeated valid acknowledgements return idempotent success, including after expiry, so a lost response can be retried. Completion does not delete data synchronously; it marks the session for asynchronous cleanup according to the still-pending retention policy. The client retries acknowledgement whenever its durable IndexedDB state is already complete. This acknowledgement confirms the client-reported completion contract; it is not cryptographic proof of local IndexedDB integrity.

An expired or invalidated session must not be pageable. A completed session may be retained for a short configurable grace period if retry/recovery requirements justify it; otherwise it becomes cleanup-eligible immediately. Do not extend TTL indefinitely on each page request.

## 6. Cleanup worker design

Run cleanup outside the API request path as a separate, least-privilege worker process or scheduled job. Do not create one in-process timer per API replica.

Worker contract:
1. Acquire a single-worker lease or PostgreSQL advisory lock so multiple instances do not race.
2. Select a bounded batch of expired/completed/invalidated sessions, ordered by expiry/creation time.
3. Lock selected parent rows with `FOR UPDATE SKIP LOCKED`.
4. Delete parent sessions and rely on `ON DELETE CASCADE` only after the migration's FK is verified; otherwise delete child items and parent rows in one transaction.
5. Commit each batch independently.
6. Repeat until the batch limit or worker time budget is reached.
7. Emit counts, bytes reclaimed, duration, failures and oldest-expired age. Do not log payloads or credentials.

The cleanup operation must be idempotent and safe to retry after a process crash. A partially processed batch must roll back as a unit. If cascade deletion is used, verify its index path on `sync_bootstrap_items(session_id)`; large cascades must be measured.

### Worker privilege boundary

- API runtime role: create/read sessions and items only as required by tenant API policy; no broad table maintenance privileges.
- Cleanup worker role: delete only eligible bootstrap sessions/items and read the minimal metadata required for cleanup; no tenant business-table mutation, no identity administration, no DDL.
- Migration role: schema changes only, never used by API or worker.
- Verify RLS and FK behavior with the actual roles, not a table owner or superuser.

No external paid scheduler is required by this design. The deployment can use a host/container scheduler appropriate to the eventual hosting topology. If a PostgreSQL-native scheduler is considered later, verify extension availability and operational support before selecting it.

## 7. API capacity responses

Use stable machine-readable error codes and avoid leaking tenant capacity details to unauthorized callers.

| Condition | Suggested response | Error code | Required behavior |
|---|---:|---|---|
| Active-session quota reached | 429 | `BOOTSTRAP_ACTIVE_SESSION_LIMIT` | Include a bounded `Retry-After` based on the earliest eligible expiry where safe |
| Snapshot exceeds per-session item/byte ceiling | 413 | `BOOTSTRAP_SNAPSHOT_TOO_LARGE` | No session or item rows committed |
| Tenant retained snapshot budget reached | 429 | `BOOTSTRAP_TENANT_QUOTA_EXCEEDED` | Include retry guidance if cleanup can free capacity |
| Admission lock cannot be acquired within bounded wait | 429 or 503 | `BOOTSTRAP_CAPACITY_BUSY` | No partial session; include retry guidance |
| Session expired/completed/invalidated | 404 or stable 410 policy | `BOOTSTRAP_SESSION_NOT_AVAILABLE` | No item data returned |

Choose and document one status code for unavailable sessions before implementation so clients can handle it consistently. A failed admission must not create a parent session, orphan items, or audit a successful bootstrap.

## 8. Required indexes and schema review

Before writing a migration, inspect the actual DDL for:
- `sync_bootstrap_sessions` primary key and tenant foreign key;
- `sync_bootstrap_items` foreign key to session and its `ON DELETE` behavior;
- `sync_bootstrap_items(session_id, item_cursor)` pagination index;
- `sync_bootstrap_sessions(tenant_id, expires_at)` active/expired lookup index;
- any uniqueness or check constraints needed for tenant-safe session references;
- nullable/completed/invalidated lifecycle columns and byte-accounting column.

Implemented in migration 0012:
- `payload_bytes BIGINT NOT NULL DEFAULT 0 CHECK (payload_bytes >= 0)` on sessions, backfilled from `sum(octet_length(payload::text))` for existing snapshot items;
- `completed_at` and `invalidated_at` timestamps with mutually exclusive terminal-state constraint;
- partial active-session index on `(tenant_id, expires_at)`.

Still pending:
- configurable quota admission and approved limits (preflight estimation and actual-vs-estimated accounting are now implemented);
- cleanup worker and least-privilege role design; Phase 6.1.19A completion and Phase 6.1.19B invalidation are implemented on separate draft branches and await CI acceptance;
- cleanup worker and its least-privilege role;
- measured query plans and capacity validation.

Avoid a denormalized quota counter until the correctness and recovery strategy is explicit. Deriving active totals from indexed session metadata is simpler initially; if measured tenant volume makes aggregation expensive, introduce a transactional usage ledger with reconciliation tooling.

## 9. Observability and operational SLOs

Record safe metrics:
- bootstrap admission attempts / accepted / rejected by stable reason code;
- snapshot item count and payload bytes (histogram);
- snapshot build duration and lock wait duration;
- active session count and retained payload bytes per tenant (aggregate metrics; do not expose cross-tenant labels publicly);
- cleanup batches, deleted sessions/items, reclaimed payload bytes and failures;
- oldest expired-but-not-cleaned session age.

Initial operational targets for staging:
- no successful admission exceeds configured item/byte/session limits;
- cleanup lag remains below two cleanup intervals under normal load;
- cleanup can resume after forced worker termination without orphaned items;
- API page requests remain bounded by the 200-item limit;
- quota checks do not hold tenant admission locks while waiting on network or external services.

Do not label these staging targets as production SLOs until measured.

## 10. Acceptance tests

### Quota and concurrency
- Two concurrent bootstrap requests for one tenant cannot both exceed the active-session limit.
- Different tenants do not block each other.
- Item and byte ceilings reject before unbounded snapshot materialization.
- Tenant aggregate limits include all unexpired sessions and exclude expired/completed sessions according to the chosen lifecycle policy.
- Rejected admission leaves zero session and zero item rows.
- A retry after a transient failure does not duplicate a live snapshot.

### Snapshot correctness
- All copied entity families and cursor watermark use one consistent snapshot.
- Concurrent writes during bootstrap are either included below the watermark or delivered by the subsequent change feed; no update is lost.
- Large count/byte values do not overflow integer accounting.
- Payload accounting is stable and documented.

### Cleanup
- Expired session pages are denied before cleanup.
- Cleanup removes expired parent and child rows according to verified FK semantics.
- Active sessions are never deleted by cleanup.
- Concurrent page reads and cleanup do not return partial pages or leak deleted rows.
- Multiple cleanup workers cannot double-process a batch.
- Worker crash and restart are safe and idempotent.
- Worker role cannot delete tenant business data or mutate identity records.

### Staging evidence
- Small, medium and maximum-allowed tenant fixtures.
- Concurrent tenant and cross-tenant bootstrap tests.
- Forced worker interruption/restart.
- Storage before/after cleanup and query-plan evidence for quota and cleanup indexes.
- Exact commit SHA and CI workflow URLs attached to the release evidence.

## 11. Decisions still required before implementation

| Decision | Proposal | State |
|---|---|---|
| Active sessions per tenant | 2 | Proposed; validate with field-device workflow |
| Concurrent snapshot builds | 1 per tenant | Proposed |
| Max items per session | 25,000 | Proposed; validate against actual tenant volume |
| Max payload bytes per session | 32 MiB | Proposed; logical JSON text-byte measure |
| Tenant retained items | 50,000 | Proposed |
| Tenant retained payload bytes | 64 MiB | Proposed |
| Session TTL | 24 hours | Existing default; confirm policy |
| Cleanup batch | 500 sessions | Proposed; benchmark cascade cost |
| Cleanup cadence | 15 minutes | Proposed; depends on scheduler |
| Completed-session grace | 0–60 minutes | Decide based on client retry semantics |
| Expired session response | 404 or 410 | Choose one API contract |
| Snapshot isolation / cursor contract | Repeatable snapshot + no skipped change cursor | Mandatory correctness gate |

**Disposition:** schema preparation is implemented on the feature branch in migration `0012`; PostgreSQL-side preflight estimation and actual-vs-estimated accounting are implemented in `apps/api/src/routes/bootstrap.ts`, with an API integration assertion for stored counts/bytes. These changes are not applied to production. No owner-approved numeric quota is enforced, the completion endpoint and client retry flow are implemented on draft PR #25; administrative invalidation is implemented on draft PR #26. Both await CI acceptance. No cleanup worker/role exists. Proceed with policy enforcement only after capacity limits and lifecycle policy are approved and validated against staging data.


## Phase 6.1.19B — Administrative invalidation draft

The separate branch `feature/phase-6-1-19b-bootstrap-invalidation` adds `POST /api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/invalidate`.

- Requires tenant `device:manage` permission and an explicit owner/admin role check.
- Requires a 3–500 character reason; leading/trailing whitespace is trimmed and control characters are rejected.
- Locks the tenant-scoped session row with `FOR UPDATE` before checking terminal state; the page-read path holds `FOR SHARE` through page retrieval so invalidation serializes against in-flight page reads.
- A completed session returns `409 BOOTSTRAP_SESSION_ALREADY_COMPLETED`; a missing/cross-tenant session returns 404.
- First invalidation sets `invalidated_at` and writes one `sync_bootstrap.invalidated` audit event in the same transaction, including the normalized reason.
- Repeated invalidation is idempotent and does not create duplicate audit events.
- The existing page endpoint rejects invalidated sessions; snapshot rows are retained for the future cleanup worker.

API integration coverage includes viewer denial, successful invalidation, repeated request idempotency, page denial, and exactly one audit event. CI acceptance is pending. No schema migration, production DB change, or deletion is part of this phase.


## Phase 6.1.19C — Bounded bootstrap cleanup implementation

**Status:** implemented on isolated review branch `feature/bootstrap-expiry-cleanup`; remote execution remains disabled and dry-run-only.

### Database capability

Migration `0057_bootstrap_expiry_cleanup_worker.sql` creates:
- `bootstrap_cleanup_owner` and `bootstrap_cleanup_worker` as NOLOGIN, non-superuser, NOBYPASSRLS roles.
- A SECURITY DEFINER function owned by the restricted cleanup owner.
- RLS policies that permit the owner to read, lock and delete only sessions whose `expires_at <= clock_timestamp()`.
- Column-level `SELECT(id,item_count,payload_bytes,expires_at)` only; tenant, creator, cursor and lifecycle metadata are not readable by the function owner. Column-level `UPDATE(id)` exists only for PostgreSQL row-lock acquisition; expiry and payload fields cannot be updated. Temporary schema CREATE used for ownership transfer is revoked before commit.
- A single EXECUTE capability granted to the worker role; no direct table grants to the worker and no hard-delete grant to `app_runtime`.
- A bounded batch parameter (1–500) and aggregate metrics for sessions/items/logical payload bytes and oldest expired age.
- A dry-run mode that is the SQL function default and does not delete rows.

The function deletes parent sessions only and relies on the existing tenant-composite foreign key and `ON DELETE CASCADE` for snapshot items. SQL smoke tests verify dry-run, expired-only deletion, child cascade, active-session preservation, role flags, exact function owner/ACL, direct table privilege denial and batch bounds.

### Scheduled worker and operational defaults

`apps/api/src/workers/bootstrap-cleanup-scheduled.ts` is a separate Cloudflare Cron Worker with a 15-minute schedule. Its committed config is:
- `BOOTSTRAP_CLEANUP_ENABLED=false`;
- `BOOTSTRAP_CLEANUP_DRY_RUN=true`;
- `BOOTSTRAP_CLEANUP_BATCH_SIZE=100`.

The Worker checks the kill switch before requiring a database binding and emits aggregate metrics only. Its dedicated Hyperdrive binding must use a LOGIN principal granted membership in `bootstrap_cleanup_worker`; the capability role itself remains NOLOGIN. CI creates a disposable login to prove session_user/current_user separation, function-only execution, no direct session/item table access, and dry-run default.

### Capacity benchmark

`database/tests/bootstrap_capacity_benchmark.sql` runs only on disposable CI/staging databases and uses TEMP tables. It synthesizes six bootstrap entity families at 1,000, 10,000 and 50,000 rows, measures preflight aggregation and item materialization time, verifies logical payload-byte accounting, and records temporary relation size. The benchmark does not query tenant data, does not touch persistent tables and does not set a quota. Results are diagnostic; numeric tenant quotas remain unapproved until representative production-like measurements and owner review.

### Retention and approval boundary

- Only the existing persisted `expires_at` determines eligibility; the existing 24-hour TTL is unchanged.
- Completed and invalidated snapshots are not deleted early; they remain until their existing expiry.
- No numeric tenant quota is enforced.
- Remote Cron, Hyperdrive and destructive cleanup remain blocked. Actual deletion requires explicit owner approval, dedicated staging acceptance, and both `BOOTSTRAP_CLEANUP_ENABLED=true` and `BOOTSTRAP_CLEANUP_DRY_RUN=false`.
- No production database, DNS, paid service or Cloudflare resource is changed by this implementation.

### Required staging acceptance

- Provision a dedicated staging login and Hyperdrive binding; verify `SET ROLE bootstrap_cleanup_worker`.
- Run dry-run for at least one full TTL cycle and reconcile eligibility metrics.
- Exercise concurrent invocations and confirm `FOR UPDATE SKIP LOCKED` avoids duplicate work.
- Force worker interruption and retry; verify idempotent cleanup.
- Measure lock duration, batch duration, cascade cost and oldest eligible age.
- Confirm expired sessions are already unpageable and active sessions remain readable.
- Capture exact commit SHA and CI evidence before any destructive staging trial.

### Latest disposable staging benchmark — exact head `140b4a14b9d2327e32692990acc307eb0c78c2a6`

| Synthetic records | Preflight aggregation | Item materialization | Logical JSON payload | Temporary relation size |
|---:|---:|---:|---:|---:|
| 1,000 | 3.56 ms | 3.49 ms | 1,066,786 bytes | 1,499,136 bytes |
| 10,000 | 30.09 ms | 33.63 ms | 10,687,788 bytes | 14,360,576 bytes |
| 50,000 | 148.38 ms | 168.53 ms | 53,527,788 bytes | 71,516,160 bytes |

The fixture averages approximately 1.07 KB logical JSON per item and approximately 1.43 KB of temporary relation storage per item at these scales. This is a synthetic disposable staging sample, not a production capacity guarantee or a quota recommendation. Repeat with representative payload distributions and target Supabase hardware before setting limits.

Exact-head CI: [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/52214728494) PASS; [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/52214728487) PASS; [disposable staging](https://github.com/galleryabah-source/TSRFarm/actions/runs/52214728745) PASS. Migration parity passed across 56 ordered migration files in API, Database CI and staging runners.


### Concurrency and interruption-retry acceptance

`scripts/db/test-bootstrap-cleanup-concurrency.sh` runs against disposable PostgreSQL only. It creates one expired fixture, opens a transaction that locks its parent session, and invokes a second cleanup worker concurrently. The second worker must return zero because `FOR UPDATE SKIP LOCKED` excludes the locked row. The lock-holder connection is then terminated before commit; PostgreSQL must roll back and release the lock. A subsequent cleanup invocation must delete exactly one expired session, and a final query must confirm that the session no longer exists.

This verifies row-lock exclusion, rollback recovery and exactly-once deletion across retry. It does not simulate a Cloudflare isolate crash or network partition; those require the later scheduled-worker staging soak with a dedicated Hyperdrive login.
