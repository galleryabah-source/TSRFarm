import test from "node:test";
import assert from "node:assert/strict";
import { roleCan, type TenantPermission } from "../src/auth/tenant-context.js";

test("tenant role matrix grants exactly the declared least-privilege permissions", () => {
  const permissions: TenantPermission[] = [
    "farm:read", "farm:write", "plot:read", "plot:write", "plot:archive",
    "cycle:read", "cycle:write", "observation:read", "observation:write",
    "care_task:read", "care_task:write", "care_task:complete", "care_task:assess",
    "treatment:read", "treatment:write", "harvest:read", "harvest:write",
    "ledger:read", "ledger:write", "costing:manage", "sync:push", "sync:pull", "device:manage",
    "plant_health:read", "plant_health:write", "plant_health:assess",
    "soil_health:read", "soil_health:write", "soil_health:interpret", "analytics:read"
  ];

  const expected: Record<string, ReadonlySet<TenantPermission>> = {
    owner: new Set(permissions),
    admin: new Set(permissions),
    farm_manager: new Set(permissions.filter(permission => !["costing:manage", "device:manage", "plant_health:assess", "care_task:assess", "soil_health:interpret"].includes(permission))),
    agronomist: new Set([
      "farm:read", "plot:read", "plot:write", "cycle:read", "cycle:write",
      "observation:read", "observation:write", "care_task:read", "care_task:write",
      "care_task:complete", "care_task:assess", "treatment:read", "treatment:write", "harvest:read",
      "ledger:read", "sync:push", "sync:pull", "plant_health:read", "plant_health:write", "plant_health:assess",
      "soil_health:read", "soil_health:write", "soil_health:interpret", "analytics:read"
    ]),
    field_worker: new Set([
      "farm:read", "plot:read", "cycle:read", "observation:read", "observation:write",
      "care_task:read", "care_task:complete", "treatment:read", "harvest:read",
      "harvest:write", "sync:push", "sync:pull", "plant_health:read", "plant_health:write", "soil_health:read", "soil_health:write"
    ]),
    viewer: new Set([
      "farm:read", "plot:read", "cycle:read", "observation:read", "care_task:read",
      "treatment:read", "harvest:read", "ledger:read", "sync:pull", "plant_health:read", "soil_health:read", "analytics:read"
    ])
  };

  for (const [role, allowed] of Object.entries(expected)) {
    for (const permission of permissions) {
      assert.equal(roleCan(role, permission), allowed.has(permission),
        `unexpected permission ${permission} for role ${role}`);
    }
  }
  for (const permission of permissions) {
    assert.equal(roleCan("unknown", permission), false,
      `unknown roles must fail closed for ${permission}`);
  }
});


test("production costing policy management is restricted to tenant owner and admin", () => {
  for (const role of ["owner", "admin", "farm_manager", "agronomist", "field_worker", "viewer", "unknown"]) {
    assert.equal(roleCan(role, "costing:manage"), role === "owner" || role === "admin",
      `unexpected costing policy management permission for ${role}`);
  }
});

test("agricultural decision-support evidence requires both plant-health and soil-interpretation authority", () => {
  const permitted = ["owner", "admin", "agronomist"];
  for (const role of ["owner", "admin", "farm_manager", "agronomist", "field_worker", "viewer", "unknown"]) {
    const allowed = roleCan(role, "plant_health:read") &&
      roleCan(role, "soil_health:interpret") &&
      roleCan(role, "cycle:read");
    assert.equal(allowed, permitted.includes(role),
      `decision-support evidence permission mismatch for ${role}`);
  }
});
