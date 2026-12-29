import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { roleCan, withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantCycleParams = { tenantId: string; cycleId: string };
type TenantCycleHarvestParams = { tenantId: string; cycleId: string; harvestId: string };
type TenantCycleLotParams = { tenantId: string; cycleId: string; lotId: string };
type TenantTaskParams = { tenantId: string; taskId: string };
type CareTaskBody = {
  clientMutationId: string; taskType: string; title: string; description?: string;
  priority?: string; scheduledFor?: string; dueAt?: string;
  assignedMembershipId?: string; sourceObservationId?: string; plantHealthCaseId?: string;
};
type AssignmentBody = { assignedMembershipId: string | null };
type CompletionBody = { completionSummary?: string; completionChecklist?: string[] };
type CancellationBody = { reason: string };
type TreatmentBody = {
  clientMutationId: string; careTaskId?: string; treatmentClass: string;
  materialName: string; activeIngredient?: string; doseValue?: number;
  doseUnit?: string; applicationMethod?: string; appliedAt: string;
  safetyIntervalHours?: number; reentryIntervalHours?: number;
  withholdingUntil?: string; notes?: string; evidence?: Record<string, unknown>; plantHealthCaseId?: string;
};
type HarvestBody = {
  clientMutationId: string; harvestedAt: string; quantityGross: number;
  quantityNet?: number; rejectedQuantity?: number; quantityUnit: string;
  grade?: string; qualityNotes?: string; destination?: string;
  evidence?: Record<string, unknown>;
};
type StockLotBody = { clientMutationId: string; lotCode?: string; receivedAt?: string; notes?: string };
type StockSaleBody = { clientMutationId: string; quantity: number; unitPrice: number; currency?: string; buyerName?: string; soldAt: string; notes?: string };
type LedgerBody = {
  clientMutationId: string; entryType: "cost" | "revenue"; category: string;
  description?: string; amount: number; currency?: string; occurredAt: string;
  careTaskId?: string; treatmentRecordId?: string; harvestRecordId?: string;
  evidence?: Record<string, unknown>;
};

const uuid = { type: "string", format: "uuid" };
const tenantCycleParams = { type: "object", required: ["tenantId","cycleId"], additionalProperties: false, properties: { tenantId: uuid, cycleId: uuid } };
const tenantTaskParams = { type: "object", required: ["tenantId","taskId"], additionalProperties: false, properties: { tenantId: uuid, taskId: uuid } };
const tenantCycleHarvestParams = { type:"object",required:["tenantId","cycleId","harvestId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,harvestId:uuid} };
const tenantCycleLotParams = { type:"object",required:["tenantId","cycleId","lotId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,lotId:uuid} };
const missing = (resource: string): TenantResult => ({ statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: resource + " tidak ditemukan." } } });
const invalid = (code: string, message: string, statusCode = 400): TenantResult => ({ statusCode, body: { error: { code, message } } });
const COMPLETION_CHECKLIST_CODES = new Set(["instruction_followed","crop_or_land_inspected","work_area_cleaned","result_verified"]);
const audit = (client: PoolClient, actor: { userId: string; tenantId: string }, action: string, type: string, id: string, requestId: string) =>
  client.query("INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,$3,$4,$5,$6)",
    [actor.tenantId,actor.userId,action,type,id,requestId]);
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item=>canonicalJson(item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries=Object.entries(value as Record<string,unknown>).sort(([left],[right])=>left.localeCompare(right));
    return `{${entries.map(([key,item])=>`${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const cycleState = async (client: PoolClient, tenantId: string, cycleId: string) =>
  client.query<{id:string;status:string}>("SELECT id,status FROM planting_cycles WHERE tenant_id=$1 AND id=$2 FOR SHARE",[tenantId,cycleId]);

const careTaskSchema = { body: { type:"object", required:["clientMutationId","taskType","title"], additionalProperties:false, properties:{
  clientMutationId:uuid, taskType:{type:"string",enum:["watering","fertilizing","pruning","weeding","scouting","pest_control","disease_control","soil_preparation","transplanting","harvest","other"]},
  title:{type:"string",minLength:2,maxLength:180}, description:{type:"string",maxLength:4000},
  priority:{type:"string",enum:["low","normal","high","urgent"]}, scheduledFor:{type:"string",format:"date-time"},
  dueAt:{type:"string",format:"date-time"}, assignedMembershipId:uuid, sourceObservationId:uuid, plantHealthCaseId:uuid
}}};
const treatmentSchema = { body:{type:"object",required:["clientMutationId","treatmentClass","materialName","appliedAt"],additionalProperties:false,properties:{
  clientMutationId:uuid,careTaskId:uuid,treatmentClass:{type:"string",enum:["nutrient","irrigation","biological","mechanical","chemical","cultural","other"]},
  materialName:{type:"string",minLength:1,maxLength:180},activeIngredient:{type:"string",maxLength:180},
  doseValue:{type:"number",exclusiveMinimum:0},doseUnit:{type:"string",maxLength:40},
  applicationMethod:{type:"string",maxLength:120},appliedAt:{type:"string",format:"date-time"},
  safetyIntervalHours:{type:"integer",minimum:0,maximum:8760},reentryIntervalHours:{type:"integer",minimum:0,maximum:8760},
  withholdingUntil:{type:"string",format:"date-time"},notes:{type:"string",maxLength:4000},evidence:{type:"object",maxProperties:40},plantHealthCaseId:uuid
}}};
const harvestSchema = { body:{type:"object",required:["clientMutationId","harvestedAt","quantityGross","quantityUnit"],additionalProperties:false,properties:{
  clientMutationId:uuid,harvestedAt:{type:"string",format:"date-time"},quantityGross:{type:"number",exclusiveMinimum:0},
  quantityNet:{type:"number",minimum:0},rejectedQuantity:{type:"number",minimum:0},quantityUnit:{type:"string",minLength:1,maxLength:32},
  grade:{type:"string",maxLength:80},qualityNotes:{type:"string",maxLength:4000},destination:{type:"string",maxLength:180},evidence:{type:"object",maxProperties:40}
}}};
const ledgerSchema = { body:{type:"object",required:["clientMutationId","entryType","category","amount","occurredAt"],additionalProperties:false,properties:{
  clientMutationId:uuid,entryType:{type:"string",enum:["cost","revenue"]},category:{type:"string",minLength:2,maxLength:80},
  description:{type:"string",maxLength:1000},amount:{type:"number",exclusiveMinimum:0},currency:{type:"string",pattern:"^[A-Z]{3}$"},
  occurredAt:{type:"string",format:"date-time"},careTaskId:uuid,treatmentRecordId:uuid,harvestRecordId:uuid,evidence:{type:"object",maxProperties:40}
}}};

export async function registerOperationsRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,planting_cycle_id AS "plantingCycleId",task_type AS "taskType",title,description,priority,status,
        scheduled_for AS "scheduledFor",due_at AS "dueAt",started_at AS "startedAt",assigned_membership_id AS "assignedMembershipId",
        source_observation_id AS "sourceObservationId",plant_health_case_id AS "plantHealthCaseId",completion_summary AS "completionSummary",
        completion_checklist AS "completionChecklist",
        completed_at AS "completedAt",cancelled_at AS "cancelledAt",cancelled_by_membership_id AS "cancelledByMembershipId",
        cancellation_reason AS "cancellationReason",created_at AS "createdAt",updated_at AS "updatedAt"
        FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY due_at NULLS LAST,created_at DESC LIMIT 200`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:CareTaskBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks",
    {schema:{params:tenantCycleParams,...careTaskSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body;
      const requestHash=digest({cycleId:req.params.cycleId,...b});
      const prior=await client.query("SELECT id,request_hash FROM care_tasks WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload berbeda.",409);
        const replay=await client.query(`SELECT id,title,status,priority,task_type AS "taskType",scheduled_for AS "scheduledFor",due_at AS "dueAt",
          assigned_membership_id AS "assignedMembershipId",plant_health_case_id AS "plantHealthCaseId",created_at AS "createdAt" FROM care_tasks WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,prior.rows[0].id]);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      if(!["planned","active"].includes(cycle.rows[0].status)) return invalid("CYCLE_CLOSED","Tugas baru hanya dapat dibuat pada siklus yang belum ditutup.",409);
      if(b.dueAt&&b.scheduledFor&&Date.parse(b.dueAt)<Date.parse(b.scheduledFor)) return invalid("INVALID_TASK_WINDOW","Batas waktu tidak boleh mendahului jadwal.");
      if(b.assignedMembershipId){
        const membership=await client.query("SELECT id FROM tenant_memberships WHERE tenant_id=$1 AND id=$2 AND status='active'",[actor.tenantId,b.assignedMembershipId]);
        if(!membership.rows[0]) return invalid("INVALID_ASSIGNEE","Penugasan harus ditujukan kepada anggota tenant yang aktif.");
      }
      if(b.sourceObservationId){
        const observation=await client.query("SELECT id FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,b.sourceObservationId]);
        if(!observation.rows[0]) return invalid("INVALID_SOURCE_OBSERVATION","Observasi sumber tidak ditemukan pada siklus ini.");
      }
      if(b.plantHealthCaseId){
        const healthCase=await client.query("SELECT id,case_status FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR SHARE",[actor.tenantId,req.params.cycleId,b.plantHealthCaseId]);
        if(!healthCase.rows[0]) return invalid("INVALID_PLANT_HEALTH_CASE","Kasus kesehatan tanaman tidak ditemukan pada siklus ini.");
        if(["resolved","dismissed"].includes(healthCase.rows[0].case_status)) return invalid("PLANT_HEALTH_CASE_CLOSED","Kasus kesehatan tanaman telah ditutup.",409);
      }
      const hash=requestHash;
      const inserted=await client.query(`INSERT INTO care_tasks
        (tenant_id,planting_cycle_id,task_type,title,description,priority,status,scheduled_for,due_at,
         assigned_membership_id,source_observation_id,plant_health_case_id,client_mutation_id,request_hash,created_by_membership_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,title,status,priority,task_type AS "taskType",scheduled_for AS "scheduledFor",due_at AS "dueAt",
          assigned_membership_id AS "assignedMembershipId",plant_health_case_id AS "plantHealthCaseId",created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,b.taskType,b.title.trim(),b.description??null,b.priority??"normal",
         b.assignedMembershipId?"assigned":"open",b.scheduledFor??null,b.dueAt??null,b.assignedMembershipId??null,
         b.sourceObservationId??null,b.plantHealthCaseId??null,b.clientMutationId,hash,actor.membershipId]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM care_tasks WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==hash) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload berbeda.",409);
        const replay=await client.query(`SELECT id,title,status,priority,task_type AS "taskType",scheduled_for AS "scheduledFor",due_at AS "dueAt",
          assigned_membership_id AS "assignedMembershipId",plant_health_case_id AS "plantHealthCaseId",created_at AS "createdAt" FROM care_tasks WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,existing.rows[0].id]);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      const task=inserted.rows[0];
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
        VALUES ($1,$2,$3,'created',NULL,$4,$5)`,
        [actor.tenantId,req.params.cycleId,task.id,task.status,actor.membershipId]);
      await audit(client,actor,"care_task.created","care_task",task.id,req.id);
      return {statusCode:201,body:{data:task,replayed:false}};
    }));

  app.patch<{Params:TenantTaskParams;Body:AssignmentBody}>("/api/v1/tenants/:tenantId/care-tasks/:taskId/assignment",
    {schema:{params:tenantTaskParams,body:{type:"object",required:["assignedMembershipId"],additionalProperties:false,properties:{assignedMembershipId:{anyOf:[uuid,{type:"null"}]}}}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:write",async(client,actor)=>{
      const taskResult=await client.query("SELECT id,status FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.taskId]);
      const task=taskResult.rows[0]; if(!task) return missing("Tugas perawatan");
      if(["in_progress","completed","cancelled"].includes(task.status)) return invalid("TASK_NOT_REASSIGNABLE","Tugas yang sedang dikerjakan, selesai atau dibatalkan tidak dapat ditugaskan ulang.",409);
      if(req.body.assignedMembershipId){
        const member=await client.query("SELECT id FROM tenant_memberships WHERE tenant_id=$1 AND id=$2 AND status='active'",[actor.tenantId,req.body.assignedMembershipId]);
        if(!member.rows[0]) return invalid("INVALID_ASSIGNEE","Anggota tenant tidak aktif atau tidak ditemukan.");
      }
      const status=req.body.assignedMembershipId?"assigned":"open";
      await client.query("UPDATE care_tasks SET assigned_membership_id=$1,status=$2,updated_at=now() WHERE tenant_id=$3 AND id=$4",
        [req.body.assignedMembershipId,status,actor.tenantId,task.id]);
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
        SELECT $1,planting_cycle_id,id,$2,$3,$4,$5 FROM care_tasks WHERE tenant_id=$1 AND id=$6`,
        [actor.tenantId,req.body.assignedMembershipId?"assigned":"assignment_cleared",task.status,status,actor.membershipId,task.id]);
      await audit(client,actor,"care_task.assignment_changed","care_task",task.id,req.id);
      return {body:{data:{id:task.id,status,assignedMembershipId:req.body.assignedMembershipId}}};
    }));

  app.post<{Params:TenantTaskParams}>("/api/v1/tenants/:tenantId/care-tasks/:taskId/start",
    {schema:{params:tenantTaskParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:complete",async(client,actor)=>{
      const result=await client.query("SELECT id,status,planting_cycle_id AS cycle_id,assigned_membership_id AS assignee FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.taskId]);
      const task=result.rows[0]; if(!task) return missing("Tugas perawatan");
      if(actor.role==="field_worker"&&task.assignee!==actor.membershipId) return invalid("TASK_NOT_ASSIGNED_TO_ACTOR","Petugas hanya dapat memulai tugas yang ditugaskan kepadanya.",403);
      if(task.status!=="assigned") return invalid("INVALID_TASK_TRANSITION","Hanya tugas yang sudah ditugaskan yang dapat dimulai.",409);
      await client.query("UPDATE care_tasks SET status='in_progress',started_at=COALESCE(started_at,clock_timestamp()),updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2",[actor.tenantId,task.id]);
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
        SELECT $1,planting_cycle_id,id,'started',$2,'in_progress',$3 FROM care_tasks WHERE tenant_id=$1 AND id=$4`,
        [actor.tenantId,task.status,actor.membershipId,task.id]);
      await audit(client,actor,"care_task.started","care_task",task.id,req.id);
      return {body:{data:{id:task.id,status:"in_progress"}}};
    }));

  app.post<{Params:TenantTaskParams;Body:CompletionBody}>("/api/v1/tenants/:tenantId/care-tasks/:taskId/complete",
    {schema:{params:tenantTaskParams,body:{type:"object",additionalProperties:false,properties:{completionSummary:{type:"string",maxLength:4000},completionChecklist:{type:"array",minItems:1,maxItems:4,uniqueItems:true,items:{type:"string",minLength:1,maxLength:64}}}}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:complete",async(client,actor)=>{
      const submittedChecklist: string[] = req.body.completionChecklist??[];
      if(submittedChecklist.some((code: string)=>!COMPLETION_CHECKLIST_CODES.has(code)))
        return invalid("INVALID_COMPLETION_CHECKLIST","Bukti penyelesaian harus menggunakan kode checklist yang diizinkan.");
      const result=await client.query("SELECT id,status,planting_cycle_id AS cycle_id,assigned_membership_id AS assignee FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.taskId]);
      const task=result.rows[0]; if(!task) return missing("Tugas perawatan");
      if(actor.role==="field_worker"&&task.assignee!==actor.membershipId) return invalid("TASK_NOT_ASSIGNED_TO_ACTOR","Petugas hanya dapat menyelesaikan tugas yang ditugaskan kepadanya.",403);
      if(!["assigned","in_progress"].includes(task.status)) return invalid("INVALID_TASK_TRANSITION","Hanya tugas yang ditugaskan atau sedang dikerjakan yang dapat diselesaikan.",409);
      const checklist=submittedChecklist;
      const updated=await client.query(`UPDATE care_tasks SET status='completed',completion_summary=$1,completion_checklist=$2::jsonb,
        started_at=COALESCE(started_at,clock_timestamp()),completed_at=clock_timestamp(),
        completed_by_membership_id=$3,updated_at=clock_timestamp() WHERE tenant_id=$4 AND id=$5
        RETURNING id,status,completion_summary AS "completionSummary",completion_checklist AS "completionChecklist",
          started_at AS "startedAt",completed_at AS "completedAt"`,
        [req.body.completionSummary??null,JSON.stringify(checklist),actor.membershipId,actor.tenantId,task.id]);
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
        SELECT $1,planting_cycle_id,id,'completed',$2,'completed',$3 FROM care_tasks WHERE tenant_id=$1 AND id=$4`,
        [actor.tenantId,task.status,actor.membershipId,task.id]);
      await audit(client,actor,"care_task.completed","care_task",task.id,req.id);
      // Transactional outbox: this event commits or rolls back with the care-task
      // completion, activity record and audit row. Payload contains identifiers only.
      await client.query(
        `INSERT INTO maintenance_outbox_events
          (event_type,aggregate_type,aggregate_id,schema_version,idempotency_key,payload)
         VALUES ('care_task.completed','care_task',$1,1,$2,$3::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [task.id,`care_task.completed:${actor.tenantId}:${task.id}`,
          JSON.stringify({tenantId:actor.tenantId,plantingCycleId:task.cycle_id,
            careTaskId:task.id,correlationId:req.id})]
      );
      return {body:{data:updated.rows[0]}};
    }));


  app.post<{Params:TenantTaskParams;Body:CancellationBody}>("/api/v1/tenants/:tenantId/care-tasks/:taskId/cancel",
    {schema:{params:tenantTaskParams,body:{type:"object",required:["reason"],additionalProperties:false,properties:{reason:{type:"string",minLength:8,maxLength:1000}}}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:write",async(client,actor)=>{
      const result=await client.query("SELECT id,planting_cycle_id AS cycle_id,status FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [actor.tenantId,req.params.taskId]);
      const task=result.rows[0]; if(!task) return missing("Tugas perawatan");
      if(!["open","assigned","in_progress"].includes(task.status))
        return invalid("INVALID_TASK_TRANSITION","Hanya tugas yang belum selesai atau sedang dikerjakan yang dapat dibatalkan.",409);
      const reason=req.body.reason.trim();
      if(reason.length<8) return invalid("INVALID_CANCELLATION_REASON","Alasan pembatalan minimal 8 karakter.");
      const updated=await client.query(`UPDATE care_tasks SET status='cancelled',cancelled_at=clock_timestamp(),
        cancelled_by_membership_id=$1,cancellation_reason=$2,updated_at=clock_timestamp()
        WHERE tenant_id=$3 AND id=$4
        RETURNING id,status,cancelled_at AS "cancelledAt",cancelled_by_membership_id AS "cancelledByMembershipId",
          cancellation_reason AS "cancellationReason"`,
        [actor.membershipId,reason,actor.tenantId,task.id]);
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,reason,actor_membership_id)
        VALUES ($1,$2,$3,'cancelled',$4,'cancelled',$5,$6)`,
        [actor.tenantId,task.cycle_id,task.id,task.status,reason,actor.membershipId]);
      await audit(client,actor,"care_task.cancelled","care_task",task.id,req.id);
      return {body:{data:updated.rows[0]}};
    }));

  app.get<{Params:TenantTaskParams}>("/api/v1/tenants/:tenantId/care-tasks/:taskId/activities",
    {schema:{params:tenantTaskParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:read",async(client,actor)=>{
      const task=await client.query("SELECT id FROM care_tasks WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.taskId]);
      if(!task.rows[0]) return missing("Tugas perawatan");
      const rows=await client.query(`SELECT id,event_type AS "eventType",from_status AS "fromStatus",
        to_status AS "toStatus",reason,actor_membership_id AS "actorMembershipId",created_at AS "createdAt"
        FROM care_task_activities WHERE tenant_id=$1 AND care_task_id=$2 ORDER BY created_at,id LIMIT 100`,
        [actor.tenantId,req.params.taskId]);
      return {body:{data:rows.rows}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"treatment:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,planting_cycle_id AS "plantingCycleId",care_task_id AS "careTaskId",plant_health_case_id AS "plantHealthCaseId",
        treatment_class AS "treatmentClass",material_name AS "materialName",active_ingredient AS "activeIngredient",
        dose_value AS "doseValue",dose_unit AS "doseUnit",application_method AS "applicationMethod",
        applied_at AS "appliedAt",safety_interval_hours AS "safetyIntervalHours",
        reentry_interval_hours AS "reentryIntervalHours",withholding_until AS "withholdingUntil",notes,evidence,
        created_at AS "createdAt" FROM treatment_records WHERE tenant_id=$1 AND planting_cycle_id=$2
        ORDER BY applied_at DESC LIMIT 200`,[actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:TreatmentBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/treatments",
    {schema:{params:tenantCycleParams,...treatmentSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"treatment:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body;
      const prior=await client.query("SELECT id,request_hash,plant_health_case_id FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        const priorHash=digest({cycleId:req.params.cycleId,...b,plantHealthCaseId:prior.rows[0].plant_health_case_id});
        if(prior.rows[0].request_hash!==priorHash) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload perlakuan berbeda.",409);
        return {body:{data:{id:prior.rows[0].id},replayed:true}};
      }
      if(cycle.rows[0].status!=="active") return invalid("CYCLE_NOT_ACTIVE","Perlakuan hanya dapat dicatat pada siklus aktif.",409);
      if(b.withholdingUntil&&Date.parse(b.withholdingUntil)<Date.parse(b.appliedAt)) return invalid("INVALID_WITHHOLDING_WINDOW","Tanggal akhir masa tunggu tidak boleh mendahului aplikasi.");
      let linkedCaseId=b.plantHealthCaseId??null;
      if(b.careTaskId){
        const task=await client.query("SELECT id,status,plant_health_case_id AS case_id FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,b.careTaskId]);
        if(!task.rows[0]||task.rows[0].status==="cancelled") return invalid("INVALID_CARE_TASK","Tugas terkait tidak ditemukan atau telah dibatalkan.");
        if(linkedCaseId&&task.rows[0].case_id!==linkedCaseId) return invalid("CARE_TASK_CASE_MISMATCH","Tugas perawatan terhubung ke kasus kesehatan tanaman yang berbeda.",409);
        linkedCaseId=linkedCaseId??task.rows[0].case_id??null;
      }
      if(linkedCaseId){
        const healthCase=await client.query("SELECT id,case_status FROM plant_health_cases WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,linkedCaseId]);
        if(!healthCase.rows[0]) return invalid("INVALID_PLANT_HEALTH_CASE","Kasus kesehatan tanaman tidak ditemukan pada siklus ini.");
      }
      const inserted=await client.query(`INSERT INTO treatment_records
        (tenant_id,planting_cycle_id,care_task_id,plant_health_case_id,treatment_class,material_name,active_ingredient,dose_value,dose_unit,
         application_method,applied_at,applied_by_membership_id,safety_interval_hours,reentry_interval_hours,
         withholding_until,notes,evidence,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,plant_health_case_id AS "plantHealthCaseId",treatment_class AS "treatmentClass",material_name AS "materialName",applied_at AS "appliedAt",created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,b.careTaskId??null,linkedCaseId,b.treatmentClass,b.materialName.trim(),b.activeIngredient??null,
         b.doseValue??null,b.doseUnit??null,b.applicationMethod??null,b.appliedAt,actor.membershipId,
         b.safetyIntervalHours??null,b.reentryIntervalHours??null,b.withholdingUntil??null,b.notes??null,
         JSON.stringify(b.evidence??{}),b.clientMutationId,digest({cycleId:req.params.cycleId,...b,plantHealthCaseId:linkedCaseId})]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==digest({cycleId:req.params.cycleId,...b,plantHealthCaseId:linkedCaseId})) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload perlakuan berbeda.",409);
        return {body:{data:{id:existing.rows[0].id},replayed:true}};
      }
      await audit(client,actor,"treatment_record.created","treatment_record",inserted.rows[0].id,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"harvest:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,harvested_at AS "harvestedAt",quantity_gross AS "quantityGross",
        quantity_net AS "quantityNet",rejected_quantity AS "rejectedQuantity",quantity_unit AS "quantityUnit",
        grade,quality_notes AS "qualityNotes",destination,evidence,created_at AS "createdAt"
        FROM harvest_records WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY harvested_at DESC LIMIT 200`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:HarvestBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests",
    {schema:{params:tenantCycleParams,...harvestSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"harvest:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body;
      const requestHash=digest({cycleId:req.params.cycleId,...b});
      const prior=await client.query("SELECT id,request_hash FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload panen berbeda.",409);
        return {body:{data:{id:prior.rows[0].id},replayed:true}};
      }
      if(!["active","harvested"].includes(cycle.rows[0].status)) return invalid("CYCLE_NOT_HARVESTABLE","Panen hanya dapat dicatat pada siklus aktif atau telah memasuki fase panen.",409);
      if(b.quantityNet!==undefined&&b.quantityNet>b.quantityGross) return invalid("INVALID_HARVEST_QUANTITY","Berat bersih tidak boleh melebihi berat kotor.");
      if(b.rejectedQuantity!==undefined&&b.rejectedQuantity>b.quantityGross) return invalid("INVALID_REJECTED_QUANTITY","Jumlah hasil ditolak tidak boleh melebihi berat kotor.");
      if(b.quantityNet!==undefined&&b.rejectedQuantity!==undefined&&b.quantityNet+b.rejectedQuantity>b.quantityGross)
        return invalid("HARVEST_QUANTITY_RECONCILIATION_FAILED","Jumlah hasil bersih dan hasil ditolak tidak boleh melebihi hasil kotor.");
      const inserted=await client.query(`INSERT INTO harvest_records
        (tenant_id,planting_cycle_id,harvested_at,quantity_gross,quantity_net,rejected_quantity,quantity_unit,grade,
         quality_notes,destination,recorded_by_membership_id,evidence,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,harvested_at AS "harvestedAt",quantity_gross AS "quantityGross",quantity_net AS "quantityNet",
          rejected_quantity AS "rejectedQuantity",quantity_unit AS "quantityUnit",grade,destination,created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,b.harvestedAt,b.quantityGross,b.quantityNet??null,b.rejectedQuantity??null,
         b.quantityUnit,b.grade??null,b.qualityNotes??null,b.destination??null,actor.membershipId,JSON.stringify(b.evidence??{}),b.clientMutationId,digest({cycleId:req.params.cycleId,...b})]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==digest({cycleId:req.params.cycleId,...b})) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk payload panen berbeda.",409);
        return {body:{data:{id:existing.rows[0].id},replayed:true}};
      }
      await audit(client,actor,"harvest_record.created","harvest_record",inserted.rows[0].id,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,entry_type AS "entryType",category,description,amount,currency,
        occurred_at AS "occurredAt",care_task_id AS "careTaskId",treatment_record_id AS "treatmentRecordId",
        harvest_record_id AS "harvestRecordId",evidence,created_at AS "createdAt"
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY occurred_at DESC LIMIT 500`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:LedgerBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger",
    {schema:{params:tenantCycleParams,...ledgerSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body;
      const requestHash=digest({cycleId:req.params.cycleId,...b});
      const prior=await client.query("SELECT id,request_hash FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk transaksi berbeda.",409);
        return {body:{data:{id:prior.rows[0].id},replayed:true}};
      }
      if(!["active","harvested","failed"].includes(cycle.rows[0].status)) return invalid("CYCLE_NOT_ACCOUNTABLE","Pencatatan ekonomi belum tersedia untuk siklus yang belum berjalan.",409);
      const sourceCount=[b.careTaskId,b.treatmentRecordId,b.harvestRecordId].filter(Boolean).length;
      if(sourceCount>1) return invalid("MULTIPLE_LEDGER_SOURCES","Satu transaksi hanya boleh terkait dengan satu sumber operasional.");
      if(b.harvestRecordId&&b.entryType!=="revenue") return invalid("INVALID_LEDGER_SOURCE_TYPE","Hasil panen hanya dapat menjadi sumber pendapatan.");
      if((b.careTaskId||b.treatmentRecordId)&&b.entryType!=="cost") return invalid("INVALID_LEDGER_SOURCE_TYPE","Tugas atau perlakuan hanya dapat menjadi sumber biaya.");
      // A valid tenant-scoped source must also belong to this exact planting cycle.
      // Composite foreign keys remain the final database invariant; this check
      // converts a bad client reference into a deterministic domain response.
      const sourceTables=[
        ["care_tasks",b.careTaskId],
        ["treatment_records",b.treatmentRecordId],
        ["harvest_records",b.harvestRecordId]
      ] as const;
      for(const [table,sourceId] of sourceTables){
        if(!sourceId) continue;
        const source=await client.query(
          `SELECT id FROM ${table} WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 LIMIT 1`,
          [actor.tenantId,req.params.cycleId,sourceId]
        );
        if(!source.rows[0]) return invalid("INVALID_LEDGER_SOURCE","Sumber transaksi tidak ditemukan pada siklus tanam ini.");
      }
      const inserted=await client.query(`INSERT INTO farm_ledger_entries
        (tenant_id,planting_cycle_id,entry_type,category,description,amount,currency,occurred_at,care_task_id,
         treatment_record_id,harvest_record_id,recorded_by_membership_id,evidence,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,entry_type AS "entryType",category,amount,currency,occurred_at AS "occurredAt",created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,b.entryType,b.category.trim(),b.description??null,b.amount,b.currency??"IDR",
         b.occurredAt,b.careTaskId??null,b.treatmentRecordId??null,b.harvestRecordId??null,actor.membershipId,
         JSON.stringify(b.evidence??{}),b.clientMutationId,digest({cycleId:req.params.cycleId,...b})]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==digest({cycleId:req.params.cycleId,...b})) return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk transaksi berbeda.",409);
        return {body:{data:{id:existing.rows[0].id},replayed:true}};
      }
      await audit(client,actor,"farm_ledger_entry.created","farm_ledger_entry",inserted.rows[0].id,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/economics",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT currency,
        COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0) AS total_cost,
        COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0) AS total_revenue,
        count(*)::integer AS entry_count
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 GROUP BY currency ORDER BY currency`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows.map(row=>({
        currency:row.currency,totalCost:row.total_cost,totalRevenue:row.total_revenue,
        net: (Number(row.total_revenue)-Number(row.total_cost)).toFixed(2),entryCount:row.entry_count
      }))}};
    }));

  // A single planting-cycle read model joins operational execution and farm economics.
  // Each component remains tenant/cycle scoped; quantities are deliberately grouped by unit
  // and money by currency so unlike units/currencies are never added together.
  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/performance",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"cycle:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const result=await client.query(
        `SELECT
          (SELECT count(*)::integer FROM observations o WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS observation_count,
          (SELECT jsonb_build_object(
            'total',count(*)::integer,
            'open',count(*) FILTER (WHERE status IN ('open','assigned'))::integer,
            'inProgress',count(*) FILTER (WHERE status='in_progress')::integer,
            'completed',count(*) FILTER (WHERE status='completed')::integer,
            'cancelled',count(*) FILTER (WHERE status='cancelled')::integer
           ) FROM care_tasks t WHERE t.tenant_id=$1 AND t.planting_cycle_id=$2) AS care_tasks,
          (SELECT count(*)::integer FROM treatment_records tr WHERE tr.tenant_id=$1 AND tr.planting_cycle_id=$2) AS treatment_count,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'unit',h.quantity_unit,'records',h.record_count,'gross',h.gross,'netRecorded',h.net_recorded,'rejected',h.rejected
           ) ORDER BY h.quantity_unit),'[]'::jsonb)
           FROM (SELECT quantity_unit,count(*)::integer AS record_count,
             sum(quantity_gross)::numeric(18,6) AS gross,
             sum(quantity_net)::numeric(18,6) AS net_recorded,
             sum(rejected_quantity)::numeric(18,6) AS rejected
             FROM harvest_records WHERE tenant_id=$1 AND planting_cycle_id=$2 GROUP BY quantity_unit) h) AS harvest_by_unit,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'grade',q.grade,'unit',q.quantity_unit,'records',q.record_count,
            'gross',q.gross,'netRecorded',q.net_recorded,'rejected',q.rejected
           ) ORDER BY q.quantity_unit,q.grade),'[]'::jsonb)
           FROM (SELECT COALESCE(NULLIF(btrim(grade),''),'ungraded') AS grade,quantity_unit,
             count(*)::integer AS record_count,
             sum(quantity_gross)::numeric(18,6) AS gross,
             sum(quantity_net)::numeric(18,6) AS net_recorded,
             sum(rejected_quantity)::numeric(18,6) AS rejected
             FROM harvest_records WHERE tenant_id=$1 AND planting_cycle_id=$2
             GROUP BY COALESCE(NULLIF(btrim(grade),''),'ungraded'),quantity_unit) q) AS harvest_quality_by_grade,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'grade',sales.grade,'unit',sales.quantity_unit,'currency',sales.currency,
            'saleCount',sales.sale_count,'quantitySold',sales.quantity_sold,'revenue',sales.revenue
           ) ORDER BY sales.quantity_unit,sales.grade,sales.currency),'[]'::jsonb)
           FROM (SELECT COALESCE(NULLIF(btrim(h.grade),''),'ungraded') AS grade,
             h.quantity_unit,s.currency,count(*)::integer AS sale_count,
             sum(s.quantity)::numeric(18,6) AS quantity_sold,
             sum(s.total_amount)::numeric(18,2) AS revenue
             FROM harvest_stock_sales s
             JOIN harvest_stock_lots sl ON sl.tenant_id=s.tenant_id
               AND sl.planting_cycle_id=s.planting_cycle_id AND sl.id=s.stock_lot_id
             JOIN harvest_records h ON h.tenant_id=sl.tenant_id
               AND h.planting_cycle_id=sl.planting_cycle_id AND h.id=sl.harvest_record_id
             WHERE s.tenant_id=$1 AND s.planting_cycle_id=$2
             GROUP BY COALESCE(NULLIF(btrim(h.grade),''),'ungraded'),h.quantity_unit,s.currency) sales
          ) AS harvest_sales_by_grade,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'currency',p.currency,'totalCost',p.total_cost,'realizedRevenue',p.total_revenue,
            'netProfit',p.total_revenue-p.total_cost,'marginPct',p.margin_pct,
            'ledgerEntries',p.entry_count,'harvestSalesRevenue',p.harvest_sales_revenue,
            'harvestSalesLedgerRevenue',p.harvest_sales_ledger_revenue,
            'salesLedgerVariance',p.sales_ledger_variance,'otherLedgerRevenue',p.total_revenue-p.harvest_sales_ledger_revenue
           ) ORDER BY p.currency),'[]'::jsonb)
           FROM (
             SELECT l.currency,l.total_cost,l.total_revenue,l.entry_count,
               CASE WHEN l.total_revenue=0 THEN NULL
                 ELSE round(((l.total_revenue-l.total_cost)/l.total_revenue)*100,2) END AS margin_pct,
               COALESCE(s.sales_revenue,0)::numeric(18,2) AS harvest_sales_revenue,
               COALESCE(s.sales_ledger_revenue,0)::numeric(18,2) AS harvest_sales_ledger_revenue,
               (COALESCE(s.sales_ledger_revenue,0)-COALESCE(s.sales_revenue,0))::numeric(18,2) AS sales_ledger_variance
             FROM (
               SELECT currency,
                 COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS total_cost,
                 COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS total_revenue,
                 count(*)::integer AS entry_count
               FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 GROUP BY currency
             ) l
             LEFT JOIN (
               SELECT s.currency,sum(s.total_amount)::numeric(18,2) AS sales_revenue,
                 COALESCE(sum(e.amount),0)::numeric(18,2) AS sales_ledger_revenue
               FROM harvest_stock_sales s
               LEFT JOIN farm_ledger_entries e ON e.tenant_id=s.tenant_id
                 AND e.planting_cycle_id=s.planting_cycle_id AND e.entry_type='revenue'
                 AND e.evidence->>'sourceSaleId'=s.id::text
               WHERE s.tenant_id=$1 AND s.planting_cycle_id=$2
               GROUP BY s.currency
             ) s ON s.currency=l.currency
           ) p) AS profitability_by_currency,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'currency',c.currency,'category',c.category,'totalCost',c.total_cost,'entries',c.entry_count
           ) ORDER BY c.currency,c.category),'[]'::jsonb)
           FROM (
             SELECT currency,category,sum(amount)::numeric(18,2) AS total_cost,count(*)::integer AS entry_count
             FROM farm_ledger_entries
             WHERE tenant_id=$1 AND planting_cycle_id=$2 AND entry_type='cost'
             GROUP BY currency,category
           ) c) AS cost_by_category,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'currency',x.currency,'category',x.category,'sourceType',x.source_type,
            'sourceName',x.source_name,'sourceId',x.source_id,'treatmentRecordId',x.treatment_record_id,
            'totalCost',x.total_cost,'entries',x.entry_count,
            'traceability',CASE WHEN x.source_type='unlinked' THEN 'unlinked' ELSE 'linked' END
           ) ORDER BY x.currency,x.category,x.source_type,x.source_name),'[]'::jsonb)
           FROM (
             SELECT e.currency,e.category,
               CASE
                 WHEN fim.id IS NOT NULL THEN 'farm_input'
                 WHEN e.treatment_record_id IS NOT NULL THEN 'treatment'
                 WHEN e.care_task_id IS NOT NULL THEN 'care_task'
                 ELSE 'unlinked'
               END AS source_type,
               COALESCE(fi.name,tr.material_name,ct.title,'Biaya tanpa sumber tertaut') AS source_name,
               COALESCE(fim.input_item_id,tr.id,ct.id) AS source_id,
               e.treatment_record_id,
               sum(e.amount)::numeric(18,2) AS total_cost,
               count(*)::integer AS entry_count
             FROM farm_ledger_entries e
             LEFT JOIN farm_input_movements fim ON fim.tenant_id=e.tenant_id
               AND fim.planting_cycle_id=e.planting_cycle_id AND fim.ledger_entry_id=e.id
               AND fim.movement_type='consumption'
             LEFT JOIN farm_input_items fi ON fi.tenant_id=fim.tenant_id AND fi.id=fim.input_item_id
             LEFT JOIN treatment_records tr ON tr.tenant_id=e.tenant_id
               AND tr.planting_cycle_id=e.planting_cycle_id AND tr.id=e.treatment_record_id
             LEFT JOIN care_tasks ct ON ct.tenant_id=e.tenant_id
               AND ct.planting_cycle_id=e.planting_cycle_id AND ct.id=e.care_task_id
             WHERE e.tenant_id=$1 AND e.planting_cycle_id=$2 AND e.entry_type='cost'
             GROUP BY e.currency,e.category,
               CASE
                 WHEN fim.id IS NOT NULL THEN 'farm_input'
                 WHEN e.treatment_record_id IS NOT NULL THEN 'treatment'
                 WHEN e.care_task_id IS NOT NULL THEN 'care_task'
                 ELSE 'unlinked'
               END,
               COALESCE(fi.name,tr.material_name,ct.title,'Biaya tanpa sumber tertaut'),
               COALESCE(fim.input_item_id,tr.id,ct.id),e.treatment_record_id
           ) x) AS cost_attribution,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'currency',l.currency,'cost',l.total_cost,'revenue',l.total_revenue,
            'net',l.total_revenue-l.total_cost,'entries',l.entry_count
           ) ORDER BY l.currency),'[]'::jsonb)
           FROM (SELECT currency,
             COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS total_cost,
             COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS total_revenue,
             count(*)::integer AS entry_count
             FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 GROUP BY currency) l) AS economics,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'unit',s.quantity_unit,'lots',s.lot_count,'orphanLots',s.orphan_lot_count,'received',s.received,'available',s.available,'sold',s.sold
           ) ORDER BY s.quantity_unit),'[]'::jsonb)
           FROM (SELECT l.quantity_unit,count(*)::integer AS lot_count,
             count(*) FILTER (WHERE h.id IS NULL)::integer AS orphan_lot_count,
             sum(l.quantity_received)::numeric(18,6) AS received,
             sum(l.quantity_available)::numeric(18,6) AS available,
             sum(l.quantity_received-l.quantity_available)::numeric(18,6) AS sold
             FROM harvest_stock_lots l
             LEFT JOIN harvest_records h ON h.tenant_id=l.tenant_id
               AND h.planting_cycle_id=l.planting_cycle_id AND h.id=l.harvest_record_id
             WHERE l.tenant_id=$1 AND l.planting_cycle_id=$2 GROUP BY l.quantity_unit) s) AS stock_by_unit,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'harvestRecordId',r.id,'grade',r.grade,'unit',r.quantity_unit,
            'expectedStockQuantity',r.expected_stock_quantity,'receivedQuantity',r.received_quantity,
            'soldQuantity',r.sold_quantity,'availableQuantity',r.available_quantity,
            'movementNetQuantity',r.movement_net_quantity,'movementSoldQuantity',r.movement_sold_quantity,
            'receiptVariance',r.receipt_variance,'movementBalanceVariance',r.movement_balance_variance,
            'salesVariance',r.sales_variance,'movementSalesVariance',r.movement_sales_variance,
            'saleCount',r.sale_count,'salesLedgerEntryCount',r.sales_ledger_entry_count,
            'salesLedgerMismatchCount',r.sales_ledger_mismatch_count,
            'salesMovementMismatchCount',r.sales_movement_mismatch_count,
            'orphanSalesLedgerEntryCount',r.orphan_sales_ledger_entry_count,
            'orphanSalesMovementCount',r.orphan_sales_movement_count,
            'receiptMovementCount',r.receipt_movement_count,
            'receiptMovementVariance',r.receipt_movement_variance,
            'orphanReceiptMovementCount',r.orphan_receipt_movement_count,
            'status',r.reconciliation_status
           ) ORDER BY r.harvested_at DESC,r.id),'[]'::jsonb)
           FROM (
             SELECT h.id,h.harvested_at,COALESCE(NULLIF(btrim(h.grade),''),'ungraded') AS grade,h.quantity_unit,
               COALESCE(h.quantity_net,h.quantity_gross-COALESCE(h.rejected_quantity,0))::numeric(18,6) AS expected_stock_quantity,
               COALESCE(sl.quantity_received,0)::numeric(18,6) AS received_quantity,
               COALESCE(sales.sold_quantity,0)::numeric(18,6) AS sold_quantity,
               COALESCE(sl.quantity_available,0)::numeric(18,6) AS available_quantity,
               COALESCE(movements.movement_net_quantity,0)::numeric(18,6) AS movement_net_quantity,
               COALESCE(movements.movement_sold_quantity,0)::numeric(18,6) AS movement_sold_quantity,
               COALESCE(sales.sale_count,0)::integer AS sale_count,
               COALESCE(sales.ledger_entry_count,0)::integer AS sales_ledger_entry_count,
               COALESCE(sales.ledger_mismatch_count,0)::integer AS sales_ledger_mismatch_count,
               COALESCE(sales.movement_mismatch_count,0)::integer AS sales_movement_mismatch_count,
               COALESCE(orphan_sales_ledger.entry_count,0)::integer AS orphan_sales_ledger_entry_count,
               COALESCE(orphan_sales_movement.entry_count,0)::integer AS orphan_sales_movement_count,
               COALESCE(receipt_movement.movement_count,0)::integer AS receipt_movement_count,
               (COALESCE(receipt_movement.quantity_delta,0)-COALESCE(sl.quantity_received,0))::numeric(18,6) AS receipt_movement_variance,
               COALESCE(orphan_receipt_movement.entry_count,0)::integer AS orphan_receipt_movement_count,
               (COALESCE(sl.quantity_received,0)-COALESCE(h.quantity_net,h.quantity_gross-COALESCE(h.rejected_quantity,0)))::numeric(18,6) AS receipt_variance,
               (COALESCE(movements.movement_net_quantity,0)-COALESCE(sl.quantity_available,0))::numeric(18,6) AS movement_balance_variance,
               (COALESCE(sales.sold_quantity,0)-(COALESCE(sl.quantity_received,0)-COALESCE(sl.quantity_available,0)))::numeric(18,6) AS sales_variance,
               (COALESCE(movements.movement_sold_quantity,0)-COALESCE(sales.sold_quantity,0))::numeric(18,6) AS movement_sales_variance,
               CASE
                 WHEN sl.id IS NULL AND COALESCE(orphan_receipt_movement.entry_count,0)>0 THEN 'mismatch'
                 WHEN sl.id IS NULL THEN 'not_received'
                 WHEN abs(COALESCE(sl.quantity_received,0)-COALESCE(h.quantity_net,h.quantity_gross-COALESCE(h.rejected_quantity,0)))>0.000001
                   OR abs(COALESCE(movements.movement_net_quantity,0)-COALESCE(sl.quantity_available,0))>0.000001
                   OR abs(COALESCE(sales.sold_quantity,0)-(COALESCE(sl.quantity_received,0)-COALESCE(sl.quantity_available,0)))>0.000001
                   OR abs(COALESCE(movements.movement_sold_quantity,0)-COALESCE(sales.sold_quantity,0))>0.000001
                   OR COALESCE(sales.ledger_mismatch_count,0)>0
                   OR COALESCE(sales.movement_mismatch_count,0)>0
                   OR COALESCE(orphan_sales_ledger.entry_count,0)>0
                   OR COALESCE(orphan_sales_movement.entry_count,0)>0
                   OR COALESCE(receipt_movement.movement_count,0)<>CASE WHEN sl.id IS NULL THEN 0 ELSE 1 END
                   OR abs(COALESCE(receipt_movement.quantity_delta,0)-COALESCE(sl.quantity_received,0))>0.000001
                   OR COALESCE(orphan_receipt_movement.entry_count,0)>0
                 THEN 'mismatch' ELSE 'balanced'
               END AS reconciliation_status
             FROM harvest_records h
             LEFT JOIN harvest_stock_lots sl ON sl.tenant_id=h.tenant_id
               AND sl.planting_cycle_id=h.planting_cycle_id AND sl.harvest_record_id=h.id
             LEFT JOIN LATERAL (
               SELECT COALESCE(sum(s.quantity),0)::numeric(18,6) AS sold_quantity,
                 count(*)::integer AS sale_count,
                 COALESCE(sum(ledger.ledger_count),0)::integer AS ledger_entry_count,
                 count(*) FILTER (WHERE ledger.ledger_count<>1
                   OR abs(COALESCE(ledger.ledger_amount,0)-s.total_amount)>0.01
                   OR ledger.ledger_currency_count<>1
                   OR ledger.ledger_currency IS DISTINCT FROM s.currency
                   OR ledger.harvest_sale_category_count<>1)::integer AS ledger_mismatch_count,
                 count(*) FILTER (WHERE movement.movement_count<>1
                   OR movement.movement_lot_count<>1
                   OR abs(COALESCE(movement.movement_delta,0)+s.quantity)>0.000001)::integer AS movement_mismatch_count
               FROM harvest_stock_sales s
               LEFT JOIN LATERAL (
                 SELECT count(*)::integer AS ledger_count,
                   COALESCE(sum(e.amount),0)::numeric(18,2) AS ledger_amount,
                   count(DISTINCT e.currency)::integer AS ledger_currency_count,
                   min(e.currency) AS ledger_currency,
                   count(*) FILTER (WHERE e.category='harvest-sale')::integer AS harvest_sale_category_count
                 FROM farm_ledger_entries e
                 WHERE e.tenant_id=s.tenant_id AND e.planting_cycle_id=s.planting_cycle_id
                   AND e.entry_type='revenue' AND e.evidence->>'sourceSaleId'=s.id::text
               ) ledger ON true
               LEFT JOIN LATERAL (
                 SELECT count(*)::integer AS movement_count,
                   count(*) FILTER (WHERE m.stock_lot_id=s.stock_lot_id
                     AND m.planting_cycle_id=s.planting_cycle_id)::integer AS movement_lot_count,
                   COALESCE(sum(m.quantity_delta),0)::numeric(18,6) AS movement_delta
                 FROM harvest_stock_movements m
                 WHERE m.tenant_id=s.tenant_id AND m.source_sale_id=s.id AND m.movement_type='sale'
               ) movement ON true
               WHERE s.tenant_id=h.tenant_id
                 AND s.planting_cycle_id=h.planting_cycle_id AND s.stock_lot_id=sl.id
             ) sales ON true
             LEFT JOIN LATERAL (
               SELECT count(*)::integer AS movement_count,
                 COALESCE(sum(m.quantity_delta),0)::numeric(18,6) AS quantity_delta
               FROM harvest_stock_movements m
               WHERE m.tenant_id=h.tenant_id AND m.planting_cycle_id=h.planting_cycle_id
                 AND m.stock_lot_id=sl.id AND m.movement_type='receipt'
                 AND m.source_harvest_record_id=h.id
             ) receipt_movement ON true
             LEFT JOIN LATERAL (
               SELECT count(*)::integer AS entry_count
               FROM harvest_stock_movements m
               WHERE m.tenant_id=h.tenant_id AND m.planting_cycle_id=h.planting_cycle_id
                 AND m.movement_type='receipt' AND m.source_harvest_record_id=h.id
                 AND (sl.id IS NULL OR m.stock_lot_id<>sl.id)
             ) orphan_receipt_movement ON true
             LEFT JOIN LATERAL (
               SELECT count(*)::integer AS entry_count
               FROM harvest_stock_movements m
               WHERE m.tenant_id=h.tenant_id AND m.planting_cycle_id=h.planting_cycle_id
                 AND m.stock_lot_id=sl.id AND m.movement_type='sale'
                 AND NOT EXISTS (
                   SELECT 1 FROM harvest_stock_sales s
                   WHERE s.tenant_id=m.tenant_id AND s.id=m.source_sale_id
                     AND s.planting_cycle_id=m.planting_cycle_id AND s.stock_lot_id=m.stock_lot_id
                 )
             ) orphan_sales_movement ON true
             LEFT JOIN LATERAL (
               SELECT count(*)::integer AS entry_count
               FROM farm_ledger_entries e
               WHERE e.tenant_id=h.tenant_id AND e.planting_cycle_id=h.planting_cycle_id
                 AND e.harvest_record_id=h.id AND e.entry_type='revenue' AND e.category='harvest-sale'
                 AND e.evidence->>'sourceType'='harvest_stock_sale'
                 AND NOT EXISTS (
                   SELECT 1 FROM harvest_stock_sales s
                   WHERE s.tenant_id=e.tenant_id AND s.planting_cycle_id=e.planting_cycle_id
                     AND s.id::text=e.evidence->>'sourceSaleId'
                 )
             ) orphan_sales_ledger ON true
             LEFT JOIN LATERAL (
               SELECT COALESCE(sum(quantity_delta),0)::numeric(18,6) AS movement_net_quantity,
                 COALESCE(-sum(quantity_delta) FILTER (WHERE movement_type='sale'),0)::numeric(18,6) AS movement_sold_quantity
               FROM harvest_stock_movements m WHERE m.tenant_id=h.tenant_id
                 AND m.planting_cycle_id=h.planting_cycle_id AND m.stock_lot_id=sl.id
             ) movements ON true
             WHERE h.tenant_id=$1 AND h.planting_cycle_id=$2
           ) r) AS harvest_reconciliation
        `,[actor.tenantId,req.params.cycleId]);
      // Financial and inventory aggregates require ledger:read. cycle:read alone
      // is intentionally insufficient for field workers and other operational roles.
      const canReadLedger = roleCan(actor.role, "ledger:read");
      return {body:{data:{plantingCycleId:req.params.cycleId,status:cycle.rows[0].status,
        observations:result.rows[0].observation_count,careTasks:result.rows[0].care_tasks,
        treatments:result.rows[0].treatment_count,harvestByUnit:result.rows[0].harvest_by_unit,
        harvestQualityByGrade:result.rows[0].harvest_quality_by_grade,
        harvestSalesByGrade:canReadLedger?result.rows[0].harvest_sales_by_grade:null,
        harvestReconciliation:canReadLedger?result.rows[0].harvest_reconciliation:null,
        economics:canReadLedger?result.rows[0].economics:null,
        profitabilityByCurrency:canReadLedger?result.rows[0].profitability_by_currency:null,
        costByCategory:canReadLedger?result.rows[0].cost_by_category:null,
        costAttribution:canReadLedger?result.rows[0].cost_attribution:null,
        stockByUnit:canReadLedger?result.rows[0].stock_by_unit:null,
        access:{finance:canReadLedger,inventory:canReadLedger}}}};
    }));

  app.post<{Params:TenantCycleHarvestParams;Body:StockLotBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/stock-lot",
    {schema:{params:tenantCycleHarvestParams,body:{type:"object",required:["clientMutationId"],additionalProperties:false,properties:{
      clientMutationId:uuid,lotCode:{type:"string",minLength:1,maxLength:80},
      receivedAt:{type:"string",format:"date-time"},notes:{type:"string",maxLength:2000}
    }}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"harvest:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body, requestHash=digest({cycleId:req.params.cycleId,harvestId:req.params.harvestId,...b});
      const replay=await client.query(
        "SELECT id,quantity_received AS \"quantityReceived\",quantity_available AS \"quantityAvailable\",quantity_unit AS \"quantityUnit\",status FROM harvest_stock_lots WHERE tenant_id=$1 AND client_mutation_id=$2",
        [actor.tenantId,b.clientMutationId]);
      if(replay.rows[0]){
        const existing=await client.query("SELECT request_hash FROM harvest_stock_lots WHERE tenant_id=$1 AND id=$2",[actor.tenantId,replay.rows[0].id]);
        if(existing.rows[0]?.request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk penerimaan stok berbeda.",409);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      if(!["active","harvested"].includes(cycle.rows[0].status))
        return invalid("CYCLE_NOT_STOCKABLE","Penerimaan stok hanya dapat dilakukan pada siklus aktif atau fase panen.",409);
      const harvest=await client.query(
        `SELECT id,quantity_gross,quantity_net,rejected_quantity,quantity_unit,harvested_at
         FROM harvest_records WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3`,
        [actor.tenantId,req.params.cycleId,req.params.harvestId]);
      if(!harvest.rows[0]) return missing("Catatan panen");
      const prior=await client.query(
        "SELECT id FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2",
        [actor.tenantId,req.params.harvestId]);
      if(prior.rows[0]) return invalid("HARVEST_ALREADY_STOCKED","Catatan panen ini sudah diterima sebagai stok.",409);
      const h=harvest.rows[0];
      const accepted=Number(h.quantity_net??(Number(h.quantity_gross)-Number(h.rejected_quantity??0)));
      if(!Number.isFinite(accepted)||accepted<=0)
        return invalid("NO_ACCEPTED_HARVEST_QUANTITY","Hasil panen tidak memiliki kuantitas bersih yang dapat diterima sebagai stok.",409);
      const inserted=await client.query(
        `INSERT INTO harvest_stock_lots
          (tenant_id,planting_cycle_id,harvest_record_id,lot_code,quantity_unit,quantity_received,quantity_available,
           received_at,notes,client_mutation_id,request_hash,created_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11)
         ON CONFLICT DO NOTHING
         RETURNING id,harvest_record_id AS "harvestRecordId",lot_code AS "lotCode",
           quantity_unit AS "quantityUnit",quantity_received AS "quantityReceived",
           quantity_available AS "quantityAvailable",status,received_at AS "receivedAt"`,
        [actor.tenantId,req.params.cycleId,req.params.harvestId,b.lotCode?.trim()??null,h.quantity_unit,
         accepted,b.receivedAt??h.harvested_at,b.notes??null,b.clientMutationId,requestHash,actor.membershipId]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM harvest_stock_lots WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(existing.rows[0]){
          if(existing.rows[0].request_hash!==requestHash)
            return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk penerimaan stok berbeda.",409);
          return {body:{data:{id:existing.rows[0].id},replayed:true}};
        }
        const stocked=await client.query("SELECT id FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2",[actor.tenantId,req.params.harvestId]);
        if(stocked.rows[0]) return invalid("HARVEST_ALREADY_STOCKED","Catatan panen ini sudah diterima sebagai stok.",409);
        return invalid("STOCK_LOT_CONFLICT","Kode lot stok telah digunakan pada tenant ini.",409);
      }
      const lot=inserted.rows[0];
      await client.query(
        `INSERT INTO harvest_stock_movements
          (tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_harvest_record_id,occurred_at,created_by_membership_id)
         VALUES ($1,$2,$3,'receipt',$4,$5,$6,$7)`,
        [actor.tenantId,req.params.cycleId,lot.id,accepted,req.params.harvestId,b.receivedAt??h.harvested_at,actor.membershipId]);
      await audit(client,actor,"harvest_stock_lot.received","harvest_stock_lot",lot.id,req.id);
      return {statusCode:201,body:{data:lot,replayed:false}};
    }));

  app.get<{Params:TenantCycleParams}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots",
    {schema:{params:tenantCycleParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"harvest:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(
        `SELECT l.id,l.harvest_record_id AS "harvestRecordId",l.lot_code AS "lotCode",
          l.quantity_unit AS "quantityUnit",l.quantity_received AS "quantityReceived",
          l.quantity_available AS "quantityAvailable",l.status,l.received_at AS "receivedAt",
          h.harvested_at AS "harvestedAt",h.grade,h.destination,
          (SELECT count(*)::integer FROM harvest_stock_sales s WHERE s.tenant_id=l.tenant_id AND s.stock_lot_id=l.id) AS "saleCount"
         FROM harvest_stock_lots l
         JOIN harvest_records h ON h.tenant_id=l.tenant_id AND h.planting_cycle_id=l.planting_cycle_id AND h.id=l.harvest_record_id
         WHERE l.tenant_id=$1 AND l.planting_cycle_id=$2
         ORDER BY l.received_at DESC LIMIT 200`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.get<{Params:TenantCycleLotParams}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales",
    {schema:{params:tenantCycleLotParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const lot=await client.query(
        "SELECT id FROM harvest_stock_lots WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      if(!lot.rows[0]) return missing("Lot stok panen");
      const rows=await client.query(
        `SELECT id,quantity,unit_price AS "unitPrice",total_amount AS amount,currency,
          buyer_name AS "buyerName",sold_at AS "soldAt",created_at AS "createdAt"
         FROM harvest_stock_sales
         WHERE tenant_id=$1 AND planting_cycle_id=$2 AND stock_lot_id=$3
         ORDER BY sold_at DESC,created_at DESC LIMIT 200`,
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleLotParams;Body:StockSaleBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stock-lots/:lotId/sales",
    {schema:{params:tenantCycleLotParams,body:{type:"object",required:["clientMutationId","quantity","unitPrice","soldAt"],additionalProperties:false,properties:{
      clientMutationId:uuid,quantity:{type:"number",exclusiveMinimum:0},unitPrice:{type:"number",exclusiveMinimum:0},
      currency:{type:"string",pattern:"^[A-Z]{3}$"},buyerName:{type:"string",minLength:1,maxLength:180},
      soldAt:{type:"string",format:"date-time"},notes:{type:"string",maxLength:2000}
    }}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const b=req.body, requestHash=digest({cycleId:req.params.cycleId,stockLotId:req.params.lotId,...b});
      if(Number((b.quantity*b.unitPrice).toFixed(2))<=0)
        return invalid("SALE_AMOUNT_TOO_SMALL","Nilai penjualan setelah pembulatan harus lebih besar dari nol.");
      const replay=await client.query(
        "SELECT id,stock_lot_id AS \"stockLotId\",quantity,total_amount AS amount,currency,sold_at AS \"soldAt\" FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2",
        [actor.tenantId,b.clientMutationId]);
      if(replay.rows[0]){
        const existing=await client.query("SELECT request_hash FROM harvest_stock_sales WHERE tenant_id=$1 AND id=$2",[actor.tenantId,replay.rows[0].id]);
        if(existing.rows[0]?.request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk penjualan berbeda.",409);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      if(!["active","harvested"].includes(cycle.rows[0].status))
        return invalid("CYCLE_NOT_SELLABLE","Penjualan stok hanya dapat dilakukan pada siklus aktif atau fase panen.",409);
      const lotResult=await client.query(
        `SELECT id,harvest_record_id,quantity_unit,quantity_available,status
         FROM harvest_stock_lots
         WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR UPDATE`,
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      const lot=lotResult.rows[0];
      if(!lot) return missing("Lot stok panen");
      // A concurrent request may have committed the same mutation key while
      // this transaction waited for the stock-lot row lock. Recheck the key
      // before availability/quantity validation so a conflicting payload is
      // reported as an idempotency conflict, never as a stock-state error.
      const lockedReplay=await client.query(
        "SELECT id,request_hash FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2",
        [actor.tenantId,b.clientMutationId]);
      if(lockedReplay.rows[0]){
        if(lockedReplay.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk penjualan berbeda.",409);
        return {body:{data:{id:lockedReplay.rows[0].id},replayed:true}};
      }
      if(lot.status!=="available") return invalid("STOCK_LOT_NOT_AVAILABLE","Lot stok tidak tersedia untuk penjualan.",409);
      if(Number(b.quantity)>Number(lot.quantity_available))
        return invalid("INSUFFICIENT_HARVEST_STOCK","Jumlah penjualan melebihi stok yang tersedia.",409);
      const sale=await client.query(
        `INSERT INTO harvest_stock_sales
          (tenant_id,planting_cycle_id,stock_lot_id,quantity,unit_price,total_amount,currency,buyer_name,notes,sold_at,
           client_mutation_id,request_hash,recorded_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,round($4::numeric*$5::numeric,2),$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
         RETURNING id,stock_lot_id AS "stockLotId",quantity,unit_price AS "unitPrice",
           total_amount AS amount,currency,buyer_name AS "buyerName",sold_at AS "soldAt",created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,lot.id,b.quantity,b.unitPrice,b.currency??"IDR",
         b.buyerName?.trim()??null,b.notes??null,b.soldAt,b.clientMutationId,requestHash,actor.membershipId]);
      if(!sale.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah digunakan untuk penjualan berbeda.",409);
        return {body:{data:{id:existing.rows[0].id},replayed:true}};
      }
      const posted=sale.rows[0];
      const balance=await client.query(
        `UPDATE harvest_stock_lots SET quantity_available=quantity_available-$1,
          status=CASE WHEN quantity_available-$1=0 THEN 'depleted' ELSE status END,updated_at=now()
         WHERE tenant_id=$2 AND planting_cycle_id=$3 AND id=$4
         RETURNING quantity_available AS remaining_quantity`,
        [b.quantity,actor.tenantId,req.params.cycleId,lot.id]);
      await client.query(
        `INSERT INTO harvest_stock_movements
          (tenant_id,planting_cycle_id,stock_lot_id,movement_type,quantity_delta,source_sale_id,occurred_at,created_by_membership_id)
         VALUES ($1,$2,$3,'sale',-($4::numeric),$5,$6,$7)`,
        [actor.tenantId,req.params.cycleId,lot.id,b.quantity,posted.id,b.soldAt,actor.membershipId]);
      const ledger=await client.query(
        `INSERT INTO farm_ledger_entries
          (tenant_id,planting_cycle_id,entry_type,category,description,amount,currency,occurred_at,
           harvest_record_id,recorded_by_membership_id,evidence,client_mutation_id,request_hash)
         VALUES ($1,$2,'revenue','harvest-sale',$3,$4,$5,$6,$7,$8,
           jsonb_build_object('sourceType','harvest_stock_sale','sourceSaleId',$9::text),
           md5($9::text || ':ledger')::uuid,$10)
         RETURNING id`,
        [actor.tenantId,req.params.cycleId,
         b.buyerName?"Penjualan hasil panen kepada "+b.buyerName.trim():"Penjualan stok hasil panen",
         posted.amount,posted.currency,b.soldAt,lot.harvest_record_id,actor.membershipId,posted.id,
         digest({saleId:posted.id,amount:posted.amount,currency:posted.currency})]);
      await audit(client,actor,"harvest_stock_sale.created","harvest_stock_sale",posted.id,req.id);
      await audit(client,actor,"farm_ledger_entry.created","farm_ledger_entry",ledger.rows[0].id,req.id);
      return {statusCode:201,body:{data:{...posted,quantityUnit:lot.quantity_unit,remainingQuantity:Number(balance.rows[0].remaining_quantity)},replayed:false}};
    }));

}
