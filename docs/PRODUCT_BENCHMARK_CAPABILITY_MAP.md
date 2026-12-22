# TSRFARM Product Benchmark & Capability Map

Status: Product reference baseline for roadmap refinement  
Date: 2026-12-22  
Scope: benchmark-informed product requirements; not a claim of feature parity.

## 1. Product direction

TSRFARM is a unified farm operations and precision-agriculture platform. It combines field execution, agronomy knowledge, plant-health evidence, environmental telemetry, farm economics and governed analytics under one canonical planting-cycle lifecycle.

The benchmark products inform capability patterns only. TSRFARM must not copy proprietary interfaces, text, datasets, branding, or undocumented product behavior.

## 2. Benchmark-to-capability mapping

| Reference | Capability pattern | TSRFARM capability | Priority |
|---|---|---|---|
| KisanKraft | Equipment access, commodity cultivation guidance, soil-based nutrition | Equipment & Inventory; Agronomy Knowledge; Soil Health & Nutrient Planning | P1/P0 |
| Plantix | Photo symptom intake, disease/pest/nutrient diagnosis, control guidance, history | Plant Health Case; Evidence-backed Diagnosis; Treatment Recommendation; Case History | P0 |
| Smart Agro | Soil/environment sensors, rules, irrigation and automation | IoT Device Registry; Sensor Telemetry; Alert Rules; Irrigation Control | P1 |
| AWS Mertani | Weather station, historical weather, API and mobile monitoring | Weather Station Connector; Weather History; Weather Risk & Forecast | P1 |
| FarmBrite | Farm/crop/livestock operations, team, finance and reports | Farm Operations; Membership/Roles; Ledger; Cycle Reports; Business Intelligence | P0 |

Priority meaning:
- P0: foundational to a credible first production product.
- P1: important capability after canonical operations and data contracts are stable.
- P2: ecosystem/network effect or advanced optimization; defer until there is proven demand.

## 3. Current capability baseline

The following is based on repository implementation evidence and must be revalidated against exact-head CI before release.

| Capability | Existing foundation | Remaining product work |
|---|---|---|
| Farm, plot and planting cycle | Tenant-scoped APIs and web workflows | Lifecycle completeness, validation and usability hardening |
| Care and treatment | Care-task state machine, treatment records and activity history | Recurrence, evidence attachments, agronomy-aware scheduling |
| Harvest and economics | Harvest records, ledger, cycle economics and CSV reports | Cost allocation, unit normalization, sale/inventory workflows |
| Crop knowledge | Offline encyclopedia and reviewed publication model | Variety, stage-specific guide, source-linked recommendations |
| Plant health | Field observations, metrics, media and history | Dedicated case workflow, differential diagnosis, outcome tracking |
| Device management | Tenant device registry and assignment | Telemetry ingestion, device health and sensor calibration |
| Analytics | Tenant analytics API and dashboard workstreams | Metric reconciliation, curated facts, cohort privacy and platform aggregates |
| Equipment marketplace | Not yet established as a production module | Equipment catalog, availability, rental contract, deposit, maintenance and settlement |
| Soil health | Not yet established as a complete workflow | Soil sample, lab results, Soil Health Card, nutrient recommendation and follow-up |
| Weather intelligence | Not yet established as a complete workflow | Station ingestion, weather API, quality checks, alerts and historical context |
| Community | Not yet established | Moderated Q&A, expert identity, evidence-linked answers and abuse controls |

## 4. Canonical plant-health workflow

A Plant Health Case is a durable agronomic record, not a transient AI chat.

1. Create a case linked to tenant, farm, plot and planting cycle.
2. Capture plant/organ, growth stage, observed date, symptoms, severity, narrative and photos.
3. Preserve the original evidence and provenance. Never replace the observation with a model-generated label.
4. Generate candidate causes (pest, pathogen, nutrient, water, weather, mechanical or unknown) with confidence and uncertainty.
5. Request missing evidence or escalation to an agronomist when confidence/risk is inadequate.
6. Publish only approved, crop/stage/region-applicable recommendations with sources, label constraints and safety warnings.
7. Record treatment actually performed as a separate immutable operation with product/active ingredient, dose, unit, method, operator, date, and evidence where available.
8. Re-observe and record outcome. The system must distinguish recommendation, accepted action, actual action and measured outcome.
9. Use reviewed outcomes for evaluation; do not automatically train models on tenant records.

AI is optional decision support. The encyclopedia, observations, case history and manual workflows must continue working without an AI provider.

## 5. Soil health and nutrient planning

Soil Health workflow:
- Sampling plan linked to plot and sampling depth/date.
- Chain of custody and laboratory/source metadata.
- Parameter-specific result, value, unit, method, detection limit and reference range.
- Soil classification and suitability only when the applicable regional standard is recorded.
- Nutrient recommendation linked to crop, stage, target, soil evidence and approved agronomy rules.
- Separate recommended dose from actual application record.
- Follow-up sampling and crop response.

Do not produce a fertilizer prescription from pH alone. Missing values, incompatible units, unknown methods or stale samples must reduce confidence and be visible.

## 6. IoT and weather intelligence

Device and telemetry contract:
- Device identity, tenant/farm/plot assignment, sensor model, firmware, calibration and lifecycle state.
- Measurements with metric code, canonical unit, observed timestamp, received timestamp, quality flag, source/device and idempotency key.
- Validate units, range, timestamp drift, duplicate/replayed messages and device authorization.
- Keep raw observations immutable; derived aggregates are versioned and replayable.
- Alert rules are tenant-scoped, versioned and auditable.
- Actuator commands require authorization, safety interlocks, bounded parameters, expiry, command receipt and explicit control policy. Read-only monitoring comes before automation.

Weather data must retain provider/station identity, forecast-versus-observation distinction, issue time, valid time, location precision, quality and source attribution. Do not present forecast values as measured conditions.

## 7. Equipment and inventory

Build internal equipment management before a public rental marketplace:
1. Equipment catalog and ownership.
2. Availability, location, operating hours and condition.
3. Reservation/rental request and approval.
4. Handover/return inspection, meter readings and damage evidence.
5. Maintenance schedule and downtime.
6. Rental pricing, deposit, invoice and settlement as separate financial records.
7. Marketplace/dealer integration only after fraud, dispute, insurance, payment and legal operations are designed.

Agricultural inputs inventory should track product, batch/lot, expiry, storage conditions, stock movement and links to actual care/treatment events. Inventory consumption must not be inferred solely from recommendations.

## 8. Team, advisory and community

- Tenant membership and least-privilege role model remain the source of authorization.
- Tasks and observations link to responsible membership and audit history.
- Expert answers carry identity, qualification scope, source citations and review status.
- Community content requires moderation, reporting, anti-spam and tenant privacy controls.
- Community advice is not automatically converted into approved agronomy knowledge.

## 9. Recommended delivery order

| Sequence | Work package | Exit gate |
|---|---|---|
| 1 | Close canonical farm/plot/cycle/care/treatment/harvest/economics lifecycle | Exact-head CI, tenant authorization, E2E and cycle reconciliation |
| 2 | Plant Health Case MVP | Photo/evidence retention, case lifecycle, role boundaries, no-AI baseline |
| 3 | Soil Health MVP | Sample provenance, units, lab evidence, reviewed nutrient rules |
| 4 | Analytics BI-1 and canonical data dictionary | KPI reconciliation to source tables and tenant isolation |
| 5 | IoT telemetry read-only | Device auth, idempotency, unit validation, quality and replay |
| 6 | Weather intelligence | Provenance, observed/forecast separation, regional validity |
| 7 | Equipment and inventory operations | Stock/equipment ledger, audit, maintenance and reconciliation |
| 8 | Controlled recommendations and automation | Human approval, safety interlocks, cancellation and audit |
| 9 | Marketplace and community | Operational, legal, payment, moderation and dispute controls |

## 10. Data and security invariants

- PostgreSQL remains the canonical operational source of truth.
- Fastify API remains the business authorization boundary; clients never bypass it.
- Every tenant-owned record is tenant-scoped, with RLS/constraints and route authorization tests.
- Every external sensor, weather, laboratory or AI output carries provenance and quality metadata.
- Original observations, recommendations, performed actions and outcomes remain distinct.
- No cross-tenant raw record access. Platform insights use approved aggregates with minimum cohort thresholds and disclosure controls.
- No autonomous pesticide, fertilizer, irrigation or machinery actuation without a separate reviewed safety policy and explicit approval.
- No paid provider, public marketplace, or production IoT activation without cost, security and operational approval.

## 11. Success measures

- Plant-health case completeness and time to triage.
- Diagnosis agreement against expert-reviewed cases, including uncertainty calibration.
- Recommendation acceptance and documented treatment outcomes.
- Soil sample coverage and nutrient recommendation provenance.
- Sensor data completeness, freshness, calibration status and invalid-reading rate.
- Task completion, harvest reconciliation and cost completeness per cycle.
- Analytics metric reconciliation and zero cross-tenant leakage.
- Offline capture reliability and conflict recovery.
