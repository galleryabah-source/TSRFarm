import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";
import {
  matchPlantHealthClaims,
  type ApplicabilityContext,
  type GovernedPlantHealthClaim
} from "../plant-analysis/applicability-matcher.js";
import {
  evaluateDifferentialRules,
  type AnalysisEvidence,
  type DifferentialResult,
  type RuleEvaluationContext
} from "../plant-analysis/differential-evaluator.js";
import {
  adaptPublishedRuleSet,
  type PublishedRuleSetRow
} from "../plant-analysis/published-rule-adapter.js";

type Params = { tenantId: string; cycleId: string };
type Query = { asOfDate?: unknown };
type MetricRow = {
  id: string;
  metricCode: string;
  valueType: string;
  numericValue: string | number | null;
  textValue: string | null;
  booleanValue: boolean | null;
  unit: string | null;
  canonicalUnit: string | null;
};
type ObservationRow = {
  id: string;
  observedAt: Date | string;
  recordedGrowthStageId: string | null;
  metrics: MetricRow[];
  totalMetricCount: string | number;
};
type PlantHealthCaseRow = {
  id: string;
  severity: string;
  affectedPlantPart: string;
  firstObservedAt: Date | string;
};
type CycleRow = {
  cycleId: string;
  cropId: string;
  varietyId: string | null;
  cultivationSystem: string | null;
  countryCode: string | null;
};

const A3_ENGINE_VERSION = "a3-engine-v1";
const OBSERVATION_LIMIT = 250;
const CASE_LIMIT = 100;
const STAGE_LIMIT = 50;
const CLAIM_LIMIT = 500;
const RULE_SET_LIMIT = 100;
const EVIDENCE_LIMIT = 2_000;
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object",
  required: ["tenantId", "cycleId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid }
};
const querySchema = {
  type: "object",
  additionalProperties: true,
  properties: { asOfDate: {} }
};
const notFound: TenantResult = {
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } }
};
const invalidDate: TenantResult = {
  statusCode: 400,
  body: { error: { code: "INVALID_AS_OF_DATE", message: "asOfDate harus berupa tanggal kalender ISO yang valid." } }
};

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
function timestamp(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}
function canonicalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}
function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}
function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
function metricValue(metric: MetricRow): string | number | boolean | null {
  if (metric.valueType === "number" && metric.numericValue !== null) {
    const numeric = Number(metric.numericValue);
    return Number.isFinite(numeric) ? numeric : null;
  }
  if (metric.valueType === "text") return metric.textValue;
  if (metric.valueType === "boolean") return metric.booleanValue;
  return null;
}
function buildEvidence(
  observations: ObservationRow[],
  cases: PlantHealthCaseRow[]
): AnalysisEvidence[] {
  const evidence: AnalysisEvidence[] = [];
  for (const observation of observations) {
    const observedAt = timestamp(observation.observedAt);
    for (const metric of observation.metrics ?? []) {
      if (!metric.metricCode) continue;
      const value = metricValue(metric);
      if (value === null) continue;
      const numeric = metric.valueType === "number";
      const canonicalUnit = numeric && metric.unit !== null &&
        metric.canonicalUnit !== null && metric.unit === metric.canonicalUnit;
      evidence.push({
        id: metric.id,
        kind: "metric",
        metricCode: metric.metricCode,
        value,
        unitCode: metric.unit,
        quality: numeric && !canonicalUnit ? "unverified" : "valid",
        observedAt
      });
    }
  }
  for (const item of cases) {
    const observedAt = timestamp(item.firstObservedAt);
    evidence.push({
      id: `case:${item.id}:severity`,
      kind: "case_attribute",
      metricCode: "severity",
      value: item.severity,
      quality: item.severity === "unknown" ? "unverified" : "valid",
      observedAt
    });
    evidence.push({
      id: `case:${item.id}:affected_plant_part`,
      kind: "case_attribute",
      metricCode: "affected_plant_part",
      value: item.affectedPlantPart,
      quality: item.affectedPlantPart === "unknown" ? "unverified" : "valid",
      observedAt
    });
  }
  return evidence.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function emptyResult(status: DifferentialResult["analysisStatus"], reason: string): DifferentialResult {
  return {
    engineVersion: A3_ENGINE_VERSION,
    ruleSetVersion: "none",
    asOfDate: "",
    analysisStatus: status,
    candidates: [],
    ruleEvaluations: [],
    abstentionReasons: [reason]
  };
}

export async function registerPlantAnalysisDifferentialRoutes(
  app: FastifyInstance,
  pool: Pool
): Promise<void> {
  app.get<{ Params: Params; Querystring: Query }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/differential",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "plant_health:read",
      async (client, actor) => {
        const asOfDate = req.query.asOfDate;
        if (typeof asOfDate !== "string" || !validDate(asOfDate)) return invalidDate;

        const cycleResult = await client.query<CycleRow>(`
          SELECT pc.id AS "cycleId", pc.crop_id AS "cropId", pc.variety_id AS "varietyId",
            p.cultivation_system AS "cultivationSystem", f.country_code AS "countryCode"
          FROM planting_cycles pc
          JOIN plots p ON p.tenant_id=pc.tenant_id AND p.id=pc.plot_id
          JOIN farms f ON f.tenant_id=p.tenant_id AND f.id=p.farm_id
          WHERE pc.tenant_id=$1 AND pc.id=$2
        `, [actor.tenantId, req.params.cycleId]);
        const cycle = cycleResult.rows[0];
        if (!cycle) return notFound;

        const [observationResult, caseResult, claimResult, ruleSetResult] = await Promise.all([
          client.query<ObservationRow>(`
            WITH selected_observations AS (
              SELECT o.id,o.observed_at,o.growth_stage_id
              FROM observations o
              WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
              ORDER BY o.observed_at DESC,o.id DESC
              LIMIT ${OBSERVATION_LIMIT + 1}
            ),
            ranked_metrics AS (
              SELECT om.id,om.observation_id,cm.code,cm.value_type,
                om.numeric_value,om.text_value,om.boolean_value,om.unit,cm.canonical_unit,
                ROW_NUMBER() OVER (
                  ORDER BY so.observed_at DESC,so.id DESC,cm.code,om.id
                ) AS metric_rank
              FROM selected_observations so
              JOIN observation_metrics om
                ON om.tenant_id=$1 AND om.observation_id=so.id
              JOIN crop_metrics cm ON cm.id=om.crop_metric_id
            ),
            metric_total AS (
              SELECT count(*)::bigint AS total_metric_count FROM ranked_metrics
            ),
            metric_aggregate AS (
              SELECT observation_id,jsonb_agg(jsonb_build_object(
                'id',id,'metricCode',code,'valueType',value_type,
                'numericValue',numeric_value,'textValue',text_value,
                'booleanValue',boolean_value,'unit',unit,'canonicalUnit',canonical_unit
              ) ORDER BY metric_rank) AS metrics
              FROM ranked_metrics
              WHERE metric_rank<=${EVIDENCE_LIMIT + 1}
              GROUP BY observation_id
            )
            SELECT so.id,so.observed_at AS "observedAt",
              so.growth_stage_id AS "recordedGrowthStageId",
              COALESCE(ma.metrics,'[]'::jsonb) AS metrics,
              mt.total_metric_count AS "totalMetricCount"
            FROM selected_observations so
            CROSS JOIN metric_total mt
            LEFT JOIN metric_aggregate ma ON ma.observation_id=so.id
            ORDER BY so.observed_at DESC,so.id DESC
          `, [actor.tenantId, req.params.cycleId]),
          client.query<PlantHealthCaseRow>(`
            SELECT id,severity,affected_plant_part AS "affectedPlantPart",
              first_observed_at AS "firstObservedAt"
            FROM plant_health_cases
            WHERE tenant_id=$1 AND planting_cycle_id=$2
            ORDER BY first_observed_at DESC,id
            LIMIT ${CASE_LIMIT + 1}
          `, [actor.tenantId, req.params.cycleId]),
          client.query<GovernedPlantHealthClaim>(`
            SELECT claim_id AS "claimId",revision_id AS "revisionId",
              crop_id AS "cropId",crop_variety_id AS "varietyId",
              growth_stage_id AS "growthStageId",country_code AS "countryCode",
              region_code AS "regionCode",cultivation_system AS "cultivationSystem",
              soil_context AS "soilContext",climate_context AS "climateContext",
              claim_valid_from::text AS "claimValidFrom",
              claim_valid_until::text AS "claimValidUntil",
              effective_from::text AS "effectiveFrom",
              effective_until::text AS "effectiveUntil",citations
            FROM approved_plant_health_evidence
            WHERE crop_id=$1 AND (country_code IS NULL OR country_code=$2)
            ORDER BY claim_id,revision_no DESC,revision_id
            LIMIT ${CLAIM_LIMIT + 1}
          `, [cycle.cropId,cycle.countryCode]),
          cycle.countryCode ? client.query<PublishedRuleSetRow>(`
            SELECT rule_set_id AS "ruleSetId",rule_set_code AS "ruleSetCode",
              crop_id AS "cropId",diagnostic_domain AS "diagnosticDomain",
              country_code AS "countryCode",region_code AS "regionCode",
              cultivation_system AS "cultivationSystem",revision_id AS "revisionId",
              revision_no AS "revisionNo",engine_version AS "engineVersion",
              rules_document AS "rulesDocument",content_sha256 AS "contentSha256",
              effective_from::text AS "effectiveFrom",effective_until::text AS "effectiveUntil",
              source_manifest AS "sourceManifest"
            FROM published_plant_analysis_rule_sets
            WHERE crop_id=$1 AND country_code=$2
              AND effective_from<=$3
              AND (effective_until IS NULL OR effective_until>=$3)
              AND engine_version=$4
            ORDER BY rule_set_code,revision_no
            LIMIT ${RULE_SET_LIMIT + 1}
          `, [cycle.cropId,cycle.countryCode,asOfDate,A3_ENGINE_VERSION])
            : Promise.resolve({ rows: [] as PublishedRuleSetRow[] })
        ]);

        const observations = observationResult.rows.slice(0, OBSERVATION_LIMIT);
        const cases = caseResult.rows.slice(0, CASE_LIMIT);
        const claims = claimResult.rows.slice(0, CLAIM_LIMIT);
        const metricsCount = Number(observations[0]?.totalMetricCount ?? 0);
        const evidence = buildEvidence(observations, cases);
        const stageMarkers = observations.length
          ? sortedUnique(observations.map(item => item.recordedGrowthStageId ?? "__UNKNOWN_STAGE__"))
            .sort((a, b) => a === "__UNKNOWN_STAGE__" ? -1
              : b === "__UNKNOWN_STAGE__" ? 1 : a < b ? -1 : a > b ? 1 : 0)
          : ["__UNKNOWN_STAGE__"];
        const stageLimitExceeded = stageMarkers.length > STAGE_LIMIT;
        const inputTruncated =
          observationResult.rows.length > OBSERVATION_LIMIT ||
          caseResult.rows.length > CASE_LIMIT ||
          claimResult.rows.length > CLAIM_LIMIT ||
          ruleSetResult.rows.length > RULE_SET_LIMIT ||
          metricsCount > EVIDENCE_LIMIT ||
          evidence.length > EVIDENCE_LIMIT ||
          stageLimitExceeded;
        const boundedEvidence = evidence.slice(0, EVIDENCE_LIMIT);
        const evidenceSnapshotFingerprint = fingerprint({
          assemblerVersion: "a1-differential-input-v1",
          cycle,
          observations,
          cases,
          evidence: boundedEvidence
        });

        const ruleSetRows = ruleSetResult.rows.slice(0, RULE_SET_LIMIT);
        const availablePublishedRuleSetVersions = sortedUnique(ruleSetRows.map(row =>
          `${row.ruleSetCode}@${row.revisionNo}:${row.contentSha256}`
        ));
        let adaptedRuleSets: ReturnType<typeof adaptPublishedRuleSet>[] = [];
        let ruleDocumentInvalid = false;
        try {
          adaptedRuleSets = ruleSetRows.map(adaptPublishedRuleSet);
        } catch {
          ruleDocumentInvalid = true;
        }

        const stageIds = stageMarkers.slice(0, STAGE_LIMIT);
        const stageEvaluations = stageIds.map(stageMarker => {
          const historicalStageId = stageMarker === "__UNKNOWN_STAGE__" ? null : stageMarker;
          const applicabilityContext: ApplicabilityContext = {
            cropId: cycle.cropId,
            varietyId: cycle.varietyId,
            historicalStageId,
            countryCode: cycle.countryCode,
            // Province/regency labels are not canonical region codes.
            regionCode: null,
            cultivationSystem: cycle.cultivationSystem,
            soilContext: null,
            climateContext: null,
            asOfDate: asOfDate
          };
          const a2 = matchPlantHealthClaims(applicabilityContext, claims);
          const a2Fingerprint = fingerprint({
            contractVersion: "a2-applicability-v1",
            context: applicabilityContext,
            result: a2
          });
          const matchedRevisionPairs = new Set(a2.matchedClaims.map(item =>
            `${item.claimId}:${item.revisionId}`
          ));
          const eligibleRuleSets = adaptedRuleSets.map(item => ({
            ...item,
            rules: item.rules.filter(rule => {
              const sources = item.sourceManifest.filter(source => source.ruleCode === rule.ruleCode);
              const everySourceMatched = rule.sourceClaimIds.every(claimId =>
                sources.some(source => source.claimId === claimId &&
                  matchedRevisionPairs.has(`${source.claimId}:${source.knowledgeRevisionId}`))
              );
              const hasMatchedSupport = sources.some(source =>
                source.relationship === "supports" &&
                rule.sourceClaimIds.includes(source.claimId) &&
                matchedRevisionPairs.has(`${source.claimId}:${source.knowledgeRevisionId}`)
              );
              return everySourceMatched && hasMatchedSupport;
            })
          }));
          const stageRules = eligibleRuleSets.flatMap(item => item.rules);
          const a2Summary = {
            fingerprint: a2Fingerprint,
            coverage: a2.coverage,
            matchedClaims: a2.matchedClaims,
            excludedClaims: a2.excludedClaims
          };
          if (inputTruncated) {
            const result = emptyResult("insufficient_evidence", "INPUT_TRUNCATED");
            result.asOfDate = asOfDate;
            return { historicalStageId, a2: a2Summary, result };
          }
          if (a2.coverage.hasKnowledgeConflict) {
            const result = emptyResult("conflicted", "KNOWLEDGE_CONFLICT");
            result.asOfDate = asOfDate;
            return { historicalStageId, a2: a2Summary, result };
          }
          if (ruleDocumentInvalid) {
            const result = emptyResult("insufficient_evidence", "RULE_DOCUMENT_INVALID");
            result.asOfDate = asOfDate;
            return { historicalStageId, a2: a2Summary, result };
          }
          const context: RuleEvaluationContext = {
            cropId: cycle.cropId,
            varietyId: cycle.varietyId,
            historicalStageId,
            regionCode: null,
            cultivationSystem: cycle.cultivationSystem,
            asOfDate: asOfDate
          };
          const versions = sortedUnique(eligibleRuleSets
            .filter(item => item.rules.length > 0)
            .map(item => item.ruleSetVersion));
          const ruleSetVersion = versions.length ? versions.join("|") : "none";
          let result: DifferentialResult;
          try {
            result = evaluateDifferentialRules({
              context,
              evidence: boundedEvidence,
              rules: stageRules,
              engineVersion: A3_ENGINE_VERSION,
              ruleSetVersion
            });
          } catch {
            // A published document that violates evaluator invariants must abstain,
            // never turn a governance defect into an unhandled 500 response.
            result = emptyResult("insufficient_evidence", "RULE_DOCUMENT_INVALID");
            result.asOfDate = asOfDate;
          }
          if (ruleSetRows.length === 0) {
            result = { ...result, abstentionReasons: sortedUnique([...result.abstentionReasons,"NO_PUBLISHED_RULES"]) };
          } else if (stageRules.length === 0) {
            const reason = a2.matchedClaims.length === 0
              ? "A2_NO_APPLICABLE_SOURCE" : "A2_RULE_SOURCE_NOT_APPLICABLE";
            result = { ...result, abstentionReasons: sortedUnique([...result.abstentionReasons,reason]) };
          }
          return {
            historicalStageId,
            a2: a2Summary,
            result
          };
        });

        const statuses = stageEvaluations.map(item => item.result.analysisStatus);
        const analysisStatus: DifferentialResult["analysisStatus"] =
          statuses.includes("conflicted") ? "conflicted"
          : statuses.includes("insufficient_evidence") ? "insufficient_evidence"
          : statuses.includes("differential_available") ? "differential_available"
          : statuses.includes("not_applicable") ? "not_applicable"
          : "no_rules_available";
        const usedVersions = sortedUnique(stageEvaluations.flatMap(item =>
          item.result.ruleSetVersion === "none" ? [] : item.result.ruleSetVersion.split("|")
        ));
        const a2ResultFingerprint = fingerprint(stageEvaluations.map(item => ({
          historicalStageId: item.historicalStageId,
          a2Fingerprint: item.a2.fingerprint
        })));
        const evaluationFingerprint = fingerprint({
          contractVersion: "a3-readonly-v1",
          evidenceSnapshotFingerprint,
          a2ResultFingerprint,
          engineVersion: A3_ENGINE_VERSION,
          availablePublishedRuleSetVersions,
          ruleSetVersions: usedVersions,
          asOfDate: asOfDate,
          stageEvaluations
        });

        return {
          body: {
            data: {
              contractVersion: "a3-readonly-v1",
              cycleId: cycle.cycleId,
              asOfDate: asOfDate,
              analysisStatus,
              provenance: {
                evidenceSnapshot: {
                  assemblerVersion: "a1-differential-input-v1",
                  fingerprint: evidenceSnapshotFingerprint,
                  persistence: "request_time_fingerprint_not_persisted"
                },
                applicability: {
                  contractVersion: "a2-applicability-v1",
                  resultFingerprint: a2ResultFingerprint,
                  source: "approved_plant_health_evidence"
                },
                engineVersion: A3_ENGINE_VERSION,
                availablePublishedRuleSetVersions,
                ruleSetVersions: usedVersions,
                evaluationFingerprint
              },
              inputQuality: {
                observationCount: observations.length,
                plantHealthCaseCount: cases.length,
                metricCount: metricsCount,
                evidenceCount: evidence.length,
                historicalStageCount: stageMarkers.length,
                historicalStagesEvaluated: stageIds.length,
                stageLimit: STAGE_LIMIT,
                ruleSetCount: ruleSetRows.length,
                truncated: inputTruncated,
                status: inputTruncated ? "incomplete" : "bounded"
              },
              stageEvaluations,
              limitations: [
                "Hasil ini merupakan differential draft, bukan diagnosis terkonfirmasi.",
                "Fingerprint A1 dihitung saat permintaan dan belum menjadi snapshot immutable yang tersimpan permanen.",
                "Hanya metrik observasi dengan nilai kanonis dan atribut kasus terstruktur yang digunakan; ringkasan gejala bebas dan media tidak ditafsirkan.",
                "Kode wilayah kanonis, konteks tanah, iklim, hasil laboratorium, dan interpretasi media belum terintegrasi ke input A3 ini.",
                "Rule harus published, sesuai negara/tanggal/versi engine, dan memiliki sumber A2 yang cocok untuk fase historis.",
                "Tidak ada AI, probabilitas terkalibrasi, pemeringkatan, diagnosis terkonfirmasi, rekomendasi treatment, atau mutasi data."
              ]
            }
          }
        };
      }, { isolationLevel: "REPEATABLE READ" }
    )
  );
}
