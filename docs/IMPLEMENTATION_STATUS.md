# Smart Tani AI — Implementation Status

**Updated:** 2026-12-18  
**Foundation PR:** [#1 — PostgreSQL foundation](https://github.com/galleryabah-source/TSRFarm/pull/1)  
**CIME PR:** [#2 — CIME and offline encyclopedia](https://github.com/galleryabah-source/TSRFarm/pull/2)  
**Current review slice:** Phase 6.1.15 implementation with parallel Phase 6.1.16–6.1.18 hardening artifacts  
**Working branch:** `feature/phase-6-1-15-abuse-observability`

## Status summary

| Work item | Status | Evidence |
|---|---|---|
| Product blueprint and architecture baseline | Draft complete | `docs/PRD.md`, `docs/SAD.md` |
| PostgreSQL core schema and initial RLS | Implemented; further hardening added | `database/migrations/0001`–`0010` |
| CIME governance and knowledge publication guard | Implemented in review slices | CIME docs and migration/test gates |
| Offline encyclopedia starter data | 26 candidate profiles; publication governed | E1/E2 seeds and publication guard |
| Published encyclopedia read model | Implemented | Migrations 0005–0006 |
| Tenant identity bootstrap and audit append-only controls | Implemented baseline | Migration 0007 and RLS smoke tests |
| Issuer-aware OIDC identity key | Implemented in PR #22; CI green on latest documented head | Migration 0011, issuer/subject RLS policy and duplicate-subject integration test |
| Public crop search/detail API | Implemented | `apps/api`; published-only PostgreSQL view |
| OIDC/JWT verification | Implemented baseline; deployment egress hardening remains | `apps/api/src/auth/oidc.ts`, OIDC tests |
| Local identity and membership discovery | Implemented baseline | `GET /api/v1/identity/me` |
| Tenant context and backend RBAC | Implemented baseline | `apps/api/src/auth/tenant-context.ts` |
| Farm/plot API | Implemented baseline; farm assignment policy review remains | Tenant routes and PostgreSQL integration tests |
| Cultivation/observation API | Implemented baseline | Cultivation routes and integration tests |
| Cross-tenant/object-level authorization tests | Implemented baseline; full route/table matrix remains | Tenant integration tests |
| Phase 6.1.15 abuse protection | Implemented; API, database and staging workflows GREEN on commit `ab61e7f`; additional authorization tests now in progress | `apps/api/src/security-controls.ts`, `docs/PHASE_6_1_15_ABUSE_PROTECTION_IMPLEMENTATION.md` |
| Phase 6.1.16 resource authorization | Route/table inventory, role matrix, bootstrap quota/cleanup design, migrations 0014–0016, owner/admin device enrollment and lifecycle API, verified device authentication for sync push/bootstrap/pull, and browser credential transport added; CI evidence pending, machine ESP32 flow, credential expiry policy, numerical bootstrap quotas, cleanup worker and farm-scope policy remain open | `docs/PHASE_6_1_16_RESOURCE_AUTHORIZATION_MATRIX.md`, `docs/PHASE_6_1_16_SHARED_DEVICE_IDENTITY_DESIGN.md`, `docs/PHASE_6_1_16_BOOTSTRAP_QUOTA_CLEANUP_DESIGN.md`, `database/migrations/0014_shared_sync_device_identity.sql`, `database/migrations/0015_sync_device_enrollment_and_verified_receipts.sql`, `database/migrations/0016_bind_bootstrap_sessions_to_verified_device.sql`, `apps/api/src/routes/devices.ts`, `apps/api/src/auth/sync-device.ts` |
| Phase 6.1.17 identity lifecycle | Controlled lifecycle runbook plus platform audit schema proposal; no migration or identity records changed | `docs/PHASE_6_1_17_IDENTITY_LIFECYCLE_RUNBOOK.md`, `docs/PHASE_6_1_17_PLATFORM_IDENTITY_AUDIT_DESIGN.md` |
| Phase 6.1.18 production security gate | Release gate, evidence checklist and reusable release evidence template defined; production remains blocked | `docs/PHASE_6_1_18_PRODUCTION_SECURITY_GATE.md`, `docs/PHASE_6_1_18_RELEASE_EVIDENCE_TEMPLATE.md` |
| Web and Android clients | Not implemented | Later roadmap phases |
| AI, weather and IoT adapters | Not implemented | Later roadmap phases |

## Database and API validation

- Database migrations are maintained under `database/migrations`.
- Migration 0007 enables self-scoped identity lookup, pre-tenant active-membership discovery and append-only audit privileges for the runtime role.
- The API is Node.js 22 / TypeScript / Fastify and validates OIDC access tokens server-side.
- Tenant API operations use one checked-out database connection and one transaction for authorization, tenant context, resource work and audit writes.
- Existing integration tests cover tenant membership denial, role denial, object-level cross-tenant access, pooled connection reuse and audit writes.
- PR #21 remains Draft and unmerged.
- PR #22's latest head `8f53e33514392da8b2215bbf2d43bbd68869e341` has Database checks #634, API checks #344 and Local staging rehearsal #46 completed successfully.

## Active security hardening

1. Phase 6.1.15 — API abuse protection, request correlation, safe structured security events, rate-limit policy and proxy trust.
2. Phase 6.1.16 — complete tenant-owned resource inventory, object-level authorization matrix, farm/plot assignment policy, enrolled-device identity for offline sync, bootstrap resource quotas/cleanup and RLS negative tests.
3. Phase 6.1.17 — audited identity provisioning, controlled relinking, disable/deprovision and access revocation workflows.
4. Phase 6.1.18 — production security gate covering TLS, trusted proxy, JWKS egress/redirect policy, least-privilege runtime DB, backup/restore, observability and release evidence.

The detailed scope and acceptance criteria are maintained in `docs/SECURITY_HARDENING_PHASES_6_1_15_TO_6_1_18.md`.

## Explicit blockers and decision gates

- Legacy identity relinking is documented but not executed; do not infer issuer provenance or bulk-backfill.
- Farm assignment semantics (tenant-wide role vs explicit farm assignment) require product-owner decision.
- Sync push, bootstrap creation/page reads, and change-feed reads now require both an active OIDC tenant actor and `X-Device-Credential`. The JSON body no longer accepts `deviceId`; the server resolves `verified_device_id`. Migrations 0014–0016 add the tenant-owned registry, single-use enrollment challenges, verifier storage, membership assignment, and verified/legacy idempotency indexes. Historical client-supplied `device_id` values remain unverified. The browser controller uses its IndexedDB installation ID only for local lease/outbox isolation and obtains the enrolled secret from host-managed storage. Bootstrap sessions are bound to the creating verified device so another enrolled device cannot page that snapshot. ESP32 activation remains blocked pending machine authentication design.
- Bootstrap quota and cleanup design is documented in `docs/PHASE_6_1_16_BOOTSTRAP_QUOTA_CLEANUP_DESIGN.md`. Proposed starting limits (2 active sessions/tenant, 25,000 items and 32 MiB payload/session, 50,000 items and 64 MiB retained/tenant, 24-hour TTL, cleanup every 15 minutes) remain unapproved capacity proposals pending workload validation. Migration `0012_bootstrap_quota_lifecycle.sql` and its smoke test are implemented on the review branch for payload accounting and terminal lifecycle metadata; numerical quota enforcement and cleanup worker are not implemented.
- Rate-limit implementation must match actual deployment topology; a process-local limiter must not be represented as cluster-wide protection.
- Trusted proxy addresses, JWKS egress allowlist, backup/restore target and production deployment environment are not approved.
- No production database, external identity provider, paid telemetry service or deployment is authorized.

## Deployment posture

No dedicated TSRFARM production database has been confirmed. Do not deploy against unrelated Supabase projects, do not use migration-owner credentials for API traffic, and do not expose the API publicly until all security phases, CI, authentication, runtime privileges, TLS, rate limiting, monitoring, backups and owner approval are complete.

**Current posture: security hardening under review; no merge to `main` or production deployment is authorized.**


## Current implementation slice — isolated review branch

- Phase 6.1.15 now generates server-side request IDs, returns `X-Request-ID`, adds bounded fixed-window limits for identity/write/read route classes, and emits deterministic 429 responses.
- Proxy trust remains disabled; the limiter keys from the direct socket peer. Caller-supplied `X-Forwarded-For` and `X-Request-ID` are not trusted.
- The limiter is process-local only. It is not distributed, resets on process restart, and is defence-in-depth until an approved edge/shared-store topology exists.
- Fastify logger redaction covers common credentials; global, identity, tenant and sync error logs emit safe metadata rather than raw exception objects.
- Phase 6.1.16 route/table inventory and role matrix are documented; farm assignment semantics remain a product-owner gate. Migrations 0014–0016 establish tenant-owned devices, optional membership assignment, one-time enrollment challenges, credential verifiers, verified receipt identity, and separate partial unique indexes for legacy and verified receipts. Owner/admin API routes implement registration, activation, expired-code reissue, assignment, credential rotation, revocation, and audit events; owner/admin is a conservative implementation default pending explicit owner acceptance. The API verifies the active OIDC membership and device credential for push/bootstrap/pull; a per-device row lock serializes sync requests against rotation, reassignment and revocation. Membership/user status is checked at request authorization; an already in-flight request may finish if membership is disabled concurrently, while the next request is denied. Runtime SQL privileges are column-scoped for inserts and updates, with RLS tenant isolation. Bootstrap sessions are bound to their creating verified device. Migration 0012 implements bootstrap payload accounting and terminal metadata; preflight quotas, completion/invalidation endpoints and cleanup worker remain pending.
- Phase 6.1.17 lifecycle runbook and platform audit schema proposal are documented. The existing tenant-scoped `audit_logs` cannot safely represent identity events before tenant selection; a separate immutable platform audit event is required. No provisioning, relinking, disabling or membership changes have been executed.
- Phase 6.1.18 production security gate, release evidence checklist and reusable commit-specific evidence template are documented. The template is explicitly BLOCKED by default and requires exact SHA/run URLs, security evidence, risk ownership and separate merge/deployment approvals. No DNS, Cloudflare, remote Supabase, paid service or deployment changes were made.
- Automated tests now cover device enrollment, invalid and unexpired challenge behavior, assigned-membership mismatch, credential verification, replay/conflict semantics, rotation, revocation, and device-gated bootstrap/change-feed access. Database smoke tests cover tenant-composite FKs, RLS and column-scoped runtime privileges. Browser sync tests verify that device credentials accompany bootstrap, change-feed and batch requests. The final API, database and disposable staging workflows for the latest branch head must pass before acceptance. Phase 6.1.17 platform audit schema remains a proposal pending owner approval.

**Review boundary:** branch is based on the existing Phase 6.1.15–6.1.18 planning branch. PR #24 remains Draft. Commit `ab61e7f` passed API checks, database checks and local staging rehearsal; subsequent authorization test changes must pass the same gates before acceptance. No merge to `main`, no live DB mutation and no deployment are authorized.

## Current review snapshot — 2026-12-19

This section supersedes older branch/PR/CI references above where they conflict. Earlier entries are retained as historical implementation notes.

- Active security review: PR [#29](https://github.com/galleryabah-source/TSRFarm/pull/29), branch `security/tenant-authorization-rls-audit`, base `feature/phase-6-1-19b-bootstrap-invalidation`.
- PR #29 is Draft/Open and unmerged. No merge to `main`, production deployment, or production database mutation is authorized.
- Latest functional security-test commit `fd9832dcb5969c84ca63b29b42581358b1b47982` passed Database checks, API checks (including PostgreSQL integration and browser sync E2E), and disposable local staging rehearsal. Documentation-only head `34ce8f76057e4c5725b8ac3d57a283d78d73dbda` did not trigger workflows because of path filters; do not treat the functional commit's CI as a fresh run for the documentation-only head.
- Tenant authorization/RLS work includes a 16-table forced-RLS inventory, issuer/subject-scoped identity lookup, restricted identity-lock role/functions, pinned function search paths, restricted function execution, runtime schema/sequence/relation privilege assertions, cross-tenant object access denial, sequential pool-context reset and 24 concurrent requests over a four-connection pool.
- The architecture-wide integrity contract is now defined in `docs/ARCHITECTURE_INTEGRITY_CONTRACT.md`. It distinguishes canonical records from derived projections and external adapters, and sets cross-engine invariants for tenant authorization, atomic mutation, durable outbox delivery, idempotency, provenance, failure isolation and rebuildability.
- Remaining security work includes complete route × role × method × object authorization integration coverage, membership/user revocation race semantics, full object ownership inventory, worker/background execution boundaries, and target-environment ACL verification. The current CI evidence is not a production security certification.
- Cross-engine implementation remains staged: Web/Android clients, AI, weather, IoT actuation, analytics projections and production worker topology are not to be represented as complete until their own implementation and acceptance tests exist.

### Next engineering gates

1. Complete route/object authorization matrix and negative tests across all currently registered API routes.
2. Verify membership/user suspension and role downgrade behavior under concurrent in-flight requests; explicitly define whether an operation already authorized may commit or must be cancelled.
3. Extend catalog ownership/privilege checks to all relevant object classes and namespaces without broadening runtime grants.
4. Define and test transactional outbox/consumer contracts before adding new cross-engine side effects.
5. Keep all work isolated in PR #29 and require owner approval for any merge, production schema change or deployment.

- Exact API route inventory is now captured in `docs/ROUTE_AUTHORIZATION_MATRIX_2026-12-19.md`: 31 registered routes (28 tenant routes, one identity-discovery route and two public published-catalog reads), including permission and device-credential gates. This is source inventory only; route × role × object integration closure remains open.

- Added a PostgreSQL integration race test in `apps/api/test/tenant.integration.test.ts` for active membership authorization versus a concurrent role downgrade. The test holds the same `FOR SHARE` membership lock used by the request path, verifies a concurrent downgrade waits, then verifies the next API request observes the downgraded viewer role. The fixture role is restored to owner in cleanup. Validation on commit `ecb04856b978e9f79899809af991293c51177308`: Database checks, API checks (including PostgreSQL integration and browser sync E2E), and disposable local staging rehearsal all passed.

- Extended the actual runtime-login catalog smoke test to reject ownership by `app_runtime` or `app_runtime_ci` of relations (including foreign tables, indexes, partitioned indexes, TOAST/composite relation kinds), sequences, routines, types, and databases across the full database catalog. The tenant RLS ownership inventory also covers the expanded relation kinds.
- Validation on commit `88695c2d74effecf55d8aa281ec6a0a5bde8fae9`: Database checks PASS; API checks PASS (build/unit, PostgreSQL integration, browser sync E2E); disposable local staging rehearsal PASS. This is isolated CI evidence, not target-production ACL certification.


- Latest security verification on commit `4b317bec46416381262bd8f78b1f86e7b5d0cf43`: API build/unit PASS, API PostgreSQL integration PASS, browser sync E2E PASS, database migration/RLS checks PASS, and disposable PostgreSQL staging rehearsal PASS. The integration suite now includes membership suspension serialization with RLS-aware fixture restoration. Workflow runs: [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50455516547), [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50455516545), [Disposable staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50455516551).
- Tenant suspension concurrency remains OPEN. Migration 0017's `lock_active_tenant_membership` checks `tenants.status='active'` but locks only `tenant_memberships` (`FOR SHARE OF tm`); the tenant row is not locked. A dedicated review records the RLS/privilege boundary, required lock-order analysis and acceptance tests in `docs/TENANT_SUSPENSION_CONCURRENCY_REVIEW.md`. No speculative tenant UPDATE grant or policy was added.
- Current head remains isolated in PR #29. These CI runs are feature-branch evidence only; they are not production ACL certification. Complete route × role × method × object coverage and target-environment runtime privilege certification remain open.


- Tenant suspension race hardening is now implemented on the isolated review branch in migration `0020_serialize_tenant_lifecycle_authorization.sql`: active authorization locks rows in the order app_user → tenant → membership; the tenant row uses `FOR SHARE` before membership lock. A dedicated issuer/subject-and-active-membership RLS policy grants the non-login `app_identity_lock` role only column-level `UPDATE(id)`; ordinary `app_runtime` loses table-level UPDATE on `tenants`. Tenant status mutation remains outside ordinary API traffic.
- Added deterministic API PostgreSQL integration coverage for a tenant suspension writer waiting behind an active authorization transaction, followed by `403 TENANT_ACCESS_DENIED` after suspension commits. Added runtime ACL assertions that `app_runtime_ci` cannot update any tenant column and `app_identity_lock` cannot update tenant status. Extended forced-RLS catalog smoke test for the single scoped identity-lock policy.
- Migration 0020 is wired into API PostgreSQL integration, database migration/RLS checks and disposable staging rehearsal. Validation is pending; do not treat the tenant suspension race as closed until all three workflows pass on the same functional head.


- The first rehearsal of migration 0020 exposed an interaction with the existing sync trigger: `record_sync_change` used `SELECT ... FOR UPDATE` on the tenant row to serialize cursor writes, so removing runtime tenant UPDATE privileges caused domain writes to fail. This was not accepted as a passing implementation.
- Migration `0021_use_transaction_advisory_locks_for_sync_order.sql` now separates the two concerns: authorization retains a tenant `FOR SHARE` lock; sync triggers serialize change-feed writes with a transaction-scoped advisory lock keyed by the tenant UUID hash. Runtime still has no tenant UPDATE privilege. A PostgreSQL integration test asserts the second same-tenant writer blocks and receives a later cursor after the first commit.
- CI and disposable staging are being rerun after this correction. The earlier staging run on commit `b6292035...` failed three write-path integration tests because the sync trigger still required tenant-row UPDATE; those failures are the reason migration 0021 and the advisory-lock regression test were added. Do not treat that failed run as accepted evidence.


- **Tenant lifecycle authorization gate VERIFIED on functional commit `7e4f65bf8ce383f539e86211a0b5f1b43d8e7b4c`.** Migrations 0020–0021 now establish the lock design: app_user → tenant FOR SHARE → membership; sync change-feed writers and bootstrap snapshot creation share a transaction-level advisory lock derived from tenant UUID. The bootstrap route no longer attempts tenant `FOR UPDATE`; ordinary runtime has no tenant UPDATE privilege. The identity-lock role has only UPDATE(id) needed for tenant row locking.
- The first migration-0020 rehearsal correctly exposed that the original sync trigger and bootstrap snapshot path also used tenant `FOR UPDATE`. Both paths were moved to the same advisory-lock contract; tests now verify per-tenant sync cursor ordering and snapshot/write serialization in both directions. The earlier failed rehearsal is superseded by the passing evidence below.
- Final verification on the same functional SHA `7e4f65bf...`: API build/unit PASS, API PostgreSQL integration PASS (including tenant suspension race, runtime tenant ACL, sync advisory-lock cursor ordering and bootstrap write-fence concurrency), browser sync E2E PASS, database migration/RLS/runtime ACL checks PASS, and disposable PostgreSQL staging rehearsal PASS.
  - [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457167165)
  - [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457167207)
  - [Disposable staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457167181)
- This closes the tenant-suspension concurrency implementation gate for isolated CI/staging only. It does not certify production ACLs or authorize merge, production migration, or deployment. Complete route × role × method × object coverage and target-environment runtime ACL certification remain open.


- Route authorization coverage advanced: all 31 registered route patterns now have at least one executable integration exercise across public crop, identity, farm/plot, cultivation, device, sync and bootstrap route families. Added device-assignment tests for valid same-tenant assignment, cross-tenant membership rejection, viewer denial, unchanged state/no audit side effect on denied writes, and missing-device handling. Added planting-cycle list coverage for owner/viewer and viewer write denial. Evidence and remaining closure criteria are recorded in `docs/ROUTE_AUTHORIZATION_MATRIX_2026-12-19.md`.
- Validation on functional commit `4bc9146182b5310e689182973587869328bf546f`: API build/unit, PostgreSQL integration, browser sync E2E, database migration/RLS/runtime ACL, and disposable staging rehearsal all PASS. Route × role × method × object exhaustive closure remains OPEN; route presence coverage is not a substitute for exhaustive adversarial coverage.
  - [API checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619280)
  - [Database checks](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619395)
  - [Disposable staging rehearsal](https://github.com/galleryabah-source/TSRFarm/actions/runs/50457619281)


## Integrated workstream snapshot — 2026-12-21

This section supersedes earlier status statements where they conflict. Work remains isolated in four Draft PRs; none is merged to `main`.

| Workstream | Current implementation | Latest validation evidence | Open gates |
|---|---|---|---|
| A — Security & reliability | Migration 0025 adds cancellation-aware CIME claim recovery and fenced cancellation acknowledgement. Disposable LOGIN-worker test proves actual `session_user` binding, function-only privileges and concurrent two-session claim fencing. | Commit `2639bc51ee2dce7c6bf8d0f24c91304110fe54d8`: Database, API, Web and disposable staging all PASS. Subsequent security-branch commit `e3fac0a` changes documentation only. | Full role × route × method × object matrix; production/target DB ACL certification; distributed rate limit and trusted-proxy topology; CIME worker runtime and outbox dispatcher. |
| B — Core agriculture | PR #32 adds migration 0026, care tasks, treatment records, harvest records, farm ledger, 12 API route patterns and a role-aware web operations workspace. New tables have forced RLS, same-cycle composite FKs, payload-hash idempotency and append-only financial/treatment/harvest records. | Database + Web PASS at `5e78b651ce09ab14ab83ffade0bc37eaf1f613e8`; API build/unit + PostgreSQL integration PASS at `bd9d3a0684c0cf5ef63efb471d650da444312e02`; disposable staging PASS at `40995bdb149e06ce7f2a0834917a148966bd53de`. Later changes in this workstream are documentation-only. | Full adversarial route matrix; offline queue/sync for new operation entities; field pilot and acceptance; production ACL certification. |
| C — Web & mobile | PR #33 adds the offline operations sync contract. Web operations UI is implemented in PR #32. Android framework remains deliberately unselected pending measured Capacitor vs React Native proof of concept. | Web build/lint PASS with PR #32. PR #33 changes documentation and contract only. | Real-device Android POC; secure storage/background sync measurements; server receipts and dependency-aware operation outbox before offline operations are enabled. |
| D — Agronomy intelligence | PR #34 adds migration 0027 with claim/revision evidence-readiness views, explicit security-barrier options, and governance documentation for claim-level provenance and R4 review. | Commit `b009e41f154bcb64a5420f60d07ef267a0c8589a`: Database, API and disposable staging all PASS. | Editorial review UI and authorization; source ingestion provenance; claim-by-claim content curation; agronomy expert review. |

### Repository and release boundary

- PR #29: [Security and RLS](https://github.com/galleryabah-source/TSRFarm/pull/29) — Draft/Open.
- PR #32: [Core agricultural lifecycle](https://github.com/galleryabah-source/TSRFarm/pull/32) — Draft/Open.
- PR #33: [Web and Android](https://github.com/galleryabah-source/TSRFarm/pull/33) — Draft/Open.
- PR #34: [Agronomy intelligence](https://github.com/galleryabah-source/TSRFarm/pull/34) — Draft/Open.
- `main` remains unchanged. No production database mutation, deployment, DNS/Cloudflare change or credential provisioning was performed.
- Migration and CI evidence above is disposable/CI evidence only, not production certification.

**Overall roadmap estimate: 36%.** This is a conservative weighted delivery estimate, not a test-pass percentage. The core operations slice and evidence governance are materially advanced, but Android, offline operations sync, worker runtime, IoT, weather, AI inference and commercial billing are not production-ready.
