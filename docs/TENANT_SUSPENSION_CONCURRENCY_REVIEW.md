# Tenant Suspension Concurrency Review

**Date:** 2026-12-19  
**Review branch:** `security/tenant-authorization-rls-audit`  
**Scope:** Authorization consistency when a tenant is suspended while an authenticated tenant request is already in flight.  
**Status:** OPEN — risk confirmed by code-path inspection; no schema or runtime privilege change applied.

## Finding

The tenant request path in `apps/api/src/auth/tenant-context.ts` starts a transaction, locks the active application identity, then calls `tsrfarm.lock_active_tenant_membership(tenant_id, user_id)`. Migration `0017_restricted_identity_row_lock.sql` implements that function by joining `tenant_memberships` to `tenants`, checking both statuses, and ending with `FOR SHARE OF tm`.

The function locks the membership row, but not the tenant row. Therefore the tenant status predicate is evaluated during authorization without a row lock that serializes a concurrent update of `tenants.status`. Membership suspension and role downgrade already have explicit row-lock serialization tests; equivalent tenant suspension serialization is not established.

The current API route inventory contains no tenant-status mutation route. This does not eliminate the database-level race: an operator or future privileged tenant-lifecycle workflow can update tenant status independently of the request path.

## Relevant database policy boundary

- `tenants` has forced RLS.
- The normal tenant-scoped update policy requires `id = app.tenant_id`.
- `app.tenant_id` is intentionally set by the API only after identity, membership and role checks.
- The restricted `app_identity_lock` role currently has SELECT on `tenants`, but no UPDATE privilege or dedicated tenant row-lock policy.
- PostgreSQL row-locking SELECT operations require applicable UPDATE privilege and UPDATE row-security policy checks. Simply changing the function to `FOR SHARE OF t` is therefore not a safe one-line fix.

## Required design before implementation

1. Preserve the authorization sequence: verified OIDC issuer/subject → active app user lock → active tenant membership and tenant lifecycle lock → role check → establish tenant GUC → domain work.
2. Introduce tenant-row locking only through a narrowly scoped SECURITY DEFINER function owned by `app_identity_lock`, with a dedicated restrictive policy that proves the row is the requested tenant and that the transaction's verified issuer/subject maps to the same active user and active membership.
3. Grant only the minimum column-level UPDATE privilege needed for row locking; do not grant general tenant mutation to the identity-lock role.
4. Establish and document a global lock order. The request path currently locks app user before membership. The tenant lifecycle operation must follow a compatible order to avoid lock inversion and deadlocks. A tenant suspension workflow must acquire the tenant row lock before changing status; it must not acquire membership rows first if that reverses the request order.
5. Add deterministic PostgreSQL concurrency tests proving:
   - A request holding the active tenant lock prevents suspension from committing until the request transaction completes.
   - A suspension committed first causes a later tenant request to return `403 TENANT_ACCESS_DENIED`.
   - No cross-tenant visibility or privilege expansion is introduced by the new policy.
   - The restricted role cannot update tenant status or any tenant data; it can only acquire the intended row lock.
6. Run migrations, RLS/catalog smoke tests, API PostgreSQL integration, browser sync E2E and disposable staging rehearsal on the feature branch.

## Release disposition

Do not treat tenant suspension race semantics as closed. Do not merge PR #29, mutate a production database, or deploy based on this review. Implement the migration only after the RLS policy and lock-order design are reviewed against the complete tenant lifecycle path.
