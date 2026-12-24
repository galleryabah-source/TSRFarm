import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type TenantParams={tenantId:string};
type CalendarQuery={from:string;to:string;status?:"active"|"open"|"assigned"|"in_progress"|"completed"|"cancelled"};
const uuid={type:"string",format:"uuid"};
const paramsSchema={type:"object",required:["tenantId"],additionalProperties:false,properties:{tenantId:uuid}};
const querySchema={querystring:{type:"object",required:["from","to"],additionalProperties:false,properties:{
 from:{type:"string",format:"date"},to:{type:"string",format:"date"},
 status:{type:"string",enum:["active","open","assigned","in_progress","completed","cancelled"]}
}}};
const invalid=(message:string)=>({statusCode:400,body:{error:{code:"INVALID_CALENDAR_RANGE",message}}});

function dayNumber(value:string):number {
 const year=Number(value.slice(0,4));
 const month=Number(value.slice(5,7));
 const day=Number(value.slice(8,10));
 return Date.UTC(year,month-1,day)/86_400_000;
}

export async function registerCareCalendarRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 app.get<{Params:TenantParams;Querystring:CalendarQuery}>(
  "/api/v1/tenants/:tenantId/care-calendar",
  {schema:{params:paramsSchema,...querySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"care_task:read",async(client,actor)=>{
   const {from,to,status}=req.query;
   const span=dayNumber(to)-dayNumber(from);
   if(span<0||span>89)return invalid("Rentang kalender harus berurutan dan maksimal 90 hari.");
   reply.header("Cache-Control","no-store");
   const rows=await client.query(`SELECT
     task.id,task.planting_cycle_id AS "plantingCycleId",
     task.task_type AS "taskType",task.title,task.description,task.priority,task.status,
     task.scheduled_for AS "scheduledFor",task.due_at AS "dueAt",
     task.assigned_membership_id AS "assignedMembershipId",
     task.created_at AS "createdAt",
     cycle.name AS "cycleName",cycle.planted_on AS "plantedOn",
     crop.id AS "cropId",crop.name AS "cropName",
     plot.id AS "plotId",plot.name AS "plotName",
     farm.id AS "farmId",farm.name AS "farmName",
     COALESCE(task.scheduled_for,task.due_at) AS "calendarAt"
    FROM care_tasks task
    JOIN planting_cycles cycle ON cycle.tenant_id=task.tenant_id AND cycle.id=task.planting_cycle_id
    JOIN crops crop ON crop.id=cycle.crop_id
    JOIN plots plot ON plot.tenant_id=cycle.tenant_id AND plot.id=cycle.plot_id
    JOIN farms farm ON farm.tenant_id=plot.tenant_id AND farm.id=plot.farm_id
    WHERE task.tenant_id=$1
      AND COALESCE(task.scheduled_for,task.due_at) >= ($2::date::timestamp AT TIME ZONE 'Asia/Jakarta')
      AND COALESCE(task.scheduled_for,task.due_at) < (($3::date+1)::timestamp AT TIME ZONE 'Asia/Jakarta')
      AND ($4::text IS NULL OR ($4::text='active' AND task.status IN ('open','assigned','in_progress')) OR task.status=$4)
    ORDER BY COALESCE(task.scheduled_for,task.due_at),farm.name,plot.name,task.created_at
    LIMIT 500`,[actor.tenantId,from,to,status??null]);
   return {body:{data:rows.rows,meta:{from,to,status:status??"all",count:rows.rowCount??rows.rows.length,limit:500}}};
  })
 );
}
