# Plant Analysis Engine — A0 Inventory and A1 Evidence Snapshot Design

**Status:** Engineering audit and implementation contract; runtime endpoint and schema changes are not included in this document.  
**Parent:** PR #228 / `docs/PLANT_ANALYSIS_ENGINE_V1.md`.  
**Baseline commit:** `2473b55c96167919aa6c26983fc2a6e315836032`.

## 1. Executive result

The repository already has the canonical records needed to build an evidence-first engine: planting cycles, observations, metric readings, historical growth-stage snapshots, observation media metadata, plant-health cases/assessments, soil samples/results, treatment links, follow-up evaluations and curated knowledge with source/revision/review lineage.

The main gap is not absence of all data. It is the absence of one deterministic, bounded, tenant-authorized evidence snapshot contract that brings those records together while preserving temporal context, provenance, applicability and explicit missing/conflicting states.

The existing decision-support evidence endpoint is a useful read-only precedent, but it is not the A1 engine:
- it aggregates cases, soil samples, approved knowledge and weather for a cycle;
- it obtains weather through a live Open-Meteo adapter, so it is not an offline/deterministic evidence boundary;
- its approved knowledge query filters by crop ID, but does not apply variety, historical stage, region and cultivation-system matching to each claim;
- it does not produce a complete observation/metric/media evidence manifest or evidence quality ledger;
- its response explicitly does not generate a diagnosis or recommendation.

A1 must be a separate, read-only, tenant-scoped evidence assembler. It must not call AI, external weather providers, GIS tile services or IoT brokers.

## 2. Existing schema inventory

| Domain | Existing canonical objects | Verified capability | A1 limitation / gap |
|---|---|---|---|
| Crop taxonomy | `crops`, `crop_varieties`, `growth_stages`, `crop_metrics` | Crop, variety, stage and metric catalog | No universal agronomic meaning may be inferred from catalog labels alone |
| Cycle context | `planting_cycles`, `farms`, `plots`, lifecycle events | Tenant-owned cycle, plot and farm relationship | Historical context must be derived at observation time, not from mutable current cycle fields |
| Field observations | `observations`, `observation_metrics` | Timestamped observation, source and typed metric values | Metric unit is stored per observation; normalization and calibration evidence are not yet a unified contract |
| Historical phenology | migration 0043 adds `observations.crop_id` and `observations.growth_stage_id` | Historical stage snapshot, with legacy NULL retained | Missing stage must remain unknown; never backfill from current stage |
| Images | `observation_media_assets` | Private-storage metadata, tenant/cycle/observation FK, content type, size and storage path | The inspected migration does not establish a media checksum, original capture timestamp, EXIF provenance or image-analysis run linkage |
| Plant-health cases | `plant_health_cases` | Severity, affected plant part, symptom narrative, source observation and status | Symptom ontology and structured symptom attributes need governed expansion |
| Assessments | `plant_health_assessments` | Differential/confirmed/inconclusive, method, candidate JSON, evidence summary, confidence and review metadata | Candidate evidence links are not normalized into supporting/contradicting evidence rows; numeric confidence is not proof of calibration |
| Soil | `soil_samples`, `soil_test_results` | Plot/cycle-linked lab sample, depth, method, units, quality and provenance | Reference values must not be treated as universal thresholds; laboratory and sampling context must travel with values |
| Execution/outcomes | treatment/care-task case links and `plant_health_followups` | Links cases to field execution and append-only follow-up outcomes | Outcome association is not causal proof of treatment efficacy |
| Knowledge | `knowledge_sources`, documents/versions, topics, claims, claim sources, revisions, reviews, ingestion runs | Source lineage, checksum, claim applicability, review workflow and revision lifecycle | Production approved view is currently limited to soil/nutrition domains and lacks a plant-health-specific projection |
| Metric interpretation | `crop_metric_interpretations` | Versioned crop/variety/stage interpretation; unreviewed defaults to observe-only | Must not be conflated with differential diagnosis or general model confidence |
| Weather/GIS | Existing weather integration and GIS context workstreams | Farm location and provider context are available in separate slices | A1 core must not require live provider calls or map tiles; only stored, timestamped evidence may be optionally attached |

### Existing API surface inspected

- Plant-health case create/list and assessment read/write/status/follow-up operations: `apps/api/src/routes/plant-health.ts`.
- Soil sample and result operations: `apps/api/src/routes/soil-health.ts`.
- Cycle decision-support evidence: `apps/api/src/routes/decision-support-evidence.ts`.
- Route registration is centralized in `apps/api/src/app.ts`.

These existing APIs remain canonical writers. A1 is a read-only composition layer and must not create duplicate observations, cases, assessments, soil results or treatment records.

## 3. Security and data-integrity constraints

1. Every query must execute within the authenticated tenant transaction and RLS context. Never accept a tenant ID from a body as authority.
2. The cycle must be resolved through tenant-scoped joins across cycle → plot → farm. A supplied observation/case/media ID must be checked against the same tenant and cycle.
3. Use bounded query limits and deterministic ordering. No unbounded media listing, JSON aggregation or historical scan.
4. Do not bypass RLS using a privileged connection or owner role.
5. Do not expose private storage paths as public URLs. Return opaque asset IDs and authorized media access metadata only.
6. No mutation, audit event, assessment creation or recommendation creation occurs in the A1 GET/read-only path.
7. Missing context, invalid values, stale data and conflicting values must be returned as explicit quality states, not silently dropped or replaced.
8. A1 must not call Open-Meteo or any other network provider. Provider-derived weather can be attached only from a persisted, provenance-bearing snapshot and remains optional.
9. AI inference, image processing, embedding retrieval and vector ranking are outside A1.
10. Cross-tenant and cross-cycle data must be rejected even if a caller supplies a valid UUID.

## 4. A1 read-only endpoint contract

**Proposed route:**  
`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshot`

The route is a read-only projection over canonical records. It does not persist an analysis run in the first iteration.

### Required response sections

- `snapshot`: cycle ID, snapshot timestamp, observation window, schema/assembler version.
- `context`: crop/taxon, variety, planting date, cultivation method, plot/farm locality where available, recorded stage only when sourced from the relevant observation.
- `observations[]`: observation ID/time/source, summary, notes, crop ID, recorded growth-stage ID, metric values with original unit and catalog unit/method.
- `media[]`: opaque media asset ID, linked observation ID, content type, byte size and upload timestamp; no public storage URL.
- `plantHealthCases[]`: case ID/status/severity/affected part/first-observed timestamp and latest assessment summary, explicitly labelled as user/AI/expert/lab-originated.
- `soilEvidence[]`: sample date/depth/method/status and result values, units, analytical method, quality and provenance, subject to authorization.
- `executionHistory[]`: linked care/treatment records and follow-up outcomes with planned-vs-performed distinction.
- `knowledgeAvailability`: availability counts and missing applicability dimensions; do not yet return broad claims as if matched to this plant.
- `qualityLedger`: included, missing, stale, invalid, unverified and conflicting evidence counts, with item-level reasons.
- `limitations[]`: explicit statements such as no recorded stage, no soil sample, no media, no current approved plant-health claim or no persisted weather snapshot.

### Temporal and applicability rules

- The snapshot is assembled as-of a server timestamp, but each evidence item retains its own observed, sampled, reported, applied or reviewed timestamp.
- For historical analysis, use `observations.growth_stage_id`; do not substitute `planting_cycles.current_stage_id`.
- A claim is eligible only after exact applicability checks: crop, variety, stage, geography, cultivation system, effective dates, review decision, source status and risk review.
- Until the plant-health knowledge projection is implemented, the endpoint must report plant-health knowledge as unavailable/not-yet-covered rather than silently widening `approved_agronomy_evidence`.
- Unit conversion must use an explicit, versioned conversion registry. Unknown or ambiguous units remain unnormalized.
- Weather and sensor evidence are optional. Freshness and calibration are explicit metadata, never inferred from a raw numeric value.

## 5. Known design risks to close before runtime implementation

| Risk | Required resolution |
|---|---|
| Existing decision-support view exposes soil/nutrition claims only | Build a separate governed plant-health read projection; do not weaken the current view's filters |
| Claim schema is global/platform-curated | Preserve platform curation boundary; no tenant runtime writes to knowledge tables |
| Assessment candidate causes are JSONB | Define stable cause codes and normalized evidence references in the analysis-run design |
| Confidence field exists without calibration metadata | Treat as nullable/un-calibrated until evaluation demonstrates calibration |
| Media table is metadata-only | Define secure media access and checksum/capture provenance before AI image inference |
| Weather route uses live provider adapter | A1 must be provider-independent; later attach durable snapshots only |
| Soil references may be laboratory-specific | Carry method, units, sample depth and provenance with every value |
| Historical stages may be absent for legacy observations | Preserve NULL and return a completeness warning |

## 6. A1 implementation sequence

1. Add route module and register it in `apps/api/src/app.ts`.
2. Resolve authorized cycle context in one tenant transaction.
3. Query observations and metrics with composite tenant/cycle joins and bounded ordering.
4. Query media only through tenant/cycle/observation linkage; never expose storage paths.
5. Query cases, latest assessment, soil, execution and follow-up evidence in separately bounded queries.
6. Attach only persisted weather/sensor evidence when available; no external calls.
7. Produce deterministic quality ledger and explicit limitations.
8. Add API integration tests for tenant isolation, cross-cycle IDs, historical stage NULL, empty evidence, stale/unverified values, private media metadata and no side effects.
9. Add exact-head API, Database and disposable PostgreSQL staging CI; browser contract/UAT follows separately.

## 7. Explicit non-goals

A1 does not diagnose a plant, rank causes, calculate a probability, prescribe a treatment, create a care task, call AI, call weather APIs, access map tiles, read IoT brokers, publish knowledge or write a durable analysis run. Those belong to later governed stages.

**Current A1 status:** inventory and implementation contract complete; runtime endpoint not yet implemented or accepted.
