# Phase 6.1.9 — Web Application Foundation

**Status:** Draft implementation; not merged or deployed.
**Branch:** `feature/phase-6-1-9-web-application-foundation`
**Baseline:** Phase 6.1.8 Cloudflare + Supabase target architecture.

## Objective

Create the first real web application package and connect the selected Supabase Auth identity to the existing provider-neutral Fastify API identity contract. The web client must not become an authorization authority.

## Implemented in this slice

- Standalone `apps/web` package using Next.js 15, React 19 and strict TypeScript.
- Supabase SSR client and session-refresh middleware.
- Email/password sign-in and sign-out server actions.
- Server-side access-token handoff to `GET /api/v1/identity/me`.
- Authenticated landing shell.
- Tenant selector populated exclusively from active memberships returned by the API.
- Tenant preference stored in an HttpOnly cookie and revalidated against the latest identity response.
- No service-role key and no browser-exposed API bearer token.
- Dedicated web CI workflow for TypeScript and production build checks.

## Security contract

1. Supabase Auth establishes the external identity; it does not grant a TSRFarm tenant membership.
2. The API remains responsible for JWT verification, local identity mapping, membership checks, role authorization and RLS context.
3. Tenant IDs in the cookie are UI state only. Every tenant API request must still be authorized by the API.
4. Access tokens must not be copied into application props, localStorage, IndexedDB, sync outbox records or logs.
5. Only a dedicated TSRFarm Supabase project may be configured. Never reuse an unrelated application project.
6. The Supabase service-role key must never be supplied to this web package.

## Not included yet

- Real Supabase project provisioning or token-claim verification.
- Farm/plot/cultivation pages and tenant-scoped API navigation.
- Browser sync controller integration and offline observation UI.
- Tenant/account switch cleanup and shared-device retention policy.
- Invitations, self-service onboarding or automatic user provisioning.
- Staging deployment, CORS configuration, rate limiting, monitoring or production observability.

## Acceptance gates

- [ ] Web CI passes TypeScript and production build.
- [ ] Dedicated TSRFarm Supabase Auth project is configured in isolated staging.
- [ ] Real access token has verified issuer, audience, JWKS signature, expiry and subject.
- [ ] Provisioned user can sign in and load only active local memberships.
- [ ] Unprovisioned user is denied with a clear account-provisioning message.
- [ ] Expired, wrong-issuer and wrong-audience tokens are rejected by the API.
- [ ] Changing the selected tenant cookie does not bypass backend membership authorization.
- [ ] No access token appears in localStorage, IndexedDB, browser application state or logs.
- [ ] Logout and account-switch lifecycle stops sync before local data is cleared or retained according to an approved policy.
- [ ] Browser E2E covers login, multi-tenant selection, logout and session expiry.

## Deployment posture

This phase creates application code only. It does not create or modify Supabase projects, apply hosted migrations, configure secrets, deploy Cloudflare resources, merge to `main`, or authorize production use. Keep the PR in Draft until CI and security acceptance gates have evidence.