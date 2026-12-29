# A28 — Farm weather persistence foundation

## Scope

This change establishes a durable, tenant-scoped PostgreSQL registry for farm-level weather snapshots. It does not yet wire the Open-Meteo adapter to database ingestion or expose a weather API. It must not be described as completed live weather persistence until that follow-on integration is implemented and tested.

## Data contract

Migration `0071_farm_weather_snapshot_registry.sql` creates `tsrfarm.farm_weather_snapshots` with:
- tenant and farm identity, protected by a composite tenant/farm foreign key;
- provider identity (`open-meteo` or `manual`), provider request reference and deterministic ingestion key;
- fetched, observed and forecast-generated timestamps;
- snapshot coordinates, timezone and optional provider spatial resolution;
- normalized current conditions, bounded daily forecast JSON and original provider payload;
- payload SHA-256 and schema version.

Snapshots are append-only. The runtime role has SELECT and INSERT only; RLS is enabled and forced with tenant context in both USING and WITH CHECK. The latest-snapshot index supports last-known-good lookup without rewriting history.

## Validation

- `farm_weather_snapshot_registry_smoke.sql` asserts RLS/FORCE RLS, tenant policy, tenant-scoped farm FK, runtime SELECT/INSERT-only grants and immutability trigger presence.
- `runtime_security_smoke.sql` includes the new trigger helper in the pinned search_path inventory and updates reviewed function counts (29 audited trigger/identity/CIME/costing/weather functions; 50 total application functions).
- API CI, Database CI and disposable staging migration lists all include migration 0071.
- `scripts/db/check-migration-order.sh` parity was statically checked: all three runners contain the same exact 70-migration sequence.

## Explicit non-goals / remaining work

- No provider ingestion job or route is wired to this table yet.
- No application repository or last-known-good service is wired yet.
- No plot-level geometry or GIS/PostGIS schema is added.
- No weather provider request is made by the migration.
- No production database is changed.

Follow-on work must add a tenant-scoped repository and service that stores normalized and raw provenance in one transaction, validates provider response and coordinate identity, applies idempotency, and returns fresh → last-known-good → explicit manual data without fabricating observations. Integration tests must cover provider outage, stale fallback, tenant isolation, replay conflict and no-write behavior on invalid payload.
