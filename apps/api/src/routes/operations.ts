import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantCycleParams = { tenantId: string; cycleId: string };
type TenantTaskParams = { tenantId: string; taskId: string };
type TenantHarvestParams = TenantCycleParams & { harvestId: string };
type TenantSalesParams = TenantCycleParams & { orderId: string };
type TenantInventoryParams = TenantCycleParams & { lotId: string };
type InventoryMovementBody = { clientMutationId:string; movementType:"adjustment_in"|"adjustment_out"|"waste"; quantity:string; occurredAt:string; notes:string };
type InventoryStocktakeBody = { clientMutationId:string; countedQuantity:string; countedAt:string; notes:string };
type SalesOrderBody = { clientMutationId:string; soldAt:string; currency?:string; customerName?:string; items:Array<{inventoryLotId:string;quantity:string;unitPrice:string}> };
type SalesPaymentBody = { clientMutationId:string; paidAt:string; amount:string; paymentMethod:"cash"|"bank_transfer"|"e_wallet"|"other"; referenceNumber?:string; notes?:string };
type InventoryReceiptBody = { clientMutationId: string };
type CareTaskBody = {
  clientMutationId: string; taskType: string; title: string; description?: string;
  priority?: string; scheduledFor?: string; dueAt?: string;
  assignedMembershipId?: string; sourceObservationId?: string; plantHealthCaseId?: string;
};
type AssignmentBody = { assignedMembershipId: string | null };
type CompletionBody = { completionSummary?: string };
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
type LedgerBody = {
  clientMutationId: string; entryType: "cost" | "revenue"; category: string;
  description?: string; amount: number; currency?: string; occurredAt: string;
  careTaskId?: string; treatmentRecordId?: string; harvestRecordId?: string;
  evidence?: Record<string, unknown>;
};

const uuid = { type: "string", format: "uuid" };
const tenantCycleParams = { type: "object", required: ["tenantId","cycleId"], additionalProperties: false, properties: { tenantId: uuid, cycleId: uuid } };
const tenantTaskParams = { type: "object", required: ["tenantId","taskId"], additionalProperties: false, properties: { tenantId: uuid, taskId: uuid } };
const tenantHarvestParams = { type: "object", required: ["tenantId","cycleId","harvestId"], additionalProperties: false, properties: { tenantId: uuid, cycleId: uuid, harvestId: uuid } };
const tenantSalesParams = { type:"object",required:["tenantId","cycleId","orderId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,orderId:uuid} };
const tenantInventoryParams = { type:"object",required:["tenantId","cycleId","lotId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,lotId:uuid} };
const decimalQuantity = { type:"string",pattern:"^(?=.*[1-9])(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,6})?$" };
const decimalMoney = { type:"string",pattern:"^(?=.*[1-9])(?:0|[1-9][0-9]{0,15})(?:\\.[0-9]{1,2})?$" };
const salesOrderSchema = { body:{type:"object",required:["clientMutationId","soldAt","items"],additionalProperties:false,properties:{
  clientMutationId:uuid,soldAt:{type:"string",format:"date-time"},currency:{type:"string",pattern:"^[A-Z]{3}$"},
  customerName:{type:"string",minLength:1,maxLength:180},items:{type:"array",minItems:1,maxItems:100,items:{type:"object",
    required:["inventoryLotId","quantity","unitPrice"],additionalProperties:false,properties:{inventoryLotId:uuid,quantity:decimalQuantity,unitPrice:decimalMoney}}}
}}};
const salesPaymentSchema = { body:{type:"object",required:["clientMutationId","paidAt","amount","paymentMethod"],additionalProperties:false,properties:{
  clientMutationId:uuid,paidAt:{type:"string",format:"date-time"},amount:decimalMoney,
  paymentMethod:{type:"string",enum:["cash","bank_transfer","e_wallet","other"]},
  referenceNumber:{type:"string",maxLength:180},notes:{type:"string",maxLength:1000}
}}};
const inventoryReceiptSchema = { body: { type: "object", required: ["clientMutationId"], additionalProperties: false, properties: { clientMutationId: uuid } } };
const inventoryMovementSchema = { body:{type:"object",required:["clientMutationId","movementType","quantity","occurredAt","notes"],additionalProperties:false,properties:{
 clientMutationId:uuid,movementType:{type:"string",enum:["adjustment_in","adjustment_out","waste"]},quantity:decimalQuantity,
 occurredAt:{type:"string",format:"date-time"},notes:{type:"string",minLength:5,maxLength:1000}
}}};
const inventoryStocktakeSchema = { body:{type:"object",required:["clientMutationId","countedQuantity","countedAt","notes"],additionalProperties:false,properties:{
 clientMutationId:uuid,countedQuantity:{type:"string",pattern:"^(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,6})?$"},
 countedAt:{type:"string",format:"date-time"},notes:{type:"string",minLength:5,maxLength:1000}
}}};
const missing = (resource: string): TenantResult => ({ statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: resource + " tidak ditemukan." } } });
const invalid = (code: string, message: string, statusCode = 400): TenantResult => ({ statusCode, body: { error: { code, message } } });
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
const stableUuid = (value: string) => { const raw=createHash("sha256").update(value).digest("hex").slice(0,32); const variant=((parseInt(raw.slice(16,17),16)&3)|8).toString(16); const hex=raw.slice(0,12)+"5"+raw.slice(13,16)+variant+raw.slice(17); return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20); };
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
      if(!["planned","active"].includes(cycle.rows[0].status)) return invalid("CYCLE_CLOSED","Tugas baru hanya dapat dibuat pada siklus yang belum ditutup.",409);
      const b=req.body;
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
      const hash=digest({cycleId:req.params.cycleId,...b});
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
      const result=await client.query("SELECT id,status,assigned_membership_id AS assignee FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.taskId]);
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
    {schema:{params:tenantTaskParams,body:{type:"object",additionalProperties:false,properties:{completionSummary:{type:"string",maxLength:4000}}}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:complete",async(client,actor)=>{
      const result=await client.query("SELECT id,status,assigned_membership_id AS assignee FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.taskId]);
      const task=result.rows[0]; if(!task) return missing("Tugas perawatan");
      if(actor.role==="field_worker"&&task.assignee!==actor.membershipId) return invalid("TASK_NOT_ASSIGNED_TO_ACTOR","Petugas hanya dapat menyelesaikan tugas yang ditugaskan kepadanya.",403);
      if(!["assigned","in_progress"].includes(task.status)) return invalid("INVALID_TASK_TRANSITION","Hanya tugas yang ditugaskan atau sedang dikerjakan yang dapat diselesaikan.",409);
      const updated=await client.query(`UPDATE care_tasks SET status='completed',completion_summary=$1,completed_at=clock_timestamp(),
        completed_by_membership_id=$2,updated_at=clock_timestamp() WHERE tenant_id=$3 AND id=$4
        RETURNING id,status,completion_summary AS "completionSummary",completed_at AS "completedAt"`,
        [req.body.completionSummary??null,actor.membershipId,actor.tenantId,task.id]);
      await client.query(`INSERT INTO care_task_activities
        (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
        SELECT $1,planting_cycle_id,id,'completed',$2,'completed',$3 FROM care_tasks WHERE tenant_id=$1 AND id=$4`,
        [actor.tenantId,task.status,actor.membershipId,task.id]);
      await audit(client,actor,"care_task.completed","care_task",task.id,req.id);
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
      if(cycle.rows[0].status!=="active") return invalid("CYCLE_NOT_ACTIVE","Perlakuan hanya dapat dicatat pada siklus aktif.",409);
      const b=req.body;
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
      if(!["active","harvested"].includes(cycle.rows[0].status)) return invalid("CYCLE_NOT_HARVESTABLE","Panen hanya dapat dicatat pada siklus aktif atau telah memasuki fase panen.",409);
      const b=req.body;
      if(b.quantityNet!==undefined&&b.quantityNet>b.quantityGross) return invalid("INVALID_HARVEST_QUANTITY","Berat bersih tidak boleh melebihi berat kotor.");
      if(b.rejectedQuantity!==undefined&&b.rejectedQuantity>b.quantityGross) return invalid("INVALID_REJECTED_QUANTITY","Jumlah hasil ditolak tidak boleh melebihi berat kotor.");
      if(b.quantityNet!==undefined&&b.rejectedQuantity!==undefined&&b.quantityNet+b.rejectedQuantity>b.quantityGross)
        return invalid("HARVEST_QUANTITY_BREAKDOWN_EXCEEDS_GROSS","Berat bersih dan jumlah ditolak tidak boleh melebihi berat kotor.");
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

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT l.id,l.harvest_record_id AS "harvestRecordId",
        l.received_quantity AS "receivedQuantity",l.quantity_unit AS "quantityUnit",
        l.received_at AS "receivedAt",l.created_at AS "createdAt",
        COALESCE(sum(CASE WHEN m.movement_type IN ('receipt','adjustment_in')
          THEN m.quantity ELSE -m.quantity END),0)::numeric(18,6) AS "availableQuantity"
        FROM inventory_lots l
        LEFT JOIN inventory_movements m ON m.tenant_id=l.tenant_id AND m.inventory_lot_id=l.id
        WHERE l.tenant_id=$1 AND l.planting_cycle_id=$2
        GROUP BY l.id ORDER BY l.received_at DESC,l.created_at DESC LIMIT 500`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.get<{Params:TenantInventoryParams}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/stocktakes",
    {schema:{params:tenantInventoryParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT s.id,s.counted_quantity AS "countedQuantity",
        s.expected_quantity AS "expectedQuantity",s.variance_quantity AS "varianceQuantity",
        s.quantity_unit AS "quantityUnit",s.counted_at AS "countedAt",s.notes,
        s.adjustment_movement_id AS "adjustmentMovementId",s.created_at AS "createdAt"
        FROM inventory_stocktakes s
        JOIN inventory_lots l ON l.tenant_id=s.tenant_id AND l.planting_cycle_id=s.planting_cycle_id AND l.id=s.inventory_lot_id
        WHERE s.tenant_id=$1 AND s.planting_cycle_id=$2 AND s.inventory_lot_id=$3
        ORDER BY s.counted_at DESC,s.created_at DESC LIMIT 100`,
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      if(!rows.rows.length){
        const lot=await client.query("SELECT id FROM inventory_lots WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
          [actor.tenantId,req.params.cycleId,req.params.lotId]);
        if(!lot.rows[0]) return missing("Lot persediaan");
      }
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantInventoryParams;Body:InventoryStocktakeBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/stocktakes",
    {schema:{params:tenantInventoryParams,...inventoryStocktakeSchema}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      if(!["active","harvested"].includes(cycle.rows[0].status))
        return invalid("CYCLE_NOT_INVENTORY_ELIGIBLE","Stock opname hanya dapat dilakukan pada siklus aktif atau panen.",409);
      const b=req.body;
      if(b.notes.trim().length<5) return invalid("STOCKTAKE_NOTE_REQUIRED","Catatan stock opname minimal 5 karakter.");
      const requestHash=digest({cycleId:req.params.cycleId,lotId:req.params.lotId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text,0))",
        [actor.tenantId,b.clientMutationId]);
      const prior=await client.query(`SELECT id,request_hash,counted_quantity AS "countedQuantity",
        expected_quantity AS "expectedQuantity",variance_quantity AS "varianceQuantity",
        quantity_unit AS "quantityUnit",adjustment_movement_id AS "adjustmentMovementId"
        FROM inventory_stocktakes WHERE tenant_id=$1 AND client_mutation_id=$2`,
        [actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk stock opname berbeda.",409);
        return {body:{data:prior.rows[0],replayed:true}};
      }
      const inserted=await client.query(`INSERT INTO inventory_stocktakes
        (tenant_id,planting_cycle_id,inventory_lot_id,counted_quantity,counted_at,notes,
         recorded_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,counted_quantity AS "countedQuantity",expected_quantity AS "expectedQuantity",
          variance_quantity AS "varianceQuantity",quantity_unit AS "quantityUnit",
          counted_at AS "countedAt",notes,adjustment_movement_id AS "adjustmentMovementId"`,
        [actor.tenantId,req.params.cycleId,req.params.lotId,b.countedQuantity,b.countedAt,b.notes.trim(),
         actor.membershipId,b.clientMutationId,requestHash]);
      if(!inserted.rows[0]){
        const old=await client.query(`SELECT id,request_hash,counted_quantity AS "countedQuantity",
          expected_quantity AS "expectedQuantity",variance_quantity AS "varianceQuantity",
          quantity_unit AS "quantityUnit",adjustment_movement_id AS "adjustmentMovementId"
          FROM inventory_stocktakes WHERE tenant_id=$1 AND client_mutation_id=$2`,
          [actor.tenantId,b.clientMutationId]);
        if(!old.rows[0]||old.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk stock opname berbeda.",409);
        return {body:{data:old.rows[0],replayed:true}};
      }
      await audit(client,actor,"inventory.stocktake","inventory_lot",req.params.lotId,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    }));

  app.get<{Params:TenantInventoryParams}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/movements",
    {schema:{params:tenantInventoryParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const lot=await client.query("SELECT id FROM inventory_lots WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      if(!lot.rows[0]) return missing("Lot persediaan");
      const rows=await client.query(`SELECT id,movement_type AS "movementType",quantity,quantity_unit AS "quantityUnit",
        occurred_at AS "occurredAt",reference_type AS "referenceType",notes,created_at AS "createdAt"
        FROM inventory_movements WHERE tenant_id=$1 AND planting_cycle_id=$2 AND inventory_lot_id=$3
        ORDER BY occurred_at DESC,created_at DESC LIMIT 300`,
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantInventoryParams;Body:InventoryMovementBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/inventory/:lotId/movements",
    {schema:{params:tenantInventoryParams,...inventoryMovementSchema}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      if(!["active","harvested"].includes(cycle.rows[0].status))
        return invalid("CYCLE_NOT_INVENTORY_ELIGIBLE","Koreksi stok hanya dapat dilakukan pada siklus aktif atau panen.",409);
      const b=req.body;
      if(b.notes.trim().length<5) return invalid("INVENTORY_NOTE_REQUIRED","Alasan koreksi atau susut minimal 5 karakter.");
      const requestHash=digest({cycleId:req.params.cycleId,lotId:req.params.lotId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text,0))",
        [actor.tenantId,b.clientMutationId]);
      const prior=await client.query("SELECT id,request_hash FROM inventory_movements WHERE tenant_id=$1 AND client_mutation_id=$2",
        [actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk mutasi persediaan berbeda.",409);
        return {body:{data:{id:prior.rows[0].id},replayed:true}};
      }
      const lot=await client.query("SELECT id,quantity_unit AS \"quantityUnit\" FROM inventory_lots WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      if(!lot.rows[0]) return missing("Lot persediaan");
      const referenceType=b.movementType==="waste"?"waste":"manual_adjustment";
      const inserted=await client.query(`INSERT INTO inventory_movements
        (tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
         reference_type,notes,recorded_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,movement_type AS "movementType",quantity,quantity_unit AS "quantityUnit",
          occurred_at AS "occurredAt",notes`,
        [actor.tenantId,req.params.cycleId,req.params.lotId,b.movementType,b.quantity,lot.rows[0].quantityUnit,
         b.occurredAt,referenceType,b.notes.trim(),actor.membershipId,b.clientMutationId,requestHash]);
      if(!inserted.rows[0]){
        const old=await client.query("SELECT id,request_hash FROM inventory_movements WHERE tenant_id=$1 AND client_mutation_id=$2",
          [actor.tenantId,b.clientMutationId]);
        if(!old.rows[0]||old.rows[0].request_hash!==requestHash)
          return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk mutasi persediaan berbeda.",409);
        return {body:{data:{id:old.rows[0].id},replayed:true}};
      }
      const balance=await client.query(`SELECT COALESCE(sum(CASE WHEN movement_type IN ('receipt','adjustment_in')
        THEN quantity ELSE -quantity END),0)::numeric(18,6) AS "availableQuantity"
        FROM inventory_movements WHERE tenant_id=$1 AND planting_cycle_id=$2 AND inventory_lot_id=$3`,
        [actor.tenantId,req.params.cycleId,req.params.lotId]);
      await audit(client,actor,"inventory."+b.movementType,"inventory_lot",req.params.lotId,req.id);
      return {statusCode:201,body:{data:{...inserted.rows[0],availableQuantity:balance.rows[0].availableQuantity},replayed:false}};
    }));

  app.post<{Params:TenantHarvestParams;Body:InventoryReceiptBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/harvests/:harvestId/inventory-receipt",
    {schema:{params:tenantHarvestParams,...inventoryReceiptSchema}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"inventory:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      if(!["active","harvested"].includes(cycle.rows[0].status))
        return invalid("CYCLE_NOT_INVENTORY_ELIGIBLE","Persediaan hanya dapat menerima hasil dari siklus aktif atau panen.",409);
      const harvest=await client.query(`SELECT id,quantity_net AS "quantityNet",quantity_unit AS "quantityUnit",
        harvested_at AS "harvestedAt" FROM harvest_records
        WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3`,
        [actor.tenantId,req.params.cycleId,req.params.harvestId]);
      if(!harvest.rows[0]) return missing("Catatan panen");
      const source=harvest.rows[0];
      if(source.quantityNet===null)
        return invalid("HARVEST_NET_QUANTITY_REQUIRED","Catat berat bersih hasil sortasi sebelum memasukkannya ke persediaan.",409);
      const receivedQuantity=Number(source.quantityNet);
      if(!Number.isFinite(receivedQuantity)||receivedQuantity<=0)
        return invalid("HARVEST_NET_QUANTITY_NOT_STOCKABLE","Jumlah bersih harus lebih besar dari nol untuk menjadi persediaan.",409);
      const requestHash=digest({cycleId:req.params.cycleId,harvestId:req.params.harvestId});
      const inserted=await client.query(`INSERT INTO inventory_lots
        (tenant_id,planting_cycle_id,harvest_record_id,received_quantity,quantity_unit,received_at,
         created_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT DO NOTHING
        RETURNING id,harvest_record_id AS "harvestRecordId",received_quantity AS "receivedQuantity",
          quantity_unit AS "quantityUnit",received_at AS "receivedAt",created_at AS "createdAt"`,
        [actor.tenantId,req.params.cycleId,req.params.harvestId,source.quantityNet,source.quantityUnit,
         source.harvestedAt,actor.membershipId,req.body.clientMutationId,requestHash]);
      if(!inserted.rows[0]){
        const existing=await client.query(`SELECT id,harvest_record_id AS "harvestRecordId",request_hash
          FROM inventory_lots WHERE tenant_id=$1 AND
          (client_mutation_id=$2 OR harvest_record_id=$3)`,
          [actor.tenantId,req.body.clientMutationId,req.params.harvestId]);
        if(!existing.rows[0]||existing.rows[0].request_hash!==requestHash)
          return invalid("INVENTORY_RECEIPT_CONFLICT","Panen sudah masuk persediaan atau kunci idempotensi digunakan untuk transaksi berbeda.",409);
        return {body:{data:{id:existing.rows[0].id,harvestRecordId:existing.rows[0].harvestRecordId},replayed:true}};
      }
      const lot=inserted.rows[0];
      await client.query(`INSERT INTO inventory_movements
        (tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
         reference_type,reference_id,recorded_by_membership_id,client_mutation_id)
        VALUES ($1,$2,$3,'receipt',$4,$5,$6,'harvest',$7,$8,$9)`,
        [actor.tenantId,req.params.cycleId,lot.id,lot.receivedQuantity,lot.quantityUnit,
         lot.receivedAt,req.params.harvestId,actor.membershipId,req.body.clientMutationId]);
      await audit(client,actor,"inventory.harvest_received","inventory_lot",lot.id,req.id);
      return {statusCode:201,body:{data:{...lot,availableQuantity:lot.receivedQuantity},replayed:false}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,entry_type AS "entryType",category,description,amount,currency,
        occurred_at AS "occurredAt",care_task_id AS "careTaskId",treatment_record_id AS "treatmentRecordId",
        harvest_record_id AS "harvestRecordId",sales_order_id AS "salesOrderId",evidence,created_at AS "createdAt"
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY occurred_at DESC LIMIT 500`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:LedgerBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/ledger",
    {schema:{params:tenantCycleParams,...ledgerSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      if(!["active","harvested","failed"].includes(cycle.rows[0].status)) return invalid("CYCLE_NOT_ACCOUNTABLE","Pencatatan ekonomi belum tersedia untuk siklus yang belum berjalan.",409);
      const b=req.body;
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
      // Keep all financial arithmetic in PostgreSQL NUMERIC. Converting
      // ledger totals to JavaScript Number can silently lose cents at scale.
      // Currency remains a grouping key; never aggregate across currencies.
      const rows=await client.query(`SELECT currency,
        COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS total_cost,
        COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS total_revenue,
        (COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)
          - COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0))::numeric(18,2) AS net,
        CASE WHEN COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)>0
          THEN round((
            (COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)
              - COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0))
            / sum(amount) FILTER (WHERE entry_type='revenue')
          )*100,2)
          ELSE NULL END AS net_margin_percent,
        count(*) FILTER (WHERE entry_type='cost')::integer AS cost_entry_count,
        count(*) FILTER (WHERE entry_type='revenue')::integer AS revenue_entry_count,
        count(*)::integer AS entry_count
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 GROUP BY currency ORDER BY currency`,
        [actor.tenantId,req.params.cycleId]);
      const categoryRows=await client.query(`SELECT currency,entry_type AS "entryType",category,
        sum(amount) AS total_amount,count(*)::integer AS entry_count
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2
        GROUP BY currency,entry_type,category ORDER BY currency,entry_type,sum(amount) DESC,category`,
        [actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows.map(row=>{
        return {
          currency:row.currency,totalCost:row.total_cost,totalRevenue:row.total_revenue,
          net:row.net,
          netMarginPercent:row.net_margin_percent===null?null:Number(row.net_margin_percent),
          costEntryCount:row.cost_entry_count,revenueEntryCount:row.revenue_entry_count,
          entryCount:row.entry_count,
          categoryBreakdown:categoryRows.rows.filter(item=>item.currency===row.currency).map(item=>({
            entryType:item.entryType,category:item.category,totalAmount:item.total_amount,entryCount:item.entry_count
          }))
        };
      })}};
    }));

  app.get<{Params:TenantCycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales",
    {schema:{params:tenantCycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sales:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT o.id,o.customer_name AS "customerName",o.currency,o.sold_at AS "soldAt",o.status,
        COALESCE(i.total_amount,0)::numeric(18,2) AS "totalAmount",COALESCE(p.paid_amount,0)::numeric(18,2) AS "paidAmount",
        (COALESCE(i.total_amount,0)-COALESCE(p.paid_amount,0))::numeric(18,2) AS "outstandingAmount"
        FROM sales_orders o
        LEFT JOIN LATERAL (SELECT sum(line_total) total_amount FROM sales_order_items WHERE tenant_id=o.tenant_id AND sales_order_id=o.id) i ON true
        LEFT JOIN LATERAL (SELECT sum(amount) paid_amount FROM sales_payments WHERE tenant_id=o.tenant_id AND sales_order_id=o.id) p ON true
        WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2 ORDER BY o.sold_at DESC LIMIT 300`,[actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantCycleParams;Body:SalesOrderBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales",
    {schema:{params:tenantCycleParams,...salesOrderSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sales:write",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId); if(!cycle.rows[0]) return missing("Siklus tanam");
      if(!["active","harvested"].includes(cycle.rows[0].status)) return invalid("CYCLE_NOT_SELLABLE","Penjualan hanya dapat dibuat pada siklus aktif atau panen.",409);
      const b=req.body, lotIds=b.items.map(x=>x.inventoryLotId);
      if(new Set(lotIds).size!==lotIds.length) return invalid("DUPLICATE_INVENTORY_LOT","Satu lot hanya boleh muncul sekali dalam pesanan.");
      const requestHash=digest({cycleId:req.params.cycleId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text,0))",[actor.tenantId,b.clientMutationId]);
      const prior=await client.query("SELECT id,request_hash FROM sales_orders WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk pesanan berbeda.",409);
        const total=await client.query("SELECT sum(line_total)::numeric(18,2) AS amount FROM sales_order_items WHERE tenant_id=$1 AND sales_order_id=$2",[actor.tenantId,prior.rows[0].id]);
        return {body:{data:{id:prior.rows[0].id,totalAmount:total.rows[0].amount},replayed:true}};
      }
      // Lock inventory lots in deterministic order, then calculate balances
      // after the locks are held. The database trigger rechecks each deduction.
      const lots=await client.query(`SELECT id,quantity_unit AS "quantityUnit" FROM inventory_lots
        WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=ANY($3::uuid[])
        ORDER BY id`,[actor.tenantId,req.params.cycleId,lotIds]);
      if(lots.rows.length!==b.items.length) return invalid("INVALID_INVENTORY_ALLOCATION","Lot tidak ditemukan pada tenant dan siklus ini.",404);
      const lotMap=new Map(lots.rows.map(x=>[x.id,x]));
      for(const item of b.items){
        const balance=await client.query(`SELECT COALESCE(sum(CASE WHEN movement_type IN ('receipt','adjustment_in')
          THEN quantity ELSE -quantity END),0)::numeric(18,6) AS available
          FROM inventory_movements WHERE tenant_id=$1 AND inventory_lot_id=$2`,[actor.tenantId,item.inventoryLotId]);
        const check=await client.query("SELECT $1::numeric(18,6) <= $2::numeric(18,6) AS ok",[item.quantity,balance.rows[0].available]);
        if(!check.rows[0].ok) return invalid("INSUFFICIENT_INVENTORY","Kuantitas melebihi stok tersedia.",409);
      }
      const created=await client.query(`INSERT INTO sales_orders
        (tenant_id,planting_cycle_id,customer_name,currency,sold_at,recorded_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,currency,sold_at AS "soldAt"`,
        [actor.tenantId,req.params.cycleId,b.customerName??null,b.currency??"IDR",b.soldAt,actor.membershipId,b.clientMutationId,requestHash]);
      if(!created.rows[0]){
        const old=await client.query("SELECT id,request_hash FROM sales_orders WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!old.rows[0]||old.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk pesanan berbeda.",409);
        const total=await client.query("SELECT sum(line_total)::numeric(18,2) AS amount FROM sales_order_items WHERE tenant_id=$1 AND sales_order_id=$2",[actor.tenantId,old.rows[0].id]);
        return {body:{data:{id:old.rows[0].id,totalAmount:total.rows[0].amount},replayed:true}};
      }
      const order=created.rows[0];
      for(const item of b.items){
        const lot=lotMap.get(item.inventoryLotId)!;
        const line=await client.query(`INSERT INTO sales_order_items
          (tenant_id,planting_cycle_id,sales_order_id,inventory_lot_id,quantity,quantity_unit,unit_price)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [actor.tenantId,req.params.cycleId,order.id,item.inventoryLotId,item.quantity,lot.quantityUnit,item.unitPrice]);
        await client.query(`INSERT INTO inventory_movements
          (tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
           reference_type,reference_id,recorded_by_membership_id,client_mutation_id,sales_order_id,sales_order_item_id)
          VALUES ($1,$2,$3,'sale',$4,$5,$6,'sale',$7,$8,$9,$7,$10)`,
          [actor.tenantId,req.params.cycleId,item.inventoryLotId,item.quantity,lot.quantityUnit,b.soldAt,order.id,actor.membershipId,
           stableUuid("sales-stock:"+order.id+":"+item.inventoryLotId),line.rows[0].id]);
      }
      const total=await client.query("SELECT sum(line_total)::numeric(18,2) AS amount FROM sales_order_items WHERE tenant_id=$1 AND sales_order_id=$2",[actor.tenantId,order.id]);
      await client.query(`INSERT INTO farm_ledger_entries
        (tenant_id,planting_cycle_id,entry_type,category,description,amount,currency,occurred_at,sales_order_id,recorded_by_membership_id,evidence,client_mutation_id,request_hash)
        VALUES ($1,$2,'revenue','sales',$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
        [actor.tenantId,req.params.cycleId,b.customerName?("Penjualan kepada "+b.customerName):"Penjualan hasil panen",
         total.rows[0].amount,order.currency,order.soldAt,order.id,actor.membershipId,JSON.stringify({source:"sales_order"}),b.clientMutationId,requestHash]);
      await audit(client,actor,"sales_order.confirmed","sales_order",order.id,req.id);
      return {statusCode:201,body:{data:{id:order.id,currency:order.currency,soldAt:order.soldAt,totalAmount:total.rows[0].amount},replayed:false}};
    }));

  app.get<{Params:TenantSalesParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/traceability",
    {schema:{params:tenantSalesParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sales:read",async(client,actor)=>{
      const cycle=await cycleState(client,actor.tenantId,req.params.cycleId);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const order=await client.query(`SELECT o.id,o.customer_name AS "customerName",o.currency,o.sold_at AS "soldAt",o.status,
        COALESCE(sum(i.line_total),0)::numeric(18,2) AS "totalAmount"
        FROM sales_orders o
        LEFT JOIN sales_order_items i ON i.tenant_id=o.tenant_id AND i.planting_cycle_id=o.planting_cycle_id AND i.sales_order_id=o.id
        WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2 AND o.id=$3
        GROUP BY o.id`,[actor.tenantId,req.params.cycleId,req.params.orderId]);
      if(!order.rows[0]) return missing("Pesanan penjualan");
      const items=await client.query(`SELECT i.id AS "salesOrderItemId",i.inventory_lot_id AS "inventoryLotId",
        i.quantity,i.quantity_unit AS "quantityUnit",i.unit_price AS "unitPrice",i.line_total AS "lineTotal",
        h.id AS "harvestRecordId",h.harvested_at AS "harvestedAt",h.quantity_gross AS "harvestGross",
        h.quantity_net AS "harvestNet",h.rejected_quantity AS "rejectedQuantity",h.grade,h.quality_notes AS "qualityNotes",
        h.destination,l.received_quantity AS "receivedQuantity",l.received_at AS "inventoryReceivedAt",
        COALESCE(m.movement_count,0)::integer AS "saleMovementCount",
        m.sale_movement_id AS "saleMovementId",m.sale_occurred_at AS "stockDeductedAt"
        FROM sales_order_items i
        JOIN inventory_lots l ON l.tenant_id=i.tenant_id AND l.planting_cycle_id=i.planting_cycle_id AND l.id=i.inventory_lot_id
        JOIN harvest_records h ON h.tenant_id=l.tenant_id AND h.planting_cycle_id=l.planting_cycle_id AND h.id=l.harvest_record_id
        LEFT JOIN LATERAL (
          SELECT count(*) AS movement_count,min(id::text)::uuid AS sale_movement_id,min(occurred_at) AS sale_occurred_at
          FROM inventory_movements
          WHERE tenant_id=i.tenant_id AND planting_cycle_id=i.planting_cycle_id
            AND sales_order_id=i.sales_order_id AND sales_order_item_id=i.id AND movement_type='sale'
        ) m ON true
        WHERE i.tenant_id=$1 AND i.planting_cycle_id=$2 AND i.sales_order_id=$3
        ORDER BY h.harvested_at,i.id`,[actor.tenantId,req.params.cycleId,req.params.orderId]);
      const payments=await client.query(`SELECT id,amount,currency,paid_at AS "paidAt",payment_method AS "paymentMethod",
        reference_number AS "referenceNumber",notes
        FROM sales_payments WHERE tenant_id=$1 AND planting_cycle_id=$2 AND sales_order_id=$3
        ORDER BY paid_at,id`,[actor.tenantId,req.params.cycleId,req.params.orderId]);
      const ledger=await client.query(`SELECT id,entry_type AS "entryType",category,amount,currency,
        occurred_at AS "occurredAt",description
        FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 AND sales_order_id=$3
        ORDER BY occurred_at,id`,[actor.tenantId,req.params.cycleId,req.params.orderId]);
      return {body:{data:{order:order.rows[0],items:items.rows,payments:payments.rows,ledgerEntries:ledger.rows}}};
    }));

  app.get<{Params:TenantSalesParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/payments",
    {schema:{params:tenantSalesParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sales:read",async(client,actor)=>{
      const order=await client.query("SELECT id FROM sales_orders WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,req.params.orderId]);
      if(!order.rows[0]) return missing("Pesanan penjualan");
      const rows=await client.query(`SELECT id,amount,currency,paid_at AS "paidAt",payment_method AS "paymentMethod",reference_number AS "referenceNumber",notes
        FROM sales_payments WHERE tenant_id=$1 AND planting_cycle_id=$2 AND sales_order_id=$3 ORDER BY paid_at,id`,
        [actor.tenantId,req.params.cycleId,req.params.orderId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantSalesParams;Body:SalesPaymentBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/sales/:orderId/payments",
    {schema:{params:tenantSalesParams,...salesPaymentSchema}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sales:write",async(client,actor)=>{
      const b=req.body, requestHash=digest({cycleId:req.params.cycleId,orderId:req.params.orderId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[actor.tenantId+":"+b.clientMutationId]);
      const prior=await client.query("SELECT id,request_hash FROM sales_payments WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(prior.rows[0]){
        if(prior.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk pembayaran berbeda.",409);
        return {body:{data:{id:prior.rows[0].id},replayed:true}};
      }
      const order=await client.query("SELECT id,currency FROM sales_orders WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
        [actor.tenantId,req.params.cycleId,req.params.orderId]);
      if(!order.rows[0]) return missing("Pesanan penjualan");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || ':' || $2::uuid::text,0))",[actor.tenantId,req.params.orderId]);
      const balance=await client.query(`SELECT
        COALESCE((SELECT sum(line_total) FROM sales_order_items WHERE tenant_id=$1 AND sales_order_id=$2),0)
        - COALESCE((SELECT sum(amount) FROM sales_payments WHERE tenant_id=$1 AND sales_order_id=$2),0) AS outstanding`,
        [actor.tenantId,req.params.orderId]);
      const withinBalance=await client.query("SELECT $1::numeric(18,2) <= $2::numeric(18,2) AS ok",[b.amount,balance.rows[0].outstanding]);
      if(!withinBalance.rows[0].ok) return invalid("PAYMENT_EXCEEDS_RECEIVABLE","Pembayaran melebihi sisa piutang pesanan.",409);
      const saved=await client.query(`INSERT INTO sales_payments
        (tenant_id,planting_cycle_id,sales_order_id,amount,currency,paid_at,payment_method,reference_number,notes,recorded_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,amount,currency,paid_at AS "paidAt",payment_method AS "paymentMethod"`,
        [actor.tenantId,req.params.cycleId,req.params.orderId,b.amount,order.rows[0].currency,b.paidAt,b.paymentMethod,b.referenceNumber??null,b.notes??null,actor.membershipId,b.clientMutationId,requestHash]);
      if(!saved.rows[0]){
        const old=await client.query("SELECT id,request_hash FROM sales_payments WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!old.rows[0]||old.rows[0].request_hash!==requestHash) return invalid("IDEMPOTENCY_KEY_REUSED","Kunci idempotensi digunakan untuk pembayaran berbeda.",409);
        return {body:{data:{id:old.rows[0].id},replayed:true}};
      }
      await audit(client,actor,"sales_payment.recorded","sales_payment",saved.rows[0].id,req.id);
      return {statusCode:201,body:{data:saved.rows[0],replayed:false}};
    }));

}
