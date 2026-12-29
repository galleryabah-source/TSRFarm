import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { buildApp } from "../src/app.js";

type PolicyRoute = {
  number: number;
  method: string;
  path: string;
  policyKind: string;
  permission: string | null;
  additionalGuard: string | null;
  sourceModule: string | null;
  reviewStatus: string;
  testEvidence?: Array<{
    category: string;
    file: string;
    test: string;
    assertion: string;
  }>;
};

type PolicyContract = {
  schemaVersion: number;
  inventoryCount: number;
  acceptanceStatus: string;
  routes: PolicyRoute[];
};

const contractUrl = new URL("../../../docs/ROUTE_AUTHORIZATION_POLICY_CONTRACT_A26.json", import.meta.url);

test("A26 policy contract route identities exactly match Fastify registrations", async () => {
  const contract = JSON.parse(await readFile(contractUrl, "utf8")) as PolicyContract;
  const app = buildApp({} as Pool);
  const registered = new Set<string>();

  app.addHook("onRoute", route => {
    if (!route.url.startsWith("/api/v1/")) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // Fastify's implicit HEAD handler reuses GET and is excluded by the
      // canonical route inventory convention.
      if (method === "HEAD") continue;
      registered.add(`${method.toUpperCase()} ${route.url}`);
    }
  });

  try {
    await app.ready();
    const contractRoutes = contract.routes.map(route => `${route.method.toUpperCase()} ${route.path}`);
    const contractSet = new Set(contractRoutes);

    assert.equal(contract.schemaVersion, 2);
    assert.equal(contract.acceptanceStatus, "OPEN");
    assert.equal(contract.inventoryCount, 116);
    assert.equal(contract.routes.length, contract.inventoryCount);
    assert.equal(contractSet.size, contractRoutes.length, "A26 contract contains duplicate route identities");

    const missing = [...registered].filter(route => !contractSet.has(route)).sort();
    const undocumented = [...contractSet].filter(route => !registered.has(route)).sort();
    assert.deepEqual(missing, [], `registered routes missing from A26 contract: ${missing.join(", ")}`);
    assert.deepEqual(undocumented, [], `A26 contract contains routes not registered by Fastify: ${undocumented.join(", ")}`);

    for (const [index, route] of contract.routes.entries()) {
      assert.equal(route.number, index + 1, `route numbering drift at entry ${index + 1}`);
      assert.ok(route.reviewStatus === "UNREVIEWED" || route.reviewStatus === "REVIEWED",
        `invalid review status for ${route.method} ${route.path}`);
      assert.ok(route.policyKind.length > 0, `missing policy kind for ${route.method} ${route.path}`);
      if (route.testEvidence !== undefined) {
        assert.ok(Array.isArray(route.testEvidence), `testEvidence must be an array for ${route.method} ${route.path}`);
        for (const evidence of route.testEvidence) {
          assert.ok(evidence.category.trim().length > 0, `test evidence category is required for ${route.method} ${route.path}`);
          assert.ok(evidence.file.trim().length > 0, `test evidence file is required for ${route.method} ${route.path}`);
          assert.ok(evidence.test.trim().length > 0, `test evidence title is required for ${route.method} ${route.path}`);
          assert.ok(evidence.assertion.trim().length > 0, `test evidence assertion is required for ${route.method} ${route.path}`);
        }
      }
      if (route.reviewStatus === "UNREVIEWED") {
        assert.equal(route.policyKind, "unclassified", `unreviewed route must not claim a policy: ${route.method} ${route.path}`);
        assert.equal(route.permission, null, `unreviewed route must not claim a permission: ${route.method} ${route.path}`);
      } else {
        assert.notEqual(route.policyKind, "unclassified", `reviewed route must have an explicit policy: ${route.method} ${route.path}`);
        assert.ok(route.sourceModule?.length, `reviewed route must identify its handler module: ${route.method} ${route.path}`);
        assert.ok(route.additionalGuard?.length, `reviewed route must document its implemented guard: ${route.method} ${route.path}`);
        if (route.policyKind.startsWith("tenant_permission")) {
          assert.ok(route.permission?.length, `tenant route must declare its implemented permission: ${route.method} ${route.path}`);
        } else {
          assert.equal(route.permission, null, `non-tenant route must not declare a tenant permission: ${route.method} ${route.path}`);
        }
      }
    }
    assert.equal(contract.routes.filter(route => route.reviewStatus === "REVIEWED").length, contract.inventoryCount,
      "every route identity must have a reviewed handler-derived authorization policy before A26 acceptance");
  } finally {
    await app.close();
  }
});
