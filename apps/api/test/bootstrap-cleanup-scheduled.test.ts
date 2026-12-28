import assert from "node:assert/strict";
import test from "node:test";
import cleanupWorker from "../src/workers/bootstrap-cleanup-scheduled.js";

test("bootstrap cleanup is disabled by default and does not require Hyperdrive", () => {
  let scheduledWorkRegistered = false;
  cleanupWorker.scheduled({}, {}, {
    waitUntil() {
      scheduledWorkRegistered = true;
    }
  });
  assert.equal(scheduledWorkRegistered, false);
});

test("bootstrap cleanup rejects invalid enable and dry-run flags", () => {
  const context = { waitUntil() {} };
  assert.throws(
    () => cleanupWorker.scheduled({}, { BOOTSTRAP_CLEANUP_ENABLED: "yes" }, context),
    /BOOTSTRAP_CLEANUP_ENABLED_MUST_BE_BOOLEAN/
  );
  assert.throws(
    () => cleanupWorker.scheduled({}, { BOOTSTRAP_CLEANUP_DRY_RUN: "no" }, context),
    /BOOTSTRAP_CLEANUP_DRY_RUN_MUST_BE_BOOLEAN/
  );
});

test("bootstrap cleanup rejects an out-of-range batch before database access", () => {
  assert.throws(
    () => cleanupWorker.scheduled({}, { BOOTSTRAP_CLEANUP_BATCH_SIZE: "501" }, { waitUntil() {} }),
    /BOOTSTRAP_CLEANUP_BATCH_SIZE_OUT_OF_RANGE/
  );
});

test("enabling cleanup without a dedicated Hyperdrive binding fails closed", () => {
  assert.throws(
    () => cleanupWorker.scheduled({}, { BOOTSTRAP_CLEANUP_ENABLED: "true" }, { waitUntil() {} }),
    /BOOTSTRAP_HYPERDRIVE binding is required/
  );
});
