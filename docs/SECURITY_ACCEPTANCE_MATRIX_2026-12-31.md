# TSRFARM — Security Acceptance Matrix

**Snapshot:** 2026-12-31  
**Branch:** `security/tenant-rls-runtime-login-probes`  
**Scope:** Route authorization and tenant isolation evidence on an isolated feature branch.  
**Decision:** Security acceptance remains OPEN. This matrix does not authorize merge, production migration, or deployment.

## 1. Evidence inventory

| Security surface | Existing evidence | Coverage interpretation | Acceptance |
|---|---|---|---|
| Route registration parity | `apps/api/test/route-inventory.test.ts`; `apps/api/test/route-auth-source-parity.test.ts` | 91 method/path patterns are compared with registered handler declarations and manifest policy metadata | Source parity covered; runtime semantics open |
| Role-permission matrix | `apps/api/test/tenant-role-permissions.test.ts` | Six tenant roles are checked against the declared permission contract; unknown roles fail closed | Unit contract covered |
| Tenant context and pooled connections | `apps/api/test/tenant.integration.test.ts`; `apps/api/test/tenant-membership-lock.integration.test.ts` | Tenant isolation, role behavior, connection reuse, concurrency, membership/tenant suspension and downgrade serialization | Selected runtime paths covered |
| Tenant-owned table RLS | `database/tests/tenant_rls_catalog_smoke.sql` | Static inventory plus dynamic discovery of all `tenant_id` relations; ENABLE/FORCE RLS and permissive policy scope | Catalog coverage covered |
| Actual database runtime login | `database/tests/tenant_rls_runtime_login_smoke.sql` | Real `app_runtime_ci` login tests tenant Alpha/Beta/no-context reuse and selected cross-tenant write behavior | Selected runtime paths covered |
| Effective database ACLs | `database/tests/runtime_security_smoke.sql` | Effective privileges, ownership, schema access, identity-lock boundary, platform table separation and fail-closed behavior | Catalog/ACL controls covered |
| Cultivation lifecycle | `apps/api/test/cultivation.integration.test.ts` | Crop ownership, lifecycle transitions, observations and idempotent retries | Selected runtime paths covered |
| Agricultural operations | `apps/api/test/operations.integration.test.ts` | Role, assignment, cycle integrity, offline idempotency and operational mutation behavior | Selected runtime paths covered |
| Device and sync security | `apps/api/test/devices.integration.test.ts`; `apps/api/test/bootstrap-concurrency.integration.test.ts` | Device enrollment/assignment/credential lifecycle and bootstrap write-fence concurrency | Selected runtime paths covered |
| Plant health | `apps/api/test/plant-health-security.integration.test.ts` | Role denials, tenant nesting, idempotency, resolution and rollback evidence | Selected runtime paths covered |
| Soil health | `apps/api/test/soil-health.integration.test.ts` | Role denials, tenant nesting, interpretation boundaries, idempotency and rollback evidence | Selected runtime paths covered |
| Costing policy | `apps/api/test/production-costing-policies.integration.test.ts` | Tenant scope, owner/admin authority and immutable approval | Selected runtime paths covered |
| API error/rate controls | `apps/api/test/security-controls.test.ts` | Request IDs, rate limiting, no-store and non-disclosure of internal error details | Unit/API-injection controls covered |


## 1A. Reconciliation with the existing route runtime evidence matrix

A subsequent inspection of `docs/ROUTE_RUNTIME_TEST_MATRIX_2026-12-26.json` found 91 entries, and all 91 currently carry the row-level label `route_runtime_accepted`. This is stronger evidence than a candidate-suite-only inventory and corrects the earlier blanket statement that the 91 routes have no route-level runtime evidence.

However, the JSON matrix itself declares `status: OPEN_NOT_ACCEPTANCE`. Row-level evidence references multiple historical exact SHAs and CI run IDs (for example, route evidence from commits predating the current branch head). Therefore:
- The 91 row labels are recorded historical route evidence, not proof that every test was rerun on the current head.
- The aggregate security release gate remains OPEN by design.
- Row-level assertions must be checked against the named test, exact source, and run record before being carried forward.
- A passing database-only workflow on commit `c3ce9d38c0f0301b08a3429b0bcb480983b6f156` does not refresh API route evidence.

The manifest source-parity test validates declared base permissions, conditional permission expressions, role guards and device guards at source level. The route-inventory test validates registration parity and the matrix's schema/lineage. Neither test alone proves the complete runtime side-effect and tenant-boundary contract for every route.

## 1B. Corrected route evidence interpretation

| Evidence layer | Current interpretation |
|---|---|
| 91 manifest rows | Complete inventory snapshot |
| 91 matrix rows labelled `route_runtime_accepted` | Historical per-route evidence recorded; not automatically current-head CI |
| Matrix aggregate status | `OPEN_NOT_ACCEPTANCE` |
| Current-head database workflow at `c3ce9d3` | Passed |
| Current-head API route runtime and local staging at `c3ce9d3` | Not present in the observed workflow set |
| Overall route/security acceptance | OPEN pending exact-head refresh and review of uncovered side-effect dimensions |

## 2. Explicitly unproven areas

Despite the historical row-level runtime labels described above, the current evidence is not a complete, current-head adversarial acceptance matrix across all authorization branches and side-effect boundaries. The following remain open until evidence is refreshed or added:

1. Every manifest route must be mapped to at least one runtime test with authenticated actor, expected status, and tenant boundary.
2. Each permission-changing route must have positive and negative role cases, including all conditional permission branches.
3. Every nested resource route must test guessed foreign IDs and mismatched parent/child IDs across tenant and same-tenant boundaries.
4. Every denied write family must assert zero side effects across domain rows and applicable audit, ledger, sync, outbox, media and storage records.
5. Media upload-intent/confirm flows need live provider-boundary acceptance in a disposable provider environment; database rollback probes alone do not prove object-store authorization.
6. Bootstrap has substantial runtime coverage for wrong device, wrong tenant, replay, terminal-state locking and audit invariants. Explicit wrong-creator and expired-session probes were not found in the inspected test source; add those targeted cases and retain exact route-to-test traceability.
7. Pooled-connection cleanup needs additional rollback, timeout and cancellation failure probes beyond current sequential, concurrency and forced database-error coverage.
8. Human product/security review must confirm the business appropriateness of each permission. Static source parity cannot make this decision.
9. Production issuer/audience/JWKS, storage policy, secrets and deployment topology require separately approved staging evidence.


### 2B. Media provider boundary — explicit residual risk

The care-task media integration test temporarily sets a test-only storage URL and service-role secret, then replaces `globalThis.fetch` with deterministic responses. It asserts that the server secret is used only in the upload-sign request, returns a private-bucket upload intent, checks image metadata and signed read URL behavior, and verifies role/tenant authorization around intent and confirmation. The test restores the original environment and fetch implementation in a `finally` block.

This is useful API contract and authorization evidence, but it does not exercise a real storage provider. It cannot prove provider enforcement of bucket privacy, object path restrictions, token expiry/single-use, MIME/size enforcement at object write time, or cross-tenant object retrieval denial. Production readiness must not be inferred from this mock-backed test. A separately approved disposable provider project is required for that boundary; do not use production storage credentials in CI.


### 2C. Bootstrap route evidence — source-level detail

Inspection of `apps/api/test/devices.integration.test.ts` confirms the following existing assertions:

- Role authorization is evaluated before device credential authentication; denied role/device requests leave sync operations, bootstrap sessions/items and audit counts unchanged.
- A second device in the same tenant cannot read or complete the first device's session.
- A device from another tenant cannot complete, invalidate or page the session by substituting a tenant ID.
- Completion rejects mismatched item count and cursor; exact repeat completion is idempotent; completed snapshots cannot be paged or invalidated.
- Invalidation rejects invalid reasons, is idempotent on replay, and writes exactly one audit event.
- Page reads serialize with invalidation; a concurrent completion/invalidation race permits exactly one terminal transition and exactly one corresponding audit event.

**Remaining source gap:** no explicit test was found for a distinct session creator identity that differs from the authorized tenant owner/device. Expiry enforcement is now directly exercised by a new deterministic source test, pending exact-head CI verification. Creator identity must not be marked as an authorization control unless the product contract explicitly defines it. Add focused probes only after confirming the intended session ownership/expiry contract in the route implementation and schema.


## 2D. Bootstrap ownership and expiry contract — schema review

Schema inspection confirms:

- Migration `0010_offline_bootstrap_snapshots.sql` defines `sync_bootstrap_sessions.created_by` as an optional reference to `app_users(id)` with `ON DELETE SET NULL`.
- The same migration defines `expires_at` with a default of 24 hours after creation and requires it to be later than `created_at`.
- Migration `0012_bootstrap_quota_lifecycle.sql` adds mutually exclusive `completed_at` and `invalidated_at` terminal timestamps and an active-session expiry index.
- Migration `0016_bind_bootstrap_sessions_to_verified_device.sql` binds the session to `verified_device_id` with a tenant/device composite foreign key.
- The existing runtime integration test verifies wrong-device, wrong-tenant, replay, terminal state and concurrency behavior. It does not explicitly manipulate a bootstrap session's `expires_at` into the past or assert an authorization decision based on `created_by`.

**Important distinction:** `created_by` is nullable audit provenance, while `verified_device_id` is the explicit device binding. A creator-based authorization rule must not be invented from the existence of `created_by`. Before adding a wrong-creator test, the product contract must establish whether session access is bound to the verified device only, to the creator, or to both. Current evidence proves device binding, not creator authorization.

**Expiry enforcement verified in source:** item paging filters `expires_at>now()` in SQL; completion locks the session, checks the expiry timestamp before updating terminal state, and returns `BOOTSTRAP_SESSION_NOT_AVAILABLE` when expired. Invalidation intentionally does not require an unexpired session, allowing an administrator to invalidate a stale session. A deterministic integration probe has now been added to `devices.integration.test.ts`: it moves a fresh fixture's expiry into the past, asserts item paging returns 404 and completion returns 409, checks that no completion audit was added, and restores the fixture expiry for subsequent lifecycle assertions. This new test is not yet CI-verified; do not treat it as passed until the exact-head API workflow completes.

## 3. Required per-route evidence contract

For each manifest entry, the acceptance record should include:

- exact HTTP method and normalized route pattern;
- actor role, active tenant membership and permission set;
- resource tenant and parent-resource identity;
- expected HTTP status and stable public error code;
- before/after counts or immutable snapshots for all applicable side effects;
- idempotency/replay behavior where relevant;
- database RLS outcome using a restricted runtime identity;
- test file and test name;
- exact commit SHA and workflow run IDs.

A route is not accepted merely because it appears in the manifest or passes AST source-parity checks.

## 4. CI evidence and change discipline

At commit `c3ce9d38c0f0301b08a3429b0bcb480983b6f156`, the Database checks workflow completed successfully, including PostgreSQL migration/RLS and PostGIS capability jobs. API and local staging workflows were not present in the observed run set for this exact SHA; their absence must not be treated as success.

Recheck every required workflow against the exact latest branch head after this document commit. Do not reuse results from earlier SHAs as proof for a later commit.

## 5. Release gate

Security acceptance remains **OPEN** until:
- required route-level positive/negative runtime cases are complete and reviewed;
- tenant-owned table catalog checks and actual-login RLS probes pass;
- denied mutation zero-side-effect evidence covers each high-risk mutation family;
- provider-boundary and production-identity staging evidence is reviewed;
- exact-head CI is green for all required workflows.

No production credentials, schema, data, object storage, or deployment are changed by this matrix.

## 2A. High-risk route source review — existing evidence confirmed

The following source files were inspected on the current branch after the 91-row matrix reconciliation. They already contain executable runtime integration assertions, so the next step is exact-head CI refresh and test-to-route traceability rather than duplicating the same test scenarios.

| Route IDs | Area | Existing assertions found in source | Remaining qualification |
|---|---|---|---|
| 53–54 | Care-task media upload intent and confirm | `operations.integration.test.ts` stubs `globalThis.fetch` for the storage sign-upload, sign-read, object-info and object-read endpoints; verifies server-only bearer secret on upload signing, private bucket, single-use confirmation/replay, six-role gallery reads, viewer denial, and cross-tenant 404 | API behavior is covered against a deterministic mock only; provider-side bucket policy, signed-token scope/expiry, object key isolation, and real object-store denial remain unproven |
| 70–71 | Plant Health assessment and case status | `plant-health-security.integration.test.ts` exercises role boundaries, cross-tenant nested IDs, status transitions, and denial evidence; `operations.integration.test.ts` also checks foreign case IDs and zero assessment/follow-up/audit side effects | Reconcile the named historical matrix test and current test file; verify CI against exact current head |
| 86 | Sync batch | `devices.integration.test.ts` includes unauthenticated-device and denied-role probes and asserts unchanged sync/bootstrap/audit counts | Verify exact test-to-route assertions and CI head |
| 88–91 | Bootstrap create, complete, invalidate and items | `devices.integration.test.ts` checks role boundary before device auth; wrong device within same tenant; cross-tenant complete/invalidate/items; completion count/cursor mismatch; exact completion replay; post-completion item denial; wrong-device completion; invalidation validation/replay; page-read vs invalidation locking; and completion-vs-invalidation race with exactly one terminal audit | No explicit wrong-creator/creator-identity case or expired bootstrap-session case was found in the inspected source; test the distinct route IDs and refresh exact-head CI |
| 80–85 | Device administration | `devices.integration.test.ts` checks denied mutation state invariance and cross-tenant device assignment/ownership | Refresh exact-head CI and preserve individual operation mapping |

### Confirmed denial invariants

- Plant Health foreign-tenant probes leave case status, assessment count, follow-up count and case audit counts unchanged.
- Device/bootstrap denied requests leave sync operations, bootstrap sessions/items and audit counts unchanged in the relevant test setup.
- Bootstrap completion/invalidation paths assert terminal state, idempotent behavior and one corresponding terminal audit event, including a completion-vs-invalidation race.

These are source-level observations from executable tests, not newly executed CI results. At commit `acf818f1ab2c133d4095ed9b3a5396b99093f5a8`, the Database checks workflow completed successfully: `postgres-migration-and-rls` and `postgis-capability-smoke` both passed (workflow run `52900782394`). API checks and local staging rehearsal were not present in the observed workflow run set for this exact SHA. This is a documentation-only commit and does not refresh API route runtime evidence.

### 2E. Expiry test CI failure and fixture privilege correction

The first API/staging execution of the new expiry probe failed before reaching the expiry assertions. The test attempted to update `sync_bootstrap_sessions.expires_at` through the restricted application pool, which correctly has no direct UPDATE privilege on that table. This was a test-fixture privilege error, not evidence that the application expiry guard failed.

The fixture now performs only the deterministic timestamp setup/restore through the dedicated disposable-database `fixturePool` (admin connection already used by this integration suite for fixture setup). All actual HTTP reads/completion still execute through the application runtime pool and normal authorization/RLS paths. Read-only cursor and audit assertions continue through the tenant-scoped runtime helper. No production credential or production database is involved.

The failed run at commit `131437befc7d20cdd5727d5e9c9b84a2f907e0ac` is retained as a failed result. The corrected test at commit `f5233ab6477199afe5ecbf2ab380a2d0d2188cb3` requires fresh API integration and staging CI before acceptance.

The next exact-head run exposed a second fixture issue: the schema enforces `expires_at > created_at`. Setting only `expires_at` in the past violates this invariant before the HTTP expiry assertions execute. The fixture now moves `created_at` back two days and `expires_at` back one second in the same privileged setup statement, then restores both timestamps after the probes. This preserves the schema constraint and isolates expiry behavior. The failing run at `8d336a5fa5fde7d410eee74f241fb3c454f7d023` remains recorded; the corrected source at `f0bfb6402778aa29e4f14bbacc34145169c0df78` awaits fresh CI.

## 2F. Exact-head CI closure — bootstrap expiry candidate

The PR #293 head `848c42ea6e9789ed489ec1e896e3f274b891fbe0` has a complete successful workflow set (GitHub Actions pull_request event):

| Workflow | Run | Result |
|---|---:|---|
| Web Application Checks | 52902356741 | success |
| API checks | 52902356751 | success |
| Database checks | 52902356787 | success |
| Local staging rehearsal | 52902356836 | success |

API checks jobs all completed successfully: `api-build-and-test`, `api-postgres-integration`, `container-image-build`, and `browser-sync-e2e`. Database jobs `postgres-migration-and-rls` and `postgis-capability-smoke` passed. Disposable PostgreSQL staging rehearsal passed.

This closes the previously pending CI verification for the bootstrap expiry integration probe at this exact head. It is evidence for the tested branch commit only; it does not approve merge, production rollout, provider-backed media security, or all route acceptance requirements.
