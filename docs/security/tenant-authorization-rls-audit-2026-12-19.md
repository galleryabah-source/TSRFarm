# TSRFARM — Preliminary Tenant Authorization & RLS Audit
Date: 2026-12-19
Repository: galleryabah-source/TSRFarm
Audit branch: security/tenant-authorization-rls-audit
Baseline: b8c27c740064e5977f46a487735ff3a2bf5bd18a
Source branch: feature/phase-6-1-19b-bootstrap-invalidation

## Scope and safety boundary

This is a source-level audit of API route registration, tenant authorization middleware, and migrations 0001–0022. No production deployment, production migration, or database mutation was performed. Main was not modified. Findings marked OPEN require executable PostgreSQL integration tests and/or privilege catalog inspection before closure.

## Route inventory

The source currently exposes:
- Tenant-scoped routes: farms/plots (7), cultivation/cycles/observations (8), sync devices (7), sync batches/change feed (2), bootstrap (4): 28 routes.
- Authenticated identity discovery: GET /api/v1/identity/me (1).
- Public published crop encyclopedia reads: GET /api/v1/crops and GET /api/v1/crops/:code (2).

Tenant-scoped permission mapping observed:
- farms list: farm:read; farm create/update: farm:write.
- plots list: plot:read; create/update: plot:write; archive: plot:archive.
- planting-cycle list, field guide, events: cycle:read; create/stage/status: cycle:write.
- observations list/create: observation:read / observation:write.
- device registry and lifecycle endpoints: device:manage.
- sync batch push / change pull: sync:push / sync:pull.
- bootstrap create/complete/items: sync:pull; invalidation: device:manage, with an additional owner/admin role guard.

The tenant-scoped routes use withTenantContext. That middleware verifies Bearer/OIDC identity, resolves the active app user using issuer+subject, locks active membership, checks role permission, then sets transaction-local app.tenant_id before running route SQL. It also sets no-store response headers and commits/rolls back a single tenant transaction.

## Role permission model observed

- owner/admin: all declared tenant permissions, including device:manage.
- farm_manager: farm, plot (including archive), cycle, observation and sync permissions; no device:manage.
- agronomist: farm read, plot read/write, cycle read/write, observation read/write, sync push/pull; no archive or device management.
- field_worker: farm/plot/cycle read, observation read/write, sync push/pull.
- viewer: farm/plot/cycle/observation read and sync pull.

Unknown roles fail closed in roleCan.

## RLS inventory observed in migrations

Tenant-owned tables with ENABLE ROW LEVEL SECURITY + FORCE ROW LEVEL SECURITY and tenant_id-scoped policies:
1. tenants
2. tenant_memberships
3. farms
4. plots
5. planting_cycles
6. observations
7. observation_metrics
8. audit_logs
9. planting_cycle_events
10. sync_operations
11. sync_changes
12. sync_bootstrap_sessions
13. sync_bootstrap_items
14. sync_devices
15. sync_device_credentials
16. sync_device_enrollment_challenges

Identity tables app_users also have ENABLE + FORCE RLS. Final policy in migration 0017 binds visibility to both app.auth_issuer and app.auth_subject. The membership identity-lock function is owned by a restricted NOLOGIN role.

Global/platform-managed tables include the crop/agronomy catalog, crop profiles/source links, knowledge workflow, and maintenance workflow tables. They are not tenant-owned by the current schema design; absence of tenant RLS is not itself a defect. Their runtime grants, write paths, and SECURITY DEFINER boundaries still require a separate privilege review.

## Positive controls verified from source and CI

- Migration 0018 pins the six audited trigger/identity functions to `search_path = pg_catalog, tsrfarm, pg_temp`; the runtime security smoke test asserts the exact setting and verifies the two identity functions remain SECURITY DEFINER under `app_identity_lock`.
- `database/tests/tenant_rls_catalog_smoke.sql` checks all 16 tenant-owned tables for both ENABLE and FORCE RLS, verifies tenant-context scoping for permissive policies, verifies `app_users` is issuer+subject scoped, checks runtime/identity-lock roles for BYPASSRLS/SUPERUSER, checks inherited roles of `app_runtime_ci`, and rejects runtime ownership of application relations.
- The catalog assertion has one narrowly scoped exception: `tenant_memberships.memberships_identity_lock` may be permissive without `app.tenant_id` only when assigned to `app_identity_lock` and when both `app.auth_issuer` and `app.auth_subject` appear in its predicate. This identity-lock policy must resolve the membership before tenant context exists; no other permissive policy receives this exception.
- CI on commit `d85ebccb57a89cb391968eb4a69d46f2b2eb10ad`: Database checks PASS; Local staging rehearsal PASS; API build-and-test PASS; API PostgreSQL integration PASS; Browser sync E2E PASS (all 5 checks green). Staging rehearsal uses a disposable PostgreSQL container and no remote database.
- CI on commit `4f81795beb7b8cb9281aa58cb846a37458180f28`: Database checks, API checks, and Local staging rehearsal all PASS. The effective sequence ACL smoke test inventories application sequences and permits only the append-only audit/sync/bootstrap sequence set, requiring USAGE + SELECT and denying UPDATE.
- Subsequent branch hardening adds fail-closed ownership checks for all six audited trigger/identity functions and verifies `app_runtime_ci` inherits the two required identity-lock EXECUTE grants. Cross-tenant integration coverage now re-reads Beta cycle, observation, and device state through the runtime login after Alpha's denied mutation attempts, including checking that no device-revocation audit event was appended. These additions passed Database and API CI on commit `7621a169d79d115361ff8cb56a57bb9e434999cc`; the follow-up schema ACL assertions passed Database and API CI on commit `97b28171704ad86bd846823e1cebd75c44820403`.

- Core tenant-owned data tables use FORCE RLS, not merely ENABLE.
- Tenant RLS predicates use transaction-local app.tenant_id.
- Composite tenant foreign keys protect farm/plot/cycle/observation and device relationships against cross-tenant references.
- Runtime hard-delete privileges are revoked from core cultivation records.
- Audit log mutation privileges are restricted; runtime is granted SELECT/INSERT.
- Sync receipt/change feed and bootstrap snapshots have RLS and restricted runtime mutation grants.
- Device credentials persist SHA-256 verifiers for high-entropy random secrets; device credential checks use timingSafeEqual after server-side device resolution.
- Bootstrap sessions are bound to verified device identity.

## Open findings / verification queue

### AUTHZ-001 — Route-level authorization and object ownership adversarial coverage
Status: PARTIALLY VERIFIED — the PostgreSQL integration suite now seeds all six tenant roles (owner, admin, farm_manager, agronomist, field_worker, viewer) and exercises actual farm/plot route handlers against the role matrix. All six roles must read farms and plots; farm writes are allowed only to owner/admin/farm_manager; plot writes are allowed to owner/admin/farm_manager/agronomist. Denied plot writes assert both domain row count and audit row count remain unchanged. This role-matrix expansion passed API build/unit tests, PostgreSQL integration, browser sync E2E, Database checks and disposable Local Staging Rehearsal on commit `779953186f1b8dc8902935205354cfbc771e52f1`.
Existing integration coverage also exercises cross-tenant farm/plot/cycle/observation/device access, mismatched farm/plot parent IDs, issuer/subject collision in tenant authorization, suspended membership/tenant, disabled identity, and concurrent role downgrade and membership/tenant lifecycle changes.
Remaining: extend the systematic six-role matrix to every tenant route, including device-management owner/admin-only guards and device-gated sync/bootstrap endpoints; add route-by-route negative assertions for all nested object IDs and all denied-write side effects. Keep farm-level assignment semantics explicitly tenant-wide until a product-owner policy decision is recorded.

### RLS-001 — Runtime role bypass and complete table inventory
Status: PARTIALLY VERIFIED — the new catalog smoke test passes in Database checks and Local staging rehearsal for the 16 declared tenant-owned tables, app_users, runtime role bypass attributes, inherited bypass roles, and runtime relation ownership.
The disposable runtime-login smoke test now rejects ownership by runtime principals across the database catalog for relations (including views, materialized views and sequences), routines, types and databases. It inventories effective table/column privileges for every application-schema table, partitioned table, view, materialized view and foreign table; application sequence privileges are checked against the append-only allowlist. Runtime schema CREATE/ownership boundaries, PUBLIC CREATE on the private schema, effective table/column privileges, schema-scoped default ACLs, and application sequence privileges therefore have disposable-CI catalog assertions. Remaining: adversarial evaluation of RLS policy expressions (not just catalog text matching), semantic review of view definitions/dependencies and materialized-view refresh paths, and live target-database ACL verification before any deployment. Global/default ACL effects must still be assessed against the actual target database without changing shared global defaults.

### RLS-002 — Platform/global tables privilege boundary
Status: PARTIALLY MITIGATED — the disposable runtime-login smoke test verifies that the ordinary API runtime has no table-level privileges on crop profile/source backing records, knowledge curation/ingestion/review tables, or maintenance job/finding/approval/audit tables. The curated crop catalogs are explicitly read-only, and the published crop encyclopedia view is required to remain readable.
Additional hardening on the current audit branch expands the read-only assertions to reject effective REFERENCES/TRIGGER grants and column-level INSERT/UPDATE/REFERENCES grants on catalog tables and the published view, in addition to INSERT/UPDATE/DELETE/TRUNCATE. The generic effective-ACL inventory also rejects unapproved table and column grants on all other application relations.
The stricter table-, column-, REFERENCES- and TRIGGER-privilege assertions passed Database checks on commit `779953186f1b8dc8902935205354cfbc771e52f1`. The current catalog smoke test also checks effective privileges across all application-schema views and materialized views and rejects runtime ownership across the database catalog. Remaining: review view definitions, security-invoker/barrier semantics, underlying relation exposure and materialized-view refresh ownership; prove any future platform workflow uses a separate, narrowly scoped identity rather than broadening app_runtime.

### RLS-004 — Published crop encyclopedia view ownership boundary
Status: HARDENED IN THIS BRANCH — migrations 0005–0006 intentionally expose a deterministic published-crop read model while the API runtime has no direct access to crop profile, source-link or knowledge-source curation tables. PostgreSQL evaluates ordinary view access using the view owner's privileges unless security-invoker semantics are enabled. Leaving the owner implicit would make the publication boundary depend on whichever migration principal happened to create the view.

Migration `0022_isolate_published_encyclopedia_view_owner.sql` introduces a dedicated `app_encyclopedia_reader` NOLOGIN/NOINHERIT, non-superuser, NOBYPASSRLS role. It receives SELECT only on `crops`, `crop_profiles`, `crop_profile_sources` and `knowledge_sources`; it owns only the published view and has no schema CREATE privilege after ownership transfer. The view explicitly uses `security_barrier=true` and `security_invoker=false`, preserving the intentional read-through behavior without granting API runtime direct curation-table access. The runtime retains SELECT on the view only.

The runtime security smoke test now asserts the dedicated owner's role attributes, absence of role memberships, exact schema privileges, exact source-table SELECT allowlist, view ownership/options, and absence of direct runtime access to curation tables. API integration and disposable staging workflows apply migration 0022; Database checks and local staging rehearsal execute the runtime-login smoke test after it.

Validation: HARDENED IN BRANCH — CI VERIFIED. The functional commit `0f3f150892e2b428e80a8cc0fb36c3299627c9f7`, which includes migration 0022 and the runtime/view assertions, passed Database migration/RLS/catalog/runtime checks (run `50488782630`), API build/unit + PostgreSQL integration + browser sync E2E (run `50488782617`), and disposable PostgreSQL staging rehearsal (run `50488782606`). The subsequent documentation-only PR head `9d869b822e013218caa0d9394ba0ec7e1caeec43` also passed Database checks (run `50488933911`) and disposable staging rehearsal (run `50488933919`); API source and migration files were unchanged from the functional commit. This verifies the branch implementation in disposable CI only. It does not certify a live target database; target ACL verification remains a separately approved release gate. No live database was modified.

### AUTH-001 — Identity discovery path parity
Status: HARDENED IN THIS BRANCH — `/api/v1/identity/me` emits `Cache-Control: no-store` and `Pragma: no-cache`; unit and PostgreSQL integration tests assert the headers. The route retains its own transaction because no tenant has been selected yet.
The route resolves the user through `lock_active_app_user`, filters active memberships and active tenants, and has direct integration assertions proving suspended memberships and suspended tenants are omitted from discovery results. A concurrency scenario holds the deactivation row lock while the actual identity endpoint request is observed waiting in PostgreSQL; after deactivation commits, the in-flight request must return `403 IDENTITY_NOT_PROVISIONED`. New discovery-specific collision assertions seed the same OIDC subject under two issuers, prove the configured issuer resolves only its own user and tenant membership, and prove a token from the foreign issuer is rejected with `401 INVALID_ACCESS_TOKEN`. The route remains intentionally outside tenant middleware because no tenant has been selected yet.

### PRIV-001 — CI runtime fixture over-granted global catalog writes
Status: FIXED IN THIS BRANCH — `database/tests/prepare_runtime_role.sql` now grants SELECT-only access to `crops`, `crop_varieties`, `growth_stages`, and `crop_metrics`; write privileges are no longer granted to the runtime role. `runtime_security_smoke.sql` now asserts that these catalog tables are read-only and that crop-profile, knowledge, and maintenance workflow backing tables are inaccessible to the ordinary runtime login while the published encyclopedia view remains readable.
Runtime sequence privileges are also allowlisted to the audit log, sync change feed, and bootstrap item sequences; all other schema sequences are denied by the smoke test. Remaining verification: GitHub Database checks must pass. This is CI role provisioning evidence; production runtime ACLs still require verification against the actual target database before staging/production approval.

### RLS-003 — SECURITY DEFINER and trigger function review
Status: PARTIALLY MITIGATED — migration 0018 pins the six trigger/identity functions to `pg_catalog, tsrfarm, pg_temp`; runtime smoke tests verify exact proconfig for all six and least-privilege ownership/SECURITY DEFINER mode for both identity-lock functions.
Remaining tests: enumerate every function (not only the six audited functions), review trigger execution semantics, dynamic SQL, and ownership of all views/sequences. The latest branch commits add fail-closed ownership assertions for the six audited functions (runtime principals may not own functions; only the two identity lock functions may be SECURITY DEFINER under `app_identity_lock`) and verify the CI login inherits the required EXECUTE grants. Cross-tenant mutation tests now assert unchanged target state and absence of a revoke audit side effect. Database and API CI passed on commit `97b28171704ad86bd846823e1cebd75c44820403`.

### API-001 — Error and cache behavior
Status: PARTIALLY MITIGATED — `withTenantContext` and `/api/v1/identity/me` set `Cache-Control: no-store` and `Pragma: no-cache` before authentication, so authenticated success and authorization/error responses use the same cache policy. Identity unit tests assert the headers for missing credentials; tenant PostgreSQL integration tests now assert them for a successful tenant read, role-denial response, membership-suspension denial, and tenant-suspension denial.
The Fastify error handler and tenant/identity catch blocks return fixed public error codes/messages and log only event code, request ID, route/method where applicable, and error class/name; authorization, cookies, device credentials, and sensitive body fields are configured for redaction. Remaining: automated negative assertions that deliberately trigger database/handler failures and prove response bodies/log output never contain SQL text, bearer tokens, device credential verifiers, or cross-tenant resource existence; verify cache headers across every route class including sync/device/bootstrap. Do not mark closed until these adversarial assertions are executable in CI.

## Exit criteria

- No unresolved Critical/High findings.
- All tenant-owned tables have FORCE RLS and fail-closed policies.
- app_runtime is non-superuser, NOBYPASSRLS, not table owner, and has no inherited bypass role.
- Every route has a documented authentication and permission contract.
- Cross-tenant and role-matrix PostgreSQL integration tests pass.
- SECURITY DEFINER functions and platform/global tables pass effective-privilege review.
- CI is green on this audit branch and review is completed before any merge decision.

## Explicit non-actions

No changes to main, no merge of PR #26, no production database migration, and no deployment.


## 2026-12-19 — Function EXECUTE ACL and schema ownership follow-up

A review of PostgreSQL's default function ACL found that newly created functions receive EXECUTE for PUBLIC unless the grant is explicitly revoked. The two identity-lock SECURITY DEFINER functions already revoke PUBLIC and grant EXECUTE to the restricted runtime role; four trigger helper functions did not have an explicit PUBLIC revoke. Trigger invocation is not a reason to expose direct function EXECUTE to every database principal.

Remediation added in migration `0019_restrict_function_execute.sql`:
- Revoke all privileges from PUBLIC on the four trigger helper functions.
- Preserve the explicit runtime EXECUTE allowlist for only `lock_active_tenant_membership(uuid,uuid)` and `lock_active_app_user(text,text)`.
- Do not change global default privileges: the PostgreSQL default function ACL is global, and a per-schema REVOKE cannot safely remove a global default grant. A global change could affect other applications sharing the database. New functions must therefore carry explicit ACL statements and pass the fail-closed catalog smoke test.

The runtime smoke test now checks:
- Exactly six reviewed application functions exist in schema `tsrfarm`; adding a function requires a security review and test update.
- PUBLIC has no effective ACL entry granting EXECUTE on any application function.
- The actual `app_runtime_ci` login can EXECUTE only the two approved identity-lock functions.
- Runtime principals do not own any PostgreSQL schema.

The database CI workflow and disposable local staging rehearsal both apply migration 0019 before running the runtime security smoke test. No remote database was modified. Validation of this addition is pending CI on the updated branch head.

A further fail-closed assertion now verifies the runtime role graph: `app_runtime` must remain NOLOGIN/NOINHERIT and unprivileged; `app_runtime_ci` must inherit `app_runtime` and have no other direct role memberships; `app_runtime` itself must not inherit any additional role. CI for this role-membership assertion is pending.


## 2026-12-19 — Effective schema ACL follow-up

A focused review of the migration history found no application migration intentionally granting schema CREATE to the runtime role, but the existing smoke test only asserted the runtime login's schema permissions and schema ownership in part of its checks. Added a fail-closed schema ACL inventory to `database/tests/runtime_security_smoke.sql`:

- `app_runtime` and `app_runtime_ci` must not have effective CREATE on any schema.
- Runtime roles may not own any schema.
- `PUBLIC` must not have CREATE on the private `tsrfarm` schema.
- `app_runtime` retains USAGE on `tsrfarm`; `app_runtime_ci` inherits the same restricted access.

Validation on commit `97b28171704ad86bd846823e1cebd75c44820403`:
- Database checks: PASS.
- API build-and-test: PASS.
- API PostgreSQL integration: PASS.
- Browser sync E2E: PASS.
- Local staging rehearsal: pending runner execution; no job has started yet.

Route source review confirms 28 tenant-scoped routes use `withTenantContext`, with explicit permission mapping; the two published crop encyclopedia reads are public and the identity discovery endpoint has its own OIDC-verified transaction. The role permission unit test now exhaustively checks all declared roles against all 12 permission codes. Full route × role integration coverage remains an open exit criterion, as do mismatched nested-object checks beyond the farm/plot case, concurrent role downgrade, complete view/sequence ownership inventory, and live target-database ACL verification.

No main changes, merge, production migration, or deployment were performed.


## 2026-12-19 — Concurrent tenant connection-pool isolation

Added an adversarial integration scenario in `apps/api/test/tenant.integration.test.ts`:
- Preserve the existing one-connection pool test, which verifies sequential tenant/identity changes do not retain transaction-local context.
- Add a separate four-connection API pool and issue 24 simultaneous authenticated farm-list requests alternating between Alpha and Beta tenants.
- Assert every response returns exactly the expected tenant's farm and never a row from the other tenant.

Validation on commit `fd9832dcb5969c84ca63b29b42581358b1b47982`:
- Database checks: PASS.
- API build-and-test: PASS.
- API PostgreSQL integration: PASS, including the new concurrent tenant pool-isolation test.
- Browser sync E2E: PASS.
- Local staging rehearsal: PASS.

This is disposable CI evidence only. The test does not touch production data. The PR remains Draft/Open and no deployment or merge has been performed.

## 2026-12-19 — Latest bootstrap race and API failure-boundary verification

Validation on functional commit `52f948fba6d8256777a96d17f212e9a863db71a3` completed successfully on the same PR head:

- API build and unit tests: PASS.
- API PostgreSQL integration: PASS.
- Browser sync E2E: PASS.
- Database migration/RLS/runtime ACL checks: PASS.
- Disposable PostgreSQL staging rehearsal: PASS.

The bootstrap terminal race regression exposed two test-harness interactions with the production process-local write limiter. The race test now uses a fresh Fastify instance so the completion and invalidation requests reach their handlers; the remaining device lifecycle assertions also use a fresh instance after the high-volume role matrix. The production rate-limit policy was not weakened or bypassed. The assertions remain strict: exactly one terminal transition succeeds, the losing transition conflicts, exactly one terminal timestamp is set, and exactly one terminal audit event is written.

The corresponding workflow runs are:
- API checks: https://github.com/galleryabah-source/TSRFarm/actions/runs/50465825486
- Database checks: https://github.com/galleryabah-source/TSRFarm/actions/runs/50465825480
- Disposable staging rehearsal: https://github.com/galleryabah-source/TSRFarm/actions/runs/50465825786

A further unit regression test was added in commit `7f32617082c7bb34feb6ae2dfe4935ca133df0e4` to prove the global Fastify error boundary returns a fixed public error and does not echo SQL text, bearer-token material, or device-verifier-like values. CI validation for that new test is pending and must be evaluated against its exact commit before this additional API-001 coverage is considered verified.

This evidence is isolated CI/staging evidence only. It does not certify the live target database or authorize merge, production migration, or deployment.

## 2026-12-19 — Dedicated published-encyclopedia view owner

A source review identified that the published encyclopedia view intentionally reads curated source tables that are not directly readable by the API runtime. Ordinary PostgreSQL view semantics evaluate the underlying relation permissions using the view owner's authority. The prior design left that authority implicit in the migration owner, which was broader than necessary.

Migration `0022_isolate_published_encyclopedia_view_owner.sql` now creates a dedicated `app_encyclopedia_reader` role:
- NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE and NOREPLICATION.
- SELECT only on `crops`, `crop_profiles`, `crop_profile_sources` and `knowledge_sources`.
- Owns only `published_crop_encyclopedia`; no schema CREATE privilege after the ownership transfer.
- The view explicitly declares `security_barrier=true` and `security_invoker=false`.
- API runtime continues to read the published view but receives no direct SELECT on crop profiles, source links or knowledge sources.

The runtime-login smoke test verifies the view owner and options, exact source-table allowlist, role isolation and lack of direct curation-table access. The migration is wired into API PostgreSQL integration, Database checks and disposable local staging rehearsal. Validation on the exact head containing migration 0022 is pending; no security finding is closed until all applicable workflows pass on the same head.

No production database was contacted or modified. PR #29 remains Draft and unmerged.

## 2026-12-19 — Cross-tenant device and bootstrap-session isolation

The device integration suite now creates real devices under both Tenant Alpha and Tenant Beta, activates both devices, and creates a real Beta bootstrap snapshot. It then replays the Beta session UUID through Alpha's tenant context and Alpha's valid device credential against all three session operations:

- POST /sync/bootstrap/:sessionId/complete
- POST /sync/bootstrap/:sessionId/invalidate
- GET /sync/bootstrap/:sessionId/items

All three foreign-object probes must return 404 with Cache-Control: no-store. The test then reads the same snapshot through Beta's own tenant identity and device credential and asserts that the snapshot remains available with the original item count. This closes a previously identified gap: testing only unknown session IDs or missing device credentials does not prove object-level isolation for an existing session owned by another tenant.

Validation on functional commit 927bcf28875a714341dc6f4410c023ba63cc2130:

- API build and unit tests: PASS.
- API PostgreSQL integration: PASS — 28 tests, 0 failures; includes real cross-tenant device and bootstrap session probes.
- Browser sync E2E: PASS — 42 tests, 0 failures.
- Database migration/RLS/runtime ACL checks: PASS.
- Disposable PostgreSQL local staging rehearsal: PASS.

Exact workflow runs:
- API checks: https://github.com/galleryabah-source/TSRFarm/actions/runs/50467344134
- Database checks: https://github.com/galleryabah-source/TSRFarm/actions/runs/50467344072
- Local staging rehearsal: https://github.com/galleryabah-source/TSRFarm/actions/runs/50467344048

This is isolated CI evidence, not a live target-database certification. The remaining route × role × method matrix, broader nested-parent mismatch coverage, complete trigger/view/sequence semantic review and target-database ACL verification remain open. PR #29 remains Draft/Open; no merge, production migration or deployment is authorized.

## Exact-head validation update — 2026-12-19

Functional head: `36b57dd75dccca88883299216da1dfc5b37d4d11`.

All CI jobs passed on this exact head:
- API checks (run 50468490935): API build/unit PASS; PostgreSQL integration PASS; browser sync E2E PASS.
- Database checks (run 50468490925): migrations, forced-RLS and runtime privilege checks PASS.
- Local staging rehearsal (run 50468490927): disposable PostgreSQL rehearsal PASS.

The cultivation integration role matrix now covers all six tenant roles for `cycle:write` and `observation:write`. Denied writes assert unchanged domain and audit side-effect counts under transaction-local tenant context. The four successful role-matrix stage writes each append a lifecycle event; the subsequent event-count assertion explicitly accounts for those four valid events. The audit test query compares text `audit_logs.resource_id` against an explicitly text-cast cycle ID.

This evidence is limited to CI and disposable staging on the exact head above. It is not a production database certification and does not close the remaining route × role × method × object matrix, semantic RLS/view/trigger review, or target-environment ACL gate.

## Cross-crop metric isolation validation — 2026-12-19

Functional head: `05a29b75671d3721a7d300484227e5a17770b069`.

The cultivation fixture now seeds a maize metric distinct from the rice metric used by the active test cycle. Integration coverage verifies both online observation creation and offline sync batch ingestion reject that foreign crop metric with `INVALID_CROP_METRIC`. For both paths, tenant-scoped before/after assertions prove there is no partial observation, observation-metric row, or observation audit record. Offline sync may persist the rejected operation receipt for idempotent replay; the domain observation transaction remains rolled back to its operation savepoint.

Exact-head CI results:
- API checks (run 50468675094): API build/unit PASS; PostgreSQL integration PASS; browser sync E2E PASS.
- Database checks (run 50468675122): migrations, forced-RLS and runtime privilege checks PASS.
- Local staging rehearsal (run 50468675169): disposable PostgreSQL rehearsal PASS.

This closes only the cross-crop metric ownership test gap for the online and offline write paths. It does not close the broader route × role × method × object matrix or production target ACL certification.

## Device authorization mutation matrix — 2026-12-19

Functional commit `98b9f1b6fd6bcc494089ec8280bdd24066393ebc` extends the PostgreSQL integration suite so every device-management mutation is exercised against every non-admin tenant role.

For `farm_manager`, `agronomist`, `field_worker` and `viewer`, the following operations must return `403`:
- Reissue enrollment challenge.
- Activate a pending device.
- Rotate an active device credential.
- Change device assignment.
- Revoke an active device.

The test snapshots device count/status, credential count and active-credential count, enrollment-challenge count and consumed-challenge count, and device audit-event count before and after all denied requests. The snapshots must be identical, proving authorization denial occurs before any domain or audit side effect.

The first run exposed test-harness interference: the expanded role matrix exhausted the process-local rate-limit burst and caused a later independent sync assertion to receive `429` instead of its expected authentication-boundary response. The test now closes and rebuilds its Fastify instance after the matrix. Production rate-limit configuration is unchanged; this is isolation of independent test scenarios, not a policy bypass.

Exact-head validation on functional commit `98b9f1b6fd6bcc494089ec8280bdd24066393ebc`:
- API checks (run 50474362086): TypeScript build/unit PASS; PostgreSQL integration PASS; browser sync E2E PASS.
- Database checks (run 50474362149): migrations, forced RLS, runtime ownership and ACL smoke tests PASS.
- Disposable PostgreSQL staging rehearsal (run 50474362192): PASS.

The earlier failed run on commit `1597646ebf8dc033c864179d4e41abcd669e1e4d` is superseded by the exact-head successful rerun above. This evidence is from CI and disposable PostgreSQL only; it is not a certification of the live target database. PR #29 remains Draft/Open, with no merge, production migration, or deployment.

## Nested farm/plot parent ownership — follow-up validation

Commit `26bf4eb5878629e94b29f057f3f0edc10f465f08` corrects the integration fixture expectation introduced by the additional same-tenant wrong-parent farm. Alpha's concurrent farm-list probe now explicitly expects two Alpha-owned farms (the original farm plus the isolated wrong-parent fixture) and verifies the expected farm is present; Beta continues to expect exactly one. The assertion still verifies tenant separation rather than assuming an unchanged fixture cardinality.

Exact-head checks on `26bf4eb5878629e94b29f057f3f0edc10f465f08`:
- API build/unit: PASS.
- PostgreSQL integration: PASS.
- Browser sync E2E: PASS.
- Database migration/RLS: PASS.
- Disposable PostgreSQL staging rehearsal: PASS.

The previous functional commit `4a8cd754722041b23caf0be47067dc04a78c4fe8` had failed because the new Alpha farm fixture increased Alpha's farm count from one to two while an existing concurrent-tenant assertion still expected one. This was a test expectation defect; no application authorization behavior or production rate-limit policy was changed. The corrected exact-head run above supersedes that failed run.

No live target database was accessed or certified. PR #29 remains Draft/Open; no merge or deployment was performed.


## Plot archive authorization matrix — exact-head validation

Functional head: `027963b4d15b3e4f059b2eaaa11991b4792f08fd`.

The tenant integration suite now exercises the `plot:archive` permission independently from `plot:write` for all six tenant roles. Each role attempts to archive a separately seeded plot:

- `owner`, `admin`, and `farm_manager`: archive succeeds and the plot becomes archived.
- `agronomist`, `field_worker`, and `viewer`: request returns `403`; the plot remains active and no archive audit event is appended.

Exact-head workflow results:
- API checks (run 50474934845): API build/unit, PostgreSQL integration and browser sync E2E PASS.
- Database checks (run 50474934822): migration, forced-RLS, runtime ownership and ACL checks PASS.
- Disposable PostgreSQL staging rehearsal (run 50474934815): PASS.

This closes the role-matrix test gap for plot archive only. The broader route × role × method × object matrix, semantic review of view/trigger/RLS behavior, CIME worker/outbox design, and live target-database ACL certification remain open. These results are CI/disposable PostgreSQL evidence only, not production certification. PR #29 remains Draft/Open; no merge, production migration or deployment was performed.


## CIME control-plane inventory and worker execution gate — 2026-12-19

The schema review corrected an earlier planning assumption: migration `0002_agricultural_knowledge_foundation.sql` already creates platform-managed `maintenance_jobs`, `maintenance_findings`, `maintenance_approvals` and `maintenance_audit_events`. The existing `maintenance_jobs` record includes a durable queue status, globally unique idempotency key, policy version, attempt/max-attempt count, scheduled time, lease expiry, start/completion timestamps and result metadata. Do not create a second generic job queue and do not reuse `sync_operations` or `sync_changes`, which remain offline-sync domain records.

The current job schema is not yet a complete multi-worker execution protocol. In particular, the reviewed definition has no explicit lease owner/fencing generation, heartbeat timestamp, retry-availability timestamp, structured last failure, or cooperative cancellation marker. A lease expiry without a fencing token cannot prevent a stale worker from writing after a job is reclaimed. No separate transactional outbox table was found in migrations 0001–0022.

Added design-only ADR `docs/adr/0003-cime-durable-execution-and-outbox-security.md` defining:
- Atomic claim and per-worker job-type allowlists.
- Lease owner, fencing token/generation, heartbeat and stale-worker rejection.
- Bounded retry, explicit availability time, permanent-failure classification and dead-letter/replay lineage.
- Dedicated least-privilege worker identities and narrowly scoped PostgreSQL claim/heartbeat/complete operations.
- A separate transactional outbox for durable external delivery, with at-least-once dispatch and idempotent consumers.
- Human approval re-checks for production changes and knowledge publication.
- Disposable PostgreSQL concurrency, rollback, crash-window, capability and tenant-isolation acceptance tests.

This is architecture documentation only. No migration, worker, service credential, production access or deployment was added. CIME worker execution and outbox remain open implementation gates; the existing platform maintenance tables remain inaccessible to the ordinary API runtime as asserted by the runtime security smoke test.


## Database semantic boundary review — 2026-12-19

Read-only review of migrations 0002–0006 and 0018–0022, plus the disposable-database security smoke definitions. No database was connected to or modified during this review.

### Published encyclopedia view lineage

- The canonical read model is `tsrfarm.published_crop_encyclopedia`, created in migration 0005 and extended in migration 0006.
- Its dependency path includes `crops`, `crop_profiles`, `crop_profile_sources` and `knowledge_sources`; the source-citation projection uses a correlated aggregate and filters to verified profile sources and active knowledge sources.
- Migration 0022 sets `security_barrier = true`, keeps owner-evaluated view semantics (`security_invoker = false`), transfers ownership to `app_encyclopedia_reader`, and grants that dedicated NOLOGIN/NOINHERIT/NOBYPASSRLS role SELECT only on the four reviewed source relations.
- The ordinary `app_runtime` principal receives SELECT on the published view, not direct SELECT on the curation/source relations. The runtime security smoke checks this split and the reader role's ownership, attributes, membership and relation allowlist.
- The migration inventory contains no materialized-view creation or refresh path. This is a source review finding, not a live catalog assertion.

### Trigger and routine boundary

- Migration 0003/0004 define the knowledge publication guard; migration 0005 defines the crop-profile search-document trigger; migration 0009 defines the offline-sync change-feed triggers.
- Migration 0018 pins the reviewed trigger and identity-lock functions to `pg_catalog, tsrfarm, pg_temp`.
- Migration 0019 revokes PUBLIC EXECUTE from the four trigger helper functions. Runtime execution is limited to the two issuer/subject-bound identity-lock functions owned by the dedicated non-login identity-lock role.
- The runtime smoke enumerates SECURITY DEFINER routines in `tsrfarm`, requires the exact reviewed count of two, checks their owners/configuration and denies PUBLIC or unexpected-role EXECUTE. It also guards the reviewed application function inventory so a newly introduced routine cannot silently bypass review.
- The reviewed trigger functions are not SECURITY DEFINER. Their trigger execution therefore does not grant the caller a general-purpose elevated SQL capability.

### Remaining semantic gates

1. Keep the exact routine inventory and ACL assertions synchronized with every future migration; any new function, trigger or SECURITY DEFINER routine requires an explicit owner, pinned search path, PUBLIC revoke and narrowly scoped grants.
2. Add dependency assertions against `pg_rewrite`/`pg_depend` for the published view, so the CI check verifies its complete source lineage and rejects unexpected dependencies rather than relying only on the migration text and reader ACL allowlist.
3. Add catalog checks for all view/materialized-view objects and their owners/options, including an explicit assertion that no unreviewed materialized view or refresh-capable routine exists.
4. Preserve disposable-PostgreSQL tests for publication-trigger insert/update paths and source-citation filtering; do not treat the source review as a substitute for executable database behavior tests.
5. Complete target-environment ACL certification only through a separately approved release gate. No live target database was accessed in this review.

### CIME control-plane consequence

Migration 0002 already owns the platform-level `maintenance_jobs`, `maintenance_findings`, `maintenance_approvals` and `maintenance_audit_events` model. The reviewed runtime security smoke explicitly denies the ordinary API runtime access to these tables. The existing job registry still lacks lease owner/fencing, heartbeat, explicit retry availability, structured failure and cancellation fields; no dedicated transactional outbox exists in migrations 0001–0022. ADR 0003 remains design-only. Do not add a duplicate queue or reuse offline-sync records.


## Published encyclopedia catalog dependency guard — exact-head validation

Functional commit: `08d8dba2f0222d75857c0e3203757b94e9422285`.

Added catalog-level assertions to `database/tests/tenant_rls_catalog_smoke.sql`:
- The published encyclopedia relation must exist as a view and remain owned by `app_encyclopedia_reader`.
- Its explicit `security_barrier=true` and `security_invoker=false` options must remain present.
- Its `pg_rewrite`/`pg_depend` relation dependency set must match exactly `crops`, `crop_profiles`, `crop_profile_sources` and `knowledge_sources` (excluding the view's internal self-dependency).
- No materialized view may be introduced in the `tsrfarm` schema without an explicit security review and test update.

Exact-head checks for `08d8dba2f0222d75857c0e3203757b94e9422285`:
- Database migration/RLS catalog and runtime checks (run 50482850598): PASS.
- API build/unit (run 50482850534): PASS.
- PostgreSQL API integration (run 50482850534): PASS.
- Browser sync E2E (run 50482850534): PASS.
- Disposable PostgreSQL staging rehearsal (run 50482850549): PASS.

This closes the automated dependency/options/materialized-view drift guard for the current published view. It does not certify a live target database or close the broader route × role × object matrix. PR #29 remains Draft/Open; no merge, production migration or deployment was performed.

## View inventory fail-closed guard — exact-head validation

Commit 0f3f150892e2b428e80a8cc0fb36c3299627c9f7 extends database/tests/tenant_rls_catalog_smoke.sql with a schema-wide view inventory assertion:
- Exactly one ordinary view is currently approved in tsrfarm.
- The only permitted view is published_crop_encyclopedia.
- Its owner must remain app_encyclopedia_reader.
- Its security_barrier=true and security_invoker=false options must remain explicit.
- Any additional view fails the database security smoke test until its owner, security semantics, dependencies and runtime access are reviewed and the allowlist is deliberately updated.

Exact-head validation:
- Database migration/RLS/catalog/runtime checks: PASS (run 50488782630).
- API build/unit, PostgreSQL integration and browser sync E2E: PASS (run 50488782617).
- Disposable PostgreSQL rehearsal: PASS (run 50488782606).

This is disposable-environment evidence only. It is not a live target-database certification and does not authorize merge, production migration or deployment.

## Device enrollment reissue positive-path validation — exact-head

Commit: `60d769f9260b098b98543aa0c65a96beb68e0515`.

The device integration test now exercises the complete Admin reissue success path after a pending enrollment challenge expires:
- The test retains the restricted `DATABASE_URL_RUNTIME` pool for all application requests.
- A separate disposable-database owner connection is used only to prepare the deterministic expiry fixture; it is not passed to the API application.
- The fixture moves both `created_at` and `expires_at` into a constraint-valid expired interval, preserving `expires_at > created_at`.
- The API reissue route must return a new enrollment code, the old code must fail activation, the new code must activate, and exactly one `sync_device.enrollment_reissued` audit event must exist.

An earlier fixture attempt was rejected by the runtime privilege boundary, then a second attempt violated the table's `expires_at > created_at` check. Both findings were fixed in the test fixture without weakening runtime grants or database constraints.

Exact-head CI for `60d769f9260b098b98543aa0c65a96beb68e0515`:
- Database migration/RLS checks (run 50491633141): PASS.
- API build/unit, PostgreSQL integration and browser sync E2E (run 50491633098): PASS.
- Disposable PostgreSQL staging rehearsal (run 50491633104): PASS.

This closes the positive Admin enrollment-reissue test gap for the current implementation. It does not close the full route × role × method × object matrix, nor certify any live target database. PR #29 remains Draft/Open; no merge, production migration or deployment was performed.
