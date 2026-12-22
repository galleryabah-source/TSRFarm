import test from "node:test";
import assert from "node:assert/strict";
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

function setup() {
  const storage = new MemoryLeaseStorage();
  return { storage, coordinator: new SyncLeaseCoordinator(storage) };
}

test("concurrent tabs cannot both acquire the same tenant/device lease", async () => {
  const { coordinator } = setup();
  const [tabA, tabB] = await Promise.all([
    coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 5_000),
    coordinator.acquire("tenant-1", "device-1", "tab-b", 1_000, 5_000)
  ]);
  assert.equal([tabA, tabB].filter(Boolean).length, 1);
  assert.ok(tabA === null || tabB === null);
});

test("same owner can renew without changing its fencing token", async () => {
  const { coordinator } = setup();
  const first = await coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 5_000);
  assert.ok(first);
  const renewed = await coordinator.acquire("tenant-1", "device-1", "tab-a", 2_000, 8_000);
  assert.ok(renewed);
  assert.equal(renewed.fencingToken, first.fencingToken);
  assert.equal(renewed.expiresAt, 10_000);
  assert.equal(await coordinator.isCurrent(renewed, 9_999), true);
  assert.equal(await coordinator.isCurrent(renewed, 10_000), false);
});

test("expired lease takeover increments the fencing token and rejects stale operations", async () => {
  const { coordinator } = setup();
  const oldLease = await coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 2_000);
  assert.ok(oldLease);
  const newLease = await coordinator.acquire("tenant-1", "device-1", "tab-b", 3_000, 2_000);
  assert.ok(newLease);
  assert.equal(newLease.fencingToken, "2");
  assert.equal(await coordinator.renew(oldLease, 3_001, 2_000), null);
  assert.equal(await coordinator.release(oldLease), false);
  assert.equal(await coordinator.isCurrent(oldLease, 3_001), false);
  assert.equal(await coordinator.isCurrent(newLease, 3_001), true);
});

test("a tab cannot release a lease owned by another tab", async () => {
  const { coordinator } = setup();
  const lease = await coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 5_000);
  assert.ok(lease);
  assert.equal(await coordinator.release({ ...lease, ownerId: "tab-b" }), false);
  assert.equal(await coordinator.isCurrent(lease, 1_001), true);
  assert.equal(await coordinator.release(lease), true);
  assert.equal(await coordinator.isCurrent(lease, 1_002), false);
  const successor = await coordinator.acquire("tenant-1", "device-1", "tab-b", 1_003, 5_000);
  assert.ok(successor);
  assert.equal(successor.fencingToken, "2");
});

test("leases are isolated by tenant and device", async () => {
  const { coordinator } = setup();
  const a = await coordinator.acquire("tenant-a", "device-1", "tab-a", 1_000, 5_000);
  const b = await coordinator.acquire("tenant-b", "device-1", "tab-b", 1_000, 5_000);
  const c = await coordinator.acquire("tenant-a", "device-2", "tab-c", 1_000, 5_000);
  assert.ok(a && b && c);
});

test("invalid lease identity and TTL are rejected", async () => {
  const { coordinator } = setup();
  await assert.rejects(coordinator.acquire("tenant-1", "device-1", "", 1_000, 5_000), /required/);
  await assert.rejects(coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 500), /ttlMs/);
});

test("assertCurrent fails closed when a lease expires or is replaced", async () => {
  const { coordinator } = setup();
  const oldLease = await coordinator.acquire("tenant-1", "device-1", "tab-a", 1_000, 1_000);
  assert.ok(oldLease);
  await assert.doesNotReject(coordinator.assertCurrent(oldLease, 1_500));
  await assert.rejects(coordinator.assertCurrent(oldLease, 2_000), /no longer current/);
  const successor = await coordinator.acquire("tenant-1", "device-1", "tab-b", 2_000, 2_000);
  assert.ok(successor);
  await assert.rejects(coordinator.assertCurrent(oldLease, 2_001), /no longer current/);
});
