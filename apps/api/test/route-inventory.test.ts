import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";

// This is a route-registration drift guard, not a substitute for route-level
// authorization tests. Keep it aligned with docs/ROUTE_AUTHORIZATION_MATRIX_2026-12-19.md.
const expectedRoutes: Array<{ method: string; url: string }> = [
  { method: "GET", url: "/api/v1/crops" },
  { method: "GET", url: "/api/v1/crops/:code" },
  { method: "GET", url: "/api/v1/identity/me" },

  { method: "GET", url: "/api/v1/tenants/:tenantId/farms" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/farms" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/farms/:farmId" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/farms/:farmId/plots" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/farms/:farmId/plots" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/farms/:farmId/plots/:plotId/archive" },

  { method: "GET", url: "/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/status" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events" },

  { method: "GET", url: "/api/v1/tenants/:tenantId/sync/devices" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/devices" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/devices/:deviceId/enrollment/reissue" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/devices/:deviceId/activate" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/devices/:deviceId/credentials/rotate" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/sync/devices/:deviceId/assignment" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/devices/:deviceId/revoke" },

  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/batches" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/sync/changes" },

  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/bootstrap" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/complete" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/invalidate" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items" }
];

test("registered API routes match the reviewed authorization inventory", async () => {
  const app = buildApp({} as Pool);
  try {
    await app.ready();
    for (const route of expectedRoutes) {
      assert.equal(
        app.hasRoute({ method: route.method, url: route.url }),
        true,
        `missing registered route: ${route.method} ${route.url}`
      );
    }
    assert.equal(expectedRoutes.length, 31, "reviewed route inventory count changed");
  } finally {
    await app.close();
  }
});
