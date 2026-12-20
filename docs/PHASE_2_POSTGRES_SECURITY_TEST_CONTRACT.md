# Phase 2 — PostgreSQL Schema and Runtime Security Test Contract

**Status:** Test-design contract only. No schema, migration, grant or runtime implementation is introduced here.  
**Branch:** `feature/phase-2-care-lifecycle-contract`  
**Reviewed baseline:** `8c370ca991dac7d675adb235b00145d3083f2724`

## 1. Existing security test harness

Phase 2 database work must extend, not bypass, these existing gates:

- `database/tests/tenant_rls_catalog_smoke.sql`: expected tenant-owned table inventory, ENABLE/FORCE RLS, tenant-scoped permissive policies, role RLS attributes and relation ownership.
- `database/tests/runtime_security_smoke.sql`: executes as the real `app_runtime_ci` login and verifies least privilege, no DDL, no bypass, no broad DELETE/TRUNCATE and restricted direct access.
- `database/tests/cultivation_lifecycle_smoke.sql`: cultivation append-only and schema checks.
- `database/tests/offline_sync_schema_smoke.sql`: receipt/change-feed/bootstrap RLS and runtime privilege checks.
- `database/tests/seed_cultivation_api_integration_fixture.sql` and API integration suites: disposable tenant/role fixtures for route behavior.

A new table is not considered tenant-secure merely because its migration contains an RLS policy. Catalog inventory and actual runtime-login behavior must both prove the boundary.

## 2. Required tenant-owned relation inventory

When schema is approved and implemented, register every new tenant-owned relation in the catalog smoke inventory. Candidate domain relations include:

| Domain | Candidate relation | Required isolation |
|---|---|---|
| Care template | `care_templates` | Tenant-owned or explicitly approved platform-shared ownership; never ambiguous |
| Template version | `care_template_versions` | Ownership inherited/validated through composite tenant parent |
| Care task | `care_tasks` | Tenant + planting-cycle parent |
| Care task event | `care_task_events` | Tenant + care-task parent |
| Treatment | `treatment_records` | Tenant + planting-cycle parent; optional task relation must be same tenant |
| Treatment correction | `treatment_corrections` | Tenant + treatment parent; append-only |
| Harvest batch | `harvest_batches` | Tenant + planting-cycle parent |
| Harvest correction | `harvest_corrections` | Tenant + harvest parent; append-only |

These are candidate logical names for test planning, not approved schema names. Platform-shared template governance is unresolved. Do not create a shared relation or policy until its owner and publication rules are approved.

## 3. Catalog assertions required per tenant-owned relation

For each implemented tenant-owned relation:

1. Relation exists in schema `tsrfarm`.
2. `relrowsecurity = true` and `relforcerowsecurity = true`.
3. At least one applicable permissive policy exists.
4. Every permissive policy is scoped to the current tenant context, or is a narrowly documented identity-lock exception reviewed independently.
5. No broad permissive policy can OR-bypass the tenant predicate.
6. Runtime login and privilege bundle are not relation owners.
7. Runtime and CI runtime roles are neither superuser nor `BYPASSRLS`.
8. No unapproved role inheritance grants elevated access.
9. Every foreign key to a tenant-owned parent includes tenant identity in the referenced key.
10. Required unique constraints and indexes include tenant identity where uniqueness is tenant-scoped.

Do not add exceptions to the catalog smoke test just to make a migration pass. Any exception requires an explicit threat model, owner role, policy predicate and separate negative test.

## 4. Composite parent-integrity test contract

For every relation referencing a tenant-owned parent:

- Same-tenant valid parent reference succeeds.
- Foreign-tenant parent UUID fails even when the UUID exists.
- Same-tenant but wrong parent type/relationship fails.
- Optional task link on a treatment record, if approved, cannot reference a task from another tenant or a different planting cycle.
- Template version cannot be attached to a task if it belongs to a different template or tenant.
- Correction cannot target a record from another tenant.
- Parent deletion/retirement behavior follows the approved retention policy; historical records must not be silently orphaned.

Prefer database-enforced composite foreign keys over application-only preflight checks. API validation remains necessary for clear error responses but is not a substitute for referential integrity.

## 5. Runtime grant contract

The runtime role must receive only the operations required by implemented API paths.

| Record class | Expected default |
|---|---|
| Published immutable template version | SELECT; INSERT only through approved publication path |
| Draft template metadata | Explicitly approved SELECT/INSERT/UPDATE columns |
| Care tasks | SELECT and controlled INSERT/UPDATE for mutable state only |
| Care task events | SELECT/INSERT; no UPDATE/DELETE |
| Actual treatment records | SELECT/INSERT; corrections through explicit append-only correction path |
| Treatment corrections | SELECT/INSERT; no UPDATE/DELETE |
| Harvest batches | SELECT/INSERT; corrections through explicit append-only correction path |
| Harvest corrections | SELECT/INSERT; no UPDATE/DELETE |
| Audit/event records | SELECT/INSERT; no UPDATE/DELETE/TRUNCATE |

This table is a least-privilege design target, not a grant instruction. Final privileges depend on the approved lifecycle and correction semantics. Do not grant UPDATE on all columns when only state/assignment columns require mutation. Do not grant DELETE or TRUNCATE to runtime for historical domain records.

The runtime security smoke must verify both privilege catalogs and attempted operations using the actual `app_runtime_ci` login. `SET ROLE` from a migration-owner session is not equivalent evidence.

## 6. Atomicity and side-effect tests

For each successful domain mutation, the domain row, lifecycle event, audit record and sync change (when supported) must commit in one transaction.

Required negative tests:

- Force audit insertion failure: domain mutation must roll back.
- Force event insertion failure: domain mutation must roll back.
- Force sync-feed insertion failure: behavior must match the explicitly approved transactional contract; no partial success may be reported.
- Denied role: no domain, event, audit, outbox, receipt or change-feed mutation.
- Invalid transition: no state mutation and no success audit.
- Foreign tenant/wrong parent: no partial records.
- Duplicate idempotency key with same canonical payload: replay original result without duplicate facts.
- Duplicate key with different payload: conflict and no new facts.
- Transient database failure: retry remains possible; do not persist a terminal receipt for an infrastructure failure.

## 7. Lifecycle-specific invariants

### Care task
- State transitions are allowlisted and checked under row lock.
- Completed task facts cannot be silently rewritten.
- Assignment and due-date changes are auditable.
- Rescheduling does not rewrite historical completion facts.
- Cancellation/skip semantics are distinct from completion.

### Treatment
- A treatment is a performed-work record, not a planned task.
- Task linkage is optional only if product policy approves it.
- Quantity/unit validation must use the approved canonical unit model.
- Correction preserves the original record and provenance.

### Harvest
- Quantity is explicit and non-negative under the approved measurement model.
- Unit is required and validated against the approved unit dictionary.
- Corrections are compensating records; original harvest facts remain inspectable.
- Aggregate totals must account for corrections deterministically.

No crop-specific dosage, treatment recommendation, harvest threshold, withholding interval or expected yield is encoded by these database tests.

## 8. CI integration and acceptance gate

Before a Phase 2 schema PR can leave Draft:

1. Empty-database migration from the canonical baseline succeeds.
2. Catalog RLS smoke includes every new tenant-owned relation.
3. Runtime smoke passes using actual `app_runtime_ci`.
4. Domain smoke verifies constraints, foreign keys, append-only history and grants.
5. Disposable PostgreSQL tests prove tenant isolation and atomicity.
6. API route × role × object tests prove authorization and zero side effects on denial.
7. Sync/bootstrap inventory tests prove parent-consistent visibility and replay behavior.
8. Exact commit SHA is recorded for every CI result.

A green documentation-only Database checks workflow is not evidence that these future schema gates have passed.

## 9. Explicit blockers

Do not implement migrations or API permissions until product-owner approval resolves:

- Role × action permission matrix for all six tenant roles.
- Platform-shared versus tenant-authored template ownership and publication governance.
- Farm-level assignment semantics.
- Canonical unit dictionary, conversions and rounding.
- Correction, retention, export and deletion policy.
- Reminder cadence and worker/notification activation.

No production database, credential, merge or deployment is authorized by this test contract.
