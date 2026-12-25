# ADR-0053: Plot boundary versioning and offline conflict resolution

- Status: Proposed
- Date: 2026-12-25
- Scope: concurrent and offline updates to tenant-owned plot boundary geometry.
- Depends on: ADR-0052 PostGIS spatial data contract and migration 0052.

## Problem

Plot boundaries are high-impact spatial records. A stale mobile/offline edit must never silently overwrite a newer survey or an authorized user's change. HTTP idempotency prevents duplicate processing of one mutation, but it does not resolve two distinct edits based on different geometry versions.

## Decision

Use optimistic concurrency with a monotonic per-plot boundary revision and explicit conflict responses. Do not use last-write-wins.

### Canonical metadata

- `boundary_revision BIGINT NOT NULL DEFAULT 0` on `plots`.
- Increment exactly once for each committed boundary change; do not increment for metadata-only plot updates or exact idempotent replays.
- Expose revision and a strong ETag derived from tenant, plot ID, revision and canonical geometry digest.
- Canonical geometry digest is calculated server-side from normalized SRID 4326 GeoJSON; never trust a client-provided hash.
- Revision is scoped to the plot row and tenant; no separate tenant identity or unscoped boundary table.

### API write contract

A boundary update must include:
- `clientMutationId` (stable UUID for retries).
- `expectedBoundaryRevision` from the last successful read.
- GeoJSON MultiPolygon.
- Optional survey/source metadata and capture timestamp; source provenance must be auditable.

Within one transaction:
1. Establish verified tenant context and enforce existing plot write permission.
2. Lock the tenant-owned plot row `FOR UPDATE`.
3. Resolve the idempotency key and request hash first; exact replay returns the original result even if the plot revision has since advanced. Reusing the key with a different payload returns a conflict.
4. Compare expected revision to current revision. Mismatch returns `409 PLOT_BOUNDARY_VERSION_CONFLICT` with current revision/ETag only for the authorized tenant caller.
5. Validate GeoJSON and topology server-side; normalize SRID 4326.
6. Persist boundary and increment revision atomically.
7. Insert the mutation receipt and `plot.boundary_updated` audit record in the same transaction.
8. Commit; return new revision and ETag.

Audit or receipt failure rolls back geometry and revision together. A replay must not create a second audit or increment the revision.

### Offline sync behavior

- Device queue stores base revision, mutation ID, canonical payload hash and capture provenance.
- Sync sends the expected revision; the server never silently substitutes the current revision.
- A stale edit is retained as a conflict item, not discarded or automatically applied.
- Conflict response includes current server revision and geometry only after normal tenant authorization; no cross-tenant details are disclosed.
- User with permission must explicitly compare, redraw/merge or discard the pending edit. The resolution is a new mutation against the latest revision.
- No automatic polygon union or geometric merge in the first release; topology-preserving merge is a later, separately validated capability.

### Security and audit

- Continue to use `withTenantContext`, existing plot ownership checks, permission guard and FORCE RLS.
- Device identity comes from the verified enrolled-device registry, never a client-supplied device ID.
- Do not expose another tenant's geometry or revision on conflict.
- Record actor/device, tenant, plot, previous/new revision, geometry digest, request ID, source and timestamp in audit evidence.
- Runtime role receives no DDL or extension-management rights.

## Acceptance tests

- Two distinct concurrent updates with the same expected revision: exactly one succeeds; the other receives 409.
- Same mutation ID and same payload concurrently: one commit, one replay, one revision increment, one audit.
- Same mutation ID with different payload: conflict, no extra write/audit.
- Retry after successful update but later revision advancement: exact replay returns original receipt without overwriting current geometry.
- Audit insertion failure: geometry and revision rollback.
- Offline stale update: pending conflict is preserved and server geometry remains unchanged.
- Cross-tenant conflict lookup: 404, no revision or geometry disclosure.
- Viewer or role without plot write permission: denied with no side effects.

## Rollout

1. Add additive revision/idempotency metadata migration.
2. Add API concurrency contract and PostgreSQL integration tests.
3. Add offline queue conflict state and UI resolution flow.
4. Add operational telemetry for conflict rate and retry outcomes.
5. Enable boundary editing only after API, DB/RLS, staging and browser E2E gates pass.

## Explicitly deferred

- Automatic polygon merge.
- Background geometry simplification that changes user-authored boundaries.
- Automatic overwriting from satellite-derived boundaries.
- Any last-write-wins fallback.
