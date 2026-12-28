# A3 Read-Only Runtime Orchestration Contract

**Status:** Draft implementation in feature branch; exact-head CI and security review required.  
**Route:** `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/differential?asOfDate=YYYY-MM-DD`  
**Permission:** `plant_health:read` through the canonical tenant context.  
**Engine pin:** `a3-engine-v1`.

## 1. Composition

The endpoint composes three server-owned stages in one tenant-scoped PostgreSQL REPEATABLE READ transaction:

1. A1: a bounded differential-input projection of canonical observation metrics and structured plant-health-case attributes for the requested cycle; this is not the complete A1 snapshot response.
2. A2: exact applicability matching against `approved_plant_health_evidence`, evaluated separately for each recorded historical observation stage.
3. A3: the pure differential evaluator over only published rule revisions whose engine version, crop, country, effective date and exact A2 source claim/revision pairs are eligible.

The client supplies only the tenant/cycle path and explicit `asOfDate`. It cannot submit evidence, applicability outcomes, rule documents, source claim IDs or engine versions as trusted inputs.

## 2. Evidence included in this first runtime slice

- Observation metric records with canonical metric code, typed value, recorded unit and observation timestamp.
- Structured plant-health-case attributes: severity and affected plant part.
- Stable canonical metric/case-attribute evidence references and quality labels.

Numeric observation metrics are marked valid only when a finite value exists and the recorded unit exactly equals the metric catalog's canonical unit. No implicit unit conversion occurs. Explicit `unknown` case attributes are marked unverified. Free-text symptom summaries, free-text notes, media interpretation, soil laboratory results, weather and GIS are not treated as diagnostic evidence in this slice.

A1 observations, cases, A2 claims, published rule sets and flattened evidence are bounded. If any source exceeds its bound, A3 returns an abstention and does not emit partial candidates.

## 3. Temporal and provenance rules

- `asOfDate` is mandatory, ISO calendar date validated, and passed explicitly to A2/A3.
- Historical stage comes only from `observations.growth_stage_id`; mutable current cycle stage is never substituted.
- Published rules must match the runtime engine version and requested effective interval.
- Every rule source claim must resolve to an exact source-manifest claim/revision pair and an A2-applicable claim/revision pair for that historical stage; at least one matched source must have the `supports` relationship.
- A2 knowledge conflicts force A3 abstention for that stage.
- Stable SHA-256 fingerprints cover the normalized A1 differential-input projection, A2 results and final evaluation inputs/outputs. The assembler is versioned as `a1-differential-input-v1` to distinguish it from the broader A1 snapshot endpoint.

**Important persistence boundary:** The broader A1 endpoint currently assembles a read-only response and does not persist an immutable evidence snapshot entity. This A3 route currently reads a bounded projection of the same canonical sources rather than calling or persisting the full A1 response. The A3 endpoint therefore reports `request_time_fingerprint_not_persisted`. This fingerprint is a deterministic content identifier for the request-time input, not a durable snapshot ID, audit record or immutable database artifact. Persisted snapshot/run lifecycle requires a separately reviewed schema and retention policy.

## 4. Fail-closed behavior

- Cross-tenant or unknown cycle: canonical tenant context and tenant predicate; unknown cycle returns 404.
- Invalid date: 400.
- No published engine-compatible rules: `no_rules_available`.
- A2 conflict: `conflicted` with `KNOWLEDGE_CONFLICT`.
- Missing applicable A2 source lineage: no rule is evaluated.
- Malformed rule document/source manifest: `insufficient_evidence`; no partial rule set is evaluated.
- Truncated input: `insufficient_evidence` with `INPUT_TRUNCATED`; no partial candidates are returned.
- Missing, stale, invalid, unverified or incompatible evidence remains unknown in the evaluator.

## 5. Output

The response includes a per-historical-stage A2 coverage summary and A3 result, engine/rule-set versions, A1/A2/evaluation fingerprints, bounded-input quality counters and explicit limitations. Candidate output remains a draft differential with evidence-for/evidence-against IDs and reason codes.

The endpoint never confirms a diagnosis, produces calibrated probability, ranks causes by confidence, creates treatment recommendations, writes canonical records, invokes AI or calls external services.

## 6. Security and acceptance

- Reuse `withTenantContext` and `plant_health:read`; no alternate authentication path.
- All tenant-owned reads use the checked-out transaction client, tenant ID and cycle ID.
- Global published rule projection is read-only; no governance-table reads or writes are granted to `app_runtime`.
- Exact route registration is checked by `route-inventory.test.ts`.
- Integration acceptance covers cross-tenant 404, no-rule abstention, invalid date and fingerprint format.
- Adapter unit tests reject unknown operators, malformed operands, crop-scope mismatch and source-manifest mismatch.
- Exact-head API build/unit, PostgreSQL integration, browser sync E2E, database/RLS and disposable PostgreSQL rehearsal are required before acceptance.

No production rule content is seeded. Qualified agronomy review remains a separate gate before user-facing diagnostic rules are published.
