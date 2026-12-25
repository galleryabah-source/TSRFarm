import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams={tenantId:string};
type CycleParams=TenantParams&{cycleId:string};
type TemplateBody={
  cropId:string;name:string;description?:string;templateId?:string;
  items:Array<{sequenceNo:number;offsetDays:number;taskType:string;title:string;description?:string;priority?:string;growthStageId?:string}>;
};
type ApplyBody={templateVersionId:string};
const uuid={type:"string",format:"uuid"};
const tenantParams={type:"object",required:["tenantId"],additionalProperties:false,properties:{tenantId:uuid}};
const cycleParams={type:"object",required:["tenantId","cycleId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid}};
const templateBody={body:{type:"object",required:["cropId","name","items"],additionalProperties:false,properties:{
 cropId:uuid,name:{type:"string",minLength:3,maxLength:160},description:{type:"string",maxLength:2000},templateId:uuid,
 items:{type:"array",minItems:1,maxItems:100,items:{type:"object",required:["sequenceNo","offsetDays","taskType","title"],additionalProperties:false,properties:{
  sequenceNo:{type:"integer",minimum:1,maximum:100},offsetDays:{type:"integer",minimum:0,maximum:3650},
  taskType:{type:"string",enum:["watering","fertilizing","pruning","weeding","scouting","pest_control","disease_control","soil_preparation","transplanting","harvest","other"]},
  title:{type:"string",minLength:2,maxLength:180},description:{type:"string",maxLength:2000},
  priority:{type:"string",enum:["low","normal","high","urgent"]},growthStageId:uuid
 }}
}}}};
const applyBody={body:{type:"object",required:["templateVersionId"],additionalProperties:false,properties:{templateVersionId:uuid}}};
const missing=(resource:string):TenantResult=>({statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:resource+" tidak ditemukan."}}});

export async function registerCareTemplateRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 app.get<{Params:TenantParams}>("/api/v1/tenants/:tenantId/care-templates",{schema:{params:tenantParams}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:read",async(client,actor)=>{
   const rows=await client.query(`SELECT t.id,t.crop_id AS "cropId",c.name AS "cropName",t.name,t.description,
     v.id AS "versionId",v.version_no AS "versionNo",v.published_at AS "publishedAt",
     (SELECT jsonb_agg(jsonb_build_object(
       'id',i.id,'sequenceNo',i.sequence_no,'offsetDays',i.offset_days,'taskType',i.task_type,
       'title',i.title,'description',i.description,'priority',i.priority,
       'growthStageId',i.growth_stage_id
     ) ORDER BY i.offset_days,i.sequence_no) FROM care_template_items i
       WHERE i.tenant_id=t.tenant_id AND i.template_version_id=v.id) AS items
     FROM care_templates t JOIN crops c ON c.id=t.crop_id
     JOIN LATERAL (SELECT id,version_no,published_at FROM care_template_versions
       WHERE tenant_id=t.tenant_id AND template_id=t.id AND status='published'
       ORDER BY version_no DESC LIMIT 1) v ON true
     WHERE t.tenant_id=$1 AND t.status='active'
     ORDER BY c.name,t.name LIMIT 200`,[actor.tenantId]);
   return {body:{data:rows.rows}};
  }));

 app.post<{Params:TenantParams;Body:TemplateBody}>("/api/v1/tenants/:tenantId/care-templates",
  {schema:{params:tenantParams,...templateBody}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:write",async(client,actor)=>{
   const b=req.body;
   if(new Set(b.items.map(i=>i.sequenceNo)).size!==b.items.length)
    return {statusCode:400,body:{error:{code:"DUPLICATE_SEQUENCE","message":"Nomor urut item template tidak boleh duplikat."}}};
   const crop=await client.query("SELECT id FROM crops WHERE id=$1 AND is_active=true",[b.cropId]);
   if(!crop.rows[0]) return missing("Tanaman aktif");
   if(b.items.some(i=>i.growthStageId)){
    const stageIds=b.items.flatMap(i=>i.growthStageId?[i.growthStageId]:[]);
    const stages=await client.query("SELECT id FROM growth_stages WHERE crop_id=$1 AND is_active=true AND id=ANY($2::uuid[])",[b.cropId,stageIds]);
    if(stages.rows.length!==new Set(stageIds).size)
     return {statusCode:400,body:{error:{code:"INVALID_GROWTH_STAGE",message:"Tahapan harus aktif dan berasal dari tanaman yang sama."}}};
   }
   let templateId:string;
   let versionNo:number;
   if(b.templateId){
    const existing=await client.query(`SELECT id,crop_id FROM care_templates
      WHERE tenant_id=$1 AND id=$2 AND status='active' FOR UPDATE`,[actor.tenantId,b.templateId]);
    if(!existing.rows[0])return missing("Template perawatan aktif");
    if(existing.rows[0].crop_id!==b.cropId)
     return {statusCode:400,body:{error:{code:"TEMPLATE_CROP_MISMATCH",message:"Template tidak dapat dipindahkan ke komoditas lain."}}};
    templateId=existing.rows[0].id;
    const next=await client.query(`SELECT COALESCE(MAX(version_no),0)+1 AS "versionNo"
      FROM care_template_versions WHERE tenant_id=$1 AND template_id=$2`,[actor.tenantId,templateId]);
    versionNo=Number(next.rows[0].versionNo);
    await client.query(`UPDATE care_templates SET name=$3,description=$4,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,templateId,b.name.trim(),b.description??null]);
   }else{
    const created=await client.query(`INSERT INTO care_templates(tenant_id,crop_id,name,description,created_by_membership_id)
      VALUES($1,$2,$3,$4,$5) RETURNING id`,[actor.tenantId,b.cropId,b.name.trim(),b.description??null,actor.membershipId]);
    templateId=created.rows[0].id;
    versionNo=1;
   }
   const version=await client.query(`INSERT INTO care_template_versions
     (tenant_id,template_id,crop_id,version_no,status,published_at,created_by_membership_id)
     VALUES($1,$2,$3,$4,'published',clock_timestamp(),$5) RETURNING id,version_no AS "versionNo"`,
     [actor.tenantId,templateId,b.cropId,versionNo,actor.membershipId]);
   for(const item of b.items){
    await client.query(`INSERT INTO care_template_items
     (tenant_id,template_version_id,crop_id,sequence_no,offset_days,task_type,title,description,priority,growth_stage_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
     [actor.tenantId,version.rows[0].id,b.cropId,item.sequenceNo,item.offsetDays,item.taskType,item.title.trim(),
      item.description??null,item.priority??"normal",item.growthStageId??null]);
   }
   await client.query(`INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id)
     VALUES($1,$2,'care_template.published','care_template',$3,$4)`,
     [actor.tenantId,actor.userId,templateId,req.id]);
   return {statusCode:201,body:{data:{id:templateId,versionId:version.rows[0].id,versionNo,itemCount:b.items.length,status:"published"}}};
  }));

 app.post<{Params:CycleParams;Body:ApplyBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/care-tasks/apply-template",
  {schema:{params:cycleParams,...applyBody}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:write",async(client,actor)=>{
   const cycleResult=await client.query(`SELECT id,crop_id,status,planted_on FROM planting_cycles
     WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[actor.tenantId,req.params.cycleId]);
   const cycle=cycleResult.rows[0];if(!cycle)return missing("Siklus tanam");
   if(!["planned","active"].includes(cycle.status))
    return {statusCode:409,body:{error:{code:"CYCLE_CLOSED",message:"Template hanya dapat diterapkan pada siklus yang belum ditutup."}}};
   if(!cycle.planted_on)
    return {statusCode:409,body:{error:{code:"PLANTING_DATE_REQUIRED",message:"Tanggal tanam harus diisi sebelum membuat jadwal perawatan."}}};
   const version=await client.query(`SELECT v.id,v.template_id,v.crop_id,t.name
     FROM care_template_versions v JOIN care_templates t ON t.id=v.template_id AND t.tenant_id=v.tenant_id
     WHERE v.tenant_id=$1 AND v.id=$2 AND v.status='published' AND t.status='active'`,
     [actor.tenantId,req.body.templateVersionId]);
   if(!version.rows[0])return missing("Versi template terbit");
   if(version.rows[0].crop_id!==cycle.crop_id)
    return {statusCode:400,body:{error:{code:"TEMPLATE_CROP_MISMATCH",message:"Template tidak sesuai dengan tanaman pada siklus ini."}}};
   const inserted=await client.query(`INSERT INTO care_tasks
     (tenant_id,planting_cycle_id,task_type,title,description,priority,status,scheduled_for,due_at,
      source_template_version_id,source_template_item_id,created_by_membership_id)
     SELECT $1,$2,i.task_type,i.title,i.description,i.priority,'open',
       ((c.planted_on+i.offset_days)::timestamp + interval '9 hours') AT TIME ZONE 'Asia/Jakarta',
       ((c.planted_on+i.offset_days)::timestamp + interval '23 hours 59 minutes') AT TIME ZONE 'Asia/Jakarta',
       v.id,i.id,$3
     FROM care_template_versions v
     JOIN care_template_items i ON i.tenant_id=v.tenant_id AND i.template_version_id=v.id
     JOIN planting_cycles c ON c.tenant_id=$1 AND c.id=$2
     WHERE v.tenant_id=$1 AND v.id=$4 AND v.status='published'
     ORDER BY i.offset_days,i.sequence_no
     ON CONFLICT (tenant_id,planting_cycle_id,source_template_item_id)
       WHERE source_template_item_id IS NOT NULL DO NOTHING
     RETURNING id,planting_cycle_id AS "plantingCycleId",title,task_type AS "taskType",priority,scheduled_for AS "scheduledFor",due_at AS "dueAt"`,
     [actor.tenantId,cycle.id,actor.membershipId,version.rows[0].id]);
   for(const task of inserted.rows){
    await client.query(`INSERT INTO care_task_activities
     (tenant_id,planting_cycle_id,care_task_id,event_type,from_status,to_status,actor_membership_id)
     VALUES($1,$2,$3,'created',NULL,'open',$4)`,
     [actor.tenantId,cycle.id,task.id,actor.membershipId]);
   }
   if(inserted.rows.length>0){
    await client.query(`INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id)
      VALUES($1,$2,'care_template.applied','planting_cycle',$3,$4)`,
      [actor.tenantId,actor.userId,cycle.id,req.id]);
   }
   return {body:{data:{cycleId:cycle.id,templateId:version.rows[0].template_id,templateVersionId:version.rows[0].id,
     createdCount:inserted.rows.length,alreadyApplied:inserted.rows.length===0,tasks:inserted.rows}}};
  }));
}
