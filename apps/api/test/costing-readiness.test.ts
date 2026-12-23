import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCostingReadiness } from "../src/services/costing-readiness.js";

test("costing readiness fails closed for a draft policy without rules or approval evidence", () => {
  const result = evaluateCostingReadiness({
    policyStatus: "draft",
    ruleCount: 0,
    ownerDecisionEvidenceRegistered: false,
    accountingReviewEvidenceRegistered: false
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.hppEnabled, false);
  assert.deepEqual(result.blockers, [
    "POLICY_VERSION_NOT_APPROVED",
    "POLICY_RULES_MISSING",
    "OWNER_DECISION_EVIDENCE_NOT_REGISTERED",
    "ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED",
    "COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED"
  ]);
});

test("registry approval and rules do not activate HPP without signed decision evidence and costing-run integrity", () => {
  const result = evaluateCostingReadiness({
    policyStatus: "approved",
    ruleCount: 3,
    ownerDecisionEvidenceRegistered: false,
    accountingReviewEvidenceRegistered: false
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.hppEnabled, false);
  assert.equal(result.policyMetadata.approved, true);
  assert.equal(result.policyMetadata.rulesPresent, true);
  assert.ok(result.blockers.includes("OWNER_DECISION_EVIDENCE_NOT_REGISTERED"));
  assert.ok(result.blockers.includes("ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED"));
  assert.ok(result.blockers.includes("COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED"));
});

test("readiness never enables HPP in the current implementation", () => {
  const result = evaluateCostingReadiness({
    policyStatus: "approved",
    ruleCount: 1,
    ownerDecisionEvidenceRegistered: true,
    accountingReviewEvidenceRegistered: true
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.hppEnabled, false);
  assert.deepEqual(result.blockers, ["COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED"]);
});
