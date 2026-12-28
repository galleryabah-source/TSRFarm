# ADR-0057: Location-aware weather intelligence and GIS integration

- Status: Partially implemented on feature branch; durable weather schema foundation is present, while API persistence, ingestion workers, freshness read model and GIS layer runtime remain open.
- Date: 2026-12-27
- Scope: Farm/plot-local weather context, durable weather evidence, and GIS overlays.
- Depends on: ADR-0052, ADR-0053, ADR-0056; PostGIS migrations 0052–0054; tenant-scoped farm/plot APIs.
- Decision owner: TSRFARM product owner.

## Context and current baseline

The repository already contains:
- An Open-Meteo adapter at `apps/api/src/integrations/weather/open-meteo.ts` that validates coordinates, returns current conditions and a three-day forecast, applies a 4.5-second timeout, and caches successful responses in process memory for ten minutes.
- A cycle-scoped decision-support evidence endpoint that obtains the weather context from the tenant-owned farm linked to the planting cycle. Provider failure and missing coordinates are explicit states; weather is contextual evidence only.
- MapLibre-based farm GIS UI, farm center coordinates, tenant-owned plot MultiPolygon boundaries in WGS84, PostGIS GiST indexing, boundary revisions, mutation receipts, and audit contracts.

The first database foundation is now implemented in migration `0057_durable_weather_evidence_store.sql`: tenant-scoped, revisioned weather locations; append-only provider-current snapshots; immutable forecast runs; normalized hourly/daily forecast periods; composite tenant foreign keys; FORCE RLS; and read/append-only runtime grants. CI, API PostgreSQL integration and disposable staging migration runners are being wired to apply and verify this migration. This does not yet persist live adapter responses or schedule ingestion; those remain separate acceptance gates.

This is a useful foundation, but it is not yet a complete durable weather/GIS intelligence system. The weather cache is process-local and is lost on restart; the current adapter is point-based; there is no canonical historical weather/forecast snapshot store or explicit weather freshness contract; and the GIS map does not yet expose a governed weather overlay/layer contract. A provider's "current" field is provider-reported current conditions, not an on-farm sensor observation.

## Decisions

### 1. Location authority and resolution

1. The authoritative location starts with tenant-owned `farms.latitude`, `farms.longitude`, and `farms.timezone`.
2. A plot may use its authoritative PostGIS boundary for spatial context. If a point is needed, derive it server-side using a documented point-on-surface/representative-point operation, not a client guess or polygon vertex. Retain the method and source geometry revision.
3. Do not infer plot boundaries from farm coordinates, addresses, satellite pixels, or approximate area.
4. Weather lookup must always be scoped to an authorized farm/plot/cycle. A client-supplied coordinate must not override the canonical location silently.
5. Location edits must invalidate or supersede cached weather context for the previous location revision.

### 2. Weather provider architecture

1. Keep provider integrations behind a provider-neutral adapter contract. Open-Meteo remains the initial provider; adding another provider must not change business logic or database contracts.
2. Separate provider-reported current conditions, forecast values, historical/reanalysis values, and physical IoT sensor measurements. They are different evidence classes and must never be presented as interchangeable.
3. Use the term near-real-time/provider-current for external provider current conditions. Preserve provider observation/model timestamp and retrieval timestamp; never imply a local sensor measured the value.
4. Fetch current conditions and configurable forecast horizons appropriate to the product; retain the current three-day adapter behavior as a compatibility baseline until product acceptance approves a longer horizon.
5. Apply bounded timeouts, retries with jitter in background jobs, per-provider rate limits, circuit breaking, attribution and provider health telemetry. A user-facing request must not wait on an unbounded external call.
6. Provider failure, invalid payload, missing location, stale data, and quota/rate-limit conditions must be explicit statuses. Never fabricate values or convert missing values to zero.
7. Provider credentials, if later required, remain server-side. No provider secret is exposed to browser code.

### 3. Durable weather data in PostgreSQL

Add a reviewed schema/migration proposal before production implementation. Candidate canonical records:
- `weather_locations`: tenant/farm/optional plot scope, authoritative coordinates or derived point, timezone, location source and source revision.
- `weather_observation_snapshots`: provider-reported current conditions, provider timestamp, fetched timestamp, units, normalized fields, source and payload hash.
- `weather_forecast_runs`: provider, location, model/run timestamp, fetched timestamp, forecast horizon and payload hash.
- `weather_forecast_periods`: normalized hourly/daily periods linked to a forecast run, including valid time, temperature, precipitation probability/amount, humidity, wind and other supported fields.
- `weather_ingestion_jobs`: scheduling, attempts, next retry, last error and terminal status.
- `weather_provider_status`: health, quota/rate-limit observations and last successful fetch.

Requirements:
- PostgreSQL remains the durable canonical store; process memory may be a performance cache only.
- Preserve provider, source URL/product, attribution/license metadata, coordinates, timezone, units, provider timestamp, retrieval timestamp, model/run identifier when available, normalization version and payload hash.
- Keep raw provider payloads only when permitted by provider terms and an explicit retention policy; normalized values must remain independently queryable.
- Use idempotent ingestion keys and uniqueness constraints so retries do not duplicate snapshots.
- Use time-based retention/partitioning only after volume estimates and restore/backup impact are reviewed.
- Tenant-owned weather records must use composite tenant foreign keys, ENABLE + FORCE RLS, tenant policies, and runtime least privilege. Shared public weather caches, if used, must be a separate explicitly designed non-tenant cache and must not leak tenant identifiers.
- Do not rewrite canonical farm observations from external weather values. Weather evidence remains separate from field observations and sensor readings.

### 4. Collection and freshness lifecycle

1. Collect weather asynchronously on a bounded schedule for active farm locations and relevant plot locations; on-demand refresh is rate-limited and may return the last known snapshot immediately.
2. Use a freshness policy by data class. Return `fresh`, `stale`, `unavailable`, or `location_required` together with timestamps; do not label cached data as live.
3. Persist each successful forecast run as an immutable version. New runs supersede for current display but do not erase historical forecast evidence.
4. Record provider failures and retry state without blocking crop, farm, plot, observation, task, harvest, or reporting workflows.
5. Provide manual refresh and manual observation paths where appropriate. Manual values must be explicitly identified as user-entered, not provider-derived.
6. Weather-triggered advisories may be generated only by reviewed, versioned rules with applicability scope and human-review policy. Do not automatically create pesticide/fertilizer prescriptions or care tasks from weather alone.

### 5. GIS spatial model and weather overlays

1. Keep MapLibre as the interactive rendering layer and PostGIS as the authoritative spatial query/validation engine.
2. GIS workspace should distinguish farm center point, verified plot boundary, missing boundary, optional device/sensor location, and weather context.
3. Provide layers that can be independently enabled/disabled: farm/plot boundaries, crop/cycle status, observations, authorized sensor points, weather station/provider points where supplied, and supported weather overlays.
4. Weather overlays may use only provider-supplied spatial grids/tiles or a documented spatial interpolation product with source, resolution, timestamp and uncertainty. Do not color an entire plot using a single point forecast and imply spatially measured variation.
5. If the provider only returns point forecasts, show a point/context panel for the farm or plot representative point; do not synthesize raster surfaces.
6. Every layer must declare attribution, units, valid time, retrieval time, source, resolution and stale state. Map legends must disclose whether a layer is observed, provider-current, forecast, modelled, or user-entered.
7. Use parameterized PostGIS queries and GiST-indexable spatial predicates for spatial filtering. All tenant-owned features remain protected by the authenticated tenant context and RLS.
8. Basemap and weather tile services must be configurable. Public/free tiles are suitable for development only unless service terms and availability are explicitly accepted for production. Attribution must remain visible.
9. Preserve map usability when basemap, weather overlays, or GIS provider endpoints fail. Farm/plot CRUD and core workflows must remain available in a non-map/manual fallback.

### 6. Core independence and failure behavior

- Core TSRFARM operations must run normally without internet access to weather providers, GIS basemap/tile services, IoT, AI cloud, or Offline AI.
- GIS editing/read operations that require authoritative server persistence still require the application API/PostgreSQL; map rendering itself must not be a hard dependency for manual workflows.
- The last known weather snapshot may be shown with a visible stale timestamp; if no snapshot exists, show unavailable/location-required and preserve the rest of the page.
- Weather workers, GIS tiles, and external provider adapters are optional dependencies. Their failure must not make readiness or health checks fail for the core application.
- No weather provider outage may block a database transaction for a crop observation, care task, harvest, inventory or ledger record.

## Core independence and database-driven intelligence

TSRFARM core operation must remain normal and useful when every optional external capability is absent:
- No IoT devices or MQTT broker.
- No AI cloud provider, model API key, local model or Offline AI runtime.
- No weather provider, basemap, map tile service or external GIS endpoint.
- No network connection beyond the application/database requirements of the selected deployment mode.

The core application must retain manual farm/plot management, crop-cycle lifecycle, observations, care tasks, harvest, inventory, finance, reports, deterministic agronomy rules and access to approved knowledge. Optional adapters may enrich these workflows but must never become hard dependencies or block core database transactions. UI and API must expose explicit unavailable/disabled states rather than failing the whole page or request.

The PostgreSQL knowledge store is a durable product asset and the runtime source for curated intelligence. Throughout development and after production launch, TSRFARM must support continuous collection and generation of structured data/information from field records, source documents, public datasets, weather providers, GIS sources and optional AI-assisted extraction. AI is an authoring/enrichment tool only: its output remains candidate data until schema validation, provenance checks, deduplication, applicability assessment and the required human/agronomy review are complete.

Every published knowledge record or derived intelligence artifact must preserve source/provenance, retrieval/creation time, version, applicable crop/variety/region/growth stage, validity period where relevant, review/publication status and audit history. Candidate/quarantined material must not be returned as approved operational knowledge. PostgreSQL records remain queryable and usable by deterministic services when AI is disabled.

Weather and GIS records follow the same principle: persist authorized, normalized, source-attributed observations, forecasts and spatial metadata in PostgreSQL/PostGIS; maintain last-known snapshots and explicit freshness; never require provider availability to operate core farm workflows. IoT sensor measurements remain a distinct evidence class from provider weather and manual observations.

## Security, privacy and governance

- Never send tenant identity or personal user information to weather/map providers unless strictly required and approved.
- Minimize external requests to coordinates needed for the farm/plot weather lookup; disclose provider attribution and privacy implications.
- Enforce authorization before resolving tenant farm/plot coordinates and before returning snapshots.
- Audit location changes, manual weather records, weather advisory publication, and GIS boundary changes.
- Knowledge or rules derived from weather must carry provenance, version, validity interval, review status and agronomy applicability.
- Provider data licensing, attribution, commercial use, caching and retention terms must be checked before production rollout.

## Acceptance gates

- [ ] Existing Open-Meteo adapter tests remain green and its current-data semantics are explicitly labelled.
- [ ] Authorized farm/cycle resolves weather location only from tenant-owned canonical records.
- [ ] Plot weather point is derived only from a valid authoritative boundary and records derivation method/revision.
- [ ] Weather snapshots and forecast runs persist durably in PostgreSQL with provenance and idempotency.
- [ ] Fresh/stale/unavailable/location-required states and timestamps are tested.
- [ ] Provider timeout, malformed payload, 429/5xx, and network outage do not block core operations.
- [ ] Weather provider calls are performed asynchronously or bounded so normal API response latency is controlled.
- [ ] RLS, composite tenant FKs, cross-tenant denial and runtime grants are verified for all tenant-owned weather tables.
- [ ] GIS renders farm points and verified plot boundaries with visible basemap attribution.
- [ ] Weather overlay only renders when the source supplies a valid spatial layer; point-only data remains point context.
- [ ] GIS layer toggles, legends, timestamps, units, stale indicators and responsive behavior pass browser tests.
- [ ] Basemap/weather tile outage leaves core workflows usable.
- [ ] Weather values never overwrite field observations or IoT sensor measurements.
- [ ] No unreviewed weather inference creates diagnoses, prescriptions or care tasks.
- [ ] PostGIS and provider versions/configuration are pinned and staging/backup restore tests pass.
- [ ] No production provider contract, paid tile service, migration or deployment without explicit approval.

## Rollout

1. Audit existing provider call sites, weather payload, GIS page wiring, PostGIS runtime and tests.
2. Add API contract and weather freshness semantics without changing current agronomy decisions.
3. Design and review additive PostgreSQL weather schema, RLS inventory and retention.
4. Implement background ingestion, idempotent persistence and read API.
5. Add GIS weather context panel and only then provider-backed spatial overlays where data supports them.
6. Add offline/manual fallback, failure injection, cross-tenant tests and staging acceptance.
7. Select production provider/tile services only after terms, SLA, cost and data-retention review.

## Explicitly deferred

- Treating weather-provider current conditions as physical IoT sensor readings.
- Synthetic weather raster generation from a single point forecast.
- AI-generated weather diagnoses or automated chemical prescriptions.
- Automatic farm/plot boundary inference from satellite imagery.
- Paid provider/tile subscriptions or production procurement without explicit approval.
