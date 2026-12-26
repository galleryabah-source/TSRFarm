# TSRFARM — Route Authorization Source Audit

**Branch:** `security/tsrfarm-route-auth-source-audit`  
**Base:** `security/tsrfarm-role-permission-matrix-coverage`  
**Snapshot:** 2026-12-24  
**Status:** Source inspection in progress; this report is not an authorization sign-off.

## Purpose

The executable route inventory in `apps/api/test/route-inventory.test.ts` asserts 91 explicitly registered API method/path patterns. That assertion is a route-registration drift guard only. It does not derive or verify each route's authorization policy. This audit records authorization contracts observed in route handlers and distinguishes explicit permission checks from secondary role/device checks.

## Source-verified permission families

The following permission families were found in the registered route modules:

| Route module / domain | Permission contract observed in source | Additional guard / note |
|---|---|---|
| Public crop catalog | Public published-catalog reads | No tenant context |
| Identity | OIDC identity verification | Membership discovery occurs before tenant selection |
| Farms and plots | `farm:read`, `farm:write`, `plot:read`, `plot:write`, `plot:archive` | Parent farm / plot relation must be checked |
| Cultivation | `cycle:read`, `cycle:write`, `observation:read`, `observation:write` | Cycle, plot and crop relation checks |
| Care operations | `care_task:read`, `care_task:write`, `care_task:complete` | Assignment and lifecycle guards |
| Care outcome evaluation | `care_task:read`, `care_task:assess` | Assessment is role-restricted in handler |
| Care calendar and templates | `care_task:read`, `care_task:write` | Tenant-owned template/version boundaries |
| Recovery timeline / intelligence | `cycle:read` | Read-only projections; evidence constraints remain separate |
| Decision-support evidence | `plant_health:read` plus `soil_health:interpret` plus `cycle:read` | Base permission is enforced by `withTenantContext`; both additional role checks are evaluated in handler |
| Farm-input inventory | `ledger:read`, `ledger:write` | Item/cycle ownership and atomic ledger movement |
| Production costing policies | `ledger:read`, `costing:manage` | Decision evidence and approval are separate mutations |
| Command center | `farm:read` | Sensitive finance/care sections additionally use `ledger:read` / `care_task:read` |
| Care-task media | Tenant-context guarded routes | Exact per-handler permission and asset ownership still require row-by-row extraction |
| Plant health | `plant_health:read`, `plant_health:write` | Assessment and resolution have additional role checks |
| Analytics | `analytics:read` | Financial aggregate additionally checks `ledger:read` |
| Soil health | `soil_health:read`, `soil_health:write`, `soil_health:interpret` | Interpretation is distinct from ordinary sample read/write |
| Device administration | `device:manage` | Owner/admin-only guard is explicit |
| Sync batch / changes | `sync:push`, `sync:pull` | Device credential authentication is an additional gate |
| Bootstrap | `sync:pull`, `device:manage` | Bootstrap invalidation is administrative recovery and does not require device credential |

## Explicitly observed secondary authorization controls

- `devices.ts` applies an owner/admin-only guard to device administration in addition to `device:manage`.
- Sync push/pull and bootstrap snapshot/session operations call `authenticateSyncDevice`; a valid tenant membership alone is insufficient.
- Decision-support evidence first requires `plant_health:read` through `withTenantContext`, then requires both `soil_health:interpret` and `cycle:read` through explicit role checks.
- Analytics requires `analytics:read`; financial aggregates are omitted unless `ledger:read` is also granted.
- Command Center conditionally returns sensitive finance/inventory and care sections based on their corresponding read permissions.
- Plant Health assessment and case resolution include role-specific checks beyond the base `plant_health:write` gate.
- Public crop routes and identity discovery are intentionally not tenant-context routes.

## Acceptance gap — do not mark complete

The source review has not yet produced a canonical 91-row manifest with one record per HTTP method/path, exact permission expression, additional guard, and adversarial test reference. In particular:

1. The route registration inventory must be joined to each concrete handler declaration, not inferred from route names.
2. Multi-permission handlers and conditional field-level authorization must be represented explicitly.
3. Device credential requirements must be distinguished from tenant membership and role permission.
4. Every mutation needs a negative test proving no domain row, audit success event, ledger entry, sync receipt, or outbox side effect survives rejection where those effects apply.
5. Cross-tenant nested parent/child identifiers must be tested for each high-risk write family.
6. The test must detect drift between actual handler policy and the reviewed manifest; a duplicate hard-coded list that merely repeats expected values is insufficient.

## Recommended implementation sequence

1. Complete row-level extraction for all 91 method/path patterns and attach source file/handler evidence.
2. Introduce a typed authorization manifest with explicit policy kinds: `public`, `oidc_identity`, `tenant_permission`, `tenant_multi_permission`, and `tenant_permission_plus_device`.
3. Add source/registration parity validation that fails closed for unknown or unclassified routes.
4. Expand PostgreSQL-backed adversarial tests for soil sample/result, farm-input movement/consumption, costing approval/evidence, media upload confirmation, Plant Health follow-up, and sync/bootstrap session ownership.
5. Keep this work on the isolated branch and draft PR until exact-head CI and review acceptance are green.

**Decision:** authorization coverage remains OPEN. No production readiness claim is made by this report.
