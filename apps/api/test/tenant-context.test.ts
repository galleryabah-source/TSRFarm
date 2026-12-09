import test from "node:test";
import assert from "node:assert/strict";
import { roleCan } from "../src/auth/tenant-context.js";

test("tenant role matrix grants least privilege", () => {
  assert.equal(roleCan("owner", "farm:write"), true);
  assert.equal(roleCan("admin", "plot:archive"), true);
  assert.equal(roleCan("farm_manager", "farm:write"), true);
  assert.equal(roleCan("agronomist", "plot:write"), true);
  assert.equal(roleCan("agronomist", "plot:archive"), false);
  assert.equal(roleCan("field_worker", "farm:read"), true);
  assert.equal(roleCan("field_worker", "plot:write"), false);
  assert.equal(roleCan("viewer", "plot:read"), true);
  assert.equal(roleCan("viewer", "farm:write"), false);
  assert.equal(roleCan("owner", "cycle:write"), true);
  assert.equal(roleCan("agronomist", "observation:write"), true);
  assert.equal(roleCan("field_worker", "observation:write"), true);
  assert.equal(roleCan("field_worker", "cycle:write"), false);
  assert.equal(roleCan("viewer", "observation:read"), true);
  assert.equal(roleCan("viewer", "observation:write"), false);
  assert.equal(roleCan("owner", "sync:push"), true);
  assert.equal(roleCan("field_worker", "sync:push"), true);
  assert.equal(roleCan("viewer", "sync:pull"), true);
  assert.equal(roleCan("viewer", "sync:push"), false);
  assert.equal(roleCan("unknown", "farm:read"), false);
});
