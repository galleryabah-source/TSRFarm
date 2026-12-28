# A7 — Advisory Follow-up and Outcome Evaluation Contract

**Status:** draft contract; implementation must remain read-only until schema/API gates pass.  
**Version:** `plant-analysis-a7-followup-v1`

## 1. Purpose

A7 closes the evidence loop after an A6 advisory by linking subsequent field observations to the exact advisory and preserving a human-reviewed description of observed change. A7 does not establish that an advisory, treatment, product, irrigation change or other intervention caused the observed outcome.

## 2. Canonical evidence and boundaries

- PostgreSQL remains the source of truth. The exact A3 run, A4 review, A5 validation, A6 advisory and immutable A6 event history are referenced by identifiers and hashes.
- Follow-up evidence must be a canonical `observations` record in the same tenant and planting cycle, with its existing `observation_metrics` records. Do not copy metric values into an advisory outcome table.
- The baseline must be an observation actually included in the immutable A1 evidence snapshot for the referenced A3 run. A caller cannot nominate an arbitrary baseline or submit metric values as trusted evidence.
- Follow-up observation time must be after the advisory's creation time. Future timestamps, invalid chronology, cross-tenant or cross-cycle references fail closed.
- Follow-up records are immutable links; corrections are new observations and/or new review revisions, not updates to historical evidence.
- AI output may suggest missing evidence or summarize records, but cannot create or approve an outcome evaluation.

## 3. Lifecycle

`advisory_created → followup_observation_linked → human_evaluation_recorded`

A follow-up can exist without a completed evaluation. An advisory can have multiple follow-up observations and more than one evaluation over time, but a single observation cannot be linked twice to the same advisory. A withdrawn advisory may retain already recorded observations for audit, clearly marked as post-withdrawal; it must not imply that the advisory was acted upon.

## 4. Outcome vocabulary

Allowed human-reviewed descriptive outcomes:

- `improved`
- `unchanged`
- `worsened`
- `mixed`
- `inconclusive`

These labels describe observed plant condition relative to the selected baseline and the reviewed evidence only. They are not treatment efficacy, causal attribution, diagnosis confirmation, yield prediction or a recommendation.

A reviewer must record:
- baseline and follow-up observation IDs;
- exact metric comparison references drawn from canonical observation metrics;
- the approved metric interpretation version when an interpretation is used;
- an explicit uncertainty note when evidence is incomplete, incomparable, confounded or temporally weak;
- reviewer identity, decision time, client mutation ID and request hash.

When no approved, applicable metric interpretation exists, numeric changes are displayed neutrally with units; the system must not label higher/lower as better/worse. Unit mismatch, missing baseline, stale evidence, changed variety/stage context or conflicting observations produce `inconclusive` or block evaluation.

## 5. API contract

### Link follow-up observation

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followups`

Permission: `plant_health:write`; active owner/admin/farm_manager/agronomist role allowlist.

Body: `clientMutationId`, `observationId`, optional bounded `contextNote`. No user-supplied metric values, diagnosis, treatment, product or dose. Server verifies observation belongs to the same tenant/cycle and is chronologically after advisory creation.

### List follow-up evidence

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followups`

Permission: `plant_health:read`. Bounded, deterministic pagination; returns canonical observation IDs/timestamps/source and metric references, not private media paths.

### Record human evaluation

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations`

Permission: `plant_health:review`; active agronomist only. Body references an existing linked follow-up, an exact A1 baseline observation, a descriptive outcome, summary, uncertainty notes and a client mutation ID. The server resolves all evidence and metric values from PostgreSQL and validates baseline membership in the immutable A1 snapshot.

### Read evaluation history

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations`

Permission: `plant_health:read`. Append-only evaluation history, ordered by evaluated time and stable ID.

## 6. Persistence and security

- Add a nullable `observations.source_plant_analysis_advisory_id` with composite tenant/cycle FK to `plant_analysis_advisories`; preserve existing `source_care_task_id` semantics. An observation may be linked to either or both sources only if the product contract explicitly allows it; otherwise enforce mutual exclusion.
- Add a dedicated immutable follow-up evaluation ledger with composite tenant/cycle/advisory/baseline/follow-up FKs, RLS FORCE, request-hash idempotency, active reviewer membership FK and immutable trigger.
- Runtime grants are SELECT/INSERT only. No UPDATE/DELETE/TRUNCATE.
- All queries execute inside `withTenantContext`; cross-tenant references return 404. Database constraints and triggers independently validate the same tenant/cycle/advisory relationships.
- Event/evaluation insertion is atomic. Duplicate mutation IDs with the same request hash replay; different hashes conflict.
- Private media paths and storage object keys are never returned.

## 7. Metric comparison rules

- Compare only identical canonical metric IDs and compatible units.
- Do not silently convert units unless a reviewed canonical conversion contract exists.
- Keep actual values, units, observed timestamps and provenance.
- Approved interpretation lookup must match crop, variety, historical growth stage, cultivation context and effective date.
- No interpretation means `observe_only`; do not infer a directional outcome.
- Missing or non-comparable metrics remain explicit missing/unknown records; never impute.

## 8. Acceptance gates

1. A1 baseline membership is verified from the immutable run snapshot, not client input.
2. Cross-tenant/cross-cycle baseline, follow-up, advisory and run references are rejected.
3. Observation timestamp must be after advisory creation and cannot be future-dated.
4. Duplicate follow-up links and mutation replay/conflict semantics are deterministic.
5. Agronomist-only evaluation; viewer cannot create or mutate records.
6. Evaluation history is immutable and preserves reviewer, request hash and evidence references.
7. Unapproved metric interpretation never produces favorable/unfavorable direction.
8. Incompatible units, missing evidence, contradictory observations and unreviewed context fail closed.
9. No causal efficacy claim, treatment execution, care-task creation or IoT action.
10. API build/unit, PostgreSQL integration, Browser E2E, migration/RLS, route inventory and disposable staging rehearsal pass on exact head.

## 9. Explicit non-goals

No treatment efficacy scoring, autonomous treatment optimization, pesticide/fertilizer dosage, disease confirmation, yield prediction, automatic task execution or AI-driven publication. Those require separate evidence, agronomy governance and explicit approval.
