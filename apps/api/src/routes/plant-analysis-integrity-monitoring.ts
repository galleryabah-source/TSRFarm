import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type Params={tenantId:string};
type Querystring={limit?:string};
const paramsSchema={type:"object",required:["tenantId"],additionalProperties:false,
 properties:{tenantId:{type:"string",format:"uuid"}}};
const querySchema={type:"object",additionalProperties:false,
 properties:{limit:{type:"string",pattern:"^(?:[1-9]|[1-4][0-9]|50)$"}}};

export async function registerPlantAnalysisIntegrityMonitoringRoutes(
 app:FastifyInstance,pool:Pool
):Promise<void>{
 app.get<{Params:Params;Querystring:Querystring}>(
  "/api/v1/tenants/:tenantId/plant-analysis/integrity-monitoring",
  {schema:{params:paramsSchema,querystring:querySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const limit=Math.min(50,Math.max(1,Number(req.query.limit??"25")));
   const result=await client.query<{
    evaluationId:string;cycleId:string;cycleName:string;cropName:string;
    advisoryId:string;runId:string;followupObservationId:string;
    outcome:string;summary:string;evaluatedAt:string;revisionNo:number;
    evidenceSchemaVersion:string;evidenceHash:string|null;
   }>(
    `SELECT e.id AS "evaluationId",e.planting_cycle_id AS "cycleId",
      pc.name AS "cycleName",c.name AS "cropName",e.advisory_id AS "advisoryId",
      e.analysis_run_id AS "runId",e.followup_observation_id AS "followupObservationId",
      e.outcome,e.summary,e.evaluated_at AS "evaluatedAt",
      e.revision_no AS "revisionNo",e.evidence_schema_version AS "evidenceSchemaVersion",
      btrim(e.evidence_hash) AS "evidenceHash"
     FROM plant_analysis_advisory_followup_evaluations e
     JOIN planting_cycles pc ON pc.tenant_id=e.tenant_id AND pc.id=e.planting_cycle_id
     JOIN crops c ON c.id=pc.crop_id
     WHERE e.tenant_id=$1
     ORDER BY e.evaluated_at DESC,e.id DESC
     LIMIT $2`,
    [actor.tenantId,limit]
   );
   reply.header("Cache-Control","no-store").header("Pragma","no-cache");
   return{body:{data:{items:result.rows,limit:result.rows.length,
    scope:"active_tenant",verificationMode:"on_demand",
    note:"Daftar ini adalah indeks evaluasi. Status integritas hanya dinyatakan setelah endpoint verifikasi A14 dijalankan."}}};
  })
 );
}
