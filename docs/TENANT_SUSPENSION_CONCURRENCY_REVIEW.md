# Tenant Suspension Concurrency Review

**Date:** 2026-12-19  
**Review branch:** `security/tenant-authorization-rls-audit`  
**Scope:** Authorization consistency when a tenant is suspended while an authenticated tenant request is already in flight.  
**Status:** VERIFIED IN ISOLATED CI AND DISPOSABLE STAGING on functional commit `7e4f65bf8ce383f539e86211a0b5f1b43d8e7b4c`.

## Finding confirmed

Before migration 0020, `lock_active_tenant_membership` checked `tenants.status='active'` but locked only the membership row (`FOR SHARE OF tm`). A tenant suspension could therefore race with a request after its tenant status predicate had been evaluated.

## Implemented design

Migration `0020_serialize_tenant_lifecycle_authorization.sql` implements the following:

1. The authorization function locks the active tenant row with `FOR SHARE OF t` before locking the membership row.
2. The global request lock order is now **app_user → tenant → tenant_membership → domain rows**.
3. A dedicated `tenants_identity_lock` UPDATE policy is available only to the non-login `app_identity_lock` role. It binds the row to the verified OIDC issuer/subject and an active membership.
4. `app_identity_lock` receives only column-level `UPDATE(id)` on `tenants`, which is required for PostgreSQL row-locking SELECT. It receives no UPDATE privilege on `status` or other tenant attributes.
5. `app_runtime` loses its table-level UPDATE privilege on `tenants`; tenant lifecycle mutation remains outside ordinary application traffic.
6. The identity-lock function remains SECURITY DEFINER, owned by `app_identity_lock`, with pinned trusted search path and explicit EXECUTE grant only to `app_runtime`.
7. Sync change-feed triggers no longer upgrade the tenant row lock. Migration `0021_use_transaction_advisory_locks_for_sync_order.sql` uses a transaction-level advisory lock keyed by the tenant UUID hash to serialize per-tenant cursor writes. Hash collisions can only cause harmless additional serialization. This prevents a read-share authorization lock from deadlocking with a trigger trying to upgrade the same row to `FOR UPDATE`.

## Concurrency and privilege tests added

- PostgreSQL API integration test: an authorized request holds the tenant lock; a separate lifecycle writer attempts to suspend the tenant and must wait until the request commits.
- After suspension commits, the next tenant API request must return `403 TENANT_ACCESS_DENIED`.
- The fixture tenant is restored through the isolated CI database-owner connection in cleanup.
- Runtime security smoke test rejects table-level or column-level tenant UPDATE grants for `app_runtime_ci`.
- The same smoke test asserts `app_identity_lock` can UPDATE only the `id` column, not `status`.
- Forced-RLS catalog smoke test explicitly permits the new issuer/subject-bound tenant identity-lock policy and no other unscoped permissive tenant policy.

## Lock-order implications

- Request authorization: app user → tenant → membership.
- User disablement: app user lock is acquired first and therefore serializes before tenant/member locks.
- Membership suspension or role downgrade: the membership row update waits behind the request's membership SHARE lock.
- Tenant suspension: the tenant row update waits behind the request's tenant SHARE lock.
- Any future administrative workflow that needs multiple of these rows must follow the same order: app user → tenant → membership. A workflow must not lock membership and then tenant, which would invert the request order and risk deadlock.
- Sync feed serialization is a separate transaction advisory lock acquired by change-feed triggers after domain DML. It does not acquire a second row lock on `tenants`, so concurrent tenant requests can retain compatible authorization SHARE locks while same-tenant sync cursor writes serialize.
- Current route inventory contains no tenant-status mutation route. The migration does not create one; a future administrative lifecycle workflow must use a separately authorized principal and explicit audit semantics.

## CI wiring

Migrations 0020 and 0021 are included in API PostgreSQL integration setup, database migration checks and disposable local staging rehearsal. API integration coverage also verifies same-tenant advisory-lock serialization and cursor ordering. The new code must not be marked accepted until all three workflows pass on the same functional commit.

## Release disposition

No merge to `main`, production migration, production database mutation or deployment is authorized. The current change is isolated in PR #29 and remains subject to owner review.
