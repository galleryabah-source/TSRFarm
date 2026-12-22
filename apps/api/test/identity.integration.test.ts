import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;
const adminUrl = process.env.DATABASE_URL;

test("identity discovery exposes only active memberships and active tenants", {
  skip: !runtimeUrl || !adminUrl
}, async () => {
  const issuer = "https://issuer-one.example.test";
  const subject = "ci|alpha-owner";
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const membershipId = "10000000-0000-4000-8000-000000000111";
  const userId = "10000000-0000-4000-8000-000000000101";
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-identity-ci", alg: "ES256", use: "sig" });
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");
  const previous = {
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwks: process.env.AUTH_JWKS_URL
  };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const tokenFor = (tokenSubject: string, tokenIssuer = issuer) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-identity-ci" })
    .setIssuer(tokenIssuer).setAudience("tsrfarm-api")
    .setSubject(tokenSubject).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const token = await tokenFor(subject);
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2, application_name: "tsrfarm-identity-runtime-integration" });
  const adminPool = new Pool({ connectionString: adminUrl, max: 2, application_name: "tsrfarm-identity-admin-integration" });
  const app = buildApp(runtimePool);

  try {
    const baseline = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(baseline.statusCode, 200);
    assert.equal(baseline.headers["cache-control"], "no-store");
    assert.equal(baseline.headers.pragma, "no-cache");
    assert.equal(baseline.json().data.user.id, userId);
    assert.deepEqual(baseline.json().data.memberships.map((item: { id: string }) => item.id), [membershipId]);

    // OIDC subject is not globally unique: the same subject exists under two
    // issuers in the fixture. The configured issuer+subject pair must resolve
    // only the matching principal and must never expose the other tenant.
    const sharedSubjectToken = await tokenFor("ci|shared-subject");
    const sharedSubjectIdentity = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${sharedSubjectToken}` }
    });
    assert.equal(sharedSubjectIdentity.statusCode, 200);
    assert.equal(sharedSubjectIdentity.json().data.user.id, "30000000-0000-4000-8000-000000000301");
    assert.deepEqual(
      sharedSubjectIdentity.json().data.memberships.map((item: { id: string; tenantId: string }) => ({
        id: item.id, tenantId: item.tenantId
      })),
      [{
        id: "30000000-0000-4000-8000-000000000311",
        tenantId: "10000000-0000-4000-8000-000000000001"
      }]
    );

    const foreignIssuerToken = await tokenFor("ci|shared-subject", "https://issuer-two.example.test");
    const foreignIssuerIdentity = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${foreignIssuerToken}` }
    });
    assert.equal(foreignIssuerIdentity.statusCode, 401);
    assert.equal(foreignIssuerIdentity.json().error.code, "INVALID_ACCESS_TOKEN");

    await adminPool.query(
      "UPDATE tsrfarm.tenant_memberships SET status='suspended' WHERE id=$1",
      [membershipId]
    );
    const suspendedMembership = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(suspendedMembership.statusCode, 200);
    assert.deepEqual(suspendedMembership.json().data.memberships, []);

    await adminPool.query(
      "UPDATE tsrfarm.tenant_memberships SET status='active' WHERE id=$1",
      [membershipId]
    );
    await adminPool.query(
      "UPDATE tsrfarm.tenants SET status='suspended' WHERE id=$1",
      [tenantId]
    );
    const suspendedTenant = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(suspendedTenant.statusCode, 200);
    assert.deepEqual(suspendedTenant.json().data.memberships, []);

    await adminPool.query(
      "UPDATE tsrfarm.tenants SET status='active' WHERE id=$1",
      [tenantId]
    );
    // Account deactivation must serialize behind an identity transaction that
    // already acquired the restricted app-user FOR SHARE lock.
    const identityLockClient = await runtimePool.connect();
    const deactivationClient = await adminPool.connect();
    let identityLockOpen = false;
    try {
      await identityLockClient.query("BEGIN");
      identityLockOpen = true;
      await identityLockClient.query("SELECT set_config('app.auth_issuer',$1,true)", [issuer]);
      await identityLockClient.query("SELECT set_config('app.auth_subject',$1,true)", [subject]);
      const lockedIdentity = await identityLockClient.query<{ id: string }>(
        "SELECT tsrfarm.lock_active_app_user($1,$2) AS id", [issuer, subject]
      );
      assert.equal(lockedIdentity.rows[0]?.id, userId);

      await deactivationClient.query("BEGIN");
      const backend = await deactivationClient.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const deactivationPid = backend.rows[0]?.pid;
      assert.ok(deactivationPid);
      const deactivation = deactivationClient.query(
        "UPDATE tsrfarm.app_users SET status='disabled' WHERE id=$1 RETURNING id", [userId]
      );

      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waitState = await adminPool.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [deactivationPid]
        );
        if (waitState.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(blocked, true, "account deactivation must wait for the active identity lock");

      await identityLockClient.query("COMMIT");
      identityLockOpen = false;
      const deactivated = await deactivation;
      assert.equal(deactivated.rowCount, 1);
      await deactivationClient.query("COMMIT");
    } finally {
      if (identityLockOpen) await identityLockClient.query("ROLLBACK").catch(() => undefined);
      await deactivationClient.query("ROLLBACK").catch(() => undefined);
      identityLockClient.release();
      deactivationClient.release();
    }

    const suspendedUser = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(suspendedUser.statusCode, 403);
    assert.equal(suspendedUser.json().error.code, "IDENTITY_NOT_PROVISIONED");

    // Exercise the actual identity route while account deactivation owns the
    // app_users row lock. The route must wait, then observe the committed
    // disabled state rather than returning a stale active identity.
    await adminPool.query("UPDATE tsrfarm.app_users SET status='active' WHERE id=$1", [userId]);
    const deactivationGate = await adminPool.connect();
    let gateOpen = false;
    try {
      await deactivationGate.query("BEGIN");
      gateOpen = true;
      await deactivationGate.query(
        "UPDATE tsrfarm.app_users SET status='disabled' WHERE id=$1",
        [userId]
      );

      const inFlightIdentity = app.inject({
        method: "GET", url: "/api/v1/identity/me",
        headers: { authorization: `Bearer ${token}` }
      });
      let identityBlocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waitState = await adminPool.query<{ blocked: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity a
             WHERE a.application_name = 'tsrfarm-identity-runtime-integration'
               AND cardinality(pg_blocking_pids(a.pid)) > 0
           ) AS blocked`
        );
        if (waitState.rows[0]?.blocked === true) {
          identityBlocked = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(identityBlocked, true, "identity discovery must wait for the concurrent account lifecycle lock");

      await deactivationGate.query("COMMIT");
      gateOpen = false;
      const afterConcurrentDisable = await inFlightIdentity;
      assert.equal(afterConcurrentDisable.statusCode, 403);
      assert.equal(afterConcurrentDisable.json().error.code, "IDENTITY_NOT_PROVISIONED");
    } finally {
      if (gateOpen) await deactivationGate.query("ROLLBACK").catch(() => undefined);
      deactivationGate.release();
    }
  } finally {
    await adminPool.query("UPDATE tsrfarm.app_users SET status='active' WHERE id=$1", [userId]).catch(() => undefined);
    await adminPool.query("UPDATE tsrfarm.tenant_memberships SET status='active' WHERE id=$1", [membershipId]).catch(() => undefined);
    await adminPool.query("UPDATE tsrfarm.tenants SET status='active' WHERE id=$1", [tenantId]).catch(() => undefined);
    await app.close();
    await runtimePool.end();
    await adminPool.end();
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
    await new Promise<void>((resolve, reject) => jwksServer.close((error) => error ? reject(error) : resolve()));
  }
});
