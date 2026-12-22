import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { isOidcConfigured, verifyAccessToken } from "../auth/oidc.js";

type MembershipRow = {
  membership_id: string; tenant_id: string; tenant_name: string; tenant_slug: string; role: string;
};

function bearerToken(header: string | undefined): string | null {
  if (!header || header.length > 16_384) return null;
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(header);
  return match?.[1] ?? null;
}

export async function registerIdentityRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get("/api/v1/identity/me", async (request, reply) => {
    // Identity and tenant membership data must never be stored by shared or browser caches.
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
    const token = bearerToken(request.headers.authorization);
    if (!token) return reply.code(401).send({
      error: { code: "AUTHENTICATION_REQUIRED", message: "Token akses Bearer diperlukan." }
    });
    if (!isOidcConfigured()) return reply.code(503).send({
      error: { code: "AUTHENTICATION_NOT_CONFIGURED", message: "Penyedia identitas belum dikonfigurasi." }
    });

    const identity = await verifyAccessToken(token);
    if (!identity) return reply.code(401).send({
      error: { code: "INVALID_ACCESS_TOKEN", message: "Token akses tidak valid atau telah kedaluwarsa." }
    });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.auth_issuer', $1, true)", [identity.issuer]);
      await client.query("SELECT set_config('app.auth_subject', $1, true)", [identity.subject]);
      // Serialize identity discovery with account deactivation using the same
      // restricted identity lock as tenant authorization. This prevents a
      // request from observing an active account while a concurrent disable
      // operation is committing.
      const lockedUser = await client.query<{ id: string | null }>(
        "SELECT tsrfarm.lock_active_app_user($1, $2) AS id",
        [identity.issuer, identity.subject]
      );
      const userId = lockedUser.rows[0]?.id;
      if (!userId) {
        await client.query("ROLLBACK");
        return reply.code(403).send({
          error: { code: "IDENTITY_NOT_PROVISIONED", message: "Akun belum terdaftar pada TSRFarm. Hubungi administrator." }
        });
      }

      const userResult = await client.query(
        "SELECT id, email, display_name FROM app_users WHERE id = $1 AND status = 'active' LIMIT 1",
        [userId]
      );
      if (userResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return reply.code(403).send({
          error: { code: "IDENTITY_NOT_PROVISIONED", message: "Akun belum terdaftar pada TSRFarm. Hubungi administrator." }
        });
      }

      const user = userResult.rows[0];
      const memberships = await client.query<MembershipRow>(
        `SELECT tm.id AS membership_id, tm.tenant_id, t.name AS tenant_name,
                t.slug AS tenant_slug, tm.role
         FROM tenant_memberships tm
         JOIN tenants t ON t.id = tm.tenant_id
         WHERE tm.user_id = $1 AND tm.status = 'active' AND t.status = 'active'
         ORDER BY t.name ASC, tm.id ASC`,
        [user.id]
      );
      await client.query("COMMIT");
      return { data: {
        user: { id: user.id, email: user.email, displayName: user.display_name },
        memberships: memberships.rows.map((row) => ({
          id: row.membership_id, tenantId: row.tenant_id,
          tenantName: row.tenant_name, tenantSlug: row.tenant_slug, role: row.role
        }))
      } };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      request.log.error({ eventCode: "IDENTITY_LOOKUP_FAILED", requestId: request.id, errorName: error instanceof Error ? error.name : "UnknownError" }, "identity lookup failed");
      return reply.code(500).send({
        error: { code: "IDENTITY_LOOKUP_FAILED", message: "Tidak dapat memuat identitas dan keanggotaan." }
      });
    } finally { client.release(); }
  });
}
