import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { roleCan, withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type PlotParams = TenantParams & { plotId: string };
type CycleParams = TenantParams & { cycleId: string };
type CycleBody = {
  cropId: string; name: string; varietyId?: string; plantedOn?: string;
  expectedHarvestOn?: string; populationCount?: number; cultivationMethod?: string; notes?: string;
};
type ObservationBody = {
  clientMutationId: string; observedAt: string; summary?: string; notes?: string;
  metrics?: Array<{ cropMetricId: string; numericValue?: number; textValue?: string; booleanValue?: boolean; unit?: string }>;
};
type StageBody = { stageId: string };
type StatusBody = { status: "active" | "harvested" | "failed" | "cancelled" };
type TimelineQuery = { limit?: number; cursor?: string };
type TimelineSource = "cycle_event" | "observation";
type TimelineCursor = { occurredAt: string; source: TimelineSource; id: string };

const timelineQuery = { querystring: { type: "object", additionalProperties: false, properties: {
  limit: { type: "integer", minimum: 1, maximum: 100 },
  cursor: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9_-]+$" }
} } };
const timelineUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function decodeTimelineCursor(value: string): TimelineCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<TimelineCursor>;
    if (typeof parsed.occurredAt !== "string" || !Number.isFinite(Date.parse(parsed.occurredAt))) return null;
    if (parsed.source !== "cycle_event" && parsed.source !== "observation") return null;
    if (typeof parsed.id !== "string" || !timelineUuid.test(parsed.id)) return null;
    return { occurredAt: new Date(parsed.occurredAt).toISOString(), source: parsed.source, id: parsed.id };
  } catch {
    return null;
  }
}

function encodeTimelineCursor(value: TimelineCursor): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}


const uuid = { type: "string", format: "uuid" };
const tenantParams = { type: "object", required: ["tenantId"], properties: { tenantId: uuid }, additionalProperties: false };
const plotParams = { type: "object", required: ["tenantId", "plotId"], properties: { tenantId: uuid, plotId: uuid }, additionalProperties: false };
const cycleParams = { type: "object", required: ["tenantId", "cycleId"], properties: { tenantId: uuid, cycleId: uuid }, additionalProperties: false };
const cycleBody = { body: { type: "object", required: ["cropId", "name"], additionalProperties: false, properties: {
  cropId: uuid, name: { type: "string", minLength: 1, maxLength: 160 }, varietyId: uuid,
  plantedOn: { type: "string", format: "date" }, expectedHarvestOn: { type: "string", format: "date" },
  populationCount: { type: "integer", minimum: 0 }, cultivationMethod: { type: "string", maxLength: 120 },
  notes: { type: "string", maxLength: 4000 }
} } };
const observationBody = { body: { type: "object", required: ["clientMutationId", "observedAt"], additionalProperties: false, properties: {
  clientMutationId: uuid, observedAt: { type: "string", format: "date-time" },
  summary: { type: "string", maxLength: 500 }, notes: { type: "string", maxLength: 4000 },
  metrics: { type: "array", maxItems: 50, items: { type: "object", required: ["cropMetricId"], additionalProperties: false, properties: {
    cropMetricId: uuid, numericValue: { type: "number" }, textValue: { type: "string", maxLength: 500 },
    booleanValue: { type: "boolean" }, unit: { type: "string", maxLength: 40 }
  } } }
} } };
const audit = (client: import("pg").PoolClient, actor: {userId:string;tenantId:string}, action:string, type:string, id:string, requestId:string) =>
  client.query("INSERT INTO audit_logs (tenant_id, actor_user_id, action, resource_type, resource_id, request_id) VALUES ($1,$2,$3,$4,$5,$6)",
    [actor.tenantId, actor.userId, action, type, id, requestId]);
const missing = (resource: string): TenantResult => ({ statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: resource + " tidak ditemukan." } } });

export async function registerCultivationRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{Params:PlotParams}>("/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles", {schema:{params:plotParams}},
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "cycle:read", async (client, actor) => {
      const plot = await client.query("SELECT id FROM plots WHERE id=$1 AND tenant_id=$2", [req.params.plotId, actor.tenantId]);
      if (!plot.rows[0]) return missing("Plot");
      const rows = await client.query(`SELECT pc.id, pc.plot_id AS "plotId", pc.crop_id AS "cropId", c.code AS "cropCode",
        c.name AS "cropName", pc.variety_id AS "varietyId", cv.name AS "varietyName",
        pc.current_stage_id AS "currentStageId", gs.code AS "currentStageCode", gs.name AS "currentStageName",
        pc.name, pc.status, pc.planted_on AS "plantedOn", pc.expected_harvest_on AS "expectedHarvestOn",
        pc.closed_at AS "closedAt", pc.population_count AS "populationCount",
        pc.cultivation_method AS "cultivationMethod", pc.notes, pc.created_at AS "createdAt", pc.updated_at AS "updatedAt"
        FROM planting_cycles pc JOIN crops c ON c.id=pc.crop_id
        LEFT JOIN crop_varieties cv ON cv.id=pc.variety_id
        LEFT JOIN growth_stages gs ON gs.id=pc.current_stage_id
        WHERE pc.tenant_id=$1 AND pc.plot_id=$2 ORDER BY pc.created_at DESC LIMIT 100`,
        [actor.tenantId, req.params.plotId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:PlotParams;Body:CycleBody}>("/api/v1/tenants/:tenantId/plots/:plotId/planting-cycles",
    {schema:{params:plotParams, ...cycleBody}}, (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "cycle:write", async (client, actor) => {
      const plot = await client.query("SELECT id FROM plots WHERE id=$1 AND tenant_id=$2 AND status='active'", [req.params.plotId, actor.tenantId]);
      if (!plot.rows[0]) return missing("Plot aktif");
      const crop = await client.query("SELECT id FROM crops WHERE id=$1 AND is_active=true", [req.body.cropId]);
      if (!crop.rows[0]) return missing("Tanaman aktif");
      const b=req.body;
      if (b.varietyId) {
        const variety = await client.query("SELECT id FROM crop_varieties WHERE id=$1 AND crop_id=$2 AND is_active=true", [b.varietyId,b.cropId]);
        if (!variety.rows[0]) return {statusCode:400,body:{error:{code:"INVALID_CROP_VARIETY",message:"Varietas tidak aktif atau bukan milik tanaman yang dipilih."}}};
      }
      const inserted=await client.query(`INSERT INTO planting_cycles
        (tenant_id,plot_id,crop_id,variety_id,name,planted_on,expected_harvest_on,population_count,cultivation_method,notes,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING id, plot_id AS "plotId", crop_id AS "cropId", variety_id AS "varietyId", name, status,
          planted_on AS "plantedOn", expected_harvest_on AS "expectedHarvestOn", population_count AS "populationCount",
          cultivation_method AS "cultivationMethod", notes, created_at AS "createdAt"`,
        [actor.tenantId,req.params.plotId,b.cropId,b.varietyId??null,b.name.trim(),b.plantedOn??null,b.expectedHarvestOn??null,b.populationCount??null,b.cultivationMethod??null,b.notes??null,actor.userId]);
      const cycle=inserted.rows[0];
      await client.query("INSERT INTO planting_cycle_events (tenant_id,planting_cycle_id,event_type,to_value,actor_user_id,request_id) VALUES ($1,$2,'cycle_created',$3::jsonb,$4,$5)",
        [actor.tenantId,cycle.id,JSON.stringify({status:"planned",cropId:b.cropId,plotId:req.params.plotId}),actor.userId,req.id]);
      await audit(client,actor,"planting_cycle.created","planting_cycle",cycle.id,req.id);
      return {statusCode:201,body:{data:cycle}};
    }));

  app.post<{Params:CycleParams;Body:StageBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/stage",
    {schema:{params:cycleParams,body:{type:"object",required:["stageId"],additionalProperties:false,properties:{stageId:uuid}}}},
    (req, reply) => withTenantContext(req,reply,pool,req.params.tenantId,"cycle:write",async(client,actor)=>{
      const current=await client.query("SELECT id,crop_id,current_stage_id,status FROM planting_cycles WHERE id=$1 AND tenant_id=$2 FOR UPDATE",[req.params.cycleId,actor.tenantId]);
      const cycle=current.rows[0]; if(!cycle) return missing("Siklus tanam");
      if(cycle.status!=="active") return {statusCode:409,body:{error:{code:"CYCLE_NOT_ACTIVE",message:"Tahapan hanya dapat diubah pada siklus aktif."}}};
      const stage=await client.query("SELECT id,code,name,sequence_no FROM growth_stages WHERE id=$1 AND crop_id=$2 AND is_active=true",[req.body.stageId,cycle.crop_id]);
      if(!stage.rows[0]) return {statusCode:400,body:{error:{code:"INVALID_GROWTH_STAGE",message:"Tahapan tidak aktif atau bukan milik tanaman pada siklus ini."}}};
      const previous=cycle.current_stage_id;
      await client.query("UPDATE planting_cycles SET current_stage_id=$1,updated_at=now() WHERE id=$2 AND tenant_id=$3",[req.body.stageId,cycle.id,actor.tenantId]);
      await client.query("INSERT INTO planting_cycle_events (tenant_id,planting_cycle_id,event_type,from_value,to_value,actor_user_id,request_id) VALUES ($1,$2,'stage_changed',$3::jsonb,$4::jsonb,$5,$6)",
        [actor.tenantId,cycle.id,previous?JSON.stringify({stageId:previous}):null,JSON.stringify({stageId:stage.rows[0].id,code:stage.rows[0].code,name:stage.rows[0].name,sequenceNo:stage.rows[0].sequence_no}),actor.userId,req.id]);
      await audit(client,actor,"planting_cycle.stage_changed","planting_cycle",cycle.id,req.id);
      return {body:{data:{cycleId:cycle.id,currentStage:stage.rows[0]}}};
    }));

  app.post<{Params:CycleParams;Body:StatusBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/status",
    {schema:{params:cycleParams,body:{type:"object",required:["status"],additionalProperties:false,properties:{status:{type:"string",enum:["active","harvested","failed","cancelled"]}}}}},
    (req, reply) => withTenantContext(req,reply,pool,req.params.tenantId,"cycle:write",async(client,actor)=>{
      const current=await client.query("SELECT id,status FROM planting_cycles WHERE id=$1 AND tenant_id=$2 FOR UPDATE",[req.params.cycleId,actor.tenantId]);
      const cycle=current.rows[0]; if(!cycle) return missing("Siklus tanam");
      const allowed:Record<string,string[]>={planned:["active","cancelled"],active:["harvested","failed","cancelled"]};
      if(!(allowed[cycle.status]??[]).includes(req.body.status)) return {statusCode:409,body:{error:{code:"INVALID_CYCLE_TRANSITION",message:"Perubahan status siklus tidak diizinkan."}}};
      const closed=["harvested","failed","cancelled"].includes(req.body.status);
      await client.query("UPDATE planting_cycles SET status=$1,closed_at=$2,updated_at=now() WHERE id=$3 AND tenant_id=$4",
        [req.body.status,closed?new Date():null,cycle.id,actor.tenantId]);
      await client.query("INSERT INTO planting_cycle_events (tenant_id,planting_cycle_id,event_type,from_value,to_value,actor_user_id,request_id) VALUES ($1,$2,'status_changed',$3::jsonb,$4::jsonb,$5,$6)",
        [actor.tenantId,cycle.id,JSON.stringify({status:cycle.status}),JSON.stringify({status:req.body.status}),actor.userId,req.id]);
      await audit(client,actor,"planting_cycle.status_changed","planting_cycle",cycle.id,req.id);
      return {body:{data:{id:cycle.id,status:req.body.status,closedAt:closed?new Date().toISOString():null}}};
    }));

  app.get<{Params:CycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations",
    {schema:{params:cycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"observation:read",async(client,actor)=>{
      const cycle=await client.query("SELECT id FROM planting_cycles WHERE id=$1 AND tenant_id=$2",[req.params.cycleId,actor.tenantId]);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,planting_cycle_id AS "plantingCycleId",observed_at AS "observedAt",
        source,summary,notes,observer_id AS "observerId",created_at AS "createdAt"
        FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 ORDER BY observed_at DESC LIMIT 200`,[actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:CycleParams;Body:ObservationBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations",
    {schema:{params:cycleParams,...observationBody}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"observation:write",async(client,actor)=>{
      // Keep lifecycle transitions from closing the cycle between validation and persistence.
      const cycleResult=await client.query("SELECT id,crop_id,status FROM planting_cycles WHERE id=$1 AND tenant_id=$2 FOR SHARE",[req.params.cycleId,actor.tenantId]);
      const cycle=cycleResult.rows[0]; if(!cycle) return missing("Siklus tanam");
      if(cycle.status!=="active") return {statusCode:409,body:{error:{code:"CYCLE_NOT_ACTIVE",message:"Observasi hanya dapat ditambahkan pada siklus aktif."}}};
      const b=req.body;
      const metrics=b.metrics??[];
      if(metrics.some(m=>[m.numericValue,m.textValue,m.booleanValue].filter(v=>v!==undefined).length!==1))
        return {statusCode:400,body:{error:{code:"INVALID_METRIC_VALUE",message:"Setiap metrik harus memiliki tepat satu nilai."}}};
      if(metrics.length){
        const ids=metrics.map(m=>m.cropMetricId);
        if(new Set(ids).size!==ids.length) return {statusCode:400,body:{error:{code:"DUPLICATE_METRIC","message":"Metrik yang sama tidak boleh dikirim dua kali."}}};
        // The crop catalog is platform-managed and runtime-read-only. Keep this as a plain
        // SELECT: SELECT FOR SHARE requires UPDATE privilege in PostgreSQL, which would
        // violate the catalog's read-only runtime grant.
        const valid=await client.query("SELECT id,value_type FROM crop_metrics WHERE crop_id=$1 AND is_active=true AND id=ANY($2::uuid[])",[cycle.crop_id,ids]);
        if(valid.rows.length!==ids.length) return {statusCode:400,body:{error:{code:"INVALID_CROP_METRIC",message:"Metrik tidak aktif atau bukan milik tanaman pada siklus ini."}}};
        const typeById=new Map(valid.rows.map(row=>[row.id,row.value_type]));
        if(metrics.some(metric => {
          const supplied=metric.numericValue!==undefined?"number":metric.textValue!==undefined?"text":"boolean";
          return typeById.get(metric.cropMetricId)!==supplied;
        })) return {statusCode:400,body:{error:{code:"METRIC_VALUE_TYPE_MISMATCH",message:"Jenis nilai tidak sesuai dengan definisi metrik tanaman."}}};
      }
      const hash=createHash("sha256").update(JSON.stringify({cycleId:cycle.id,observedAt:b.observedAt,summary:b.summary??null,notes:b.notes??null,metrics})).digest("hex");
      const inserted=await client.query(`INSERT INTO observations
        (tenant_id,planting_cycle_id,observed_at,source,summary,notes,observer_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,'manual',$4,$5,$6,$7,$8)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,planting_cycle_id AS "plantingCycleId",observed_at AS "observedAt",source,summary,notes,created_at AS "createdAt"`,
        [actor.tenantId,cycle.id,b.observedAt,b.summary??null,b.notes??null,actor.userId,b.clientMutationId,hash]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0] || existing.rows[0].request_hash!==hash) return {statusCode:409,body:{error:{code:"IDEMPOTENCY_KEY_REUSED",message:"clientMutationId telah digunakan untuk payload yang berbeda."}}};
        const replay=await client.query(`SELECT id,planting_cycle_id AS "plantingCycleId",observed_at AS "observedAt",source,summary,notes,created_at AS "createdAt" FROM observations WHERE id=$1 AND tenant_id=$2`,[existing.rows[0].id,actor.tenantId]);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      const observation=inserted.rows[0];
      for(const metric of metrics) await client.query(`INSERT INTO observation_metrics
        (tenant_id,observation_id,crop_metric_id,numeric_value,text_value,boolean_value,unit)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [actor.tenantId,observation.id,metric.cropMetricId,metric.numericValue??null,metric.textValue??null,metric.booleanValue??null,metric.unit??null]);
      await audit(client,actor,"observation.created","observation",observation.id,req.id);
      return {statusCode:201,body:{data:observation,replayed:false}};
    }));
  app.get<{Params:CycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/field-guide",
    {schema:{params:cycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"cycle:read",async(client,actor)=>{
      const cycle=await client.query("SELECT id,crop_id FROM planting_cycles WHERE id=$1 AND tenant_id=$2",[req.params.cycleId,actor.tenantId]);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const [stages,metrics]=await Promise.all([
        client.query(`SELECT id,code,name,sequence_no AS "sequenceNo",description
          FROM growth_stages WHERE crop_id=$1 AND is_active=true ORDER BY sequence_no ASC`,[cycle.rows[0].crop_id]),
        client.query(`SELECT id,code,name,value_type AS "valueType",canonical_unit AS "canonicalUnit",
          description,measurement_method AS "measurementMethod"
          FROM crop_metrics WHERE crop_id=$1 AND is_active=true ORDER BY name ASC`,[cycle.rows[0].crop_id])
      ]);
      return {body:{data:{cycleId:cycle.rows[0].id,growthStages:stages.rows,metrics:metrics.rows}}};
    }));

  app.get<{Params:CycleParams;Querystring:TimelineQuery}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/timeline",
    {schema:{params:cycleParams,...timelineQuery}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"cycle:read",async(client,actor)=>{
      // The unified timeline contains both cycle events and observations, so both
      // existing read permissions are required independently.
      if(!roleCan(actor.role,"observation:read")) return {statusCode:403,body:{error:{code:"PERMISSION_DENIED",message:"Peran pengguna tidak memiliki izin untuk membaca observasi."}}};
      const cycle=await client.query("SELECT id FROM planting_cycles WHERE id=$1 AND tenant_id=$2",[req.params.cycleId,actor.tenantId]);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const limit=req.query.limit??50;
      const cursor=req.query.cursor?decodeTimelineCursor(req.query.cursor):null;
      if(req.query.cursor && !cursor) return {statusCode:400,body:{error:{code:"INVALID_TIMELINE_CURSOR",message:"Cursor timeline tidak valid."}}};
      const rows=await client.query(`WITH timeline_items AS (
        SELECT pce.id::text AS id,'cycle_event'::text AS source,pce.event_type AS "eventType",
          pce.occurred_at AS "occurredAt",pce.actor_user_id AS "actorUserId",pce.request_id AS "requestId",
          pce.from_value AS "fromValue",pce.to_value AS "toValue",NULL::text AS summary,NULL::text AS notes
        FROM planting_cycle_events pce
        WHERE pce.tenant_id=$1 AND pce.planting_cycle_id=$2
        UNION ALL
        SELECT o.id::text,'observation'::text,'observation.created'::text,
          o.observed_at,o.observer_id,NULL::text,NULL::jsonb,NULL::jsonb,o.summary,o.notes
        FROM observations o
        WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
      )
      SELECT id,source,"eventType","occurredAt","actorUserId","requestId","fromValue","toValue",summary,notes
      FROM timeline_items
      WHERE $3::timestamptz IS NULL OR ("occurredAt",source,id)>($3::timestamptz,$4::text,$5::text)
      ORDER BY "occurredAt" ASC,source ASC,id ASC
      LIMIT $6`,[actor.tenantId,req.params.cycleId,cursor?.occurredAt??null,cursor?.source??null,cursor?.id??null,limit+1]);
      const hasMore=rows.rows.length>limit;
      const data=rows.rows.slice(0,limit).map(row=>({...row,occurredAt:new Date(row.occurredAt).toISOString()}));
      const last=data[data.length-1];
      const nextCursor=hasMore && last?encodeTimelineCursor({occurredAt:last.occurredAt,source:last.source,id:last.id}):null;
      return {body:{data,nextCursor}};
    }));

  app.get<{Params:CycleParams}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/events",
    {schema:{params:cycleParams}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"cycle:read",async(client,actor)=>{
      const cycle=await client.query("SELECT id FROM planting_cycles WHERE id=$1 AND tenant_id=$2",[req.params.cycleId,actor.tenantId]);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const rows=await client.query(`SELECT id,event_type AS "eventType",from_value AS "fromValue",to_value AS "toValue",
        actor_user_id AS "actorUserId",request_id AS "requestId",occurred_at AS "occurredAt"
        FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2
        ORDER BY occurred_at ASC,id ASC LIMIT 500`,[actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

}
