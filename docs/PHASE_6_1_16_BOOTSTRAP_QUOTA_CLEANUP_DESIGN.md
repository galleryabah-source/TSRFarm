# Phase 6.1.16 — Bootstrap Quota, Snapshot Budget and Cleanup Design

**Status:** design proposal; no migration or runtime implementation.  
**Branch:** `feature/phase-6-1-15-abuse-observability`  
**Scope:** offline bootstrap session creation, retained snapshot storage, concurrency and cleanup.

## 1. Verified implementation baseline

Reviewed `apps/api/src/routes/bootstrap.ts` and `apps/api/src/auth/tenant-context.ts` on the feature branch.

Current behavior:
- Bootstrap creation runs inside the transaction opened by `withTenantContext`.
- The route locks the tenant row using `SELECT ... FOR UPDATE`, reads the maximum visible `sync_changes.change_cursor`, creates a session, and copies six tenant data families into `sync_bootstrap_items`.
- The six copied families are farms, plots, planting cycles, planting-cycle events, observations and observation metrics.
- The route counts items only after all snapshot rows have been inserted.
- The route does not currently enforce active-session, item-count, byte-size, or tenant-storage quotas.
- The route has no completion/acknowledgement endpoint.
- Pagination is bounded to a maximum of 200 items per request.
- Item retrieval rejects missing or expired sessions, but this does not delete their stored rows.
- The tenant row lock serializes bootstrap-creation transactions for the same tenant because every creation takes the same lock. It is not an explicit quota and does not provide a durable storage budget.
- `withTenantContext` uses the default PostgreSQL transaction isolation level unless changed; the bootstrap handler does not currently request a repeatable-read snapshot.

The migration review recorded that the bootstrap session TTL defaults to 24 hours and that items remain until the parent session is deleted. Confirm the exact migration path, FK delete behavior and indexes during migration preparation; do not assume cascade behavior without inspecting the DDL.

## 2. Resource model and quota definitions

Keep the quota dimensions explicit. A session limit alone does not bound the size of one snapshot.

| Dimension | Proposed initial ceiling | Meaning |
|---|---:|---|
| Active sessions per tenant | 2 | Sessions with `expires_at > now()` and not completed/invalidated |
| Concurrent creation per tenant | 1 | Only one snapshot build for a tenant at a time |
| Items per session | 25,000 | Total rows copied across all six entity families |
| Snapshot payload bytes per session | 32 MiB | Sum of serialized JSONB payload sizes, not network-compressed bytes |
| Retained items per tenant | 50,000 | Sum of item counts for unexpired sessions |
| Retained payload bytes per tenant | 64 MiB | Sum of stored payload byte estimates for unexpired sessions |
| Session TTL | 24 hours | Preserve current default as the initial policy |
| Cleanup batch size | 500 sessions | Maximum expired parent sessions selected per cleanup transaction |
| Cleanup cadence | Every 15 minutes | Operational target, not an API request hook |

These are conservative **starting proposals**, not measured production capacity or immutable constants. Keep them configurable per deployment, record them in the capacity decision, and validate them against realistic tenant fixtures before acceptance. If real tenant data regularly approaches the limits, run a measured capacity exercise before raising ceilings.

## 3. Admission control and race safety

### Required behavior

1. Authenticate OIDC actor and verify active tenant membership plus `sync:pull`.
2. Acquire a per-tenant transaction-scoped bootstrap admission lock.
3. Re-evaluate active session count and retained item/byte usage while holding that lock.
4. Reject if the active-session or tenant-retention ceiling would be exceeded.
5. Establish one consistent database snapshot for the watermark, preflight estimates and copied rows.
6. Calculate expected item count and payload bytes before inserting the snapshot.
7. Reject an oversized snapshot before materializing all items.
8. Insert the session and items, store final item/byte totals, and commit atomically.
9. Release the admission lock automatically at transaction end.

The existing tenant-row `FOR UPDATE` currently serializes bootstrap creation. Prefer a dedicated per-tenant admission lock or quota row so bootstrap admission is an explicit contract and does not rely on an incidental broad tenant lock. A transaction-scoped advisory lock is one possible implementation; a dedicated quota row with `SELECT ... FOR UPDATE` is an alternative. Select one only after checking the existing lock conventions and PostgreSQL version.

### Snapshot consistency

The current route reads the watermark and copies each entity family in separate statements. Under PostgreSQL READ COMMITTED, each statement may observe a different committed snapshot. A transaction boundary alone does not guarantee one repeatable snapshot.

Before implementation, define and test a consistent snapshot contract:
- watermark and all copied entity rows must represent the same database snapshot;
- use a transaction isolation strategy established before the first data read in that transaction (e.g. an opt-in REPEATABLE READ mode in `withTenantContext` for bootstrap requests);
- verify the change-cursor watermark semantics against concurrent writers, especially if cursor values are allocated from a sequence before transaction commit;
- a cursor must never cause a change committed after the snapshot to be skipped by a client.

Do not claim that the existing tenant row lock solves snapshot consistency unless every relevant writer participates in the same locking protocol and that protocol is verified.

## 4. Preflight item and byte estimation

The six entity families must be counted and measured using one fixed allowlist; never accept table names from a request.

For each source family, estimate:
- row count;
- serialized JSONB payload bytes, using PostgreSQL-side measurement such as `pg_column_size(to_jsonb(src))`;
- aggregate item count and aggregate payload bytes.

Reject before inserting if:
- the per-session item ceiling is exceeded;
- the per-session byte ceiling is exceeded;
- tenant retained item/byte budgets would be exceeded.

Persist `item_count` and a byte-accounting field such as `payload_bytes` on the session. Define precisely whether the byte measure covers JSONB payload only or total table/index/storage overhead. The proposed limit above covers JSONB payload only; it is not a promise about physical disk usage.

The preflight estimate and actual inserted totals must be compared before commit. If actual totals differ from the admitted estimate or exceed a ceiling, abort the entire transaction. This prevents committed over-limit sessions. The implementation must also prove that estimation itself cannot cause unbounded memory allocation; aggregation stays inside PostgreSQL.

## 5. Session lifecycle

Proposed lifecycle:
- **active:** created and readable until expiry;
- **completed:** client explicitly acknowledges that the snapshot was fully applied;
- **expired:** expiry timestamp has passed;
- **invalidated:** administrative or security action terminates access before expiry.

The current API has no completion endpoint. Add one only with an authenticated, tenant-scoped contract and idempotent semantics. Completion must not delete data synchronously in the request path; it marks the session eligible for asynchronous cleanup according to retention policy.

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

Likely additions, subject to the DDL review:
- `payload_bytes BIGINT NOT NULL DEFAULT 0 CHECK (payload_bytes >= 0)` on sessions;
- `completed_at` and/or `invalidated_at` only if lifecycle semantics are approved;
- supporting indexes for cleanup selection and tenant quota aggregation.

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
| Max payload bytes per session | 32 MiB | Proposed; JSONB payload measure |
| Tenant retained items | 50,000 | Proposed |
| Tenant retained payload bytes | 64 MiB | Proposed |
| Session TTL | 24 hours | Existing default; confirm policy |
| Cleanup batch | 500 sessions | Proposed; benchmark cascade cost |
| Cleanup cadence | 15 minutes | Proposed; depends on scheduler |
| Completed-session grace | 0–60 minutes | Decide based on client retry semantics |
| Expired session response | 404 or 410 | Choose one API contract |
| Snapshot isolation / cursor contract | Repeatable snapshot + no skipped change cursor | Mandatory correctness gate |

**Disposition:** quota, snapshot and cleanup design documented. No migration, worker, API endpoint or runtime behavior has been implemented. Proceed to migration preparation only after limits and lifecycle decisions are reviewed against actual schema and staging data.
