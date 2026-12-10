# Phase 6.1.10 — Browser Sync Integration

**Status:** Code complete; CI validation passed; real-provider staging acceptance pending.
**Branch:** `feature/phase-6-1-10-browser-sync-integration`
**Base:** Phase 6.1.9 web application foundation.
**Architecture baseline:** Phase 6.1.8 Cloudflare + Supabase.

## Objective

Connect the existing browser sync runtime to the authenticated Next.js workspace without rebuilding its bootstrap, lease, outbox, or change-feed engines.

## Implemented in this slice

- Supabase browser client using the public anon key only.
- Tenant-scoped sync panel shown only after the server has resolved an active membership and selected tenant.
- BrowserSyncController integration with the current Supabase browser session.
- Fresh access token resolution at request time; no token persistence in IndexedDB or application storage.
- Same-origin Next.js API bridge to the server-configured Fastify API, restricted to the required tenant sync routes (bootstrap session, bootstrap page, batch push, change-feed pull); no browser CORS dependency or public API origin configuration.
- Tenant-scoped batch transport to `POST /api/v1/tenants/:tenantId/sync/batches`.
- Stable device identity is included in the batch body, matching the API contract.
- Session subject and tenant are revalidated at controller checkpoints.
- Sync is stopped on logout/tenant-switch form submission, auth sign-out/account change, page hide, and component unmount.
- Manual foreground sync only; no timer, service worker, or background scheduler.
- Shared offline outbox is now scoped by both tenant ID and device ID. Pending reads and acknowledgement/defer writes are restricted to that scope.
- Existing unscoped legacy outbox rows are quarantined: they are not automatically assigned to a tenant or sent.
- Shared sync-client unit tests are added to the web CI workflow.

## Local data and session policy

1. Stop the active controller before logout or tenant switching.
2. Retain tenant-scoped offline data; do not delete pending operations on logout.
3. Never display or mutate retained tenant data until authentication is restored and the API confirms current membership.
4. Resolve the active tenant from the server-rendered membership list; the cookie is a preference only.
5. Backend tenant authorization and RLS remain mandatory for every request.
6. An account switch, tenant switch, or logout invalidates the controller generation. The next checkpoint prevents subsequent local commits and requests.
7. `stop()` cannot cancel a network request already in flight or reverse a server operation already accepted. Server idempotency remains the recovery mechanism.

## Sync ordering and API contract

- Bootstrap snapshot first.
- Outbox push only after bootstrap is complete.
- Incremental change-feed pull after outbox push.
- A paused bootstrap prevents push and pull.
- The batch request body is `{ deviceId, operations }`; the tenant ID is in the route.
- API acknowledgements are validated before local outbox acknowledgement.
- IndexedDB outbox rows are scoped by tenant/device, snapshot rows by tenant, and change cursors by tenant.
- The same-origin proxy forwards only the Authorization and required request headers; the upstream host is fixed by server-only `TSRFARM_API_URL`.
- API remains the source of truth for JWT verification, tenant membership, role authorization, idempotency, and RLS.

## Not included

- New Supabase project provisioning or hosted configuration.
- Changes to database migrations or production data.
- Offline farm/plot/observation editing UI.
- Local data purge/retention management UI.
- Tombstone/delete synchronization; API currently emits create/update changes only.
- Background sync, service workers, or scheduled retries.
- Staging deployment or production deployment.

## Acceptance gates

- [x] Sync-client TypeScript build and unit tests pass (40 unit tests).
- [x] Web TypeScript and Next.js production build pass with shared sync source imported.
- [x] Dependency audit remains free of moderate/high/critical vulnerabilities (0 findings).
- [x] Browser E2E verifies real IndexedDB outbox isolation across tenants and devices (5 Chromium E2E tests).
- [ ] Real Supabase token issuer, audience, signature, expiry, and subject are verified by the API in isolated staging.
- [x] Existing API/PostgreSQL integration and browser sync contract tests pass. Real Supabase-issued token and provisioned tenant staging validation remains pending.
- [ ] Logout/account switch/tenant switch stop the controller and preserve tenant-scoped pending data.
- [ ] A user without membership cannot read or write another tenant's data.
- [ ] Shared-device local-data visibility and retention policy is approved before adding offline domain screens.

## Deployment posture

This phase changes application source and CI only. No hosted Supabase configuration, migrations, secrets, Cloudflare deployment, production database writes, merge to `main`, or production deployment are authorized by this PR. Keep the PR in Draft until all acceptance gates have evidence.
