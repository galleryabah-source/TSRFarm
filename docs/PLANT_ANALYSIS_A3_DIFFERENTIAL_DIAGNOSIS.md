# Plant Analysis A3 — Deterministic Differential Diagnosis Contract

**Status:** Draft engineering contract; requires product-owner and qualified agronomy-review approval before runtime rules, schema migration or diagnosis activation.  
**Workstream:** Plant Analysis Engine / A3.  
**Dependencies:** A1 evidence snapshot; A2 governed plant-health projection and exact applicability matcher.  
**Canonical rule:** deterministic rules produce explainable hypotheses, never autonomous confirmed diagnoses.

## 1. Objective and boundary

A3 transforms a bounded, tenant-scoped A1 evidence snapshot and A2-applicable approved claims into a repeatable differential assessment. The same immutable evidence snapshot, A2 result, rule-set version and engine version must produce byte-equivalent semantic output.

A3 is a pure analysis stage:
- It does not write to canonical observations, plant-health cases, assessments, care tasks, treatment records or inventory.
- It does not call AI, weather providers, GIS, MQTT, IoT gateways or external networks.
- It does not infer missing measurements, symptoms, crop stage, treatment history or geography.
- It does not confirm a diagnosis, prescribe a treatment or rank causes using an uncalibrated numeric score.
- It does not execute a recommendation or operation.

A3 returns a draft differential or an explicit abstention. Human review remains a separate lifecycle stage.

## 2. Input contract

A3 accepts references to immutable, bounded inputs:

1. `evidenceSnapshotId` and snapshot hash/version from A1.
2. `applicabilityEvaluationId` or immutable A2 result plus its `asOfDate`.
3. Crop, variety, recorded historical growth stage, production system and locality context actually present in the snapshot.
4. Canonical evidence items with stable IDs and provenance:
   - symptom/case observations and affected plant part;
   - crop metric observations with canonical units and measurement method;
   - soil sample/result records with quality, depth, method and laboratory metadata;
   - recorded field operations, actual treatment records and follow-up observations;
   - media metadata and any separately reviewed media interpretation, if available.
5. Engine version, rule-set ID/version, rule-set effective interval and execution timestamp.

The engine must reject mismatched tenant, cycle, crop or snapshot references before rule evaluation. Evidence IDs are references to canonical records; clients cannot submit arbitrary evidence text as if it were verified.

## 3. Rule-set governance

A rule set is immutable after publication. A change creates a new version with:
- stable `ruleSetCode`, semantic version and content hash;
- crop/domain scope and explicit applicability dimensions;
- author, agronomy reviewer and approval decision;
- effective-from/effective-until dates;
- evidence/source claim IDs and revision IDs;
- risk classification and known limitations;
- test fixtures and expected outputs.

Only published, approved rules whose effective interval includes the A3 `asOfDate` may execute. Draft, withdrawn, expired, superseded or review-pending rules are excluded with reason codes. High-risk diagnostic assertions require the corresponding A2 high-risk R4 governed evidence; A3 cannot lower that gate.

Rules are stored as constrained structured data, not executable JavaScript, SQL fragments, regular expressions supplied by users or dynamically evaluated code. The first implementation should support a small allowlisted operator set.

## 4. Rule structure

A rule contains:
- `ruleId`, `ruleCode`, `ruleVersion`;
- `causeCode` and display label;
- `causeCategory`: pest, pathogen, nutrient, water, weather_abiotic, mechanical, physiological_disorder or unknown;
- exact applicability references: crop, optional variety, historical stage, country/region, cultivation system;
- `requiredEvidence`, `supportingConditions`, `contradictingConditions`, `exclusionConditions`;
- expected evidence classes and quality constraints;
- diagnostic discriminator and missing-evidence questions;
- source claim/revision references, review level, risk class and validity interval.

Allowed first-release operators:
- `exists`: a canonical evidence item of the specified type exists;
- `equals` / `not_equals`: exact enum or canonical identifier comparison;
- `in`: membership in a versioned allowlist;
- `numeric_gte`, `numeric_lte`, `numeric_between`: only after unit normalization to the metric catalog's canonical unit;
- `count_gte`: count distinct qualifying canonical evidence IDs, not duplicated joins;
- `age_days_lte`: freshness check against explicit observation/sample timestamp and `asOfDate`.

No fuzzy text similarity, open-ended natural-language inference, image model score or free-form arithmetic is allowed in A3 V1. Unsupported operators fail closed and make the rule ineligible.

## 5. Three-valued evaluation

Every condition evaluates to one of:
- `true`: required canonical evidence exists, is valid and satisfies the exact condition;
- `false`: valid evidence directly contradicts the condition;
- `unknown`: evidence is missing, stale, invalid, unverified, unit-incompatible or otherwise insufficient.

Unknown is never silently converted to false or true. Each evaluation records the evidence IDs and quality/exclusion reason.

Rule outcomes:
- `supported`: all mandatory requirements pass and at least one discriminating support condition passes;
- `contradicted`: an explicit contradiction/exclusion condition passes;
- `insufficient_evidence`: mandatory evidence is unknown or no discriminating support is available;
- `not_applicable`: crop/stage/variety/region/system/date applicability fails;
- `conflicted`: applicable approved rules or claims provide unresolved incompatible conclusions.

A contradicted rule is not promoted because another weak condition happens to pass. A missing condition cannot be counted as supporting evidence.

## 6. Differential candidate output

Each candidate contains:
- stable `causeCode`, category and label;
- `candidateStatus` and ordinal `evidenceStrength` (strong, moderate, weak, contradictory, insufficient);
- matched rule IDs and rule-set versions;
- `evidenceFor[]`: canonical evidence IDs, condition IDs and short reason codes;
- `evidenceAgainst[]`: canonical evidence IDs, condition IDs and short reason codes;
- `applicability`: matched dimensions, broader-scope dimensions and exclusions;
- `missingEvidence[]`: exact measurement, inspection or history required to discriminate;
- `inspectionQuestions[]`: neutral questions tied to a rule discriminator;
- `uncertaintyReasons[]` and source claim/revision citations.

A3 must not emit numeric probability or rank-order candidates. Sorting, if needed for stable display, uses a documented deterministic order (category then causeCode), never a disguised confidence ranking.

## 7. Conflict and abstention policy

The engine abstains when:
- no candidate has sufficient mandatory evidence;
- evidence quality is invalid, stale or contradictory in a decision-critical dimension;
- two applicable approved rules make incompatible assertions and no approved discriminator resolves them;
- applicable knowledge conflicts are reported by A2;
- crop, historical stage or other required context is unknown;
- rule set is absent, expired, not approved or outside its jurisdiction/scope.

Abstention response:
- `analysisStatus = insufficient_evidence | conflicted | not_applicable | no_rules_available`;
- no confirmed diagnosis;
- explicit abstention reason codes;
- highest-value missing evidence/questions;
- safe next inspection limited to observation/measurement, not treatment.

A3 must preserve candidates and evidence even when it abstains; it must not hide a conflicting or contradicted candidate to create a clean answer.

## 8. Stable reason-code catalog

Initial reason codes:
- `CROP_SCOPE_MISMATCH`
- `VARIETY_CONTEXT_UNKNOWN`, `VARIETY_SCOPE_MISMATCH`
- `HISTORICAL_STAGE_UNKNOWN`, `STAGE_SCOPE_MISMATCH`
- `REGION_CONTEXT_UNKNOWN`, `REGION_SCOPE_MISMATCH`
- `CULTIVATION_CONTEXT_UNKNOWN`, `CULTIVATION_SCOPE_MISMATCH`
- `EVIDENCE_MISSING`, `EVIDENCE_STALE`, `EVIDENCE_INVALID`, `EVIDENCE_UNVERIFIED`
- `UNIT_NOT_CANONICAL`, `MEASUREMENT_METHOD_UNSUPPORTED`
- `RULE_NOT_APPROVED`, `RULE_EXPIRED`, `RULE_SUPERSEDED`
- `KNOWLEDGE_CONFLICT`, `RULE_CONFLICT`
- `NO_DISCRIMINATING_EVIDENCE`, `INSUFFICIENT_EVIDENCE`

Reason codes are stable API contract values; human-readable messages may be localized separately.

## 9. Determinism, audit and safety

- Sort all output arrays by stable IDs/reason codes.
- Do not use wall-clock time implicitly; every temporal check uses explicit `asOfDate`.
- Do not use random IDs, nondeterministic database row order or floating-point scoring.
- Include snapshot hash, A2 result/version hash, engine version, rule-set version and output hash.
- Keep execution read-only for the first A3 runtime slice. Persisted analysis-run lifecycle requires a separately reviewed schema and authorization contract.
- If a future write path is approved, use idempotency key, atomic audit and tenant-composite foreign keys; never overwrite prior runs.
- Logs must not expose private media paths, signed URLs, secrets or cross-tenant evidence.

## 10. Acceptance matrix

### Determinism and correctness
- Same snapshot + same A2 result + same rule set yields identical output.
- Crop, variety, historical stage, region, system and date mismatches exclude a rule with exact reason code.
- Missing evidence produces unknown, not false or inferred evidence.
- Invalid/stale measurements do not satisfy conditions.
- Numeric conditions require canonical units and explicit conversion tests.
- Duplicate joins do not inflate evidence counts.
- Contradictory evidence is retained in `evidenceAgainst`.
- Conflicting rules force abstention unless an approved discriminator resolves them.
- No numeric probability or implicit ranking appears.

### Security and operational boundaries
- Cross-tenant/cycle/crop evidence is rejected.
- Runtime has no write privileges for A3 read-only execution.
- No AI, weather, GIS, MQTT or external service is required.
- No treatment, care task, diagnosis confirmation or canonical mutation occurs.
- API authorization and RLS are tested for all permitted roles and negative cross-tenant probes.

### Agronomy quality
- Every published rule has source citations, review level, effective interval and test fixtures.
- Evaluation set is stratified by crop, variety, stage, locality and severity.
- False negatives for severe pest/pathogen conditions are reviewed by qualified agronomists.
- Abstention rate, candidate coverage and expert agreement are reported separately.
- No clinical/agronomic efficacy claim is made from correlation alone.

## 11. Delivery gates

1. Approve this A3 contract and cause-code taxonomy.
2. Build a reviewed, versioned rule fixture set for a narrow initial crop/domain.
3. Implement pure rule evaluator and exhaustive unit tests; no database writes.
4. Integrate evaluator with immutable A1/A2 results behind a read-only endpoint.
5. Run tenant isolation, API, PostgreSQL and deterministic replay tests.
6. Obtain agronomy review of rule fixtures before enabling user-facing differential output.

No A3 schema migration, diagnosis activation, production deployment or treatment recommendation is authorized by this contract.
