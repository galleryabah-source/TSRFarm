# TSRFarm API

Node.js 22, TypeScript, Fastify and PostgreSQL API.

## Runtime configuration

Required: `DATABASE_URL` for the least-privilege application runtime role. Optional: `PORT` (default 8080), `HOST` (default 0.0.0.0), and `DATABASE_SSL=true` to enable TLS with certificate verification.

OIDC access-token verification requires `AUTH_ISSUER` (exact JWT issuer), `AUTH_AUDIENCE` (expected audience), and `AUTH_JWKS_URL` (trusted HTTPS JWKS endpoint). The provider-neutral verifier permits asymmetric ES256, RS256 or EdDSA keys and validates signature, issuer, audience, expiry and subject. It rejects unsigned tokens and symmetric shared-secret algorithms. Local HTTP JWKS is permitted only for localhost development.

For Supabase Auth, configure exact issuer, audience and JWKS URL from the selected Supabase project's Auth/JWT settings. Never commit access tokens, service-role keys or database credentials. Supabase service-role credentials are not used by this API.

## Endpoints

- `GET /healthz`: process liveness.
- `GET /readyz`: PostgreSQL readiness.
- `GET /api/v1/crops` and `GET /api/v1/crops/:code`: public published encyclopedia lookup.
- `GET /api/v1/identity/me`: authenticated identity and active tenant memberships.

The identity endpoint requires `Authorization: Bearer <access-token>`. It sets `app.auth_subject` transaction-locally, then reads the pre-provisioned active user and active memberships through PostgreSQL RLS. It returns no provider tokens and does not auto-provision accounts. Identity provisioning and tenant onboarding remain privileged administrative workflows. Public crop lookup does not depend on OIDC or AI configuration.

## Tenant context and authorization boundary

This phase exposes membership discovery only. It does not expose farm/plot mutations or accept a tenant ID as authorization proof. Before tenant-scoped endpoints are added, each request must verify the token, resolve an active local user and membership under `app.auth_subject`, check role permissions and resource scope, set `app.tenant_id` transaction-locally on the same checked-out connection used for protected queries, and commit/rollback before releasing that connection.

Never set `app.auth_subject` or `app.tenant_id` from request body, query parameters or unverified JWT claims. The external JWT subject is trusted only after cryptographic verification; local membership remains the authorization source of truth.
