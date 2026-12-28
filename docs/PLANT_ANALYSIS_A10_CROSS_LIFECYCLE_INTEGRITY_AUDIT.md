# A10 — Plant Analysis Cross-Lifecycle Integrity Audit

**Status:** draft engineering gate; read-only verification only.  
**Version:** `plant-analysis-a10-cross-lifecycle-integrity-v1`

## 1. Objective

Verify that the persisted plant-analysis lifecycle remains a single tenant-scoped chain of immutable evidence and decisions:

`A1 snapshot → A2 applicability → A3 immutable run → A4 human review → A5 provenance validation → A6 advisory/events → A7 follow-up evidence/evaluation → A8 revision → A9 evidence provenance`.

A10 is an integrity and authorization audit. It does not create a diagnosis, alter an existing result, publish agronomic rules, or authorize a treatment.

## 2. Canonical relationships

- A3 run must reference an immutable A1 snapshot in the same tenant and planting cycle, and its snapshot hash must equal the snapshot registry hash.
- A4 review must reference the exact A3 run result hash, same tenant/cycle, active agronomist membership, and a reviewer distinct from the run creator.
- A6 advisory must reference the same A3 run and A4 review, bind both exact hashes, retain candidate/evidence subsets of the human-reviewed references, and satisfy the policy risk/decision guard.
- A6 events must reference the exact advisory and authorized tenant actor.
- A7 follow-up link must bind a canonical observation to the exact advisory, same tenant/cycle, and observation time after advisory creation.
- A7 evaluation must bind the exact advisory/run, A1 baseline snapshot membership, linked follow-up observation and active agronomist reviewer.
- A8 revision must be consecutive, append-only, and supersede the latest revision for the same advisory/follow-up pair.
- A9 provenance must retain exact canonical baseline/follow-up timestamps and explicit evidence schema version/hash.

## 3. Authorization and database invariants

For every tenant-owned lifecycle ledger:
- RLS enabled and forced.
- A tenant policy exists and empty tenant context returns no rows.
- Runtime grants are SELECT/INSERT only; no UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER.
- Composite tenant-scoped foreign keys are validated.
- Immutable and lifecycle-specific triggers are enabled.
- Trigger functions use a pinned trusted search_path and are not owned by runtime roles, as separately enforced by runtime security inventory.

## 4. A10 schema smoke

The A10 smoke test checks:
- Presence of A3/A4/A6/A7 ledger tables.
- FORCE RLS and tenant policies.
- Runtime privilege boundaries.
- Foreign-key links between snapshots, runs, reviews, advisories, events, follow-up links, observations and evaluation records.
- Enabled immutability, revision, follow-up-link and evidence-provenance triggers.
- Presence of hash identity columns.
- Fail-closed RLS with no tenant context.

This is a catalog/schema audit, not a data-quality report for populated production tenants. Runtime integration tests remain responsible for cross-tenant, cross-cycle, wrong-run, wrong-review and replay scenarios.

## 5. Release gates

1. API build/unit, PostgreSQL integration and Browser E2E pass.
2. Database migration/RLS and A10 lifecycle smoke pass.
3. Web Application Checks pass.
4. Disposable PostgreSQL staging rehearsal passes.
5. Exact PR head is the same commit tested by every required workflow.
6. No merge, production migration, deployment or diagnosis activation without explicit owner approval.
7. Crop-specific agronomic acceptance remains subject to qualified agronomy review.

## 6. Explicit non-goals

No mutable lifecycle repair, hash rewriting, retrospective diagnosis, treatment efficacy inference, pesticide/fertilizer dosage, automatic care task, procurement or IoT actuation.
