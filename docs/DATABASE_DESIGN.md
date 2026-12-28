# PostgreSQL Database Design

**Version:** 0.1 — Logical design  
**Status:** Design baseline, not a production migration

## 1. Principles
- Shared-schema multi-tenancy with tenant ownership on every tenant-owned row.
- Composite foreign keys for tenant-consistent relationships.
- RLS as defense in depth.
- Append-oriented observations and auditable history.
- Typed metrics with explicit units.
- Versioned agronomy knowledge and care templates.
- Media binaries in object storage; metadata in PostgreSQL.
- UTC timestamps; retain farm/tenant timezone for scheduling and display.
- NUMERIC for quantities and financial values.
- Reviewed, versioned, forward-only production migrations.

## 2. Logical domains
| Domain | Candidate tables |
|---|---|
| Identity | users, tenants, memberships, roles, permissions, membership_scopes |
| Farm | farms, plots, plot_geometry_versions, soil_profiles, irrigation_profiles |
| Crop | crops, crop_varieties, growth_stages, crop_metrics, crop_stage_metrics |
| Cultivation | planting_cycles, planting_cycle_events |
| Monitoring | observations, observation_metrics, symptoms, media_assets |
| Care | care_templates, care_template_versions, care_tasks, treatments, input_products |
| AI | ai_jobs, ai_diagnoses, ai_recommendations, ai_reviews, ai_model_versions |
| Knowledge | knowledge_sources, knowledge_documents, knowledge_chunks, knowledge_reviews |
| Weather | weather_sources, weather_readings, weather_forecasts |
| IoT | iot_devices, device_credentials, device_plot_assignments, sensor_metrics, sensor_readings |
| Harvest | harvest_records, harvest_quality_checks |
| Finance | farm_expenses, farm_revenues |
| SaaS | plans, plan_entitlements, subscriptions, usage_events, invoices, payment_events |
| Governance | audit_logs, outbox_events, idempotency_keys, sync_cursors |

## 2A. Canonical knowledge, weather and spatial data

PostgreSQL/PostGIS is the durable canonical store for operational data, curated agricultural knowledge, weather evidence and authoritative farm/plot geometry. AI, IoT, weather providers, map tiles, Redis and embeddings are optional producers or derived services, not sources required for core runtime.

Logical knowledge lifecycle entities:
- `knowledge_sources`: publisher/owner, URI or identifier, license/usage terms, publication and retrieval metadata.
- `knowledge_documents` and immutable document versions: checksum, format, source revision and permitted artifact reference.
- `knowledge_claims`: structured claim/value/unit/context with exact source locator and evidence class.
- `knowledge_entries` and `knowledge_versions`: curated topic-level records, immutable revisions and applicability.
- `knowledge_reviews`: reviewer, decision, rationale, scope and timestamp.
- `knowledge_ingestion_runs`: idempotent execution, counts, quality results, errors and provenance.
- `agronomy_rules`: deterministic, versioned rules linked to approved knowledge and explicit applicability.
- `knowledge_feedback`: observed field outcomes and reviewer feedback without rewriting historical evidence.

Logical weather entities:
- `weather_locations`: authorized farm/plot location, coordinates, timezone, location source and geometry revision.
- `weather_observation_snapshots`: provider-current values, provider timestamp, retrieval timestamp, units, provider and payload hash.
- `weather_forecast_runs` and `weather_forecast_periods`: immutable model/run snapshots with valid times, forecast horizon and normalized values.
- `weather_ingestion_jobs` and `weather_provider_status`: retry, freshness, health and last successful collection.

GIS spatial entities include authoritative farm points, tenant-owned plot geometry revisions (PostGIS), optional authorized sensor locations, and versioned layer metadata. Each external layer records provider/source, attribution, coordinate reference system, resolution, units, valid/retrieval time and freshness. Do not synthesize spatial rasters from point-only forecasts.

All tenant-owned records require tenant-composite foreign keys, FORCE RLS, least-privilege runtime grants, audit and cross-tenant integration tests. Shared public source/knowledge catalogs must be explicitly separated from tenant-owned operational data. Raw documents/payloads are retained only when source terms and retention policy permit; checksums and normalized records remain traceable.

## 3. Relationship overview
```mermaid
erDiagram
    TENANTS ||--o{ MEMBERSHIPS : has
    USERS ||--o{ MEMBERSHIPS : joins
    TENANTS ||--o{ FARMS : owns
    FARMS ||--o{ PLOTS : contains
    CROPS ||--o{ CROP_VARIETIES : has
    CROPS ||--o{ GROWTH_STAGES : defines
    CROPS ||--o{ CROP_METRICS : defines
    PLOTS ||--o{ PLANTING_CYCLES : hosts
    CROP_VARIETIES ||--o{ PLANTING_CYCLES : selected_for
    PLANTING_CYCLES ||--o{ OBSERVATIONS : records
    OBSERVATIONS ||--o{ OBSERVATION_METRICS : measures
    PLANTING_CYCLES ||--o{ CARE_TASKS : schedules
    PLANTING_CYCLES ||--o{ AI_DIAGNOSES : screens
    PLANTING_CYCLES ||--o{ HARVEST_RECORDS : produces
    PLOTS ||--o{ IOT_DEVICES : hosts
    IOT_DEVICES ||--o{ SENSOR_READINGS : emits
    TENANTS ||--o{ SUBSCRIPTIONS : subscribes
```

## 4. Entity guidance
### Tenant and membership
- tenants: organization/account boundary.
- users: global identity.
- memberships: tenant membership, role and status.
- membership_scopes: optional farm/plot restrictions.
- One user may belong to multiple tenants.

### Farm and plot
- farms: tenant-owned location and timezone.
- plots: tenant-owned subdivision.
- Use UNIQUE (tenant_id, id) and composite FK (tenant_id, farm_id) where applicable.
- Use PostGIS geometry and spatial indexes if boundaries are required.

### Crop catalog
- crops: species identity.
- crop_varieties: cultivar/variety.
- growth_stages: configurable, versioned stages.
- crop_metrics: metric code, type, unit, method and definition.
- crop_stage_metrics: stage-specific ranges with source and applicability.

### Planting cycles
planting_cycles is the canonical lifecycle record for a crop planted in a plot. Do not assume a plot can only ever have one cycle. Enforce overlap rules only where business rules require them. Record cycle events for planting, transplanting, stage changes, closure and corrections.

### Monitoring
- observations: historical observations; correct by superseding rather than silently rewriting.
- observation_metrics: typed values and units validated against metric definitions.
- media_assets: tenant, storage key, MIME, size, checksum, uploader and scan state.
- Use explicit relation tables for media-to-observation/diagnosis associations.

### Care and treatments
- Care templates are versioned guidance.
- Care tasks are planned work.
- Treatments record what was actually applied, separate from planned tasks.
- Regulated product records need registration/label metadata, crop/target authorization and source.

### AI
- ai_jobs: asynchronous state, idempotency, retry.
- ai_diagnoses: model inference and uncertainty.
- ai_reviews: human validation history.
- ai_recommendations: generated advice, separate from actual treatment records.

### IoT
- iot_devices: device identity and state.
- device_plot_assignments: time-bounded device/plot assignment.
- sensor_metrics: canonical metric/unit.
- sensor_readings: timestamped value, quality flags and ingestion metadata.
- Partition readings by time when volume justifies it.

## 5. Integrity constraints
- Every tenant-owned relation has tenant_id.
- Composite unique keys/FKs prevent cross-tenant references.
- Validate positive area/quantity and allowed lifecycle states.
- Define units and conversions; never compare incompatible units.
- Preserve measured time and ingestion time for telemetry.
- Use idempotency keys for offline and sensor ingestion.
- Use optimistic locking for mutable objects.
- Avoid destructive cascading deletes on operational history.
- Financial records use NUMERIC and explicit currency.

## 6. RLS requirements
For tenant-owned tables: enable and force RLS where appropriate; define SELECT/INSERT/UPDATE/DELETE policies; fail closed if context is missing; check existing and proposed rows (USING and WITH CHECK); keep runtime role separate from table owner; test pooled connections.

Illustrative pattern (adapt per table):
```sql
ALTER TABLE farms ENABLE ROW LEVEL SECURITY;
ALTER TABLE farms FORCE ROW LEVEL SECURITY;
CREATE POLICY farms_tenant_policy ON farms
USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
```

Set context transaction-locally:
```sql
BEGIN;
SET LOCAL app.tenant_id = '00000000-0000-0000-0000-000000000000';
-- Placeholder only; server binds a UUID from verified membership.
COMMIT;
```

## 7. Indexing candidates
- (tenant_id, farm_id) on plots.
- (tenant_id, plot_id, status) on planting cycles.
- (tenant_id, planting_cycle_id, observed_at DESC) on observations.
- (tenant_id, status, scheduled_at) on care tasks.
- (tenant_id, planting_cycle_id, created_at DESC) on AI records.
- (device_id, measured_at DESC) on sensor readings.
- GiST on plot geometry.
- GIN on JSONB only for demonstrated access patterns.

Review query plans before adding broad indexes.

## 8. Data lifecycle
Define tenant export/deletion, retention for audit and financial records, image/derivative retention, telemetry retention, and AI payload retention. Keep source and model lineage traceable.

## 9. Migration strategy
Numbered SQL migrations; dedicated migration role; CI from empty database and supported previous schema; expand/migrate/contract for changes; backup before destructive change; record migration checksum and deployment version.

## 10. Agricultural knowledge and CIME schema

Migration 0002 introduces platform-managed global knowledge records:
- `knowledge_sources`, `knowledge_documents`, `knowledge_document_versions`: provenance, bibliographic identity, license/usage permission and immutable retrieved content fingerprints.
- `knowledge_topics`, `knowledge_claims`, `knowledge_claim_sources`: topic taxonomy, atomic claims, crop/variety/stage applicability, values/ranges/units, evidence/risk classification and exact supporting source locators.
- `knowledge_revisions`, `knowledge_revision_claims`, `knowledge_reviews`: immutable topic snapshots, included claims and human review history.
- `knowledge_ingestion_runs`, `knowledge_chunks`: reproducible extraction runs and rebuildable derived search chunks.
- `maintenance_jobs`, `maintenance_findings`, `maintenance_approvals`, `maintenance_audit_events`: durable CIME queue, findings, approvals and append-oriented audit history.

Migration 0003 adds a database publication guard. It rejects publication without an approved revision review at the configured level, at least one claim, approved claims with source evidence, and R4 claim review for high-risk claims. Application authorization must still verify reviewer identity, competence, jurisdiction and separation of duties.

The first schema deliberately does not require pgvector. Start with relational filters and full-text/keyword retrieval; add embeddings only after a measured retrieval need and a separate migration. Global knowledge is not tenant-scoped. User/farm observations remain tenant-owned and must not be silently promoted into global knowledge.


## 11. Offline-first crop encyclopedia

Migration 0005 introduces a separate first-party crop profile read model:
- crop_profiles: family/genus, accepted scientific name, common names, crop group, life cycle, growth habit, useful parts, uses, Indonesian summary and offline content sections;
- crop_profile_sources: source provenance, role, locator and verification status;
- published_crop_encyclopedia: deterministic read view exposing only published profiles with accepted/synonym taxonomic status.

The generated tsvector and GIN index support PostgreSQL full-text search without LLM calls, vector embeddings or external AI credentials. Public lookup must query the published view. Editorial candidates remain inaccessible to public retrieval until reviewed and published.

Starter data is stored in database/seeds/0001_indonesia_horticulture_starter.sql. It is idempotent and intentionally stages the initial Indonesian horticulture profiles as editorial_review / needs_review. The source records are registered, but exact taxon/page extraction and human validation remain required before publication. This is a starter batch, not a claim of complete all-crop coverage.

The encyclopedia is platform-owned global reference data. It is not tenant-owned and must not be mixed with user farm observations. User observations can become research leads only through a separate consent, anonymization and expert-review workflow.


## 12. Identity bootstrap and audit hardening

Migration 0007 adds a pre-tenant membership discovery path. The trusted backend sets `app.auth_subject` transaction-locally only after verifying the external authentication token. RLS on `app_users` limits reads to that subject; `tenant_memberships` exposes active memberships for that user before a tenant is selected; `tenants` exposes only the corresponding active member tenants. After the user selects an authorized membership, the backend sets `app.tenant_id` for the remainder of the transaction. These settings are context values, not authentication credentials; never accept them directly from client input.

The same migration revokes UPDATE/DELETE from the runtime role on `audit_logs`, preserving append-only behavior. Backend authorization must still check role permissions and resource scope for every write. Tenant onboarding and identity provisioning require a separate privileged workflow and are not granted to the ordinary runtime role.
