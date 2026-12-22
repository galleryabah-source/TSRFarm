import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; cycleId: string; caseId?: string };
type CreateCase = { clientMutationId:string; sourceObservationId?:string; severity:"low"|"moderate"|"high"|"critical"|"unknown"; affectedPlantPart?:"leaf"|"stem"|"root"|"fruit"|"flower"|"whole_plant"|"soil"|"unknown"; symptomSummary:string; symptomDetails?:string; firstObservedAt:string };
type Assessment = { assessmentKind:"differential"|"confirmed"|"inconclusive"; diagnosisMethod:"manual"|"ai_assisted"|"expert_review"|"laboratory"; candidateCauses:Array<{category:string;label:string;confidence?:number;evidence?:string}>; evidenceSummary:string; confidence?:number; uncertaintyNotes?:string };
const uuid={type:"string",format:"uuid"};
const cycleParams={type:"object",required:["tenantId","cycleId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid}};
const caseParams={type:"object",required:["tenantId","cycleId","caseId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,caseId:uuid}};
const createSchema={body:{type:"object",required:["clientMutationId","severity","symptomSummary","firstObservedAt"],additionalProperties:false,properties:{
 clientMutationId:uuid,sourceObservationId:uuid,severity:{type:"string",enum:["low","moderate","high","critical","unknown"]},
 affectedPlantPart:{type:"string",enum:["leaf","stem","root","fruit","flower","whole_plant","soil","unknown"]},
 symptomSummary:{type:"string",minLength:3,maxLength:1000},symptomDetails:{type:"string",maxLength:8000},firstObservedAt:{type:"string",format:"date-time"}
}}};
const assessmentSchema={body:{type:"object",required:["assessmentKind","diagnosisMethod","candidateCauses","evidenceSummary"],additionalProperties:false,properties:{
 assessmentKind:{type:"string",enum:["differential","confirmed","inconclusive"]},diagnosisMethod:{type:"string",enum:["manual","ai_assisted","expert_review","laboratory"]},
 candidateCauses:{type:"array",minItems:1,maxItems:20,items:{type:"object",required:["category","label"],additionalProperties:false,properties:{
 category:{type:"string",enum:["pest","pathogen","nutrient","water","weather","mechanical","other","unknown"]},label:{type:"string",minLength:2,maxLength:180},confidence:{type:"number",minimum:0,maximum:1},evidence:{type:"string",maxLength:1000}
 }}},evidenceSummary:{type:"string",minLength:3,maxLength:4000},confidence:{type:"number",minimum:0,maximum:1},uncertaintyNotes:{type:"string",maxLength:2000}
}}};
const invalid=(code:string,message:string,statusCode=400):TenantResult=>({statusCode,body:{error:{code,message}}});
const missing=(name:string):TenantResult=>({statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:name+" tidak ditemukan."}}});
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function audit(client:PoolClient,tenantId:string,userId:string,action:string,id:string,requestId:string){
 await client.query("INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,$3,'plant_health_case',$4,$5)",[tenantId,userId,action,id,requestId]);
}
export async function registerPlantHealthRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 app.get<{Params:Params}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases",{schema:{params:cycleParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
  const cycle=await client.query("SELECT id FROM planting_cycles WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.cycleId]);
  if(!cycle.rows[0])return missing("Siklus tanam");
  const rows=await client.query("SELECT id,planting_cycle_id AS \\"plantingCycleId\\",source_observation_id AS \\"sourceObservationId\\",case_status AS status,severity,affected_plant_part AS \\"affectedPlantPart\\",symptom_summary AS \\"symptomSummary\\",symptom_details AS \\"symptomDetails\\",first_observed_at AS \\"firstObservedAt\\",assigned_to_membership_id AS \\"assignedToMembershipId\\",resolved_at AS \\"resolvedAt\\",resolution_summary AS \\"resolutionSummary\\",created_at AS \\"createdAt\\",updated_at AS \\"updatedAt\\" FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY first_observed_at DESC,created_at DESC LIMIT 200",[actor.tenantId,req.params.cycleId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:Params;Body:CreateCase}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases",{schema:{params:cycleParams,...createSchema}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
  const cycle=await client.query("SELECT status FROM planting_cycles WHERE tenant_id=$1 AND id=$2 FOR SHARE",[actor.tenantId,req.params.cycleId]);
  if(!cycle.rows[0])return missing("Siklus tanam");
  if(!["planned","active"].includes(cycle.rows[0].status))return invalid("CYCLE_CLOSED","Kasus baru hanya dapat dibuat pada siklus yang belum ditutup.",409);
  if(req.body.sourceObservationId){
   const observation=await client.query("SELECT id FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,req.body.sourceObservationId]);
   if(!observation.rows[0])return invalid("INVALID_SOURCE_OBSERVATION","Observasi sumber tidak ditemukan pada siklus ini.");
  }
  const hash=digest({cycleId:req.params.cycleId,...req.body});
  const inserted=await client.query("INSERT INTO plant_health_cases (id,tenant_id,planting_cycle_id,source_observation_id,severity,affected_plant_part,symptom_summary,symptom_details,first_observed_at,created_by_membership_id,client_mutation_id,request_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING RETURNING id,case_status AS status,severity,symptom_summary AS \\"symptomSummary\\",created_at AS \\"createdAt\\"",
   [randomUUID(),actor.tenantId,req.params.cycleId,req.body.sourceObservationId??null,req.body.severity,req.body.affectedPlantPart??"unknown",req.body.symptomSummary.trim(),req.body.symptomDetails??null,req.body.firstObservedAt,actor.membershipId,req.body.clientMutationId,hash]);
  if(!inserted.rows[0]){
   const existing=await client.query("SELECT id,request_hash FROM plant_health_cases WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,req.body.clientMutationId]);
   if(existing.rows[0]?.request_hash!==hash)return invalid("IDEMPOTENCY_CONFLICT","ID mutasi telah digunakan untuk data kasus yang berbeda.",409);
   return {body:{data:{id:existing.rows[0].id},replayed:true}};
  }
  await audit(client,actor.tenantId,actor.userId,"plant_health_case.created",inserted.rows[0].id,req.id);
  return {statusCode:201,body:{data:inserted.rows[0]}};
 }));
 app.get<{Params:Params}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments",{schema:{params:caseParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
  const found=await client.query("SELECT id FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,req.params.caseId]);
  if(!found.rows[0])return missing("Kasus kesehatan tanaman");
  const rows=await client.query("SELECT id,assessment_kind AS \\"assessmentKind\\",diagnosis_method AS \\"diagnosisMethod\\",candidate_causes AS \\"candidateCauses\\",evidence_summary AS \\"evidenceSummary\\",confidence,uncertainty_notes AS \\"uncertaintyNotes\\",reviewed_by_membership_id AS \\"reviewedByMembershipId\\",reviewed_at AS \\"reviewedAt\\",created_at AS \\"createdAt\\" FROM plant_health_assessments WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at DESC",[actor.tenantId,req.params.caseId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:Params;Body:Assessment}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments",{schema:{params:caseParams,...assessmentSchema}},
 (req,reply)=>{
  const permission=req.body.diagnosisMethod==="expert_review"?"plant_health:assess":"plant_health:write";
  return withTenantContext(req,reply,pool,req.params.tenantId,permission,async(client,actor)=>{
   const found=await client.query("SELECT id,case_status FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR UPDATE",[actor.tenantId,req.params.cycleId,req.params.caseId]);
   if(!found.rows[0])return missing("Kasus kesehatan tanaman");
   if(["resolved","dismissed"].includes(found.rows[0].case_status))return invalid("CASE_CLOSED","Penilaian baru tidak dapat ditambahkan pada kasus tertutup.",409);
   if(req.body.assessmentKind==="confirmed"&&req.body.diagnosisMethod!=="expert_review"&&req.body.diagnosisMethod!=="laboratory")return invalid("CONFIRMATION_REQUIRES_REVIEW","Diagnosis terkonfirmasi memerlukan tinjauan agronom atau hasil laboratorium.");
   if(req.body.diagnosisMethod==="expert_review"&&!["agronomist","owner","admin"].includes(actor.role))return invalid("REVIEW_ROLE_REQUIRED","Tinjauan ahli hanya dapat dilakukan oleh agronom atau pengelola berwenang.",403);
   const result=await client.query("INSERT INTO plant_health_assessments (tenant_id,case_id,assessment_kind,diagnosis_method,candidate_causes,evidence_summary,confidence,uncertainty_notes,reviewed_by_membership_id,reviewed_at,created_by_membership_id) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,CASE WHEN $9::uuid IS NULL THEN NULL ELSE clock_timestamp() END,$10) RETURNING id,assessment_kind AS \\"assessmentKind\\",diagnosis_method AS \\"diagnosisMethod\\",candidate_causes AS \\"candidateCauses\\",evidence_summary AS \\"evidenceSummary\\",confidence,uncertainty_notes AS \\"uncertaintyNotes\\",reviewed_at AS \\"reviewedAt\\",created_at AS \\"createdAt\\"",
    [actor.tenantId,req.params.caseId,req.body.assessmentKind,req.body.diagnosisMethod,JSON.stringify(req.body.candidateCauses),req.body.evidenceSummary.trim(),req.body.confidence??null,req.body.uncertaintyNotes??null,req.body.diagnosisMethod==="expert_review"?actor.membershipId:null,actor.membershipId]);
   if(found.rows[0].case_status==="open")await client.query("UPDATE plant_health_cases SET case_status='triaged',updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.caseId]);
   await audit(client,actor.tenantId,actor.userId,"plant_health_case.assessment_added",req.params.caseId,req.id);
   return {statusCode:201,body:{data:result.rows[0]}};
  });
 });
}
