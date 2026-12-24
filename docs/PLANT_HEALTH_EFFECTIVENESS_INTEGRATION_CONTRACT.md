# Plant Health Effectiveness — Integration Contract and Reconciliation

**Status:** design/audit gate; implementation is intentionally not imported yet.  
**Baseline:** `integration/tsrfarm-growth-monitoring-verify` at `e43a3c73f6d7b43dfa1fbfcbd20ddb211429139b`.  
**Reviewed streams:** PR #40 (case foundation), PR #50 (case-to-execution links), PR #51 (effectiveness follow-ups), and the current full-domain candidate.

## 1. Canonical domain lifecycle

The canonical lifecycle is:

1. Field observation is recorded in `observations`.
2. A `plant_health_case` is opened against the same tenant and planting cycle; its source observation is optional.
3. One or more assessments append evidence and candidate causes. AI-assisted output remains unconfirmed. A confirmed diagnosis requires expert review or laboratory evidence.
4. A case may create one or more `care_tasks`; a performed intervention is recorded in `treatment_records`.
5. A later field observation is recorded in the canonical `observations` table.
6. A `plant_health_followup` links the case, the later observation, and optionally the treatment being evaluated. The outcome is a human-recorded assessment, not a causal proof that the treatment caused the observed change.

Do not create a second observation store. Do not equate a care-task completion outcome with plant-health effectiveness: they are related but distinct domain facts.

## 2. Verified current-candidate state

- The cumulative candidate has `plant_health_cases` and `plant_health_assessments` in migration `0030_plant_health_cases.sql`.
- `apps/api/src/routes/plant-health.ts` currently registers case intake/list and assessment list/create only. It does not yet expose follow-up endpoints.
- The candidate contains care-task outcome evaluation as a separate workflow in `care_task_outcome_evaluations`; this evaluates a completed task against baseline/follow-up observations.
- The candidate's migration directory does not contain `0034_plant_health_execution_links.sql` or `0035_plant_health_effectiveness_followups.sql` under those names.
- PR #50 introduces the required case links on `care_tasks` and `treatment_records`. PR #51 depends on those columns and on a composite unique key for treatment references. Therefore PR #51 cannot be cherry-picked or migrated independently.
- The current candidate has migration numbering through `0049_cime_outbox_dispatcher_fenced.sql`. Reusing PR #50/#51 migration numbers 0034/0035 is unsafe; allocate new sequential IDs after the current canonical migration head and update every migration runner consistently.

## 3. Required migration sequence on the current candidate

### Migration 0050 — normalize execution links

Adapt PR #50's additive schema contract:
- Add nullable `plant_health_case_id` to `care_tasks` and `treatment_records`.
- Add tenant + planting-cycle + case composite foreign keys.
- Add treatment/task case consistency constraint.
- Add the composite unique keys required for downstream references.
- Add partial indexes for case-linked tasks and treatments.
- Preserve all existing unlinked rows and existing task/treatment lifecycle semantics.

### Migration 0051 — append-only effectiveness follow-ups

Adapt PR #51:
- Create `plant_health_followups` with tenant, cycle, case, canonical observation, optional treatment, outcome, post-treatment severity, symptom summary, notes, idempotency hash, actor and timestamp.
- Enable and FORCE RLS with tenant policy.
- Add composite foreign keys for tenant/cycle/case, tenant/cycle/observation, tenant/cycle/treatment/case and actor membership.
- Keep runtime access SELECT/INSERT only; no UPDATE/DELETE.
- Add a uniqueness rule preventing two effectiveness evaluations for the same case + canonical observation, in addition to tenant-scoped client-mutation idempotency.
- Keep treatment optional. When present, it must be the treatment attached to the same case and cycle.

Migration numbers are provisional until the migration manifest is reconciled against every file and runner on the current branch. Do not apply these migrations to production.

## 4. API contract

Case-scoped routes:
- `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups`
- `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups`

Write contract:
- Require `plant_health:write`; read requires `plant_health:read`.
- Require exactly one of an existing `observationId` or a new observation payload.
- New observation and follow-up row must be written in the same tenant transaction.
- Require same tenant, same cycle and same case.
- Follow-up observation must be later than the case's initial observation and, when a treatment is linked, not earlier than `applied_at`.
- Reject follow-ups on resolved/dismissed cases.
- Use a canonical request hash and tenant-scoped mutation ID; replay identical requests, reject key reuse with a different payload.
- Audit only a newly committed follow-up; replay must not create another audit event.
- Return measurement/effectiveness records as reported field evidence. Do not infer causality, prescribe pesticide/fertilizer, or automatically resolve a case.

## 5. Gaps found in the source stream that must be closed before acceptance

1. **Duplicate observation evaluation:** PR #51's unique key covers tenant + mutation ID only. Different mutation IDs can currently create multiple follow-up rows for the same case + observation. Add a unique constraint/index for tenant + case + observation and test the conflict path.
2. **Migration dependency:** PR #51's composite treatment FK depends on PR #50's `treatment_records.plant_health_case_id` and composite unique key. Integrate schema/API dependencies in order.
3. **Migration sequence:** PR #50/#51 use 0034/0035, which are not present in the current candidate under those names; the current candidate has a later CIME migration. Renumber as new migrations and update API, database and staging runners plus migration-order parity test.
4. **Current candidate API drift:** PR #50 modifies `operations.ts` and PR #51 modifies `plant-health.ts`; port only after reviewing the current candidate versions and their idempotency, audit, role and response contracts. Do not overwrite whole files from the source branch.
5. **Concurrency:** case locking and idempotency must protect concurrent writes. Test simultaneous requests with same mutation ID and distinct mutation IDs targeting the same case/observation.
6. **Role/object matrix:** verify all roles against case read/write, task linking, treatment linking, and follow-up write. Tenant filtering alone is insufficient; object/cycle mismatch must fail closed.
7. **Chronology:** validate both supplied and newly created observations in the database transaction, using persisted timestamps; never trust a client-side ordering assertion.

## 6. Acceptance tests required

- New and existing observation paths; exactly-one input rule.
- Follow-up observation after initial case observation.
- Follow-up observation after linked treatment.
- Reject observation from another tenant, cycle or case context.
- Reject treatment from another tenant, cycle or case.
- Reject resolved/dismissed case.
- Same mutation ID + same payload returns replay with no duplicate row/audit.
- Same mutation ID + different payload returns 409.
- Different mutation IDs + same case/observation returns a deterministic conflict.
- Concurrent duplicate writes produce exactly one row.
- Runtime role cannot update/delete follow-up history.
- RLS is enabled and forced; tenant A cannot read tenant B rows.
- All three migration runners apply the same ordered migration set.

## 7. Release boundary

This workstream remains a draft integration candidate. No merge to `main`, production migration, production deployment, HPP activation, or live treatment recommendation is authorized by this document. The next implementation PR must be stacked on the current cumulative candidate, carry the new migration IDs, and pass exact-head API, Web, Database and local PostgreSQL staging workflows.
