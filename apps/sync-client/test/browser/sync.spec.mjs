import { test, expect } from "@playwright/test";

async function stats(page) {
  const response = await page.request.get("/__test__/stats");
  return response.json();
}

async function deviceId(page) {
  return page.evaluate(async () => {
    const { IndexedDbDeviceIdentityStore } = await import("/dist/browser-controller.js");
    return new IndexedDbDeviceIdentityStore().getOrCreate();
  });
}

test.beforeEach(async ({ request }) => {
  await request.post("/__test__/reset");
});


test("resolves a boundary conflict atomically in tenant/device IndexedDB scope", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { IndexedDbBoundaryConflictStore } = await import("/dist/boundary-conflict-store.js");
    const store = new IndexedDbBoundaryConflictStore("tenant-a", "device-a");
    const geometry = { type: "MultiPolygon", coordinates: [[[[107,-6],[107.001,-6],[107.001,-6.001],[107,-6.001],[107,-6]]]] };
    const original = {
      operationId: "boundary-original-1",
      type: "plot.boundary.update",
      farmId: "farm-a",
      plotId: "plot-a",
      expectedBoundaryRevision: 4,
      boundary: geometry,
      baseGeometry: geometry,
      status: "conflict_review",
      attempts: 1,
      nextAttemptAt: 0,
      createdAt: 1,
      serverRevision: 5,
      serverGeometry: geometry
    };
    const replacement = {
      ...original,
      operationId: "boundary-resolution-1",
      expectedBoundaryRevision: 5,
      baseGeometry: geometry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 2,
      createdAt: 2
    };
    await store.save(original);
    await store.resolveWithReplacement(original.operationId, replacement);
    const rows = await store.list();
    const otherTenant = await new IndexedDbBoundaryConflictStore("tenant-b", "device-a").list();
    return {
      original: rows.find(row => row.operationId === original.operationId)?.status,
      replacement: rows.find(row => row.operationId === replacement.operationId)?.status,
      operationIds: rows.map(row => row.operationId).sort(),
      otherTenantCount: otherTenant.length
    };
  });
  expect(result.original).toBe("superseded");
  expect(result.replacement).toBe("pending");
  expect(result.operationIds).toEqual(["boundary-original-1", "boundary-resolution-1"]);
  expect(result.otherTenantCount).toBe(0);
});


test("rejects a stale or mismatched boundary replacement without superseding the conflict", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { IndexedDbBoundaryConflictStore } = await import("/dist/boundary-conflict-store.js");
    const store = new IndexedDbBoundaryConflictStore("tenant-a", "device-a");
    const geometry = { type: "MultiPolygon", coordinates: [[[[107,-6],[107.001,-6],[107.001,-6.001],[107,-6.001],[107,-6]]]] };
    const original = {
      operationId: "boundary-original-stale",
      type: "plot.boundary.update",
      farmId: "farm-a",
      plotId: "plot-a",
      expectedBoundaryRevision: 4,
      boundary: geometry,
      baseGeometry: geometry,
      status: "conflict_review",
      attempts: 1,
      nextAttemptAt: 0,
      createdAt: 1,
      serverRevision: 5,
      serverGeometry: geometry
    };
    await store.save(original);
    let rejected = false;
    try {
      await store.resolveWithReplacement(original.operationId, {
        ...original,
        operationId: "boundary-resolution-stale",
        expectedBoundaryRevision: 4,
        status: "pending"
      });
    } catch {
      rejected = true;
    }
    const rows = await store.list();
    return {
      rejected,
      original: rows.find(row => row.operationId === original.operationId)?.status,
      replacementExists: rows.some(row => row.operationId === "boundary-resolution-stale")
    };
  });
  expect(result.rejected).toBe(true);
  expect(result.original).toBe("conflict_review");
  expect(result.replacementExists).toBe(false);
});

test("renders an accessible panel and completes bootstrap then change-feed pull in Chromium", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sinkronisasi data" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("belum dijalankan");

  await page.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });
  await expect(page.getByRole("status")).toContainText("Sinkronisasi selesai");

  const id = await deviceId(page);
  expect(id).toBeTruthy();
  const result = await stats(page);
  expect(result.bootstrap["tenant-a"]).toBe(1);
  expect(result.changes["tenant-a"]).toBe(1);

  const persisted = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("tsrfarm-offline-sync");
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("meta", "readonly");
      const get = tx.objectStore("meta").getAll();
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
      tx.oncomplete = () => db.close();
    };
    request.onerror = () => reject(request.error);
  }));
  expect(JSON.stringify(persisted)).not.toContain("browser-e2e-token");
  expect(JSON.stringify(persisted)).not.toContain("browser-e2e-device-credential");
});

test("shares one device identity across tabs and prevents concurrent tenant/device sync", async ({ context }) => {
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto("/"), second.goto("/")]);

  const firstDevice = await deviceId(first);
  const secondDevice = await deviceId(second);
  expect(firstDevice).toBeTruthy();
  expect(secondDevice).toBe(firstDevice);

  await first.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(first.getByRole("status")).toHaveAttribute("data-sync-status", "running");
  await expect.poll(async () => (await stats(first)).bootstrap["tenant-a"]).toBe(1);
  await second.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(second.getByRole("status")).toHaveAttribute("data-sync-status", "busy");
  await expect(first.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });

  await second.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(second.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });
  await first.close();
  await second.close();
});

test("shows offline state and resumes automatically after reconnect", async ({ page, context }) => {
  await page.goto("/");
  await context.setOffline(true);
  await expect(page.getByRole("status")).toHaveAttribute("data-sync-status", "offline");
  await context.setOffline(false);
  await expect(page.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });
});

test("isolates colliding operation IDs by tenant/device and migrates only scoped legacy rows", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const operation = operationId => ({
      operationId,
      type: "observation.create",
      payload: { cycleId: "cycle-1", observedAt: "2026-12-10T00:00:00.000Z" },
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: 1
    });
    const legacyDb = await new Promise((resolve, reject) => {
      const request = indexedDB.open("tsrfarm-offline-sync", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "operationId" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
        if (!db.objectStoreNames.contains("snapshotItems")) {
          db.createObjectStore("snapshotItems", { keyPath: ["tenantId", "entityType", "entityId"] });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = legacyDb.transaction("outbox", "readwrite");
      tx.objectStore("outbox").put({ ...operation("legacy-scoped"), tenantId: "tenant-a", deviceId: "device-a" });
      tx.objectStore("outbox").put(operation("legacy-unscoped"));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    legacyDb.close();

    const { IndexedDbOutbox } = await import("/dist/outbox.js");
    const tenantA = new IndexedDbOutbox("device-a", "tenant-a");
    const tenantB = new IndexedDbOutbox("device-a", "tenant-b");
    const otherDevice = new IndexedDbOutbox("device-b", "tenant-a");
    await Promise.all([
      tenantA.enqueue(operation("shared-operation")),
      tenantB.enqueue(operation("shared-operation")),
      otherDevice.enqueue(operation("shared-operation"))
    ]);
    await tenantA.acknowledge("shared-operation", { operationId: "shared-operation", status: "accepted" });
    return {
      tenantA: await tenantA.pending(100, 25),
      tenantB: await tenantB.pending(100, 25),
      otherDevice: await otherDevice.pending(100, 25)
    };
  });
  expect(result.tenantA.map(item => item.operationId)).toEqual(["legacy-scoped"]);
  expect(result.tenantB.map(item => item.operationId)).toEqual(["shared-operation"]);
  expect(result.otherDevice.map(item => item.operationId)).toEqual(["shared-operation"]);
  expect(JSON.stringify(result)).not.toContain("tenantId");
});

test("persists typed crop metric values in the tenant/device outbox", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { IndexedDbOutbox } = await import("/dist/outbox.js");
    const outbox = new IndexedDbOutbox("field-device", "tenant-a");
    await outbox.enqueue({
      operationId: "metric-observation-1",
      type: "observation.create",
      payload: {
        cycleId: "cycle-cabai-1",
        observedAt: "2026-12-15T06:00:00.000Z",
        summary: "Daun sehat",
        metrics: [
          { cropMetricId: "metric-height", numericValue: 18.5, unit: "cm" },
          { cropMetricId: "metric-condition", textValue: "sehat" },
          { cropMetricId: "metric-flowering", booleanValue: false }
        ]
      },
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: 1
    });
    return outbox.pending(100, 25);
  });

  expect(result).toHaveLength(1);
  expect(result[0].type).toBe("observation.create");
  expect(result[0].payload.metrics).toEqual([
    { cropMetricId: "metric-height", numericValue: 18.5, unit: "cm" },
    { cropMetricId: "metric-condition", textValue: "sehat" },
    { cropMetricId: "metric-flowering", booleanValue: false }
  ]);
});

test("keeps tenant bootstrap and change cursors isolated when the active tenant changes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });

  await page.getByLabel("Tenant aktif").selectOption("tenant-b");
  await page.getByRole("button", { name: "Sinkronkan sekarang" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-sync-status", "complete", { timeout: 10_000 });

  const result = await stats(page);
  expect(result.bootstrap["tenant-a"]).toBe(1);
  expect(result.bootstrap["tenant-b"]).toBe(1);
  expect(result.changes["tenant-a"]).toBe(1);
  expect(result.changes["tenant-b"]).toBe(1);
});
