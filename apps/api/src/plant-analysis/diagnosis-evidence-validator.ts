export type EvidenceValidationIssue = {
  stageIndex: number;
  code:
    | "STAGE_RESULT_INVALID"
    | "A2_MATCHED_CLAIMS_INVALID"
    | "RULE_EVALUATION_INVALID"
    | "RULE_SOURCE_NOT_IN_A2"
    | "RULE_EVIDENCE_NOT_IN_SNAPSHOT"
    | "CANDIDATE_DUPLICATE"
    | "CANDIDATE_RULE_REFERENCE_INVALID"
    | "CANDIDATE_SOURCE_NOT_IN_A2"
    | "CANDIDATE_SOURCE_NOT_IN_RULE"
    | "CANDIDATE_EVIDENCE_NOT_IN_RULE"
    | "CANDIDATE_EVIDENCE_NOT_IN_SNAPSHOT";
  reference?: string;
};

export type EvidenceValidationResult = {
  contractVersion: "a5-evidence-validation-v1";
  valid: boolean;
  canonicalEvidenceCount: number;
  checkedEvidenceReferences: number;
  checkedRuleReferences: number;
  checkedSourceReferences: number;
  issues: EvidenceValidationIssue[];
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.length > 0)
    ? value as string[] : null;
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates every A3 evidence/rule/source reference against the exact A1/A2
 * inputs supplied to the run. It never mutates or enriches evidence.
 */
export function validateDiagnosisEvidenceReferences(args: {
  canonicalEvidenceIds: string[];
  stageEvaluations: unknown[];
}): EvidenceValidationResult {
  const canonicalIds = new Set(args.canonicalEvidenceIds);
  const issues: EvidenceValidationIssue[] = [];
  let checkedEvidenceReferences = 0;
  let checkedRuleReferences = 0;
  let checkedSourceReferences = 0;

  if (canonicalIds.size !== args.canonicalEvidenceIds.length ||
      args.canonicalEvidenceIds.some(id => !id.trim())) {
    return {
      contractVersion: "a5-evidence-validation-v1",
      valid: false,
      canonicalEvidenceCount: canonicalIds.size,
      checkedEvidenceReferences: 0,
      checkedRuleReferences: 0,
      checkedSourceReferences: 0,
      issues: [{ stageIndex: -1, code: "STAGE_RESULT_INVALID", reference: "canonicalEvidenceIds" }]
    };
  }

  args.stageEvaluations.forEach((stageValue, stageIndex) => {
    const stage = record(stageValue);
    const result = record(stage?.result);
    const a2 = record(stage?.a2);
    if (!stage || !result || !a2 || !Array.isArray(result.candidates) ||
        !Array.isArray(result.ruleEvaluations)) {
      issues.push({ stageIndex, code: "STAGE_RESULT_INVALID" });
      return;
    }
    const matchedClaims = Array.isArray(a2.matchedClaims) ? a2.matchedClaims : null;
    if (!matchedClaims) {
      issues.push({ stageIndex, code: "A2_MATCHED_CLAIMS_INVALID" });
      return;
    }
    const allowedClaims = new Set<string>();
    for (const item of matchedClaims) {
      const claim = record(item);
      if (typeof claim?.claimId !== "string" || !claim.claimId) {
        issues.push({ stageIndex, code: "A2_MATCHED_CLAIMS_INVALID" });
        continue;
      }
      allowedClaims.add(claim.claimId);
    }

    const evaluations = new Map<string, {
      causeCode: string;
      evidenceFor: Set<string>;
      evidenceAgainst: Set<string>;
      sourceClaimIds: Set<string>;
    }>();
    for (const evaluationValue of result.ruleEvaluations) {
      const evaluation = record(evaluationValue);
      const ruleId = evaluation?.ruleId;
      const causeCode = evaluation?.causeCode;
      const evidenceFor = strings(evaluation?.evidenceFor);
      const evidenceAgainst = strings(evaluation?.evidenceAgainst);
      const sourceClaimIds = strings(evaluation?.sourceClaimIds);
      if (typeof ruleId !== "string" || !ruleId || typeof causeCode !== "string" ||
          !causeCode || !evidenceFor || !evidenceAgainst || !sourceClaimIds ||
          evaluations.has(ruleId)) {
        issues.push({
          stageIndex,
          code: "RULE_EVALUATION_INVALID",
          ...(typeof ruleId === "string" ? { reference: ruleId } : {})
        });
        continue;
      }
      checkedRuleReferences++;
      for (const claimId of sourceClaimIds) {
        checkedSourceReferences++;
        if (!allowedClaims.has(claimId)) {
          issues.push({ stageIndex, code: "RULE_SOURCE_NOT_IN_A2", reference: claimId });
        }
      }
      for (const evidenceId of [...evidenceFor, ...evidenceAgainst]) {
        checkedEvidenceReferences++;
        if (!canonicalIds.has(evidenceId)) {
          issues.push({ stageIndex, code: "RULE_EVIDENCE_NOT_IN_SNAPSHOT", reference: evidenceId });
        }
      }
      evaluations.set(ruleId, {
        causeCode,
        evidenceFor: new Set(evidenceFor),
        evidenceAgainst: new Set(evidenceAgainst),
        sourceClaimIds: new Set(sourceClaimIds)
      });
    }

    const candidateCodes = new Set<string>();
    for (const candidateValue of result.candidates) {
      const candidate = record(candidateValue);
      const causeCode = candidate?.causeCode;
      const ruleIds = strings(candidate?.ruleIds);
      const evidenceFor = strings(candidate?.evidenceFor);
      const evidenceAgainst = strings(candidate?.evidenceAgainst);
      const sourceClaimIds = strings(candidate?.sourceClaimIds);
      if (typeof causeCode !== "string" || !causeCode || !ruleIds ||
          !evidenceFor || !evidenceAgainst || !sourceClaimIds) {
        issues.push({ stageIndex, code: "STAGE_RESULT_INVALID" });
        continue;
      }
      if (candidateCodes.has(causeCode)) {
        issues.push({ stageIndex, code: "CANDIDATE_DUPLICATE", reference: causeCode });
      }
      candidateCodes.add(causeCode);
      const associated = ruleIds.map(ruleId => evaluations.get(ruleId));
      if (!ruleIds.length || associated.some(item => !item || item.causeCode !== causeCode)) {
        issues.push({ stageIndex, code: "CANDIDATE_RULE_REFERENCE_INVALID", reference: causeCode });
      }
      const ruleEvidenceFor = new Set(associated.flatMap(item => item ? [...item.evidenceFor] : []));
      const ruleEvidenceAgainst = new Set(associated.flatMap(item => item ? [...item.evidenceAgainst] : []));
      const ruleSourceClaims = new Set(associated.flatMap(item => item ? [...item.sourceClaimIds] : []));
      for (const claimId of sourceClaimIds) {
        checkedSourceReferences++;
        if (!allowedClaims.has(claimId)) {
          issues.push({ stageIndex, code: "CANDIDATE_SOURCE_NOT_IN_A2", reference: claimId });
        } else if (!ruleSourceClaims.has(claimId)) {
          issues.push({ stageIndex, code: "CANDIDATE_SOURCE_NOT_IN_RULE", reference: claimId });
        }
      }
      for (const evidenceId of evidenceFor) {
        checkedEvidenceReferences++;
        if (!canonicalIds.has(evidenceId)) {
          issues.push({ stageIndex, code: "CANDIDATE_EVIDENCE_NOT_IN_SNAPSHOT", reference: evidenceId });
        } else if (!ruleEvidenceFor.has(evidenceId)) {
          issues.push({ stageIndex, code: "CANDIDATE_EVIDENCE_NOT_IN_RULE", reference: evidenceId });
        }
      }
      for (const evidenceId of evidenceAgainst) {
        checkedEvidenceReferences++;
        if (!canonicalIds.has(evidenceId)) {
          issues.push({ stageIndex, code: "CANDIDATE_EVIDENCE_NOT_IN_SNAPSHOT", reference: evidenceId });
        } else if (!ruleEvidenceAgainst.has(evidenceId)) {
          issues.push({ stageIndex, code: "CANDIDATE_EVIDENCE_NOT_IN_RULE", reference: evidenceId });
        }
      }
    }
  });

  issues.sort((a, b) => a.stageIndex - b.stageIndex ||
    compareText(a.code, b.code) || compareText(a.reference ?? "", b.reference ?? ""));
  return {
    contractVersion: "a5-evidence-validation-v1",
    valid: issues.length === 0,
    canonicalEvidenceCount: canonicalIds.size,
    checkedEvidenceReferences,
    checkedRuleReferences,
    checkedSourceReferences,
    issues
  };
}
