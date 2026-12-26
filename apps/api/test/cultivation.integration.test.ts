import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;

test("cultivation lifecycle enforces crop ownership, transitions, observations and idempotent retries", {
  skip: !databaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-cultivation-ci", alg: "ES256", use: "sig" });
  const jwksServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", resolve));
  const address = jwksServer.address();
  assert.ok(address && typeof address === "object");
  const issuer = "https://issuer-one.example.test";
  const jwksUrl = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;
  const previous = { issuer: process.env.AUTH_ISSUER, audience: process.env.AUTH_AUDIENCE, jwks: process.env.AUTH_JWKS_URL, mediaBucket: process.env.TSRFARM_MEDIA_BUCKET, supabaseUrl: process.env.SUPABASE_URL, supabaseKey: process.env.SUPABASE_SERVICE_ROLE_KEY };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = jwksUrl;
  process.env.TSRFARM_MEDIA_BUCKET = "tsrfarm-field-evidence";
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-owner")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const viewerToken = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-viewer")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const roleTokens = {
    owner: token,
    admin: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-admin").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    farm_manager: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-farm-manager").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    agronomist: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-agronomist").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    field_worker: await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
      .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-field-worker").setIssuedAt().setExpirationTime("5m").sign(privateKey),
    viewer: viewerToken
  } as const;
  const unassignedFieldWorkerToken = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|alpha-field-worker-unassigned")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const unassignedFieldWorkerHeaders={authorization:`Bearer ${unassignedFieldWorkerToken}`};
  const betaOwnerToken = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-cultivation-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject("ci|beta-owner")
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const plotId = "10000000-0000-4000-8000-000000000033";
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const tenantQuery = async (sql: string, values: unknown[] = []) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      const result = await client.query(sql, values);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  const app = buildApp(pool);
  let outcomeEvaluationApp: ReturnType<typeof buildApp> | undefined;
  let storageServer: ReturnType<typeof createServer> | undefined;
  const headers = { authorization: `Bearer ${token}` };
  try {
    const created = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`, headers,
      payload: { cropId: (await pool.query("SELECT id FROM crops WHERE code='rice'")).rows[0].id, name: "CI Rice Cycle", plantedOn: "2026-12-01" }
    });
    assert.equal(created.statusCode, 201);
    const cycleId = created.json().data.id as string;

    // Create a real Beta-tenant cycle, then probe every cycle-scoped route
    // through Alpha credentials. Tenant membership alone must not expose
    // another tenant's cycle, even when the caller guesses its UUID.
    const betaTenantId = "20000000-0000-4000-8000-000000000002";
    const betaPlotId = "20000000-0000-4000-8000-000000000033";
    const cropId = (await pool.query("SELECT id FROM crops WHERE code='rice'")).rows[0].id as string;
    let betaCycleId="";
    const tenantIsolationApp=buildApp(pool);
    try{
    const betaCycleResponse = await tenantIsolationApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { cropId, name: "CI Beta Private Cycle", plantedOn: "2026-12-02" }
    });
    assert.equal(betaCycleResponse.statusCode, 201);
    betaCycleId = betaCycleResponse.json().data.id as string;
    const betaCycleActivated=await tenantIsolationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/status`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{status:"active"}
    });
    assert.equal(betaCycleActivated.statusCode,200);

    const betaObservationMutationId="71000000-0000-4000-8000-000000000001";
    const betaObservationCreated=await tenantIsolationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/observations`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{
        clientMutationId:betaObservationMutationId,
        observedAt:"2026-12-02T05:00:00.000Z",
        summary:"Beta tenant private observation"
      }
    });
    assert.equal(betaObservationCreated.statusCode,201);

    const readBetaObservationEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[betaTenantId]);
        const result=await client.query(
          `SELECT
            (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
            (SELECT count(*)::int FROM observation_media_assets WHERE tenant_id=$1 AND planting_cycle_id=$2) AS media`,
          [betaTenantId,betaCycleId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }catch(error){
        await client.query("ROLLBACK").catch(()=>undefined);
        throw error;
      }finally{client.release();}
    };
    const betaEvidenceBeforeAlphaWrites=await readBetaObservationEvidence();
    const alphaCrossTenantObservationCreate=await tenantIsolationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/observations`,
      headers,
      payload:{
        clientMutationId:"71000000-0000-4000-8000-000000000002",
        observedAt:"2026-12-02T06:00:00.000Z",
        summary:"Alpha must not create an observation in Beta"
      }
    });
    assert.equal(alphaCrossTenantObservationCreate.statusCode,404);

    const betaMediaPayload={
      mediaId:"72000000-0000-4000-8000-000000000001",
      contentType:"image/jpeg",sizeBytes:8192,caption:"Beta private field image"
    };
    const alphaCrossTenantMediaCreate=await tenantIsolationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/observations/${betaObservationMutationId}/media`,
      headers,payload:betaMediaPayload
    });
    assert.equal(alphaCrossTenantMediaCreate.statusCode,404);
    assert.deepEqual(await readBetaObservationEvidence(),betaEvidenceBeforeAlphaWrites,
      "Alpha cross-tenant observation and media writes must not change Beta evidence");

    const betaMediaCreated=await tenantIsolationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/observations/${betaObservationMutationId}/media`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:betaMediaPayload
    });
    assert.equal(betaMediaCreated.statusCode,201);
    assert.deepEqual(await readBetaObservationEvidence(),{observations:1,media:1});

    const crossTenantPlotRead = await tenantIsolationApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/planting-cycles`,
      headers
    });
    assert.equal(crossTenantPlotRead.statusCode, 404);

    const crossTenantPlotCreate = await tenantIsolationApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/planting-cycles`,
      headers,
      payload: { cropId, name: "Must Not Create In Beta Plot" }
    });
    assert.equal(crossTenantPlotCreate.statusCode, 404);

    for (const probe of [
      { method: "GET", suffix: "observations" },
      { method: "GET", suffix: "field-guide" },
      { method: "GET", suffix: "events" },
      { method: "GET", suffix: "recovery-timeline" },
      { method: "GET", suffix: "recovery-intelligence" },
      { method: "GET", suffix: "decision-support-evidence" }
    ] as const) {
      const response = await tenantIsolationApp.inject({
        method: probe.method,
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/${probe.suffix}`,
        headers
      });
      assert.equal(response.statusCode, 404, `Alpha must not read Beta cycle ${probe.suffix}`);
    }

    const crossTenantStageWrite = await tenantIsolationApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/stage`,
      headers,
      payload: { stageId: "30000000-0000-4000-8000-000000000001" }
    });
    assert.equal(crossTenantStageWrite.statusCode, 404);

    const crossTenantStatusWrite = await tenantIsolationApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/status`,
      headers,
      payload: { status: "active" }
    });
    assert.equal(crossTenantStatusWrite.statusCode, 404);

    const betaCycleAfterProbes = await tenantIsolationApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(betaCycleAfterProbes.statusCode, 200);
    assert.ok(betaCycleAfterProbes.json().data.some((cycle: { id: string; status: string }) =>
      cycle.id === betaCycleId && cycle.status === "active"
    ));
    }finally{
      await tenantIsolationApp.close();
    }

    const cycleList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers
    });
    assert.equal(cycleList.statusCode, 200);
    assert.ok(cycleList.json().data.some((cycle: { id: string }) => cycle.id === cycleId));

    const viewerCycleList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(viewerCycleList.statusCode, 200);
    assert.ok(viewerCycleList.json().data.some((cycle: { id: string }) => cycle.id === cycleId));

    // cycle:read and observation:read are intentionally available to all six
    // tenant roles. Exercise every read endpoint with isolated rate-limit state.
    const readMatrixApp = buildApp(pool);
    try {
      for (const [role, roleToken] of Object.entries(roleTokens)) {
        const roleHeaders = { authorization: `Bearer ${roleToken}` };
        const cycleCollection = await readMatrixApp.inject({
          method: "GET",
          url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
          headers: roleHeaders
        });
        assert.equal(cycleCollection.statusCode, 200, `${role} cycle:read collection`);

        for (const suffix of ["observations", "field-guide", "events", "recovery-timeline", "recovery-intelligence"] as const) {
          const response = await readMatrixApp.inject({
            method: "GET",
            url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/${suffix}`,
            headers: roleHeaders
          });
          assert.equal(response.statusCode, 200, `${role} cycle:read ${suffix}`);
        }
      }
      const recoveryTimeline = await readMatrixApp.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=25`,
        headers
      });
      assert.equal(recoveryTimeline.statusCode, 200);
      assert.equal(recoveryTimeline.json().data.cycle.id, cycleId);
      assert.ok(Array.isArray(recoveryTimeline.json().data.timeline));
      assert.equal(recoveryTimeline.json().data.pagination.limit, 25);
      const recoveryIntelligence = await readMatrixApp.inject({
        method: "GET",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=20`,
        headers
      });
      assert.equal(recoveryIntelligence.statusCode, 200);
      assert.equal(recoveryIntelligence.json().data.cycle.id, cycleId);
      assert.ok(Array.isArray(recoveryIntelligence.json().data.metricTrends));
      assert.ok(Array.isArray(recoveryIntelligence.json().data.careEvaluations));
      assert.equal(recoveryIntelligence.json().data.guardrails.numericDeltaIsNotDiagnosis, true);
      assert.equal(recoveryIntelligence.json().data.guardrails.automatedTreatmentRecommendations, false);
      assert.equal(recoveryIntelligence.json().data.guardrails.legacyObservationStageMayBeUnknown, true);
      assert.equal(recoveryIntelligence.json().data.guardrails.historicalGrowthStageCapturedAtObservation, true);
    } finally {
      await readMatrixApp.close();
    }

    const viewerCannotChangeCycleStatus = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { status: "active" }
    });
    assert.equal(viewerCannotChangeCycleStatus.statusCode, 403);
    assert.equal(viewerCannotChangeCycleStatus.json().error.code, "PERMISSION_DENIED");

    const activate = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`, headers,
      payload: { status: "active" }
    });
    assert.equal(activate.statusCode, 200);

    // Care templates are tenant-owned, published as immutable versions, and
    // applied atomically/idempotently to one planting cycle.
    const careTemplateProbeApp=buildApp(pool);
    try {
      const templateUrl=`/api/v1/tenants/${tenantId}/care-templates`;
      const templatePayload={
        cropId,name:"CI Rice Care Schedule",description:"Integration fixture for tenant isolation and template application.",
        items:[
          {sequenceNo:1,offsetDays:1,taskType:"scouting",title:"Inspect seedling establishment",priority:"normal"},
          {sequenceNo:2,offsetDays:4,taskType:"watering",title:"Check soil moisture",priority:"high"}
        ]
      };
      const templateCounts=async()=>{
        const result=await tenantQuery(
          `SELECT
            (SELECT count(*)::int FROM care_templates WHERE tenant_id=$1) AS templates,
            (SELECT count(*)::int FROM care_template_versions WHERE tenant_id=$1) AS versions,
            (SELECT count(*)::int FROM care_template_items WHERE tenant_id=$1) AS items,
            (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action='care_template.published') AS audits`,
          [tenantId]
        );
        return result.rows[0];
      };
      const beforeViewerTemplate=await templateCounts();
      const viewerTemplateDenied=await careTemplateProbeApp.inject({
        method:"POST",url:templateUrl,headers:{authorization:`Bearer ${viewerToken}`},payload:templatePayload
      });
      assert.equal(viewerTemplateDenied.statusCode,403,
        "viewer cannot publish tenant care templates");
      assert.deepEqual(await templateCounts(),beforeViewerTemplate,
        "denied template publication must not create template, version, item or audit rows");

      const duplicateSequence=await careTemplateProbeApp.inject({
        method:"POST",url:templateUrl,headers,payload:{...templatePayload,items:[
          templatePayload.items[0],{...templatePayload.items[1],sequenceNo:1}
        ]}
      });
      assert.equal(duplicateSequence.statusCode,400);
      assert.equal(duplicateSequence.json().error.code,"DUPLICATE_SEQUENCE");
      assert.deepEqual(await templateCounts(),beforeViewerTemplate,
        "invalid template sequence must fail before any template rows are written");

      const publishedTemplate=await careTemplateProbeApp.inject({
        method:"POST",url:templateUrl,headers,payload:templatePayload
      });
      assert.equal(publishedTemplate.statusCode,201);
      assert.equal(publishedTemplate.json().data.itemCount,2);
      const templateVersionId=publishedTemplate.json().data.versionId as string;
      const listedTemplates=await careTemplateProbeApp.inject({
        method:"GET",url:templateUrl,headers
      });
      assert.equal(listedTemplates.statusCode,200);
      assert.ok(listedTemplates.json().data.some((item:{versionId:string})=>item.versionId===templateVersionId));

      const applyTemplateUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/apply-template`;
      const applyPayload={templateVersionId};
      const appliedTemplate=await careTemplateProbeApp.inject({
        method:"POST",url:applyTemplateUrl,headers,payload:applyPayload
      });
      assert.equal(appliedTemplate.statusCode,200);
      assert.equal(appliedTemplate.json().data.createdCount,2);
      assert.equal(appliedTemplate.json().data.alreadyApplied,false);
      const appliedTaskCount=await tenantQuery(
        "SELECT count(*)::int AS count FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3",
        [tenantId,cycleId,templateVersionId]
      );
      assert.equal(appliedTaskCount.rows[0].count,2);
      const appliedActivityCount=await tenantQuery(
        "SELECT count(*)::int AS count FROM care_task_activities WHERE tenant_id=$1 AND planting_cycle_id=$2 AND care_task_id IN (SELECT id FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3)",
        [tenantId,cycleId,templateVersionId]
      );
      assert.equal(appliedActivityCount.rows[0].count,2);

      const applyReplay=await careTemplateProbeApp.inject({
        method:"POST",url:applyTemplateUrl,headers,payload:applyPayload
      });
      assert.equal(applyReplay.statusCode,200);
      assert.equal(applyReplay.json().data.createdCount,0);
      assert.equal(applyReplay.json().data.alreadyApplied,true);
      const afterApplyReplay=await tenantQuery(
        `SELECT
          (SELECT count(*)::int FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3) AS tasks,
          (SELECT count(*)::int FROM care_task_activities WHERE tenant_id=$1 AND planting_cycle_id=$2 AND care_task_id IN (SELECT id FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3)) AS activities`,
        [tenantId,cycleId,templateVersionId]
      );
      assert.deepEqual(afterApplyReplay.rows[0],{tasks:2,activities:2},
        "reapplying the same version must not duplicate tasks or creation activities");
      const applyAuditCount=await tenantQuery(
        "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND action='care_template.applied' AND resource_type='planting_cycle' AND resource_id=$2::text",
        [tenantId,cycleId]
      );
      assert.equal(applyAuditCount.rows[0].count,1,
        "first application creates one audit event; exact replay creates no duplicate audit event");

      // Two simultaneous first applications to a separate cycle must serialize
      // through the cycle row lock and create one canonical task set/audit only.
      const concurrentCycle=await careTemplateProbeApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
        headers,payload:{cropId,name:"CI Concurrent Template Apply",plantedOn:"2026-12-20"}
      });
      assert.equal(concurrentCycle.statusCode,201);
      const concurrentCycleId=concurrentCycle.json().data.id as string;
      const concurrentApplyUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${concurrentCycleId}/care-tasks/apply-template`;
      const concurrentApplyResponses=await Promise.all([
        careTemplateProbeApp.inject({method:"POST",url:concurrentApplyUrl,headers,payload:applyPayload}),
        careTemplateProbeApp.inject({method:"POST",url:concurrentApplyUrl,headers,payload:applyPayload})
      ]);
      assert.deepEqual(concurrentApplyResponses.map(response=>response.statusCode),[200,200]);
      assert.deepEqual(
        concurrentApplyResponses.map(response=>response.json().data.createdCount).sort((a:number,b:number)=>a-b),
        [0,2],
        "concurrent application must create the template task set exactly once"
      );
      const concurrentApplyState=await tenantQuery(
        `SELECT
          (SELECT count(*)::int FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3) AS tasks,
          (SELECT count(*)::int FROM care_task_activities WHERE tenant_id=$1 AND planting_cycle_id=$2 AND care_task_id IN (SELECT id FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3)) AS activities,
          (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action='care_template.applied' AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits`,
        [tenantId,concurrentCycleId,templateVersionId]
      );
      assert.deepEqual(concurrentApplyState.rows[0],{tasks:2,activities:2,audits:1},
        "concurrent first application must leave exactly two tasks, two activities and one audit event");

      const betaTemplate=await careTemplateProbeApp.inject({
        method:"POST",url:`/api/v1/tenants/${betaTenantId}/care-templates`,
        headers:{authorization:`Bearer ${betaOwnerToken}`},
        payload:{...templatePayload,name:"CI Beta Private Care Schedule"}
      });
      assert.equal(betaTemplate.statusCode,201);
      const crossTenantTemplateApply=await careTemplateProbeApp.inject({
        method:"POST",url:applyTemplateUrl,headers,
        payload:{templateVersionId:betaTemplate.json().data.versionId}
      });
      assert.equal(crossTenantTemplateApply.statusCode,404,
        "Alpha cannot apply a Beta-owned template version even when its UUID is known");
      const alphaAfterCrossTenantTemplate=await tenantQuery(
        "SELECT count(*)::int AS count FROM care_tasks WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3",
        [tenantId,cycleId,betaTemplate.json().data.versionId]
      );
      assert.equal(alphaAfterCrossTenantTemplate.rows[0].count,0,
        "cross-tenant template denial must not create care tasks");
    } finally {
      await careTemplateProbeApp.close();
    }

    // Execute the declared cycle:write permission against every tenant role.
    // Denied roles must leave both the cycle event stream and audit log intact.
    const cycleWriteCases = [
      { role: "owner", allowed: true },
      { role: "admin", allowed: true },
      { role: "farm_manager", allowed: true },
      { role: "agronomist", allowed: true },
      { role: "field_worker", allowed: false },
      { role: "viewer", allowed: false }
    ] as const;

    // Cycle creation is also a cycle:write operation. Use a fresh app to
    // isolate this six-role matrix from the shared rate-limit budget.
    const cycleCreateMatrixApp = buildApp(pool);
    try {
      for (const roleCase of cycleWriteCases) {
        const before = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycles WHERE tenant_id=$1 AND plot_id=$2) AS cycles, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle') AS audits",
          [tenantId, plotId]
        );
        const response = await cycleCreateMatrixApp.inject({
          method: "POST",
          url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
          headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
          payload: {
            cropId,
            name: `CI create authorization matrix ${roleCase.role}`,
            plantedOn: "2026-12-19"
          }
        });
        assert.equal(response.statusCode, roleCase.allowed ? 201 : 403,
          `${roleCase.role} planting-cycle create authorization mismatch`);
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycles WHERE tenant_id=$1 AND plot_id=$2) AS cycles, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle') AS audits",
          [tenantId, plotId]
        );
        if (roleCase.allowed) {
          assert.equal(response.json().data.name, `CI create authorization matrix ${roleCase.role}`);
          assert.equal(after.rows[0].cycles, before.rows[0].cycles + 1,
            `${roleCase.role} cycle create must persist exactly one cycle`);
          assert.equal(after.rows[0].audits, before.rows[0].audits + 1,
            `${roleCase.role} cycle create must persist exactly one audit event`);
        } else {
          assert.deepEqual(after.rows[0], before.rows[0],
            `${roleCase.role} denied cycle create must not mutate cycle or audit state`);
        }
      }
    } finally {
      await cycleCreateMatrixApp.close();
    }
    for (const roleCase of cycleWriteCases) {
      const before = await tenantQuery(
        "SELECT (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits",
        [tenantId, cycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: { stageId: "30000000-0000-4000-8000-000000000001" }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 200 : 403,
        `${roleCase.role} cycle:write authorization mismatch`);
      if (!roleCase.allowed) {
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits",
          [tenantId, cycleId]
        );
        assert.deepEqual(after.rows[0], before.rows[0],
          `${roleCase.role} denied cycle write must not create lifecycle or audit side effects`);
      }
    }

    // Exercise the status route independently for every role. Each role gets
    // its own planned cycle so an allowed transition cannot mask a later case.
    for (const roleCase of cycleWriteCases) {
      const roleCycle = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
        headers,
        payload: { cropId, name: `CI status matrix ${roleCase.role}`, plantedOn: "2026-12-19" }
      });
      assert.equal(roleCycle.statusCode, 201, "owner fixture creation for status matrix");
      const roleCycleId = roleCycle.json().data.id as string;
      const before = await tenantQuery(
        "SELECT status, (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
        [tenantId, roleCycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${roleCycleId}/status`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: { status: "active" }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 200 : 403,
        `${roleCase.role} cycle status authorization mismatch`);
      const after = await tenantQuery(
        "SELECT status, (SELECT count(*)::int FROM planting_cycle_events WHERE tenant_id=$1 AND planting_cycle_id=$2) AS events, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='planting_cycle' AND resource_id=$2::text) AS audits FROM planting_cycles WHERE tenant_id=$1 AND id=$2",
        [tenantId, roleCycleId]
      );
      if (roleCase.allowed) {
        assert.equal(after.rows[0].status, "active", `${roleCase.role} must activate its cycle`);
        assert.equal(after.rows[0].events, before.rows[0].events + 1);
        assert.equal(after.rows[0].audits, before.rows[0].audits + 1);
      } else {
        assert.deepEqual(after.rows[0], before.rows[0],
          `${roleCase.role} denied cycle status write must not mutate lifecycle or audit state`);
      }
    }

    const observationWriteCases = [
      { role: "owner", allowed: true },
      { role: "admin", allowed: true },
      { role: "farm_manager", allowed: true },
      { role: "agronomist", allowed: true },
      { role: "field_worker", allowed: true },
      { role: "viewer", allowed: false }
    ] as const;
    for (let index = 0; index < observationWriteCases.length; index += 1) {
      const roleCase = observationWriteCases[index]!;
      const before = await tenantQuery(
        "SELECT (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits",
        [tenantId, cycleId]
      );
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
        headers: { authorization: `Bearer ${roleTokens[roleCase.role]}` },
        payload: {
          clientMutationId: `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          observedAt: "2026-12-19T05:00:00.000Z",
          summary: `Role matrix observation ${roleCase.role}`
        }
      });
      assert.equal(response.statusCode, roleCase.allowed ? 201 : 403,
        `${roleCase.role} observation:write authorization mismatch`);
      if (!roleCase.allowed) {
        const after = await tenantQuery(
          "SELECT (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations, (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits",
          [tenantId, cycleId]
        );
        assert.deepEqual(after.rows[0], before.rows[0],
          "denied observation write must not create observation or audit side effects");
      }
    }

    const stage = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`, headers,
      payload: { stageId: "30000000-0000-4000-8000-000000000001" }
    });
    assert.equal(stage.statusCode, 200);

    const fieldGuide = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/field-guide`, headers
    });
    assert.equal(fieldGuide.statusCode, 200);
    assert.ok(Array.isArray(fieldGuide.json().data.growthStages));
    assert.ok(Array.isArray(fieldGuide.json().data.metrics));
    assert.ok(fieldGuide.json().data.growthStages.some((item: {id:string}) => item.id === "30000000-0000-4000-8000-000000000001"));
    assert.ok(fieldGuide.json().data.metrics.some((item: {id:string}) => item.id === "30000000-0000-4000-8000-000000000002"));

    const payload = {
      clientMutationId: "40000000-0000-4000-8000-000000000001",
      observedAt: "2026-12-09T03:00:00.000Z",
      summary: "CI field observation",
      growthStageId: "30000000-0000-4000-8000-000000000001",
      metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 18.5, unit: "cm" }]
    };
    const wrongUnit = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
      payload: {
        clientMutationId: "40000000-0000-4000-8000-000000000099",
        observedAt: "2026-12-09T02:59:00.000Z",
        summary: "Metric with non-canonical unit must be rejected",
        metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 18.5, unit: "inch" }]
      }
    });
    assert.equal(wrongUnit.statusCode, 400);
    assert.equal(wrongUnit.json().error.code, "METRIC_UNIT_MISMATCH");

    const first = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers, payload
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.json().replayed, false);
    assert.equal(first.json().data.growthStageId, "30000000-0000-4000-8000-000000000001",
      "observation must snapshot the cycle stage at observation time");
    const backdatedWithoutStage=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000097",
        observedAt:"2026-12-08T03:00:00.000Z",summary:"Backdated observation must not inherit today's stage"}
    });
    assert.equal(backdatedWithoutStage.statusCode,201);
    assert.equal(backdatedWithoutStage.json().data.growthStageId,null,
      "a backdated observation must not inherit a stage that became current later");
    const invalidStageSnapshot=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000098",
        observedAt:"2026-12-09T03:01:00.000Z",growthStageId:"30000000-0000-4000-8000-000000000099"}
    });
    assert.equal(invalidStageSnapshot.statusCode,400);
    assert.equal(invalidStageSnapshot.json().error.code,"INVALID_GROWTH_STAGE");

    const mediaPayload = {
      mediaId: "70000000-0000-4000-8000-000000000001",
      contentType: "image/jpeg",
      sizeBytes: 245760,
      caption: "Bercak pada daun bagian bawah"
    };
    const observationMediaMatrixApp=buildApp(pool);
    try{
      for(let index=0;index<observationWriteCases.length;index++){
        const roleCase=observationWriteCases[index]!;
        const mutationId=`50000000-0000-4000-8000-${String(index+1).padStart(12,"0")}`;
        const roleMedia=await observationMediaMatrixApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${mutationId}/media`,
          headers:{authorization:`Bearer ${roleTokens[roleCase.role]}`},
          payload:{
            mediaId:`73000000-0000-4000-8000-${String(index+1).padStart(12,"0")}`,
            contentType:"image/jpeg",sizeBytes:4096,caption:`Role media fixture ${roleCase.role}`
          }
        });
        assert.equal(roleMedia.statusCode,roleCase.allowed?201:403,
          `${roleCase.role} observation media authorization mismatch`);
      }
    }finally{
      await observationMediaMatrixApp.close();
    }

    const deniedMedia = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: mediaPayload
    });
    assert.equal(deniedMedia.statusCode, 403);
    const mediaRegistered = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: mediaPayload
    });
    assert.equal(mediaRegistered.statusCode, 201);
    assert.equal(mediaRegistered.json().data.storageBucket, "tsrfarm-field-evidence");
    assert.equal(mediaRegistered.json().data.storagePath,
      `tenants/${tenantId}/cycles/${cycleId}/observations/${payload.clientMutationId}/${mediaPayload.mediaId}`);
    const mediaReplay = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: mediaPayload
    });
    assert.equal(mediaReplay.statusCode, 200);
    assert.equal(mediaReplay.json().replayed, true);
    const mediaConflict = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations/${payload.clientMutationId}/media`,
      headers, payload: {...mediaPayload, caption:"Metadata berbeda"}
    });
    assert.equal(mediaConflict.statusCode, 409);
    const observationHistory = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers
    });
    assert.equal(observationHistory.statusCode, 200);
    const mediaObservation = observationHistory.json().data.find((item:{id:string})=>item.id===first.json().data.id);
    assert.equal(mediaObservation.media.length,1);
    assert.equal(mediaObservation.media[0].id,mediaPayload.mediaId);
    assert.equal(mediaObservation.clientMutationId,payload.clientMutationId);
    assert.equal(mediaObservation.growthStageId,"30000000-0000-4000-8000-000000000001");
    assert.equal(mediaObservation.growthStageCode,"ci-stage-active");

    const plantHealthUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`;
    const plantHealthPayload={
      clientMutationId:"80000000-0000-4000-8000-000000000001",
      sourceObservationId:first.json().data.id,
      severity:"moderate",affectedPlantPart:"leaf",
      symptomSummary:"Bercak cokelat pada daun bagian bawah",
      symptomDetails:"Gejala diamati pada beberapa daun; penyebab belum dipastikan.",
      firstObservedAt:"2026-12-09T03:00:00.000Z"
    };
    const viewerCaseDenied=await app.inject({
      method:"POST",url:plantHealthUrl,headers:{authorization:`Bearer ${viewerToken}`},payload:plantHealthPayload
    });
    assert.equal(viewerCaseDenied.statusCode,403);
    const plantHealthCreated=await app.inject({method:"POST",url:plantHealthUrl,headers,payload:plantHealthPayload});
    assert.equal(plantHealthCreated.statusCode,201);
    const plantHealthCaseId=plantHealthCreated.json().data.id as string;

    // A follow-up observation may reference only a completed care task from this exact cycle.
    outcomeEvaluationApp=buildApp(pool);
    const outcomeTask=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000001",taskType:"scouting",
        title:"Inspect recovery after treatment",assignedMembershipId:"10000000-0000-4000-8000-000000000116",sourceObservationId:first.json().data.id}
    });
    assert.equal(outcomeTask.statusCode,201);
    const outcomeTaskId=outcomeTask.json().data.id as string;
    const fieldWorkerHeaders={authorization:`Bearer ${roleTokens.field_worker}`};
    const outcomeTaskStarted=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/start`,headers:fieldWorkerHeaders
    });
    assert.equal(outcomeTaskStarted.statusCode,200);
    const outcomeTaskCompleted=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/complete`,
      headers:fieldWorkerHeaders,payload:{completionSummary:"Pemeriksaan lapangan selesai; tanaman siap dievaluasi ulang.",
        completionChecklist:["instruction_followed","crop_or_land_inspected","result_verified"]}
    });
    assert.equal(outcomeTaskCompleted.statusCode,200);

    // Storage failures must not leave unusable upload-intent rows behind.
    type StorageMode = "success" | "server_error" | "malformed" | "missing_token" | "timeout";
    let storageMode: StorageMode = "success";
    let storageSignRequests = 0;
    let storageViewSignRequests = 0;
    let storageConfirmRequests = 0;
    const fakeUploadedJpeg=Buffer.alloc(128);
    fakeUploadedJpeg[0]=0xff;
    fakeUploadedJpeg[1]=0xd8;
    fakeUploadedJpeg[2]=0xff;
    storageServer = createServer((request,response) => {
      if (request.url?.startsWith("/storage/v1/object/info/")) {
        storageConfirmRequests += 1;
        response.writeHead(200,{"content-type":"application/json"})
          .end(JSON.stringify({metadata:{size:128,mimetype:"image/jpeg"}}));
        return;
      }
      if (request.url?.startsWith("/storage/v1/object/tsrfarm-private-evidence/")) {
        storageConfirmRequests += 1;
        response.writeHead(200,{"content-type":"application/octet-stream"})
          .end(fakeUploadedJpeg);
        return;
      }
      if (request.url?.startsWith("/storage/v1/object/sign/")) {
        storageViewSignRequests += 1;
        response.writeHead(200,{"content-type":"application/json"})
          .end(JSON.stringify({signedURL:request.url.replace("/storage/v1","") + "?token=ci-view-token"}));
        return;
      }
      if (!request.url?.startsWith("/storage/v1/object/upload/sign/")) {
        response.writeHead(404).end();
        return;
      }
      storageSignRequests += 1;
      if (storageMode === "timeout") return;
      if (storageMode === "server_error") {
        response.writeHead(502,{"content-type":"application/json"}).end(JSON.stringify({message:"storage unavailable"}));
        return;
      }
      if (storageMode === "malformed") {
        response.writeHead(200,{"content-type":"application/json"}).end("{");
        return;
      }
      if (storageMode === "missing_token") {
        response.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({url:"/storage/v1/object/upload/sign/test"}));
        return;
      }
      response.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({token:"ci-upload-token"}));
    });
    await new Promise<void>(resolve => storageServer!.listen(0,"127.0.0.1",resolve));
    const storageAddress=storageServer.address();
    assert.ok(storageAddress && typeof storageAddress==="object");
    process.env.SUPABASE_URL=`http://127.0.0.1:${storageAddress.port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY="ci-supabase-service-role-key";
    const uploadIntentUrl=`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/upload-intents`;
    const uploadIntentPayload={contentType:"image/jpeg",sizeBytes:128,caption:"CI media intent"};
    const readUploadIntentCount=async()=>{
      const result=await tenantQuery(
        "SELECT count(*)::integer AS count FROM care_task_media_upload_intents WHERE tenant_id=$1 AND care_task_id=$2",
        [tenantId,outcomeTaskId]
      );
      return result.rows[0].count as number;
    };
    const readMediaAssetCount=async()=> {
      const result=await tenantQuery(
        "SELECT count(*)::integer AS count FROM care_task_media_assets WHERE tenant_id=$1 AND care_task_id=$2",
        [tenantId,outcomeTaskId]
      );
      return result.rows[0].count as number;
    };
    const uploadIntentCountBefore=await readUploadIntentCount();
    const unassignedStorageRequestsBefore=storageSignRequests;
    const unassignedUploadIntent=await outcomeEvaluationApp.inject({
      method:"POST",url:uploadIntentUrl,headers:unassignedFieldWorkerHeaders,payload:uploadIntentPayload
    });
    assert.equal(unassignedUploadIntent.statusCode,403,
      "a field worker not assigned to the Care Task cannot create an upload intent");
    assert.equal(unassignedUploadIntent.json().error.code,"TASK_NOT_ASSIGNED_TO_ACTOR");
    assert.equal(storageSignRequests,unassignedStorageRequestsBefore,
      "unassigned field-worker denial must happen before requesting a Storage token");
    assert.equal(await readUploadIntentCount(),uploadIntentCountBefore,
      "unassigned field-worker denial must not persist an upload intent");
    const viewerStorageRequestsBefore=storageSignRequests;
    const viewerUploadIntent=await outcomeEvaluationApp.inject({
      method:"POST",url:uploadIntentUrl,
      headers:{authorization:`Bearer ${roleTokens.viewer}`},payload:uploadIntentPayload
    });
    assert.equal(viewerUploadIntent.statusCode,403,
      "viewer must not receive upload-intent capability");
    assert.equal(storageSignRequests,viewerStorageRequestsBefore,
      "viewer denial must happen before requesting a Storage upload token");
    assert.equal(await readUploadIntentCount(),uploadIntentCountBefore,
      "viewer denial must not persist an upload intent");

    const fieldWorkerUploadIntent=await outcomeEvaluationApp.inject({
      method:"POST",url:uploadIntentUrl,headers:fieldWorkerHeaders,
      payload:{...uploadIntentPayload,caption:"CI assigned field-worker media intent"}
    });
    assert.equal(fieldWorkerUploadIntent.statusCode,201,
      "assigned field worker may create an upload intent for the assigned task");
    assert.equal(await readUploadIntentCount(),uploadIntentCountBefore+1,
      "authorized field worker creates exactly one upload intent");
    const assignedUploadIntentId=fieldWorkerUploadIntent.json().data.assetId as string;
    const unassignedConfirmStorageBefore=storageConfirmRequests;
    const unassignedConfirmIntent=await outcomeEvaluationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/${assignedUploadIntentId}/confirm`,
      headers:unassignedFieldWorkerHeaders
    });
    assert.equal(unassignedConfirmIntent.statusCode,403,
      "a field worker cannot confirm another worker's upload intent");
    assert.equal(unassignedConfirmIntent.json().error.code,"UPLOAD_INTENT_ACCESS_DENIED");
    assert.equal(storageConfirmRequests,unassignedConfirmStorageBefore,
      "unassigned confirmation denial must happen before Storage object inspection");
    assert.equal(await readUploadIntentCount(),uploadIntentCountBefore+1,
      "unassigned confirmation denial must not consume or mutate the upload intent");
    const mediaAssetsBeforeAssignedConfirm=await readMediaAssetCount();
    const assignedConfirmStorageBefore=storageConfirmRequests;
    const assignedConfirm=await outcomeEvaluationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/${assignedUploadIntentId}/confirm`,
      headers:fieldWorkerHeaders
    });
    assert.equal(assignedConfirm.statusCode,201,
      "the assigned field worker may confirm a valid uploaded JPEG");
    assert.equal(assignedConfirm.json().data.id,assignedUploadIntentId);
    assert.equal(await readMediaAssetCount(),mediaAssetsBeforeAssignedConfirm+1,
      "successful confirmation creates exactly one media asset");
    const confirmedIntentState=await tenantQuery(
      "SELECT consumed_at FROM care_task_media_upload_intents WHERE tenant_id=$1 AND id=$2",
      [tenantId,assignedUploadIntentId]
    );
    assert.ok(confirmedIntentState.rows[0].consumed_at,
      "successful confirmation consumes the upload intent");
    const confirmedAudit=await tenantQuery(
      "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task_media_asset' AND resource_id=$2::text AND action='care_task.evidence_uploaded'",
      [tenantId,assignedUploadIntentId]
    );
    assert.equal(confirmedAudit.rows[0].count,1,
      "successful confirmation writes exactly one evidence-upload audit event");
    const confirmStorageAfterSuccess=storageConfirmRequests;
    assert.equal(confirmStorageAfterSuccess,assignedConfirmStorageBefore+2,
      "confirmation validates Storage metadata and downloads the object exactly once");
    const unauthorizedConsumedReplay=await outcomeEvaluationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/${assignedUploadIntentId}/confirm`,
      headers:unassignedFieldWorkerHeaders
    });
    assert.equal(unauthorizedConsumedReplay.statusCode,403,
      "a different field worker cannot replay another worker's already-consumed upload intent");
    assert.equal(unauthorizedConsumedReplay.json().error.code,"UPLOAD_INTENT_ACCESS_DENIED");
    assert.equal(storageConfirmRequests,confirmStorageAfterSuccess,
      "unauthorized consumed-intent replay is rejected before contacting Storage");
    const savedStorageServiceKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    let replayConfirm: Awaited<ReturnType<typeof outcomeEvaluationApp.inject>>;
    try {
      replayConfirm=await outcomeEvaluationApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/${assignedUploadIntentId}/confirm`,
        headers:fieldWorkerHeaders
      });
    } finally {
      if(savedStorageServiceKey===undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY=savedStorageServiceKey;
    }
    assert.equal(replayConfirm.statusCode,200,
      "an exact retry of a consumed upload intent returns the canonical media asset");
    assert.equal(replayConfirm.json().replayed,true,
      "an exact retry is explicitly marked as a replay");
    assert.equal(replayConfirm.json().data.id,assignedUploadIntentId,
      "an exact retry returns the same canonical media asset");
    assert.equal(storageConfirmRequests,confirmStorageAfterSuccess,
      "replayed confirmation returns from the database without contacting Storage");
    assert.equal(await readMediaAssetCount(),mediaAssetsBeforeAssignedConfirm+1,
      "replayed confirmation cannot create a duplicate media asset");
    const replayAudit=await tenantQuery(
      "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task_media_asset' AND resource_id=$2::text AND action='care_task.evidence_uploaded'",
      [tenantId,assignedUploadIntentId]
    );
    assert.equal(replayAudit.rows[0].count,1,
      "replayed confirmation cannot create a duplicate success audit event");
    const uploadIntentCountAfterAuthorizedWorker=await readUploadIntentCount();
    for(const mode of ["server_error","malformed","missing_token","timeout"] as const){
      storageMode=mode;
      const failedIntent=await outcomeEvaluationApp.inject({
        method:"POST",url:uploadIntentUrl,headers,payload:uploadIntentPayload
      });
      assert.equal(failedIntent.statusCode,503,`Storage ${mode} must fail closed`);
      assert.equal(await readUploadIntentCount(),uploadIntentCountAfterAuthorizedWorker,
        `Storage ${mode} must not persist an upload intent`);
    }
    storageMode="success";
    const storageRequestsBeforeInsertFailure = storageSignRequests;
    const failedInsertIntent=await outcomeEvaluationApp.inject({
      method:"POST",url:uploadIntentUrl,headers,
      payload:{...uploadIntentPayload,caption:"CI_FORCE_MEDIA_INTENT_INSERT_FAILURE"}
    });
    assert.equal(storageSignRequests,storageRequestsBeforeInsertFailure+1,
      "Storage must issue the upload token before the database INSERT failure");
    assert.equal(failedInsertIntent.statusCode,500,
      "a PostgreSQL upload-intent INSERT failure must fail the request");
    assert.equal(failedInsertIntent.json().data?.uploadUrl,undefined,
      "a failed INSERT must never return an upload URL");
    assert.equal(JSON.stringify(failedInsertIntent.json()).includes("ci-upload-token"),false,
      "a failed INSERT response must not expose the Storage token");
    assert.equal(await readUploadIntentCount(),uploadIntentCountAfterAuthorizedWorker,
      "a failed PostgreSQL INSERT must not persist an upload intent");

    const validIntent=await outcomeEvaluationApp.inject({
      method:"POST",url:uploadIntentUrl,headers,payload:uploadIntentPayload
    });
    assert.equal(validIntent.statusCode,201);
    assert.ok(validIntent.json().data.uploadUrl.includes("ci-upload-token"));
    assert.equal(await readUploadIntentCount(),uploadIntentCountAfterAuthorizedWorker+1,
      "a valid Storage token is persisted as exactly one upload intent");

    // The owner-approved policy allows all six tenant roles to read private
    // Care Task media. Seed one immutable asset and verify each role receives
    // a short-lived signed URL without gaining upload or mutation privileges.
    const mediaAssetId="87000000-0000-4000-8000-000000000001";
    const mediaStoragePath=`tenants/${tenantId}/cycles/${cycleId}/care-tasks/${outcomeTaskId}/${mediaAssetId}.jpg`;
    await tenantQuery(
      `INSERT INTO care_task_media_assets
       (id,tenant_id,planting_cycle_id,care_task_id,storage_bucket,storage_path,
        content_type,size_bytes,caption,created_by_membership_id)
       VALUES ($1,$2,$3,$4,'tsrfarm-private-evidence',$5,'image/jpeg',128,
        'CI tenant-wide media read', '10000000-0000-4000-8000-000000000116')`,
      [mediaAssetId,tenantId,cycleId,outcomeTaskId,mediaStoragePath]
    );
    const mediaReadUrl=`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media`;
    const readMediaUploadAuditCount=async()=> {
      const result=await tenantQuery(
        "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task_media_asset' AND resource_id=$2::text AND action='care_task.evidence_uploaded'",
        [tenantId,mediaAssetId]
      );
      return result.rows[0].count as number;
    };
    const viewerConfirmAssetsBefore=await readMediaAssetCount();
    const viewerConfirmAuditBefore=await readMediaUploadAuditCount();
    const viewerConfirm=await outcomeEvaluationApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/media/${mediaAssetId}/confirm`,
      headers:{authorization:`Bearer ${roleTokens.viewer}`}
    });
    assert.equal(viewerConfirm.statusCode,403,
      "viewer may read Care Task media but cannot confirm uploaded evidence");
    assert.equal(await readMediaAssetCount(),viewerConfirmAssetsBefore,
      "viewer confirmation denial must not create or mutate a media asset");
    assert.equal(await readMediaUploadAuditCount(),viewerConfirmAuditBefore,
      "viewer confirmation denial must not create a successful evidence-upload audit event");
    const mediaReadsBefore=storageViewSignRequests;
    for (const [role,roleToken] of Object.entries(roleTokens)) {
      const roleRead=await outcomeEvaluationApp.inject({
        method:"GET",url:mediaReadUrl,headers:{authorization:`Bearer ${roleToken}`}
      });
      assert.equal(roleRead.statusCode,200,`${role} must be allowed to read tenant Care Task media`);
      assert.equal(roleRead.json().data.length,2,`${role} receives both task media assets`);
      assert.ok(roleRead.json().data.some((asset:{id:string})=>asset.id===mediaAssetId),
        `${role} receives the explicitly seeded tenant media asset`);
      assert.ok(roleRead.json().data.every((asset:{viewUrlExpiresInSeconds:number;viewUrl:string})=>
        asset.viewUrlExpiresInSeconds===300 && asset.viewUrl.includes("ci-view-token")),
        `${role} receives short-lived signed URLs for every task media asset`);
    }
    assert.equal(storageViewSignRequests-mediaReadsBefore,12,
      "each of six authorized roles receives signed URLs for both tenant-owned media assets");

    const crossTenantMediaReadsBefore=storageViewSignRequests;
    const crossTenantMediaRead=await outcomeEvaluationApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${betaTenantId}/care-tasks/${outcomeTaskId}/media`,
      headers
    });
    assert.equal(crossTenantMediaRead.statusCode,403,
      "a caller without membership in the requested tenant must be forbidden");
    assert.equal(storageViewSignRequests,crossTenantMediaReadsBefore,
      "cross-tenant denial must happen before any Storage signed URL is minted");

    const openOutcomeTask=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000002",taskType:"scouting",title:"Task not completed yet"}
    });
    assert.equal(openOutcomeTask.statusCode,201);
    const prematureOutcome=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:{clientMutationId:"82000000-0000-4000-8000-000000000003",observedAt:"2026-12-10T03:00:00.000Z",
        summary:"Premature follow-up",sourceCareTaskId:openOutcomeTask.json().data.id}
    });
    assert.equal(prematureOutcome.statusCode,409);
    assert.equal(prematureOutcome.json().error.code,"CARE_TASK_NOT_COMPLETED");

    const outcomeObservationPayload={clientMutationId:"82000000-0000-4000-8000-000000000004",
      observedAt:new Date(Date.now()+60_000).toISOString(),summary:"Follow-up after care task completion",sourceCareTaskId:outcomeTaskId,metrics:[{cropMetricId:"30000000-0000-4000-8000-000000000002",numericValue:21,unit:"cm"}]};
    const outcomeObservation=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:outcomeObservationPayload
    });
    assert.equal(outcomeObservation.statusCode,201);
    assert.equal(outcomeObservation.json().data.sourceCareTaskId,outcomeTaskId);
    const outcomeHistory=await outcomeEvaluationApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers
    });
    const outcomeObservationInHistory=outcomeHistory.json().data.find((item:{id:string})=>item.id===outcomeObservation.json().data.id);
    assert.equal(outcomeObservationInHistory.sourceCareTaskId,outcomeTaskId);
    assert.equal(outcomeObservationInHistory.growthStageId,"30000000-0000-4000-8000-000000000001");
    const outcomeObservationReplay=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
      payload:outcomeObservationPayload
    });
    assert.equal(outcomeObservationReplay.statusCode,200);
    assert.equal(outcomeObservationReplay.json().replayed,true);
    assert.equal(outcomeObservationReplay.json().data.sourceCareTaskId,outcomeTaskId);

    const outcomeEvaluationUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`;
    const evaluationPayload={clientMutationId:"83000000-0000-4000-8000-000000000001",
      followupObservationId:outcomeObservation.json().data.id,outcome:"favorable",
      summary:"Agronom menilai pertumbuhan tinggi tanaman membaik berdasarkan pengukuran tindak lanjut.",
      uncertaintyNotes:"Satu indikator kuantitatif; perlu pengamatan lanjutan untuk memastikan tren."};
    const workerEvaluationDenied=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:evaluationPayload});
    assert.equal(workerEvaluationDenied.statusCode,403);
    const viewerEvaluationDenied=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${viewerToken}`},payload:evaluationPayload});
    assert.equal(viewerEvaluationDenied.statusCode,403);
    const outcomeEvaluation=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:evaluationPayload});
    assert.equal(outcomeEvaluation.statusCode,201);
    assert.equal(outcomeEvaluation.json().data.outcome,"favorable");
    assert.equal(outcomeEvaluation.json().data.metricComparisons.length,1);

    // Outcome evaluation requires care_task:assess. Owner, admin and
    // agronomist may submit; farm_manager, field_worker and viewer may not.
    for (const role of ["owner", "admin"] as const) {
      const replay = await outcomeEvaluationApp.inject({
        method: "POST", url: outcomeEvaluationUrl,
        headers: { authorization: `Bearer ${roleTokens[role]}` }, payload: evaluationPayload
      });
      assert.equal(replay.statusCode, 200, `${role} must be allowed to read/replay outcome assessment`);
      assert.equal(replay.json().replayed, true);
      assert.equal(replay.json().data.id, outcomeEvaluation.json().data.id);
    }
    for (const role of ["farm_manager", "field_worker", "viewer"] as const) {
      const denied = await outcomeEvaluationApp.inject({
        method: "POST", url: outcomeEvaluationUrl,
        headers: { authorization: `Bearer ${roleTokens[role]}` },
        payload: { ...evaluationPayload, clientMutationId: `83000000-0000-4000-8000-${role === "farm_manager" ? "000000000003" : role === "field_worker" ? "000000000004" : "000000000005"}` }
      });
      assert.equal(denied.statusCode, 403, `${role} must not create outcome evaluations`);
    }
    for (const role of ["owner", "admin", "farm_manager", "agronomist", "field_worker", "viewer"] as const) {
      const history = await outcomeEvaluationApp.inject({
        method: "GET", url: outcomeEvaluationUrl,
        headers: { authorization: `Bearer ${roleTokens[role]}` }
      });
      assert.equal(history.statusCode, 200, `${role} must have care_task:read outcome history access`);
      assert.equal(history.json().data.length, 1);
      assert.equal(history.json().data[0].id, outcomeEvaluation.json().data.id);
    }
    const foreignOutcomeRead = await outcomeEvaluationApp.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignOutcomeRead.statusCode, 404);
    const foreignOutcomeWrite = await outcomeEvaluationApp.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { ...evaluationPayload, clientMutationId: "83000000-0000-4000-8000-000000000006" }
    });
    assert.equal(foreignOutcomeWrite.statusCode, 404);
    assert.equal(outcomeEvaluation.json().data.metricComparisons[0].change,"increased");
    assert.equal(Number(outcomeEvaluation.json().data.metricComparisons[0].delta),2.5);
    const evaluationReplay=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},payload:evaluationPayload});
    assert.equal(evaluationReplay.statusCode,200);
    assert.equal(evaluationReplay.json().replayed,true);
    assert.equal(evaluationReplay.json().data.id,outcomeEvaluation.json().data.id);
    const evaluationPayloadConflict=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...evaluationPayload,summary:"Changed summary with the same mutation key"}});
    assert.equal(evaluationPayloadConflict.statusCode,409);
    assert.equal(evaluationPayloadConflict.json().error.code,"IDEMPOTENCY_KEY_REUSED");
    const duplicateEvaluation=await outcomeEvaluationApp.inject({method:"POST",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{...evaluationPayload,clientMutationId:"83000000-0000-4000-8000-000000000002"}});
    assert.equal(duplicateEvaluation.statusCode,409);
    const evaluationHistory=await outcomeEvaluationApp.inject({method:"GET",url:outcomeEvaluationUrl,
      headers:{authorization:`Bearer ${roleTokens.field_worker}`}});
    assert.equal(evaluationHistory.statusCode,200);
    assert.equal(evaluationHistory.json().data.length,1);
    const outcomeEvaluationAudit=await tenantQuery(
      "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND action='care_task.outcome_evaluated' AND resource_id=$2",
      [tenantId,outcomeEvaluation.json().data.id]
    );
    assert.equal(outcomeEvaluationAudit.rows[0].count,1,
      "initial create and all retries/conflicts must leave exactly one outcome audit event");

    const plantHealthReplay=await app.inject({method:"POST",url:plantHealthUrl,headers,payload:plantHealthPayload});
    assert.equal(plantHealthReplay.statusCode,200);
    assert.equal(plantHealthReplay.json().replayed,true);
    const plantHealthConflict=await app.inject({
      method:"POST",url:plantHealthUrl,headers,payload:{...plantHealthPayload,symptomSummary:"Different case with reused key"}
    });
    assert.equal(plantHealthConflict.statusCode,409);

    const assessmentUrl=`${plantHealthUrl}/${plantHealthCaseId}/assessments`;
    const preliminaryAssessment=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{assessmentKind:"differential",diagnosisMethod:"ai_assisted",
        candidateCauses:[{category:"pathogen",label:"Possible fungal leaf spot",confidence:0.55}],
        evidenceSummary:"Image and field symptoms suggest a fungal cause; confirmation is pending.",
        confidence:0.55,uncertaintyNotes:"Needs expert review and possibly laboratory confirmation."}
    });
    assert.equal(preliminaryAssessment.statusCode,201);
    const unreviewedConfirmation=await app.inject({
      method:"POST",url:assessmentUrl,headers,payload:{assessmentKind:"confirmed",diagnosisMethod:"ai_assisted",
        candidateCauses:[{category:"pathogen",label:"Confirmed fungal disease"}],evidenceSummary:"Must be rejected."}
    });
    assert.equal(unreviewedConfirmation.statusCode,400);
    const expertAssessment=await app.inject({
      method:"POST",url:assessmentUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{assessmentKind:"confirmed",diagnosisMethod:"expert_review",
        candidateCauses:[{category:"pathogen",label:"Expert-reviewed candidate",confidence:0.9}],
        evidenceSummary:"Agronomist reviewed the supplied symptoms and evidence.",confidence:0.9}
    });
    assert.equal(expertAssessment.statusCode,201);
    assert.ok(expertAssessment.json().data.reviewed_at);
    const assessmentHistory=await app.inject({method:"GET",url:assessmentUrl,headers});
    assert.equal(assessmentHistory.statusCode,200);
    assert.equal(assessmentHistory.json().data.length,2);
    const caseHistory=await app.inject({method:"GET",url:plantHealthUrl,headers});
    assert.equal(caseHistory.statusCode,200);
    assert.ok(caseHistory.json().data.some((item:{id:string;status:string})=>item.id===plantHealthCaseId&&item.status==="triaged"));
    const crossTenantCase=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-health-cases`,headers
    });
    assert.equal(crossTenantCase.statusCode,404);

    const soilApp=buildApp(pool);
    const soilSamplesUrl=`/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`;
    const soilSamplePayload={
      clientMutationId:"81000000-0000-4000-8000-000000000001",sampleCode:"CI-SOIL-RICE-01",
      plantingCycleId:cycleId,sampledAt:"2026-12-09T02:00:00.000Z",sampleDepthCm:20,
      samplingMethod:"composite",sampleNotes:"Five-point composite sample."
    };
    const soilSampleDenied=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${viewerToken}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleDenied.statusCode,403);
    const soilSampleCreated=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleCreated.statusCode,201);
    const soilSampleId=soilSampleCreated.json().data.id as string;
    const soilSampleReplay=await soilApp.inject({
      method:"POST",url:soilSamplesUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},payload:soilSamplePayload
    });
    assert.equal(soilSampleReplay.statusCode,200);
    assert.equal(soilSampleReplay.json().replayed,true);
    const soilResultUrl=soilSamplesUrl+`/${soilSampleId}/results`;
    const soilResultDenied=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:{authorization:`Bearer ${roleTokens.field_worker}`},
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"Glass electrode"}
    });
    assert.equal(soilResultDenied.statusCode,403);
    const soilResult=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"Glass electrode",referenceMin:5.5,referenceMax:7}
    });
    assert.equal(soilResult.statusCode,201);
    assert.equal(Number(soilResult.json().data.numeric_value),6.2);
    const soilHistory=await soilApp.inject({method:"GET",url:soilResultUrl,headers});
    assert.equal(soilHistory.statusCode,200);
    assert.equal(soilHistory.json().data.length,1);

    const interpretationUrl=soilSamplesUrl+"/"+soilSampleId+"/interpretation-context";
    const interpretationDenied=await soilApp.inject({
      method:"GET",url:interpretationUrl,headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(interpretationDenied.statusCode,403);
    const interpretation=await soilApp.inject({
      method:"GET",url:interpretationUrl,headers:{authorization:`Bearer ${roleTokens.agronomist}`}
    });
    assert.equal(interpretation.statusCode,200);
    assert.equal(interpretation.json().data.measurements.length,1);
    assert.equal(interpretation.json().data.measurements[0].parameter_code,"ph_water");
    assert.ok(["crop_not_linked","soil_results_missing","no_current_approved_evidence","evidence_available"].includes(interpretation.json().data.interpretationStatus));
    assert.match(interpretation.json().data.decisionBoundary,/No nutrient deficiency/);

    // Lock actual endpoint behavior to the six-role permission contract:
    // every tenant role may read soil results, while only owner/admin/agronomist
    // may request the interpretation evidence context.
    for(const [role,roleToken] of Object.entries(roleTokens)){
      const roleHeaders={authorization:`Bearer ${roleToken}`};
      const resultRead=await soilApp.inject({method:"GET",url:soilResultUrl,headers:roleHeaders});
      assert.equal(resultRead.statusCode,200,`${role} must retain soil_health:read access`);
      const interpretationRead=await soilApp.inject({
        method:"GET",url:interpretationUrl,headers:roleHeaders
      });
      const canInterpret=["owner","admin","agronomist"].includes(role);
      assert.equal(interpretationRead.statusCode,canInterpret?200:403,
        `${role} soil_health:interpret route authorization mismatch`);
      if(!canInterpret)assert.equal(interpretationRead.json().error.code,"PERMISSION_DENIED");
    }

    const decisionSupportApp=buildApp(pool);
    try{
      const decisionSupportUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/decision-support-evidence`;
      for(const [role,roleToken] of Object.entries(roleTokens)){
        const response=await decisionSupportApp.inject({
          method:"GET",url:decisionSupportUrl,headers:{authorization:`Bearer ${roleToken}`}
        });
        const allowed=["owner","admin","agronomist"].includes(role);
        assert.equal(response.statusCode,allowed?200:403,
          `decision-support evidence permission mismatch for ${role}`);
        if(allowed){
          const data=response.json().data;
          assert.equal(data.cycle.id,cycleId);
          assert.ok(data.plantHealth.cases.some((item:{id:string})=>item.id===plantHealthCaseId));
          assert.ok(data.soil.samples.some((item:{id:string})=>item.id===soilSampleId));
          assert.equal(data.soil.analyzedSampleCount,1);
          assert.equal(data.decisionSupport.humanReviewRequired,true);
          assert.equal(data.decisionSupport.recommendationStatus,"not_generated");
          assert.equal(data.weather.status,"location_unavailable");
          assert.equal(data.guardrails.diagnosisIsNotInferred,true);
          assert.equal(data.guardrails.noAutomaticCareTaskCreation,true);
        }
      }
      const crossTenantEvidence=await decisionSupportApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/decision-support-evidence`,
        headers
      });
      assert.equal(crossTenantEvidence.statusCode,404);
    }finally{
      await decisionSupportApp.close();
    }

    const soilSampleList=await soilApp.inject({method:"GET",url:soilSamplesUrl,headers});
    assert.ok(soilSampleList.json().data.some((item:{id:string;sample_status:string})=>item.id===soilSampleId&&item.sample_status==="analyzed"));
    const soilCrossTenant=await soilApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples`,headers
    });
    assert.equal(soilCrossTenant.statusCode,404);

    // A foreign sample UUID must not become readable or writable by combining
    // it with an Alpha tenant/plot URL. Probe all sample-scoped handlers using
    // a real Beta-owned sample and verify the owning tenant remains unchanged.
    const betaSoilSample=await soilApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/soil-samples`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{
        clientMutationId:"81000000-0000-4000-8000-000000000099",
        sampleCode:"CI-BETA-SOIL-PRIVATE",
        plantingCycleId:betaCycleId,
        sampledAt:"2026-12-09T03:00:00.000Z",
        sampleDepthCm:20,
        samplingMethod:"composite"
      }
    });
    assert.equal(betaSoilSample.statusCode,201);
    const betaSoilSampleId=betaSoilSample.json().data.id as string;
    const mismatchedSampleUrls=[
      `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${betaSoilSampleId}/results`,
      `/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples/${betaSoilSampleId}/interpretation-context`,
      `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples/${betaSoilSampleId}/results`,
      `/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples/${betaSoilSampleId}/interpretation-context`
    ];
    for(const url of mismatchedSampleUrls){
      const response=await soilApp.inject({method:"GET",url,headers});
      assert.equal(response.statusCode,404,`Alpha must not read foreign sample through mismatched parent path: ${url}`);
    }
    const foreignResultWrite=await soilApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples/${betaSoilSampleId}/results`,
      headers:{authorization:`Bearer ${roleTokens.agronomist}`},
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.1,unit:"pH",analyticalMethod:"Glass electrode"}
    });
    assert.equal(foreignResultWrite.statusCode,404);
    const betaSampleAfterDenials=await soilApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/soil-samples/${betaSoilSampleId}/results`,
      headers:{authorization:`Bearer ${betaOwnerToken}`}
    });
    assert.equal(betaSampleAfterDenials.statusCode,200);
    assert.equal(betaSampleAfterDenials.json().data.length,0,
      "denied foreign result writes must not create measurements in the owning tenant");
    await soilApp.close();



    const replay = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers, payload
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, true);
    assert.equal(replay.json().data.id, first.json().data.id);

    const conflicting = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
      payload: { ...payload, summary: "Different payload" }
    });
    assert.equal(conflicting.statusCode, 409);
    assert.equal(conflicting.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    // A metric belonging to maize must not be attached to a rice cycle.
    // Rejection must leave no observation, metric row or observation audit event.
    const onlineCrossCropBefore = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    const onlineCrossCrop = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers,
      payload: {
        clientMutationId: "40000000-0000-4000-8000-000000000003",
        observedAt: "2026-12-09T03:30:00.000Z",
        summary: "Cross-crop metric must be rejected",
        metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000003", numericValue: 12, unit: "cm" }]
      }
    });
    assert.equal(onlineCrossCrop.statusCode, 400);
    assert.equal(onlineCrossCrop.json().error.code, "INVALID_CROP_METRIC");
    const onlineCrossCropAfter = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    assert.deepEqual(onlineCrossCropAfter.rows[0], onlineCrossCropBefore.rows[0],
      "cross-crop online observation rejection must not persist observation, metrics or audit rows");

    const syncDevice = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices`, headers,
      payload: {
        deviceCode: "CI-CULTIVATION-SYNC-DEVICE",
        displayName: "CI Cultivation Sync Device",
        deviceType: "shared_mobile",
        assignedMembershipId: "10000000-0000-4000-8000-000000000111"
      }
    });
    assert.equal(syncDevice.statusCode, 201);
    const syncDeviceId = syncDevice.json().data.deviceId as string;
    const syncActivation = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/devices/${syncDeviceId}/activate`, headers,
      payload: { enrollmentCode: syncDevice.json().data.enrollmentCode }
    });
    assert.equal(syncActivation.statusCode, 200);
    const syncCredential = syncActivation.json().data.credential as string;
    const syncHeaders = { ...headers, "x-device-credential": syncCredential };

    const syncPayload = {
      operations: [{
        operationId: "60000000-0000-4000-8000-000000000001",
        type: "observation.create",
        payload: {
          cycleId, observedAt: "2026-12-09T04:00:00.000Z", summary: "Offline sync observation",
          sourceCareTaskId: outcomeTaskId, growthStageId: "30000000-0000-4000-8000-000000000001",
          metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 21, unit: "cm" }]
        }
      }]
    };
    const syncFirst = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders, payload: syncPayload
    });
    assert.equal(syncFirst.statusCode, 200);
    assert.equal(syncFirst.json().data.counts.accepted, 1);
    const syncedOutcomeId=syncFirst.json().data.results[0].resourceId as string;
    const syncedOutcome=await tenantQuery(
      "SELECT source_care_task_id,crop_id,growth_stage_id FROM observations WHERE tenant_id=$1 AND id=$2",
      [tenantId,syncedOutcomeId]
    );
    assert.equal(syncedOutcome.rows[0]?.crop_id,cropId);
    assert.equal(syncedOutcome.rows[0]?.growth_stage_id,"30000000-0000-4000-8000-000000000001");
    assert.equal(syncedOutcome.rows[0]?.source_care_task_id,outcomeTaskId,
      "offline sync must persist the same completed care-task provenance as online observations");
    const offlinePrematureOutcome=await outcomeEvaluationApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/sync/batches`,headers:syncHeaders,
      payload:{operations:[{operationId:"60000000-0000-4000-8000-000000000005",type:"observation.create",
        payload:{cycleId,observedAt:"2026-12-09T04:10:00.000Z",summary:"Offline premature follow-up",
          sourceCareTaskId:openOutcomeTask.json().data.id}}]}
    });
    assert.equal(offlinePrematureOutcome.statusCode,200);
    assert.equal(offlinePrematureOutcome.json().data.counts.rejected,1);
    assert.equal(offlinePrematureOutcome.json().data.results[0].code,"CARE_TASK_NOT_COMPLETED");

    await outcomeEvaluationApp.close();
    outcomeEvaluationApp=undefined;
    const syncReplay = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders, payload: syncPayload
    });
    assert.equal(syncReplay.statusCode, 200);
    assert.equal(syncReplay.json().data.results[0].replayed, true);
    const offlineWrongUnit = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { operations: [{
        operationId: "60000000-0000-4000-8000-000000000004",
        type: "observation.create",
        payload: {
          cycleId, observedAt: "2026-12-09T04:15:00.000Z", summary: "Offline metric with wrong unit",
          metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000002", numericValue: 21, unit: "inch" }]
        }
      }] }
    });
    assert.equal(offlineWrongUnit.statusCode, 200);
    assert.equal(offlineWrongUnit.json().data.counts.rejected, 1);
    assert.equal(offlineWrongUnit.json().data.results[0].code, "METRIC_UNIT_MISMATCH");
    const syncConflict = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { ...syncPayload, operations: [{ ...syncPayload.operations[0], payload: { ...syncPayload.operations[0].payload, summary: "Changed offline payload" } }] }
    });
    assert.equal(syncConflict.json().data.counts.conflict, 1);
    // Offline sync must enforce the same crop-metric ownership rule and
    // roll back domain writes to the operation savepoint before recording rejection.
    const offlineCrossCropBefore = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    const offlineCrossCrop = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/sync/batches`,
      headers: syncHeaders,
      payload: {
        operations: [{
          operationId: "60000000-0000-4000-8000-000000000003",
          type: "observation.create",
          payload: {
            cycleId,
            observedAt: "2026-12-09T04:30:00.000Z",
            summary: "Offline cross-crop metric must be rejected",
            metrics: [{ cropMetricId: "30000000-0000-4000-8000-000000000003", numericValue: 13, unit: "cm" }]
          }
        }]
      }
    });
    assert.equal(offlineCrossCrop.statusCode, 200);
    assert.equal(offlineCrossCrop.json().data.counts.rejected, 1);
    assert.equal(offlineCrossCrop.json().data.results[0].code, "INVALID_CROP_METRIC");
    const offlineCrossCropAfter = await tenantQuery(
      `SELECT
        (SELECT count(*)::int FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
        (SELECT count(*)::int FROM observation_metrics om JOIN observations o ON o.id=om.observation_id AND o.tenant_id=om.tenant_id WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2) AS metrics,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND resource_type='observation') AS audits`,
      [tenantId, cycleId]
    );
    assert.deepEqual(offlineCrossCropAfter.rows[0], offlineCrossCropBefore.rows[0],
      "cross-crop offline sync rejection must not persist observation, metrics or audit rows");

    const pulled = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=0&limit=200`, headers: syncHeaders
    });
    assert.equal(pulled.statusCode, 200);
    assert.ok(pulled.json().data.length >= 5);
    assert.ok(pulled.json().data.some((change: {entityType:string}) => change.entityType === "observation"));

    const bootstrap = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/bootstrap`, headers: syncHeaders
    });
    assert.equal(bootstrap.statusCode, 201);
    const bootstrapData = bootstrap.json().data as {sessionId:string;cursorWatermark:string;itemCount:number};
    assert.ok(bootstrapData.sessionId);
    assert.ok(bootstrapData.itemCount >= 6);
    const snapshotPage = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/bootstrap/${bootstrapData.sessionId}/items?after=0&limit=200`, headers: syncHeaders
    });
    assert.equal(snapshotPage.statusCode, 200);
    assert.equal(snapshotPage.json().data.length, bootstrapData.itemCount);
    const snapshotTypes = new Set(snapshotPage.json().data.map((item:{entityType:string})=>item.entityType));
    assert.ok(snapshotTypes.has("farm"));
    assert.ok(snapshotTypes.has("plot"));
    assert.ok(snapshotTypes.has("planting_cycle"));
    assert.ok(snapshotTypes.has("planting_cycle_event"));
    assert.ok(snapshotTypes.has("observation"));
    assert.ok(snapshotTypes.has("observation_metric"));
    const postSnapshot = await app.inject({
      method: "POST", url: `/api/v1/tenants/${tenantId}/sync/batches`, headers: syncHeaders,
      payload: { ...syncPayload, operations: [{ ...syncPayload.operations[0], operationId: "60000000-0000-4000-8000-000000000002", payload: { ...syncPayload.operations[0].payload, summary: "Created after bootstrap watermark" } }] }
    });
    assert.equal(postSnapshot.statusCode, 200);
    const delta = await app.inject({
      method: "GET", url: `/api/v1/tenants/${tenantId}/sync/changes?after=${bootstrapData.cursorWatermark}&limit=200`, headers: syncHeaders
    });
    assert.equal(delta.statusCode, 200);
    assert.ok(delta.json().data.some((change:{entityType:string})=>change.entityType==="observation"));

    const timelineCursorApp=buildApp(pool);
    try {
      const sameObservedAt=new Date(Date.now()+3_600_000).toISOString();
      for(const mutationId of ["84000000-0000-4000-8000-000000000001","84000000-0000-4000-8000-000000000002"]){
        const createdObservation=await timelineCursorApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,headers,
          payload:{clientMutationId:mutationId,observedAt:sameObservedAt,summary:"Same-timestamp cursor fixture"}
        });
        assert.equal(createdObservation.statusCode,201);
        assert.equal(createdObservation.json().data.growthStageId,"30000000-0000-4000-8000-000000000001");
      }
      const firstPage=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=1`,headers
      });
      assert.equal(firstPage.statusCode,200);
      assert.equal(firstPage.json().data.timeline.length,1);
      assert.equal(firstPage.json().data.pagination.hasMore,true);
      assert.ok(firstPage.json().data.pagination.nextBeforeId);
      const cursor=firstPage.json().data.pagination;
      const secondPage=await timelineCursorApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=1&before=${encodeURIComponent(cursor.nextBefore)}&beforeId=${cursor.nextBeforeId}`,
        headers
      });
      assert.equal(secondPage.statusCode,200);
      assert.equal(secondPage.json().data.timeline.length,1);
      assert.notEqual(secondPage.json().data.timeline[0].id,firstPage.json().data.timeline[0].id,
        "composite cursor must not repeat records with identical timestamps");
      const fullPage=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?limit=250`,headers
      });
      assert.equal(fullPage.statusCode,200);
      assert.equal(fullPage.json().data.pagination.hasMore,false,
        "hasMore must be false when the bounded result contains no extra row");
      const incompleteCursor=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-timeline?before=${encodeURIComponent(cursor.nextBefore)}`,headers
      });
      assert.equal(incompleteCursor.statusCode,400);
      assert.equal(incompleteCursor.json().error.code,"INVALID_TIMELINE_CURSOR");
      const intelligenceAfterSnapshots=await timelineCursorApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=50`,headers
      });
      assert.equal(intelligenceAfterSnapshots.statusCode,200);
      const heightTrend=intelligenceAfterSnapshots.json().data.metricTrends.find((metric:{metricCode:string})=>metric.metricCode==="ci-plant-height");
      assert.ok(heightTrend);
      assert.ok(heightTrend.points.some((point:{growthStageId:string|null})=>point.growthStageId==="30000000-0000-4000-8000-000000000001"));
      assert.equal(heightTrend.assessment.status,"observe_only",
        "without an approved interpretation, stage-aware metric history must remain neutral");
    } finally {
      await timelineCursorApp.close();
    }

    const lifecycleCloseApp=buildApp(pool);
    try {
      const events = await lifecycleCloseApp.inject({
        method: "GET", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/events`, headers
      });
      assert.equal(events.statusCode, 200);
      // Four successful cycle:write role-matrix calls each append a lifecycle event.
      assert.equal(events.json().data.length, 7);

      const harvest = await lifecycleCloseApp.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`, headers,
        payload: { status: "harvested" }
      });
      assert.equal(harvest.statusCode, 200);
      const onlineAfterClosure = await lifecycleCloseApp.inject({
        method: "POST", url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`, headers,
        payload: { ...payload, clientMutationId: "40000000-0000-4000-8000-000000000002", summary: "Must be rejected after harvest" }
      });
      assert.equal(onlineAfterClosure.statusCode, 409);
      assert.equal(onlineAfterClosure.json().error.code, "CYCLE_NOT_ACTIVE");
    } finally {
      await lifecycleCloseApp.close();
    }
  } finally {
    if(outcomeEvaluationApp) await outcomeEvaluationApp.close();
    await app.close();
    await pool.end();
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER; else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE; else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL; else process.env.AUTH_JWKS_URL = previous.jwks;
    if (previous.mediaBucket === undefined) delete process.env.TSRFARM_MEDIA_BUCKET; else process.env.TSRFARM_MEDIA_BUCKET = previous.mediaBucket;
    if (previous.supabaseUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.supabaseUrl;
    if (previous.supabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.supabaseKey;
    if (storageServer) await new Promise<void>((resolve, reject) => storageServer!.close(error => error ? reject(error) : resolve()));
    await new Promise<void>((resolve, reject) => jwksServer.close(error => error ? reject(error) : resolve()));
  }
});
