# A4 Human Review & Agronomy Governance Contract

**Status:** Draft implementation; exact-head CI, agronomy workflow review and product-owner acceptance remain required.  
**Migration:** `0056_plant_analysis_immutable_human_review_ledger.sql`  
**Review contract:** `plant-analysis-review-v1`

## 1. Purpose and authority boundary

A4 records a qualified human review of one exact immutable A3 analysis run. It does not turn a differential candidate into a confirmed diagnosis, authorize treatment, create a care task, or change canonical plant-health state.

Only an active tenant member whose role is `agronomist` receives `plant_health:review`. Owner/admin privileges do not silently substitute for agronomy qualification. A run creator cannot review their own run (separation of duties), enforced in both API and database trigger.

## 2. Decisions

The reviewer must choose one explicit decision:
- `differential_accepted`: accepts the differential candidate set as a useful evidence-supported shortlist, not as a diagnosis.
- `differential_rejected`: rejects the current differential output.
- `more_evidence_required`: requests additional field/lab/context evidence before a conclusion.
- `escalated_for_expert`: escalates for specialist review.

No `diagnosis_confirmed`, treatment approval, dosage, pesticide recommendation or autonomous action decision exists in this contract.

A `differential_accepted` review must reference at least one candidate code. Candidate codes must exist in the exact run result. Evidence IDs must be present in the selected candidates' evidence-for/evidence-against references. Rationale is mandatory (30–4,000 characters). Arrays are unique and bounded.

## 3. API

Append review:

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews`

Permission: `plant_health:review` (agronomist only). Client body contains only:
- UUID `clientMutationId`
- `decision`
- `rationale`
- `candidateCodes[]`
- `evidenceIds[]`

The server loads the exact run under tenant/cycle identity, verifies selected candidate/evidence IDs against its immutable result document, binds the review to `result_sha256`, and appends one record.

Read review history:

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews`

Permission: `plant_health:read`. Returns at most 25 newest immutable review records.

## 4. Immutable evidence and idempotency

Each review stores tenant/cycle/run identity, exact reviewed result SHA-256, decision, rationale, candidate/evidence references, reviewer membership and role, review contract version, review document, review SHA-256, idempotency key and timestamp.

Same idempotency key and same review payload returns the original review. Same key with a different payload or reviewer returns 409. A new key appends a new review event; prior reviews are never overwritten.

The database trigger verifies:
- Exact run identity and result hash.
- Reviewer membership is currently active and role is agronomist.
- Reviewer membership differs from the run creator membership.
- Review document identity, decision, rationale, candidate/evidence arrays, reviewer and hash agree with relational columns.
- UPDATE and DELETE are prohibited.

Forced tenant RLS, composite tenant/cycle/run/membership foreign keys and runtime SELECT/INSERT-only grants apply.

## 5. Product/UI interpretation

Display the latest review as a human-review event while retaining full review history. Keep run result and human review visibly distinct. A review decision is not a treatment authorization. Additional evidence must be captured as new canonical observations/lab results and a new A1 snapshot/run; do not mutate the reviewed run.

## 6. Release gates

A4 is not a substitute for agronomy content governance. Before production activation:
- Product owner approves the review decision vocabulary and UI.
- Qualified agronomy lead approves reviewer eligibility and operating SOP.
- Reviewer identity and separation-of-duties behavior are accepted.
- Exact-head API, database/RLS, browser E2E and disposable PostgreSQL rehearsal pass.
- Privacy, audit retention, correction/appeal and reviewer conflict-of-interest policy are approved.

No production migration, deployment, merge to main, diagnosis activation or treatment automation is authorized by this PR.
