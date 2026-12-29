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

## 12. Plant Analysis Engine — core business workstream

The Plant Analysis Engine is the primary agronomic intelligence capability, built on top of the canonical Observe → Interpret → Recommend → Act → Evaluate → Learn loop. It is governed by [PLANT_ANALYSIS_ENGINE_V1.md](./PLANT_ANALYSIS_ENGINE_V1.md).

| Stage | Deliverable | Exit evidence |
|---|---|---|
| A0 Contract and inventory | Existing Plant Health, knowledge, observation, media and follow-up schema/API audit | Approved engine contract and gap inventory |
| A1 Evidence snapshot | Deterministic, tenant-scoped context and evidence assembler | Provenance, quality, temporal and cross-tenant tests |
| A2 Governed plant-health knowledge | Reviewed symptom/cause ontology and approved claim projection | R3/R4 review gates, applicability and citation tests |
| A3 Deterministic differential rules | Versioned rules, evidence-for/against and explicit abstention | Repeatable results and crop/stage applicability tests |
| A4 Human review workbench | Review, correction, request-evidence and audit lifecycle | Role, audit, concurrency and browser acceptance |
| A5 Optional AI screening | Image/LLM adapters with quarantined signals and cost controls | Evaluation set, calibration/abstention and feature-off tests |
| A6 Recommendation proposals | Separate, risk-gated proposals with source and safety requirements | R4 gate for regulated/high-risk advice; no auto-execution |
| A7 Outcome evaluation | Link reviewed assessments to actual care and follow-up outcomes | Expert-labelled evaluation, no causal overclaim |

The engine must produce useful deterministic results with AI, weather, IoT and GIS adapters disabled. Numeric confidence is not a probability unless calibrated against a representative expert-labelled dataset. Missing or contradictory evidence must produce an explicit abstention rather than invented certainty. Recommendations never create care tasks or treatment records automatically.

### Plant Analysis Engine A0/A1 implementation update

The repository inventory and A1 evidence-snapshot contract are documented in [PLANT_ANALYSIS_A0_A1_INVENTORY.md](./PLANT_ANALYSIS_A0_A1_INVENTORY.md). Existing canonical sources include observations/metrics, historical stage snapshots, private observation-media metadata, plant-health cases/assessments, soil samples/results, care/treatment links, follow-up outcomes and governed knowledge lineage. The existing cycle decision-support endpoint is a read-only precedent, not the A1 engine: it calls a live weather adapter and does not yet provide a complete temporal evidence manifest or plant-health claim applicability filtering.

A1 runtime endpoint has been implemented in draft PR #230 as a read-only, tenant-scoped, bounded evidence snapshot. It assembles cycle/farm/plot context, observations and metrics, historical stage snapshots, private media metadata, plant-health cases/assessments, soil samples/results and linked follow-ups. Plant-health and soil sections are role-gated; the plant-health knowledge projection is explicitly marked unavailable until A2. The endpoint does not call AI or external providers, does not diagnose or recommend, and does not mutate canonical records. Historical stage comes only from the observation snapshot; private media storage paths are not returned. Initial API build/tests, PostgreSQL integration, database/RLS and disposable staging checks passed on the preceding implementation head. Additional A1-specific tenant-isolation, six-role read access, empty-evidence, private-path non-disclosure and no-side-effect tests have been added and are awaiting exact-head CI.


### Plant Analysis Engine A2 implementation update

A2 database projection is implemented in draft PR #232 and exact-head CI passed on `c25de5b44641a7061a7f59589a614345d062549f`: database migration/RLS, API build/unit tests, PostgreSQL integration, browser sync E2E and disposable PostgreSQL rehearsal. The projection is separate from the existing soil/nutrition evidence view, uses a dedicated no-login reader role, preserves support/contradiction/context citations, and requires current approved R3/R4 reviews with R4 for high-risk claims.

The next A2 slice is implemented in draft branch `feature/plant-analysis-a2-applicability-matcher`: pure deterministic exact matching, explicit `asOfDate`, crop/variety/historical-stage/country/region/cultivation/soil/climate dimensions, exclusion reason codes, citation preservation, and a tenant-scoped read-only API route. Missing canonical region/soil/climate context remains unknown and therefore excludes claims requiring those dimensions. The route is added to the reviewed authorization inventory and integration coverage for tenant isolation and all six tenant roles. Exact-head CI is pending; no merge or production action is authorized.


### Plant Analysis Engine A3 contract update

The A3 deterministic differential-diagnosis contract is drafted in [PLANT_ANALYSIS_A3_DIFFERENTIAL_DIAGNOSIS.md](./PLANT_ANALYSIS_A3_DIFFERENTIAL_DIAGNOSIS.md) on a separate feature branch. It defines an allowlisted structured rule format, three-valued condition evaluation (`true`/`false`/`unknown`), stable cause/reason codes, evidence-for/evidence-against links, explicit abstention and deterministic output ordering. It prohibits fuzzy inference, uncalibrated probability, automatic confirmation, treatment advice and canonical mutation. Next implementation gate is a narrow, agronomist-reviewed rule fixture set, followed by a pure evaluator with deterministic replay tests. No schema migration or user-facing diagnosis activation is included.


### Plant Analysis Engine A3 pure evaluator update

A pure, read-only A3 rule evaluator is implemented in draft PR #235, building on the A3 contract in PR #234. It evaluates allowlisted structured conditions with three-valued logic, checks exact context/date applicability, requires canonical units for numeric comparisons, rejects stale/invalid/unverified evidence as satisfying proof, and emits stable candidate states with evidence-for/evidence-against and abstention reasons. Unit tests cover deterministic replay, missing/stale evidence, contradiction, scope/date mismatch, unit incompatibility and rule conflict. Only synthetic fixtures are used; no crop-specific agronomic rule pack is published. Exact-head CI is pending.

### Plant Analysis Engine A3 governance and orchestration update — 2026-12-28

The deterministic evaluator hardening is tracked in draft PRs #241–#243: strict RFC 3339 temporal inputs, rejection of unknown UTC offsets, stable ordering and mandatory evidence before a rule can be supported. The A3 governance database foundation is in draft PR #244. Migration 0053 adds versioned rule sets, immutable submitted revisions, exact A2 source lineage, hash-bound independent agronomy/product reviews, R3/R4 approval gates, expert-reviewed fixtures, append-only lifecycle audit and a published-only runtime read model. Exact-head CI for PR #244 passed; no production rules are seeded.

The next isolated implementation is draft branch `feature/plant-analysis-a3-readonly-orchestration`. It adds the read-only A1→A2→A3 route, a fail-closed published-rule adapter, exact source claim/revision matching, request-time SHA-256 provenance fingerprints, bounded-input abstention, route inventory and tenant-isolation integration coverage. The endpoint is intentionally not a persisted analysis-run service: A1 does not yet store immutable snapshots, so the response explicitly labels its evidence fingerprint as request-time and non-persisted. Only structured case attributes and canonical observation metrics are used; free-text symptom summaries and media are not interpreted. Soil/GIS/weather and external AI remain outside this route.

The orchestration branch must pass exact-head API build/unit, PostgreSQL integration, browser sync E2E, database/RLS and disposable PostgreSQL rehearsal before acceptance. Even after CI, this is an engineering integration gate—not agronomic validation. No production diagnosis is activated until qualified agronomists approve a narrow crop-specific rule fixture set and the product owner approves publication.

### A1 Immutable Evidence Snapshot Registry — 2026-12-28

Feature branch `feature/plant-analysis-a1-immutable-snapshot-registry` adds migration 0054 and a tenant-scoped append-only registry for the bounded A3 differential-input projection. The registry binds schema/assembler versions, as-of date, cycle/tenant identity, SHA-256 content hash, source counts, creator membership and capture time. Capture uses REPEATABLE READ so the cycle, observations, metrics and health-case evidence are read from one consistent PostgreSQL snapshot. Composite tenant/cycle and tenant/membership foreign keys, forced RLS, a database immutability trigger, SELECT/INSERT-only runtime grants and per-cycle idempotency protect the record.

The API exposes POST capture with `plant_health:assess` and GET by exact snapshot ID with `plant_health:read`. Captures are bounded (250 observations, 100 structured cases, 2,000 metrics, 50 historical stages, 800 KB API document cap with a 1 MiB JSONB database ceiling); an exceeded bound rejects the whole capture rather than persisting a partial snapshot. Client mutation IDs are idempotent: same key/same content replays the original ID; same key/different content returns conflict.

This registry stores only the A3 differential input projection: canonical observation metric values and structured plant-health-case attributes, not free-text symptoms, media paths, soil lab reports, weather or GIS. It is distinct from the broader A1 evidence-snapshot response. The registry does not yet create an A3 analysis run or cause the differential endpoint to consume a stored snapshot; that is the next Analysis Run Ledger integration gate. No production migration or deployment is authorized.

### A3 Immutable Analysis Run Ledger — 2026-12-28

Feature branch `feature/plant-analysis-a3-analysis-run-ledger` adds migration 0055 and a tenant-scoped append-only ledger that binds each A3 execution to one exact A1 snapshot ID/hash. A run persists snapshot schema/assembler versions, A2 contract version, engine version, per-stage A2 match/exclusion documents, exact published rule-set revision/source manifests, deterministic input/A2/manifest/result SHA-256 values, final differential output, creator membership and creation time.

The API creates runs only from a server-loaded immutable snapshot; clients cannot supply trusted evidence, A2 results, rule documents, source manifests or engine versions. Capture/evaluation executes under REPEATABLE READ. The database independently checks the snapshot hash, result-document identity, composite tenant/cycle/snapshot/membership foreign keys, forced RLS, immutability trigger and SELECT/INSERT-only runtime grants. Same-key/same-input retries return the original run; same-key/different-input returns 409.

The first integration path persists the differential result and provenance; the existing A3 GET remains a request-time preview and does not write a run. UI wiring and the final preview-to-persisted-run convergence are separate follow-up work. No agronomic rule content is seeded or published, and diagnosis activation remains blocked pending qualified agronomist review.

### Plant Analysis Run Workbench — 2026-12-28

Feature branch `feature/plant-analysis-run-ledger-ui` adds the cycle-level UI workbench. Authorized owner/admin/agronomist users can explicitly capture an A1 snapshot and execute an immutable A2/A3 run for a selected Asia/Jakarta as-of date. Users with `plant_health:read` can browse the latest 10 run records and inspect exact provenance, per-historical-stage applicability, differential candidates, evidence references, abstention reasons and limitations.

The UI never auto-runs analysis, never treats a candidate as a confirmed diagnosis, and does not create treatment or care tasks. The API adds a bounded run-history read endpoint (limit 1–25) with tenant/cycle validation. UI wiring remains a feature-branch change until Web Application Checks and API checks pass on the exact PR head.

### A4 Human Review & Agronomy Governance — 2026-12-28

Feature branch `feature/plant-analysis-a4-human-review-ledger` introduces an append-only review ledger bound to an exact A3 run result hash. Only active tenant agronomists have `plant_health:review`; owners/admins are not treated as agronomy reviewers by default. A run creator cannot review their own run. Review decisions are limited to differential accepted, differential rejected, more evidence required or escalated for expert. These decisions do not confirm a diagnosis or authorize treatment.

Review records persist reviewer membership, role, rationale, selected candidate/evidence references, result hash, review hash, idempotency key and timestamp. Forced RLS, composite tenant foreign keys and immutable trigger apply. UI presentation and operational SOP remain separate follow-up gates. No rule content is published and no production diagnosis/treatment activation is authorized.

### A4 Operating SOP and A5 Diagnosis Evidence Validation — 2026-12-28

- A4 operating SOP defines active agronomist eligibility, separation of duties, review preparation, four decision meanings, conflict-of-interest handling, escalation, immutable correction events and retention/privacy approval gates. It remains draft pending product-owner and qualified agronomy-lead approval.
- A5 introduces a pure deterministic validator that cross-checks A3 rule/candidate evidence references against canonical A1 snapshot evidence IDs and A3 source claim references against A2 matched claim IDs.
- A5 validates candidate-to-rule cause association and evidence direction; invalid provenance fails closed and prevents partial run persistence. Successful validation metadata is stored in the immutable run result and covered by the result hash.
- A5 is a provenance integrity gate, not scientific truth validation, diagnosis confirmation or treatment authorization.
- Release gate: exact-head API, PostgreSQL integration, browser E2E, database/RLS and disposable PostgreSQL staging pass; product owner and qualified agronomy lead approve operating policy and crop-specific acceptance criteria.

### A6 Advisory & Treatment Safety Contract — 2026-12-28

- A6 contract separates A3 differential, A4 human review, advisory, separately authorized monitoring plan, treatment plan and actual execution.
- Initial scope is limited to informational explanation, low-risk observation/evidence collection and escalation. Context-sensitive practices are disabled; pesticide/fertilizer/input-use instructions, dosage and automated execution are prohibited.
- Risk levels R0–R4 are defined; unknown risk fails closed as R3, while R4 requires escalation to a competent authority or qualified specialist.
- Future advisory authorization must bind exact A1/A3/A4/policy hashes, tenant resource identity, actor, role, decision and cited source revisions.
- No A6 runtime or production workflow is activated by this contract. Runtime implementation requires A5 exact-head CI green, product-owner approval, qualified agronomy-lead approval, RLS/authorization tests and explicit production release approval.

### A6 Advisory Policy Engine — 2026-12-28

- Added a pure deterministic A6 policy gate requiring a valid A5 result and hash-bound A4 review.
- Enforces closed action allowlist and risk policy: R0 evidence explanation; R1 observation/measurement/expert-lab request; R2/R3 disabled; R4 competent-authority escalation only after escalated human review.
- Unknown risk, invalid/missing A5, missing/mismatched A4, invalid hashes, candidate/evidence mismatch and contradicted candidates fail closed.
- Added unit coverage for accepted paths, denied risk/action combinations, provenance mismatch and expert escalation.
- No advisory endpoint, advisory persistence, care-task creation, treatment advice or execution is activated yet. Next slice: immutable advisory/revision/approval ledger and tenant-scoped server API.

### A6 Immutable Advisory Ledger Schema — 2026-12-28

- Migration 0057 adds immutable tenant-scoped advisory records bound to exact A3 run and A4 review identities/hashes.
- Database guard requires successful A5 validation, eligible A4 decision, exact candidate/evidence subset, active agronomist author and the R0/R1/R4 action allowlist.
- Separate append-only lifecycle event history enforces active tenant actors, event-type uniqueness, creation-first ordering and terminal transition guards.
- Forced RLS, composite tenant foreign keys and runtime SELECT/INSERT-only grants are included.
- Schema CI and disposable PostgreSQL runners are updated in lockstep. Advisory API and client acknowledgement remain a separate next implementation slice; no task/treatment execution is enabled.

### A6 Advisory API — 2026-12-28

- Added tenant-scoped advisory creation, bounded advisory history and acknowledgement endpoints.
- Advisory creation loads the exact A3 run and A4 review server-side; A6 policy gate validates A5, exact run/review hashes, review decision, candidate and evidence provenance.
- Risk class is derived from a closed action enum, not accepted from client input. Request has no free-form treatment instructions, product, dose or execution payload.
- Advisory insert and initial immutable `created` event share one transaction; acknowledgement appends one immutable event with idempotent replay/conflict behavior.
- API integration coverage checks agronomist-only creation, owner acknowledgement, replay, event-derived status, viewer denial and cross-tenant isolation.
- No care task, treatment record, procurement or IoT command is created. Exact-head CI remains mandatory.

### A6 Advisory Lifecycle — 2026-12-28

- Added append-only `complete` and `withdraw` events with rationale, actor identity, event hash and idempotent replay.
- Completion requires a prior acknowledgement; withdrawal/completion cannot overwrite an existing terminal event.
- Current status is derived from immutable lifecycle events; advisory rows remain immutable.
- No treatment efficacy claim, care-task creation or field execution is inferred from completion.

### A7 — Advisory Follow-up and Outcome Evaluation (2026-12-28)

- Drafted `PLANT_ANALYSIS_A7_FOLLOWUP_EVALUATION_CONTRACT.md`.
- Reuses canonical observations and observation metrics; links follow-up observations to exact A6 advisory and requires baseline membership in the immutable A1 snapshot.
- Human-reviewed outcomes are descriptive only: improved, unchanged, worsened, mixed or inconclusive.
- Approved crop/variety/historical-stage metric interpretation is required before directional labels; otherwise metric deltas remain neutral and observe-only.
- No causal treatment efficacy, diagnosis confirmation, dosage, automated care task or IoT execution.
- Next gate: schema migration, tenant/RLS constraints, API and integration tests; no runtime activation before exact-head CI and agronomy review.

### A7 Follow-up Runtime — 2026-12-28

- Added migration 0059 for an idempotent, append-only advisory-to-observation follow-up link ledger.
- Added server routes to link and list follow-up observations and to create/list agronomist-reviewed descriptive evaluations.
- Baseline must exist in the exact A1 snapshot; follow-up must be later than advisory creation and baseline.
- Metric comparisons are canonical-unit, neutral measurements tagged `observe_only`; no agronomic direction or causal treatment effect is inferred.
- Integration tests cover A1 baseline linkage, post-advisory observation, follow-up idempotency, metric delta neutrality, evaluation replay and viewer denial.
- Exact-head API, database/RLS and disposable staging checks remain mandatory.

### A8 — Follow-up Evaluation Revision Governance — 2026-12-28

- Closes the A7 contract/implementation gap: one evaluation per advisory/follow-up pair was too restrictive for correction and review over time.
- Migration 0060 adds append-only revision metadata, same-pair supersession FK, consecutive revision enforcement and serialized revision insertion.
- API accepts a correction only when it explicitly supersedes the latest revision and supplies a bounded reason; revision number is server-derived.
- Web panel displays the latest evaluation and retains prior revision history; agronomist-only correction flow.
- Initial evaluation remains revision 1. Corrections create new immutable revisions; historical rows are never updated or deleted.
- Metric changes remain `observe_only`; no causal treatment efficacy inference.
- Exact-head database/RLS, API build/unit, PostgreSQL integration, Browser E2E, Web Application Checks and disposable staging rehearsal are mandatory.

### A9 — Follow-up Evaluation Evidence Provenance — 2026-12-28

- Migration 0061 backfills exact baseline and follow-up observation timestamps for historical A7/A8 evaluations.
- New evaluations persist exact canonical timestamps, explicit evidence schema version and a deterministic SHA-256 fingerprint over the evidence projection.
- API derives all evidence values and timestamps from PostgreSQL; POST, idempotent replay and history expose the same provenance.
- Database trigger independently verifies supplied timestamps against canonical observation rows; legacy rows are explicitly labeled and do not claim an A9 hash.
- Metric comparisons retain source metric record IDs, values, units, explicit missing/incompatible states and observe-only interpretation.
- Exact-head API, PostgreSQL integration, Browser E2E, Web Application Checks, database/RLS and disposable staging rehearsal are mandatory.
- No production migration, deployment, agronomic diagnosis activation or treatment execution is authorized.

### A10 — Plant Analysis Cross-Lifecycle Integrity Audit — 2026-12-28

- Defines and audits the persisted A1→A9 lifecycle chain from immutable evidence snapshot through applicability, run, human review, advisory, follow-up, revision and evidence provenance.
- Adds a read-only database smoke test for lifecycle ledger presence, FORCE RLS, tenant policies, SELECT/INSERT-only runtime grants, validated FK links and enabled immutable/lifecycle triggers.
- Confirms hash identity columns and fail-closed RLS without tenant context.
- Runtime cross-tenant, cross-cycle, wrong-run, wrong-review and replay behavior remains covered by API integration tests; A10 schema smoke does not claim to audit populated tenant data.
- Exact-head API, PostgreSQL integration, Browser E2E, database/RLS, web and disposable staging gates required.
- No production repair, migration, deployment, diagnosis activation or treatment execution is authorized.

### A11 — Plant Analysis Runtime Integrity & Security Audit — 2026-12-28

- Adds adversarial PostgreSQL-backed API integration checks for A7 cross-cycle, cross-run and mismatched tenant/cycle resource bindings.
- Verifies mismatched cycle/run requests return not-found or empty scoped history without disclosing lifecycle records.
- Verifies changed payloads cannot reuse A7 follow-up or evaluation idempotency keys; expected response is HTTP 409.
- Documents runtime acceptance matrix, transaction requirements, A1 snapshot membership and A8 revision serialization.
- No production schema change or endpoint activation; exact-head CI required.

### A12 — A8 Revision Concurrency Guard — 2026-12-28

- Acquires the same transaction-scoped PostgreSQL advisory lock in the API before reading the latest A8 revision, aligning route preflight with the database trigger's final integrity guard.
- Adds a two-connection race test: exactly one concurrent correction may append the next revision; the stale competitor must receive HTTP 409.
- Asserts contiguous revision history and preserved evidence provenance.
- Exact-head API/PostgreSQL integration and staging CI required. No production deployment or migration.

### A13 — Database-Enforced Evidence Hash Integrity — 2026-12-29

- Adds migration `0062` with PostgreSQL canonical UTC timestamp, metric comparison and SHA-256 helper functions.
- Database trigger independently reconstructs A9 metric evidence from canonical observations and rejects mismatched comparison payloads or hashes.
- Freezes referenced observation metric records and baseline/follow-up timestamps after evaluation.
- Adds direct PostgreSQL adversarial tests for forged hashes and evidence mutation.
- Updates API CI, database CI and disposable staging runner to apply migration `0062` and run the A13 smoke test.
- Exact-head CI required; no production deployment or migration.

### A14 — Evidence Integrity Verification Engine — 2026-12-29

- Adds tenant-scoped, read-only endpoint to verify persisted A9 follow-up evaluations against canonical source records.
- Verifies A1 baseline snapshot membership, advisory/run/link relationships, observation chronology and timestamp consistency.
- Reconstructs metric comparison payload from canonical PostgreSQL records and recomputes the SHA-256 fingerprint.
- Exposes explicit verified, integrity mismatch, incomplete provenance, legacy unverifiable and unsupported schema states.
- Adds PostgreSQL integration coverage for a valid end-to-end verification.
- No automatic repair, diagnosis, causal treatment attribution or production mutation.
- Exact-head CI required; no production deployment or merge.

### A15 — Evidence Mutation Concurrency Fence — 2026-12-29

- Updates the observation-metric immutability trigger to lock canonical observation parent rows before metric INSERT/UPDATE/DELETE.
- Uses deterministic tenant/observation lock ordering for metric reassignment.
- Serializes metric writes against the API's baseline/follow-up observation locks used during evidence assembly.
- Adds database smoke coverage and a PostgreSQL integration race probe that verifies the metric writer waits and is rejected after evaluation commit.
- No additional runtime function grants, production migration, or deployment.
- Exact-head CI and owner review required.

### A16 — Plant Analysis Evidence Integrity Monitoring — 2026-12-29

- Adds a bounded tenant-scoped index of recent immutable follow-up evaluations.
- Adds a web monitoring panel to the selected tenant workspace with explicit on-demand A14 verification.
- Shows checked/verified/attention/legacy counts and individual verification check outcomes.
- Does not infer integrity status for unchecked records; A14 remains the authoritative verifier.
- Adds no database migration, grants, automatic repair, background polling, diagnosis or treatment automation.
- Route inventory and authorization matrix updated; exact-head CI and owner review required.

### A17 — Immutable Verification Audit Ledger — 2026-12-29

- Adds migration `0064` for tenant-scoped append-only verification audit events.
- Each event binds the exact immutable evaluation revision, A9 evidence hash/schema, verifier version, check outcomes, actor membership, timestamp and idempotency key.
- PostgreSQL serializes concurrent verification events per evaluation and assigns monotonic verification numbers.
- Database computes a SHA-256 hash chain using the previous event hash; runtime cannot UPDATE/DELETE/TRUNCATE.
- Adds POST to re-run canonical A14 checks and persist the result; GET returns bounded per-evaluation history.
- Adds API tests for verification, idempotent replay, sequential hash chaining and route isolation; schema smoke verifies FORCE RLS and least-privilege grants.
- Exact-head API, database/RLS, web and disposable staging CI required. No production migration, merge or deployment.

### A18 — Verification Audit Chain Integrity & Tamper Detection — 2026-12-29

- Adds migration `0065` with a SECURITY INVOKER read-only PostgreSQL chain checker.
- Recomputes the exact A17 event payload hash for every audit record.
- Checks monotonic sequence, predecessor hash linkage and stored event hash; returns bounded anomaly details.
- Adds exact-object GET API endpoint and no-store response.
- Adds dashboard chain status and manual recheck action.
- Adds PostgreSQL integration tests for intact chain, modified payload, broken predecessor and sequence gap; tamper fixtures run in rollback-only transaction using isolated admin connection.
- Adds migration/RLS/runtime function allowlist and disposable staging parity.
- Diagnosis remains human-governed; A18 reports anomalies and never repairs audit history.

### A19 — Cross-Revision Audit Continuity — 2026-12-29

- Adds migration `0066` with immutable, tenant-scoped revision bridge records.
- On the first A17 audit of a corrected evaluation, a restricted database trigger links the latest audit event of the immediately superseded revision to the first audit event of the new revision.
- The bridge stores both immutable event IDs and hashes and receives its own canonical SHA-256 hash.
- A read-only checker traverses the full A8 supersession lineage, validates adjacent revision numbers, bridge identity/hash, predecessor latest-event semantics and each revision's A18 internal hash chain.
- Adds exact-object GET revision-continuity endpoint and dashboard-ready response contract.
- Integration tests cover two-revision continuity and bridge-hash tampering in a rollback-only transaction.
- No revision can be marked intact merely because a bridge exists; missing audit history is incomplete and any broken bridge/internal chain is tampered.
- Audit records and bridges remain append-only. No AI diagnosis activation, treatment execution, merge, production migration or deployment.

### A20 — Plant Analysis Reproducibility Manifest — 2026-12-29

- Adds a deterministic, read-only manifest endpoint for an immutable analysis run.
- Recomputes the A1 snapshot document digest, A2 result digest, governed rule manifest digest, run input digest and result digest from persisted artifacts.
- Exports bounded references and hashes for the snapshot, run, rule revisions, human reviews, advisories, follow-up evaluation revisions, A17 verification events and A19 revision bridges.
- Includes per-artifact integrity checks, explicit truncation indicators and a manifest SHA-256 digest.
- Tenant authorization and exact cycle/run scoping apply; response is no-store and performs no database writes.
- The current run ledger records engine version but not immutable source commit/build-artifact digest. The manifest therefore reports historical engine replay as blocked; it does not claim exact re-execution.
- No production migration, diagnosis activation, treatment execution, merge or deployment.

### A21 — Engine Build Attestation Registry — 2026-12-29

- Adds migration 0067 with immutable engine build attestation and append-only revocation ledgers.
- Attestation captures source commit/tree, exact artifact SHA-256, dependency-lock SHA-256, runtime-contract SHA-256, canonical attestation digest, detached Ed25519 signature, signer key ID, builder workflow URI and admission-verifier identity.
- Adds a security-barrier runtime projection that excludes revoked builds; application runtime receives SELECT only through this projection.
- Only a NOLOGIN release-operator role may append attestation/revocation records; no UPDATE/DELETE.
- Database stores admitted signature evidence but does not itself verify Ed25519. A trusted release admission workflow must verify signature and GitHub Actions OIDC identity before privileged insertion.
- Exact repository inspection found no committed package lockfile and API CI currently uses npm install without a lockfile. No build attestation can be issued until dependency resolution is pinned.
- Adds migration-order parity and disposable staging smoke coverage for immutability, least privilege and revocation filtering.
- A21 is registry groundwork; no engine-run binding, diagnosis activation, production deployment or merge. A22 must deliver deterministic dependency locking, signed build generation/admission and immutable run binding.

### A22.1 — Deterministic npm dependencies — 2026-12-29

- Audited API and offline-sync package manifests; both use semver ranges and neither had a committed lockfile.
- Added a pinned npm 10.9.4 / Node 22 bootstrap workflow restricted to isolated `feature/plant-analysis-a22-*` branches.
- Added lockfile verifier requiring npm lockfile v3, matching root manifest specifications, canonical npm registry URLs and integrity digests.
- Bootstrap workflow generates both lockfiles with lifecycle scripts disabled, verifies them, proves clean `npm ci` installation, and commits only the two lockfiles.
- A22.1 remains pending until the workflow produces and commits both lockfiles and exact-head CI subsequently passes.
- CI workflows must not switch to `npm ci` before both lockfiles are present and verified.

#### A22.1 execution update

- Bootstrap workflow succeeded with Node.js `v22.24.0` and npm `10.9.4`.
- Committed API and offline-sync npm lockfile v3 files (97 and 5 package entries respectively); both clean `npm ci --ignore-scripts` installs succeeded.
- API build/unit, PostgreSQL integration and Browser Sync E2E workflow installation steps now verify lockfile parity and use `npm ci`.
- Exact-head CI on the workflow migration is the remaining acceptance gate; no production dependency update or deployment.

### A22.2 — Runtime Build Identity Contract — 2026-12-29

- Defines deterministic build-info metadata, canonical runtime contract digest, and deployment-supplied OCI manifest digest.
- Defines comparison against the admitted A21 published attestation projection.
- Analysis capability is fail-closed when build identity is absent, revoked, invalid or mismatched; non-analysis farm workflows remain available.
- Existing runs without artifact identity remain blocked for exact replay; no retroactive provenance is fabricated.
- Documentation-only gate; no runtime behavior, schema, signing key, production attestation or deployment changes.

### A22.3 — Build-info and OCI packaging — 2026-12-29

- Added a committed runtime-contract document and deterministic build-info generator binding source commit/tree, API package identity, API lockfile digest, runtime-contract digest and pinned Node/npm versions.
- Added a multi-stage API Dockerfile with lockfile-driven installs, production-only runtime dependencies, non-root execution and Asia/Jakarta timezone.
- Added an OCI CI workflow that builds locally without publishing and verifies embedded build identity, digest-bound labels, entrypoint and non-root user.
- Exact-head CI pending. The current base image is pinned by exact version tag, not immutable digest; byte-for-byte reproducible OCI output is not claimed. A22.4 must pin the base image digest and capture final OCI manifest digest before signed admission.
- No image publication, signing key, production attestation admission or deployment.

### A22.4 — Signed OCI provenance and trusted admission — 2026-12-29

- Defined separate GitHub OIDC workflow identity validation and Ed25519 artifact signing; OIDC identity is not treated as an artifact signature.
- Defined strict allowlist for repository ID, protected ref, workflow path/SHA, run ID/attempt, source SHA and audience.
- Defined canonical signed document, non-circular digest construction, key custody/rotation, A21 registry mapping and fail-closed admission.
- Requires immutable OCI base-image digest pinning before any signature admission; current A22.3 Dockerfile still uses an exact version tag only.
- Documentation-only. No signing key, external signer, OIDC secret, admission service or database credential provisioned.


### A22.4b.1 — GitHub Actions OIDC identity verifier — 2026-12-29

- Added a reusable verifier using `jose` and GitHub's fixed OIDC JWKS endpoint.
- Cryptographically validates issuer, audience, expiry, token age and RS256 signature before reading claims.
- Enforces exact repository and immutable repository/owner IDs, workflow path and workflow revision SHA, protected branch ref, `push` event, branch ref type, GitHub Environment and source commit SHA.
- Requires OIDC token ID (`jti`), run ID and run attempt; returns normalized builder identity and workflow run URI only after full policy match.
- Added synthetic tests for valid identity, invalid signature, expiry, wrong audience, PR/fork/ref mismatch, workflow/source mismatch, environment mismatch and malformed input.
- This is a reusable verification library only. It does not issue tokens, sign artifacts, provide durable replay protection, access the A21 release-operator role or admit a build.
- No paid service, key, secret, production OIDC credential, registry write, image publication, merge or deployment.
- Next: A22.4b.2 isolated signer design and durable replay ledger, subject to owner approval for key custody.


### A22.4b.2 — Detached Ed25519 attestation core — 2026-12-29

- Added a key-injected signing primitive that consumes only a private Ed25519 `KeyObject`; the code does not generate, read, export, persist or transport key material.
- Validates the already-verified OIDC identity at the signer boundary, including issuer, repository/owner IDs, exact workflow/ref, source commit, push event, environment subject, token ID, run ID/attempt and workflow URI.
- Binds OCI digest and immutable URI to build-info, source tree, lockfile, runtime contract, base-image lock/platform, package identity and toolchain.
- Generates the JCS non-circular attestation SHA-256 and detached Ed25519 signature in the format expected by A21/A22.5.
- Synthetic tests use ephemeral in-memory keys and cover valid signature, source/artifact mismatch, invalid OIDC identity, invalid key type and invalid timestamps.
- This is not a running signer service. Durable OIDC `jti` replay prevention, external key custody, independent OCI artifact verification and A21 release-operator insertion remain pending.
- No paid service, key, secret, production credential, registry write, image publication, merge or deployment.


### A22.4c — Independent admission and replay protection — 2026-12-29

- Added a fail-closed admission orchestrator that verifies GitHub OIDC identity before artifact inspection, requires digest-qualified OCI references, validates embedded build-info/source identity, delegates signing to an isolated signer adapter, and independently verifies the detached Ed25519 signature against the pinned active trust store before persistence.
- Added a PostgreSQL repository adapter that uses one transaction and `SET LOCAL ROLE tsrfarm_release_admission` to insert the A21 attestation and A22.4c replay event atomically; a failure rolls back both writes.
- Added migration 0069 with immutable replay events and unique OIDC `jti`, repository/run/attempt and attestation constraints. The admission role has no revocation authority and no runtime access.
- Added SQL smoke tests for replay uniqueness, runtime isolation and least privilege; added API, database and disposable staging migration-runner parity for migrations 0067–0069.
- Added synthetic tests for invalid OIDC, artifact mismatch, invalid signature, replay conflict, database outage and atomic rollback.
- External OCI registry verifier, isolated signer service, production workload identity, protected GitHub Environment and live integration remain pending. No private key, secret, database login, production registry write, image publication, merge or deployment was provisioned.


A22.4c sequencing note: PR #287 depends on the A21 registry (0067), not on the separate A22.5 runtime run-binding migration 0068 in PR #284. This keeps release admission and runtime enforcement independently reviewable; canonical migration runners in this PR include 0069 only after 0067.

A22.4d test hardening: added deterministic synthetic-key coverage for active/retired key states, explicit historical verification, revoked/unpublished projection absence and trust-store digest tampering. Production key rotation/revocation drills remain pending.


A22.4a base-image provenance: committed the official Node 22.24.0-bookworm-slim OCI index and linux/amd64 child-manifest digests in `release/base-images.lock.json`; both Docker stages are digest-pinned. The build-info generator embeds the base-image lock hash and platform metadata, OCI labels repeat the values, and OCI CI verifies the pinned index and platform manifest against the registry before the image build. Exact-head CI pending; no image publication or deployment.


A22.4a exact-head verification passed at `0b1990428d7426961a0d2465e046e58e4156494d`: live registry index/amd64 child-manifest validation, digest-pinned multi-stage Docker build, generated build-info, runtime lock inclusion and OCI label equality. API, database/RLS and disposable PostgreSQL workflows also passed. Next: implement a real independent OCI registry artifact verifier; external signing remains unconfigured.
