# TSRFarm Offline Sync Client

## First-device bootstrap

The browser client stores snapshot pages and bootstrap progress in IndexedDB. It resumes an interrupted session from the last atomically committed page cursor.

```ts
import { createHttpBootstrapTransport, IndexedDbBootstrapStore, runBootstrap } from "./bootstrap.js";

const transport = createHttpBootstrapTransport({
  baseUrl: API_BASE_URL,
  getAccessToken: async () => authSession.getAccessToken()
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
- The final page and `lastChangeCursor` watermark are committed in the same transaction.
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
- Release only deletes the exact owner/fencing-token pair; a stale tab cannot release a successor's lease.
- Call `assertCurrent` before starting sync work and renew during long operations. If it throws or renewal returns `null`, stop processing and do not start further requests or local commits.
- Lease expiry is a recovery mechanism, not a background scheduler. The application owns renewal cadence, tab lifecycle handling, and retry scheduling.

The lease coordinates tabs in the same browser origin and IndexedDB database. It is not a server-side distributed lock and does not replace server idempotency, tenant authorization, or conflict handling.
