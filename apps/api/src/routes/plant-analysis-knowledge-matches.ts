import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";
import { matchPlantHealthClaims, type ApplicabilityContext, type GovernedPlantHealthClaim } from "../plant-analysis/applicability-matcher.js";

type Params = { tenantId: string; cycleId: string };
type Query = { asOfDate: string };
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object",
  required: ["tenantId", "cycleId"],
  additionalProperties: false,
  properties: { tenantId: uuid, cycleId: uuid }
};
const querySchema = {
  type: "object",
  required: ["asOfDate"],
  additionalProperties: false,
  properties: { asOfDate: { type: "string", format: "date" } }
};

export async function registerPlantAnalysisKnowledgeRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: Params; Querystring: Query }>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/knowledge-matches",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "plant_health:read", async (client, actor) => {
      const cycleResult = await client.query(`
        SELECT pc.id AS "cycleId", pc.crop_id AS "cropId", pc.variety_id AS "varietyId",
          p.cultivation_system AS "cultivationSystem", f.country_code AS "countryCode"
        FROM planting_cycles pc
        JOIN plots p ON p.tenant_id=pc.tenant_id AND p.id=pc.plot_id
        JOIN farms f ON f.tenant_id=p.tenant_id AND f.id=p.farm_id
        WHERE pc.tenant_id=$1 AND pc.id=$2
      `, [actor.tenantId, req.params.cycleId]);
      const cycle = cycleResult.rows[0];
      if (!cycle) return {
        statusCode: 404,
        body: { error: { code: "RESOURCE_NOT_FOUND", message: "Siklus tanam tidak ditemukan." } }
      };

      const [observations, claimRows] = await Promise.all([
        client.query(`
          SELECT DISTINCT growth_stage_id AS "historicalStageId"
          FROM observations
          WHERE tenant_id=$1 AND planting_cycle_id=$2
          ORDER BY growth_stage_id NULLS LAST
          LIMIT 50
        `, [actor.tenantId, req.params.cycleId]),
        client.query(`
          SELECT claim_id AS "claimId", revision_id AS "revisionId",
            crop_id AS "cropId", crop_variety_id AS "varietyId",
            growth_stage_id AS "growthStageId", country_code AS "countryCode",
            region_code AS "regionCode", cultivation_system AS "cultivationSystem",
            soil_context AS "soilContext", climate_context AS "climateContext",
            claim_valid_from::text AS "claimValidFrom",
            claim_valid_until::text AS "claimValidUntil",
            effective_from::text AS "effectiveFrom",
            effective_until::text AS "effectiveUntil", citations
          FROM approved_plant_health_evidence
          WHERE crop_id=$1
          ORDER BY claim_id, revision_no DESC
          LIMIT 500
        `, [cycle.cropId])
      ]);

      const claims = claimRows.rows as GovernedPlantHealthClaim[];
      const stages = observations.rows.length
        ? observations.rows.map((row: { historicalStageId: string | null }) => row.historicalStageId)
        : [null];
      const uniqueStages = [...new Set(stages)];
      const evaluations = uniqueStages.map(historicalStageId => {
        const context: ApplicabilityContext = {
          cropId: cycle.cropId,
          varietyId: cycle.varietyId,
          historicalStageId,
          countryCode: cycle.countryCode,
          // Farm address labels are not canonical region codes. Until a governed
          // region-code mapping exists, region-scoped claims must remain unknown.
          regionCode: null,
          cultivationSystem: cycle.cultivationSystem,
          soilContext: null,
          climateContext: null,
          asOfDate: req.query.asOfDate
        };
        return {
          historicalStageId,
          result: matchPlantHealthClaims(context, claims)
        };
      });

      const hasConflict = evaluations.some(item => item.result.coverage.hasKnowledgeConflict);
      return {
        body: {
          data: {
            contractVersion: "a2-applicability-v1",
            cycleId: cycle.cycleId,
            asOfDate: req.query.asOfDate,
            evaluations,
            source: "approved_plant_health_evidence",
            limitations: [
              "Pencocokan menggunakan crop, varietas, fase historis observasi, negara dan sistem budidaya yang tersedia secara eksplisit.",
              "Kode wilayah kanonis, konteks tanah dan iklim belum tersedia pada snapshot ini; klaim yang mensyaratkan dimensi tersebut tidak dianggap cocok.",
              "Setiap evaluasi mempertahankan sitasi pendukung dan kontradiktif. Konflik menghasilkan status knowledge_conflict, bukan pemeringkatan.",
              "Tidak ada diagnosis, probabilitas, rekomendasi perawatan, AI, atau mutasi data."
            ],
            coverage: {
              observationStageCount: uniqueStages.length,
              candidateClaimCount: claims.length,
              hasKnowledgeConflict: hasConflict,
              status: hasConflict ? "knowledge_conflict"
                : evaluations.some(item => item.result.coverage.matchedCount > 0) ? "matched"
                : "no_eligible_knowledge"
            }
          }
        }
      };
    })
  );
}
