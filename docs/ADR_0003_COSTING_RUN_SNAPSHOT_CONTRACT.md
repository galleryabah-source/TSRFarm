# ADR-0003 — Costing Run Snapshot and Reproducibility Contract

- **Status:** Proposed technical contract — NOT APPROVED for calculation or publication
- **Date:** 2026-12-24
- **Scope:** Snapshot identity, source provenance, idempotency and reproducibility for future costing runs
- **Depends on:** ADR-0002, HPP Engine Activation Gate, costing policy registry and append-only decision evidence
- **Non-goal:** This ADR does not approve accounting allocation rules or enable HPP.

## 1. Problem statement

The current TSRFARM engine can report ledger-backed cycle profitability and trace selected costs to operational sources. It must not turn those totals into unit HPP until an approved accounting policy and a reproducible run mechanism exist.

A future costing run must answer, without relying on mutable UI state:

1. Which tenant, planting cycle, period, currency and exact policy version were in scope?
2. Which ledger and operational records were read?
3. Which denominator values and units were used, and where did they originate?
4. Which calculation implementation version produced the result?
5. Can the exact input set and output be independently verified later?
6. Was the run repeated with the same idempotency key and identical request, or was the key reused for different inputs?

A timestamp or a total alone is not sufficient evidence of reproducibility.

## 2. Proposed design principles

1. **Canonical source of truth:** farm ledger entries remain authoritative for financial amounts. Operational records are provenance and denominator evidence; they do not create financial amounts by themselves.
2. **Exact policy identity:** every run references one immutable tenant-owned policy version. A policy code without its version is insufficient.
3. **Explicit scope:** one run is scoped to one tenant, one planting cycle, one bounded reporting period and one currency. Cross-currency aggregation is prohibited.
4. **Immutable source manifest:** the run records exact source identifiers and a deterministic digest of the canonical manifest. A later source change creates a different source set and therefore a different run identity.
5. **Denominator provenance:** every denominator records its source record IDs, captured value, unit and snapshot time. Missing, zero, incompatible or unverified denominators remain blockers; they are never silently substituted.
6. **Versioned calculation:** every run records a calculation implementation/version identifier. A code change that can change results must use a new version.
7. **Deterministic output:** ordering, decimal precision, rounding and residual treatment must be specified by an approved policy before calculation is enabled.
8. **Fail closed:** missing access, incomplete evidence, unknown source types, unsupported units or failed reconciliation block the run or publication.
9. **No ledger mutation:** costing is a derived record. It never edits, deletes or backfills canonical ledger entries.
10. **No hidden inference:** text similarity, estimated labor, guessed depreciation, assumed overhead and implicit unit conversion are not valid source evidence.

## 3. Proposed logical data contract

This is a logical contract for review, not a migration specification. Names and physical types may change after schema review.

### 3.1 Costing run header

| Field | Meaning | Contract |
|---|---|---|
| `id` | Run identity | Server-generated immutable UUID |
| `tenant_id` | Tenant boundary | Required; enforced by RLS and composite foreign keys |
| `planting_cycle_id` | Production scope | Exactly one tenant-owned cycle |
| `policy_id` + `policy_version` | Policy identity | Exact approved registry version; never resolve “latest” implicitly |
| `period_start`, `period_end` | Reporting window | Explicit inclusive/exclusive boundary semantics to be approved |
| `currency` | Monetary unit | One ISO 4217 currency per run |
| `calculation_version` | Algorithm identity | Immutable version or build identifier |
| `source_manifest_digest` | Input identity | SHA-256 of canonical, deterministically ordered manifest |
| `request_fingerprint` | Request identity | Hash of normalized scope and caller-selected run options |
| `idempotency_key` | Retry identity | Tenant-scoped; same key + same fingerprint returns the same run |
| `status` | Lifecycle state | Server-controlled state machine; clients cannot set it |
| `created_by_membership_id` | Actor | Derived from authenticated tenant membership |
| `created_at` | Audit time | Server timestamp |
| `published_by_membership_id`, `published_at` | Publication evidence | Null until separately authorized publication |

The database must reject reuse of the same tenant-scoped idempotency key with a different request fingerprint. A changed source manifest must never be hidden behind an old idempotency key.

### 3.2 Source manifest

Each run has an immutable, deterministically ordered manifest. A manifest item identifies:

- source family and canonical table/entity type;
- exact source record UUID and tenant identity;
- source role in the run (financial source, operational lineage, output or denominator);
- source revision/version where the source model provides one;
- relevant canonical amount, currency, quantity or unit snapshot where needed for replay;
- source record timestamp and snapshot timestamp;
- explicit inclusion/exclusion classification and stable reason code.

The manifest must not store arbitrary client-provided SQL, executable expressions or unrestricted external URLs. Source references must resolve through server-owned allowlisted source adapters.

A ledger entry may be represented only once in a run's financial source set. Duplicate source IDs, tenant mismatch, missing referenced records or unsupported source types block finalization.

### 3.3 Denominator snapshot

A denominator snapshot records the exact measurement used by a future approved rule:

- policy rule identity and allocation method;
- denominator source family and exact source record IDs;
- numeric value in a lossless decimal representation;
- unit code and unit provenance;
- capture timestamp and source revision;
- validation result and stable blocker code when invalid.

The snapshot must preserve incompatible units as separate groups. Unit conversion requires a separately governed, versioned conversion contract. No conversion is implied by matching labels or similar names.

### 3.4 Result and reconciliation records

A future result must keep separate, per currency:

- eligible cost;
- directly assigned cost;
- allocated cost;
- unallocated cost;
- excluded cost;
- reconciliation difference and tolerance policy;
- output quantity grouped by compatible unit and required grade/lot identity;
- calculation state and blocker codes.

The required financial bridge remains:

`eligible = directly_assigned + allocated + unallocated + excluded`

Any tolerance, rounding or residual rule must come from the approved policy version. The engine must not invent a tolerance. A failed bridge blocks publication.

No per-unit HPP is returned for a denominator that is missing, zero, incompatible or not supported by source evidence. Unsold output is not revenue. Rejected output remains separately classified.

## 4. Snapshot consistency and deterministic digest

The implementation must capture a logically consistent view of source data. The technical design must choose and test a transaction isolation and source-locking strategy appropriate to the canonical ledger and operational tables.

Minimum requirements:

1. Source discovery and manifest capture happen inside one controlled database transaction.
2. The manifest is ordered by stable source-family and record-ID keys before digest generation.
3. Decimal values, timestamps, nulls, units and text normalization use a documented canonical serialization; locale-dependent formatting is prohibited.
4. The digest includes scope, policy identity, calculation version and all source/denominator snapshots that can affect the result.
5. The digest excludes non-semantic presentation data such as UI labels or request display formatting.
6. Replaying the same manifest with the same policy and calculation version produces the same digest and deterministic result.
7. A changed source set, policy version, denominator snapshot or calculation version creates a new run; an existing snapshot is never overwritten.

The digest is an integrity fingerprint, not proof that the underlying source evidence was correct. Source authorization, completeness and reconciliation remain independent gates.

## 5. Idempotency and concurrency contract

- Idempotency keys are scoped to tenant and run-creation operation.
- The server computes a normalized request fingerprint; clients cannot supply the authoritative fingerprint.
- Same tenant + same key + same fingerprint returns the original run identity and status.
- Same tenant + same key + different fingerprint returns a stable conflict response.
- Concurrent requests with the same key must converge to one run through a database uniqueness constraint and transaction-safe conflict handling.
- A retry must not duplicate manifest items, result lines, audit events or publication events.
- A different source manifest is a new run, not an in-place update.
- Superseding a published run creates a new immutable run and records the supersession relation; the prior run remains historically readable.

## 6. Lifecycle and authority boundaries

Proposed states (final names and transitions require review):

| State | Meaning |
|---|---|
| `capturing` | Server is validating scope and constructing the source manifest |
| `blocked` | One or more integrity or approval gates failed |
| `draft` | A complete candidate snapshot exists but is not approved for publication |
| `ready_for_review` | Technical invariants passed; independent approval is still required |
| `published` | Explicitly approved immutable result |
| `superseded` | A later published run is current; historical result remains immutable |

A registry-approved policy is not accounting approval. Owner decision evidence is not accounting reviewer evidence. Neither alone authorizes calculation or publication.

The future API must enforce separate server-side permissions for run creation/recalculation and publication. The exact finance role and separation-of-duties model remain unresolved and must not be inferred from existing generic admin permissions.

## 7. Required failure codes

Stable codes should distinguish at least:

- `COSTING_POLICY_VERSION_NOT_APPROVED`
- `COSTING_OWNER_DECISION_MISSING`
- `COSTING_ACCOUNTING_REVIEW_MISSING`
- `COSTING_SOURCE_TENANT_MISMATCH`
- `COSTING_SOURCE_MISSING`
- `COSTING_SOURCE_DUPLICATE`
- `COSTING_SOURCE_TYPE_UNSUPPORTED`
- `COSTING_CURRENCY_MISMATCH`
- `COSTING_DENOMINATOR_MISSING`
- `COSTING_DENOMINATOR_ZERO`
- `COSTING_DENOMINATOR_UNIT_MISMATCH`
- `COSTING_SOURCE_MANIFEST_CHANGED`
- `COSTING_IDEMPOTENCY_KEY_REUSED`
- `COSTING_RECONCILIATION_FAILED`
- `COSTING_CALCULATION_VERSION_UNAVAILABLE`

These are proposed contract identifiers; they do not imply the corresponding calculation path exists.

## 8. Verification matrix before implementation can be accepted

| Area | Required test |
|---|---|
| Tenant isolation | A tenant cannot read, create, replay or publish another tenant's run or manifest |
| Policy identity | A run cannot silently move to a newer policy version |
| Source completeness | Missing, duplicate, unsupported and cross-tenant source references fail closed |
| Currency | Mixed currencies cannot enter one run or reconciliation bridge |
| Units | Unlike units remain separate; unsupported conversion is rejected |
| Denominators | Missing, zero, negative where disallowed, stale and mismatched units block calculation |
| Snapshot | Concurrent source changes cannot create a partially mixed source manifest |
| Digest | Canonical ordering and serialization produce stable digest across replays |
| Idempotency | Same key/same fingerprint is safe under concurrency; same key/different fingerprint conflicts |
| Immutability | Published run, manifest, denominators and result lines cannot be updated or deleted by runtime |
| Audit | Run creation, blocked attempts, review, publication and supersession are correlated and auditable |
| Authorization | Field workers and viewers cannot access financial run detail without explicit permission |
| Reconciliation | Per-currency bridge and output assignment invariants are enforced before publication |
| Offline behavior | No client can publish or alter a run from an offline queue without fresh server authorization |

## 9. Decisions still required

Before a physical schema or calculation engine is approved, the product owner and accounting reviewer must decide:

1. Eligible cost categories and excluded categories.
2. Direct-source eligibility and treatment of shared costs.
3. Allocation bases for each category, including multi-output/joint-cost treatment.
4. Reporting-period boundaries and treatment of costs spanning periods/cycles.
5. Denominator source authority, measurement freshness and missing/zero behavior.
6. Unit conversion authority, if any.
7. Currency scope and any future governed FX policy.
8. Decimal precision, rounding, residual allocation and tolerance.
9. Finance calculation role, independent publication reviewer and separation of duties.
10. Retention, correction and supersession rules for published snapshots.

Until these decisions are recorded, this ADR authorizes only further technical review and tests of existing source integrity. It does not authorize HPP calculation, financial allocation, snapshot publication or production data mutation.

## 10. Acceptance boundary

This ADR is accepted only as a proposed engineering contract. It does not replace ADR-0002 or the HPP Engine Activation Gate. The current runtime blocker `COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED` must remain active until an implementation has passed the verification matrix and all owner/accounting activation gates are separately evidenced.
