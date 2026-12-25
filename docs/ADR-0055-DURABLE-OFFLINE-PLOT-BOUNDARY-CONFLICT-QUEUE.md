# ADR-0055: Durable offline plot-boundary conflict queue

- Status: Proposed
- Date: 2026-12-25
- Scope: Browser/Android offline edits to authoritative plot boundary geometry.
- Depends on: ADR-0053, migrations 0052–0054, `apps/sync-client` IndexedDB outbox and BrowserSyncController.

## Context

The current browser outbox persists observation commands, is scoped by tenant and device, and is flushed under a tenant/device lease. Plot boundary edits need the same durable delivery guarantees, but they also require optimistic concurrency. A generic retry must not turn a stale polygon into a silent overwrite.

The server remains the PostgreSQL source of truth. Client storage is a durable command queue and conflict-review workspace, not an authority for canonical geometry.

## Command identity and envelope

Add a discriminated outbox operation type `plot.boundary.update` with:
- `operationId`: stable client-generated UUID; also sent as `clientMutationId`.
- `tenantId` and `deviceId`: IndexedDB compound-key scope, injected by the authenticated host; never trusted from payload.
- `aggregateId`: plot UUID.
- `expectedBoundaryRevision`: revision read from the last acknowledged server snapshot.
- `payloadHash`: SHA-256 over canonicalized command payload, calculated locally for diagnostics and recomputed by server for authority.
- `boundary`: GeoJSON MultiPolygon in SRID 4326.
- `createdAt`, `attempts`, `nextAttemptAt`, `lastError`, and status metadata.
- `baseGeometry` or a stable reference to the acknowledged base snapshot, retained for review; do not replace it with current server geometry.

The stable command identity chain is:
`command ID → aggregate ID → payload hash → idempotency key → revision check → APPLY / DUPLICATE / CONFLICT REVIEW`.

## State machine

- `pending`: durably queued, not yet acknowledged.
- `inflight`: claimed by current lease holder for transport.
- `accepted`: server committed; retain receipt until safe compaction policy.
- `conflict_review`: server returned `409 PLOT_BOUNDARY_VERSION_CONFLICT`; preserve submitted geometry and base revision.
- `rejected`: non-retryable validation/authorization failure; retain reason for user review.

Allowed transitions:
- pending → inflight → accepted
- pending → inflight → conflict_review
- pending → inflight → rejected
- inflight → pending on transient transport failure, with bounded exponential backoff
- conflict_review → pending only after explicit user resolution creates a NEW command ID against the latest server revision
- rejected → pending only after user correction creates a NEW command ID

No automatic transition from conflict_review to pending. No last-write-wins. Never discard the local polygon because the server returned 409.

## Flush and acknowledgement contract

1. Verify active tenant, verified subject and enrolled device identity.
2. Acquire existing tenant/device sync lease; only lease holder flushes.
3. Preserve FIFO order per plot aggregate; unrelated plots may proceed independently.
4. Send `clientMutationId=operationId`, `expectedBoundaryRevision`, and boundary payload.
5. Server exact replay returns original accepted receipt; client marks accepted without creating another command.
6. `409 IDEMPOTENCY_KEY_REUSED` is a terminal integrity error; move to rejected and surface it.
7. `409 PLOT_BOUNDARY_VERSION_CONFLICT` moves command to conflict_review and stores server revision plus authorized server geometry snapshot for comparison.
8. Network/5xx failures defer with bounded exponential backoff; do not mark accepted.
9. Stop immediately if tenant, subject, device, or lease changes.

## Conflict review UX

The UI must present three distinct artifacts:
- Base geometry/revision the edit started from.
- Locally submitted geometry, preserved exactly.
- Latest authorized server geometry/revision.

Actions:
- Review/compare only.
- Discard local edit after explicit confirmation.
- Redraw/replace based on latest server geometry.
- Manual merge in a later editor version.

A resolution is submitted as a new command using the latest server revision. First release does not implement automatic polygon union or last-write-wins. Geometry validity is rechecked server-side.

## IndexedDB evolution

- Extend the existing outbox discriminator; do not create a second queue or bypass BrowserSyncController.
- Use a new IndexedDB schema version and an explicit migration for existing observation records.
- Preserve compound tenant/device/operation key and never migrate unscoped legacy records.
- Store conflict payload and base snapshot durably; avoid storing access tokens or device credentials.
- Add indexes for tenant/device/status/nextAttemptAt and tenant/device/aggregateId/createdAt as needed.
- Multi-tab coordination continues through existing lease mechanism.
- On storage quota/transaction failure, surface a recoverable local error; never report that the command was safely queued if the IndexedDB transaction did not commit.

## Security and privacy

- All server conflict detail is returned only after tenant authorization and plot ownership checks.
- Do not expose foreign tenant plot existence, geometry, or revision.
- Do not persist access tokens, device secrets, or raw authorization headers.
- Server recomputes request hash and validates topology; client hash is not trusted.
- Local IndexedDB is device-local storage, not a substitute for device encryption or remote authorization.

## Acceptance tests

- Offline polygon edit survives reload and browser restart.
- Exact retry after network interruption is acknowledged as duplicate without a second revision/audit.
- Stale revision moves to conflict_review and retains exact local geometry/base revision.
- Reconnect does not auto-submit conflict_review commands.
- User resolution produces a new command ID and uses latest server revision.
- Tenant/account/device change stops flush and isolates records.
- Concurrent tabs cannot flush same tenant/device queue simultaneously.
- Transient network errors use bounded retry/backoff.
- IndexedDB migration preserves valid scoped observations and boundary commands, rejects unscoped legacy records.
- Quota/transaction errors are visible and do not claim persistence.

## Rollout

1. Extend operation types and IndexedDB migration.
2. Add deterministic outbox transition tests.
3. Add API acknowledgement mapping for accepted, duplicate, conflict and rejected.
4. Add conflict review UI using existing TSRFARM design tokens.
5. Add browser restart, multi-tab, Android offline and staging regression.
6. Enable only after API, database/RLS, sync E2E and staging gates pass.

## Explicitly excluded

- Last-write-wins.
- Automatic polygon merge.
- Client-authoritative geometry or revision.
- Bypassing existing sync lease, tenant context, RLS or audit.
- Changing the canonical planting-cycle lifecycle.
- Production schema rollout in this ADR.
