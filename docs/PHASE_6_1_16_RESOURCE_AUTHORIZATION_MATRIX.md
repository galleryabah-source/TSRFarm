# Phase 6.1.16 — Resource Authorization Inventory and Test Matrix

**Status:** inventory baseline prepared; full authorization acceptance remains open.
**Policy constraint:** no farm-level assignment semantics are inferred or enabled by this document.

## 1. Authorization invariants

1. A verified OIDC `(iss, sub)` resolves to exactly one active local user.
2. The requested tenant is only a selector. Membership and role are loaded from PostgreSQL after identity verification.
3. Inactive users, suspended/removed memberships, inactive tenants and unknown roles fail closed.
4. Authorization, tenant context, resource query/mutation and audit write stay on one checked-out connection and transaction.
5. Resource IDs supplied by a client never establish ownership. Parent-child relationships and tenant IDs are verified server-side.
6. RLS is defence in depth, not a substitute for route-level authorization.
7. No operation may partially mutate a resource when authorization or parent validation fails.

## 2. Current route-family inventory

| Route family | Operations present in review branch | Permission gate | Resource ownership check |
|---|---|---|---|
| `/api/v1/tenants/:tenantId/farms` | GET, POST, PATCH | farm:read / farm:write | Tenant predicate on farm reads/writes |
| `/api/v1/tenants/:tenantId/farms/:farmId/plots` | GET, POST, PATCH, archive POST | plot:read / plot:write / plot:archive | Farm checked against tenant; plot mutation checks farm + tenant |
| `/api/v1/tenants/:tenantId/planting-cycles` | list/create and lifecycle transitions | cycle:read / cycle:write | Cycle and plot tenant predicates |
| `/api/v1/tenants/:tenantId/observations` | list/create | observation:read / observation:write | Cycle/observation tenant predicates |
| `/api/v1/tenants/:tenantId/sync/*` | push batch, pull changes, bootstrap session/items | sync:push / sync:pull plus enrolled device credential | Tenant/device/session scoped SQL; bootstrap session bound to verified device |
| `/api/v1/tenants/:tenantId/sync/devices*` | list, register, activate, reissue enrollment, assign, rotate, revoke | device:manage | Tenant membership and device ownership predicates; owner/admin API gate |
| `/api/v1/identity/me` | identity and active membership discovery | verified identity | issuer + subject and active user/membership |

This is a route-family baseline, not a claim that every branch and every SQL statement has passed a security review. Re-run route enumeration when routes change.

## 3. Tenant-owned data inventory baseline

| Data family | Tables identified | Required negative tests |
|---|---|---|
| Tenant and membership | tenants, tenant_memberships | absent tenant context; inactive tenant/member; wrong tenant |
| Farm and plot | farms, plots | guessed foreign IDs; mismatched farm/plot parent |
| Cultivation | planting_cycles, planting_cycle_events | foreign cycle/plot; invalid crop/variety/stage relationship |
| Observation | observations, observation_metrics | foreign cycle/observation; metric belongs to another crop |
| Audit | audit_logs | no partial success audit; runtime cannot update/delete history |
| Offline sync | sync_operations, sync_changes, sync_bootstrap_sessions, sync_bootstrap_items, sync_devices, sync_device_credentials, sync_device_enrollment_challenges | cross-tenant device/session/cursor; invalid/revoked credential; assignment mismatch; replay mismatch; cross-device bootstrap session access |

The inventory must be reconciled against all migrations and all route SQL before closure. Platform catalog/reference tables (crops, crop_varieties, growth_stages, crop_metrics and published encyclopedia views) are not tenant-owned; they still require publication/read authorization review.

## 4. Role × permission baseline

The current API role map is tenant-wide. The following is the current code-level baseline, not farm-level assignment authorization:

| Role | Farm read | Farm write | Plot read | Plot write/archive | Cycle read/write | Observation read/write | Sync pull/push | Device manage* |
|---|---:|---:|---:|---:|---:|---:|---:|
| owner | Yes | Yes | Yes | Yes | Yes/Yes | Yes/Yes | Yes/Yes | Yes |
| admin | Yes | Yes | Yes | Yes | Yes/Yes | Yes/Yes | Yes/Yes | Yes |
| farm_manager | Yes | Yes | Yes | Yes | Yes/Yes | Yes/Yes | Yes/Yes | No |
| agronomist | Yes | No | Yes | Write/No archive | Yes/Yes | Yes/Yes | Yes/Yes | No |
| field_worker | Yes | No | Yes | No | Yes/No | Yes/Yes | Yes/Yes | No |
| viewer | Yes | No | Yes | No | Yes/No | Yes/No | Yes/No | No |

*Device management is currently a conservative owner/admin-only implementation default; explicit owner acceptance is still required. Unknown roles must remain denied. Any change to this matrix requires corresponding unit and PostgreSQL integration tests.

## 5. Unresolved owner decision — delegated farm scope

Choose one explicit policy before expanding delegated access:

- **Tenant-wide roles:** each active role intentionally applies to every farm in that tenant. Document the operational risk and enforce tenant-level controls.
- **Farm-assignment scope:** delegated roles require explicit active farm assignments; every farm/plot/cycle/observation/sync query must join the assignment relation.

No assignment table or default policy is introduced here. Until a decision and implementation are approved, the existing tenant-wide behavior must not be represented as farm-level least privilege.

## 6. Required acceptance matrix

- [ ] Enumerate every API route and every tenant-owned table from the final branch.
- [ ] For each route, test unauthenticated, unprovisioned, disabled, no membership, suspended membership, inactive tenant and unknown role.
- [ ] For each resource ID, test same-tenant allowed, foreign-tenant guessed ID, mismatched parent ID and missing resource.
- [ ] Test every write path for zero mutation and zero success audit on denial.
- [ ] Test RLS with missing/wrong context using the actual non-owner runtime role.
- [ ] Test pooled connection reuse after commit and rollback.
- [ ] Test offline sync replay, conflicting payload, device credential lifecycle, assigned/unassigned device authorization, device isolation, bootstrap session binding and change-feed cursor boundaries.
- [ ] Reconcile the route/table inventory with migrations 0001–0016 and all subsequent migrations.

**Exit condition:** complete inventory, explicit farm scope policy, passing negative tests and review of every route's SQL ownership predicate.
