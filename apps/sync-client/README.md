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
