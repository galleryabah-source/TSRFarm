import type { DifferentialRule, RuleCondition } from "./differential-evaluator.js";

export type PublishedRuleSetRow = {
  ruleSetId: string;
  ruleSetCode: string;
  cropId: string;
  diagnosticDomain: string;
  countryCode: string;
  regionCode: string | null;
  cultivationSystem: string | null;
  revisionId: string;
  revisionNo: number;
  engineVersion: string;
  rulesDocument: unknown;
  contentSha256: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  sourceManifest: unknown;
};

export type RuleSourceManifestEntry = {
  ruleCode: string;
  claimId: string;
  knowledgeRevisionId: string;
  relationship: "supports" | "contradicts" | "contextualizes";
};

export type AdaptedPublishedRuleSet = {
  rules: DifferentialRule[];
  sourceManifest: RuleSourceManifestEntry[];
  ruleSetVersion: string;
};

const CAUSE_CATEGORIES = new Set([
  "pest", "pathogen", "nutrient", "water", "weather_abiotic",
  "mechanical", "physiological_disorder", "unknown"
]);
const OPERATORS = new Set([
  "exists", "equals", "not_equals", "in", "numeric_gte", "numeric_lte",
  "numeric_between", "count_gte", "age_days_lte"
]);
const STRENGTHS = new Set(["weak", "moderate", "strong"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function nullableString(value: unknown, fallback: string | null): string | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (!nonEmpty(value)) throw new Error("RULE_DOCUMENT_INVALID");
  return value;
}
function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
function asCondition(value: unknown): RuleCondition {
  const item = record(value);
  if (!item || !nonEmpty(item.conditionId) || !nonEmpty(item.evidenceKind) ||
      !nonEmpty(item.operator) || !OPERATORS.has(item.operator)) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  const result: RuleCondition = {
    conditionId: item.conditionId,
    evidenceKind: item.evidenceKind,
    operator: item.operator as RuleCondition["operator"]
  };
  if (item.metricCode !== undefined) {
    if (!nonEmpty(item.metricCode)) throw new Error("RULE_DOCUMENT_INVALID");
    result.metricCode = item.metricCode;
  }
  if (item.value !== undefined) {
    if (item.value !== null && !["string", "number", "boolean"].includes(typeof item.value)) {
      throw new Error("RULE_DOCUMENT_INVALID");
    }
    if (typeof item.value === "number" && !Number.isFinite(item.value)) throw new Error("RULE_DOCUMENT_INVALID");
    result.value = item.value as NonNullable<RuleCondition["value"]>;
  }
  if (item.values !== undefined) {
    if (!Array.isArray(item.values) || item.values.some(value =>
      value !== null && !["string", "number", "boolean"].includes(typeof value) ||
      typeof value === "number" && !Number.isFinite(value)
    )) throw new Error("RULE_DOCUMENT_INVALID");
    result.values = item.values as NonNullable<RuleCondition["values"]>;
  }
  for (const key of ["min", "max", "count", "maxAgeDays"] as const) {
    const value = item[key];
    if (value !== undefined) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("RULE_DOCUMENT_INVALID");
      result[key] = value;
    }
  }
  if (item.canonicalUnit !== undefined) {
    if (!nonEmpty(item.canonicalUnit)) throw new Error("RULE_DOCUMENT_INVALID");
    result.canonicalUnit = item.canonicalUnit;
  }
  if ((result.operator === "equals" || result.operator === "not_equals") && item.value === undefined) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "in" && (!Array.isArray(item.values) || item.values.length === 0)) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "numeric_gte" &&
      (typeof item.min !== "number" || !Number.isFinite(item.min) || !nonEmpty(item.canonicalUnit))) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "numeric_lte" &&
      (typeof item.max !== "number" || !Number.isFinite(item.max) || !nonEmpty(item.canonicalUnit))) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "numeric_between" &&
      (typeof item.min !== "number" || !Number.isFinite(item.min) ||
       typeof item.max !== "number" || !Number.isFinite(item.max) ||
       item.min > item.max || !nonEmpty(item.canonicalUnit))) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "count_gte" &&
      (!Number.isInteger(item.count) || (item.count as number) < 1)) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (result.operator === "age_days_lte" &&
      (typeof item.maxAgeDays !== "number" || !Number.isFinite(item.maxAgeDays) || item.maxAgeDays < 0)) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  return result;
}

export function adaptPublishedRuleSet(row: PublishedRuleSetRow): AdaptedPublishedRuleSet {
  const document = record(row.rulesDocument);
  if (!document || !Array.isArray(document.rules) || document.rules.length === 0 ||
      !/^[0-9a-f]{64}$/.test(row.contentSha256) ||
      !validDate(row.effectiveFrom) ||
      (row.effectiveUntil !== null && !validDate(row.effectiveUntil)) ||
      (row.effectiveUntil !== null && row.effectiveUntil < row.effectiveFrom)) {
    throw new Error("RULE_DOCUMENT_INVALID");
  }
  if (!Array.isArray(row.sourceManifest)) throw new Error("RULE_SOURCE_MANIFEST_INVALID");
  const sourceManifest = row.sourceManifest.map(value => {
    const source = record(value);
    if (!source || !nonEmpty(source.ruleCode) || !nonEmpty(source.claimId) ||
        !nonEmpty(source.knowledgeRevisionId) ||
        !["supports", "contradicts", "contextualizes"].includes(String(source.relationship))) {
      throw new Error("RULE_SOURCE_MANIFEST_INVALID");
    }
    return {
      ruleCode: source.ruleCode,
      claimId: source.claimId,
      knowledgeRevisionId: source.knowledgeRevisionId,
      relationship: source.relationship as RuleSourceManifestEntry["relationship"]
    };
  });

  const rules = document.rules.map(value => {
    const raw = record(value);
    if (!raw || !nonEmpty(raw.ruleCode) || !nonEmpty(raw.causeCode) ||
        !nonEmpty(raw.label) || !nonEmpty(raw.causeCategory) ||
        !CAUSE_CATEGORIES.has(raw.causeCategory) ||
        !Array.isArray(raw.requiredConditions) || raw.requiredConditions.length === 0 ||
        !Array.isArray(raw.supportingConditions) || raw.supportingConditions.length === 0 ||
        (raw.contradictingConditions !== undefined && !Array.isArray(raw.contradictingConditions)) ||
        !Array.isArray(raw.sourceClaimIds) || raw.sourceClaimIds.length === 0 ||
        raw.sourceClaimIds.some(id => !nonEmpty(id)) ||
        new Set(raw.sourceClaimIds as string[]).size !== raw.sourceClaimIds.length ||
        (raw.evidenceStrengthWhenSatisfied !== undefined &&
          !STRENGTHS.has(String(raw.evidenceStrengthWhenSatisfied)))) {
      throw new Error("RULE_DOCUMENT_INVALID");
    }
    const ruleCode = raw.ruleCode;
    const ruleId = nonEmpty(raw.ruleId) ? raw.ruleId : `${row.ruleSetId}:${ruleCode}`;
    const cropId = raw.cropId === undefined ? row.cropId : raw.cropId;
    if (!nonEmpty(cropId) || cropId !== row.cropId) throw new Error("RULE_DOCUMENT_SCOPE_MISMATCH");

    const rawRegion = nullableString(raw.regionCode, row.regionCode);
    const rawCultivation = nullableString(raw.cultivationSystem, row.cultivationSystem);
    if (row.regionCode !== null && rawRegion !== row.regionCode) throw new Error("RULE_DOCUMENT_SCOPE_MISMATCH");
    if (row.cultivationSystem !== null && rawCultivation !== row.cultivationSystem) {
      throw new Error("RULE_DOCUMENT_SCOPE_MISMATCH");
    }
    const ruleFrom = raw.effectiveFrom === undefined || raw.effectiveFrom === null
      ? row.effectiveFrom : raw.effectiveFrom;
    const ruleUntil = raw.effectiveUntil === undefined
      ? row.effectiveUntil : raw.effectiveUntil;
    if (!nonEmpty(ruleFrom) || !validDate(ruleFrom) ||
        (ruleUntil !== null && (!nonEmpty(ruleUntil) || !validDate(ruleUntil)))) {
      throw new Error("RULE_DOCUMENT_INVALID");
    }
    const effectiveFrom = ruleFrom > row.effectiveFrom ? ruleFrom : row.effectiveFrom;
    const effectiveUntil = ruleUntil === null ? row.effectiveUntil
      : row.effectiveUntil === null ? ruleUntil
      : ruleUntil < row.effectiveUntil ? ruleUntil : row.effectiveUntil;
    if (effectiveUntil !== null && effectiveUntil < effectiveFrom) {
      throw new Error("RULE_DOCUMENT_SCOPE_MISMATCH");
    }

    return {
      ruleId,
      ruleCode,
      causeCode: raw.causeCode,
      causeCategory: raw.causeCategory as DifferentialRule["causeCategory"],
      label: raw.label,
      cropId,
      varietyId: nullableString(raw.varietyId, null),
      historicalStageId: nullableString(raw.historicalStageId, null),
      regionCode: rawRegion,
      cultivationSystem: rawCultivation,
      effectiveFrom,
      effectiveUntil,
      requiredConditions: raw.requiredConditions.map(asCondition),
      supportingConditions: raw.supportingConditions.map(asCondition),
      contradictingConditions: (raw.contradictingConditions as unknown[] | undefined ?? []).map(asCondition),
      evidenceStrengthWhenSatisfied: (raw.evidenceStrengthWhenSatisfied ?? "moderate") as DifferentialRule["evidenceStrengthWhenSatisfied"],
      sourceClaimIds: [...new Set(raw.sourceClaimIds as string[])].sort()
    } satisfies DifferentialRule;
  });

  const ruleCodes = new Set<string>();
  const ruleIds = new Set<string>();
  for (const rule of rules) {
    if (ruleCodes.has(rule.ruleCode) || ruleIds.has(rule.ruleId)) throw new Error("RULE_DOCUMENT_INVALID");
    ruleCodes.add(rule.ruleCode);
    ruleIds.add(rule.ruleId);
    const sources = sourceManifest.filter(source => source.ruleCode === rule.ruleCode);
    if (!sources.length || rule.sourceClaimIds.some(claimId =>
      !sources.some(source => source.claimId === claimId)
    ) || !sources.some(source => source.relationship === "supports" &&
      rule.sourceClaimIds.includes(source.claimId))) {
      throw new Error("RULE_SOURCE_MANIFEST_INVALID");
    }
  }

  return {
    rules,
    sourceManifest,
    ruleSetVersion: `${row.ruleSetCode}@${row.revisionNo}:${row.contentSha256}`
  };
}
