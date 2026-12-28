# TSRFARM Plant Analysis Engine — V1 Contract

**Status:** Draft engineering contract; requires product-owner and agronomy-review approval before schema or runtime implementation.  
**Workstream:** Core Agriculture Engine / Plant Doctor  
**Parent baseline:** Plant Health Effectiveness integration candidate (PR #120, head `1166a1810c605dede5a48afac7aaaf9bed00758b`).  
**Canonical principle:** PostgreSQL is the source of truth; the analysis engine is an evidence interpreter, not an autonomous agronomist.

## 1. Product objective

Make plant analysis the central intelligence loop of TSRFARM:

**Observe → Validate → Contextualize → Analyze → Explain → Review → Recommend → Act → Evaluate → Learn**

The engine must turn a grower's field records into an explainable, crop- and stage-aware differential assessment, identify missing evidence, guide the next inspection, and connect reviewed conclusions to care execution and measured outcomes.

A diagnosis is not a photo label. It is a versioned conclusion supported by multiple evidence classes, applicability checks and an auditable review decision.

## 2. Non-negotiable boundaries

1. Core capture, deterministic rules, historical views and reviewed knowledge must operate with AI, internet, weather, GIS tiles, MQTT and IoT disabled.
2. AI is an optional adapter. AI output is an untrusted hypothesis and never becomes an approved claim, confirmed diagnosis or care task by itself.
3. No diagnosis may be labelled confirmed unless an authorized agronomist/expert review or a linked laboratory result supports that transition.
4. Missing context is represented as missing. Never synthesize values, stages, measurements, citations, weather or treatment history.
5. Every candidate must expose the evidence for and against it, applicability, uncertainty, missing evidence, engine/rule versions and source lineage.
6. No chemical product, dose, mixture, application interval, PHI or REI may be generated without current, jurisdiction- and crop-specific R4 regulatory evidence and authorized review.
7. No automatic treatment, irrigation, fertilizer, pesticide or other irreversible operation. Recommendations remain proposals; field execution is a separate user-authorized workflow.
8. Tenant isolation, FORCE RLS, tenant-composite foreign keys, authorization, idempotency and atomic audit behavior apply to every persisted record.
9. Do not alter historical observations or silently backfill a current growth stage into historical records.
10. No merge to `main`, production migration, production deployment, paid AI activation or model-training use of tenant data without explicit approval.

## 3. Evidence contract

The analysis input is a bounded, immutable snapshot assembled from canonical records. It may include:

| Evidence class | Canonical source | Required provenance |
|---|---|---|
| Crop context | crop, variety, planting cycle | crop/taxon ID, variety ID, production system, cycle dates |
| Phenology | observation growth-stage snapshot and cycle events | stage ID/code, effective timestamp, source |
| Symptoms | observation and plant-health case | observed-at, plant part, symptom vocabulary, severity, reporter |
| Images | observation media assets | asset ID, checksum, capture time, media processing/version; never public URL as authority |
| Measurements | observation metrics and crop metric catalog | metric ID, value, canonical unit, method, device/calibration when applicable |
| Soil | cycle/plot-linked laboratory sample and results | sampled-at, depth, method, lab, quality, units |
| Weather | farm-coordinate weather evidence | provider, fetch time, coordinates, timezone, valid time, freshness |
| Field history | care tasks, actual treatments, follow-ups | planned vs actual distinction, applied-at, material, dose as recorded, outcome |
| Local context | locality/elevation/season/production system | source and effective period; absence remains explicit |

The engine must distinguish measured, manually reported, provider-derived, model-inferred and expert-reviewed evidence. Evidence from another tenant, farm, plot, cycle or time window is rejected before analysis.

### Evidence quality

Each evidence item receives a quality state such as `valid`, `stale`, `missing`, `invalid`, `unverified` or `conflicting`. Quality is not a diagnosis score. Invalid or conflicting measurements are excluded from rule evaluation but remain visible in the audit/evidence report.

## 4. Analysis pipeline

### A. Context resolution

Resolve tenant, farm, plot, crop, variety, production system, cycle, recorded growth stage and observation time using authorized PostgreSQL queries. The observation's recorded stage takes precedence; never substitute today's cycle stage for historical context.

### B. Evidence normalization

Normalize symptom terms, plant parts, measurement units and timestamps using versioned dictionaries. Preserve original values and raw source references. Unit conversion must be deterministic and tested; unknown units are not converted.

### C. Applicability filtering

Before candidate generation, filter knowledge/rules by:
- exact crop taxonomy, then explicitly permitted crop-family fallback;
- variety-specific applicability before crop-wide applicability;
- recorded growth stage and stage validity period;
- geography, altitude/climate where relevant, open/protected field and cultivation system;
- observation date, knowledge effective dates and source freshness;
- evidence class, review level and risk class.

A more-specific rule that conflicts with a broader rule is not silently averaged. Unresolved conflicts force an `inconclusive`/abstain result and reviewer escalation.

### D. Differential candidate generation

Use deterministic, versioned rules over the approved evidence set. Candidate categories include pest, pathogen, nutrient disorder, water stress, weather/abiotic stress, mechanical damage and unknown/other.

For each candidate return:
- stable cause code and display label;
- supporting evidence IDs and matched rule IDs;
- contradicting evidence IDs and exclusion reasons;
- applicability match (crop, variety, stage, region, system);
- evidence strength as an ordinal state (`strong`, `moderate`, `weak`, `contradictory`, `insufficient`);
- missing observations/questions that would discriminate candidates;
- safe next inspection or measurement;
- uncertainty and abstention reasons.

Do not expose an uncalibrated numeric score as probability. Numeric confidence is permitted only after a representative expert-labelled evaluation set demonstrates calibration by crop, region, stage and severity. Otherwise confidence remains null or a clearly labelled ordinal evidence-strength state.

### E. Optional AI signals

Image models and language models run behind adapters and can be disabled independently. Their outputs are stored as untrusted signals with provider/model/version, prompt or preprocessing version, input checksums, inference timestamp, structured result and uncertainty. AI signals may suggest candidate labels or questions but cannot override deterministic applicability, approved knowledge, contradictory evidence or reviewer decisions.

### F. Assessment and review

The engine creates a draft differential assessment, not a confirmed diagnosis. An authorized agronomist can accept, reject, amend, request more evidence or mark inconclusive. A laboratory result is linked as evidence, not silently interpreted as a diagnosis.

Review decisions are append-only and audited. Reassessment creates a new version/run; it does not rewrite prior assessments or source observations.

### G. Recommendation proposal

Only after an assessment is reviewed may the system create a separate recommendation proposal. Each proposal contains objective, action class, rationale, evidence/source citations, applicability, uncertainty, contraindications, required PPE/safety checks where relevant, review level and expiry/revalidation condition.

Low-risk scouting and sanitation guidance may be proposed with appropriate evidence. High-risk chemical or regulated-input advice is blocked unless R4 requirements are met. The recommendation never writes a treatment record or care task automatically.

### H. Evaluation and learning loop

Link recommendation → user decision → planned care task → actual treatment/operation → follow-up observation → human-reviewed outcome. Keep planned, performed and measured outcomes distinct. Outcome correlation is not causal proof; do not claim efficacy without an appropriate evaluation design.

## 5. Output contract

A V1 analysis response should expose:

- `analysisRunId`, `caseId`, `cycleId`, `asOf`, `engineVersion`, `ruleSetVersion`;
- `context` and context completeness;
- `evidenceSummary` with included, excluded, stale, missing and conflicting counts;
- `candidateDifferentials[]` with evidence-for/evidence-against, applicability, evidence strength and uncertainty;
- `inspectionQuestions[]` and safe next measurements;
- `recommendationStatus` initially `not_generated` or `review_required`;
- `humanReviewRequired`, review state and audit references;
- `sources[]` with exact claim/source/document-version locators;
- explicit guardrails stating that no diagnosis was confirmed and no operation was executed.

The response must remain useful when no candidate is sufficiently supported: return `insufficient_evidence`, explain why and ask for the highest-value missing observation.

## 6. Knowledge requirements

The existing approved agronomy evidence projection is currently limited to soil and nutrition domains. Plant analysis requires a separately reviewed extension for symptom ontology, pests, pathogens, physiological disorders, abiotic stress and differential-diagnosis claims.

Do not broaden the existing view with a blanket domain change. Define a governed claim taxonomy and risk-aware read projection. Required claim metadata includes crop/taxon, variety scope, growth stage, region, production system, symptom/cause relation, diagnostic discriminator, evidence class, risk class, source locator, validity interval, review level and reviewer decision.

The encyclopedia remains a PostgreSQL-backed product capability and must be searchable without an AI provider. Semantic/vector search is optional and runs only after deterministic crop/variety/stage/region/review filters.

## 7. Proposed module boundaries

- `plant-analysis/context`: authorized context and snapshot assembly.
- `plant-analysis/evidence`: normalization, quality, provenance and temporal relevance.
- `plant-analysis/knowledge`: approved claim retrieval and applicability filtering.
- `plant-analysis/rules`: deterministic rule evaluation and differential generation.
- `plant-analysis/adapters`: optional image/LLM/provider integrations.
- `plant-analysis/review`: human review transitions and audit.
- `plant-analysis/recommendations`: reviewed, risk-gated proposals.
- `plant-analysis/evaluation`: expert-labelled test sets, calibration, drift and outcome measurement.

Keep this within the existing modular monolith initially. Use asynchronous workers only for expensive image/model processing and large knowledge ingestion. No microservice split is required for V1.

## 8. Data design gates — no migration authorized by this document

Before adding schema, audit the existing plant-health, knowledge, media, observation, follow-up and audit tables. The design should support:
- immutable analysis runs and evidence snapshots;
- versioned rule sets and individual rule provenance;
- candidate differential rows and evidence links;
- AI signal provenance separated from rule outputs;
- append-only human review decisions;
- recommendation proposals separated from care tasks/treatment records;
- idempotent enqueue/run semantics and bounded retry;
- retention and tenant-scoped media access.

Prefer additive migrations and composite tenant/cycle/case foreign keys. Runtime roles must receive only the minimum read/insert capability; no runtime access to knowledge curation or publication tables. Every migration must be included in API, Database and staging runners.

## 9. Acceptance test matrix

### Correctness
- same evidence snapshot + same engine/rule version produces deterministic output;
- crop/variety/stage/region/system mismatch excludes inapplicable claims;
- variety-specific approved knowledge takes precedence over crop-wide knowledge;
- historical stage is never replaced by current cycle stage;
- invalid units, stale weather and uncalibrated IoT readings do not masquerade as trusted measurements;
- contradictory evidence and missing context trigger explicit abstention;
- candidate evidence-for and evidence-against links resolve to canonical records.

### Safety
- AI-only candidate cannot become confirmed;
- only authorized agronomist/expert can confirm/review;
- high-risk recommendation is blocked without current R4 evidence;
- no recommendation creates a care task or treatment implicitly;
- disabled AI/weather/IoT/GIS still permits deterministic analysis from stored observations and knowledge;
- no cross-tenant/cross-cycle evidence can enter the snapshot;
- retries and concurrent runs do not duplicate analysis or audit records.

### Quality and operations
- representative Indonesia evaluation set stratified by crop, variety, stage, locality and severity;
- precision/recall and false-negative review by severity;
- abstention rate and expert agreement;
- confidence calibration only where sample size supports it;
- source coverage, outdated claims and conflict rate;
- p50/p95 latency, queue age, provider cost per run and failure/retry rate.

## 10. Delivery sequence

1. **A0 — Contract and inventory:** approve this contract; map existing schema/routes/knowledge claims; identify gaps and duplicated Plant Health UI/API paths.
2. **A1 — Evidence snapshot:** deterministic context/evidence assembler with provenance and completeness; read-only endpoint first.
3. **A2 — Governed knowledge:** extend the approved read projection with plant-health domains and claim taxonomy; seed no unreviewed diagnoses.
4. **A3 — Deterministic differential rules:** versioned rule evaluator, candidate evidence and abstention; no AI dependency.
5. **A4 — Human review workbench:** draft assessment, review, correction, request-evidence and audit.
6. **A5 — Optional AI screening:** image/LLM adapter behind feature flag, quarantined output and cost/usage controls.
7. **A6 — Recommendation proposals:** risk classification, evidence requirements and human approval; no auto-execution.
8. **A7 — Outcome evaluation:** connect reviewed assessment and proposals to treatment/follow-up outcomes; expert-labelled evaluation set and drift monitoring.

Each stage requires exact-head CI, PostgreSQL integration, cross-tenant tests and disposable staging rehearsal. UI/browser UAT is a separate gate.

## 11. Initial pilot scope

Use the roadmap's candidate crops (chili, tomato, rice and maize) for the technical evaluation set. The first real pilot should select a small subset with a local agronomy reviewer and documented production context. Do not imply that the rule set covers all Indonesian crops until coverage is measured.

## 12. Exit criteria for V1

V1 is accepted only when:
- deterministic analysis works with all external AI/weather/IoT/GIS adapters disabled;
- every differential is traceable to canonical evidence and approved knowledge;
- abstention is correct and tested;
- human review and append-only audit are enforced;
- high-risk recommendations are blocked without R4 evidence;
- evaluation set and expert review results are documented;
- all tenant isolation, migration, CI, staging and browser gates pass.

**Current status:** contract drafted only. No diagnosis engine code, schema migration, agronomy rule publication, AI provider, production data or deployment is changed by this document.
