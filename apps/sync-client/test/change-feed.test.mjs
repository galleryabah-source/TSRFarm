import test from "node:test";
import assert from "node:assert/strict";
import {
  createHttpChangeFeedTransport,
  pullChangeFeed,
  validateChangeFeedPage,
  ChangeFeedHttpError
} from "../dist/change-feed.js";

const change = (cursor, entityId = "farm-1") => ({
  cursor,
  entityType: "farm",
  entityId,
  changeType: "updated",
  payload: { id: entityId, name: "Farm " + cursor },
  createdAt: "2026-12-10T00:00:00.000Z"
});

function memoryStore(initial = "0") {
  let cursor = initial;
  const applied = [];
  return {
    applied,
    async getCursor() { return cursor; },
    async applyPage(_tenantId, after, page) {
      assert.equal(cursor, after, "store must reject stale cursor application");
      for (const item of page.data) applied.push(item);
      cursor = page.nextCursor;
    }
  };
}

test("pull applies ordered pages and advances cursor only after each page", async () => {
  const store = memoryStore("10");
  const requests = [];
  const transport = {
    async fetchChanges(_tenantId, after, limit) {
      requests.push({ after, limit });
      if (after === "10") return { data: [change("11"), change("12", "plot-1")], nextCursor: "12", hasMore: true };
      return { data: [change("13", "cycle-1")], nextCursor: "13", hasMore: false };
    }
  };
  const result = await pullChangeFeed("tenant-1", transport, store, { pageSize: 2 });
  assert.deepEqual(requests, [{ after: "10", limit: 2 }, { after: "12", limit: 2 }]);
  assert.deepEqual(result, { status: "complete", pagesApplied: 2, changesApplied: 3, cursor: "13" });
  assert.equal(store.applied.length, 3);
});

test("bounded pull pauses and resumes from the committed cursor", async () => {
  const store = memoryStore("20");
  const transport = {
    async fetchChanges(_tenantId, after) {
      return after === "20"
        ? { data: [change("21")], nextCursor: "21", hasMore: true }
        : { data: [change("22")], nextCursor: "22", hasMore: false };
    }
  };
  const first = await pullChangeFeed("tenant-1", transport, store, { maxPagesPerRun: 1 });
  assert.deepEqual(first, { status: "paused", pagesApplied: 1, changesApplied: 1, cursor: "21" });
  const second = await pullChangeFeed("tenant-1", transport, store);
  assert.deepEqual(second, { status: "complete", pagesApplied: 1, changesApplied: 1, cursor: "22" });
});

test("invalid or non-monotonic page is rejected before store application", async () => {
  const store = memoryStore("30");
  const transport = {
    async fetchChanges() {
      return { data: [change("32"), change("31")], nextCursor: "31", hasMore: false };
    }
  };
  await assert.rejects(pullChangeFeed("tenant-1", transport, store), /strictly increasing/);
  assert.equal(store.applied.length, 0);
  assert.equal(await store.getCursor(), "30");
});

test("lease checkpoint loss after fetch prevents page application", async () => {
  const store = memoryStore("40");
  let checks = 0;
  const transport = { async fetchChanges() { return { data: [change("41")], nextCursor: "41", hasMore: false }; } };
  await assert.rejects(pullChangeFeed("tenant-1", transport, store, {
    checkpoint: async () => { checks++; if (checks === 2) throw new Error("lease lost"); }
  }), /lease lost/);
  assert.equal(store.applied.length, 0);
  assert.equal(await store.getCursor(), "40");
});

test("empty page preserves cursor and completes", async () => {
  const store = memoryStore("50");
  const result = await pullChangeFeed("tenant-1", { fetchChanges: async () => ({ data: [], nextCursor: "50", hasMore: false }) }, store);
  assert.deepEqual(result, { status: "complete", pagesApplied: 0, changesApplied: 0, cursor: "50" });
});

test("HTTP transport sends tenant-scoped cursor and bearer token", async () => {
  let captured;
  const transport = createHttpChangeFeedTransport({
    baseUrl: "https://api.example.test/",
    getAccessToken: async () => "test-token",
    getDeviceCredential: async () => "device-credential",
    fetchImpl: async (url, init) => {
      captured = {
        url: String(url),
        authorization: new Headers(init?.headers).get("authorization"),
        deviceCredential: new Headers(init?.headers).get("x-device-credential")
      };
      return new Response(JSON.stringify({ data: [change("61")], nextCursor: "61", hasMore: false }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
  });
  const page = await transport.fetchChanges("tenant/one", "60", 25);
  assert.equal(captured.url, "https://api.example.test/api/v1/tenants/tenant%2Fone/sync/changes?after=60&limit=25");
  assert.equal(captured.authorization, "Bearer test-token");
  assert.equal(captured.deviceCredential, "device-credential");
  assert.equal(page.nextCursor, "61");
});

test("HTTP transport surfaces authorization and server errors", async () => {
  const transport = createHttpChangeFeedTransport({
    baseUrl: "https://api.example.test",
    getAccessToken: async () => "test-token",
    getDeviceCredential: async () => "device-credential",
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "Forbidden" } }), {
      status: 403, headers: { "content-type": "application/json" }
    })
  });
  await assert.rejects(transport.fetchChanges("tenant-1", "0", 100), error =>
    error instanceof ChangeFeedHttpError && error.status === 403 && error.message === "Forbidden"
  );
});

test("validator rejects invalid cursor range and malformed metadata", () => {
  assert.throws(() => validateChangeFeedPage("9223372036854775808", 10, {
    data: [], nextCursor: "9223372036854775808", hasMore: false
  }), /cursor/);
  assert.throws(() => validateChangeFeedPage("0", 10, {
    data: [], nextCursor: "1", hasMore: false
  }), /nextCursor/);
});
