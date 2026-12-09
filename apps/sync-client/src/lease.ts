export type SyncLease = {
  tenantId: string;
  deviceId: string;
  ownerId: string;
  fencingToken: string;
  acquiredAt: number;
  renewedAt: number;
  expiresAt: number;
};

export interface SyncLeaseStorage {
  transact<T>(
    key: string,
    update: (current: SyncLease | undefined) => { next?: SyncLease | null; result: T }
  ): Promise<T>;
}

const DB_NAME = "tsrfarm-offline-sync";
const DB_VERSION = 2;
const META_STORE = "meta";
const LEASE_PREFIX = "syncLease:";

function leaseKey(tenantId: string, deviceId: string): string {
  return LEASE_PREFIX + encodeURIComponent(tenantId) + ":" + encodeURIComponent(deviceId);
}

function validateIdentity(tenantId: string, deviceId: string, ownerId: string): void {
  if (!tenantId.trim() || !deviceId.trim() || !ownerId.trim()) {
    throw new Error("tenantId, deviceId and ownerId are required");
  }
}

function validateTime(now: number, ttlMs: number): void {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("now must be a non-negative safe integer");
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 300_000) {
    throw new Error("ttlMs must be between 1000 and 300000");
  }
  if (!Number.isSafeInteger(now + ttlMs)) throw new Error("lease expiry exceeds the safe integer range");
}

function nextFence(current: SyncLease | undefined): string {
  if (!current) return "1";
  if (!/^(0|[1-9][0-9]*)$/.test(current.fencingToken)) {
    throw new Error("Stored sync lease fencing token is invalid");
  }
  return (BigInt(current.fencingToken) + 1n).toString();
}

/**
 * IndexedDB read-modify-write transaction. Readwrite transactions scoped to
 * the same object store are serialized by IndexedDB across same-origin tabs.
 */
export class IndexedDbSyncLeaseStorage implements SyncLeaseStorage {
  constructor(private readonly openDatabase: () => Promise<IDBDatabase> = () => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("outbox")) {
          db.createObjectStore("outbox", { keyPath: "operationId" });
        }
        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
        if (!db.objectStoreNames.contains("snapshotItems")) {
          db.createObjectStore("snapshotItems", { keyPath: ["tenantId", "entityType", "entityId"] });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
      request.onblocked = () => reject(new Error("IndexedDB upgrade is blocked by another open tab"));
    });
  }) {}

  async transact<T>(
    key: string,
    update: (current: SyncLease | undefined) => { next?: SyncLease | null; result: T }
  ): Promise<T> {
    const db = await this.openDatabase();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readwrite");
      const store = tx.objectStore(META_STORE);
      const request = store.get(key);
      let result!: T;
      let callbackError: Error | undefined;

      request.onsuccess = () => {
        try {
          const current = request.result as SyncLease | undefined;
          const outcome = update(current);
          result = outcome.result;
          if (outcome.next === null) store.delete(key);
          else if (outcome.next !== undefined) store.put(outcome.next, key);
        } catch (error) {
          callbackError = error instanceof Error ? error : new Error("Sync lease transaction failed");
          tx.abort();
        }
      };
      request.onerror = () => {
        callbackError = request.error ?? new Error("Unable to read sync lease");
        tx.abort();
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(callbackError ?? tx.error ?? new Error("Sync lease transaction failed"));
      tx.onabort = () => reject(callbackError ?? tx.error ?? new Error("Sync lease transaction aborted"));
    });
  }
}

export class SyncLeaseCoordinator {
  constructor(private readonly storage: SyncLeaseStorage = new IndexedDbSyncLeaseStorage()) {}

  /**
   * Returns null when another unexpired tab owns this tenant/device lease.
   * Re-acquisition by the same owner renews the lease without changing its fence.
   * Taking over an expired lease increments the fencing token.
   */
  async acquire(
    tenantId: string,
    deviceId: string,
    ownerId: string,
    now = Date.now(),
    ttlMs = 30_000
  ): Promise<SyncLease | null> {
    validateIdentity(tenantId, deviceId, ownerId);
    validateTime(now, ttlMs);
    const key = leaseKey(tenantId, deviceId);
    return this.storage.transact(key, current => {
      if (current && current.expiresAt > now) {
        if (current.ownerId !== ownerId) return { result: null };
        const renewed: SyncLease = { ...current, renewedAt: now, expiresAt: now + ttlMs };
        return { next: renewed, result: renewed };
      }
      const lease: SyncLease = {
        tenantId,
        deviceId,
        ownerId,
        fencingToken: nextFence(current),
        acquiredAt: now,
        renewedAt: now,
        expiresAt: now + ttlMs
      };
      return { next: lease, result: lease };
    });
  }

  /** A lease cannot be renewed after expiry or after another owner takes over. */
  async renew(lease: SyncLease, now = Date.now(), ttlMs = 30_000): Promise<SyncLease | null> {
    validateIdentity(lease.tenantId, lease.deviceId, lease.ownerId);
    validateTime(now, ttlMs);
    return this.storage.transact(leaseKey(lease.tenantId, lease.deviceId), current => {
      if (!this.matches(current, lease) || !current || current.expiresAt <= now) {
        return { result: null };
      }
      const renewed: SyncLease = { ...current, renewedAt: now, expiresAt: now + ttlMs };
      return { next: renewed, result: renewed };
    });
  }

  /** Releases only the exact owner/fencing-token pair; stale tabs cannot release a successor's lease. */
  async release(lease: SyncLease): Promise<boolean> {
    validateIdentity(lease.tenantId, lease.deviceId, lease.ownerId);
    return this.storage.transact(leaseKey(lease.tenantId, lease.deviceId), current => {
      if (!this.matches(current, lease) || !current) return { result: false };
      // Keep the expired record as a tombstone so the next owner receives a
      // strictly higher fencing token instead of restarting at token "1".
      return { next: { ...current, expiresAt: 0 }, result: true };
    });
  }

  async isCurrent(lease: SyncLease, now = Date.now()): Promise<boolean> {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("now must be a non-negative safe integer");
    return this.storage.transact(leaseKey(lease.tenantId, lease.deviceId), current => ({
      result: Boolean(this.matches(current, lease) && current && current.expiresAt > now)
    }));
  }

  async assertCurrent(lease: SyncLease, now = Date.now()): Promise<void> {
    if (!(await this.isCurrent(lease, now))) {
      throw new Error("Sync lease is no longer current; stop this sync run");
    }
  }

  private matches(current: SyncLease | undefined, lease: SyncLease): boolean {
    return Boolean(
      current &&
      current.tenantId === lease.tenantId &&
      current.deviceId === lease.deviceId &&
      current.ownerId === lease.ownerId &&
      current.fencingToken === lease.fencingToken
    );
  }
}
