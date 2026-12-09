# Tenant API and RBAC Contract

**Status:** Phase 4 implementation baseline

## Trust boundary

Tenant IDs in route paths are selectors, not authorization credentials. Every protected request verifies the external JWT, resolves its subject to an active local account, verifies active membership for the selected tenant, and checks the required permission before setting the transaction-local tenant context.

## Request transaction

The tenant context helper checks out one pool connection and performs the complete operation in one transaction:

1. Verify bearer token using configured issuer, audience and remote JWKS.
2. `BEGIN`.
3. Set `app.auth_subject` transaction-locally.
4. Resolve active `app_users` row and active membership joined to an active tenant.
5. Evaluate the permission matrix.
6. Set `app.tenant_id` transaction-locally only after authorization succeeds.
7. Execute tenant-owned resource reads/writes and append audit events on the same connection.
8. `COMMIT` or `ROLLBACK`, then release the connection.

No tenant context is set for unauthenticated, unknown-user, non-member or unauthorized requests. PostgreSQL RLS is an independent enforcement boundary.

## Initial permission matrix

| Role | farm:read | farm:write | plot:read | plot:write | plot:archive |
|---|---:|---:|---:|---:|---:|
| owner | Yes | Yes | Yes | Yes | Yes |
| admin | Yes | Yes | Yes | Yes | Yes |
| farm_manager | Yes | Yes | Yes | Yes | Yes |
| agronomist | Yes | No | Yes | Yes | No |
| field_worker | Yes | No | Yes | No | No |
| viewer | Yes | No | Yes | No | No |

Unknown roles and unspecified permissions are denied by default. Changes to the matrix require explicit review and tests.

## Resource operations

Farm:
- List tenant farms.
- Create farm.
- Update farm metadata.

Plot:
- List plots for a tenant-owned farm.
- Create plot under a tenant-owned farm.
- Update plot metadata.
- Archive plot using a status transition; no physical delete endpoint.

Every mutation appends an audit record with tenant, actor, action, resource, resource ID and request ID. The runtime role cannot update or delete audit history.

## Quality gates

- JWT invalid/expired/wrong-audience rejection.
- Missing/disabled local identity rejection.
- No membership and cross-tenant selection rejection.
- Role permission matrix unit coverage.
- RLS enforced while connecting through a non-owner runtime role.
- Same-connection pool reuse across distinct tenant identities.
- Cross-tenant read/write isolation.
- Audit append-only and tenant scoping.
- No merge to main until review and CI success.
