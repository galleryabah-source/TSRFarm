import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext, type TenantActor } from "../auth/tenant-context.js";
import { evaluateAdvisoryPolicy, type AdvisoryAction } from "../plant-analysis/advisory-policy.js";

type Params={tenantId:string;cycleId:string;runId:string};
type AdvisoryParams=Params&{advisoryId:string};
type CreateBody={clientMutationId:string;reviewId:string;action:AdvisoryAction;candidateCodes:string[];evidenceIds:string[]};
const uuid={type:"string",format:"uuid"};
const paramsSchema={type:"object",required:["tenantId","cycleId","runId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,runId:uuid}};
const advisoryParamsSchema={type:"object",required:["tenantId","cycleId","runId","advisoryId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,runId:uuid,advisoryId:uuid}};
const bodySchema={type:"object",required:["clientMutationId","reviewId","action","candidateCodes","evidenceIds"],additionalProperties:false,properties:{
 clientMutationId:uuid,reviewId:uuid,
 action:{type:"string",enum:["explain_evidence","request_observation","request_measurement","request_expert_or_lab_review","escalate_to_competent_authority"]},
 candidateCodes:{type:"array",maxItems:25,uniqueItems:true,items:{type:"string",minLength:1,maxLength:120}},
 evidenceIds:{type:"array",maxItems:100,uniqueItems:true,items:{type:"string",minLength:1,maxLength:160}}
}};
function record(value:unknown):Record<string,unknown>|null{return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}
function canonicalize(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonicalize);
 if(value!==null&&typeof value==="object")return Object.fromEntries(Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonicalize(v)]));
 return value;
}
function canonicalJson(value:unknown):string{return JSON.stringify(canonicalize(value));}
function sha256(value:string):string{return createHash("sha256").update(value).digest("hex");}
function stable(values:string[]):string[]{return [...new Set(values)].sort((a,b)=>a<b?-1:a>b?1:0);}
function fail(statusCode:number,code:string,message:string){return{statusCode,body:{error:{code,message}}};}
function derivedRisk(action:AdvisoryAction):"R0"|"R1"|"R4"{
 if(action==="explain_evidence")return "R0";
 if(action==="escalate_to_competent_authority")return "R4";
 return "R1";
}
function parseRunResult(value:unknown):{
 evidenceValidation:{contractVersion:string;valid:boolean};
 stageEvaluations:Array<{result:{candidates:Array<{causeCode:string;status:"supported"|"contradicted"|"insufficient_evidence"|"conflicted";evidenceFor:string[];evidenceAgainst:string[]}>}}>;
}|null{
 const root=record(value),validation=record(root?.evidenceValidation);
 if(!root||!validation||typeof validation.contractVersion!=="string"||typeof validation.valid!=="boolean"||!Array.isArray(root.stageEvaluations))return null;
 const stageEvaluations:Array<{result:{candidates:Array<{causeCode:string;status:"supported"|"contradicted"|"insufficient_evidence"|"conflicted";evidenceFor:string[];evidenceAgainst:string[]}>}}>=[];
 for(const stageValue of root.stageEvaluations){
  const stage=record(stageValue),result=record(stage?.result);
  if(!result||!Array.isArray(result.candidates))return null;
  const candidates:Array<{causeCode:string;status:"supported"|"contradicted"|"insufficient_evidence"|"conflicted";evidenceFor:string[];evidenceAgainst:string[]}>=[];
  for(const candidateValue of result.candidates){
   const candidate=record(candidateValue);
   if(!candidate||typeof candidate.causeCode!=="string"||!["supported","contradicted","insufficient_evidence","conflicted"].includes(String(candidate.status))||
      !Array.isArray(candidate.evidenceFor)||!candidate.evidenceFor.every(v=>typeof v==="string")||
      !Array.isArray(candidate.evidenceAgainst)||!candidate.evidenceAgainst.every(v=>typeof v==="string"))return null;
   candidates.push({causeCode:candidate.causeCode,status:candidate.status as "supported"|"contradicted"|"insufficient_evidence"|"conflicted",evidenceFor:candidate.evidenceFor as string[],evidenceAgainst:candidate.evidenceAgainst as string[]});
  }
  stageEvaluations.push({result:{candidates}});
 }
 return{evidenceValidation:{contractVersion:validation.contractVersion,valid:validation.valid},stageEvaluations};
}

async function appendLifecycleEvent(
 client:PoolClient,actor:TenantActor,advisoryId:string,eventType:"completed"|"withdrawn",
 clientMutationId:string,rationale:string
):Promise<{statusCode:number;body:unknown}>{
 const eventBase={eventType,tenantId:actor.tenantId,advisoryId,actorMembershipId:actor.membershipId,
  actorRole:actor.role,clientMutationId,rationale:rationale.trim()};
 const eventSha256=sha256(canonicalJson(eventBase));
 const priorEvent=await client.query<{id:string;eventSha256:string}>(
  `SELECT id,event_sha256 AS "eventSha256" FROM plant_analysis_advisory_events
   WHERE tenant_id=$1 AND advisory_id=$2 AND event_type=$3`,
  [actor.tenantId,advisoryId,eventType]);
 if(priorEvent.rows[0]){
  if(priorEvent.rows[0].eventSha256!==eventSha256)return{
   statusCode:409,body:{error:{code:"ADVISORY_LIFECYCLE_CONFLICT",message:"Advisory sudah memiliki event terminal yang berbeda."}}
  };
  return{statusCode:200,body:{data:{id:priorEvent.rows[0].id,advisoryId,eventType,replayed:true}}};
 }
 const inserted=await client.query<{id:string}>(
  `INSERT INTO plant_analysis_advisory_events(
    tenant_id,advisory_id,event_type,event_document,event_sha256,actor_membership_id,actor_role
   ) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)
   ON CONFLICT(tenant_id,advisory_id,event_type) DO NOTHING RETURNING id`,
  [actor.tenantId,advisoryId,eventType,canonicalJson({...eventBase,eventSha256}),eventSha256,actor.membershipId,actor.role]);
 if(inserted.rows[0])return{statusCode:201,body:{data:{id:inserted.rows[0].id,advisoryId,eventType,replayed:false}}};
 const existing=await client.query<{id:string;eventSha256:string}>(
  `SELECT id,event_sha256 AS "eventSha256" FROM plant_analysis_advisory_events
   WHERE tenant_id=$1 AND advisory_id=$2 AND event_type=$3`,
  [actor.tenantId,advisoryId,eventType]);
 const prior=existing.rows[0];
 if(!prior||prior.eventSha256!==eventSha256)return{
  statusCode:409,body:{error:{code:"ADVISORY_LIFECYCLE_CONFLICT",message:"Advisory sudah memiliki event terminal yang berbeda."}}
 };
 return{statusCode:200,body:{data:{id:prior.id,advisoryId,eventType,replayed:true}}};
}

export function registerPlantAnalysisAdvisoryRoutes(app:FastifyInstance,pool:Pool):void{
 app.post<{Params:Params;Body:CreateBody}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories",
  {schema:{params:paramsSchema,body:bodySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:review",async(client,actor)=>{
   const runResult=await client.query<{id:string;cycleId:string;resultSha256:string;result:unknown}>(
    `SELECT id,planting_cycle_id AS "cycleId",result_sha256 AS "resultSha256",result_document AS result
     FROM plant_analysis_runs WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3`,
    [actor.tenantId,req.params.cycleId,req.params.runId]);
   const runRow=runResult.rows[0];
   if(!runRow)return fail(404,"RESOURCE_NOT_FOUND","Analysis run tidak ditemukan.");
   const result=parseRunResult(runRow.result);
   if(!result)return fail(409,"ANALYSIS_RESULT_INVALID","Hasil analysis run tidak memenuhi kontrak A6.");
   const reviewResult=await client.query<{
    id:string;decision:"differential_accepted"|"differential_rejected"|"more_evidence_required"|"escalated_for_expert";
    reviewedResultSha256:string;reviewSha256:string;candidateCodes:string[];evidenceIds:string[];
   }>(
    `SELECT id,decision,reviewed_result_sha256 AS "reviewedResultSha256",review_sha256 AS "reviewSha256",
       candidate_codes AS "candidateCodes",evidence_ids AS "evidenceIds"
     FROM plant_analysis_reviews
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3 AND id=$4`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.body.reviewId]);
   const review=reviewResult.rows[0];
   if(!review)return fail(404,"A4_REVIEW_NOT_FOUND","Review agronomist untuk analysis run ini tidak ditemukan.");
   const action=req.body.action,riskClass=derivedRisk(action);
   const gate=evaluateAdvisoryPolicy({run:{id:runRow.id,resultSha256:runRow.resultSha256,result},review,riskClass,action});
   if(!gate.eligible)return{statusCode:422,body:{error:{code:"ADVISORY_POLICY_DENIED",message:"Advisory tidak memenuhi prasyarat A6.",issues:gate.issues}}};
   const candidateCodes=stable(req.body.candidateCodes),evidenceIds=stable(req.body.evidenceIds);
   if(candidateCodes.some(code=>!review.candidateCodes.includes(code))||evidenceIds.some(id=>!review.evidenceIds.includes(id)))
    return fail(422,"ADVISORY_REFERENCE_NOT_REVIEWED","Kandidat dan bukti advisory harus termasuk referensi yang disetujui dalam review A4.");
   if(action!=="request_expert_or_lab_review"&&action!=="escalate_to_competent_authority"&&candidateCodes.length===0)
    return fail(422,"ADVISORY_CANDIDATE_REQUIRED","Advisory ini wajib merujuk minimal satu kandidat hasil review.");
   const status=riskClass==="R0"?"informational":"awaiting_acknowledgement";
   const base={schemaVersion:"plant-analysis-a6-advisory-safety-v1",tenantId:actor.tenantId,plantingCycleId:runRow.cycleId,
    analysisRunId:runRow.id,reviewId:review.id,reviewedResultSha256:runRow.resultSha256,
    reviewSha256:review.reviewSha256,policyVersion:"plant-analysis-a6-advisory-safety-v1",riskClass,action,candidateCodes,evidenceIds,status,
    authorMembershipId:actor.membershipId,authorRole:"agronomist"};
   const advisorySha256=sha256(canonicalJson(base)),advisoryDocument={...base,advisorySha256};
   const inserted=await client.query<{id:string;status:string;advisorySha256:string;createdAt:Date|string}>(
    `INSERT INTO plant_analysis_advisories(
       tenant_id,planting_cycle_id,analysis_run_id,review_id,reviewed_result_sha256,review_sha256,policy_version,
       risk_class,action,candidate_codes,evidence_ids,advisory_document,advisory_sha256,status,
       client_mutation_id,created_by_membership_id,created_by_role
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,'agronomist')
     ON CONFLICT(tenant_id,analysis_run_id,client_mutation_id) DO NOTHING
     RETURNING id,status,advisory_sha256 AS "advisorySha256",created_at AS "createdAt"`,
    [actor.tenantId,runRow.cycleId,runRow.id,review.id,runRow.resultSha256,review.reviewSha256,
     "plant-analysis-a6-advisory-safety-v1",riskClass,action,candidateCodes,evidenceIds,
     canonicalJson(advisoryDocument),advisorySha256,status,req.body.clientMutationId,actor.membershipId]);
   if(inserted.rows[0]){
    const eventBase={eventType:"created",tenantId:actor.tenantId,advisoryId:inserted.rows[0].id,
     actorMembershipId:actor.membershipId,actorRole:actor.role,clientMutationId:req.body.clientMutationId};
    const eventSha256=sha256(canonicalJson(eventBase));
    await client.query(
     `INSERT INTO plant_analysis_advisory_events(tenant_id,advisory_id,event_type,event_document,event_sha256,actor_membership_id,actor_role)
      VALUES($1,$2,'created',$3::jsonb,$4,$5,$6)`,
     [actor.tenantId,inserted.rows[0].id,canonicalJson({...eventBase,eventSha256}),eventSha256,actor.membershipId,actor.role]);
    return{statusCode:201,body:{data:{...inserted.rows[0],riskClass,action,replayed:false}}};
   }
   const previous=await client.query<{id:string;advisorySha256:string;createdByMembershipId:string}>(
    `SELECT id,advisory_sha256 AS "advisorySha256",created_by_membership_id AS "createdByMembershipId"
     FROM plant_analysis_advisories WHERE tenant_id=$1 AND analysis_run_id=$2 AND client_mutation_id=$3`,
    [actor.tenantId,runRow.id,req.body.clientMutationId]);
   const existing=previous.rows[0];
   if(!existing||existing.advisorySha256!==advisorySha256||existing.createdByMembershipId!==actor.membershipId)
    return fail(409,"ADVISORY_IDEMPOTENCY_CONFLICT","clientMutationId telah digunakan untuk advisory berbeda.");
   return{body:{data:{id:existing.id,advisorySha256:existing.advisorySha256,status,replayed:true}}};
  })
 );

 app.get<{Params:Params}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories",
  {schema:{params:paramsSchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const run=await client.query("SELECT id FROM plant_analysis_runs WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
    [actor.tenantId,req.params.cycleId,req.params.runId]);
   if(!run.rows[0])return fail(404,"RESOURCE_NOT_FOUND","Analysis run tidak ditemukan.");
   const rows=await client.query(
    `SELECT a.id,a.review_id AS "reviewId",a.reviewed_result_sha256 AS "reviewedResultSha256",a.review_sha256 AS "reviewSha256",
      a.policy_version AS "policyVersion",a.risk_class AS "riskClass",a.action,
      a.candidate_codes AS "candidateCodes",a.evidence_ids AS "evidenceIds",
      a.advisory_document AS "advisoryDocument",a.advisory_sha256 AS "advisorySha256",
      CASE
        WHEN bool_or(e.event_type='completed') THEN 'completed'
        WHEN bool_or(e.event_type='withdrawn') THEN 'withdrawn'
        WHEN bool_or(e.event_type='expired') THEN 'expired'
        WHEN bool_or(e.event_type='acknowledged') THEN 'acknowledged'
        ELSE a.status
      END AS status,
      a.created_at AS "createdAt",
      COALESCE(jsonb_agg(e.event_document ORDER BY e.occurred_at,e.id)
        FILTER(WHERE e.id IS NOT NULL),'[]'::jsonb) AS events
     FROM plant_analysis_advisories a
     LEFT JOIN plant_analysis_advisory_events e ON e.tenant_id=a.tenant_id AND e.advisory_id=a.id
     WHERE a.tenant_id=$1 AND a.planting_cycle_id=$2 AND a.analysis_run_id=$3
     GROUP BY a.id ORDER BY a.created_at DESC,a.id DESC LIMIT 50`,
    [actor.tenantId,req.params.cycleId,req.params.runId]);
   return{body:{data:rows.rows}};
  })
 );

 app.post<{Params:AdvisoryParams;Body:{clientMutationId:string}}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/acknowledge",
  {schema:{params:advisoryParamsSchema,body:{type:"object",required:["clientMutationId"],additionalProperties:false,properties:{clientMutationId:uuid}}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   if(!["owner","admin","farm_manager","agronomist"].includes(actor.role))
    return fail(403,"ADVISORY_ACKNOWLEDGEMENT_ROLE_REQUIRED","Peran tenant tidak berwenang mengakui advisory.");
   const found=await client.query<{id:string;status:string}>(
    `SELECT id,status FROM plant_analysis_advisories
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3 AND id=$4`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.params.advisoryId]);
   const advisory=found.rows[0];
   if(!advisory)return fail(404,"RESOURCE_NOT_FOUND","Advisory tidak ditemukan.");
   if(advisory.status!=="awaiting_acknowledgement")
    return fail(409,"ADVISORY_NOT_AWAITING_ACKNOWLEDGEMENT","Advisory tidak berada pada status menunggu acknowledgement.");
   const eventBase={eventType:"acknowledged",tenantId:actor.tenantId,advisoryId:advisory.id,
    actorMembershipId:actor.membershipId,actorRole:actor.role,clientMutationId:req.body.clientMutationId};
   const eventSha256=sha256(canonicalJson(eventBase));
   const inserted=await client.query<{id:string}>(
    `INSERT INTO plant_analysis_advisory_events(
      tenant_id,advisory_id,event_type,event_document,event_sha256,actor_membership_id,actor_role
     ) VALUES($1,$2,'acknowledged',$3::jsonb,$4,$5,$6)
     ON CONFLICT(tenant_id,advisory_id,event_type) DO NOTHING RETURNING id`,
    [actor.tenantId,advisory.id,canonicalJson({...eventBase,eventSha256}),eventSha256,actor.membershipId,actor.role]);
   if(inserted.rows[0])return{statusCode:201,body:{data:{id:inserted.rows[0].id,advisoryId:advisory.id,replayed:false}}};
   const existing=await client.query<{id:string;eventSha256:string}>(
    `SELECT id,event_sha256 AS "eventSha256" FROM plant_analysis_advisory_events
     WHERE tenant_id=$1 AND advisory_id=$2 AND event_type='acknowledged'`,
    [actor.tenantId,advisory.id]);
   const existingEvent=existing.rows[0];
   if(!existingEvent||existingEvent.eventSha256!==eventSha256)
    return fail(409,"ADVISORY_ACKNOWLEDGEMENT_CONFLICT","Advisory sudah diakui oleh aksi yang berbeda.");
   return{body:{data:{id:existingEvent.id,advisoryId:advisory.id,replayed:true}}};
  })
 );
 app.post<{Params:AdvisoryParams;Body:{clientMutationId:string;rationale:string}}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/complete",
  {schema:{params:advisoryParamsSchema,body:{type:"object",required:["clientMutationId","rationale"],additionalProperties:false,properties:{
    clientMutationId:uuid,rationale:{type:"string",minLength:30,maxLength:1000}
  }}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   if(!["owner","admin","farm_manager","agronomist"].includes(actor.role))
    return fail(403,"ADVISORY_LIFECYCLE_ROLE_REQUIRED","Peran tenant tidak berwenang menyelesaikan advisory.");
   const found=await client.query<{id:string;acknowledged:boolean;terminal:boolean}>(
    `SELECT a.id,COALESCE(bool_or(e.event_type='acknowledged'),false) AS acknowledged,
      COALESCE(bool_or(e.event_type IN ('completed','withdrawn','expired')),false) AS terminal
     FROM plant_analysis_advisories a
     LEFT JOIN plant_analysis_advisory_events e ON e.tenant_id=a.tenant_id AND e.advisory_id=a.id
     WHERE a.tenant_id=$1 AND a.planting_cycle_id=$2 AND a.analysis_run_id=$3 AND a.id=$4
     GROUP BY a.id`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.params.advisoryId]);
   const advisory=found.rows[0];
   if(!advisory)return fail(404,"RESOURCE_NOT_FOUND","Advisory tidak ditemukan.");
   if(!advisory.acknowledged)return fail(409,"ADVISORY_NOT_COMPLETABLE","Advisory harus diakui sebelum diselesaikan.");
   if(advisory.terminal){
    const prior=await client.query("SELECT id FROM plant_analysis_advisory_events WHERE tenant_id=$1 AND advisory_id=$2 AND event_type='completed'",
      [actor.tenantId,advisory.id]);
    if(!prior.rows[0])return fail(409,"ADVISORY_NOT_COMPLETABLE","Advisory sudah memiliki event terminal yang berbeda.");
   }
   const result=await appendLifecycleEvent(client,actor,advisory.id,"completed",req.body.clientMutationId,req.body.rationale);
   return{statusCode:result.statusCode,body:result.body};
  })
 );

 app.post<{Params:AdvisoryParams;Body:{clientMutationId:string;rationale:string}}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/withdraw",
  {schema:{params:advisoryParamsSchema,body:{type:"object",required:["clientMutationId","rationale"],additionalProperties:false,properties:{
    clientMutationId:uuid,rationale:{type:"string",minLength:30,maxLength:1000}
  }}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   if(!["owner","admin","farm_manager","agronomist"].includes(actor.role))
    return fail(403,"ADVISORY_LIFECYCLE_ROLE_REQUIRED","Peran tenant tidak berwenang menarik advisory.");
   const found=await client.query<{id:string;terminal:boolean}>(
    `SELECT a.id,COALESCE(bool_or(e.event_type IN ('completed','withdrawn','expired')),false) AS terminal
     FROM plant_analysis_advisories a
     LEFT JOIN plant_analysis_advisory_events e ON e.tenant_id=a.tenant_id AND e.advisory_id=a.id
     WHERE a.tenant_id=$1 AND a.planting_cycle_id=$2 AND a.analysis_run_id=$3 AND a.id=$4
     GROUP BY a.id`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.params.advisoryId]);
   const advisory=found.rows[0];
   if(!advisory)return fail(404,"RESOURCE_NOT_FOUND","Advisory tidak ditemukan.");
   if(advisory.terminal){
    const prior=await client.query("SELECT id FROM plant_analysis_advisory_events WHERE tenant_id=$1 AND advisory_id=$2 AND event_type='withdrawn'",
      [actor.tenantId,advisory.id]);
    if(!prior.rows[0])return fail(409,"ADVISORY_ALREADY_TERMINAL","Advisory sudah memiliki event terminal yang berbeda.");
   }
   const result=await appendLifecycleEvent(client,actor,advisory.id,"withdrawn",req.body.clientMutationId,req.body.rationale);
   return{statusCode:result.statusCode,body:result.body};
  })
 );

}
