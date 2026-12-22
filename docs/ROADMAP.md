# Smart Tani AI — Implementation Roadmap

**Planning horizon:** 24 weeks  
**Baseline date:** 2026-12-09  
**Status:** Proposed; durations are planning estimates, not delivery commitments.

## 1. Strategy
Build a trustworthy agricultural operations data platform first. Add AI, weather, IoT and prediction after tenant security, field workflows, and data quality are proven.

Use a modular monolith initially, vertical slices, explicit phase exit gates, and a real grower/agronomist pilot.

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


## 12. Big Data & Analytics Platform (new cross-cutting workstream)

TSRFARM must turn eligible data collected across all accounts into a governed Big Data capability. Tenant-level analytics and privacy-protected platform-wide statistics are first-class product requirements. This workstream is documented in [Big Data & Analytics Platform](BIG_DATA_ANALYTICS_PLATFORM.md) and [Analytics Metric Dictionary](ANALYTICS_METRIC_DICTIONARY.md).

| Stage | Deliverable | Exit evidence |
|---|---|---|
| BI-0 Governance | Metric dictionary, data ownership, privacy classes, retention, cohort suppression, lineage | Approved metric definitions and access policy |
| BI-1 Tenant Analytics MVP | PostgreSQL read model, overview, trends, crop/cycle, harvest and currency-separated economics dashboards | API/UI tests, metric reconciliation and tenant-isolation tests |
| BI-2 Cross-account Big Data | CIME outbox ingestion, idempotent staging, curated facts, replay, dead-letter and aggregate projections | Reconciliation evidence, replay tests, privacy-safe aggregate review |
| BI-3 Agronomy Intelligence | Seasonal/regional trends, field health patterns and treatment evidence | Agronomy-reviewed datasets and uncertainty/provenance |
| BI-4 Scale | Benchmark and selectively introduce analytical storage / columnar warehouse when justified | Load tests, cost model, recovery and operations runbooks |

**Architecture rule:** PostgreSQL remains canonical for operational transactions. Analytics is a derived, replayable and governed plane. Cross-tenant aggregation must never expose raw tenant records to another tenant. Do not introduce a paid warehouse or streaming dependency before workload and cost evidence justify it.


## 13. Product benchmark: maintenance, plant health, IoT and farm business

The product benchmark across KisanKraft, Plantix, Smart Agro, AWS Mertani and FarmBrite is translated into TSRFARM requirements in [Product Benchmark & Capability Map](PRODUCT_BENCHMARK_CAPABILITY_MAP.md). It is a capability reference, not a claim of feature parity.

Delivery sequence:
1. Complete canonical farm-to-harvest and economics lifecycle.
2. Plant Health Case MVP with evidence retention, differential diagnosis, uncertainty and agronomist escalation.
3. Soil Health workflow with sample/lab provenance and reviewed nutrient recommendations.
4. Tenant analytics with reconciliation to canonical operational records.
5. Read-only IoT telemetry and weather integrations with quality/provenance.
6. Equipment and inventory operations before any rental marketplace.
7. Human-approved recommendations and bounded automation only after safety interlocks and audit.
8. Community/expert advisory only with moderation, source attribution and qualification boundaries.

Do not treat AI output as diagnosis truth, sensor readings as valid without quality checks, forecasts as observed weather, recommendations as performed actions, or marketplace reservations as settled financial transactions. Preserve each as separate, auditable domain events.
