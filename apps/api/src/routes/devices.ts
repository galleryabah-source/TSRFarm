import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type Params = { tenantId: string; deviceId?: string };
type DeviceParams = { tenantId: string; deviceId: string };
type CreateBody = { deviceCode: string; displayName: string; deviceType: "shared_mobile" | "shared_tablet" | "esp32" | "other"; assignedMembershipId?: string | null };
type ActivateBody = { enrollmentCode: string };
type AssignBody = { assignedMembershipId: string | null };
type RevokeBody = { reason: string };

const uuid = { type: "string", format: "uuid" };
const paramsSchema = { type: "object", required: ["tenantId"], properties: { tenantId: uuid, deviceId: uuid }, additionalProperties: false };
const createSchema = { body: { type: "object", required: ["deviceCode", "displayName", "deviceType"], additionalProperties: false, properties: {
  deviceCode: { type: "string", minLength: 2, maxLength: 80, pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$" },
  displayName: { type: "string", minLength: 2, maxLength: 120 },
  deviceType: { type: "string", enum: ["shared_mobile", "shared_tablet", "esp32", "other"] },
  assignedMembershipId: { anyOf: [uuid, { type: "null" }] }
} } };
const activateSchema = { body: { type: "object", required: ["enrollmentCode"], additionalProperties: false, properties: {
  enrollmentCode: { type: "string", minLength: 40, maxLength: 64, pattern: "^[A-Za-z0-9_-]+$" }
} } };
const assignSchema = { body: { type: "object", required: ["assignedMembershipId"], additionalProperties: false, properties: {
  assignedMembershipId: { anyOf: [uuid, { type: "null" }] }
} } };
const revokeSchema = { body: { type: "object", required: ["reason"], additionalProperties: false, properties: {
  reason: { type: "string", minLength: 3, maxLength: 500 }
} } };

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest();
const adminOnly = (role: string) => role === "owner" || role === "admin";
const forbidden = { error: { code: "DEVICE_ADMIN_REQUIRED", message: "Hanya owner atau admin tenant yang dapat mengelola perangkat." } };

async function audit(client: import("pg").PoolClient, tenantId: string, actorUserId: string, membershipId: string, action: string, deviceId: string, requestId: string, metadata: Record<string, unknown> = {}) {
  await client.query(
    "INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id,metadata) VALUES ($1,$2,$3,'sync_device',$4,$5,$6::jsonb)",
    [tenantId, actorUserId, action, deviceId, requestId, JSON.stringify({ membershipId, ...metadata })]
  );
}

export async function registerDeviceRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: Params }>("/api/v1/tenants/:tenantId/sync/devices", { schema: { params: paramsSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      const rows = await client.query(
        `SELECT d.id,d.device_code AS "deviceCode",d.display_name AS "displayName",
          d.device_type AS "deviceType",d.status,d.assigned_membership_id AS "assignedMembershipId",
          d.created_at AS "createdAt",d.activated_at AS "activatedAt",d.last_seen_at AS "lastSeenAt",
          d.revoked_at AS "revokedAt"
         FROM sync_devices d WHERE d.tenant_id=$1 ORDER BY d.created_at DESC`,
        [actor.tenantId]
      );
      return { body: { data: rows.rows } };
    }));

  app.post<{ Params: Params; Body: CreateBody }>("/api/v1/tenants/:tenantId/sync/devices",
    { schema: { params: paramsSchema, ...createSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      if (req.body.displayName.trim().length < 2) return { statusCode: 400, body: { error: { code: "INVALID_DEVICE_NAME", message: "Nama perangkat minimal dua karakter." } } };
      const duplicate = await client.query("SELECT 1 FROM sync_devices WHERE tenant_id=$1 AND device_code=$2", [actor.tenantId, req.body.deviceCode.trim()]);
      if (duplicate.rows[0]) return { statusCode: 409, body: { error: { code: "DEVICE_CODE_EXISTS", message: "Kode perangkat sudah digunakan pada tenant ini." } } };
      if (req.body.assignedMembershipId) {
        const member = await client.query(
          "SELECT 1 FROM tenant_memberships tm WHERE tm.tenant_id=$1 AND tm.id=$2 AND tm.status='active' FOR SHARE OF tm",
          [actor.tenantId, req.body.assignedMembershipId]
        );
        if (!member.rows[0]) return { statusCode: 400, body: { error: { code: "INVALID_DEVICE_ASSIGNMENT", message: "Membership penugasan tidak aktif atau bukan milik tenant ini." } } };
      }
      const deviceId = (await client.query(
        `INSERT INTO sync_devices (tenant_id,device_code,display_name,device_type,assigned_membership_id,created_by_membership_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [actor.tenantId, req.body.deviceCode.trim(), req.body.displayName.trim(), req.body.deviceType, req.body.assignedMembershipId ?? null, actor.membershipId]
      )).rows[0].id as string;
      const enrollmentCode = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await client.query(
        "INSERT INTO sync_device_enrollment_challenges (tenant_id,device_id,code_hash,created_by_membership_id,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [actor.tenantId, deviceId, sha256(enrollmentCode), actor.membershipId, expiresAt]
      );
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.created", deviceId, req.id, { deviceType: req.body.deviceType });
      return { statusCode: 201, body: { data: { deviceId, status: "pending", enrollmentCode, expiresAt: expiresAt.toISOString(), warning: "Kode enrollment hanya ditampilkan sekali. Simpan secara aman dan jangan masukkan ke log." } } };
    }));

  app.post<{ Params: DeviceParams }>("/api/v1/tenants/:tenantId/sync/devices/:deviceId/enrollment/reissue",
    { schema: { params: { ...paramsSchema, required: ["tenantId", "deviceId"] } } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      const device = await client.query(
        "SELECT status FROM sync_devices WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [actor.tenantId, req.params.deviceId]
      );
      if (!device.rows[0] || device.rows[0].status !== "pending") {
        return { statusCode: 409, body: { error: { code: "DEVICE_NOT_PENDING", message: "Hanya perangkat pending yang dapat menerima kode enrollment baru." } } };
      }
      const challenge = await client.query(
        "SELECT id,expires_at FROM sync_device_enrollment_challenges WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL FOR UPDATE",
        [actor.tenantId, req.params.deviceId]
      );
      const activeChallenge = challenge.rows[0];
      if (activeChallenge && new Date(activeChallenge.expires_at).getTime() > Date.now()) {
        return { statusCode: 409, body: { error: { code: "ENROLLMENT_CODE_STILL_VALID", message: "Kode enrollment sebelumnya masih berlaku." } } };
      }
      if (activeChallenge) {
        await client.query("UPDATE sync_device_enrollment_challenges SET consumed_at=now() WHERE id=$1", [activeChallenge.id]);
      }
      const enrollmentCode = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await client.query(
        "INSERT INTO sync_device_enrollment_challenges (tenant_id,device_id,code_hash,created_by_membership_id,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [actor.tenantId, req.params.deviceId, sha256(enrollmentCode), actor.membershipId, expiresAt]
      );
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.enrollment_reissued", req.params.deviceId, req.id);
      return { body: { data: { deviceId: req.params.deviceId, enrollmentCode, expiresAt: expiresAt.toISOString(), warning: "Kode enrollment hanya ditampilkan sekali." } } };
    }));

  app.post<{ Params: DeviceParams; Body: ActivateBody }>("/api/v1/tenants/:tenantId/sync/devices/:deviceId/activate",
    { schema: { params: { ...paramsSchema, required: ["tenantId", "deviceId"] }, ...activateSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      const device = await client.query(
        "SELECT status,device_type FROM sync_devices WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [actor.tenantId, req.params.deviceId]
      );
      const deviceRow = device.rows[0];
      if (deviceRow?.device_type === "esp32") {
        return { statusCode: 409, body: { error: { code: "MACHINE_DEVICE_FLOW_NOT_AVAILABLE", message: "Aktivasi perangkat ESP32 menunggu jalur autentikasi mesin yang terpisah." } } };
      }
      const challenge = deviceRow?.status === "pending" ? await client.query(
        "SELECT id,code_hash FROM sync_device_enrollment_challenges WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",
        [actor.tenantId, req.params.deviceId]
      ) : { rows: [] };
      const row = challenge.rows[0];
      if (!deviceRow || deviceRow.status !== "pending" || !row || !Buffer.isBuffer(row.code_hash) ||
          row.code_hash.length !== 32 || !timingSafeEqual(sha256(req.body.enrollmentCode), row.code_hash)) {
        return { statusCode: 400, body: { error: { code: "INVALID_ENROLLMENT_CODE", message: "Kode enrollment tidak valid, kedaluwarsa, atau sudah digunakan." } } };
      }
      const secret = randomBytes(32).toString("base64url");
      const credentialId = (await client.query(
        `INSERT INTO sync_device_credentials (tenant_id,device_id,secret_hash,created_by_membership_id)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [actor.tenantId, req.params.deviceId, sha256(secret), actor.membershipId]
      )).rows[0].id as string;
      await client.query("UPDATE sync_device_enrollment_challenges SET consumed_at=now() WHERE id=$1", [row.id]);
      await client.query("UPDATE sync_devices SET status='active',activated_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, req.params.deviceId]);
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.activated", req.params.deviceId, req.id, { credentialId });
      return { body: { data: { deviceId: req.params.deviceId, status: "active", credential: `${credentialId}.${secret}`, warning: "Secret perangkat hanya ditampilkan sekali. Simpan di secure storage perangkat." } } };
    }));

  app.post<{ Params: DeviceParams }>("/api/v1/tenants/:tenantId/sync/devices/:deviceId/credentials/rotate",
    { schema: { params: { ...paramsSchema, required: ["tenantId", "deviceId"] } } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      const device = await client.query("SELECT status FROM sync_devices WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [actor.tenantId, req.params.deviceId]);
      if (!device.rows[0] || device.rows[0].status !== "active") return { statusCode: 404, body: { error: { code: "ACTIVE_DEVICE_NOT_FOUND", message: "Perangkat aktif tidak ditemukan." } } };
      await client.query(
        "UPDATE sync_device_credentials SET status='revoked',revoked_at=now(),revoked_by_membership_id=$3 WHERE tenant_id=$1 AND device_id=$2 AND status='active'",
        [actor.tenantId, req.params.deviceId, actor.membershipId]
      );
      const secret = randomBytes(32).toString("base64url");
      const credentialId = (await client.query(
        "INSERT INTO sync_device_credentials (tenant_id,device_id,secret_hash,created_by_membership_id) VALUES ($1,$2,$3,$4) RETURNING id",
        [actor.tenantId, req.params.deviceId, sha256(secret), actor.membershipId]
      )).rows[0].id as string;
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.credential_rotated", req.params.deviceId, req.id, { credentialId });
      return { body: { data: { deviceId: req.params.deviceId, credential: `${credentialId}.${secret}`, warning: "Secret baru hanya ditampilkan sekali. Kredensial lama sudah dicabut." } } };
    }));

  app.patch<{ Params: DeviceParams; Body: AssignBody }>("/api/v1/tenants/:tenantId/sync/devices/:deviceId/assignment",
    { schema: { params: { ...paramsSchema, required: ["tenantId", "deviceId"] }, ...assignSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      if (req.body.assignedMembershipId) {
        const member = await client.query(
          "SELECT 1 FROM tenant_memberships tm WHERE tm.tenant_id=$1 AND tm.id=$2 AND tm.status='active' FOR SHARE OF tm",
          [actor.tenantId, req.body.assignedMembershipId]
        );
        if (!member.rows[0]) return { statusCode: 400, body: { error: { code: "INVALID_DEVICE_ASSIGNMENT", message: "Membership penugasan tidak aktif atau bukan milik tenant ini." } } };
      }
      const updated = await client.query(
        "UPDATE sync_devices SET assigned_membership_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status<>'revoked' RETURNING id",
        [actor.tenantId, req.params.deviceId, req.body.assignedMembershipId]
      );
      if (!updated.rows[0]) return { statusCode: 404, body: { error: { code: "DEVICE_NOT_FOUND", message: "Perangkat tidak ditemukan atau sudah dicabut." } } };
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.assignment_changed", req.params.deviceId, req.id, { assignedMembershipId: req.body.assignedMembershipId });
      return { body: { data: { deviceId: req.params.deviceId, assignedMembershipId: req.body.assignedMembershipId } } };
    }));

  app.post<{ Params: DeviceParams; Body: RevokeBody }>("/api/v1/tenants/:tenantId/sync/devices/:deviceId/revoke",
    { schema: { params: { ...paramsSchema, required: ["tenantId", "deviceId"] }, ...revokeSchema } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "device:manage", async (client, actor) => {
      if (!adminOnly(actor.role)) return { statusCode: 403, body: forbidden };
      if (req.body.reason.trim().length < 3) return { statusCode: 400, body: { error: { code: "INVALID_REVOCATION_REASON", message: "Alasan pencabutan minimal tiga karakter." } } };
      const updated = await client.query(
        `UPDATE sync_devices SET status='revoked',revoked_at=now(),revoked_by_membership_id=$3,
          revoked_reason=$4,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 AND status<>'revoked' RETURNING id`,
        [actor.tenantId, req.params.deviceId, actor.membershipId, req.body.reason.trim()]
      );
      if (!updated.rows[0]) return { statusCode: 404, body: { error: { code: "DEVICE_NOT_FOUND", message: "Perangkat tidak ditemukan atau sudah dicabut." } } };
      await client.query(
        "UPDATE sync_device_credentials SET status='revoked',revoked_at=now(),revoked_by_membership_id=$3 WHERE tenant_id=$1 AND device_id=$2 AND status='active'",
        [actor.tenantId, req.params.deviceId, actor.membershipId]
      );
      await client.query(
        "UPDATE sync_device_enrollment_challenges SET consumed_at=now() WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL",
        [actor.tenantId, req.params.deviceId]
      );
      await audit(client, actor.tenantId, actor.userId, actor.membershipId, "sync_device.revoked", req.params.deviceId, req.id, { reason: req.body.reason.trim() });
      return { body: { data: { deviceId: req.params.deviceId, status: "revoked" } } };
    }));
}
