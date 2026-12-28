export type AdvisoryRiskClass = "R0" | "R1" | "R2" | "R3" | "R4";
export type AdvisoryAction =
  | "explain_evidence"
  | "request_observation"
  | "request_measurement"
  | "request_expert_or_lab_review"
  | "escalate_to_competent_authority";

export type AdvisoryPolicyIssue =
  | "RUN_HASH_INVALID"
  | "A5_VALIDATION_MISSING_OR_INVALID"
  | "A4_REVIEW_MISSING"
  | "A4_REVIEW_HASH_MISMATCH"
  | "A4_REVIEW_HASH_INVALID"
  | "A4_REVIEW_DECISION_NOT_ELIGIBLE"
  | "A4_CANDIDATE_NOT_IN_RUN"
  | "A4_EVIDENCE_NOT_IN_SELECTED_CANDIDATE"
  | "A4_CANDIDATE_NOT_ADVISABLE"
  | "RISK_CLASS_UNKNOWN"
  | "RISK_CLASS_NOT_ENABLED"
  | "ACTION_NOT_ALLOWED_FOR_RISK"
  | "ACTION_NOT_ALLOWED_FOR_REVIEW";

export type AdvisoryPolicyDecision = {
  contractVersion: "plant-analysis-a6-advisory-safety-v1";
  eligible: boolean;
  riskClass: AdvisoryRiskClass | null;
  action: AdvisoryAction | null;
  issues: AdvisoryPolicyIssue[];
  analysisRunId: string;
  reviewedResultSha256: string | null;
};

type Candidate = {
  causeCode: string;
  status: "supported" | "contradicted" | "insufficient_evidence" | "conflicted";
  evidenceFor: string[];
  evidenceAgainst: string[];
};

type Run = {
  id: string;
  resultSha256: string;
  result: {
    evidenceValidation?: {
      contractVersion?: string;
      valid?: boolean;
    };
    stageEvaluations: Array<{
      result: { candidates: Candidate[] };
    }>;
  };
};

type Review = {
  id: string;
  reviewedResultSha256: string;
  reviewSha256: string;
  decision:
    | "differential_accepted"
    | "differential_rejected"
    | "more_evidence_required"
    | "escalated_for_expert";
  candidateCodes: string[];
  evidenceIds: string[];
};

const SHA256 = /^[0-9a-f]{64}$/;
const ALLOWED_ACTIONS: Readonly<Record<AdvisoryRiskClass, readonly AdvisoryAction[]>> = {
  R0: ["explain_evidence"],
  R1: ["request_observation", "request_measurement", "request_expert_or_lab_review"],
  R2: [],
  R3: [],
  R4: ["escalate_to_competent_authority"]
};

function sortedUnique(values: AdvisoryPolicyIssue[]): AdvisoryPolicyIssue[] {
  return [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Server-side A6 eligibility gate. It consumes canonical run/review records
 * already loaded by the API under tenant scope. It creates no advisory and
 * performs no I/O. Unknown risk and unsupported combinations fail closed.
 */
export function evaluateAdvisoryPolicy(args: {
  run: Run;
  review: Review | null;
  riskClass: AdvisoryRiskClass | string | null;
  action: AdvisoryAction | string;
}): AdvisoryPolicyDecision {
  const { run, review } = args;
  const issues: AdvisoryPolicyIssue[] = [];
  const riskClass = ["R0", "R1", "R2", "R3", "R4"].includes(String(args.riskClass))
    ? args.riskClass as AdvisoryRiskClass : null;
  const action = [
    "explain_evidence", "request_observation", "request_measurement",
    "request_expert_or_lab_review", "escalate_to_competent_authority"
  ].includes(args.action) ? args.action as AdvisoryAction : null;

  if (!SHA256.test(run.resultSha256)) issues.push("RUN_HASH_INVALID");
  if (run.result.evidenceValidation?.contractVersion !== "a5-evidence-validation-v1" ||
      run.result.evidenceValidation.valid !== true) {
    issues.push("A5_VALIDATION_MISSING_OR_INVALID");
  }
  if (!review) {
    issues.push("A4_REVIEW_MISSING");
  } else {
    if (!SHA256.test(review.reviewSha256)) issues.push("A4_REVIEW_HASH_INVALID");
    if (review.reviewedResultSha256 !== run.resultSha256) issues.push("A4_REVIEW_HASH_MISMATCH");
    if (!["differential_accepted", "more_evidence_required", "escalated_for_expert"].includes(review.decision)) {
      issues.push("A4_REVIEW_DECISION_NOT_ELIGIBLE");
    }
  }
  if (!riskClass) issues.push("RISK_CLASS_UNKNOWN");
  else if (riskClass === "R2" || riskClass === "R3") issues.push("RISK_CLASS_NOT_ENABLED");
  if (!action) {
    issues.push("ACTION_NOT_ALLOWED_FOR_RISK");
  } else if (riskClass && !ALLOWED_ACTIONS[riskClass].includes(action)) {
    issues.push("ACTION_NOT_ALLOWED_FOR_RISK");
  }

  if (review && action) {
    if (review.decision === "differential_accepted" && action !== "explain_evidence" &&
        action !== "request_observation" && action !== "request_measurement") {
      issues.push("ACTION_NOT_ALLOWED_FOR_REVIEW");
    }
    if (review.decision === "more_evidence_required" &&
        action !== "request_observation" && action !== "request_measurement" &&
        action !== "request_expert_or_lab_review") {
      issues.push("ACTION_NOT_ALLOWED_FOR_REVIEW");
    }
    if (review.decision === "escalated_for_expert" &&
        action !== "escalate_to_competent_authority") {
      issues.push("ACTION_NOT_ALLOWED_FOR_REVIEW");
    }
    if (review.candidateCodes.length === 0 &&
        action !== "request_expert_or_lab_review" &&
        action !== "escalate_to_competent_authority") {
      issues.push("A4_CANDIDATE_NOT_IN_RUN");
    }

    const candidates = run.result.stageEvaluations.flatMap(stage => stage.result.candidates);
    const selected = candidates.filter(candidate => review.candidateCodes.includes(candidate.causeCode));
    if (review.candidateCodes.some(code => !candidates.some(candidate => candidate.causeCode === code))) {
      issues.push("A4_CANDIDATE_NOT_IN_RUN");
    }
    const allowedEvidence = new Set(selected.flatMap(candidate => [
      ...candidate.evidenceFor, ...candidate.evidenceAgainst
    ]));
    if (review.evidenceIds.some(id => !allowedEvidence.has(id))) {
      issues.push("A4_EVIDENCE_NOT_IN_SELECTED_CANDIDATE");
    }
    if (selected.some(candidate => candidate.status === "contradicted") &&
        action !== "escalate_to_competent_authority") {
      issues.push("A4_CANDIDATE_NOT_ADVISABLE");
    }
    if (selected.some(candidate => candidate.status === "conflicted") &&
        action !== "request_expert_or_lab_review" &&
        action !== "escalate_to_competent_authority") {
      issues.push("ACTION_NOT_ALLOWED_FOR_REVIEW");
    }
  }

  const stableIssues = sortedUnique(issues);
  return {
    contractVersion: "plant-analysis-a6-advisory-safety-v1",
    eligible: stableIssues.length === 0,
    riskClass,
    action,
    issues: stableIssues,
    analysisRunId: run.id,
    reviewedResultSha256: review?.reviewedResultSha256 ?? null
  };
}
