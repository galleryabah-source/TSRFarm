# TSRFarm — Verified Implementation Status

**Evidence date:** 2026-12-26  
**Repository:** `galleryabah-source/TSRFarm`  
**Purpose:** Evidence ledger for the current implementation work. This document supplements `PRODUCT_BLUEPRINT.md` and `ROADMAP.md`; it does not replace the roadmap baseline or authorize merge/deployment.

## 1. Executive status

TSRFarm has substantial working vertical slices in tenant identity and authorization, crop-cycle operations, offline synchronization, PostGIS plot boundaries, plant/soil health evidence, care execution, harvest traceability and cycle economics. The remaining release risk is no longer primarily feature count: it is end-to-end acceptance, runtime authorization evidence, hosted infrastructure proof, browser UAT, agronomy review and operational readiness.

No production deployment is evidenced by this status. No merge to `main` is authorized by this document.

## 2. Active implementation pull requests

| Workstream | PR | Exact head checked | State | Verified CI evidence | Remaining acceptance |
|---|---:|---|---|---|---|
| MapLibre + PostGIS GIS | [#195](https://github.com/galleryabah-source/TSRFarm/pull/195) | `b0821642ec7a66ae733392122a293f41a52e086e` | Open, Draft, not merged | Web checks, PostGIS capability smoke, PostgreSQL migration/RLS all successful | Browser visual UAT; select and validate production basemap/style provider, attribution, availability and service terms; set HTTPS `NEXT_PUBLIC_TSRFARM_MAP_STYLE_URL` in the intended environment |
| Offline boundary synchronization | [#196](https://github.com/galleryabah-source/TSRFarm/pull/196) | `221cdbb5e9744fdab041f2f83185267e7961623c` | Open, Draft, not merged | API build/test, PostgreSQL integration, browser sync E2E, disposable PostgreSQL rehearsal, database and PostGIS checks successful | Field-device/browser UAT under real intermittent connectivity; verify recovery and conflict-resolution usability |
| Route authorization and Plant Health security | [#197](https://github.com/galleryabah-source/TSRFarm/pull/197) | `addfb2b0e6c77ca1dffbc86750272b0340db999c` | Open, Draft, not merged | Exact-head push: API `51942847166`, Database `51942847134`; exact-head PR: API `51942853987`, Database `51942853982`, Local staging `51942853932` — all successful. API unit/build, PostgreSQL integration, browser sync E2E, container image build, migration/RLS and disposable staging passed. Route matrix mapping integrity test: 35 passed, 0 failed. | Commit reviewed API lockfile; update Dockerfile to `npm ci`; complete executable route × role × method × object acceptance and human review |

CI statements above apply only to the exact commit SHAs shown. PR #197 exact head `addfb2b0e6c77ca1dffbc86750272b0340db999c` has fresh successful push and pull_request API/Database checks plus disposable staging rehearsal. The route runtime matrix and authorization manifest are now included in API workflow path filters. A later code commit requires fresh checks.

| CI branch-filter hardening | [#198](https://github.com/galleryabah-source/TSRFarm/pull/198) | `2d1908e03f3325dbbef745a61eb79e06a69334ee` | Open, Draft, not merged | API and Database checks successful on both push and pull_request events (exact head `2d1908e03f3325dbbef745f029b315583a84728a`) | Must be accepted into the `sync/**` target branch before PR #195 can inherit its corrected API PR-event filter; no merge performed |

## 3. Security work completed in PR #197

- Static route authorization inventory is aligned with registered handlers and the source-parity test checks the canonical permission contract.
- The 91-entry runtime test matrix now validates route identity, suite-file existence and named candidate test declarations. Candidate references are still explicitly non-acceptance evidence; every row remains `suite_candidate_only_not_route_accepted` and the matrix remains `OPEN_NOT_ACCEPTANCE`.
- Candidate test references have been mapped to the existing farm/plot, cultivation, operations, Plant Health, Soil Health, identity and device/sync integration suites. These references require route-specific assertion review before any acceptance status can change.
- Parser handles statically enumerable permission branches and fails closed on unsupported dynamic expressions.
- Runtime hard-delete privileges are revoked from the application role by migration; a catalog-driven assertion now checks effective DELETE denial across all current application relations (`r/p/v/m/f`) under the actual runtime login. The assertion runs in Database CI and the disposable local staging rehearsal.
- API workflow PR filters now include GIS/sync target branches and Docker/staging path changes on PR #197; PR #198 carries the corresponding fix for the sync integration base used by PR #195.
- Plant Health integration coverage now exercises viewer denial without writes, field-worker creation, agronomist expert review, cross-tenant nested resource rejection, idempotent follow-up replay/conflict, closed-case restrictions, and rollback when audit insertion is deliberately failed.
- Exact-head CI for code commit `af13a57f90849db488b519f029b315583a84728a` is green on both push and pull_request events: API checks, Database checks, and Local staging rehearsal.

Static source parity and CI are necessary but not sufficient proof that every business authorization decision is correct. Continue runtime tests for all six tenant roles against critical permission families. Denied operations must leave domain rows, audit records, ledger entries, sync receipts and outbox state unchanged.

## 3A. Reproducible API dependency checkpoint

- The API CI resolver generated `apps/api/package-lock.json` with Node.js 22/npm 10 and validated the generated dependency graph using `npm ci` on the earlier exact head `a7c57738d20dbfb6697af92020de666a3c6f36ff`.
- The generated lockfile was uploaded as the short-lived Actions artifact `tsrfarm-api-package-lock` for review; it is not committed to the branch.
- The current workflow prefers `npm ci` when a committed lockfile exists, but the Dockerfile still uses `npm install --no-package-lock` and therefore remains non-reproducible.
- Do not mark the container dependency gate complete until the exact generated lockfile is committed, Dockerfile uses `npm ci`, and the exact resulting container build passes.

## 4. Architecture and domain slices already represented in the repository

- Tenant-scoped identity, membership, role/permission model, transaction-local tenant context, RLS and composite tenant foreign keys.
- Planting-cycle lifecycle, observations, measurement validation, media references and offline synchronization primitives.
- Versioned care templates, task assignment/completion evidence, treatment records and care outcome evaluations.
- Plant-health cases, assessments, execution links and append-only effectiveness follow-ups.
- Soil health samples and approved agronomic interpretation evidence.
- MapLibre plot boundary editing backed by PostGIS, revision history and mutation receipts.
- Boundary offline queue, conflict review and atomic replacement operation.
- Harvest quantity reconciliation, stock movement/sales traceability, input inventory and ledger-backed cycle profitability.
- Read-only Recovery Timeline, Recovery Intelligence and Agricultural Decision-Support evidence aggregation.
- Continuous Intelligence & Maintenance Engine (CIME) governance, leases, fenced outbox processing and worker tests.
- Curated crop encyclopedia records stored in PostgreSQL; the published catalog is designed to remain available without an AI provider.

These are code/CI-backed slices, not a claim that every product workflow has completed browser or field acceptance.

## 5. Cloudflare + Supabase deployment gate

The accepted target direction remains documented in ADR 0001. It is not yet a deployed environment.

Required evidence before staging or production:
1. Dedicated TSRFarm Supabase staging project; never reuse unrelated application projects.
2. Real Supabase Auth access-token issuer, audience and JWKS verification.
3. Migrations applied from an empty database using a migration identity separate from the least-privilege runtime role.
4. RLS and two-tenant isolation tests against the actual staging service configuration.
5. Private media upload/download authorization and tenant-boundary tests.
6. A supported Fastify API compute/connectivity proof for Cloudflare and Supabase PostgreSQL. Cloudflare edge routing alone does not host the Fastify API.
7. Web login, tenant selection, offline capture, retry, conflict, logout and session-expiry browser acceptance.
8. Backups, restore rehearsal, observability, rate limits, retention policy and incident runbooks.
9. Explicit owner approval for production provisioning, deployment and release.

No credentials, secrets, production DNS changes, project provisioning or production migrations are included in the current work.

## 6. Release blockers and next sequence

### P0 — Close security acceptance
- Add role/permission runtime probes for high-risk mutations and read surfaces.
- Verify foreign nested IDs are rejected consistently.
- Prove denied mutations do not create side effects.
- Test pooled connection tenant-context cleanup and cross-request isolation.
- Review every exception in the route authorization manifest with a human owner.

### P1 — Complete GIS and offline field UAT
- Select a basemap provider with a clear production usage/attribution policy.
- Validate boundary editing, revisions, conflict resolution and offline recovery in supported browsers/devices.
- Confirm accessible controls, error states and performance for large/multipart boundaries.

### P1 — Prove hosted architecture in staging
- Create only a dedicated staging environment after explicit provisioning approval.
- Validate Supabase Auth and PostgreSQL connectivity.
- Demonstrate a deployable API runtime; do not assume Cloudflare Workers can run the current Fastify service without a compatibility proof.

### P2 — Product and agronomy acceptance
- Complete real farmer/agronomist workflow review.
- Validate crop profiles, growth stages, metric units, care templates and plant-health language with qualified agronomy reviewers.
- Complete Android/mobile strategy and device testing; browser IndexedDB sync does not by itself constitute an Android release.

### P2 — Commercial and operational readiness
- Subscription/entitlement and usage metering.
- Tenant export/deletion lifecycle and privacy controls.
- Backup restore, observability, support and incident runbooks.
- Pilot baseline and measurable acceptance report.

## 7. Progress measurement

Progress is reported by workstream, not as a single misleading whole-product percentage. Percentages below are engineering estimates based on implementation and automated evidence; they are not production-readiness scores.

| Workstream | Estimated implementation progress | Qualification |
|---|---:|---|
| Core field operations and lifecycle | 82% | Strong API/database slices; end-user workflow acceptance remains |
| GIS + PostGIS | 90% | Core map/boundary slice and CI present; provider and visual UAT open |
| Offline sync, including boundaries | 90% | Queue, retry, conflict and E2E coverage; field-device acceptance open |
| Security + tenant isolation | 88% | Static parity and selected runtime tests green; broader adversarial coverage remains |
| Cloudflare/Supabase hosting | 25% | Target architecture recorded; hosted staging and API runtime proof not completed |
| Product release readiness | 45% | Many domain slices exist; pilot, agronomy review, mobile and operations gates remain |

Do not average these figures into a production-readiness percentage. Hosting, field UAT and operational gates are release-critical even when feature implementation is advanced.

## 8. Change-control boundary

- Keep PRs Draft until their acceptance evidence is reviewed.
- Do not merge to `main`, provision hosted infrastructure, change production DNS, apply production migrations or deploy without explicit owner approval.
- Preserve the canonical roadmap baseline. Record progress as dated evidence rather than silently rewriting phase commitments.

## 9. Runtime authorization evidence update — 2026-12-26

- Route ID 3, `GET /api/v1/identity/me`, is now the first route recorded as `route_runtime_accepted` in `docs/ROUTE_RUNTIME_TEST_MATRIX_2026-12-26.json`.
- Evidence is the named PostgreSQL integration test `identity discovery exposes only active memberships and active tenants`, executed successfully in API PR workflow run `51944430773` (job `api-postgres-integration`) on code head `5bf1e971efe267e354109c3bfa63e3a3677342d1`.
- Assertions cover issuer+subject identity binding, foreign issuer rejection, active membership/tenant filtering, disabled-user denial, concurrent account-deactivation serialization, and no-store response headers. The identity route has no tenant role matrix; the matrix records the applicable OIDC identity contract instead.
- Exact-head push and pull-request workflows are green: API checks, Database checks, and Local staging rehearsal (six workflow runs total). API integration reported 49 tests, 0 failures; the sync-client suite reported 51 tests, 0 failures. API unit-only job intentionally skips DB-dependent identity integration; the PostgreSQL integration job executes it and passed.
- The other 90 route rows remain `suite_candidate_only_not_route_accepted`; overall matrix status remains `OPEN_NOT_ACCEPTANCE`. No PR merge, production migration, hosted provisioning or deployment was performed.
- Reproducible Docker dependency installation remains open: the repository still lacks a committed `apps/api/package-lock.json`, and `Dockerfile` still uses `npm install --no-package-lock`. The CI-generated lockfile artifact is not a substitute for a reviewed, tracked lockfile.

## 10. Route acceptance expansion — exact head cb034e3feef9fde8496c9e5eccb50d27ec4e2ad2

- The route runtime matrix now distinguishes three evidence states: `route_runtime_accepted`, `route_handler_contract_accepted`, and `suite_candidate_only_not_route_accepted`. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- Runtime-accepted route IDs: 3 and 20–26 (8 routes): OIDC identity discovery, tenant farm read/create/update, farm plot read/create/update, and plot archive. All seven farm/plot routes reference the named `tenant farm and plot API enforces membership, role permissions and RLS with pooled connections` test in `tenant.integration.test.ts`.
- The tenant integration test ran against the disposable PostgreSQL database with the `app_runtime_ci` login. It exercises the six-role outcomes, foreign tenant and parent-object IDs, pooled connections, and before/after checks that denied writes do not change domain/audit state. Exact-head PR API integration run `51951078116`, job `api-postgres-integration`, reported 49 tests, 0 failures; the named tenant and identity tests passed.
- Route ID 2 (`GET /api/v1/crops/:code`) is separately recorded as `route_handler_contract_accepted`, not database runtime accepted. Its Fastify HTTP handler test uses a mocked Pool and proves the public route, published-view query, parameterized crop code and 404 behavior. Exact-head API PR run `51951078116`, job `api-build-and-test`, reported 35 pass, 0 failures. It does not prove live PostgreSQL grants or RLS.
- Exact-head checks for `cb034e3feef9fde8496c9e5eccb50d27ec4e2ad2` are green: Push API `51951072984`, Push Database `51951072943`, PR API `51951078116`, PR Database `51951078228`, and PR Local staging `51951078158`. Container image build, browser sync E2E, PostgreSQL integration, migration/RLS, PostGIS and disposable staging rehearsal all succeeded.
- Current matrix: 8 runtime-accepted routes, 1 handler-contract route, 82 candidate-only routes. This is not complete 91-route acceptance and does not authorize merge or release.
- Lockfile/Docker reproducibility remains OPEN. Current CI artifact `17910627461` contains the generated 45,740-byte npm lockfile (SHA-256 `453fb9e78cb3b10b52b335ca9a14c45933e73e1974277fbe93a4ac42431cd710`), but the lockfile is not committed; root `Dockerfile` still installs with `npm install --no-package-lock`.

## 11. Inventory receipt authorization and atomicity — exact head e643ed389e16b8081dd67c0ae12008767c9e3761

- Route ID 10, `POST /api/v1/tenants/:tenantId/farm-inputs/:itemId/receipts`, is now recorded as `route_runtime_accepted`.
- The evidence is the named integration test `agricultural operations enforce role, assignment, cycle integrity and offline idempotency` in `operations.integration.test.ts`, executed against disposable PostgreSQL through `app_runtime_ci`.
- The test proves owner receipt creation; denies agronomist, field_worker and viewer with 403; confirms denied attempts leave movement count, stock balance and audit count unchanged; injects an audit failure after movement insertion and verifies transaction rollback and non-persistence of the failed mutation ID; and verifies a foreign tenant cannot use a guessed inventory-item UUID to read or post receipts.
- Exact-head PR API integration run `51951428727`, job `api-postgres-integration`, reported 49 tests, 0 failures. The named operations integration test passed. Push API run `51951421693` also passed.
- Exact-head checks for this change are green: Push API `51951421693`, Push Database `51951421761`, PR API `51951428727`, PR Database `51951428719`, and PR Local staging `51951428720`.
- Matrix totals: 9 runtime-accepted routes (IDs 3, 10, 20–26), 1 handler-contract route (ID 2), and 81 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; sibling inventory create/list/movement/consumption routes are not accepted by receipt-route evidence.
- Lockfile/Docker reproducibility remains OPEN: generated lockfile artifact is not committed, and Dockerfile still uses unlocked `npm install --no-package-lock`.

## 12. Harvest stock-lot sale authorization and atomicity — exact code head e643ed389e16b8081dd67c0ae12008767c9e3761

- Route ID 66, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales`, is now recorded as `route_runtime_accepted` in the route runtime matrix.
- Evidence is the named PostgreSQL integration test `agricultural operations enforce role, assignment, cycle integrity and offline idempotency` in `operations.integration.test.ts`, executed against disposable PostgreSQL through `app_runtime_ci`.
- The HTTP test directly verifies owner allow and 403 denial for agronomist, field_worker and viewer. The separate reviewed tenant-role permission contract confirms owner, admin and farm_manager possess `ledger:write`; agronomist, field_worker and viewer do not.
- Object authorization probes verify that a guessed stock-lot UUID from another tenant and a stock lot addressed through a different planting cycle both return 404 without persisting a sale/idempotency receipt or changing stock, movement, ledger or audit evidence.
- Business invariants cover oversell rejection, identical replay, conflicting mutation-key rejection, concurrent row-lock serialization, and rollback after injected stock-movement and final-audit failures. The rollback assertions verify sale, stock balance, movement, revenue ledger, audit and idempotency evidence remain atomic.
- Exact-code-head checks are green: push API `51951421693`, push Database `51951421761`, PR API `51951428727`, PR Database `51951428719`, and Local staging rehearsal `51951428720`. The API PostgreSQL integration job in PR run `51951428727` passed 49 tests, 0 failures.
- Matrix totals are now 10 runtime-accepted routes (IDs 3, 10, 20–26, 66), 1 handler-contract route (ID 2), and 80 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; GET sales history, stock-lot listing and stock-lot receipt remain separate unaccepted routes.
- This is evidence for the code head above, not proof that the latest documentation-only PR head has been rerun. PR #197 remains Draft/Open/unmerged. The committed API lockfile and Docker `npm ci` reproducibility gate also remain open.

## 13. Harvest stock-lot sales-history read authorization — exact code head e643ed389e16b8081dd67c0ae12008767c9e3761

- Route ID 65, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales`, is now recorded as `route_runtime_accepted`.
- The same named PostgreSQL integration test used for route 66 directly verifies that a viewer with `ledger:read` can read the committed sale history, while a guessed stock-lot UUID from another tenant and a stock lot addressed through a different cycle both return 404.
- The tenant-role permission contract separately confirms viewer has `ledger:read` and field_worker does not. The route evidence is limited to the sales-history read; it does not accept stock-lot listing or stock-lot receipt routes.
- Exact code head `e643ed389e16b8081dd67c0ae12008767c9e3761` passed API PostgreSQL integration in PR run `51951428727` (49 passed, 0 failed), with push API `51951421693`, push Database `51951421761`, PR Database `51951428719` and Local staging rehearsal `51951428720` also successful.
- Matrix totals are now 11 runtime-accepted routes (IDs 3, 10, 20–26, 65–66), 1 handler-contract route (ID 2), and 79 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.

## 14. Stock-lot collection authorization and tenant isolation — exact code head e84ccba6e8663a3e485d93ba47da44303b50cdac

- Route ID 64, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test was expanded to exercise the registered collection endpoint under all six reviewed roles: owner, admin, farm_manager, agronomist, field_worker and viewer. All six are expected to hold `harvest:read`.
- The collection endpoint is also tested with a valid foreign tenant/cycle and with a different cycle in the same tenant. Both return an empty collection and do not disclose the stock lot belonging to the original tenant/cycle.
- Exact code head `e84ccba6e8663a3e485d93ba47da44303b50cdac` passed push API `51952693607`, push Database `51952693557`, push Local staging `51952693554`, PR API `51952699104`, PR Database `51952699216` and PR Local staging `51952699083`. The API PostgreSQL integration job passed; the named operations test completed successfully. Container image build, browser sync E2E, database migration/RLS, PostGIS smoke and disposable staging rehearsal also passed.
- Matrix totals are now 12 runtime-accepted routes (IDs 3, 10, 20–26, 64–66), 1 handler-contract route (ID 2), and 78 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- This evidence is specific to the stock-lot collection GET route. Harvest-to-stock receipt route ID 63 remains independently unaccepted. PR #197 remains Draft/Open/unmerged; lockfile/Docker dependency reproducibility remains open.

## 15. Harvest-to-stock receipt authorization and tenant boundary — exact code head 8a278c107d97c723ee2366c866e68d5f8e96ef4d

- Route ID 63, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/stock-lot`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test was extended to verify field-worker creation, 403 denial for agronomist and viewer, and before/after invariance of stock-lot, movement, audit and idempotency evidence for denied requests.
- A valid foreign tenant/cycle cannot receive a harvest UUID owned by another tenant (404); a harvest from a different planting cycle in the same tenant also returns 404. Neither attempt creates a stock lot, movement, audit event or idempotency receipt.
- The test also verifies exact retry replay and rejects a second distinct receipt for an already-stocked harvest with `409 HARVEST_ALREADY_STOCKED`.
- Exact code head `8a278c107d97c723ee2366c866e68d5f8e96ef4d` passed API PR run `51952981322` including PostgreSQL integration, API build/unit, browser sync E2E and container image build; Database PR run `51952981294` passed migration/RLS and PostGIS; Local staging PR rehearsal `51952981288` passed. The named operations integration test passed in the API PostgreSQL job.
- Matrix totals are now 13 runtime-accepted routes (IDs 3, 10, 20–26, 63–66), 1 handler-contract route (ID 2), and 77 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- This evidence is specific to harvest-to-stock receipt. Farm-input movements/consumption and other inventory routes remain separate acceptance units. PR #197 remains Draft/Open/unmerged; committed API lockfile and Docker `npm ci` reproducibility remain open.

## 16. Farm-input consumption authorization and atomic ledger integrity — exact code head a49c5dcbccf8d78a93e8ab276a2ad83b68d48c51

- Route ID 11, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/farm-inputs/:itemId/consumptions`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test was expanded to verify 403 denial for agronomist, field_worker and viewer, with before/after invariance of inventory movements/balance, expense ledger and audit state.
- A guessed Beta-owned inventory item cannot be consumed through an Alpha tenant/cycle URL (404); the Beta movement count and stock balance are checked under an explicit Beta tenant RLS context and remain unchanged.
- Existing assertions also prove weighted-average expense ledger posting, exact idempotent replay, overspend rejection, concurrent stock serialization, conflicting mutation-key rejection, and full rollback when movement insertion fails after the expense ledger write. A failed mutation key is not persisted.
- Exact code head `a49c5dcbccf8d78a93e8ab276a2ad83b68d48c51` passed push API `51953384552`, push Database `51953384526`, push Local staging `51953384611`, PR API `51953389771`, PR Database `51953389774` and PR Local staging `51953389701`. The API PostgreSQL integration job reported 51 tests, 51 passed, 0 failed; the named operations test passed.
- Matrix totals are now 14 runtime-accepted routes (IDs 3, 10–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 76 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- This evidence is limited to farm-input consumption. Farm-input list/create and movement-history routes remain independent acceptance units. PR #197 remains Draft/Open/unmerged; committed API lockfile and Docker `npm ci` reproducibility remain open.

## 17. Farm-input movement-history read authorization — exact code head 2022f251eee16d4bd233e8af073454d5e1703e1f

- Route ID 9, `GET /api/v1/tenants/:tenantId/farm-inputs/:itemId/movements`, is now recorded as `route_runtime_accepted`.
- The PostgreSQL integration test explicitly exercises the registered route under all six roles: owner, admin, farm_manager, agronomist and viewer receive 200; field_worker receives 403 because it lacks `ledger:read`.
- Foreign-tenant probes verify that another tenant cannot discover the input item or its movement history, including when a Beta-owned item UUID is guessed through an Alpha tenant URL.
- Exact code head `2022f251eee16d4bd233e8af073454d5e1703e1f` passed push API `51953694573`, push Database `51953694542`, push Local staging `51953694585`, PR API `51953699723`, PR Database `51953699753` and PR Local staging `51953699714`. The API PostgreSQL integration job reported 51 tests, 51 passed, 0 failed; the named operations test passed.
- Matrix totals are now 15 runtime-accepted routes (IDs 3, 9–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 75 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- This evidence is limited to movement-history GET. Farm-input collection and creation remain separate acceptance units. PR #197 remains Draft/Open/unmerged; committed API lockfile and Docker `npm ci` reproducibility remain open.

## 18. Farm-input inventory collection authorization and tenant isolation — exact code head 09ee875b2ef32627fb01ac6429ada31608d920b0

- Route ID 7, `GET /api/v1/tenants/:tenantId/farm-inputs`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test exercises the collection route under all six reviewed roles: owner, admin, farm_manager, agronomist and viewer receive 200; field_worker receives 403 because it lacks `ledger:read`.
- Tenant collection isolation is checked in both directions: Alpha's inventory response does not disclose the Beta-owned item, while Beta owner can see that item through the Beta tenant collection.
- Exact code head `09ee875b2ef32627fb01ac6429ada31608d920b0` passed push API `51953989042`, push Database `51953988901`, push Local staging `51953988908`, PR API `51953995293`, PR Database `51953995281` and PR Local staging `51953995288`. The API PostgreSQL integration job reported 51 tests, 51 passed, 0 failed; the named operations test passed.
- Matrix totals are now 16 runtime-accepted routes (IDs 3, 7, 9–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 74 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`.
- This evidence is limited to farm-input collection GET. Farm-input creation remains a separate acceptance unit. PR #197 remains Draft/Open/unmerged; committed API lockfile and Docker `npm ci` reproducibility remain open.

## 19. Farm-input inventory creation authorization — exact code head 121bc1026b93fb7a51c297f8d2e465a5353449ca

- Route ID 8, `POST /api/v1/tenants/:tenantId/farm-inputs`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test exercises the registered route with an owner-positive create (HTTP 201), then verifies agronomist, field_worker and viewer receive HTTP 403.
- The test snapshots the owner's inventory collection before and after denied creation attempts and asserts the item IDs remain identical, proving the denied requests did not persist new inventory items.
- A valid Alpha owner attempting to create inventory under the Beta tenant URL receives HTTP 403. This verifies tenant membership scope denial; it is not represented as a foreign-object 404 test.
- The six-role permission contract separately confirms `ledger:write` is granted only to owner, admin and farm_manager. The direct positive route request in this case is owner; admin/farm_manager route-specific positive HTTP calls are not claimed by this evidence.
- Exact code head `121bc1026b93fb7a51c297f8d2e465a5353449ca` passed API PR run `51955269290`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51955269223` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51955269204` passed. Matching push checks also passed: API `51955264993`, Database `51955264988`, Local staging `51955264998`.
- Matrix totals are now 17 runtime-accepted routes (IDs 3, 7–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 73 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 20. Command-center role authorization and conditional data disclosure — exact code head eaeaae04d4ac4f5d245d920ed731d9e425566b87

- Route ID 4, `GET /api/v1/tenants/:tenantId/command-center`, is now recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test exercises the registered route under all six reviewed tenant roles: owner, admin, farm_manager, agronomist, field_worker and viewer. All receive HTTP 200 under `farm:read`.
- The test verifies conditional disclosure: owner, admin, farm_manager, agronomist and viewer receive finance/inventory fields under `ledger:read`; field_worker receives HTTP 200 but financial and inventory fields are `null`.
- All six roles receive care alerts under `care_task:read`. A Beta owner attempting to read the Alpha tenant command-center URL receives HTTP 403.
- Owner financial totals are checked against committed stock-sale ledger entries; gross margin is checked against total revenue minus total cost.
- Exact code head `eaeaae04d4ac4f5d245d920ed731d9e425566b87` passed API PR run `51955823846`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51955823840` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51955823817` passed. Matching push checks also passed: API `51955819182`, Database `51955819237`, Local staging `51955819180`.
- Matrix totals are now 18 runtime-accepted routes (IDs 3, 4, 7–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 72 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 21. Analytics overview and trends authorization — exact code head c6480aaef9caf6874dca4fdc9e35c8547e2e96f2

- Route IDs 5 and 6, `GET /api/v1/tenants/:tenantId/analytics/overview` and `GET /api/v1/tenants/:tenantId/analytics/trends`, are now independently recorded as `route_runtime_accepted`.
- The operations PostgreSQL integration test exercises both registered routes under all five permitted roles: owner, admin, farm_manager, agronomist and viewer. Each receives HTTP 200.
- Field_worker is denied with HTTP 403 on both routes because the role does not hold `analytics:read`. A Beta owner probing Alpha tenant analytics is also denied with HTTP 403.
- Overview assertions verify the response tenant identity, financial aggregate availability under `ledger:read`, and rejection of a period longer than 366 days with `400 INVALID_ANALYTICS_PERIOD`.
- Trends assertions verify an array response, the requested bucket and metric version `1.0.0`.
- Exact code head `c6480aaef9caf6874dca4fdc9e35c8547e2e96f2` passed API PR run `51956123626`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51956123642` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51956123629` passed. Matching push checks: API `51956119800`, Database `51956119798`, Local staging `51956119791` passed.
- Matrix totals are now 20 runtime-accepted routes (IDs 3–11, 20–26, 63–66), 1 handler-contract route (ID 2), and 70 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 22. Production-costing policy collection and detail reads — exact code head a4fb392dae109886f50d401ebaf720b104017b96

- Route ID 12, `GET /api/v1/tenants/:tenantId/production-costing-policies`, and route ID 13, `GET /api/v1/tenants/:tenantId/production-costing-policies/:policyId`, are now independently recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test exercises both registered GET routes for all five roles with `ledger:read`: owner, admin, farm_manager, agronomist and viewer. Each receives HTTP 200 and sees the policy belonging to the active tenant.
- Field_worker receives HTTP 403 on both collection and detail reads. The Beta collection returns HTTP 200 without exposing the Alpha policy ID; a Beta owner addressing the Alpha policy through the Beta tenant detail URL receives HTTP 404.
- Detail assertions verify the approved policy and its configured rule remain readable. This is read-route acceptance only; it does not accept policy creation, rule mutation, approval, readiness or decision-evidence routes.
- Exact code head `a4fb392dae109886f50d401ebaf720b104017b96` passed API PR run `51956451360`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51956451364` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51956451413` passed. Matching push checks also passed: API `51956446682`, Database `51956446636`, Local staging `51956446630`.
- Matrix totals are now 22 runtime-accepted routes (IDs 3–13, 20–26, 63–66), 1 handler-contract route (ID 2), and 68 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 23. Costing readiness and decision-evidence reads — exact code head c8555fa4a6ff9c392dabfd41e081e187c025d4a8

- Route ID 14, `GET /api/v1/tenants/:tenantId/production-costing-policies/:policyId/readiness`, and route ID 15, `GET /api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence`, are now independently recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test exercises both registered GET routes for all five roles with `ledger:read`: owner, admin, farm_manager, agronomist and viewer. Each receives HTTP 200.
- Field_worker receives HTTP 403 on both routes. A Beta owner probing Alpha policy readiness or decision evidence through the Beta tenant URL receives HTTP 404.
- Readiness assertions verify the policy remains blocked until required owner decision evidence, accounting review evidence and costing-run integrity are present. Decision-evidence assertions verify persisted owner decision and superseding rejection records are readable.
- Exact code head `c8555fa4a6ff9c392dabfd41e081e187c025d4a8` passed API PR run `51956901340`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51956901450` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51956901326` passed. Matching push checks: API `51956893872`, Database `51956894096` passed.
- Matrix totals are now 24 runtime-accepted routes (IDs 3–15, 20–26, 63–66), 1 handler-contract route (ID 2), and 66 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 24. Costing decision-evidence write authorization — exact code head 96a778ea8945402ecb6a4b3217e11e44c393a162

- Route ID 16, `POST /api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence`, is now recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test verifies tenant owner positive creation of an `owner_decision` with HTTP 201. Admin receives HTTP 403 `OWNER_DECISION_REQUIRES_TENANT_OWNER`; farm_manager, agronomist, field_worker and viewer also receive HTTP 403.
- An `accounting_review` attempt fails closed with HTTP 409 `ACCOUNTING_REVIEW_AUTHORITY_UNCONFIGURED`. A Beta owner attempting to register evidence for an Alpha policy through the Beta tenant URL receives HTTP 404.
- The test reads the evidence collection before and after all denied/cross-tenant attempts and confirms it remains empty. It then verifies owner-approved evidence and a subsequent rejection are persisted and visible, with the audit count matching the committed policy lifecycle.
- Exact code head `96a778ea8945402ecb6a4b3217e11e44c393a162` passed API PR run `51957229979`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51957229938` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51957230131` passed. Matching push checks: API `51957225425`, Database `51957225432`, Local staging `51957225422` passed.
- Matrix totals are now 25 runtime-accepted routes (IDs 3–16, 20–26, 63–66), 1 handler-contract route (ID 2), and 65 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 25. Production-costing policy creation authorization — exact code head 2ba40c9c1374d416409642122e2796d87683ed62

- Route ID 17, `POST /api/v1/tenants/:tenantId/production-costing-policies`, is now recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test verifies owner and admin policy creation both return HTTP 201.
- Farm_manager, agronomist, field_worker and viewer receive HTTP 403. A Beta owner attempting to create a policy under the Alpha tenant URL also receives HTTP 403.
- The test snapshots policy IDs after the authorized owner/admin creates and before denied attempts, then verifies the collection IDs are unchanged after all denied attempts. This confirms denied requests do not persist policy rows.
- Exact code head `2ba40c9c1374d416409642122e2796d87683ed62` passed API PR run `51957551814`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51957551817` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51957551836` passed. Matching push checks: API `51957547580`, Database `51957547573`, Local staging `51957547571` passed.
- Matrix totals are now 26 runtime-accepted routes (IDs 3–17, 20–26, 63–66), 1 handler-contract route (ID 2), and 64 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 26. Production-costing rule creation authorization and integrity — exact code head 9cf5312e71c1a5fd6275f505bbd75ee450c30e93

- Route ID 18, `POST /api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules`, is now recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test verifies owner rule creation on the primary draft policy (HTTP 201) and admin rule creation on an admin-created draft policy (HTTP 201).
- Farm_manager, agronomist, field_worker and viewer receive HTTP 403. A Beta owner attempting to add a rule to an Alpha policy through the Beta tenant URL receives HTTP 404.
- The main policy rule count is checked before and after denied/cross-tenant writes and remains unchanged. Invalid denominator omission and method/denominator mismatch return HTTP 400. A rule write after policy approval returns HTTP 409 `COSTING_POLICY_IMMUTABLE`.
- Exact code head `9cf5312e71c1a5fd6275f505bbd75ee450c30e93` passed API PR run `51957839005`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51957838976` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51957839011` passed. Matching push checks: API `51957834897`, Database `51957834858`, Local staging `51957834886` passed.
- Matrix totals are now 27 runtime-accepted routes (IDs 3–18, 20–26, 63–66), 1 handler-contract route (ID 2), and 63 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 27. Production-costing policy approval authorization and state integrity — exact code head e2ace972753a5ec0887ae31667e75222bc14076b

- Route ID 19, `POST /api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve`, is now recorded as `route_runtime_accepted`.
- The dedicated PostgreSQL integration test verifies admin approval of a valid draft policy and tenant-owner approval of a separate valid draft policy; both return HTTP 200 and transition the policy to `approved`.
- Farm_manager, agronomist, field_worker and viewer receive HTTP 403. A Beta owner attempting to approve an Alpha policy through the Beta tenant URL receives HTTP 404.
- Owner approval before any valid rule exists returns HTTP 409 `COSTING_POLICY_RULE_REQUIRED`. Denied/cross-tenant attempts leave the primary policy in `draft`. Repeated approval after approval returns HTTP 409 `COSTING_POLICY_NOT_DRAFT`.
- Exact code head `e2ace972753a5ec0887ae31667e75222bc14076b` passed API PR run `51958194599`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51958194582` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51958194593` passed. Matching push checks: API `51958189136`, Database `51958189133`, Local staging `51958189173` passed.
- Matrix totals are now 28 runtime-accepted routes (IDs 3–20, 21–26, 63–66), 1 handler-contract route (ID 2), and 62 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 28. Planting-cycle collection read authorization — exact code head e2ace972753a5ec0887ae31667e75222bc14076b

- Route ID 27, `GET /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`, is now recorded as `route_runtime_accepted`.
- The cultivation PostgreSQL integration test exercises the registered collection GET route under all six tenant roles: owner, admin, farm_manager, agronomist, field_worker and viewer. Each receives HTTP 200 and can see the cycle associated with the tenant/plot.
- A guessed Beta-owned plot UUID addressed through the Alpha tenant URL returns HTTP 404. The test also confirms the Beta cycle remains in its own tenant scope after Alpha's cross-tenant probes.
- Exact code head `e2ace972753a5ec0887ae31667e75222bc14076b` passed API PR run `51958194599`; the named cultivation test passed and the API PostgreSQL job reported 51 tests, 51 passed, 0 failed. Database PR run `51958194582` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51958194593` passed. Matching push API `51958189136`, Database `51958189133` and Local staging `51958189173` passed.
- Matrix totals are now 29 runtime-accepted routes (IDs 3–20, 21–27, 63–66), 1 handler-contract route (ID 2), and 61 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 29. Planting-cycle creation, stage and status route authorization — exact code head e2ace972753a5ec0887ae31667e75222bc14076b

- Route ID 28, `POST /api/v1/tenants/:tenantId/plots/:plotId/planting-cycles`, is now runtime accepted. Owner, admin, farm_manager and agronomist receive HTTP 201; field_worker and viewer receive HTTP 403. Denied creates leave cycle and audit counts unchanged. A Beta-owned plot UUID through the Alpha tenant URL returns HTTP 404.
- Route ID 29, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage`, is now runtime accepted. Owner, admin, farm_manager and agronomist receive HTTP 200; field_worker and viewer receive HTTP 403. Denied writes leave lifecycle event and audit counts unchanged. Cross-tenant stage mutation returns HTTP 404 and the Beta cycle remains planned.
- Route ID 30, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/status`, is now runtime accepted. Each role is tested against a separate planned cycle. Owner, admin, farm_manager and agronomist activate their cycles with exactly one lifecycle event and audit event; field_worker and viewer receive HTTP 403 with status/events/audit unchanged. Cross-tenant activation returns HTTP 404 and leaves the Beta cycle planned.
- Exact code head `e2ace972753a5ec0887ae31667e75222bc14076b` passed API PR run `51958194599`; the named cultivation integration test passed and the API PostgreSQL job reported 51 tests, 51 passed, 0 failed. Database PR run `51958194582` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51958194593` passed. Matching push API `51958189136`, Database `51958189133` and Local staging `51958189173` passed.
- Matrix totals are now 32 runtime-accepted routes (IDs 3–20, 21–30, 63–66), 1 handler-contract route (ID 2), and 58 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 30. Planting-cycle observation history read authorization — exact code head e2ace972753a5ec0887ae31667e75222bc14076b

- Route ID 31, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`, is now recorded as `route_runtime_accepted`.
- The cultivation PostgreSQL integration test exercises the registered observation-history GET route under all six tenant roles: owner, admin, farm_manager, agronomist, field_worker and viewer. Each receives HTTP 200.
- An Alpha actor probing observations for a Beta-owned cycle through the Alpha tenant URL receives HTTP 404. The test also verifies the Beta cycle remains in its own tenant scope after the probe.
- Exact code head `e2ace972753a5ec0887ae31667e75222bc14076b` passed API PR run `51958194599`; the named cultivation test passed and the API PostgreSQL job reported 51 tests, 51 passed, 0 failed. Database PR run `51958194582` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51958194593` passed. Matching push API `51958189136`, Database `51958189133` and Local staging `51958189173` passed.
- Matrix totals are now 33 runtime-accepted routes (IDs 3–20, 21–31, 63–66), 1 handler-contract route (ID 2), and 57 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 31. Observation creation and media registration authorization — exact code head 643dcd01c22f9cccdfb7ead894348078f2035b72

- Route ID 32, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations`, is now runtime accepted. Owner, admin, farm_manager, agronomist and field_worker receive HTTP 201; viewer receives HTTP 403. Denied viewer writes leave observation and audit counts unchanged. Alpha attempting to create an observation in a Beta-owned cycle receives HTTP 404, and Beta observation counts remain unchanged. Existing assertions also cover mutation idempotency and conflicting key reuse.
- Route ID 33, `POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations/:clientMutationId/media`, is now runtime accepted. Owner, admin, farm_manager, agronomist and field_worker receive HTTP 201; viewer receives HTTP 403. Beta owner can register media against its own observation. Alpha attempting media registration against the Beta cycle/observation receives HTTP 404 and Beta observation/media counts remain unchanged. Exact retry returns HTTP 200 with replayed=true; conflicting metadata returns HTTP 409.
- Exact code head `643dcd01c22f9cccdfb7ead894348078f2035b72` passed API PR run `51959646447`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51959646449` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51959646452` passed. Matching push API `51959640413`, Database `51959640375` and Local staging `51959640374` passed.
- Matrix totals are now 35 runtime-accepted routes (IDs 3–20, 21–33, 63–66), 1 handler-contract route (ID 2), and 55 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 32. Cycle field-guide, event, recovery-timeline and recovery-intelligence reads — exact code head 643dcd01c22f9cccdfb7ead894348078f2035b72

- Route ID 34, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide`, is runtime accepted. All six tenant roles receive HTTP 200; the response includes canonical growth stages and crop metrics. A foreign Beta cycle addressed through Alpha tenant scope returns HTTP 404.
- Route ID 35, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/events`, is runtime accepted. All six tenant roles receive HTTP 200; the event projection remains tenant/cycle scoped and a foreign Beta cycle returns HTTP 404.
- Route ID 36, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-timeline`, is runtime accepted. All six roles receive HTTP 200; cycle identity, timeline and pagination metadata are checked, along with bounded limits/cursor validation and foreign-tenant 404.
- Route ID 37, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-intelligence`, is runtime accepted. All six roles receive HTTP 200; metric trends, care evaluations, bounded limits and guardrails are checked. Numeric delta is explicitly not diagnosis and automated treatment recommendations remain disabled. Foreign-tenant cycle probes return HTTP 404.
- Exact code head `643dcd01c22f9cccdfb7ead894348078f2035b72` passed API PR run `51959646447`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51959646449` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51959646452` passed. Matching push API `51959640413`, Database `51959640375` and Local staging `51959640374` passed.
- Matrix totals are now 39 runtime-accepted routes (IDs 3–20, 21–37, 63–66), 1 handler-contract route (ID 2), and 51 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

## 33. Decision-support evidence read authorization and agronomic guardrails — exact code head 643dcd01c22f9cccdfb7ead894348078f2035b72

- Route ID 38, `GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence`, is now recorded as `route_runtime_accepted`.
- The cultivation PostgreSQL integration test exercises the registered route under all six roles. Owner, admin and agronomist receive HTTP 200; farm_manager, field_worker and viewer receive HTTP 403 because the route additionally requires `soil_health:interpret` alongside plant-health and cycle read authority.
- Allowed responses are checked against the requested cycle and include its plant-health cases and analyzed soil samples. Decision support explicitly requires human review, leaves recommendation status `not_generated`, and preserves guardrails that diagnosis is not inferred and care tasks are not created automatically.
- An Alpha actor probing decision-support evidence for a Beta-owned cycle through the Alpha tenant URL receives HTTP 404.
- Exact code head `643dcd01c22f9cccdfb7ead894348078f2035b72` passed API PR run `51959646447`: API build/unit, PostgreSQL integration (51 tests, 51 passed, 0 failed), browser sync E2E and container image build. Database PR run `51959646449` passed migration/RLS and PostGIS smoke. Local staging PR rehearsal `51959646452` passed. Matching push API `51959640413`, Database `51959640375` and Local staging `51959640374` passed.
- Matrix totals are now 40 runtime-accepted routes (IDs 3–20, 21–38, 63–66), 1 handler-contract route (ID 2), and 50 candidate-only routes. Overall status remains `OPEN_NOT_ACCEPTANCE`; this is not completion of the 91-route authorization audit.
- PR #197 remains Draft/Open/unmerged. The API lockfile is still not committed and Docker dependency installation reproducibility remains open. No production deployment or production migration was performed.

