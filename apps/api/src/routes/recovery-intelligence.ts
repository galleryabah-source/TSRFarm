import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; cycleId: string };
type Query = { limit?: number };
const uuid = { type: "string", format: "uuid" };
const schema = {
  params: {
    type: "object", required: ["tenantId", "cycleId"], additionalProperties: false,
    properties: { tenantId: uuid, cycleId: uuid }
  },
  querystring: {
    type: "object", additionalProperties: false,
    properties: { limit: { type: "integer", minimum: 2, maximum: 250, default: 100 } }
  }
};
const missing: TenantResult = {
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } }
};

type MetricPoint = {
  cropMetricId: string;
  metricCode: string;
  metricName: string;
  observationId: string;
  observedAt: string;
  growthStageId: string | null;
  growthStageCode: string | null;
  growthStageName: string | null;
  value: string;
  unit: string | null;
  canonicalUnit: string | null;
  interpretationId: string | null;
  interpretationMode: string | null;
  targetMin: string | null;
  targetMax: string | null;
  sourceReference: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  applicabilityNotes: string | null;
};

function assessTrend(points: MetricPoint[]) {
  const latest = points[points.length - 1];
  const previous = points.length > 1 ? points[points.length - 2] : undefined;
  if (!latest) return { status: "insufficient_observations", signal: "unknown" };

  const mode = latest.interpretationMode;
  if (!mode || !latest.interpretationId) {
    return { status: "observe_only", signal: "unknown", reason: "no_current_approved_context_match" };
  }
  const value = Number(latest.value);
  const min = latest.targetMin === null ? null : Number(latest.targetMin);
  const max = latest.targetMax === null ? null : Number(latest.targetMax);

  if (mode === "target_range") {
    const signal = min !== null && value < min ? "below_target"
      : max !== null && value > max ? "above_target" : "within_target";
    return { status: "interpreted", signal };
  }
  if (mode === "stable_band") {
    const within = min !== null && max !== null && value >= min && value <= max;
    return { status: "interpreted", signal: within ? "within_band" : "outside_band" };
  }
  if (!previous) return { status: "insufficient_observations", signal: "unknown" };
  if (previous.unit !== latest.unit || previous.canonicalUnit !== latest.canonicalUnit ||
      previous.interpretationId !== latest.interpretationId || previous.growthStageId !== latest.growthStageId) {
    return { status: "observe_only", signal: "unknown", reason: "incompatible_measurement_or_interpretation_context" };
  }

  const delta = value - Number(previous.value);
  if (delta === 0) return { status: "interpreted", signal: "no_directional_change", delta: "0" };
  const preferred = mode === "higher_is_better" ? delta > 0 : delta < 0;
  return {
    status: "interpreted",
    signal: preferred ? "moving_in_preferred_direction" : "moving_away_from_preferred_direction",
    delta: String(delta)
  };
}

export async function registerRecoveryIntelligenceRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: Params; Querystring: Query }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-intelligence",
    { schema },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "cycle:read",
      async (client, actor) => {
        const cycleResult = await client.query(
          `SELECT pc.id, pc.crop_id AS "cropId", c.code AS "cropCode", c.name AS "cropName",
            pc.variety_id AS "varietyId", cv.name AS "varietyName",
            pc.current_stage_id AS "currentStageId", gs.code AS "currentStageCode",
            gs.name AS "currentStageName"
           FROM planting_cycles pc
           JOIN crops c ON c.id = pc.crop_id
           LEFT JOIN crop_varieties cv ON cv.id = pc.variety_id
           LEFT JOIN growth_stages gs ON gs.id = pc.current_stage_id
           WHERE pc.tenant_id = $1 AND pc.id = $2`,
          [actor.tenantId, req.params.cycleId]
        );
        const cycle = cycleResult.rows[0];
        if (!cycle) return missing;

        const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 2), 250);
        // Interpretations are selected as-of each observation date and the exact
        // stage snapshot stored with that observation; current cycle stage is never substituted.
        const metricResult = await client.query<MetricPoint>(
          `WITH metric_points AS (
             SELECT cm.id AS "cropMetricId", cm.code AS "metricCode", cm.name AS "metricName",
               o.id AS "observationId", o.observed_at AS "observedAt",
               o.growth_stage_id AS "growthStageId",
               observation_stage.code AS "growthStageCode",
               observation_stage.name AS "growthStageName",
               om.numeric_value::text AS value,
               COALESCE(om.unit, cm.canonical_unit) AS unit,
               cm.canonical_unit AS "canonicalUnit",
               interpretation.id AS "interpretationId",
               interpretation.interpretation_mode AS "interpretationMode",
               interpretation.target_min::text AS "targetMin",
               interpretation.target_max::text AS "targetMax",
               interpretation.source_reference AS "sourceReference",
               interpretation.reviewed_by AS "reviewedBy",
               interpretation.reviewed_at AS "reviewedAt",
               interpretation.applicability_notes AS "applicabilityNotes",
               row_number() OVER (PARTITION BY cm.id ORDER BY o.observed_at DESC, o.id DESC) AS point_rank
             FROM observations o
             JOIN observation_metrics om
               ON om.tenant_id = o.tenant_id AND om.observation_id = o.id
             JOIN crop_metrics cm ON cm.id = om.crop_metric_id
             LEFT JOIN growth_stages observation_stage
               ON observation_stage.id = o.growth_stage_id AND observation_stage.crop_id = $3
             LEFT JOIN LATERAL (
               SELECT i.id, i.interpretation_mode, i.target_min, i.target_max,
                 i.source_reference, i.reviewed_by, i.reviewed_at, i.applicability_notes
               FROM crop_metric_interpretations i
               WHERE i.crop_id = $3 AND i.crop_metric_id = cm.id
                 AND i.review_status = 'approved'
                 AND i.interpretation_mode <> 'observe_only'
                 AND (i.growth_stage_id IS NULL OR i.growth_stage_id = o.growth_stage_id)
                 AND (i.variety_id IS NULL OR i.variety_id = $4)
                 AND (i.valid_from IS NULL OR i.valid_from <= o.observed_at::date)
                 AND (i.valid_until IS NULL OR i.valid_until >= o.observed_at::date)
               ORDER BY ((i.growth_stage_id IS NOT NULL)::int + (i.variety_id IS NOT NULL)::int) DESC,
                 (i.variety_id IS NOT NULL) DESC,
                 (i.growth_stage_id IS NOT NULL) DESC,
                 i.valid_from DESC NULLS LAST, i.reviewed_at DESC
               LIMIT 1
             ) interpretation ON true
             WHERE o.tenant_id = $1 AND o.planting_cycle_id = $2
               AND cm.value_type = 'number' AND om.numeric_value IS NOT NULL
               AND cm.canonical_unit IS NOT NULL
               AND COALESCE(om.unit, cm.canonical_unit) = cm.canonical_unit
           )
           SELECT "cropMetricId", "metricCode", "metricName", "observationId",
             "observedAt", "growthStageId", "growthStageCode", "growthStageName",
             value, unit, "canonicalUnit", "interpretationId",
             "interpretationMode", "targetMin", "targetMax", "sourceReference",
             "reviewedBy", "reviewedAt", "applicabilityNotes"
           FROM metric_points
           WHERE point_rank <= $5
           ORDER BY "metricCode", "observedAt", "observationId"`,
          [actor.tenantId, req.params.cycleId, cycle.cropId, cycle.varietyId, limit]
        );

        const grouped = new Map<string, { cropMetricId: string; metricCode: string; metricName: string; unit: string; points: MetricPoint[] }>();
        for (const row of metricResult.rows) {
          const group = grouped.get(row.cropMetricId) ?? {
            cropMetricId: row.cropMetricId,
            metricCode: row.metricCode,
            metricName: row.metricName,
            unit: row.canonicalUnit ?? row.unit ?? "",
            points: []
          };
          group.points.push(row);
          grouped.set(row.cropMetricId, group);
        }

        const metricTrends = [...grouped.values()].map(metric => {
          const points = metric.points.slice(-limit);
          return {
            cropMetricId: metric.cropMetricId,
            metricCode: metric.metricCode,
            metricName: metric.metricName,
            unit: metric.unit,
            points,
            assessment: assessTrend(points),
            interpretationEvidence: points[points.length - 1]?.interpretationId ? {
              interpretationId: points[points.length - 1]?.interpretationId,
              mode: points[points.length - 1]?.interpretationMode,
              sourceReference: points[points.length - 1]?.sourceReference,
              reviewedBy: points[points.length - 1]?.reviewedBy,
              reviewedAt: points[points.length - 1]?.reviewedAt,
              applicabilityNotes: points[points.length - 1]?.applicabilityNotes,
              growthStageId: points[points.length - 1]?.growthStageId,
              growthStageCode: points[points.length - 1]?.growthStageCode,
              growthStageName: points[points.length - 1]?.growthStageName
            } : null
          };
        });

        const evaluations = await client.query(
          `SELECT e.id AS "evaluationId", e.care_task_id AS "careTaskId",
            ct.title AS "careTaskTitle", e.baseline_observation_id AS "baselineObservationId",
            e.followup_observation_id AS "followupObservationId", e.outcome, e.summary,
            e.uncertainty_notes AS "uncertaintyNotes", e.metric_comparisons AS "metricComparisons",
            e.evaluated_at AS "evaluatedAt"
           FROM care_task_outcome_evaluations e
           JOIN care_tasks ct ON ct.tenant_id=e.tenant_id
             AND ct.planting_cycle_id=e.planting_cycle_id AND ct.id=e.care_task_id
           WHERE e.tenant_id=$1 AND e.planting_cycle_id=$2
           ORDER BY e.evaluated_at DESC LIMIT $3`,
          [actor.tenantId, req.params.cycleId, limit]
        );

        return {
          body: {
            data: {
              cycle,
              metricTrends,
              careEvaluations: evaluations.rows,
              guardrails: {
                interpretationRequiresApprovedCatalog: true,
                legacyObservationStageMayBeUnknown: true,
                historicalGrowthStageCapturedAtObservation: true,
                numericDeltaIsNotDiagnosis: true,
                missingEvidenceIsNotImputed: true,
                automatedTreatmentRecommendations: false
              }
            }
          }
        };
      }
    )
  );
}
