# ADR-0002 — Production Costing Policy and Evidence Contract

- **Status:** Proposed for product-owner and accounting review
- **Date:** 2026-12-24
- **Scope:** Production costing for planting cycles, harvest lots and saleable output
- **Depends on:** Canonical farm ledger, farm-input movement lineage, harvest-to-stock lineage and cycle profitability read models

## Context

TSRFARM reports ledger-backed cycle profitability and traces selected costs to input consumption, treatment records and care tasks. This is not yet a defensible unit production cost (HPP). Cycle totals cannot be divided by harvest quantity unless an explicit, approved allocation basis exists. Harvest quantities may use unlike units, grades and harvest dates; financial records may use multiple currencies.

## Decision

1. The farm ledger remains the financial source of truth. Costing is a derived, versioned calculation and never rewrites ledger entries.
2. Every costing run is bound to one tenant, one planting cycle, one reporting period, one currency and one immutable policy version. Unlike currencies are never aggregated.
3. Costs are eligible only when supported by canonical ledger entries. Each run records exact ledger-entry IDs and source-lineage references.
4. Direct costs are assigned only through exact source links (for example, an input-consumption movement linked to its ledger entry and cycle). Text matching is not a source link.
5. Shared costs are excluded from unit HPP until an approved policy defines eligible categories, allocation basis and unit, denominator source and period, missing/zero-denominator behavior, rounding/residual handling, effective dates and approver.
6. Candidate allocation bases include measured cultivated area, recorded labor time, machine time or homogeneous accepted output quantity. These bases are not interchangeable and cannot be silently substituted.
7. Costs spanning multiple cycles, plots or crops remain unallocated until an explicit split or approved allocation basis exists. Equal division is prohibited by default.
8. Output quantities remain grouped by compatible unit and, where relevant, grade and harvest lot. Conversion requires a versioned, provenance-backed conversion rule.
9. Rejected, damaged, unsold and sold output remain separate states. Revenue is recognized only from canonical posted revenue/stock-sale records. Unsold stock is not realized revenue.
10. Multi-output production requires an explicit joint-cost/by-product allocation policy. Without it, report cycle cost and allocation gaps, not per-grade HPP.
11. Costing runs are immutable snapshots. A changed ledger source, policy or denominator creates a new run; it never mutates a published snapshot.
12. Draft calculations are restricted to finance-authorized users. Publication requires an approved policy, complete evidence, zero unresolved integrity blockers and explicit reviewer identity/timestamp.

## Required calculation states

| State | Meaning |
|---|---|
| not_calculable | No eligible output or no eligible cost evidence |
| partial | Some direct costs are supported, but categories or allocation bases remain unresolved |
| calculable | All in-scope costs have approved assignments and compatible output denominator |
| published | Reviewer approved the immutable costing snapshot |
| superseded | A newer snapshot is current; historical snapshot remains readable |

A zero cost is not a substitute for missing evidence. Missing values remain explicitly missing.

## Proposed logical data contract

### Allocation policy version
- Identity: id, tenant_id, policy_code, version, status.
- Governance: effective_from, effective_to, approved_by_membership_id, approved_at.
- Rules: eligible category, method, basis, denominator source, unit, rounding and residual rule.
- Unique tenant/policy-code/version. Published versions are immutable.

### Costing run
- Identity: id, tenant_id, planting_cycle_id, policy_version_id.
- Scope: period_start, period_end, currency.
- Reproducibility: source-set digest, calculation_version, calculated_at.
- State: status, published_by_membership_id, published_at.
- Totals: eligible, directly assigned, allocated, unallocated and excluded cost.
- Tenant-scoped idempotency key.

### Costing run line
- Exact source: ledger_entry_id and optional input movement, care task or treatment record ID.
- Classification: cost category, source amount and currency.
- Calculation: assignment method, basis value/unit, assigned amount, residual and exclusion reason.
- Each ledger entry may appear at most once per run.

### Output allocation
- Exact output identity: harvest_record_id and/or harvest_stock_lot_id.
- Immutable grade snapshot, quantity and quantity unit.
- Assigned cost, unit cost and currency.
- Only compatible output denominators receive unit cost.

Physical schema must enforce tenant ownership through composite foreign keys and RLS. API queries use authenticated tenant context; client-supplied tenant IDs are never authority.

## Reconciliation invariants

For each costing run and currency:

- eligible_cost = directly_assigned_cost + allocated_cost + unallocated_cost + excluded_cost, subject only to an explicit rounding tolerance.
- Every included ledger entry appears exactly once in the run cost-line set.
- Sum of output assigned cost equals directly assigned plus allocated cost after residual handling.
- Output quantity and unit are preserved from canonical harvest/stock records.
- Every published result is reproducible from recorded source IDs, policy version and calculation version.
- Any failed invariant blocks publication.

## Authorization and audit

- Read costing details: ledger:read.
- Create/recalculate draft: dedicated finance write permission, or ledger:write until a narrower permission is formally introduced.
- Approve/publish: finance approver authority distinct from field-worker and viewer roles.
- Create, recalculate, approve, publish and supersede actions write audit events with tenant, actor, resource, request ID and state transition.
- Field workers and viewers receive no cost, unit-HPP or allocation details without an explicit future permission policy.

## Migration and delivery sequence

1. Review migration conventions, RLS, composite tenant keys and permission registry.
2. Add policy-version and costing-snapshot schema with tenant constraints, indexes, RLS and migration replay/rollback tests.
3. Implement deterministic source selection and draft calculation without publication.
4. Test duplicate source IDs, mixed currencies, unlike units, zero denominators, missing evidence, changed source sets and concurrent recalculation.
5. Add approval/publication workflow and immutable snapshot tests.
6. Add UI only after API contracts and authorization tests pass.

## Explicit non-goals

- No automatic HPP using cycle cost divided by total harvest.
- No fabricated labor, depreciation, land rent, water, energy or overhead cost.
- No inferred allocation from free-text descriptions.
- No currency conversion without a governed FX source and effective-date policy.
- No automatic ledger correction, backfill or production mutation.
- No claim of complete production cost while unallocated cost remains.

## Acceptance gate

This ADR does not approve a particular accounting policy. Before implementing published HPP, the product owner and accounting reviewer must approve eligible cost categories, allocation bases, joint-cost treatment, period boundaries and rounding rules. Until then, TSRFARM may show ledger-backed cycle profitability and cost traceability, but must label unit production cost unavailable or partial.
