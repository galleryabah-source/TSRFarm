import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type SyncParams = { tenantId: string };
type SyncQuery = { after?: string; limit?: number };
type SyncMetric = { cropMetricId: string; numericValue?: number; textValue?: string; booleanValue?: boolean; unit?: string };
type ObservationPayload = { cycleId: string; observedAt: string; summary?: string; notes?: string; metrics?: SyncMetric[] };
type SyncOperation = { operationId: string; type: "observation.create"; payload: ObservationPayload };
type SyncBatch = { operations: SyncOperation[] };

const uuid = { type: "string", format: "uuid" };
const paramsSchema = { type: "object", required: ["tenantId"], properties: { tenantId: uuid }, additionalProperties: false };
const metricSchema = { type: "object", required: ["cropMetricId"], additionalProperties: false, properties: {
  cropMetricId: uuid, numericValue: { type: "number" }, textValue: { type: "string", maxLength: 500 },
  booleanValue: { type: "boolean" }, unit: { type: "string", maxLength: 40 }
} };
const batchSchema = { body: { type: "object", required: ["operations"], additionalProperties: false, properties: {
  operations: { type: "array", minItems: 1, maxItems: 50, items: { type: "object",
    required: ["operationId", "type", "payload"], additionalProperties: false, properties: {
      operationId: uuid, type: { type: "string", enum: ["observation.create"] },
      payload: { type: "object", required: ["cycleId", "observedAt"], additionalProperties: false, properties: {
        cycleId: uuid, observedAt: { type: "string", format: "date-time" },
        summary: { type: "string", maxLength: 500 }, notes: { type: "string", maxLength: 4000 },
        metrics: { type: "array", maxItems: 50, items: metricSchema }
      } }
    } } }
} } };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a],[b]) => a.localeCompare(b));
    return `{${entries.map(([key,item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const hash = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex");
function deterministicMutationId(tenantId: string, deviceId: string, operationId: string): string {
  const digest = createHash("sha256").update("tsrfarm:offline-observation-mutation:v1:")
    .update(tenantId).update(":").update(deviceId).update(":").update(operationId).digest();
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20,32);
}
const errorResult = (operationId: string, code: string, message: string) => ({
  operationId, status: "rejected" as const, code, message
});

export async function registerSyncRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.post<{Params:SyncParams;Body:SyncBatch}>("/api/v1/tenants/:tenantId/sync/batches",
    {schema:{params:paramsSchema,...batchSchema}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sync:push",async(client,actor)=>{
      const credentialHeader = req.headers["x-device-credential"];
      const credentialMatch = typeof credentialHeader === "string"
        ? /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i.exec(credentialHeader)
        : null;
      if (!credentialMatch) return { statusCode: 401, body: { error: { code: "DEVICE_CREDENTIAL_REQUIRED", message: "Kredensial perangkat yang valid diperlukan." } } };
      const credentialId = credentialMatch[1];
      const presentedSecretHash = createHash("sha256").update(credentialMatch[2]).digest();
      const deviceAuth = await client.query(
        `SELECT c.id,c.secret_hash,d.id AS device_id,d.assigned_membership_id
         FROM sync_device_credentials c
         JOIN sync_devices d ON d.tenant_id=c.tenant_id AND d.id=c.device_id
         WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active'
           AND (c.expires_at IS NULL OR c.expires_at>now()) AND d.status='active'
         FOR SHARE OF c,d`,
        [actor.tenantId, credentialId]
      );
      const deviceRow = deviceAuth.rows[0];
      if (!deviceRow || !Buffer.isBuffer(deviceRow.secret_hash) || deviceRow.secret_hash.length !== presentedSecretHash.length || !timingSafeEqual(deviceRow.secret_hash, presentedSecretHash)) {
        return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };
      }
      const deviceId = deviceRow.device_id as string;
      if (deviceRow.assigned_membership_id && deviceRow.assigned_membership_id !== actor.membershipId) {
        return { statusCode: 403, body: { error: { code: "DEVICE_ASSIGNMENT_MISMATCH", message: "Perangkat ini ditugaskan kepada anggota tenant lain." } } };
      }
      await client.query("UPDATE sync_device_credentials SET last_used_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, credentialId]);
      await client.query("UPDATE sync_devices SET last_seen_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, deviceId]);

      const results: Array<Record<string, unknown>> = [];
      for (const operation of req.body.operations) {
        const payloadHash = hash({ type: operation.type, payload: operation.payload });
        const prior = await client.query(
          "SELECT payload_hash,status,result FROM sync_operations WHERE tenant_id=$1 AND verified_device_id=$2 AND operation_id=$3",
          [actor.tenantId,deviceId,operation.operationId]
        );
        if (prior.rows[0]) {
          if (prior.rows[0].payload_hash !== payloadHash) {
            results.push({operationId:operation.operationId,status:"conflict",code:"OPERATION_ID_REUSED",message:"operationId sudah digunakan untuk payload berbeda."});
          } else {
            results.push({...prior.rows[0].result,replayed:true});
          }
          continue;
        }

        await client.query("SAVEPOINT sync_operation");
        let result: Record<string, unknown> | undefined;
        try {
          const p=operation.payload;
          const cycleResult=await client.query(
            "SELECT id,crop_id,status FROM planting_cycles WHERE id=$1 AND tenant_id=$2",
            [p.cycleId,actor.tenantId]
          );
          const cycle=cycleResult.rows[0];
          if (!cycle) {
            result=errorResult(operation.operationId,"CYCLE_NOT_FOUND","Siklus tanam tidak ditemukan.");
          } else if (cycle.status !== "active") {
            result=errorResult(operation.operationId,"CYCLE_NOT_ACTIVE","Observasi hanya dapat ditambahkan pada siklus aktif.");
          } else {
            const metrics=p.metrics??[];
            if (metrics.some(m=>[m.numericValue,m.textValue,m.booleanValue].filter(v=>v!==undefined).length!==1)) {
              result=errorResult(operation.operationId,"INVALID_METRIC_VALUE","Setiap metrik harus memiliki tepat satu nilai.");
            } else {
              const ids=metrics.map(m=>m.cropMetricId);
              if (new Set(ids).size!==ids.length) {
                result=errorResult(operation.operationId,"DUPLICATE_METRIC","Metrik yang sama tidak boleh dikirim dua kali.");
              } else {
                const valid=ids.length ? await client.query(
                  "SELECT id,value_type FROM crop_metrics WHERE crop_id=$1 AND is_active=true AND id=ANY($2::uuid[])",
                  [cycle.crop_id,ids]
                ) : {rows:[]};
                const types=new Map(valid.rows.map((row:{id:string;value_type:string})=>[row.id,row.value_type]));
                const mismatch=valid.rows.length!==ids.length || metrics.some(m=>{
                  const supplied=m.numericValue!==undefined?"number":m.textValue!==undefined?"text":"boolean";
                  return types.get(m.cropMetricId)!==supplied;
                });
                if (mismatch) {
                  result=errorResult(operation.operationId,"INVALID_CROP_METRIC","Metrik tidak aktif, bukan milik tanaman, atau tipe nilainya tidak sesuai.");
                } else {
                  const clientMutationId=deterministicMutationId(actor.tenantId,deviceId,operation.operationId);
                  const observationHash=createHash("sha256").update(JSON.stringify({
                    cycleId:cycle.id,observedAt:p.observedAt,summary:p.summary??null,
                    notes:p.notes??null,metrics
                  })).digest("hex");
                  const inserted=await client.query(
                    `INSERT INTO observations
                      (tenant_id,planting_cycle_id,observed_at,source,summary,notes,observer_id,client_mutation_id,request_hash)
                     VALUES ($1,$2,$3,'manual',$4,$5,$6,$7,$8)
                     ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING
                     RETURNING id`,
                    [actor.tenantId,cycle.id,p.observedAt,p.summary??null,p.notes??null,actor.userId,clientMutationId,observationHash]
                  );
                  let observationId=inserted.rows[0]?.id as string|undefined;
                  let replayed=false;
                  if (!observationId) {
                    const existing=await client.query(
                      "SELECT id,request_hash FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2",
                      [actor.tenantId,clientMutationId]
                    );
                    if (!existing.rows[0] || existing.rows[0].request_hash!==observationHash) {
                      result={operationId:operation.operationId,status:"conflict",code:"OBSERVATION_IDEMPOTENCY_CONFLICT",message:"ID operasi telah dipakai oleh observasi dengan payload berbeda."};
                    } else {
                      observationId=existing.rows[0].id; replayed=true;
                    }
                  }
                  if (observationId) {
                    if (!replayed) {
                      for (const metric of metrics) await client.query(
                        `INSERT INTO observation_metrics
                          (tenant_id,observation_id,crop_metric_id,numeric_value,text_value,boolean_value,unit)
                         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                        [actor.tenantId,observationId,metric.cropMetricId,metric.numericValue??null,metric.textValue??null,metric.booleanValue??null,metric.unit??null]
                      );
                      await client.query(
                        "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,'observation.synced','observation',$3,$4)",
                        [actor.tenantId,actor.userId,observationId,req.id]
                      );
                    }
                    result={operationId:operation.operationId,status:"accepted",resourceId:observationId,replayed};
                  }
                }
              }
            }
          }
          await client.query("RELEASE SAVEPOINT sync_operation");
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT sync_operation");
          await client.query("RELEASE SAVEPOINT sync_operation");
          req.log.error({eventCode:"SYNC_OPERATION_FAILED",requestId:req.id,operationId:operation.operationId,errorName:error instanceof Error?error.name:"UnknownError"},"sync operation failed");
          result=errorResult(operation.operationId,"OPERATION_PROCESSING_FAILED","Operasi tidak dapat diproses; operasi dapat dicoba kembali.");
        }

        let finalResult = result ?? errorResult(operation.operationId,"OPERATION_PROCESSING_FAILED","Operasi tidak dapat diproses.");
        const stored=await client.query(
          `INSERT INTO sync_operations
            (tenant_id,device_id,verified_device_id,operation_id,operation_type,payload_hash,status,result,actor_user_id)
           VALUES ($1,$2,$2,$3,$4,$5,$6,$7::jsonb,$8)
           ON CONFLICT (tenant_id,verified_device_id,operation_id) WHERE verified_device_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [actor.tenantId,deviceId,operation.operationId,operation.type,payloadHash,
            finalResult.status==="accepted"?"accepted":"rejected",JSON.stringify(finalResult),actor.userId]
        );
        if (!stored.rows[0]) {
          const raced=await client.query(
            "SELECT payload_hash,result FROM sync_operations WHERE tenant_id=$1 AND verified_device_id=$2 AND operation_id=$3",
            [actor.tenantId,deviceId,operation.operationId]
          );
          if (raced.rows[0]?.payload_hash===payloadHash) finalResult={...raced.rows[0].result,replayed:true};
          else finalResult={operationId:operation.operationId,status:"conflict",code:"OPERATION_ID_REUSED",message:"operationId sudah digunakan untuk payload berbeda."};
        }
        results.push(finalResult);
      }
      const counts={
        accepted:results.filter(r=>r.status==="accepted").length,
        rejected:results.filter(r=>r.status==="rejected").length,
        conflict:results.filter(r=>r.status==="conflict").length
      };
      return {body:{data:{deviceId,results,counts}}};
    }));

  app.get<{Params:SyncParams;Querystring:SyncQuery}>("/api/v1/tenants/:tenantId/sync/changes",
    {schema:{params:paramsSchema,querystring:{type:"object",properties:{
      after:{type:"string",pattern:"^(0|[1-9][0-9]*)$",maxLength:19},limit:{type:"integer",minimum:1,maximum:200}
    },additionalProperties:false}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"sync:pull",async(client,actor)=>{
      const after=BigInt(req.query.after??"0");
      if (after > 9223372036854775807n) return {statusCode:400,body:{error:{code:"INVALID_SYNC_CURSOR",message:"Cursor sinkronisasi berada di luar rentang yang didukung."}}};
      const limit=req.query.limit??100;
      const rows=await client.query(
        `SELECT change_cursor::text AS cursor,entity_type AS "entityType",entity_id AS "entityId",
          change_type AS "changeType",payload,created_at AS "createdAt"
         FROM sync_changes WHERE tenant_id=$1 AND change_cursor>$2::bigint
         ORDER BY change_cursor ASC LIMIT $3`,
        [actor.tenantId,after.toString(),limit]
      );
      const nextCursor=rows.rows.length ? rows.rows[rows.rows.length-1]?.cursor : after.toString();
      return {body:{data:rows.rows,nextCursor,hasMore:rows.rows.length===limit}};
    }));
}
