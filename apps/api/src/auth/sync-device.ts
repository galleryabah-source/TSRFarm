import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import type { TenantActor, TenantResult } from "./tenant-context.js";

export type AuthenticatedSyncDevice = { deviceId: string };

export async function authenticateSyncDevice(
  request: FastifyRequest,
  client: PoolClient,
  actor: TenantActor
): Promise<AuthenticatedSyncDevice | TenantResult> {
  const header = request.headers["x-device-credential"];
  const match = typeof header === "string"
    ? /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i.exec(header)
    : null;
  if (!match) return { statusCode: 401, body: { error: { code: "DEVICE_CREDENTIAL_REQUIRED", message: "Kredensial perangkat yang valid diperlukan." } } };

  const credentialId = match[1];
  const presentedHash = createHash("sha256").update(match[2]).digest();
  const result = await client.query(
    `SELECT c.id,c.secret_hash,d.id AS device_id,d.assigned_membership_id
     FROM sync_device_credentials c
     JOIN sync_devices d ON d.tenant_id=c.tenant_id AND d.id=c.device_id
     WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active'
       AND (c.expires_at IS NULL OR c.expires_at>now()) AND d.status='active'
     FOR SHARE OF c,d`,
    [actor.tenantId, credentialId]
  );
  const row = result.rows[0];
  if (!row || !Buffer.isBuffer(row.secret_hash) || row.secret_hash.length !== presentedHash.length ||
      !timingSafeEqual(row.secret_hash, presentedHash)) {
    return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };
  }
  if (row.assigned_membership_id && row.assigned_membership_id !== actor.membershipId) {
    return { statusCode: 403, body: { error: { code: "DEVICE_ASSIGNMENT_MISMATCH", message: "Perangkat ini ditugaskan kepada anggota tenant lain." } } };
  }
  await client.query("UPDATE sync_device_credentials SET last_used_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, credentialId]);
  await client.query("UPDATE sync_devices SET last_seen_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, row.device_id]);
  return { deviceId: row.device_id as string };
}

export function isAuthenticatedSyncDevice(value: AuthenticatedSyncDevice | TenantResult): value is AuthenticatedSyncDevice {
  return "deviceId" in value;
}
