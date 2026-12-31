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

## 2. Explicitly unproven areas

The above suites are not a complete 91-route adversarial runtime matrix. The following remain open until test evidence is added:

1. Every manifest route must be mapped to at least one runtime test with authenticated actor, expected status, and tenant boundary.
2. Each permission-changing route must have positive and negative role cases, including all conditional permission branches.
3. Every nested resource route must test guessed foreign IDs and mismatched parent/child IDs across tenant and same-tenant boundaries.
4. Every denied write family must assert zero side effects across domain rows and applicable audit, ledger, sync, outbox, media and storage records.
5. Media upload-intent/confirm flows need live provider-boundary acceptance in a disposable provider environment; database rollback probes alone do not prove object-store authorization.
6. Bootstrap session completion, item reads and invalidation need a consolidated negative matrix for wrong device, wrong tenant, wrong creator, expired session and replay.
7. Pooled-connection cleanup needs additional rollback, timeout and cancellation failure probes beyond current sequential, concurrency and forced database-error coverage.
8. Human product/security review must confirm the business appropriateness of each permission. Static source parity cannot make this decision.
9. Production issuer/audience/JWKS, storage policy, secrets and deployment topology require separately approved staging evidence.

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
