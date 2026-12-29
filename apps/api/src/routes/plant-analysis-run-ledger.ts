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
import { validateDiagnosisEvidenceReferences } from "../plant-analysis/diagnosis-evidence-validator.js";
import {
  adaptPublishedRuleSet,
  type PublishedRuleSetRow
} from "../plant-analysis/published-rule-adapter.js";
import type { EngineAdmissionGate } from "../plant-analysis/engine-admission-gate.js";

type Params = { tenantId: string; cycleId: string; snapshotId: string };
type RunParams = Params & { runId: string };
type RunBody = { clientMutationId: string };
type CycleParams = { tenantId: string; cycleId: string };
type ListQuery = { limit?: string };
type SnapshotCycle = {
  cropId: string;
  varietyId: string | null;
  cultivationSystem: string | null;
  countryCode: string | null;
};
type SnapshotMetric = {
  id: string;
  metricCode: string;
  valueType: string;
  numericValue: number | string | null;
  textValue: string | null;
  booleanValue: boolean | null;
  unit: string | null;
  canonicalUnit: string | null;
};
type SnapshotObservation = {
  id: string;
  observedAt: string | null;
  recordedGrowthStageId: string | null;
  metrics: SnapshotMetric[];
};
type SnapshotCase = {
  id: string;
  severity: string;
  affectedPlantPart: string;
  firstObservedAt: string | null;
};
type SnapshotDocument = {
  schemaVersion: string;
  assemblerVersion: string;
  tenantId: string;
  cycleId: string;
  asOfDate: string;
  cycle: SnapshotCycle;
  observations: SnapshotObservation[];
  plantHealthCases: SnapshotCase[];
  quality: {
    observationCount: number;
    metricCount: number;
    plantHealthCaseCount: number;
    evidenceCount: number;
    historicalStageCount: number;
  };
};
type SnapshotRow = {
  id: string;
  cycleId: string;
  asOfDate: string;
  contentSha256: string;
  schemaVersion: string;
  assemblerVersion: string;
  document: unknown;
};
type RuleManifestEntry = {
  ruleSetId: string;
  ruleSetCode: string;
  diagnosticDomain: string;
  cropId: string;
  countryCode: string;
  regionCode: string | null;
  cultivationSystem: string | null;
  revisionId: string;
  revisionNo: number;
  engineVersion: string;
  contentSha256: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  sourceManifest: unknown;
};

const RUN_CONTRACT_VERSION = "plant-analysis-run-v1";
const A3_ENGINE_VERSION = "a3-engine-v1";
const A2_CONTRACT_VERSION = "a2-applicability-v1";
const CLAIM_LIMIT = 200;
const A2_DOCUMENT_BYTE_LIMIT = 1_800_000;
const RULE_MANIFEST_BYTE_LIMIT = 450_000;
const RESULT_DOCUMENT_BYTE_LIMIT = 3_700_000;
const RULE_SET_LIMIT = 100;
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object",
  required: ["tenantId", "cycleId", "snapshotId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid, snapshotId: uuid }
};
const runParamsSchema = {
  type: "object",
  required: ["tenantId", "cycleId", "snapshotId", "runId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid, snapshotId: uuid, runId: uuid }
};
const cycleParamsSchema = {
  type: "object",
  required: ["tenantId","cycleId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid }
};
const listQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { limit: { type: "string", pattern: "^[1-9][0-9]?$" } }
};
const bodySchema = {
  type: "object",
  required: ["clientMutationId"],
  additionalProperties: false,
  properties: { clientMutationId: uuid }
};
const notFound: TenantResult = {
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Snapshot atau analysis run tidak ditemukan." } }
};
const idempotencyConflict: TenantResult = {
  statusCode: 409,
  body: { error: { code: "ANALYSIS_RUN_IDEMPOTENCY_CONFLICT", message: "clientMutationId telah digunakan untuk input analisis yang berbeda." } }
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function nullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : nonEmpty(value) ? value : null;
}
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0,10) === value;
}
function canonicalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key,item]) => [key,canonicalize(item)]));
  }
  return value;
}
function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a,b) => a < b ? -1 : a > b ? 1 : 0);
}
function emptyResult(status: DifferentialResult["analysisStatus"], reason: string, asOfDate: string): DifferentialResult {
  return {
    engineVersion: A3_ENGINE_VERSION,
    ruleSetVersion: "none",
    asOfDate,
    analysisStatus: status,
    candidates: [],
    ruleEvaluations: [],
    abstentionReasons: [reason]
  };
}

function parseSnapshotDocument(
  value: unknown,
  expected: { tenantId: string; cycleId: string; asOfDate: string }
): SnapshotDocument {
  const doc = record(value);
  const cycle = record(doc?.cycle);
  const quality = record(doc?.quality);
  if (!doc || !cycle || !quality ||
      doc.schemaVersion !== "plant-analysis-evidence-snapshot-v1" ||
      doc.assemblerVersion !== "a1-differential-input-v1" ||
      doc.tenantId !== expected.tenantId ||
      doc.cycleId !== expected.cycleId ||
      doc.asOfDate !== expected.asOfDate ||
      !validDate(expected.asOfDate) ||
      !nonEmpty(cycle.cropId) ||
      !Array.isArray(doc.observations) ||
      !Array.isArray(doc.plantHealthCases)) {
    throw new Error("SNAPSHOT_DOCUMENT_INVALID");
  }
  const observations: SnapshotObservation[] = doc.observations.map(value => {
    const item = record(value);
    if (!item || !nonEmpty(item.id) || !Array.isArray(item.metrics)) throw new Error("SNAPSHOT_DOCUMENT_INVALID");
    const metrics: SnapshotMetric[] = item.metrics.map(metricValue => {
      const metric = record(metricValue);
      if (!metric || !nonEmpty(metric.id) || !nonEmpty(metric.metricCode) ||
          !nonEmpty(metric.valueType)) throw new Error("SNAPSHOT_DOCUMENT_INVALID");
      return {
        id: metric.id,
        metricCode: metric.metricCode,
        valueType: metric.valueType,
        numericValue: typeof metric.numericValue === "number" || typeof metric.numericValue === "string"
          ? metric.numericValue : null,
        textValue: typeof metric.textValue === "string" ? metric.textValue : null,
        booleanValue: typeof metric.booleanValue === "boolean" ? metric.booleanValue : null,
        unit: nullableString(metric.unit),
        canonicalUnit: nullableString(metric.canonicalUnit)
      };
    });
    return {
      id: item.id,
      observedAt: nullableString(item.observedAt),
      recordedGrowthStageId: nullableString(item.recordedGrowthStageId),
      metrics
    };
  });
  const plantHealthCases: SnapshotCase[] = doc.plantHealthCases.map(value => {
    const item = record(value);
    if (!item || !nonEmpty(item.id) || !nonEmpty(item.severity) || !nonEmpty(item.affectedPlantPart)) {
      throw new Error("SNAPSHOT_DOCUMENT_INVALID");
    }
    return {
      id: item.id,
      severity: item.severity,
      affectedPlantPart: item.affectedPlantPart,
      firstObservedAt: nullableString(item.firstObservedAt)
    };
  });
  return {
    schemaVersion: doc.schemaVersion,
    assemblerVersion: doc.assemblerVersion,
    tenantId: doc.tenantId as string,
    cycleId: doc.cycleId as string,
    asOfDate: doc.asOfDate as string,
    cycle: {
      cropId: cycle.cropId,
      varietyId: nullableString(cycle.varietyId),
      cultivationSystem: nullableString(cycle.cultivationSystem),
      countryCode: nullableString(cycle.countryCode)
    },
    observations,
    plantHealthCases,
    quality: {
      observationCount: Number(quality.observationCount ?? observations.length),
      metricCount: Number(quality.metricCount ?? observations.reduce((sum,item)=>sum+item.metrics.length,0)),
      plantHealthCaseCount: Number(quality.plantHealthCaseCount ?? plantHealthCases.length),
      evidenceCount: Number(quality.evidenceCount ?? 0),
      historicalStageCount: Number(quality.historicalStageCount ?? 0)
    }
  };
}

function buildEvidence(snapshot: SnapshotDocument): AnalysisEvidence[] {
  const evidence: AnalysisEvidence[] = [];
  for (const observation of snapshot.observations) {
    for (const metric of observation.metrics) {
      let value: string | number | boolean | null = null;
      if (metric.valueType === "number" && metric.numericValue !== null) {
        const numeric = Number(metric.numericValue);
        if (Number.isFinite(numeric)) value = numeric;
      } else if (metric.valueType === "text") {
        value = metric.textValue;
      } else if (metric.valueType === "boolean") {
        value = metric.booleanValue;
      }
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
        observedAt: observation.observedAt
      });
    }
  }
  for (const item of snapshot.plantHealthCases) {
    evidence.push({
      id: `case:${item.id}:severity`,
      kind: "case_attribute",
      metricCode: "severity",
      value: item.severity,
      quality: item.severity === "unknown" ? "unverified" : "valid",
      observedAt: item.firstObservedAt
    });
    evidence.push({
      id: `case:${item.id}:affected_plant_part`,
      kind: "case_attribute",
      metricCode: "affected_plant_part",
      value: item.affectedPlantPart,
      quality: item.affectedPlantPart === "unknown" ? "unverified" : "valid",
      observedAt: item.firstObservedAt
    });
  }
  return evidence.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export async function registerPlantAnalysisRunLedgerRoutes(
  app: FastifyInstance,
  pool: Pool,
  admissionGate: EngineAdmissionGate
): Promise<void> {
  app.post<{ Params: Params; Body: RunBody }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs",
    { schema: { params: paramsSchema, body: bodySchema } },
    (req,reply) => withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:assess",
      async (client,actor) => {
        const admission = await admissionGate.checkForNewRun(client);
        if (!admission.allowed) {
          return {
            statusCode: 503,
            body: {
              error: {
                code: admission.reasonCode,
                message: admission.reasonCode === "ENGINE_ADMISSION_UNAVAILABLE"
                  ? "Verifikasi keamanan mesin analisis sementara tidak tersedia."
                  : "Mesin analisis belum memiliki identitas build yang tervalidasi."
              }
            }
          };
        }
        const snapshotResult = await client.query<SnapshotRow>(`
          SELECT id,planting_cycle_id AS "cycleId",as_of_date::text AS "asOfDate",
            content_sha256 AS "contentSha256",schema_version AS "schemaVersion",
            assembler_version AS "assemblerVersion",snapshot_document AS document
          FROM plant_analysis_evidence_snapshots
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3
        `,[actor.tenantId,req.params.cycleId,req.params.snapshotId]);
        const snapshotRow = snapshotResult.rows[0];
        if (!snapshotRow) return notFound;
        if (snapshotRow.schemaVersion !== "plant-analysis-evidence-snapshot-v1" ||
            snapshotRow.assemblerVersion !== "a1-differential-input-v1" ||
            !/^[0-9a-f]{64}$/.test(snapshotRow.contentSha256)) {
          return {
            statusCode: 422,
            body: { error: { code: "SNAPSHOT_CONTRACT_UNSUPPORTED", message: "Versi snapshot tidak didukung oleh engine analisis ini." } }
          };
        }

        let snapshot: SnapshotDocument;
        try {
          snapshot = parseSnapshotDocument(snapshotRow.document,{
            tenantId:actor.tenantId,cycleId:snapshotRow.cycleId,asOfDate:snapshotRow.asOfDate
          });
        } catch {
          return {
            statusCode: 422,
            body: { error: { code: "SNAPSHOT_DOCUMENT_INVALID", message: "Dokumen snapshot tidak memenuhi kontrak A1." } }
          };
        }

        const [claimResult,ruleSetResult] = await Promise.all([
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
          `,[snapshot.cycle.cropId,snapshot.cycle.countryCode]),
          snapshot.cycle.countryCode ? client.query<PublishedRuleSetRow>(`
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
          `,[snapshot.cycle.cropId,snapshot.cycle.countryCode,snapshot.asOfDate,A3_ENGINE_VERSION])
            : Promise.resolve({rows:[] as PublishedRuleSetRow[]})
        ]);

        const claims = claimResult.rows.slice(0,CLAIM_LIMIT);
        const ruleSetRows = ruleSetResult.rows.slice(0,RULE_SET_LIMIT);
        const inputTruncated = claimResult.rows.length>CLAIM_LIMIT || ruleSetResult.rows.length>RULE_SET_LIMIT;
        const ruleSetManifest: RuleManifestEntry[] = ruleSetRows.map(row => ({
          ruleSetId: row.ruleSetId,
          ruleSetCode: row.ruleSetCode,
          diagnosticDomain: row.diagnosticDomain,
          cropId: row.cropId,
          countryCode: row.countryCode,
          regionCode: row.regionCode,
          cultivationSystem: row.cultivationSystem,
          revisionId: row.revisionId,
          revisionNo: row.revisionNo,
          engineVersion: row.engineVersion,
          contentSha256: row.contentSha256,
          effectiveFrom: row.effectiveFrom,
          effectiveUntil: row.effectiveUntil,
          sourceManifest: row.sourceManifest
        }));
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

        const evidence = buildEvidence(snapshot);
        const stageMarkers = snapshot.observations.length
          ? sortedUnique(snapshot.observations.map(item => item.recordedGrowthStageId ?? "__UNKNOWN_STAGE__"))
            .sort((a,b) => a === "__UNKNOWN_STAGE__" ? -1 : b === "__UNKNOWN_STAGE__" ? 1 : a < b ? -1 : a > b ? 1 : 0)
          : ["__UNKNOWN_STAGE__"];
        const stageEvaluations = stageMarkers.map(stageMarker => {
          const historicalStageId = stageMarker === "__UNKNOWN_STAGE__" ? null : stageMarker;
          const applicabilityContext: ApplicabilityContext = {
            cropId:snapshot.cycle.cropId,
            varietyId:snapshot.cycle.varietyId,
            historicalStageId,
            countryCode:snapshot.cycle.countryCode,
            regionCode:null,
            cultivationSystem:snapshot.cycle.cultivationSystem,
            soilContext:null,
            climateContext:null,
            asOfDate:snapshot.asOfDate
          };
          const a2 = matchPlantHealthClaims(applicabilityContext,claims);
          const a2Fingerprint = sha256(canonicalJson({
            contractVersion:"a2-applicability-v1",
            context:applicabilityContext,
            result:a2
          }));
          const matchedRevisionPairs = new Set(a2.matchedClaims.map(item =>
            `${item.claimId}:${item.revisionId}`
          ));
          const eligibleRuleSets = adaptedRuleSets.map(item => ({
            ...item,
            rules:item.rules.filter(rule => {
              const sources = item.sourceManifest.filter(source => source.ruleCode===rule.ruleCode);
              const everySourceMatched = rule.sourceClaimIds.every(claimId =>
                sources.some(source => source.claimId===claimId &&
                  matchedRevisionPairs.has(`${source.claimId}:${source.knowledgeRevisionId}`))
              );
              const hasMatchedSupport = sources.some(source =>
                source.relationship==="supports" &&
                rule.sourceClaimIds.includes(source.claimId) &&
                matchedRevisionPairs.has(`${source.claimId}:${source.knowledgeRevisionId}`)
              );
              return everySourceMatched && hasMatchedSupport;
            })
          }));
          const stageRules = eligibleRuleSets.flatMap(item=>item.rules);
          const a2Summary = {
            fingerprint:a2Fingerprint,
            coverage:a2.coverage,
            matchedClaims:a2.matchedClaims,
            excludedClaims:a2.excludedClaims
          };
          if (inputTruncated) {
            return {
              historicalStageId,
              a2:a2Summary,
              result:emptyResult("insufficient_evidence","KNOWLEDGE_INPUT_TRUNCATED",snapshot.asOfDate)
            };
          }
          if (a2.coverage.hasKnowledgeConflict) {
            return {
              historicalStageId,
              a2:a2Summary,
              result:emptyResult("conflicted","KNOWLEDGE_CONFLICT",snapshot.asOfDate)
            };
          }
          if (ruleDocumentInvalid) {
            return {
              historicalStageId,
              a2:a2Summary,
              result:emptyResult("insufficient_evidence","RULE_DOCUMENT_INVALID",snapshot.asOfDate)
            };
          }

          const context:RuleEvaluationContext = {
            cropId:snapshot.cycle.cropId,
            varietyId:snapshot.cycle.varietyId,
            historicalStageId,
            regionCode:null,
            cultivationSystem:snapshot.cycle.cultivationSystem,
            asOfDate:snapshot.asOfDate
          };
          const versions = sortedUnique(eligibleRuleSets
            .filter(item=>item.rules.length>0).map(item=>item.ruleSetVersion));
          const ruleSetVersion = versions.length ? versions.join("|") : "none";
          let result:DifferentialResult;
          try {
            result = evaluateDifferentialRules({
              context,evidence,rules:stageRules,
              engineVersion:A3_ENGINE_VERSION,ruleSetVersion
            });
          } catch {
            result = emptyResult("insufficient_evidence","RULE_DOCUMENT_INVALID",snapshot.asOfDate);
          }
          if (ruleSetRows.length===0) {
            result = {...result,abstentionReasons:sortedUnique([...result.abstentionReasons,"NO_PUBLISHED_RULES"])};
          } else if (stageRules.length===0) {
            const reason = a2.matchedClaims.length===0
              ? "A2_NO_APPLICABLE_SOURCE" : "A2_RULE_SOURCE_NOT_APPLICABLE";
            result = {...result,abstentionReasons:sortedUnique([...result.abstentionReasons,reason])};
          }
          return {historicalStageId,a2:a2Summary,result};
        });

        const evidenceValidation = validateDiagnosisEvidenceReferences({
          canonicalEvidenceIds:evidence.map(item=>item.id),
          stageEvaluations
        });
        if (!evidenceValidation.valid) {
          return {
            statusCode:500,
            body:{error:{
              code:"ANALYSIS_EVIDENCE_INTEGRITY_FAILED",
              message:"Referensi bukti, rule atau sumber hasil analisis tidak konsisten dengan snapshot A1/A2. Run tidak disimpan.",
              details:evidenceValidation.issues
            }}
          };
        }

        const statuses = stageEvaluations.map(item=>item.result.analysisStatus);
        const analysisStatus:DifferentialResult["analysisStatus"] =
          statuses.includes("conflicted") ? "conflicted"
          : statuses.includes("insufficient_evidence") ? "insufficient_evidence"
          : statuses.includes("differential_available") ? "differential_available"
          : statuses.includes("not_applicable") ? "not_applicable"
          : "no_rules_available";

        const a2ResultDocument = stageEvaluations.map(item => ({
          historicalStageId:item.historicalStageId,
          applicability:item.a2
        }));
        const a2ResultSha256 = sha256(canonicalJson(a2ResultDocument));
        const ruleSetManifestSha256 = sha256(canonicalJson(ruleSetManifest));
        const engineBuild = {
          engineAttestationId: admission.attestationId,
          buildArtifactSha256: admission.buildArtifactSha256,
          sourceCommitSha: admission.sourceCommitSha,
          sourceTreeSha: admission.sourceTreeSha,
          dependencyLockSha256: admission.dependencyLockSha256,
          runtimeContractSha256: admission.runtimeContractSha256,
          attestationSha256: admission.attestationSha256,
          signerKeyId: admission.signerKeyId
        };
        const inputSha256 = sha256(canonicalJson({
          runContractVersion:RUN_CONTRACT_VERSION,
          tenantId:actor.tenantId,
          cycleId:snapshot.cycleId,
          snapshotId:snapshotRow.id,
          snapshotSha256:snapshotRow.contentSha256,
          snapshotSchemaVersion:snapshotRow.schemaVersion,
          snapshotAssemblerVersion:snapshotRow.assemblerVersion,
          asOfDate:snapshot.asOfDate,
          a2ContractVersion:A2_CONTRACT_VERSION,
          engineVersion:A3_ENGINE_VERSION,
          engineBuild,
          a2ResultSha256,
          ruleSetManifestSha256
        }));
        const resultBase = {
          schemaVersion:RUN_CONTRACT_VERSION,
          tenantId:actor.tenantId,
          cycleId:snapshot.cycleId,
          snapshotId:snapshotRow.id,
          snapshotSha256:snapshotRow.contentSha256,
          snapshotSchemaVersion:snapshotRow.schemaVersion,
          snapshotAssemblerVersion:snapshotRow.assemblerVersion,
          asOfDate:snapshot.asOfDate,
          a2ContractVersion:A2_CONTRACT_VERSION,
          engineVersion:A3_ENGINE_VERSION,
          engineBuild,
          analysisStatus,
          inputSha256,
          a2ResultSha256,
          ruleSetManifestSha256,
          availablePublishedRuleSetVersions,
          stageEvaluations,
          evidenceValidation,
          inputQuality:{
            ...snapshot.quality,
            claimsEvaluated:claims.length,
            ruleSetsEvaluated:ruleSetRows.length,
            knowledgeInputTruncated:inputTruncated
          },
          limitations:[
            "Hasil merupakan differential draft, bukan diagnosis terkonfirmasi.",
            "Analisis menggunakan snapshot A1 immutable; perubahan data setelah capture tidak mengubah run ini.",
            "Kode wilayah kanonis, tanah, iklim, hasil laboratorium, cuaca, GIS dan interpretasi media belum masuk dalam konteks A2/A3.",
            "Tidak ada AI, probabilitas terkalibrasi, pemeringkatan otomatis atau rekomendasi treatment."
          ]
        };
        const resultBaseJson = canonicalJson(resultBase);
        const a2ResultJson = canonicalJson(a2ResultDocument);
        const ruleSetManifestJson = canonicalJson(ruleSetManifest);
        if (Buffer.byteLength(a2ResultJson,"utf8")>A2_DOCUMENT_BYTE_LIMIT ||
            Buffer.byteLength(ruleSetManifestJson,"utf8")>RULE_MANIFEST_BYTE_LIMIT ||
            Buffer.byteLength(resultBaseJson,"utf8")>RESULT_DOCUMENT_BYTE_LIMIT) {
          return {
            statusCode:422,
            body:{error:{
              code:"ANALYSIS_RUN_PROVENANCE_TOO_LARGE",
              message:"Provenance atau hasil analisis melebihi batas penyimpanan; tidak ada run parsial yang disimpan."
            }}
          };
        }
        const resultSha256 = sha256(resultBaseJson);
        const resultDocument = {...resultBase,resultSha256};

        const inserted = await client.query<{
          id:string; inputSha256:string; resultSha256:string; createdAt:Date|string;
        }>(`
          INSERT INTO plant_analysis_runs (
            tenant_id,planting_cycle_id,evidence_snapshot_id,run_contract_version,
            snapshot_schema_version,snapshot_assembler_version,a2_contract_version,
            as_of_date,engine_version,engine_attestation_id,build_artifact_sha256,
            source_commit_sha,source_tree_sha,dependency_lock_sha256,runtime_contract_sha256,
            attestation_sha256,signer_key_id,analysis_status,client_mutation_id,
            snapshot_sha256,input_sha256,a2_result_sha256,rule_set_manifest_sha256,
            result_sha256,a2_result_document,rule_set_manifest,result_document,
            created_by_membership_id
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
            $19,$20,$21,$22,$23,$24,$25::jsonb,$26::jsonb,$27::jsonb,$28
          )
          ON CONFLICT (tenant_id,planting_cycle_id,client_mutation_id) DO NOTHING
          RETURNING id,input_sha256 AS "inputSha256",result_sha256 AS "resultSha256",created_at AS "createdAt"
        `,[
          actor.tenantId,snapshot.cycleId,snapshotRow.id,RUN_CONTRACT_VERSION,
          snapshotRow.schemaVersion,snapshotRow.assemblerVersion,A2_CONTRACT_VERSION,
          snapshot.asOfDate,A3_ENGINE_VERSION,admission.attestationId,admission.buildArtifactSha256,
          admission.sourceCommitSha,admission.sourceTreeSha,admission.dependencyLockSha256,
          admission.runtimeContractSha256,admission.attestationSha256,admission.signerKeyId,
          analysisStatus,req.body.clientMutationId,snapshotRow.contentSha256,inputSha256,
          a2ResultSha256,ruleSetManifestSha256,resultSha256,a2ResultJson,ruleSetManifestJson,
          canonicalJson(resultDocument),actor.membershipId
        ]);

        if (inserted.rows[0]) {
          return {
            statusCode:201,
            body:{data:{
              ...inserted.rows[0],
              a2ResultSha256,
              ruleSetManifestSha256,
              cycleId:snapshot.cycleId,
              snapshotId:snapshotRow.id,
              snapshotSha256:snapshotRow.contentSha256,
              asOfDate:snapshot.asOfDate,
              engineVersion:A3_ENGINE_VERSION,
              analysisStatus,
              replayed:false,
              result:resultDocument
            }}
          };
        }

        const existing = await client.query<{
          id:string; inputSha256:string; resultSha256:string; evidenceSnapshotId:string;
          snapshotSha256:string; a2ResultSha256:string; ruleSetManifestSha256:string;
          analysisStatus:string; createdAt:Date|string; result:unknown;
        }>(`
          SELECT id,input_sha256 AS "inputSha256",result_sha256 AS "resultSha256",
            evidence_snapshot_id AS "evidenceSnapshotId",snapshot_sha256 AS "snapshotSha256",
            a2_result_sha256 AS "a2ResultSha256",
            rule_set_manifest_sha256 AS "ruleSetManifestSha256",
            analysis_status AS "analysisStatus",created_at AS "createdAt",
            result_document AS result
          FROM plant_analysis_runs
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND client_mutation_id=$3
        `,[actor.tenantId,snapshot.cycleId,req.body.clientMutationId]);
        const previous = existing.rows[0];
        if (!previous || previous.inputSha256!==inputSha256 ||
            previous.evidenceSnapshotId!==snapshotRow.id ||
            previous.snapshotSha256!==snapshotRow.contentSha256) return idempotencyConflict;
        return {
          body:{data:{
            ...previous,
            cycleId:snapshot.cycleId,
            asOfDate:snapshot.asOfDate,
            engineVersion:A3_ENGINE_VERSION,
            replayed:true,
            result:previous.result
          }}
        };
      },
      {isolationLevel:"REPEATABLE READ"}
    )
  );

  app.get<{Params:CycleParams;Querystring:ListQuery}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs",
    {schema:{params:cycleParamsSchema,querystring:listQuerySchema}},
    (req,reply)=>withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:read",
      async (client,actor)=>{
        const limit = req.query.limit === undefined ? 10 : Number(req.query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
          return {
            statusCode:400,
            body:{error:{code:"INVALID_LIMIT",message:"limit harus berupa bilangan bulat 1 sampai 25."}}
          };
        }
        const cycle = await client.query(
          "SELECT id FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
          [actor.tenantId,req.params.cycleId]
        );
        if (!cycle.rows[0]) return {
          statusCode:404,
          body:{error:{code:"RESOURCE_NOT_FOUND",message:"Siklus tanam tidak ditemukan."}}
        };
        const result = await client.query(`
          SELECT id,planting_cycle_id AS "cycleId",evidence_snapshot_id AS "snapshotId",
            as_of_date::text AS "asOfDate",engine_version AS "engineVersion",
            analysis_status AS "analysisStatus",snapshot_sha256 AS "snapshotSha256",
            input_sha256 AS "inputSha256",a2_result_sha256 AS "a2ResultSha256",
            rule_set_manifest_sha256 AS "ruleSetManifestSha256",
            result_sha256 AS "resultSha256",created_at AS "createdAt"
          FROM plant_analysis_runs
          WHERE tenant_id=$1 AND planting_cycle_id=$2
          ORDER BY created_at DESC,id DESC
          LIMIT $3
        `,[actor.tenantId,req.params.cycleId,limit]);
        return {body:{data:result.rows}};
      }
    )
  );

  app.get<{Params:RunParams}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs/:runId",
    {schema:{params:runParamsSchema}},
    (req,reply)=>withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:read",
      async (client,actor)=>{
        const result=await client.query(`
          SELECT id,planting_cycle_id AS "cycleId",evidence_snapshot_id AS "snapshotId",
            run_contract_version AS "runContractVersion",as_of_date::text AS "asOfDate",
            engine_version AS "engineVersion",analysis_status AS "analysisStatus",
            snapshot_sha256 AS "snapshotSha256",input_sha256 AS "inputSha256",
            a2_result_sha256 AS "a2ResultSha256",
            rule_set_manifest_sha256 AS "ruleSetManifestSha256",
            result_sha256 AS "resultSha256",a2_result_document AS "a2ResultDocument",
            rule_set_manifest AS "ruleSetManifest",result_document AS "result",
            created_by_membership_id AS "createdByMembershipId",created_at AS "createdAt"
          FROM plant_analysis_runs
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND evidence_snapshot_id=$3 AND id=$4
        `,[actor.tenantId,req.params.cycleId,req.params.snapshotId,req.params.runId]);
        const run=result.rows[0];
        if(!run) return notFound;
        return {body:{data:{
          ...run,
          reviewEligibility:{
            canReview:actor.role==="agronomist"&&run.createdByMembershipId!==actor.membershipId,
            reason:actor.role!=="agronomist"?"AGRONOMIST_ROLE_REQUIRED":
              run.createdByMembershipId===actor.membershipId?"RUN_CREATOR_CANNOT_REVIEW":"ELIGIBLE"
          }
        }}};
      }
    )
  );
  app.get<{Params:{tenantId:string;cycleId:string;runId:string}}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reproducibility-manifest",
    {schema:{params:{
      type:"object",required:["tenantId","cycleId","runId"],additionalProperties:false,
      properties:{tenantId:uuid,cycleId:uuid,runId:uuid}
    }}},
    (req,reply)=>withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:read",
      async(client,actor)=>{
        const source=await client.query<{
          id:string;cycleId:string;snapshotId:string;runContractVersion:string;
          snapshotSchemaVersion:string;snapshotAssemblerVersion:string;a2ContractVersion:string;
          asOfDate:string;engineVersion:string;analysisStatus:string;snapshotSha256:string;
          engineAttestationId:string|null;buildArtifactSha256:string|null;sourceCommitSha:string|null;
          sourceTreeSha:string|null;dependencyLockSha256:string|null;runtimeContractSha256:string|null;
          attestationSha256:string|null;signerKeyId:string|null;
          inputSha256:string;a2ResultSha256:string;ruleSetManifestSha256:string;resultSha256:string;
          a2ResultDocument:unknown;ruleSetManifest:unknown;result:unknown;createdAt:Date|string;
          snapshotContentSha256:string;snapshotDocument:unknown;snapshotSchema:string;
          snapshotAssembler:string;snapshotAsOfDate:string;
        }>(`
          SELECT r.id,r.planting_cycle_id AS "cycleId",r.evidence_snapshot_id AS "snapshotId",
            r.run_contract_version AS "runContractVersion",
            r.snapshot_schema_version AS "snapshotSchemaVersion",
            r.snapshot_assembler_version AS "snapshotAssemblerVersion",
            r.a2_contract_version AS "a2ContractVersion",r.as_of_date::text AS "asOfDate",
            r.engine_version AS "engineVersion",r.analysis_status AS "analysisStatus",
            r.engine_attestation_id AS "engineAttestationId",
            btrim(r.build_artifact_sha256) AS "buildArtifactSha256",
            btrim(r.source_commit_sha) AS "sourceCommitSha",btrim(r.source_tree_sha) AS "sourceTreeSha",
            btrim(r.dependency_lock_sha256) AS "dependencyLockSha256",
            btrim(r.runtime_contract_sha256) AS "runtimeContractSha256",
            btrim(r.attestation_sha256) AS "attestationSha256",r.signer_key_id AS "signerKeyId",
            btrim(r.snapshot_sha256) AS "snapshotSha256",btrim(r.input_sha256) AS "inputSha256",
            btrim(r.a2_result_sha256) AS "a2ResultSha256",
            btrim(r.rule_set_manifest_sha256) AS "ruleSetManifestSha256",
            btrim(r.result_sha256) AS "resultSha256",
            r.a2_result_document AS "a2ResultDocument",r.rule_set_manifest AS "ruleSetManifest",
            r.result_document AS result,r.created_at AS "createdAt",
            btrim(s.content_sha256) AS "snapshotContentSha256",
            s.snapshot_document AS "snapshotDocument",s.schema_version AS "snapshotSchema",
            s.assembler_version AS "snapshotAssembler",s.as_of_date::text AS "snapshotAsOfDate"
          FROM plant_analysis_runs r
          JOIN plant_analysis_evidence_snapshots s
            ON s.tenant_id=r.tenant_id AND s.planting_cycle_id=r.planting_cycle_id
             AND s.id=r.evidence_snapshot_id
          WHERE r.tenant_id=$1 AND r.planting_cycle_id=$2 AND r.id=$3
        `,[actor.tenantId,req.params.cycleId,req.params.runId]);
        const run=source.rows[0];
        if(!run)return notFound;

        const snapshotDigest=sha256(canonicalJson(run.snapshotDocument));
        const a2Digest=sha256(canonicalJson(run.a2ResultDocument));
        const ruleManifestDigest=sha256(canonicalJson(run.ruleSetManifest));
        const resultDocument=record(run.result);
        const resultWithoutDigest=resultDocument?Object.fromEntries(
          Object.entries(resultDocument).filter(([key])=>key!=="resultSha256")
        ):null;
        const resultDigest=resultWithoutDigest?sha256(canonicalJson(resultWithoutDigest)):"";
        const engineBuild = run.engineAttestationId ? {
          engineAttestationId:run.engineAttestationId,
          buildArtifactSha256:run.buildArtifactSha256,
          sourceCommitSha:run.sourceCommitSha,
          sourceTreeSha:run.sourceTreeSha,
          dependencyLockSha256:run.dependencyLockSha256,
          runtimeContractSha256:run.runtimeContractSha256,
          attestationSha256:run.attestationSha256,
          signerKeyId:run.signerKeyId
        } : null;
        const inputIdentity:Record<string,unknown>={
          runContractVersion:run.runContractVersion,
          tenantId:actor.tenantId,cycleId:run.cycleId,snapshotId:run.snapshotId,
          snapshotSha256:run.snapshotSha256,snapshotSchemaVersion:run.snapshotSchemaVersion,
          snapshotAssemblerVersion:run.snapshotAssemblerVersion,asOfDate:run.asOfDate,
          a2ContractVersion:run.a2ContractVersion,engineVersion:run.engineVersion,
          a2ResultSha256:run.a2ResultSha256,ruleSetManifestSha256:run.ruleSetManifestSha256
        };
        if(engineBuild) inputIdentity.engineBuild=engineBuild;
        const expectedInputDigest=sha256(canonicalJson(inputIdentity));
        const integrityChecks=[
          {code:"snapshot_document_sha256",status:snapshotDigest===run.snapshotContentSha256&&snapshotDigest===run.snapshotSha256?"pass":"fail"},
          {code:"snapshot_registry_identity",status:run.snapshotSchema===run.snapshotSchemaVersion&&run.snapshotAssembler===run.snapshotAssemblerVersion&&run.snapshotAsOfDate===run.asOfDate?"pass":"fail"},
          {code:"a2_result_sha256",status:a2Digest===run.a2ResultSha256?"pass":"fail"},
          {code:"rule_set_manifest_sha256",status:ruleManifestDigest===run.ruleSetManifestSha256?"pass":"fail"},
          {code:"input_sha256",status:expectedInputDigest===run.inputSha256?"pass":"fail"},
          {code:"result_sha256",status:resultDigest===run.resultSha256&&resultDocument?.resultSha256===run.resultSha256?"pass":"fail"},
          {code:"run_document_identity",status:resultDocument?.tenantId===actor.tenantId&&resultDocument?.cycleId===run.cycleId&&resultDocument?.snapshotId===run.snapshotId&&resultDocument?.engineVersion===run.engineVersion&&resultDocument?.analysisStatus===run.analysisStatus?"pass":"fail"},
          {code:"run_engine_build_identity",status:!engineBuild||
            (record(resultDocument?.engineBuild)?.engineAttestationId===engineBuild.engineAttestationId&&
             record(resultDocument?.engineBuild)?.buildArtifactSha256===engineBuild.buildArtifactSha256&&
             record(resultDocument?.engineBuild)?.sourceCommitSha===engineBuild.sourceCommitSha&&
             record(resultDocument?.engineBuild)?.sourceTreeSha===engineBuild.sourceTreeSha&&
             record(resultDocument?.engineBuild)?.dependencyLockSha256===engineBuild.dependencyLockSha256&&
             record(resultDocument?.engineBuild)?.runtimeContractSha256===engineBuild.runtimeContractSha256&&
             record(resultDocument?.engineBuild)?.attestationSha256===engineBuild.attestationSha256&&
             record(resultDocument?.engineBuild)?.signerKeyId===engineBuild.signerKeyId)?"pass":"fail"}
        ];
        const [reviews,advisories,evaluations,audits]=await Promise.all([
          client.query(`SELECT id,review_contract_version AS "contractVersion",
            btrim(reviewed_result_sha256) AS "reviewedResultSha256",decision,
            btrim(review_sha256) AS "reviewSha256",reviewed_at AS "reviewedAt"
            FROM plant_analysis_reviews WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3
            ORDER BY reviewed_at,id LIMIT 101`,[actor.tenantId,run.cycleId,run.id]),
          client.query(`SELECT id,review_id AS "reviewId",policy_version AS "policyVersion",
            risk_class AS "riskClass",action,btrim(advisory_sha256) AS "advisorySha256",
            status,created_at AS "createdAt"
            FROM plant_analysis_advisories WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3
            ORDER BY created_at,id LIMIT 101`,[actor.tenantId,run.cycleId,run.id]),
          client.query(`SELECT e.id,e.advisory_id AS "advisoryId",
            e.followup_observation_id AS "followupObservationId",e.revision_no AS "revisionNo",
            e.supersedes_evaluation_id AS "supersedesEvaluationId",
            e.evidence_schema_version AS "evidenceSchemaVersion",btrim(e.evidence_hash) AS "evidenceHash",
            e.outcome,e.evaluated_at AS "evaluatedAt",btrim(e.request_hash) AS "requestHash",
            continuity.root_evaluation_id AS "rootEvaluationId",
            continuity.revision_count AS "revisionCount",continuity.bridge_count AS "bridgeCount",
            continuity.anomaly_count AS "anomalyCount",continuity.continuity_status AS "continuityStatus"
            FROM plant_analysis_advisory_followup_evaluations e
            LEFT JOIN LATERAL plant_analysis_verification_revision_continuity($1,e.id) continuity ON true
            WHERE e.tenant_id=$1 AND e.planting_cycle_id=$2 AND e.analysis_run_id=$3
            ORDER BY e.advisory_id,e.followup_observation_id,e.revision_no,e.id LIMIT 201`,
            [actor.tenantId,run.cycleId,run.id]),
          client.query(`SELECT id,evaluation_id AS "evaluationId",verification_no AS "verificationNo",
            verification_status AS "verificationStatus",verifier_version AS "verifierVersion",
            evidence_schema_version AS "evidenceSchemaVersion",btrim(evidence_hash) AS "evidenceHash",
            btrim(previous_audit_hash) AS "previousAuditHash",btrim(audit_hash) AS "auditHash",
            verified_at AS "verifiedAt",checks
            FROM plant_analysis_verification_audits
            WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3
            ORDER BY evaluation_id,verification_no,id LIMIT 501`,
            [actor.tenantId,run.cycleId,run.id])
        ]);
        const evaluationIds=evaluations.rows.slice(0,200).map((item:{id:string})=>item.id);
        const bridges=evaluationIds.length?await client.query(`SELECT id,previous_evaluation_id AS "previousEvaluationId",
          current_evaluation_id AS "currentEvaluationId",previous_revision_no AS "previousRevisionNo",
          current_revision_no AS "currentRevisionNo",previous_audit_id AS "previousAuditId",
          current_audit_id AS "currentAuditId",btrim(previous_audit_hash) AS "previousAuditHash",
          btrim(current_audit_hash) AS "currentAuditHash",btrim(bridge_hash) AS "bridgeHash"
          FROM plant_analysis_verification_revision_bridges
          WHERE tenant_id=$1 AND current_evaluation_id=ANY($2::uuid[])
          ORDER BY current_revision_no,id LIMIT 201`,[actor.tenantId,evaluationIds]):{rows:[] as unknown[]};
        const truncated={
          reviews:reviews.rows.length>100,advisories:advisories.rows.length>100,
          evaluations:evaluations.rows.length>200,audits:audits.rows.length>500,
          revisionBridges:bridges.rows.length>200
        };
        const core={
          manifestVersion:"a20-plant-analysis-reproducibility-v1",
          subject:{tenantId:actor.tenantId,cycleId:run.cycleId,analysisRunId:run.id},
          sourceArtifacts:{
            evidenceSnapshot:{id:run.snapshotId,sha256:run.snapshotSha256,schemaVersion:run.snapshotSchemaVersion,assemblerVersion:run.snapshotAssemblerVersion,asOfDate:run.asOfDate},
            analysisRun:{id:run.id,contractVersion:run.runContractVersion,engineVersion:run.engineVersion,
              engineBuild,analysisStatus:run.analysisStatus,inputSha256:run.inputSha256,
              a2ResultSha256:run.a2ResultSha256,ruleSetManifestSha256:run.ruleSetManifestSha256,resultSha256:run.resultSha256},
            ruleSetRevisions:Array.isArray(run.ruleSetManifest)?run.ruleSetManifest:[],
            humanReviews:reviews.rows.slice(0,100),
            advisories:advisories.rows.slice(0,100),
            followupEvaluations:evaluations.rows.slice(0,200),
            verificationAudits:audits.rows.slice(0,500),
            revisionBridges:bridges.rows.slice(0,200)
          },
          integrity:{status:integrityChecks.every(item=>item.status==="pass")?"verified":"integrity_mismatch",checks:integrityChecks},
          replayability:engineBuild ? {
            status:"build_identity_bound_replay_pending_artifact_retention",
            engineVersion:run.engineVersion,
            engineAttestationId:run.engineAttestationId,
            sourceCommitSha:run.sourceCommitSha,
            buildArtifactSha256:run.buildArtifactSha256,
            attestationSha256:run.attestationSha256,
            explanation:"Run terikat pada build yang telah di-admit dan identitas sumbernya tervalidasi. Exact replay tetap menunggu verifikasi retensi serta ketersediaan artefak OCI immutable."
          } : {
            status:"blocked_missing_engine_artifact_identity",
            engineVersion:run.engineVersion,
            sourceCommitSha:null,buildArtifactSha256:null,
            explanation:"Run historis belum memiliki identitas artefak immutable; provenance tidak direkayasa dan exact replay tidak diklaim."
          },
          completeness:{truncated,complete:Object.values(truncated).every(value=>!value)}
        };
        const manifestSha256=sha256(canonicalJson(core));
        reply.header("cache-control","no-store");
        reply.header("content-type","application/json; charset=utf-8");
        return{body:{data:{...core,manifestSha256}}};
      }
    )
  );

}
