import {
  createHttpBootstrapTransport,
  IndexedDbBootstrapStore,
  runBootstrap,
  type BootstrapStore,
  type BootstrapTransport
} from "./bootstrap.js";
import {
  createHttpChangeFeedTransport,
  IndexedDbChangeFeedStore,
  pullChangeFeed,
  type ChangeFeedStore,
  type ChangeFeedTransport
} from "./change-feed.js";
import { IndexedDbOutbox, flushOutbox, openSyncDatabase, META_STORE, type OfflineOutbox, type SyncTransport } from "./outbox.js";
import { IndexedDbSyncLeaseStorage, SyncLeaseCoordinator, type SyncLeaseStorage } from "./lease.js";
import { runSyncRuntime, type SyncRuntimeResult } from "./runtime.js";
import { IndexedDbBoundaryConflictStore, type BoundaryConflictStore } from "./boundary-conflict-store.js";
import { applyBoundaryAcknowledgement, type BoundaryAcknowledgement, type BoundaryMutation } from "./boundary-conflicts.js";
import { createHttpBoundaryMutationTransport, flushBoundaryMutations } from "./boundary-sync.js";

export type BrowserSyncSession = {
  tenantId: string;
  /** Verified OIDC subject for the active account; detects account changes within one tenant. */
  subjectId: string;
  /** Resolve a fresh access token for each HTTP request. Never persist this value. */
  getAccessToken(): Promise<string>;
  /** Resolve the enrolled device secret from host-managed secure storage; never log or persist it in the sync controller. */
  getDeviceCredential(): Promise<string>;
  /** Application-owned transport sends the credential in X-Device-Credential, never in the JSON body or URL. */
  sendBatch: (operations: Parameters<SyncTransport>[0], deviceCredential: string) => ReturnType<SyncTransport>;
};

export type BrowserSyncStatus =
  | { status: "idle" }
  | { status: "offline" }
  | { status: "session-required" }
  | { status: "running"; tenantId: string; deviceId: string }
  | { status: "busy"; tenantId: string; deviceId: string }
  | { status: "paused"; tenantId: string; deviceId: string; completedSteps: string[] }
  | { status: "complete"; tenantId: string; deviceId: string; completedSteps: string[] }
  | { status: "session-changed"; tenantId: string }
  | { status: "error"; tenantId?: string; message: string };

export type BrowserSyncResult =
  | { status: "offline" | "session-required" }
  | { status: "busy"; tenantId: string; deviceId: string }
  | { status: "paused" | "complete"; tenantId: string; deviceId: string; completedSteps: string[] }
  | { status: "session-changed"; tenantId: string }
  | { status: "error"; tenantId?: string; message: string };

export interface DeviceIdentityStore {
  getOrCreate(): Promise<string>;
}

export class BrowserSyncSessionChangedError extends Error {
  constructor() {
    super("The active session or tenant changed during sync; stop this run");
    this.name = "BrowserSyncSessionChangedError";
  }
}

const DEVICE_ID_KEY = "deviceIdentity:v1";

function randomId(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("crypto.randomUUID is required to create a browser sync identity");
  }
  return globalThis.crypto.randomUUID();
}

const openDeviceDatabase = openSyncDatabase;

/** A stable browser-installation identity shared by tabs in the same origin. */
export class IndexedDbDeviceIdentityStore implements DeviceIdentityStore {
  constructor(
    private readonly openDb: () => Promise<IDBDatabase> = openDeviceDatabase,
    private readonly createId: () => string = randomId
  ) {}

  async getOrCreate(): Promise<string> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readwrite");
      const store = tx.objectStore(META_STORE);
      const request = store.get(DEVICE_ID_KEY);
      let deviceId: string;
      let failure: Error | undefined;

      request.onsuccess = () => {
        try {
          const existing = request.result;
          if (typeof existing === "string" && existing.trim()) {
            deviceId = existing;
            return;
          }
          deviceId = this.createId();
          if (!deviceId.trim()) throw new Error("Device identity generator returned an empty value");
          store.put(deviceId, DEVICE_ID_KEY);
        } catch (error) {
          failure = error instanceof Error ? error : new Error("Unable to create browser device identity");
          tx.abort();
        }
      };
      request.onerror = () => {
        failure = request.error ?? new Error("Unable to read browser device identity");
        tx.abort();
      };
      tx.oncomplete = () => deviceId ? resolve(deviceId) : reject(failure ?? new Error("Device identity was not committed"));
      tx.onerror = () => reject(failure ?? tx.error ?? new Error("Device identity transaction failed"));
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Device identity transaction aborted"));
    });
  }
}

export type BrowserSyncDependencies = {
  deviceIdentityStore?: DeviceIdentityStore;
  leaseStorage?: SyncLeaseStorage;
  coordinator?: SyncLeaseCoordinator;
  bootstrapTransport?: BootstrapTransport;
  bootstrapStore?: BootstrapStore;
  outbox?: OfflineOutbox;
  changeFeedTransport?: ChangeFeedTransport;
  changeFeedStore?: ChangeFeedStore;
  boundaryConflictStore?: BoundaryConflictStore;
};

export type BrowserSyncControllerOptions = {
  baseUrl: string;
  getActiveSession(): Promise<BrowserSyncSession | null>;
  onStatus?(status: BrowserSyncStatus): void;
  isOnline?(): boolean;
  fetchImpl?: typeof fetch;
  ownerId?: string;
  ttlMs?: number;
  bootstrapPageSize?: number;
  bootstrapMaxPagesPerRun?: number;
  pushBatchSize?: number;
  boundaryBatchSize?: number;
  changePageSize?: number;
  changeMaxPagesPerRun?: number;
  now?: () => number;
  dependencies?: BrowserSyncDependencies;
};

function notify(listener: BrowserSyncControllerOptions["onStatus"], status: BrowserSyncStatus): void {
  try {
    listener?.(status);
  } catch {
    // A presentation observer must not break data synchronization.
  }
}

function online(): boolean {
  return typeof window === "undefined" || typeof navigator === "undefined" || navigator.onLine;
}

/**
 * Browser-facing composition root for bootstrap -> observation/boundary push -> change-feed pull.
 *
 * The host application supplies its authenticated session and batch sender. The
 * controller owns stable device identity, per-tab ownership, IndexedDB stores,
 * lease-guarded execution, and lifecycle/status reporting. It intentionally does
 * not install timers, service workers, or global online/visibility listeners.
 */
export class BrowserSyncController {
  private readonly ownerId: string;
  private running = false;
  private generation = 0;
  private readonly dependencies: BrowserSyncDependencies;

  constructor(private readonly options: BrowserSyncControllerOptions) {
    if (!options.baseUrl.trim()) throw new Error("baseUrl is required");
    this.ownerId = options.ownerId ?? randomId();
    if (!this.ownerId.trim()) throw new Error("ownerId is required");
    this.dependencies = options.dependencies ?? {};
  }

  /** Invalidate checkpoints for the current run, e.g. on sign-out or tenant switch. */
  stop(): void {
    this.generation++;
    notify(this.options.onStatus, { status: "idle" });
  }

  /** Resolve the durable boundary conflict store for the currently authenticated tenant/device. */
  async getBoundaryConflictStore(): Promise<BoundaryConflictStore> {
    const session = await this.options.getActiveSession();
    if (!session || !session.tenantId.trim() || !session.subjectId.trim()) {
      throw new Error("An authenticated tenant session is required for boundary conflict storage");
    }
    const deviceIdentityStore = this.dependencies.deviceIdentityStore ?? new IndexedDbDeviceIdentityStore();
    const deviceId = await deviceIdentityStore.getOrCreate();
    if (!deviceId.trim()) throw new Error("Device identity is unavailable");
    return this.dependencies.boundaryConflictStore ??
      new IndexedDbBoundaryConflictStore(session.tenantId, deviceId);
  }

  /** Persist a server acknowledgement without losing the original local geometry. */
  async persistBoundaryAcknowledgement(
    operationId: string,
    acknowledgement: BoundaryAcknowledgement
  ): Promise<BoundaryMutation> {
    if (acknowledgement.operationId !== operationId) {
      throw new Error("Boundary acknowledgement operation ID mismatch");
    }
    const store = await this.getBoundaryConflictStore();
    const existing = await store.get(operationId);
    if (!existing) throw new Error("Boundary mutation was not found in the active tenant/device queue");
    const updated = applyBoundaryAcknowledgement(existing, acknowledgement);
    await store.save(updated);
    return updated;
  }

  async runOnce(): Promise<BrowserSyncResult> {
    if (this.running) return { status: "error", message: "A sync run is already active in this tab" };
    if (!(this.options.isOnline?.() ?? online())) {
      notify(this.options.onStatus, { status: "offline" });
      return { status: "offline" };
    }

    // Acquire the in-tab guard before awaiting auth so two callers cannot race.
    this.running = true;
    const generation = this.generation;
    let initialSession: BrowserSyncSession | null;
    try {
      initialSession = await this.options.getActiveSession();
    } catch (error) {
      this.running = false;
      const message = error instanceof Error ? error.message : "Unable to resolve active browser session";
      notify(this.options.onStatus, { status: "error", message });
      return { status: "error", message };
    }
    if (!initialSession || !initialSession.tenantId.trim() || !initialSession.subjectId.trim()) {
      this.running = false;
      notify(this.options.onStatus, { status: "session-required" });
      return { status: "session-required" };
    }

    const tenantId = initialSession.tenantId;
    const subjectId = initialSession.subjectId;
    if (generation !== this.generation) {
      this.running = false;
      notify(this.options.onStatus, { status: "session-changed", tenantId });
      return { status: "session-changed", tenantId };
    }
    let deviceId = "";

    try {
      const identityStore = this.dependencies.deviceIdentityStore ?? new IndexedDbDeviceIdentityStore();
      deviceId = await identityStore.getOrCreate();
      if (!deviceId.trim()) throw new Error("Device identity is unavailable");
      notify(this.options.onStatus, { status: "running", tenantId, deviceId });

      const getCurrentSession = async (): Promise<BrowserSyncSession> => {
        if (generation !== this.generation) throw new BrowserSyncSessionChangedError();
        const session = await this.options.getActiveSession();
        if (!session || session.tenantId !== tenantId || session.subjectId !== subjectId) throw new BrowserSyncSessionChangedError();
        return session;
      };

      const getAccessToken = async (): Promise<string> => {
        const session = await getCurrentSession();
        const token = await session.getAccessToken();
        if (!token) throw new Error("Access token is unavailable");
        return token;
      };
      const getDeviceCredential = async (): Promise<string> => {
        const session = await getCurrentSession();
        const credential = await session.getDeviceCredential();
        if (!credential) throw new Error("Enrolled device credential is unavailable");
        return credential;
      };

      const bootstrapTransport = this.dependencies.bootstrapTransport ?? createHttpBootstrapTransport({
        baseUrl: this.options.baseUrl,
        getAccessToken,
        getDeviceCredential,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
      });
      const bootstrapStore = this.dependencies.bootstrapStore ?? new IndexedDbBootstrapStore();
      const outbox = this.dependencies.outbox ?? new IndexedDbOutbox(deviceId, tenantId);
      const changeFeedTransport = this.dependencies.changeFeedTransport ?? createHttpChangeFeedTransport({
        baseUrl: this.options.baseUrl,
        getAccessToken,
        getDeviceCredential,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
      });
      const changeFeedStore = this.dependencies.changeFeedStore ?? new IndexedDbChangeFeedStore();
      const coordinator = this.dependencies.coordinator ??
        new SyncLeaseCoordinator(this.dependencies.leaseStorage ?? new IndexedDbSyncLeaseStorage());

      const result: SyncRuntimeResult = await runSyncRuntime({
        tenantId,
        deviceId,
        ownerId: this.ownerId,
        coordinator,
        ...(this.options.ttlMs !== undefined ? { ttlMs: this.options.ttlMs } : {}),
        ...(this.options.now ? { now: this.options.now } : {}),
        bootstrap: async ({ checkpoint }) => {
          await this.assertSession(tenantId, subjectId, generation);
          const bootstrap = await runBootstrap(tenantId, bootstrapTransport, bootstrapStore, {
            pageSize: this.options.bootstrapPageSize ?? 200,
            maxPagesPerRun: this.options.bootstrapMaxPagesPerRun ?? 20,
            checkpoint: async () => {
              await checkpoint();
              await this.assertSession(tenantId, subjectId, generation);
            }
          });
          return { status: bootstrap.status };
        },
        push: async ({ checkpoint }) => {
          await this.assertSession(tenantId, subjectId, generation);
          const checkpointSync = async () => {
            await checkpoint();
            await this.assertSession(tenantId, subjectId, generation);
          };
          const syncNow = (this.options.now ?? Date.now)();
          await flushOutbox(
            outbox,
            async operations => {
              const session = await getCurrentSession();
              const deviceCredential = await getDeviceCredential();
              return session.sendBatch(operations, deviceCredential);
            },
            syncNow,
            this.options.pushBatchSize ?? 25,
            checkpointSync
          );
          const boundaryStore = this.dependencies.boundaryConflictStore ??
            new IndexedDbBoundaryConflictStore(tenantId, deviceId);
          const boundaryTransport = createHttpBoundaryMutationTransport({
            baseUrl: this.options.baseUrl,
            tenantId,
            getAccessToken,
            ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
          });
          await flushBoundaryMutations(
            boundaryStore,
            boundaryTransport,
            syncNow,
            this.options.boundaryBatchSize ?? 10,
            checkpointSync
          );
        },
        pull: async ({ checkpoint }) => {
          await this.assertSession(tenantId, subjectId, generation);
          await pullChangeFeed(tenantId, changeFeedTransport, changeFeedStore, {
            pageSize: this.options.changePageSize ?? 100,
            maxPagesPerRun: this.options.changeMaxPagesPerRun ?? 20,
            checkpoint: async () => {
              await checkpoint();
              await this.assertSession(tenantId, subjectId, generation);
            }
          });
        }
      });

      if (result.status === "busy") {
        notify(this.options.onStatus, { status: "busy", tenantId, deviceId });
        return { status: "busy", tenantId, deviceId };
      }
      if (result.status === "paused") {
        notify(this.options.onStatus, { status: "paused", tenantId, deviceId, completedSteps: result.completedSteps });
        return { status: "paused", tenantId, deviceId, completedSteps: result.completedSteps };
      }
      notify(this.options.onStatus, { status: "complete", tenantId, deviceId, completedSteps: result.completedSteps });
      return { status: "complete", tenantId, deviceId, completedSteps: result.completedSteps };
    } catch (error) {
      if (error instanceof BrowserSyncSessionChangedError) {
        notify(this.options.onStatus, { status: "session-changed", tenantId });
        return { status: "session-changed", tenantId };
      }
      const message = error instanceof Error ? error.message : "Browser sync failed";
      notify(this.options.onStatus, { status: "error", tenantId, message });
      return { status: "error", tenantId, message };
    } finally {
      this.running = false;
    }
  }

  private async assertSession(tenantId: string, subjectId: string, generation: number): Promise<void> {
    if (generation !== this.generation) throw new BrowserSyncSessionChangedError();
    const session = await this.options.getActiveSession();
    if (!session || session.tenantId !== tenantId || session.subjectId !== subjectId) throw new BrowserSyncSessionChangedError();
  }
}
