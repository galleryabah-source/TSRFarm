export type SyncEntityType =
  | "farm"
  | "plot"
  | "planting_cycle"
  | "planting_cycle_event"
  | "observation"
  | "observation_metric";

export type SyncChange = {
  cursor: string;
  entityType: SyncEntityType;
  entityId: string;
  changeType: "created" | "updated";
  payload: Record<string, unknown>;
  createdAt: string;
};

export type ChangeFeedPage = {
  data: SyncChange[];
  nextCursor: string;
  hasMore: boolean;
};

export interface ChangeFeedTransport {
  fetchChanges(tenantId: string, after: string, limit: number): Promise<ChangeFeedPage>;
}

export interface ChangeFeedStore {
  getCursor(tenantId: string): Promise<string>;
  applyPage(tenantId: string, after: string, page: ChangeFeedPage): Promise<void>;
}

export type ChangeFeedCheckpoint = () => Promise<void>;

export class ChangeFeedHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ChangeFeedHttpError";
  }
}

const MAX_CURSOR = 9223372036854775807n;
const DB_NAME = "tsrfarm-offline-sync";
const DB_VERSION = 2;
const META_STORE = "meta";
const ITEMS_STORE = "snapshotItems";
const ENTITY_TYPES = new Set<SyncEntityType>([
  "farm", "plot", "planting_cycle", "planting_cycle_event", "observation", "observation_metric"
]);

function validCursor(value: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= MAX_CURSOR;
}

export function validateChangeFeedPage(after: string, limit: number, page: ChangeFeedPage): void {
  if (!validCursor(after) || !validCursor(page.nextCursor)) {
    throw new Error("Invalid change-feed cursor");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("Change-feed limit must be between 1 and 200");
  }
  if (!Array.isArray(page.data) || page.data.length > limit || typeof page.hasMore !== "boolean") {
    throw new Error("Invalid change-feed page shape");
  }

  let previous = BigInt(after);
  for (const change of page.data) {
    if (!validCursor(change.cursor) || BigInt(change.cursor) <= previous) {
      throw new Error("Change-feed cursors must be strictly increasing and greater than the requested cursor");
    }
    if (!ENTITY_TYPES.has(change.entityType) || !change.entityId ||
        (change.changeType !== "created" && change.changeType !== "updated") ||
        !change.payload || typeof change.payload !== "object" || Array.isArray(change.payload) ||
        typeof change.createdAt !== "string" || Number.isNaN(Date.parse(change.createdAt))) {
      throw new Error("Invalid change-feed item");
    }
    previous = BigInt(change.cursor);
  }

  const expectedNext = page.data.length ? page.data[page.data.length - 1]!.cursor : after;
  if (page.nextCursor !== expectedNext) {
    throw new Error("Change-feed nextCursor does not match the final item");
  }
  if (page.hasMore && page.data.length === 0) {
    throw new Error("An empty change-feed page cannot have more items");
  }
}

export async function pullChangeFeed(
  tenantId: string,
  transport: ChangeFeedTransport,
  store: ChangeFeedStore,
  options: { pageSize?: number; maxPagesPerRun?: number; checkpoint?: ChangeFeedCheckpoint } = {}
): Promise<{ status: "complete" | "paused"; pagesApplied: number; changesApplied: number; cursor: string }> {
  if (!tenantId.trim()) throw new Error("tenantId is required");
  const limit = Math.min(Math.max(options.pageSize ?? 100, 1), 200);
  const maxPages = Math.max(options.maxPagesPerRun ?? 50, 1);
  let cursor = await store.getCursor(tenantId);
  if (!validCursor(cursor)) throw new Error("Stored change-feed cursor is invalid");

  let pagesApplied = 0;
  let changesApplied = 0;
  while (pagesApplied < maxPages) {
    await options.checkpoint?.();
    const page = await transport.fetchChanges(tenantId, cursor, limit);
    await options.checkpoint?.();
    validateChangeFeedPage(cursor, limit, page);
    if (page.data.length === 0) {
      return { status: "complete", pagesApplied, changesApplied, cursor };
    }

    await options.checkpoint?.();
    await store.applyPage(tenantId, cursor, page);
    cursor = page.nextCursor;
    pagesApplied++;
    changesApplied += page.data.length;

    if (!page.hasMore) {
      return { status: "complete", pagesApplied, changesApplied, cursor };
    }
  }
  return { status: "paused", pagesApplied, changesApplied, cursor };
}

export function createHttpChangeFeedTransport(options: {
  baseUrl: string;
  getAccessToken: () => Promise<string>;
  getDeviceCredential: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): ChangeFeedTransport {
  const base = options.baseUrl.replace(/\/+$/, "");
  const fetcher = options.fetchImpl ?? fetch;

  return {
    async fetchChanges(tenantId, after, limit) {
      const token = await options.getAccessToken();
      if (!token) throw new Error("Access token is unavailable");
      const deviceCredential = await options.getDeviceCredential();
      if (!deviceCredential) throw new Error("Enrolled device credential is unavailable");
      const url = base + "/api/v1/tenants/" + encodeURIComponent(tenantId) +
        "/sync/changes?after=" + encodeURIComponent(after) + "&limit=" + limit;
      const response = await fetcher(url, {
        method: "GET",
        headers: { authorization: "Bearer " + token, "x-device-credential": deviceCredential, accept: "application/json" }
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new ChangeFeedHttpError("Change-feed response is not valid JSON", response.status);
      }
      if (!response.ok) {
        const message = body && typeof body === "object" &&
          "error" in body && body.error && typeof body.error === "object" &&
          "message" in body.error && typeof body.error.message === "string"
          ? body.error.message
          : "Change-feed request failed with HTTP " + response.status;
        throw new ChangeFeedHttpError(message, response.status);
      }
      if (!body || typeof body !== "object" || !("data" in body) ||
          !("nextCursor" in body) || !("hasMore" in body)) {
        throw new ChangeFeedHttpError("Invalid change-feed response envelope", response.status);
      }
      return body as ChangeFeedPage;
    }
  };
}

function openSyncDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "operationId" });
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
      if (!db.objectStoreNames.contains(ITEMS_STORE)) {
        db.createObjectStore(ITEMS_STORE, { keyPath: ["tenantId", "entityType", "entityId"] });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Unable to open offline sync database"));
    request.onblocked = () => reject(new Error("Offline sync database upgrade is blocked by another tab"));
  });
}

export class IndexedDbChangeFeedStore implements ChangeFeedStore {
  constructor(private readonly openDb: () => Promise<IDBDatabase> = openSyncDatabase) {}

  async getCursor(tenantId: string): Promise<string> {
    const db = await this.openDb();
    const key = this.cursorKey(tenantId);
    const bootstrapKey = "bootstrapState:" + tenantId;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readwrite");
      const meta = tx.objectStore(META_STORE);
      const cursorRequest = meta.get(key);
      const bootstrapRequest = meta.get(bootstrapKey);
      let cursor: string | undefined;
      let ready = 0;
      let failure: Error | undefined;
      const finish = () => {
        ready++;
        if (ready !== 2) return;
        try {
          if (typeof cursor === "string") return;
          const state = bootstrapRequest.result as { status?: string; cursorWatermark?: string } | undefined;
          if (state?.status !== "complete" || !state.cursorWatermark || !validCursor(state.cursorWatermark)) {
            throw new Error("A completed tenant bootstrap is required before change-feed pull");
          }
          cursor = state.cursorWatermark;
          meta.put(cursor, key);
        } catch (error) {
          failure = error instanceof Error ? error : new Error("Unable to initialize tenant change-feed cursor");
          tx.abort();
        }
      };
      cursorRequest.onsuccess = () => {
        cursor = typeof cursorRequest.result === "string" ? cursorRequest.result : undefined;
        finish();
      };
      bootstrapRequest.onsuccess = finish;
      cursorRequest.onerror = () => {
        failure = cursorRequest.error ?? new Error("Unable to read tenant change-feed cursor");
        tx.abort();
      };
      bootstrapRequest.onerror = () => {
        failure = bootstrapRequest.error ?? new Error("Unable to read tenant bootstrap state");
        tx.abort();
      };
      tx.oncomplete = () => cursor ? resolve(cursor) : reject(failure ?? new Error("Tenant cursor was not initialized"));
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Cursor initialization transaction failed"));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Cursor initialization transaction aborted"));
    });
  }

  async applyPage(tenantId: string, after: string, page: ChangeFeedPage): Promise<void> {
    validateChangeFeedPage(after, 200, page);
    const db = await this.openDb();
    const key = this.cursorKey(tenantId);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([META_STORE, ITEMS_STORE], "readwrite");
      const meta = tx.objectStore(META_STORE);
      const items = tx.objectStore(ITEMS_STORE);
      const getCursor = meta.get(key);
      let failure: Error | undefined;

      getCursor.onsuccess = () => {
        try {
          const current = typeof getCursor.result === "string" ? getCursor.result : "0";
          if (current !== after) throw new Error("Change-feed cursor changed; another sync writer advanced it");
          for (const change of page.data) {
            items.put({
              tenantId,
              entityType: change.entityType,
              entityId: change.entityId,
              cursor: change.cursor,
              changeType: change.changeType,
              payload: change.payload,
              createdAt: change.createdAt
            });
          }
          meta.put(page.nextCursor, key);
        } catch (error) {
          failure = error instanceof Error ? error : new Error("Unable to apply change-feed page");
          tx.abort();
        }
      };
      getCursor.onerror = () => {
        failure = getCursor.error ?? new Error("Unable to read change-feed cursor");
        tx.abort();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Change-feed transaction failed"));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Change-feed transaction aborted"));
    });
  }

  private cursorKey(tenantId: string): string {
    if (!tenantId.trim()) throw new Error("tenantId is required");
    return "lastChangeCursor:" + tenantId;
  }
}
