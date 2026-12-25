# ADR-0052: Tenant-scoped farm and plot spatial data

- Status: Proposed; implementation blocked on PostGIS CI/runtime capability verification.
- Date: 2026-12-25
- Scope: farm center points and plot boundary geometry for the GIS workspace.
- Decision owner: TSRFARM product owner.

## Context

The current canonical schema stores `farms.latitude` and `farms.longitude` as numeric coordinates. `plots` has no spatial coordinate or boundary columns. The current authenticated API exposes tenant-scoped farm and plot CRUD through `apps/api/src/routes/tenants.ts`. The GIS UI must not infer plot geometry from farm center coordinates or fabricate boundaries.

The database CI currently provisions `postgres:16`, which does not guarantee PostGIS binaries/extensions. A migration that unconditionally creates a PostGIS type would fail in this runner and potentially in environments without the extension.

## Decision

Adopt PostGIS as the intended spatial engine, but do not ship a migration until CI and every target runtime can provision a pinned, compatible PostGIS image/extension.

### Canonical spatial model

1. Preserve `farms.latitude` and `farms.longitude` as the authoritative WGS84 farm-center coordinate fields for backward compatibility.
2. Add an optional `plots.boundary` column with type `geometry(MultiPolygon, 4326)` once PostGIS is available.
3. Keep geometry tenant ownership on the existing `plots.tenant_id`; do not create a second independent tenant identity.
4. Use the existing `(tenant_id,id)` uniqueness as the basis for references and enforce FORCE RLS on any new tenant-owned relation.
5. Add a GiST index for plot boundary queries. Add checks/trigger or API validation to reject empty, invalid, out-of-range, or wrong-SRID geometry. Geometry must be normalized to SRID 4326.
6. Do not derive area silently from a geographic-degree planar calculation. For reporting, calculate area with geography semantics (square metres) and explicitly convert to hectares; retain the existing manually recorded `area_value/area_unit` until a product-owner-approved reconciliation policy exists.
7. Treat a farm point and a plot polygon as different spatial facts. Never substitute one for the other.
8. Preserve append-only audit evidence for boundary creation/update, including actor, tenant, plot, request ID and geometry provenance.

### API contract (proposed)

- Extend tenant-scoped plot create/update with an optional GeoJSON Polygon/MultiPolygon boundary.
- Validate geometry type, coordinate ranges, ring closure, minimum ring size, topology validity, and maximum vertex count before database write.
- Convert validated GeoJSON to geometry with SRID 4326 in a parameterized query; never concatenate user geometry into SQL.
- Read endpoints return GeoJSON Feature/FeatureCollection with plot properties; omit geometry when none is recorded.
- Never expose another tenant's geometry. Continue using `withTenantContext`, role permission checks and tenant-scoped object lookups.
- Add object-level tests for cross-tenant reads/writes, invalid geometry, invalid SRID, empty polygon, invalid topology, and boundary update audit atomicity.

## CI/runtime gate (mandatory before migration)

1. Replace or add a pinned PostGIS service image compatible with PostgreSQL 16 (e.g. a pinned `postgis/postgis:16-3.4` tag) in the database workflow.
2. Verify `postgis` extension installation and `postgis_full_version()` in CI.
3. Verify the production/staging PostgreSQL provider supports the same PostGIS major version and extension schema/permissions.
4. Run all existing migrations, tenant RLS catalog checks, runtime role checks, API integration tests and disposable staging rehearsal against that service.
5. Add migration-order and extension-presence tests. Fail closed if PostGIS is absent; do not silently fall back to JSON geometry.
6. Pin image by immutable digest before production rollout.

## Security and tenant isolation

- Every new tenant-owned table, if later justified, must be registered in the tenant RLS catalog inventory and use ENABLE + FORCE RLS with tenant-scoped permissive policies.
- Geometry is accessed only through tenant-scoped authenticated API handlers; no public direct database exposure.
- Composite tenant foreign keys remain the relational integrity boundary.
- Runtime role must not own spatial tables, bypass RLS, or receive DDL/extension-management privileges.
- Migration owner alone installs extensions and owns spatial DDL.
- Audit insert is in the same transaction as the geometry mutation.

## Rollout and compatibility

- Additive migration only; existing farms and plots remain valid with NULL spatial geometry.
- Do not backfill plot boundaries from farm points, addresses, satellite guesses or plot area.
- Farm center points remain readable during rollout.
- UI shows boundary-unavailable state until an authoritative boundary is captured/imported and validated.
- Rollback is application-first: stop boundary writes/reads, then remove additive spatial objects only under a separately approved migration plan. Never drop user-entered geometry automatically.

## Acceptance criteria

- [ ] CI image has PostGIS and version is pinned.
- [ ] All current PostgreSQL 16 migrations and RLS checks pass on PostGIS service.
- [ ] Additive spatial migration passes clean-database and upgrade-path tests.
- [ ] GeoJSON API enforces geometry validity and tenant authorization.
- [ ] Spatial reads use GiST-indexable predicates where applicable.
- [ ] Area calculation uses geography semantics and explicit units.
- [ ] UI distinguishes farm point, plot boundary and missing geometry.
- [ ] Desktop/tablet/mobile visual regression passes.
- [ ] No merge, production migration or deployment without owner approval.

## Explicitly deferred

- Automated boundary detection from satellite imagery.
- AI-generated or guessed plot polygons.
- Public map tile provider selection and API key management.
- Offline editing/conflict resolution for polygon geometry.
- Automatic overwrite of manually recorded plot area.
