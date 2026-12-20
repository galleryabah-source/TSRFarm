# Phase 2 — Implementation Readiness and Delivery Gates

**Status:** Engineering execution plan; no product permissions or agronomic rules approved by this document.  
**Baseline:** PR #31, branch `feature/phase-2-care-lifecycle-contract`.  
**Parent:** `cime/durable-execution-foundation`.

## 1. Current verified baseline

The platform already has tenant-scoped farms, plots, crop catalog, planting cycles, observations, crop metrics, lifecycle events, audit records, offline synchronization and the published crop-encyclopedia read path.

The Phase 2 roadmap additionally requires versioned care templates, care tasks, actual treatment records, harvest batches and a growth timeline. These domain capabilities are not yet implemented on this branch.

The current API permission vocabulary contains farm, plot, cycle, observation, sync and device capabilities. It does not contain care, treatment or harvest permissions. New routes must remain blocked until explicit action permissions are approved.

## 2. Delivery sequence

| Work package | Scope | Entry condition | Exit evidence |
|---|---|---|---|
| P2-A Product decisions | Role × action matrix; template ownership; unit dictionary; correction/retention policy | Product-owner review | Approved decision record |
| P2-B Schema foundation | Tenant-owned tables; composite tenant FKs; forced RLS; indexes; constraints | P2-A decisions affecting schema resolved | Empty-DB migration; RLS catalog; runtime ACL smoke |
| P2-C API authorization | Explicit permission vocabulary; route guards; object ownership checks | P2-A matrix approved; P2-B schema ready | Six-role × action × object tests; denied-write zero-side-effect assertions |
| P2-D Care templates | Template identity, draft/published versions, immutable publication | P2-B and P2-C | Version immutability and tenant isolation tests |
| P2-E Care tasks | Create, schedule, assign, start, complete, skip, cancel and audited corrections | P2-B and P2-C | Transition, concurrency and audit tests |
| P2-F Actual treatments | Independent performed-work records, optional task link, typed quantities | Unit and correction policy approved | Independent task/treatment lifecycle and validation tests |
| P2-G Harvest batches | Append-only batches, explicit unit, correction/reversal | Unit and correction policy approved | Positive quantity, unit compatibility and audit tests |
| P2-H Timeline and sync | Unified cycle history; offline idempotency; bootstrap/delta inventory | P2-D through P2-G stable | Restart, replay, conflict, bootstrap and E2E evidence |
| P2-I Web workflow | Operational cycle, observation, care calendar, treatment and harvest screens | API contracts stable | Browser UAT and accessibility checks |

## 3. Non-negotiable engineering controls

1. All new tenant-owned records carry a non-null tenant identity and forced RLS.
2. Parent references are tenant-composite; a valid UUID from another tenant must not satisfy a relationship.
3. Runtime grants are exact and least-privilege. No broad table grants.
4. Permission checks occur before tenant-scoped work; unknown actions deny by default.
5. A denied or invalid mutation must leave domain, audit, event and sync state unchanged.
6. Each successful domain mutation, lifecycle event and audit record commits atomically.
7. Offline replay uses stable mutation IDs and payload hashes; same ID with changed payload conflicts.
8. Completed operational facts are not silently overwritten or hard-deleted.
9. Care tasks remain domain records and are not represented as CIME maintenance jobs.
10. AI provider and background worker availability are not prerequisites for core farm workflows.

## 4. Explicitly excluded from implementation until approved

- Role/action permissions for all six tenant roles.
- Platform-shared template publication and governance.
- Farm-level assignment or scope semantics.
- Canonical unit codes, conversions, and rounding policy.
- Correction/reversal, retention, export and deletion policy.
- Agronomic schedules, crop-stage offsets, target thresholds, fertilizer/pesticide dosage or withholding intervals.
- Reminder cadence, notification channels, scheduler and worker activation.

## 5. Verification matrix required for each new entity

For each care template, template version, task, treatment and harvest entity, test:

- same-tenant authorized read/write;
- same-tenant unauthorized role;
- foreign-tenant object ID;
- wrong-parent ID within the same tenant;
- malformed and stale state transition;
- duplicate idempotency key with identical payload;
- duplicate idempotency key with different payload;
- concurrent mutation / completion;
- audit and event atomicity;
- no side effects after denial or rollback;
- runtime role cannot bypass API policy with direct SQL;
- migration from an empty database and catalog-level RLS/ACL verification.

## 6. Current blockers and next executable step

**Blocking product decisions:** P2-A items above. Until approved, do not add care/treatment/harvest routes, runtime grants or migrations that encode guessed permissions or units.

**Safe work while decisions are pending:** complete read-only route/schema inventory, map existing audit and sync extension points, prepare test fixtures without assigning permission outcomes, and review the proposed decisions with the product owner.

**Release rule:** PRs remain isolated and draft until their exact base/head, CI, database security checks and disposable staging evidence are reviewed. No merge to `main`, production credential, live database mutation or deployment is authorized by this plan.
