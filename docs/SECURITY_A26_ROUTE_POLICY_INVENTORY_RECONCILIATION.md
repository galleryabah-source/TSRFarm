# A26 — Route Authorization Inventory Reconciliation

**Status:** OPEN — audit finding documented; no authorization acceptance is implied.
**Branch baseline:** `feature/plant-analysis-a25-runtime-admission-gate`
**Scope:** reconcile the current Fastify route inventory, machine-readable route policy contract, role-permission registry, and security acceptance tests.
**Change boundary:** this work is isolated to a feature branch. It does not alter `main`, production data, runtime permissions, or database migrations.

## 1. Verified baseline

The following source artifacts were inspected on the A25 review branch and the existing route-policy acceptance branch:

| Artifact | Observed state |
|---|---|
| `apps/api/test/route-inventory.test.ts` on A25 | Registers an `onRoute` hook, collects actual Fastify method/path registrations after `app.ready()`, and compares that set with 116 reviewed entries. It detects missing, undocumented, and duplicate inventory entries; it explicitly states this is not a substitute for route-level authorization tests. |
| `apps/api/test/route-policy-contract.test.ts` on `security/route-policy-contract-acceptance` | Asserts a contract count of 91 and compares it with the route inventory source. |
| `docs/ROUTE_AUTHORIZATION_POLICY_CONTRACT.json` on the route-policy acceptance branch | Declares `inventoryCount: 91`, references a 2026-12-24 manifest, and contains 91 policy entries. |
| `docs/PHASE_6_1_16_RESOURCE_AUTHORIZATION_MATRIX.md` on A25 | Explicitly says full authorization acceptance remains open and requires reconciliation against all migrations and route SQL. |
| `apps/api/src/auth/tenant-context.ts` on A25 | Contains the role-to-permission registry and a fail-closed `roleCan` lookup for unknown roles. |
| `apps/api/test/tenant-context.test.ts` on A25 | Exercises all six declared roles against the 29 declared permissions, checks unknown roles fail closed, and adds focused costing/decision-support assertions. It does not test an arbitrary unknown permission string because `TenantPermission` is a compile-time union. |
| `database/tests/tenant_rls_catalog_smoke.sql` on A25 | Contains catalog assertions for forced RLS, tenant-scoped permissive policies, runtime-role bypass/ownership constraints, and tenant-bearing table coverage. |
| `database/tests/tenant_rls_smoke.sql` on A25 | Contains runtime-role smoke scenarios for identity bootstrap, tenant isolation, cross-tenant write denial, append-only audit, and missing-context fail-closed behavior. |

The A25 route-registration drift guard already provides the runtime-derived route-set comparison against its 116-entry fixture. The remaining gap is that the older 91-entry JSON policy contract and its structural test are not reconciled with that current route set. The policy contract also contains analytics route entries that are not present in the 116-entry A25 inventory. Therefore, do not describe A25 as lacking a runtime route inventory guard, and do not treat the older contract or its passing structural test as proof that the current route set is fully authorized.

The GitHub API also reported the `main` branch as **unprotected**, with branch protection disabled and no required status checks configured. The inspected `main` head was `f6190cfc8f44320ce7e973c2fe6db61848a8b8e3`. This is a release-governance risk: CI can pass on a feature branch without GitHub enforcing those checks before a direct update to `main`.

## 2. Security impact and interpretation

This is an inventory drift and assurance gap. It is not, by itself, proof of an exploitable authorization bypass.

Until reconciliation is complete:
- Do not promote the route-policy contract to an accepted security gate.
- Do not infer authorization from a route being present in the inventory.
- Do not infer object ownership from a client-supplied resource ID.
- Keep unknown roles denied.
- Keep tenant membership and resource ownership checks in the same transaction as protected reads/writes.
- Preserve the existing tenant-wide role model; do not silently introduce farm-assignment semantics.

## 3. Required reconciliation

### A. Canonical route inventory
- [x] A25 drift guard derives the method/path set from Fastify `onRoute` registration and compares it with the reviewed 116-entry fixture.
- [x] Add `docs/ROUTE_AUTHORIZATION_POLICY_CONTRACT_A26.json` with 116 unique route identities aligned to the reviewed A25 inventory fixture; every route is explicitly marked `UNREVIEWED` rather than assigned guessed permissions.
- [x] Add `apps/api/test/route-policy-contract-a26.test.ts` to compare the A26 contract identities against actual Fastify `onRoute` registrations and enforce that unreviewed entries cannot claim a permission.
- [x] Inspect route handlers and classify nine routes across `crops.ts`, `identity.ts`, `command-center.ts`, and `farm-inputs.ts`; 107 entries remain explicitly unreviewed.
- [ ] Run the new A26 contract test in CI on the exact head commit and confirm the route set remains exact.
- [ ] Remove stale policy entries for routes that are not registered.
- [ ] Add every registered route, including recently added plant-analysis, integrity, recovery, and evidence endpoints.
- [ ] Fail CI on missing, extra, duplicate, or unclassified routes.

### B. Per-route authorization classification
For every method/path, record:
- policy kind (public, verified identity, tenant permission, permission plus role guard, permission plus device credential, or conditional permission);
- exact permission required by the handler;
- additional role/device/business guard;
- resource and parent-child ownership predicate;
- source module and relevant handler;
- negative-test identifier.

Do not assign a permission from route naming alone. Confirm it from the actual handler and its SQL predicates.

### C. Role/permission contract
- [x] A25 contains the role-permission registry in `tenant-context.ts` and a unit test covering six declared roles against 29 declared permissions.
- [x] A25 unit test verifies unknown roles are denied for each declared permission.
- [ ] Add an explicit runtime test for unrecognized permission input if the API boundary can receive non-typed values; otherwise document why the compile-time union plus internal call sites make this unnecessary.
- [ ] Verify role matrix expectations against every route handler, including route-specific guards.
- [ ] Verify route-specific additional role guards independently of the base permission.
- [ ] Reconcile policy claims with the existing role matrix; document any intentional deviations.

### D. Negative authorization acceptance
For every protected route family, cover:
- missing/invalid identity;
- unprovisioned or disabled user;
- absent, suspended, or removed tenant membership;
- inactive tenant;
- unknown role;
- foreign-tenant resource ID;
- mismatched parent/child IDs;
- revoked or wrong-tenant device credential where applicable;
- denial causes no domain mutation and no success audit;
- pooled connection is clean after commit and rollback.

### E. RLS and schema reconciliation
- [ ] Enumerate tenant-owned tables from the complete migration sequence on the candidate branch and reconcile the static catalog inventory with every tenant-bearing table.
- [x] A25 contains catalog-level checks for ENABLE/FORCE RLS and tenant-scoped permissive policies in `tenant_rls_catalog_smoke.sql`.
- [x] A25 contains runtime-role RLS scenarios in `tenant_rls_smoke.sql`; execution evidence on the exact candidate commit remains required.
- [ ] Inspect policies, USING/WITH CHECK predicates, table grants, sequence grants, function EXECUTE grants, and view ownership/security-invoker behavior.
- [ ] Execute tests with the actual non-owner runtime database role.
- [ ] Verify missing and incorrect tenant context fail closed.
- [ ] Include all migrations after the older 0001–0016 baseline; do not treat that older inventory as complete.

## 4. Acceptance evidence required before closure

The finding can be closed only when all of the following are attached to the PR:
1. A generated, complete route inventory matching Fastify registration exactly.
2. A machine-readable policy contract with no stale or missing entries.
3. A passing structural drift test.
4. Passing route-level authorization tests for the declared role and additional-guard semantics.
5. Passing PostgreSQL negative tests for cross-tenant and parent-child isolation; existing RLS smoke SQL must be executed on the exact candidate commit and supplemented for any uncovered parent-child route.
6. Passing RLS tests using the real runtime role; static/catalog SQL presence alone is not execution evidence.
7. A reviewed table/function/view inventory reconciled to all candidate-branch migrations.
8. CI evidence from the exact candidate commit.
9. Effective `main` protection/ruleset evidence, including required checks and force-push restrictions.

A passing route-count test alone is insufficient.

### F. Main-branch release governance
- [ ] Enable branch protection or a ruleset for `main` after confirming the intended required CI checks.
- [ ] Require pull requests and successful required checks before merge.
- [ ] Block force pushes and branch deletion.
- [ ] Keep merge authority with the project owner; do not enable automatic merge as a substitute for review.
- [ ] Verify the effective ruleset after configuration.

Do not guess required check names. First inspect the latest workflow runs on the exact candidate commit and configure only stable, consistently reported checks.

## 5. Explicit non-goals

This A26 reconciliation does not:
- merge any draft PR;
- modify `main`;
- change the accepted role model;
- introduce farm-level membership/assignment tables;
- change production database grants or policies;
- deploy the application;
- certify the entire security posture before the evidence above exists.

## 6. Next implementation slice

A26 now has a 116-entry candidate policy inventory and a new test that checks its route identities against actual Fastify registration. All entries remain deliberately UNREVIEWED. Next, classify the remaining 107 handlers from their implementation and SQL ownership predicates, then add route-level negative authorization assertions. Keep acceptance OPEN until exact-commit CI and PostgreSQL/RLS evidence pass.


## A26 follow-up review — 29 December 2026

The candidate contract now records 62 of 116 routes as reviewed (53.4%). This batch covers cultivation lifecycle and observations, care tasks/calendar/templates/outcome evaluations, treatment and harvest/ledger operations, plant-health cases, soil-health routes, and device administration. The route policies are taken from each handler's `withTenantContext` permission argument and inspected tenant predicates. Device administration additionally enforces owner/admin role; plant-health expert review uses a conditional permission and role gate. The remaining 54 routes stay explicitly `UNREVIEWED` with null permission; no permission is inferred for them.

This is route-contract classification evidence, not a declaration that every security acceptance criterion is closed. Negative authorization tests for each reviewed route, full tenant RLS runtime evidence, and final acceptance remain outstanding. CI status must be evaluated against the latest PR head SHA.


## A26 full route inventory classification — 29 December 2026

All 116 route identities now have a handler-derived policy classification (116/116, 100%). This final batch covers production-costing policies, farm/plot administration, care-task media, recovery intelligence, decision-support evidence, sync push/pull and bootstrap, plus the plant-analysis evidence, run, review, advisory, follow-up, and verification-audit lifecycle. The contract records the exact permission argument observed in each `withTenantContext` call and notes additional role/device guards where present.

Important least-privilege review item: the POST verification-audits route currently invokes `withTenantContext` with `plant_health:read`. The contract records implemented behavior faithfully and flags it for a separate policy decision; no permission behavior was changed. Likewise, the evidence snapshot read route uses `cycle:read` while conditionally redacting health/soil evidence via `roleCan`.

**Acceptance remains OPEN.** Classification is not equivalent to authorization verification. Remaining work: add/confirm negative tests for missing permission, wrong tenant, inactive membership/device, role-guard bypass, and cross-tenant parent-child identifiers; run those tests and the PostgreSQL RLS catalog/runtime smoke suite on the exact candidate commit; then review all findings before any merge/deployment.


## Contract-test hardening — 29 December 2026

The A26 contract test now requires every route to be classified before acceptance, every reviewed route to identify its source module and implemented guard, and every tenant-permission route to declare a non-empty permission. Non-tenant public/OIDC routes must not claim a tenant permission. This supplements the existing Fastify registration parity assertion and prevents future inventory additions from silently remaining unclassified. These are static contract invariants; CI on the latest commit is still required to establish they pass.


## Exact-head CI and status reconciliation — 29 December 2026

The current PR head is `6d06f3826241e3d85f7767f651f215c4a41f4d9c`. GitHub Actions for this exact pull-request head report the following completed successful workflows:

| Workflow | Result |
|---|---|
| API checks | success — api build/test, browser sync E2E, API PostgreSQL integration jobs |
| Database checks | success — PostgreSQL migration and RLS job |
| OCI build identity checks | success |
| Local staging rehearsal | success |

This establishes passing CI for the current candidate head only. It does not close the broader authorization finding or independently prove every RLS invariant outside the scenarios executed by those jobs.

The current A26 JSON contract contains 116 routes, 116 marked REVIEWED, zero UNREVIEWED, and zero populated `negativeTest` identifiers. The contract test enforces route-registration parity and policy metadata completeness; it does not exercise a negative authorization request for every route. Existing integration suites provide focused role-denial, cross-tenant object, parent-child mismatch, and no-mutation evidence for selected flows, but coverage must be mapped explicitly to route families before acceptance.

The current PR description and earlier checklist text contained stale interim counts (nine reviewed / 107 unreviewed) and an obsolete assertion that all 116 remained unreviewed. Those statements are superseded by the 116/116 classification recorded above. The historical notes are retained as chronology, not current status.

**Next acceptance slice:** map existing integration tests to A26 route families; identify uncovered protected route families; add focused negative authorization and no-side-effect tests for those gaps; then execute the catalog and runtime RLS smoke suites with the non-owner runtime role on the exact candidate commit. Keep acceptance OPEN until that evidence is reviewed.


## Negative-test coverage mapping — 29 December 2026

This mapping is based on inspection of the named integration-test source files on the current branch. It is a **route-family evidence map**, not a claim that every method/path has an individual negative test. A test file is listed only where inspected assertions show relevant denial or isolation behavior.

| A26 route family | Candidate evidence | Observed negative coverage | Assessment |
|---|---|---|---|
| Identity / membership | `identity.integration.test.ts`, `tenant.integration.test.ts`, `tenant-membership-lock.integration.test.ts` | Invalid issuer (401), suspended/deactivated user (403), membership/tenant suspension (403), issuer collision and membership locking | Partial; identity route itself is singular, but broader membership lock and tenant lifecycle checks are relevant cross-cutting evidence |
| Farm / plot | `tenant.integration.test.ts` | Denied role writes preserve farm/plot and audit state; wrong parent-child IDs return 404; foreign-tenant resources hidden; downgraded/suspended membership denied | Strong for the covered farm/plot operations |
| Cultivation / observations | `cultivation.integration.test.ts`, `tenant.integration.test.ts` | Cross-tenant cycle/plot/evidence probes, denied cycle and observation writes with no lifecycle/audit side effects, review role denial | Partial; map only those tested handlers, not every cycle subresource |
| Care tasks / operations | `operations.integration.test.ts` | Denied cancel preserves task state and emits no success audit; foreign-tenant task/activity probes; denied stock/ledger operations and cross-tenant cycle write | Partial; care calendar, template, media and outcome routes need explicit route-level coverage mapping |
| Production costing | `production-costing-policies.integration.test.ts` | Denied create/approval, owner-only decision denial, foreign tenant read/evidence hidden | Strong for selected policy operations; not every GET/POST path individually verified |
| Plant-analysis lifecycle | `cultivation.integration.test.ts` | Cross-tenant evidence snapshot, knowledge, differential, snapshot, review, run and advisory probes; reviewer role denial; denied cycle writes preserve state | Partial; does not prove all follow-up, integrity-monitoring, and verification-audit endpoints |
| Device administration / bootstrap | `devices.integration.test.ts` | Role-denied device/bootstrap operations preserve state; cross-tenant device/bootstrap probes; wrong membership device sync denied without timestamp mutation | Strong for covered device/bootstrap paths |
| Sync push/pull | `devices.integration.test.ts`, `tenant.integration.test.ts` | Device credential/assignment mismatch and cross-tenant resource probes; sync-related tenant isolation | Partial; direct batch push and changes pull permission-denial coverage must be explicitly confirmed |
| Recovery timeline/intelligence | No direct negative assertion identified in inspected test set | Not established | Gap |
| Decision-support evidence | No direct negative assertion identified in inspected test set | Not established | Gap |
| Care calendar/templates/outcomes/media | Existing broad operations tests do not establish denial coverage for every route in these modules | Not established per route family | Gap |
| Plant-health cases and soil-health samples/results | No direct negative assertion identified in inspected test set | Not established | Gap |
| Plant-analysis integrity monitoring and verification-audit routes | Existing lifecycle tests include some integrity evidence, but no direct authorization-denial assertion was identified for these route handlers | Not established | Gap |
| Command center and farm-input inventory/receipt/consumption | Existing operations tests include related ledger/stock flows, but the inspected assertions do not establish a negative test for each farm-input route | Not established per route | Gap |

### Evidence limits and next test targets

1. The 116-route policy contract currently has **zero populated `negativeTest` identifiers**. Do not treat a module-level test file as proof for every route in that module.
2. Prioritize new focused negative tests for the currently unestablished route families: command center, farm-input receipts/consumption, recovery timeline/intelligence, decision-support evidence, care calendar/templates/outcomes/media, plant-health cases, soil-health routes, integrity monitoring, and verification-audit authorization.
3. For each new mutation-denial test, assert both domain-state invariance and absence of a success audit event. For reads, assert foreign-tenant objects are not disclosed (normally 404 where that is the API contract).
4. Preserve current behavior while tests are added. In particular, do not silently change the `plant_health:read` permission on POST verification-audits; keep it as a separate least-privilege policy decision.
5. PostgreSQL RLS smoke SQL files exist and the previous exact candidate's Database workflow passed, but the PR still needs explicit traceability from the CI job to the runtime role, test database, and table coverage before full RLS acceptance.

**Current measured result:** 116/116 route policy classifications complete. Negative-test mapping has been completed at route-family level for this audit slice; uncovered route families are explicitly listed above. Per-route negative authorization acceptance remains OPEN.


## PostgreSQL RLS CI execution trace — 29 December 2026

The Database workflow was inspected directly at `.github/workflows/database-check.yml`. The successful Database CI run for commit `ab47ce08b8b0d641a22e661cba651345fed1963b` executes the following relevant sequence:

1. Starts an isolated PostgreSQL 16 service database named `tsrfarm_test`.
2. Runs `scripts/db/check-migration-order.sh`, which compares the canonical numbered migration directory against the API PostgreSQL integration runner, Database CI runner, and disposable staging runner. The script fails if any runner has a missing, extra, duplicated, or out-of-order migration reference.
3. Creates the private `tsrfarm` schema and provisions the restricted `app_runtime` privilege role plus login-capable `app_runtime_ci` through `database/tests/prepare_runtime_role.sql`.
4. Applies the full migration sequence from the empty database; the workflow explicitly includes the current 0068 engine-build identity migration and the parity script checks all numbered migration files against all three runners.
5. Runs `database/tests/tenant_rls_smoke.sql`. That script uses `SET LOCAL ROLE app_runtime` to verify issuer-aware membership bootstrap, tenant read isolation, cross-tenant write rejection, protected hard deletes, append-only audit behavior, and fail-closed behavior without tenant context.
6. Runs `database/tests/tenant_rls_catalog_smoke.sql` as the migration owner after migrations. It checks the named core tenant tables and also dynamically enumerates every non-dropped `tenant_id` column on tables in the `tsrfarm` schema, requiring ENABLE + FORCE RLS and tenant-scoped permissive policies. It also checks runtime roles cannot bypass RLS, checks the reviewed view inventory/security options, and validates the function security inventory.
7. Runs `database/tests/runtime_security_smoke.sql` using an actual PostgreSQL login as `app_runtime_ci`, not merely `SET ROLE`. The SQL asserts both `session_user` and `current_user` are `app_runtime_ci`, checks it inherits only the restricted `app_runtime` bundle, verifies least-privilege schema/table/sequence/function grants, and confirms no-tenant-context reads fail closed.

### What this proves — and what it does not

- The CI workflow has a real non-owner runtime-login check, not only catalog inspection or `SET ROLE`.
- The RLS catalog test's explicit named list is a core-table presence check; the subsequent dynamic `tenant_id` scan is the broader future-proof RLS enforcement check. Do not describe the test as covering only the 27 explicitly named tables.
- The SQL smoke scenarios are representative PostgreSQL authorization/RLS probes. They are not a substitute for API-level negative tests for every A26 HTTP route.
- The CI run's success is evidence for the exact commit on which it ran. The newest documentation-only commit must have its own completed workflow results before being cited as current-head CI evidence.

**RLS evidence status:** meaningful catalog, simulated runtime-role, and actual runtime-login checks are present in CI. The audit still requires exact-head workflow confirmation and explicit linkage of the API negative-test gaps above. Do not close A26 solely because the Database workflow is green.


## A26 negative-test evidence reconciliation — 29 December 2026

A deeper line-level inspection of the existing integration tests found that the first route-family map understated coverage in several areas. The A26 JSON contract now links **9 route identities** to concrete existing negative-test assertions; this is a traceability improvement, not nine newly added tests.

| A26 route | Existing assertion | Evidence and limit |
|---|---|---|
| #8 GET farm-input movements | `operations.integration.test.ts`: `crossTenantMovementRead` → 404 | Confirms foreign-tenant movement history is hidden; does not prove denied receipt/consumption writes |
| #37 GET decision-support evidence | `cultivation.integration.test.ts`: six-role matrix plus foreign-cycle probe | Non-authorized roles receive 403; foreign cycle receives 404 |
| #48 POST care-task outcome evaluations | `cultivation.integration.test.ts`: field-worker and viewer submissions → 403 | Direct role denial for the write endpoint |
| #66 GET plant-health cases | `cultivation.integration.test.ts`: `crossTenantCase` → 404 | Confirms foreign-cycle case list is hidden |
| #93 POST plant-health cases | `cultivation.integration.test.ts`: `viewerCaseDenied` → 403 | Direct role denial for case creation |
| #99 GET soil samples | `cultivation.integration.test.ts`: `soilCrossTenant` → 404 | Confirms foreign-tenant samples are hidden |
| #100 POST soil samples | `cultivation.integration.test.ts`: `soilSampleDenied` → 403 | Direct viewer denial |
| #102 POST soil sample results | `cultivation.integration.test.ts`: `soilResultDenied` → 403 | Direct field-worker denial |
| #103 GET soil interpretation context | `cultivation.integration.test.ts`: `interpretationDenied` → 403 | Direct viewer denial |

Additional inspected coverage:
- Care calendar (#40): owner, field-worker and viewer reads are accepted; tenant calendar response is checked not to disclose another tenant's cycle. This is a tenant-isolation assertion, not a role-denial assertion.
- Care templates (#41–42), apply-template (#43), and farm-input create/receipt/consumption (#6–7, #9–10): happy-path behavior is covered in `operations.integration.test.ts`; the inspected lines do not prove role-denial behavior for those writes.
- Care task media (#52–53): successful upload-intent/confirmation is covered for a field worker. A separate observation-media denial (#32) does not prove care-task media denial.
- Plant-health case creation (#93), outcome evaluation (#48), soil sample create (#100), soil result create (#102), and soil interpretation read (#103) have direct 403 assertions, but these assertions do not all snapshot database state before and after denial. Add state/audit invariance assertions where mutation-denial coverage is intended.
- Decision-support (#37) has a complete six-role status matrix and foreign-cycle 404, but it is read-only; no mutation invariant applies.

### Corrected acceptance accounting

- Route inventory and policy classification: **116/116 (100%)**.
- Route identities with explicit negative-test traceability in the A26 JSON: **9/116 (7.8%)**.
- This 7.8% is a strict traceability count, not a claim that the remaining 107 routes have no related coverage. Existing tests may cover route families, happy paths, tenant scoping or lifecycle constraints without a route-specific negative assertion.
- Remaining priority gaps include explicit denied-write state/audit invariance for farm-input receipt and consumption, care-template mutations, care-task media confirmation, plant-health assessment/follow-up, and the broader plant-analysis integrity/verification-audit routes.
- The A26 structural test validates route identity and metadata shape; it does not itself execute authorization-denial probes.

The earlier statement that the JSON had zero populated `negativeTest` entries describes the pre-reconciliation contract only and is superseded by this update. The route-family gap analysis remains open; do not promote the PR from Draft or declare security acceptance complete based on this mapping alone.


### New denied-write invariance assertions

The integration test `apps/api/test/cultivation.integration.test.ts` was hardened on the isolated A26 branch:

- Plant-health case creation: after a viewer receives 403, compare tenant-scoped `plant_health_cases` and `audit_logs` counts before and after.
- Soil sample creation: after a viewer receives 403, compare tenant-scoped `soil_samples` and `audit_logs` counts before and after.
- Soil result creation: after a field worker receives 403, compare tenant-scoped `soil_test_results` and `audit_logs` counts before and after.

Each assertion requires exact equality of the relevant data and audit counts, proving that the denied request created neither a domain row nor an audit event. The matching A26 `negativeTest` descriptions were updated to identify these stronger assertions. These are source changes awaiting exact-commit API PostgreSQL integration CI; they are not yet reported as passing.


### Inventory and care-operation denial invariance tests

The operations integration test was extended with five additional denied-write probes. Each expects HTTP 403 and compares tenant-scoped database evidence before and after the denied request:

- Farm-input item creation: `farm_input_items` and `audit_logs` counts.
- Farm-input receipt: `farm_input_movements` and `audit_logs` counts.
- Farm-input consumption: `farm_input_movements`, `farm_ledger_entries`, `audit_logs`, and derived stock balance (sum of immutable movement deltas).
- Care-template creation: `care_templates` and `audit_logs` counts.
- Care-template application: `care_tasks`, `care_task_activities`, and `audit_logs` counts.

Stock balance is deliberately derived from the append-only movement ledger; no mutable `quantity_on_hand` column is assumed. The A26 JSON now links these assertions to route identities #7, #9, #10, #42 and #43.

A26 explicit negative-test traceability is now **14/116 route identities (12.1%)**. This is a count of routes with a named negative-test assertion in the contract, not a global estimate of all test coverage. These latest integration changes remain subject to exact-commit CI.


### Care-task media authorization denial tests

The operations integration test now also checks two media endpoints:

- Upload-intent creation: a viewer receives 403; the test compares upload-intent rows, media-asset rows and audit counts before/after.
- Upload confirmation: a viewer receives 403; the test compares consumed-intent state, media-asset rows and audit counts before/after. The assigned field worker then proceeds through the existing successful confirmation flow.

The A26 contract links these checks to route #52 and #53. Explicit negative-test traceability is now **16/116 route identities (13.8%)**. This is route-level traceability only; exact-commit API PostgreSQL integration CI remains the execution proof.


### Plant-health conditional assessment denial tests

The cultivation integration test now verifies both sides of the conditional assessment policy on route #95:

- A viewer attempting an AI-assisted differential assessment receives 403.
- A field worker attempting an `expert_review` confirmation receives 403 because expert confirmation is restricted to agronomist, owner or admin roles.

For both denials, tenant-scoped `plant_health_assessments` and `audit_logs` counts are compared before and after and must remain unchanged. The existing field-worker AI-assisted differential path and agronomist expert-review path remain as positive controls.

Explicit negative-test traceability is now **17/116 route identities (14.7%)**. CI is still required to execute these additions on the exact candidate commit.


### CI failure triage and test isolation

The exact-head API PostgreSQL integration run and disposable staging rehearsal on the prior candidate both failed in the same cultivation integration test at the post-bootstrap sync batch assertion: the endpoint returned HTTP 429 where the test expected 200. The workflow log shows 116/117 tests passed; the A26 route contract test and the operations integration test passed.

The failure was caused by the test reusing one Fastify application instance for a long sequence of unrelated write requests. The process-local API write limiter correctly counted those requests in the same client bucket, so the later sync request hit the configured 60-request window. This was a test-fixture coupling issue, not evidence that the production rate limit should be raised or bypassed.

The sync integration flow is now isolated in its own Fastify instance, preserving the production rate-limit policy while making the sync scenario independent of preceding test traffic. The updated test must still pass on the new exact commit before the issue can be closed.


### Exact-head CI recheck — commit `bac316fbc0abab6bcae3e8a9036c21476caf3005`

The rerun after isolating the sync integration test now reports:
- Database migration/RLS workflow: **success**.
- OCI build identity workflow: **success**.
- Local disposable PostgreSQL staging rehearsal: **success**.
- API build-and-test job: **success**.
- Browser sync E2E job: **success**.
- API PostgreSQL integration job: **in progress** at the latest recheck.

This is a materially improved result: the staging rehearsal that previously reproduced the HTTP 429 test-fixture failure now passes. API PostgreSQL integration remains the final pending check for this commit; A26 acceptance stays OPEN until it completes successfully.

### Verification-audit permission boundary

A focused handler review confirms that all four verification-audit routes (POST, history GET, integrity GET, and revision-continuity GET) currently call `withTenantContext(..., "plant_health:read", ...)`. This means roles with read permission, including viewer and field_worker, pass the base permission gate for the POST operation that appends a verification-audit record. The route's current contract faithfully reflects this implementation; this is a least-privilege policy concern, not a proven exploit or tenant-isolation bypass.

No runtime permission was changed in this batch. A separate policy decision is required to choose the appropriate mutation permission and role scope, followed by role-matrix and denied-write invariance tests. Do not silently classify this concern as closed merely because route inventory parity and CI pass.


### Route-level negative-test traceability expansion — 29 December 2026

A further line-level review of the existing production-costing and device/sync integration suites identified concrete denial assertions that were already present but not linked from the machine-readable A26 contract. The JSON now links these existing assertions to route identities #15, #16, #18, and #104–#116.

The new traceability includes:
- costing policy creation and approval denial for farm_manager, plus the owner-only decision-evidence guard;
- six-role device read/create authorization and denied-create state invariance;
- owner/admin-only device enrollment reissue, activation, credential rotation, assignment and revocation, with before/after device, challenge, credential and audit state equality;
- sync push/pull and bootstrap role denials, with before/after sync operation, bootstrap and audit state equality.

**Current explicit negative-test traceability: 33/116 route identities (28.4%).** This is not a claim that only 33 routes have relevant tests or that the other 83 are untested. It is the number of route identities that now have a concrete named negative assertion linked in the A26 JSON. No runtime behavior or production permission was changed by this documentation-only reconciliation.

The latest exact-head CI on the preceding documentation commit passed all four PR workflows, including API PostgreSQL integration and disposable staging rehearsal. The new traceability-only commit triggers a fresh CI cycle; A26 acceptance remains OPEN until that exact head passes and the outstanding policy findings are resolved.


### Cross-tenant lifecycle route traceability — 29 December 2026

Further inspection of existing integration assertions linked six additional route identities in the A26 JSON:
- #4 command center: cross-tenant tenant access is denied (403); the field-worker response also proves financial/inventory fields are redacted.
- #30 observations, #33 field-guide, #34 events, #35 recovery-timeline, and #36 recovery-intelligence: Alpha cannot read Beta-owned cycle identifiers; each cross-tenant parent-child probe returns 404.

Explicit route-level negative-test traceability is now **39/116 (33.6%)**. These are links to existing assertions, not newly created runtime tests. The evidence map deliberately does not count a positive tenant-scoped response as a negative authorization test. The care-calendar cross-tenant scenario, for example, verifies data separation through an empty/filtered result and is not represented as a denial.

The traceability-only update does not alter handlers, permissions, schema or runtime behavior. Latest exact-head CI before this update had API build/unit, API PostgreSQL integration, Database migration/RLS, OCI build and disposable staging rehearsal passing; browser sync E2E was still running at the time of the prior check. The new commit requires fresh exact-head CI.


### Membership lifecycle and farm/plot isolation traceability — 29 December 2026

A line-level review of `tenant.integration.test.ts` identified four additional route-level evidence links:
- #19 farm listing: an authorized request after membership suspension and after tenant suspension is denied with HTTP 403; the test also exercises role-downgrade serialization behind the active-membership lock.
- #21 farm update: a foreign-tenant farm identifier returns HTTP 404.
- #24 plot update: a foreign-tenant plot identifier returns HTTP 404.
- #25 plot archive: a foreign-tenant plot identifier returns HTTP 404.

Explicit negative-test traceability is now **43/116 (37.1%)**. These links point to existing assertions; no new runtime behavior or test cases were introduced in this documentation-only update. The tenant integration suite also contains direct PostgreSQL lock/concurrency scenarios for membership and tenant suspension, which are important authorization lifecycle evidence but are not counted as separate HTTP routes beyond the route whose request is denied after suspension.

The verification-audit mutation permission concern remains open: the POST handler uses `plant_health:read`. No permission was changed without a policy decision. Current exact-head CI status must be rechecked after this update.


### Verification-audit ledger and RLS review — 29 December 2026

Reviewed migrations 0064–0066 and the corresponding route handlers/tests:
- `plant_analysis_verification_audits` has ENABLE and FORCE RLS with a tenant_id policy, composite tenant-scoped foreign keys, and runtime grants limited to SELECT/INSERT. Runtime UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER are revoked.
- The audit-row trigger enforces immutable ledger/hash behavior; migration 0065 adds a tenant-parameterized chain-integrity function with PUBLIC execute revoked and app_runtime execute granted.
- `plant_analysis_verification_revision_bridges` also has ENABLE/FORCE RLS and tenant-scoped policy. Runtime receives SELECT only; direct INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER are revoked. The bridge is populated through a SECURITY DEFINER trigger function whose public execute is revoked.
- Existing integration coverage verifies audit creation, idempotent replay, chained hashes, tamper detection and cross-tenant parent-cycle 404s for integrity and revision-continuity reads.

The route contract now links the existing cross-tenant integrity/revision-continuity probes for routes #90 and #91. Traceability is **45/116 (38.8%)**.

**Unresolved policy gap (not silently changed):** route #88 POST verification-audits currently enters `withTenantContext` using `plant_health:read`. The integration scenario that creates/replays audit rows uses the owner token; it does not prove that viewer or field_worker are denied, nor establish which role should be allowed to append a verification audit. The permission registry has `plant_health:review` for agronomist, but not owner/admin, so replacing the current permission with that value would change role semantics and could deny existing owner/admin workflows. A deliberate policy decision is required before runtime changes. The database-level append-only ledger controls are strong, but they do not substitute for the API authorization decision.

Latest exact-head CI is still running at the time of this review; no green claim is made for the newest commit.


### Plant Analysis mutation-route evidence mapping — 29 December 2026

A line-level review of the existing cultivation integration test linked six further mutation routes to concrete viewer-denial assertions:
- #75 POST human review: `viewerCannotReview` → 403.
- #77 POST advisory creation: `viewerCannotCreateAdvisory` → 403.
- #79 POST advisory acknowledgement: `viewerCannotAcknowledge` → 403.
- #80 POST advisory completion: `viewerCannotComplete` → 403.
- #81 POST advisory withdrawal: `viewerCannotWithdraw` → 403.
- #85 POST follow-up evaluation: `viewerCannotEvaluateA7` → 403.

Explicit route-level negative-test traceability is now **51/116 (44.0%)**. These are links to existing tests; they do not represent six newly added runtime tests. The existing assertions prove viewer role denial but do not all assert before/after database and audit invariance. That stronger mutation-safety evidence remains a separate acceptance criterion.

The verification-audit POST (#88) remains unresolved because its current permission is `plant_health:read`. Do not infer its intended role policy from the other Plant Analysis mutation routes. It needs an explicit least-privilege decision and dedicated role matrix.

### RLS catalog guard review — exact-head follow-up, 29 December 2026

Reviewed `database/tests/tenant_rls_catalog_smoke.sql` and `database/tests/tenant_rls_smoke.sql` against the migration-derived security model:

- The static core-table list is an explicit presence check for 27 named tenant-owned tables. It is not the full tenant-table inventory.
- The subsequent catalog scan enumerates every ordinary/partitioned relation in schema `tsrfarm` with a live `tenant_id` column and requires both ENABLE and FORCE RLS. It also requires at least one permissive policy and rejects permissive policies that do not reference `app.tenant_id`, with narrowly scoped exceptions for the two identity-lock policies on `tenants` and `tenant_memberships`.
- `app_users` is separately required to have ENABLE/FORCE RLS and every permissive policy must bind both `app.auth_issuer` and `app.auth_subject`.
- The catalog guard rejects runtime/identity roles with SUPERUSER or BYPASSRLS, checks inherited bypass roles for `app_runtime_ci`, and rejects application relations owned by runtime roles.
- The view inventory is intentionally fail-closed: exactly five reviewed views, expected owner identities, `security_barrier=true`, and `security_invoker=false`. The published crop encyclopedia additionally has an explicit dependency allowlist and materialized-view drift check.
- Runtime smoke scenarios exercise identity bootstrap before tenant selection, tenant read isolation, cross-tenant insert denial, core-record delete denial, append-only audit behavior, and fail-closed behavior without tenant/auth context.

**Boundary of the evidence:** the dynamic `tenant_id` scan is the broad future-table RLS guard; the 27-entry list is not. These tests do not by themselves prove every table's complete column-level ACL, every SECURITY DEFINER function's intended caller matrix, or every HTTP route's authorization. Those remain separate migration/function/route review workstreams. The SQL source has been reviewed here; this note does not claim a fresh local execution. The exact-head Database workflow is green on `a2a20da74e5060a6365a23f4675169404156372a`.

### Exact-head CI confirmation — 29 December 2026

GitHub Actions runs associated with candidate commit `a2a20da74e5060a6365a23f4675169404156372a` are completed successfully for all four workflows: API checks, Database checks, OCI build identity checks, and Local staging rehearsal. This confirms workflow success for this exact candidate, not security acceptance. The verification-audit POST permission concern on route #88 remains open and requires an explicit role-policy decision before runtime authorization can be changed.

### Route #88 focused handler and test review — 29 December 2026

A direct review of `apps/api/src/routes/plant-analysis-verification-audits.ts`, `apps/api/src/auth/tenant-context.ts`, and the verification-audit section of `apps/api/test/cultivation.integration.test.ts` confirms:

- The POST handler calls `withTenantContext` with `plant_health:read`; the three GET handlers use the same permission, which is appropriate for read endpoints.
- `roleCan` grants `plant_health:read` to all six declared roles. Consequently, all six roles pass the common role-permission gate for POST; this is an implementation fact, not a conclusion about intended policy.
- The currently inspected integration path creates and replays an audit using the owner token. It includes foreign-tenant probes for integrity and history, but does not include a role matrix for POST or a denied-write state/audit invariance check.
- The append itself is transaction-scoped, uses a tenant-scoped ledger query, and relies on database append-only/hash-chain controls. These properties do not establish least-privilege authorization at the HTTP boundary.

No code or permission was changed. Acceptance requires a product policy decision, followed by positive and negative role cases, database/audit invariance on denied requests, and exact-head CI. Until then route #88 remains an explicit open finding.

### Migration-derived function and build-attestation review — 29 December 2026

Reviewed migrations 0018–0020 and 0055, 0064–0068 on the exact candidate tree.

**Function search-path and execution controls**
- Migration 0018 pins the search path of the listed trigger and identity-lock functions to `pg_catalog, tsrfarm, pg_temp`, keeping the temporary schema last.
- Migration 0019 revokes PUBLIC execution from the four pre-existing trigger functions it names. Its own comment correctly limits the claim: PostgreSQL's default global function EXECUTE privilege is not revoked per schema by this migration, and future functions require explicit ACL review.
- Migration 0020 defines `lock_active_tenant_membership(uuid,uuid)` as SECURITY DEFINER with a pinned search path, assigns ownership to the non-login `app_identity_lock` role, revokes PUBLIC execution, and grants execution to `app_runtime`. The function takes tenant and membership share locks and validates issuer/subject-bound active identity before returning membership role.
- Migration 0064 defines the verification hash helper with a pinned search path and revokes PUBLIC execution; runtime receives EXECUTE for use by the chain-integrity operation. The row guard is trigger-only and PUBLIC execution is revoked.
- Migration 0065 pins the chain-integrity function search path, revokes PUBLIC execution, and grants runtime execution.
- Migration 0066 pins the continuity-check and trigger-function search paths; PUBLIC execution is revoked from the bridge guard and SECURITY DEFINER bridge-link function. The continuity function is granted to runtime.

**Build-attestation and run provenance**
- Migration 0067 separates release admission from application runtime. The release operator is NOLOGIN and receives SELECT/INSERT on attestation and revocation ledgers, with mutation privileges revoked. Runtime receives SELECT only through the published, security-barrier view owned by a dedicated NOLOGIN reader role; the underlying tables are not granted to runtime.
- The attestation migration explicitly states that Ed25519 signature verification occurs in the trusted release-admission workflow. PostgreSQL stores the verified attestation and enforces ledger controls; it does not independently verify the signature. This boundary is accurately documented and must remain explicit in operational claims.
- Migration 0068 adds engine-build identity to new analysis runs and rejects inserts unless all identity fields match a currently published attestation and the embedded result-document identity. Historical rows remain nullable rather than receiving fabricated provenance.
- Migration 0055 already applies an immutable-run trigger to UPDATE/DELETE and grants runtime SELECT/INSERT only. Therefore the 0068 insert-time engine identity check is protected from later mutation by the existing run immutability trigger.

**Review boundary / remaining evidence**
- Source review found consistent pinned search paths and explicit PUBLIC revocations for the inspected SECURITY DEFINER functions. This is not a complete catalog-derived inventory of every function, overload, owner, ACL, sequence, or inherited role across all migrations.
- The RLS catalog smoke test's five-view allowlist includes the engine-build attestation view and validates its owner/security options. It does not, by itself, establish all base-table grants for every principal; the migration ACLs above were inspected as source.
- The trusted release operator remains a privileged admission principal. Its credentials/workflow identity, least-privilege provisioning, and revocation authority require operational controls outside the SQL migration.
- No database permissions, function definitions, runtime handlers, or production objects were changed by this review.

**Assessment:** no confirmed bypass was identified in these inspected migration slices. The remaining assurance task is a catalog-executed function/sequence/ACL inventory on the exact candidate database, including effective privileges and role inheritance, plus exact-head RLS execution evidence. A26 acceptance remains OPEN; route #88 POST verification-audit permission remains a separate unresolved policy decision.

### Runtime security smoke-test reconciliation — 29 December 2026

A further inspection of `database/tests/runtime_security_smoke.sql` corrects and narrows the earlier evidence boundary:

- The existing runtime smoke test already checks effective relation privileges (including inherited grants and PUBLIC), a reviewed relation allowlist, column-level privileges, schema CREATE boundaries, and runtime ownership of relations, routines, types and databases.
- It inventories effective sequence privileges and allows only sequences owned by the explicitly named append-only runtime tables. It also checks default privileges for future objects in `tsrfarm`.
- Its function-security block pins search paths for a named set of 28 trigger/identity/CIME/costing functions, rejects unexpected SECURITY DEFINER functions, asserts the expected SECURITY DEFINER count and allowlist, and checks that SECURITY DEFINER functions do not grant EXECUTE to PUBLIC. It also constrains EXECUTE grantees for identity-lock and CIME SECURITY DEFINER entry points.
- This is materially broader than the RLS catalog test alone. The prior statement that no catalog-derived function/sequence/ACL review existed was too broad: these controls already exist in the runtime smoke suite and must not be duplicated.
- The function inventory is nevertheless partly explicit/name-based: the pinned-search-path loop covers a named set, while the SECURITY DEFINER check dynamically scans all functions. A newly added non-SECURITY-DEFINER trigger helper outside the named list could require explicit inventory maintenance. The test also does not establish every function's complete intended EXECUTE matrix; its detailed grantee restrictions apply to the identity and CIME SECURITY DEFINER groups.
- The exact candidate CI must execute this test using the actual runtime login. Source presence is not execution proof. The PostgreSQL migration/RLS workflow is green on head `b25eb2d8320bf4b41da4641294212f3ac65e567b`; API PostgreSQL integration, browser sync E2E and disposable staging rehearsal were still in progress at the latest check.

**Revised assessment:** the repository already has meaningful runtime catalog controls for relation, sequence, function ownership, SECURITY DEFINER search paths, PUBLIC EXECUTE, selected function grantees and default privileges. Remaining work is to verify exact-head execution and inspect any uncovered ordinary-function EXECUTE grants/trigger-helper inventory gaps without duplicating existing guards. Route #88 remains a separate API least-privilege policy issue. A26 acceptance remains OPEN.

### A26 negative-test traceability gap decomposition — 29 December 2026

Re-read the machine-readable A26 contract at exact head `3e7d13bce14914469a69735fa0bbbecc8903034f`. It contains 116 unique route identities; 51 entries have a populated `negativeTest` field and 65 do not (44.0% traceability; 56.0% unmapped).

The 65 unmapped entries decompose as:
- 2 public GET routes (`GET /api/v1/crops`, `GET /api/v1/crops/:code`): public access is intentional; a negative tenant-role test is not the correct acceptance criterion. Keep these in a public-route positive/unauthenticated contract instead of counting them as missing tenant-denial probes.
- 1 OIDC identity GET (`GET /api/v1/identity/me`): requires identity-authentication positive/negative coverage, not a tenant permission denial.
- 38 tenant-permission GET routes: require proof of unauthenticated denial, wrong-tenant isolation, and permission-specific denial where the role matrix contains a role without the required permission. Avoid writing blanket viewer-denial tests for permissions that viewers legitimately possess.
- 22 tenant-permission POST routes and 2 PATCH routes: require denied-role tests plus before/after domain and audit invariance where the operation is mutating. Existing module integration coverage may already exercise some of these; the contract currently does not point to it, so do not equate an empty mapping with proof that no test exists.

**Important special case:** route #88 is a POST that currently uses `plant_health:read`, a permission granted to all six declared roles. A denial test cannot be meaningfully specified until the allowed writer role policy is decided. Keep it explicitly policy-blocked; do not change the permission or invent a denial expectation.

**Recommended next execution order:** (1) classify the two public and one identity routes with the correct auth contract; (2) map existing integration tests to the 38 GET tenant routes and add only missing tenant/auth probes; (3) group the 24 mutating routes by module and add denied-write state/audit invariance assertions where absent; (4) resolve #88 policy before its role matrix. This reduces false gap counts and avoids duplicate tests.

This is a traceability decomposition based on the A26 contract fields, not a claim that all 65 routes are untested. Security acceptance remains OPEN pending test-to-route mapping and exact-head CI evidence.

### Existing route-authentication evidence mapped after source inspection

Inspected the exact-head API test sources rather than inferring coverage from filenames:

- Routes #1 and #2 (`GET /api/v1/crops`, `GET /api/v1/crops/:code)): `apps/api/test/crops.test.ts` exercises unauthenticated requests and verifies published PostgreSQL view access, parameterized search, pagination, invalid query rejection before database access, and 404 for missing/unpublished crop profile. These are intentionally public routes; the meaningful negative assertions are input-validation and unpublished-resource behavior, not tenant-role denial.
- Route #3 (`GET /api/v1/identity/me`): `apps/api/test/identity.test.ts` verifies missing and malformed bearer credentials return 401 before database access. `apps/api/test/identity.integration.test.ts` verifies issuer+subject binding, foreign issuer rejection, active membership/tenant filtering, suspended user denial and identity-lock serialization. `apps/api/test/oidc.test.ts` covers signature, issuer, audience, expiry, unknown key ID, missing subject, unsupported algorithm and malformed token rejection.

These three routes therefore have concrete existing test evidence despite their empty `negativeTest` fields in the A26 route contract. This confirms that the 65-entry unmapped count is a contract traceability gap, not a count of untested routes. Do not add duplicate route tests merely to populate the field. A future contract enhancement should distinguish `authEvidence` / `positiveEvidence` from `negativeTest`, and should link exact test names rather than only a free-form description.

No test source or runtime behavior was changed in this mapping pass.

### Tenant route evidence mapping — integration suites inspected

Inspected the exact-head integration suites and their assertions. The following are existing evidence anchors; they are not yet a one-row-per-route mapping in the JSON contract.

| Test suite | Existing evidence verified | Coverage boundary |
|---|---|---|
| `tenant.integration.test.ts` | Six-role farm/plot read and write matrix; farm POST denied-role state and audit invariance; tenant membership checks; cross-tenant farm/plot access and write probes | Farm/plot routes, not all tenant GETs |
| `cultivation.integration.test.ts` | Planting-cycle lifecycle, cross-tenant parent/resource probes, role-specific plant-analysis review denial, review history and analysis read flows | Cultivation and plant-analysis route families; not every route has a six-role matrix |
| `operations.integration.test.ts` | Farm-input create/receipt/consumption denied-write invariance; care template and task permission probes; foreign-cycle access; economics six-role matrix; command-center finance/inventory redaction | Operations, ledger/economics, command-center and selected care routes |
| `production-costing-policies.integration.test.ts` | Farm-manager create denial, viewer readiness read, foreign-tenant readiness 404, approval and immutability paths | Costing-policy route family; GET evidence is concentrated on readiness |
| `devices.integration.test.ts` | Six-role device management matrix; sync push/pull/bootstrap/invalidation role boundaries; before/after sync/bootstrap/audit invariance; foreign-tenant device probes | Device and sync route families |

**Concrete coverage already present:** the tenant suite explicitly tests GET farms and GET farm plots for all six roles; production costing readiness is tested for viewer and foreign tenant; operations economics is tested against all six roles; device management GET is tested against all six roles; sync changes/bootstrap GET paths are checked across the role matrix and expected device-auth boundary. Existing module suites also exercise cross-tenant 403/404 behavior and denied mutation invariance.

**Remaining evidence gap:** these suites are broad integration scenarios, but their assertions do not establish a complete 38-route tenant GET matrix. Some GET routes have positive role tests without unauthenticated/foreign-tenant negative probes; others are exercised as part of a workflow without explicit role-boundary assertions. The JSON contract's `negativeTest` field is too narrow to represent positive access evidence, foreign-tenant evidence, and denied-write invariance separately.

**Next contract change should be additive and evidence-based:** introduce structured evidence references (test file + stable test title + assertion category) for `positiveAuth`, `unauthenticatedDenial`, `roleDenial`, `crossTenantIsolation`, and `deniedWriteInvariance`. Populate only after matching the exact route path/method in the test source. Do not mark an entire module covered because one endpoint in that module is covered. No test code or runtime authorization policy was changed in this pass.

### Structured route-level test evidence introduced

Added optional `testEvidence` arrays to A26 route entries #1, #2, #3, #12 and #13. Each evidence item carries:
- `category`: the kind of evidence (for example unauthenticated denial, OIDC validation, positive role access or cross-tenant isolation);
- `file`: exact integration/unit test file;
- `test`: stable test title;
- `assertion`: concise assertion actually verified in the test source.

Evidence was grounded in inspected assertions:
- #1 and #2: public crop input validation and missing/unpublished profile behavior;
- #3: missing/malformed bearer rejection, OIDC claim/signature validation, issuer+subject identity isolation, and suspended membership/tenant/user behavior;
- #12 and #13: viewer-positive read and foreign-tenant 404 on production-costing policy detail/readiness.

Updated `route-policy-contract-a26.test.ts` to validate the shape and non-empty values of every supplied evidence item. The new field is additive and optional, so existing route entries remain valid while further mappings are added incrementally. This is the first machine-validated route-level evidence slice; it does not claim all route evidence is complete. Exact-head CI is required before acceptance.

### Additional route-level evidence mapping — farm, plot, cultivation and input inventory

Expanded machine-readable `testEvidence` coverage using exact test titles and inspected assertions. Added 20 evidence items across 19 routes:
- #6–#10: farm-input list, creation, movement history, receipt and consumption; evidence includes viewer-denied write invariance and foreign-tenant movement 404.
- #19–#25: farm and plot list/create/update/archive; evidence includes six-role read access, role-specific write matrices, denied state/audit invariance and foreign-tenant object probes.
- #26: planting-cycle collection positive access and foreign-tenant plot isolation.
- #30, #33–#36: foreign-tenant cycle isolation for observations, field-guide, events, recovery timeline and recovery intelligence.
- #37: decision-support evidence role matrix and foreign-cycle isolation.

The mapping deliberately records the exact assertion category, source test file, stable test title and observed assertion. A module-level test mention is not counted as route evidence unless the route-specific method/path assertion was inspected. The optional evidence schema is validated by the A26 contract test. This is a traceability improvement only; no runtime permissions or production data were changed.

### Sync-device and bootstrap authorization evidence

Added 13 structured evidence items for routes #104–#110 and #111–#116 from the inspected `devices.integration.test.ts` suite:
- Device listing and management: owner/admin-only access, denied-role state/audit invariance.
- Enrollment reissue, activation, credential rotation, assignment and revocation: foreign-tenant probes verify object-level isolation and expected non-disclosing outcomes; fixture-side checks verify no credential, challenge or lifecycle-audit side effects.
- Sync push/pull and bootstrap create/complete/invalidate/items: role matrix verifies permission checks occur before device-credential authentication (401 versus 403), and before/after database counts remain unchanged.

The 401 responses are intentional test-boundary evidence: the test omits a device credential to prove the request passed tenant-role authorization and stopped at device authentication. They are not interpreted as successful device operations. The evidence records the precise boundary and does not claim an authenticated-device end-to-end success for every route.

### Care-management and farm-operations route evidence

Added 22 structured evidence items across routes #38–#60. The inspected integration assertions cover care-task creation/read, template versioning and concurrent revision serialization, denied template application with state/audit invariance, assignment/start/complete/cancel lifecycle rules, activity history, private media upload-intent and single-use confirmation, plus tenant and parent-cycle boundaries for treatments, harvests and ledger operations. Economics read authorization is checked against the six-role matrix.

These assertions demonstrate selected route behaviors, not exhaustive authorization coverage for every branch or every route in the family. In particular, positive-path and negative-path evidence remain distinct, and the integration suite must pass on the exact PR head before this evidence is accepted as release proof.

### Plant-health, soil-health and harvest-performance evidence

Added 14 route-level evidence items for #61–#66, #93–#95 and #99–#103. Inspected assertions cover:
- Performance and harvest stock lifecycle: reconciled quantities, sale movements, ledger revenue, profitability, idempotent stock receipt and denied sale role.
- Plant-health cases and assessments: creation/replay, assessment history, viewer denial, field-worker expert-confirmation denial, and agronomist review.
- Soil sampling and results: viewer-denied sample creation with state/audit invariance, field-worker sample creation and replay, field-worker-denied result insertion, agronomist result registration, and interpretation role/decision boundaries.
- Foreign-tenant plot/cycle probes for plant-health and soil-sample collection.

Evidence for routes #56 (GET harvest collection) and #58 (GET ledger collection) was deliberately removed because the inspected test excerpt did not establish a direct request/assertion for those read routes. They remain classified in the route inventory but are not counted as having structured evidence. This correction avoids overstating route-level test coverage.

### Plant-analysis lifecycle route evidence — A26

Added 26 structured evidence items for routes #67–#92 from direct inspection of the exact-head `cultivation.integration.test.ts` assertions. The evidence maps:
- Read-only evidence snapshot, knowledge matching and differential responses across all six roles, including cross-tenant cycle denial.
- Snapshot capture role matrix (owner/admin/agronomist allowed; farm_manager/field_worker/viewer denied), side-effect counts, snapshot detail, engine admission gate, and immutable run/idempotency behavior.
- Run history, reproducibility manifest, human review authorization, advisory policy validation and advisory lifecycle history/transitions.
- Follow-up candidate/link/history and evaluation lifecycle, parent-cycle/run binding, role denial, idempotency, revision ordering and concurrency.
- Evaluation integrity, verification audit append/history, hash-chain tamper detection and revision-continuity bridge tamper detection.

**Route #88 remains explicitly policy-blocked.** The inspected test proves the owner append path, sequential hash chaining and idempotent replay, but does not prove a least-privilege role matrix or denied-write invariance. The handler currently uses `plant_health:read`, which is granted to all six roles. Do not treat this structured positive-path evidence as acceptance of that permission design. The allowed writer-role policy must be decided before changing runtime permissions or asserting denials.

The evidence categories distinguish successful access, role denials, cross-parent isolation, idempotency, and integrity checks. They do not claim that every role permutation or every failure branch is covered. Exact-head CI remains the execution gate.

### Remaining operational and costing route evidence

Added 13 structured evidence items for routes #4, #5, #14–#18, #27–#29, #31–#32 and #40:
- Command center: owner financial/inventory visibility, field-worker redaction and cross-tenant denial.
- Integrity monitoring: tenant-scoped index read and no-store response.
- Costing decisions: viewer read, tenant-owner-only owner-decision append, farm-manager denials, rule validation/immutability and approval state transitions.
- Cultivation writes: six-role cycle create/stage/status matrices and observation write matrix with denied-write state/audit invariance; observation media denial and idempotent registration.
- Care calendar: role access, bounded date range and tenant isolation.

The policy contract's test-title references were checked against the literal test declarations, including the costing suite's exact title. Routes #11 (GET costing-policy collection), #58 (GET cycle ledger collection) and #96–#98 (plant-health status/follow-up routes) remain without structured evidence because the reviewed excerpts did not yet establish matching route-level assertions. Route #88 remains a separate permission-policy blocker.

### Plant-health follow-up evidence and remaining route-test gaps

Added direct route evidence for:
- #97 GET plant-health follow-ups: owner reads the persisted follow-up, outcome and linked treatment provenance.
- #98 POST plant-health follow-ups: field-worker creation, idempotent replay and duplicate-evaluation rejection.

The exact test declaration is `agricultural operations enforce role, assignment, cycle integrity and offline idempotency` in `operations.integration.test.ts`.

Three routes still lack matching direct integration assertions in the reviewed test suites:
- #11 GET production-costing-policy collection: the costing suite exercises create, detail, readiness, rules and decision evidence, but not collection GET.
- #58 GET planting-cycle ledger: the operations suite exercises ledger POST, viewer write denial, foreign-cycle write denial and invalid source invariance, but not collection GET.
- #96 PATCH plant-health-case status: reviewed cultivation/operations tests cover case creation, assessment and follow-up lifecycle, but no direct status PATCH assertion was found.

Do not infer read-route coverage from a related POST test or infer status-transition coverage from creation/follow-up coverage. Add focused route tests with positive/negative role assertions and tenant-boundary checks before claiming these routes have integration evidence.

### Closing the three remaining route-evidence gaps

Focused integration assertions have now been added for the three previously unmapped routes:
- #11 GET costing-policy collection: viewer-positive collection read and explicit Beta-tenant empty-result assertion after Alpha policy creation.
- #58 GET planting-cycle ledger: viewer-positive read of an owner-created harvest-sale entry and 404 for a foreign-tenant cycle.
- #96 PATCH plant-health case status: viewer denial with status/audit invariance, owner transition to monitoring, agronomist resolution with required summary, rejection of invalid terminal transition, and foreign-cycle 404.

The tests were added to the existing production-costing, operations and cultivation integration suites. Structured evidence is now mapped to every A26 route identity. This establishes traceability to assertions; exact-head CI must still pass before the evidence is accepted as executed.

### Exact-head CI failure triage — 29 December 2026

The first full seven-check run on A26 evidence-mapping commit `53286c57f0223f6118b48538ea451bd06020b795` completed with five successes and two failures:
- `api-postgres-integration`: failed in the newly added plant-health status assertions with `ReferenceError: ownerToken is not defined`.
- `disposable-postgres-rehearsal`: reproduced the same test-code failure after applying the migrations and integration fixtures.

Root cause: the cultivation integration suite names its Alpha owner JWT `token`, not `ownerToken`. The new status lifecycle assertions referenced the wrong local variable three times. Corrected all three references to the existing owner fixture token in commit `4c79225ac43a488bd7efd627b8abb6470d308582`. No production route, permission, migration, or schema was changed.

Other checks on the failed candidate passed, including API build/test, browser sync E2E, build-and-inspect, and both PostgreSQL migration/RLS runs. Runtime RLS smoke, catalog coverage, restricted runtime login checks, and CIME fencing checks emitted passing markers. The two failing integration checks must be rerun on the corrected exact head; no pass is inferred from the prior candidate.

### Corrected exact-head CI acceptance snapshot — 29 December 2026

Corrected candidate: `ec7ac96293539fcff3713d72069b50c8743c1f75`.

All seven check runs on this exact head completed successfully:
- `api-build-and-test` — success.
- `api-postgres-integration` — success.
- `browser-sync-e2e` — success (6 browser tests passed).
- `build-and-inspect` — success.
- `disposable-postgres-rehearsal` — success.
- `postgres-migration-and-rls` — success (two independent workflow runs).

The API PostgreSQL integration log completed its 117-test run; the earlier undefined-variable failure is no longer present. The disposable PostgreSQL rehearsal also completed successfully after replaying the migrations and integration fixtures. The prior statements above that described five unmapped routes or pending CI are historical snapshots and are superseded by this section.

Reconciled contract snapshot at the same head:
- Route identities: 116/116 (100%).
- Routes with structured `testEvidence`: 116/116 (100%).
- Structured evidence objects: 121.
- Remaining route identities without a structured evidence mapping: none.
- Legacy `negativeTest` field: 51/116 (44.0%); this is a separate, narrower classification and must not be conflated with structured evidence coverage.

This does not close the policy issue on route #88. Its POST handler still uses `plant_health:read`, and its mapped evidence explicitly documents the lack of a role matrix and denied-write invariance. The application permission has not been changed. A26 remains Draft pending the explicit least-privilege decision for who may append verification-audit records and any follow-up tests for that policy. No merge to main, deployment, production migration, or runtime permission change has occurred.

### Current exact-head CI and main-branch governance review — 29 December 2026

The documentation-only candidate `c9fc460039c36229e3c7bab90d36da584242e4ad` completed all seven exact-head checks successfully:
- API build/test — success.
- API PostgreSQL integration — success.
- Browser sync E2E — success.
- Build and inspect — success.
- Disposable PostgreSQL rehearsal — success.
- PostgreSQL migration/RLS — success in both runs.

This exact-head result supersedes earlier pending snapshots. The underlying corrected code candidate `ec7ac96293539fcff3713d72069b50c8743c1f75` also had seven of seven checks pass.

Main-branch governance inspection:
- GitHub branch metadata reports `main.protected=false`.
- The branch-protection detail endpoint returned HTTP 403 (integration permission unavailable), so required status-check names and enforcement configuration could not be independently read.
- Workflow source review confirms API checks, database checks, local staging rehearsal, OCI build identity checks and web checks are defined with read-only `contents: read` permissions. Workflow definitions alone do not enforce branch protection.
- Do not claim that main has required checks or PR review enforcement. Treat the observed unprotected flag as a release-governance risk. No branch-protection setting was changed because this requires repository-owner approval and adequate integration permission.

A26 acceptance remains OPEN because route #88's least-privilege write policy is unresolved. Exact-head CI success does not resolve that policy decision. No runtime permission, production schema, main branch, or deployment was changed.

### Follow-up static review — verification-audit authorization and database function inventory

The exact route #88 source was re-read at this candidate:
- POST `/verification-audits` calls `withTenantContext(..., "plant_health:read", ...)`.
- The handler takes a tenant-scoped advisory transaction lock for the mutation ID, checks idempotent replay, evaluates the referenced evaluation, and inserts a verification audit under the actor membership.
- Parent identity checks in the evaluation query constrain tenant, cycle, advisory, run and evaluation. The append ledger and idempotency design do not replace an HTTP write-specific permission.
- The six-role registry grants `plant_health:read` to all six declared roles. Thus this route's current permission gate does not distinguish a read-only viewer from a role intended to append verification evidence.
- Existing route evidence proves owner append/idempotency and chain behavior; it does not establish denied-write invariance for viewer, field_worker or farm_manager.
- This is a confirmed least-privilege policy gap in the implemented route contract, not evidence of cross-tenant access or a proven tenant-isolation bypass. No policy change was made.

Database function-security smoke review:
- The test explicitly checks pinned search_path for a named set of 28 trigger/identity/CIME/costing functions and checks that exactly 28 names are present.
- It separately enumerates every SECURITY DEFINER function dynamically, rejects unapproved privileged functions, checks the expected count of 16, and constrains PUBLIC and role EXECUTE grants.
- Residual hardening opportunity: the pinned-search_path check for ordinary (non-SECURITY DEFINER) trigger helpers is name-inventory based. A newly introduced ordinary trigger function omitted from that list may not be detected by that particular assertion. The dynamic SECURITY DEFINER allowlist does not cover this non-SECURITY-DEFINER case.
- Recommended follow-up is a catalog-driven scan of all trigger functions in schema `tsrfarm` that require pinned search_path, with an explicit reviewed exception allowlist only where technically justified. Do not broaden this to every ordinary SQL function without checking which function categories actually need the setting.
- This finding is a test-coverage gap; no evidence currently demonstrates an exploitable function.

The latest documentation candidate remains a Draft PR. Its exact-head CI is still running at the time of this review; API build/test, API PostgreSQL integration, build/inspect and both PostgreSQL migration/RLS runs have completed successfully, while browser sync E2E and disposable PostgreSQL rehearsal were still in progress. Do not mark the full seven-check set green until those two complete.

### Catalog-driven trigger-function search_path guard implemented

A follow-up test-only hardening change was committed in `database/tests/runtime_security_smoke.sql`.

- The new catalog assertion enumerates every non-internal trigger attached to a relation in schema `tsrfarm`.
- For SQL and PL/pgSQL trigger functions, it requires the exact trusted setting `search_path=pg_catalog, tsrfarm, pg_temp`.
- The check is catalog-driven and therefore does not depend on manually adding each new trigger function name to the existing 28-function inventory.
- The existing named inventory and SECURITY DEFINER allowlist remain in place; this addition does not grant privileges, alter function definitions, or change runtime application behavior.
- The test intentionally fails closed and lists any unsafe trigger functions. Its acceptance depends on the disposable PostgreSQL and migration/RLS CI jobs passing on this exact commit.

No runtime permission, schema, data migration, production configuration, or branch-protection setting was changed.

### Follow-up RLS catalog assurance review — residual limits

A closer review of `database/tests/tenant_rls_catalog_smoke.sql` identified two limits that should remain explicit in the security acceptance record:

1. The static required-table baseline currently enumerates 27 tenant-owned relations. A separate dynamic scan discovers every ordinary/partitioned relation in `tsrfarm` that has a live `tenant_id` column and requires ENABLE/FORCE RLS plus at least one permissive policy whose deparsed expression contains `app.tenant_id`. This is useful future-proof coverage for tenant_id-bearing tables, but it is not a complete semantic inventory of every tenant-owned relation whose ownership may be inherited through a parent or composite foreign key without a local `tenant_id` column.
2. The catalog assertion uses a textual presence test for `app.tenant_id` in `pg_policies.qual/with_check`. It catches an unscoped permissive policy that omits the tenant setting entirely, but does not prove the predicate's Boolean semantics. An expression could mention the setting while also containing an overly broad OR branch. The separate runtime smoke currently demonstrates tenant isolation on the representative `farms` and `audit_logs` paths; it is not a complete runtime proof for every tenant-owned relation.

Recommended next hardening:
- Maintain an explicit reviewed inventory of all tenant-owned tables, including dependent tables without a local `tenant_id`, with each relation's isolation mechanism documented (direct tenant RLS, parent-bound composite FK plus RLS, or intentionally global/read-model allowlist).
- For each tenant-owned relation, add runtime cross-tenant read and write probes under the restricted runtime role, or a documented equivalent proof where direct writes are intentionally prohibited.
- Strengthen catalog checks from substring presence to a reviewed policy-expression contract or catalog-derived allowlist of exact policy definitions; do not treat a textual match as proof of semantic tenant equality.
- Keep global encyclopedia/read-model views on their existing explicit owner/security/dependency allowlist rather than accidentally classifying them as tenant-owned.

This is a test-assurance gap, not a demonstrated cross-tenant disclosure. No RLS policy, migration, privilege, or application behavior was changed in this review.

### Tenant-owned RLS baseline expanded from 27 to 52 relations

A source review of migrations `0029`–`0064` confirmed 25 additional direct tenant-owned tables with `tenant_id`, ENABLE/FORCE RLS and tenant-scope policies. They are now included in the static expected-table baseline in `database/tests/tenant_rls_catalog_smoke.sql`.

Newly pinned baseline entries:
- Observation/plant/soil: `observation_media_assets`, `plant_health_cases`, `plant_health_assessments`, `soil_samples`, `soil_test_results`.
- Care and inventory: `care_task_media_assets`, `care_task_media_upload_intents`, `harvest_stock_lots`, `harvest_stock_sales`, `harvest_stock_movements`, `farm_input_items`, `farm_input_movements`, `care_task_outcome_evaluations`.
- Costing: `production_costing_policies`, `production_costing_policy_rules`, `costing_decision_evidence`, `costing_run_snapshots`, `costing_run_source_manifest`, `costing_run_denominator_snapshots`.
- Plant-health / analysis: `plant_health_followups`, `plant_analysis_advisories`, `plant_analysis_advisory_events`, `plant_analysis_advisory_followup_evaluations`, `plant_analysis_advisory_followup_links`, `plant_analysis_verification_audits`.

The static baseline now contains 52 expected relations; the dynamic `tenant_id` scan remains as an additional future-table guard. The change does not modify migration DDL, policies, grants, or runtime behavior. Exact-head PostgreSQL migration/RLS and disposable rehearsal CI must pass before acceptance.

This is an inventory expansion for direct `tenant_id` relations. It does not yet claim that all parent-bound dependent relations without their own `tenant_id` have been fully mapped.

### Classification of relations without a local tenant_id

A targeted review of migrations `0001`, `0053`, `0060`, and `0061` distinguished shared reference data from tenant-owned child records:

- The six `plant_analysis_rule_*` governance tables created by migration `0053` (`plant_analysis_rule_sets`, `plant_analysis_rule_set_revisions`, `plant_analysis_rule_revision_sources`, `plant_analysis_rule_reviews`, `plant_analysis_rule_fixtures`, `plant_analysis_rule_lifecycle_events`) have no local `tenant_id`. Migration 0053 explicitly describes this as **global A3 rule governance**. They must not be incorrectly counted as tenant-owned RLS tables without a separate product/data-ownership decision.
- Their access boundary is instead explicit ACL isolation: direct access is revoked from `PUBLIC`, `anon`, `authenticated`, `app_runtime`, and `service_role`; a dedicated non-login `app_plant_analysis_rule_reader` receives SELECT on the reviewed rule-set/revision/source/fixture tables and approved evidence projection; `app_runtime` receives SELECT only on the published security-barrier view. The role's schema CREATE grant is revoked after view ownership is assigned.
- `plant_analysis_rule_reviews` and `plant_analysis_rule_lifecycle_events` are not granted to the dedicated reader role; they remain outside the runtime published read projection.
- The later A7/A9 migrations `0060` and `0061` alter `plant_analysis_advisory_followup_evaluations`, which is already a tenant-owned table with `tenant_id` and FORCE RLS. These migrations do not create separate tenant-owned child tables.
- Core `crops`, `crop_varieties`, and `growth_stages` are shared reference catalogs; their lack of `tenant_id` is not itself a missing tenant RLS policy. Tenant-owned planting and operational records bind to those reference IDs through their schema constraints.

This classification is based on migration DDL and ACL statements, not an assumption that every table lacking `tenant_id` is global. Other no-tenant tables must be individually classified before acceptance. No runtime access or ownership changes were made.

### Exact-head tenant-bound child relation diagnostic result

The PostgreSQL migration/RLS workflow on candidate `2cd211f10efbd4f09c3d05f6419a5ea7d79c7059` executed the new foreign-key catalog diagnostic after all migrations. Result:

- `child_relation | tenant_parent | foreign_key | runtime_select`
- **0 rows**

Within the diagnostic's defined scope (ordinary/partitioned relations in `tsrfarm`, direct foreign keys to a local parent relation with a live `tenant_id` column, and child relation with no local `tenant_id`), no dependent child relation was found. This is stronger than an unverified static guess, but does not prove the absence of other indirect ownership paths such as application-level references, polymorphic identifiers, JSON references, or multi-hop relations whose immediate parent also lacks `tenant_id`.

The diagnostic completed before the catalog smoke success marker; the same job then executed `runtime_security_smoke.sql` using `app_runtime_ci` and reported restricted runtime security checks passed. All seven check runs for the candidate completed successfully.

No additional dependent-table RLS policy was added because the diagnostic found no relation within the defined category. No runtime permission or schema behavior changed.

### Runtime function ACL inventory — exact allowlist review

Reviewed the current `database/tests/runtime_security_smoke.sql` function-security block (49 application functions):

- The catalog assertion requires exactly 49 functions in schema `tsrfarm`; a new function causes a fail-closed inventory mismatch until reviewed.
- The test rejects any effective `PUBLIC EXECUTE` ACL across the schema.
- It checks the exact effective `app_runtime_ci` EXECUTE allowlist: eight named functions (two identity-lock entry points, three approved A13 evidence helpers, and three A17/A18/A19 verification integrity helpers). All other application functions must be non-executable by that runtime login.
- SECURITY DEFINER functions have a separate exact allowlist of sixteen, with owner/mode checks for the identity-lock and CIME groups; PUBLIC EXECUTE is rejected.
- A catalog-driven check separately requires pinned trusted `search_path` on all SQL/PLpgSQL trigger functions. The named 28-function check additionally covers selected non-trigger identity/CIME/costing routines.

This provides an exact effective runtime EXECUTE boundary for the tested CI login, rather than relying only on a few positive privilege checks. Residual limits: the static count and named allowlists require maintenance when legitimate functions are added; ACL review is not a substitute for semantic review of every function body and its SECURITY DEFINER call graph. No function grant or definition was changed.

### CIME LOGIN concurrency harness — temporary-principal lifecycle hardening

Review of `scripts/staging/test-cime-worker-login-concurrency.sh` found that the test previously reused two fixed LOGIN role names, reset their passwords to a static CI string, and did not drop the roles at exit. The workflow currently invokes this script in PostgreSQL CI, but the script's location/name made accidental reuse against persistent staging unsafe.

The harness is now hardened:
- Creates two unique per-run LOGIN principals using timestamp plus Bash process ID.
- Generates a throwaway random password from `/dev/urandom`; no static credential is embedded.
- Never alters or reuses a pre-existing principal.
- Installs an EXIT cleanup trap before role creation, terminates any remaining sessions for the two unique principals, and drops both roles even if setup fails partway through.
- Retains the actual LOGIN-based concurrent claim, session_user ownership, wrong-worker heartbeat denial, owner heartbeat and completion assertions.

The change is confined to the test harness. It does not alter the production CIME capability role, SECURITY DEFINER functions, grants, or worker behavior. Exact-head API/PostgreSQL CI and disposable rehearsal are required before this harness change is accepted.

### A19 trigger SECURITY DEFINER owner — residual least-privilege finding

Reviewed migration `0066_plant_analysis_verification_revision_continuity.sql` and the runtime function ACL smoke assertions.

The trigger function `link_plant_analysis_verification_revision_bridge_after_audit()` is intentionally SECURITY DEFINER because it inserts the immutable revision bridge while direct INSERT is revoked from `app_runtime`. The runtime smoke correctly:
- includes this exact signature in the SECURITY DEFINER allowlist (16 total);
- rejects PUBLIC EXECUTE;
- pins the function search_path;
- rejects runtime principals as function owners.

However, unlike identity-lock and CIME functions, the smoke does **not** assert a dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS owner for this A19 trigger function. Migration 0066 also does not explicitly ALTER its owner. Therefore the least-privilege owner boundary for this trigger remains unproven and may inherit the migration executor's owner. This is a privilege-hardening gap, not evidence of an exploitable route or cross-tenant bypass.

Do not silently change ownership: a correct fix must introduce a dedicated NOLOGIN/NOSUPERUSER/NOBYPASSRLS role, grant only SELECT on the evaluation/audit sources and SELECT/INSERT on the bridge table, grant EXECUTE on the hash helper, preserve FORCE RLS tenant context for trigger writes, and add catalog plus runtime tests proving tenant-scoped bridge insertion and denied cross-tenant insertion. This needs its own migration and disposable PostgreSQL rehearsal. The current branch records the finding only; no production grant/owner changes were made.

### A19 dedicated SECURITY DEFINER owner implemented (migration 0069)

Added `database/migrations/0069_a19_revision_bridge_definer_owner.sql`:

- Creates/normalizes `app_plant_analysis_bridge_writer` as NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS.
- Grants schema USAGE only.
- Grants SELECT on the evaluation and verification-audit source tables.
- Grants SELECT/INSERT on the revision-bridge table only.
- Grants EXECUTE on the A17 audit SHA-256 helper only.
- Transfers ownership of `link_plant_analysis_verification_revision_bridge_after_audit()` to this dedicated role.
- Does not grant BYPASSRLS; FORCE RLS and the existing tenant policy remain in effect for trigger reads and writes.

Extended `database/tests/runtime_security_smoke.sql` to require the exact A19 function owner, restricted role attributes, required SELECT/INSERT privileges, and absence of UPDATE/DELETE on the bridge table. Existing API PostgreSQL integration creates a revision-2 verification audit and asserts the trigger-generated bridge is present and continuity is intact; this now exercises the dedicated owner under the normal tenant request context.

Acceptance remains pending exact-head PostgreSQL migration/RLS, API PostgreSQL integration, and disposable staging rehearsal. No production database was changed.

### A3 rule-governance SECURITY DEFINER owner hardening (migration 0070)

A further owner review found five SECURITY DEFINER trigger functions created by migration 0053 without an explicit owner assignment:
- `guard_plant_analysis_rule_set_identity()`
- `guard_plant_analysis_rule_revision()`
- `guard_plant_analysis_rule_review()`
- `guard_plant_analysis_rule_child_mutation()`
- `record_plant_analysis_rule_lifecycle_event()`

Added migration `0070_plant_analysis_rule_guard_definer_owner.sql` and dedicated role `app_plant_analysis_rule_guard` with NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB and NOCREATEROLE. The role receives:
- SELECT on the rule-set, revision, source, review, fixture and approved-evidence relations.
- Column-level UPDATE on `plant_analysis_rule_sets.id` only, required by the existing publication transition's `SELECT ... FOR UPDATE` row lock; no table-level UPDATE or other column UPDATE.
- INSERT only on rule lifecycle events and maintenance audit events.
- USAGE/SELECT only on the maintenance audit serial sequence used by the lifecycle audit trigger.
- No schema CREATE after ownership transfer.

All five SECURITY DEFINER functions are assigned to this role. The migration does not change API permissions or published rule content. Runtime security smoke now asserts the five exact function owners, restricted role attributes, membership isolation, reviewed relation grants, absence of unrelated write privileges, the single row-lock column privilege, and exact audit-sequence privileges.

The API CI, Database CI and disposable staging migration runners now include migration 0070. The migration directory and all three runner inventories contain 69 canonical migrations (there is no migration 0027). Exact-head PostgreSQL migration/RLS, approved rule-set lifecycle smoke, API integration and disposable rehearsal are pending for this new candidate. No production database was changed.

### A19 owner membership isolation and main-branch recovery

A review action intended for the A26 feature branch was briefly committed to `main` as `38dae68a100d94cffa66aff5b6c9bf70b3d875cf`. The commit only added `NOINHERIT` to the A19 dedicated owner role in migration 0069; it did not apply the migration to any database. Following explicit owner approval, `main` was restored by a forward-only revert commit `780ad79d9a4a670045fe827250d6dcdf9e11821e`, whose tree matches the pre-incident baseline commit `f6190cfc8f44320ce7e973c2fe6db61848a8b8e3`. No force push was used. Main's current tree is therefore restored; its history contains the original accidental commit and the compensating revert.

The intended change is now isolated on the A26 feature branch:
- Migration 0069 creates and normalizes `app_plant_analysis_bridge_writer` as NOLOGIN and NOINHERIT, in addition to the existing restricted attributes.
- `runtime_security_smoke.sql` now asserts NOINHERIT, rejects any membership where this owner is a member of another role, and checks NOBYPASSRLS/NOLOGIN and restricted attributes.
- This is a feature-branch-only candidate change and requires fresh exact-head CI. It is not applied to production.

The PR remains Draft. Do not infer that main branch protection is active: the repository API still reports `main.protected=false`. No branch-protection setting was changed.

### Soil sample parent-cycle authorization closure

Route review found that `POST /api/v1/tenants/:tenantId/plots/:plotId/soil-samples` validated the tenant-owned plot but did not pre-validate an optional `plantingCycleId` against that same tenant and plot before INSERT. The database already had a composite foreign key `(tenant_id, plot_id, planting_cycle_id)` to `planting_cycles`, so the database prevented a cross-tenant or wrong-plot reference, but the API could surface the FK violation as an internal error instead of a deliberate not-found response.

Fixed the handler to validate the cycle using all three keys before inserting. Added an integration probe using a foreign-tenant cycle and asserted HTTP 404 plus unchanged soil-sample and audit counts. The composite FK remains as the database integrity backstop. No schema or RLS change was required.

Exact-head CI is pending. This is a confirmed API error-handling/parent-scope validation gap, not evidence that cross-tenant data was persisted or disclosed.

### A28 agricultural-engine integration review: weather cache durability

Reviewed `apps/api/src/integrations/weather/open-meteo.ts` and its provider tests. The adapter validates coordinates, bounds the forecast to three days, normalizes provider values, includes attribution, rejects malformed responses and reports provider failures without fabricating measurements. These are positive adapter-level controls.

A durability gap remains: its only cache is a process-local JavaScript `Map` with a 10-minute TTL. It is not persisted to PostgreSQL, has no durable provenance history, and cannot provide a last-known-good weather result after process restart. The reviewed adapter has no database dependency or repository interface. The repository tree at this candidate contains the adapter and provider unit tests, but no weather-specific migration or weather-specific database smoke test. Therefore PostgreSQL persistence, tenant/farm/plot scoping, spatial resolution metadata and stale-cache fallback are not yet evidenced by this implementation.

This is an integration completeness gap, not a tenant data leak. Do not replace the current cache or add a speculative migration in this security PR. The correct follow-on is a dedicated weather persistence workstream: tenant-scoped farm/plot location lookup; provider adapter independent of persistence; PostgreSQL current-observation and forecast snapshots with provider, fetched_at, observed/forecast timestamps, coordinates, timezone, resolution and payload schema version; freshness and stale fallback policy; idempotent ingestion; and RLS/catalog/runtime tests. The application must continue to use last-known-good data or explicit manual input when the provider is unavailable.

GIS spatial persistence and route/UI integration require separate inspection; no GIS completion claim is made here.
