import { SyncLeaseCoordinator, type SyncLease } from "./lease.js";

export type SyncRuntimeStepContext = {
  /** Renew and verify ownership. Call before network requests and before local commits. */
  checkpoint(): Promise<SyncLease>;
  /** The latest lease handle, including its renewed expiry. */
  currentLease(): SyncLease;
};

export type SyncRuntimeStep = (context: SyncRuntimeStepContext) => Promise<void>;
export type SyncBootstrapStep = (context: SyncRuntimeStepContext) => Promise<{ status: "complete" | "paused" }>;

export type SyncRuntimeOptions = {
  tenantId: string;
  deviceId: string;
  ownerId: string;
  coordinator?: SyncLeaseCoordinator;
  ttlMs?: number;
  now?: () => number;
  bootstrap?: SyncBootstrapStep;
  push?: SyncRuntimeStep;
  pull?: SyncRuntimeStep;
};

export type SyncRuntimeResult =
  | { status: "busy"; completedSteps: [] }
  | { status: "paused"; completedSteps: string[] }
  | { status: "complete"; completedSteps: string[] };

export class SyncLeaseLostError extends Error {
  constructor() {
    super("Sync lease was lost; stop this sync run");
    this.name = "SyncLeaseLostError";
  }
}

/**
 * Runs bootstrap -> outbox push -> change-feed pull under one tenant/device lease.
 * Each phase is guarded before and after execution. Long-running phase callbacks
 * must also call context.checkpoint() before each additional request or local commit.
 */
export async function runSyncRuntime(options: SyncRuntimeOptions): Promise<SyncRuntimeResult> {
  if (!options.tenantId.trim() || !options.deviceId.trim() || !options.ownerId.trim()) {
    throw new Error("tenantId, deviceId and ownerId are required");
  }
  const ttlMs = options.ttlMs ?? 30_000;
  const now = options.now ?? Date.now;
  const coordinator = options.coordinator ?? new SyncLeaseCoordinator();
  const initial = await coordinator.acquire(
    options.tenantId,
    options.deviceId,
    options.ownerId,
    now(),
    ttlMs
  );
  if (!initial) return { status: "busy", completedSteps: [] };

  let lease = initial;
  const completedSteps: string[] = [];
  const context: SyncRuntimeStepContext = {
    currentLease: () => lease,
    checkpoint: async () => {
      const renewed = await coordinator.renew(lease, now(), ttlMs);
      if (!renewed) throw new SyncLeaseLostError();
      lease = renewed;
      return lease;
    }
  };

  try {
    await context.checkpoint();
    if (options.bootstrap) {
      const result = await options.bootstrap(context);
      if (result.status === "paused") {
        return { status: "paused", completedSteps };
      }
      completedSteps.push("bootstrap");
      await context.checkpoint();
    }

    if (options.push) {
      await context.checkpoint();
      await options.push(context);
      completedSteps.push("push");
      await context.checkpoint();
    }

    if (options.pull) {
      await context.checkpoint();
      await options.pull(context);
      completedSteps.push("pull");
      await context.checkpoint();
    }

    return { status: "complete", completedSteps };
  } finally {
    // Release only the latest renewed lease. A stale handle cannot release a successor.
    await coordinator.release(lease);
  }
}
