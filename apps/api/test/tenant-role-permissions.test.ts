import test from "node:test";
import assert from "node:assert/strict";
import { roleCan, type TenantPermission } from "../src/auth/tenant-context.js";

const permissions: TenantPermission[] = [
  "farm:read", "farm:write",
  "plot:read", "plot:write", "plot:archive",
  "cycle:read", "cycle:write",
  "observation:read", "observation:write",
  "care_task:read", "care_task:write", "care_task:complete", "care_task:assess",
  "treatment:read", "treatment:write",
  "harvest:read", "harvest:write",
  "ledger:read", "ledger:write",
  "costing:manage",
  "sync:push", "sync:pull", "device:manage",
  "plant_health:read", "plant_health:write", "plant_health:assess",
  "soil_health:read", "soil_health:write", "soil_health:interpret",
  "analytics:read"
];

const expected: Record<string, readonly TenantPermission[]> = {
  owner: permissions,
  admin: permissions,
  farm_manager: [
    "farm:read", "farm:write", "plot:read", "plot:write", "plot:archive",
    "cycle:read", "cycle:write", "observation:read", "observation:write",
    "care_task:read", "care_task:write", "care_task:complete",
    "treatment:read", "treatment:write", "harvest:read", "harvest:write",
    "ledger:read", "ledger:write", "sync:push", "sync:pull",
    "plant_health:read", "plant_health:write", "soil_health:read",
    "soil_health:write", "analytics:read"
  ],
  agronomist: [
    "farm:read", "plot:read", "plot:write", "cycle:read", "cycle:write",
    "observation:read", "observation:write",
    "care_task:read", "care_task:write", "care_task:complete", "care_task:assess",
    "treatment:read", "treatment:write", "harvest:read", "ledger:read",
    "sync:push", "sync:pull",
    "plant_health:read", "plant_health:write", "plant_health:assess",
    "soil_health:read", "soil_health:write", "soil_health:interpret",
    "analytics:read"
  ],
  field_worker: [
    "farm:read", "plot:read", "cycle:read", "observation:read", "observation:write",
    "care_task:read", "care_task:complete", "treatment:read",
    "harvest:read", "harvest:write", "sync:push", "sync:pull",
    "plant_health:read", "plant_health:write", "soil_health:read", "soil_health:write"
  ],
  viewer: [
    "farm:read", "plot:read", "cycle:read", "observation:read",
    "care_task:read", "treatment:read", "harvest:read", "ledger:read",
    "sync:pull", "plant_health:read", "soil_health:read", "analytics:read"
  ]
};

test("tenant role authorization matches the reviewed permission contract", () => {
  for (const [role, allowed] of Object.entries(expected)) {
    const allowedSet = new Set(allowed);
    for (const permission of permissions) {
      assert.equal(
        roleCan(role, permission),
        allowedSet.has(permission),
        `Unexpected authorization result for role=${role}, permission=${permission}`
      );
    }
  }
});

test("unknown roles fail closed for every tenant permission", () => {
  for (const permission of permissions) {
    assert.equal(roleCan("unknown_role", permission), false);
  }
});

test("permission contract contains no duplicate capability identifiers", () => {
  assert.equal(new Set(permissions).size, permissions.length);
});
