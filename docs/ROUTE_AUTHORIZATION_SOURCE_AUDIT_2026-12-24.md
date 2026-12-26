# TSRFARM — Route Authorization Source Audit

**Branch:** `security/runtime-delete-privilege-hardening`  
**Snapshot:** 2026-12-26  
**Manifest:** `docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md`  
**Status:** Static source-parity controls and selected PostgreSQL-backed runtime probes are implemented. Full 91-route runtime acceptance remains OPEN.

## Scope and evidence

The route inventory contains 91 unique HTTP method/path patterns. The authorization manifest records the policy kind, base permission, additional guard and source module for each route.

`apps/api/test/route-auth-source-parity.test.ts` checks:

1. Every manifest row resolves to exactly one registered handler source declaration.
2. Public and OIDC identity routes do not accidentally use tenant context; identity discovery verifies the access token.
3. The permission set in the manifest exactly matches permissions passed to `withTenantContext` plus secondary `roleCan(actor.role, permission)` checks found in the handler.
4. Routes classified as `tenant_permission_plus_role_guard` contain a detectable executable role-guard pattern (`roleCan`, `adminOnly`, explicit `actor.role` comparison or a literal role allow-list).
5. Routes classified as `tenant_permission_plus_device` contain both `authenticateSyncDevice` and `isAuthenticatedSyncDevice` in the registered handler.
6. The independent route inventory and Fastify registration set remain exactly aligned at 91 routes.
7. Permission expressions must be statically auditable; unresolved aliases, cycles, spread arrays, invalid tokens and unsupported dynamic expressions fail closed. Statically enumerated conditional branches are both inspected.

This is source-level drift detection. It is not proof that every guard's business semantics are correct, nor a substitute for PostgreSQL-backed adversarial tests.

## Corrected authorization interpretations

- **Care outcome evaluation:** GET uses `care_task:read`; POST uses `care_task:assess`. The latter is restricted by the tenant role-permission matrix; the route handler does not contain a separate owner/admin/agronomist allow-list.
- **Decision-support evidence:** base `plant_health:read`, plus `roleCan` checks for `soil_health:interpret` and `cycle:read`.
- **Command Center:** base `farm:read`; sensitive finance/inventory and care sections are conditionally included using `ledger:read` and `care_task:read`.
- **Analytics overview:** base `analytics:read`; financial aggregates additionally require `ledger:read`.
- **Analytics trends:** operational observation, treatment and harvest-event trends only; no ledger aggregate and no secondary `ledger:read` check.
- **Cycle performance:** base `cycle:read`; finance/stock aggregates are conditionally included using `ledger:read`.
- **Device inventory GET:** `device:manage` is restricted to owner/admin by the role-permission matrix. This handler does not add a separate explicit role guard.
- **Device administration mutations:** use `device:manage` plus an explicit owner/admin guard.
- **Sync and device-bound bootstrap:** tenant permission is not sufficient; an authenticated device credential is also required. Bootstrap invalidation is an owner/admin recovery action and intentionally does not require a device credential.

## Runtime evidence already present

- `apps/api/test/tenant.integration.test.ts` exercises the six tenant roles across farm and plot read/write/archive operations. Denied mutations are checked for unchanged domain and audit state.
- The same tenant integration suite checks guessed foreign tenant IDs, mismatched same-tenant parent/child IDs, and zero side effects for selected denied cross-tenant farm/plot mutations.
- Pooled connection isolation is tested for successful and failed requests: a one-connection API pool serves different subjects/tenants sequentially, the released connection is checked for cleared transaction-local tenant and identity settings, a forced database-error request is followed by the same cleanup assertion, and 24 overlapping requests across two tenants are checked for tenant-correct results.
- Membership downgrade, membership suspension and tenant suspension are tested against authorization row-lock serialization.
- Boundary mutation tests cover idempotent replay, conflicting mutation IDs, stale revisions, denied viewer writes, and atomic rollback of geometry/revision/receipt when audit append fails.
- `apps/api/test/devices.integration.test.ts` exercises the six tenant roles against device listing/creation and sync/bootstrap boundaries. It snapshots device, challenge, credential, sync, bootstrap and audit state before denied requests and asserts that those requests leave state unchanged. It also exercises cross-tenant device/bootstrap probes and device-management mutation denial.
- Cultivation, operations, costing, bootstrap-concurrency and tenant-membership-lock integration suites provide additional targeted runtime coverage.
- `database/tests/tenant_rls_catalog_smoke.sql` checks ENABLE/FORCE RLS coverage for the tenant-owned inventory and future tables carrying `tenant_id`.
- `database/tests/runtime_security_smoke.sql` runs as the actual restricted `app_runtime_ci` login and verifies role attributes, schema access, search path, forbidden DDL/public access, hard-delete restrictions and fail-closed RLS behavior.

These are meaningful controls, but they do not yet constitute a complete negative-test matrix for all 91 routes and every side-effecting subsystem.

## Remaining acceptance gaps — OPEN

1. Expand role/permission runtime probes across every critical permission family and every route where role-specific behavior changes the result.
2. Expand guessed foreign-ID and mismatched nested parent/child tests across all high-risk writes, including media, soil results, costing evidence, Plant Health and bootstrap sessions.
3. For each denied mutation family, prove that domain rows and all applicable audit, ledger, sync receipt, outbox and media effects remain unchanged. Existing checks cover selected paths, not every mutation family.
4. Extend pooled-connection failure coverage beyond the forced database-error case to additional rollback/timeout/cancellation paths; retain the sequential, concurrent and failed-request cleanup assertions.
5. Complete human review of manifest semantics against product/business policy; AST parity can prove source consistency but cannot decide whether a permission is appropriate.
6. Complete staging security acceptance using the intended production identity issuer, audience, JWKS, database runtime role and storage policy.

## CI routing observation

PR #195 changes API route and PostgreSQL integration-test files, but its base branch is `sync/boundary-acknowledgement-persistence`. The `pull_request.branches` filter in `.github/workflows/api-check.yml` does not include `sync/**` (or `gis/**`). The latest PR event for PR #195 therefore showed Web Application Checks but no API checks. Its feature-branch push workflow is path-filtered per commit, so a later UI-only commit does not prove that earlier API changes were exercised by the current head's API workflow.

PR #197's API checks do run against its own feature-branch base and validate the current combined API tree, including the base branch content. However, the workflow filter should be corrected for integration-target branches in a dedicated CI change so future API changes targeting `sync/**` or `gis/**` cannot silently miss PR validation. Do not treat the absence of a check as a passing check.

## Exact-head CI evidence

The exact PR #197 head inspected for this snapshot is `c7fbd42e29d6587982d95c765f9ff9714ff2ea1d`.

All jobs completed successfully on that SHA:

- **Database checks:** `postgres-migration-and-rls` and `postgis-capability-smoke`.
- **API checks:** `api-build-and-test`, `api-postgres-integration` and `browser-sync-e2e`.
- **Local staging rehearsal:** `disposable-postgres-rehearsal`.

This confirms the CI and disposable rehearsal gates for that exact commit. It does not constitute production deployment, real-provider authentication acceptance, production backup/restore evidence or full route-by-route security sign-off. Recheck the exact head after any subsequent commit.

**Decision:** route authorization source parity and selected runtime controls have materially improved, but authorization acceptance remains OPEN. PR #197 remains Draft. No merge to `main`, production migration, or production deployment is authorized by this report.
