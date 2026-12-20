# Phase 2 — Audit of Lifecycle, Audit Events and Offline Sync Extension Points

**Status:** Read-only engineering findings; no runtime behavior changed.  
**Reviewed branch:** `feature/phase-2-care-lifecycle-contract`  
**Reviewed head:** `8863facb973810e8a517923dbcf6459355b017d4`

## 1. Scope and evidence

This review inspected the current implementation and migration contracts for:

- `apps/api/src/routes/cultivation.ts`
- `apps/api/src/routes/sync.ts`
- `database/migrations/0008_cultivation_lifecycle_events_and_observation_idempotency.sql`
- `database/migrations/0009_offline_sync_receipts_and_change_feed.sql`
- `docs/ROUTE_AUTHORIZATION_MATRIX_2026-12-19.md`
- `apps/api/src/auth/tenant-context.ts`

This is a source review only. No application or database tests were executed by this review, and no live database was accessed.

## 2. Existing reusable foundations

### 2.1 Planting-cycle lifecycle

The cultivation API already provides:
- planting-cycle collection and creation;
- stage transition;
- status transition;
- observation read/create;
- crop field guide;
- cycle event history.

Stage and status changes lock the cycle row and append `planting_cycle_events` plus `audit_logs` in the same tenant transaction. Observation creation checks active cycle status under a shared row lock, validates metric value cardinality/type, and persists the observation and metric rows transactionally.

### 2.2 Append-only cycle history

Migration 0008 creates `planting_cycle_events` with a composite tenant/planting-cycle foreign key and forced RLS. Runtime receives SELECT/INSERT but not UPDATE/DELETE/TRUNCATE. This is a useful precedent for immutable care, treatment and harvest history, but new entities need their own carefully scoped event model and runtime grants.

### 2.3 Existing offline semantics

The API sync batch currently supports only `observation.create`. It:
- authenticates the sync device from credential context;
- derives a deterministic observation mutation ID from tenant, verified device and operation ID;
- hashes a stable canonical payload;
- replays an identical operation;
- conflicts when an operation ID is reused with a different payload;
- uses a savepoint so transient processing failures do not become permanent receipts;
- writes durable accepted/rejected operation receipts.

These semantics should be reused conceptually, not copied blindly: each new operation requires entity-specific validation, parent locking, authorization and transactional side-effect tests.

## 3. Concrete Phase 2 extension gaps

### Gap A — Operation type constraint

Migration 0009 constrains `sync_operations.operation_type` to `observation.create`. Adding task/treatment/harvest operations requires an explicit schema evolution and API payload contract. Do not broaden the constraint to arbitrary strings.

### Gap B — Change-feed entity allowlist

Migration 0009 constrains `sync_changes.entity_type` to:
- `planting_cycle`
- `planting_cycle_event`
- `observation`
- `observation_metric`

New entities will not be represented in the canonical pull feed until the allowlist, triggers, payload projection, indexes and tests are intentionally extended.

### Gap C — Bootstrap inventory

The bootstrap and change-feed inventories must include each new entity only after its tenant policy, ownership relationship and authorization are implemented. A partial inventory can cause mobile clients to miss dependent records or receive records without valid parents.

### Gap D — Care lifecycle events

Current cycle event types are limited to cycle creation, status changes and stage changes. Care task assignment, rescheduling, start, completion, skip/cancel and correction need explicit domain event names and payload schemas. Do not overload cycle events with task state.

### Gap E — Audit identity and correction semantics

Current API audit helper records actor, action, resource type, resource ID and request ID. Before implementing treatment/harvest correction, define whether correction is a reversal plus replacement, a compensating event, or another explicit append-only mechanism. Preserve original facts and actor provenance.

### Gap F — Timeline composition

The current cycle event endpoint returns `planting_cycle_events`; observations are returned separately. A unified growth timeline must define stable ordering, pagination/cursor semantics, event provenance and visibility across multiple source tables. Do not merge these records into a lossy synthetic history or treat scheduled tasks as performed actions.

## 4. Proposed safe implementation order

1. Approve the role × action permission matrix and the template ownership model.
2. Approve canonical unit codes and correction/retention rules for treatment and harvest.
3. Design migrations with tenant-composite parent keys, forced RLS, exact runtime grants and immutable history.
4. Add explicit API permissions and route × role × object tests.
5. Add domain writes and audit/event rows in one transaction.
6. Extend sync operation types with a closed allowlist, per-operation validation and payload hash versioning.
7. Extend change-feed and bootstrap inventories only after entity-level authorization is complete.
8. Add replay/conflict/restart/foreign-parent/denied-side-effect tests for each new operation.
9. Implement the unified timeline and end-to-end web flow after the API and sync contracts stabilize.

## 5. Mandatory regression assertions

For every new operation, test:
- same-tenant authorized success;
- all unauthorized roles;
- foreign tenant ID and wrong-parent ID;
- closed/terminal planting cycle behavior;
- stale transition and concurrent update;
- same operation ID + same payload replay;
- same operation ID + changed payload conflict;
- transient DB failure remains retryable;
- no domain, audit, event, receipt or change-feed side effects after denial/rollback;
- bootstrap snapshot and incremental feed contain authorized, parent-consistent entities only;
- non-owner runtime cannot bypass the API through direct SQL.

## 6. Decision boundary

The current tenant authorization model is tenant-wide. Farm-level assignment semantics remain unresolved. No new permission mapping, farm-scoped authorization, unit conversion, agronomic instruction, notification schedule or worker activation is inferred by this audit.

No migration, route, grant, seed, production credential, live database mutation, merge or deployment is authorized by this document.
