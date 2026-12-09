# TSRFarm API

Node.js 22, TypeScript, Fastify and PostgreSQL API.

## Runtime configuration

Required: `DATABASE_URL` for the least-privilege application runtime role. Optional: `PORT` (default 8080), `HOST` (default 0.0.0.0), and `DATABASE_SSL=true` to enable TLS with certificate verification.

OIDC access-token verification requires `AUTH_ISSUER` (exact JWT issuer), `AUTH_AUDIENCE` (expected audience), and `AUTH_JWKS_URL` (trusted HTTPS JWKS endpoint). The provider-neutral verifier permits asymmetric ES256, RS256 or EdDSA keys and validates signature, issuer, audience, expiry and subject. Local HTTP JWKS is permitted only for localhost development.

For Supabase Auth, configure exact issuer, audience and JWKS URL from the selected Supabase project's Auth/JWT settings. Never commit access tokens, service-role keys or database credentials. Supabase service-role credentials are not used by this API.

## Endpoints

- `GET /healthz`: process liveness.
- `GET /readyz`: PostgreSQL readiness.
- `GET /api/v1/crops` and `GET /api/v1/crops/:code`: public published encyclopedia lookup.
- `GET /api/v1/identity/me`: authenticated identity and active tenant memberships.
- `GET /api/v1/tenants/:tenantId/farms`: list farms in an authorized tenant.
- `POST /api/v1/tenants/:tenantId/farms`: create a farm.
- `PATCH /api/v1/tenants/:tenantId/farms/:farmId`: update farm metadata.
- `GET /api/v1/tenants/:tenantId/farms/:farmId/plots`: list plots for a farm.
- `POST /api/v1/tenants/:tenantId/farms/:farmId/plots`: create a plot.
- `PATCH /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId`: update plot metadata.
- `POST /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive`: archive a plot without deleting history.

All authenticated endpoints require `Authorization: Bearer <access-token>`. Tenant-scoped endpoints use the tenant ID only as a requested selector; the API verifies the user's active local membership and role before setting transaction-local `app.tenant_id`. Client-supplied tenant IDs, roles or scopes are never accepted as authorization evidence.

## Role permissions

| Role | Read farms/plots | Create/update farms | Create/update plots | Archive plots |
|---|---:|---:|---:|---:|
| owner | Yes | Yes | Yes | Yes |
| admin | Yes | Yes | Yes | Yes |
| farm_manager | Yes | Yes | Yes | Yes |
| agronomist | Yes | No | Yes | No |
| field_worker | Yes | No | No | No |
| viewer | Yes | No | No | No |

This is the initial API permission matrix. New actions must be explicitly added to the matrix and covered by tests; unknown roles fail closed.

## Transaction and isolation contract

Each tenant-scoped request:
1. Verifies the external access token and maps its verified `sub` to an active local user.
2. Starts a PostgreSQL transaction and sets `app.auth_subject` transaction-locally.
3. Resolves an active membership for the requested tenant and checks the role permission.
4. Sets `app.tenant_id` transaction-locally only after membership and permission checks pass.
5. Executes the resource query and audit insert on the same checked-out connection.
6. Commits or rolls back before returning the connection to the pool.

RLS remains defense in depth. The runtime role must not own tenant tables or have `BYPASSRLS`. Audit events are append-only for the runtime role. The API uses soft archival for plots; it does not expose destructive farm/plot deletion.

## Current scope limitations

This is the first tenant CRUD vertical slice, not the complete farm-management domain. It does not yet include farm invitations, tenant creation/onboarding, crop planting cycles, observations, sensor ingestion, sync conflict resolution, resource-level sharing, rate limiting or production observability. Do not enable production writes until authentication provider configuration, database role grants, backup/restore, TLS, secrets, monitoring and operational review are complete.
