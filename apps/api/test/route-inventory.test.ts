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
  { method: "GET", url: "/api/v1/tenants/:tenantId/farms/:farmId/planting-cycles/performance" },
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
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations/:clientMutationId/media" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-templates" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-templates" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/apply-template" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-calendar" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/assignment" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/start" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/complete" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/cancel" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/activities" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/movements" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/movements" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/stocktakes" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/stocktakes" },

  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/inventory-receipt" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/traceability" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/payments" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/payments" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/status" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/plots/:plotId/soil-samples" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/plots/:plotId/soil-samples" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/interpretation-context" },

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

function routeKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${url}`;
}

test("registered API routes exactly match the reviewed authorization inventory", async () => {
  const app = buildApp({} as Pool);
  const registeredRoutes = new Set<string>();

  // Fastify invokes onRoute as plugins register routes during app.ready().
  // Collect the actual registration set, not just positive hasRoute lookups.
  app.addHook("onRoute", (route) => {
    if (!route.url.startsWith("/api/v1/")) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // Fastify automatically exposes HEAD for GET routes unless disabled.
      // HEAD reuses the GET handler and does not represent an independent
      // authorization implementation or a separately declared API route.
      if (method === "HEAD") continue;
      registeredRoutes.add(routeKey(method, route.url));
    }
  });

  try {
    await app.ready();
    const expected = new Set(expectedRoutes.map(route => routeKey(route.method, route.url)));
    assert.equal(expected.size, expectedRoutes.length, "authorization inventory contains duplicate routes");
    assert.equal(expectedRoutes.length, 74, "reviewed route inventory count changed");

    const missing = [...expected].filter(route => !registeredRoutes.has(route)).sort();
    const undocumented = [...registeredRoutes].filter(route => !expected.has(route)).sort();

    assert.deepEqual(missing, [], `registered API routes missing from Fastify: ${missing.join(", ")}`);
    assert.deepEqual(undocumented, [], `undocumented API routes detected: ${undocumented.join(", ")}`);
    assert.equal(registeredRoutes.size, expected.size, "registered API route count differs from reviewed inventory");
  } finally {
    await app.close();
  }
});
