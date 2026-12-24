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


## 12. Cross-workstream dependency and migration conflict findings

A repository-wide open-PR inventory and commit comparisons were performed after the PR #37 candidate review. This establishes that the implementation streams are not a single fast-forward chain.

### 12.1 Observed stream families

- **Canonical application/migration stream:** PR #37, head `fe8836c...`, containing web/API/browser sync and migrations 0001–0029.
- **Core agriculture and platform analytics:** PR #38 is based on `workstream/core-agriculture`; PR #40 also builds on that core. PR #38 adds analytics API and a migration named `0029_observation_media_assets.sql`.
- **Web analytics and plant/soil health UI:** PR #39 and PRs #41, #43, #45 use a separate `workstream/ui-dashboard-foundation` / platform UI chain.
- **Operational/financial UI chain:** PRs #46–#65 form a long stacked chain from care scheduling through growth/plant health, harvest quality, inventory, sales, traceability and Command Center UI.
- **Care/recovery/decision-support/finance chain:** PR #68 onward forks from the care-template base and continues through field completion, harvest integrity, performance read models, recovery intelligence, weather context, finance, and costing PRs #97–#108.
- **Security/CIME/migration governance:** PRs #29, #30, #35 and #37 represent a separate security and execution-engine integration stream with explicit schema and worker-contract dependencies.

This is a partial classification from the observed PR base/head graph, not a claim that every branch dependency has been exhaustively resolved.

### 12.2 Proven migration-number collision — P0

PR #37 already contains:
`database/migrations/0029_cime_outbox_dispatcher_fenced.sql`

PR #38 independently adds:
`database/migrations/0029_observation_media_assets.sql`

These are two different semantic migrations assigned the same canonical number on diverged branches. They cannot coexist in a single ordered migration directory. Do not solve this by renaming a file only: inspect dependencies, SQL object references, migration runners, smoke tests, and schema assumptions, then allocate a unique number in the canonical ledger and update every runner from one manifest.

### 12.3 Diverged histories — no wholesale merge

Commit comparisons against PR #37 show:
- PR #38 head `64ca3bf...`: diverged from PR #37, 46 commits ahead and 22 behind from the common merge base.
- PR #39 head `00480cc...`: diverged from PR #37, 75 commits ahead and 29 behind from the common merge base.
- PR #108 head `f53ae33...`: diverged from PR #37, 477 commits ahead and 22 behind from the common merge base.

Therefore, PR #38, #39, and #108 cannot be treated as simple descendants of PR #37. Integration requires a deliberate merge-base/patch review and semantic reconciliation, not a blind fast-forward or wholesale merge of the newest branch.

### 12.4 Exact-head CI evidence from selected parallel streams

- PR #38 exact head: Web Application Checks, Database checks, API checks, and Local staging rehearsal all passed on pull_request event.
- PR #39 exact head: Web Application Checks passed on pull_request event. This is not evidence that its backend/database dependencies are complete.
- PR #108 exact head: API checks, Database checks and Local staging rehearsal passed on pull_request event; the corresponding push runs also passed.

These are branch-local results. They do not validate the combined integration result because the branches have diverged and contain overlapping changes.

### 12.5 Required integration disposition

1. Keep PR #37 as the leading tested application baseline, but do not merge it into `main`.
2. Build an integration candidate from the exact PR #37 SHA in an isolated branch; preserve the source branch and all source PRs.
3. Resolve the migration 0029 collision through the canonical migration ledger before importing PR #38.
4. Reconcile the separate web UI streams (#39, #41, #43, #45 and #65) against the current application shell; avoid duplicate dashboard/navigation implementations.
5. Import the #68–#108 domain/finance stream in dependency-complete slices, checking every schema/API/UI contract against the candidate baseline.
6. Keep PR #30 CIME extensions subject to the PR #35 canonical worker identity, outbox, cancellation and fencing contract.
7. Re-run all workflows on the exact combined integration head after each dependency-complete slice.

**Integration finding:** the dominant risk is not lack of code or isolated CI. It is branch divergence, duplicate migration numbering, and parallel implementations of shared application surfaces. Consolidation must be patch- and contract-driven.


## 13. Migration stream reconciliation — deeper exact-tree finding

The migration file inventories at PR #37 and PR #108 were compared directly.

### PR #37 exact tree
- 0001–0026: core, identity/sync, CIME base and agriculture;
- 0027: `knowledge_evidence_readiness_views`;
- 0028: `care_task_cancellation_activity`;
- 0029: `cime_outbox_dispatcher_fenced`.

### PR #108 exact tree
- 0001–0026: shared core, identity/sync, CIME base and agriculture;
- 0027 is absent from the migration directory;
- 0028: `care_task_cancellation_activity`;
- 0029: `observation_media_assets`;
- 0030–0043: plant health, soil health, agronomy evidence, care templates/completion, harvest quantity/stock/sales, farm inputs, care outcomes, metric interpretation and historical growth-stage snapshots;
- 0044–0048: costing policy, denominator invariants, decision evidence and immutable costing-run snapshot registry.

The PR #108 Database workflow explicitly applies its listed migrations and skips 0027. Its exact-head CI passing proves that its own runner/schema sequence is internally accepted by that workflow; it does not prove parity with PR #37's migration stream.

### Consequences
1. The migration 0029 collision is confirmed: PR #37 uses it for the CIME dispatcher; PR #108 uses it for observation media.
2. PR #37's 0027 agronomy evidence-readiness view is absent from PR #108; PR #108 instead introduces a different approved agronomy read model at 0032. These are not assumed interchangeable; semantic parity and publication-guard behavior must be reviewed.
3. PR #35's proposed allocation of 0030–0034 to additive CIME capabilities is no longer compatible with PR #108's actual 0030–0034 domain migrations. The proposal must be revised against the complete latest tree; do not apply the old allocation mechanically.
4. PR #37's CIME dispatcher migration 0029 is not present in PR #108's migration directory. Its functions, grants, callers and smoke coverage must be reconciled with the later CIME worker/outbox contract before any migration number is allocated.
5. PR #108's workflow currently carries a handwritten ordered SQL list. The shared migration manifest/order guard present in the PR #37 stream is not present at the PR #108 tree path checked. A single manifest or common runner is required before declaring migration parity.

**P0 disposition:** do not rename 0029 to an arbitrary higher number and do not merge either migration stream wholesale. First define the canonical target schema and worker/outbox state machine, decide whether the newer 0032 agronomy read model supersedes 0027, then allocate every migration exactly once and update all CI, API integration, staging, developer and deployment runners together.


## 14. Isolated reconciliation candidate branch

Created `integration/tsrfarm-reconciliation-candidate` from exact PR #37 head `fe8836cfa05d8b9326a16bc30c43559443767477`. A Git compare confirms the candidate branch currently points to the identical commit (zero ahead/behind; no code modifications). This preserves PR #37 as the source review branch while providing a separate target for controlled reconciliation work.

The candidate branch is a staging/integration workspace only. It inherits the migration and base-drift caveats above; its creation does not approve PR #37, approve migrations 0005–0006, or authorize any merge, production database action, or deployment.


## 15. Executed integration slice — CIME outbox and CI parity

An isolated full-domain candidate was created from PR #108 exact head and advanced without modifying `main` or the PR #108 source branch.

**Candidate branch:** `integration/tsrfarm-full-domain-candidate`  
**Validated exact head:** `5548edaeb8745c605e92f6480509d4646811f1d8`  
**Validation PR:** https://github.com/galleryabah-source/TSRFarm/pull/113

### Code changes
- Ported PR #37's CIME fenced outbox dispatcher to `0049_cime_outbox_dispatcher_fenced.sql` after verifying migrations 0023, 0024 and 0025 are byte-identical between PR #37 and PR #108.
- Added `database/tests/cime_outbox_dispatcher_smoke.sql` for least-privilege function access, stale lease-generation rejection, current-generation acknowledgement and terminal-state protection.
- Fixed API PostgreSQL integration runner parity: it previously stopped at migration 0047 and omitted the 0048 costing snapshot migration and smoke test. It now applies and tests 0048 and 0049.
- Added migration parity guard `scripts/db/check-migration-order.sh`; it checks duplicate numeric prefixes, strict numeric ordering, and exact migration sequence parity across the migration directory, API PostgreSQL runner, Database CI and disposable staging runner.
- Added the parity guard to API, Database CI and staging workflows; added integration-branch workflow triggers.
- Extended `database/tests/runtime_security_smoke.sql` to audit the three new CIME SECURITY DEFINER functions, owner/search_path/ACL boundaries and updated exact function inventories (14→17 audited functions, 7→10 SECURITY DEFINER functions, 15→18 total schema functions).

### Exact-head CI evidence — all PR workflows passed
- API checks: success (TypeScript build, unit tests, PostgreSQL API integration, browser sync E2E).
- Database checks: success (migration replay, RLS, runtime ACL/function inventory, CIME outbox smoke).
- Web Application Checks: success.
- Local staging rehearsal: success (disposable PostgreSQL; no remote Supabase/production database contacted).

The migration parity guard passed in the API, Database and staging workflows. The database and API integration runners applied migrations 0048 and 0049 from an empty PostgreSQL 16 database. The local staging rehearsal also completed successfully.

### Validation disposition
This is a validated, bounded integration slice on the PR #108 lineage. It does not resolve the larger PR #37 versus PR #108 history divergence, the encyclopedia migration approval boundary, complete UI stream integration, Android readiness, production Supabase verification, backup/restore acceptance, or release gates. PR #113 remains draft; do not merge it into the feature base or `main` without owner review.

**Updated status:** CIME outbox dispatcher and migration-runner parity are implemented and CI-validated on the isolated full-domain candidate. The larger application consolidation remains in progress.


## 16. Web/Command Center integration review

A direct tree and API-contract comparison was completed for PR #39 (analytics dashboard) and PR #65 (Farm Command Center/navigation) against the full-domain candidate.

### Existing candidate capability
The full-domain candidate already contains:
- tenant Command Center read model and UI;
- cycle performance and harvest/stock/sales/ledger traceability;
- Recovery Intelligence and decision-support evidence panels;
- plant-health case/assessment panel;
- role-aware finance/inventory visibility;
- web farm management and farm operations.

The material gap is a single navigation layer and several supporting workspaces, not absence of a Command Center read model.

### Parallel UI stream findings
- PR #65 has a useful unified navigation pattern and additional care calendar, growth timeline, plant-health workflow, productivity comparison, and cycle performance components.
- PR #39 adds analytics dashboard, crop encyclopedia, and device management components.
- These branches modify shared files such as `apps/web/src/app/page.tsx`, `globals.css`, `farm-management.tsx`, and `farm-operations.tsx`; wholesale merging would overwrite or regress the more recent full-domain Command Center and finance/evidence panels.
- PR #65 and the full-domain candidate share migrations 0028–0033 but diverge from 0034 onward. PR #65 uses 0034–0041 for plant-health links/followups, planting-cycle area snapshot, harvest breakdown, stock/sales receivables, request hash and stocktake. The candidate uses 0034–0041 for structured care completion evidence, care-task media, harvest reconciliation/stock-sales ledger, farm-input inventory and care outcome evidence. These are semantic migration conflicts, not simple file conflicts.
- PR #39's analytics dashboard calls `/analytics/overview` and `/analytics/trends`; these routes are not present in the full-domain candidate's route inventory. Do not import that dashboard until a canonical analytics contract exists.
- PR #39's crop encyclopedia calls `GET /api/v1/crops` and `GET /api/v1/crops/:code`; both routes exist in the candidate.
- PR #39's device management calls tenant sync-device endpoints for list, activate, enrollment reissue, credential rotation, assignment and revoke; matching routes exist in the candidate's `devices.ts`.
- PR #65's care-calendar endpoint is not present in the candidate route inventory. The candidate does expose cycle-scoped care tasks, but a tenant-wide calendar requires a deliberately designed read model/route or a bounded UI built from authorized cycle data.
- PR #65's plant-health workflow calls assessment, follow-up and status endpoints; the candidate currently exposes case list/create and assessment list/create. Follow-up/status UI must not be ported as if those endpoints already exist.

### Executed bounded UI slice
PR #114 adds a sticky, horizontally scrollable navigation bar to the full-domain candidate and stable anchors for the sections already implemented: Command Center, farm/plot, planting cycles, monitoring, cycle performance, care/harvest/finance operations, plant health, Recovery Intelligence and decision support.

**PR:** https://github.com/galleryabah-source/TSRFarm/pull/114  
**Exact head:** `ac8a6d1c835ed97456f8fb4007dfc246da8db65c`  
**Validation:** Web Application Checks passed (offline sync tests, lint, Next.js build); Database checks passed. No API/schema changes were made in this slice.

### Next UI slices
1. Port Crop Encyclopedia and Device Management components only after confirming their request/response contracts and role gates against the candidate API; these have matching route families.
2. Design a canonical tenant care-calendar read model before importing PR #65's calendar component.
3. Extend plant-health follow-up/effectiveness workflow only after its API and migration contracts are explicitly added to the candidate's existing schema sequence.
4. Build analytics dashboard from canonical Command Center/analytics read models; do not add a second KPI calculation source.
5. Keep PR #65 migration 0034–0041 changes out of the candidate until each capability is semantically reconciled with the existing 0034–0048 domain model.

**UI disposition:** the existing Command Center is retained; unified navigation is now implemented and validated on an isolated branch. Remaining work is selective workspace integration, not wholesale UI branch merge.


## 17. Selective workspace integration — Encyclopedia and Device Registry

A further bounded UI slice was added on top of the validated Command Center navigation branch.

**PR:** https://github.com/galleryabah-source/TSRFarm/pull/115  
**Branch:** `integration/tsrfarm-knowledge-device-workspaces`  
**Exact head:** `a3c2f2021fa6da94cd7f4cde78238aa55cfdce2a`

### Delivered
- Integrated the published Plant Encyclopedia component. It uses the existing public `GET /api/v1/crops` and `GET /api/v1/crops/:code` endpoints; the API route file SHA is identical between PR #39 and the full-domain candidate.
- Integrated Device Management for tenant owners and admins only. Its route file SHA is identical between PR #39 and the full-domain candidate.
- Added navigation anchors for the encyclopedia and device registry.
- Enforced UI visibility for device administration only when role is `owner` or `admin`, matching the API's `device:manage` permission. Field-worker/viewer sessions do not call the restricted endpoint.
- Added responsive workspace styles.

### Exact-head validation
- Web Application Checks: success — offline sync client tests, lint and Next.js build.
- Database checks: success.
- No API route or database migration changed in this slice.

### Explicit limitations
- Encyclopedia reads published database content without an AI provider, but this UI slice does not yet prove offline local-cache behavior.
- Device management remains online and administrative; device enrollment and credential values are one-time UI state, not durable browser storage.
- PR #39's analytics dashboard remains excluded because its analytics overview/trend endpoints are not present in the full-domain candidate.
- PR #65's care calendar and plant-health follow-up workflow remain excluded until canonical tenant calendar and follow-up API contracts are implemented.

**Updated UI status:** Command Center navigation, Plant Encyclopedia and Device Registry are now present in the isolated UI integration stream and pass their current web/database CI. These draft PRs are not merged to main.


## 18. Tenant-wide Care Calendar integration

A tenant-wide care calendar was added as a read-only domain slice on top of the existing canonical `care_tasks` records.

**PR:** https://github.com/galleryabah-source/TSRFarm/pull/116  
**Branch:** `integration/tsrfarm-care-calendar`  
**Exact head:** `20b3c1002e52b90baf8cec862d766d7b2a45f70f`

### Delivered
- Added `GET /api/v1/tenants/:tenantId/care-calendar` using existing care task, planting cycle, crop, plot and farm relations; no new migration or duplicate schedule table.
- Enforced `care_task:read` through `withTenantContext`, explicit actor-tenant filtering, tenant-safe joins and `Cache-Control: no-store`.
- Added Jakarta-local date boundaries, maximum 90-day inclusive range, optional status filter, 500-row cap, and deterministic ordering.
- Added integration assertions for owner, field-worker and viewer read access, active-status filtering, tenant isolation and excessive date-range rejection.
- Added the responsive Care Calendar UI to the unified navigation.
- Updated the exact Fastify route inventory and authorization matrix from 85 to 86 registered routes.

### Exact-head CI evidence — all four PR workflows passed
- API checks: success — TypeScript build/unit tests, PostgreSQL integration including calendar tests, browser sync E2E.
- Web Application Checks: success — offline sync tests, lint and Next.js build.
- Database checks: success.
- Local staging rehearsal: success using disposable PostgreSQL.

### Scope and remaining considerations
- The calendar is a read model only; it does not create, assign, complete, or reschedule tasks.
- Field workers and viewers can read the tenant calendar because the current role contract grants them `care_task:read`. Any future assignment-only visibility policy requires a separately approved permission/scope contract and tests; it must not be silently inferred in this UI.
- The result is capped at 500 rows; the UI discloses this bound. Pagination is a future improvement if real tenant volume requires it.

**Updated status:** Care Calendar is integrated and CI-validated on the isolated full-domain stream. PR #116 remains draft; no merge to main or production database action has occurred.


## 19. Growth Monitoring Timeline and web CI concurrency

A cycle-scoped Growth Monitoring Timeline was added using the existing candidate APIs for observations, cycle events and crop field guides.

**Validation PR:** https://github.com/galleryabah-source/TSRFarm/pull/118  
**Branch:** `integration/tsrfarm-growth-monitoring-verify`  
**Exact head:** `e43a3c73f6d7b43dfa1fbfcbd20ddb211429139b`

### Delivered
- Combines observation history and planting-cycle events into one chronological timeline.
- Displays recorded crop metric values and units, growth-stage changes, and observation media metadata.
- Uses existing tenant-authorized API contracts; no new route or migration.
- Metric trend charts show recorded values only; they do not interpolate missing data or assert causal treatment effectiveness.

### CI concurrency correction
The Web Application Checks workflow used a concurrency key that omitted `github.event_name`, unlike API, Database and staging workflows. Push and pull-request runs for the same branch could therefore cancel or block one another. The web workflow now separates concurrency by event type and branch.

### Exact-head validation — all PR workflows passed
- Database checks: success.
- Web Application Checks: success — dependency audit, offline sync client tests, lint and Next.js build.

Both checks completed successfully on exact head `e43a3c73f6d7b43dfa1fbfcbd20ddb211429139b`.


## 20. Current cumulative integration stack and next gates

The latest cumulative full-domain/UI stack is now represented by:

- Top branch: `integration/tsrfarm-growth-monitoring-verify`
- Exact head: `e43a3c73f6d7b43dfa1fbfcbd20ddb211429139b`
- Top PR: #118, draft, base `integration/tsrfarm-care-calendar`
- Stacked feature sequence: CIME/migration parity → Command Center navigation → Encyclopedia/Device Registry → Care Calendar → Growth Monitoring Timeline.

This stack is cumulative within the PR chain and remains separate from `main`. It is the current full-domain candidate for continued module-level integration, but it is not yet reconciled with the separate PR #37 historical application baseline. PR #110 remains the explicit comparison record and is non-mergeable pending semantic reconciliation.

### Next work, in order
1. **Plant-health effectiveness/follow-up contract:** inspect PR #65 migrations 0034–0035 against the current plant-health cases, assessments, care outcomes and recovery intelligence. Design a canonical API and evidence model before importing UI.
2. **Analytics read model:** design overview/trend endpoints from the existing Command Center canonical data. Do not add a second source of KPI calculations or import PR #39's dashboard until its route contract is implemented and reconciled.
3. **Encyclopedia offline behavior:** add versioned local cache and freshness/invalidations if offline encyclopedia access is required; keep PostgreSQL published profiles as the canonical source and AI optional.
4. **Farmer workflow E2E:** prove farm → plot → planting cycle → observation → care task → completion → harvest → stock → sale → ledger in one browser session, with owner/admin/field-worker/viewer permission boundaries.
5. **Cross-stream migration reconciliation:** compare PR #37, PR #108 and PR #65 semantics; create one ordered migration manifest/runner before selecting a final canonical integration base.
6. **Release hardening:** complete route × role × object authorization matrix, backup/restore rehearsal, observability, performance, Android decision and pilot UAT.

No further feature branch should be merged wholesale. Each next slice must be dependency-complete, tenant-safe, tested at its exact head and stacked on the cumulative candidate. Production gates remain closed.
