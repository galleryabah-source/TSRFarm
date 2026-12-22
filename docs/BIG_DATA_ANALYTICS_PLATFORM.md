# TSRFARM Big Data & Analytics Platform

Status: **Product requirement accepted for implementation planning**  
Workstream: **Platform / Data Intelligence**  
Baseline: PostgreSQL remains the canonical operational source of truth.  
Scope: all TSRFARM accounts, tenants, farms, plots, planting cycles, observations, treatments, harvests, costs, devices, and approved agronomy knowledge.

## 1. Product requirement

All data legitimately collected by TSRFARM across all accounts must contribute to a centrally managed **Big Data and Analytics capability**. The platform must transform accumulated operational data into reliable statistics, time series, comparisons, charts, maps, trends, and decision-support insights.

This is a platform-level capability, not a collection of unrelated per-page charts. It must serve:
- Each account / tenant: its own operational statistics and analytics.
- Authorized platform administrators and data stewards: platform-wide, privacy-protected aggregate statistics.
- Agronomy and product teams: governed datasets for quality improvement and evidence-based research, subject to purpose, access, retention, and legal controls.

**Non-negotiable boundary:** central aggregation does not mean that one tenant can view another tenant's raw records. Raw operational data remains tenant-scoped. Cross-tenant insights are exposed only as approved, de-identified or sufficiently aggregated datasets with disclosure controls.

## 2. Goals and user experience

Build a modern Analytics & Statistics Center with:
- Executive overview: registered farms, active cycles, cultivated area, observations, harvest volume, yield where units are comparable, treatment activity, and financial summaries.
- Time-series analysis: daily / weekly / monthly / seasonal trends, period-over-period comparisons, and configurable date ranges.
- Agriculture performance: crop, variety (when catalogued), growth stage, location, planting season, and harvest outcomes.
- Field health: observation categories, suspected pest/disease counts, severity distribution, treatment response evidence, and unresolved follow-ups.
- Farm economics: costs, revenues, margin and unit economics, always segmented by currency; never sum different currencies without an explicit FX policy and timestamped conversion.
- Geographic intelligence: maps and spatial aggregation at a precision appropriate to the user's permission and privacy threshold.
- Data exploration: searchable/filterable tables, drill-down from chart to authorized source records, export to CSV, and later XLSX/PDF.
- Saved views: reusable filters, dashboards, and report schedules with role-based sharing.
- Data freshness and provenance: source, period, last refresh, row count, exclusions, unit normalization, and quality warnings visible on every analytical result.

## 3. Data architecture

### 3.1 Canonical operational plane
- PostgreSQL remains the system of record for transactional entities and lifecycle state.
- Fastify API is the authorization and business-rule boundary.
- Web and mobile clients consume the same APIs and contracts.
- Existing tenant RLS, membership permissions, audit logging, and append-only financial / treatment / harvest history remain authoritative.
- Analytics must not query around authorization by connecting browsers directly to operational tables.

### 3.2 Analytics ingestion plane
Introduce a durable, replayable ingestion path from approved operational changes:
1. Domain transaction commits to PostgreSQL.
2. The same transaction records an outbox event / change marker.
3. A worker reads events with leases, idempotency, retries, and dead-letter handling.
4. A normalization pipeline validates schema version, tenant identity, timestamps, units, currencies, and source provenance.
5. Validated records enter analytics staging / warehouse structures.
6. Reconciliation jobs compare source totals, accepted records, rejected records, and lag.
7. Curated aggregate tables / materialized views are refreshed for dashboard queries.

Use the existing CIME/outbox direction as the durable execution foundation. Do not create a competing queue or a second source of truth. Analytics consumers must be idempotent and replay-safe.

### 3.3 Storage evolution
Start pragmatically:
- Phase A: PostgreSQL analytics schema / read-optimized projections, materialized views, partitioned fact tables where measured volume warrants it.
- Phase B: separate analytical database or columnar warehouse when workload, retention, concurrency, or scan cost justifies separation.
- Phase C: object-storage lakehouse / columnar files for long-term historical and research datasets if required.

Do not introduce Kafka, Spark, ClickHouse, BigQuery, or another paid/operational dependency solely for fashion. Select technology through measured volume, query latency, cost, operating burden, and recovery requirements. Operational PostgreSQL must not be destabilized by analytical scans.

## 4. Logical analytical model

Use a governed dimensional model with conformed dimensions and facts. Initial conceptual model:

### Dimensions
- `dim_date`: calendar date, week, month, quarter, year, agricultural season.
- `dim_tenant`: internal tenant key and controlled tenant attributes; never expose identifying attributes in cross-tenant public aggregates.
- `dim_farm`, `dim_plot`: stable farm/plot references and approved geographic levels.
- `dim_crop`, `dim_growth_stage`: canonical crop taxonomy and growth stage.
- `dim_location`: country, province, regency, district and privacy-safe spatial grouping.
- `dim_unit`, `dim_currency`: explicit conversion and compatibility metadata.
- `dim_observation_category`, `dim_treatment_type`: governed domain classifications.
- `dim_device`, `dim_data_source`: provenance and collection channel.

### Facts
- `fact_planting_cycle_snapshot`: cycle status and stage by effective date.
- `fact_observation`: observation counts and normalized measurements.
- `fact_treatment`: treatment activity and outcomes with source references.
- `fact_harvest`: gross, rejected, net quantities with original unit and normalized quantity only when conversion is approved.
- `fact_farm_economics`: ledger entries by transaction type, category, currency and cycle.
- `fact_device_sync`: sync throughput, latency, retry, and conflict metrics.
- `fact_data_quality`: completeness, validity, duplicate, reconciliation, and freshness indicators.

Facts must retain source IDs, tenant ownership, event time, ingestion time, schema version, and lineage. Aggregates must not erase the ability to trace a result to authorized source records.

## 5. Statistics, metrics, and calculation contracts

Every KPI must have a documented definition, owner, grain, filters, unit, null behavior, and effective date.

Initial metrics:
- Registered tenants / active tenants: distinguish account registration from active usage.
- Farms and plots: count only records in the selected lifecycle state.
- Cultivated area: normalize m², hectares, and acres only through explicit conversion; disclose unknown / missing area.
- Active planting cycles: status-based, with a consistent as-of timestamp.
- Observation volume: count distinct accepted observations, not upload attempts.
- Disease / pest signals: count categorized observations; do not label suspected observations as confirmed diagnoses.
- Treatment activity: distinguish applied, planned, cancelled, and completed.
- Harvest: report original units separately; aggregate mass only for validated compatible units. Exclude unknown units from normalized yield.
- Productivity: calculate kg/ha only when both harvest mass and plot area are valid and normalized, with explicit numerator/denominator coverage.
- Costs and revenue: group by currency; margin only within one currency and a defined accounting period.
- Data quality: completeness, rejected events, duplicates, reconciliation difference, and freshness lag.

Never silently infer missing values, mix incompatible units, combine currencies, or reinterpret suspected agronomy findings as confirmed disease.

## 6. Multi-tenant privacy, security, and governance

Three separate access classes:
1. **Tenant analytics:** tenant users see only data belonging to their tenant, enforced by API authorization and RLS / scoped analytics access.
2. **Platform operations analytics:** privileged platform roles see operational health and aggregate platform statistics; access to raw tenant records requires explicit support / incident authorization and audit.
3. **Cross-tenant agronomy intelligence:** only de-identified or sufficiently aggregated outputs. Apply minimum cohort thresholds, suppression of small groups, geographic coarsening, query-rate controls, and re-identification risk review.

Additional controls:
- Data minimization and purpose limitation for every analytics dataset.
- Separate identity / contact PII from analytical facts; use pseudonymous surrogate keys.
- Explicit policy for consent, lawful basis, opt-out where applicable, retention, deletion, correction, and data export.
- Audit dashboard access, sensitive filters, exports, saved views, and administrative queries.
- Do not expose tenant IDs, farm names, exact coordinates, contact data, or rare combinations in cross-tenant outputs.
- Enforce role-scoped drill-down; an aggregate chart must not become a side channel to another tenant's records.
- Protect analytics exports and generated reports as sensitive data.

## 7. Dashboard and visualization standards

The Analytics Center should support:
- KPI cards with definitions and freshness indicators.
- Line / area charts for time series.
- Bar / stacked bar charts for categorical comparisons.
- Donut charts only for meaningful part-to-whole distributions.
- Histograms / box plots for measurement distributions when sample size supports them.
- Heatmaps and maps with privacy-aware spatial resolution.
- Cohort and season comparisons.
- Table drill-down with pagination and server-side filters.
- Responsive desktop, tablet, and mobile layouts; accessible labels, units, colors, and non-color status cues.

Every chart must show period, unit, denominator / sample size, data source, and a clear empty / insufficient-data state. Avoid misleading axes, mixed units, and unqualified rankings.

## 8. API and service boundaries

Proposed read-only API family (names are provisional until route inventory review):
- `GET /api/v1/tenants/:tenantId/analytics/overview`
- `GET /api/v1/tenants/:tenantId/analytics/trends`
- `GET /api/v1/tenants/:tenantId/analytics/crops`
- `GET /api/v1/tenants/:tenantId/analytics/health`
- `GET /api/v1/tenants/:tenantId/analytics/harvest`
- `GET /api/v1/tenants/:tenantId/analytics/economics`
- `GET /api/v1/tenants/:tenantId/analytics/data-quality`
- `GET /api/v1/platform/analytics/overview` (platform role only; aggregate-safe projection)

All endpoints require bounded date ranges, validated filters, server-side pagination, authorization, query timeouts, response-size limits, and explicit metric versioning. Do not allow arbitrary SQL or unrestricted dimension combinations from clients.

## 9. Delivery roadmap

### BI-0 — Metric contract and data governance
- Approve metric dictionary, access classes, data purposes, retention, cohort thresholds, and geography precision.
- Inventory canonical source entities and event types.
- Define schema versioning, lineage, and reconciliation contract.

### BI-1 — Tenant Analytics MVP
- Build analytics read model in PostgreSQL.
- Implement overview, activity trends, crop / cycle statistics, harvest, and economics by currency.
- Add charts, date filters, drill-down, CSV export, and data freshness.

### BI-2 — Cross-account Big Data foundation
- Use CIME outbox to feed idempotent analytics ingestion.
- Add staging, curated facts, aggregate projections, replay, dead-letter, and reconciliation.
- Create privacy-safe platform aggregates with cohort suppression.
- Build platform-wide statistical dashboard with explicit platform roles.

### BI-3 — Agronomy Intelligence
- Add seasonal / regional crop patterns, observation trends, treatment evidence, and harvest outcomes.
- Keep suspected findings distinct from confirmed outcomes.
- Support approved evidence-backed cohort analysis.

### BI-4 — Scale and advanced analytics
- Benchmark storage/query workload and move analytical scans off OLTP when justified.
- Add partitioning, incremental refresh, columnar storage / warehouse if measured.
- Add anomaly detection, forecasting, and AI summaries only after metric quality and lineage are reliable.

## 10. Acceptance gates

- Tenant A cannot retrieve Tenant B analytics, even by changing filters or identifiers.
- Platform-wide views expose only approved aggregates and suppress cohorts below the configured threshold.
- Replaying an outbox event never duplicates an analytical fact.
- Source-to-warehouse reconciliation is measurable and alertable.
- Every KPI can be traced to a versioned metric definition and source lineage.
- Mixed currencies and incompatible units are never silently combined.
- Dashboard queries do not degrade transactional API SLOs.
- Export, drill-down, saved views, and sensitive query access are authorized and audited.
- Analytics remain usable when AI services are unavailable.

## 11. Immediate implementation sequence

1. Publish this requirement and architecture as the canonical product decision.
2. Create a metric dictionary and data ownership map from existing farm, plot, cycle, observation, treatment, harvest, and ledger contracts.
3. Build the first tenant-scoped analytics projection and overview endpoint.
4. Add chart-ready trend endpoints and a Web Analytics Center.
5. Connect cross-tenant aggregate ingestion through CIME only after tenant privacy and reconciliation gates pass.

## 12. Explicit decisions and non-decisions

Accepted product direction:
- All accounts contribute eligible collected data to the TSRFARM Big Data capability.
- Tenant analytics and platform-wide analytics are both required.
- Modern statistical management, visualization, trend analysis, and governed data exploration are first-class product capabilities.
- PostgreSQL remains canonical for operations; analytics is a governed derived plane.

Not yet approved:
- Any cross-tenant raw-data access by ordinary tenant users.
- Any sale, external sharing, or model training use of tenant data.
- A specific paid warehouse / streaming vendor.
- Automatic publication of small-cohort or precise-location statistics.
- Any currency conversion policy without an explicit FX source and effective timestamp.
