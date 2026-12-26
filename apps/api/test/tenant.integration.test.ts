import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;

test("tenant farm and plot API enforces membership, role permissions and RLS with pooled connections", {
  skip: !databaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "tsrfarm-tenant-ci";
  jwk.alg = "ES256";
  jwk.use = "sig";

  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");
  const issuerOne = "https://issuer-one.example.test";
  const issuerTwo = "https://issuer-two.example.test";
  const jwksUrl = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;
  const previous = {
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwks: process.env.AUTH_JWKS_URL
  };
  process.env.AUTH_ISSUER = issuerOne;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = jwksUrl;

  const tokenFor = async (subject: string, tokenIssuer = issuerOne) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-tenant-ci" })
    .setIssuer(tokenIssuer).setAudience("tsrfarm-api")
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(privateKey);

  const alphaTenant = "10000000-0000-4000-8000-000000000001";
  const betaTenant = "20000000-0000-4000-8000-000000000002";
  const alphaOwnerToken = await tokenFor("ci|alpha-owner");
  const alphaViewerToken = await tokenFor("ci|alpha-viewer");
  const alphaAdminToken = await tokenFor("ci|alpha-admin");
  const alphaFarmManagerToken = await tokenFor("ci|alpha-farm-manager");
  const alphaAgronomistToken = await tokenFor("ci|alpha-agronomist");
  const alphaFieldWorkerToken = await tokenFor("ci|alpha-field-worker");
  const betaOwnerToken = await tokenFor("ci|beta-owner");
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const adminDatabaseUrl = process.env.DATABASE_URL;
  assert.ok(adminDatabaseUrl, "DATABASE_URL must provide the isolated CI database-owner connection");
  const adminPool = new Pool({ connectionString: adminDatabaseUrl, max: 2 });
  const app = buildApp(pool);
  const concurrentPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const concurrentApp = buildApp(concurrentPool);

  try {
    const tenantRuntimePrivileges = await pool.query<{
      table_update: boolean; id_update: boolean; status_update: boolean;
    }>(
      `SELECT
         has_table_privilege(current_user, 'tsrfarm.tenants', 'UPDATE') AS table_update,
         has_column_privilege(current_user, 'tsrfarm.tenants', 'id', 'UPDATE') AS id_update,
         has_column_privilege(current_user, 'tsrfarm.tenants', 'status', 'UPDATE') AS status_update`
    );
    assert.deepEqual(tenantRuntimePrivileges.rows[0], {
      table_update: false, id_update: false, status_update: false
    });

    const alphaList = await app.inject({
      method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(alphaList.statusCode, 200);
    assert.equal(alphaList.headers["cache-control"], "no-store");
    assert.equal(alphaList.headers.pragma, "no-cache");
    assert.equal(alphaList.json().data.length, 1);
    assert.equal(alphaList.json().data[0].name, "CI Alpha Farm");

    // Exercise real route handlers against the complete tenant role matrix.
    // Read permissions are checked for all roles; write permissions are checked
    // with both allowed and denied roles on farm and plot routes.
    const roleMatrix = [
      { role: "owner", token: alphaOwnerToken, farmWrite: true, plotWrite: true },
      { role: "admin", token: alphaAdminToken, farmWrite: true, plotWrite: true },
      { role: "farm_manager", token: alphaFarmManagerToken, farmWrite: true, plotWrite: true },
      { role: "agronomist", token: alphaAgronomistToken, farmWrite: false, plotWrite: true },
      { role: "field_worker", token: alphaFieldWorkerToken, farmWrite: false, plotWrite: false },
      { role: "viewer", token: alphaViewerToken, farmWrite: false, plotWrite: false }
    ] as const;
    const alphaFarmId = "10000000-0000-4000-8000-000000000011";
    const alphaFixturePlotId = "10000000-0000-4000-8000-000000000033";

    // Farm creation has its own six-role matrix; farm PATCH alone does
    // not prove POST authorization. Isolate this matrix's rate-limit budget.
    const farmCreateMatrixApp = buildApp(pool);
    try {
      for (const roleCase of roleMatrix) {
        const before = await adminPool.query(
          "SELECT (SELECT count(*)::int FROM tsrfarm.farms WHERE tenant_id=$1) AS farms, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits",
          [alphaTenant]
        );
        const response = await farmCreateMatrixApp.inject({
          method: "POST",
          url: `/api/v1/tenants/${alphaTenant}/farms`,
          headers: { authorization: `Bearer ${roleCase.token}` },
          payload: { name: `Farm create role matrix ${roleCase.role}` }
        });
        assert.equal(response.statusCode, roleCase.farmWrite ? 201 : 403,
          `${roleCase.role} farm:write POST authorization mismatch`);
        const after = await adminPool.query(
          "SELECT (SELECT count(*)::int FROM tsrfarm.farms WHERE tenant_id=$1) AS farms, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits",
          [alphaTenant]
        );
        if (roleCase.farmWrite) {
          assert.equal(response.json().data.name, `Farm create role matrix ${roleCase.role}`);
          assert.equal(after.rows[0].farms, before.rows[0].farms + 1,
            `${roleCase.role} farm create must persist exactly one farm`);
          assert.equal(after.rows[0].audits, before.rows[0].audits + 1,
            `${roleCase.role} farm create must persist exactly one audit event`);
        } else {
          assert.deepEqual(after.rows[0], before.rows[0],
            `${roleCase.role} denied farm create must not mutate farm or audit state`);
        }
      }
    } finally {
      await farmCreateMatrixApp.close();
    }

    for (const roleCase of roleMatrix) {
      const farmRead = await app.inject({
        method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms`,
        headers: { authorization: `Bearer ${roleCase.token}` }
      });
      assert.equal(farmRead.statusCode, 200, `${roleCase.role} must retain farm:read`);

      const plotRead = await app.inject({
        method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots`,
        headers: { authorization: `Bearer ${roleCase.token}` }
      });
      assert.equal(plotRead.statusCode, 200, `${roleCase.role} must retain plot:read`);

      const beforeDeniedFarmWrite = roleCase.farmWrite ? null : await adminPool.query<{ name: string; updated_at: Date; audits: number }>(
        `SELECT f.name, f.updated_at,
           (SELECT count(*)::int FROM tsrfarm.audit_logs
            WHERE tenant_id=$1 AND resource_type='farm' AND resource_id=$2::text AND action='farm.updated') AS audits
         FROM tsrfarm.farms f WHERE f.tenant_id=$1 AND f.id=$2::uuid`,
        [alphaTenant, alphaFarmId]
      );
      const farmWrite = await app.inject({
        method: "PATCH", url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}`,
        headers: { authorization: `Bearer ${roleCase.token}` },
        payload: { name: "CI Alpha Farm" }
      });
      assert.equal(farmWrite.statusCode, roleCase.farmWrite ? 200 : 403,
        `${roleCase.role} farm:write authorization mismatch`);
      assert.equal(farmWrite.headers["cache-control"], "no-store",
        `${roleCase.role} farm mutation response must not be cached`);
      assert.equal(farmWrite.headers.pragma, "no-cache",
        `${roleCase.role} farm mutation response must carry legacy no-cache header`);
      if (!roleCase.farmWrite) {
        const afterDeniedFarmWrite = await adminPool.query<{ name: string; updated_at: Date; audits: number }>(
          `SELECT f.name, f.updated_at,
             (SELECT count(*)::int FROM tsrfarm.audit_logs
              WHERE tenant_id=$1 AND resource_type='farm' AND resource_id=$2::text AND action='farm.updated') AS audits
           FROM tsrfarm.farms f WHERE f.tenant_id=$1 AND f.id=$2::uuid`,
          [alphaTenant, alphaFarmId]
        );
        assert.deepEqual(afterDeniedFarmWrite.rows[0], beforeDeniedFarmWrite?.rows[0],
          `${roleCase.role} denied farm write must preserve farm state and audit log`);
      }

      const beforeDeniedPlotWrite = roleCase.plotWrite ? null : await adminPool.query<{ plots: number; audits: number }>(
        "SELECT (SELECT count(*)::int FROM tsrfarm.plots WHERE tenant_id=$1) AS plots, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits",
        [alphaTenant]
      );
      const plotWrite = await app.inject({
        method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots`,
        headers: { authorization: `Bearer ${roleCase.token}` },
        payload: { name: `Role matrix plot ${roleCase.role}` }
      });
      assert.equal(plotWrite.statusCode, roleCase.plotWrite ? 201 : 403,
        `${roleCase.role} plot:write authorization mismatch`);
      if (!roleCase.plotWrite) {
        const afterDeniedPlotWrite = await adminPool.query<{ plots: number; audits: number }>(
          "SELECT (SELECT count(*)::int FROM tsrfarm.plots WHERE tenant_id=$1) AS plots, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1) AS audits",
          [alphaTenant]
        );
        assert.deepEqual(afterDeniedPlotWrite.rows[0], beforeDeniedPlotWrite?.rows[0],
          `${roleCase.role} denied plot write must not mutate data or append audit records`);
      }

      // Archive has a narrower permission set than plot:write. Give every
      // role its own active plot so allowed mutations cannot affect later probes.
      const archiveTarget = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { name: `Archive matrix target ${roleCase.role}` }
      });
      assert.equal(archiveTarget.statusCode, 201);
      const archiveTargetId = archiveTarget.json().data.id as string;
      const beforeArchiveProbe = await adminPool.query(
        `SELECT
           (SELECT status FROM tsrfarm.plots WHERE tenant_id=$1 AND id=$2) AS status,
           (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.archived') AS archive_audits`,
        [alphaTenant, archiveTargetId]
      );
      const archiveAttempt = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots/${archiveTargetId}/archive`,
        headers: { authorization: `Bearer ${roleCase.token}` }
      });
      const archiveAllowed = ["owner", "admin", "farm_manager"].includes(roleCase.role);
      assert.equal(archiveAttempt.statusCode, archiveAllowed ? 200 : 403,
        `${roleCase.role} plot:archive authorization mismatch`);
      if (!archiveAllowed) {
        const afterArchiveProbe = await adminPool.query(
          `SELECT
             (SELECT status FROM tsrfarm.plots WHERE tenant_id=$1 AND id=$2) AS status,
             (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.archived') AS archive_audits`,
          [alphaTenant, archiveTargetId]
        );
        assert.deepEqual(afterArchiveProbe.rows[0], beforeArchiveProbe.rows[0],
          `${roleCase.role} denied plot archive must preserve active state and audit log`);
      } else {
        assert.equal(archiveAttempt.json().data.status, "archived");
      }
    }

    // Exercise the nested plot PATCH permission independently from plot creation.
    // Use a fresh Fastify instance so this additional matrix cannot consume the
    // rate-limit budget of the unrelated tenant concurrency probes below.
    const plotPatchMatrixApp = buildApp(pool);
    try {
      const patchTarget = await plotPatchMatrixApp.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { name: "Plot PATCH role-matrix target" }
      });
      assert.equal(patchTarget.statusCode, 201);
      const patchTargetId = patchTarget.json().data.id as string;

      for (const roleCase of roleMatrix) {
        const before = await adminPool.query(
          `SELECT p.name, p.updated_at,
             (SELECT count(*)::int FROM tsrfarm.audit_logs
              WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.updated') AS audits
           FROM tsrfarm.plots p WHERE p.tenant_id=$1::uuid AND p.id=$2::uuid::uuid`,
          [alphaTenant, patchTargetId]
        );
        const patch = await plotPatchMatrixApp.inject({
          method: "PATCH",
          url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}/plots/${patchTargetId}`,
          headers: { authorization: `Bearer ${roleCase.token}` },
          payload: { name: `Plot PATCH by ${roleCase.role}` }
        });
        assert.equal(patch.statusCode, roleCase.plotWrite ? 200 : 403,
          `${roleCase.role} plot:write PATCH authorization mismatch`);
        assert.equal(patch.headers["cache-control"], "no-store");
        if (!roleCase.plotWrite) {
          const after = await adminPool.query(
            `SELECT p.name, p.updated_at,
               (SELECT count(*)::int FROM tsrfarm.audit_logs
                WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.updated') AS audits
             FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2::uuid`,
            [alphaTenant, patchTargetId]
          );
          assert.deepEqual(after.rows[0], before.rows[0],
            `${roleCase.role} denied plot PATCH must preserve plot state and audit log`);
        } else {
          assert.equal(patch.json().data.name, `Plot PATCH by ${roleCase.role}`);
        }
      }
    } finally {
      await plotPatchMatrixApp.close();
    }

    // Force a database exception containing sensitive-looking internals and
    // prove the tenant middleware returns only its fixed public error contract.
    await adminPool.query(`
      CREATE OR REPLACE FUNCTION public.ci_raise_sensitive_error()
      RETURNS trigger
      LANGUAGE plpgsql
      SET search_path = pg_catalog, tsrfarm, pg_temp
      AS $function$
      BEGIN
        IF NEW.name = 'CI_TRIGGER_ERROR_SENTINEL' THEN
          RAISE EXCEPTION 'SQL_SENTINEL SELECT sync_device_credentials Bearer token-secret device-verifier-secret';
        END IF;
        RETURN NEW;
      END;
      $function$
    `);
    await adminPool.query(`
      CREATE TRIGGER ci_raise_sensitive_error
      BEFORE UPDATE ON tsrfarm.farms
      FOR EACH ROW EXECUTE FUNCTION public.ci_raise_sensitive_error()
    `);
    try {
      const forcedFailure = await app.inject({
        method: "PATCH",
        url: `/api/v1/tenants/${alphaTenant}/farms/${alphaFarmId}`,
        headers: {
          authorization: `Bearer ${alphaOwnerToken}`,
          "x-device-credential": "device-verifier-secret"
        },
        payload: { name: "CI_TRIGGER_ERROR_SENTINEL" }
      });
      assert.equal(forcedFailure.statusCode, 500);
      assert.equal(forcedFailure.headers["cache-control"], "no-store");
      assert.equal(forcedFailure.headers.pragma, "no-cache");
      assert.equal(forcedFailure.json().error.code, "TENANT_REQUEST_FAILED");
      for (const secret of [
        "SQL_SENTINEL",
        "SELECT sync_device_credentials",
        "token-secret",
        "device-verifier-secret"
      ]) {
        assert.equal(forcedFailure.body.includes(secret), false,
          `tenant error response leaked ${secret}`);
      }
    } finally {
      await adminPool.query("DROP TRIGGER IF EXISTS ci_raise_sensitive_error ON tsrfarm.farms");
      await adminPool.query("DROP FUNCTION IF EXISTS public.ci_raise_sensitive_error()");
    }

    // A failed request must also release transaction-local tenant and identity
    // context before the one-connection pool is reused by another request.
    const pooledContextAfterFailure = await pool.query<{
      tenant_id: string | null;
      auth_issuer: string | null;
      auth_subject: string | null;
    }>(
      `SELECT
         NULLIF(current_setting('app.tenant_id', true), '') AS tenant_id,
         NULLIF(current_setting('app.auth_issuer', true), '') AS auth_issuer,
         NULLIF(current_setting('app.auth_subject', true), '') AS auth_subject`
    );
    assert.deepEqual(pooledContextAfterFailure.rows[0], {
      tenant_id: null,
      auth_issuer: null,
      auth_subject: null
    }, "failed request must not leak transaction-local tenant or identity context into the pooled connection");

    const fixturePlot = await adminPool.query<{ farm_id: string }>(
      "SELECT farm_id FROM tsrfarm.plots WHERE tenant_id=$1 AND id=$2",
      [alphaTenant, alphaFixturePlotId]
    );
    assert.equal(fixturePlot.rows[0]?.farm_id, alphaFarmId);

    // A valid plot UUID must not be writable through a different same-tenant
    // farm path. This checks nested parent ownership, not only tenant ownership.
    const wrongParentFarm = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "CI Alpha Wrong Parent Farm" }
    });
    assert.equal(wrongParentFarm.statusCode, 201);
    const wrongParentFarmId = wrongParentFarm.json().data.id as string;
    assert.notEqual(wrongParentFarmId, alphaFarmId);

    const beforeWrongParentProbes = await adminPool.query(
      `SELECT
         (SELECT farm_id::text || ':' || name || ':' || status FROM tsrfarm.plots WHERE tenant_id=$1 AND id=$2) AS plot_state,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text) AS plot_audits`,
      [alphaTenant, alphaFixturePlotId]
    );

    const wrongParentPlotList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${alphaTenant}/farms/${wrongParentFarmId}/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(wrongParentPlotList.statusCode, 200);
    assert.equal(wrongParentPlotList.json().data.some((plot: { id: string }) => plot.id === alphaFixturePlotId), false,
      "a plot must not appear under a different same-tenant farm");

    const wrongParentPlotPatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${wrongParentFarmId}/plots/${alphaFixturePlotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Must Not Reparent Through URL" }
    });
    assert.equal(wrongParentPlotPatch.statusCode, 404);
    assert.equal(wrongParentPlotPatch.json().error.code, "RESOURCE_NOT_FOUND");

    const wrongParentPlotArchive = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/farms/${wrongParentFarmId}/plots/${alphaFixturePlotId}/archive`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(wrongParentPlotArchive.statusCode, 404);
    assert.equal(wrongParentPlotArchive.json().error.code, "RESOURCE_NOT_FOUND");

    const afterWrongParentProbes = await adminPool.query(
      `SELECT
         (SELECT farm_id::text || ':' || name || ':' || status FROM tsrfarm.plots WHERE tenant_id=$1 AND id=$2) AS plot_state,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text) AS plot_audits`,
      [alphaTenant, alphaFixturePlotId]
    );
    assert.deepEqual(afterWrongParentProbes.rows[0], beforeWrongParentProbes.rows[0],
      "wrong-parent farm/plot probes must not mutate the child or append plot audit events");


    // Membership row locks serialize authorization against concurrent role
    // downgrade. An already-authorized transaction finishes first; the
    // downgrade then commits, and the next request observes the new role.
    const authorizationLockClient = await concurrentPool.connect();
    const roleDowngradeClient = await concurrentPool.connect();
    let alphaMembershipId: string | undefined;
    try {
      await authorizationLockClient.query("BEGIN");
      await authorizationLockClient.query("SELECT set_config('app.auth_issuer', $1, true)", [issuerOne]);
      await authorizationLockClient.query("SELECT set_config('app.auth_subject', $1, true)", ["ci|alpha-owner"]);
      const lockedUser = await authorizationLockClient.query<{ id: string }>(
        "SELECT tsrfarm.lock_active_app_user($1, $2) AS id", [issuerOne, "ci|alpha-owner"]
      );
      assert.ok(lockedUser.rows[0]?.id);
      await authorizationLockClient.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
      const lockedMembership = await authorizationLockClient.query<{ id: string; role: string }>(
        "SELECT id, role FROM tsrfarm.lock_active_tenant_membership($1, $2)",
        [alphaTenant, lockedUser.rows[0].id]
      );
      assert.equal(lockedMembership.rows[0]?.role, "owner");
      alphaMembershipId = lockedMembership.rows[0]?.id;
      assert.ok(alphaMembershipId);

      await roleDowngradeClient.query("BEGIN");
      await roleDowngradeClient.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
      let downgradeFinished = false;
      const downgrade = roleDowngradeClient.query(
        "UPDATE tenant_memberships SET role='viewer' WHERE tenant_id=$1 AND id=$2 RETURNING id",
        [alphaTenant, alphaMembershipId]
      ).then(result => {
        downgradeFinished = true;
        assert.equal(result.rowCount, 1);
      });

      // The updater must be blocked by the FOR SHARE lock held by the
      // authorization transaction; it cannot change the role mid-request.
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(downgradeFinished, false, "role downgrade bypassed the active membership lock");

      await authorizationLockClient.query("COMMIT");
      await downgrade;
      await roleDowngradeClient.query("COMMIT");

      const downgradedWrite = await app.inject({
        method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { name: "Must Be Denied After Role Downgrade" }
      });
      assert.equal(downgradedWrite.statusCode, 403);
      assert.equal(downgradedWrite.headers["cache-control"], "no-store");
      assert.equal(downgradedWrite.headers.pragma, "no-cache");
      assert.equal(downgradedWrite.json().error.code, "PERMISSION_DENIED");
    } finally {
      await authorizationLockClient.query("ROLLBACK").catch(() => undefined);
      await roleDowngradeClient.query("ROLLBACK").catch(() => undefined);
      if (alphaMembershipId) {
        await roleDowngradeClient.query("BEGIN").catch(() => undefined);
        await roleDowngradeClient.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]).catch(() => undefined);
        await roleDowngradeClient.query(
          "UPDATE tenant_memberships SET role='owner' WHERE tenant_id=$1 AND id=$2",
          [alphaTenant, alphaMembershipId]
        ).catch(() => undefined);
        await roleDowngradeClient.query("COMMIT").catch(() => undefined);
      }
      authorizationLockClient.release();
      roleDowngradeClient.release();
    }

    // Membership suspension must serialize behind an already-authorized
    // request holding the active-membership FOR SHARE lock.
    assert.ok(alphaMembershipId);
    const suspensionLockClient = await concurrentPool.connect();
    const suspensionWriter = await concurrentPool.connect();
    let suspensionLockOpen = false;
    let suspensionWriterOpen = false;
    try {
      await suspensionLockClient.query("BEGIN");
      suspensionLockOpen = true;
      await suspensionLockClient.query("SELECT set_config('app.auth_issuer',$1,true)", [issuerOne]);
      await suspensionLockClient.query("SELECT set_config('app.auth_subject',$1,true)", ["ci|alpha-owner"]);
      const suspensionUser = await suspensionLockClient.query<{ id: string }>(
        "SELECT tsrfarm.lock_active_app_user($1,$2) AS id", [issuerOne, "ci|alpha-owner"]
      );
      assert.ok(suspensionUser.rows[0]?.id);
      await suspensionLockClient.query("SELECT set_config('app.tenant_id',$1,true)", [alphaTenant]);
      const activeMembership = await suspensionLockClient.query<{ id: string }>(
        "SELECT id FROM tsrfarm.lock_active_tenant_membership($1,$2)",
        [alphaTenant, suspensionUser.rows[0].id]
      );
      assert.equal(activeMembership.rows[0]?.id, alphaMembershipId);

      await suspensionWriter.query("BEGIN");
      suspensionWriterOpen = true;
      await suspensionWriter.query("SELECT set_config('app.tenant_id',$1,true)", [alphaTenant]);
      const writerPidResult = await suspensionWriter.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const writerPid = writerPidResult.rows[0]?.pid;
      assert.ok(writerPid);
      const suspendMembership = suspensionWriter.query(
        "UPDATE tenant_memberships SET status='suspended' WHERE tenant_id=$1 AND id=$2 RETURNING id",
        [alphaTenant, alphaMembershipId]
      );

      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waitState = await concurrentPool.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [writerPid]
        );
        if (waitState.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(blocked, true, "membership suspension must wait for the active authorization lock");

      await suspensionLockClient.query("COMMIT");
      suspensionLockOpen = false;
      const suspended = await suspendMembership;
      assert.equal(suspended.rowCount, 1);
      await suspensionWriter.query("COMMIT");
      suspensionWriterOpen = false;

      const requestAfterSuspension = await app.inject({
        method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      });
      assert.equal(requestAfterSuspension.statusCode, 403);
      assert.equal(requestAfterSuspension.headers["cache-control"], "no-store");
      assert.equal(requestAfterSuspension.headers.pragma, "no-cache");
      assert.equal(requestAfterSuspension.json().error.code, "TENANT_ACCESS_DENIED");
    } finally {
      if (suspensionLockOpen) await suspensionLockClient.query("ROLLBACK").catch(() => undefined);
      if (suspensionWriterOpen) await suspensionWriter.query("ROLLBACK").catch(() => undefined);
      suspensionLockClient.release();
      suspensionWriter.release();
      const membershipRestore = await concurrentPool.connect();
      try {
        await membershipRestore.query("BEGIN");
        await membershipRestore.query("SELECT set_config('app.tenant_id',$1,true)", [alphaTenant]);
        await membershipRestore.query(
          "UPDATE tenant_memberships SET status='active' WHERE tenant_id=$1 AND id=$2",
          [alphaTenant, alphaMembershipId]
        );
        await membershipRestore.query("COMMIT");
      } catch (error) {
        await membershipRestore.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        membershipRestore.release();
      }
    }

    // Tenant suspension must serialize behind an already-authorized request.
    // The authorization function now locks app_user -> tenant -> membership.
    // The CI database owner represents the separately controlled tenant
    // lifecycle principal; runtime application connections cannot update tenants.
    const tenantAuthorizationLock = await concurrentPool.connect();
    const tenantLifecycleWriter = await adminPool.connect();
    let tenantAuthorizationOpen = false;
    let tenantLifecycleOpen = false;
    try {
      await tenantAuthorizationLock.query("BEGIN");
      tenantAuthorizationOpen = true;
      await tenantAuthorizationLock.query("SELECT set_config('app.auth_issuer',$1,true)", [issuerOne]);
      await tenantAuthorizationLock.query("SELECT set_config('app.auth_subject',$1,true)", ["ci|alpha-owner"]);
      const tenantLockUser = await tenantAuthorizationLock.query<{ id: string }>(
        "SELECT tsrfarm.lock_active_app_user($1,$2) AS id", [issuerOne, "ci|alpha-owner"]
      );
      assert.ok(tenantLockUser.rows[0]?.id);
      const lockedTenantMembership = await tenantAuthorizationLock.query<{ id: string; role: string }>(
        "SELECT id, role FROM tsrfarm.lock_active_tenant_membership($1,$2)",
        [alphaTenant, tenantLockUser.rows[0].id]
      );
      assert.equal(lockedTenantMembership.rows[0]?.role, "owner");
      assert.equal(lockedTenantMembership.rows[0]?.id, alphaMembershipId);

      await tenantLifecycleWriter.query("BEGIN");
      tenantLifecycleOpen = true;
      const lifecyclePidResult = await tenantLifecycleWriter.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid"
      );
      const lifecyclePid = lifecyclePidResult.rows[0]?.pid;
      assert.ok(lifecyclePid);
      const suspendTenant = tenantLifecycleWriter.query(
        "UPDATE tenants SET status='suspended' WHERE id=$1 RETURNING id",
        [alphaTenant]
      );

      let tenantSuspendBlocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waitState = await concurrentPool.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [lifecyclePid]
        );
        if (waitState.rows[0]?.blocked === true) {
          tenantSuspendBlocked = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(
        tenantSuspendBlocked,
        true,
        "tenant suspension must wait for the active tenant authorization lock"
      );

      await tenantAuthorizationLock.query("COMMIT");
      tenantAuthorizationOpen = false;
      const suspendedTenant = await suspendTenant;
      assert.equal(suspendedTenant.rowCount, 1);
      await tenantLifecycleWriter.query("COMMIT");
      tenantLifecycleOpen = false;

      const requestAfterTenantSuspension = await app.inject({
        method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      });
      assert.equal(requestAfterTenantSuspension.statusCode, 403);
      assert.equal(requestAfterTenantSuspension.headers["cache-control"], "no-store");
      assert.equal(requestAfterTenantSuspension.headers.pragma, "no-cache");
      assert.equal(requestAfterTenantSuspension.json().error.code, "TENANT_ACCESS_DENIED");
    } finally {
      if (tenantAuthorizationOpen) await tenantAuthorizationLock.query("ROLLBACK").catch(() => undefined);
      if (tenantLifecycleOpen) await tenantLifecycleWriter.query("ROLLBACK").catch(() => undefined);
      tenantAuthorizationLock.release();
      tenantLifecycleWriter.release();
      // Restore the disposable fixture with the database-owner connection.
      await adminPool.query(
        "UPDATE tenants SET status='active' WHERE id=$1", [alphaTenant]
      );
    }

    // Sync feed writes for one tenant must serialize without taking an
    // UPDATE lock on the tenants row. This preserves cursor/commit order while
    // tenant authorization retains a compatible FOR SHARE lock.
    const syncCrop = await pool.query<{ id: string }>(
      "SELECT id FROM crops WHERE code='rice' AND is_active=true LIMIT 1"
    );
    assert.ok(syncCrop.rows[0]?.id);
    const syncFirstWriter = await concurrentPool.connect();
    const syncSecondWriter = await concurrentPool.connect();
    let syncFirstOpen = false;
    let syncSecondOpen = false;
    const syncEntityIds: string[] = [];
    try {
      await syncFirstWriter.query("BEGIN");
      syncFirstOpen = true;
      await syncFirstWriter.query("SELECT set_config('app.tenant_id',$1,true)", [alphaTenant]);
      const firstChange = await syncFirstWriter.query<{ id: string }>(
        `INSERT INTO planting_cycles (tenant_id, plot_id, crop_id, name)
         VALUES ($1,$2,$3,'CI sync lock first writer') RETURNING id`,
        [alphaTenant, "10000000-0000-4000-8000-000000000033", syncCrop.rows[0].id]
      );
      const firstSyncId = firstChange.rows[0]?.id;
      assert.ok(firstSyncId);
      syncEntityIds.push(firstSyncId);

      await syncSecondWriter.query("BEGIN");
      syncSecondOpen = true;
      await syncSecondWriter.query("SELECT set_config('app.tenant_id',$1,true)", [alphaTenant]);
      const secondPidResult = await syncSecondWriter.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid"
      );
      const secondPid = secondPidResult.rows[0]?.pid;
      assert.ok(secondPid);
      const secondInsert = syncSecondWriter.query<{ id: string }>(
        `INSERT INTO planting_cycles (tenant_id, plot_id, crop_id, name)
         VALUES ($1,$2,$3,'CI sync lock second writer') RETURNING id`,
        [alphaTenant, "10000000-0000-4000-8000-000000000033", syncCrop.rows[0].id]
      );

      let syncWriterBlocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waitState = await concurrentPool.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [secondPid]
        );
        if (waitState.rows[0]?.blocked === true) {
          syncWriterBlocked = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(
        syncWriterBlocked,
        true,
        "same-tenant sync trigger writes must serialize on the transaction advisory lock"
      );

      await syncFirstWriter.query("COMMIT");
      syncFirstOpen = false;
      const secondChange = await secondInsert;
      const secondSyncId = secondChange.rows[0]?.id;
      assert.ok(secondSyncId);
      syncEntityIds.push(secondSyncId);
      await syncSecondWriter.query("COMMIT");
      syncSecondOpen = false;

      const orderedChanges = await adminPool.query<{ entity_id: string; change_cursor: string }>(
        `SELECT entity_id, change_cursor
         FROM sync_changes
         WHERE tenant_id=$1 AND entity_id=ANY($2::uuid[])
         ORDER BY change_cursor ASC`,
        [alphaTenant, syncEntityIds]
      );
      assert.equal(orderedChanges.rows.length, 2);
      assert.equal(orderedChanges.rows[0].entity_id, firstSyncId);
      assert.equal(orderedChanges.rows[1].entity_id, secondSyncId);
      assert.ok(
        BigInt(orderedChanges.rows[0].change_cursor) < BigInt(orderedChanges.rows[1].change_cursor),
        "sync cursor order must follow serialized transaction commit order"
      );
    } finally {
      if (syncFirstOpen) await syncFirstWriter.query("ROLLBACK").catch(() => undefined);
      if (syncSecondOpen) await syncSecondWriter.query("ROLLBACK").catch(() => undefined);
      syncFirstWriter.release();
      syncSecondWriter.release();
      if (syncEntityIds.length > 0) {
        await adminPool.query(
          "DELETE FROM sync_changes WHERE tenant_id=$1 AND entity_id=ANY($2::uuid[])",
          [alphaTenant, syncEntityIds]
        );
        await adminPool.query(
          "DELETE FROM planting_cycles WHERE tenant_id=$1 AND id=ANY($2::uuid[])",
          [alphaTenant, syncEntityIds]
        );
      }
    }

    // A valid Alpha member must not access Beta resources by guessing their IDs
    // while keeping the URL tenant set to Alpha (IDOR / object-level authorization).
    const betaFarmReadAsAlpha = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${alphaTenant}/farms/20000000-0000-4000-8000-000000000022/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(betaFarmReadAsAlpha.statusCode, 404);
    assert.equal(betaFarmReadAsAlpha.json().error.code, "RESOURCE_NOT_FOUND");

    const betaFarmWriteAsAlpha = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/farms/20000000-0000-4000-8000-000000000022/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Unauthorized Cross-Tenant Plot" }
    });
    assert.equal(betaFarmWriteAsAlpha.statusCode, 404);
    assert.equal(betaFarmWriteAsAlpha.json().error.code, "RESOURCE_NOT_FOUND");

    const crossTenant = await app.inject({
      method: "GET", url: `/api/v1/tenants/${betaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(crossTenant.statusCode, 403);
    assert.equal(crossTenant.json().error.code, "TENANT_ACCESS_DENIED");

    // A duplicate sub under another issuer is a different principal.
    // Switching the configured issuer must resolve only that issuer's local account.
    const sharedSubjectIssuerTwo = await tokenFor("ci|shared-subject", issuerTwo);
    process.env.AUTH_ISSUER = issuerTwo;
    const issuerCollisionAlpha = await app.inject({
      method: "GET", url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${sharedSubjectIssuerTwo}` }
    });
    assert.equal(issuerCollisionAlpha.statusCode, 403);
    assert.equal(issuerCollisionAlpha.json().error.code, "TENANT_ACCESS_DENIED");

    const issuerCollisionBeta = await app.inject({
      method: "GET", url: `/api/v1/tenants/${betaTenant}/farms`,
      headers: { authorization: `Bearer ${sharedSubjectIssuerTwo}` }
    });
    assert.equal(issuerCollisionBeta.statusCode, 200);
    assert.equal(issuerCollisionBeta.json().data[0].name, "CI Beta Farm");
    process.env.AUTH_ISSUER = issuerOne;

    // Same one-connection pool now serves a different subject and tenant.
    const betaList = await app.inject({
      method: "GET", url: `/api/v1/tenants/${betaTenant}/farms`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(betaList.statusCode, 200);
    assert.equal(betaList.json().data.length, 1);
    assert.equal(betaList.json().data[0].name, "CI Beta Farm");

    // The one-connection API pool must not retain transaction-local identity or
    // tenant context after a successful request releases its client.
    const pooledSessionContext = await pool.query<{
      tenant_id: string | null;
      auth_issuer: string | null;
      auth_subject: string | null;
    }>(
      `SELECT
         NULLIF(current_setting('app.tenant_id', true), '') AS tenant_id,
         NULLIF(current_setting('app.auth_issuer', true), '') AS auth_issuer,
         NULLIF(current_setting('app.auth_subject', true), '') AS auth_subject`
    );
    assert.deepEqual(pooledSessionContext.rows[0], {
      tenant_id: null,
      auth_issuer: null,
      auth_subject: null
    }, "released pooled connection must not retain a prior request's tenant or identity context");

    // Exercise simultaneous tenant requests over multiple pooled connections.
    // Each response must reflect only its authenticated tenant despite overlap.
    const concurrentRequests = await Promise.all(
      Array.from({ length: 24 }, (_, index) => {
        const isAlpha = index % 2 === 0;
        const tenantId = isAlpha ? alphaTenant : betaTenant;
        const token = isAlpha ? alphaOwnerToken : betaOwnerToken;
        const expectedFarm = isAlpha ? "CI Alpha Farm" : "CI Beta Farm";
        return concurrentApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/farms`,
          headers: { authorization: `Bearer ${token}` }
        }).then(response => ({ response, expectedFarm, tenantId }));
      })
    );
    for (const { response, expectedFarm, tenantId } of concurrentRequests) {
      assert.equal(response.statusCode, 200, `concurrent tenant request failed for ${tenantId}`);
      const expectedFarmCount = tenantId === alphaTenant ? 5 : 1; // Alpha fixture + three allowed farm-create role cases + wrong-parent probe farm.
      assert.equal(response.json().data.length, expectedFarmCount);
      assert.ok(response.json().data.some((farm: { name: string }) => farm.name === expectedFarm),
        `pooled transaction context leaked across tenant ${tenantId}`);
    }

    // A valid Alpha membership must not authorize mutation of a guessed Beta farm ID.
    // Assert both the tenant-scoped 404 and zero state/audit side effects.
    const betaFarmId = "20000000-0000-4000-8000-000000000022";
    const betaFarmBefore = await adminPool.query(
      `SELECT f.name, f.updated_at,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='farm' AND resource_id=$2::text AND action='farm.updated') AS audits
       FROM tsrfarm.farms f WHERE f.tenant_id=$1 AND f.id=$2::uuid`,
      [betaTenant, betaFarmId]
    );
    assert.equal(betaFarmBefore.rows.length, 1, "Beta farm fixture must exist before cross-tenant probe");
    const crossTenantFarmPatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${betaFarmId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Cross-tenant mutation must be rejected" }
    });
    assert.equal(crossTenantFarmPatch.statusCode, 404);
    assert.equal(crossTenantFarmPatch.json().error.code, "RESOURCE_NOT_FOUND");
    assert.equal(crossTenantFarmPatch.headers["cache-control"], "no-store");
    assert.equal(crossTenantFarmPatch.headers.pragma, "no-cache");
    const betaFarmAfter = await adminPool.query(
      `SELECT f.name, f.updated_at,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='farm' AND resource_id=$2::text AND action='farm.updated') AS audits
       FROM tsrfarm.farms f WHERE f.tenant_id=$1 AND f.id=$2::uuid`,
      [betaTenant, betaFarmId]
    );
    assert.deepEqual(betaFarmAfter.rows[0], betaFarmBefore.rows[0],
      "cross-tenant farm PATCH must not mutate Beta state or append an audit event");

    // A valid Alpha owner must not patch a guessed Beta plot UUID, even when
    // the request supplies Alpha's tenant and Beta's known parent farm ID.
    const betaPlotId = "20000000-0000-4000-8000-000000000033";
    const betaFarmIdForPlot = "20000000-0000-4000-8000-000000000022";
    const betaPlotBefore = await adminPool.query(
      `SELECT p.name, p.updated_at, CASE WHEN p.boundary IS NULL THEN NULL ELSE public.ST_AsGeoJSON(p.boundary)::jsonb END AS boundary,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action IN ('plot.updated','plot.boundary_updated')) AS audits,
         (SELECT count(*)::int FROM tsrfarm.plot_boundary_mutation_receipts
          WHERE tenant_id=$1 AND plot_id=$2::uuid) AS boundary_receipts
       FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2::uuid AND p.farm_id=$3::uuid`,
      [betaTenant, betaPlotId, betaFarmIdForPlot]
    );
    assert.equal(betaPlotBefore.rows.length, 1, "Beta plot fixture must exist before cross-tenant probe");
    const crossTenantPlotPatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${betaFarmIdForPlot}/plots/${betaPlotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Cross-tenant plot mutation must be rejected", expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000005", boundary: { type: "MultiPolygon", coordinates: [[[[107,-6.8],[107.001,-6.8],[107.001,-6.801],[107,-6.801],[107,-6.8]]]] } }
    });
    assert.equal(crossTenantPlotPatch.statusCode, 404);
    assert.equal(crossTenantPlotPatch.json().error.code, "RESOURCE_NOT_FOUND");
    assert.equal(crossTenantPlotPatch.headers["cache-control"], "no-store");
    assert.equal(crossTenantPlotPatch.headers.pragma, "no-cache");
    const betaPlotAfter = await adminPool.query(
      `SELECT p.name, p.updated_at, CASE WHEN p.boundary IS NULL THEN NULL ELSE public.ST_AsGeoJSON(p.boundary)::jsonb END AS boundary,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action IN ('plot.updated','plot.boundary_updated')) AS audits,
         (SELECT count(*)::int FROM tsrfarm.plot_boundary_mutation_receipts
          WHERE tenant_id=$1 AND plot_id=$2::uuid) AS boundary_receipts
       FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2::uuid AND p.farm_id=$3::uuid`,
      [betaTenant, betaPlotId, betaFarmIdForPlot]
    );
    assert.deepEqual(betaPlotAfter.rows[0], betaPlotBefore.rows[0],
      "cross-tenant plot PATCH must not mutate Beta state or append an audit event");

    // The archive endpoint is a distinct mutation path: a guessed foreign plot
    // and its known parent farm must remain inaccessible to the Alpha principal.
    const betaPlotArchiveBefore = await adminPool.query(
      `SELECT p.status, p.updated_at,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.archived') AS archive_audits
       FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2::uuid AND p.farm_id=$3::uuid`,
      [betaTenant, betaPlotId, betaFarmIdForPlot]
    );
    assert.equal(betaPlotArchiveBefore.rows.length, 1);
    assert.equal(betaPlotArchiveBefore.rows[0].status, "active");
    const crossTenantPlotArchive = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/farms/${betaFarmIdForPlot}/plots/${betaPlotId}/archive`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(crossTenantPlotArchive.statusCode, 404);
    assert.equal(crossTenantPlotArchive.json().error.code, "RESOURCE_NOT_FOUND");
    assert.equal(crossTenantPlotArchive.headers["cache-control"], "no-store");
    assert.equal(crossTenantPlotArchive.headers.pragma, "no-cache");
    const betaPlotArchiveAfter = await adminPool.query(
      `SELECT p.status, p.updated_at,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='plot' AND resource_id=$2::text AND action='plot.archived') AS archive_audits
       FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2::uuid AND p.farm_id=$3::uuid`,
      [betaTenant, betaPlotId, betaFarmIdForPlot]
    );
    assert.deepEqual(betaPlotArchiveAfter.rows[0], betaPlotArchiveBefore.rows[0],
      "cross-tenant plot archive must not change Beta status, timestamp or append an archive audit event");

    // Seed Beta-owned lifecycle and device objects through Beta's authenticated
    // API, then probe those identifiers while authenticated as Alpha.
    const rice = await pool.query("SELECT id FROM crops WHERE code='rice' AND is_active=true LIMIT 1");
    assert.ok(rice.rows[0]?.id);
    const betaCycleResponse = await app.inject({
      method: "POST",
      url: "/api/v1/tenants/20000000-0000-4000-8000-000000000002/plots/20000000-0000-4000-8000-000000000033/planting-cycles",
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { cropId: rice.rows[0].id, name: "CI Beta private cycle" }
    });
    assert.equal(betaCycleResponse.statusCode, 201);
    const betaCycleId = betaCycleResponse.json().data.id as string;
    const betaCycleActive = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenant}/planting-cycles/${betaCycleId}/status`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { status: "active" }
    });
    assert.equal(betaCycleActive.statusCode, 200);

    const betaObservation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenant}/planting-cycles/${betaCycleId}/observations`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: {
        clientMutationId: "60000000-0000-4000-8000-000000000001",
        observedAt: "2026-12-19T08:00:00.000Z",
        summary: "Beta-only observation"
      }
    });
    assert.equal(betaObservation.statusCode, 201);
    const betaObservationId = betaObservation.json().data.id as string;

    // A guessed foreign care-task ID must not expose or mutate Beta's task
    // lifecycle through Alpha's tenant context.
    const betaCareTask = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenant}/planting-cycles/${betaCycleId}/care-tasks`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: {
        clientMutationId: "60000000-0000-4000-8000-000000000003",
        taskType: "scouting",
        title: "Beta-only private care task",
        priority: "normal"
      }
    });
    assert.equal(betaCareTask.statusCode, 201);
    const betaCareTaskId = betaCareTask.json().data.id as string;
    const betaCareTaskEvidenceBefore = await adminPool.query(
      `SELECT
         t.status,
         t.assigned_membership_id,
         (SELECT count(*)::int FROM tsrfarm.care_task_activities a
          WHERE a.tenant_id=$1 AND a.care_task_id=t.id) AS activities,
         (SELECT count(*)::int FROM tsrfarm.audit_logs l
          WHERE l.tenant_id=$1 AND l.resource_type='care_task'
            AND l.resource_id=t.id::text) AS audits
       FROM tsrfarm.care_tasks t
       WHERE t.tenant_id=$1 AND t.id=$2`,
      [betaTenant, betaCareTaskId]
    );
    assert.equal(betaCareTaskEvidenceBefore.rows.length, 1);
    const foreignCareTaskProbes = [
      ["care-task activities", await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${alphaTenant}/care-tasks/${betaCareTaskId}/activities`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      })],
      ["care-task assignment", await app.inject({
        method: "PATCH",
        url: `/api/v1/tenants/${alphaTenant}/care-tasks/${betaCareTaskId}/assignment`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { assignedMembershipId: null }
      })],
      ["care-task start", await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/care-tasks/${betaCareTaskId}/start`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: {}
      })],
      ["care-task completion", await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/care-tasks/${betaCareTaskId}/complete`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { completionChecklist: ["instruction_followed", "result_verified"] }
      })],
      ["care-task cancellation", await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/care-tasks/${betaCareTaskId}/cancel`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { reason: "Cross tenant probe must be rejected" }
      })]
    ] as const;
    for (const [label, response] of foreignCareTaskProbes) {
      assert.equal(response.statusCode, 404, `${label} must hide Beta-owned task from Alpha`);
      assert.equal(response.json().error.code, "RESOURCE_NOT_FOUND");
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers.pragma, "no-cache");
    }
    const betaCareTaskEvidenceAfter = await adminPool.query(
      `SELECT
         t.status,
         t.assigned_membership_id,
         (SELECT count(*)::int FROM tsrfarm.care_task_activities a
          WHERE a.tenant_id=$1 AND a.care_task_id=t.id) AS activities,
         (SELECT count(*)::int FROM tsrfarm.audit_logs l
          WHERE l.tenant_id=$1 AND l.resource_type='care_task'
            AND l.resource_id=t.id::text) AS audits
       FROM tsrfarm.care_tasks t
       WHERE t.tenant_id=$1 AND t.id=$2`,
      [betaTenant, betaCareTaskId]
    );
    assert.deepEqual(
      betaCareTaskEvidenceAfter.rows[0],
      betaCareTaskEvidenceBefore.rows[0],
      "cross-tenant care-task probes must not change task state or append activity/audit records"
    );

    const betaLifecycleEvidenceBefore = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.planting_cycle_events
          WHERE tenant_id=$1 AND planting_cycle_id=$2) AS cycle_events,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS cycle_audits,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
          WHERE tenant_id=$1 AND resource_type='observation' AND resource_id=$3::text) AS observation_audits`,
      [betaTenant, betaCycleId, betaObservationId]
    );
    assert.equal(betaLifecycleEvidenceBefore.rows.length, 1);

    for (const [label, response] of [
      ["cycle observations", await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${alphaTenant}/planting-cycles/${betaCycleId}/observations`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      })],
      ["cycle events", await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${alphaTenant}/planting-cycles/${betaCycleId}/events`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      })],
      ["cycle field guide", await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${alphaTenant}/planting-cycles/${betaCycleId}/field-guide`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` }
      })],
      ["cross-tenant observation write", await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/planting-cycles/${betaCycleId}/observations`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: {
          clientMutationId: "60000000-0000-4000-8000-000000000002",
          observedAt: "2026-12-19T08:01:00.000Z",
          summary: "Must not be inserted"
        }
      })],
      ["cross-tenant cycle status mutation", await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${alphaTenant}/planting-cycles/${betaCycleId}/status`,
        headers: { authorization: `Bearer ${alphaOwnerToken}` },
        payload: { status: "harvested" }
      })]
    ] as const) {
      assert.equal(response.statusCode, 404, `${label} must hide Beta-owned cycle from Alpha`);
      assert.equal(response.json().error.code, "RESOURCE_NOT_FOUND");
      assert.equal(response.headers["cache-control"], "no-store", `${label} denial must not be cached`);
      assert.equal(response.headers.pragma, "no-cache", `${label} denial must not be cached`);
    }

    const betaDevice = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenant}/sync/devices`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { deviceCode: "CI-BETA-PRIVATE-DEVICE-TENANT-MATRIX", displayName: "Beta Private Device Tenant Matrix", deviceType: "shared_tablet" }
    });
    assert.equal(betaDevice.statusCode, 201);
    const betaDeviceId = betaDevice.json().data.deviceId as string;

    const alphaDeviceList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${alphaTenant}/sync/devices`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(alphaDeviceList.statusCode, 200);
    assert.equal(alphaDeviceList.json().data.some((device: { id: string }) => device.id === betaDeviceId), false);

    const alphaRevokesBetaDevice = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/sync/devices/${betaDeviceId}/revoke`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { reason: "Cross tenant access probe" }
    });
    assert.equal(alphaRevokesBetaDevice.statusCode, 404);
    assert.equal(alphaRevokesBetaDevice.json().error.code, "DEVICE_NOT_FOUND");
    assert.equal(alphaRevokesBetaDevice.headers["cache-control"], "no-store");
    assert.equal(alphaRevokesBetaDevice.headers.pragma, "no-cache");

    // Verify denied cross-tenant writes were non-mutating from Beta's own
    // authorized tenant context. This reads through the runtime role and RLS,
    // not an owner connection, and checks both row state and audit side effects.
    assert.ok(betaObservationId);
    {
      const evidence = await pool.connect();
      try {
        await evidence.query("BEGIN");
        await evidence.query("SELECT set_config('app.tenant_id', $1, true)", [betaTenant]);

        const cycleState = await evidence.query(
          "SELECT status FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
          [betaTenant, betaCycleId]
        );
        assert.equal(cycleState.rows[0]?.status, "active");

        const lifecycleEvidenceAfter = await evidence.query(
          `SELECT
             (SELECT count(*)::int FROM planting_cycle_events
              WHERE tenant_id=$1 AND planting_cycle_id=$2) AS cycle_events,
             (SELECT count(*)::int FROM audit_logs
              WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS cycle_audits,
             (SELECT count(*)::int FROM audit_logs
              WHERE tenant_id=$1 AND resource_type='observation' AND resource_id=$3::text) AS observation_audits`,
          [betaTenant, betaCycleId, betaObservationId]
        );
        assert.deepEqual(
          lifecycleEvidenceAfter.rows[0],
          betaLifecycleEvidenceBefore.rows[0],
          "cross-tenant cycle status/observation writes must not append lifecycle events or audit records"
        );

        const observationState = await evidence.query(
          "SELECT count(*)::int AS count FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2",
          [betaTenant, betaCycleId]
        );
        assert.equal(observationState.rows[0]?.count, 1);

        const deviceState = await evidence.query(
          "SELECT status, revoked_at FROM sync_devices WHERE tenant_id=$1 AND id=$2",
          [betaTenant, betaDeviceId]
        );
        assert.equal(deviceState.rows[0]?.status, "pending");
        assert.equal(deviceState.rows[0]?.revoked_at, null);

        const revokeAudit = await evidence.query(
          "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='sync_device' AND resource_id=$2 AND action='sync_device.revoked'",
          [betaTenant, betaDeviceId]
        );
        assert.equal(revokeAudit.rows[0]?.count, 0);
        await evidence.query("ROLLBACK");
      } catch (error) {
        await evidence.query("ROLLBACK");
        throw error;
      } finally {
        evidence.release();
      }
    }

    const viewerWrite = await app.inject({
      method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaViewerToken}` },
      payload: { name: "Forbidden Farm" }
    });
    assert.equal(viewerWrite.statusCode, 403);
    assert.equal(viewerWrite.json().error.code, "PERMISSION_DENIED");

    // Authorization denial must not mutate tenant resources or append a success audit.
    let denialBefore: { farms: number; audits: number };
    {
      const evidence = await pool.connect();
      try {
        await evidence.query("BEGIN");
        await evidence.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
        const result = await evidence.query(
          "SELECT (SELECT count(*)::int FROM farms WHERE tenant_id=$1) AS farms, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
          [alphaTenant]
        );
        denialBefore = result.rows[0];
        await evidence.query("COMMIT");
      } finally {
        await evidence.query("ROLLBACK").catch(() => undefined);
        evidence.release();
      }
    }

    const forbiddenCreate = await app.inject({
      method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaViewerToken}` },
      payload: { name: "Must Not Be Created" }
    });
    assert.equal(forbiddenCreate.statusCode, 403);

    {
      const evidence = await pool.connect();
      try {
        await evidence.query("BEGIN");
        await evidence.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
        const result = await evidence.query(
          "SELECT (SELECT count(*)::int FROM farms WHERE tenant_id=$1) AS farms, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits",
          [alphaTenant]
        );
        assert.deepEqual(result.rows[0], denialBefore);
        await evidence.query("COMMIT");
      } finally {
        await evidence.query("ROLLBACK").catch(() => undefined);
        evidence.release();
      }
    }

    const createFarm = await app.inject({
      method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Created by API", areaValue: 2.5, areaUnit: "ha" }
    });
    assert.equal(createFarm.statusCode, 201);
    const farmId = createFarm.json().data.id as string;

    const createPlot = await app.inject({
      method: "POST", url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "North Plot", areaValue: 0.5, areaUnit: "ha", soilType: "loam" }
    });
    assert.equal(createPlot.statusCode, 201);
    const plotId = createPlot.json().data.id as string;

    // A plot cannot be addressed through a different parent farm.
    const mismatchedParent = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/20000000-0000-4000-8000-000000000022/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { name: "Tampered Through Wrong Parent" }
    });
    assert.equal(mismatchedParent.statusCode, 404);
    assert.equal(mismatchedParent.json().error.code, "RESOURCE_NOT_FOUND");

    const actualParentPlots = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(actualParentPlots.statusCode, 200);
    assert.equal(actualParentPlots.json().data.find((plot: {id:string}) => plot.id === plotId).name, "North Plot");

    const invalidBoundary = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000001", boundary: { type: "MultiPolygon", coordinates: [[[[107,-6.8],[107.002,-6.802],[107,-6.802],[107.002,-6.8],[107,-6.8]]]] } }
    });
    assert.equal(invalidBoundary.statusCode, 400);
    assert.equal(invalidBoundary.json().error.code, "INVALID_PLOT_BOUNDARY");

    const setBoundary = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000002", notes: "Boundary survey v1", boundary: { type: "MultiPolygon", coordinates: [[[[107,-6.8],[107.001,-6.8],[107.001,-6.801],[107,-6.801],[107,-6.8]]]] } }
    });
    assert.equal(setBoundary.statusCode, 200);
    assert.equal(setBoundary.json().data.boundary.type, "MultiPolygon");
    assert.equal(Number(setBoundary.json().data.boundaryRevision), 1);
    assert.match(setBoundary.headers.etag ?? "", /^"plot-.+-boundary-1"$/);

    const exactBoundaryReplay = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { notes: "Boundary survey v1", boundary: { type: "MultiPolygon", coordinates: [[[[107,-6.8],[107.001,-6.8],[107.001,-6.801],[107,-6.801],[107,-6.8]]]] }, clientMutationId: "30000000-0000-4000-8000-000000000002", expectedBoundaryRevision: 0 }
    });
    assert.equal(exactBoundaryReplay.statusCode, 200);
    assert.equal(exactBoundaryReplay.headers.etag, setBoundary.headers.etag);
    assert.equal(exactBoundaryReplay.json().replayed, true);
    assert.equal(Number(exactBoundaryReplay.json().data.boundaryRevision), 1);

    const changedPayloadReplay = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000002", boundary: { type: "MultiPolygon", coordinates: [[[[107.03,-6.8],[107.031,-6.8],[107.031,-6.801],[107.03,-6.801],[107.03,-6.8]]]] } }
    });
    assert.equal(changedPayloadReplay.statusCode, 409);
    assert.equal(changedPayloadReplay.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    const changedMetadataReplay = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000002", notes: "Tampered survey note", boundary: { type: "MultiPolygon", coordinates: [[[[107,-6.8],[107.001,-6.8],[107.001,-6.801],[107,-6.801],[107,-6.8]]]] } }
    });
    assert.equal(changedMetadataReplay.statusCode, 409);
    assert.equal(changedMetadataReplay.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    const concurrentBoundaryPayload = {
      expectedBoundaryRevision: 1,
      clientMutationId: "30000000-0000-4000-8000-000000000006",
      boundary: { type: "MultiPolygon" as const, coordinates: [[[[107.04,-6.8],[107.041,-6.8],[107.041,-6.801],[107.04,-6.801],[107.04,-6.8]]]] }
    };
    const concurrentBoundaryRequests = await Promise.all([1,2].map(() => concurrentApp.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: concurrentBoundaryPayload
    })));
    assert.deepEqual(concurrentBoundaryRequests.map(response=>response.statusCode).sort(), [200,200]);
    assert.equal(concurrentBoundaryRequests.filter(response=>response.json().replayed===true).length, 1);
    assert.equal(concurrentBoundaryRequests[0].json().data.boundaryRevision, concurrentBoundaryRequests[1].json().data.boundaryRevision);
    assert.equal(Number(concurrentBoundaryRequests[0].json().data.boundaryRevision), 2);

    const conflictingConcurrentPayloads = await Promise.all([
      { expectedBoundaryRevision: 2, clientMutationId: "30000000-0000-4000-8000-000000000007", boundary: { type: "MultiPolygon", coordinates: [[[[107.05,-6.8],[107.051,-6.8],[107.051,-6.801],[107.05,-6.801],[107.05,-6.8]]]] } },
      { expectedBoundaryRevision: 2, clientMutationId: "30000000-0000-4000-8000-000000000007", boundary: { type: "MultiPolygon", coordinates: [[[[107.06,-6.8],[107.061,-6.8],[107.061,-6.801],[107.06,-6.801],[107.06,-6.8]]]] } }
    ].map(payload=>concurrentApp.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload
    })));
    assert.deepEqual(conflictingConcurrentPayloads.map(response=>response.statusCode).sort(), [200,409]);
    assert.equal(conflictingConcurrentPayloads.find(response=>response.statusCode===409)?.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    const staleBoundaryWrite = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` },
      payload: { expectedBoundaryRevision: 0, clientMutationId: "30000000-0000-4000-8000-000000000003", boundary: { type: "MultiPolygon", coordinates: [[[[107.02,-6.8],[107.021,-6.8],[107.021,-6.801],[107.02,-6.801],[107.02,-6.8]]]] } }
    });
    assert.equal(staleBoundaryWrite.statusCode, 409);
    assert.equal(staleBoundaryWrite.json().error.code, "PLOT_BOUNDARY_VERSION_CONFLICT");
    assert.equal(Number(staleBoundaryWrite.json().error.currentBoundaryRevision), 3);
    assert.equal(staleBoundaryWrite.json().error.currentBoundary.type, "MultiPolygon");
    assert.ok(staleBoundaryWrite.json().error.currentBoundary.coordinates.length > 0);

    const viewerBoundaryWrite = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
      headers: { authorization: `Bearer ${alphaViewerToken}` },
      payload: { expectedBoundaryRevision: 3, clientMutationId: "30000000-0000-4000-8000-000000000004", boundary: { type: "MultiPolygon", coordinates: [[[[107.01,-6.8],[107.011,-6.8],[107.011,-6.801],[107.01,-6.801],[107.01,-6.8]]]] } }
    });
    assert.equal(viewerBoundaryWrite.statusCode, 403);
    assert.equal(viewerBoundaryWrite.json().error.code, "PERMISSION_DENIED");

    const boundaryPlots = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(boundaryPlots.statusCode, 200);
    assert.equal(boundaryPlots.json().data.find((plot: {id:string}) => plot.id === plotId).boundary.type, "MultiPolygon");

    // Force the audit append to fail after geometry/revision/receipt writes.
    // The route transaction must roll all three writes back atomically.
    const boundaryAdminUrl=process.env.DATABASE_URL;
    assert.ok(boundaryAdminUrl,"disposable database URL required for boundary audit rollback probe");
    assert.equal(process.env.NODE_ENV,"test","boundary failure injection is test-only");
    const boundaryDbName=new URL(boundaryAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(boundaryDbName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,"boundary failure injection requires disposable database");
    const boundaryAdminPool=new Pool({connectionString:boundaryAdminUrl,max:1});
    const boundaryRollbackApp=buildApp(pool);
    const boundaryFailureFunction="ci_force_plot_boundary_audit_failure_fn";
    const boundaryFailureTrigger="ci_force_plot_boundary_audit_failure";
    const failedBoundaryMutationId="30000000-0000-4000-8000-000000000008";
    try {
      await boundaryAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${boundaryFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='plot.boundary_updated' THEN
            RAISE EXCEPTION 'CI forced plot boundary audit failure';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await boundaryAdminPool.query(`
        CREATE TRIGGER ${boundaryFailureTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${boundaryFailureFunction}()
      `);
      const failedBoundaryWrite=await boundaryRollbackApp.inject({
        method:"PATCH",
        url:`/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}`,
        headers:{authorization:`Bearer ${alphaOwnerToken}`},
        payload:{
          expectedBoundaryRevision:3,
          clientMutationId:failedBoundaryMutationId,
          boundary:{type:"MultiPolygon",coordinates:[[[[107.07,-6.8],[107.071,-6.8],[107.071,-6.801],[107.07,-6.801],[107.07,-6.8]]]]}
        }
      });
      assert.equal(failedBoundaryWrite.statusCode,500,
        `audit failure must abort plot boundary transaction; response=${failedBoundaryWrite.body}`);
      const boundaryRollbackState=await boundaryAdminPool.query(
        `SELECT p.boundary_revision AS revision,
          (SELECT count(*)::int FROM tsrfarm.plot_boundary_mutation_receipts r
           WHERE r.tenant_id=$1::uuid AND r.plot_id=$2::uuid AND r.client_mutation_id=$3::uuid) AS receipts,
          (SELECT count(*)::int FROM tsrfarm.audit_logs a
           WHERE a.tenant_id=$1::uuid AND a.resource_id=$2::text AND a.action='plot.boundary_updated') AS audits
         FROM tsrfarm.plots p WHERE p.tenant_id=$1 AND p.id=$2`,
        [alphaTenant,plotId,failedBoundaryMutationId]
      );
      assert.equal(Number(boundaryRollbackState.rows[0].revision),3);
      assert.equal(boundaryRollbackState.rows[0].receipts,0);
      assert.equal(boundaryRollbackState.rows[0].audits,3);
    } finally {
      await boundaryAdminPool.query(`DROP TRIGGER IF EXISTS ${boundaryFailureTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await boundaryAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${boundaryFailureFunction}()`).catch(()=>undefined);
      await boundaryRollbackApp.close();
      await boundaryAdminPool.end();
    }

    const boundaryAudit = await pool.connect();
    try {
      await boundaryAudit.query("BEGIN");
      await boundaryAudit.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
      const event = await boundaryAudit.query(
        "SELECT count(*)::int AS total FROM audit_logs WHERE tenant_id=$1 AND resource_id=$2 AND action='plot.boundary_updated'",
        [alphaTenant, plotId]
      );
      assert.equal(event.rows[0].total, 3);
      await boundaryAudit.query("COMMIT");
    } finally {
      await boundaryAudit.query("ROLLBACK").catch(() => undefined);
      boundaryAudit.release();
    }

    const archivePlot = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${alphaTenant}/farms/${farmId}/plots/${plotId}/archive`,
      headers: { authorization: `Bearer ${alphaOwnerToken}` }
    });
    assert.equal(archivePlot.statusCode, 200);
    assert.equal(archivePlot.json().data.status, "archived");

    const auditClient = await pool.connect();
    try {
      await auditClient.query("BEGIN");
      await auditClient.query("SELECT set_config('app.tenant_id', $1, true)", [alphaTenant]);
      const auditCount = await auditClient.query(
        "SELECT count(*)::int AS total FROM audit_logs WHERE tenant_id = $1 AND resource_id = ANY($2::text[])",
        [alphaTenant, [farmId, plotId]]
      );
      assert.equal(auditCount.rows[0].total, 6);
      await auditClient.query("COMMIT");
    } finally {
      await auditClient.query("ROLLBACK").catch(() => undefined);
      auditClient.release();
    }
  } finally {
    await concurrentApp.close();
    await concurrentPool.end();
    await adminPool.end();
    await app.close();
    await pool.end();
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
    await new Promise<void>((resolve, reject) => jwksServer.close((error) => error ? reject(error) : resolve()));
  }
});
