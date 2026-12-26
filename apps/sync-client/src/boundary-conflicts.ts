export type BoundaryGeometry = {
  type: "MultiPolygon";
  coordinates: number[][][][]; 
};

export type BoundaryConflictState =
  | "pending"
  | "inflight"
  | "accepted"
  | "conflict_review"
  | "superseded"
  | "rejected";

export type BoundaryMutation = {
  operationId: string;
  type: "plot.boundary.update";
  farmId: string;
  plotId: string;
  expectedBoundaryRevision: number;
  boundary: BoundaryGeometry;
  baseGeometry: BoundaryGeometry;
  status: BoundaryConflictState;
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  lastError?: string;
  serverRevision?: number;
  serverGeometry?: BoundaryGeometry;
};

export type BoundaryAcknowledgement =
  | { operationId: string; status: "accepted"; resourceId?: string; replayed?: boolean }
  | { operationId: string; status: "conflict"; code: "PLOT_BOUNDARY_VERSION_CONFLICT"; message?: string; currentBoundaryRevision: number; currentBoundary?: BoundaryGeometry }
  | { operationId: string; status: "rejected"; code: string; message?: string };

export function applyBoundaryAcknowledgement(
  operation: BoundaryMutation,
  acknowledgement: BoundaryAcknowledgement
): BoundaryMutation {
  if (acknowledgement.operationId !== operation.operationId) {
    throw new Error("Boundary acknowledgement operation ID mismatch");
  }
  if (acknowledgement.status === "accepted") {
    const accepted = { ...operation, status: "accepted" as const };
    delete accepted.lastError;
    return accepted;
  }
  if (acknowledgement.status === "conflict") {
    if (!Number.isSafeInteger(acknowledgement.currentBoundaryRevision)
      || acknowledgement.currentBoundaryRevision <= operation.expectedBoundaryRevision) {
      throw new Error("Conflict response must contain a newer boundary revision");
    }
    return {
      ...operation,
      status: "conflict_review",
      lastError: acknowledgement.message ?? acknowledgement.code,
      serverRevision: acknowledgement.currentBoundaryRevision,
      ...(acknowledgement.currentBoundary ? { serverGeometry: acknowledgement.currentBoundary } : {})
    };
  }
  return {
    ...operation,
    status: "rejected",
    lastError: acknowledgement.message ?? acknowledgement.code
  };
}

/**
 * Explicit user resolution creates a new command against the latest server revision.
 * The original conflicted command remains immutable for audit/recovery.
 */
export function createBoundaryResolution(
  conflicted: BoundaryMutation,
  latestServer: { revision: number; geometry: BoundaryGeometry },
  resolvedGeometry: BoundaryGeometry,
  newOperationId: string,
  now = Date.now()
): BoundaryMutation {
  if (conflicted.status !== "conflict_review") {
    throw new Error("Only a boundary mutation in conflict review can be resolved");
  }
  if (!conflicted.serverRevision || latestServer.revision < conflicted.serverRevision) {
    throw new Error("Resolution must use the latest known server revision");
  }
  if (!newOperationId.trim() || newOperationId === conflicted.operationId) {
    throw new Error("Resolution requires a new operation ID");
  }
  if (!Number.isSafeInteger(latestServer.revision) || latestServer.revision < 0) {
    throw new Error("Invalid latest server revision");
  }
  return {
    operationId: newOperationId,
    type: "plot.boundary.update",
    farmId: conflicted.farmId,
    plotId: conflicted.plotId,
    expectedBoundaryRevision: latestServer.revision,
    boundary: resolvedGeometry,
    baseGeometry: latestServer.geometry,
    status: "pending",
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now
  };
}
