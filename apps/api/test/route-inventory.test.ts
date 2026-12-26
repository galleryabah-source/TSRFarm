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


test("runtime test mapping covers every manifest route and references existing suites", () => {
  const manifest = readFileSync(
    new URL("../../../docs/ROUTE_AUTHORIZATION_MANIFEST_2026-12-24.md", import.meta.url),
    "utf8"
  );
  const matrix = JSON.parse(readFileSync(
    new URL("../../../docs/ROUTE_RUNTIME_TEST_MATRIX_2026-12-26.json", import.meta.url),
    "utf8"
  )) as {
    status: string;
    manifest_route_count: number;
    entries: Array<{
      route_id: number;
      method: string;
      route: string;
      candidate_test_suites: string[];
      evidence_status: string;
      candidate_test_names?: string[];
      runtime_acceptance?: {
        test_suite: string;
        test_name: string;
        exact_head_sha: string;
        ci_run_id: number;
        ci_job: string;
        assertions: string[];
        scope_note: string;
      };
      contract_acceptance?: {
        evidence_kind: string;
        test_suite: string;
        test_name: string;
        exact_head_sha: string;
        ci_run_id: number;
        ci_job: string;
        assertions: string[];
        scope_note: string;
      };
    }>;
  };
  const manifestRows = [...manifest.matchAll(
    /^\|\s*(\d+)\s*\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`\s*\|/gm
  )].map((match) => ({
    route_id: Number(match[1]),
    method: match[2]!,
    route: match[3]!
  }));

  assert.equal(matrix.status, "OPEN_NOT_ACCEPTANCE",
    "candidate mapping must not silently become authorization acceptance");
  assert.equal(matrix.manifest_route_count, 91);
  assert.equal(matrix.entries.length, manifestRows.length,
    "every manifest route must have one runtime test mapping row");
  assert.equal(new Set(matrix.entries.map((entry) => entry.route_id)).size, matrix.entries.length,
    "runtime test mapping contains duplicate route IDs");

  const manifestById = new Map(manifestRows.map((row) => [row.route_id, row]));
  for (const entry of matrix.entries) {
    const manifestRow = manifestById.get(entry.route_id);
    assert.ok(manifestRow, `runtime mapping references unknown route ID ${entry.route_id}`);
    assert.equal(entry.method, manifestRow.method, `method drift for route ID ${entry.route_id}`);
    assert.equal(entry.route, manifestRow.route, `path drift for route ID ${entry.route_id}`);
    assert.ok(entry.candidate_test_suites.length > 0,
      `route ID ${entry.route_id} has no candidate test suite`);
    if (entry.evidence_status === "route_handler_contract_accepted") {
      assert.ok(entry.contract_acceptance, `contract-accepted route ID ${entry.route_id} requires handler evidence`);
      assert.equal(entry.contract_acceptance.evidence_kind, "http_handler_unit_with_mocked_database",
        `route ID ${entry.route_id} must identify its mocked-database evidence scope`);
      assert.equal(entry.contract_acceptance.test_suite, entry.candidate_test_suites[0]);
      assert.match(entry.contract_acceptance.exact_head_sha, /^[a-f0-9]{40}$/);
      assert.ok(Number.isInteger(entry.contract_acceptance.ci_run_id) && entry.contract_acceptance.ci_run_id > 0);
      assert.ok(entry.contract_acceptance.assertions.length > 0);
      assert.ok(entry.contract_acceptance.scope_note.includes("does not prove live PostgreSQL"),
        `route ID ${entry.route_id} must state its database evidence limitation`);
    } else if (entry.evidence_status === "route_runtime_accepted") {
      assert.ok(entry.runtime_acceptance, `accepted route ID ${entry.route_id} requires runtime evidence`);
      assert.equal(entry.runtime_acceptance.test_suite, entry.candidate_test_suites[0],
        `accepted route ID ${entry.route_id} evidence suite must match its candidate suite`);
      assert.ok(entry.runtime_acceptance.test_name.length > 0,
        `accepted route ID ${entry.route_id} requires a named runtime test`);
      assert.match(entry.runtime_acceptance.exact_head_sha, /^[a-f0-9]{40}$/,
        `accepted route ID ${entry.route_id} requires an exact commit SHA`);
      assert.ok(Number.isInteger(entry.runtime_acceptance.ci_run_id) && entry.runtime_acceptance.ci_run_id > 0,
        `accepted route ID ${entry.route_id} requires a CI run ID`);
      assert.ok(entry.runtime_acceptance.assertions.length > 0,
        `accepted route ID ${entry.route_id} requires explicit assertions`);
      assert.ok(entry.runtime_acceptance.scope_note.length > 0,
        `accepted route ID ${entry.route_id} requires an applicability note`);
    } else {
      assert.equal(entry.evidence_status, "suite_candidate_only_not_route_accepted",
        `route ID ${entry.route_id} must not be accepted from suite-name mapping alone`);
      assert.equal(entry.runtime_acceptance, undefined,
        `candidate route ID ${entry.route_id} must not carry runtime acceptance evidence`);
      assert.equal(entry.contract_acceptance, undefined,
        `candidate route ID ${entry.route_id} must not carry handler contract evidence`);
    }

    for (const suite of entry.candidate_test_suites) {
      assert.match(suite, /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.test\.ts$/,
        `invalid candidate test suite name for route ID ${entry.route_id}`);
      const suiteSource = readFileSync(new URL(`./${suite}`, import.meta.url), "utf8");
      assert.match(suiteSource, /\btest\s*\(/,
        `candidate suite ${suite} has no executable node:test case`);
      for (const candidateName of entry.candidate_test_names ?? []) {
        assert.ok(
          suiteSource.includes(`test("${candidateName}"`) || suiteSource.includes(`test('${candidateName}'`),
          `candidate test "${candidateName}" is not declared in ${suite}`
        );
      }
      if (entry.runtime_acceptance) {
        assert.ok(
          suiteSource.includes(`test("${entry.runtime_acceptance.test_name}"`) ||
          suiteSource.includes(`test('${entry.runtime_acceptance.test_name}'`),
          `accepted runtime test "${entry.runtime_acceptance.test_name}" is not declared in ${suite}`
        );
      }
      if (entry.contract_acceptance) {
        assert.equal(entry.contract_acceptance.test_suite, suite);
        assert.ok(
          suiteSource.includes(`test("${entry.contract_acceptance.test_name}"`) ||
          suiteSource.includes(`test('${entry.contract_acceptance.test_name}'`),
          `accepted handler contract test "${entry.contract_acceptance.test_name}" is not declared in ${suite}`
        );
      }
    }
  }
});
