# Smart Tani AI — Implementation Roadmap

**Planning horizon:** 24 weeks  
**Baseline date:** 2026-12-09  
**Status:** Proposed; durations are planning estimates, not delivery commitments.

## 1. Strategy
Build a trustworthy agricultural operations data platform first. Add AI, weather, IoT and prediction after tenant security, field workflows, and data quality are proven.

Use a modular monolith initially, vertical slices, explicit phase exit gates, and a real grower/agronomist pilot.

## 1A. Core availability and data independence gates

These invariants apply to every phase and release candidate:

- **IoT-optional acceptance:** with no device registered, no MQTT broker configured and no sensor credentials present, a tenant can complete the core farm → plot → planting cycle → manual observation → care task → harvest/report workflow.
- **AI-optional acceptance:** with AI providers, model keys, embeddings and offline-AI packages absent, core application startup, authentication, CRUD, offline queue/sync, published encyclopedia reads and reports pass. No required route may fail because an AI adapter is missing.
- **Database knowledge acceptance:** after a clean PostgreSQL migration and seed/curation load, published crop profiles, varieties, stages, metrics, care templates and source references are readable without AI or a third-party knowledge service.
- **Integration failure acceptance:** disable weather, GIS tile/geocoding, MQTT and notification providers independently. Core workflows continue; affected panels show explicit stale/unavailable states.
- **Knowledge publication acceptance:** generated/imported knowledge is quarantined, provenance-linked and versioned; only approved claims appear in production read models. An AI-generated statement is never automatically promoted to agronomic fact.
- **GIS/weather provenance acceptance:** spatial records are canonical PostGIS data; provider weather snapshots preserve source, location, timezone, units and timestamps. Forecasts are never presented as measured observations.

These are release gates, not claims that every adapter or test has already been completed.

## 2. Summary
| Phase | Weeks | Outcome |
|---|---:|---|
| 0. Discovery and validation | 1–2 | Approved PRD, workflows, agronomy data governance |
| 1. Platform foundation | 3–6 | Tenant-safe identity, farms, plots, crop catalog |
| 2. Monitoring and care | 7–10 | Cycles, observations, care tasks, harvest basics |
| 3. Android and offline | 11–14 | Field app, local queue, reliable synchronization |
| 4. AI and weather | 15–18 | AI screening, reviewed knowledge retrieval, weather |
| 5. IoT and analytics | 19–21 | Device ingestion, sensor view, farm analytics |
| 6. Commercial readiness | 22–24 | Plans, usage limits, security, pilot, release candidate |

## 2A. Data and intelligence supply chain

CIME and the knowledge workstream must continuously build the database asset independently from runtime AI availability:

1. Discover approved public/official agronomy, meteorology, geospatial and research sources.
2. Retrieve and checksum source artifacts; record provider/source identity, URL or document reference, retrieval timestamp, jurisdiction, language and license/usage notes.
3. Extract and normalize candidate entities, facts, claims, units, crop stages, pest/disease names, care practices, location context and metric definitions.
4. Attach claim-level citations, confidence/evidence class, extraction or generation method, schema/content version and validity interval.
5. Run duplicate detection, taxonomy/unit validation, contradiction checks and provenance completeness checks.
6. Quarantine candidates for agronomy/domain review; preserve reviewer identity and decision.
7. Publish approved, versioned records into PostgreSQL read models; keep rejected/superseded history and support reproducible re-ingestion.
8. Measure coverage and freshness by crop group, locality, source quality, approved claim count and unresolved gaps.

AI may assist discovery, extraction, comparison and drafting. It is not a required runtime dependency and cannot approve or publish its own output. PostgreSQL remains the durable source for published knowledge.

## 3. Phase detail
### Phase 0 — Discovery and validation (Weeks 1–2)
**Work:** interview farmers, group admins, agronomists and farm managers; validate workflows and willingness to pay; select pilot crops/contexts; define crop/variety catalog and metric dictionary; establish knowledge-source governance; create personas, journeys, wireframes, MVP backlog and pilot baseline.
**Deliverables:** approved PRD, user journeys, acceptance criteria, crop/stage/metric data dictionary, pilot plan.
**Exit gate:** product owner and agronomy reviewer approve MVP; pilot users/cycles identified; no blocking ambiguity for schema design.

### Phase 1 — Platform foundation (Weeks 3–6)
**Work:** repository standards and CI; authentication; tenant/membership/role/permission/scope model; tenant context middleware; PostgreSQL schema/migrations; RLS and composite tenant FKs; farm/plot/crop/variety/stage/metric catalog; audit.
**Deliverables:** API foundation, web shell, migrations/seeds, OpenAPI contract, tenant-isolation suite.
**Exit gate:** cross-tenant tests pass; migration from empty DB passes; authorization/audit tests pass; no unresolved P0 security/integrity defect.

### Phase 2 — Monitoring and care (Weeks 7–10)
**Work:** planting-cycle lifecycle; observation and metric validation; media; growth timeline; versioned care templates; task schedule/assignment/completion; actual treatments distinct from planned care; harvest records.
**Deliverables:** operational web MVP, monitoring timeline, care calendar, observation workflow, E2E suite.
**Exit gate:** farm → plot → cycle → observation → task → completion passes E2E; history preserved; units validated.

### Phase 3 — Android and offline (Weeks 11–14)
**Work:** React Native vs Capacitor spike; secure mobile auth/local storage; SQLite model; offline observations/tasks; outbox/idempotency; dependency-aware sync; media retry/resume; conflict handling; notifications.
**Deliverables:** Android pilot build, offline capture, sync controls, network interruption tests.
**Exit gate:** retries create no duplicates; records survive restart; access revalidated server-side; conflicts tested.

### Phase 4 — AI and weather (Weeks 15–18)
**Work:** AI jobs/workers; image processing/provider adapter; structured output and uncertainty; human review; curated knowledge ingestion/versioning/citations; context-scoped RAG; weather adapter/provenance; advisory rules, quotas and cost monitoring.
**Deliverables:** AI Plant Doctor beta, reviewed knowledge base, weather context, model/cost telemetry.
**Exit gate:** evaluation set and reviewer process exist; uncertain output is not asserted as fact; sources traceable; quota/retry controls work.

### Phase 5 — IoT and analytics (Weeks 19–21)
**Work:** device registry/credentials; MQTT ingestion; metric/unit normalization; duplicate/out-of-order handling; device health/calibration; farm/cycle analytics; actual/estimated/predicted labels; yield and cost reporting.
**Deliverables:** sensor monitoring beta and farm performance reports.
**Exit gate:** invalid/duplicate telemetry handled; reassignment history preserved; analytics reconcile to source records.

### Phase 6 — Commercial readiness (Weeks 22–24)
**Work:** plans/entitlements/subscriptions; payment integration; usage metering; onboarding/support; security/performance review; backup restore; privacy/export/deletion; pilot UAT and release candidate.
**Deliverables:** commercial release candidate, runbooks, packaging validation, pilot report and release decision.
**Exit gate:** P0/P1 defects resolved or risk-accepted; restore demonstrated; monitoring/incident response ready; webhook idempotency tested; pilot acceptance documented.

## 4. Pilot crop set
Candidate technical test crops: chili (branching/flowering/fruiting), tomato (flowering/fruit set), rice (tillering/generative stages), maize (vegetative/flowering/grain fill). Stage definitions and targets vary by variety, region and system; agronomy specialists must validate templates.

## 5. Dependencies
- Tenant model precedes tenant-scoped modules.
- Crop/stage/metric governance precedes meaningful analytics.
- Reliable observations precede model evaluation.
- Offline contracts precede field-wide adoption.
- Knowledge provenance precedes production agronomy assistant.
- Device registry and metric dictionary precede IoT scale-out.
- Verified harvest/cost records precede credible prediction.

## 6. Governance
Weekly product/engineering review; agronomy review during crop modeling and AI; demo and acceptance per phase; ADRs for material architecture decisions; separate product, security, agronomy and infrastructure risk registers; P0/P1/P2 defect tracking.

## 7. KPIs
**Product:** tenant activation, time to first cycle/observation, weekly field users, task completion, sync success/conflict, 30/90-day retention.
**Agronomy:** observation completeness, expert agreement, uncertainty calibration, yield/area where measured, input cost/cycle, treatment outcome.
**SaaS:** MRR, conversion, churn, AI cost/tenant, storage/device cost, support burden.

## 8. Initial backlog
1. Confirm product owner and agronomy reviewer.
2. Approve MVP PRD and crop data model.
3. Establish migration framework.
4. Implement identity, tenant context and RLS.
5. Implement farms, plots, crops, varieties and cycles.
6. Implement observations and media.
7. Implement care tasks and completion.
8. Build web flows and E2E.
9. Build Android offline capture.
10. Pilot, measure and refine.

## 9. Change control
Changes to planting-cycle semantics, tenant isolation, metric units, treatment records or AI safety boundaries require an ADR and regression tests before release.

## 10. Continuous Intelligence & Maintenance workstream

CIME is a cross-cutting workstream and continues after the initial 24-week product roadmap. It must not delay tenant isolation or core field workflows; its first deliverables are governance and read-only checks.

| CIME stage | Target window | Deliverable | Exit evidence |
|---|---:|---|---|
| C0 Governance | Weeks 1–2, parallel with Phase 0/1 | Hybrid authority matrix, owners, risk classes, quality gates | ADR and policy reviewed |
| C1 Database stewardship | Weeks 3–4 | Knowledge schema, migration ledger, backup/integrity checks | Empty-DB migration CI, publication guard tests |
| C2 Read-only monitoring | Weeks 5–6 | Health/metrics/alerts and daily report | Failure simulation and alert/runbook evidence |
| C3 Knowledge ingestion | Weeks 7–10 | Source registry, quarantine, extraction pipeline, provenance | Reproducible ingestion and no unreviewed publication |
| C4 Review and retrieval | Weeks 11–14 | Agronomy review console, versioned publishing, filtered retrieval | Reviewer workflow and citation/applicability evaluation |
| C5 Audit and repair proposals | Weeks 15–18 | Dependency/security audit, repair PR automation | Isolated PR, mandatory CI, staging verification |
| C6 Operational maturity | Weeks 19–24 and ongoing | Restore rehearsal, SLOs, cost/capacity, maintenance reports | Approved runbooks, restore evidence and operating owners |

CIME exit gates are additive to the product phase gates. Do not activate autonomous production mutation as a roadmap milestone. Any future expansion of autonomy requires an ADR, threat model, bounded action list and explicit approval.


## 11. Offline encyclopedia data workstream

This is a content workstream, not merely an AI feature. ChatGPT-assisted research produces versioned, source-linked data packages; PostgreSQL stores and serves the curated result independently of AI runtime availability.

| Batch | Coverage | Deliverable | Publication gate |
|---|---|---|---|
| E0 | Schema and deterministic search | crop_profiles, source links, FTS index, published read view | Migration and search CI |
| E1 | Indonesia horticulture starter | 18 starter profiles and source registry | Taxonomy/source review before publication |
| E2 | Staple crops and legumes | Rice, maize, cassava, sweet potato, soybean, peanut, mung bean and locally relevant staples | Exact taxon records and authoritative crop sources |
| E3 | Fruit and plantation crops | Major tropical fruit and plantation crop directory | Species/cultivar distinction and regional sources |
| E4 | Spices, medicinal/aromatic, ornamentals, forage, forestry and aquatic crops | Expanded all-crop directory | Source, taxonomy and risk review |
| E5 | Deep crop monographs | Growth stages, ecology, soil/water, nutrition, pests/diseases, harvest and post-harvest | Claim-level evidence and agronomy approval |

Coverage reporting must show total catalogued, profiles in review, published profiles, source-verified claims and missing crop groups. Do not report a batch as complete until its publication gates pass.


### Recovery Timeline read model

The cycle-scoped Recovery Timeline API provides a chronological, tenant-isolated view of field observations, metric measurements, care-task provenance and human-reviewed care outcome evaluations. It is a read model only: it does not assign agronomic benefit to numeric deltas, fill missing observations, or infer a diagnosis. Results are bounded and support timestamp-based pagination. Metric interpretation must come from a current, approved, source-backed catalog entry; absent that evidence, the timeline remains neutral.


### Recovery Intelligence Engine

The read-only Recovery Intelligence endpoint groups canonical numeric observations into bounded per-metric trends, links human-reviewed care outcome evaluations, and selects only approved, source-backed metric interpretations valid on each observation date. Variety-specific entries take precedence over crop-wide entries. Stage-specific interpretations match the growth-stage snapshot stored on each observation; legacy observations without a recorded stage remain stage-agnostic, and current cycle stage is never backfilled into historical evidence. An explicit stage on a backdated/offline observation is validated against the cycle crop; automatic snapshotting only uses a stage-change event effective by the observation timestamp. Recovery Timeline uses a composite (observed_at, id) cursor and fetches one extra row to report hasMore accurately. Without a matching approved interpretation, the metric remains `observe_only`. The engine does not diagnose plants or create treatment tasks.


### Command Center Recovery Intelligence Integration

The tenant Command Center now presents the selected planting cycle's Recovery Intelligence read model: latest canonical metric values, recorded historical growth stage, approved interpretation state and human-reviewed care outcome summaries. It refreshes after browser focus and successful offline synchronization. The panel is evidence-only: unmatched metrics remain observe-only, numeric changes are not presented as diagnosis or treatment success, and no automated care action is created.


### Agricultural Decision-Support Evidence Aggregator

A read-only cycle-scoped API now composes plant-health case history, latest assessments, cycle-linked soil laboratory samples, current approved crop knowledge and farm-linked weather context into one evidence bundle. Weather is fetched from Open-Meteo using the coordinates and timezone of the tenant-owned farm associated with the selected plot; missing location and provider errors remain explicit states. This slice does not generate a diagnosis or prescription, infer universal soil thresholds, create care tasks, or mutate canonical records. Access requires plant-health read plus soil interpretation authority; all tenant records remain scoped through the authenticated transaction.


### Command Center — Agricultural Decision Support

The Command Center adds a cycle-scoped evidence panel for authorized owner, admin and agronomist roles. It presents open plant-health cases and latest assessment evidence, cycle-linked soil samples and measurements, current approved crop knowledge with source links, evidence gaps, current farm weather and a three-day forecast. The panel is read-only and role-gated; the API remains authoritative. The interface does not convert observations or soil values into diagnosis, input dosage or automatic care tasks.


## 10. Implementation update — 2026-12-23
The decision-support vertical slice now includes a provider-isolated weather context adapter using Open-Meteo:
- Reads coordinates and timezone only from the tenant-owned farm linked to the selected planting cycle.
- Returns current weather and a bounded three-day forecast with provider attribution and fetch timestamp.
- Uses a short timeout and a ten-minute in-process cache; missing coordinates, provider failures and malformed responses remain explicit states.
- Weather is contextual evidence only. It does not create diagnoses, fertilizer/pesticide doses, alerts or care tasks.
- Weather values remain separate from canonical field observations and measured crop metrics.


### Harvest-to-sale traceability in cycle performance

The planting-cycle performance read model now reconciles recorded harvest quality with subsequent stock sales through the canonical relationship `harvest_records → harvest_stock_lots → harvest_stock_sales`. Sales are grouped by the originating harvest grade, quantity unit and currency, with sale count, quantity sold and recorded revenue. The aggregation uses tenant- and cycle-scoped joins and does not infer missing grades or convert unlike units/currencies. Because it includes commercial data, the sales breakdown is returned only to actors with `ledger:read`; operational harvest quality remains available to cycle readers.


### Harvest-to-stock reconciliation

The cycle performance read model now reconciles each harvest record against its stock receipt, stock movement ledger and linked sales. It exposes expected accepted harvest quantity, received quantity, sold quantity, available quantity, movement net quantity and explicit variances. A record is labelled `not_received`, `balanced` or `mismatch`; no automatic stock correction or inferred quantity is performed. The reconciliation read model is protected by the existing `ledger:read` inventory/financial boundary and is tenant/cycle scoped.


### Cycle Profitability Engine

The cycle performance read model now reports realized profitability by currency using immutable farm-ledger entries: recorded costs, recorded revenue, net profit and margin percentage. It separately compares harvest-sale revenue posted to the ledger against the canonical harvest stock sales records and exposes any variance. Cost composition is grouped by ledger category and currency. No costs are allocated across crops, grades or unlike harvest units without an explicit allocation policy; no forecast or unsold-stock value is represented as realized revenue. All financial outputs remain protected by `ledger:read`.


### Cost Source Traceability

Cycle performance now groups recorded costs by their operational source: farm-input consumption (linked through the exact input movement ledger_entry_id), treatment record, care task, or explicitly unlinked. Source joins remain tenant- and cycle-scoped. The view does not infer missing source relationships or allocate costs to harvest grades or output quantities. Financial access remains guarded by `ledger:read`.


### Farm Portfolio Profitability

The tenant command center now presents ledger-backed profitability per planting cycle and currency. It includes total cost, realized revenue, net profit, ledger entry count, and recorded cost-source traceability (linked vs unlinked entries and amounts). It deliberately does not allocate cycle-level costs to individual harvests or output units. The endpoint preserves `ledger:read` gating and is tested against the canonical cycle performance read model.


### Current integration boundary and remaining weather/GIS work

The current API adapter retrieves Open-Meteo current conditions and a three-day forecast from the tenant farm's coordinates/timezone, with provider attribution, a bounded timeout and a ten-minute process-local cache. The cycle decision-support response marks missing coordinates and provider failures explicitly. This is a live contextual read, **not yet a durable weather archive**: the current adapter does not persist provider snapshots to PostgreSQL.

The next weather data-engine slice must add an explicit refresh command or durable scheduled ingestion path (not a side-effecting GET), append-only tenant-scoped PostgreSQL snapshots, provider/location/timezone/unit provenance, observation-versus-forecast distinction, freshness/expiry, idempotent ingestion, and role/RLS tests. It must never write forecasts into canonical farm observations or block ordinary farm CRUD when Open-Meteo is unavailable.

The current GIS component uses MapLibre and renders canonical plot boundaries; PostGIS stores valid WGS84 MultiPolygon boundaries with revision/conflict controls. Map style/tiles are external presentation dependencies and can fail independently. Remaining acceptance work includes a clear unavailable/offline map state, verification that coordinates and plot records remain usable without map tiles, and regression coverage for stale/conflicting boundary edits. A basemap outage must never delete or invalidate canonical spatial data.
