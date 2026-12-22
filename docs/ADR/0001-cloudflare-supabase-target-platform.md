# ADR 0001 — Cloudflare and Supabase Target Platform

- **Status:** Accepted as the target direction; implementation and deployment remain gated.
- **Date:** 2026-12-10
- **Scope:** Infrastructure direction for TSRFarm web/API, identity, PostgreSQL and media.
- **Supersedes:** The provider-selection item left open by Phase 6.1.7. It does not authorize production provisioning or deployment.

## 1. Context

TSRFarm currently has a provider-neutral OIDC/JWT verifier in its Fastify API, tenant identity bootstrap, PostgreSQL authorization boundaries, and browser offline-sync components. It does not yet have a complete product web application or a production identity-provider configuration.

The intended long-term infrastructure direction is Cloudflare and Supabase. Development must continue without requiring an always-on computer, paid hosting, or production credentials. The architecture must remain portable and must not couple tenant authorization or domain rules to a vendor SDK.

Existing Supabase projects that belong to unrelated applications are out of scope. TSRFarm must use a dedicated Supabase project when a hosted database is eventually provisioned.

## 2. Decision

Adopt the following target responsibilities:

| Concern | Target service | Responsibility |
|---|---|---|
| DNS, TLS edge, WAF and routing | Cloudflare | Public edge, domain routing and edge security |
| Authentication / OIDC issuer | Supabase Auth | Sign-in, sessions, access-token issuance and JWKS |
| Transactional database | Supabase PostgreSQL | Canonical durable application data and RLS |
| Private media storage | Supabase Storage | Farm and observation media, subject to private-bucket policy |
| Application API | Portable Node.js 22 + Fastify | Domain logic, membership authorization, tenant context, audit and sync |
| Browser offline state | IndexedDB | Local outbox, bootstrap snapshot, cursor and sync metadata |

Cloudflare is not treated as a database or identity provider. Supabase is not treated as a replacement for TSRFarm's domain authorization layer.

### 2.1 Identity

Supabase Auth is the target identity provider for the hosted environment. The existing API verifier remains provider-neutral and continues to validate asymmetric JWT signatures, exact issuer, audience, expiry and subject using the configured JWKS endpoint.

The API must continue to map the verified JWT `sub` to a pre-provisioned local `app_users` record. A Supabase Auth account is not, by itself, a TSRFarm tenant membership or permission grant. Membership, role, tenant scope and resource authorization remain in TSRFarm's PostgreSQL model and are rechecked server-side on every tenant-scoped request.

Before staging acceptance, verify the actual Supabase token claims and configure:
- `AUTH_ISSUER`: exact issuer emitted by the dedicated TSRFarm Supabase Auth project.
- `AUTH_AUDIENCE`: exact audience expected by the API and present in the access token.
- `AUTH_JWKS_URL`: trusted JWKS endpoint for that same project.

Do not assume that the default audience, issuer URL, claim shape or signing algorithm is correct without inspecting a real staging token and the provider's current project settings. Never use an ID token as an API access token. Never expose the Supabase service-role key to a browser or ordinary API runtime.

### 2.2 Database

Supabase PostgreSQL is the future hosted canonical database. Existing migrations remain the source of schema changes; do not replace the migration ledger with dashboard-only schema edits.

The API must connect using a dedicated least-privilege runtime database role, not a migration-owner credential and not a Supabase service-role key. Preserve transaction-local `app.auth_subject` and `app.tenant_id` behavior, RLS, composite tenant foreign keys, append-only audit controls and the existing authorization tests.

The dedicated TSRFarm Supabase project must be created and verified before any hosted migration. Do not use the unrelated `galleryabah` or `MTA DETENI` projects. No hosted project reference, password, API key or database credential belongs in Git.

### 2.3 Media

Supabase Storage is the initial target for uploaded farm and observation media. Buckets must be private by default. Access must be authorized through tenant-aware API policy or narrowly scoped, short-lived signed URLs. Object paths are identifiers, not authorization. Upload size, content type, file signature, ownership, retention and deletion behavior require explicit policy before production use.

### 2.4 Cloudflare and API compute

Cloudflare provides the public edge and routing layer. It does not automatically host the current Fastify application. The API remains a portable Node.js service until a separate deployment proof-of-concept demonstrates a supported runtime.

Before selecting the final API hosting mode, evaluate a minimal authenticated Fastify vertical slice against the current Cloudflare runtime capabilities and Supabase PostgreSQL connectivity. Compare:
1. Cloudflare Workers with Node.js compatibility and an approved PostgreSQL connectivity path such as Hyperdrive, if supported for the required driver and workload.
2. A Cloudflare-supported container/runtime option, if available and economically suitable.
3. Supabase Edge Functions only if the required API modules can be ported without duplicating or weakening domain authorization.

No option is approved by this ADR. Do not assume that a Cloudflare Tunnel is a permanent substitute for a reliable application runtime; it is an access/routing mechanism to an origin that must still be online and maintained.

## 3. Local development direction

Local development should be reproducible through documented environment variables and containerized services when the computer is available. A later implementation task may add a local Supabase stack or a lightweight PostgreSQL test stack, plus a mock/test OIDC issuer where appropriate.

The application must not require local Keycloak merely to preserve the existing OIDC contract. Avoid operating two identity providers unless a concrete test requirement justifies it. Local provider emulation must be clearly separated from hosted Supabase Auth configuration.

No local machine specification is required to complete this architecture decision. Docker resource sizing and setup instructions are deferred until the machine is selected.

## 4. Portability and security constraints

- Keep Fastify domain modules independent of Supabase SDK calls.
- Keep SQL migrations PostgreSQL-compatible and version controlled.
- Use Supabase Auth only for authentication; use TSRFarm tables for tenant membership and RBAC.
- Never trust browser-supplied tenant IDs, roles, JWT claims outside the verified token contract, or storage object paths as authorization.
- Never place service-role keys, database passwords, signing secrets or private keys in browser bundles, repository files, CI logs or issue comments.
- Keep access tokens out of IndexedDB, localStorage, sync outbox records and application logs.
- Use TLS for public traffic and private networking for database connectivity where supported.
- Keep staging and production in separate dedicated TSRFarm projects/environments.
- Maintain backup/restore and migration verification before production data is introduced.
- Do not make Cloudflare-specific APIs or Supabase-specific query/storage APIs the only implementation of core business rules.

## 5. Migration sequence

1. **Contract validation:** verify Supabase Auth access-token issuer, audience, JWKS and subject mapping in an isolated test environment.
2. **Identity integration:** connect the provider-neutral API verifier to a dedicated TSRFarm Supabase Auth project; test missing, expired, wrong-issuer, wrong-audience and unprovisioned-subject cases.
3. **Database staging:** provision a dedicated staging project, apply migrations from an empty database, create least-privilege roles and run RLS/tenant-isolation suites.
4. **Media proof:** test private upload/download authorization and tenant boundary enforcement.
5. **API runtime proof:** validate the Fastify API on the chosen Cloudflare-compatible runtime or explicitly document the remaining hosting dependency.
6. **Web integration:** implement the real authenticated web shell, tenant selector and sync controller integration against staging.
7. **Production readiness:** complete security review, restore rehearsal, observability, rate limiting, data retention and explicit owner approval before production deployment.

Each stage requires evidence and must not be treated as complete merely because configuration files or documentation exist.

## 6. Consequences

**Benefits**
- Uses the intended Cloudflare + Supabase ecosystem without a paid self-hosted identity server.
- Retains PostgreSQL as the canonical data store.
- Reuses the current OIDC/JWKS verifier rather than coupling the API to one auth SDK.
- Preserves tenant authorization, RLS and offline-sync semantics inside TSRFarm.
- Defers compute selection until a working proof-of-concept is available.

**Trade-offs and open risks**
- Supabase Auth claims and audience configuration must be verified against the actual project.
- Supabase does not automatically host the existing Fastify API.
- Cloudflare runtime and PostgreSQL connectivity compatibility must be demonstrated.
- A dedicated TSRFarm Supabase project and its operating limits/costs must be reviewed before staging or production.
- Private media authorization and retention still require implementation.

## 7. Explicit non-goals

This ADR does not:
- create or modify any Supabase project;
- connect to or migrate any existing Supabase database;
- create credentials, configure DNS, deploy Cloudflare resources or publish an application;
- authorize production data writes or schema migrations;
- select a final API compute runtime;
- approve a production launch.

## 8. Acceptance gate

This decision is considered implemented only when a dedicated staging environment demonstrates:
- exact issuer/audience/JWKS validation using a real Supabase Auth access token;
- correct mapping of `sub` to a pre-provisioned TSRFarm user;
- tenant membership and RLS isolation across at least two test tenants;
- migration from an empty dedicated staging database;
- private media authorization across tenant boundaries;
- a documented, tested API runtime and database connectivity path;
- browser login, tenant selection, offline capture, retry, sync and logout lifecycle tests.

Until then, this document records the target architecture only. No production deployment, production migration or merge to `main` is authorized.
