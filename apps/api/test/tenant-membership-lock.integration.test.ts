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

test("restricted runtime membership lock serializes membership changes before tenant context", {
  skip: !databaseUrl || !process.env.DATABASE_URL_RUNTIME
}, async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const subject = "ci|alpha-owner";
  const issuer = "https://issuer-one.example.test";
  const applicationName = `tsrfarm-membership-revoker-${randomUUID()}`;
  const adminPool = new Pool({ connectionString: databaseUrl, max: 3 });
  const runtimePool = new Pool({ connectionString: process.env.DATABASE_URL_RUNTIME, max: 1 });
  const request = await runtimePool.connect();
  const revoker = await adminPool.connect();
  const observer = await adminPool.connect();
  let membershipId: string | undefined;

  try {
    const membership = await adminPool.query(
      `SELECT tm.id, tm.user_id
       FROM tsrfarm.tenant_memberships tm
       JOIN tsrfarm.app_users u ON u.id=tm.user_id
       WHERE tm.tenant_id=$1 AND u.auth_issuer=$2 AND u.auth_subject=$3
         AND tm.status='active'`,
      [tenantId, issuer, subject]
    );
    assert.equal(membership.rowCount, 1, "CI alpha owner membership fixture must exist");
    membershipId = membership.rows[0].id as string;
    const userId = membership.rows[0].user_id as string;

    await request.query("BEGIN");
    await request.query("SELECT set_config('app.auth_issuer',$1,true)", [issuer]);
    await request.query("SELECT set_config('app.auth_subject',$1,true)", [subject]);
    const authorized = await request.query(
      "SELECT id, role FROM tsrfarm.lock_active_tenant_membership($1,$2)",
      [tenantId, userId]
    );
    assert.equal(authorized.rows[0]?.id, membershipId);
    assert.equal(authorized.rows[0]?.role, "owner");

    await revoker.query("SELECT set_config('application_name',$1,false)", [applicationName]);
    await revoker.query("BEGIN");
    const revoke = revoker.query(
      "UPDATE tsrfarm.tenant_memberships SET status='suspended' WHERE tenant_id=$1 AND id=$2",
      [tenantId, membershipId]
    );
    await waitForLock(observer, applicationName);

    await request.query("COMMIT");
    await revoke;
    await revoker.query("COMMIT");

    const revokedMembership = await adminPool.query(
      "SELECT status FROM tsrfarm.tenant_memberships WHERE tenant_id=$1 AND id=$2",
      [tenantId, membershipId]
    );
    assert.equal(revokedMembership.rows[0]?.status, "suspended",
      "the revocation must commit only after the in-flight authorized transaction releases its membership lock");
  } finally {
    await request.query("ROLLBACK").catch(() => undefined);
    await revoker.query("ROLLBACK").catch(() => undefined);
    if (membershipId) {
      await adminPool.query(
        "UPDATE tsrfarm.tenant_memberships SET status='active' WHERE tenant_id=$1 AND id=$2",
        [tenantId, membershipId]
      ).catch(() => undefined);
    }
    request.release();
    revoker.release();
    observer.release();
    await runtimePool.end();
    await adminPool.end();
  }
});


test("restricted runtime identity lock serializes account deactivation without direct UPDATE grants", {
  skip: !databaseUrl || !process.env.DATABASE_URL_RUNTIME
}, async () => {
  const subject = "ci|alpha-owner";
  const issuer = "https://issuer-one.example.test";
  const applicationName = `tsrfarm-identity-mutator-${randomUUID()}`;
  const adminPool = new Pool({ connectionString: databaseUrl, max: 3 });
  const runtimePool = new Pool({ connectionString: process.env.DATABASE_URL_RUNTIME, max: 1 });
  const request = await runtimePool.connect();
  const mutator = await adminPool.connect();
  const observer = await adminPool.connect();

  try {
    const identity = await adminPool.query(
      "SELECT id FROM tsrfarm.app_users WHERE auth_issuer=$1 AND auth_subject=$2 AND status='active'",
      [issuer, subject]
    );
    assert.equal(identity.rowCount, 1, "CI alpha owner identity fixture must exist");
    const userId = identity.rows[0].id as string;

    const roleProbe = await adminPool.connect();
    try {
      await roleProbe.query("BEGIN");
      await roleProbe.query("SET LOCAL ROLE app_identity_lock");
      await roleProbe.query("SELECT set_config('app.auth_issuer',$1,true)", [issuer]);
      await roleProbe.query("SELECT set_config('app.auth_subject',$1,true)", [subject]);
      const roleVisibility = await roleProbe.query(
        `SELECT current_user AS role,
                current_setting('app.auth_issuer',true) AS issuer,
                current_setting('app.auth_subject',true) AS subject,
                (SELECT count(*)::int FROM tsrfarm.app_users
                 WHERE auth_issuer=$1 AND auth_subject=$2) AS visible`,
        [issuer, subject]
      );
      assert.deepEqual(roleVisibility.rows[0], {
        role: "app_identity_lock", issuer, subject, visible: 1
      }, "SECURITY DEFINER owner must satisfy the issuer-aware RLS policy");
      const directLock = await roleProbe.query(
        `SELECT id FROM tsrfarm.app_users
         WHERE auth_issuer=$1 AND auth_subject=$2 AND status='active'
         LIMIT 1 FOR SHARE`,
        [issuer, subject]
      );
      assert.equal(directLock.rows[0]?.id, userId,
        "the function owner must be allowed to acquire the same row lock directly");
      await roleProbe.query("ROLLBACK");
    } finally {
      await roleProbe.query("ROLLBACK").catch(() => undefined);
      roleProbe.release();
    }

    await request.query("BEGIN");
    await request.query("SELECT set_config('app.auth_issuer',$1,true)", [issuer]);
    await request.query("SELECT set_config('app.auth_subject',$1,true)", [subject]);
    const visibility = await request.query(
      `SELECT current_setting('app.auth_issuer',true) AS issuer,
              current_setting('app.auth_subject',true) AS subject,
              (SELECT count(*)::int FROM tsrfarm.app_users
               WHERE auth_issuer=$1 AND auth_subject=$2) AS visible`,
      [issuer, subject]
    );
    assert.deepEqual(visibility.rows[0], { issuer, subject, visible: 1 },
      "runtime identity RLS visibility and transaction-local identity settings must match");
    const authorized = await request.query(
      "SELECT tsrfarm.lock_active_app_user($1,$2) AS id",
      [issuer, subject]
    );
    assert.equal(authorized.rows[0]?.id, userId);

    await mutator.query("SELECT set_config('application_name',$1,false)", [applicationName]);
    await mutator.query("BEGIN");
    const mutation = mutator.query(
      "UPDATE tsrfarm.app_users SET status='active' WHERE id=$1",
      [userId]
    );
    await waitForLock(observer, applicationName);

    await request.query("COMMIT");
    await mutation;
    await mutator.query("COMMIT");

    const stillActive = await adminPool.query(
      "SELECT status FROM tsrfarm.app_users WHERE id=$1",
      [userId]
    );
    assert.equal(stillActive.rows[0]?.status, "active");
  } finally {
    await request.query("ROLLBACK").catch(() => undefined);
    await mutator.query("ROLLBACK").catch(() => undefined);
    request.release();
    mutator.release();
    observer.release();
    await runtimePool.end();
    await adminPool.end();
  }
});


test("same OIDC subject under different issuers remains isolated for identity and membership lookup", {
  skip: !databaseUrl || !process.env.DATABASE_URL_RUNTIME
}, async () => {
  const subject = "ci|shared-subject";
  const issuerOne = "https://issuer-one.example.test";
  const issuerTwo = "https://issuer-two.example.test";
  const userOne = "30000000-0000-4000-8000-000000000301";
  const userTwo = "30000000-0000-4000-8000-000000000302";
  const tenantOne = "10000000-0000-4000-8000-000000000001";
  const tenantTwo = "20000000-0000-4000-8000-000000000002";
  const membershipOne = "30000000-0000-4000-8000-000000000311";
  const membershipTwo = "30000000-0000-4000-8000-000000000312";
  const runtimePool = new Pool({ connectionString: process.env.DATABASE_URL_RUNTIME, max: 1 });
  const client = await runtimePool.connect();

  try {
    for (const scenario of [
      { issuer: issuerOne, userId: userOne, tenantId: tenantOne, membershipId: membershipOne, otherIssuer: issuerTwo, otherUserId: userTwo, otherTenantId: tenantTwo },
      { issuer: issuerTwo, userId: userTwo, tenantId: tenantTwo, membershipId: membershipTwo, otherIssuer: issuerOne, otherUserId: userOne, otherTenantId: tenantOne }
    ]) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.auth_issuer',$1,true)", [scenario.issuer]);
      await client.query("SELECT set_config('app.auth_subject',$1,true)", [subject]);

      const visible = await client.query(
        "SELECT id FROM tsrfarm.app_users WHERE auth_subject=$1 ORDER BY id",
        [subject]
      );
      assert.deepEqual(visible.rows.map(row => row.id), [scenario.userId],
        "RLS must expose only the principal belonging to the verified issuer");

      const resolved = await client.query(
        "SELECT tsrfarm.lock_active_app_user($1,$2) AS id",
        [scenario.issuer, subject]
      );
      assert.equal(resolved.rows[0]?.id, scenario.userId);

      const mismatchedIssuer = await client.query(
        "SELECT tsrfarm.lock_active_app_user($1,$2) AS id",
        [scenario.otherIssuer, subject]
      );
      assert.equal(mismatchedIssuer.rows[0]?.id ?? null, null,
        "lock function arguments must match the transaction's verified issuer");

      const membership = await client.query(
        "SELECT id, role FROM tsrfarm.lock_active_tenant_membership($1,$2)",
        [scenario.tenantId, scenario.userId]
      );
      assert.equal(membership.rows[0]?.id, scenario.membershipId);
      assert.equal(membership.rows[0]?.role, "owner");

      const crossIssuerMembership = await client.query(
        "SELECT id FROM tsrfarm.lock_active_tenant_membership($1,$2)",
        [scenario.otherTenantId, scenario.otherUserId]
      );
      assert.equal(crossIssuerMembership.rowCount, 0,
        "a matching subject from another issuer must not authorize its tenant membership");

      await client.query("COMMIT");
    }
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
    await runtimePool.end();
  }
});
