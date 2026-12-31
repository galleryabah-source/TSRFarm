# TSRFARM — Route Authorization Source Audit

**Branch:** `security/tenant-rls-runtime-login-probes`  
**Snapshot:** 2026-12-31 (reconciled against current isolated feature branch)  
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
- `apps/api/test/soil-health.integration.test.ts` exercises field-worker sample creation, viewer denial with unchanged sample/result/audit counts, exact idempotent replay and conflicting replay, field-worker denial of interpretation, cross-tenant nested sample lookup rejection, agronomist result entry, viewer result read, and atomic rollback of result/status writes when the final audit append is forced to fail.
- `apps/api/test/plant-health-security.integration.test.ts` exercises viewer denial without case/audit side effects, field-worker case creation, invalid source-observation rejection, field-worker expert-review denial without assessment/audit side effects, agronomist expert review, follow-up idempotent replay and key-reuse conflict, cross-tenant nested case lookup rejection, and a forced audit failure. A non-transactional sequence sentinel proves the audit trigger was reached; assertions prove the new follow-up and its inline observation are rolled back together. It also verifies field-worker resolution denial, agronomist resolution, and rejection of follow-ups after case closure.
- The cultivation integration suite also exercises the care-task media upload-intent failure path with a disposable database trigger; this proves the intent transaction rolls back when the injected database write fails, but does not replace a complete live Storage-provider acceptance test.
- Operations, costing, bootstrap-concurrency and tenant-membership-lock integration suites provide additional targeted runtime coverage.
- `database/tests/tenant_rls_catalog_smoke.sql` checks ENABLE/FORCE RLS coverage for the tenant-owned inventory and future tables carrying `tenant_id`.
- `database/tests/runtime_security_smoke.sql` runs as the actual restricted `app_runtime_ci` login and verifies role attributes, schema access, search path, forbidden DDL/public access, hard-delete restrictions and fail-closed RLS behavior.

These are meaningful controls, but they do not yet constitute a complete negative-test matrix for all 91 routes and every side-effecting subsystem.

## Remaining acceptance gaps — OPEN

1. Expand role/permission runtime probes across every critical permission family and every route where role-specific behavior changes the result.
2. Expand guessed foreign-ID and mismatched nested parent/child tests across all high-risk writes, especially media and bootstrap sessions. Soil sample and Plant Health nested tenant rejection now have dedicated PostgreSQL-backed runtime probes.
3. For each denied mutation family, prove that domain rows and all applicable audit, ledger, sync receipt, outbox and media effects remain unchanged. Existing checks cover selected paths, not every mutation family.
4. Extend pooled-connection failure coverage beyond the forced database-error case to additional rollback/timeout/cancellation paths; retain the sequential, concurrent and failed-request cleanup assertions.
5. Complete human review of manifest semantics against product/business policy; AST parity can prove source consistency but cannot decide whether a permission is appropriate.
6. Complete staging security acceptance using the intended production identity issuer, audience, JWKS, database runtime role and storage policy.

## CI routing observation

PR #195 targets `sync/boundary-acknowledgement-persistence`; its earlier PR event did not run API or Database checks because the workflow branch filters omitted `sync/**`. PR #198 now adds `sync/**` to push and pull-request filters for API and Database workflows, and adds `gis/**` to the API pull-request filter. The push and pull-request API/Database workflows for PR #198's current head completed successfully. PR #198 remains Draft, so PR #195 will not inherit the corrected target-branch workflow filter until that configuration change is approved and merged into its base branch. Do not treat an absent check as a passing check.

## Exact-head CI evidence

The exact PR #197 code head inspected for this snapshot is `3af16c32b3da03b29c500d15b55399d0a28b2df8`.

On that exact code SHA, API, Database and disposable staging workflows completed successfully:

- **Database checks:** `postgres-migration-and-rls` and `postgis-capability-smoke`.
- **API checks:** `api-build-and-test`, `api-postgres-integration`, `browser-sync-e2e` and `container-image-build`.
- **Container image build:** the production image built from the repository root, started with no external credentials, ran as a non-root user, and passed the process health probe.
- **Local staging rehearsal:** `disposable-postgres-rehearsal`.

The API integration workflow includes the soil-health and Plant Health security runtime tests and completed successfully on this SHA. The new container-image job verifies image construction and process startup only; it does not prove live Supabase connectivity, real-provider authentication, Storage access or production deployment. This evidence is not a substitute for full route-by-route security sign-off. Recheck the exact head after any subsequent code commit.

**Decision:** route authorization source parity and selected runtime controls have materially improved, but authorization acceptance remains OPEN. PR #197 remains Draft. No merge to `main`, production migration, or production deployment is authorized by this report.

## 2026-12-31 branch reconciliation

The current isolated feature branch retains the 91-row authorization manifest and the TypeScript AST source-parity test. The database security suite includes both catalog-level forced-RLS inventory and an actual `app_runtime_ci` LOGIN test; the latter checks tenant Alpha/Beta/no-context reuse on one authenticated PostgreSQL session, cross-tenant INSERT rejection, cross-tenant UPDATE isolation, and scoped runtime mutations. The broader runtime security smoke additionally checks effective ACLs, schema/object ownership, restricted identity-lock functions, and platform-table separation.

The catalog test is deliberately stronger than a static table list: it also discovers every `tsrfarm` table with a `tenant_id` column and requires ENABLE/FORCE RLS plus tenant-scoped permissive policies. Identity discovery exceptions are narrowly limited to the dedicated non-login `app_identity_lock` role and verified issuer/subject claims.

These controls provide catalog-wide coverage and selected actual-login runtime evidence; they do **not** establish a complete per-table, per-operation adversarial runtime matrix. In particular, do not infer that all 91 routes have six-role runtime probes or that every media/bootstrap/ledger/outbox side effect has a zero-side-effect denial test. The existing remaining acceptance gaps below remain OPEN.

The CIME branch commits do not close route-authorization acceptance by themselves. Recheck API, database and staging workflows against the exact current PR head before treating this reconciliation as CI-verified. No production identity issuer, JWKS, storage provider, credentials or production deployment is covered by disposable CI.
