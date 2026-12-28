import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { roleCan, withTenantContext } from "../auth/tenant-context.js";
import { getWeatherContext } from "../integrations/weather/open-meteo.js";
import {
  ensureWeatherLocation,
  persistWeatherContext,
  readLastWeatherContext,
  recordWeatherProviderFailure
} from "../integrations/weather/postgres.js";

type Params = { tenantId: string; cycleId: string };
const uuid = { type: "string", format: "uuid" };
const schema = {
  params: {
    type: "object",
    required: ["tenantId", "cycleId"],
    additionalProperties: false,
    properties: { tenantId: uuid, cycleId: uuid }
  }
};

export async function registerAgriculturalDecisionEvidenceRoutes(
  app: FastifyInstance,
  pool: Pool
): Promise<void> {
  app.get<{ Params: Params }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/decision-support-evidence",
    { schema },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "plant_health:read",
      async (client, actor) => {
        // This read model combines sensitive agronomy domains. A role must be
        // allowed to read plant cases and interpret soil evidence; cycle access
        // alone is deliberately insufficient.
        if (!roleCan(actor.role, "soil_health:interpret") ||
            !roleCan(actor.role, "cycle:read")) {
          return {
            statusCode: 403,
            body: { error: { code: "DECISION_SUPPORT_PERMISSION_REQUIRED",
              message: "Akses ringkasan bukti agronomis memerlukan kewenangan interpretasi." } }
          };
        }

        const cycleResult = await client.query(
          `SELECT pc.id, pc.plot_id AS "plotId", pc.crop_id AS "cropId",
             pc.variety_id AS "varietyId", pc.current_stage_id AS "currentStageId",
             c.code AS "cropCode", c.name AS "cropName",
             cv.name AS "varietyName", gs.code AS "growthStageCode",
             f.id AS "farmId", f.latitude AS "farmLatitude", f.longitude AS "farmLongitude",
             f.timezone AS "farmTimezone",
             gs.name AS "growthStageName"
           FROM planting_cycles pc
           JOIN plots p ON p.id = pc.plot_id AND p.tenant_id = pc.tenant_id
           JOIN farms f ON f.id = p.farm_id AND f.tenant_id = p.tenant_id
           JOIN crops c ON c.id = pc.crop_id
           LEFT JOIN crop_varieties cv ON cv.id = pc.variety_id
           LEFT JOIN growth_stages gs
             ON gs.id = pc.current_stage_id AND gs.crop_id = pc.crop_id
           WHERE pc.tenant_id = $1 AND pc.id = $2`,
          [actor.tenantId, req.params.cycleId]
        );
        const cycle = cycleResult.rows[0];
        if (!cycle) {
          return { statusCode: 404,
            body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } } };
        }

        const [cases, samples, knowledge] = await Promise.all([
          client.query(
            `SELECT phc.id, phc.case_status AS status, phc.severity,
               phc.affected_plant_part AS "affectedPlantPart",
               phc.symptom_summary AS "symptomSummary",
               phc.first_observed_at AS "firstObservedAt",
               phc.source_observation_id AS "sourceObservationId",
               latest.id AS "latestAssessmentId",
               latest.assessment_kind AS "assessmentKind",
               latest.diagnosis_method AS "diagnosisMethod",
               latest.candidate_causes AS "candidateCauses",
               latest.evidence_summary AS "evidenceSummary",
               latest.confidence, latest.uncertainty_notes AS "uncertaintyNotes",
               latest.reviewed_at AS "reviewedAt"
             FROM plant_health_cases phc
             LEFT JOIN LATERAL (
               SELECT a.id, a.assessment_kind, a.diagnosis_method,
                 a.candidate_causes, a.evidence_summary, a.confidence,
                 a.uncertainty_notes, a.reviewed_at
               FROM plant_health_assessments a
               WHERE a.tenant_id = phc.tenant_id AND a.case_id = phc.id
               ORDER BY a.created_at DESC, a.id DESC LIMIT 1
             ) latest ON true
             WHERE phc.tenant_id = $1 AND phc.planting_cycle_id = $2
             ORDER BY CASE phc.severity
               WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'moderate' THEN 3
               WHEN 'low' THEN 4 ELSE 5 END,
               phc.first_observed_at DESC
             LIMIT 50`,
            [actor.tenantId, req.params.cycleId]
          ),
          client.query(
            `SELECT s.id, s.sample_code AS "sampleCode",
               s.sampled_at AS "sampledAt", s.sample_status AS status,
               s.sample_depth_cm AS "sampleDepthCm",
               s.sampling_method AS "samplingMethod",
               s.planting_cycle_id AS "plantingCycleId",
               COALESCE(
                 jsonb_agg(jsonb_build_object(
                   'id', r.id, 'parameterCode', r.parameter_code,
                   'parameterLabel', r.parameter_label,
                   'value', r.numeric_value, 'unit', r.unit,
                   'method', r.analytical_method, 'quality', r.result_quality,
                   'reportedAt', r.reported_at
                 ) ORDER BY r.parameter_code, r.reported_at DESC)
                 FILTER (WHERE r.id IS NOT NULL), '[]'::jsonb
               ) AS measurements
             FROM soil_samples s
             LEFT JOIN soil_test_results r
               ON r.tenant_id = s.tenant_id AND r.sample_id = s.id
             WHERE s.tenant_id = $1 AND s.plot_id = $2
               AND s.planting_cycle_id = $3
             GROUP BY s.id
             ORDER BY s.sampled_at DESC, s.id DESC LIMIT 20`,
            [actor.tenantId, cycle.plotId, req.params.cycleId]
          ),
          client.query(
            `SELECT claim_id AS id, claim_type AS "claimType",
               statement, value_numeric AS "valueNumeric",
               range_min AS "rangeMin", range_max AS "rangeMax",
               value_text AS "valueText", unit_code AS "unitCode",
               evidence_class AS "evidenceClass", risk_class AS "riskClass",
               confidence, valid_from AS "validFrom", valid_until AS "validUntil",
               topic_code AS "topicCode", domain, revision_no AS "revisionNo",
               sources
             FROM approved_agronomy_evidence
             WHERE crop_id = $1
             ORDER BY domain, risk_class, claim_id
             LIMIT 100`,
            [cycle.cropId]
          )
        ]);

        const openCases = cases.rows.filter(row =>
          !["resolved", "dismissed"].includes(row.status)
        );
        const analyzedSamples = samples.rows.filter(row =>
          row.status === "analyzed" && row.measurements.length > 0
        );
        const evidenceAvailable = cases.rows.length > 0 ||
          samples.rows.length > 0 || knowledge.rows.length > 0;
        let weather = await getWeatherContext(
          cycle.farmLatitude === null ? null : Number(cycle.farmLatitude),
          cycle.farmLongitude === null ? null : Number(cycle.farmLongitude),
          cycle.farmTimezone
        );

        // Weather is optional evidence. Persist/read it behind a savepoint so a
        // provider or weather-table failure cannot abort the agronomy read model.
        if (cycle.farmLatitude !== null && cycle.farmLongitude !== null) {
          await client.query("SAVEPOINT weather_evidence_optional");
          try {
            const weatherLocation = await ensureWeatherLocation(client, {
              tenantId: actor.tenantId,
              farmId: cycle.farmId,
              membershipId: actor.membershipId,
              latitude: Number(cycle.farmLatitude),
              longitude: Number(cycle.farmLongitude),
              timezone: cycle.farmTimezone
            });
            await client.query(
              `SELECT tsrfarm.weather_enqueue_location(
                 $1::uuid,$2::uuid,$3::bigint,$4::numeric,$5::numeric,$6::text,$7::uuid
               )`,
              [
                actor.tenantId, weatherLocation.id, weatherLocation.locationRevision,
                weatherLocation.latitude, weatherLocation.longitude,
                cycle.farmTimezone || "Asia/Jakarta", actor.membershipId
              ]
            );
            if (weather.status === "available") {
              await persistWeatherContext(
                client, actor.tenantId, weatherLocation, actor.membershipId, weather
              );
            } else {
              await recordWeatherProviderFailure(
                client, actor.tenantId, weatherLocation, actor.membershipId,
                weather.status, weather.reason
              );
              const storedWeather = await readLastWeatherContext(
                client, actor.tenantId, weatherLocation.id
              );
              if (storedWeather) weather = storedWeather;
            }
            await client.query("RELEASE SAVEPOINT weather_evidence_optional");
          } catch (error) {
            await client.query("ROLLBACK TO SAVEPOINT weather_evidence_optional").catch(() => undefined);
            await client.query("RELEASE SAVEPOINT weather_evidence_optional").catch(() => undefined);
            req.log.warn({
              eventCode: "WEATHER_EVIDENCE_PERSISTENCE_UNAVAILABLE",
              requestId: req.id,
              errorName: error instanceof Error ? error.name : "UnknownError"
            }, "optional weather persistence/read path failed");
          }
        }

        return {
          body: {
            data: {
              cycle,
              plantHealth: {
                cases: cases.rows,
                openCaseCount: openCases.length,
                unresolvedCriticalOrHighCount: openCases.filter(row =>
                  ["critical", "high"].includes(row.severity)
                ).length
              },
              soil: {
                samples: samples.rows,
                analyzedSampleCount: analyzedSamples.length
              },
              approvedKnowledge: knowledge.rows,
              weather,
              decisionSupport: {
                status: evidenceAvailable ? "evidence_available_review_required" : "insufficient_evidence",
                recommendationStatus: "not_generated",
                humanReviewRequired: true,
                reasons: [
                  ...(cases.rows.length === 0 ? ["plant_health_case_missing"] : []),
                  ...(samples.rows.length === 0 ? ["cycle_linked_soil_sample_missing"] : []),
                  ...(knowledge.rows.length === 0 ? ["no_current_approved_crop_knowledge"] : []),
                  ...(weather.status === "available" ? [] : [`weather_${weather.status}`])
                ]
              },
              guardrails: {
                sourceRecordsRemainCanonical: true,
                onlyApprovedCurrentKnowledgeIncluded: true,
                diagnosisIsNotInferred: true,
                fertilizerOrPesticideDoseIsNotGenerated: true,
                numericSoilReferencesAreNotTreatedAsUniversalThresholds: true,
                noAutomaticCareTaskCreation: true
              }
            }
          }
        };
      }
    )
  );
}
