import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;
const adminUrl = process.env.DATABASE_URL;

test("production costing policy API enforces tenant scope, owner/admin authority and immutable approval", {
  skip: !runtimeUrl || !adminUrl
}, async () => {
  const issuer = "https://issuer-one.example.test";
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk, { kid: "tsrfarm-costing-ci", alg: "ES256", use: "sig" });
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
    .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-costing-ci" })
    .setIssuer(issuer).setAudience("tsrfarm-api")
    .setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(privateKey);

  const [ownerToken, adminToken, farmManagerToken, agronomistToken, fieldWorkerToken, viewerToken, betaOwnerToken] = await Promise.all([
    tokenFor("ci|alpha-owner"),
    tokenFor("ci|alpha-admin"),
    tokenFor("ci|alpha-farm-manager"),
    tokenFor("ci|alpha-agronomist"),
    tokenFor("ci|alpha-field-worker"),
    tokenFor("ci|alpha-viewer"),
    tokenFor("ci|beta-owner")
  ]);
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2, application_name: "tsrfarm-costing-runtime-integration" });
  const adminPool = new Pool({ connectionString: adminUrl, max: 2, application_name: "tsrfarm-costing-admin-integration" });
  const app = buildApp(runtimePool);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const betaTenantId = "20000000-0000-4000-8000-000000000002";
  let policyId: string | undefined;

  try {
    const deniedCreate = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies`,
      headers: { authorization: `Bearer ${farmManagerToken}` },
      payload: {
        policyCode: "CI-COSTING-POLICY", version: 1, name: "CI Costing Policy",
        currency: "IDR", effectiveFrom: "2026-01-01"
      }
    });
    assert.equal(deniedCreate.statusCode, 403);
    assert.equal(deniedCreate.json().error.code, "PERMISSION_DENIED");

    const created = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        policyCode: "CI-COSTING-POLICY", version: 1, name: "CI Costing Policy",
        currency: "IDR", effectiveFrom: "2026-01-01"
      }
    });
    assert.equal(created.statusCode, 201);
    policyId = created.json().data.id as string;
    assert.equal(created.json().data.status, "draft");

    const collectionUrl=`/api/v1/tenants/${tenantId}/production-costing-policies`;
    const policyReadRoles=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of policyReadRoles){
      const collectionRead=await app.inject({
        method:"GET",url:collectionUrl,headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(collectionRead.statusCode,200,`${role} must read costing-policy collection`);
      assert.ok(collectionRead.json().data.some((policy:{id:string})=>policy.id===policyId),
        `${role} must see the policy belonging to the active tenant`);
    }
    const fieldWorkerCollectionDenied=await app.inject({
      method:"GET",url:collectionUrl,headers:{authorization:`Bearer ${fieldWorkerToken}`}
    });
    assert.equal(fieldWorkerCollectionDenied.statusCode,403);

    const betaCollection=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/production-costing-policies`,
      headers:{authorization:`Bearer ${betaOwnerToken}`}
    });
    assert.equal(betaCollection.statusCode,200);
    assert.equal(betaCollection.json().data.some((policy:{id:string})=>policy.id===policyId),false,
      "Beta costing-policy collection must not disclose Alpha policy IDs");

    const adminCreatedPolicy=await app.inject({
      method:"POST",url:collectionUrl,
      headers:{authorization:`Bearer ${adminToken}`},
      payload:{
        policyCode:"CI-COSTING-ADMIN-POLICY",version:1,
        name:"Admin-created costing policy",currency:"IDR",effectiveFrom:"2026-01-01"
      }
    });
    assert.equal(adminCreatedPolicy.statusCode,201,
      "admin with costing:manage must create a policy");
    assert.equal(adminCreatedPolicy.json().data.status,"draft");

    const policyIdsBeforeDeniedCreate=(await app.inject({
      method:"GET",url:collectionUrl,headers:{authorization:`Bearer ${ownerToken}`}
    })).json().data.map((policy:{id:string})=>policy.id).sort();
    const deniedCreateRoles=[
      ["farm_manager",farmManagerToken],["agronomist",agronomistToken],
      ["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of deniedCreateRoles){
      const deniedPolicyCreate=await app.inject({
        method:"POST",url:collectionUrl,headers:{authorization:`Bearer ${token}`},
        payload:{
          policyCode:`CI-COSTING-DENIED-${role.toUpperCase()}`,version:1,
          name:"Unauthorized costing policy",currency:"IDR",effectiveFrom:"2026-01-01"
        }
      });
      assert.equal(deniedPolicyCreate.statusCode,403,
        `${role} must not create a costing policy`);
    }
    const betaCreateInAlpha=await app.inject({
      method:"POST",url:collectionUrl,headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{
        policyCode:"CI-BETA-IN-ALPHA",version:1,name:"Cross-tenant costing policy",
        currency:"IDR",effectiveFrom:"2026-01-01"
      }
    });
    assert.equal(betaCreateInAlpha.statusCode,403);
    const policyIdsAfterDeniedCreate=(await app.inject({
      method:"GET",url:collectionUrl,headers:{authorization:`Bearer ${ownerToken}`}
    })).json().data.map((policy:{id:string})=>policy.id).sort();
    assert.deepEqual(policyIdsAfterDeniedCreate,policyIdsBeforeDeniedCreate,
      "denied costing-policy creation must not persist policy rows");

    const initialReadiness = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(initialReadiness.statusCode, 200);
    assert.equal(initialReadiness.json().data.status, "blocked");
    assert.equal(initialReadiness.json().data.hppEnabled, false);
    assert.ok(initialReadiness.json().data.blockers.includes("OWNER_DECISION_EVIDENCE_NOT_REGISTERED"));
    assert.ok(initialReadiness.json().data.blockers.includes("COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED"));

    const readinessReadRoles=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of readinessReadRoles){
      const roleReadiness=await app.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`,
        headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(roleReadiness.statusCode,200,`${role} must read costing readiness`);
      assert.equal(roleReadiness.json().data.status,"blocked");
    }
    const fieldWorkerReadinessDenied=await app.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`,
      headers:{authorization:`Bearer ${fieldWorkerToken}`}
    });
    assert.equal(fieldWorkerReadinessDenied.statusCode,403);

    const foreignReadiness = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}/readiness`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignReadiness.statusCode, 404);

    const duplicate = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        policyCode: "CI-COSTING-POLICY", version: 1, name: "Duplicate Policy",
        currency: "IDR", effectiveFrom: "2026-01-01"
      }
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error.code, "COSTING_POLICY_VERSION_EXISTS");

    const prematureApproval = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/approve`,
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(prematureApproval.statusCode, 409);
    assert.equal(prematureApproval.json().error.code, "COSTING_POLICY_RULE_REQUIRED");

    const invalidRule = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { costCategory: "labor", allocationMethod: "labor_time" }
    });
    assert.equal(invalidRule.statusCode, 400);
    assert.equal(invalidRule.json().error.code, "COSTING_DENOMINATOR_REQUIRED");

    const mismatchedDenominator = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        costCategory: "labor", allocationMethod: "labor_time",
        denominatorSource: "plot_area_snapshot", denominatorUnit: "m2"
      }
    });
    assert.equal(mismatchedDenominator.statusCode, 400);
    assert.equal(mismatchedDenominator.json().error.code, "COSTING_METHOD_DENOMINATOR_MISMATCH");

    const rule = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        costCategory: "fertilizer", allocationMethod: "direct_source",
        denominatorSource: "none", ruleConfig: { evidence: "exact_ledger_source" }
      }
    });
    assert.equal(rule.statusCode, 201);
    assert.equal(rule.json().data.allocationMethod, "direct_source");

    const adminPolicyId=adminCreatedPolicy.json().data.id as string;
    const adminRuleCreated=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${adminPolicyId}/rules`,
      headers:{authorization:`Bearer ${adminToken}`},
      payload:{
        costCategory:"packaging",allocationMethod:"direct_source",
        denominatorSource:"none",ruleConfig:{evidence:"admin_costing_rule"}
      }
    });
    assert.equal(adminRuleCreated.statusCode,201,
      "admin with costing:manage must create a rule on a draft policy");

    const rulesBeforeDeniedWrites=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(rulesBeforeDeniedWrites.statusCode,200);
    assert.equal(rulesBeforeDeniedWrites.json().data.rules.length,1);
    const deniedRuleRoles=[
      ["farm_manager",farmManagerToken],["agronomist",agronomistToken],
      ["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of deniedRuleRoles){
      const deniedRuleWrite=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
        headers:{authorization:`Bearer ${token}`},
        payload:{costCategory:`denied-${role}`,allocationMethod:"direct_source"}
      });
      assert.equal(deniedRuleWrite.statusCode,403,
        `${role} must not mutate costing policy rules`);
    }
    const betaCrossTenantRule=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}/rules`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{costCategory:"cross-tenant",allocationMethod:"direct_source"}
    });
    assert.equal(betaCrossTenantRule.statusCode,404);
    const rulesAfterDeniedWrites=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(rulesAfterDeniedWrites.statusCode,200);
    assert.equal(rulesAfterDeniedWrites.json().data.rules.length,1,
      "denied and cross-tenant rule writes must not persist policy rules");

    const duplicateRule = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { costCategory: "fertilizer", allocationMethod: "direct_source" }
    });
    assert.equal(duplicateRule.statusCode, 409);
    assert.equal(duplicateRule.json().error.code, "COSTING_CATEGORY_RULE_EXISTS");

    for(const [role,token] of policyReadRoles){
      const roleDetailRead=await app.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
        headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(roleDetailRead.statusCode,200,`${role} must read the tenant-owned costing policy`);
      assert.equal(roleDetailRead.json().data.id,policyId);
      assert.equal(roleDetailRead.json().data.rules.length,1);
    }
    const fieldWorkerDetailDenied=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers:{authorization:`Bearer ${fieldWorkerToken}`}
    });
    assert.equal(fieldWorkerDetailDenied.statusCode,403);

    const viewerRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(viewerRead.statusCode, 200);
    assert.equal(viewerRead.json().data.rules.length, 1);

    const foreignTenantRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignTenantRead.statusCode, 404);

    const deniedApproval = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/approve`,
      headers: { authorization: `Bearer ${farmManagerToken}` }
    });
    assert.equal(deniedApproval.statusCode, 403);
    for(const [role,token] of [
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const){
      const roleApprovalDenied=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/approve`,
        headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(roleApprovalDenied.statusCode,403,
        `${role} must not approve a costing policy`);
    }
    const betaCrossTenantApproval=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}/approve`,
      headers:{authorization:`Bearer ${betaOwnerToken}`}
    });
    assert.equal(betaCrossTenantApproval.statusCode,404);
    const policyBeforeAuthorizedApproval=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(policyBeforeAuthorizedApproval.statusCode,200);
    assert.equal(policyBeforeAuthorizedApproval.json().data.status,"draft",
      "denied and cross-tenant approval attempts must leave the policy in draft state");

    const approved = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/approve`,
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.json().data.status, "approved");

    const ownerApprovalPolicy=await app.inject({
      method:"POST",url:collectionUrl,headers:{authorization:`Bearer ${ownerToken}`},
      payload:{
        policyCode:"CI-COSTING-OWNER-APPROVAL",version:1,
        name:"Owner approval positive fixture",currency:"IDR",effectiveFrom:"2026-01-01"
      }
    });
    assert.equal(ownerApprovalPolicy.statusCode,201);
    const ownerApprovalPolicyId=ownerApprovalPolicy.json().data.id as string;
    const ownerApprovalRule=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${ownerApprovalPolicyId}/rules`,
      headers:{authorization:`Bearer ${ownerToken}`},
      payload:{costCategory:"seed",allocationMethod:"direct_source",denominatorSource:"none"}
    });
    assert.equal(ownerApprovalRule.statusCode,201);
    const ownerApproval=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${ownerApprovalPolicyId}/approve`,
      headers:{authorization:`Bearer ${ownerToken}`}
    });
    assert.equal(ownerApproval.statusCode,200);
    assert.equal(ownerApproval.json().data.status,"approved");

    const adminOwnerEvidenceDenied = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        evidenceKind: "owner_decision", decision: "approved",
        matrixRevision: "costing-matrix-v1",
        evidenceReference: "document:owner-decision-001",
        decisionNote: "Owner decision signed and archived",
        decidedAt: "2026-12-24T00:00:00.000Z"
      }
    });
    assert.equal(adminOwnerEvidenceDenied.statusCode, 403);
    assert.equal(adminOwnerEvidenceDenied.json().error.code, "OWNER_DECISION_REQUIRES_TENANT_OWNER");

    const accountingEvidenceClosed = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        evidenceKind: "accounting_review", decision: "approved",
        matrixRevision: "costing-matrix-v1",
        evidenceReference: "document:accounting-review-001",
        decisionNote: "Review awaiting designated reviewer",
        decidedAt: "2026-12-24T00:00:00.000Z"
      }
    });
    assert.equal(accountingEvidenceClosed.statusCode, 409);
    assert.equal(accountingEvidenceClosed.json().error.code, "ACCOUNTING_REVIEW_AUTHORITY_UNCONFIGURED");

    const evidenceBeforeDeniedWrites=await app.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(evidenceBeforeDeniedWrites.statusCode,200);
    assert.equal(evidenceBeforeDeniedWrites.json().data.length,0,
      "failed accounting-authority checks and denied owner-decision attempts must not persist evidence");
    const deniedDecisionRoles=[
      ["farm_manager",farmManagerToken],["agronomist",agronomistToken],
      ["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of deniedDecisionRoles){
      const deniedDecision=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
        headers:{authorization:`Bearer ${token}`},
        payload:{
          evidenceKind:"owner_decision",decision:"approved",
          matrixRevision:"costing-matrix-v1",
          evidenceReference:`document:denied-owner-decision-${role}`,
          decisionNote:"Role must not register tenant-owner decision",
          decidedAt:"2026-12-24T00:00:00.000Z"
        }
      });
      assert.equal(deniedDecision.statusCode,403,
        `${role} must not register owner decision evidence`);
    }
    const betaCrossTenantDecision=await app.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers:{authorization:`Bearer ${betaOwnerToken}`},
      payload:{
        evidenceKind:"owner_decision",decision:"approved",
        matrixRevision:"costing-matrix-v1",
        evidenceReference:"document:beta-cross-tenant-attempt",
        decisionNote:"Beta must not decide Alpha policy",
        decidedAt:"2026-12-24T00:00:00.000Z"
      }
    });
    assert.equal(betaCrossTenantDecision.statusCode,404);
    const evidenceAfterDeniedWrites=await app.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers:{authorization:`Bearer ${viewerToken}`}
    });
    assert.equal(evidenceAfterDeniedWrites.statusCode,200);
    assert.equal(evidenceAfterDeniedWrites.json().data.length,0,
      "denied and cross-tenant decision writes must leave evidence unchanged");

    const ownerEvidence = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        evidenceKind: "owner_decision", decision: "approved",
        matrixRevision: "costing-matrix-v1",
        evidenceReference: "document:owner-decision-001",
        decisionNote: "Owner decision signed and archived",
        decidedAt: "2026-12-24T00:00:00.000Z"
      }
    });
    assert.equal(ownerEvidence.statusCode, 201);
    assert.equal(ownerEvidence.json().data.approverMembershipId, ownerEvidence.json().data.registeredByMembershipId);

    const evidenceRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(evidenceRead.statusCode, 200);
    assert.equal(evidenceRead.json().data.length, 1);

    for(const [role,token] of readinessReadRoles){
      const roleEvidenceRead=await app.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
        headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(roleEvidenceRead.statusCode,200,`${role} must read decision evidence`);
      assert.equal(roleEvidenceRead.json().data.length,1);
    }
    const fieldWorkerEvidenceDenied=await app.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers:{authorization:`Bearer ${fieldWorkerToken}`}
    });
    assert.equal(fieldWorkerEvidenceDenied.statusCode,403);

    const readinessAfterOwnerDecision = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(readinessAfterOwnerDecision.statusCode, 200);
    assert.equal(readinessAfterOwnerDecision.json().data.approvals.ownerDecisionEvidenceRegistered, true);
    assert.equal(readinessAfterOwnerDecision.json().data.approvals.accountingReviewEvidenceRegistered, false);
    assert.ok(readinessAfterOwnerDecision.json().data.blockers.includes("ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED"));
    assert.equal(readinessAfterOwnerDecision.json().data.hppEnabled, false);

    const supersedingRejection = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        evidenceKind: "owner_decision", decision: "rejected",
        matrixRevision: "costing-matrix-v1",
        evidenceReference: "document:owner-decision-002",
        decisionNote: "Owner rejected this policy revision pending correction",
        decidedAt: "2026-12-24T00:00:00.000Z"
      }
    });
    assert.equal(supersedingRejection.statusCode, 201);

    const readinessAfterRejection = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(readinessAfterRejection.statusCode, 200);
    assert.equal(readinessAfterRejection.json().data.approvals.ownerDecisionEvidenceRegistered, false);
    assert.ok(readinessAfterRejection.json().data.blockers.includes("OWNER_DECISION_EVIDENCE_NOT_REGISTERED"));
    assert.equal(readinessAfterRejection.json().data.hppEnabled, false);

    const evidenceAfterSupersedingDecision = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(evidenceAfterSupersedingDecision.statusCode, 200);
    assert.equal(evidenceAfterSupersedingDecision.json().data.length, 2);
    assert.equal(evidenceAfterSupersedingDecision.json().data[0].decision, "rejected");

    const foreignEvidenceRead = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${betaTenantId}/production-costing-policies/${policyId}/decision-evidence`,
      headers: { authorization: `Bearer ${betaOwnerToken}` }
    });
    assert.equal(foreignEvidenceRead.statusCode, 404);

    const immutableRuleWrite = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/rules`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { costCategory: "labor", allocationMethod: "direct_source" }
    });
    assert.equal(immutableRuleWrite.statusCode, 409);
    assert.equal(immutableRuleWrite.json().error.code, "COSTING_POLICY_IMMUTABLE");

    const repeatedApproval = await app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/approve`,
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(repeatedApproval.statusCode, 409);
    assert.equal(repeatedApproval.json().error.code, "COSTING_POLICY_NOT_DRAFT");

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`,
      headers: { authorization: `Bearer ${viewerToken}` }
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().data.status, "approved");
    assert.equal(detail.json().data.rules.length, 1);

    const audit = await adminPool.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM tsrfarm.audit_logs
       WHERE tenant_id=$1 AND resource_type='production_costing_policy'
         AND resource_id=$2`, [tenantId, policyId]
    );
    assert.equal(audit.rows[0]?.count, 5);
  } finally {
    await app.close();
    await runtimePool.end();
    await adminPool.end();
    await new Promise<void>((resolve, reject) => {
      jwksServer.close(error => error ? reject(error) : resolve());
    });
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
  }
});
