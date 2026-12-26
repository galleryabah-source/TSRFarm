# Authorization Branch Reconciliation and Acceptance Gate

**Status:** Draft engineering contract; not a security sign-off  
**Scope:** API authorization, tenant context, route policy parity, and evidence required by Issue #126  
**Target:** Isolated security branch only. No production migration or deployment is authorized.

## 1. Verified baseline

The following files were inspected on the existing security and reliability branches:

- `apps/api/src/auth/tenant-context.ts`
- `apps/api/src/routes/care-task-media.ts`
- `docs/SECURITY.md`
- `docs/ENGINEERING_STANDARDS.md`

The authorization implementation on `security/tenant-authorization-rls-audit` contains the original farm, plot, cycle, observation, and sync permission set. The reliability and media branches contain an expanded permission vocabulary covering care tasks, treatments, harvest, ledger, costing, plant health, soil health, and analytics.

This is a branch-integration conflict, not proof that either branch is safe to merge. The role policy and route-level conditions must be reconciled against all registered routes before integration.

## 2. Canonical policy requirements

The application must have one authoritative authorization policy registry. Route handlers must not define independent role matrices or silently widen permissions.

The effective decision must be modeled as:

`allow = authenticated_identity AND active_membership AND role_permission AND route_policy AND object_scope AND contextual_guard`

Where applicable, contextual guards include:

- assignment ownership for field workers;
- device credential identity and device-to-tenant binding;
- owner-only or platform-admin-only actions;
- parent-child relationship consistency for nested resource IDs;
- lifecycle state restrictions;
- explicit object ownership and tenant scope.

A route is not adequately classified by its permission string alone.

## 3. Permission vocabulary observed in the expanded implementation

The expanded permission vocabulary observed in the reliability/media branch is:

- Farm: `farm:read`, `farm:write`
- Plot: `plot:read`, `plot:write`, `plot:archive`
- Cycle: `cycle:read`, `cycle:write`
- Observation: `observation:read`, `observation:write`
- Care task: `care_task:read`, `care_task:write`, `care_task:complete`, `care_task:assess`
- Treatment: `treatment:read`, `treatment:write`
- Harvest: `harvest:read`, `harvest:write`
- Ledger: `ledger:read`, `ledger:write`
- Costing: `costing:manage`
- Sync: `sync:push`, `sync:pull`
- Device: `device:manage`
- Plant health: `plant_health:read`, `plant_health:write`, `plant_health:assess`
- Soil health: `soil_health:read`, `soil_health:write`, `soil_health:interpret`
- Analytics: `analytics:read`

This is an observed vocabulary, not a declaration that every permission is correctly assigned to every role or route. Role grants must be tested against the business policy and route manifest.

## 4. Required role policy review

The implementation currently recognizes six tenant roles:

- `owner`
- `admin`
- `farm_manager`
- `agronomist`
- `field_worker`
- `viewer`

The canonical registry must explicitly define grants and denials for every permission for each role. Unknown roles and unknown permissions must fail closed. No implicit wildcard grants are permitted.

Conditional rules must remain separate from coarse role grants. In particular, a field worker's ability to complete a care task or upload evidence must verify assignment to that exact task. A role-level `care_task:complete` grant alone is insufficient.

## 5. Tenant context and transaction boundary

The inspected tenant-context implementation:

1. verifies the bearer token;
2. resolves the active application user;
3. resolves and locks active tenant membership;
4. checks the requested role permission;
5. sets `app.tenant_id` transaction-locally;
6. runs the handler within the same transaction;
7. commits or rolls back and releases the pooled connection.

Acceptance must prove that this context does not leak between pooled connections, including when the handler throws, returns a denial, or the transaction rolls back.

## 6. Route policy manifest acceptance

Issue #126 requires all 91 registered method/path patterns to map to one executable effective policy.

For every route, the machine-readable manifest must include:

- HTTP method and normalized path;
- route class: public, verified identity, tenant, or machine/device;
- required permission or explicit authentication policy;
- allowed roles;
- object ownership/scope rule;
- conditional guards;
- expected denial status and stable error code;
- test identifier and evidence reference.

CI must fail when a route is unclassified, duplicated ambiguously, or changes effective policy without a reviewed manifest update.

## 7. Adversarial test requirements

Tests must cover:

- all six tenant roles across each critical permission family;
- missing, invalid, expired, and wrong-issuer identity;
- inactive or foreign tenant membership;
- unknown role and unknown permission;
- guessed foreign object IDs;
- mismatched nested parent/child IDs;
- field-worker task assignment mismatch;
- device credential and tenant mismatch;
- owner-only and conditional operations;
- pooled connection reuse after commit, rollback, and exception.

For every denied mutation, assert that no domain row, stock movement, ledger row, successful audit event, sync receipt, or CIME outbox side effect is persisted.

Public encyclopedia and verified OIDC identity routes must be classified and tested separately from tenant routes.

## 8. Required release evidence

The authorization gate remains OPEN until all of the following are attached to the exact same head commit:

1. All 91 route patterns mapped to executable effective policies.
2. Role, method, object-scope, and contextual-guard tests pass.
3. Cross-tenant and nested-object negative tests pass.
4. Denied-write side-effect assertions pass.
5. Disposable PostgreSQL migration from an empty database succeeds.
6. API, Database, and Local staging workflows are green on push and pull request.
7. Security review confirms no unresolved P0/P1 finding or records an explicit approved exception.

## 9. Governance

This document is a reconciliation contract only. It does not change runtime authorization, grant permissions, close Issue #126, or approve any merge.

Implementation remains isolated. Do not merge to `main`, apply production migrations, deploy, or declare production security acceptance until the evidence above is reviewed and approved.
