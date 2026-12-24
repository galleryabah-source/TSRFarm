import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;
const adminDatabaseUrl = process.env.DATABASE_URL;

test("shared sync device enrollment, assignment, credential rotation and revocation", {
  skip: !databaseUrl || !adminDatabaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "tsrfarm-device-ci";
  jwk.alg = "ES256";
  jwk.use = "sig";
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60" });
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
  process.env.AUTH_ISSUER = "https://issuer-one.example.test";
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const tokenFor = async (subject: string) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-device-ci" })
    .setIssuer("https://issuer-one.example.test").setAudience("tsrfarm-api")
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const assignedOwner = await tokenFor("ci|alpha-owner");
  const admin = await tokenFor("ci|alpha-admin");
  const farmManager = await tokenFor("ci|alpha-farm-manager");
  const agronomist = await tokenFor("ci|alpha-agronomist");
  const fieldWorker = await tokenFor("ci|alpha-field-worker");
  const otherOwner = await tokenFor("ci|shared-subject");
  const viewer = await tokenFor("ci|alpha-viewer");
  const pool = new Pool({ connectionString: databaseUrl, max: 4, application_name: "tsrfarm-device-integration" });
  // Use the disposable database owner connection only for deterministic test-fixture setup.
  // The application itself continues to use the restricted runtime pool above.
  const fixturePool = new Pool({ connectionString: adminDatabaseUrl, max: 1, application_name: "tsrfarm-device-fixture" });
  let app = buildApp(pool);
  const tenantQuery = async (sql: string, values: unknown[] = []) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const result = await client.query(sql, values);
      await client.query("COMMIT");
      return result;
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  };

  const sync = async (token: string, credential: string, operationId: string, summary?: string, cycleId = "40000000-0000-4000-8000-000000000001") => app.inject({
    method: "POST",
    url: `/api/v1/tenants/${tenantId}/sync/batches`,
    headers: { authorization: `Bearer ${token}`, "x-device-credential": credential },
    payload: { operations: [{
      operationId, type: "observation.create",
      payload: {
        cycleId,
        observedAt: "2026-12-18T10:00:00.000Z",
        ...(summary ? { summary } : {})
      }
    }] }
  });

  try {
    const deniedCreate = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${viewer}` },
      payload: { deviceCode: "VIEWER-DEVICE", displayName: "Viewer device", deviceType: "shared_mobile" }
    });
    assert.equal(deniedCreate.statusCode, 403);

    // Device management is intentionally restricted to owner/admin even though
    // the other tenant roles retain ordinary cultivation and sync permissions.
    const deviceReaders = [
      { role: "owner", token: assignedOwner, allowed: true },
      { role: "admin", token: admin, allowed: true },
      { role: "farm_manager", token: farmManager, allowed: false },
      { role: "agronomist", token: agronomist, allowed: false },
      { role: "field_worker", token: fieldWorker, allowed: false },
      { role: "viewer", token: viewer, allowed: false }
    ] as const;
    const beforeDeviceRoleMatrix = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM sync_devices WHERE tenant_id=$1) AS devices, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    for (const roleCase of deviceReaders) {
      const listed = await app.inject({
        method: "GET", url: `/api/v1/tenants/${tenantId}/sync/devices`,
        headers: { authorization: `Bearer ${roleCase.token}` }
      });
      assert.equal(listed.statusCode, roleCase.allowed ? 200 : 403,
        `${roleCase.role} device-management read authorization mismatch`);
      if (!roleCase.allowed) {
        const denied = await app.inject({
          method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
          headers: { authorization: `Bearer ${roleCase.token}` },
          payload: {
            deviceCode: `DENIED-${roleCase.role.toUpperCase()}`,
            displayName: `Denied ${roleCase.role} device`,
            deviceType: "shared_mobile"
          }
        });
        assert.equal(denied.statusCode, 403,
          `${roleCase.role} must not create managed devices`);
      }
    }
    const afterDeviceRoleMatrix = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM sync_devices WHERE tenant_id=$1) AS devices, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(afterDeviceRoleMatrix.rows[0], beforeDeviceRoleMatrix.rows[0],
      "denied device management requests must not create devices or audit success records");

    // Exercise every device-admin mutation against every non-admin tenant role.
    // Owner/admin setup is performed first; denied requests must leave all device
    // lifecycle rows, enrollment challenges, credentials and success audits unchanged.
    const pendingFixture = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { deviceCode: "CI-ROLE-MATRIX-PENDING", displayName: "Role matrix pending", deviceType: "shared_mobile" }
    });
    assert.equal(pendingFixture.statusCode, 201);
    const pendingFixtureId = pendingFixture.json().data.deviceId as string;
    const activeFixture = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { deviceCode: "CI-ROLE-MATRIX-ACTIVE", displayName: "Role matrix active", deviceType: "shared_tablet" }
    });
    assert.equal(activeFixture.statusCode, 201);
    const activeFixtureId = activeFixture.json().data.deviceId as string;
    const activeFixtureActivation = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${activeFixtureId}/activate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { enrollmentCode: activeFixture.json().data.enrollmentCode }
    });
    assert.equal(activeFixtureActivation.statusCode, 200);
    const beforeDeviceMutationMatrix = await fixturePool.query(
      `SELECT
        (SELECT count(*)::int FROM tsrfarm.sync_devices WHERE tenant_id=$1) AS devices,
        (SELECT count(*)::int FROM tsrfarm.sync_device_enrollment_challenges WHERE tenant_id=$1) AS challenges,
        (SELECT count(*)::int FROM tsrfarm.sync_device_credentials WHERE tenant_id=$1) AS credentials,
        (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits,
        (SELECT status FROM tsrfarm.sync_devices WHERE tenant_id=$1 AND id=$2) AS pending_status,
        (SELECT status FROM tsrfarm.sync_devices WHERE tenant_id=$1 AND id=$3) AS active_status`,
      [tenantId, pendingFixtureId, activeFixtureId]
    );
    const nonAdminDeviceMutators = [
      { role: "farm_manager", token: farmManager },
      { role: "agronomist", token: agronomist },
      { role: "field_worker", token: fieldWorker },
      { role: "viewer", token: viewer }
    ] as const;
    for (const roleCase of nonAdminDeviceMutators) {
      const headers = { authorization: `Bearer ${roleCase.token}` };
      const mutations = [
        { method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`, payload: {
          deviceCode: `DENIED-ALL-${roleCase.role.toUpperCase()}`, displayName: "Denied device", deviceType: "shared_mobile"
        } },
        { method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${pendingFixtureId}/enrollment/reissue` },
        { method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${pendingFixtureId}/activate`, payload: {
          enrollmentCode: pendingFixture.json().data.enrollmentCode
        } },
        { method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${activeFixtureId}/credentials/rotate` },
        { method: "PATCH", url: `/api/v1/tenants/${tenantId}/sync/devices/${activeFixtureId}/assignment`, payload: {
          assignedMembershipId: "10000000-0000-4000-8000-000000000222"
        } },
        { method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${activeFixtureId}/revoke`, payload: {
          reason: "Denied role matrix probe"
        } }
      ] as const;
      for (const mutation of mutations) {
        const response = await app.inject({
          method: mutation.method,
          url: mutation.url,
          headers,
          ...("payload" in mutation ? { payload: mutation.payload } : {})
        });
        assert.equal(response.statusCode, 403,
          `${roleCase.role} must be denied device mutation ${mutation.method} ${mutation.url}`);
        assert.equal(response.json().error.code, "PERMISSION_DENIED");
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
    const afterDeviceMutationMatrix = await fixturePool.query(
      `SELECT
        (SELECT count(*)::int FROM tsrfarm.sync_devices WHERE tenant_id=$1) AS devices,
        (SELECT count(*)::int FROM tsrfarm.sync_device_enrollment_challenges WHERE tenant_id=$1) AS challenges,
        (SELECT count(*)::int FROM tsrfarm.sync_device_credentials WHERE tenant_id=$1) AS credentials,
        (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits,
        (SELECT status FROM tsrfarm.sync_devices WHERE tenant_id=$1 AND id=$2) AS pending_status,
        (SELECT status FROM tsrfarm.sync_devices WHERE tenant_id=$1 AND id=$3) AS active_status`,
      [tenantId, pendingFixtureId, activeFixtureId]
    );
    assert.deepEqual(afterDeviceMutationMatrix.rows[0], beforeDeviceMutationMatrix.rows[0],
      "denied device-admin mutations must not alter devices, challenges, credentials, status or audit rows");

    // Start a fresh in-process app/limiter for the remaining independent sync lifecycle probes.
    // Production rate-limit policy remains unchanged; this test has already exhausted the
    // shared simulated-IP write bucket with its exhaustive authorization matrix.
    await app.close();
    app = buildApp(pool);

    // Sync and bootstrap endpoints must apply tenant-role authorization before
    // checking device credentials. Authorized roles without a credential reach
    // the device-auth boundary (401); roles without the permission fail earlier
    // (403). These requests must not create sync receipts or bootstrap state.
    const syncRoleCases = [
      { role: "owner", token: assignedOwner, canPush: true, canPull: true, canInvalidate: true },
      { role: "admin", token: admin, canPush: true, canPull: true, canInvalidate: true },
      { role: "farm_manager", token: farmManager, canPush: true, canPull: true, canInvalidate: false },
      { role: "agronomist", token: agronomist, canPush: true, canPull: true, canInvalidate: false },
      { role: "field_worker", token: fieldWorker, canPush: true, canPull: true, canInvalidate: false },
      { role: "viewer", token: viewer, canPush: false, canPull: true, canInvalidate: false }
    ] as const;
    const beforeSyncRoleMatrix = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM sync_operations WHERE tenant_id=$1) AS operations, (SELECT count(*)::int FROM sync_bootstrap_sessions WHERE tenant_id=$1) AS sessions, (SELECT count(*)::int FROM sync_bootstrap_items WHERE tenant_id=$1) AS items, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    for (const roleCase of syncRoleCases) {
      const headers = { authorization: `Bearer ${roleCase.token}` };
      const push = await app.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`,
        headers,
        payload: { operations: [{
          operationId: "70000000-0000-4000-8000-000000000001",
          type: "observation.create",
          payload: {
            cycleId: "40000000-0000-4000-8000-000000000001",
            observedAt: "2026-12-18T10:00:00.000Z"
          }
        }] }
      });
      assert.equal(push.statusCode, roleCase.canPush ? 401 : 403,
        `${roleCase.role} sync push must stop at the expected authorization boundary`);
      assert.equal(push.headers["cache-control"], "no-store");

      const pull = await app.inject({
        method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes`, headers
      });
      assert.equal(pull.statusCode, roleCase.canPull ? 401 : 403,
        `${roleCase.role} sync pull must stop at the expected device-auth boundary`);
      assert.equal(pull.headers["cache-control"], "no-store");

      const bootstrap = await app.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/sync/bootstrap`, headers
      });
      assert.equal(bootstrap.statusCode, roleCase.canPull ? 401 : 403,
        `${roleCase.role} bootstrap creation authorization mismatch`);
      assert.equal(bootstrap.headers["cache-control"], "no-store");

      const complete = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/70000000-0000-4000-8000-000000000002/complete`,
        headers,
        payload: { appliedItemCount: 0, lastItemCursor: "0" }
      });
      assert.equal(complete.statusCode, roleCase.canPull ? 401 : 403,
        `${roleCase.role} bootstrap completion authorization mismatch`);
      assert.equal(complete.headers["cache-control"], "no-store");

      const items = await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/70000000-0000-4000-8000-000000000002/items`,
        headers
      });
      assert.equal(items.statusCode, roleCase.canPull ? 401 : 403,
        `${roleCase.role} bootstrap item read authorization mismatch`);
      assert.equal(items.headers["cache-control"], "no-store");

      const invalidate = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/70000000-0000-4000-8000-000000000002/invalidate`,
        headers,
        payload: { reason: "CI role authorization matrix" }
      });
      assert.equal(invalidate.statusCode, roleCase.canInvalidate ? 404 : 403,
        `${roleCase.role} bootstrap invalidation must be owner/admin only`);
      assert.equal(invalidate.headers["cache-control"], "no-store");
    }
    const afterSyncRoleMatrix = await tenantQuery(
      "SELECT (SELECT count(*)::int FROM sync_operations WHERE tenant_id=$1) AS operations, (SELECT count(*)::int FROM sync_bootstrap_sessions WHERE tenant_id=$1) AS sessions, (SELECT count(*)::int FROM sync_bootstrap_items WHERE tenant_id=$1) AS items, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
      [tenantId]
    );
    assert.deepEqual(afterSyncRoleMatrix.rows[0], beforeSyncRoleMatrix.rows[0],
      "unauthenticated-device and denied-role requests must not mutate sync/bootstrap/audit state");

    // A valid device UUID from another tenant must not become an object-level
    // authorization bypass when the caller substitutes its own tenant ID.
    const crossTenantDeviceApp = buildApp(pool);
    const betaTenantId = "20000000-0000-4000-8000-000000000002";
    const betaOwner = await tokenFor("ci|beta-owner");
    const betaDeviceCreated = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/sync/devices`,
      headers: { authorization: `Bearer ${betaOwner}` },
      payload: {
        deviceCode: "CI-BETA-PRIVATE-DEVICE",
        displayName: "Beta private device",
        deviceType: "shared_tablet",
        assignedMembershipId: "20000000-0000-4000-8000-000000000222"
      }
    });
    assert.equal(betaDeviceCreated.statusCode, 201);
    const betaDeviceId = betaDeviceCreated.json().data.deviceId as string;

    const alphaDeviceList = await crossTenantDeviceApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` }
    });
    assert.equal(alphaDeviceList.statusCode, 200);
    assert.equal(alphaDeviceList.json().data.some((device: { id: string }) => device.id === betaDeviceId), false);

    const crossTenantDeviceProbes = [
      {
        method: "POST",
        suffix: "enrollment/reissue",
        payload: undefined,
        expectedStatus: 409,
        expectedCode: "DEVICE_NOT_PENDING"
      },
      {
        method: "POST",
        suffix: "activate",
        payload: { enrollmentCode: betaDeviceCreated.json().data.enrollmentCode },
        expectedStatus: 400,
        expectedCode: "INVALID_ENROLLMENT_CODE"
      },
      {
        method: "POST",
        suffix: "credentials/rotate",
        payload: undefined,
        expectedStatus: 404,
        expectedCode: "ACTIVE_DEVICE_NOT_FOUND"
      },
      {
        method: "PATCH",
        suffix: "assignment",
        payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000111" },
        expectedStatus: 404,
        expectedCode: "DEVICE_NOT_FOUND"
      },
      {
        method: "POST",
        suffix: "revoke",
        payload: { reason: "Cross-tenant authorization probe" },
        expectedStatus: 404,
        expectedCode: "DEVICE_NOT_FOUND"
      }
    ] as const;
    for (const probe of crossTenantDeviceProbes) {
      const response = await crossTenantDeviceApp.inject({
        method: probe.method,
        url: `/api/v1/tenants/${tenantId}/sync/devices/${betaDeviceId}/${probe.suffix}`,
        headers: { authorization: `Bearer ${assignedOwner}` },
        ...(probe.payload ? { payload: probe.payload } : {})
      });
      assert.equal(response.statusCode, probe.expectedStatus, `cross-tenant device ${probe.suffix} status`);
      assert.equal(response.json().error.code, probe.expectedCode, `cross-tenant device ${probe.suffix} error`);
      assert.equal(response.headers["cache-control"], "no-store");
    }

    const betaDeviceAfterProbes = await crossTenantDeviceApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/sync/devices`,
      headers: { authorization: `Bearer ${betaOwner}` }
    });
    assert.equal(betaDeviceAfterProbes.statusCode, 200);
    const unchangedBetaDevice = betaDeviceAfterProbes.json().data.find((device: { id: string }) => device.id === betaDeviceId);
    assert.equal(unchangedBetaDevice?.status, "pending");
    assert.equal(unchangedBetaDevice?.assignedMembershipId, "20000000-0000-4000-8000-000000000222");

    // Cross-tenant device probes must not create credentials/challenges or
    // append lifecycle audit events, even when the attacker knows the device UUID.
    const betaDeviceSideEffects = await fixturePool.query(
      `SELECT
         (SELECT count(*)::int FROM sync_device_enrollment_challenges
          WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL) AS open_challenges,
         (SELECT count(*)::int FROM sync_device_credentials
          WHERE tenant_id=$1 AND device_id=$2) AS credentials,
         (SELECT count(*)::int FROM audit_logs
          WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2::text
            AND action IN (
              'sync_device.enrollment_reissued',
              'sync_device.activated',
              'sync_device.credential_rotated',
              'sync_device.assignment_changed',
              'sync_device.revoked'
            )) AS lifecycle_audits`,
      [betaTenantId, betaDeviceId]
    );
    assert.deepEqual(betaDeviceSideEffects.rows[0], {
      open_challenges: 1,
      credentials: 0,
      lifecycle_audits: 0
    }, "cross-tenant device probes must not mutate credentials, challenges or lifecycle audit");

    // Create valid device credentials and a real Beta bootstrap session. Alpha
    // must not complete, invalidate, or page that session by substituting its
    // own tenant ID, even when the session UUID is known.
    const betaActivation = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/sync/devices/${betaDeviceId}/activate`,
      headers: { authorization: `Bearer ${betaOwner}` },
      payload: { enrollmentCode: betaDeviceCreated.json().data.enrollmentCode }
    });
    assert.equal(betaActivation.statusCode, 200);
    const betaCredential = betaActivation.json().data.credential as string;

    const alphaDeviceCreated = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: {
        deviceCode: "CI-ALPHA-CROSS-TENANT-BOOTSTRAP-DEVICE",
        displayName: "Alpha cross-tenant bootstrap probe",
        deviceType: "shared_tablet",
        assignedMembershipId: "10000000-0000-4000-8000-000000000111"
      }
    });
    assert.equal(alphaDeviceCreated.statusCode, 201);
    const alphaDeviceId = alphaDeviceCreated.json().data.deviceId as string;
    const alphaActivation = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${alphaDeviceId}/activate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { enrollmentCode: alphaDeviceCreated.json().data.enrollmentCode }
    });
    assert.equal(alphaActivation.statusCode, 200);
    const alphaCredential = alphaActivation.json().data.credential as string;

    const betaBootstrap = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${betaOwner}`, "x-device-credential": betaCredential }
    });
    assert.equal(betaBootstrap.statusCode, 201);
    const betaSessionId = betaBootstrap.json().data.sessionId as string;
    const betaItemCount = betaBootstrap.json().data.itemCount as number;
    const betaLastCursor = betaBootstrap.json().data.cursorWatermark as string;

    // A second device in the SAME tenant must not read or complete the first
    // device's bootstrap session merely because tenant membership is shared.
    const betaSecondDevice = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/sync/devices`,
      headers: { authorization: `Bearer ${betaOwner}` },
      payload: {
        deviceCode: "CI-BETA-SECOND-BOOTSTRAP-DEVICE",
        displayName: "Beta second bootstrap device",
        deviceType: "shared_tablet",
        assignedMembershipId: "20000000-0000-4000-8000-000000000222"
      }
    });
    assert.equal(betaSecondDevice.statusCode, 201);
    const betaSecondDeviceId = betaSecondDevice.json().data.deviceId as string;
    const betaSecondActivation = await crossTenantDeviceApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/sync/devices/${betaSecondDeviceId}/activate`,
      headers: { authorization: `Bearer ${betaOwner}` },
      payload: { enrollmentCode: betaSecondDevice.json().data.enrollmentCode }
    });
    assert.equal(betaSecondActivation.statusCode, 200);
    const betaSecondCredential = betaSecondActivation.json().data.credential as string;

    const sameTenantWrongDeviceProbes = [
      {
        method: "POST",
        suffix: "complete",
        payload: { appliedItemCount: betaItemCount, lastItemCursor: betaLastCursor }
      },
      {
        method: "GET",
        suffix: "items?after=0&limit=50",
        payload: undefined
      }
    ] as const;
    for (const probe of sameTenantWrongDeviceProbes) {
      const response = await crossTenantDeviceApp.inject({
        method: probe.method,
        url: `/api/v1/tenants/${betaTenantId}/sync/bootstrap/${betaSessionId}/${probe.suffix}`,
        headers: { authorization: `Bearer ${betaOwner}`, "x-device-credential": betaSecondCredential },
        ...(probe.payload ? { payload: probe.payload } : {})
      });
      assert.equal(response.statusCode, 404,
        `same-tenant wrong-device bootstrap ${probe.suffix} must be hidden`);
      assert.equal(response.json().error.code, "BOOTSTRAP_SESSION_NOT_FOUND");
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers.pragma, "no-cache");
    }

    const sameTenantSessionAfterProbes = await fixturePool.query(
      `SELECT completed_at, invalidated_at,
          (SELECT count(*)::int FROM tsrfarm.sync_bootstrap_items
           WHERE tenant_id=$1 AND session_id=$2) AS item_count
       FROM tsrfarm.sync_bootstrap_sessions
       WHERE tenant_id=$1 AND id=$2 AND verified_device_id=$3`,
      [betaTenantId, betaSessionId, betaDeviceId]
    );
    assert.equal(sameTenantSessionAfterProbes.rowCount, 1);
    assert.equal(sameTenantSessionAfterProbes.rows[0].completed_at, null);
    assert.equal(sameTenantSessionAfterProbes.rows[0].invalidated_at, null);
    assert.equal(sameTenantSessionAfterProbes.rows[0].item_count, betaItemCount);

    const crossTenantBootstrapProbes = [
      {
        method: "POST",
        suffix: "complete",
        payload: { appliedItemCount: betaItemCount, lastItemCursor: betaLastCursor }
      },
      {
        method: "POST",
        suffix: "invalidate",
        payload: { reason: "Alpha must not invalidate Beta snapshot" }
      },
      {
        method: "GET",
        suffix: "items?after=0&limit=50",
        payload: undefined
      }
    ] as const;
    for (const probe of crossTenantBootstrapProbes) {
      const response = await crossTenantDeviceApp.inject({
        method: probe.method,
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${betaSessionId}/${probe.suffix}`,
        headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": alphaCredential },
        ...(probe.payload ? { payload: probe.payload } : {})
      });
      assert.equal(response.statusCode, 404, `cross-tenant bootstrap ${probe.suffix} must be hidden`);
      assert.equal(response.headers["cache-control"], "no-store");
    }

    const betaBootstrapAfterProbes = await crossTenantDeviceApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/sync/bootstrap/${betaSessionId}/items?after=0&limit=50`,
      headers: { authorization: `Bearer ${betaOwner}`, "x-device-credential": betaCredential }
    });
    assert.equal(betaBootstrapAfterProbes.statusCode, 200);
    assert.equal(betaBootstrapAfterProbes.json().data.length, betaItemCount);
    assert.equal(betaBootstrapAfterProbes.headers["cache-control"], "no-store");

    await crossTenantDeviceApp.close();

    const created = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${admin}` },
      payload: {
        deviceCode: "CI-SHARED-TABLET-01",
        displayName: "CI Shared Tablet",
        deviceType: "shared_tablet",
        assignedMembershipId: "10000000-0000-4000-8000-000000000111"
      }
    });
    assert.equal(created.statusCode, 201);
    const { deviceId, enrollmentCode } = created.json().data;

    const assignedToViewer = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${admin}` },
      payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000112" }
    });
    assert.equal(assignedToViewer.statusCode, 200);
    assert.equal(
      assignedToViewer.json().data.assignedMembershipId,
      "10000000-0000-4000-8000-000000000112"
    );

    const assignmentAuditBeforeDenials = await tenantQuery(
      "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2 AND action='sync_device.assignment_changed'",
      [tenantId, deviceId]
    );
    assert.equal(assignmentAuditBeforeDenials.rows[0]?.count, 1);

    const crossTenantAssignment = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { assignedMembershipId: "20000000-0000-4000-8000-000000000222" }
    });
    assert.equal(crossTenantAssignment.statusCode, 400);
    assert.equal(crossTenantAssignment.json().error.code, "INVALID_DEVICE_ASSIGNMENT");

    const viewerAssignment = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${viewer}` },
      payload: { assignedMembershipId: null }
    });
    assert.equal(viewerAssignment.statusCode, 403);

    const assignmentAfterDenials = await tenantQuery(
      "SELECT assigned_membership_id AS membership_id FROM sync_devices WHERE tenant_id=$1 AND id=$2",
      [tenantId, deviceId]
    );
    assert.equal(
      assignmentAfterDenials.rows[0]?.membership_id,
      "10000000-0000-4000-8000-000000000112"
    );
    const assignmentAuditAfterDenials = await tenantQuery(
      "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2 AND action='sync_device.assignment_changed'",
      [tenantId, deviceId]
    );
    assert.equal(assignmentAuditAfterDenials.rows[0]?.count, 1);

    const restoreOwnerAssignment = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${admin}` },
      payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000111" }
    });
    assert.equal(restoreOwnerAssignment.statusCode, 200);

    const missingDeviceAssignment = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/90000000-0000-4000-8000-000000000999/assignment`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000111" }
    });
    assert.equal(missingDeviceAssignment.statusCode, 404);
    const duplicateCode = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: {
        deviceCode: "CI-SHARED-TABLET-01",
        displayName: "Duplicate CI Tablet",
        deviceType: "shared_tablet"
      }
    });
    assert.equal(duplicateCode.statusCode, 409);
    assert.equal(duplicateCode.json().error.code, "DEVICE_CODE_EXISTS");

    const prematureReissue = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/enrollment/reissue`,
      headers: { authorization: `Bearer ${assignedOwner}` }
    });
    assert.equal(prematureReissue.statusCode, 409);
    assert.equal(prematureReissue.json().error.code, "ENROLLMENT_CODE_STILL_VALID");

    // Expire the pending challenge deterministically instead of waiting ten minutes.
    // The test exercises the real Admin reissue endpoint and verifies old-code
    // invalidation plus the single-use audit event.
    const fixtureClient = await fixturePool.connect();
    let expiredChallengeCount = 0;
    try {
      await fixtureClient.query("BEGIN");
      await fixtureClient.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const expireEnrollment = await fixtureClient.query(
        "UPDATE sync_device_enrollment_challenges SET created_at=now()-interval '2 minutes', expires_at=now()-interval '1 second' WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL RETURNING id",
        [tenantId, deviceId]
      );
      expiredChallengeCount = expireEnrollment.rowCount ?? 0;
      await fixtureClient.query("COMMIT");
    } finally {
      await fixtureClient.query("ROLLBACK").catch(() => undefined);
      fixtureClient.release();
    }
    assert.equal(expiredChallengeCount, 1);

    const adminReissue = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/enrollment/reissue`,
      headers: { authorization: `Bearer ${admin}` }
    });
    assert.equal(adminReissue.statusCode, 200);
    const reissuedEnrollmentCode = adminReissue.json().data.enrollmentCode as string;
    assert.match(reissuedEnrollmentCode, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(reissuedEnrollmentCode, enrollmentCode);
    const enrollmentReissueAudit = await tenantQuery(
      "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2 AND action='sync_device.enrollment_reissued'",
      [tenantId, deviceId]
    );
    assert.equal(enrollmentReissueAudit.rows[0]?.count, 1);

    const oldEnrollmentActivation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/activate`,
      headers: { authorization: `Bearer ${admin}` },
      payload: { enrollmentCode }
    });
    assert.equal(oldEnrollmentActivation.statusCode, 400);
    assert.equal(oldEnrollmentActivation.json().error.code, "INVALID_ENROLLMENT_CODE");

    const badActivation = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/activate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { enrollmentCode: "A".repeat(43) }
    });
    assert.equal(badActivation.statusCode, 400);

    const activated = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/activate`,
      headers: { authorization: `Bearer ${admin}` },
      payload: { enrollmentCode: reissuedEnrollmentCode }
    });
    assert.equal(activated.statusCode, 200);
    const credential = activated.json().data.credential as string;
    assert.match(credential, /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/i);
    const credentialSecret = credential.split(".")[1]!;
    const activationAudit = await tenantQuery(
      "SELECT action,metadata::text AS metadata FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2 AND action='sync_device.activated'",
      [tenantId, deviceId]
    );
    assert.equal(activationAudit.rows.length, 1);
    assert.ok(activationAudit.rows[0].metadata.includes("credentialId"));
    assert.equal(activationAudit.rows[0].metadata.includes(credentialSecret), false);

    // A valid credential is still bound to the device's assigned membership.
    // A different active tenant member must not sync through that credential,
    // and the rejected attempt must not update device/credential last-used state.
    const assignDeviceToViewer = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000112" }
    });
    assert.equal(assignDeviceToViewer.statusCode, 200);
    const assignmentMismatchBefore = await tenantQuery(
      "SELECT d.last_seen_at, c.last_used_at FROM sync_devices d JOIN sync_device_credentials c ON c.tenant_id=d.tenant_id AND c.device_id=d.id WHERE d.tenant_id=$1 AND d.id=$2 AND c.status='active'",
      [tenantId, deviceId]
    );
    const wrongMemberSync = await sync(
      assignedOwner, credential, "70000000-0000-4000-8000-000000000099",
      "must not sync under a device assigned to another member"
    );
    assert.equal(wrongMemberSync.statusCode, 403);
    assert.equal(wrongMemberSync.json().error.code, "DEVICE_ASSIGNMENT_MISMATCH");
    assert.equal(wrongMemberSync.headers["cache-control"], "no-store");
    const assignmentMismatchAfter = await tenantQuery(
      "SELECT d.last_seen_at, c.last_used_at FROM sync_devices d JOIN sync_device_credentials c ON c.tenant_id=d.tenant_id AND c.device_id=d.id WHERE d.tenant_id=$1 AND d.id=$2 AND c.status='active'",
      [tenantId, deviceId]
    );
    assert.deepEqual(assignmentMismatchAfter.rows[0], assignmentMismatchBefore.rows[0],
      "assignment-mismatched sync must not update device or credential activity timestamps");
    const restoreDeviceOwner = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/assignment`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { assignedMembershipId: "10000000-0000-4000-8000-000000000111" }
    });
    assert.equal(restoreDeviceOwner.statusCode, 200);

    // The extra credential-binding probes consume the write-rate budget.
    // Rebuild only the test app between independent matrices; production
    // rate-limit policy remains unchanged.
    await app.close();
    app = buildApp(pool);

    // Exercise every device-management mutation against every non-admin tenant role.
    // Each denied request must leave device, enrollment, credential and audit state unchanged.
    const pendingForRoleMatrix = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: {
        deviceCode: "CI-ROLE-MATRIX-PENDING",
        displayName: "Role matrix pending device",
        deviceType: "shared_mobile"
      }
    });
    assert.equal(pendingForRoleMatrix.statusCode, 201);
    const pendingMatrixDeviceId = pendingForRoleMatrix.json().data.deviceId as string;
    const pendingMatrixEnrollmentCode = pendingForRoleMatrix.json().data.enrollmentCode as string;
    const roleMatrixDeviceIds = [deviceId, pendingMatrixDeviceId];

    const readDeviceMutationState = () => tenantQuery(
      `SELECT
         (SELECT count(*)::int FROM sync_devices WHERE tenant_id=$1 AND id=ANY($2::uuid[])) AS devices,
         (SELECT string_agg(id::text || ':' || status, ',' ORDER BY id) FROM sync_devices WHERE tenant_id=$1 AND id=ANY($2::uuid[])) AS device_states,
         (SELECT count(*)::int FROM sync_device_credentials WHERE tenant_id=$1 AND device_id=ANY($2::uuid[])) AS credentials,
         (SELECT count(*)::int FROM sync_device_credentials WHERE tenant_id=$1 AND device_id=ANY($2::uuid[]) AND status='active') AS active_credentials,
         (SELECT count(*)::int FROM sync_device_enrollment_challenges WHERE tenant_id=$1 AND device_id=ANY($2::uuid[])) AS challenges,
         (SELECT count(*)::int FROM sync_device_enrollment_challenges WHERE tenant_id=$1 AND device_id=ANY($2::uuid[]) AND consumed_at IS NOT NULL) AS consumed_challenges,
         (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=ANY($2::uuid[]::text[])) AS audits`,
      [tenantId, roleMatrixDeviceIds]
    );

    const beforeAllDeviceMutationDenials = await readDeviceMutationState();
    for (const roleCase of deviceReaders.filter((item) => !item.allowed)) {
      const headers = { authorization: `Bearer ${roleCase.token}` };
      const deniedMutations = [
        {
          name: "enrollment reissue",
          method: "POST",
          suffix: `/${pendingMatrixDeviceId}/enrollment/reissue`,
          payload: undefined
        },
        {
          name: "activation",
          method: "POST",
          suffix: `/${pendingMatrixDeviceId}/activate`,
          payload: { enrollmentCode: pendingMatrixEnrollmentCode }
        },
        {
          name: "credential rotation",
          method: "POST",
          suffix: `/${deviceId}/credentials/rotate`,
          payload: undefined
        },
        {
          name: "assignment change",
          method: "PATCH",
          suffix: `/${deviceId}/assignment`,
          payload: { assignedMembershipId: null }
        },
        {
          name: "revocation",
          method: "POST",
          suffix: `/${deviceId}/revoke`,
          payload: { reason: "Role matrix denied mutation probe" }
        }
      ] as const;

      for (const mutation of deniedMutations) {
        const response = await app.inject({
          method: mutation.method,
          url: `/api/v1/tenants/${tenantId}/sync/devices${mutation.suffix}`,
          headers,
          ...(mutation.payload ? { payload: mutation.payload } : {})
        });
        assert.equal(response.statusCode, 403,
          `${roleCase.role} must be denied device ${mutation.name}`);
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
    const afterAllDeviceMutationDenials = await readDeviceMutationState();
    assert.deepEqual(afterAllDeviceMutationDenials.rows[0], beforeAllDeviceMutationDenials.rows[0],
      "all device-management mutations must deny every non-admin role without changing device, challenge, credential or audit state");

    // The expanded authorization matrix intentionally exceeds the process-local
    // write limiter burst. Rebuild the test app before later independent scenarios;
    // do not weaken or bypass the production limiter.
    await app.close();
    app = buildApp(pool);

    const changesWithoutDevice = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=0&limit=10`,
      headers: { authorization: `Bearer ${assignedOwner}` }
    });
    assert.equal(changesWithoutDevice.statusCode, 401);
    const changesWithDevice = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=0&limit=10`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(changesWithDevice.statusCode, 200);

    const bootstrapWithoutDevice = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${assignedOwner}` }
    });
    assert.equal(bootstrapWithoutDevice.statusCode, 401);
    const bootstrapWithDevice = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(bootstrapWithDevice.statusCode, 201);
    const bootstrapSessionId = bootstrapWithDevice.json().data.sessionId as string;
    const accountingClient = await pool.connect();
    try {
      await accountingClient.query("BEGIN");
      await accountingClient.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const storedAccounting = await accountingClient.query(
        "SELECT item_count::text AS item_count,payload_bytes::text AS payload_bytes FROM sync_bootstrap_sessions WHERE tenant_id=$1 AND id=$2",
        [tenantId, bootstrapSessionId]
      );
      const measuredAccounting = await accountingClient.query(
        "SELECT count(*)::text AS item_count,COALESCE(sum(octet_length(payload::text)::bigint),0)::text AS payload_bytes FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2",
        [tenantId, bootstrapSessionId]
      );
      assert.equal(storedAccounting.rows[0]?.item_count, measuredAccounting.rows[0]?.item_count);
      assert.equal(storedAccounting.rows[0]?.payload_bytes, measuredAccounting.rows[0]?.payload_bytes);
      assert.equal(String(bootstrapWithDevice.json().data.itemCount), measuredAccounting.rows[0]?.item_count);
      assert.equal(bootstrapWithDevice.json().data.payloadBytes, measuredAccounting.rows[0]?.payload_bytes);
      await accountingClient.query("COMMIT");
    } finally {
      await accountingClient.query("ROLLBACK").catch(() => undefined);
      accountingClient.release();
    }
    const bootstrapPage = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/items?after=0&limit=50`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(bootstrapPage.statusCode, 200);
    const secondDevice = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { deviceCode: "CI-SECOND-UNASSIGNED", displayName: "Second CI Device", deviceType: "shared_mobile" }
    });
    assert.equal(secondDevice.statusCode, 201);
    const secondDeviceId = secondDevice.json().data.deviceId as string;
    const secondActivated = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${secondDeviceId}/activate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { enrollmentCode: secondDevice.json().data.enrollmentCode }
    });
    assert.equal(secondActivated.statusCode, 200);
    const secondCredential = secondActivated.json().data.credential as string;
    const crossDeviceBootstrapPage = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/items?after=0&limit=50`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": secondCredential }
    });
    assert.equal(crossDeviceBootstrapPage.statusCode, 404);

    const lastBootstrapCursor = await tenantQuery(
      "SELECT COALESCE(max(item_cursor),0)::text AS cursor FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2",
      [tenantId, bootstrapSessionId]
    );
    const expectedBootstrapCursor = lastBootstrapCursor.rows[0]?.cursor as string;
    const bootstrapCountMismatch = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/complete`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential },
      payload: { appliedItemCount: bootstrapWithDevice.json().data.itemCount + 1, lastItemCursor: expectedBootstrapCursor }
    });
    assert.equal(bootstrapCountMismatch.statusCode, 409);
    assert.equal(bootstrapCountMismatch.json().error.code, "BOOTSTRAP_COMPLETION_MISMATCH");

    const bootstrapCursorMismatch = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/complete`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential },
      payload: { appliedItemCount: bootstrapWithDevice.json().data.itemCount, lastItemCursor: expectedBootstrapCursor === "0" ? "1" : "0" }
    });
    assert.equal(bootstrapCursorMismatch.statusCode, 409);
    assert.equal(bootstrapCursorMismatch.json().error.code, "BOOTSTRAP_COMPLETION_MISMATCH");

    const completedBootstrap = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/complete`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential },
      payload: { appliedItemCount: bootstrapWithDevice.json().data.itemCount, lastItemCursor: expectedBootstrapCursor }
    });
    assert.equal(completedBootstrap.statusCode, 200);
    assert.equal(completedBootstrap.json().data.status, "complete");
    assert.equal(completedBootstrap.json().data.idempotent, false);

    const repeatedBootstrapCompletion = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/complete`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential },
      payload: { appliedItemCount: bootstrapWithDevice.json().data.itemCount, lastItemCursor: expectedBootstrapCursor }
    });
    assert.equal(repeatedBootstrapCompletion.statusCode, 200);
    assert.equal(repeatedBootstrapCompletion.json().data.idempotent, true);

    const completedBootstrapPage = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/items?after=0&limit=50`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(completedBootstrapPage.statusCode, 404);

    const completionBySecondDevice = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/complete`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": secondCredential },
      payload: { appliedItemCount: bootstrapWithDevice.json().data.itemCount, lastItemCursor: expectedBootstrapCursor }
    });
    assert.equal(completionBySecondDevice.statusCode, 404);

    const completionAudit = await tenantQuery(
      "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_bootstrap_session' AND resource_id=$2 AND action='sync_bootstrap.completed'",
      [tenantId, bootstrapSessionId]
    );
    assert.equal(completionAudit.rows[0]?.count, 1);

    const invalidateCompletedSession = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "Completed snapshots are immutable" }
    });
    assert.equal(invalidateCompletedSession.statusCode, 409);
    assert.equal(invalidateCompletedSession.json().error.code, "BOOTSTRAP_SESSION_ALREADY_COMPLETED");

    const invalidationSessionResponse = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(invalidationSessionResponse.statusCode, 201);
    const invalidationSessionId = invalidationSessionResponse.json().data.sessionId as string;

    const viewerInvalidation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${viewer}` },
      payload: { reason: "viewer must not invalidate" }
    });
    assert.equal(viewerInvalidation.statusCode, 403);

    const whitespaceOnlyInvalidation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "   " }
    });
    assert.equal(whitespaceOnlyInvalidation.statusCode, 400);
    assert.equal(whitespaceOnlyInvalidation.json().error.code, "INVALID_BOOTSTRAP_INVALIDATION_REASON");

    const tooShortInvalidation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "ab" }
    });
    assert.equal(tooShortInvalidation.statusCode, 400);

    const controlCharacterInvalidation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "invalid\nreason" }
    });
    assert.equal(controlCharacterInvalidation.statusCode, 400);
    assert.equal(controlCharacterInvalidation.json().error.code, "INVALID_BOOTSTRAP_INVALIDATION_REASON");

    const invalidatedBootstrap = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "Security review requested invalidation" }
    });
    assert.equal(invalidatedBootstrap.statusCode, 200);
    assert.equal(invalidatedBootstrap.json().data.status, "invalidated");
    assert.equal(invalidatedBootstrap.json().data.idempotent, false);

    const repeatedInvalidation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/invalidate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { reason: "Duplicate request should not create another audit" }
    });
    assert.equal(repeatedInvalidation.statusCode, 200);
    assert.equal(repeatedInvalidation.json().data.idempotent, true);

    const invalidatedBootstrapPage = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${invalidationSessionId}/items?after=0&limit=50`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(invalidatedBootstrapPage.statusCode, 404);

    const invalidationAudit = await tenantQuery(
      "SELECT count(*)::int AS count, min(metadata->>'reason') AS reason FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_bootstrap_session' AND resource_id=$2 AND action='sync_bootstrap.invalidated'",
      [tenantId, invalidationSessionId]
    );
    assert.equal(invalidationAudit.rows[0]?.count, 1);
    assert.equal(invalidationAudit.rows[0]?.reason, "Security review requested invalidation");

    // A page-read transaction holding FOR SHARE must serialize with invalidation's FOR UPDATE.
    const pageLockSessionResponse = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(pageLockSessionResponse.statusCode, 201);
    const pageLockSessionId = pageLockSessionResponse.json().data.sessionId as string;
    const pageReadLock = await pool.connect();
    try {
      await pageReadLock.query("BEGIN");
      await pageReadLock.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      await pageReadLock.query(
        "SELECT id FROM sync_bootstrap_sessions WHERE tenant_id=$1 AND id=$2 FOR SHARE",
        [tenantId, pageLockSessionId]
      );
      const blockedInvalidation = app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${pageLockSessionId}/invalidate`,
        headers: { authorization: `Bearer ${assignedOwner}` },
        payload: { reason: "Wait for active bootstrap page reader" }
      });
      let lockWaitObserved = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const waiting = await tenantQuery(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND application_name=$1 AND wait_event_type='Lock' AND query ILIKE 'SELECT id,completed_at,invalidated_at FROM sync_bootstrap_sessions%') AS blocked",
          ["tsrfarm-device-integration"]
        );
        if (waiting.rows[0]?.blocked === true) {
          lockWaitObserved = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(lockWaitObserved, true, "invalidation query must be observed waiting on the page-read row lock");
      await pageReadLock.query("COMMIT");
      const afterPageRead = await blockedInvalidation;
      assert.equal(afterPageRead.statusCode, 200);
      assert.equal(afterPageRead.json().data.status, "invalidated");
    } finally {
      await pageReadLock.query("ROLLBACK").catch(() => undefined);
      pageReadLock.release();
    }

    // Completion and invalidation race for the same terminal state; exactly one may win.
    const terminalRaceSessionResponse = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/bootstrap`,
      headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential }
    });
    assert.equal(terminalRaceSessionResponse.statusCode, 201);
    const terminalRaceSessionId = terminalRaceSessionResponse.json().data.sessionId as string;
    const terminalRaceCursor = await tenantQuery(
      "SELECT COALESCE(max(item_cursor),0)::text AS cursor FROM sync_bootstrap_items WHERE tenant_id=$1 AND session_id=$2",
      [tenantId, terminalRaceSessionId]
    );
    const terminalRaceCount = terminalRaceSessionResponse.json().data.itemCount as number;
    // Use a fresh Fastify instance so earlier role-matrix requests do not exhaust
    // the per-process IP write budget before the concurrency assertion.
    const raceApp = buildApp(pool);
    const [raceCompletion, raceInvalidation] = await Promise.all([
      raceApp.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${terminalRaceSessionId}/complete`,
        headers: { authorization: `Bearer ${assignedOwner}`, "x-device-credential": credential },
        payload: { appliedItemCount: terminalRaceCount, lastItemCursor: terminalRaceCursor.rows[0]?.cursor ?? "0" }
      }),
      raceApp.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${terminalRaceSessionId}/invalidate`,
        headers: { authorization: `Bearer ${assignedOwner}` },
        payload: { reason: "Concurrent administrative invalidation" }
      })
    ]);
    const raceSucceeded = [raceCompletion.statusCode, raceInvalidation.statusCode].filter(status => status === 200);
    const raceConflicted = [raceCompletion.statusCode, raceInvalidation.statusCode].filter(status => status === 409);
    assert.equal(raceSucceeded.length, 1, "exactly one terminal transition must succeed");
    assert.equal(raceConflicted.length, 1, `the losing terminal transition must conflict; completion=${raceCompletion.statusCode}, invalidation=${raceInvalidation.statusCode}`);
    await raceApp.close();
    const terminalState = await tenantQuery(
      "SELECT completed_at IS NOT NULL AS completed, invalidated_at IS NOT NULL AS invalidated FROM sync_bootstrap_sessions WHERE tenant_id=$1 AND id=$2",
      [tenantId, terminalRaceSessionId]
    );
    assert.notEqual(terminalState.rows[0]?.completed, terminalState.rows[0]?.invalidated, "exactly one terminal timestamp must be set");
    const terminalAudit = await tenantQuery(
      "SELECT action,count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_bootstrap_session' AND resource_id=$2 AND action IN ('sync_bootstrap.completed','sync_bootstrap.invalidated') GROUP BY action",
      [tenantId, terminalRaceSessionId]
    );
    assert.equal(terminalAudit.rows.reduce((sum,row) => sum + row.count, 0), 1, "only the winning terminal transition may emit an audit event");
    assert.equal(terminalAudit.rows[0]?.action, terminalState.rows[0]?.completed ? "sync_bootstrap.completed" : "sync_bootstrap.invalidated");

    // Start a fresh test server for the remaining lifecycle assertions; the
    // earlier role matrix intentionally exercises enough writes to hit the
    // production per-IP budget, which is not the subject of these tests.
    await app.close();
    app = buildApp(pool);

    const replayId = "50000000-0000-4000-8000-000000000001";
    const first = await sync(assignedOwner, credential, replayId);
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().data.results[0].code, "CYCLE_NOT_FOUND");
    const replay = await sync(assignedOwner, credential, replayId);
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().data.results[0].replayed, true);
    const changedPayload = await sync(assignedOwner, credential, replayId, "different payload");
    assert.equal(changedPayload.statusCode, 200);
    assert.equal(changedPayload.json().data.results[0].code, "OPERATION_ID_REUSED");

    const assignmentMismatch = await sync(otherOwner, credential, "50000000-0000-4000-8000-000000000002");
    assert.equal(assignmentMismatch.statusCode, 403);
    assert.equal(assignmentMismatch.json().error.code, "DEVICE_ASSIGNMENT_MISMATCH");

    const invalidCredential = await sync(assignedOwner, credential.slice(0, -1) + (credential.endsWith("A") ? "B" : "A"), "50000000-0000-4000-8000-000000000003");
    assert.equal(invalidCredential.statusCode, 401);

    // Credential rotation and an in-flight sync must serialize on the device
    // row. Hold that row first, let sync queue for its NO KEY UPDATE lock, then
    // queue rotation's FOR UPDATE lock behind it. Once released, the sync that
    // acquired the device lock first may finish; rotation then revokes its
    // credential atomically and only the replacement credential remains valid.
    const rotationRaceLock = await pool.connect();
    let syncLockObserved = false;
    let rotationLockObserved = false;
    let newCredential = "";
    try {
      await rotationRaceLock.query("BEGIN");
      await rotationRaceLock.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      await rotationRaceLock.query(
        "SELECT id FROM sync_devices WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        [tenantId, deviceId]
      );

      const syncDuringRotation = sync(
        assignedOwner, credential, "50000000-0000-4000-8000-000000000004"
      );
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await tenantQuery(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND application_name=$1 AND wait_event_type='Lock' AND query ILIKE 'SELECT id,assigned_membership_id FROM sync_devices%') AS blocked",
          ["tsrfarm-device-integration"]
        );
        if (waiting.rows[0]?.blocked === true) {
          syncLockObserved = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(syncLockObserved, true, "sync authentication must wait for the device row lock");

      const rotationDuringSync = app.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/credentials/rotate`,
        headers: { authorization: `Bearer ${admin}` }
      });
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await tenantQuery(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND application_name=$1 AND wait_event_type='Lock' AND query ILIKE 'SELECT status FROM sync_devices%') AS blocked",
          ["tsrfarm-device-integration"]
        );
        if (waiting.rows[0]?.blocked === true) {
          rotationLockObserved = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(rotationLockObserved, true, "credential rotation must queue behind the in-flight sync lock");

      await rotationRaceLock.query("COMMIT");
      const [syncResult, rotated] = await Promise.all([syncDuringRotation, rotationDuringSync]);
      assert.equal(syncResult.statusCode, 200);
      assert.equal(rotated.statusCode, 200);
      newCredential = rotated.json().data.credential as string;

      const oldAfterRotation = await sync(assignedOwner, credential, "50000000-0000-4000-8000-000000000005");
      assert.equal(oldAfterRotation.statusCode, 401);
      const newAfterRotation = await sync(assignedOwner, newCredential, "50000000-0000-4000-8000-000000000006");
      assert.equal(newAfterRotation.statusCode, 200);
    } finally {
      await rotationRaceLock.query("ROLLBACK").catch(() => undefined);
      rotationRaceLock.release();
    }

    const crop = await tenantQuery("SELECT id FROM crops WHERE code='rice' AND is_active=true LIMIT 1");
    assert.ok(crop.rows[0]?.id);
    const cycleResponse = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/10000000-0000-4000-8000-000000000033/planting-cycles`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { cropId: crop.rows[0].id, name: "CI device sync cycle", plantedOn: "2026-12-01" }
    });
    assert.equal(cycleResponse.statusCode, 201);
    const cycleId = cycleResponse.json().data.id as string;
    const activateCycle = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { status: "active" }
    });
    assert.equal(activateCycle.statusCode, 200);

    // A transient database failure must not be persisted as a terminal
    // idempotency receipt. The first observation insert fails once; retrying
    // the exact same operationId and payload must execute and succeed.
    await fixturePool.query("CREATE SEQUENCE public.tsrfarm_ci_sync_retry_probe_seq START 1");
    await fixturePool.query(`
      CREATE FUNCTION public.tsrfarm_ci_sync_retry_probe()
      RETURNS trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog
      AS $tsrfarm_retry$
      BEGIN
        IF NEW.summary = 'CI transient retry probe'
           AND nextval('public.tsrfarm_ci_sync_retry_probe_seq') = 1 THEN
          RAISE EXCEPTION 'injected one-time transient sync failure'
            USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END;
      $tsrfarm_retry$`);
    await fixturePool.query(`
      CREATE TRIGGER tsrfarm_ci_sync_retry_probe
      BEFORE INSERT ON tsrfarm.observations
      FOR EACH ROW EXECUTE FUNCTION public.tsrfarm_ci_sync_retry_probe()`);
    try {
      const retryOperationId = "50000000-0000-4000-8000-000000000013";
      const failedAttempt = await sync(assignedOwner, newCredential, retryOperationId, "CI transient retry probe", cycleId);
      assert.equal(failedAttempt.statusCode, 200);
      assert.equal(failedAttempt.json().data.results[0].code, "OPERATION_PROCESSING_FAILED");
      const receiptAfterFailure = await fixturePool.query(
        "SELECT count(*)::int AS count FROM tsrfarm.sync_operations WHERE tenant_id=$1 AND verified_device_id=$2 AND operation_id=$3",
        [tenantId, deviceId, retryOperationId]
      );
      assert.equal(receiptAfterFailure.rows[0]?.count, 0,
        "transient processing failure must not create a durable idempotency receipt");

      const successfulRetry = await sync(assignedOwner, newCredential, retryOperationId, "CI transient retry probe", cycleId);
      assert.equal(successfulRetry.statusCode, 200);
      assert.equal(successfulRetry.json().data.results[0].status, "accepted",
        "the same operationId and payload must be processed after a transient failure");
      const receiptAfterRetry = await fixturePool.query(
        "SELECT count(*)::int AS count FROM tsrfarm.sync_operations WHERE tenant_id=$1 AND verified_device_id=$2 AND operation_id=$3",
        [tenantId, deviceId, retryOperationId]
      );
      assert.equal(receiptAfterRetry.rows[0]?.count, 1,
        "successful retry must persist exactly one idempotency receipt");
    } finally {
      await fixturePool.query("DROP TRIGGER IF EXISTS tsrfarm_ci_sync_retry_probe ON tsrfarm.observations");
      await fixturePool.query("DROP FUNCTION IF EXISTS public.tsrfarm_ci_sync_retry_probe()");
      await fixturePool.query("DROP SEQUENCE IF EXISTS public.tsrfarm_ci_sync_retry_probe_seq");
    }

    // Same operation ID is idempotent per verified device; distinct devices must not collide.
    const crossDeviceOperationId = "50000000-0000-4000-8000-000000000010";
    const firstDeviceObservation = await sync(assignedOwner, newCredential, crossDeviceOperationId, "same op", cycleId);
    assert.equal(firstDeviceObservation.statusCode, 200);
    assert.equal(firstDeviceObservation.json().data.results[0].status, "accepted");
    const firstDeviceReplay = await sync(assignedOwner, newCredential, crossDeviceOperationId, "same op", cycleId);
    assert.equal(firstDeviceReplay.json().data.results[0].replayed, true);
    const secondDeviceObservation = await sync(assignedOwner, secondCredential, crossDeviceOperationId, "same op", cycleId);
    assert.equal(secondDeviceObservation.statusCode, 200);
    assert.equal(secondDeviceObservation.json().data.results[0].status, "accepted");
    assert.notEqual(secondDeviceObservation.json().data.results[0].resourceId, firstDeviceObservation.json().data.results[0].resourceId);
    const secondDeviceReplay = await sync(assignedOwner, secondCredential, crossDeviceOperationId, "same op", cycleId);
    assert.equal(secondDeviceReplay.json().data.results[0].replayed, true);
    const sharedDeviceByOtherMember = await sync(otherOwner, secondCredential, "50000000-0000-4000-8000-000000000011", "shared tablet", cycleId);
    assert.equal(sharedDeviceByOtherMember.statusCode, 200);
    assert.equal(sharedDeviceByOtherMember.json().data.results[0].status, "accepted");

    const closeCycle = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { status: "harvested" }
    });
    assert.equal(closeCycle.statusCode, 200);
    const syncAfterClosure = await sync(assignedOwner, newCredential, "50000000-0000-4000-8000-000000000012", "must be rejected", cycleId);
    assert.equal(syncAfterClosure.statusCode, 200);
    assert.equal(syncAfterClosure.json().data.results[0].code, "CYCLE_NOT_ACTIVE");
    const esp32Device = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { deviceCode: "CI-ESP32-01", displayName: "CI ESP32 Controller", deviceType: "esp32" }
    });
    assert.equal(esp32Device.statusCode, 201);
    const esp32Activation = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${esp32Device.json().data.deviceId}/activate`,
      headers: { authorization: `Bearer ${assignedOwner}` },
      payload: { enrollmentCode: esp32Device.json().data.enrollmentCode }
    });
    assert.equal(esp32Activation.statusCode, 409);
    assert.equal(esp32Activation.json().error.code, "MACHINE_DEVICE_FLOW_NOT_AVAILABLE");

    const revoked = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${deviceId}/revoke`,
      headers: { authorization: `Bearer ${admin}` },
      payload: { reason: "CI lifecycle test completed" }
    });
    assert.equal(revoked.statusCode, 200);
    const afterRevoke = await sync(assignedOwner, newCredential, "50000000-0000-4000-8000-000000000006");
    assert.equal(afterRevoke.statusCode, 401);

  } finally {
    await app.close();
    await pool.end();
    await fixturePool.end();
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
    await new Promise<void>((resolve, reject) => jwksServer.close((error) => error ? reject(error) : resolve()));
  }
});
