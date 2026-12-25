# TSRFarm Offline Sync Client

## First-device bootstrap

The browser client stores snapshot pages and bootstrap progress in IndexedDB. It resumes an interrupted session from the last atomically committed page cursor.

```ts
import { createHttpBootstrapTransport, IndexedDbBootstrapStore, runBootstrap } from "./bootstrap.js";

const transport = createHttpBootstrapTransport({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => authSession.getAccessToken(),
  getDeviceCredential: async () => deviceCredentialStore.get(activeTenantId)
});
const store = new IndexedDbBootstrapStore();
const result = await runBootstrap(activeTenantId, transport, store, {
  pageSize: 200,
  maxPagesPerRun: 20
});
if (result.status === "paused") {
  // Schedule another foreground/background invocation when appropriate.
}
if (result.status === "complete") {
  // The live change cursor is now initialized to result.cursorWatermark.
  const snapshot = await store.readSnapshot(activeTenantId);
}
```

Rules:
- Do not start incremental change-feed application while bootstrap is paused.
- A snapshot page and its next page cursor are committed in one IndexedDB transaction.
- The final page and tenant-scoped `lastChangeCursor:<tenantId>` watermark are committed in the same transaction.
- On network failure, call `runBootstrap` again; it resumes the persisted session.
- If the server session expires (404/410), the client discards the incomplete local snapshot and starts a new session.
- The client caps each page at 200 items and defaults to at most 50 pages per invocation.
- Authentication tokens are requested at request time and are not persisted by this module.

The app remains responsible for scheduling another invocation when a run returns `paused`, and for applying incremental changes after bootstrap reports `complete`.

## Multi-tab sync lease

Use one lease coordinator per browser origin. A lease is scoped to a tenant and device, so tabs working on different tenants or devices do not block one another. Generate a unique `ownerId` for each live tab; do not reuse the same owner ID across tabs.

```ts
import { SyncLeaseCoordinator } from "./lease.js";

const leases = new SyncLeaseCoordinator();
const ownerId = crypto.randomUUID(); // once per tab lifetime

const lease = await leases.acquire(activeTenantId, deviceId, ownerId, Date.now(), 30_000);
if (!lease) {
  // Another tab currently owns this tenant/device sync lease.
  return;
}

try {
  await leases.assertCurrent(lease);
  // Only now start this tab's sync work (outbox push / change-feed pull).
  // Renew before the lease expires and between long-running sync steps.
  const renewed = await leases.renew(lease, Date.now(), 30_000);
  if (!renewed) throw new Error("Sync lease was lost; stop this sync run.");
  // Continue using the renewed lease handle.
} finally {
  await leases.release(lease);
}
```

Lease contract:
- IndexedDB read-modify-write transactions serialize acquisition across same-origin tabs.
- Only one unexpired owner can hold a lease for a given tenant/device pair.
- Re-acquiring as the same owner renews expiry without changing the fencing token.
- Taking over an expired lease increments its monotonically increasing fencing token.
- Renewal requires the exact owner and fencing token and is rejected after expiry.
- Release expires only the exact owner/fencing-token pair and preserves its fencing-token tombstone; a stale tab cannot release a successor's lease.
- Call `assertCurrent` before starting sync work and renew during long operations. If it throws or renewal returns `null`, stop processing and do not start further requests or local commits.
- Lease expiry is a recovery mechanism, not a background scheduler. The application owns renewal cadence, tab lifecycle handling, and retry scheduling.

The lease coordinates tabs in the same browser origin and IndexedDB database. It is not a server-side distributed lock and does not replace server idempotency, tenant authorization, or conflict handling.

## Lease-guarded sync runtime

Use the runtime orchestrator as the single entry point for bootstrap, outbox push, and change-feed pull. It acquires one tenant/device lease, renews it at phase boundaries, stops later phases if ownership is lost, and releases the latest lease handle in `finally`.

```ts
import { runSyncRuntime } from "./runtime.js";
import { runBootstrap, createHttpBootstrapTransport, IndexedDbBootstrapStore } from "./bootstrap.js";
import { flushOutbox } from "./outbox.js";
import { createHttpChangeFeedTransport, IndexedDbChangeFeedStore, pullChangeFeed } from "./change-feed.js";

const changeFeedTransport = createHttpChangeFeedTransport({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => authSession.getAccessToken(),
  getDeviceCredential: async () => deviceCredentialStore.get(activeTenantId)
});
const changeFeedStore = new IndexedDbChangeFeedStore();

const result = await runSyncRuntime({
  tenantId: activeTenantId,
  deviceId,
  ownerId: crypto.randomUUID(), // unique for this tab lifetime
  bootstrap: async ({ checkpoint }) => {
    const bootstrap = await runBootstrap(
      activeTenantId,
      bootstrapTransport,
      bootstrapStore,
      { pageSize: 200, maxPagesPerRun: 20, checkpoint }
    );
    return { status: bootstrap.status };
  },
  push: async ({ checkpoint }) => {
    await flushOutbox(outbox, sendBatch, Date.now(), 25, checkpoint);
  },
  pull: async ({ checkpoint }) => {
    await pullChangeFeed(activeTenantId, changeFeedTransport, changeFeedStore, {
      pageSize: 100, maxPagesPerRun: 20, checkpoint
    });
  }
});

if (result.status === "busy") {
  // Another tab owns this tenant/device sync run.
}
if (result.status === "paused") {
  // Bootstrap has more pages. Schedule another foreground invocation.
}
```

Runtime rules:
- Execution order is bootstrap, then outbox push, then change-feed pull.
- A paused bootstrap is a hard gate: push and pull do not run until a later invocation completes bootstrap.
- The outbox accepts an optional checkpoint callback. It checks ownership before sending and before each local acknowledgement/defer write.
- Bootstrap accepts an optional checkpoint callback. It checks ownership before session/page requests and before applying a snapshot page.
- Pull implementations must call the supplied checkpoint before each request and before every local page/cursor commit. Persist each page and its cursor atomically.
- Long-running callbacks must checkpoint internally; phase-boundary checks alone cannot interrupt an already-running request or callback.
- If a checkpoint fails, the runtime throws `SyncLeaseLostError`, skips later phases, and attempts owner-safe release. Do not swallow this error or continue local writes.
- A server may already have processed a request when a browser lease expires. Server authorization, idempotency receipts, and conflict handling remain mandatory; the browser lease is not a server-side fencing lock.
- The runtime does not schedule background work or cancel in-flight fetches. The application owns visibility handling, retry scheduling, and UI status.

## Incremental change-feed pull

The change-feed client consumes `GET /api/v1/tenants/:tenantId/sync/changes?after=<cursor>&limit=<limit>`. It validates the response envelope, entity type, change type, payload shape, signed-bigint cursor range, strict cursor ordering, and the `nextCursor` contract before applying a page.

```ts
import {
  createHttpChangeFeedTransport,
  IndexedDbChangeFeedStore,
  pullChangeFeed
} from "./change-feed.js";

const transport = createHttpChangeFeedTransport({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => authSession.getAccessToken(),
  getDeviceCredential: async () => deviceCredentialStore.get(activeTenantId)
});
const store = new IndexedDbChangeFeedStore();
const result = await pullChangeFeed(activeTenantId, transport, store, {
  pageSize: 100,
  maxPagesPerRun: 20,
});
```

Change-feed rules:
- The cursor is tenant-scoped in IndexedDB as `lastChangeCursor:<tenantId>`; tenants never share a pull position. The store refuses incremental pull until the tenant bootstrap is complete, and initializes a missing cursor from that tenant snapshot watermark.
- Every page is applied in one readwrite transaction spanning `snapshotItems` and `meta`. Entity upserts and the next cursor either both commit or both roll back.
- A page is applied only when the stored cursor still equals the requested `after` cursor. A stale concurrent writer fails closed.
- Cursors must be decimal strings in PostgreSQL signed-bigint range and strictly increase within each page. The page's `nextCursor` must equal its final item cursor; empty pages must preserve the cursor.
- The API currently emits created/updated records. No delete/tombstone change type is defined by the server contract, so this client does not infer deletions.
- The client preserves the server payload as received. Application/domain repositories remain responsible for mapping database-shaped payload fields into UI models.
- A run is bounded by `maxPagesPerRun`; `paused` means invoke again from the last committed cursor.
- HTTP 401/403 and other non-success responses are surfaced; the client does not silently advance the cursor.
- Checkpoints occur before each request, after the response, and immediately before the atomic local apply. If the lease is lost after the response, that page is not committed.


## Browser application controller

The browser-facing composition root connects the existing bootstrap, outbox, change-feed, and lease runtime. The repository currently contains the API and sync-client packages but no separate browser UI application; this controller is the integration boundary for the future web app.

The host application owns authentication, active-tenant selection, enrolled-device credential storage, and the HTTP batch sender. The controller owns a stable browser-installation ID in IndexedDB for local lease/outbox isolation, a unique owner ID per controller/tab, the IndexedDB stores, and lease-guarded orchestration. Server device identity is established separately by an enrolled credential.

```ts
import { BrowserSyncController } from "./browser-controller.js";

const sync = new BrowserSyncController({
  baseUrl: API_BASE_URL,
  getActiveSession: async () => {
    const session = await auth.currentSession();
    if (!session || !activeTenantId) return null;
    return {
      tenantId: activeTenantId,
      subjectId: session.user.sub, // verified OIDC subject from the active session
      getAccessToken: () => session.getAccessToken(),
      getDeviceCredential: () => deviceCredentialStore.get(activeTenantId),
      sendBatch: (operations, deviceCredential) => syncApi.pushBatch(activeTenantId, deviceCredential, operations)
    };
  },
  onStatus: status => syncStatusStore.set(status)
});

// Call from an explicit foreground action or the app's online/resume lifecycle.
const result = await sync.runOnce();

// On sign-out or tenant switch, invalidate the current run before changing context.
sync.stop();
```

Controller contract:
- The host session is resolved before a run and revalidated at every lease checkpoint by both tenant ID and verified OIDC subject. Sign-out, account switch (even within the same tenant), or tenant change stops later phases and local commits.
- Access tokens are resolved at request time. The controller never writes tokens to IndexedDB.
- The browser-installation ID is local-only: it scopes the IndexedDB outbox and lease across tabs. It is not an authenticated server device identity and is never sent as proof of device identity. The controller owner ID is unique per tab lifetime.
- The host supplies `getDeviceCredential()` from its protected credential store. The controller does not persist or log the credential. For browsers, keep it memory-only unless the application implements a reviewed secure-storage strategy and XSS protections; signing out or revoking the device must clear it.
- The order remains bootstrap, outbox push, then change-feed pull. A paused bootstrap prevents push and pull.
- Status callbacks expose idle, running, offline, session-required, busy, paused, complete, session-changed, and error states. A throwing UI observer cannot break sync.
- `stop()` invalidates the active run at its next checkpoint. It cannot cancel an already in-flight HTTP request or undo a server operation already accepted.
- The host application must call `runOnce()` when appropriate (for example after reconnect, app resume, or a user action). This package does not install timers, service workers, or global event listeners.
- The application supplies `sendBatch` because its authentication/client stack is application-specific. It must call the tenant-scoped sync batch endpoint, send the enrolled secret in `X-Device-Credential`, omit `deviceId` from the JSON body, and must not silently change tenant context. The built-in bootstrap and change-feed HTTP transports also send the same device credential on every request; revoked devices therefore lose both push and pull access.
- The API currently provides no delete/tombstone semantics. The controller does not infer deletions or perform domain/UI payload mapping.

This is an application integration layer, not a finished browser UI. A frontend still needs to mount the controller, present its status, connect its real authentication and tenant context, and run browser-level end-to-end tests against IndexedDB and the API.


### Device enrollment and credential transport

1. A tenant owner/admin registers a device with `POST /api/v1/tenants/:tenantId/sync/devices`. The API returns a 10-minute, single-use enrollment code once.
2. The owner/admin activates the pending device with `POST /api/v1/tenants/:tenantId/sync/devices/:deviceId/activate`. If the 10-minute code expires, issue a replacement using `POST .../:deviceId/enrollment/reissue`. The API returns `credentialId.secret` once; keep it outside logs, URLs, and IndexedDB outbox records.
3. The host's `getDeviceCredential()` returns that credential from its approved protected store. Every built-in bootstrap, change-feed, and batch request sends `X-Device-Credential: credentialId.secret`; the batch sender sends only `operations` in the JSON body.
4. Owner/admin can rotate credentials with `POST .../credentials/rotate`, change assignment with `PATCH .../assignment`, and revoke a device with `POST .../revoke`. Rotation invalidates the prior credential atomically; revocation disables the device and all active credentials.
5. ESP32 enrollment activation is intentionally blocked until a separate machine-authentication flow is designed and reviewed.

## Browser sync status panel

The sync client includes a small accessible DOM panel for foreground browser applications. It exposes a manual sync action, an ARIA live status region, and reconnect/resume hooks. The host app still supplies the authenticated session, active tenant, enrolled-device credential store, and batch sender.

```ts
import { BrowserSyncController } from "./browser-controller.js";
import { mountBrowserSyncPanel } from "./sync-panel.js";

const mounted = mountBrowserSyncPanel(document.querySelector("#sync-root")!, onStatus =>
  new BrowserSyncController({
    baseUrl: API_BASE_URL,
    getActiveSession: async () => {
      const session = await auth.currentSession();
      if (!session || !activeTenantId) return null;
      return {
        tenantId: activeTenantId,
        subjectId: session.user.sub,
        getAccessToken: () => session.getAccessToken(),
        getDeviceCredential: () => deviceCredentialStore.get(activeTenantId),
        sendBatch: (operations, deviceCredential) => syncApi.pushBatch(activeTenantId, deviceCredential, operations)
      };
    },
    onStatus
  })
);

// Before switching account/tenant, call mounted.controller.stop().
// When the owning UI unmounts:
mounted.dispose();
```

The panel reacts to browser online/offline and visible-document lifecycle events. It does not install a timer or service worker. Reconnection and foreground resume invoke one bounded sync run; a paused run can be invoked again. The UI observer is isolated from sync execution so presentation errors cannot break persistence.

## Chromium browser end-to-end verification

Run the real-browser test suite from this package:

```sh
npm install --no-package-lock --ignore-scripts
npx playwright install chromium
npm run test:e2e
```

The Playwright harness serves the compiled browser modules and a deterministic local HTTP API fixture. Chromium uses real IndexedDB, not an in-memory mock. Coverage includes:
- Accessible status panel and complete bootstrap → outbox → change-feed orchestration.
- Persistent device identity shared by two tabs.
- Tenant/device lease contention and recovery after the first tab releases its lease.
- Offline status and automatic foreground recovery after reconnect.
- Independent bootstrap/cursor state for two tenants.
- Assertion that access tokens are not persisted in IndexedDB.

The harness uses a fixed test-only OIDC subject and token. It does not connect to a production API or database. It validates the browser storage and orchestration contract; it does not replace an application-level test using the deployed identity provider, real tenant selection, and real UI.

The GitHub Actions API workflow runs this suite in Chromium using the browser-sync-e2e job.

## Offline GIS boundary mutations

Plot-boundary edits use a dedicated tenant/device-scoped IndexedDB queue and are flushed in the existing lease-guarded push phase. The queue does **not** add a second server write endpoint: each command is sent to the canonical `PATCH /api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId` contract with `expectedBoundaryRevision` and the stable `clientMutationId`.

- Local edits retain the base geometry, proposed geometry, farm/plot identity, and expected server revision.
- A transport failure returns the command to `pending` with bounded exponential backoff.
- HTTP 401, 408, 429, and 5xx responses are treated as temporary; HTTP 403 and other non-retryable 4xx responses are terminal `rejected` acknowledgements and are not retried.
- A successful PATCH marks the command `accepted`; the server's mutation receipt makes a retry safe if the original response was lost.
- A stale revision becomes `conflict_review` and retains both local and latest server geometry. No automatic last-write-wins merge is performed.
- A conflict resolution must create a new operation ID against the latest server revision; the original command remains available for review.
- Access tokens are resolved for each request and are never written to IndexedDB. Tenant and device scope are injected from the authenticated browser session.

The web GIS currently queues edits when the browser is offline or the fetch layer reports a network failure. The next foreground sync invocation delivers them; this package does not run a background timer or service worker.

The farm workspace surfaces device-local boundary queue totals (pending/inflight, conflict review, and rejected) and refreshes them after a local edit, foreground focus, or completed sync. These indicators are scoped to the active tenant and browser device; they do not imply that a local edit has been committed to the server.
