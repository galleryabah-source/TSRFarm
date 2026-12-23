import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params={tenantId:string;cycleId:string;taskId:string};
type EvaluationBody={
  clientMutationId:string;followupObservationId:string;
  outcome:"favorable"|"no_material_change"|"unfavorable"|"mixed"|"inconclusive";
  summary:string;uncertaintyNotes?:string;
};
const uuid={type:"string",format:"uuid"};
const paramsSchema={type:"object",required:["tenantId","cycleId","taskId"],additionalProperties:false,
  properties:{tenantId:uuid,cycleId:uuid,taskId:uuid}};
const bodySchema={body:{type:"object",required:["clientMutationId","followupObservationId","outcome","summary"],
  additionalProperties:false,properties:{
    clientMutationId:uuid,followupObservationId:uuid,
    outcome:{type:"string",enum:["favorable","no_material_change","unfavorable","mixed","inconclusive"]},
    summary:{type:"string",minLength:3,maxLength:4000},uncertaintyNotes:{type:"string",maxLength:2000}
  }}};
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid=(code:string,message:string,statusCode=400):TenantResult=>({statusCode,body:{error:{code,message}}});
const missing=(name:string):TenantResult=>({statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:name+" tidak ditemukan."}}});
async function audit(client:PoolClient,tenantId:string,userId:string,evaluationId:string,requestId:string){
  await client.query(
    "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,'care_task.outcome_evaluated','care_task_outcome_evaluation',$3,$4)",
    [tenantId,userId,evaluationId,requestId]
  );
}
export async function registerCareOutcomeRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  const base="/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/:taskId/outcome-evaluations";
  app.get<{Params:Params}>(base,{schema:{params:paramsSchema}},(req,reply)=>
    withTenantContext(req,reply,pool,req.params.tenantId,"care_task:read",async(client,actor)=>{
      const task=await client.query(
        "SELECT id FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,req.params.taskId]
      );
      if(!task.rows[0])return missing("Tugas perawatan");
      const rows=await client.query(
        `SELECT id,care_task_id AS "careTaskId",baseline_observation_id AS "baselineObservationId",
          followup_observation_id AS "followupObservationId",outcome,summary,
          uncertainty_notes AS "uncertaintyNotes",metric_comparisons AS "metricComparisons",
          evaluated_by_membership_id AS "evaluatedByMembershipId",evaluated_at AS "evaluatedAt"
         FROM care_task_outcome_evaluations
         WHERE tenant_id=$1 AND planting_cycle_id=$2 AND care_task_id=$3
         ORDER BY evaluated_at DESC`,
        [actor.tenantId,req.params.cycleId,req.params.taskId]
      );
      return {body:{data:rows.rows}};
    })
  );
  app.post<{Params:Params;Body:EvaluationBody}>(base,{schema:{params:paramsSchema,...bodySchema}},(req,reply)=>
    withTenantContext(req,reply,pool,req.params.tenantId,"care_task:assess",async(client,actor)=>{
      const taskResult=await client.query(
        `SELECT id,status,source_observation_id AS "baselineObservationId",completed_at AS "completedAt"
         FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR SHARE`,
        [actor.tenantId,req.params.cycleId,req.params.taskId]
      );
      const task=taskResult.rows[0];
      if(!task)return missing("Tugas perawatan");
      if(task.status!=="completed")return invalid("CARE_TASK_NOT_COMPLETED","Evaluasi hanya dapat dibuat setelah tugas perawatan selesai.",409);
      if(!task.baselineObservationId)return invalid("CARE_TASK_BASELINE_REQUIRED","Tugas ini tidak memiliki observasi awal sebagai pembanding.",409);
      const baseline=await client.query(
        "SELECT observed_at AS \"observedAt\" FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,task.baselineObservationId]
      );
      if(!baseline.rows[0])return invalid("CARE_TASK_BASELINE_REQUIRED","Observasi awal tugas tidak tersedia.",409);
      if(new Date(baseline.rows[0].observedAt).getTime()>new Date(task.completedAt).getTime())
        return invalid("BASELINE_AFTER_COMPLETION","Observasi awal harus terjadi sebelum tugas diselesaikan.",409);

      const followup=await client.query(
        `SELECT id,observed_at AS "observedAt",source_care_task_id AS "sourceCareTaskId"
         FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3`,
        [actor.tenantId,req.params.cycleId,req.body.followupObservationId]
      );
      if(!followup.rows[0]||followup.rows[0].sourceCareTaskId!==task.id)
        return invalid("INVALID_FOLLOWUP_OBSERVATION","Observasi tindak lanjut tidak tertaut pada tugas ini.");
      if(new Date(followup.rows[0].observedAt).getTime()<new Date(task.completedAt).getTime())
        return invalid("FOLLOWUP_BEFORE_COMPLETION","Observasi tindak lanjut harus dicatat setelah tugas selesai.",409);

      const payload={taskId:task.id,baselineObservationId:task.baselineObservationId,
        followupObservationId:req.body.followupObservationId,outcome:req.body.outcome,
        summary:req.body.summary.trim(),uncertaintyNotes:req.body.uncertaintyNotes??null};
      const requestHash=digest(payload);
      const existing=await client.query(
        "SELECT id,request_hash FROM care_task_outcome_evaluations WHERE tenant_id=$1 AND client_mutation_id=$2",
        [actor.tenantId,req.body.clientMutationId]
      );
      if(existing.rows[0]){
        if(existing.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload evaluasi yang berbeda.",409);
        const replay=await client.query(
          `SELECT id,care_task_id AS "careTaskId",baseline_observation_id AS "baselineObservationId",
            followup_observation_id AS "followupObservationId",outcome,summary,
            uncertainty_notes AS "uncertaintyNotes",metric_comparisons AS "metricComparisons",
            evaluated_by_membership_id AS "evaluatedByMembershipId",evaluated_at AS "evaluatedAt"
           FROM care_task_outcome_evaluations WHERE tenant_id=$1 AND id=$2`,
          [actor.tenantId,existing.rows[0].id]
        );
        return {body:{data:replay.rows[0],replayed:true}};
      }
      const duplicate=await client.query(
        "SELECT id FROM care_task_outcome_evaluations WHERE tenant_id=$1 AND care_task_id=$2 AND followup_observation_id=$3",
        [actor.tenantId,task.id,req.body.followupObservationId]
      );
      if(duplicate.rows[0])return invalid("OUTCOME_ALREADY_EVALUATED","Observasi tindak lanjut ini sudah dievaluasi untuk tugas tersebut.",409);

      // Neutral, canonical-unit comparison only. Direction is reported as a
      // measurement change; agronomic benefit is never inferred from the delta.
      const metrics=await client.query(
        `SELECT cm.id AS "cropMetricId",cm.code AS "metricCode",cm.name AS "metricName",
          cm.canonical_unit AS unit,bm.numeric_value::text AS "baselineValue",
          fm.numeric_value::text AS "followupValue",
          (fm.numeric_value-bm.numeric_value)::text AS delta,
          CASE WHEN bm.numeric_value=0 THEN NULL
            ELSE round(((fm.numeric_value-bm.numeric_value)/abs(bm.numeric_value))*100,4)::text END AS "percentChange",
          CASE WHEN fm.numeric_value>bm.numeric_value THEN 'increased'
               WHEN fm.numeric_value<bm.numeric_value THEN 'decreased' ELSE 'unchanged' END AS "change"
         FROM observation_metrics bm
         JOIN observation_metrics fm
           ON fm.tenant_id=bm.tenant_id AND fm.crop_metric_id=bm.crop_metric_id
         JOIN crop_metrics cm ON cm.id=bm.crop_metric_id
         WHERE bm.tenant_id=$1 AND bm.observation_id=$2
           AND fm.observation_id=$3 AND cm.value_type='number'
           AND bm.numeric_value IS NOT NULL AND fm.numeric_value IS NOT NULL
           AND COALESCE(bm.unit,cm.canonical_unit)=COALESCE(fm.unit,cm.canonical_unit)
           AND (cm.canonical_unit IS NULL OR
             (COALESCE(bm.unit,cm.canonical_unit)=cm.canonical_unit
              AND COALESCE(fm.unit,cm.canonical_unit)=cm.canonical_unit))
         ORDER BY cm.name,cm.id`,
        [actor.tenantId,task.baselineObservationId,req.body.followupObservationId]
      );
      const inserted=await client.query(
        `INSERT INTO care_task_outcome_evaluations
          (tenant_id,planting_cycle_id,care_task_id,baseline_observation_id,followup_observation_id,
           outcome,summary,uncertainty_notes,metric_comparisons,evaluated_by_membership_id,client_mutation_id,request_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)
         ON CONFLICT DO NOTHING
         RETURNING id,care_task_id AS "careTaskId",baseline_observation_id AS "baselineObservationId",
           followup_observation_id AS "followupObservationId",outcome,summary,
           uncertainty_notes AS "uncertaintyNotes",metric_comparisons AS "metricComparisons",
           evaluated_by_membership_id AS "evaluatedByMembershipId",evaluated_at AS "evaluatedAt"`,
        [actor.tenantId,req.params.cycleId,task.id,task.baselineObservationId,req.body.followupObservationId,
          req.body.outcome,payload.summary,payload.uncertaintyNotes,JSON.stringify(metrics.rows),actor.membershipId,
          req.body.clientMutationId,requestHash]
      );
      if(!inserted.rows[0]){
        const replay=await client.query(
          `SELECT id,request_hash,care_task_id AS "careTaskId",baseline_observation_id AS "baselineObservationId",
            followup_observation_id AS "followupObservationId",outcome,summary,
            uncertainty_notes AS "uncertaintyNotes",metric_comparisons AS "metricComparisons",
            evaluated_by_membership_id AS "evaluatedByMembershipId",evaluated_at AS "evaluatedAt"
           FROM care_task_outcome_evaluations WHERE tenant_id=$1 AND client_mutation_id=$2`,
          [actor.tenantId,req.body.clientMutationId]
        );
        if(replay.rows[0]){
          if(replay.rows[0].request_hash!==requestHash)
            return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload evaluasi yang berbeda.",409);
          const {request_hash:_requestHash,...data}=replay.rows[0];
          return {body:{data,replayed:true}};
        }
        return invalid("OUTCOME_ALREADY_EVALUATED","Evaluasi untuk observasi ini telah tercatat.",409);
      }
      await audit(client,actor.tenantId,actor.userId,inserted.rows[0].id,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    })
  );
}
