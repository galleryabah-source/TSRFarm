import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";

// This is a route-registration drift guard, not a substitute for route-level
// authorization tests. Keep it aligned with docs/ROUTE_AUTHORIZATION_MATRIX_2026-12-19.md.
const expectedRoutes: Array<{ method: string; url: string }> = [
  { method: "GET", url: "/api/v1/crops" },
  { method: "GET", url: "/api/v1/crops/:code" },
  { method: "GET", url: "/api/v1/identity/me" },

  { method: "GET", url: "/api/v1/tenants/:tenantId/command-center" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/analytics/overview" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/analytics/trends" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/farm-inputs" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/farm-inputs" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/farm-inputs/:itemId/movements" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/farm-inputs/:itemId/receipts" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/farm-inputs/:itemId/consumptions" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/production-costing-policies" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/readiness" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/decision-evidence" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/production-costing-policies" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/rules" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/production-costing-policies/:policyId/approve" },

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
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations/:clientMutationId/media" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-timeline" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-intelligence" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-calendar" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-templates" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-templates" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/apply-template" },
  { method: "PATCH", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/assignment" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/start" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/complete" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/cancel" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/activities" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/media" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/media/upload-intents" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/performance" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/stock-lot" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots" },
  { method: "GET", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales" },
  { method: "POST", url: "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales" },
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

test("authorization manifest exactly matches the executable route inventory", () => {
  const manifest = readFileSync(
    new URL("../../../docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md", import.meta.url),
    "utf8"
  );
  const documentedRoutes = [...manifest.matchAll(
    /^\|\s*\d+\s*\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`\s*\|/gm
  )].map((match) => routeKey(match[1]!, match[2]!));
  const executableRoutes = expectedRoutes.map((route) => routeKey(route.method, route.url));
  const policyRows = [...manifest.matchAll(
    /^\|\s*\d+\s*\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*`([^`]+)`\s*\|$/gm
  )];
  const allowedPolicyKinds = new Set([
    "public",
    "oidc_identity",
    "tenant_permission",
    "tenant_permission_plus_role_guard",
    "tenant_permission_plus_device",
    "tenant_permission_conditional"
  ]);
  assert.equal(policyRows.length, 91, "every route must have a complete policy classification");
  for (const row of policyRows) {
    const policyKind = row[3]!;
    const permission = row[4]!.trim();
    const additionalGuard = row[5]!.trim();
    const sourceModule = row[6]!.trim();
    assert.ok(allowedPolicyKinds.has(policyKind), `unknown authorization policy kind: ${policyKind}`);
    assert.ok(permission.length > 0, "authorization permission classification must not be blank");
    assert.ok(additionalGuard.length > 0, "authorization additional guard must not be blank");
    assert.ok(sourceModule.length > 0, "authorization source module must not be blank");
    if (policyKind === "public" || policyKind === "oidc_identity") {
      assert.equal(permission, "—", `${policyKind} routes must explicitly declare no tenant permission`);
    } else {
      assert.notEqual(permission, "—", `${policyKind} routes must declare a permission`);
    }
  }

  assert.equal(documentedRoutes.length, 91, "authorization manifest must document exactly 91 routes");
  assert.equal(new Set(documentedRoutes).size, documentedRoutes.length,
    "authorization manifest contains duplicate method/path entries");
  assert.deepEqual(
    [...documentedRoutes].sort(),
    [...executableRoutes].sort(),
    "authorization manifest drifted from the executable route inventory"
  );
});


test("decision-support evidence manifest preserves all three authorization gates", () => {
  const manifest = readFileSync(
    new URL("../../../docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md", import.meta.url),
    "utf8"
  );
  const route = manifest.split("\\n").find(line =>
    line.includes("/decision-support-evidence") && line.startsWith("| 38 |")
  );
  assert.ok(route, "decision-support evidence route must have a manifest row");
  assert.match(route, /\| `tenant_permission_plus_role_guard` \| `plant_health:read` \|/);
  assert.match(route, /roleCan\(soil_health:interpret\)/);
  assert.match(route, /roleCan\(cycle:read\)/);
});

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
    assert.equal(expectedRoutes.length, 91, "reviewed route inventory count changed");

    const missing = [...expected].filter(route => !registeredRoutes.has(route)).sort();
    const undocumented = [...registeredRoutes].filter(route => !expected.has(route)).sort();

    assert.deepEqual(missing, [], `registered API routes missing from Fastify: ${missing.join(", ")}`);
    assert.deepEqual(undocumented, [], `undocumented API routes detected: ${undocumented.join(", ")}`);
    assert.equal(registeredRoutes.size, expected.size, "registered API route count differs from reviewed inventory");
  } finally {
    await app.close();
  }
});
