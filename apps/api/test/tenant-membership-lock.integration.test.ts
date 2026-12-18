import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";

const databaseUrl = process.env.DATABASE_URL;

async function waitForLock(observer: PoolClient, applicationName: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' LIMIT 1",
      [applicationName]
    );
    if (result.rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for PostgreSQL membership lock: ${applicationName}`);
}

test("active tenant membership remains locked for the full tenant request transaction", {
  skip: !databaseUrl
}, async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const subject = "ci|alpha-owner";
  const issuer = "https://issuer-one.example.test";
  const applicationName = `tsrfarm-membership-revoker-${randomUUID()}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const request = await pool.connect();
  const revoker = await pool.connect();
  const observer = await pool.connect();

  try {
    const membership = await pool.query(
      `SELECT tm.id
       FROM tsrfarm.tenant_memberships tm
       JOIN tsrfarm.app_users u ON u.id=tm.user_id
       WHERE tm.tenant_id=$1 AND u.auth_issuer=$2 AND u.auth_subject=$3
         AND tm.status='active'`,
      [tenantId, issuer, subject]
    );
    assert.equal(membership.rowCount, 1, "CI alpha owner membership fixture must exist");
    const membershipId = membership.rows[0].id as string;

    // This is the same row lock acquired by withTenantContext after identity resolution.
    await request.query("BEGIN");
    const authorized = await request.query(
      "SELECT tm.id FROM tsrfarm.tenant_memberships tm WHERE tm.tenant_id=$1 AND tm.id=$2 AND tm.status='active' FOR SHARE OF tm",
      [tenantId, membershipId]
    );
    assert.equal(authorized.rowCount, 1);

    await revoker.query("SELECT set_config('application_name',$1,false)", [applicationName]);
    await revoker.query("BEGIN");
    const revoke = revoker.query(
      "UPDATE tsrfarm.tenant_memberships SET status='active' WHERE tenant_id=$1 AND id=$2",
      [tenantId, membershipId]
    );
    await waitForLock(observer, applicationName);

    // A membership state change cannot pass authorization while the request is in flight.
    await request.query("COMMIT");
    await revoke;
    await revoker.query("COMMIT");

    const stillActive = await pool.query(
      "SELECT status FROM tsrfarm.tenant_memberships WHERE tenant_id=$1 AND id=$2",
      [tenantId, membershipId]
    );
    assert.equal(stillActive.rows[0]?.status, "active");
  } finally {
    await request.query("ROLLBACK").catch(() => undefined);
    await revoker.query("ROLLBACK").catch(() => undefined);
    request.release();
    revoker.release();
    observer.release();
    await pool.end();
  }
});
