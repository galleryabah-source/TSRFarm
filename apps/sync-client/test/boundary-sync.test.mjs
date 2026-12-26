import test from "node:test";
import assert from "node:assert/strict";
import { flushBoundaryMutations, createHttpBoundaryMutationTransport } from "../dist/boundary-sync.js";

const geometry = { type: "MultiPolygon", coordinates: [[[[107,-6],[107.001,-6],[107.001,-6.001],[107,-6.001],[107,-6]]]] };
const mutation = {
  operationId: "10000000-0000-4000-8000-000000000001",
  type: "plot.boundary.update",
  farmId: "20000000-0000-4000-8000-000000000001",
  plotId: "30000000-0000-4000-8000-000000000001",
  expectedBoundaryRevision: 2,
  boundary: geometry,
  baseGeometry: geometry,
  status: "pending",
  attempts: 0,
  nextAttemptAt: 0,
  createdAt: 1
};

function memoryStore(rows = [mutation]) {
  const values = new Map(rows.map(row => [row.operationId, structuredClone(row)]));
  return {
    values,
    async save(row) { values.set(row.operationId, structuredClone(row)); },
    async get(id) { return values.get(id); },
    async list(status) { return [...values.values()].filter(row => !status || row.status === status); }
  };
}

test("boundary queue sends pending command and durably records accepted acknowledgement", async () => {
  const store = memoryStore();
  const result = await flushBoundaryMutations(store, async row => ({
    operationId: row.operationId, status: "accepted"
  }), 10);
  assert.deepEqual(result, { accepted: 1, conflicts: 0, rejected: 0, deferred: 0 });
  assert.equal(store.values.get(mutation.operationId).status, "accepted");
});

test("stale revision is retained as conflict_review with both geometries", async () => {
  const store = memoryStore();
  const serverGeometry = { type: "MultiPolygon", coordinates: [[[[108,-6],[108.001,-6],[108.001,-6.001],[108,-6.001],[108,-6]]]] };
  const result = await flushBoundaryMutations(store, async row => ({
    operationId: row.operationId, status: "conflict", code: "PLOT_BOUNDARY_VERSION_CONFLICT",
    currentBoundaryRevision: 3, currentBoundary: serverGeometry
  }), 10);
  const saved = store.values.get(mutation.operationId);
  assert.equal(result.conflicts, 1);
  assert.equal(saved.status, "conflict_review");
  assert.deepEqual(saved.boundary, geometry);
  assert.deepEqual(saved.serverGeometry, serverGeometry);
  assert.equal(saved.serverRevision, 3);
});

test("transient transport failure returns command to pending with backoff", async () => {
  const store = memoryStore();
  const result = await flushBoundaryMutations(store, async () => { throw new Error("network down"); }, 10);
  const saved = store.values.get(mutation.operationId);
  assert.equal(result.deferred, 1);
  assert.equal(saved.status, "pending");
  assert.equal(saved.attempts, 1);
  assert.equal(saved.nextAttemptAt, 5010);
});

test("HTTP transport uses canonical tenant plot PATCH and mutation receipt fields", async () => {
  let request;
  const transport = createHttpBoundaryMutationTransport({
    baseUrl: "https://api.example.test/",
    tenantId: "tenant-1",
    getAccessToken: async () => "access-token",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return { ok: true, status: 200, json: async () => ({ data: { boundaryRevision: 3 } }) };
    }
  });
  const ack = await transport(mutation);
  assert.equal(ack.status, "accepted");
  assert.equal(request.url, "https://api.example.test/api/v1/tenants/tenant-1/farms/20000000-0000-4000-8000-000000000001/plots/30000000-0000-4000-8000-000000000001");
  assert.equal(request.init.method, "PATCH");
  assert.equal(request.init.headers.authorization, "Bearer access-token");
  const payload = JSON.parse(request.init.body);
  assert.equal(payload.clientMutationId, mutation.operationId);
  assert.equal(payload.expectedBoundaryRevision, 2);
  assert.deepEqual(payload.boundary, geometry);
});

test("HTTP transport maps server revision conflicts without overwriting local geometry", async () => {
  const transport = createHttpBoundaryMutationTransport({
    baseUrl: "https://api.example.test",
    tenantId: "tenant-1",
    getAccessToken: async () => "token",
    fetchImpl: async () => ({
      ok: false, status: 409,
      json: async () => ({ error: { code: "PLOT_BOUNDARY_VERSION_CONFLICT", message: "stale", currentBoundaryRevision: 3, currentBoundary: geometry } })
    })
  });
  const ack = await transport(mutation);
  assert.equal(ack.status, "conflict");
  assert.equal(ack.currentBoundaryRevision, 3);
  assert.deepEqual(ack.currentBoundary, geometry);
});

test("recovers an interrupted inflight command and retries with the same operation ID", async () => {
  const interrupted = { ...mutation, status: "inflight" };
  const store = memoryStore([interrupted]);
  let sentId;
  const result = await flushBoundaryMutations(store, async row => {
    sentId = row.operationId;
    return { operationId: row.operationId, status: "accepted" };
  }, 10);
  assert.equal(sentId, mutation.operationId);
  assert.equal(result.accepted, 1);
  assert.equal(store.values.get(mutation.operationId).status, "accepted");
});


test("HTTP 403 permission denial is permanently rejected instead of retried", async () => {
  const transport = createHttpBoundaryMutationTransport({
    baseUrl: "https://api.example.test",
    tenantId: "tenant-1",
    getAccessToken: async () => "token",
    fetchImpl: async () => ({
      ok: false, status: 403,
      json: async () => ({ error: { code: "FORBIDDEN", message: "Insufficient permission" } })
    })
  });
  const ack = await transport(mutation);
  assert.deepEqual(ack, {
    operationId: mutation.operationId,
    status: "rejected",
    code: "FORBIDDEN",
    message: "Insufficient permission"
  });
});
