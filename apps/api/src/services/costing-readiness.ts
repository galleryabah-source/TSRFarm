export type CostingReadinessInput = {
  policyStatus: "draft" | "approved";
  ruleCount: number;
  ownerDecisionEvidenceRegistered: boolean;
  accountingReviewEvidenceRegistered: boolean;
};

export type CostingReadinessBlocker =
  | "POLICY_VERSION_NOT_APPROVED"
  | "POLICY_RULES_MISSING"
  | "OWNER_DECISION_EVIDENCE_NOT_REGISTERED"
  | "ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED"
  | "COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED";

export function evaluateCostingReadiness(input: CostingReadinessInput) {
  const blockers: CostingReadinessBlocker[] = [];

  if (input.policyStatus !== "approved") blockers.push("POLICY_VERSION_NOT_APPROVED");
  if (input.ruleCount < 1) blockers.push("POLICY_RULES_MISSING");
  if (!input.ownerDecisionEvidenceRegistered) blockers.push("OWNER_DECISION_EVIDENCE_NOT_REGISTERED");
  if (!input.accountingReviewEvidenceRegistered) blockers.push("ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED");

  // No costing-run schema or calculation pipeline exists yet. Do not report
  // ready merely because policy metadata has been locked.
  blockers.push("COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED");

  return {
    status: blockers.length === 0 ? "ready" as const : "blocked" as const,
    hppEnabled: false as const,
    policyMetadata: {
      approved: input.policyStatus === "approved",
      rulesPresent: input.ruleCount > 0,
      ruleCount: input.ruleCount
    },
    approvals: {
      ownerDecisionEvidenceRegistered: input.ownerDecisionEvidenceRegistered,
      accountingReviewEvidenceRegistered: input.accountingReviewEvidenceRegistered
    },
    blockers
  };
}
