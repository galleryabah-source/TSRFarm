import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; cycleId: string };
type SnapshotParams = Params & { snapshotId: string };
type CaptureBody = { clientMutationId: string; asOfDate: string };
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

const SCHEMA_VERSION = "plant-analysis-evidence-snapshot-v1";
const ASSEMBLER_VERSION = "a1-differential-input-v1";
const OBSERVATION_LIMIT = 250;
const CASE_LIMIT = 100;
const METRIC_LIMIT = 2_000;
const STAGE_LIMIT = 50;
const DOCUMENT_BYTE_LIMIT = 800_000;
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object",
  required: ["tenantId", "cycleId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid }
};
const snapshotParamsSchema = {
  type: "object",
  required: ["tenantId", "cycleId", "snapshotId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid, snapshotId: uuid }
};
const captureBodySchema = {
  type: "object",
  required: ["clientMutationId", "asOfDate"],
  additionalProperties: false,
  properties: {
    clientMutationId: uuid,
    asOfDate: { type: "string", format: "date" }
  }
};
const notFound: TenantResult = {
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Snapshot analisis tidak ditemukan." } }
};
const invalidDate: TenantResult = {
  statusCode: 400,
  body: { error: { code: "INVALID_AS_OF_DATE", message: "asOfDate harus berupa tanggal kalender ISO yang valid." } }
};
const truncated: TenantResult = {
  statusCode: 422,
  body: { error: { code: "SNAPSHOT_INPUT_TRUNCATED", message: "Input melebihi batas snapshot; tidak ada snapshot parsial yang disimpan." } }
};
const idempotencyConflict: TenantResult = {
  statusCode: 409,
  body: { error: { code: "SNAPSHOT_IDEMPOTENCY_CONFLICT", message: "clientMutationId telah digunakan untuk konten snapshot yang berbeda." } }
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
function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

export async function registerPlantAnalysisSnapshotRegistryRoutes(
  app: FastifyInstance,
  pool: Pool
): Promise<void> {
  app.post<{ Params: Params; Body: CaptureBody }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots",
    { schema: { params: paramsSchema, body: captureBodySchema } },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "plant_health:assess",
      async (client, actor) => {
        if (!validDate(req.body.asOfDate)) return invalidDate;

        const cycleResult = await client.query<CycleRow>(`
          SELECT pc.id AS "cycleId",pc.crop_id AS "cropId",pc.variety_id AS "varietyId",
            p.cultivation_system AS "cultivationSystem",f.country_code AS "countryCode"
          FROM planting_cycles pc
          JOIN plots p ON p.tenant_id=pc.tenant_id AND p.id=pc.plot_id
          JOIN farms f ON f.tenant_id=p.tenant_id AND f.id=p.farm_id
          WHERE pc.tenant_id=$1 AND pc.id=$2
        `, [actor.tenantId,req.params.cycleId]);
        const cycle = cycleResult.rows[0];
        if (!cycle) return {
          statusCode: 404,
          body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } }
        };

        const [observationResult,caseResult] = await Promise.all([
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
              WHERE metric_rank<=${METRIC_LIMIT + 1}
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
          `, [actor.tenantId,req.params.cycleId]),
          client.query<PlantHealthCaseRow>(`
            SELECT id,severity,affected_plant_part AS "affectedPlantPart",
              first_observed_at AS "firstObservedAt"
            FROM plant_health_cases
            WHERE tenant_id=$1 AND planting_cycle_id=$2
            ORDER BY first_observed_at DESC,id
            LIMIT ${CASE_LIMIT + 1}
          `, [actor.tenantId,req.params.cycleId])
        ]);

        const observations = observationResult.rows.slice(0,OBSERVATION_LIMIT);
        const cases = caseResult.rows.slice(0,CASE_LIMIT);
        const metricCount = Number(observations[0]?.totalMetricCount ?? 0);
        const stageMarkers = observations.length
          ? sortedUnique(observations.map(item => item.recordedGrowthStageId ?? "__UNKNOWN_STAGE__"))
          : [];
        const historicalStageCount = stageMarkers.length;
        const evidenceCount = metricCount + cases.length*2;
        const document = {
          schemaVersion: SCHEMA_VERSION,
          assemblerVersion: ASSEMBLER_VERSION,
          tenantId: actor.tenantId,
          cycleId: cycle.cycleId,
          asOfDate: req.body.asOfDate,
          cycle: {
            cropId: cycle.cropId,
            varietyId: cycle.varietyId,
            cultivationSystem: cycle.cultivationSystem,
            countryCode: cycle.countryCode
          },
          observations: observations.map(item => ({
            id: item.id,
            observedAt: timestamp(item.observedAt),
            recordedGrowthStageId: item.recordedGrowthStageId,
            metrics: item.metrics ?? []
          })),
          plantHealthCases: cases.map(item => ({
            id: item.id,
            severity: item.severity,
            affectedPlantPart: item.affectedPlantPart,
            firstObservedAt: timestamp(item.firstObservedAt)
          })),
          quality: {
            observationCount: observations.length,
            metricCount,
            plantHealthCaseCount: cases.length,
            evidenceCount,
            historicalStageCount
          }
        };
        const serialized = canonicalJson(document);
        const byteLength = Buffer.byteLength(serialized,"utf8");
        const isTruncated =
          observationResult.rows.length>OBSERVATION_LIMIT ||
          caseResult.rows.length>CASE_LIMIT ||
          metricCount>METRIC_LIMIT ||
          historicalStageCount>STAGE_LIMIT ||
          evidenceCount>METRIC_LIMIT+CASE_LIMIT*2 ||
          byteLength>DOCUMENT_BYTE_LIMIT;
        if (isTruncated) return {
          statusCode: truncated.statusCode,
          body: {
            error: { code: "SNAPSHOT_INPUT_TRUNCATED", message: "Input melebihi batas snapshot; tidak ada snapshot parsial yang disimpan." },
            limits: {
              observations: OBSERVATION_LIMIT,
              cases: CASE_LIMIT,
              metrics: METRIC_LIMIT,
              historicalStages: STAGE_LIMIT,
              documentBytes: DOCUMENT_BYTE_LIMIT
            },
            observed: {
              observations: observationResult.rows.length,
              cases: caseResult.rows.length,
              metrics: metricCount,
              historicalStages: historicalStageCount,
              documentBytes: byteLength
            }
          }
        };

        const contentSha256 = sha256(serialized);
        const inserted = await client.query<{
          id: string; contentSha256: string; capturedAt: Date | string;
        }>(`
          INSERT INTO plant_analysis_evidence_snapshots (
            tenant_id,planting_cycle_id,as_of_date,client_mutation_id,
            content_sha256,snapshot_document,observation_count,metric_count,
            plant_health_case_count,evidence_count,historical_stage_count,
            captured_by_membership_id,schema_version,assembler_version
          ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14)
          ON CONFLICT (tenant_id,planting_cycle_id,client_mutation_id) DO NOTHING
          RETURNING id,content_sha256 AS "contentSha256",captured_at AS "capturedAt"
        `, [
          actor.tenantId,cycle.cycleId,req.body.asOfDate,req.body.clientMutationId,
          contentSha256,serialized,observations.length,metricCount,cases.length,
          evidenceCount,historicalStageCount,actor.membershipId,SCHEMA_VERSION,ASSEMBLER_VERSION
        ]);

        if (inserted.rows[0]) {
          return {
            statusCode: 201,
            body: {
              data: {
                ...inserted.rows[0],
                cycleId: cycle.cycleId,
                asOfDate: req.body.asOfDate,
                schemaVersion: SCHEMA_VERSION,
                assemblerVersion: ASSEMBLER_VERSION,
                quality: document.quality,
                replayed: false
              }
            }
          };
        }

        const existing = await client.query<{
          id: string; contentSha256: string; asOfDate: string; capturedAt: Date | string;
          observationCount: number; metricCount: number; plantHealthCaseCount: number;
          evidenceCount: number; historicalStageCount: number;
        }>(`
          SELECT id,content_sha256 AS "contentSha256",as_of_date::text AS "asOfDate",
            captured_at AS "capturedAt",observation_count AS "observationCount",
            metric_count AS "metricCount",plant_health_case_count AS "plantHealthCaseCount",
            evidence_count AS "evidenceCount",historical_stage_count AS "historicalStageCount"
          FROM plant_analysis_evidence_snapshots
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND client_mutation_id=$3
        `,[actor.tenantId,cycle.cycleId,req.body.clientMutationId]);
        const previous = existing.rows[0];
        if (!previous) return idempotencyConflict;
        if (previous.contentSha256 !== contentSha256 || previous.asOfDate !== req.body.asOfDate) {
          return idempotencyConflict;
        }
        return {
          body: {
            data: {
              ...previous,
              cycleId: cycle.cycleId,
              schemaVersion: SCHEMA_VERSION,
              assemblerVersion: ASSEMBLER_VERSION,
              quality: {
                observationCount: previous.observationCount,
                metricCount: previous.metricCount,
                plantHealthCaseCount: previous.plantHealthCaseCount,
                evidenceCount: previous.evidenceCount,
                historicalStageCount: previous.historicalStageCount
              },
              replayed: true
            }
          }
        };
      }, { isolationLevel: "REPEATABLE READ" }
    )
  );

  app.get<{ Params: SnapshotParams }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId",
    { schema: { params: snapshotParamsSchema } },
    (req,reply) => withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:read",
      async (client,actor) => {
        const result = await client.query(`
          SELECT id,planting_cycle_id AS "cycleId",snapshot_kind AS "snapshotKind",
            schema_version AS "schemaVersion",assembler_version AS "assemblerVersion",
            as_of_date::text AS "asOfDate",content_sha256 AS "contentSha256",
            snapshot_document AS document,observation_count AS "observationCount",
            metric_count AS "metricCount",plant_health_case_count AS "plantHealthCaseCount",
            evidence_count AS "evidenceCount",historical_stage_count AS "historicalStageCount",
            captured_by_membership_id AS "capturedByMembershipId",captured_at AS "capturedAt"
          FROM plant_analysis_evidence_snapshots
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3
        `,[actor.tenantId,req.params.cycleId,req.params.snapshotId]);
        const snapshot = result.rows[0];
        if (!snapshot) return notFound;
        return { body: { data: snapshot } };
      }
    )
  );
}
