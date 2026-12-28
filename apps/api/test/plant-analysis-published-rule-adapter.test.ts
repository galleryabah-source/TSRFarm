import test from "node:test";
import assert from "node:assert/strict";
import { adaptPublishedRuleSet, type PublishedRuleSetRow } from "../src/plant-analysis/published-rule-adapter.js";

function row(overrides: Partial<PublishedRuleSetRow> = {}): PublishedRuleSetRow {
  return {
    ruleSetId: "10000000-0000-4000-8000-000000000001",
    ruleSetCode: "RICE-DISEASE-ID",
    cropId: "20000000-0000-4000-8000-000000000001",
    diagnosticDomain: "disease",
    countryCode: "ID",
    regionCode: null,
    cultivationSystem: "open_field",
    revisionId: "30000000-0000-4000-8000-000000000001",
    revisionNo: 1,
    engineVersion: "a3-engine-v1",
    rulesDocument: {
      rules: [{
        ruleId: "rule-1",
        ruleCode: "RICE-LEAF-SPOT-01",
        causeCode: "RICE_LEAF_SPOT",
        causeCategory: "pathogen",
        label: "Leaf spot differential",
        cropId: "20000000-0000-4000-8000-000000000001",
        requiredConditions: [{
          conditionId: "required-symptom",
          operator: "exists",
          evidenceKind: "case_attribute",
          metricCode: "affected_plant_part"
        }],
        supportingConditions: [{
          conditionId: "support-severity",
          operator: "in",
          evidenceKind: "case_attribute",
          metricCode: "severity",
          values: ["moderate", "high"]
        }],
        contradictingConditions: [],
        evidenceStrengthWhenSatisfied: "moderate",
        sourceClaimIds: ["40000000-0000-4000-8000-000000000001"]
      }]
    },
    contentSha256: "a".repeat(64),
    riskClass: "medium",
    effectiveFrom: "2026-01-01",
    effectiveUntil: null,
    sourceManifest: [{
      ruleCode: "RICE-LEAF-SPOT-01",
      claimId: "40000000-0000-4000-8000-000000000001",
      knowledgeRevisionId: "50000000-0000-4000-8000-000000000001",
      relationship: "supports"
    }],
    ...overrides
  };
}

test("published rule adapter preserves exact scope, source and version provenance", () => {
  const adapted = adaptPublishedRuleSet(row());
  assert.equal(adapted.rules.length, 1);
  assert.equal(adapted.rules[0].cropId, "20000000-0000-4000-8000-000000000001");
  assert.equal(adapted.rules[0].cultivationSystem, "open_field");
  assert.deepEqual(adapted.rules[0].sourceClaimIds, ["40000000-0000-4000-8000-000000000001"]);
  assert.equal(adapted.ruleSetVersion, `RICE-DISEASE-ID@1:${"a".repeat(64)}`);
});

test("published rule adapter rejects executable or unknown operators", () => {
  const input = row({
    rulesDocument: {
      rules: [{
        ...((row().rulesDocument as { rules: Array<Record<string, unknown>> }).rules[0]),
        supportingConditions: [{
          conditionId: "unsafe",
          operator: "javascript_eval",
          evidenceKind: "symptom"
        }]
      }]
    }
  });
  assert.throws(() => adaptPublishedRuleSet(input), /RULE_DOCUMENT_INVALID/);
});

test("published rule adapter rejects rule crop scope that differs from catalog scope", () => {
  const base = row();
  const doc = base.rulesDocument as { rules: Array<Record<string, unknown>> };
  const rulesDocument = {
    rules: [{ ...doc.rules[0], cropId: "99999999-0000-4000-8000-000000000001" }]
  };
  assert.throws(() => adaptPublishedRuleSet(row({ rulesDocument })), /RULE_DOCUMENT_SCOPE_MISMATCH/);
});

test("published rule adapter rejects rule source IDs absent from exact source manifest", () => {
  const base = row();
  const doc = base.rulesDocument as { rules: Array<Record<string, unknown>> };
  const rulesDocument = {
    rules: [{ ...doc.rules[0], sourceClaimIds: ["40000000-0000-4000-8000-000000000099"] }]
  };
  assert.throws(() => adaptPublishedRuleSet(row({ rulesDocument })), /RULE_SOURCE_MANIFEST_INVALID/);
});

test("published rule adapter rejects numeric conditions without canonical units", () => {
  const base = row();
  const doc = base.rulesDocument as { rules: Array<Record<string, unknown>> };
  const rulesDocument = {
    rules: [{
      ...doc.rules[0],
      supportingConditions: [{
        conditionId: "numeric",
        operator: "numeric_gte",
        evidenceKind: "metric",
        metricCode: "lesion_pct",
        min: 10
      }]
    }]
  };
  assert.throws(() => adaptPublishedRuleSet(row({ rulesDocument })), /RULE_DOCUMENT_INVALID/);
});

test("published rule adapter rejects empty or duplicate source claim IDs", () => {
  const base = row();
  const doc = base.rulesDocument as { rules: Array<Record<string, unknown>> };
  const empty = { rules: [{ ...doc.rules[0], sourceClaimIds: [] }] };
  const duplicate = {
    rules: [{
      ...doc.rules[0],
      sourceClaimIds: [
        "40000000-0000-4000-8000-000000000001",
        "40000000-0000-4000-8000-000000000001"
      ]
    }]
  };
  assert.throws(() => adaptPublishedRuleSet(row({ rulesDocument: empty })), /RULE_DOCUMENT_INVALID/);
  assert.throws(() => adaptPublishedRuleSet(row({ rulesDocument: duplicate })), /RULE_DOCUMENT_INVALID/);
});
