# TSRFarm Consolidation & Hardening Program

**Status:** Draft control document — not an approval to merge or deploy  
**Baseline reviewed:** 2026-12-24  
**Repository:** `galleryabah-source/TSRFarm`  
**Protected baseline:** `main` at `34e4a2641b7b748069a4000dad523cc8d71cd7c4`

## 1. Purpose

Move TSRFarm from a collection of active, independently developed feature branches into one coherent, testable application while preserving tenant isolation, data integrity, agronomy evidence governance, and the owner's merge/deployment approval boundary.

This program does not authorize:
- merging any feature PR into `main`;
- applying migrations to a production Supabase project;
- enabling HPP calculations or publication;
- production deployment, DNS cutover, or public exposure of infrastructure;
- silently changing canonical domain semantics or historical data.

## 2. Verified baseline

The inspected `main` tree contains the README, documentation baseline, and a small database test area. The README explicitly describes the repository as a product/engineering blueprint, not yet a production application.

The default branch head at review time was:
- `34e4a2641b7b748069a4000dad523cc8d71cd7c4`
- `test(security): verify isolated agronomy evidence projection`

The repository has active implementation branches and stacked draft PRs. The highest PR number observed during this review was #108; this is not a claim that there are exactly 108 open PRs or that all numbered PRs remain active.

PR #108 (`feature/costing-run-snapshot-schema`) was observed at head:
`f53ae3385f16b4026de3f17c81542a0742eb7877`

At that exact head, the following GitHub Actions workflows completed successfully:
- API checks (pull_request)
- Database checks (pull_request)
- Local staging rehearsal (pull_request)
- API checks (push)
- Database checks (push)
- Local staging rehearsal (push)

Earlier workflow attempts on prior heads included failures/cancellations. Only the successful runs on the exact head above count as positive evidence for that revision.

The costing PR chain #97–#108 is draft/stacked work. HPP remains blocked by unresolved accounting authority/policy decisions and costing-run integrity requirements. Do not infer HPP readiness from schema or CI success.

## 3. Canonical integration principles

1. **One application:** web, API, workers, and shared domain contracts must build and run as one product.
2. **One canonical lifecycle:** farm → plot → crop/variety → planting cycle → observation → care/treatment → harvest → stock → sale.
3. **One source of truth:** PostgreSQL canonical records; browser/mobile caches are synchronization replicas, not competing authorities.
4. **Tenant isolation by construction:** authenticated actor and membership derive tenant scope server-side; route authorization and RLS are independent enforcement layers.
5. **Financial integrity:** immutable ledger remains the financial source of truth. No invented HPP allocation, mixed-currency arithmetic, or double-counted revenue.
6. **Evidence-first agronomy:** recommendations remain advisory, traceable, uncertainty-aware, and subject to qualified review where required.
7. **Offline safety:** idempotent mutations, tenant/device scoped synchronization, explicit conflict semantics, and server-side authorization on every replay.
8. **No unsafe integration shortcuts:** no force-push to shared branches, no direct production migration, and no merge/deployment without explicit owner approval.

## 4. Four parallel workstreams

### Workstream A — Canonical application and branch integration

- Inventory all active branches and PRs, including base/head relationships and merge dependencies.
- Classify each PR as foundation, domain slice, UI, infrastructure, documentation, or superseded work.
- Build a dependency DAG; do not merge stacked PRs out of order.
- Select one integration stream and keep it separate from `main`.
- Establish a reproducible web/API/worker build and local run path.
- Require each integrated slice to include tests, migration impact, authorization impact, and rollback notes.

**Exit evidence:** one clean checkout can install, build, start, migrate a disposable empty database, and pass smoke tests using documented commands.

### Workstream B — Security, database, and reliability

- Inventory every API route and map authentication, permission, tenant derivation, resource scope, and denial behavior.
- Inventory every tenant-owned table, RLS policy, forced-RLS status, grants, owner, and runtime role.
- Verify runtime roles do not own protected tables and do not have BYPASSRLS.
- Test missing tenant context, pooled-connection reuse, cross-tenant reads/writes, joins, exports, background jobs, and administrative paths.
- Reconcile migration history across feature branches; identify duplicate, conflicting, missing, or out-of-order migrations.
- Verify audit writes, transaction boundaries, idempotency, ledger invariants, and offline replay.
- Rehearse backup and restore in a disposable environment.

**Exit evidence:** route/table/role inventories are complete; security and database tests pass against a disposable PostgreSQL instance; restore rehearsal is documented.

### Workstream C — Web product and Command Center

- Establish one application shell and navigation tree.
- Integrate the farm and planting-cycle workflows before adding secondary navigation.
- Connect UI actions to canonical API contracts; remove mock-only or disconnected interactions.
- Standardize loading, empty, error, permission-denied, offline, and conflict states.
- Verify desktop and narrow-screen layouts.
- Run end-to-end tests for owner/admin/field-worker permission boundaries.

**Exit evidence:** a user can complete a representative farm-to-harvest workflow through the UI without direct database intervention, and all screens use real authorized APIs.

### Workstream D — CIME and Agronomy Intelligence

- Define CIME job/event contracts, durable execution state, idempotency keys, retry ceilings, dead-letter handling, observability, and tenant scoping.
- Integrate care scheduling and notifications through shared execution primitives rather than module-specific schedulers.
- Keep the plant encyclopedia independently searchable without AI availability.
- Enforce agronomy source provenance, crop/variety/stage/region applicability, reviewer state, and versioning.
- Keep AI outputs advisory and schema-validated; uncertain or high-impact cases require human review.
- Treat weather and IoT as adapters with provenance, authentication, normalization, and failure isolation.

**Exit evidence:** scheduled work is replay-safe and observable; encyclopedia retrieval works without an AI provider; agronomy recommendations expose evidence and uncertainty.

## 5. Integration sequence and gates

### Gate 0 — Repository inventory
- Capture branch/PR inventory and base/head graph.
- Identify stale, duplicate, superseded, and conflicting branches.
- Record the canonical integration candidate and its exact starting SHA.

### Gate 1 — Buildable platform foundation
- Integrate identity, tenant context, authorization, database migration runner, API shell, and web shell.
- Build from a clean checkout.
- Run migration replay from an empty disposable PostgreSQL database.

### Gate 2 — Core agriculture lifecycle
- Integrate farms, plots, crop catalog, planting cycles, observations, care/treatment, and harvest.
- Verify lifecycle and tenant boundaries with API integration and browser E2E tests.

### Gate 3 — Inventory and financial traceability
- Integrate harvest stock, movements, sales, ledger postings, and reconciliation.
- Preserve currency separation and immutable ledger semantics.
- Keep HPP disabled until all independent policy and integrity gates are approved.

### Gate 4 — Command Center and user experience
- Integrate canonical read models and role-aware UI.
- Verify responsive layouts and all interactive states.
- Run representative owner/admin/field-worker UAT.

### Gate 5 — CIME and Intelligence
- Integrate durable execution and shared workers.
- Verify retries, duplicate delivery, failure recovery, and evidence provenance.
- Validate agronomy content with a qualified reviewer.

### Gate 6 — Release candidate rehearsal
- Run full CI, security checks, migration rehearsal, E2E, performance smoke, backup/restore, and deployment rehearsal in non-production.
- Produce a risk register and release checklist.
- Obtain explicit owner approval before any production action.

## 6. Required evidence per PR

Every PR entering the integration stream must provide:
- exact base and head SHA;
- purpose and bounded scope;
- upstream/downstream PR dependencies;
- changed migrations and migration ordering;
- API route and permission impact;
- tenant/RLS impact;
- data integrity and idempotency impact;
- tests executed with exact workflow/run references;
- rollback or forward-fix plan;
- explicit statement of production impact (normally none).

Draft PRs are not accepted as proof of integration. CI success is valid only for the exact head SHA reviewed.

## 7. Current blockers and owner decisions

1. Accounting reviewer authority and separation-of-duties contract remain unresolved.
2. HPP allocation policy and denominator choices require explicit owner/accounting approval.
3. The complete branch/PR dependency graph has not yet been reconciled.
4. The complete route/table/runtime-role security inventory has not yet been proven.
5. The full application build and end-to-end farmer workflow have not yet been demonstrated from one integrated checkout.
6. Android implementation choice and field-device acceptance remain open.
7. Production infrastructure, backup/restore, monitoring, and deployment rehearsal remain unverified.

## 8. Governance

- This document and all consolidation work remain on a non-main branch.
- No merge to `main` without explicit owner approval.
- No production database migration or data mutation.
- No production deployment or DNS cutover.
- No HPP activation.
- Preserve the existing canonical monthly or historical data baselines; any change requires a documented migration and reconciliation plan.
- Report progress using verified evidence, not estimated feature-completion percentages.

## 9. Immediate next actions

1. Complete branch/PR dependency inventory and classify candidate slices.
2. Inspect the current integration branches and migration ledger before selecting a code integration base.
3. Create a disposable PostgreSQL baseline and run migration replay.
4. Select the smallest dependency-complete foundation slice for integration.
5. Add full-stack build and smoke gates before bringing in additional modules.

**Program status:** control baseline established; code integration has not yet been declared complete.


## 10. Integration candidate review — PR #37

A deeper review identified PR #37 (`integration/tsrfarm-canonical-stream`) as the strongest existing application-baseline candidate found so far. This corrects the earlier preliminary note: exact-head CI evidence does exist.

**Exact candidate head:** `fe8836cfa05d8b9326a16bc30c43559443767477`  
**PR:** https://github.com/galleryabah-source/TSRFarm/pull/37  
**Original PR base SHA:** `4d7a5382637a6ed244bc33403ff89e32585f63b5`

### Verified contents
The recursive tree at that exact SHA contains 222 paths, including:
- `apps/api` — Node.js/TypeScript/Fastify API and integration tests;
- `apps/web` — Next.js/TypeScript authenticated web application;
- `apps/sync-client` — browser IndexedDB outbox, lease, bootstrap, change-feed and E2E tests;
- `database/migrations/0001` through `0029`;
- database smoke tests, seeds, CI workflows, staging scripts, and architecture/security documentation.

### Exact-head CI evidence
Six workflow runs were observed for exact head `fe8836c...`:
- PR Local staging rehearsal — success;
- PR Web Application Checks — success;
- PR Database checks — success;
- PR API checks — success;
- the two push-event runs were cancelled and are not counted as successful evidence.

The PR API workflow's check runs also show success for API build/test, PostgreSQL API integration, and browser sync E2E. These results validate that revision's CI suite; they do not establish production readiness or owner acceptance.

### Material caveats — do not merge blindly
1. **Base drift:** comparing the candidate head with current `main` reports a diverged history (1,091 commits ahead and 3 commits behind from the merge base). PR #37 was opened against an older `main` base SHA. Rebase/retarget implications must be assessed without force-pushing or discarding history.
2. **Encyclopedia migration approval:** the candidate tree contains migrations 0005–0006 for the offline encyclopedia. The current `main` history includes an explicit revert titled `revert: remove unapproved encyclopedia migration from main`. Preserve that governance decision: these migrations must remain isolated until their schema, source governance, publication guard, and approval status are explicitly reconciled. Do not reintroduce them to `main` or any shared database by assumption.
3. **Staleness:** PR #37's integration stream ends at migration 0029. Later work, including security, agronomy, finance, costing policy/evidence and immutable costing snapshots, exists in separate stacked branches/PRs and has not been proven integrated into this candidate.
4. **Product acceptance:** CI validates API, web build, database, browser sync E2E and disposable staging. It does not prove complete farmer UAT, Android readiness, production runtime configuration, backup restore, live Supabase authorization, or operational monitoring.
5. **Migration ledger:** PR #35 documents important semantic incompatibilities between CIME branches and an ordered 0001–0034 proposal. Its migration allocation and porting rules must be reconciled with PR #37 before later CIME capabilities are integrated.

### Current disposition
PR #37 is the **preferred existing application-baseline candidate for continued technical validation**, not an approved merge target. Continue work from an isolated branch derived from this candidate only after recording the base SHA and preserving the current `main` history. Keep the encyclopedia migration approval issue explicit. Integrate later PRs by dependency order, not by merging the newest stacked branch wholesale.

## 11. Corrected immediate next actions

1. Treat PR #37 exact head `fe8836c...` as the leading application-baseline candidate because its API, web, database, browser-sync and staging PR workflows passed on that exact revision.
2. Reconcile its old base with current `main` and document the three-commit divergence before any rebase or retarget operation.
3. Resolve the encyclopedia migration revert boundary before carrying migrations 0005–0006 forward.
4. Compare PR #35 migration allocation with PR #37's 0001–0029 stream; preserve canonical CIME worker identity/fencing and do not port conflicting schema by renumbering alone.
5. Map PR #38 onward and the latest security/agronomy/finance/costing branches into a dependency graph against the candidate.
6. Re-run all CI workflows on a newly derived isolated integration head before treating the candidate as current.

**Updated program status:** control baseline established; PR #37 is a CI-validated application-baseline candidate at its exact historical head, but not yet reconciled with current `main` or later workstreams.
