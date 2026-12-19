import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";
import { authenticateSyncDevice, isAuthenticatedSyncDevice } from "../auth/sync-device.js";
type TenantParams = { tenantId: string };
type SessionParams = TenantParams & { sessionId: string };
type PageQuery = { after?: string; limit?: number };
type CompleteBody = { appliedItemCount: number; lastItemCursor: string };
type InvalidateBody = { reason: string };
const uuid = { type: "string", format: "uuid" };
const tenantParams = { type: "object", required: ["tenantId"], properties: { tenantId: uuid }, additionalProperties: false };
const sessionParams = { type: "object", required: ["tenantId","sessionId"], properties: { tenantId: uuid,sessionId: uuid }, additionalProperties: false };
export async function registerBootstrapRoutes(app: FastifyInstance,pool: Pool): Promise<void> {
 app.post<{Params:TenantParams}>("/api/v1/tenants/:tenantId/sync/bootstrap",{schema:{params:tenantParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sync:pull",async(client,actor)=>{
  const deviceAuth=await authenticateSyncDevice(req,client,actor);
  if(!isAuthenticatedSyncDevice(deviceAuth)) return deviceAuth;
  const {deviceId}=deviceAuth;
  // Share the same transaction-level tenant mutex as change-feed triggers.
  // Authorization already holds the tenant FOR SHARE row lock; an advisory
  // fence avoids upgrading that lock while preserving snapshot/write ordering.
  await client.query(
   "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text,0))",
   [actor.tenantId]
  );
  const w=await client.query("SELECT COALESCE(MAX(change_cursor),0)::text AS watermark FROM sync_changes WHERE tenant_id=$1",[actor.tenantId]);
  const watermark=w.rows[0]?.watermark??"0";

  // Estimate the fixed six-table snapshot inside PostgreSQL before creating any
  // session or item rows. The per-tenant transaction advisory fence above keeps tracked writes
  // from crossing the watermark/preflight/materialization boundary.
  const estimate=await client.query(
   `WITH source_rows AS (
      SELECT octet_length(to_jsonb(src)::text)::bigint AS payload_bytes FROM tsrfarm.farms src WHERE tenant_id=$1
      UNION ALL
      SELECT octet_length(to_jsonb(src)::text)::bigint FROM tsrfarm.plots src WHERE tenant_id=$1
      UNION ALL
      SELECT octet_length(to_jsonb(src)::text)::bigint FROM tsrfarm.planting_cycles src WHERE tenant_id=$1
      UNION ALL
      SELECT octet_length(to_jsonb(src)::text)::bigint FROM tsrfarm.planting_cycle_events src WHERE tenant_id=$1
      UNION ALL
      SELECT octet_length(to_jsonb(src)::text)::bigint FROM tsrfarm.observations src WHERE tenant_id=$1
      UNION ALL
      SELECT octet_length(to_jsonb(src)::text)::bigint FROM tsrfarm.observation_metrics src WHERE tenant_id=$1
    )
    SELECT count(*)::text AS item_count,
      COALESCE(sum(payload_bytes),0)::text AS payload_bytes
    FROM source_rows`,
   [actor.tenantId]
  );
  const estimatedItemCount=BigInt(estimate.rows[0]?.item_count??"0");
  const estimatedPayloadBytes=estimate.rows[0]?.payload_bytes??"0";
  // item_count is currently INTEGER in the schema. Reject before writes rather
  // than allowing a cast overflow or partially materialized snapshot.
  if(estimatedItemCount>2147483647n) return {statusCode:413,body:{error:{code:"BOOTSTRAP_SNAPSHOT_TOO_LARGE",message:"Jumlah item snapshot melampaui kapasitas representasi skema."}}};

  const s=await client.query("INSERT INTO sync_bootstrap_sessions(tenant_id,created_by,cursor_watermark,verified_device_id) VALUES($1,$2,$3::bigint,$4) RETURNING id,expires_at AS \"expiresAt\"",[actor.tenantId,actor.userId,watermark,deviceId]);
  const sessionId=s.rows[0].id as string;
  const tables=[["farm","farms"],["plot","plots"],["planting_cycle","planting_cycles"],["planting_cycle_event","planting_cycle_events"],["observation","observations"],["observation_metric","observation_metrics"]] as const;
  for(const [entityType,table] of tables) {
   const sql="INSERT INTO sync_bootstrap_items(session_id,tenant_id,entity_type,entity_id,payload) SELECT $1,$2,$3,id,to_jsonb(src) FROM tsrfarm."+table+" src WHERE tenant_id=$2";
   await client.query(sql,[sessionId,actor.tenantId,entityType]);
  }
  const c=await client.query(
   "SELECT count(*)::text AS item_count, COALESCE(sum(octet_length(payload::text)::bigint),0)::text AS payload_bytes FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2",
   [actor.tenantId,sessionId]
  );
  const actualItemCount=c.rows[0]?.item_count??"0";
  const actualPayloadBytes=c.rows[0]?.payload_bytes??"0";
  if(actualItemCount!==estimatedItemCount.toString() || actualPayloadBytes!==estimatedPayloadBytes) {
   // Throwing makes withTenantContext roll back the entire tenant transaction:
   // no session or partial item set can be committed on accounting drift.
   throw new Error("BOOTSTRAP_SNAPSHOT_PREFLIGHT_MISMATCH");
  }
  await client.query(
   "UPDATE sync_bootstrap_sessions SET item_count=$1::integer,payload_bytes=$2::bigint WHERE id=$3 AND tenant_id=$4",
   [actualItemCount,actualPayloadBytes,sessionId,actor.tenantId]
  );
  return {statusCode:201,body:{data:{sessionId,cursorWatermark:watermark,itemCount:Number(actualItemCount),payloadBytes:actualPayloadBytes,expiresAt:s.rows[0].expiresAt,pageSize:200}}};
 }));
 app.post<{Params:SessionParams;Body:CompleteBody}>("/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/complete",
 {schema:{params:sessionParams,body:{type:"object",required:["appliedItemCount","lastItemCursor"],additionalProperties:false,properties:{appliedItemCount:{type:"integer",minimum:0,maximum:2147483647},lastItemCursor:{type:"string",pattern:"^(0|[1-9][0-9]*)$",maxLength:19}}}}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sync:pull",async(client,actor)=>{
  const deviceAuth=await authenticateSyncDevice(req,client,actor);
  if(!isAuthenticatedSyncDevice(deviceAuth)) return deviceAuth;
  const {deviceId}=deviceAuth;
  if(BigInt(req.body.lastItemCursor)>9223372036854775807n) return {statusCode:400,body:{error:{code:"INVALID_BOOTSTRAP_CURSOR",message:"Cursor bootstrap di luar rentang."}}};
  const locked=await client.query(
   "SELECT id,item_count,completed_at,invalidated_at,expires_at FROM sync_bootstrap_sessions WHERE id=$1 AND tenant_id=$2 AND verified_device_id=$3 FOR UPDATE",
   [req.params.sessionId,actor.tenantId,deviceId]
  );
  const session=locked.rows[0];
  if(!session) return {statusCode:404,body:{error:{code:"BOOTSTRAP_SESSION_NOT_FOUND",message:"Sesi bootstrap tidak ditemukan."}}};
  const actual=await client.query(
   "SELECT count(*)::text AS item_count,COALESCE(max(item_cursor),0)::text AS last_cursor FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2",
   [actor.tenantId,session.id]
  );
  const actualCount=actual.rows[0]?.item_count??"0";
  const actualCursor=actual.rows[0]?.last_cursor??"0";
  if(actualCount!==String(session.item_count) || actualCount!==String(req.body.appliedItemCount) || actualCursor!==req.body.lastItemCursor) {
   return {statusCode:409,body:{error:{code:"BOOTSTRAP_COMPLETION_MISMATCH",message:"Jumlah item atau cursor konfirmasi tidak sesuai dengan snapshot server."}}};
  }
  if(session.completed_at) return {body:{data:{sessionId:session.id,status:"complete",itemCount:Number(actualCount),lastItemCursor:actualCursor,idempotent:true}}};
  if(session.invalidated_at || new Date(session.expires_at).getTime()<=Date.now()) {
   return {statusCode:409,body:{error:{code:"BOOTSTRAP_SESSION_NOT_AVAILABLE",message:"Sesi bootstrap telah kedaluwarsa atau dibatalkan."}}};
  }
  await client.query("UPDATE sync_bootstrap_sessions SET completed_at=now() WHERE tenant_id=$1 AND id=$2 AND completed_at IS NULL AND invalidated_at IS NULL",[actor.tenantId,session.id]);
  await client.query(
   "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata) VALUES ($1,$2,'sync_bootstrap.completed','sync_bootstrap_session',$3,$4,$5::jsonb)",
   [actor.tenantId,actor.userId,session.id,req.id,JSON.stringify({membershipId:actor.membershipId,deviceId,itemCount:Number(actualCount),lastItemCursor:actualCursor})]
  );
  return {body:{data:{sessionId:session.id,status:"complete",itemCount:Number(actualCount),lastItemCursor:actualCursor,idempotent:false}}};
 }));

 app.post<{Params:SessionParams;Body:InvalidateBody}>("/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/invalidate",
 {schema:{params:sessionParams,body:{type:"object",required:["reason"],additionalProperties:false,properties:{reason:{type:"string"}}}}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"device:manage",async(client,actor)=>{
  if(actor.role!=="owner" && actor.role!=="admin") return {statusCode:403,body:{error:{code:"BOOTSTRAP_ADMIN_REQUIRED",message:"Hanya owner atau admin tenant yang dapat membatalkan sesi bootstrap."}}};
  const reason=req.body.reason.trim();
  if(reason.length<3 || reason.length>500 || /[\u0000-\u001f\u007f]/.test(reason)) {
   return {statusCode:400,body:{error:{code:"INVALID_BOOTSTRAP_INVALIDATION_REASON",message:"Alasan pembatalan harus 3–500 karakter dan tidak mengandung karakter kontrol."}}};
  }
  const locked=await client.query(
   "SELECT id,completed_at,invalidated_at FROM sync_bootstrap_sessions WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
   [req.params.sessionId,actor.tenantId]
  );
  const session=locked.rows[0];
  if(!session) return {statusCode:404,body:{error:{code:"BOOTSTRAP_SESSION_NOT_FOUND",message:"Sesi bootstrap tidak ditemukan."}}};
  if(session.completed_at) return {statusCode:409,body:{error:{code:"BOOTSTRAP_SESSION_ALREADY_COMPLETED",message:"Sesi yang sudah selesai tidak dapat dibatalkan."}}};
  if(session.invalidated_at) return {body:{data:{sessionId:session.id,status:"invalidated",idempotent:true}}};
  await client.query(
   "UPDATE sync_bootstrap_sessions SET invalidated_at=now() WHERE tenant_id=$1 AND id=$2 AND completed_at IS NULL AND invalidated_at IS NULL",
   [actor.tenantId,session.id]
  );
  await client.query(
   "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata) VALUES ($1,$2,'sync_bootstrap.invalidated','sync_bootstrap_session',$3,$4,$5::jsonb)",
   [actor.tenantId,actor.userId,session.id,req.id,JSON.stringify({membershipId:actor.membershipId,reason})]
  );
  return {body:{data:{sessionId:session.id,status:"invalidated",idempotent:false}}};
 }));

 app.get<{Params:SessionParams;Querystring:PageQuery}>("/api/v1/tenants/:tenantId/sync/bootstrap/:sessionId/items",
 {schema:{params:sessionParams,querystring:{type:"object",properties:{after:{type:"string",pattern:"^(0|[1-9][0-9]*)$",maxLength:19},limit:{type:"integer",minimum:1,maximum:200}},additionalProperties:false}}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sync:pull",async(client,actor)=>{
  const deviceAuth=await authenticateSyncDevice(req,client,actor);
  if(!isAuthenticatedSyncDevice(deviceAuth)) return deviceAuth;
  const {deviceId}=deviceAuth;
  const after=BigInt(req.query.after??"0");
  if(after>9223372036854775807n) return {statusCode:400,body:{error:{code:"INVALID_BOOTSTRAP_CURSOR",message:"Cursor bootstrap di luar rentang."}}};
  const sr=await client.query("SELECT id,cursor_watermark::text AS \"cursorWatermark\",item_count AS \"itemCount\",expires_at AS \"expiresAt\" FROM sync_bootstrap_sessions WHERE id=$1 AND tenant_id=$2 AND expires_at>now() AND completed_at IS NULL AND invalidated_at IS NULL AND verified_device_id=$3 FOR SHARE",[req.params.sessionId,actor.tenantId,deviceId]);
  const session=sr.rows[0];
  if(!session) return {statusCode:404,body:{error:{code:"BOOTSTRAP_SESSION_NOT_FOUND",message:"Sesi bootstrap tidak ditemukan atau kedaluwarsa."}}};
  const limit=req.query.limit??100;
  const r=await client.query("SELECT item_cursor::text AS cursor,entity_type AS \"entityType\",entity_id AS \"entityId\",payload FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2 AND item_cursor>$3::bigint ORDER BY item_cursor ASC LIMIT $4",[actor.tenantId,session.id,after.toString(),limit+1]);
  const hasMore=r.rows.length>limit;
  const data=hasMore?r.rows.slice(0,limit):r.rows;
  const nextCursor=data.length?data[data.length-1]?.cursor:after.toString();
  return {body:{data,page:{nextCursor,hasMore,cursorWatermark:session.cursorWatermark,itemCount:session.itemCount,expiresAt:session.expiresAt}}};
 }));
}
