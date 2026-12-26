import test from "node:test";
import assert from "node:assert/strict";
import { BrowserSyncController } from "../dist/browser-controller.js";

class MemoryLeaseStorage {
  records = new Map();
  async transact(key, update) {
    const outcome = update(this.records.get(key));
    if (outcome.next === null) this.records.delete(key);
    else if (outcome.next !== undefined) this.records.set(key, outcome.next);
    return outcome.result;
  }
}

function dependencies(overrides = {}) {
  const state = { value: undefined };
  const leaseStorage = overrides.leaseStorage ?? new MemoryLeaseStorage();
  return {
    leaseStorage,
    deviceIdentityStore: { getOrCreate: async () => "device-stable-1" },
    bootstrapTransport: {
      createSession: async () => ({
        sessionId: "session-1",
        cursorWatermark: "0",
        itemCount: 0,
        expiresAt: "2026-12-11T00:00:00.000Z",
        pageSize: 200
      }),
      fetchPage: async () => ({
        data: [],
        page: {
          nextCursor: "0",
          hasMore: false,
          cursorWatermark: "0",
          itemCount: 0,
          expiresAt: "2026-12-11T00:00:00.000Z"
        }
      }),
      completeSession: async () => {}
    },
    bootstrapStore: {
      getState: async () => state.value,
      begin: async value => { state.value = value; },
      applyPage: async (_tenantId, _sessionId, page) => {
        state.value = {
          ...state.value,
          nextCursor: page.page.nextCursor,
          appliedCount: state.value.appliedCount + page.data.length,
          status: "complete"
        };
        return state.value;
      },
      reset: async () => { state.value = undefined; }
    },
    outbox: {
      enqueue: async () => {},
      pending: async () => [],
      acknowledge: async () => {},
      defer: async () => {}
    },
    changeFeedTransport: {
      fetchChanges: async () => ({ data: [], nextCursor: "0", hasMore: false })
    },
    changeFeedStore: {
      getCursor: async () => "0",
      applyPage: async () => {}
    },
    boundaryConflictStore: { save: async () => {}, get: async () => undefined, list: async () => [] },
    ...overrides
  };
}

function session(tenantId = "tenant-a") {
  return {
    tenantId,
    subjectId: "user-1",
    getAccessToken: async () => "fresh-token",
    getDeviceCredential: async () => "credential-id.high-entropy-secret",
    sendBatch: async () => []
  };
}

test("runs bootstrap, outbox and pull under one stable browser device identity", async () => {
  const deps = dependencies();
  const statuses = [];
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session(),
    ownerId: "tab-owner-1",
    dependencies: deps,
    onStatus: status => statuses.push(status)
  });

  const result = await controller.runOnce();
  assert.equal(result.status, "complete");
  assert.deepEqual(result.completedSteps, ["bootstrap", "push", "pull"]);
  assert.equal(result.deviceId, "device-stable-1");
  assert.equal(statuses.at(-1).status, "complete");
});

test("passes the stable device identity to the tenant batch transport", async () => {
  let sentCredential;
  const deps = dependencies({
    outbox: {
      enqueue: async () => {},
      pending: async () => [{
        operationId: "op-1",
        type: "observation.create",
        payload: { cycleId: "cycle-1", observedAt: "2026-12-10T00:00:00.000Z" },
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
        createdAt: 1
      }],
      acknowledge: async () => {},
      defer: async () => {}
    }
  });
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => ({
      ...session(),
      getDeviceCredential: async () => "credential-id.high-entropy-secret",
      sendBatch: async (_operations, deviceCredential) => {
        sentCredential = deviceCredential;
        return [{ operationId: "op-1", status: "accepted" }];
      }
    }),
    ownerId: "tab-owner-1",
    dependencies: deps
  });
  const result = await controller.runOnce();
  assert.equal(result.status, "complete");
  assert.equal(sentCredential, "credential-id.high-entropy-secret");
});

test("exposes boundary conflict storage only for the authenticated tenant and stable device", async () => {
  const store = { save: async () => {}, get: async () => undefined, list: async () => [] };
  const deps = dependencies({
    boundaryConflictStore: store,
    deviceIdentityStore: { getOrCreate: async () => "device-stable-1" }
  });
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session("tenant-a"),
    dependencies: deps
  });
  assert.equal(await controller.getBoundaryConflictStore(), store);
});

test("does not expose boundary conflict storage without an authenticated tenant", async () => {
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => null,
    dependencies: dependencies()
  });
  await assert.rejects(controller.getBoundaryConflictStore(), /authenticated tenant session/);
});

test("persists a boundary conflict acknowledgement without losing local geometry", async () => {
  const square = x => ({ type: "MultiPolygon", coordinates: [[[[x,0],[x+1,0],[x+1,1],[x,1],[x,0]]]] });
  const operation = {
    operationId: "10000000-0000-4000-8000-000000000001",
    type: "plot.boundary.update",
    farmId: "30000000-0000-4000-8000-000000000001",
    plotId: "20000000-0000-4000-8000-000000000001",
    expectedBoundaryRevision: 4,
    boundary: square(2),
    baseGeometry: square(0),
    status: "inflight",
    attempts: 0,
    nextAttemptAt: 1,
    createdAt: 1
  };
  const records = new Map([[operation.operationId, operation]]);
  const store = {
    save: async value => records.set(value.operationId, value),
    get: async id => records.get(id),
    list: async () => [...records.values()]
  };
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session("tenant-a"),
    dependencies: dependencies({ boundaryConflictStore: store })
  });
  const updated = await controller.persistBoundaryAcknowledgement(operation.operationId, {
    operationId: operation.operationId,
    status: "conflict",
    code: "PLOT_BOUNDARY_VERSION_CONFLICT",
    currentBoundaryRevision: 5,
    currentBoundary: square(10)
  });
  assert.equal(updated.status, "conflict_review");
  assert.deepEqual(updated.boundary, square(2));
  assert.deepEqual(updated.baseGeometry, square(0));
  assert.deepEqual(updated.serverGeometry, square(10));
  assert.equal((await store.get(operation.operationId)).serverRevision, 5);
});

test("rejects boundary acknowledgement when operation is outside active tenant/device queue", async () => {
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session("tenant-a"),
    dependencies: dependencies({
      boundaryConflictStore: { save: async () => {}, get: async () => undefined, list: async () => [] }
    })
  });
  await assert.rejects(controller.persistBoundaryAcknowledgement("missing-op", {
    operationId: "missing-op", status: "accepted"
  }), /not found in the active tenant\/device queue/);
});

test("does not start when the browser is offline", async () => {
  let sessionReads = 0;
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => { sessionReads++; return session(); },
    isOnline: () => false,
    dependencies: dependencies()
  });
  assert.deepEqual(await controller.runOnce(), { status: "offline" });
  assert.equal(sessionReads, 0);
});

test("requires an authenticated tenant context", async () => {
  const statuses = [];
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => null,
    dependencies: dependencies(),
    onStatus: status => statuses.push(status)
  });
  assert.deepEqual(await controller.runOnce(), { status: "session-required" });
  assert.equal(statuses.at(-1).status, "session-required");
});

test("stops before applying more work when the active tenant changes", async () => {
  let reads = 0;
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => (++reads === 1 ? session("tenant-a") : session("tenant-b")),
    ownerId: "tab-owner-1",
    dependencies: dependencies()
  });
  const result = await controller.runOnce();
  assert.deepEqual(result, { status: "session-changed", tenantId: "tenant-a" });
});

test("stop invalidates an in-progress run at the next lease checkpoint", async () => {
  let releaseCreate;
  const deps = dependencies({
    bootstrapTransport: {
      createSession: async () => new Promise(resolve => { releaseCreate = () => resolve({
        sessionId: "session-1",
        cursorWatermark: "0",
        itemCount: 0,
        expiresAt: "2026-12-11T00:00:00.000Z",
        pageSize: 200
      }); }),
      fetchPage: async () => { throw new Error("must not reach page fetch after stop"); },
      completeSession: async () => {}
    }
  });
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session(),
    ownerId: "tab-owner-1",
    dependencies: deps
  });
  const pending = controller.runOnce();
  await new Promise(resolve => setImmediate(resolve));
  controller.stop();
  releaseCreate();
  const result = await pending;
  assert.equal(result.status, "session-changed");
});

test("reports lease contention without starting bootstrap", async () => {
  const leaseStorage = new MemoryLeaseStorage();
  leaseStorage.records.set("syncLease:tenant-a:device-stable-1", {
    tenantId: "tenant-a",
    deviceId: "device-stable-1",
    ownerId: "other-tab",
    fencingToken: "1",
    acquiredAt: 100,
    renewedAt: 100,
    expiresAt: 10_000
  });
  let bootstrapCalls = 0;
  const deps = dependencies({
    leaseStorage,
    bootstrapTransport: {
      createSession: async () => { bootstrapCalls++; throw new Error("must not run"); },
      fetchPage: async () => { throw new Error("must not run"); },
      completeSession: async () => {}
    }
  });
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => session(),
    ownerId: "this-tab",
    now: () => 200,
    dependencies: deps
  });
  const result = await controller.runOnce();
  assert.equal(result.status, "busy");
  assert.equal(bootstrapCalls, 0);
});

test("stops when the authenticated account changes inside the same tenant", async () => {
  let reads = 0;
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => {
      reads++;
      return { ...session("tenant-a"), subjectId: reads === 1 ? "user-1" : "user-2" };
    },
    ownerId: "tab-owner-1",
    dependencies: dependencies()
  });
  const result = await controller.runOnce();
  assert.deepEqual(result, { status: "session-changed", tenantId: "tenant-a" });
});

test("serializes concurrent run requests while authentication is resolving", async () => {
  let resolveSession;
  const controller = new BrowserSyncController({
    baseUrl: "https://api.example.test",
    getActiveSession: async () => {
      if (!resolveSession) return new Promise(resolve => { resolveSession = resolve; });
      return session();
    },
    ownerId: "tab-owner-1",
    dependencies: dependencies()
  });
  const first = controller.runOnce();
  const second = await controller.runOnce();
  assert.deepEqual(second, { status: "error", message: "A sync run is already active in this tab" });
  resolveSession(session());
  const firstResult = await first;
  assert.equal(firstResult.status, "complete");
});
