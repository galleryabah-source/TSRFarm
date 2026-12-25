import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type Params = { tenantId: string; taskId: string; assetId?: string };
type UploadBody = { contentType: string; sizeBytes: number; caption?: string };
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object", required: ["tenantId", "taskId"], additionalProperties: false,
  properties: { tenantId: uuid, taskId: uuid }
};
const confirmParamsSchema = {
  type: "object", required: ["tenantId", "taskId", "assetId"], additionalProperties: false,
  properties: { tenantId: uuid, taskId: uuid, assetId: uuid }
};
const uploadBodySchema = { body: {
  type: "object", required: ["contentType", "sizeBytes"], additionalProperties: false,
  properties: {
    contentType: { type: "string", enum: ["image/jpeg", "image/png", "image/webp", "image/avif"] },
    sizeBytes: { type: "integer", minimum: 1, maximum: 5242880 },
    caption: { type: "string", maxLength: 240 }
  }
} };
const invalid = (code: string, message: string, statusCode = 400): TenantResult =>
  ({ statusCode, body: { error: { code, message } } });
const missing = (): TenantResult =>
  ({ statusCode: 404, body: { error: { code: "RESOURCE_NOT_FOUND", message: "Tugas perawatan tidak ditemukan." } } });

const BUCKET = "tsrfarm-private-evidence";
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif"
};

function storageConfig(): { baseUrl: string; serviceKey: string } | null {
  const rawUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!rawUrl || !serviceKey) return null;
  try {
    const parsed = new URL(rawUrl);
    const localHttp = parsed.protocol === "http:" &&
      ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !localHttp) return null;
    return { baseUrl: parsed.origin, serviceKey };
  } catch {
    return null;
  }
}

function storagePathSegment(value: string): string {
  return value.split("/").map(segment => encodeURIComponent(segment)).join("/");
}

async function storageRequest(
  config: { baseUrl: string; serviceKey: string },
  path: string,
  init: RequestInit
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("apikey", config.serviceKey);
  headers.set("authorization", `Bearer ${config.serviceKey}`);
  return fetch(`${config.baseUrl}/storage/v1${path}`, {
    ...init,
    signal: AbortSignal.timeout(10_000),
    headers
  });
}

function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0,4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return "image/webp";
  if (bytes.length >= 16 &&
      String.fromCharCode(...bytes.slice(4,8)) === "ftyp" &&
      /avif|avis/.test(String.fromCharCode(...bytes.slice(8,32)))) return "image/avif";
  return null;
}

function storageErrorMessage(): TenantResult {
  return invalid("EVIDENCE_STORAGE_UNAVAILABLE",
    "Penyimpanan bukti lapangan belum tersedia atau gagal dihubungi.", 503);
}

export async function registerCareTaskMediaRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: Params }>(
    "/api/v1/tenants/:tenantId/care-tasks/:taskId/media",
    { schema: { params: paramsSchema } },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "care_task:read",
      async (client, actor) => {
        const config = storageConfig();
        const task = await client.query(
          "SELECT id FROM care_tasks WHERE tenant_id=$1 AND id=$2",
          [actor.tenantId,req.params.taskId]
        );
        if (!task.rows[0]) return missing();
        const assets = await client.query<{
          id: string; storage_bucket: string; storage_path: string;
          content_type: string; size_bytes: string; caption: string | null;
          uploaded_at: string;
        }>(
          `SELECT id,storage_bucket,storage_path,content_type,size_bytes,caption,uploaded_at
           FROM care_task_media_assets
           WHERE tenant_id=$1 AND care_task_id=$2
           ORDER BY uploaded_at DESC,id DESC LIMIT 50`,
          [actor.tenantId,req.params.taskId]
        );
        if (assets.rows.length > 0 && !config) return storageErrorMessage();
        const data = [];
        for (const asset of assets.rows) {
          let response: Response;
          try {
            response = await storageRequest(
              config!,
              `/object/sign/${asset.storage_bucket}/${storagePathSegment(asset.storage_path)}`,
              { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expiresIn: 300 }) }
            );
          } catch {
            return storageErrorMessage();
          }
          if (!response.ok) return storageErrorMessage();
          let signed: { signedURL?: string; signedUrl?: string };
          try { signed = await response.json() as typeof signed; } catch { return storageErrorMessage(); }
          const signedPath = signed.signedURL ?? signed.signedUrl;
          if (!signedPath) return storageErrorMessage();
          const viewUrl = signedPath.startsWith("http")
            ? signedPath
            : `${config!.baseUrl}/storage/v1${signedPath.startsWith("/") ? signedPath : `/${signedPath}`}`;
          data.push({
            id: asset.id, contentType: asset.content_type, sizeBytes: Number(asset.size_bytes),
            caption: asset.caption, uploadedAt: asset.uploaded_at, viewUrl,
            viewUrlExpiresInSeconds: 300
          });
        }
        return { body: { data } };
      }
    )
  );

  app.post<{ Params: Params; Body: UploadBody }>(
    "/api/v1/tenants/:tenantId/care-tasks/:taskId/media/upload-intents",
    { schema: { params: paramsSchema, ...uploadBodySchema } },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "care_task:complete",
      async (client, actor) => {
        const config = storageConfig();
        if (!config) return storageErrorMessage();

        const taskResult = await client.query<{
          id: string; planting_cycle_id: string; status: string;
          assigned_membership_id: string | null;
        }>(
          `SELECT id,planting_cycle_id,status,assigned_membership_id
           FROM care_tasks WHERE tenant_id=$1 AND id=$2 FOR SHARE`,
          [actor.tenantId, req.params.taskId]
        );
        const task = taskResult.rows[0];
        if (!task) return missing();
        if (actor.role === "field_worker" && task.assigned_membership_id !== actor.membershipId) {
          return invalid("TASK_NOT_ASSIGNED_TO_ACTOR",
            "Petugas hanya dapat mengunggah bukti untuk tugas yang ditugaskan kepadanya.", 403);
        }
        if (!["assigned", "in_progress", "completed"].includes(task.status)) {
          return invalid("INVALID_TASK_STATE", "Bukti hanya dapat ditambahkan pada tugas yang ditugaskan, dikerjakan, atau selesai.", 409);
        }

        const id = randomUUID();
        const contentType = req.body.contentType;
        const extension = EXTENSION[contentType];
        const storagePath =
          `tenants/${actor.tenantId}/cycles/${task.planting_cycle_id}/care-tasks/${task.id}/${id}.${extension}`;
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
        // Obtain a valid, short-lived Storage upload capability before writing
        // the intent. If Storage is unavailable, the tenant transaction must
        // not commit an unusable upload-intent row.
        let response: Response;
        try {
          response = await storageRequest(
            config,
            `/object/upload/sign/${BUCKET}/${storagePathSegment(storagePath)}`,
            { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ upsert: false }) }
          );
        } catch {
          return storageErrorMessage();
        }
        if (!response.ok) return storageErrorMessage();
        let payload: { token?: string; url?: string; signedURL?: string };
        try { payload = await response.json() as typeof payload; } catch { return storageErrorMessage(); }
        if (!payload.token) return storageErrorMessage();

        const encodedPath = storagePathSegment(storagePath);
        const uploadUrl = payload.signedURL ?? payload.url ??
          `${config.baseUrl}/storage/v1/object/upload/sign/${BUCKET}/${encodedPath}?token=${encodeURIComponent(payload.token)}`;
        const absoluteUploadUrl = uploadUrl.startsWith("http")
          ? uploadUrl
          : `${config.baseUrl}/storage/v1${uploadUrl.startsWith("/") ? uploadUrl : `/${uploadUrl}`}`;

        // Persist only after Storage has issued a usable token. If this insert
        // fails, withTenantContext rolls back and the URL is never returned.
        await client.query(
          `INSERT INTO care_task_media_upload_intents
           (id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
            content_type,expected_size_bytes,caption,created_by_membership_id,expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [id,actor.tenantId,task.planting_cycle_id,task.id,BUCKET,storagePath,
            contentType,req.body.sizeBytes,req.body.caption ?? null,actor.membershipId,expiresAt]
        );
        return {
          statusCode: 201,
          body: { data: {
            assetId: id, bucket: BUCKET, storagePath, contentType,
            sizeBytes: req.body.sizeBytes, expiresAt: expiresAt.toISOString(),
            uploadMethod: "PUT", uploadUrl: absoluteUploadUrl
          } }
        };
      }
    )
  );

  app.post<{ Params: Params }>(
    "/api/v1/tenants/:tenantId/care-tasks/:taskId/media/:assetId/confirm",
    { schema: { params: confirmParamsSchema } },
    (req, reply) => withTenantContext(
      req, reply, pool, req.params.tenantId, "care_task:complete",
      async (client, actor) => {
        const config = storageConfig();
        if (!config) return storageErrorMessage();

        const intentResult = await client.query<{
          id: string; planting_cycle_id: string; care_task_id: string;
          storage_bucket: string; storage_path: string; content_type: string;
          expected_size_bytes: string; caption: string | null;
          created_by_membership_id: string; expired: boolean; consumed_at: string | null;
          assigned_membership_id: string | null;
        }>(
          `SELECT i.id,i.planting_cycle_id,i.care_task_id,i.storage_bucket,i.storage_path,
                  i.content_type,i.expected_size_bytes,i.caption,i.created_by_membership_id,
                  (i.expires_at <= clock_timestamp()) AS expired,i.consumed_at,
                  t.assigned_membership_id
           FROM care_task_media_upload_intents i
           JOIN care_tasks t ON t.tenant_id=i.tenant_id
             AND t.planting_cycle_id=i.planting_cycle_id AND t.id=i.care_task_id
           WHERE i.tenant_id=$1 AND i.care_task_id=$2 AND i.id=$3
           FOR UPDATE OF i`,
          [actor.tenantId,req.params.taskId,req.params.assetId]
        );
        const intent = intentResult.rows[0];
        if (!intent) return invalid("UPLOAD_INTENT_NOT_FOUND", "Izin unggah tidak ditemukan.", 404);
        if (actor.role === "field_worker" &&
            (intent.created_by_membership_id !== actor.membershipId ||
             intent.assigned_membership_id !== actor.membershipId)) {
          return invalid("UPLOAD_INTENT_ACCESS_DENIED", "Izin unggah bukan milik petugas yang ditugaskan.", 403);
        }
        if (intent.consumed_at) {
          const existingAsset = await client.query(
            `SELECT id,planting_cycle_id AS "plantingCycleId",care_task_id AS "careTaskId",
                    storage_bucket AS "storageBucket",storage_path AS "storagePath",
                    content_type AS "contentType",size_bytes AS "sizeBytes",caption,
                    uploaded_at AS "uploadedAt",created_at AS "createdAt"
             FROM care_task_media_assets
             WHERE tenant_id=$1 AND care_task_id=$2 AND id=$3`,
            [actor.tenantId,req.params.taskId,intent.id]
          );
          if (existingAsset.rows[0]) {
            return { statusCode: 200, body: { data: existingAsset.rows[0], replayed: true } };
          }
          return invalid("UPLOAD_INTENT_ALREADY_USED",
            "Izin unggah sudah digunakan tetapi bukti terkait tidak ditemukan.", 409);
        }
        if (intent.expired) return invalid("UPLOAD_INTENT_EXPIRED", "Izin unggah telah kedaluwarsa. Buat izin unggah baru.", 410);

        let infoResponse: Response;
        try {
          infoResponse = await storageRequest(
            config,
            `/object/info/${intent.storage_bucket}/${storagePathSegment(intent.storage_path)}`,
            { method: "GET" }
          );
        } catch {
          return storageErrorMessage();
        }
        if (!infoResponse.ok) {
          if (infoResponse.status === 404) {
            return invalid("UPLOADED_OBJECT_NOT_FOUND", "File belum ditemukan pada penyimpanan.", 409);
          }
          return storageErrorMessage();
        }

        let info: { metadata?: { size?: number | string; mimetype?: string }; size?: number | string; mimetype?: string };
        try { info = await infoResponse.json() as typeof info; } catch { return storageErrorMessage(); }
        const actualSize = Number(info.metadata?.size ?? info.size);
        const actualType = info.metadata?.mimetype ?? info.mimetype;
        if (!Number.isSafeInteger(actualSize) || actualSize < 1 || actualSize > MAX_UPLOAD_BYTES ||
            actualSize !== Number(intent.expected_size_bytes) || actualType !== intent.content_type) {
          return invalid("UPLOADED_OBJECT_MISMATCH",
            "Ukuran atau tipe file tidak sesuai dengan izin unggah.", 422);
        }

        let objectResponse: Response;
        try {
          objectResponse = await storageRequest(
            config,
            `/object/${intent.storage_bucket}/${storagePathSegment(intent.storage_path)}`,
            { method: "GET" }
          );
        } catch {
          return storageErrorMessage();
        }
        if (!objectResponse.ok) return storageErrorMessage();
        let objectBytes: Uint8Array;
        try { objectBytes = new Uint8Array(await objectResponse.arrayBuffer()); }
        catch { return storageErrorMessage(); }
        if (objectBytes.byteLength !== actualSize ||
            sniffImageType(objectBytes) !== intent.content_type) {
          return invalid("UPLOADED_OBJECT_CONTENT_MISMATCH",
            "Isi file tidak cocok dengan format gambar yang dinyatakan.", 422);
        }

        const inserted = await client.query(
          `INSERT INTO care_task_media_assets
           (id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
            content_type,size_bytes,caption,created_by_membership_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           RETURNING id,planting_cycle_id AS "plantingCycleId",care_task_id AS "careTaskId",
             storage_bucket AS "storageBucket",storage_path AS "storagePath",
             content_type AS "contentType",size_bytes AS "sizeBytes",caption,
             uploaded_at AS "uploadedAt",created_at AS "createdAt"`,
          [intent.id,actor.tenantId,intent.planting_cycle_id,intent.care_task_id,
            intent.storage_bucket,intent.storage_path,intent.content_type,actualSize,
            intent.caption,intent.created_by_membership_id]
        );
        await client.query(
          "UPDATE care_task_media_upload_intents SET consumed_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2",
          [actor.tenantId,intent.id]
        );
        await client.query(
          "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,$3,$4,$5,$6)",
          [actor.tenantId,actor.userId,"care_task.evidence_uploaded","care_task_media_asset",intent.id,req.id]
        );
        return { statusCode: 201, body: { data: inserted.rows[0] } };
      }
    )
  );
}
