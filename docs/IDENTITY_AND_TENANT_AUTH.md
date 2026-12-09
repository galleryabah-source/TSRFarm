# Identity and Tenant Authentication

**Status:** Phase 3 implementation baseline

## Decision

TSRFarm uses a provider-neutral OpenID Connect (OIDC) / JWT trust boundary. Supabase Auth is a compatible identity provider, not a hard dependency of the domain or tenant authorization model. The API validates access tokens using asymmetric JWKS keys.

## Token validation contract

The API requires `AUTH_ISSUER`, `AUTH_AUDIENCE` and `AUTH_JWKS_URL`. The verifier permits ES256, RS256 and EdDSA only, and validates signature, issuer, audience, expiry and subject. JWKS are fetched remotely and cached. Production must use HTTPS and a provider-controlled JWKS endpoint. Local HTTP is permitted only for loopback development. Never accept issuer, audience or JWKS URL from an API request.

A provider's ID token must not be substituted for an access token unless its contract explicitly defines it as an API access token. Use exact issuer/audience values from provider configuration.

## Local identity mapping

The external JWT `sub` is mapped to `app_users.auth_subject`. The local user must already exist and be active. This release deliberately does not auto-create users from arbitrary valid external tokens. Provisioning requires a controlled administrative process.

## Membership discovery

`GET /api/v1/identity/me` verifies the Bearer access token, opens a database transaction, sets `app.auth_subject` transaction-locally, and reads the matching active local user and active tenant memberships through RLS. It returns the local profile and memberships, never the external token. An unknown or disabled local identity receives `403 IDENTITY_NOT_PROVISIONED`; a provisioned user without memberships receives an empty list.

## Not yet implemented

- Tenant selection and tenant-scoped request context.
- Role/permission matrix and farm/plot resource scopes.
- User invitation, account linking and privileged provisioning.
- Farm/plot CRUD.
- Session revocation beyond provider token validity/revocation contract.
- Rate limiting, audit event policy and production observability.

These controls are release gates before tenant-owned write endpoints are enabled. Never trust client-supplied tenant IDs, roles or scopes.
