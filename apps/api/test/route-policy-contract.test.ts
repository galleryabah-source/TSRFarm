import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

type PolicyRoute = {
  number: number;
  method: string;
  path: string;
  policyKind: string;
  permission: string | null;
  additionalGuard: string;
  sourceModule: string;
};

test("machine-readable authorization contract matches registered route inventory", async () => {
  const contractUrl = new URL("../../../docs/ROUTE_AUTHORIZATION_POLICY_CONTRACT.json", import.meta.url);
  const inventoryUrl = new URL("./route-inventory.test.ts", import.meta.url);
  const contract = JSON.parse(await readFile(contractUrl, "utf8")) as {
    schemaVersion: number;
    inventoryCount: number;
    acceptanceStatus: string;
    policyKinds: string[];
    routes: PolicyRoute[];
  };
  const inventorySource = await readFile(inventoryUrl, "utf8");
  const registeredInventory = [...inventorySource.matchAll(
    /\{ method: "([A-Z]+)", url: "([^"]+)" \}/g
  )].map((match) => `${match[1]} ${match[2]}`);

  assert.equal(contract.schemaVersion, 1);
  assert.equal(contract.acceptanceStatus, "OPEN",
    "static inventory must not be mistaken for runtime security acceptance");
  assert.equal(contract.inventoryCount, 91);
  assert.equal(contract.routes.length, contract.inventoryCount);
  assert.equal(new Set(registeredInventory).size, registeredInventory.length,
    "route registration inventory must not contain duplicates");
  assert.equal(new Set(contract.routes.map((route) => `${route.method} ${route.path}`)).size,
    contract.routes.length, "policy contract must not contain duplicate method/path pairs");

  const allowedKinds = new Set(contract.policyKinds);
  for (const [index, route] of contract.routes.entries()) {
    assert.equal(route.number, index + 1, "route numbering must remain contiguous");
    assert.ok(allowedKinds.has(route.policyKind), `unknown policy kind for ${route.method} ${route.path}`);
    assert.ok(route.additionalGuard.length > 0, `missing guard description for ${route.method} ${route.path}`);
    assert.ok(route.sourceModule.length > 0, `missing source module for ${route.method} ${route.path}`);
    if (route.policyKind === "public" || route.policyKind === "oidc_identity") {
      assert.equal(route.permission, null, `non-tenant route unexpectedly declares tenant permission: ${route.path}`);
    } else {
      assert.ok(route.permission, `tenant route is missing base permission: ${route.method} ${route.path}`);
    }
  }

  assert.deepEqual(
    contract.routes.map((route) => `${route.method} ${route.path}`).sort(),
    registeredInventory.sort(),
    "machine-readable policy contract must cover exactly the registered route inventory"
  );
});
