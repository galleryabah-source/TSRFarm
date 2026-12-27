import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;

test("care-task outcome evaluations enforce role, tenant, observation lifecycle and idempotency", {
  skip: !databaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-care-outcome-ci", alg: "ES256", use: "sig" });
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>(resolve => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");

  const issuer = "https://issuer-care-outcome.example.test";
  const previous = {
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwks: process.env.AUTH_JWKS_URL
  };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const makeToken = (subject: string) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-care-outcome-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject(subject)
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const [ownerToken, adminToken, farmManagerToken, agronomistToken, fieldWorkerToken, viewerToken, betaOwnerToken] =
    await Promise.all([
      makeToken("ci|alpha-owner"), makeToken("ci|alpha-admin"), makeToken("ci|alpha-farm-manager"),
      makeToken("ci|alpha-agronomist"), makeToken("ci|alpha-field-worker"), makeToken("ci|alpha-viewer"),
      makeToken("ci|beta-owner")
    ]);

  const tenantId = "10000000-0000-4000-8000-000000000001";
  const betaTenantId = "20000000-0000-4000-8000-000000000002";
  const plotId = "10000000-0000-4000-8000-000000000033";
  const fieldWorkerMembershipId = "10000000-0000-4000-8000-000000000116";
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });
  const inject = async (method: "GET" | "POST", url: string, token: string, payload?: unknown) => {
    const app = buildApp(pool);
    try {
      return await app.inject({ method, url, headers: headers(token), ...(payload === undefined ? {} : { payload }) });
    } finally {
      await app.close();
    }
  };

  try {
    const crop = await pool.query("SELECT id FROM crops WHERE code='rice'");
    const cropId = crop.rows[0]?.id as string | undefined;
    assert.ok(cropId, "the disposable PostgreSQL fixture must contain the published rice crop");

    const cycleCreated = await inject("POST",
      `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`, ownerToken,
      { cropId, name: "CI Care Outcome Acceptance Cycle", plantedOn: "2026-12-01" });
    assert.equal(cycleCreated.statusCode, 201, cycleCreated.body);
    const cycleId = cycleCreated.json().data.id as string;

    const activated = await inject("POST",
      `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`, ownerToken,
      { status: "active" });
    assert.equal(activated.statusCode, 200, activated.body);

    const observationsUrl = `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`;
    const baseline = await inject("POST", observationsUrl, ownerToken, {
      clientMutationId: "91000000-0000-4000-8000-000000000001",
      observedAt: "2026-12-10T03:00:00.000Z",
      summary: "Baseline observation before care-task execution"
    });
    assert.equal(baseline.statusCode, 201, baseline.body);
    const baselineObservationId = baseline.json().data.id as string;

    const taskCreated = await inject("POST",
      `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`, ownerToken, {
        clientMutationId: "91000000-0000-4000-8000-000000000002",
        taskType: "watering",
        title: "CI outcome evaluation task",
        priority: "normal",
        assignedMembershipId: fieldWorkerMembershipId,
        sourceObservationId: baselineObservationId
      });
    assert.equal(taskCreated.statusCode, 201, taskCreated.body);
    const taskId = taskCreated.json().data.id as string;
    const taskBase = `/api/v1/tenants/${tenantId}/care-tasks/${taskId}`;
    const cycleTaskBase = `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/${taskId}`;
    const evaluationUrl = `${cycleTaskBase}/outcome-evaluations`;

    const started = await inject("POST", `${taskBase}/start`, fieldWorkerToken);
    assert.equal(started.statusCode, 200, started.body);
    const completed = await inject("POST", `${taskBase}/complete`, fieldWorkerToken, {
      completionSummary: "Irrigation completed for the assigned plot",
      completionChecklist: ["instruction_followed"]
    });
    assert.equal(completed.statusCode, 200, completed.body);
    const completedAt = completed.json().data.completedAt as string;
    assert.ok(completedAt, "completion response must expose the canonical completedAt timestamp");

    const followupObservedAt = new Date(Date.parse(completedAt) + 5000).toISOString();
    const followup = await inject("POST", observationsUrl, ownerToken, {
      clientMutationId: "91000000-0000-4000-8000-000000000003",
      observedAt: followupObservedAt,
      summary: "Follow-up observation after care-task completion",
      sourceCareTaskId: taskId
    });
    assert.equal(followup.statusCode, 201, followup.body);
    const followupObservationId = followup.json().data.id as string;

    const earlyFollowup = await inject("POST", observationsUrl, ownerToken, {
      clientMutationId: "91000000-0000-4000-8000-000000000004",
      observedAt: new Date(Date.parse(completedAt) - 1000).toISOString(),
      summary: "Historical observation that predates task completion",
      sourceCareTaskId: taskId
    });
    assert.equal(earlyFollowup.statusCode, 201, earlyFollowup.body);
    const earlyFollowupObservationId = earlyFollowup.json().data.id as string;

    const mutationId = "91000000-0000-4000-8000-000000000005";
    const payload = {
      clientMutationId: mutationId,
      followupObservationId,
      outcome: "inconclusive",
      summary: "The measured follow-up does not establish causal benefit.",
      uncertaintyNotes: "No controlled comparison was performed."
    };

    const readEvaluationCount = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const result = await client.query(
          "SELECT count(*)::integer AS count FROM care_task_outcome_evaluations WHERE tenant_id=$1 AND care_task_id=$2",
          [tenantId, taskId]
        );
        await client.query("COMMIT");
        return result.rows[0] as { count: number };
      } finally {
        client.release();
      }
    };
    const deniedBefore = await readEvaluationCount();
    const deniedWrite = await inject("POST", evaluationUrl, fieldWorkerToken, payload);
    assert.equal(deniedWrite.statusCode, 403, deniedWrite.body);
    const deniedAfter = await readEvaluationCount();
    assert.deepEqual(deniedAfter, deniedBefore,
      "a role without care_task:assess must not persist an evaluation");

    const earlyEvaluation = await inject("POST", evaluationUrl, agronomistToken, {
      ...payload,
      clientMutationId: "91000000-0000-4000-8000-000000000006",
      followupObservationId: earlyFollowupObservationId
    });
    assert.equal(earlyEvaluation.statusCode, 409, earlyEvaluation.body);
    assert.equal(earlyEvaluation.json().error.code, "FOLLOWUP_BEFORE_COMPLETION");

    const createdEvaluation = await inject("POST", evaluationUrl, agronomistToken, payload);
    assert.equal(createdEvaluation.statusCode, 201, createdEvaluation.body);
    assert.equal(createdEvaluation.json().replayed, false);
    assert.equal(createdEvaluation.json().data.baselineObservationId, baselineObservationId);
    assert.equal(createdEvaluation.json().data.followupObservationId, followupObservationId);
    assert.deepEqual(createdEvaluation.json().data.metricComparisons, []);

    const replay = await inject("POST", evaluationUrl, agronomistToken, payload);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().replayed, true);
    assert.equal(replay.json().data.id, createdEvaluation.json().data.id);

    const conflictingReplay = await inject("POST", evaluationUrl, agronomistToken, {
      ...payload,
      summary: "Changed payload must not reuse the original mutation key."
    });
    assert.equal(conflictingReplay.statusCode, 409, conflictingReplay.body);
    assert.equal(conflictingReplay.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    const duplicateFollowup = await inject("POST", evaluationUrl, agronomistToken, {
      ...payload,
      clientMutationId: "91000000-0000-4000-8000-000000000007"
    });
    assert.equal(duplicateFollowup.statusCode, 409, duplicateFollowup.body);
    assert.equal(duplicateFollowup.json().error.code, "OUTCOME_ALREADY_EVALUATED");

    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const) {
      const response = await inject("GET", evaluationUrl, token);
      assert.equal(response.statusCode, 200, `${role} must read care-task outcome history: ${response.body}`);
      assert.equal(response.json().data.length, 1);
      assert.equal(response.json().data[0].id, createdEvaluation.json().data.id);
    }

    const crossTenantRead = await inject("GET",
      `/api/v1/tenants/${betaTenantId}/planting-cycles/${cycleId}/care-tasks/${taskId}/outcome-evaluations`,
      betaOwnerToken);
    assert.equal(crossTenantRead.statusCode, 404,
      "a Beta tenant actor must not discover Alpha cycle/task outcome history");

    const evidence = await pool.connect();
    try {
      await evidence.query("BEGIN");
      await evidence.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const persisted = await evidence.query(
        `SELECT
          (SELECT count(*)::integer FROM care_task_outcome_evaluations
           WHERE tenant_id=$1 AND care_task_id=$2) AS evaluations,
          (SELECT count(*)::integer FROM audit_logs
           WHERE tenant_id=$1 AND action='care_task.outcome_evaluated'
             AND resource_type='care_task_outcome_evaluation'
             AND resource_id=(SELECT id::text FROM care_task_outcome_evaluations
               WHERE tenant_id=$1 AND care_task_id=$2)) AS audits`,
        [tenantId, taskId]
      );
      assert.deepEqual(persisted.rows[0], { evaluations: 1, audits: 1 },
        "one successful evaluation must persist exactly one row and one audit event, including after replay attempts");
      await evidence.query("COMMIT");
    } finally {
      evidence.release();
    }
  } finally {
    await pool.end();
    await new Promise<void>(resolve => jwksServer.close(() => resolve()));
    for (const [key, value] of Object.entries({
      AUTH_ISSUER: previous.issuer,
      AUTH_AUDIENCE: previous.audience,
      AUTH_JWKS_URL: previous.jwks
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
