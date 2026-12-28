# A6 Advisory & Treatment Safety Contract

**Contract:** `plant-analysis-a6-advisory-safety-v1`  
**Status:** Draft contract; no advisory runtime, treatment recommendation or execution is activated.  
**Dependencies:** A1 immutable evidence, A2 governed knowledge, A3 differential engine, A4 human review, A5 evidence provenance validation.

## 1. Purpose and non-equivalence

A6 defines a strict boundary between:
1. A3 differential candidate output.
2. A4 human review of that exact immutable run.
3. An advisory record describing possible next steps.
4. A separately authorized care/treatment plan.
5. Actual execution and follow-up outcome.

These are different business objects and lifecycle states. A candidate, accepted differential, advisory, care task, treatment record and observed outcome must never be treated as interchangeable.

A4 `differential_accepted` means the candidate set is accepted as a useful shortlist only. It does not confirm diagnosis and does not approve treatment.

## 2. Advisory eligibility

An advisory may be drafted only when all of the following are true:
- The analysis run is immutable, tenant/cycle scoped and has a valid result hash.
- A5 evidence validation is present and valid.
- A4 has a qualifying human review event for the exact result hash.
- The review decision permits further advisory consideration; `differential_rejected`, `more_evidence_required` and `escalated_for_expert` do not permit a treatment advisory.
- Candidate and evidence references resolve to that exact run.
- The advisory cites approved, published, current knowledge sources and exact claim/revision identifiers.
- Applicability context (crop, variety, historical growth stage, geography, cultivation system and any required soil/climate context) is known to the degree required by each source.
- No unresolved knowledge conflict, contradictory evidence, stale critical evidence or missing mandatory context remains.

If any prerequisite is not met, the system must abstain and provide stable reason codes. It must not infer a missing review or treat a user-supplied flag as approval.

## 3. Advisory classes

A6 distinguishes:
- `observe_and_record`: non-intervention monitoring or additional evidence collection.
- `diagnostic_sampling`: request for qualified sampling or laboratory testing; no claim that the test is legally or technically sufficient without domain review.
- `cultural_practice_review`: prompts to assess non-chemical practices with local agronomy validation.
- `input_use_consideration`: controlled advisory category for fertilizer, pesticide, biological input or other product use; disabled until crop/region-specific evidence and regulatory review are approved.
- `urgent_escalation`: direct the user to qualified agronomist, laboratory or competent authority; no automated intervention.

The initial runtime scope, if later approved, is limited to `observe_and_record`, `diagnostic_sampling` and `urgent_escalation`. Input-use advice is explicitly disabled.

## 4. Risk classes and controls

- **R0 — Informational:** explain evidence, uncertainty and data gaps. No field action.
- **R1 — Low-risk observation:** monitor, photograph, measure or record. Human confirmation of the plan is required.
- **R2 — Context-sensitive agronomic practice:** disabled in the initial A6 runtime. Requires qualified agronomist review and locally approved evidence.
- **R3 — Regulated/high-impact input or irreversible action:** prohibited in A6 initial scope. Requires separate regulatory, product, agronomy and operational governance; never auto-execute.
- **R4 — Emergency, quarantine, human/animal/food/environmental safety:** stop automated recommendations and escalate to the competent authority or qualified specialist. Do not provide a substitute for official instructions.

A higher risk class always overrides a lower class. Unknown risk is treated as R3, not R0.

## 5. Prohibited actions

A6 must not:
- Recommend pesticide active ingredients, brand names, formulations, concentrations, dose, mixing, frequency, pre-harvest interval or application instructions.
- Recommend fertilizer or other input dosage, rate, timing or mixing.
- Recommend medication, biological control release, disposal, burning, quarantine movement or other regulated/irreversible actions.
- Create or execute treatment records, purchase orders, care tasks or irrigation/IoT commands.
- Turn model/rule confidence into a probability or assert causality/effectiveness without validated evidence.
- Claim legal compliance or replace label, local regulation, official plant-protection authority or licensed professional guidance.
- Use AI-generated content as approved agronomic evidence.

## 6. Human authorization

Any future R1 advisory requires explicit confirmation by an authorized tenant user before creating a monitoring task. R2 requires qualified agronomist approval plus separate user confirmation. R3 and R4 are not executable through A6.

Authorization must bind to:
- Exact advisory ID and content hash.
- Exact analysis run/result hash and A4 review ID/hash.
- Tenant, farm, plot, crop, variety and applicable growth stage.
- Actor membership, role, timestamp, decision and rationale.
- Policy version and cited source claim/revision IDs.

Authorization is not a blanket permission. Any material content, evidence, context or policy change invalidates prior authorization and requires a new advisory and approval.

## 7. Lifecycle and immutable records

Proposed lifecycle:
`draft` → `awaiting_review` → `approved_for_monitoring` → `acknowledged` → `completed` or `withdrawn`.

Alternative terminal states include `rejected`, `expired` and `superseded`. Only R0/R1 advisory classes may progress in the initial scope. No state transition itself executes a treatment.

Every advisory revision is immutable and content-hash bound. Corrections append a new revision; they never rewrite a previously reviewed advisory. Every decision and transition is audited. A new A1 snapshot/A3 run does not silently rewrite an earlier advisory.

## 8. Monitoring and outcome evaluation

A monitoring advisory may request a future observation with explicit observation window and measurements. A follow-up outcome is a new canonical observation linked to the relevant advisory where schema support exists. Do not infer treatment efficacy from temporal association. Report outcomes descriptively and preserve confounders, weather/context changes and missing data.

## 9. API and database design requirements

Before runtime implementation:
- Define normalized advisory, revision, approval and event tables with tenant-composite foreign keys and forced RLS.
- Use immutable append-only revisions/events and hash-bound approval.
- Enforce server-side A5 and A4 prerequisites by loading canonical run/review records; never trust client-provided hashes or eligibility flags.
- Separate author, agronomist reviewer, tenant acknowledger and executor capabilities.
- Add explicit allowlists for advisory classes and risk levels; unknown values fail closed.
- Apply bounded payloads, idempotency, transactional writes, unique constraints and audit events.
- No direct database grant to client roles; runtime uses least-privilege API access.
- Do not add execution adapters for pesticide, fertilizer, irrigation, IoT, procurement or third-party control in A6.

## 10. Release gates

A6 implementation may proceed only after:
1. A5 exact-head CI is green.
2. Product owner approves the advisory lifecycle and UI interpretation.
3. Qualified agronomy lead approves R0/R1 scope and local evidence requirements.
4. Legal/regulatory review approves any future input-use scope; until then it remains disabled.
5. Tenant RLS, role separation, immutability, idempotency, audit and fail-closed integration tests pass.
6. User explicitly approves production migration/deployment.

This contract authorizes design and isolated implementation only. It does not authorize diagnosis activation, input-use recommendations, treatment, procurement or field execution.

## 11. A6 policy engine implementation slice

The first runtime-independent implementation slice is `apps/api/src/plant-analysis/advisory-policy.ts`. It is a pure deterministic gate, not an advisory endpoint or persistence layer.

It requires:
- A syntactically valid immutable A3 result SHA-256.
- A5 contract `a5-evidence-validation-v1` with `valid=true`.
- An A4 review bound to the exact A3 result hash and carrying a valid review SHA-256.
- A permitted A4 decision and candidate/evidence references belonging to the exact run.
- A known risk class and an action from the closed allowlist.

R0 permits evidence explanation only. R1 permits observation, measurement or expert/lab review requests. R2/R3 remain disabled. R4 permits competent-authority escalation only after an escalated A4 review. Unknown risk fails closed. Contradicted candidates cannot pass the advisory gate; conflicted candidates are restricted to expert/authority escalation.

The evaluator returns stable issue codes and does not write data, generate advice, schedule tasks, execute treatment or call external services. Unit tests cover the allowlist, exact hash binding, A5 prerequisite, candidate/evidence membership, risk denial and escalation paths.

The next implementation slice must add the immutable PostgreSQL advisory/revision/approval ledger and a tenant-scoped API that loads canonical A3/A4 records server-side before calling this gate. Client-supplied eligibility flags or hashes must never be trusted.

## 12. A6 immutable ledger schema slice

Migration `0057_plant_analysis_immutable_advisory_ledger.sql` introduces:
- Tenant-scoped immutable advisory records bound by composite foreign keys to one exact A3 run and A4 review.
- Database trigger checks for exact run hash, successful A5 validation, A4 review/run/hash alignment, allowed decision/risk/action combinations and active agronomist authorship.
- Candidate and evidence references constrained to the human-reviewed reference sets.
- Initial R0/R1/R4-only persistence; R2/R3 cannot be stored.
- Separate append-only lifecycle event table with actor membership checks, event identity hash fields, event-type uniqueness and transition-order guards.
- Forced RLS and SELECT/INSERT-only runtime grants.

This is a schema foundation. No API endpoint or event projection is activated by this migration alone. API integration must append the initial `created` event in the same transaction as advisory creation, and all later event transitions must be tested under the restricted runtime identity.
