# TSRFARM — Route Authorization Source Audit

**Branch:** `security/runtime-delete-privilege-hardening`  
**Snapshot:** 2026-12-26  
**Manifest:** `docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md`  
**Status:** Static source-parity controls implemented for the 91-route inventory; runtime authorization acceptance remains OPEN.

## Scope and evidence

The route inventory contains 91 unique HTTP method/path patterns. The authorization manifest records the policy kind, base permission, additional guard and source module for each route.

`apps/api/test/route-auth-source-parity.test.ts` now checks:

1. Every manifest row resolves to exactly one registered handler source declaration.
2. Public and OIDC identity routes do not accidentally use tenant context; identity discovery verifies the access token.
3. The permission set in the manifest exactly matches permissions passed to `withTenantContext` plus secondary `roleCan(actor.role, permission)` checks found in the handler.
4. Routes classified as `tenant_permission_plus_role_guard` contain a detectable executable role-guard pattern (`roleCan`, `adminOnly`, explicit `actor.role` comparison or a literal role allow-list).
5. Routes classified as `tenant_permission_plus_device` contain both `authenticateSyncDevice` and `isAuthenticatedSyncDevice` in the registered handler.
6. The independent route inventory and Fastify registration set remain exactly aligned at 91 routes.

This is source-level drift detection. It is not a proof that every guard's business semantics are correct, nor a substitute for PostgreSQL-backed adversarial tests.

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

`apps/api/test/devices.integration.test.ts` exercises the six tenant roles against device listing/creation and sync/bootstrap boundaries. It snapshots device, challenge, credential, sync, bootstrap and audit state before denied requests and asserts that those requests leave state unchanged. It also exercises device-management mutation denial for non-admin roles.

Existing tenant, cultivation, operations and costing integration suites include selected cross-tenant parent/child resource probes and rollback/audit checks. These tests provide meaningful coverage, but they do not yet constitute a complete negative-test matrix for all 91 routes.

## Remaining acceptance gaps — OPEN

1. Expand role/permission runtime probes across every critical permission family and every route where role-specific behavior changes the result.
2. Expand guessed foreign-ID and mismatched nested parent/child tests across all high-risk writes, including media, soil results, costing evidence, Plant Health and bootstrap sessions.
3. For every denied mutation family, prove that domain rows, audit success events, ledger entries, sync receipts and outbox effects remain unchanged where applicable.
4. Verify pooled PostgreSQL tenant context cannot leak between sequential or concurrent requests.
5. Keep the manifest parser/source analyzer conservative: unknown policy forms or unrecognized permission expressions must fail CI rather than be silently ignored.
6. Complete human review of manifest semantics and retain the production security gate until staging evidence and review sign-off exist.

## CI status and decision

At the time of this snapshot, the security branch's latest fully inspected API build/test, API PostgreSQL integration, browser sync E2E, PostGIS smoke, migration/RLS and disposable PostgreSQL rehearsal checks are green on commit `19724ced9a7ab45d223e2ad0e865a1683cdb1935`. Recheck the exact PR head before relying on this statement for a later commit.

**Decision:** route authorization source parity has materially improved, but authorization acceptance remains OPEN. PR #197 remains Draft. No merge to `main`, production migration, or production deployment is authorized by this report.
