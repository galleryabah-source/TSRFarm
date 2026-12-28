export type TriState = "true" | "false" | "unknown";
export type EvidenceQuality = "valid" | "stale" | "invalid" | "unverified" | "conflicting";
export type EvidenceValue = string | number | boolean | null;

export type AnalysisEvidence = {
  id: string;
  kind: string;
  metricCode?: string | null;
  value: EvidenceValue;
  unitCode?: string | null;
  quality: EvidenceQuality;
  observedAt?: string | null;
};

export type RuleCondition = {
  conditionId: string;
  operator: "exists" | "equals" | "not_equals" | "in" |
    "numeric_gte" | "numeric_lte" | "numeric_between" |
    "count_gte" | "age_days_lte";
  evidenceKind: string;
  metricCode?: string;
  value?: EvidenceValue;
  values?: EvidenceValue[];
  min?: number;
  max?: number;
  count?: number;
  maxAgeDays?: number;
  canonicalUnit?: string;
};

export type DifferentialRule = {
  ruleId: string;
  ruleCode: string;
  causeCode: string;
  causeCategory: "pest" | "pathogen" | "nutrient" | "water" |
    "weather_abiotic" | "mechanical" | "physiological_disorder" | "unknown";
  label: string;
  cropId: string;
  varietyId: string | null;
  historicalStageId: string | null;
  regionCode: string | null;
  cultivationSystem: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  requiredConditions: RuleCondition[];
  supportingConditions: RuleCondition[];
  contradictingConditions: RuleCondition[];
  evidenceStrengthWhenSatisfied: "weak" | "moderate" | "strong";
  sourceClaimIds: string[];
};

export type RuleEvaluationContext = {
  cropId: string;
  varietyId: string | null;
  historicalStageId: string | null;
  regionCode: string | null;
  cultivationSystem: string | null;
  asOfDate: string;
};

export type ConditionEvaluation = {
  conditionId: string;
  state: TriState;
  evidenceIds: string[];
  reasonCode: string | null;
};

export type RuleEvaluation = {
  ruleId: string;
  ruleCode: string;
  causeCode: string;
  state: "supported" | "contradicted" | "insufficient_evidence" | "not_applicable";
  reasonCodes: string[];
  required: ConditionEvaluation[];
  supporting: ConditionEvaluation[];
  contradicting: ConditionEvaluation[];
  evidenceFor: string[];
  evidenceAgainst: string[];
  sourceClaimIds: string[];
  evidenceStrength: "weak" | "moderate" | "strong" | "contradictory" | "insufficient";
};

export type DifferentialResult = {
  engineVersion: string;
  ruleSetVersion: string;
  asOfDate: string;
  analysisStatus: "differential_available" | "insufficient_evidence" |
    "conflicted" | "not_applicable" | "no_rules_available";
  candidates: Array<{
    causeCode: string;
    causeCategory: DifferentialRule["causeCategory"];
    label: string;
    status: "supported" | "contradicted" | "insufficient_evidence" | "conflicted";
    evidenceStrength: RuleEvaluation["evidenceStrength"];
    ruleIds: string[];
    evidenceFor: string[];
    evidenceAgainst: string[];
    sourceClaimIds: string[];
    reasonCodes: string[];
  }>;
  ruleEvaluations: RuleEvaluation[];
  abstentionReasons: string[];
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validTimestamp(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const datePart = match[1];
  const hourPart = match[2];
  const minutePart = match[3];
  const secondPart = match[4];
  const offset = match[5];
  if (!datePart || !hourPart || !minutePart || !secondPart || !offset || !validDate(datePart)) return false;
  const hour = Number(hourPart);
  const minute = Number(minutePart);
  const second = Number(secondPart);
  if (hour > 23 || minute > 59 || second > 59) return false;
  // RFC 3339 -00:00 means the local offset is unknown, not known UTC.
  // Do not normalize it as a trustworthy instant for evidence freshness.
  if (offset === "-00:00") return false;
  if (offset !== "Z") {
    const offsetHour = Number(offset.slice(1, 3));
    const offsetMinute = Number(offset.slice(4, 6));
    if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return false;
  }
  return Number.isFinite(Date.parse(value));
}
function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort(compareText);
}
function dimensionMatch(expected: string | null, actual: string | null, unknownCode: string, mismatchCode: string): string | null {
  if (expected === null) return null;
  if (actual === null) return unknownCode;
  return expected === actual ? null : mismatchCode;
}
function applicable(rule: DifferentialRule, context: RuleEvaluationContext): string[] {
  const reasons: string[] = [];
  if (rule.cropId !== context.cropId) reasons.push("CROP_SCOPE_MISMATCH");
  const checks = [
    [rule.varietyId, context.varietyId, "VARIETY_CONTEXT_UNKNOWN", "VARIETY_SCOPE_MISMATCH"],
    [rule.historicalStageId, context.historicalStageId, "HISTORICAL_STAGE_UNKNOWN", "STAGE_SCOPE_MISMATCH"],
    [rule.regionCode, context.regionCode, "REGION_CONTEXT_UNKNOWN", "REGION_SCOPE_MISMATCH"],
    [rule.cultivationSystem, context.cultivationSystem, "CULTIVATION_CONTEXT_UNKNOWN", "CULTIVATION_SCOPE_MISMATCH"]
  ] as const;
  for (const [expected, actual, unknown, mismatch] of checks) {
    const reason = dimensionMatch(expected, actual, unknown, mismatch);
    if (reason) reasons.push(reason);
  }
  if ((rule.effectiveFrom !== null && !validDate(rule.effectiveFrom)) ||
      (rule.effectiveUntil !== null && !validDate(rule.effectiveUntil)) ||
      (rule.effectiveFrom !== null && rule.effectiveUntil !== null && rule.effectiveUntil < rule.effectiveFrom)) {
    reasons.push("RULE_VALIDITY_INVALID");
  } else {
    if (rule.effectiveFrom && context.asOfDate < rule.effectiveFrom) reasons.push("RULE_NOT_YET_EFFECTIVE");
    if (rule.effectiveUntil && context.asOfDate > rule.effectiveUntil) reasons.push("RULE_EXPIRED");
  }
  return reasons;
}
function conditionEvidence(evidence: AnalysisEvidence[], condition: RuleCondition): AnalysisEvidence[] {
  return evidence.filter(item => item.kind === condition.evidenceKind &&
    (!condition.metricCode || item.metricCode === condition.metricCode));
}
function evaluateCondition(evidence: AnalysisEvidence[], condition: RuleCondition, asOfDate: string): ConditionEvaluation {
  const invalidConfig =
    !condition.conditionId || !condition.evidenceKind ||
    ((condition.operator === "equals" || condition.operator === "not_equals") && condition.value === undefined) ||
    (condition.operator === "in" && (!Array.isArray(condition.values) || condition.values.length === 0)) ||
    (condition.operator === "numeric_gte" && (typeof condition.min !== "number" || !Number.isFinite(condition.min))) ||
    (condition.operator === "numeric_lte" && (typeof condition.max !== "number" || !Number.isFinite(condition.max))) ||
    (condition.operator === "numeric_between" &&
      (typeof condition.min !== "number" || !Number.isFinite(condition.min) ||
       typeof condition.max !== "number" || !Number.isFinite(condition.max) || condition.min > condition.max)) ||
    (condition.operator === "count_gte" && (!Number.isInteger(condition.count) || (condition.count ?? 0) < 1)) ||
    (condition.operator === "age_days_lte" &&
      (condition.maxAgeDays === undefined || !Number.isFinite(condition.maxAgeDays) || condition.maxAgeDays < 0));
  if (invalidConfig) return {
    conditionId: condition.conditionId,
    state: "unknown",
    evidenceIds: [],
    reasonCode: "RULE_CONDITION_INVALID"
  };
  const rows = conditionEvidence(evidence, condition);
  const valid = rows.filter(row => row.quality === "valid");
  const unusable = rows.some(row => row.quality !== "valid");
  const ids = sortedUnique(valid.map(row => row.id));
  const unknown = (reasonCode: string): ConditionEvaluation => ({
    conditionId: condition.conditionId, state: "unknown", evidenceIds: sortedUnique(rows.map(row => row.id)), reasonCode
  });
  const finish = (state: TriState, selected: AnalysisEvidence[], reasonCode: string | null = null): ConditionEvaluation => ({
    conditionId: condition.conditionId, state, evidenceIds: sortedUnique(selected.map(row => row.id)), reasonCode
  });

  if (condition.operator === "exists") {
    if (valid.length) return finish("true", valid);
    return unknown(unusable ? "EVIDENCE_QUALITY_NOT_VALID" : "EVIDENCE_MISSING");
  }
  if (condition.operator === "count_gte") {
    if (!Number.isInteger(condition.count) || (condition.count ?? 0) < 1) return unknown("RULE_CONDITION_INVALID");
    if (unusable) return unknown("EVIDENCE_QUALITY_NOT_VALID");
    if (!valid.length) return unknown("EVIDENCE_MISSING");
    const distinct = new Map(valid.map(row => [row.id, row]));
    return finish(distinct.size >= condition.count! ? "true" : "false", [...distinct.values()],
      distinct.size >= condition.count! ? null : "EVIDENCE_COUNT_BELOW_THRESHOLD");
  }
  if (!valid.length) return unknown(unusable ? "EVIDENCE_QUALITY_NOT_VALID" : "EVIDENCE_MISSING");
  if (unusable) return unknown("EVIDENCE_QUALITY_NOT_VALID");

  if (condition.operator === "age_days_lte") {
    const asOf = new Date(`${asOfDate}T23:59:59.999Z`);
    const timestamps = valid.map(row => row.observedAt && validTimestamp(row.observedAt) ? new Date(row.observedAt) : null);
    if (timestamps.some(value => value === null || Number.isNaN(value.valueOf()) || value.valueOf() > asOf.valueOf())) {
      return unknown("EVIDENCE_TIMESTAMP_INVALID_OR_FUTURE");
    }
    const maxAgeDays = condition.maxAgeDays ?? -1;
    if (!Number.isFinite(maxAgeDays) || maxAgeDays < 0) return unknown("RULE_CONDITION_INVALID");
    if (timestamps.some(value => value !== null &&
      Math.floor((asOf.valueOf() - value.valueOf()) / 86_400_000) > maxAgeDays)) {
      return unknown("EVIDENCE_STALE");
    }
  }

  const evaluate = (row: AnalysisEvidence): TriState | null => {
    if (condition.operator === "equals") return row.value === condition.value ? "true" : "false";
    if (condition.operator === "not_equals") return row.value !== condition.value ? "true" : "false";
    if (condition.operator === "in") {
      if (!condition.values) return null;
      return condition.values.includes(row.value) ? "true" : "false";
    }
    if (condition.operator === "numeric_gte" || condition.operator === "numeric_lte" || condition.operator === "numeric_between") {
      if (typeof row.value !== "number" || !Number.isFinite(row.value)) return null;
      if (!condition.canonicalUnit || row.unitCode !== condition.canonicalUnit) return null;
      if (condition.operator === "numeric_gte") return typeof condition.min === "number" && row.value >= condition.min ? "true" : "false";
      if (condition.operator === "numeric_lte") return typeof condition.max === "number" && row.value <= condition.max ? "true" : "false";
      if (typeof condition.min !== "number" || typeof condition.max !== "number" || condition.min > condition.max) return null;
      return row.value >= condition.min && row.value <= condition.max ? "true" : "false";
    }
    if (condition.operator === "age_days_lte") {
      if (condition.maxAgeDays === undefined || !Number.isFinite(condition.maxAgeDays) || condition.maxAgeDays < 0 || !row.observedAt) return null;
      const observed = new Date(row.observedAt);
      if (Number.isNaN(observed.valueOf())) return null;
      const asOf = new Date(`${asOfDate}T23:59:59.999Z`);
      const ageDays = Math.floor((asOf.valueOf() - observed.valueOf()) / 86_400_000);
      return ageDays >= 0 && ageDays <= condition.maxAgeDays ? "true" : "false";
    }
    return null;
  };
  const results = valid.map(row => ({ row, state: evaluate(row) }));
  if (results.some(result => result.state === null)) return unknown("EVIDENCE_INCOMPATIBLE_OR_RULE_INVALID");
  const hasTrue = results.some(result => result.state === "true");
  const hasFalse = results.some(result => result.state === "false");
  // Conflicting valid observations must not be collapsed into existential success/failure.
  if (hasTrue && hasFalse) return unknown("EVIDENCE_VALUES_CONFLICT");
  if (hasTrue) return finish("true", results.filter(result => result.state === "true").map(result => result.row));
  return finish("false", valid, "CONDITION_NOT_SATISFIED");
}

function evaluateRule(rule: DifferentialRule, context: RuleEvaluationContext, evidence: AnalysisEvidence[]): RuleEvaluation {
  const applicabilityReasons = applicable(rule, context);
  if (applicabilityReasons.length) return {
    ruleId: rule.ruleId, ruleCode: rule.ruleCode, causeCode: rule.causeCode,
    state: "not_applicable", reasonCodes: sortedUnique(applicabilityReasons),
    required: [], supporting: [], contradicting: [], evidenceFor: [], evidenceAgainst: [],
    sourceClaimIds: sortedUnique(rule.sourceClaimIds), evidenceStrength: "insufficient"
  };

  const required = rule.requiredConditions.map(condition => evaluateCondition(evidence, condition, context.asOfDate));
  const supporting = rule.supportingConditions.map(condition => evaluateCondition(evidence, condition, context.asOfDate));
  const contradicting = rule.contradictingConditions.map(condition => evaluateCondition(evidence, condition, context.asOfDate));
  const evidenceFor = sortedUnique(supporting.filter(item => item.state === "true").flatMap(item => item.evidenceIds));
  const evidenceAgainst = sortedUnique([
    ...contradicting.filter(item => item.state === "true").flatMap(item => item.evidenceIds),
    ...required.filter(item => item.state === "false").flatMap(item => item.evidenceIds)
  ]);
  const reasonCodes = sortedUnique([
    ...required.map(item => item.reasonCode),
    ...supporting.map(item => item.reasonCode),
    ...contradicting.map(item => item.reasonCode)
  ].filter((value): value is string => value !== null));

  const contradicted = contradicting.some(item => item.state === "true") || required.some(item => item.state === "false");
  const requiredUnknown = required.some(item => item.state === "unknown");
  // A rule without mandatory evidence cannot become supported from optional signals alone.
  const supported = required.length > 0 && required.every(item => item.state === "true") &&
    supporting.some(item => item.state === "true");
  const state = contradicted ? "contradicted"
    : supported ? "supported"
    : "insufficient_evidence";
  const evidenceStrength = contradicted ? "contradictory"
    : supported ? rule.evidenceStrengthWhenSatisfied : "insufficient";

  return {
    ruleId: rule.ruleId, ruleCode: rule.ruleCode, causeCode: rule.causeCode, state,
    reasonCodes: sortedUnique([
      ...reasonCodes,
      ...(required.length === 0 ? ["RULE_REQUIRED_CONDITIONS_MISSING"] : []),
      ...(requiredUnknown ? ["REQUIRED_EVIDENCE_UNKNOWN"] : [])
    ]),
    required, supporting, contradicting, evidenceFor, evidenceAgainst,
    sourceClaimIds: sortedUnique(rule.sourceClaimIds), evidenceStrength
  };
}

/** Pure deterministic evaluator. Input rules must already be approved and A2-applicable. */
export function evaluateDifferentialRules(args: {
  context: RuleEvaluationContext;
  evidence: AnalysisEvidence[];
  rules: DifferentialRule[];
  engineVersion: string;
  ruleSetVersion: string;
}): DifferentialResult {
  const { context, evidence, rules, engineVersion, ruleSetVersion } = args;
  if (!validDate(context.asOfDate)) throw new Error("asOfDate must be a valid ISO calendar date");
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!engineVersion.trim() || !ruleSetVersion.trim()) throw new Error("engineVersion and ruleSetVersion are required");
  if (!unique(rules.map(rule => rule.ruleId)) || !unique(rules.map(rule => rule.ruleCode))) {
    throw new Error("rule IDs and rule codes must be unique");
  }
  if (!unique(evidence.map(item => item.id))) throw new Error("evidence IDs must be unique");
  const causeMetadata = new Map<string, { causeCategory: DifferentialRule["causeCategory"]; label: string }>();
  for (const rule of rules) {
    const metadata = causeMetadata.get(rule.causeCode);
    if (metadata && (metadata.causeCategory !== rule.causeCategory || metadata.label !== rule.label)) {
      throw new Error(`cause metadata must be consistent for ${rule.causeCode}`);
    }
    causeMetadata.set(rule.causeCode, { causeCategory: rule.causeCategory, label: rule.label });
    const conditionIds = [
      ...rule.requiredConditions,
      ...rule.supportingConditions,
      ...rule.contradictingConditions
    ].map(condition => condition.conditionId);
    if (!unique(conditionIds)) throw new Error(`condition IDs must be unique within rule ${rule.ruleId}`);
  }
  const stableRules = [...rules].sort((a, b) => compareText(a.ruleCode, b.ruleCode) || compareText(a.ruleId, b.ruleId));
  const stableEvidence = [...evidence].sort((a, b) => compareText(a.id, b.id));
  const ruleEvaluations = stableRules.map(rule => evaluateRule(rule, context, stableEvidence));

  const groups = new Map<string, RuleEvaluation[]>();
  for (const evaluation of ruleEvaluations) {
    const group = groups.get(evaluation.causeCode) ?? [];
    group.push(evaluation);
    groups.set(evaluation.causeCode, group);
  }
  const candidates = [...groups.entries()].sort(([a], [b]) => compareText(a, b)).map(([causeCode, evaluations]) => {
    const rule = stableRules.find(item => item.causeCode === causeCode)!;
    const supported = evaluations.some(item => item.state === "supported");
    const contradicted = evaluations.some(item => item.state === "contradicted");
    const conflict = supported && contradicted;
    const status: "supported" | "contradicted" | "insufficient_evidence" | "conflicted" = conflict ? "conflicted"
      : supported ? "supported"
      : contradicted ? "contradicted" : "insufficient_evidence";
    const strengths = evaluations.filter(item => item.state === "supported").map(item => item.evidenceStrength);
    const strength: RuleEvaluation["evidenceStrength"] = conflict ? "contradictory"
      : strengths.includes("strong") ? "strong"
      : strengths.includes("moderate") ? "moderate"
      : strengths.includes("weak") ? "weak"
      : contradicted ? "contradictory" : "insufficient";
    return {
      causeCode, causeCategory: rule.causeCategory, label: rule.label, status,
      evidenceStrength: strength,
      ruleIds: sortedUnique(evaluations.map(item => item.ruleId)),
      evidenceFor: sortedUnique(evaluations.flatMap(item => item.evidenceFor)),
      evidenceAgainst: sortedUnique(evaluations.flatMap(item => item.evidenceAgainst)),
      sourceClaimIds: sortedUnique(evaluations.flatMap(item => item.sourceClaimIds)),
      reasonCodes: sortedUnique(evaluations.flatMap(item => item.reasonCodes))
    };
  });

  const hasConflict = candidates.some(candidate => candidate.status === "conflicted");
  const hasSupported = candidates.some(candidate => candidate.status === "supported");
  const hasApplicable = ruleEvaluations.some(item => item.state !== "not_applicable");
  const analysisStatus = hasConflict ? "conflicted"
    : hasSupported ? "differential_available"
    : !rules.length ? "no_rules_available"
    : hasApplicable ? "insufficient_evidence" : "not_applicable";

  return {
    engineVersion, ruleSetVersion, asOfDate: context.asOfDate, analysisStatus,
    candidates, ruleEvaluations,
    abstentionReasons: analysisStatus === "differential_available" ? []
      : sortedUnique(ruleEvaluations.flatMap(item => item.reasonCodes).concat(
        analysisStatus === "no_rules_available" ? ["NO_RULES_AVAILABLE"] :
        analysisStatus === "conflicted" ? ["RULE_CONFLICT"] :
        analysisStatus === "not_applicable" ? ["NO_APPLICABLE_RULES"] : ["INSUFFICIENT_EVIDENCE"]
      ))
  };
}
