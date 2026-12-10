# TSRFarm Web Application Integration Contract

**Phase:** 6.1.7 — Production Application Integration Readiness  
**Status:** Integration contract and readiness audit; no production frontend integration has been performed.  
**Baseline:** PR #14, `feature/phase-6-1-6-browser-sync-ui-e2e`.

## 1. Audit outcome

The repository currently contains:
- `apps/api`: Node.js 22, TypeScript and Fastify API.
- `apps/sync-client`: browser-independent sync modules, IndexedDB persistence, browser controller, accessible DOM sync panel, and a deterministic Playwright Chromium harness.
- PostgreSQL migrations, RLS checks, and API integration tests.

The repository does **not** contain a product web application package, frontend entry point, router, UI framework setup, tenant selector, or configured production OIDC provider. The repository's SAD recommends Next.js + TypeScript as a candidate, but no framework decision is implemented in a web package. Therefore this phase deliberately does not invent a frontend, select an identity vendor, or hard-code an auth SDK.

The existing browser E2E suite validates a test-only fixture API and test identity. It is not evidence of integration with a real identity provider or deployed staging environment.

## 2. Existing backend contract

### Identity bootstrap

`GET /api/v1/identity/me`

- Requires `Authorization: Bearer <access-token>`.
- API verifies JWT signature through configured JWKS, issuer, audience, expiry and supported algorithms.
- Required API configuration: `AUTH_ISSUER`, `AUTH_AUDIENCE`, `AUTH_JWKS_URL`.
- The verified `sub` is mapped to a pre-provisioned active `app_users` record.
- Response contains `data.user` and active `data.memberships[]` with `id`, `tenantId`, `tenantName`, `tenantSlug`, and `role`.
- An unprovisioned identity receives 403; missing/invalid tokens receive 401; missing OIDC configuration receives 503.
- There is no automatic user or tenant provisioning in this flow.

### Tenant-scoped operations

Tenant selection in the browser is a UX choice, not an authorization grant. The backend must revalidate membership and permissions for every tenant-scoped request. The client must never set PostgreSQL context variables or treat a locally stored tenant ID/role as trusted authorization data.

Implemented route families include:
- `/api/v1/tenants/:tenantId/farms`
- `/api/v1/tenants/:tenantId/farms/:farmId/plots`
- cultivation lifecycle routes under the tenant API
- sync bootstrap, batch push, and change-feed pull routes below.

### Offline sync endpoints

- `POST /api/v1/tenants/:tenantId/sync/bootstrap`
- `GET /api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items?after=<cursor>&limit=<limit>`
- `POST /api/v1/tenants/:tenantId/sync/batches`
- `GET /api/v1/tenants/:tenantId/sync/changes?after=<cursor>&limit=<limit>`

Batch push currently accepts `observation.create` operations, with a maximum of 50 operations per request. The client must preserve each `operationId` across retries and treat accepted, rejected, and conflict acknowledgements distinctly. Bootstrap must complete before incremental change-feed pull. The current change-feed contract has created/updated records only; it does not define delete/tombstone semantics.

## 3. Host application responsibilities

The future web application owns:
1. Login, logout, token refresh, and session expiry handling through the selected OIDC provider.
2. Calling `GET /api/v1/identity/me` with the current access token after authentication.
3. Showing only memberships returned by the API as selectable tenants.
4. Revalidating the selected tenant against the latest membership response after account/session changes.
5. Supplying the verified OIDC subject, selected tenant ID, token resolver, and batch transport to the sync controller.
6. Calling `controller.stop()` before logout, account switch, tenant switch, or teardown.
7. Rendering sync states and preserving pending/rejected operation visibility for the user.
8. Defining local-data retention and account-switch behavior. The current sync package does not provide a tenant-data purge or secure logout cleanup contract.
9. Providing API base URL and deployment-specific CORS/CSRF/session configuration without exposing secrets in browser bundles.

The host must not persist access tokens in IndexedDB, the sync outbox, localStorage, or logs. The sync package resolves access tokens at request time.

## 4. Required integration boundary

The existing controller intentionally accepts an application-owned session adapter. The following is a framework-neutral shape; adapt it to the chosen provider only after that provider is selected and reviewed.

```ts
type HostSyncSession = {
  tenantId: string;       // selected from the latest /identity/me memberships
  subjectId: string;      // verified OIDC sub from the active session
  getAccessToken(): Promise<string>; // fresh token at request time
  sendBatch: SyncTransport;          // POST tenant sync/batches
};

const controller = new BrowserSyncController({
  baseUrl: API_BASE_URL,
  getActiveSession: async () => {
    const session = await identityProvider.getCurrentSession();
    if (!session) return null;

    const membership = latestIdentity.memberships.find(
      item => item.tenantId === selectedTenantId
    );
    if (!membership) return null;

    return {
      tenantId: membership.tenantId,
      subjectId: session.verifiedSubject,
      getAccessToken: () => identityProvider.getAccessToken(),
      sendBatch: operations =>
        tenantSyncApi.pushBatch(membership.tenantId, operations)
    };
  },
  onStatus: status => syncUiStore.set(status)
});
```

The example is an interface contract, not a claim that `identityProvider`, `tenantSyncApi`, or `syncUiStore` already exist. In particular, the host must ensure that `verifiedSubject` comes from the authenticated provider session and matches the JWT subject accepted by the API; an email address or editable profile field is not a substitute.

For batch transport, send the device ID and operations in the exact API envelope:
`{ deviceId, operations: [{ operationId, type, payload }] }`.
Map the server's per-operation acknowledgement by `operationId`; never acknowledge an operation based only on HTTP 2xx.

## 5. Required lifecycle

1. User authenticates with the selected OIDC provider.
2. Host obtains a fresh access token and calls `GET /api/v1/identity/me`.
3. Host displays active memberships and requires explicit tenant selection when more than one is available.
4. Host creates the sync controller for the active authenticated context.
5. Host mounts the sync panel in the authenticated application shell.
6. Manual sync, reconnect, and foreground resume invoke a bounded sync run.
7. On tenant/account change, host calls `stop()`, invalidates the old context, fetches identity/memberships again, and only then installs the new context.
8. On logout or session expiry, stop sync and apply the approved local-data retention/cleanup policy.
9. Host unmounts the panel and calls its `dispose()` method during teardown.

The browser lease coordinates tabs within the same origin and tenant/device scope. It is not a server-side distributed lock. Server-side authorization, idempotency, and conflict handling remain mandatory.

## 6. Staging acceptance gates

Do not label the web integration complete until all of the following pass in an isolated staging environment:

- A real OIDC provider is selected, configured, and documented; issuer, audience and JWKS are verified against the API.
- A provisioned test user can authenticate and retrieve only its active memberships.
- An unprovisioned user is denied; expired, wrong-issuer and wrong-audience tokens are rejected.
- Two users with different memberships cannot read or mutate each other's tenant data, including by changing URL tenant IDs.
- Tenant selection is derived from `/identity/me`; stale membership and account-switch cases stop sync.
- Real access tokens are never persisted to IndexedDB, localStorage, logs, telemetry, or test artifacts.
- Bootstrap resumes after interruption; incremental pull starts only after bootstrap completes.
- Outbox retries preserve operation IDs; duplicate retries do not create duplicate observations; payload reuse conflicts are visible.
- A real browser test covers login, tenant selection, farm/plot navigation, offline observation capture, reconnect, two-tab contention, logout, and account/tenant switching.
- CORS, cookie/CSRF policy (if cookies are used), TLS, rate limits, request tracing, monitoring, and backup/restore are reviewed.
- Local data retention, tenant switching, logout cleanup, and shared-device behavior are explicitly approved.

Tests must use dedicated staging identities and a dedicated TSRFarm staging database. Never point staging at unrelated projects or production data.

## 7. Blocking decisions and inputs

The following are intentionally unresolved and must be supplied/approved before provider-specific implementation:
- Web framework and actual frontend repository/package.
- OIDC provider and application client configuration.
- Staging API origin and dedicated staging database reference.
- Tenant-selection UX and behavior for users with zero or multiple memberships.
- Local offline-data retention and cleanup policy on logout, tenant removal, and shared devices.
- Product owner acceptance of the first web workflows and test accounts.

Do not request or commit passwords, client secrets, private keys, or database credentials in GitHub issues/PRs. Configure secrets only through the approved deployment secret manager.

## 8. Exit decision

**Phase 6.1.7 readiness audit: complete. Production application integration: blocked on the inputs in Section 7.**

The correct next implementation step is to create or identify the real web application package and select the OIDC provider. Only then should a provider-specific auth adapter, tenant selector, authenticated app shell, and staging browser E2E suite be implemented.

No database migration, production data write, deployment, or merge to `main` is part of this phase.
