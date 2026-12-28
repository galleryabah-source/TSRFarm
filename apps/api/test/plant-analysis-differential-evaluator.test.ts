import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDifferentialRules, type AnalysisEvidence, type DifferentialRule, type RuleEvaluationContext } from "../src/plant-analysis/differential-evaluator.js";

const context: RuleEvaluationContext = {
  cropId: "rice", varietyId: "ir64", historicalStageId: "tillering",
  regionCode: "ID-JB", cultivationSystem: "open_field", asOfDate: "2026-12-28"
};
const evidence: AnalysisEvidence[] = [
  { id: "obs-1", kind: "symptom", value: "leaf_spot", quality: "valid" },
  { id: "metric-1", kind: "metric", metricCode: "leaf_lesion_pct", value: 15, unitCode: "percent", quality: "valid", observedAt: "2026-12-27T08:00:00Z" }
];
function rule(overrides: Partial<DifferentialRule> = {}): DifferentialRule {
  return {
    ruleId: "rule-1", ruleCode: "RICE-LEAF-SPOT-01", causeCode: "CAUSE-LEAF-SPOT",
    causeCategory: "pathogen", label: "Leaf spot differential", cropId: "rice",
    varietyId: null, historicalStageId: null, regionCode: null, cultivationSystem: null,
    effectiveFrom: "2026-01-01", effectiveUntil: null,
    requiredConditions: [{ conditionId: "required-symptom", operator: "exists", evidenceKind: "symptom" }],
    supportingConditions: [{ conditionId: "support-symptom", operator: "equals", evidenceKind: "symptom", value: "leaf_spot" }],
    contradictingConditions: [],
    evidenceStrengthWhenSatisfied: "moderate", sourceClaimIds: ["claim-1"],
    ...overrides
  };
}
function run(rules: DifferentialRule[], rows = evidence, ctx = context) {
  return evaluateDifferentialRules({ context: ctx, evidence: rows, rules, engineVersion: "a3-test-1", ruleSetVersion: "fixture-1" });
}

test("same evidence and rules produce deterministic output independent of input order", () => {
  const a = run([rule()]);
  const b = run([rule()], [...evidence].reverse());
  assert.deepEqual(a, b);
});

test("valid required and supporting evidence yields a supported differential", () => {
  const result = run([rule()]);
  assert.equal(result.analysisStatus, "differential_available");
  assert.equal(result.candidates[0].status, "supported");
  assert.deepEqual(result.candidates[0].evidenceFor, ["obs-1"]);
});

test("missing required evidence abstains instead of inventing a negative finding", () => {
  const result = run([rule()], []);
  assert.equal(result.analysisStatus, "insufficient_evidence");
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.abstentionReasons.includes("INSUFFICIENT_EVIDENCE"));
});

test("stale or invalid evidence cannot satisfy a required condition", () => {
  const result = run([rule()], [{ ...evidence[0], quality: "stale" }]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_QUALITY_NOT_VALID"));
});

test("explicit contradicting evidence marks candidate contradicted and retains evidence", () => {
  const result = run([rule({
    contradictingConditions: [{ conditionId: "contradiction", operator: "equals", evidenceKind: "symptom", value: "leaf_spot" }]
  })]);
  assert.equal(result.candidates[0].status, "contradicted");
  assert.deepEqual(result.candidates[0].evidenceAgainst, ["obs-1"]);
});

test("a rule without required evidence cannot be supported by optional signals alone", () => {
  const result = run([rule({
    requiredConditions: [],
    supportingConditions: [{ conditionId: "optional-only", operator: "exists", evidenceKind: "symptom" }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("RULE_REQUIRED_CONDITIONS_MISSING"));
  assert.equal(result.candidates[0].status, "insufficient_evidence");
});

test("support from one rule and contradiction from another rule for same cause yields conflict", () => {
  const result = run([
    rule(),
    rule({
      ruleId: "rule-2", ruleCode: "RICE-LEAF-SPOT-02",
      requiredConditions: [],
      supportingConditions: [],
      contradictingConditions: [{ conditionId: "contradiction", operator: "exists", evidenceKind: "symptom" }]
    })
  ]);
  assert.equal(result.analysisStatus, "conflicted");
  assert.equal(result.candidates[0].status, "conflicted");
});

test("crop, historical stage and region mismatch are not applicable", () => {
  const result = run([rule({ cropId: "maize", historicalStageId: "flowering", regionCode: "ID-AC" })]);
  assert.equal(result.ruleEvaluations[0].state, "not_applicable");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("CROP_SCOPE_MISMATCH"));
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("STAGE_SCOPE_MISMATCH"));
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("REGION_SCOPE_MISMATCH"));
});

test("numeric conditions require the canonical unit", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "numeric", operator: "numeric_gte", evidenceKind: "metric", metricCode: "leaf_lesion_pct", min: 10, canonicalUnit: "percent" }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "supported");
  const incompatible = run([rule({
    supportingConditions: [{ conditionId: "numeric", operator: "numeric_gte", evidenceKind: "metric", metricCode: "leaf_lesion_pct", min: 10, canonicalUnit: "percent" }]
  })], [{ ...evidence[1], unitCode: "fraction" }, evidence[0]]);
  assert.equal(incompatible.ruleEvaluations[0].state, "insufficient_evidence");
});

test("numeric condition below threshold does not support candidate", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "numeric", operator: "numeric_gte", evidenceKind: "metric", metricCode: "leaf_lesion_pct", min: 20, canonicalUnit: "percent" }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
});

test("future or expired rules are excluded by explicit as-of date", () => {
  const result = run([rule({ effectiveFrom: "2027-01-01" })]);
  assert.equal(result.analysisStatus, "not_applicable");
  assert.ok(result.abstentionReasons.includes("RULE_NOT_YET_EFFECTIVE"));
});

test("no rule set returns explicit no-rules status", () => {
  const result = run([]);
  assert.equal(result.analysisStatus, "no_rules_available");
});

test("invalid as-of date is rejected", () => {
  assert.throws(() => run([rule()], evidence, { ...context, asOfDate: "2026-02-30" }), /asOfDate/);
});

test("required condition failure is retained as evidence against", () => {
  const result = run([rule({
    requiredConditions: [{ conditionId: "required-other", operator: "equals", evidenceKind: "symptom", value: "whole_plant_wilt" }]
  })]);
  assert.equal(result.candidates[0].status, "contradicted");
  assert.deepEqual(result.candidates[0].evidenceAgainst, ["obs-1"]);
});

test("age condition uses explicit as-of date and permits zero-day freshness", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "fresh", operator: "age_days_lte", evidenceKind: "metric", metricCode: "leaf_lesion_pct", maxAgeDays: 0 }]
  })], [evidence[0], { ...evidence[1], observedAt: "2026-12-28T12:00:00Z" }]);
  assert.equal(result.ruleEvaluations[0].state, "supported");
});

test("malformed rule condition fails closed as unknown", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "invalid-numeric", operator: "numeric_gte", evidenceKind: "metric", metricCode: "leaf_lesion_pct", canonicalUnit: "percent" }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("RULE_CONDITION_INVALID"));
});


test("non-finite numeric thresholds fail closed", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "numeric-nan", operator: "numeric_gte", evidenceKind: "metric", min: Number.NaN, canonicalUnit: "percent" }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("RULE_CONDITION_INVALID"));
});

test("invalid or reversed rule validity intervals are not applicable", () => {
  const invalidDate = run([rule({ effectiveFrom: "2026-02-30" })]);
  assert.equal(invalidDate.ruleEvaluations[0].state, "not_applicable");
  assert.ok(invalidDate.ruleEvaluations[0].reasonCodes.includes("RULE_VALIDITY_INVALID"));
  const reversed = run([rule({ effectiveFrom: "2026-12-01", effectiveUntil: "2026-01-01" })]);
  assert.equal(reversed.ruleEvaluations[0].state, "not_applicable");
  assert.ok(reversed.ruleEvaluations[0].reasonCodes.includes("RULE_VALIDITY_INVALID"));
});

test("duplicate evidence IDs are rejected before evaluation", () => {
  assert.throws(() => run([rule()], [evidence[0], { ...evidence[0], value: "different" }]), /evidence IDs must be unique/);
});

test("duplicate rule and condition IDs are rejected before evaluation", () => {
  assert.throws(() => run([rule(), rule()]), /rule IDs and rule codes must be unique/);
  assert.throws(() => run([rule({
    supportingConditions: [{ conditionId: "required-symptom", operator: "exists", evidenceKind: "symptom" }]
  })]), /condition IDs must be unique/);
});

test("empty in-list is invalid rather than an always-false rule", () => {
  const result = run([rule({
    supportingConditions: [{ conditionId: "empty-in", operator: "in", evidenceKind: "symptom", values: [] }]
  })]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("RULE_CONDITION_INVALID"));
});


test("mixed valid categorical observations abstain instead of existentially supporting", () => {
  const rows = [
    ...evidence,
    { id: "obs-2", kind: "symptom", value: "leaf_yellowing", quality: "valid" as const }
  ];
  const result = run([rule()], rows);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_VALUES_CONFLICT"));
  assert.deepEqual(result.ruleEvaluations[0].supporting[0].evidenceIds, ["obs-1", "obs-2"]);
});

test("mixed valid numeric measurements abstain instead of accepting one matching row", () => {
  const rows = [
    evidence[0],
    evidence[1],
    { id: "metric-2", kind: "metric", metricCode: "leaf_lesion_pct", value: 5, unitCode: "percent", quality: "valid" as const, observedAt: "2026-12-27T09:00:00Z" }
  ];
  const result = run([rule({
    supportingConditions: [{
      conditionId: "numeric", operator: "numeric_gte", evidenceKind: "metric",
      metricCode: "leaf_lesion_pct", min: 10, canonicalUnit: "percent"
    }]
  })], rows);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_VALUES_CONFLICT"));
  assert.deepEqual(result.ruleEvaluations[0].supporting[0].evidenceIds, ["metric-1", "metric-2"]);
});

test("all valid observations below a threshold remain an explicit contradiction of that condition", () => {
  const rows = [
    evidence[0],
    { ...evidence[1], value: 5 }
  ];
  const result = run([rule({
    requiredConditions: [{
      conditionId: "threshold", operator: "numeric_gte", evidenceKind: "metric",
      metricCode: "leaf_lesion_pct", min: 10, canonicalUnit: "percent"
    }],
    supportingConditions: [{ conditionId: "support", operator: "exists", evidenceKind: "symptom" }]
  })], rows);
  assert.equal(result.ruleEvaluations[0].state, "contradicted");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("CONDITION_NOT_SATISFIED"));
});


test("age_days_lte treats stale evidence as unknown, not a negative diagnosis", () => {
  const result = run([rule({
    supportingConditions: [{
      conditionId: "fresh", operator: "age_days_lte", evidenceKind: "metric",
      metricCode: "leaf_lesion_pct", maxAgeDays: 0
    }]
  })], [evidence[0], { ...evidence[1], observedAt: "2026-12-26T08:00:00Z" }]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_STALE"));
});

test("future evidence timestamps fail closed as unknown", () => {
  const result = run([rule({
    supportingConditions: [{
      conditionId: "fresh", operator: "age_days_lte", evidenceKind: "metric",
      metricCode: "leaf_lesion_pct", maxAgeDays: 1
    }]
  })], [evidence[0], { ...evidence[1], observedAt: "2026-12-29T08:00:00Z" }]);
  assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
  assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_TIMESTAMP_INVALID_OR_FUTURE"));
});

test("same cause code cannot carry conflicting category or display labels", () => {
  assert.throws(() => run([
    rule(),
    rule({ ruleId: "rule-2", ruleCode: "RICE-LEAF-SPOT-02", label: "Different cause label" })
  ]), /cause metadata must be consistent/);
});


test("age_days_lte rejects permissively parseable but non-RFC3339 timestamps", () => {
  const malformed = [
    "12/28/2026 08:00:00",
    "2026-02-30T08:00:00Z",
    "2026-12-28T25:00:00Z",
    "2026-12-28T08:00:00",
    "2026-12-28T08:00:00-00:00"
  ];
  for (const observedAt of malformed) {
    const result = run([rule({
      supportingConditions: [{
        conditionId: "strict-time", operator: "age_days_lte", evidenceKind: "metric",
        metricCode: "leaf_lesion_pct", maxAgeDays: 1
      }]
    })], [evidence[0], { ...evidence[1], observedAt }]);
    assert.equal(result.ruleEvaluations[0].state, "insufficient_evidence");
    assert.ok(result.ruleEvaluations[0].reasonCodes.includes("EVIDENCE_TIMESTAMP_INVALID_OR_FUTURE"));
  }
});

test("age_days_lte accepts a valid RFC3339 timestamp with an explicit offset", () => {
  const result = run([rule({
    supportingConditions: [{
      conditionId: "offset-time", operator: "age_days_lte", evidenceKind: "metric",
      metricCode: "leaf_lesion_pct", maxAgeDays: 1
    }]
  })], [evidence[0], { ...evidence[1], observedAt: "2026-12-28T15:00:00+07:00" }]);
  assert.equal(result.ruleEvaluations[0].state, "supported");
});
