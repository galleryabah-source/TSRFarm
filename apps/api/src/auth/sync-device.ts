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
  const secret = match[2];
  // RegExp capture groups are possibly undefined under noUncheckedIndexedAccess.
  // Fail closed rather than passing an absent value into the hash function.
  if (!credentialId || !secret) {
    return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };
  }
  const presentedHash = createHash("sha256").update(secret).digest();
  const identity = await client.query(
    "SELECT device_id FROM sync_device_credentials WHERE tenant_id=$1 AND id=$2 AND status='active' AND (expires_at IS NULL OR expires_at>now())",
    [actor.tenantId, credentialId]
  );
  const deviceId = identity.rows[0]?.device_id as string | undefined;
  if (!deviceId) return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };

  // Serialize this device's sync requests. Rotation, reassignment, and revocation also lock/update the device row first.
  const device = await client.query(
    "SELECT id,assigned_membership_id FROM sync_devices WHERE tenant_id=$1 AND id=$2 AND status='active' FOR NO KEY UPDATE",
    [actor.tenantId, deviceId]
  );
  const deviceRow = device.rows[0];
  if (!deviceRow) return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };

  const credential = await client.query(
    "SELECT secret_hash FROM sync_device_credentials WHERE tenant_id=$1 AND id=$2 AND device_id=$3 AND status='active' AND (expires_at IS NULL OR expires_at>now())",
    [actor.tenantId, credentialId, deviceId]
  );
  const row = credential.rows[0];
  if (!row || !Buffer.isBuffer(row.secret_hash) || row.secret_hash.length !== presentedHash.length ||
      !timingSafeEqual(row.secret_hash, presentedHash)) {
    return { statusCode: 401, body: { error: { code: "INVALID_DEVICE_CREDENTIAL", message: "Kredensial perangkat tidak valid, kedaluwarsa, atau telah dicabut." } } };
  }
  if (deviceRow.assigned_membership_id && deviceRow.assigned_membership_id !== actor.membershipId) {
    return { statusCode: 403, body: { error: { code: "DEVICE_ASSIGNMENT_MISMATCH", message: "Perangkat ini ditugaskan kepada anggota tenant lain." } } };
  }
  await client.query("UPDATE sync_device_credentials SET last_used_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, credentialId]);
  await client.query("UPDATE sync_devices SET last_seen_at=now() WHERE tenant_id=$1 AND id=$2", [actor.tenantId, deviceId]);
  return { deviceId };
}

export function isAuthenticatedSyncDevice(value: AuthenticatedSyncDevice | TenantResult): value is AuthenticatedSyncDevice {
  return "deviceId" in value;
}
