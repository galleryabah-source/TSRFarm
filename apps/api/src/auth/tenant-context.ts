import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { isOidcConfigured, verifyAccessToken } from "../auth/oidc.js";

export type TenantPermission = "farm:read" | "farm:write" | "plot:read" | "plot:write" | "plot:archive" | "cycle:read" | "cycle:write" | "observation:read" | "observation:write" | "sync:push" | "sync:pull" | "device:manage";
export type TenantActor = { userId: string; membershipId: string; tenantId: string; role: string };
export type TenantResult = { statusCode?: number; body: unknown };

const ROLE_PERMISSIONS: Record<string, ReadonlySet<TenantPermission>> = {
  owner: new Set(["farm:read", "farm:write", "plot:read", "plot:write", "plot:archive", "cycle:read", "cycle:write", "observation:read", "observation:write", "sync:push", "sync:pull", "device:manage"]),
  admin: new Set(["farm:read", "farm:write", "plot:read", "plot:write", "plot:archive", "cycle:read", "cycle:write", "observation:read", "observation:write", "sync:push", "sync:pull", "device:manage"]),
  farm_manager: new Set(["farm:read", "farm:write", "plot:read", "plot:write", "plot:archive", "cycle:read", "cycle:write", "observation:read", "observation:write", "sync:push", "sync:pull"]),
  agronomist: new Set(["farm:read", "plot:read", "plot:write", "cycle:read", "cycle:write", "observation:read", "observation:write", "sync:push", "sync:pull"]),
  field_worker: new Set(["farm:read", "plot:read", "cycle:read", "observation:read", "observation:write", "sync:push", "sync:pull"]),
  viewer: new Set(["farm:read", "plot:read", "cycle:read", "observation:read", "sync:pull"])
};

export function roleCan(role: string, permission: TenantPermission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

function readBearerToken(header: string | undefined): string | null {
  if (!header || header.length > 16_384) return null;
  return /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(header)?.[1] ?? null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function withTenantContext(
  request: FastifyRequest,
  reply: FastifyReply,
  pool: Pool,
  tenantId: string,
  permission: TenantPermission,
  work: (client: PoolClient, actor: TenantActor) => Promise<TenantResult>
): Promise<FastifyReply> {
  reply.header("Cache-Control", "no-store");
  reply.header("Pragma", "no-cache");
  const token = readBearerToken(request.headers.authorization);
  if (!token) return reply.code(401).send({
    error: { code: "AUTHENTICATION_REQUIRED", message: "Token akses Bearer diperlukan." }
  });
  if (!isOidcConfigured()) return reply.code(503).send({
    error: { code: "AUTHENTICATION_NOT_CONFIGURED", message: "Penyedia identitas belum dikonfigurasi." }
  });
  if (!UUID_PATTERN.test(tenantId)) return reply.code(400).send({
    error: { code: "INVALID_TENANT_ID", message: "ID tenant tidak valid." }
  });

  const identity = await verifyAccessToken(token);
  if (!identity) return reply.code(401).send({
    error: { code: "INVALID_ACCESS_TOKEN", message: "Token akses tidak valid atau telah kedaluwarsa." }
  });

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT set_config('app.auth_issuer', $1, true)", [identity.issuer]);
    await client.query("SELECT set_config('app.auth_subject', $1, true)", [identity.subject]);

    const userResult = await client.query<{ id: string }>(
      "SELECT id FROM app_users WHERE auth_issuer = $1 AND auth_subject = $2 AND status = 'active' LIMIT 1 FOR SHARE",
      [identity.issuer, identity.subject]
    );
    if (userResult.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return reply.code(403).send({
        error: { code: "IDENTITY_NOT_PROVISIONED", message: "Akun belum terdaftar atau tidak aktif." }
      });
    }

    const user = userResult.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return reply.code(403).send({
        error: { code: "IDENTITY_NOT_PROVISIONED", message: "Akun belum terdaftar atau tidak aktif." }
      });
    }
    const userId = user.id;
    const membershipResult = await client.query<{ id: string; role: string }>(
      `SELECT tm.id, tm.role
       FROM tenant_memberships tm
       JOIN tenants t ON t.id = tm.tenant_id
       WHERE tm.tenant_id = $1 AND tm.user_id = $2
         AND tm.status = 'active' AND t.status = 'active'
       LIMIT 1
       FOR SHARE OF tm`,
      [tenantId, userId]
    );
    const membership = membershipResult.rows[0];
    if (!membership) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return reply.code(403).send({
        error: { code: "TENANT_ACCESS_DENIED", message: "Pengguna tidak memiliki keanggotaan aktif pada tenant ini." }
      });
    }
    if (!roleCan(membership.role, permission)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return reply.code(403).send({
        error: { code: "PERMISSION_DENIED", message: "Peran pengguna tidak memiliki izin untuk tindakan ini." }
      });
    }

    // Tenant context is established only after membership and role checks.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const actor: TenantActor = { userId, membershipId: membership.id, tenantId, role: membership.role };
    const result = await work(client, actor);
    await client.query("COMMIT");
    transactionOpen = false;
    return reply.code(result.statusCode ?? 200).send(result.body);
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    request.log.error({ eventCode: "TENANT_REQUEST_FAILED", requestId: request.id, errorName: error instanceof Error ? error.name : "UnknownError" }, "tenant-scoped request failed");
    return reply.code(500).send({
      error: { code: "TENANT_REQUEST_FAILED", message: "Permintaan tenant tidak dapat diproses." }
    });
  } finally {
    client.release();
  }
}
