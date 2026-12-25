import test from "node:test";
import assert from "node:assert/strict";
import { isApiProxyRouteAllowed } from "../src/lib/api-proxy-routes.mjs";

const tenant = "11111111-1111-4111-8111-111111111111";
const farm = "22222222-2222-4222-8222-222222222222";
const plot = "33333333-3333-4333-8333-333333333333";
const cycle = "44444444-4444-4444-8444-444444444444";
const policy = "55555555-5555-4555-8555-555555555555";

const allowed = [
  [["crops"], "GET"],
  [["tenants", tenant, "farms"], "GET"],
  [["tenants", tenant, "farms"], "POST"],
  [["tenants", tenant, "farms", farm, "plots"], "GET"],
  [["tenants", tenant, "farms", farm, "plots"], "POST"],
  [["tenants", tenant, "farms", farm, "plots", plot], "PATCH"],
  [["tenants", tenant, "plots", plot, "planting-cycles"], "GET"],
  [["tenants", tenant, "plots", plot, "planting-cycles"], "POST"],
  [["tenants", tenant, "planting-cycles", cycle, "status"], "POST"],
  [["tenants", tenant, "planting-cycles", cycle, "observations"], "GET"],
  [["tenants", tenant, "planting-cycles", cycle, "observations"], "POST"],
  [["tenants", tenant, "planting-cycles", cycle, "field-guide"], "GET"],
  [["tenants", tenant, "analytics", "overview"], "GET"],
  [["tenants", tenant, "analytics", "trends"], "GET"],
  [["tenants", tenant, "production-costing-policies"], "GET"],
  [["tenants", tenant, "production-costing-policies"], "POST"],
  [["tenants", tenant, "production-costing-policies", policy], "GET"],
  [["tenants", tenant, "production-costing-policies", policy, "rules"], "POST"],
  [["tenants", tenant, "production-costing-policies", policy, "approve"], "POST"],
  [["tenants", tenant, "sync", "bootstrap"], "POST"],
  [["tenants", tenant, "sync", "bootstrap", cycle, "items"], "GET"],
  [["tenants", tenant, "sync", "batches"], "POST"],
  [["tenants", tenant, "sync", "changes"], "GET"]
];

for (const [path, method] of allowed) {
  test(`allows ${method} /api/v1/${path.join("/")}`, () => {
    assert.equal(isApiProxyRouteAllowed(path, method), true);
  });
}

const denied = [
  [[], "GET"],
  [["crops"], "POST"],
  [["tenants", "not-a-uuid", "farms"], "GET"],
  [["tenants", tenant, "farms", "not-a-uuid", "plots"], "GET"],
  [["tenants", tenant, "farms", farm, "plots", "not-a-uuid"], "PATCH"],
  [["tenants", tenant, "planting-cycles", cycle, "observations"], "DELETE"],
  [["tenants", tenant, "analytics", "export"], "GET"],
  [["tenants", tenant, "production-costing-policies", policy, "delete"], "POST"],
  [["tenants", tenant, "sync", "bootstrap", "not-a-uuid", "items"], "GET"],
  [["tenants", tenant, "sync", "changes"], "POST"],
  [["tenants", tenant, "farms", farm, "plots", plot, "unexpected"], "PATCH"]
];

for (const [path, method] of denied) {
  test(`denies ${method} /api/v1/${path.join("/") || "(empty)"}`, () => {
    assert.equal(isApiProxyRouteAllowed(path, method), false);
  });
}
