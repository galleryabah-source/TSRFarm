import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; cycleId: string };
type CaseParams = Params & { caseId: string };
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
  const rows=await client.query("SELECT id,planting_cycle_id AS planting_cycle_id,source_observation_id AS source_observation_id,case_status AS status,severity,affected_plant_part AS affected_plant_part,symptom_summary AS symptom_summary,symptom_details AS symptom_details,first_observed_at AS first_observed_at,assigned_to_membership_id AS assigned_to_membership_id,resolved_at AS resolved_at,resolution_summary AS resolution_summary,created_at AS created_at,updated_at AS updatedAt FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY first_observed_at DESC,created_at DESC LIMIT 200",[actor.tenantId,req.params.cycleId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:Params;Body:CreateCase}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases",{schema:{params:cycleParams,...createSchema}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
  const cycle=await client.query("SELECT status FROM planting_cycles WHERE tenant_id=$1 AND id=$2 FOR SHARE",[actor.tenantId,req.params.cycleId]);
  if(!cycle.rows[0])return missing("Siklus tanam");
  const hash=digest({cycleId:req.params.cycleId,...req.body});
  const prior=await client.query("SELECT id,request_hash FROM plant_health_cases WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,req.body.clientMutationId]);
  if(prior.rows[0]){
   if(prior.rows[0].request_hash!==hash)return invalid("IDEMPOTENCY_CONFLICT","ID mutasi telah digunakan untuk data kasus yang berbeda.",409);
   return {body:{data:{id:prior.rows[0].id},replayed:true}};
  }
  if(!["planned","active"].includes(cycle.rows[0].status))return invalid("CYCLE_CLOSED","Kasus baru hanya dapat dibuat pada siklus yang belum ditutup.",409);
  if(req.body.sourceObservationId){
   const observation=await client.query("SELECT id FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,req.body.sourceObservationId]);
   if(!observation.rows[0])return invalid("INVALID_SOURCE_OBSERVATION","Observasi sumber tidak ditemukan pada siklus ini.");
  }
  const inserted=await client.query("INSERT INTO plant_health_cases (id,tenant_id,planting_cycle_id,source_observation_id,severity,affected_plant_part,symptom_summary,symptom_details,first_observed_at,created_by_membership_id,client_mutation_id,request_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING RETURNING id,case_status AS status,severity,symptom_summary AS symptom_summary,created_at AS created_at",
   [randomUUID(),actor.tenantId,req.params.cycleId,req.body.sourceObservationId??null,req.body.severity,req.body.affectedPlantPart??"unknown",req.body.symptomSummary.trim(),req.body.symptomDetails??null,req.body.firstObservedAt,actor.membershipId,req.body.clientMutationId,hash]);
  if(!inserted.rows[0]){
   const existing=await client.query("SELECT id,request_hash FROM plant_health_cases WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,req.body.clientMutationId]);
   if(existing.rows[0]?.request_hash!==hash)return invalid("IDEMPOTENCY_CONFLICT","ID mutasi telah digunakan untuk data kasus yang berbeda.",409);
   return {body:{data:{id:existing.rows[0].id},replayed:true}};
  }
  await audit(client,actor.tenantId,actor.userId,"plant_health_case.created",inserted.rows[0].id,req.id);
  return {statusCode:201,body:{data:inserted.rows[0]}};
 }));
 app.get<{Params:CaseParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments",{schema:{params:caseParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
  const found=await client.query("SELECT id FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,req.params.caseId]);
  if(!found.rows[0])return missing("Kasus kesehatan tanaman");
  const rows=await client.query("SELECT id,assessment_kind AS assessment_kind,diagnosis_method AS diagnosis_method,candidate_causes AS candidate_causes,evidence_summary AS evidence_summary,confidence,uncertainty_notes AS uncertainty_notes,reviewed_by_membership_id AS reviewed_by_membership_id,reviewed_at AS reviewed_at,created_at AS created_at FROM plant_health_assessments WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at DESC",[actor.tenantId,req.params.caseId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:CaseParams;Body:Assessment}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/assessments",{schema:{params:caseParams,...assessmentSchema}},
 (req,reply)=>{
  const permission=req.body.diagnosisMethod==="expert_review"?"plant_health:assess":"plant_health:write";
  return withTenantContext(req,reply,pool,req.params.tenantId,permission,async(client,actor)=>{
   const found=await client.query("SELECT id,case_status FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR UPDATE",[actor.tenantId,req.params.cycleId,req.params.caseId]);
   if(!found.rows[0])return missing("Kasus kesehatan tanaman");
   if(["resolved","dismissed"].includes(found.rows[0].case_status))return invalid("CASE_CLOSED","Penilaian baru tidak dapat ditambahkan pada kasus tertutup.",409);
   if(req.body.assessmentKind==="confirmed"&&req.body.diagnosisMethod!=="expert_review"&&req.body.diagnosisMethod!=="laboratory")return invalid("CONFIRMATION_REQUIRES_REVIEW","Diagnosis terkonfirmasi memerlukan tinjauan agronom atau hasil laboratorium.");
   if(req.body.diagnosisMethod==="expert_review"&&!["agronomist","owner","admin"].includes(actor.role))return invalid("REVIEW_ROLE_REQUIRED","Tinjauan ahli hanya dapat dilakukan oleh agronom atau pengelola berwenang.",403);
   const result=await client.query("INSERT INTO plant_health_assessments (tenant_id,case_id,assessment_kind,diagnosis_method,candidate_causes,evidence_summary,confidence,uncertainty_notes,reviewed_by_membership_id,reviewed_at,created_by_membership_id) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,CASE WHEN $9::uuid IS NULL THEN NULL ELSE clock_timestamp() END,$10) RETURNING id,assessment_kind AS assessment_kind,diagnosis_method AS diagnosis_method,candidate_causes AS candidate_causes,evidence_summary AS evidence_summary,confidence,uncertainty_notes AS uncertainty_notes,reviewed_at AS reviewed_at,created_at AS created_at",
    [actor.tenantId,req.params.caseId,req.body.assessmentKind,req.body.diagnosisMethod,JSON.stringify(req.body.candidateCauses),req.body.evidenceSummary.trim(),req.body.confidence??null,req.body.uncertaintyNotes??null,req.body.diagnosisMethod==="expert_review"?actor.membershipId:null,actor.membershipId]);
   if(found.rows[0].case_status==="open")await client.query("UPDATE plant_health_cases SET case_status='triaged',updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.caseId]);
   await audit(client,actor.tenantId,actor.userId,"plant_health_case.assessment_added",req.params.caseId,req.id);
   return {statusCode:201,body:{data:result.rows[0]}};
  });
 });

 app.patch<{Params:CaseParams;Body:{status:"triaged"|"awaiting_evidence"|"monitoring"|"resolved"|"dismissed";resolutionSummary?:string}}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/status",
  {schema:{params:caseParams,body:{type:"object",required:["status"],additionalProperties:false,properties:{
   status:{type:"string",enum:["triaged","awaiting_evidence","monitoring","resolved","dismissed"]},
   resolutionSummary:{type:"string",minLength:3,maxLength:4000}
  }}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   const current=await client.query(
    "SELECT id,case_status FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR UPDATE",
    [actor.tenantId,req.params.cycleId,req.params.caseId]
   );
   if(!current.rows[0])return missing("Kasus kesehatan tanaman");
   const from=current.rows[0].case_status as string;
   const to=req.body.status;
   const transitions:Record<string,string[]>={
    open:["triaged","awaiting_evidence","monitoring","resolved","dismissed"],
    triaged:["awaiting_evidence","monitoring","resolved","dismissed"],
    awaiting_evidence:["triaged","monitoring","resolved","dismissed"],
    monitoring:["triaged","awaiting_evidence","resolved","dismissed"]
   };
   if(!transitions[from]?.includes(to))return invalid("INVALID_CASE_TRANSITION","Perubahan status kasus tidak diizinkan dari status saat ini.",409);
   if(to==="resolved"){
    if(!req.body.resolutionSummary?.trim())return invalid("RESOLUTION_REQUIRED","Ringkasan penyelesaian wajib diisi.");
    if(!["owner","admin","agronomist"].includes(actor.role))return invalid("RESOLUTION_ROLE_REQUIRED","Penyelesaian kasus memerlukan agronom atau pengelola berwenang.",403);
   }
   const updated=await client.query(
    "UPDATE plant_health_cases SET case_status=$3,resolution_summary=CASE WHEN $3='resolved' THEN $4 ELSE NULL END,resolved_at=CASE WHEN $3='resolved' THEN clock_timestamp() ELSE NULL END,resolved_by_membership_id=CASE WHEN $3='resolved' THEN $5::uuid ELSE NULL END,updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2 RETURNING id,case_status AS status,severity,resolution_summary AS resolution_summary,resolved_at AS resolved_at,updated_at AS updated_at",
    [actor.tenantId,req.params.caseId,to,req.body.resolutionSummary?.trim()??null,actor.membershipId]
   );
   await audit(client,actor.tenantId,actor.userId,"plant_health_case.status_changed",req.params.caseId,req.id);
   return {body:{data:updated.rows[0],previousStatus:from}};
  })
 );

 app.get<{Params:CaseParams}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups",
  {schema:{params:caseParams}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const found=await client.query(
    "SELECT id FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
    [actor.tenantId,req.params.cycleId,req.params.caseId]
   );
   if(!found.rows[0])return missing("Kasus kesehatan tanaman");
   const rows=await client.query(`
    SELECT f.id,f.plant_health_case_id AS "plantHealthCaseId",f.observation_id AS "observationId",
      o.observed_at AS "observedAt",o.summary AS "observationSummary",
      f.treatment_record_id AS "treatmentRecordId",tr.material_name AS "treatmentMaterial",
      tr.applied_at AS "treatmentAppliedAt",f.outcome,f.severity_after AS "severityAfter",
      f.symptom_summary AS "symptomSummary",f.notes,f.created_at AS "createdAt"
    FROM plant_health_followups f
    JOIN observations o ON o.tenant_id=f.tenant_id AND o.planting_cycle_id=f.planting_cycle_id AND o.id=f.observation_id
    LEFT JOIN treatment_records tr ON tr.tenant_id=f.tenant_id AND tr.planting_cycle_id=f.planting_cycle_id AND tr.id=f.treatment_record_id
    WHERE f.tenant_id=$1 AND f.planting_cycle_id=$2 AND f.plant_health_case_id=$3
    ORDER BY o.observed_at DESC,f.created_at DESC LIMIT 100`,
    [actor.tenantId,req.params.cycleId,req.params.caseId]
   );
   return {body:{data:rows.rows}};
  })
 );

 app.post<{Params:CaseParams;Body:{
  clientMutationId:string;observationId?:string;
  observation?:{clientMutationId:string;observedAt:string;summary:string;notes?:string};
  treatmentRecordId?:string;outcome:"improved"|"unchanged"|"worsened"|"recurred";
  severityAfter:"low"|"moderate"|"high"|"critical"|"unknown";
  symptomSummary:string;notes?:string;
 }}>(
  "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-health-cases/:caseId/followups",
  {schema:{params:caseParams,body:{type:"object",required:["clientMutationId","outcome","severityAfter","symptomSummary"],additionalProperties:false,properties:{
   clientMutationId:uuid,observationId:uuid,
   observation:{type:"object",required:["clientMutationId","observedAt","summary"],additionalProperties:false,properties:{
    clientMutationId:uuid,observedAt:{type:"string",format:"date-time"},summary:{type:"string",minLength:3,maxLength:500},notes:{type:"string",maxLength:4000}
   }},treatmentRecordId:uuid,
   outcome:{type:"string",enum:["improved","unchanged","worsened","recurred"]},
   severityAfter:{type:"string",enum:["low","moderate","high","critical","unknown"]},
   symptomSummary:{type:"string",minLength:3,maxLength:1000},notes:{type:"string",maxLength:4000}
  }}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   const b=req.body;
   const healthCase=await client.query(
    "SELECT id,case_status,first_observed_at,source_observation_id FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR SHARE",
    [actor.tenantId,req.params.cycleId,req.params.caseId]
   );
   if(!healthCase.rows[0])return missing("Kasus kesehatan tanaman");
   const hash=digest({cycleId:req.params.cycleId,caseId:req.params.caseId,...b});
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[actor.tenantId+":"+b.clientMutationId]);
   const prior=await client.query(
    "SELECT id,request_hash FROM plant_health_followups WHERE tenant_id=$1 AND client_mutation_id=$2",
    [actor.tenantId,b.clientMutationId]
   );
   if(prior.rows[0]){
    if(prior.rows[0].request_hash!==hash)
     return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload tindak lanjut berbeda.",409);
    return {body:{data:{id:prior.rows[0].id},replayed:true}};
   }
   if(["resolved","dismissed"].includes(healthCase.rows[0].case_status))
    return invalid("CASE_CLOSED","Tindak lanjut tidak dapat ditambahkan pada kasus tertutup.",409);
   if(Boolean(b.observationId)===Boolean(b.observation))
    return invalid("FOLLOWUP_OBSERVATION_REQUIRED","Pilih satu observasi yang sudah ada atau kirim observasi tindak lanjut baru.");
   let treatmentRow:{id:string;applied_at:string}|undefined;
   if(b.treatmentRecordId){
    const treatment=await client.query(
     "SELECT id,applied_at FROM treatment_records WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 AND plant_health_case_id=$4",
     [actor.tenantId,req.params.cycleId,b.treatmentRecordId,req.params.caseId]
    );
    if(!treatment.rows[0])return invalid("INVALID_FOLLOWUP_TREATMENT","Treatment tidak terhubung ke kasus kesehatan tanaman ini.");
    treatmentRow=treatment.rows[0];
   }
   let observationRow:{id:string;observed_at:string}|undefined;
   if(b.observation){
    const cycle=await client.query(`SELECT id,status,crop_id,current_stage_id,
      (SELECT max(e.occurred_at) FROM planting_cycle_events e
       WHERE e.tenant_id=planting_cycles.tenant_id AND e.planting_cycle_id=planting_cycles.id
         AND e.event_type='stage_changed' AND e.to_value->>'stageId'=planting_cycles.current_stage_id::text
      ) AS current_stage_since
      FROM planting_cycles WHERE tenant_id=$1 AND id=$2 FOR SHARE`,
     [actor.tenantId,req.params.cycleId]);
    if(!cycle.rows[0])return missing("Siklus tanam");
    if(cycle.rows[0].status!=="active")return invalid("CYCLE_NOT_ACTIVE","Observasi tindak lanjut hanya dapat dibuat pada siklus aktif.",409);
    const newObservedAt=new Date(b.observation.observedAt).getTime();
    if(newObservedAt<=new Date(healthCase.rows[0].first_observed_at).getTime())
     return invalid("FOLLOWUP_OBSERVATION_NOT_LATER","Observasi tindak lanjut harus lebih baru daripada temuan awal.");
    if(treatmentRow&&newObservedAt<new Date(treatmentRow.applied_at).getTime())
     return invalid("FOLLOWUP_PRECEDES_TREATMENT","Observasi tindak lanjut tidak boleh mendahului pelaksanaan treatment.");
    const stageEffectiveAt=cycle.rows[0].current_stage_since ? new Date(cycle.rows[0].current_stage_since).getTime() : null;
    const snapshotStageId=cycle.rows[0].current_stage_id && stageEffectiveAt!==null && newObservedAt>=stageEffectiveAt
      ? cycle.rows[0].current_stage_id : null;
    const observationHash=digest({cycleId:req.params.cycleId,observedAt:b.observation.observedAt,
      summary:b.observation.summary,notes:b.observation.notes??null,sourceCareTaskId:null,
      growthStageId:snapshotStageId,metrics:[]});
    const createdObservation=await client.query(
     `INSERT INTO observations
      (tenant_id,planting_cycle_id,crop_id,growth_stage_id,observed_at,source,summary,notes,
       source_care_task_id,observer_id,client_mutation_id,request_hash)
      VALUES ($1,$2,$3,$4,$5,'manual',$6,$7,NULL,$8,$9,$10)
      ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
      RETURNING id,observed_at`,
     [actor.tenantId,req.params.cycleId,cycle.rows[0].crop_id,snapshotStageId,b.observation.observedAt,
      b.observation.summary.trim(),b.observation.notes??null,actor.userId,b.observation.clientMutationId,observationHash]
    );
    if(createdObservation.rows[0]) observationRow=createdObservation.rows[0];
    else {
     const existingObservation=await client.query(
      "SELECT id,observed_at,request_hash FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2",
      [actor.tenantId,b.observation.clientMutationId]
     );
     if(!existingObservation.rows[0]||existingObservation.rows[0].request_hash!==observationHash)
      return invalid("OBSERVATION_IDEMPOTENCY_CONFLICT","ID observasi telah digunakan untuk payload berbeda.",409);
     observationRow=existingObservation.rows[0];
    }
   }else{
    const existingObservation=await client.query(
     "SELECT id,observed_at FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
     [actor.tenantId,req.params.cycleId,b.observationId]
    );
    observationRow=existingObservation.rows[0];
   }
   if(!observationRow)return invalid("INVALID_FOLLOWUP_OBSERVATION","Observasi tindak lanjut tidak ditemukan pada siklus ini.");
   if(observationRow.id===healthCase.rows[0].source_observation_id ||
      new Date(observationRow.observed_at).getTime()<=new Date(healthCase.rows[0].first_observed_at).getTime())
    return invalid("FOLLOWUP_OBSERVATION_NOT_LATER","Observasi tindak lanjut harus lebih baru daripada temuan awal.");
   if(treatmentRow&&new Date(observationRow.observed_at).getTime()<new Date(treatmentRow.applied_at).getTime())
    return invalid("FOLLOWUP_PRECEDES_TREATMENT","Observasi tindak lanjut tidak boleh mendahului pelaksanaan treatment.");
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [actor.tenantId+":"+req.params.caseId+":"+observationRow.id]);
   const duplicateEvaluation=await client.query(
    "SELECT id FROM plant_health_followups WHERE tenant_id=$1 AND plant_health_case_id=$2 AND observation_id=$3",
    [actor.tenantId,req.params.caseId,observationRow.id]
   );
   if(duplicateEvaluation.rows[0])
    return invalid("FOLLOWUP_ALREADY_RECORDED","Observasi ini sudah dievaluasi untuk kasus tanaman tersebut.",409);
   const inserted=await client.query(`
    INSERT INTO plant_health_followups
     (tenant_id,planting_cycle_id,plant_health_case_id,observation_id,treatment_record_id,outcome,severity_after,
      symptom_summary,notes,client_mutation_id,request_hash,created_by_membership_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT (tenant_id,plant_health_case_id,observation_id) DO NOTHING
    RETURNING id,plant_health_case_id AS "plantHealthCaseId",observation_id AS "observationId",
      treatment_record_id AS "treatmentRecordId",outcome,severity_after AS "severityAfter",
      symptom_summary AS "symptomSummary",notes,created_at AS "createdAt"`,
    [actor.tenantId,req.params.cycleId,req.params.caseId,observationRow.id,b.treatmentRecordId??null,
     b.outcome,b.severityAfter,b.symptomSummary.trim(),b.notes??null,b.clientMutationId,hash,actor.membershipId]
   );
   if(!inserted.rows[0])
    return invalid("FOLLOWUP_ALREADY_RECORDED","Observasi ini sudah dievaluasi untuk kasus tanaman tersebut.",409);
   await audit(client,actor.tenantId,actor.userId,"plant_health_followup.created",inserted.rows[0].id,req.id);
   return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
  })
 );

}
