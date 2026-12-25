import {
  applyBoundaryAcknowledgement,
  type BoundaryAcknowledgement,
  type BoundaryMutation
} from "./boundary-conflicts.js";
import type { BoundaryConflictStore } from "./boundary-conflict-store.js";

export type BoundaryMutationTransport = (mutation: BoundaryMutation) => Promise<BoundaryAcknowledgement>;
export type BoundarySyncCheckpoint = () => Promise<void>;

export function createHttpBoundaryMutationTransport(options: {
  baseUrl: string;
  tenantId: string;
  getAccessToken(): Promise<string>;
  fetchImpl?: typeof fetch;
}): BoundaryMutationTransport {
  const fetcher = options.fetchImpl ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  return async mutation => {
    const token = await options.getAccessToken();
    const response = await fetcher(
      `${baseUrl}/api/v1/tenants/${encodeURIComponent(options.tenantId)}/farms/${encodeURIComponent(mutation.farmId)}/plots/${encodeURIComponent(mutation.plotId)}`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          boundary: mutation.boundary,
          expectedBoundaryRevision: mutation.expectedBoundaryRevision,
          clientMutationId: mutation.operationId
        })
      }
    );

    let body: Record<string, unknown> = {};
    try {
      body = await response.json() as Record<string, unknown>;
    } catch {
      if (response.ok) throw new Error("Server returned an unreadable boundary acknowledgement");
    }

    if (response.status === 409) {
      const error = (body.error ?? {}) as Record<string, unknown>;
      if (error.code === "PLOT_BOUNDARY_VERSION_CONFLICT") {
        const revision = Number(error.currentBoundaryRevision);
        if (!Number.isSafeInteger(revision)) throw new Error("Boundary conflict response omitted a valid server revision");
        return {
          operationId: mutation.operationId,
          status: "conflict",
          code: "PLOT_BOUNDARY_VERSION_CONFLICT",
          ...(typeof error.message === "string" ? { message: error.message } : {}),
          currentBoundaryRevision: revision,
          ...(isBoundaryGeometry(error.currentBoundary) ? { currentBoundary: error.currentBoundary } : {})
        };
      }
    }

    if (response.status === 401 || response.status === 403 || response.status === 408 || response.status === 429 || response.status >= 500) {
      throw new Error(`Boundary sync temporarily unavailable (HTTP ${response.status})`);
    }

    if (!response.ok) {
      const error = (body.error ?? {}) as Record<string, unknown>;
      return {
        operationId: mutation.operationId,
        status: "rejected",
        code: typeof error.code === "string" ? error.code : `HTTP_${response.status}`,
        message: typeof error.message === "string" ? error.message : "Server menolak perubahan batas lahan."
      };
    }

    return { operationId: mutation.operationId, status: "accepted" };
  };
}

function isBoundaryGeometry(value: unknown): value is { type: "MultiPolygon"; coordinates: number[][][][] } {
  if (!value || typeof value !== "object") return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  return geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates);
}

/**
 * Flushes durable plot-boundary commands through the canonical tenant-scoped
 * plot PATCH API. Conflicts are retained for explicit user review; no automatic
 * last-write-wins merge is attempted.
 */
export async function flushBoundaryMutations(
  store: BoundaryConflictStore,
  send: BoundaryMutationTransport,
  now = Date.now(),
  limit = 10,
  checkpoint?: BoundarySyncCheckpoint
): Promise<{ accepted: number; conflicts: number; rejected: number; deferred: number }> {
  await checkpoint?.();
  // A tab may close after persisting inflight but before its acknowledgement.
  // The active sync lease makes reclaiming safe; resend with the same idempotency key.
  const orphaned = await store.list("inflight");
  for (const mutation of orphaned) {
    await checkpoint?.();
    await store.save({ ...mutation, status: "pending", nextAttemptAt: Math.min(mutation.nextAttemptAt, now) });
  }
  const pending = (await store.list("pending"))
    .filter(item => item.nextAttemptAt <= now)
    .slice(0, Math.min(Math.max(limit, 1), 25));

  let accepted = 0;
  let conflicts = 0;
  let rejected = 0;
  let deferred = 0;

  for (const mutation of pending) {
    await checkpoint?.();
    const inflight = { ...mutation, status: "inflight" as const };
    await store.save(inflight);
    try {
      const acknowledgement = await send(inflight);
      const updated = applyBoundaryAcknowledgement(inflight, acknowledgement);
      await checkpoint?.();
      await store.save(updated);
      if (updated.status === "accepted") accepted++;
      else if (updated.status === "conflict_review") conflicts++;
      else rejected++;
    } catch (error) {
      await checkpoint?.();
      await store.save({
        ...mutation,
        status: "pending",
        attempts: mutation.attempts + 1,
        nextAttemptAt: now + retryDelay(mutation.attempts),
        lastError: error instanceof Error ? error.message : "Boundary sync temporarily unavailable"
      });
      deferred++;
    }
  }

  return { accepted, conflicts, rejected, deferred };
}

function retryDelay(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.min(Math.max(attempts, 0), 8), 15 * 60_000);
}
