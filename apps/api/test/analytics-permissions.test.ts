import test from "node:test";
import assert from "node:assert/strict";
import { roleCan } from "../src/auth/tenant-context.js";

test("tenant analytics permission is read-only and excludes field workers", () => {
  for (const role of ["owner","admin","farm_manager","agronomist","viewer"]) {
    assert.equal(roleCan(role,"analytics:read"),true,`${role} must be able to read tenant analytics`);
  }
  for (const role of ["field_worker","unknown"]) {
    assert.equal(roleCan(role,"analytics:read"),false,`${role} must not be able to read tenant analytics`);
  }
});
