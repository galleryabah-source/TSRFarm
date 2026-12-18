# Phase 6.1.16 — Offline Sync Security Review Addendum

**Status:** findings documented; implementation and acceptance tests remain pending.  
**Scope:** device identity, replay protection, bootstrap resource controls.  
**Constraint:** no schema migration or runtime behavior is changed by this review.

## 1. Device identity is currently tenant-scoped, not enrolled-device-scoped

**Schema verification:** migrations 0001–0011 do not create a `sync_devices` table. The route accepts `deviceId` as a UUID in the batch body, and `sync_operations` stores that identifier without a foreign key to an enrolled device. The route/table inventory must not imply that device enrollment already exists.

The sync batch endpoint accepts a client-supplied `deviceId`. The current batch lookup and idempotency key use `tenant_id + device_id + operation_id`; the route does not establish that the device is enrolled, active, or bound to the authenticated actor.

### Risk

A tenant member with `sync:push` may be able to submit operations under another device identifier within the same tenant. Depending on operation IDs and existing records, this can create replay ambiguity, idempotency-key conflicts, or attribution confusion. Tenant isolation remains enforced, but device-level attribution is not established by the current route.

### Required design

- Introduce an explicit `sync_devices` relation and enrollment lifecycle: pending, active, revoked.
- Bind device records to tenant and, where appropriate, the enrolling user or an approved shared-device policy. Add a composite unique key and foreign-key relationship so `sync_operations(tenant_id, device_id)` references a device in the same tenant.
- Authenticate device possession using a revocable credential or key proof; never treat the UUID itself as a credential.
- Resolve the effective device identity server-side and reject unknown/revoked devices.
- Keep operation idempotency scoped to the server-resolved device identity.
- Record actor, device, request ID and outcome in audit evidence without logging device secrets.
- Define shared field-device transfer/reassignment and lost-device revocation procedures.

### Required negative tests

- Unknown device ID is rejected without domain mutation.
- Revoked device is rejected after revocation takes effect.
- Device from another tenant is rejected.
- Device bound to another user is rejected unless an explicit shared-device policy allows it.
- A client cannot impersonate another enrolled device by changing the request body.
- Replayed operation with identical payload is idempotent.
- Reused operation ID with different payload is a conflict and cannot mutate the original resource.
- Concurrent duplicate operation submissions produce one durable result.

## 2. Bootstrap creation needs resource and concurrency controls

**Schema verification:** migration 0010 sets a default session TTL of 24 hours, indexes tenant/session pagination and defines `ON DELETE CASCADE` from bootstrap items to sessions. Migration 0012 adds `payload_bytes`, `completed_at`, `invalidated_at`, mutually exclusive terminal-state checks, a partial active-session index and column-scoped runtime update grants. The API records payload bytes after copying the snapshot and excludes completed/invalidated/expired sessions from pagination. There is still no preflight quota/concurrency admission, completion/invalidation endpoint, or cleanup worker. Expiry alone does not delete snapshot rows; items are removed when the parent session is deleted.

The bootstrap endpoint locks the tenant row, captures a change-cursor watermark, copies tenant-owned rows into a bootstrap session, and returns a paginated session. Migration 0009's change-feed trigger locks the same tenant row before allocating a cursor; migration 0010 attaches that trigger to farms and plots. The reviewed API mutation routes for the other snapshot source tables also write through those triggers. This shared lock is the current per-tenant write fence: bootstrap waits for earlier tracked writes and blocks later tracked writes until the snapshot commits. The guarantee is conditional on every mutation path retaining the trigger/lock protocol; concurrent-writer regression tests are still required. Each request may copy a volume of data proportional to the tenant's dataset.

### Risk

A caller with `sync:pull` can repeatedly request bootstrap sessions. The current route-level rate limit is process-local and does not provide durable per-tenant quotas, concurrency limits, or storage budgets. Large tenants may incur expensive repeated copies and retained snapshot storage.

### Required design

- Enforce a per-tenant maximum number of active bootstrap sessions.
- Enforce a maximum number of bootstrap items and/or snapshot bytes per session.
- Limit concurrent bootstrap creation per tenant.
- Define session TTL and cleanup of expired sessions and their items.
- Make cleanup batch-based and safe under concurrent readers.
- Return a stable, retryable capacity response when a tenant quota is reached.
- Record session creation, completion, expiry and cleanup metrics.
- Verify that snapshot rows and session metadata are deleted atomically or by a recoverable cleanup process.
- Preserve the cursor watermark contract so cleanup does not invalidate active sessions.
- Preserve and regression-test the existing per-tenant write-fence contract: the bootstrap transaction locks the tenant row, while change-feed triggers for all currently copied entity families acquire that same row lock before cursor allocation. Earlier tracked writes must complete before watermark capture; later tracked writes must wait until snapshot commit and then appear in the subsequent change feed. This guarantee is conditional on every mutation path retaining the trigger protocol.
- Verify cursor allocation versus transaction commit ordering to ensure the client cannot skip a change committed after the snapshot.

### Required negative and load tests

- Concurrent bootstrap requests cannot exceed the active-session quota.
- Quota rejection creates no partial session or orphan items.
- Maximum item/byte limit is enforced before unbounded growth.
- Expired session cannot be paged.
- Cleanup removes expired items without deleting active sessions.
- Retry after transient failure does not create duplicate active snapshots.
- Large-tenant bootstrap stays within agreed DB time, lock duration and storage budgets.

## 3. Rate-limit caveat

The API rate limiter is process-local and keyed by the direct socket peer because proxy trust is disabled. It is defense-in-depth for a single process, not a durable tenant quota, device quota or cluster-wide control. It must not be used as the only protection for bootstrap creation or device enrollment.

## 4. Decisions and implementation gates

| Decision | State |
|---|---|
| Shared tenant-owned device model with optional user assignment | ACCEPTED; detailed design in `PHASE_6_1_16_SHARED_DEVICE_IDENTITY_DESIGN.md`; implementation pending |
| Shared-device policy for field workers | OWNER DECISION REQUIRED |
| Active bootstrap sessions per tenant | PROPOSED: 2; pending workload validation and owner approval |
| Maximum bootstrap items/bytes | PROPOSED: 25,000 items / 32 MiB per session; 50,000 items / 64 MiB retained per tenant; pending validation and approval |
| Bootstrap TTL and cleanup schedule | PROPOSED: preserve 24-hour TTL; cleanup every 15 minutes in batches of 500; worker and FK behavior require verification |
| Device and bootstrap audit retention | PENDING POLICY |

Migration 0012 and post-insert API payload accounting are implemented on the isolated review branch, but not applied to production. This review does not authorize numeric quota enforcement, worker deployment, production migration, merge, or release.

## 5. Exit criteria

- Approved device identity and shared-device policy.
- Approved bootstrap quotas, TTL and cleanup ownership.
- Migration and API changes implemented in an isolated feature branch.
- Unit, PostgreSQL integration, RLS, concurrency and offline-sync E2E tests pass.
- Disposable staging rehearsal proves replay, revocation, quota and cleanup behavior.
- Release evidence references the exact tested commit SHA.

**Disposition: BLOCKED pending design decisions and implementation evidence.**
