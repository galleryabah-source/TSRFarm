import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { roleCan, withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; cycleId: string };
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object",
  required: ["tenantId", "cycleId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid }
};
const notFound: TenantResult = {
  statusCode: 404,
  body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } }
};
const limit = 250;

export async function registerPlantAnalysisEvidenceRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: Params }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshot",
    { schema: { params: paramsSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "cycle:read", async (client, actor) => {
      const cycleResult = await client.query(`
        SELECT pc.id AS "cycleId", pc.name AS "cycleName", pc.status AS "cycleStatus",
          pc.planted_on AS "plantedOn", pc.expected_harvest_on AS "expectedHarvestOn",
          pc.crop_id AS "cropId", c.code AS "cropCode", c.name AS "cropName",
          c.scientific_name AS "scientificName", pc.variety_id AS "varietyId",
          cv.code AS "varietyCode", cv.name AS "varietyName",
          pc.cultivation_method AS "cultivationMethod",
          p.id AS "plotId", p.name AS "plotName", p.cultivation_system AS "cultivationSystem",
          p.soil_type AS "soilType", p.irrigation_type AS "irrigationType",
          f.id AS "farmId", f.name AS "farmName", f.timezone AS "farmTimezone",
          f.country_code AS "countryCode", f.province, f.regency, f.district, f.village,
          f.latitude, f.longitude
        FROM planting_cycles pc
        JOIN plots p ON p.tenant_id=pc.tenant_id AND p.id=pc.plot_id
        JOIN farms f ON f.tenant_id=p.tenant_id AND f.id=p.farm_id
        JOIN crops c ON c.id=pc.crop_id
        LEFT JOIN crop_varieties cv ON cv.id=pc.variety_id AND cv.crop_id=pc.crop_id
        WHERE pc.tenant_id=$1 AND pc.id=$2
      `, [actor.tenantId, req.params.cycleId]);
      const context = cycleResult.rows[0];
      if (!context) return notFound;

      const observationsResult = await client.query(`
        SELECT o.id, o.observed_at AS "observedAt", o.source, o.summary, o.notes,
          o.crop_id AS "cropId", o.growth_stage_id AS "recordedGrowthStageId",
          gs.code AS "recordedGrowthStageCode", gs.name AS "recordedGrowthStageName",
          COALESCE(jsonb_agg(jsonb_build_object(
            'id', om.id, 'metricId', cm.id, 'metricCode', cm.code, 'metricName', cm.name,
            'valueType', cm.value_type, 'numericValue', om.numeric_value,
            'textValue', om.text_value, 'booleanValue', om.boolean_value,
            'unit', om.unit, 'catalogUnit', cm.canonical_unit,
            'measurementMethod', cm.measurement_method
          ) ORDER BY cm.code) FILTER (WHERE om.id IS NOT NULL), '[]'::jsonb) AS metrics
        FROM observations o
        LEFT JOIN growth_stages gs ON gs.id=o.growth_stage_id AND gs.crop_id=o.crop_id
        LEFT JOIN observation_metrics om ON om.tenant_id=o.tenant_id AND om.observation_id=o.id
        LEFT JOIN crop_metrics cm ON cm.id=om.crop_metric_id AND cm.crop_id=o.crop_id
        WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
        GROUP BY o.id, gs.code, gs.name
        ORDER BY o.observed_at DESC, o.id DESC
        LIMIT ${limit}
      `, [actor.tenantId, req.params.cycleId]);

      const observationIds = observationsResult.rows.map((row: { id: string }) => row.id);
      const mediaResult = observationIds.length ? await client.query(`
        SELECT id, observation_id AS "observationId", content_type AS "contentType",
          size_bytes AS "sizeBytes", caption, uploaded_at AS "uploadedAt"
        FROM observation_media_assets
        WHERE tenant_id=$1 AND planting_cycle_id=$2 AND observation_id=ANY($3::uuid[])
        ORDER BY uploaded_at DESC, id
        LIMIT 250
      `, [actor.tenantId, req.params.cycleId, observationIds]) : { rows: [] };

      const canReadPlantHealth = roleCan(actor.role, "plant_health:read");
      const knowledgeMatchesResult = canReadPlantHealth && observationIds.length ? await client.query(`
        SELECT
          o.id AS "observationId",
          o.observed_at AS "observedAt",
          o.growth_stage_id AS "recordedGrowthStageId",
          e.claim_id AS "claimId",
          e.topic_code AS "topicCode",
          e.domain,
          e.claim_type AS "claimType",
          e.statement,
          e.evidence_class AS "evidenceClass",
          e.risk_class AS "riskClass",
          e.value_numeric AS "valueNumeric",
          e.range_min AS "rangeMin",
          e.range_max AS "rangeMax",
          e.value_text AS "valueText",
          e.unit_code AS "unitCode",
          e.crop_variety_id AS "cropVarietyId",
          e.growth_stage_id AS "growthStageId",
          e.country_code AS "countryCode",
          e.region_code AS "regionCode",
          e.cultivation_system AS "cultivationSystem",
          e.soil_context AS "soilContext",
          e.applicability,
          e.claim_review_level AS "claimReviewLevel",
          e.revision_review_level AS "revisionReviewLevel",
          e.supporting_sources AS "supportingSources",
          e.contradicting_sources AS "contradictingSources",
          e.contextual_sources AS "contextualSources"
        FROM observations o
        JOIN approved_plant_health_knowledge_evidence e
          ON e.crop_id=$1
         AND (e.crop_variety_id IS NULL OR e.crop_variety_id=$2)
         AND (e.growth_stage_id IS NULL OR e.growth_stage_id=o.growth_stage_id)
         AND (e.country_code IS NULL OR e.country_code=$3)
         AND e.region_code IS NULL
         AND (e.cultivation_system IS NULL OR lower(e.cultivation_system)=lower($4))
         AND (e.soil_context IS NULL OR lower(e.soil_context)=lower($5))
         AND e.climate_context IS NULL
         AND e.applicability='{}'::jsonb
        WHERE o.tenant_id=$6 AND o.planting_cycle_id=$7
          AND o.id=ANY($8::uuid[])
        ORDER BY o.observed_at DESC, o.id, e.risk_class, e.topic_code, e.claim_id
        LIMIT 1000
      `, [
        context.cropId,
        context.varietyId,
        context.countryCode,
        context.cultivationSystem,
        context.soilType,
        actor.tenantId,
        req.params.cycleId,
        observationIds
      ]) : { rows: [] };

      const casesResult = canReadPlantHealth ? await client.query(`
        SELECT ph.id, ph.case_status AS status, ph.severity, ph.affected_plant_part AS "affectedPlantPart",
          ph.symptom_summary AS "symptomSummary", ph.symptom_details AS "symptomDetails",
          ph.first_observed_at AS "firstObservedAt", ph.source_observation_id AS "sourceObservationId",
          latest.id AS "latestAssessmentId", latest.assessment_kind AS "assessmentKind",
          latest.diagnosis_method AS "diagnosisMethod", latest.candidate_causes AS "candidateCauses",
          latest.evidence_summary AS "evidenceSummary", latest.confidence,
          latest.uncertainty_notes AS "uncertaintyNotes", latest.reviewed_at AS "reviewedAt",
          latest.created_at AS "assessmentCreatedAt",
          CASE WHEN latest.id IS NULL THEN 'not_assessed'
            WHEN latest.reviewed_at IS NULL THEN 'unreviewed'
            ELSE 'reviewed' END AS "assessmentReviewStatus"
        FROM plant_health_cases ph
        LEFT JOIN LATERAL (
          SELECT a.id, a.assessment_kind, a.diagnosis_method, a.candidate_causes,
            a.evidence_summary, a.confidence, a.uncertainty_notes, a.reviewed_at, a.created_at
          FROM plant_health_assessments a
          WHERE a.tenant_id=ph.tenant_id AND a.case_id=ph.id
          ORDER BY a.created_at DESC, a.id DESC LIMIT 1
        ) latest ON true
        WHERE ph.tenant_id=$1 AND ph.planting_cycle_id=$2
        ORDER BY ph.first_observed_at DESC, ph.id
        LIMIT 100
      `, [actor.tenantId, req.params.cycleId]) : { rows: [] };

      const canReadSoil = roleCan(actor.role, "soil_health:read");
      const soilResult = canReadSoil ? await client.query(`
        SELECT s.id AS "sampleId", s.sample_code AS "sampleCode",
          s.sampled_at AS "sampledAt", s.sample_depth_cm AS "sampleDepthCm",
          s.sampling_method AS "samplingMethod", s.sample_status AS "sampleStatus",
          s.laboratory_name AS "laboratoryName", s.laboratory_report_ref AS "laboratoryReportRef",
          s.sample_notes AS "sampleNotes",
          COALESCE(jsonb_agg(jsonb_build_object(
            'id', r.id, 'parameterCode', r.parameter_code, 'parameterLabel', r.parameter_label,
            'numericValue', r.numeric_value, 'unit', r.unit, 'analyticalMethod', r.analytical_method,
            'referenceMin', r.reference_min, 'referenceMax', r.reference_max,
            'resultQuality', r.result_quality, 'provenance', r.provenance,
            'reportedAt', r.reported_at
          ) ORDER BY r.parameter_code, r.reported_at DESC) FILTER (WHERE r.id IS NOT NULL), '[]'::jsonb) AS results
        FROM soil_samples s
        LEFT JOIN soil_test_results r ON r.tenant_id=s.tenant_id AND r.sample_id=s.id
        WHERE s.tenant_id=$1 AND s.planting_cycle_id=$2
        GROUP BY s.id
        ORDER BY s.sampled_at DESC, s.id
        LIMIT 100
      `, [actor.tenantId, req.params.cycleId]) : { rows: [] };

      const followupsResult = canReadPlantHealth ? await client.query(`
        SELECT f.id, f.plant_health_case_id AS "plantHealthCaseId",
          f.observation_id AS "observationId", o.observed_at AS "observedAt",
          f.treatment_record_id AS "treatmentRecordId", f.outcome,
          f.severity_after AS "severityAfter", f.symptom_summary AS "symptomSummary",
          f.notes, f.created_at AS "createdAt"
        FROM plant_health_followups f
        JOIN observations o ON o.tenant_id=f.tenant_id
          AND o.planting_cycle_id=f.planting_cycle_id AND o.id=f.observation_id
        WHERE f.tenant_id=$1 AND f.planting_cycle_id=$2
        ORDER BY f.created_at DESC, f.id
        LIMIT 100
      `, [actor.tenantId, req.params.cycleId]) : { rows: [] };

      const observationCount = observationsResult.rows.length;
      const metricCount = observationsResult.rows.reduce((sum: number, row: { metrics: unknown[] }) => sum + row.metrics.length, 0);
      const stageMissingCount = observationsResult.rows.filter((row: { recordedGrowthStageId: string | null }) => row.recordedGrowthStageId === null).length;
      const invalidSoilCount = soilResult.rows.reduce((sum: number, sample: { results: Array<{ resultQuality: string }> }) =>
        sum + sample.results.filter(result => result.resultQuality === "invalid").length, 0);
      const assessmentsPendingReview = casesResult.rows.filter((row: { assessmentReviewStatus: string }) =>
        row.assessmentReviewStatus === "unreviewed").length;

      return {
        body: {
          data: {
            snapshot: {
              assemblerVersion: "a1-readonly-v1",
              generatedAt: new Date().toISOString(),
              cycleId: context.cycleId,
              observationLimit: limit,
              truncated: observationCount === limit
            },
            context,
            observations: observationsResult.rows,
            media: mediaResult.rows,
            plantHealthCases: casesResult.rows,
            soilEvidence: soilResult.rows,
            executionHistory: followupsResult.rows,
            knowledgeMatches: knowledgeMatchesResult.rows,
            knowledgeAvailability: {
              plantHealthProjection: "available",
              matchPolicy: "exact_known_dimensions_only",
              matchedClaims: knowledgeMatchesResult.rows.length,
              observationsWithMatches: new Set(knowledgeMatchesResult.rows.map((row: { observationId: string }) => row.observationId)).size,
              observationsWithoutMatches: Math.max(0, observationCount - new Set(knowledgeMatchesResult.rows.map((row: { observationId: string }) => row.observationId)).size),
              note: "Hanya klaim terpublikasi dan direview yang cocok pada dimensi konteks yang tersedia secara eksplisit yang disertakan."
            },
            qualityLedger: {
              observationsIncluded: observationCount,
              metricsIncluded: metricCount,
              observationsWithoutRecordedStage: stageMissingCount,
              mediaIncluded: mediaResult.rows.length,
              plantHealthCasesIncluded: casesResult.rows.length,
              assessmentsPendingReview,
              soilSamplesIncluded: soilResult.rows.length,
              invalidSoilResults: invalidSoilCount,
              status: stageMissingCount > 0 || invalidSoilCount > 0 ? "warnings" : "assembled"
            },
            limitations: [
              ...(stageMissingCount ? ["Sebagian observasi tidak memiliki snapshot fase pertumbuhan historis; fase saat ini tidak digunakan sebagai pengganti."] : []),
              ...(!canReadPlantHealth ? ["Data kasus kesehatan tanaman disembunyikan oleh kebijakan peran."] : []),
              ...(!canReadSoil ? ["Data laboratorium tanah disembunyikan oleh kebijakan peran."] : []),
              ...(assessmentsPendingReview ? ["Penilaian yang belum direview ditandai unreviewed dan tidak boleh diperlakukan sebagai diagnosis terkonfirmasi."] : []),
              "Tidak ada diagnosis baru, probabilitas terkalibrasi, rekomendasi tindakan, atau perubahan data yang dihasilkan.",
              "Tidak ada panggilan AI, cuaca eksternal, GIS tile, MQTT, atau layanan jaringan lain.",
              "Riwayat eksekusi pada snapshot ini hanya mencakup follow-up yang terhubung ke kasus; tugas perawatan umum belum digabungkan.",
              "Metadata media tidak memuat storage bucket maupun storage path privat.",
              "Klaim dengan region_code, climate_context atau applicability terstruktur ditahan dari pencocokan sampai registri konteks kanonis tersedia; tidak ada inferensi wilayah atau iklim.",
              "Pencocokan soil_context dan cultivation_system memakai kesamaan teks ternormalisasi, bukan pemetaan sinonim agronomi.",
              "Klaim yang cocok adalah evidence candidate, bukan diagnosis, penyebab terkonfirmasi atau rekomendasi tindakan."
            ]
          }
        }
      };
    })
  );
}
