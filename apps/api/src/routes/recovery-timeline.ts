import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params={tenantId:string;cycleId:string};
type Query={limit?:number;before?:string};
const uuid={type:"string",format:"uuid"};
const schema={
  params:{type:"object",required:["tenantId","cycleId"],additionalProperties:false,
    properties:{tenantId:uuid,cycleId:uuid}},
  querystring:{type:"object",additionalProperties:false,properties:{
    limit:{type:"integer",minimum:1,maximum:250,default:100},
    before:{type:"string",format:"date-time"}
  }}
};
const missing:TenantResult={statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:"Siklus tanam tidak ditemukan."}}};

export async function registerRecoveryTimelineRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  app.get<{Params:Params;Querystring:Query}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/recovery-timeline",
    {schema},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"cycle:read",async(client,actor)=>{
      const cycle=await client.query(
        `SELECT pc.id,pc.name,pc.status,pc.planted_on AS "plantedOn",
          pc.crop_id AS "cropId",c.code AS "cropCode",c.name AS "cropName",
          pc.variety_id AS "varietyId",cv.name AS "varietyName",
          pc.current_stage_id AS "currentStageId",gs.code AS "currentStageCode",
          gs.name AS "currentStageName"
         FROM planting_cycles pc
         JOIN crops c ON c.id=pc.crop_id
         LEFT JOIN crop_varieties cv ON cv.id=pc.variety_id
         LEFT JOIN growth_stages gs ON gs.id=pc.current_stage_id
         WHERE pc.tenant_id=$1 AND pc.id=$2`,
        [actor.tenantId,req.params.cycleId]
      );
      if(!cycle.rows[0])return missing;
      const limit=Math.min(Math.max(Number(req.query.limit??100),1),250);
      const observations=await client.query(
        `SELECT o.id,o.observed_at AS "observedAt",o.source,o.summary,o.notes,
          o.source_care_task_id AS "sourceCareTaskId",
          COALESCE(metric_rows.items,'[]'::jsonb) AS metrics,
          COALESCE(evaluation_rows.items,'[]'::jsonb) AS "careEvaluations"
         FROM observations o
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object(
             'observationMetricId',om.id,'cropMetricId',cm.id,'metricCode',cm.code,
             'metricName',cm.name,'valueType',cm.value_type,
             'numericValue',om.numeric_value,'textValue',om.text_value,
             'booleanValue',om.boolean_value,'unit',COALESCE(om.unit,cm.canonical_unit),
             'canonicalUnit',cm.canonical_unit
           ) ORDER BY cm.name,cm.id) AS items
           FROM observation_metrics om
           JOIN crop_metrics cm ON cm.id=om.crop_metric_id
           WHERE om.tenant_id=o.tenant_id AND om.observation_id=o.id
         ) metric_rows ON true
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object(
             'evaluationId',e.id,'careTaskId',e.care_task_id,
             'careTaskTitle',ct.title,'outcome',e.outcome,'summary',e.summary,
             'uncertaintyNotes',e.uncertainty_notes,'evaluatedAt',e.evaluated_at,
             'metricComparisons',e.metric_comparisons
           ) ORDER BY e.evaluated_at DESC) AS items
           FROM care_task_outcome_evaluations e
           JOIN care_tasks ct ON ct.id=e.care_task_id
           WHERE e.tenant_id=o.tenant_id
             AND e.planting_cycle_id=o.planting_cycle_id
             AND e.followup_observation_id=o.id
         ) evaluation_rows ON true
         WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
           AND ($3::timestamptz IS NULL OR o.observed_at<$3)
         ORDER BY o.observed_at DESC,o.id DESC
         LIMIT $4`,
        [actor.tenantId,req.params.cycleId,req.query.before??null,limit]
      );
      return {body:{data:{
        cycle:cycle.rows[0],
        timeline:observations.rows,
        pagination:{limit,hasMore:observations.rows.length===limit,
          nextBefore:observations.rows.length===limit?observations.rows[observations.rows.length-1].observedAt:null}
      }}};
    })
  );
}
