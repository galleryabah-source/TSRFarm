import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;
const adminUrl = process.env.DATABASE_URL;

test("soil health API enforces tenant isolation, role permissions, idempotency and atomic audit writes", {
  skip: !runtimeUrl || !adminUrl
}, async () => {
  const issuer = "https://issuer-one.example.test";
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-soil-health-ci", alg: "ES256", use: "sig" });
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>(resolve => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");

  const previous = {
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwks: process.env.AUTH_JWKS_URL,
    nodeEnv: process.env.NODE_ENV
  };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const tokenFor = (subject: string) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-soil-health-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api")
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(privateKey);

  const [ownerToken, adminToken, farmManagerToken, viewerToken, fieldWorkerToken, agronomistToken, betaOwnerToken] = await Promise.all([
    tokenFor("ci|alpha-owner"),
    tokenFor("ci|alpha-admin"),
    tokenFor("ci|alpha-farm-manager"),
    tokenFor("ci|alpha-viewer"),
    tokenFor("ci|alpha-field-worker"),
    tokenFor("ci|alpha-agronomist"),
    tokenFor("ci|beta-owner")
  ]);

  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1, application_name: "tsrfarm-soil-health-runtime-ci" });
  const adminPool = new Pool({ connectionString: adminUrl, max: 1, application_name: "tsrfarm-soil-health-admin-ci" });
  const app = buildApp(runtimePool);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const betaTenantId = "20000000-0000-4000-8000-000000000002";
  const plotId = "10000000-0000-4000-8000-000000000033";
  let triggerInstalled = false;
  let sampleTriggerInstalled = false;

  const samplePayload = (sampleCode: string, clientMutationId = randomUUID()) => ({
    clientMutationId,
    sampleCode,
    sampledAt: "2026-12-26T04:00:00.000Z",
    sampleDepthCm: 20,
    samplingMethod: "composite" as const,
    sampleNotes: "CI tenant isolation and audit atomicity probe"
  });
  const resultPayload = {
    parameterCode: "ph_water",
    parameterLabel: "pH H2O",
    numericValue: 6.2,
    unit: "pH",
    analyticalMethod: "CI laboratory protocol",
    referenceMin: 5.5,
    referenceMax: 7.0,
    resultQuality: "reported" as const,
    provenance: { source: "ci-integration-fixture" }
  };

  try {
    const beforeDenied = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.soil_samples WHERE tenant_id=$1) AS samples,
         (SELECT count(*)::int FROM tsrfarm.soil_test_results WHERE tenant_id=$1) AS results,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='soil_sample') AS audits`,
      [tenantId]
    );

    const viewerCreate = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: samplePayload("CI-VIEWER-MUST-NOT-CREATE")
    });
    assert.equal(viewerCreate.statusCode, 403);
    assert.equal(viewerCreate.json().error.code, "PERMISSION_DENIED");

    const afterDenied = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.soil_samples WHERE tenant_id=$1) AS samples,
         (SELECT count(*)::int FROM tsrfarm.soil_test_results WHERE tenant_id=$1) AS results,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='soil_sample') AS audits`,
      [tenantId]
    );
    assert.deepEqual(afterDenied.rows[0], beforeDenied.rows[0],
      "viewer denial must not create a sample, result, or audit record");


    // A failed sample-created audit must not leave a sample row behind.
    assert.equal(process.env.NODE_ENV, "test", "failure injection is restricted to test mode");
    const databaseNameForSampleFailure = new URL(adminUrl!).pathname.split("/").filter(Boolean).at(-1) ?? "";
    assert.match(databaseNameForSampleFailure, /(?:^|_)(?:test|rehearsal)(?:_|$)/i);
    await adminPool.query(`
      CREATE OR REPLACE FUNCTION tsrfarm.ci_force_soil_sample_audit_failure_fn()
      RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,tsrfarm AS $ci$
      BEGIN
        IF NEW.action='soil_sample.created' THEN
          RAISE EXCEPTION 'CI forced soil sample audit failure';
        END IF;
        RETURN NEW;
      END;
      $ci$;
    `);
    await adminPool.query(`
      CREATE TRIGGER ci_force_soil_sample_audit_failure
      BEFORE INSERT ON tsrfarm.audit_logs
      FOR EACH ROW EXECUTE FUNCTION tsrfarm.ci_force_soil_sample_audit_failure_fn()
    `);
    sampleTriggerInstalled = true;
    const failedSampleCreatePayload = samplePayload("CI-SOIL-CREATE-AUDIT-ROLLBACK");
    const failedSampleCreate = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: failedSampleCreatePayload
    });
    assert.equal(failedSampleCreate.statusCode, 500);
    await adminPool.query("DROP TRIGGER IF EXISTS ci_force_soil_sample_audit_failure ON tsrfarm.audit_logs");
    await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_soil_sample_audit_failure_fn()");
    sampleTriggerInstalled = false;
    const failedSampleEvidence = await adminPool.query(
      `SELECT count(*)::int AS samples FROM tsrfarm.soil_samples
       WHERE tenant_id=$1 AND client_mutation_id=$2`,
      [tenantId, failedSampleCreatePayload.clientMutationId]
    );
    assert.equal(failedSampleEvidence.rows[0]?.samples, 0,
      "failed soil_sample.created audit must roll back the sample row");

    const fieldWorkerSamplePayload = samplePayload("CI-SOIL-FIELD-WORKER");
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: fieldWorkerSamplePayload
    });
    assert.equal(created.statusCode, 201, created.body);
    const sampleId = created.json().data.id as string;

    // All six roles can read the plot's soil-sample collection.
    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `soil sample read must be allowed for ${role}`);
      assert.ok(response.json().data.some((row: { id: string }) => row.id === sampleId));
    }
    // Soil sample creation is allowed for every operational role except viewer.
    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken]
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
        headers: { authorization: `Bearer ${token}` },
        payload: fieldWorkerSamplePayload
      });
      assert.equal(response.statusCode, 200, `soil sample exact replay must be allowed for ${role}`);
      assert.equal(response.json().replayed, true);
      assert.equal(response.json().data.id, sampleId);
    }

    const replay = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: fieldWorkerSamplePayload
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, true);
    assert.equal(replay.json().data.id, sampleId);

    const conflictingReplay = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: { ...fieldWorkerSamplePayload, sampleCode: "CI-SOIL-DIFFERENT-PAYLOAD" }
    });
    assert.equal(conflictingReplay.statusCode, 409);
    assert.equal(conflictingReplay.json().error.code, "IDEMPOTENCY_CONFLICT");

    const deniedInterpret = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: resultPayload
    });
    assert.equal(deniedInterpret.statusCode, 403);
    assert.equal(deniedInterpret.json().error.code, "PERMISSION_DENIED");

    for (const [role, token] of [["farm_manager", farmManagerToken], ["viewer", viewerToken]] as const) {
      const denied = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
        headers: { authorization: `Bearer ${token}` },
        payload: { ...resultPayload, parameterCode: role === "viewer" ? "calcium" : "magnesium" }
      });
      assert.equal(denied.statusCode, 403, `soil interpretation write must be denied for ${role}`);
    }

    const foreignTenantRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/plots/20000000-0000-4000-8000-000000000033/soil-samples/${sampleId}/results`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignTenantRead.statusCode, 404);
    assert.equal(foreignTenantRead.json().error.code, "RESOURCE_NOT_FOUND");

    const foreignResultWrite = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/plots/20000000-0000-4000-8000-000000000033/soil-samples/${sampleId}/results`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: resultPayload
    });
    assert.equal(foreignResultWrite.statusCode, 404);
    assert.equal(foreignResultWrite.json().error.code, "RESOURCE_NOT_FOUND");

    const addedResult = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
      headers: { authorization: `Bearer ${agronomistToken}` },
      payload: resultPayload
    });
    assert.equal(addedResult.statusCode, 201, addedResult.body);
    assert.equal(addedResult.json().data.parameter_code, "ph_water");

    for (const [role, token, parameterCode] of [
      ["owner", ownerToken, "ph_kcl"],
      ["admin", adminToken, "organic_matter"]
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
        headers: { authorization: `Bearer ${token}` },
        payload: { ...resultPayload, parameterCode, parameterLabel: `CI ${parameterCode}` }
      });
      assert.equal(response.statusCode, 201, `soil result interpretation must be allowed for ${role}`);
    }

    const readResults = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(readResults.statusCode, 200);

    assert.equal(readResults.json().data.length, 3);
    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/results`,
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `soil result read must be allowed for ${role}`);
      assert.equal(response.json().data.length, 3);
    }
    // Interpretation context is a privileged agronomic evidence surface.
    for (const [role, token] of [["owner", ownerToken], ["admin", adminToken], ["agronomist", agronomistToken]] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/interpretation-context`,
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `interpretation context must be allowed for ${role}`);
      assert.equal(response.json().data.sample.id, sampleId);
      assert.equal(response.json().data.measurements.length, 3);
      assert.equal(response.json().data.interpretationStatus, "crop_not_linked");
      assert.match(response.json().data.decisionBoundary, /No nutrient deficiency/);
    }
    for (const [role, token] of [
      ["farm_manager", farmManagerToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${sampleId}/interpretation-context`,
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 403, `interpretation context must be denied for ${role}`);
    }
    const foreignInterpretationContext = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/plots/20000000-0000-4000-8000-000000000033/soil-samples/${sampleId}/interpretation-context`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignInterpretationContext.statusCode, 404);

    const stateAfterSuccess = await adminPool.query(
      `SELECT s.sample_status,
         (SELECT count(*)::int FROM tsrfarm.soil_test_results r WHERE r.tenant_id=$1 AND r.sample_id=$2) AS results,
         (SELECT count(*)::int FROM tsrfarm.audit_logs a WHERE a.tenant_id=$1 AND a.resource_type='soil_sample' AND a.resource_id=$2::text AND a.action='soil_sample.result_added') AS audits
       FROM tsrfarm.soil_samples s WHERE s.tenant_id=$1 AND s.id=$2`,
      [tenantId, sampleId]
    );
    assert.equal(stateAfterSuccess.rows[0]?.sample_status, "analyzed");
    assert.equal(stateAfterSuccess.rows[0]?.results, 1);
    assert.equal(stateAfterSuccess.rows[0]?.audits, 1);

    // Create a second sample, then force the final audit append to fail.
    // The result INSERT and sample status transition must roll back together.
    const rollbackSample = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: samplePayload("CI-SOIL-AUDIT-ROLLBACK")
    });
    assert.equal(rollbackSample.statusCode, 201, rollbackSample.body);
    const rollbackSampleId = rollbackSample.json().data.id as string;
    const beforeRollback = await adminPool.query(
      `SELECT sample_status,
         (SELECT count(*)::int FROM tsrfarm.soil_test_results WHERE tenant_id=$1 AND sample_id=$2) AS results,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='soil_sample' AND resource_id=$2::text AND action='soil_sample.result_added') AS audits
       FROM tsrfarm.soil_samples WHERE tenant_id=$1 AND id=$2`,
      [tenantId, rollbackSampleId]
    );

    assert.equal(process.env.NODE_ENV, "test", "failure injection is allowed only in test mode");
    const databaseName = new URL(adminUrl!).pathname.split("/").filter(Boolean).at(-1) ?? "";
    assert.match(databaseName, /(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "failure injection requires a disposable test/rehearsal database");

    await adminPool.query(`
      CREATE OR REPLACE FUNCTION tsrfarm.ci_force_soil_result_audit_failure_fn()
      RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,tsrfarm AS $ci$
      BEGIN
        IF NEW.action='soil_sample.result_added' THEN
          RAISE EXCEPTION 'CI forced soil result audit failure';
        END IF;
        RETURN NEW;
      END;
      $ci$;
    `);
    await adminPool.query(`
      CREATE TRIGGER ci_force_soil_result_audit_failure
      BEFORE INSERT ON tsrfarm.audit_logs
      FOR EACH ROW EXECUTE FUNCTION tsrfarm.ci_force_soil_result_audit_failure_fn()
    `);
    triggerInstalled = true;

    const failedResult = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${rollbackSampleId}/results`,
      headers: { authorization: `Bearer ${agronomistToken}` },
      payload: { ...resultPayload, parameterCode: "organic_matter", parameterLabel: "Organic matter" }
    });
    assert.equal(failedResult.statusCode, 500);

    const afterRollback = await adminPool.query(
      `SELECT s.sample_status,
         (SELECT count(*)::int FROM tsrfarm.soil_test_results WHERE tenant_id=$1 AND sample_id=$2) AS results,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='soil_sample' AND resource_id=$2::text AND action='soil_sample.result_added') AS audits
       FROM tsrfarm.soil_samples s WHERE s.tenant_id=$1 AND s.id=$2`,
      [tenantId, rollbackSampleId]
    );
    assert.deepEqual(afterRollback.rows[0], beforeRollback.rows[0],
      "failed audit append must roll back result row and sample status transition");

  } finally {
    if (sampleTriggerInstalled) {
      await adminPool.query("DROP TRIGGER IF EXISTS ci_force_soil_sample_audit_failure ON tsrfarm.audit_logs").catch(() => undefined);
      await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_soil_sample_audit_failure_fn()").catch(() => undefined);
    }
    if (triggerInstalled) {
      await adminPool.query("DROP TRIGGER IF EXISTS ci_force_soil_result_audit_failure ON tsrfarm.audit_logs").catch(() => undefined);
      await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_soil_result_audit_failure_fn()").catch(() => undefined);
    }
    await app.close();
    await runtimePool.end();
    await adminPool.end();
    await new Promise<void>((resolve, reject) => jwksServer.close(error => error ? reject(error) : resolve()));
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
  }
});
