# ADR-0056: Interactive GIS workspace with MapLibre and PostGIS

- Status: Proposed
- Date: 2026-12-26
- Scope: TSRFARM farm/plot GIS visualization and authoritative plot-boundary editing.
- Depends on: migrations 0052–0054, plot boundary revision/idempotency contract, tenant-scoped plot API.

## Decision

Use MapLibre GL JS 6.23.1 as the browser vector-map renderer and PostGIS as the authoritative geometry engine.

- Basemap style is configurable through `NEXT_PUBLIC_TSRFARM_MAP_STYLE_URL`.
- Default development/initial preview style: OpenFreeMap Liberty at `https://tiles.openfreemap.org/styles/liberty`.
- Basemap attribution is rendered by MapLibre and must remain visible.
- Production deployments should use an SLA-backed provider or an independently operated/self-hosted vector-tile service when service guarantees are required. The public OpenFreeMap instance does not provide an SLA.
- Plot boundaries remain tenant-owned GeoJSON MultiPolygon in WGS84 (EPSG:4326), persisted as PostGIS geometry.
- Map rendering is a presentation layer only. It must never infer or persist geometry from basemap pixels, satellite imagery, GPS center points, or approximate polygons.

## Boundary edit contract

1. A user with `plot:write` selects a tenant-owned plot.
2. The browser draws a MultiPolygon boundary on the interactive map.
3. The request includes the current `expectedBoundaryRevision` and a new `clientMutationId`.
4. The API locks the tenant-owned plot row, checks idempotency, validates MultiPolygon type, dimensionality, topology, coordinate bounds and point count.
5. Geometry, monotonic revision, append-only mutation receipt and audit record commit in the same tenant transaction.
6. A stale revision returns `409 PLOT_BOUNDARY_VERSION_CONFLICT` with the latest authorized server geometry and revision. The client preserves its local draft for review; no last-write-wins behavior is permitted.
7. A strong ETag is returned for accepted writes and exact replays.

## Security and data integrity

- All reads and writes use the existing OIDC tenant context and `plot:read` / `plot:write` role permissions.
- Parent farm and plot IDs must match the active tenant.
- FORCE RLS remains enabled for boundary mutation receipts.
- Runtime database roles do not receive DDL or PostGIS extension-management privileges.
- Geometry edits are online-only in this UI iteration. Offline boundary command transport remains a separate gate; local drawing must not be reported as safely queued until the durable sync transport is implemented.

## Acceptance gates

- Web type-check and production build pass with MapLibre v6.
- API integration tests cover invalid topology, cross-tenant denial, idempotent replay, ETag stability, stale-revision conflict geometry, concurrent writes and audit rollback.
- Browser tests cover map initialization, plot selection, draw/cancel/save, responsive layout and conflict preservation.
- Production basemap service and availability strategy are explicitly configured before public release.
- Do not enable production boundary editing until API, PostgreSQL and browser gates are green.
