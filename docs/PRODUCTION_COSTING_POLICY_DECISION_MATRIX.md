# Production Costing Policy Decision Matrix

- **Status:** Decision worksheet — pending product-owner and accounting approval
- **Related ADR:** [ADR-0002 — Production Costing Policy and Evidence Contract](ADR_0002_PRODUCTION_COSTING_POLICY.md)
- **Implementation baseline:** Costing policy registry, API, management UI and method/denominator validation
- **Scope:** Tenant-scoped production costing and future unit HPP
- **Important:** This document records decisions that must be made. It does not approve accounting treatment or authorize HPP calculation.

## 1. Decision status

No accounting choice in this worksheet is approved by default. Every row marked `REQUIRES_OWNER_APPROVAL` must be completed with an explicit decision, supporting evidence, approver identity and decision date before it can be used by a costing policy version.

The application must keep HPP calculation and publication disabled while any mandatory decision is unresolved. Existing ledger-backed cycle profitability and source traceability remain available under their current permissions and definitions.

## 2. Decision matrix

| Decision area | Required decision | Candidate values / evidence to review | Current status |
|---|---|---|---|
| Eligible cost categories | Which posted ledger categories are included in production cost? | Map canonical ledger category codes to included, excluded or conditional; attach chart-of-accounts mapping and rationale. | REQUIRES_OWNER_APPROVAL |
| Direct-cost eligibility | Which source links qualify as direct assignment? | Exact ledger-entry-to-input-movement, treatment, care-task or other approved source IDs; define treatment of partial consumption and reversals. | REQUIRES_OWNER_APPROVAL |
| Shared-cost eligibility | Which shared costs may be allocated? | Explicit category allowlist; exclude unsupported or non-production expenses. | REQUIRES_OWNER_APPROVAL |
| Allocation method by category | Which method applies to each eligible category? | `direct_source`, `cultivated_area`, `labor_time`, `machine_time`, `accepted_output_quantity` or `joint_output`. | REQUIRES_OWNER_APPROVAL |
| Denominator source | Which canonical measured records supply the denominator? | Plot-area snapshot, recorded labor entries, recorded machine usage or accepted harvest quantity. No free-text or estimated denominator. | REQUIRES_OWNER_APPROVAL |
| Denominator unit | Which physical unit is valid for each rule? | Explicit canonical unit per method and source; define conversion only through governed, versioned conversion rules. | REQUIRES_OWNER_APPROVAL |
| Allocation scope | What is the allocation boundary? | One plot, crop, planting cycle, production batch or another explicitly identified scope. | REQUIRES_OWNER_APPROVAL |
| Reporting period | Which dates determine cost eligibility? | Transaction/posting date, consumption date, service date or another defined accounting date; specify inclusive boundaries and timezone. | REQUIRES_OWNER_APPROVAL |
| Cross-period costs | How are costs spanning periods treated? | Exact dated source split, approved accrual/deferral record, or remain unallocated. | REQUIRES_OWNER_APPROVAL |
| Multi-cycle / multi-plot costs | How are shared costs across cycles or plots treated? | Exact source split or approved denominator-based allocation; otherwise remain unallocated. Equal split is not assumed. | REQUIRES_OWNER_APPROVAL |
| Joint outputs | How are costs assigned across grades, products or co-products? | Approved relative-sales-value, physical measure, accepted-output quantity or other documented method; define by-product and rejected-output treatment. | REQUIRES_OWNER_APPROVAL |
| Rejected / damaged output | How is rejected output treated in cost allocation? | Define whether excluded from saleable denominator, separately reported, or treated under an approved loss policy. | REQUIRES_OWNER_APPROVAL |
| Unsold inventory | How is cost retained for unsold output? | Define inventory-cost treatment and reconciliation to stock lots; unsold stock is never recognized as realized revenue. | REQUIRES_OWNER_APPROVAL |
| Missing evidence | What happens when a source or denominator is missing? | Block, leave unallocated, or mark partial; never silently substitute zero or estimate. | REQUIRES_OWNER_APPROVAL |
| Zero denominator | What happens when a valid denominator is zero? | Block affected allocation and preserve cost as unallocated; any alternative requires explicit approval. | REQUIRES_OWNER_APPROVAL |
| Rounding precision | What currency precision and rounding mode apply? | Currency minor units, decimal precision, rounding mode and deterministic calculation order. | REQUIRES_OWNER_APPROVAL |
| Residual allocation | How are rounding residuals assigned? | Deterministic residual rule with reproducible tie-breaker; total allocated cost must reconcile exactly within approved tolerance. | REQUIRES_OWNER_APPROVAL |
| Currency | How are multi-currency costs handled? | Separate costing runs by currency; FX conversion only after a governed FX source, date, rate and approval policy exists. | REQUIRES_OWNER_APPROVAL |
| Reversal / correction | How do ledger reversals and corrected source records affect runs? | New source-set version and new immutable run; define treatment of reversed entries and linked replacement entries. | REQUIRES_OWNER_APPROVAL |
| Effective dates | When does a policy version apply? | Explicit effective-from/effective-to dates, no ambiguous overlap, and rules for historical recalculation. | REQUIRES_OWNER_APPROVAL |
| Approval authority | Who may approve policy and publish costing? | Named finance/accounting role and tenant membership; separate policy management from publication approval where required. | REQUIRES_OWNER_APPROVAL |
| Snapshot retention | How long are calculation inputs and published snapshots retained? | Retention period, archival requirements and access policy consistent with operational and legal requirements. | REQUIRES_OWNER_APPROVAL |

## 3. Mandatory policy rule contract

A policy rule is not operational until it has all of the following:

- Stable category code mapped to canonical ledger categories.
- Explicit eligibility decision and rationale.
- Approved allocation method.
- Method-compatible denominator source and non-ambiguous unit.
- Defined allocation scope and reporting-period semantics.
- Missing-evidence and zero-denominator behavior.
- Currency and rounding/residual rules.
- Effective dates and approver evidence.

The existing database/API invariant must remain in force:

| Method | Required denominator source |
|---|---|
| `direct_source` | `none` |
| `cultivated_area` | `plot_area_snapshot` |
| `labor_time` | `recorded_labor_entries` |
| `machine_time` | `recorded_machine_usage` |
| `accepted_output_quantity` | `accepted_harvest_quantity` |
| `joint_output` | `accepted_harvest_quantity` |

A method/source mismatch is a validation error, not a warning. A denominator unit is required for non-direct methods.

## 4. Evidence required for each approval

Each approved decision must record:

1. Decision ID and matrix row.
2. Approved value and any excluded alternatives.
3. Supporting document, accounting policy, chart-of-accounts mapping or operational evidence.
4. Decision rationale and known limitations.
5. Approver name and tenant membership identity.
6. Approval timestamp and effective date.
7. Policy version(s) affected.
8. Whether historical periods may be recalculated.

A verbal assumption or a value chosen only to make a calculation possible is insufficient evidence.

## 5. Readiness gate

The HPP engine may move from disabled to implementation only when all mandatory decisions are approved and encoded as versioned policy rules.

Publication must additionally require:

- Approved and effective policy version.
- Complete source lineage and denominator evidence.
- No mixed currencies or incompatible units.
- No duplicate ledger source in a run.
- Reconciliation of eligible cost into direct, allocated, unallocated and excluded totals.
- Reconciliation of output-assigned cost to direct plus allocated cost.
- Immutable calculation snapshot, calculation version and source-set digest.
- Finance authorization and explicit reviewer identity/timestamp.
- Passing database, API, authorization, migration-replay and end-to-end tests.

If any gate fails, status remains `not_calculable` or `partial`; the system must not publish a numeric unit HPP.

## 6. Explicit non-decisions

Until approved, TSRFARM must not:

- Choose eligible cost categories on behalf of the owner/accountant.
- Assume all ledger debits are production costs.
- Divide cycle cost by total harvest quantity.
- Allocate joint costs equally or by an unapproved proxy.
- Infer labor, machine, area or overhead values.
- Convert currencies or incompatible physical units implicitly.
- Treat missing values as zero.
- Publish HPP or claim full-cost coverage.

## 7. Approval record

Complete this section only after formal review.

| Field | Value |
|---|---|
| Product owner decision | PENDING |
| Accounting reviewer decision | PENDING |
| Approved matrix revision | PENDING |
| Supporting evidence references | PENDING |
| Approver identities | PENDING |
| Approval timestamp | PENDING |
| Effective date | PENDING |

**Current gate:** BLOCKED — owner/accounting decisions are not yet recorded. This is intentional and protects the integrity of financial outputs.
