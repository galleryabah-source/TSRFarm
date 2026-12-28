# Plant Analysis A3 — Read-only Runtime Integration Contract

**Status:** Draft engineering contract. No runtime activation is authorized.
**Base:** A3 pure evaluator PR #235.
**Purpose:** Define the safe server-side composition of A1 evidence, A2 governed applicability and A3 deterministic evaluation without changing canonical farm records.

## 1. Runtime boundary

The first integration is a read-only application service and GET endpoint. It must not:
- write observations, health cases, assessments, media, soil results, care tasks, treatment records or inventory;
- create persisted diagnosis/analysis runs or mutate a lifecycle state;
- call AI, weather, GIS, MQTT, IoT, or any external provider;
- confirm a diagnosis, rank causes, prescribe treatment or trigger an operation.

The existing A1 evidence-snapshot and A2 knowledge-match services remain the only sources of evidence and governed claims. A3 must not accept client-supplied evidence, claims, rules, tenant IDs embedded in evidence, or applicability decisions as trusted input.

## 2. Composition sequence

The service must execute in this order:

1. **Authorize request:** authenticate caller, resolve active tenant membership and role using the existing canonical authorization path. Never trust a tenant identifier solely because it appears in the URL.
2. **Resolve cycle:** load the planting cycle through tenant-scoped access. Cross-tenant and nonexistent resources must have indistinguishable not-found behavior.
3. **Build A1 evidence:** call the internal A1 service with the resolved tenant and cycle. Preserve canonical evidence IDs, historical observation growth stages, quality flags, measurement units, observed timestamps and provenance. Never expose private media paths or signed URLs.
4. **Evaluate A2:** call the internal A2 matcher against the same cycle context and explicit `asOfDate`. Preserve exact scope, review level, source claim/revision references, applicability exclusions and conflict state.
5. **Apply mandatory abstention gates:** if A1/A2 context is inconsistent, A2 reports a knowledge conflict, required applicability context is unknown, or the evidence snapshot cannot be bounded and validated, return an explicit abstention. Do not pass conflicted claims into A3 as ordinary rules.
6. **Resolve rule set:** select only a published immutable rule-set version approved for the requested crop/domain and effective on `asOfDate`. The selected rule set must have a verified content hash, reviewer provenance, source references, test-fixture version and risk classification. Draft, withdrawn, expired, superseded or review-pending rules are not executable.
7. **Evaluate:** pass server-derived context, canonical evidence and pre-approved/pre-applicable rules to the pure evaluator. A3 must not re-query data or infer missing context.
8. **Return provenance:** include A1 snapshot hash, A2 result hash/version, rule-set ID/version/hash, evaluator version, explicit `asOfDate`, and stable reason codes. Hashes are computed from canonicalized, sorted semantic inputs; never include secrets or private media URLs.
9. **Audit access:** use the existing security audit mechanism for access and failures if required by the established policy. Do not create a diagnosis record or mutate farm data.

## 3. Endpoint contract

Proposed endpoint:

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/differential?asOfDate=YYYY-MM-DD`

- `asOfDate` is mandatory, calendar-valid ISO date; no implicit wall-clock fallback.
- Response is tenant-scoped and read-only.
- No request body and no client-supplied rules/evidence.
- The route must use the same role policy and tenant resolution as A1/A2. Do not invent broader permissions. The authorization matrix and route inventory must be updated in the same implementation change.
- Response statuses: `differential_available`, `insufficient_evidence`, `conflicted`, `not_applicable`, `no_rules_available`.
- Candidate ordering is deterministic and documented; it is not a confidence ranking.
- Return evidence IDs and short reason codes, not private media locations or arbitrary evidence payloads.

## 4. Fail-closed conditions

Return abstention (without running candidate rules) when any of the following holds:
- tenant, cycle, crop, A1 snapshot or A2 result identity mismatch;
- A2 knowledge conflict or incompatible approved claim revisions;
- required crop, historical stage, region, cultivation system or other declared rule scope is unknown;
- required evidence is stale, invalid, unverified, conflicting or lacks canonical units/method metadata;
- no published rule set is available for the crop/domain/date;
- rule-set content hash, approval state, reviewer identity or effective interval cannot be verified;
- any rule condition/operator is unsupported or malformed.

Do not turn unknown into false. Do not treat missing A2 matches as proof that a cause is absent.

## 5. Rule-set governance prerequisite

PR #235 accepts rule objects as input and explicitly assumes they are already approved and A2-applicable. That assumption is not a runtime security boundary. Before exposing this endpoint, a separate reviewed rule-set storage/governance implementation must provide:
- immutable versions and canonical content hashes;
- published/withdrawn/superseded lifecycle;
- approval records, reviewer role and review timestamp;
- crop/domain scope, jurisdiction and effective interval;
- source claim and revision references linked to the approved A2 projection;
- risk class and R3/R4 review enforcement;
- synthetic and agronomist-reviewed fixtures with expected outputs.

Until this prerequisite exists, the endpoint must return `no_rules_available` or remain unimplemented. It must not use hard-coded illustrative or synthetic test rules in production.

## 6. Security and data-integrity acceptance

- Cross-tenant cycle, snapshot, evidence, claim and rule-set references are rejected.
- Route authorization is tested for every role already allowed by A1/A2 and denied roles; no permission expansion by convenience.
- PostgreSQL RLS remains the final tenant boundary; application filtering is not a substitute.
- Runtime database identity has SELECT-only access to the required approved projections; no direct write grants to A3.
- No private media path, signed URL, secret or cross-tenant identifier leaks through errors or logs.
- Concurrent requests for the same semantic inputs produce identical candidate semantics and stable hashes.
- Invalid dates, malformed rules, unsupported operators and hash mismatches fail closed.
- Tests prove no mutation to canonical farm tables and no dependency on AI/provider availability.
- Browser/API E2E covers authorization, empty evidence, A2 conflict, no rules, valid differential, and deterministic replay.

## 7. Delivery gates

1. Review and approve this integration contract.
2. Implement rule-set governance and immutable published rule selection.
3. Add a server-side composition service that consumes A1/A2 internal services.
4. Add the GET route, route inventory and authorization matrix updates.
5. Add unit, PostgreSQL/RLS, API integration and Browser E2E tests.
6. Run disposable PostgreSQL staging rehearsal at exact head.
7. Obtain qualified agronomy review of real rule fixtures before user-facing activation.

No schema migration, endpoint exposure, persisted analysis run, diagnosis activation, production migration/deployment or merge to `main` is authorized by this document.
