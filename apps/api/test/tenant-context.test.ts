import test from "node:test";
import assert from "node:assert/strict";
import { roleCan, type TenantPermission } from "../src/auth/tenant-context.js";

test("tenant role matrix grants exactly the declared least-privilege permissions", () => {
  const permissions: TenantPermission[] = [
    "farm:read", "farm:write",
    "plot:read", "plot:write", "plot:archive",
    "cycle:read", "cycle:write",
    "observation:read", "observation:write",
    "sync:push", "sync:pull",
    "device:manage"
  ];

  const expected: Record<string, ReadonlySet<TenantPermission>> = {
    owner: new Set(permissions),
    admin: new Set(permissions),
    farm_manager: new Set([
      "farm:read", "farm:write",
      "plot:read", "plot:write", "plot:archive",
      "cycle:read", "cycle:write",
      "observation:read", "observation:write",
      "sync:push", "sync:pull"
    ]),
    agronomist: new Set([
      "farm:read", "plot:read", "plot:write",
      "cycle:read", "cycle:write",
      "observation:read", "observation:write",
      "sync:push", "sync:pull"
    ]),
    field_worker: new Set([
      "farm:read", "plot:read", "cycle:read",
      "observation:read", "observation:write",
      "sync:push", "sync:pull"
    ]),
    viewer: new Set([
      "farm:read", "plot:read", "cycle:read",
      "observation:read", "sync:pull"
    ])
  };

  for (const [role, allowed] of Object.entries(expected)) {
    for (const permission of permissions) {
      assert.equal(
        roleCan(role, permission),
        allowed.has(permission),
        `unexpected permission ${permission} for role ${role}`
      );
    }
  }

  for (const permission of permissions) {
    assert.equal(roleCan("unknown", permission), false,
      `unknown roles must fail closed for ${permission}`);
  }
});
