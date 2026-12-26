import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;
const adminUrl = process.env.DATABASE_URL;

test("plant health enforces role boundaries, tenant-scoped nested IDs, follow-up idempotency and atomic audit writes", {
  skip: !runtimeUrl || !adminUrl
}, async () => {
  assert.equal(process.env.NODE_ENV, "test", "failure injection is restricted to test mode");
  const databaseName = new URL(adminUrl!).pathname.split("/").filter(Boolean).at(-1) ?? "";
  assert.match(databaseName, /(?:^|_)(?:test|rehearsal)(?:_|$)/i,
    "failure injection requires a disposable test/rehearsal database");

  const issuer = "https://issuer-one.example.test";
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-plant-health-security-ci", alg: "ES256", use: "sig" });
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
    jwks: process.env.AUTH_JWKS_URL
  };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const tokenFor = (subject: string) => new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-plant-health-security-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject(subject)
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);

  const [ownerToken, adminToken, farmManagerToken, viewerToken, fieldWorkerToken, agronomistToken, betaOwnerToken] = await Promise.all([
    tokenFor("ci|alpha-owner"),
    tokenFor("ci|alpha-admin"),
    tokenFor("ci|alpha-farm-manager"),
    tokenFor("ci|alpha-viewer"),
    tokenFor("ci|alpha-field-worker"),
    tokenFor("ci|alpha-agronomist"),
    tokenFor("ci|beta-owner")
  ]);

  const tenantId = "10000000-0000-4000-8000-000000000001";
  const betaTenantId = "20000000-0000-4000-8000-000000000002";
  const plotId = "10000000-0000-4000-8000-000000000033";
  const betaPlotId = "20000000-0000-4000-8000-000000000033";
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1, application_name: "tsrfarm-plant-health-security-runtime-ci" });
  const adminPool = new Pool({ connectionString: adminUrl, max: 1, application_name: "tsrfarm-plant-health-security-admin-ci" });
  const app = buildApp(runtimePool);
  let auditTriggerInstalled = false;
  let actionAuditTriggerInstalled = false;

  const countsForCase = async (caseId: string) => adminPool.query(
    `SELECT
       (SELECT count(*)::int FROM tsrfarm.plant_health_cases WHERE tenant_id=$1 AND id=$2) AS cases,
       (SELECT count(*)::int FROM tsrfarm.plant_health_assessments WHERE tenant_id=$1 AND case_id=$2) AS assessments,
       (SELECT count(*)::int FROM tsrfarm.plant_health_followups WHERE tenant_id=$1 AND plant_health_case_id=$2) AS followups,
       (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND resource_type='plant_health_case' AND resource_id=$2::text) AS audits`,
    [tenantId, caseId]
  );

  const installActionAuditFailure = async (action: string) => {
    const safeAction = action.replaceAll("'", "''");
    await adminPool.query("DROP TRIGGER IF EXISTS ci_force_plant_health_action_audit_failure ON tsrfarm.audit_logs");
    await adminPool.query(`
      CREATE OR REPLACE FUNCTION tsrfarm.ci_force_plant_health_action_audit_failure_fn()
      RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,tsrfarm AS $ci$
      BEGIN
        IF NEW.action = TG_ARGV[0] THEN
          RAISE EXCEPTION 'CI forced plant health action audit failure';
        END IF;
        RETURN NEW;
      END;
      $ci$;
    `);
    await adminPool.query(`
      CREATE TRIGGER ci_force_plant_health_action_audit_failure
      BEFORE INSERT ON tsrfarm.audit_logs
      FOR EACH ROW EXECUTE FUNCTION tsrfarm.ci_force_plant_health_action_audit_failure_fn('${safeAction}')
    `);
    actionAuditTriggerInstalled = true;
  };
  const removeActionAuditFailure = async () => {
    await adminPool.query("DROP TRIGGER IF EXISTS ci_force_plant_health_action_audit_failure ON tsrfarm.audit_logs");
    await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_plant_health_action_audit_failure_fn()");
    actionAuditTriggerInstalled = false;
  };

  const followupPayload = (mutationId: string, observationMutationId: string, observedAt: string) => ({
    clientMutationId: mutationId,
    observation: {
      clientMutationId: observationMutationId,
      observedAt,
      summary: "Follow-up field observation after symptom monitoring",
      notes: "CI evidence observation"
    },
    outcome: "improved" as const,
    severityAfter: "low" as const,
    symptomSummary: "Leaf spotting reduced compared with the initial observation",
    notes: "CI follow-up record"
  });

  try {
    const crop = await adminPool.query("SELECT id FROM tsrfarm.crops WHERE code='rice'");
    assert.ok(crop.rows[0]?.id, "rice crop fixture must be seeded");

    const alphaCycle = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { cropId: crop.rows[0].id, name: "CI Plant Health Alpha Cycle", plantedOn: "2026-12-01" }
    });
    assert.equal(alphaCycle.statusCode, 201, alphaCycle.body);
    const cycleId = alphaCycle.json().data.id as string;

    const betaCycle = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { cropId: crop.rows[0].id, name: "CI Plant Health Beta Cycle", plantedOn: "2026-12-01" }
    });
    assert.equal(betaCycle.statusCode, 201, betaCycle.body);
    const betaCycleId = betaCycle.json().data.id as string;

    const activatedCycle = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { status: "active" }
    });
    assert.equal(activatedCycle.statusCode, 200, activatedCycle.body);

    const sourceObservation = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientMutationId: "85000000-0000-4000-8000-000000000001",
        observedAt: "2026-12-26T03:00:00.000Z",
        summary: "Initial CI observation for plant health case"
      }
    });
    assert.equal(sourceObservation.statusCode, 201, sourceObservation.body);
    const sourceObservationId = sourceObservation.json().data.id as string;

    const casesUrl = `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`;
    const casePayload = {
      clientMutationId: "85000000-0000-4000-8000-000000000002",
      sourceObservationId,
      severity: "moderate" as const,
      affectedPlantPart: "leaf" as const,
      symptomSummary: "CI brown spotting on lower leaves",
      symptomDetails: "A bounded test fixture; no diagnosis is implied.",
      firstObservedAt: "2026-12-26T03:00:00.000Z"
    };

    const beforeViewerDenied = await adminPool.query(
      "SELECT count(*)::int AS cases, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND action='plant_health_case.created') AS audits FROM tsrfarm.plant_health_cases WHERE tenant_id=$1",
      [tenantId]
    );
    const viewerDenied = await app.inject({
      method: "POST", url: casesUrl,
      headers: { authorization: `Bearer ${viewerToken}` }, payload: { ...casePayload, clientMutationId: "85000000-0000-4000-8000-000000000003" }
    });
    assert.equal(viewerDenied.statusCode, 403);
    const afterViewerDenied = await adminPool.query(
      "SELECT count(*)::int AS cases, (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND action='plant_health_case.created') AS audits FROM tsrfarm.plant_health_cases WHERE tenant_id=$1",
      [tenantId]
    );
    assert.deepEqual(afterViewerDenied.rows[0], beforeViewerDenied.rows[0],
      "viewer denial must not create a case or audit event");

    await installActionAuditFailure("plant_health_case.created");
    const failedCaseCreate = await app.inject({
      method: "POST", url: casesUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: { ...casePayload, clientMutationId: "85000000-0000-4000-8000-000000000017" }
    });
    assert.equal(failedCaseCreate.statusCode, 500);
    await removeActionAuditFailure();
    const failedCaseEvidence = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.plant_health_cases
           WHERE tenant_id=$1 AND client_mutation_id='85000000-0000-4000-8000-000000000017') AS cases,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
           WHERE tenant_id=$1 AND action='plant_health_case.created'
             AND resource_id IN (SELECT id::text FROM tsrfarm.plant_health_cases
               WHERE tenant_id=$1 AND client_mutation_id='85000000-0000-4000-8000-000000000017')) AS audits`,
      [tenantId]
    );
    assert.deepEqual(failedCaseEvidence.rows[0], { cases: 0, audits: 0 },
      "failed case-created audit must roll back the case row");

    const createdCase = await app.inject({
      method: "POST", url: casesUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` }, payload: casePayload
    });
    assert.equal(createdCase.statusCode, 201, createdCase.body);
    const caseId = createdCase.json().data.id as string;

    // Verify the create route's complete role matrix. Authorized roles may
    // replay the exact request; viewer must be rejected before any DB effect.
    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken]
    ] as const) {
      const replay = await app.inject({
        method: "POST", url: casesUrl,
        headers: { authorization: `Bearer ${token}` }, payload: casePayload
      });
      assert.equal(replay.statusCode, 200, `plant-health case write replay must be allowed for ${role}`);
      assert.equal(replay.json().replayed, true);
      assert.equal(replay.json().data.id, caseId);
    }
    const caseReadRoles = [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const;
    for (const [role, token] of caseReadRoles) {
      const response = await app.inject({
        method: "GET", url: casesUrl, headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `plant-health case read must be allowed for ${role}`);
      assert.ok(response.json().data.some((row: { id: string }) => row.id === caseId));
    }
    const deniedForeignCaseList = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(deniedForeignCaseList.statusCode, 200);
    assert.deepEqual(deniedForeignCaseList.json().data, [],
      "Beta tenant case list must not disclose Alpha cases");

    const foreignSourceObservation = await app.inject({
      method: "POST", url: casesUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: { ...casePayload, clientMutationId: "85000000-0000-4000-8000-000000000004", sourceObservationId: "20000000-0000-4000-8000-000000000099" }
    });
    assert.equal(foreignSourceObservation.statusCode, 400);
    assert.equal(foreignSourceObservation.json().error.code, "INVALID_SOURCE_OBSERVATION");

    const assessmentUrl = `${casesUrl}/${caseId}/assessments`;

    const foreignAssessmentPost = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${caseId}/assessments`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: {
        assessmentKind: "differential", diagnosisMethod: "manual",
        candidateCauses: [{ category: "unknown", label: "Cross-tenant assessment probe" }],
        evidenceSummary: "Must not attach to another tenant's case."
      }
    });
    assert.equal(foreignAssessmentPost.statusCode, 404);
    assert.equal(foreignAssessmentPost.json().error.code, "RESOURCE_NOT_FOUND");
    const expertAssessmentPayload = {
      assessmentKind: "confirmed" as const,
      diagnosisMethod: "expert_review" as const,
      candidateCauses: [{ category: "pathogen", label: "CI reviewed pathogen candidate", confidence: 0.9 }],
      evidenceSummary: "Expert review is recorded as evidence, not as an AI-generated fact.",
      confidence: 0.9
    };

    const assessmentReadRoles = [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const;
    for (const [role, token] of assessmentReadRoles) {
      const response = await app.inject({
        method: "GET", url: assessmentUrl, headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `assessment read must be allowed for ${role}`);
      assert.deepEqual(response.json().data, []);
    }
    const beforeExpertDenied = await countsForCase(caseId);
    const fieldWorkerExpertDenied = await app.inject({
      method: "POST", url: assessmentUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` }, payload: expertAssessmentPayload
    });
    assert.equal(fieldWorkerExpertDenied.statusCode, 403);
    const afterExpertDenied = await countsForCase(caseId);
    assert.deepEqual(afterExpertDenied.rows[0], beforeExpertDenied.rows[0],
      "field worker expert-review denial must not append assessment or audit");

    const beforeAssessmentAuditFailure = await countsForCase(caseId);
    await installActionAuditFailure("plant_health_case.assessment_added");
    const failedAssessment = await app.inject({
      method: "POST", url: assessmentUrl,
      headers: { authorization: `Bearer ${agronomistToken}` }, payload: expertAssessmentPayload
    });
    assert.equal(failedAssessment.statusCode, 500);
    await removeActionAuditFailure();
    const afterAssessmentAuditFailure = await countsForCase(caseId);
    assert.deepEqual(afterAssessmentAuditFailure.rows[0], beforeAssessmentAuditFailure.rows[0],
      "failed assessment audit must roll back the assessment and case transition");

    const expertAssessment = await app.inject({
      method: "POST", url: assessmentUrl,
      headers: { authorization: `Bearer ${agronomistToken}` }, payload: expertAssessmentPayload
    });
    assert.equal(expertAssessment.statusCode, 201, expertAssessment.body);
    assert.equal(expertAssessment.json().data.diagnosis_method, "expert_review");
    assert.ok(expertAssessment.json().data.reviewed_at);

    for (const [role, token] of [["owner", ownerToken], ["admin", adminToken]] as const) {
      const response = await app.inject({
        method: "POST", url: assessmentUrl,
        headers: { authorization: `Bearer ${token}` },
        payload: { ...expertAssessmentPayload, evidenceSummary: `Authorized expert review by ${role}` }
      });
      assert.equal(response.statusCode, 201, `expert assessment must be allowed for ${role}`);
    }
    for (const [role, token] of [["farm_manager", farmManagerToken], ["viewer", viewerToken]] as const) {
      const response = await app.inject({
        method: "POST", url: assessmentUrl,
        headers: { authorization: `Bearer ${token}` }, payload: expertAssessmentPayload
      });
      assert.equal(response.statusCode, 403, `expert assessment must be denied for ${role}`);
    }
    const assessmentReadAfterReview = await app.inject({
      method: "GET", url: assessmentUrl, headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(assessmentReadAfterReview.statusCode, 200);
    assert.equal(assessmentReadAfterReview.json().data.length, 3);

    // The non-expert branch requires plant_health:write rather than
    // plant_health:assess. Farm managers and field workers can record
    // differential/manual observations; viewers cannot.
    for (const [role, token] of [["farm_manager", farmManagerToken], ["field_worker", fieldWorkerToken]] as const) {
      const response = await app.inject({
        method: "POST", url: assessmentUrl,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          assessmentKind: "differential",
          diagnosisMethod: "manual",
          candidateCauses: [{ category: "unknown", label: `Pending review by ${role}` }],
          evidenceSummary: "Field evidence recorded without asserting a confirmed diagnosis."
        }
      });
      assert.equal(response.statusCode, 201, `manual differential assessment must be allowed for ${role}`);
    }
    const viewerManualAssessment = await app.inject({
      method: "POST", url: assessmentUrl,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: {
        assessmentKind: "differential", diagnosisMethod: "manual",
        candidateCauses: [{ category: "unknown", label: "Viewer denied" }],
        evidenceSummary: "Viewer cannot submit assessment."
      }
    });
    assert.equal(viewerManualAssessment.statusCode, 403);

    const followupsUrl = `${casesUrl}/${caseId}/followups`;

    const foreignFollowupPost = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${caseId}/followups`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: followupPayload(
        "85000000-0000-4000-8000-000000000015",
        "85000000-0000-4000-8000-000000000016",
        "2026-12-26T04:30:00.000Z"
      )
    });
    assert.equal(foreignFollowupPost.statusCode, 404);
    assert.equal(foreignFollowupPost.json().error.code, "RESOURCE_NOT_FOUND");
    const acceptedFollowupPayload = followupPayload(
      "85000000-0000-4000-8000-000000000005",
      "85000000-0000-4000-8000-000000000006",
      "2026-12-26T05:00:00.000Z"
    );
    const acceptedFollowup = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` }, payload: acceptedFollowupPayload
    });
    assert.equal(acceptedFollowup.statusCode, 201, acceptedFollowup.body);
    const followupId = acceptedFollowup.json().data.id as string;

    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken]
    ] as const) {
      const replay = await app.inject({
        method: "POST", url: followupsUrl,
        headers: { authorization: `Bearer ${token}` }, payload: acceptedFollowupPayload
      });
      assert.equal(replay.statusCode, 200, `follow-up write replay must be allowed for ${role}`);
      assert.equal(replay.json().replayed, true);
      assert.equal(replay.json().data.id, followupId);
    }
    const viewerFollowupDenied = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: followupPayload(
        "85000000-0000-4000-8000-000000000011",
        "85000000-0000-4000-8000-000000000012",
        "2026-12-26T05:30:00.000Z"
      )
    });
    assert.equal(viewerFollowupDenied.statusCode, 403);
    for (const [role, token] of [
      ["owner", ownerToken], ["admin", adminToken], ["farm_manager", farmManagerToken],
      ["agronomist", agronomistToken], ["field_worker", fieldWorkerToken], ["viewer", viewerToken]
    ] as const) {
      const response = await app.inject({
        method: "GET", url: followupsUrl, headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(response.statusCode, 200, `follow-up read must be allowed for ${role}`);
      assert.equal(response.json().data.length, 1);
      assert.equal(response.json().data[0].id, followupId);
    }

    const replayedFollowup = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` }, payload: acceptedFollowupPayload
    });
    assert.equal(replayedFollowup.statusCode, 200);
    assert.equal(replayedFollowup.json().replayed, true);
    assert.equal(replayedFollowup.json().data.id, followupId);

    const conflictingFollowup = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: { ...acceptedFollowupPayload, notes: "Different payload must conflict" }
    });
    assert.equal(conflictingFollowup.statusCode, 409);
    assert.equal(conflictingFollowup.json().error.code, "IDEMPOTENCY_KEY_REUSED");

    const foreignNestedCase = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${caseId}/followups`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignNestedCase.statusCode, 404);
    assert.equal(foreignNestedCase.json().error.code, "RESOURCE_NOT_FOUND");

    const beforeAuditFailure = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
         (SELECT count(*)::int FROM tsrfarm.plant_health_followups WHERE tenant_id=$1 AND plant_health_case_id=$3) AS followups,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND action='plant_health_followup.created') AS followup_audits`,
      [tenantId, cycleId, caseId]
    );
    await adminPool.query(`
      CREATE SEQUENCE tsrfarm.ci_plant_health_audit_failure_hits START WITH 1;
      CREATE OR REPLACE FUNCTION tsrfarm.ci_force_plant_health_followup_audit_failure_fn()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,tsrfarm AS $ci$
      BEGIN
        IF NEW.action='plant_health_followup.created' THEN
          PERFORM nextval('tsrfarm.ci_plant_health_audit_failure_hits');
          RAISE EXCEPTION 'CI forced plant health follow-up audit failure';
        END IF;
        RETURN NEW;
      END;
      $ci$;
    `);
    await adminPool.query(`
      CREATE TRIGGER ci_force_plant_health_followup_audit_failure
      BEFORE INSERT ON tsrfarm.audit_logs
      FOR EACH ROW EXECUTE FUNCTION tsrfarm.ci_force_plant_health_followup_audit_failure_fn()
    `);
    auditTriggerInstalled = true;

    const failedFollowup = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: followupPayload(
        "85000000-0000-4000-8000-000000000007",
        "85000000-0000-4000-8000-000000000008",
        "2026-12-26T06:00:00.000Z"
      )
    });
    assert.equal(failedFollowup.statusCode, 500);

    await adminPool.query("DROP TRIGGER IF EXISTS ci_force_plant_health_followup_audit_failure ON tsrfarm.audit_logs");
    const triggerHits = await adminPool.query("SELECT last_value,is_called FROM tsrfarm.ci_plant_health_audit_failure_hits");
    assert.equal(triggerHits.rows[0]?.is_called, true, "audit failure trigger must be reached by the attempted follow-up write");
    assert.equal(Number(triggerHits.rows[0]?.last_value), 1);
    await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_plant_health_followup_audit_failure_fn()");
    await adminPool.query("DROP SEQUENCE IF EXISTS tsrfarm.ci_plant_health_audit_failure_hits");
    auditTriggerInstalled = false;
    const afterAuditFailure = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tsrfarm.observations WHERE tenant_id=$1 AND planting_cycle_id=$2) AS observations,
         (SELECT count(*)::int FROM tsrfarm.plant_health_followups WHERE tenant_id=$1 AND plant_health_case_id=$3) AS followups,
         (SELECT count(*)::int FROM tsrfarm.audit_logs WHERE tenant_id=$1 AND action='plant_health_followup.created') AS followup_audits`,
      [tenantId, cycleId, caseId]
    );
    assert.deepEqual(afterAuditFailure.rows[0], beforeAuditFailure.rows[0],
      "failed follow-up audit must roll back both follow-up and its newly-created observation");



    // Positive terminal-transition probes for both privileged administrator roles.
    for (const [role, token, mutationId] of [
      ["owner", ownerToken, "85000000-0000-4000-8000-000000000013"],
      ["admin", adminToken, "85000000-0000-4000-8000-000000000014"]
    ] as const) {
      const roleCase = await app.inject({
        method: "POST", url: casesUrl,
        headers: { authorization: `Bearer ${token}` },
        payload: { ...casePayload, clientMutationId: mutationId, symptomSummary: `Independent resolution case by ${role}` }
      });
      assert.equal(roleCase.statusCode, 201, `case fixture must be creatable by ${role}`);
      const roleCaseId = roleCase.json().data.id as string;
      const resolution = await app.inject({
        method: "PATCH", url: `${casesUrl}/${roleCaseId}/status`,
        headers: { authorization: `Bearer ${token}` },
        payload: { status: "resolved", resolutionSummary: `Resolved under ${role} authority.` }
      });
      assert.equal(resolution.statusCode, 200, `case resolution must be allowed for ${role}`);
      assert.equal(resolution.json().data.status, "resolved");
    }

    const foreignStatusPatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${caseId}/status`,
      headers: { authorization: `Bearer ${betaOwnerToken}` },
      payload: { status: "resolved", resolutionSummary: "Cross-tenant resolution must fail" }
    });
    assert.equal(foreignStatusPatch.statusCode, 404);
    assert.equal(foreignStatusPatch.json().error.code, "RESOURCE_NOT_FOUND");
    const beforeStatusAuditFailure = await adminPool.query(
      `SELECT case_status,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
           WHERE tenant_id=$1 AND resource_type='plant_health_case'
             AND resource_id=$2::text AND action='plant_health_case.status_changed') AS audits
       FROM tsrfarm.plant_health_cases WHERE tenant_id=$1 AND id=$3`,
      [tenantId, caseId, caseId]
    );
    await installActionAuditFailure("plant_health_case.status_changed");
    const failedStatusUpdate = await app.inject({
      method: "PATCH", url: `${casesUrl}/${caseId}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { status: "monitoring" }
    });
    assert.equal(failedStatusUpdate.statusCode, 500);
    await removeActionAuditFailure();
    const afterStatusAuditFailure = await adminPool.query(
      `SELECT case_status,
         (SELECT count(*)::int FROM tsrfarm.audit_logs
           WHERE tenant_id=$1 AND resource_type='plant_health_case'
             AND resource_id=$2::text AND action='plant_health_case.status_changed') AS audits
       FROM tsrfarm.plant_health_cases WHERE tenant_id=$1 AND id=$3`,
      [tenantId, caseId, caseId]
    );
    assert.deepEqual(afterStatusAuditFailure.rows[0], beforeStatusAuditFailure.rows[0],
      "failed status audit must roll back the case status and audit evidence");

    const managerResolutionDenied = await app.inject({
      method: "PATCH", url: `${casesUrl}/${caseId}/status`,
      headers: { authorization: `Bearer ${farmManagerToken}` },
      payload: { status: "resolved", resolutionSummary: "Farm manager cannot resolve expert case" }
    });
    assert.equal(managerResolutionDenied.statusCode, 403);
    const viewerResolutionDenied = await app.inject({
      method: "PATCH", url: `${casesUrl}/${caseId}/status`,
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { status: "resolved", resolutionSummary: "Viewer cannot resolve case" }
    });
    assert.equal(viewerResolutionDenied.statusCode, 403);
    const beforeDeniedResolution = await countsForCase(caseId);
    const fieldWorkerResolutionDenied = await app.inject({
      method: "PATCH",
      url: `${casesUrl}/${caseId}/status`,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: { status: "resolved", resolutionSummary: "CI attempted unauthorized resolution" }
    });
    assert.equal(fieldWorkerResolutionDenied.statusCode, 403);
    assert.equal(fieldWorkerResolutionDenied.json().error.code, "RESOLUTION_ROLE_REQUIRED");
    const afterDeniedResolution = await countsForCase(caseId);
    assert.deepEqual(afterDeniedResolution.rows[0], beforeDeniedResolution.rows[0],
      "denied resolution must preserve case, assessment, follow-up and audit state");

    const resolved = await app.inject({
      method: "PATCH",
      url: `${casesUrl}/${caseId}/status`,
      headers: { authorization: `Bearer ${agronomistToken}` },
      payload: { status: "resolved", resolutionSummary: "Agronomist reviewed and closed the CI case." }
    });
    assert.equal(resolved.statusCode, 200, resolved.body);
    assert.equal(resolved.json().data.status, "resolved");

    const followupAfterClosure = await app.inject({
      method: "POST", url: followupsUrl,
      headers: { authorization: `Bearer ${fieldWorkerToken}` },
      payload: followupPayload(
        "85000000-0000-4000-8000-000000000009",
        "85000000-0000-4000-8000-000000000010",
        "2026-12-26T07:00:00.000Z"
      )
    });
    assert.equal(followupAfterClosure.statusCode, 409);
    assert.equal(followupAfterClosure.json().error.code, "CASE_CLOSED");

    const finalCaseState = await adminPool.query(
      `SELECT case_status,resolved_by_membership_id IS NOT NULL AS has_resolver,
         (SELECT count(*)::int FROM tsrfarm.plant_health_followups WHERE tenant_id=$1 AND plant_health_case_id=$2) AS followups
       FROM tsrfarm.plant_health_cases WHERE tenant_id=$1 AND id=$3`,
      [tenantId, caseId, caseId]
    );
    assert.equal(finalCaseState.rows[0]?.case_status, "resolved");
    assert.equal(finalCaseState.rows[0]?.has_resolver, true);
    assert.equal(finalCaseState.rows[0]?.followups, 1);

  } finally {
    if (actionAuditTriggerInstalled) {
      await adminPool.query("DROP TRIGGER IF EXISTS ci_force_plant_health_action_audit_failure ON tsrfarm.audit_logs").catch(() => undefined);
      await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_plant_health_action_audit_failure_fn()").catch(() => undefined);
    }
    if (auditTriggerInstalled) {
      await adminPool.query("DROP TRIGGER IF EXISTS ci_force_plant_health_followup_audit_failure ON tsrfarm.audit_logs").catch(() => undefined);
      await adminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_plant_health_followup_audit_failure_fn()").catch(() => undefined);
      await adminPool.query("DROP SEQUENCE IF EXISTS tsrfarm.ci_plant_health_audit_failure_hits").catch(() => undefined);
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
