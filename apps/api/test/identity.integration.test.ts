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

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-identity-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api")
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const adminPool = new Pool({ connectionString: adminUrl, max: 1 });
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
    await adminPool.query(
      "UPDATE tsrfarm.app_users SET status='suspended' WHERE id=$1",
      [userId]
    );
    const suspendedUser = await app.inject({
      method: "GET", url: "/api/v1/identity/me",
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(suspendedUser.statusCode, 403);
    assert.equal(suspendedUser.json().error.code, "IDENTITY_NOT_PROVISIONED");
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
