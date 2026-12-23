import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type PlotParams = TenantParams & { plotId: string };
type CycleParams = TenantParams & { cycleId: string };
type CycleBody = {
  cropId: string; name: string; varietyId?: string; plantedOn?: string;
  expectedHarvestOn?: string; populationCount?: number; cultivationMethod?: string; notes?: string;
};
type ObservationBody = {
  clientMutationId: string; observedAt: string; summary?: string; notes?: string; sourceCareTaskId?: string; growthStageId?: string;
  metrics?: Array<{ cropMetricId: string; numericValue?: number; textValue?: string; booleanValue?: boolean; unit?: string }>;
};
type StageBody = { stageId: string };
type ObservationMediaParams = CycleParams & { clientMutationId: string };
type ObservationMediaBody = { mediaId: string; contentType: "image/jpeg"|"image/png"|"image/webp"|"image/avif"; sizeBytes: number; caption?: string };

type StatusBody = { status: "active" | "harvested" | "failed" | "cancelled" };

const uuid = { type: "string", format: "uuid" };
const tenantParams = { type: "object", required: ["tenantId"], properties: { tenantId: uuid }, additionalProperties: false };
const plotParams = { type: "object", required: ["tenantId", "plotId"], properties: { tenantId: uuid, plotId: uuid }, additionalProperties: false };
const cycleParams = { type: "object", required: ["tenantId", "cycleId"], properties: { tenantId: uuid, cycleId: uuid }, additionalProperties: false };
const observationMediaParams = { type: "object", required: ["tenantId","cycleId","clientMutationId"], properties: { tenantId: uuid, cycleId: uuid, clientMutationId: uuid }, additionalProperties: false };
const observationMediaBody = { body: { type: "object", required: ["mediaId","contentType","sizeBytes"], additionalProperties: false, properties: {
  mediaId: uuid, contentType: { type: "string", enum: ["image/jpeg","image/png","image/webp","image/avif"] },
  sizeBytes: { type: "integer", minimum: 1, maximum: 5242880 }, caption: { type: "string", maxLength: 240 }
} } };
const cycleBody = { body: { type: "object", required: ["cropId", "name"], additionalProperties: false, properties: {
  cropId: uuid, name: { type: "string", minLength: 1, maxLength: 160 }, varietyId: uuid,
  plantedOn: { type: "string", format: "date" }, expectedHarvestOn: { type: "string", format: "date" },
  populationCount: { type: "integer", minimum: 0 }, cultivationMethod: { type: "string", maxLength: 120 },
  notes: { type: "string", maxLength: 4000 }
} } };
const observationBody = { body: { type: "object", required: ["clientMutationId", "observedAt"], additionalProperties: false, properties: {
  clientMutationId: uuid, observedAt: { type: "string", format: "date-time" },
  summary: { type: "string", maxLength: 500 }, notes: { type: "string", maxLength: 4000 }, sourceCareTaskId: uuid, growthStageId: uuid,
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
      const rows=await client.query(`SELECT o.id,o.planting_cycle_id AS "plantingCycleId",o.observed_at AS "observedAt",
        o.source,o.summary,o.notes,o.crop_id AS "cropId",o.growth_stage_id AS "growthStageId",ogs.code AS "growthStageCode",ogs.name AS "growthStageName",o.source_care_task_id AS "sourceCareTaskId",o.client_mutation_id AS "clientMutationId",o.observer_id AS "observerId",o.created_at AS "createdAt",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'cropMetricId',om.crop_metric_id,
            'numericValue',om.numeric_value,
            'textValue',om.text_value,
            'booleanValue',om.boolean_value,
            'unit',om.unit
          ) ORDER BY om.crop_metric_id)
          FROM observation_metrics om
          WHERE om.tenant_id=o.tenant_id AND om.observation_id=o.id
        ),'[]'::jsonb) AS metrics,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id',media.id,'storageBucket',media.storage_bucket,'storagePath',media.storage_path,
            'contentType',media.content_type,'sizeBytes',media.size_bytes,'caption',media.caption,
            'uploadedAt',media.uploaded_at
          ) ORDER BY media.created_at,media.id)
          FROM observation_media_assets media
          WHERE media.tenant_id=o.tenant_id AND media.observation_id=o.id
        ),'[]'::jsonb) AS media
        FROM observations o LEFT JOIN growth_stages ogs ON ogs.id=o.growth_stage_id AND ogs.crop_id=o.crop_id
        WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
        ORDER BY o.observed_at DESC LIMIT 200`,[actor.tenantId,req.params.cycleId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:CycleParams;Body:ObservationBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations",
    {schema:{params:cycleParams,...observationBody}},(req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"observation:write",async(client,actor)=>{
      // Keep lifecycle transitions from closing the cycle between validation and persistence.
      const cycleResult=await client.query("SELECT id,crop_id,status,current_stage_id,(SELECT max(e.occurred_at) FROM planting_cycle_events e WHERE e.tenant_id=planting_cycles.tenant_id AND e.planting_cycle_id=planting_cycles.id AND e.event_type='stage_changed' AND e.to_value->>'stageId'=planting_cycles.current_stage_id::text) AS current_stage_since FROM planting_cycles WHERE id=$1 AND tenant_id=$2 FOR SHARE",[req.params.cycleId,actor.tenantId]);
      const cycle=cycleResult.rows[0]; if(!cycle) return missing("Siklus tanam");
      if(cycle.status!=="active") return {statusCode:409,body:{error:{code:"CYCLE_NOT_ACTIVE",message:"Observasi hanya dapat ditambahkan pada siklus aktif."}}};
      const b=req.body;
      if(b.sourceCareTaskId){
        const sourceTask=await client.query("SELECT id,status FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR SHARE",[actor.tenantId,cycle.id,b.sourceCareTaskId]);
        if(!sourceTask.rows[0]) return missing("Tugas perawatan pada siklus ini");
        if(sourceTask.rows[0].status!=="completed") return {statusCode:409,body:{error:{code:"CARE_TASK_NOT_COMPLETED",message:"Observasi tindak lanjut hanya dapat ditautkan ke tugas perawatan yang telah selesai."}}};
      }
      const stageEffectiveAt=cycle.current_stage_since ? new Date(cycle.current_stage_since).getTime() : null;
      const snapshotStageId=b.growthStageId ?? (cycle.current_stage_id && stageEffectiveAt!==null && new Date(b.observedAt).getTime()>=stageEffectiveAt ? cycle.current_stage_id : null);
      if(b.growthStageId){
        const validStage=await client.query("SELECT id FROM growth_stages WHERE id=$1 AND crop_id=$2",[b.growthStageId,cycle.crop_id]);
        if(!validStage.rows[0]) return {statusCode:400,body:{error:{code:"INVALID_GROWTH_STAGE",message:"Fase pertumbuhan tidak aktif atau bukan milik tanaman pada siklus ini."}}};
      }
      const metrics=b.metrics??[];
      let definitionById=new Map<string,{valueType:string;canonicalUnit:string|null}>();
      if(metrics.some(m=>[m.numericValue,m.textValue,m.booleanValue].filter(v=>v!==undefined).length!==1))
        return {statusCode:400,body:{error:{code:"INVALID_METRIC_VALUE",message:"Setiap metrik harus memiliki tepat satu nilai."}}};
      if(metrics.length){
        const ids=metrics.map(m=>m.cropMetricId);
        if(new Set(ids).size!==ids.length) return {statusCode:400,body:{error:{code:"DUPLICATE_METRIC","message":"Metrik yang sama tidak boleh dikirim dua kali."}}};
        // The crop catalog is platform-managed and runtime-read-only. Keep this as a plain
        // SELECT: SELECT FOR SHARE requires UPDATE privilege in PostgreSQL, which would
        // violate the catalog's read-only runtime grant.
        const valid=await client.query("SELECT id,value_type,canonical_unit FROM crop_metrics WHERE crop_id=$1 AND is_active=true AND id=ANY($2::uuid[])",[cycle.crop_id,ids]);
        if(valid.rows.length!==ids.length) return {statusCode:400,body:{error:{code:"INVALID_CROP_METRIC",message:"Metrik tidak aktif atau bukan milik tanaman pada siklus ini."}}};
        definitionById=new Map(valid.rows.map(row=>[row.id,{valueType:row.value_type,canonicalUnit:row.canonical_unit as string|null}]));
        if(metrics.some(metric => {
          const definition=definitionById.get(metric.cropMetricId);
          const supplied=metric.numericValue!==undefined?"number":metric.textValue!==undefined?"text":"boolean";
          return definition?.valueType!==supplied;
        })) return {statusCode:400,body:{error:{code:"METRIC_VALUE_TYPE_MISMATCH",message:"Jenis nilai tidak sesuai dengan definisi metrik tanaman."}}};
        if(metrics.some(metric=>{
          const canonicalUnit=definitionById.get(metric.cropMetricId)?.canonicalUnit;
          return Boolean(canonicalUnit&&metric.unit!==undefined&&metric.unit!==canonicalUnit);
        })) return {statusCode:400,body:{error:{code:"METRIC_UNIT_MISMATCH",message:"Satuan metrik harus mengikuti satuan kanonis pada katalog tanaman."}}};
      }
      const hash=createHash("sha256").update(JSON.stringify({cycleId:cycle.id,observedAt:b.observedAt,summary:b.summary??null,notes:b.notes??null,sourceCareTaskId:b.sourceCareTaskId??null,growthStageId:b.growthStageId??null,metrics})).digest("hex");
      const inserted=await client.query(`INSERT INTO observations
        (tenant_id,planting_cycle_id,crop_id,growth_stage_id,observed_at,source,summary,notes,source_care_task_id,observer_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,'manual',$6,$7,$8,$9,$10,$11)
        ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
        RETURNING id,planting_cycle_id AS "plantingCycleId",crop_id AS "cropId",growth_stage_id AS "growthStageId",observed_at AS "observedAt",source,summary,notes,source_care_task_id AS "sourceCareTaskId",created_at AS "createdAt"`,
        [actor.tenantId,cycle.id,cycle.crop_id,snapshotStageId,b.observedAt,b.summary??null,b.notes??null,b.sourceCareTaskId??null,actor.userId,b.clientMutationId,hash]);
      if(!inserted.rows[0]){
        const existing=await client.query("SELECT id,request_hash FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
        if(!existing.rows[0] || existing.rows[0].request_hash!==hash) return {statusCode:409,body:{error:{code:"IDEMPOTENCY_KEY_REUSED",message:"clientMutationId telah digunakan untuk payload yang berbeda."}}};
        const replay=await client.query(`SELECT id,planting_cycle_id AS "plantingCycleId",crop_id AS "cropId",growth_stage_id AS "growthStageId",observed_at AS "observedAt",source,summary,notes,source_care_task_id AS "sourceCareTaskId",created_at AS "createdAt" FROM observations WHERE id=$1 AND tenant_id=$2`,[existing.rows[0].id,actor.tenantId]);
        return {body:{data:replay.rows[0],replayed:true}};
      }
      const observation=inserted.rows[0];
      for(const metric of metrics) await client.query(`INSERT INTO observation_metrics
        (tenant_id,observation_id,crop_metric_id,numeric_value,text_value,boolean_value,unit)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [actor.tenantId,observation.id,metric.cropMetricId,metric.numericValue??null,metric.textValue??null,metric.booleanValue??null,metric.unit??definitionById.get(metric.cropMetricId)?.canonicalUnit??null]);
      await audit(client,actor,"observation.created","observation",observation.id,req.id);
      return {statusCode:201,body:{data:observation,replayed:false}};
    }));
  app.post<{Params:ObservationMediaParams;Body:ObservationMediaBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/observations/:clientMutationId/media",
    {schema:{params:observationMediaParams,...observationMediaBody}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"observation:write",async(client,actor)=>{
      const bucket=process.env.TSRFARM_MEDIA_BUCKET;
      if(!bucket) return {statusCode:503,body:{error:{code:"MEDIA_STORAGE_NOT_CONFIGURED",message:"Penyimpanan media belum dikonfigurasi pada server."}}};
      const cycle=await client.query("SELECT id FROM planting_cycles WHERE id=$1 AND tenant_id=$2",[req.params.cycleId,actor.tenantId]);
      if(!cycle.rows[0]) return missing("Siklus tanam");
      const observation=await client.query("SELECT id FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND client_mutation_id=$3",
        [actor.tenantId,req.params.cycleId,req.params.clientMutationId]);
      if(!observation.rows[0]) return missing("Observasi");
      const b=req.body;
      const storagePath=`tenants/${actor.tenantId}/cycles/${req.params.cycleId}/observations/${req.params.clientMutationId}/${b.mediaId}`;
      const inserted=await client.query(`INSERT INTO observation_media_assets
        (id,tenant_id,planting_cycle_id,observation_id,storage_bucket,storage_path,content_type,size_bytes,caption,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT DO NOTHING
        RETURNING id,storage_bucket AS "storageBucket",storage_path AS "storagePath",content_type AS "contentType",
          size_bytes AS "sizeBytes",caption,uploaded_at AS "uploadedAt",created_at AS "createdAt"`,
        [b.mediaId,actor.tenantId,req.params.cycleId,observation.rows[0].id,bucket,storagePath,b.contentType,b.sizeBytes,b.caption??null,actor.userId]);
      if(!inserted.rows[0]){
        const existing=await client.query(`SELECT id,observation_id AS "observationId",storage_bucket AS "storageBucket",
          storage_path AS "storagePath",content_type AS "contentType",size_bytes AS "sizeBytes",caption,
          uploaded_at AS "uploadedAt",created_at AS "createdAt"
          FROM observation_media_assets WHERE tenant_id=$1 AND (id=$2 OR (storage_bucket=$3 AND storage_path=$4))`,
          [actor.tenantId,b.mediaId,bucket,storagePath]);
        const row=existing.rows[0];
        if(!row||row.id!==b.mediaId||row.observationId!==observation.rows[0].id||row.contentType!==b.contentType||
          Number(row.sizeBytes)!==b.sizeBytes||row.caption!==(b.caption??null))
          return {statusCode:409,body:{error:{code:"MEDIA_IDEMPOTENCY_CONFLICT",message:"Identitas media telah digunakan dengan metadata berbeda."}}};
        return {body:{data:row,replayed:true}};
      }
      await audit(client,actor,"observation.media_registered","observation_media",b.mediaId,req.id);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    })
  );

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
