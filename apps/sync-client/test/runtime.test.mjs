import test from "node:test";
import assert from "node:assert/strict";
import { runSyncRuntime, SyncLeaseLostError } from "../dist/runtime.js";
import { SyncLeaseCoordinator } from "../dist/lease.js";

class MemoryLeaseStorage {
  records = new Map();
  tail = Promise.resolve();
  transact(key, update) {
    const operation = this.tail.then(() => {
      const outcome = update(this.records.get(key));
      if (outcome.next === null) this.records.delete(key);
      else if (outcome.next !== undefined) this.records.set(key, outcome.next);
      return outcome.result;
    });
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }
}

const coordinator = () => new SyncLeaseCoordinator(new MemoryLeaseStorage());
const base = { tenantId: "tenant-1", deviceId: "device-1", ownerId: "tab-a", ttlMs: 5_000, now: () => 1_000 };

test("runtime runs bootstrap, push and pull in order under one lease", async () => {
  const order = [];
  const result = await runSyncRuntime({
    ...base,
    coordinator: coordinator(),
    bootstrap: async ({ checkpoint }) => { await checkpoint(); order.push("bootstrap"); return { status: "complete" }; },
    push: async ({ checkpoint }) => { await checkpoint(); order.push("push"); },
    pull: async ({ checkpoint }) => { await checkpoint(); order.push("pull"); }
  });
  assert.deepEqual(order, ["bootstrap", "push", "pull"]);
  assert.deepEqual(result, { status: "complete", completedSteps: ["bootstrap", "push", "pull"] });
});

test("lease contention exits without running any sync phase", async () => {
  const leases = coordinator();
  const held = await leases.acquire("tenant-1", "device-1", "tab-b", 1_000, 5_000);
  assert.ok(held);
  let invoked = false;
  const result = await runSyncRuntime({ ...base, coordinator: leases, push: async () => { invoked = true; } });
  assert.deepEqual(result, { status: "busy", completedSteps: [] });
  assert.equal(invoked, false);
});

test("paused bootstrap gates outbox push and change-feed pull", async () => {
  const order = [];
  const result = await runSyncRuntime({
    ...base,
    coordinator: coordinator(),
    bootstrap: async () => { order.push("bootstrap"); return { status: "paused" }; },
    push: async () => { order.push("push"); },
    pull: async () => { order.push("pull"); }
  });
  assert.deepEqual(order, ["bootstrap"]);
  assert.deepEqual(result, { status: "paused", completedSteps: [] });
});

test("lease loss inside a phase prevents later phases and still attempts release", async () => {
  let releases = 0;
  const lease = { tenantId: "tenant-1", deviceId: "device-1", ownerId: "tab-a", fencingToken: "1", acquiredAt: 1_000, renewedAt: 1_000, expiresAt: 6_000 };
  const fake = {
    acquire: async () => lease,
    renew: async () => null,
    release: async () => { releases++; return false; }
  };
  let pullCalled = false;
  await assert.rejects(runSyncRuntime({
    ...base,
    coordinator: fake,
    push: async ({ checkpoint }) => { await checkpoint(); },
    pull: async () => { pullCalled = true; }
  }), SyncLeaseLostError);
  assert.equal(pullCalled, false);
  assert.equal(releases, 1);
});

test("phase failure propagates and lease is released", async () => {
  const leases = coordinator();
  await assert.rejects(runSyncRuntime({
    ...base,
    coordinator: leases,
    push: async () => { throw new Error("push failed"); }
  }), /push failed/);
  const successor = await leases.acquire("tenant-1", "device-1", "tab-b", 1_001, 5_000);
  assert.ok(successor);
  assert.equal(successor.fencingToken, "2");
});

test("runtime rejects blank tenant/device/owner identity", async () => {
  await assert.rejects(runSyncRuntime({ ...base, tenantId: " " }), /required/);
});
