# Identity and Tenant Authentication

**Status:** Implemented baseline; security hardening in progress (Phase 6.1.14).

## Decision

TSRFarm uses a provider-neutral OpenID Connect (OIDC) / JWT trust boundary. Supabase Auth is a compatible identity provider, not a hard dependency of the domain or tenant authorization model. The API validates access tokens using asymmetric JWKS keys.

## Token validation contract

The API requires `AUTH_ISSUER`, `AUTH_AUDIENCE` and `AUTH_JWKS_URL`. The verifier permits ES256, RS256 and EdDSA only, and validates signature, configured issuer, audience, expiry and subject. JWKS are fetched remotely and cached. Production must use HTTPS and a provider-controlled JWKS endpoint. Local HTTP is permitted only for loopback development. Never accept issuer, audience or JWKS URL from an API request.

A provider's ID token must not be substituted for an access token unless its contract explicitly defines it as an API access token. Use exact issuer/audience values from provider configuration.

## Local identity mapping

The verified JWT `sub` is mapped to `app_users.auth_subject`. The local user must already exist and be active. This release deliberately does not auto-create users from arbitrary valid external tokens. Provisioning requires a controlled administrative process.

**Hardening finding:** the current database key is `auth_subject` alone, while OIDC identity is the pair `(iss, sub)`. The verifier returns the issuer, but the current database lookup does not include it. Before enabling issuer migration or multiple identity providers, add an issuer-aware identity key and a controlled backfill/relink process. Do not silently reinterpret existing subjects during provider changes. See `SECURITY_REVIEW_PHASE_6_1_14.md`.

## Membership discovery

`GET /api/v1/identity/me` verifies the Bearer access token, opens a database transaction, sets `app.auth_subject` transaction-locally, and reads the matching active local user and active tenant memberships through RLS. It returns the local profile and memberships, never the external token. An unknown or disabled local identity receives `403 IDENTITY_NOT_PROVISIONED`; a provisioned user without memberships receives an empty list.

## Tenant-scoped authorization

Protected tenant routes use the shared `withTenantContext` boundary:

1. Verify the Bearer access token.
2. Begin a transaction on one checked-out PostgreSQL connection.
3. Set `app.auth_subject` transaction-locally.
4. Resolve an active local user and active membership in an active tenant.
5. Enforce the backend role/permission matrix.
6. Set `app.tenant_id` transaction-locally only after authorization succeeds.
7. Execute resource operations and append audit events on the same connection.
8. Commit or roll back, then release the connection.

Tenant IDs in route paths are selectors, not authorization credentials. PostgreSQL RLS and composite tenant foreign keys provide additional isolation. Client-supplied tenant IDs, roles or scopes are never trusted as proof of access.

## Implemented API baseline

- `GET /api/v1/identity/me`: active local identity and active tenant memberships.
- Tenant-scoped farm and plot list/create/update/archive operations.
- Planting-cycle, growth-stage, observation and event operations.
- Backend role permission checks and transaction-local tenant context.
- Audit records for tenant mutations.
- Integration coverage for cross-tenant denial, object-level access, role denial and pooled-connection reuse.

## Remaining hardening gates

- Make local identity mapping issuer-aware (`iss + sub`) with a reviewed migration and controlled account relinking.
- Test unknown `kid`, JWKS rotation, unreachable JWKS, malformed tokens, oversized tokens and configuration changes.
- Review JWKS endpoint egress policy and cache invalidation semantics.
- Verify all tenant-owned tables and every CRUD path under the non-owner runtime role, including missing tenant context.
- Add rate limiting and production request tracing/metrics.
- Define account invitation, linking, deprovisioning and session-revocation procedures.
- Complete security review before production exposure.

No merge to `main` or production deployment is authorized by a passing CI run alone.
