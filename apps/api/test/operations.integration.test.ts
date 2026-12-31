import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Pool } from "pg";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL_RUNTIME;

test("agricultural operations enforce role, assignment, cycle integrity and offline idempotency", {
  skip: !databaseUrl
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  Object.assign(jwk,{kid:"tsrfarm-operations-ci",alg:"ES256",use:"sig"});
  const jwksServer=createServer((_request,response)=>{
    response.writeHead(200,{"content-type":"application/json"});
    response.end(JSON.stringify({keys:[jwk]}));
  });
  await new Promise<void>(resolve=>jwksServer.listen(0,"127.0.0.1",resolve));
  const address=jwksServer.address();
  assert.ok(address&&typeof address==="object");
  const issuer="https://issuer-one.example.test";
  const previous={issuer:process.env.AUTH_ISSUER,audience:process.env.AUTH_AUDIENCE,jwks:process.env.AUTH_JWKS_URL};
  process.env.AUTH_ISSUER=issuer;
  process.env.AUTH_AUDIENCE="tsrfarm-api";
  process.env.AUTH_JWKS_URL=`http://127.0.0.1:${address.port}/.well-known/jwks.json`;

  const makeToken=(subject:string)=>new SignJWT({})
    .setProtectedHeader({alg:"ES256",kid:"tsrfarm-operations-ci"})
    .setIssuer(issuer).setAudience("tsrfarm-api").setSubject(subject)
    .setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const [ownerToken,adminToken,farmManagerToken,agronomistToken,fieldWorkerToken,viewerToken,betaOwnerToken]=await Promise.all([
    makeToken("ci|alpha-owner"),makeToken("ci|alpha-admin"),makeToken("ci|alpha-farm-manager"),
    makeToken("ci|alpha-agronomist"),makeToken("ci|alpha-field-worker"),makeToken("ci|alpha-viewer"),
    makeToken("ci|beta-owner")
  ]);
  const tenantId="10000000-0000-4000-8000-000000000001";
  const betaTenantId="20000000-0000-4000-8000-000000000002";
  const plotId="10000000-0000-4000-8000-000000000033";
  const betaPlotId="20000000-0000-4000-8000-000000000033";
  const pool=new Pool({connectionString:databaseUrl,max:2});
  const app=buildApp(pool);
  let stockApp:ReturnType<typeof buildApp>|undefined;
  const headers=(token:string)=>({authorization:`Bearer ${token}`});
  try {
    const cropId=(await pool.query("SELECT id FROM crops WHERE code='rice'")).rows[0]?.id as string;
    assert.ok(cropId);
    const cycleResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,
      headers:headers(ownerToken),payload:{cropId, name:"CI Operations Rice Cycle",plantedOn:"2026-12-01"}
    });
    assert.equal(cycleResponse.statusCode,201);
    const cycleId=cycleResponse.json().data.id as string;

    const activated=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers:headers(ownerToken),payload:{status:"active"}
    });
    assert.equal(activated.statusCode,200);

    // Production costing policy lifecycle: draft validation, immutable approval,
    // owner-only decision evidence, and fail-closed accounting/costing readiness.
    const costingUrl=`/api/v1/tenants/${tenantId}/production-costing-policies`;
    const policyCreated=await app.inject({
      method:"POST",url:costingUrl,headers:headers(ownerToken),payload:{
        policyCode:"CI-HPP-POLICY",version:1,name:"Kebijakan HPP uji integrasi",
        currency:"IDR",effectiveFrom:"2026-12-01"
      }
    });
    assert.equal(policyCreated.statusCode,201);
    const policyId=policyCreated.json().data.id as string;
    const policyUrl=`${costingUrl}/${policyId}`;
    const approveWithoutRules=await app.inject({
      method:"POST",url:`${policyUrl}/approve`,headers:headers(ownerToken)
    });
    assert.equal(approveWithoutRules.statusCode,409);
    assert.equal(approveWithoutRules.json().error.code,"COSTING_POLICY_RULE_REQUIRED");

    const invalidCostingRule=await app.inject({
      method:"POST",url:`${policyUrl}/rules`,headers:headers(ownerToken),
      payload:{costCategory:"land-preparation",allocationMethod:"cultivated_area",
        denominatorSource:"recorded_labor_entries",denominatorUnit:"m2"}
    });
    assert.equal(invalidCostingRule.statusCode,400);
    assert.equal(invalidCostingRule.json().error.code,"COSTING_METHOD_DENOMINATOR_MISMATCH");

    const validCostingRule=await app.inject({
      method:"POST",url:`${policyUrl}/rules`,headers:headers(ownerToken),
      payload:{costCategory:"land-preparation",allocationMethod:"cultivated_area",
        denominatorSource:"plot_area_snapshot",denominatorUnit:"m2",
        ruleConfig:{basis:"measured_plot_area"}}
    });
    assert.equal(validCostingRule.statusCode,201);
    const policyApproved=await app.inject({
      method:"POST",url:`${policyUrl}/approve`,headers:headers(ownerToken)
    });
    assert.equal(policyApproved.statusCode,200);
    assert.equal(policyApproved.json().data.status,"approved");

    const immutablePolicyRule=await app.inject({
      method:"POST",url:`${policyUrl}/rules`,headers:headers(ownerToken),
      payload:{costCategory:"labor",allocationMethod:"direct_source"}
    });
    assert.equal(immutablePolicyRule.statusCode,409);
    assert.equal(immutablePolicyRule.json().error.code,"COSTING_POLICY_IMMUTABLE");

    const costingEvidenceUrl=`${policyUrl}/decision-evidence`;
    const readCostingEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT evidence_kind,decision FROM costing_decision_evidence WHERE tenant_id=$1 AND policy_id=$2 ORDER BY registered_at,id",
          [tenantId,policyId]
        );
        const audit=await client.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='production_costing_policy' AND resource_id=$2 AND action='production_costing_policy.decision_evidence_registered'",
          [tenantId,policyId]
        );
        await client.query("COMMIT");
        return { evidence:result.rows as Array<{evidence_kind:string;decision:string}>, decisionEvidenceAuditCount:audit.rows[0].count };
      }finally{client.release();}
    };
    const evidenceBeforeDenied=await readCostingEvidence();
    const adminOwnerDecision=await app.inject({
      method:"POST",url:costingEvidenceUrl,headers:headers(adminToken),payload:{
        evidenceKind:"owner_decision",decision:"approved",matrixRevision:"CI-1",
        evidenceReference:"CI-ADMIN-OWNER-DECISION",decisionNote:"Uji penolakan bukan owner",
        decidedAt:"2026-12-20T03:00:00.000Z"
      }
    });
    assert.equal(adminOwnerDecision.statusCode,403);
    assert.equal(adminOwnerDecision.json().error.code,"OWNER_DECISION_REQUIRES_TENANT_OWNER");
    const accountingReview=await app.inject({
      method:"POST",url:costingEvidenceUrl,headers:headers(ownerToken),payload:{
        evidenceKind:"accounting_review",decision:"approved",matrixRevision:"CI-1",
        evidenceReference:"CI-ACCOUNTING-REVIEW",decisionNote:"Otoritas reviewer belum dikonfigurasi",
        decidedAt:"2026-12-20T03:05:00.000Z"
      }
    });
    assert.equal(accountingReview.statusCode,409);
    assert.equal(accountingReview.json().error.code,"ACCOUNTING_REVIEW_AUTHORITY_UNCONFIGURED");
    assert.deepEqual(await readCostingEvidence(),evidenceBeforeDenied,
      "unauthorized or unconfigured costing approvals must not persist decision evidence");

    // Force audit failure after costing decision evidence INSERT; both records
    // must remain atomic and the evidence must not leak through readiness.
    const costingRollbackEvidenceReference="CI-COSTING-ROLLBACK-FAILURE";
    const costingAdminDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(costingAdminDatabaseUrl,"disposable integration database URL is required for costing rollback injection");
    assert.equal(process.env.NODE_ENV,"test","failure injection must run only in test mode");
    const costingDatabaseName=new URL(costingAdminDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(costingDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,"failure injection is restricted to a disposable test or rehearsal database");
    const costingAdminPool=new Pool({connectionString:costingAdminDatabaseUrl,max:1});
    // A separate Fastify instance gives this failure probe an isolated
    // in-memory rate-limit bucket without weakening production limits.
    const costingRollbackApp=buildApp(pool);
    const costingFailureFunction="ci_force_costing_decision_audit_failure_fn";
    const costingFailureTrigger="ci_force_costing_decision_audit_failure";
    try {
      await costingAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${costingFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='production_costing_policy.decision_evidence_registered' THEN
            RAISE EXCEPTION 'CI forced failure after costing decision evidence insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await costingAdminPool.query(`
        CREATE TRIGGER ${costingFailureTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${costingFailureFunction}()
      `);
      const costingRollbackBefore=await readCostingEvidence();
      const failedCostingEvidence=await costingRollbackApp.inject({
        method:"POST",url:costingEvidenceUrl,headers:headers(ownerToken),payload:{
          evidenceKind:"owner_decision",decision:"rejected",matrixRevision:"CI-ROLLBACK-1",
          evidenceReference:costingRollbackEvidenceReference,
          decisionNote:"Uji kegagalan audit harus membatalkan bukti keputusan",
          decidedAt:"2026-12-20T03:08:00.000Z"
        }
      });
      assert.equal(failedCostingEvidence.statusCode,500,
        `an audit failure after costing decision evidence insertion must abort the transaction; response=${failedCostingEvidence.body}`);
      assert.deepEqual(await readCostingEvidence(),costingRollbackBefore,
        "costing decision evidence and its audit event must roll back together");
      const failedEvidenceRows=await pool.query(
        "SELECT count(*)::integer AS count FROM costing_decision_evidence WHERE tenant_id=$1 AND policy_id=$2 AND evidence_reference=$3",
        [tenantId,policyId,costingRollbackEvidenceReference]
      );
      assert.equal(failedEvidenceRows.rows[0].count,0,"failed costing decision evidence must not be persisted");
    } finally {
      await costingAdminPool.query(`DROP TRIGGER IF EXISTS ${costingFailureTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await costingAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${costingFailureFunction}()`).catch(()=>undefined);
      await costingAdminPool.end();
    }

    const ownerDecision=await app.inject({
      method:"POST",url:costingEvidenceUrl,headers:headers(ownerToken),payload:{
        evidenceKind:"owner_decision",decision:"approved",matrixRevision:"CI-1",
        evidenceReference:"CI-OWNER-DECISION",decisionNote:"Pemilik menyetujui kerangka kebijakan uji",
        decidedAt:"2026-12-20T03:10:00.000Z"
      }
    });
    assert.equal(ownerDecision.statusCode,201);
    const costingReadiness=await app.inject({
      method:"GET",url:`${policyUrl}/readiness`,headers:headers(ownerToken)
    });
    assert.equal(costingReadiness.statusCode,200);
    assert.equal(costingReadiness.json().data.status,"blocked");
    assert.equal(costingReadiness.json().data.hppEnabled,false);
    assert.deepEqual(costingReadiness.json().data.blockers,[
      "ACCOUNTING_REVIEW_EVIDENCE_NOT_REGISTERED","COSTING_RUN_INTEGRITY_NOT_IMPLEMENTED"
    ]);
    const betaPolicyRead=await app.inject({
      method:"GET",url:`${costingUrl}/${policyId}`,headers:headers(betaOwnerToken)
    });
    assert.equal(betaPolicyRead.statusCode,403,
      "a Beta actor must not access Alpha's costing-policy tenant scope");

    const farmInputApp=buildApp(pool);
    // Farm input inventory: actual receipt prices feed weighted-average costing;
    // consumption, stock decrement and cycle ledger posting commit atomically.
    const inputCreated=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs`,
      headers:headers(ownerToken),payload:{
        sku:"CI-FERTILIZER-001",name:"Pupuk uji integrasi",category:"fertilizer",
        quantityUnit:"kg",defaultUnitCost:100,currency:"IDR",reorderLevel:2
      }
    });
    assert.equal(inputCreated.statusCode,201);
    const inputId=inputCreated.json().data.id as string;

    const inventoryBeforeDeniedCreate=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(ownerToken)
    });
    assert.equal(inventoryBeforeDeniedCreate.statusCode,200);
    const deniedCreateRoles=[
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of deniedCreateRoles){
      const deniedCreate=await farmInputApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs`,
        headers:headers(token),payload:{
          sku:`CI-DENIED-${role.toUpperCase()}`,name:"Item yang harus ditolak",
          category:"fertilizer",quantityUnit:"kg",defaultUnitCost:100,
          currency:"IDR",reorderLevel:1
        }
      });
      assert.equal(deniedCreate.statusCode,403,
        `${role} must not create farm-input inventory without ledger:write`);
    }
    const inventoryAfterDeniedCreate=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(ownerToken)
    });
    assert.deepEqual(
      inventoryAfterDeniedCreate.json().data.map((item:{id:string})=>item.id),
      inventoryBeforeDeniedCreate.json().data.map((item:{id:string})=>item.id),
      "denied farm-input creation attempts must not persist inventory items"
    );

    const alphaCreatesInBetaTenant=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/farm-inputs`,
      headers:headers(ownerToken),payload:{
        sku:"CI-ALPHA-IN-BETA",name:"Cross-tenant item must be rejected",
        category:"fertilizer",quantityUnit:"kg",defaultUnitCost:100,
        currency:"IDR",reorderLevel:1
      }
    });
    assert.equal(alphaCreatesInBetaTenant.statusCode,403,
      "an Alpha owner cannot create inventory inside the Beta tenant scope");

    // ledger:write is limited to owner, admin and farm_manager. Verify the
    // remaining tenant roles are denied before any stock movement or audit
    // record is written.
    const deniedReceiptPayload={
      clientMutationId:"60000000-0000-4000-8000-000000000099",
      quantity:99,unitCost:1,occurredAt:"2026-12-09T03:00:00.000Z"
    };
    const readDeniedReceiptEffects=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const movements=await client.query(
          "SELECT count(*)::integer AS count,COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
          [tenantId,inputId]
        );
        const audits=await client.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND action='farm_input.received' AND resource_type='farm_input_movement'",
          [tenantId]
        );
        await client.query("COMMIT");
        return {movementCount:movements.rows[0].count,balance:Number(movements.rows[0].balance),auditCount:audits.rows[0].count};
      }finally{client.release();}
    };
    const deniedReceiptEffectsBefore=await readDeniedReceiptEffects();
    for(const [role,roleToken] of [
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const){
      const deniedReceipt=await farmInputApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
        headers:headers(roleToken),payload:deniedReceiptPayload
      });
      assert.equal(deniedReceipt.statusCode,403,`${role} must not receive ledger:write capability`);
      assert.equal(deniedReceipt.json().error.code,"PERMISSION_DENIED");
      assert.deepEqual(await readDeniedReceiptEffects(),deniedReceiptEffectsBefore,
        `${role} receipt denial must not persist stock movement or audit side effects`);
    }

    // Inject a failure after the receipt movement INSERT but before its audit
    // event. The failed request must roll back the movement as one transaction.
    const receiptRollbackMutationId="60000000-0000-4000-8000-000000000010";
    const receiptAdminDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(receiptAdminDatabaseUrl,"disposable integration database URL is required for rollback injection");
    assert.equal(process.env.NODE_ENV,"test","failure injection must run only in test mode");
    const receiptDatabaseName=new URL(receiptAdminDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(receiptDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,"failure injection is restricted to a disposable test or rehearsal database");
    const receiptAdminPool=new Pool({connectionString:receiptAdminDatabaseUrl,max:1});
    const receiptFailureFunction="ci_force_farm_input_receipt_audit_failure_fn";
    const receiptFailureTrigger="ci_force_farm_input_receipt_audit_failure";
    try {
      await receiptAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${receiptFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='farm_input.received' THEN
            RAISE EXCEPTION 'CI forced failure after farm input receipt movement';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await receiptAdminPool.query(`
        CREATE TRIGGER ${receiptFailureTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${receiptFailureFunction}()
      `);
      const receiptRollbackBefore=await readDeniedReceiptEffects();
      const failedReceipt=await farmInputApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
        headers:headers(ownerToken),payload:{
          clientMutationId:receiptRollbackMutationId,
          quantity:1,unitCost:175,occurredAt:"2026-12-09T04:00:00.000Z"
        }
      });
      assert.equal(failedReceipt.statusCode,500,
        `an audit failure after receipt movement insertion must abort the receipt transaction; response=${failedReceipt.body}`);
      assert.deepEqual(await readDeniedReceiptEffects(),receiptRollbackBefore,
        "receipt movement, derived stock balance and audit evidence must roll back together");
      const failedReceiptRows=await pool.query(
        "SELECT count(*)::integer AS count FROM farm_input_movements WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,receiptRollbackMutationId]
      );
      assert.equal(failedReceiptRows.rows[0].count,0,"failed receipt idempotency key must not be persisted");
    } finally {
      await receiptAdminPool.query(`DROP TRIGGER IF EXISTS ${receiptFailureTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await receiptAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${receiptFailureFunction}()`).catch(()=>undefined);
      await receiptAdminPool.end();
    }

    const receiptOne=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
      headers:headers(ownerToken),payload:{
        clientMutationId:"60000000-0000-4000-8000-000000000001",
        quantity:10,unitCost:100,occurredAt:"2026-12-10T03:00:00.000Z"
      }
    });
    assert.equal(receiptOne.statusCode,201);
    const receiptTwo=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
      headers:headers(ownerToken),payload:{
        clientMutationId:"60000000-0000-4000-8000-000000000002",
        quantity:10,unitCost:200,occurredAt:"2026-12-11T03:00:00.000Z"
      }
    });
    assert.equal(receiptTwo.statusCode,201);
    const inventoryBeforeUse=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(ownerToken)
    });
    const listedInput=inventoryBeforeUse.json().data.find((item:{id:string})=>item.id===inputId);
    assert.equal(Number(listedInput.quantityOnHand),20);
    assert.equal(listedInput.lowStock,false);

    const farmInputListRoleMatrix=[
      ["owner",ownerToken,200],["admin",adminToken,200],["farm_manager",farmManagerToken,200],
      ["agronomist",agronomistToken,200],["field_worker",fieldWorkerToken,403],["viewer",viewerToken,200]
    ] as const;
    for(const [role,token,expectedStatus] of farmInputListRoleMatrix){
      const response=await farmInputApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(token)
      });
      assert.equal(response.statusCode,expectedStatus,
        `${role} farm-input inventory listing must match ledger:read policy`);
      if(expectedStatus===200) assert.ok(response.json().data.some((item:{id:string})=>item.id===inputId));
      else assert.equal(response.json().error.code,"PERMISSION_DENIED");
    }

    const consumptionPayload={
      clientMutationId:"60000000-0000-4000-8000-000000000003",
      quantity:4,occurredAt:"2026-12-12T03:00:00.000Z",notes:"Pemupukan uji integrasi"
    };
    // Force the movement insert to fail after the expense ledger row has been
    // written. The transaction must roll back ledger, movement and audit together.
    const consumptionRollbackMutationId="60000000-0000-4000-8000-000000000012";
    const consumptionAdminDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(consumptionAdminDatabaseUrl,"disposable integration database URL is required for consumption rollback injection");
    assert.equal(process.env.NODE_ENV,"test","failure injection must run only in test mode");
    const consumptionDatabaseName=new URL(consumptionAdminDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(consumptionDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,"failure injection is restricted to a disposable test or rehearsal database");
    const consumptionAdminPool=new Pool({connectionString:consumptionAdminDatabaseUrl,max:1});
    const consumptionFailureFunction="ci_force_farm_input_consumption_movement_failure_fn";
    const consumptionFailureTrigger="ci_force_farm_input_consumption_movement_failure";
    const readConsumptionRollbackEffects=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const movements=await client.query(
          "SELECT count(*)::integer AS count,COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
          [tenantId,inputId]
        );
        const ledger=await client.query(
          "SELECT count(*)::integer AS count,COALESCE(sum(amount),0)::numeric AS amount FROM farm_ledger_entries WHERE tenant_id=$1 AND planting_cycle_id=$2 AND category='farm-input-consumption'",
          [tenantId,cycleId]
        );
        const audits=await client.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND action='farm_input.consumed' AND resource_type='farm_input_movement'",
          [tenantId]
        );
        await client.query("COMMIT");
        return {
          movementCount:movements.rows[0].count,
          stockBalance:Number(movements.rows[0].balance),
          ledgerCount:ledger.rows[0].count,
          ledgerAmount:Number(ledger.rows[0].amount),
          auditCount:audits.rows[0].count
        };
      }finally{client.release();}
    };

    for(const [role,token,mutationId] of [
      ["agronomist",agronomistToken,"60000000-0000-4000-8000-000000000013"],
      ["field_worker",fieldWorkerToken,"60000000-0000-4000-8000-000000000014"],
      ["viewer",viewerToken,"60000000-0000-4000-8000-000000000015"]
    ] as const){
      const beforeDeniedConsumption=await readConsumptionRollbackEffects();
      const deniedConsumption=await farmInputApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
        headers:headers(token),
        payload:{...consumptionPayload,clientMutationId:mutationId,quantity:1}
      });
      assert.equal(deniedConsumption.statusCode,403,`${role} must not consume inventory without ledger:write`);
      assert.deepEqual(await readConsumptionRollbackEffects(),beforeDeniedConsumption,
        `${role} denied consumption must not change inventory, ledger or audit state`);
    }
    try {
      await consumptionAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${consumptionFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.movement_type='consumption' THEN
            RAISE EXCEPTION 'CI forced failure after farm input consumption ledger insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await consumptionAdminPool.query(`
        CREATE TRIGGER ${consumptionFailureTrigger}
        BEFORE INSERT ON tsrfarm.farm_input_movements
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${consumptionFailureFunction}()
      `);
      const consumptionRollbackBefore=await readConsumptionRollbackEffects();
      const failedConsumption=await farmInputApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
        headers:headers(ownerToken),payload:{
          ...consumptionPayload,
          clientMutationId:consumptionRollbackMutationId,
          quantity:1,
          notes:"Uji rollback konsumsi"
        }
      });
      assert.equal(failedConsumption.statusCode,500,
        `a movement failure after expense ledger insertion must abort consumption; response=${failedConsumption.body}`);
      assert.deepEqual(await readConsumptionRollbackEffects(),consumptionRollbackBefore,
        "consumption movement, stock balance, expense ledger and audit evidence must roll back together");
      const failedConsumptionRows=await pool.query(
        "SELECT count(*)::integer AS count FROM farm_input_movements WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,consumptionRollbackMutationId]
      );
      assert.equal(failedConsumptionRows.rows[0].count,0,"failed consumption idempotency key must not be persisted");
    } finally {
      await consumptionAdminPool.query(`DROP TRIGGER IF EXISTS ${consumptionFailureTrigger} ON tsrfarm.farm_input_movements`).catch(()=>undefined);
      await consumptionAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${consumptionFailureFunction}()`).catch(()=>undefined);
      await consumptionAdminPool.end();
    }

    const consumed=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
      headers:headers(ownerToken),payload:consumptionPayload
    });
    assert.equal(consumed.statusCode,201);
    assert.equal(Number(consumed.json().data.amount),600,
      "four kilograms at the weighted average unit cost of IDR 150 must post IDR 600");
    const consumedReplay=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
      headers:headers(ownerToken),payload:consumptionPayload
    });
    assert.equal(consumedReplay.statusCode,200);
    assert.equal(consumedReplay.json().replayed,true);
    assert.equal(consumedReplay.json().data.id,consumed.json().data.id);

    const overspend=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
      headers:headers(ownerToken),payload:{
        clientMutationId:"60000000-0000-4000-8000-000000000004",
        quantity:17,occurredAt:"2026-12-13T03:00:00.000Z"
      }
    });
    assert.equal(overspend.statusCode,409);
    const inventoryAfterUse=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(ownerToken)
    });
    const remainingInput=inventoryAfterUse.json().data.find((item:{id:string})=>item.id===inputId);
    assert.equal(Number(remainingInput.quantityOnHand),16,
      "idempotent replay and rejected overspend must not change the inventory balance");
    const inputMovements=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/movements`,
      headers:headers(ownerToken)
    });
    assert.equal(inputMovements.statusCode,200);
    assert.equal(inputMovements.json().data.length,3);
    assert.equal(inputMovements.json().data[0].movementType,"consumption");
    assert.equal(Number(inputMovements.json().data[0].quantityDelta),-4);
    assert.equal(Number(inputMovements.json().data[0].unitCost),150);
    assert.ok(inputMovements.json().data[0].ledgerEntryId,
      "consumption movement must retain a direct link to its immutable cost ledger entry");
    assert.deepEqual(inputMovements.json().data.slice(1).map((movement:{movementType:string;unitCost:string})=>[
      movement.movementType,Number(movement.unitCost)
    ]),[["receipt",200],["receipt",100]]);

    const farmInputMovementReadRoleMatrix=[
      ["owner",ownerToken,200],["admin",adminToken,200],["farm_manager",farmManagerToken,200],
      ["agronomist",agronomistToken,200],["field_worker",fieldWorkerToken,403],["viewer",viewerToken,200]
    ] as const;
    for(const [role,token,expectedStatus] of farmInputMovementReadRoleMatrix){
      const response=await farmInputApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/movements`,
        headers:headers(token)
      });
      assert.equal(response.statusCode,expectedStatus,
        `${role} farm-input movement-history access must match ledger:read policy`);
      if(expectedStatus===200) assert.equal(response.json().data.length,3);
      else assert.equal(response.json().error.code,"PERMISSION_DENIED");
    }
    const crossTenantMovementRead=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/farm-inputs/${inputId}/movements`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(crossTenantMovementRead.statusCode,404,
      "another tenant must not discover an input item or its movement history");
    // A Beta-owned inventory item cannot be read or mutated by Alpha even
    // when Alpha's tenant URL is retained and the foreign item UUID is guessed.
    const betaInputCreated=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/farm-inputs`,
      headers:headers(betaOwnerToken),payload:{
        sku:"CI-BETA-FERTILIZER-001",name:"Pupuk Beta privat",category:"fertilizer",
        quantityUnit:"kg",defaultUnitCost:125,currency:"IDR",reorderLevel:1
      }
    });
    assert.equal(betaInputCreated.statusCode,201);
    const betaInputId=betaInputCreated.json().data.id as string;
    const betaReceiptId="60000000-0000-4000-8000-000000000010";
    const betaReceipt=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/farm-inputs/${betaInputId}/receipts`,
      headers:headers(betaOwnerToken),payload:{
        clientMutationId:betaReceiptId,quantity:5,unitCost:125,occurredAt:"2026-12-14T03:00:00.000Z"
      }
    });
    assert.equal(betaReceipt.statusCode,201);
    const alphaInventoryAfterBetaCreation=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs`,headers:headers(ownerToken)
    });
    assert.equal(alphaInventoryAfterBetaCreation.statusCode,200);
    assert.equal(alphaInventoryAfterBetaCreation.json().data.some((item:{id:string})=>item.id===betaInputId),false,
      "Alpha inventory listing must not disclose a Beta-owned input item");
    const betaInventory=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/farm-inputs`,headers:headers(betaOwnerToken)
    });
    assert.equal(betaInventory.statusCode,200);
    assert.equal(betaInventory.json().data.some((item:{id:string})=>item.id===betaInputId),true,
      "Beta owner must see its own inventory item");
    const foreignConsumptionMutationId="60000000-0000-4000-8000-000000000016";
    const readBetaStockMovements=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[betaTenantId]);
        const result=await client.query(
          "SELECT count(*)::integer AS movements,COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
          [betaTenantId,betaInputId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    const betaStockBeforeForeignConsumption=await readBetaStockMovements();
    const alphaConsumesBetaInput=await farmInputApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${betaInputId}/consumptions`,
      headers:headers(ownerToken),
      payload:{clientMutationId:foreignConsumptionMutationId,quantity:1,occurredAt:"2026-12-14T04:00:00.000Z"}
    });
    assert.equal(alphaConsumesBetaInput.statusCode,404,
      "Alpha tenant must not consume a Beta-owned input item by guessing its UUID");
    const betaStockAfterForeignConsumption=await readBetaStockMovements();
    assert.deepEqual(betaStockAfterForeignConsumption,betaStockBeforeForeignConsumption,
      "cross-tenant consumption denial must not change Beta stock movements or balance");
    const alphaReadsBetaInput=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/farm-inputs/${betaInputId}/movements`,
      headers:headers(ownerToken)
    });
    assert.equal(alphaReadsBetaInput.statusCode,404,
      "Alpha owner must not read Beta inventory movements using a guessed item UUID");
    const alphaReceivesIntoBetaInput=await farmInputApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${betaInputId}/receipts`,
      headers:headers(ownerToken),payload:{
        clientMutationId:"60000000-0000-4000-8000-000000000011",
        quantity:99,unitCost:1,occurredAt:"2026-12-15T03:00:00.000Z"
      }
    });
    assert.equal(alphaReceivesIntoBetaInput.statusCode,404,
      "Alpha owner must not mutate Beta inventory using a guessed item UUID");
    const betaInventoryEvidence=await pool.connect();
    try {
      await betaInventoryEvidence.query("BEGIN");
      await betaInventoryEvidence.query("SELECT set_config('app.tenant_id',$1,true)",[betaTenantId]);
      const betaMovements=await betaInventoryEvidence.query(
        "SELECT count(*)::int AS count,COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
        [betaTenantId,betaInputId]
      );
      const betaAudits=await betaInventoryEvidence.query(
        "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='farm_input_movement' AND action='farm_input.received' AND resource_id=$2",
        [betaTenantId,betaReceipt.json().data.id]
      );
      assert.equal(betaMovements.rows[0].count,1,
        "denied Alpha receipt must not append a Beta movement");
      assert.equal(Number(betaMovements.rows[0].balance),5,
        "denied Alpha receipt must not change Beta stock balance");
      assert.equal(betaAudits.rows[0].count,1,
        "denied Alpha receipt must not append a Beta audit event");
      await betaInventoryEvidence.query("COMMIT");
    } finally { betaInventoryEvidence.release(); }

    const inputEconomics=await farmInputApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/economics`,
      headers:headers(ownerToken)
    });
    const idrEconomics=inputEconomics.json().data.find((item:{currency:string})=>item.currency==="IDR");
    assert.ok(Number(idrEconomics.totalCost)>=600,
      "farm input consumption must be reflected in cycle cost economics");

    const templateResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,
      headers:headers(ownerToken),payload:{
        cropId,name:"CI Rice Care Schedule",description:"Versioned integration fixture",
        items:[
          {sequenceNo:1,offsetDays:0,taskType:"watering",title:"Water after planting",priority:"normal",growthStageId:"30000000-0000-4000-8000-000000000001"},
          {sequenceNo:2,offsetDays:7,taskType:"scouting",title:"Inspect rice seedlings",priority:"high",growthStageId:"30000000-0000-4000-8000-000000000001"}
        ]
      }
    });
    assert.equal(templateResponse.statusCode,201);
    const templateVersionId=templateResponse.json().data.versionId as string;
    const applyTemplateUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/apply-template`;
    const appliedTemplate=await app.inject({
      method:"POST",url:applyTemplateUrl,headers:headers(ownerToken),payload:{templateVersionId}
    });
    assert.equal(appliedTemplate.statusCode,200);
    assert.equal(appliedTemplate.json().data.createdCount,2);
    const repeatedTemplate=await app.inject({
      method:"POST",url:applyTemplateUrl,headers:headers(ownerToken),payload:{templateVersionId}
    });
    assert.equal(repeatedTemplate.statusCode,200);
    assert.equal(repeatedTemplate.json().data.createdCount,0);
    const listedTemplates=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(ownerToken)
    });
    assert.equal(listedTemplates.statusCode,200);
    assert.ok(listedTemplates.json().data.some((item:{versionId:string})=>item.versionId===templateVersionId));
    const generatedTasks=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,headers:headers(ownerToken)
    });
    assert.equal(generatedTasks.statusCode,200);
    assert.ok(generatedTasks.json().data.some((item:{title:string})=>item.title==="Water after planting"));
    assert.ok(generatedTasks.json().data.some((item:{title:string})=>item.title==="Inspect rice seedlings"));

    const calendarUrl=`/api/v1/tenants/${tenantId}/care-calendar?from=2026-12-01&to=2026-12-31`;
    const calendar=await app.inject({method:"GET",url:calendarUrl,headers:headers(ownerToken)});
    assert.equal(calendar.statusCode,200);
    assert.ok(calendar.json().data.some((item:{title:string;farmName:string;plotName:string;cropName:string})=>
      item.title==="Water after planting"&&item.farmName&&item.plotName&&item.cropName));
    assert.equal(calendar.json().meta.count,calendar.json().data.length);
    const activeCalendar=await app.inject({
      method:"GET",url:`${calendarUrl}&status=active`,headers:headers(ownerToken)
    });
    assert.equal(activeCalendar.statusCode,200);
    assert.ok(activeCalendar.json().data.every((item:{status:string})=>["open","assigned","in_progress"].includes(item.status)));
    const fieldWorkerCalendar=await app.inject({method:"GET",url:calendarUrl,headers:headers(fieldWorkerToken)});
    assert.equal(fieldWorkerCalendar.statusCode,200,"field workers can read tenant care schedules");
    const viewerCalendar=await app.inject({method:"GET",url:calendarUrl,headers:headers(viewerToken)});
    assert.equal(viewerCalendar.statusCode,200,"viewers can read tenant care schedules");
    const foreignCalendar=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-calendar?from=2026-12-01&to=2026-12-31`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(foreignCalendar.statusCode,200);
    assert.ok(foreignCalendar.json().data.every((item:{plantingCycleId:string})=>item.plantingCycleId!==cycleId),
      "a tenant calendar must never disclose another tenant's tasks");
    const excessiveCalendarRange=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-calendar?from=2026-12-01&to=2027-03-01`,
      headers:headers(ownerToken)
    });
    assert.equal(excessiveCalendarRange.statusCode,400,"calendar range is bounded to 90 days");

    const readCareAuthorizationAuditEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT action,count(*)::integer AS count FROM audit_logs
           WHERE tenant_id=$1 AND action IN (
             'care_task.created','care_task.assignment_changed',
             'care_template.published','care_template.applied','care_task.outcome_evaluated'
           ) GROUP BY action ORDER BY action`,[tenantId]
        );
        await client.query("COMMIT");
        return result.rows;
      }finally{
        await client.query("ROLLBACK").catch(()=>undefined);
        client.release();
      }
    };

    const careReadWriteRoleApp=buildApp(pool);
    try{
      // Care templates and the calendar share the care_task:read permission.
      for(const [role,token] of [
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const){
        const templates=await careReadWriteRoleApp.inject({
          method:"GET",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(token)
        });
        assert.equal(templates.statusCode,200,`care template read must be allowed for ${role}`);
        assert.ok(templates.json().data.some((item:{versionId:string})=>item.versionId===templateVersionId));
        const calendarRead=await careReadWriteRoleApp.inject({
          method:"GET",url:calendarUrl,headers:headers(token)
        });
        assert.equal(calendarRead.statusCode,200,`care calendar read must be allowed for ${role}`);
        assert.ok(calendarRead.json().data.some((item:{plantingCycleId:string})=>item.plantingCycleId===cycleId));
      }
      const betaTemplates=await careReadWriteRoleApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-templates`,headers:headers(betaOwnerToken)
      });
      assert.equal(betaTemplates.statusCode,200);
      assert.equal(betaTemplates.json().data.some((item:{versionId:string})=>item.versionId===templateVersionId),false,
        "Beta template collection must not disclose Alpha tenant versions");
      const betaCalendar=await careReadWriteRoleApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-calendar?from=2026-12-01&to=2026-12-31`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(betaCalendar.statusCode,200);
      assert.ok(betaCalendar.json().data.every((item:{plantingCycleId:string})=>item.plantingCycleId!==cycleId));

      // care_task:write allows owner/admin/farm_manager/agronomist only.
      for(const [role,token] of [
        ["admin",adminToken],["farm_manager",farmManagerToken],["agronomist",agronomistToken]
      ] as const){
        const createdForRole=await careReadWriteRoleApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(token),
          payload:{
            cropId,name:`CI Role Template ${role}`,description:"Role authorization probe",
            items:[{sequenceNo:1,offsetDays:0,taskType:"scouting",title:`Role probe ${role}`,priority:"normal"}]
          }
        });
        assert.equal(createdForRole.statusCode,201,`care template write must be allowed for ${role}`);
      }
      const careTemplateAuditBeforeDenied=await readCareAuthorizationAuditEvidence();
      for(const [role,token] of [["field_worker",fieldWorkerToken],["viewer",viewerToken]] as const){
        const denied=await careReadWriteRoleApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(token),
          payload:{
            cropId,name:`Denied Role Template ${role}`,description:"Denied role probe",
            items:[{sequenceNo:1,offsetDays:0,taskType:"scouting",title:"Must not persist",priority:"normal"}]
          }
        });
        assert.equal(denied.statusCode,403,`care template write must be denied for ${role}`);
      }
      const templatesAfterDeniedWrites=await careReadWriteRoleApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(ownerToken)
      });
      assert.equal(templatesAfterDeniedWrites.statusCode,200);
      assert.equal(templatesAfterDeniedWrites.json().data.some((item:{name:string})=>
        item.name==="Denied Role Template field_worker"||item.name==="Denied Role Template viewer"),false,
        "denied care-template writes must not publish or persist templates");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),careTemplateAuditBeforeDenied,
        "denied care-template creation must not append audit events");

      // Applying an already-applied version is a safe no-op for every
      // authorized writer; unauthorized roles are rejected before execution.
      for(const [role,token] of [
        ["admin",adminToken],["farm_manager",farmManagerToken],["agronomist",agronomistToken]
      ] as const){
        const applied=await careReadWriteRoleApp.inject({
          method:"POST",url:applyTemplateUrl,headers:headers(token),payload:{templateVersionId}
        });
        assert.equal(applied.statusCode,200,`template application must be allowed for ${role}`);
        assert.equal(applied.json().data.createdCount,0);
      }
      const careApplyAuditBeforeDenied=await readCareAuthorizationAuditEvidence();
      for(const [role,token] of [["field_worker",fieldWorkerToken],["viewer",viewerToken]] as const){
        const denied=await careReadWriteRoleApp.inject({
          method:"POST",url:applyTemplateUrl,headers:headers(token),payload:{templateVersionId}
        });
        assert.equal(denied.statusCode,403,`template application must be denied for ${role}`);
      }
      const tasksAfterDeniedTemplateApply=await careReadWriteRoleApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,
        headers:headers(ownerToken)
      });
      assert.equal(tasksAfterDeniedTemplateApply.statusCode,200);
      assert.equal(tasksAfterDeniedTemplateApply.json().data.filter((item:{title:string})=>
        item.title==="Water after planting"||item.title==="Inspect rice seedlings").length,2,
        "unauthorized template application must not create additional care tasks");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),careApplyAuditBeforeDenied,
        "denied template application must not append audit events");
      const foreignApply=await careReadWriteRoleApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${cycleId}/care-tasks/apply-template`,
        headers:headers(betaOwnerToken),payload:{templateVersionId}
      });
      assert.equal(foreignApply.statusCode,404);
    }finally{await careReadWriteRoleApp.close();}

    // Publishing a revision must preserve the original published version and
    // keep already-generated tasks linked to the exact source version.
    const templateId=templateResponse.json().data.id as string;
    const revisionPayload={
      templateId,cropId,name:"CI Rice Care Schedule Revised",description:"Version two fixture",
      items:[
        {sequenceNo:1,offsetDays:1,taskType:"watering",title:"Water after planting - revised",priority:"normal",growthStageId:"30000000-0000-4000-8000-000000000001"},
        {sequenceNo:2,offsetDays:8,taskType:"scouting",title:"Inspect rice seedlings - revised",priority:"high",growthStageId:"30000000-0000-4000-8000-000000000001"}
      ]
    };
    const revisionResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,
      headers:headers(ownerToken),payload:revisionPayload
    });
    assert.equal(revisionResponse.statusCode,201);
    assert.equal(revisionResponse.json().data.versionNo,2);
    assert.equal(revisionResponse.json().data.id,templateId);
    const revisedTemplateVersionId=revisionResponse.json().data.versionId as string;

    const revisionClient=await pool.connect();
    try {
      await revisionClient.query("BEGIN");
      await revisionClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const originalItems=await revisionClient.query(
        `SELECT title,offset_days FROM care_template_items
         WHERE tenant_id=$1 AND template_version_id=$2 ORDER BY sequence_no`,
        [tenantId,templateVersionId]
      );
      assert.deepEqual(originalItems.rows.map((item:{title:string;offset_days:number})=>item.title),
        ["Water after planting","Inspect rice seedlings"]);
      const generatedSources=await revisionClient.query(
        `SELECT count(*)::integer AS count FROM care_tasks
         WHERE tenant_id=$1 AND planting_cycle_id=$2 AND source_template_version_id=$3`,
        [tenantId,cycleId,templateVersionId]
      );
      assert.equal(generatedSources.rows[0].count,2,
        "tasks created from version one must retain version-one provenance");
      const revisionItems=await revisionClient.query(
        `SELECT title FROM care_template_items
         WHERE tenant_id=$1 AND template_version_id=$2 ORDER BY sequence_no`,
        [tenantId,revisedTemplateVersionId]
      );
      assert.deepEqual(revisionItems.rows.map((item:{title:string})=>item.title),
        ["Water after planting - revised","Inspect rice seedlings - revised"]);
      await revisionClient.query("COMMIT");
    } finally {
      revisionClient.release();
    }
    const concurrentRevisions=await Promise.all([
      app.inject({method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,
        headers:headers(ownerToken),payload:{...revisionPayload,name:"Concurrent revision A"}}),
      app.inject({method:"POST",url:`/api/v1/tenants/${tenantId}/care-templates`,
        headers:headers(ownerToken),payload:{...revisionPayload,name:"Concurrent revision B"}})
    ]);
    for(const response of concurrentRevisions) assert.equal(response.statusCode,201);
    const concurrentVersionNumbers=concurrentRevisions.map(response=>response.json().data.versionNo).sort((a:number,b:number)=>a-b);
    assert.deepEqual(concurrentVersionNumbers,[3,4],
      "concurrent revisions must serialize and allocate unique consecutive version numbers");
    const latestTemplates=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-templates`,headers:headers(ownerToken)
    });
    const latestTemplate=latestTemplates.json().data.find((item:{id:string})=>item.id===templateId);
    assert.equal(latestTemplate.versionNo,4);

    const betaCycleResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers:headers(betaOwnerToken),payload:{cropId,name:"CI Operations Beta Cycle",plantedOn:"2026-12-02"}
    });
    assert.equal(betaCycleResponse.statusCode,201);
    const betaCycleId=betaCycleResponse.json().data.id as string;
    const betaCycleActivated=await app.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/status`,
      headers:headers(betaOwnerToken),payload:{status:"active"}
    });
    assert.equal(betaCycleActivated.statusCode,200);

    // Soil-health authorization: all six roles may read; viewer cannot write;
    // farm_manager cannot interpret; agronomist can interpret. A guessed foreign
    // plot UUID must be hidden and must not create a sample or audit event.
    const soilApp=buildApp(pool);
    const soilUrl=`/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`;
    for (const [role,token] of [
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const) {
      const readable=await soilApp.inject({method:"GET",url:soilUrl,headers:headers(token)});
      assert.equal(readable.statusCode,200,`${role} must read tenant soil samples`);
    }
    const soilSamplePayload={
      clientMutationId:"70000000-0000-4000-8000-000000000001",
      sampleCode:"CI-SOIL-ALPHA-001",sampledAt:"2026-12-20T03:00:00.000Z",
      samplingMethod:"composite",sampleDepthCm:20
    };
    const readSoilEvidence = async () => {
      const client=await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const auditCount=await client.query(
          "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND action='soil_sample.created'",
          [tenantId]
        );
        const rejectedSample=await client.query(
          "SELECT count(*)::int AS count FROM soil_samples WHERE tenant_id=$1 AND client_mutation_id=$2",
          [tenantId,"70000000-0000-4000-8000-000000000002"]
        );
        await client.query("COMMIT");
        return {auditCount:auditCount.rows[0].count,rejectedSampleCount:rejectedSample.rows[0].count};
      } finally { client.release(); }
    };
    const foreignSoilEvidenceBefore=await readSoilEvidence();
    const foreignSoilRead=await soilApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples`,
      headers:headers(ownerToken)
    });
    assert.equal(foreignSoilRead.statusCode,404,
      "Alpha owner must not read soil samples through a guessed Beta plot");
    const foreignSoilWrite=await soilApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/plots/${betaPlotId}/soil-samples`,
      headers:headers(ownerToken),
      payload:{...soilSamplePayload,clientMutationId:"70000000-0000-4000-8000-000000000002"}
    });
    assert.equal(foreignSoilWrite.statusCode,404,
      "Alpha owner must not create soil samples under a guessed Beta plot");
    const foreignSoilEvidenceAfter=await readSoilEvidence();
    assert.equal(foreignSoilEvidenceAfter.auditCount,foreignSoilEvidenceBefore.auditCount,
      "rejected foreign-plot sample must not append an audit event");
    assert.equal(foreignSoilEvidenceAfter.rejectedSampleCount,0,
      "rejected foreign-plot sample must not persist");

    const viewerSoilWrite=await soilApp.inject({
      method:"POST",url:soilUrl,headers:headers(viewerToken),
      payload:{...soilSamplePayload,clientMutationId:"70000000-0000-4000-8000-000000000003"}
    });
    assert.equal(viewerSoilWrite.statusCode,403,
      "viewer has soil_health:read but must not write soil samples");
    const soilSampleCreated=await soilApp.inject({
      method:"POST",url:soilUrl,headers:headers(fieldWorkerToken),payload:soilSamplePayload
    });
    assert.equal(soilSampleCreated.statusCode,201,
      "field_worker may record soil samples under soil_health:write");
    const soilSampleId=soilSampleCreated.json().data.id as string;
    const soilResultUrl=`${soilUrl}/${soilSampleId}/results`;
    const readSoilResultEvidence = async () => {
      const client=await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const results=await client.query(
          "SELECT count(*)::int AS count FROM soil_test_results WHERE tenant_id=$1 AND sample_id=$2",
          [tenantId,soilSampleId]
        );
        const audits=await client.query(
          "SELECT count(*)::int AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='soil_sample' AND resource_id=$2 AND action='soil_sample.result_added'",
          [tenantId,soilSampleId]
        );
        await client.query("COMMIT");
        return {results:results.rows[0].count,audits:audits.rows[0].count};
      } finally { client.release(); }
    };
    const beforeDeniedInterpret=await readSoilResultEvidence();
    const farmManagerInterpret=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:headers(farmManagerToken),
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"electrometric"}
    });
    assert.equal(farmManagerInterpret.statusCode,403,
      "farm_manager cannot interpret soil results without soil_health:interpret");
    const afterDeniedInterpret=await readSoilResultEvidence();
    assert.deepEqual(afterDeniedInterpret,beforeDeniedInterpret,
      "denied soil interpretation must not persist a result or audit event");
    const agronomistInterpret=await soilApp.inject({
      method:"POST",url:soilResultUrl,headers:headers(agronomistToken),
      payload:{parameterCode:"ph_water",parameterLabel:"pH H2O",numericValue:6.2,unit:"pH",analyticalMethod:"electrometric"}
    });
    assert.equal(agronomistInterpret.statusCode,201,
      "agronomist may register interpreted soil results");
    const soilEvidenceClient=await pool.connect();
    try {
      await soilEvidenceClient.query("BEGIN");
      await soilEvidenceClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const soilEvidence=await soilEvidenceClient.query(
        "SELECT count(*)::int AS results FROM soil_test_results WHERE tenant_id=$1 AND sample_id=$2",
        [tenantId,soilSampleId]
      );
      assert.equal(soilEvidence.rows[0].results,1);
      await soilEvidenceClient.query("COMMIT");
    } finally { soilEvidenceClient.release(); }
    await soilApp.close();

    const taskPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000001",
      taskType:"watering",title:"Water rice seedlings",priority:"high",
      assignedMembershipId:"10000000-0000-4000-8000-000000000116"
    };
    const taskUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`;
    const taskCreated=await app.inject({method:"POST",url:taskUrl,headers:headers(ownerToken),payload:taskPayload});
    assert.equal(taskCreated.statusCode,201);
    const taskId=taskCreated.json().data.id as string;

    // Route-level care-task authorization matrix, isolated from the primary
    // Fastify instance so rate limiting remains production-identical.
    const taskRoleProbeApp=buildApp(pool);
    try{
      for(const [role,token] of [
        ["admin",adminToken],["farm_manager",farmManagerToken],["agronomist",agronomistToken]
      ] as const){
        const replay=await taskRoleProbeApp.inject({
          method:"POST",url:taskUrl,headers:headers(token),payload:taskPayload
        });
        assert.equal(replay.statusCode,200,`care-task creation must be allowed for ${role}`);
        assert.equal(replay.json().replayed,true);
        assert.equal(replay.json().data.id,taskId);
      }
      const careTaskAuditBeforeDenied=await readCareAuthorizationAuditEvidence();
      for(const [role,token,mutationId] of [
        ["field_worker",fieldWorkerToken,"40000000-0000-4000-8000-000000000031"],
        ["viewer",viewerToken,"40000000-0000-4000-8000-000000000032"]
      ] as const){
        const denied=await taskRoleProbeApp.inject({
          method:"POST",url:taskUrl,headers:headers(token),
          payload:{...taskPayload,clientMutationId:mutationId,title:`Denied care task by ${role}`}
        });
        assert.equal(denied.statusCode,403,`care-task creation must be denied for ${role}`);
      }
      const afterDeniedCareTaskCreates=await taskRoleProbeApp.inject({
        method:"GET",url:taskUrl,headers:headers(ownerToken)
      });
      assert.equal(afterDeniedCareTaskCreates.statusCode,200);
      assert.equal(afterDeniedCareTaskCreates.json().data.some((item:{title:string})=>
        item.title==="Denied care task by field_worker"||item.title==="Denied care task by viewer"),false,
        "denied care-task creation must not persist either unauthorized task");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),careTaskAuditBeforeDenied,
        "denied care-task creation must not append audit events");

      // The route must reject a cycle owned by another tenant and an assignee
      // that is not an active member of this tenant before writing any record.
      const taskCreationGuardAuditBefore=await readCareAuthorizationAuditEvidence();
      const foreignCycleCreate=await taskRoleProbeApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/care-tasks`,
        headers:headers(ownerToken),
        payload:{...taskPayload,clientMutationId:"40000000-0000-4000-8000-000000000033",
          title:"Foreign cycle task must not persist"}
      });
      assert.equal(foreignCycleCreate.statusCode,404,
        "care-task creation must not cross the tenant boundary of its planting cycle");
      const inactiveAssigneeCreate=await taskRoleProbeApp.inject({
        method:"POST",url:taskUrl,headers:headers(ownerToken),
        payload:{...taskPayload,clientMutationId:"40000000-0000-4000-8000-000000000034",
          assignedMembershipId:"90000000-0000-4000-8000-000000000099",
          title:"Inactive or foreign assignee task must not persist"}
      });
      assert.equal(inactiveAssigneeCreate.statusCode,400);
      assert.equal(inactiveAssigneeCreate.json().error.code,"INVALID_ASSIGNEE");
      const tasksAfterCreationGuardDenials=await taskRoleProbeApp.inject({
        method:"GET",url:taskUrl,headers:headers(ownerToken)
      });
      assert.equal(tasksAfterCreationGuardDenials.statusCode,200);
      assert.equal(tasksAfterCreationGuardDenials.json().data.some((item:{title:string})=>
        item.title==="Foreign cycle task must not persist"||
        item.title==="Inactive or foreign assignee task must not persist"),false,
        "invalid cycle and assignee references must not persist care tasks");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),taskCreationGuardAuditBefore,
        "invalid cycle and assignee references must not append audit events");

      for(const [role,token] of [
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const){
        const listed=await taskRoleProbeApp.inject({method:"GET",url:taskUrl,headers:headers(token)});
        assert.equal(listed.statusCode,200,`care-task read must be allowed for ${role}`);
        assert.ok(listed.json().data.some((item:{id:string})=>item.id===taskId));
      }
      const foreignCycleTaskList=await taskRoleProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${cycleId}/care-tasks`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(foreignCycleTaskList.statusCode,404,
        "a tenant cannot read care tasks through another tenant's planting cycle");
    }finally{await taskRoleProbeApp.close();}

    // Field evidence upload is tenant/task scoped, private-storage only and single-use.
    const previousStorage={url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY};
    const originalFetch=globalThis.fetch;
    process.env.SUPABASE_URL="https://storage.example.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY="server-only-test-secret";
    globalThis.fetch=async (input,init) => {
      const url=String(input);
      if(url.includes("/storage/v1/object/upload/sign/")){
        assert.equal(init?.method,"POST");
        assert.equal(new Headers(init?.headers).get("authorization"),"Bearer server-only-test-secret");
        return new Response(JSON.stringify({token:"signed-upload-token"}),{
          status:200,headers:{"content-type":"application/json"}
        });
      }
      if(url.includes("/storage/v1/object/sign/")){
        return new Response(JSON.stringify({signedURL:"/object/sign/tsrfarm-private-evidence/test.jpg?token=view-token"}),{
          status:200,headers:{"content-type":"application/json"}
        });
      }
      if(url.includes("/storage/v1/object/tsrfarm-private-evidence/")){
        const bytes=new Uint8Array(1024);
        bytes.set([0xff,0xd8,0xff,0xdb]);
        return new Response(bytes,{status:200,headers:{"content-type":"image/jpeg"}});
      }
      if(url.includes("/storage/v1/object/info/")){
        return new Response(JSON.stringify({metadata:{size:1024,mimetype:"image/jpeg"}}),{
          status:200,headers:{"content-type":"application/json"}
        });
      }
      return originalFetch(input,init);
    };
    try {
      const readUploadIntentCount=async()=>{
        const client=await pool.connect();
        try{
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
          const result=await client.query(
            "SELECT count(*)::integer AS count FROM care_task_media_upload_intents WHERE tenant_id=$1 AND care_task_id=$2",
            [tenantId,taskId]
          );
          await client.query("COMMIT");
          return result.rows[0].count as number;
        }finally{
          await client.query("ROLLBACK").catch(()=>undefined);
          client.release();
        }
      };
      const uploadIntentCountBeforeDenied=await readUploadIntentCount();
      const uploadIntentRoleProbeApp=buildApp(pool);
      const viewerUploadIntentDenied=await uploadIntentRoleProbeApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/upload-intents`,
        headers:headers(viewerToken),
        payload:{contentType:"image/jpeg",sizeBytes:1024,caption:"Viewer must not create upload intent"}
      });
      assert.equal(viewerUploadIntentDenied.statusCode,403);
      await uploadIntentRoleProbeApp.close();
      const uploadIntentCountAfterDenied=await readUploadIntentCount();
      assert.equal(uploadIntentCountAfterDenied,uploadIntentCountBeforeDenied,
        "viewer denial must not persist a care-task media upload intent");
      const uploadIntent=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/upload-intents`,
        headers:headers(fieldWorkerToken),
        payload:{contentType:"image/jpeg",sizeBytes:1024,caption:"Kondisi tanaman sebelum perawatan"}
      });
      assert.equal(uploadIntent.statusCode,201);
      assert.equal(uploadIntent.json().data.bucket,"tsrfarm-private-evidence");
      assert.equal(uploadIntent.json().data.uploadMethod,"PUT");
      assert.match(uploadIntent.json().data.uploadUrl,/signed-upload-token/);
      const mediaId=uploadIntent.json().data.assetId as string;

      const confirmedMedia=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/${mediaId}/confirm`,
        headers:headers(fieldWorkerToken)
      });
      assert.equal(confirmedMedia.statusCode,201);
      assert.equal(confirmedMedia.json().data.contentType,"image/jpeg");
      assert.equal(Number(confirmedMedia.json().data.sizeBytes),1024);

      const mediaGallery=await app.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media`,
        headers:headers(fieldWorkerToken)
      });
      assert.equal(mediaGallery.statusCode,200);
      assert.equal(mediaGallery.json().data.length,1);
      assert.match(mediaGallery.json().data[0].viewUrl,/view-token/);
      assert.equal(mediaGallery.json().data[0].viewUrlExpiresInSeconds,300);
      assert.match(confirmedMedia.json().data.storagePath,new RegExp(taskId));

      const duplicateMediaConfirm=await app.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/${mediaId}/confirm`,
        headers:headers(fieldWorkerToken)
      });
      assert.equal(duplicateMediaConfirm.statusCode,200,
        "an exact retry of a confirmed care-task evidence upload returns the canonical asset");
      assert.equal(duplicateMediaConfirm.json().replayed,true);
      assert.equal(duplicateMediaConfirm.json().data.id,mediaId);

      const mediaRoleProbeApp=buildApp(pool);
      try{
      // The media gallery is readable by every tenant role with care_task:read.
      for(const [role,token] of [
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const){
        const gallery=await mediaRoleProbeApp.inject({
          method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media`,
          headers:headers(token)
        });
        assert.equal(gallery.statusCode,200,`care-task media read must be allowed for ${role}`);
        assert.ok(gallery.json().data.some((item:{id:string})=>item.id===mediaId));
      }
      // Confirmation replay remains authorized for all operational writers;
      // viewer is denied before the consumed upload intent can be inspected.
      for(const [role,token] of [
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken]
      ] as const){
        const replay=await mediaRoleProbeApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/${mediaId}/confirm`,
          headers:headers(token)
        });
        assert.equal(replay.statusCode,200,`media confirmation replay must be allowed for ${role}`);
        assert.equal(replay.json().replayed,true);
        assert.equal(replay.json().data.id,mediaId);
      }
      const viewerMediaConfirmDenied=await mediaRoleProbeApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media/${mediaId}/confirm`,
        headers:headers(viewerToken)
      });
      assert.equal(viewerMediaConfirmDenied.statusCode,403);
      const betaMediaGallery=await mediaRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-tasks/${taskId}/media`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(betaMediaGallery.statusCode,404);
      const betaMediaConfirm=await mediaRoleProbeApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${betaTenantId}/care-tasks/${taskId}/media/${mediaId}/confirm`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(betaMediaConfirm.statusCode,404);
      }finally{await mediaRoleProbeApp.close();}
    } finally {
      globalThis.fetch=originalFetch;
      if(previousStorage.url===undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL=previousStorage.url;
      if(previousStorage.key===undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY=previousStorage.key;
    }

    const replay=await app.inject({method:"POST",url:taskUrl,headers:headers(ownerToken),payload:taskPayload});
    assert.equal(replay.statusCode,200);
    assert.equal(replay.json().replayed,true);
    const changedReplay=await app.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{...taskPayload,title:"Different payload with same mutation ID"}
    });
    assert.equal(changedReplay.statusCode,409);

    const fieldTaskList=await app.inject({method:"GET",url:taskUrl,headers:headers(fieldWorkerToken)});
    assert.equal(fieldTaskList.statusCode,200);
    assert.ok(fieldTaskList.json().data.some((item:{id:string})=>item.id===taskId));

    const otherAssignedTask=await app.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{...taskPayload,clientMutationId:"40000000-0000-4000-8000-000000000007",
        title:"Task assigned to agronomist",assignedMembershipId:"10000000-0000-4000-8000-000000000115"}
    });
    assert.equal(otherAssignedTask.statusCode,201);
    const otherTaskId=otherAssignedTask.json().data.id as string;
    const wrongAssigneeStart=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${otherTaskId}/start`,
      headers:headers(fieldWorkerToken),payload:{}
    });
    assert.equal(wrongAssigneeStart.statusCode,403);
    const ownerTaskList=await app.inject({method:"GET",url:taskUrl,headers:headers(ownerToken)});
    assert.equal(ownerTaskList.json().data.find((item:{id:string})=>item.id===otherTaskId).status,"assigned");

    const started=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/start`,
      headers:headers(fieldWorkerToken),payload:{}
    });
    assert.equal(started.statusCode,200);
    assert.equal(started.json().data.status,"in_progress");

    const reassignmentDuringWork=await app.inject({
      method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/assignment`,
      headers:headers(ownerToken),payload:{assignedMembershipId:"10000000-0000-4000-8000-000000000115"}
    });
    assert.equal(reassignmentDuringWork.statusCode,409);
    const startedTaskList=await app.inject({method:"GET",url:taskUrl,headers:headers(ownerToken)});
    assert.ok(startedTaskList.json().data.find((item:{id:string;startedAt?:string})=>item.id===taskId).startedAt);

    const invalidCompletionEvidence=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/complete`,
      headers:headers(fieldWorkerToken),payload:{completionChecklist:["unverified_free_text"]}
    });
    assert.equal(invalidCompletionEvidence.statusCode,400,"completion evidence must use the controlled checklist vocabulary");
    const stillInProgress=await app.inject({method:"GET",url:taskUrl,headers:headers(ownerToken)});
    assert.equal(stillInProgress.json().data.find((item:{id:string;status:string})=>item.id===taskId).status,"in_progress",
      "invalid completion evidence must not transition the task");
    const completed=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/complete`,
      headers:headers(fieldWorkerToken),payload:{completionSummary:"Irrigation completed and checked.",completionChecklist:["instruction_followed","crop_or_land_inspected","result_verified"]}
    });
    assert.equal(completed.statusCode,200);
    assert.equal(completed.json().data.status,"completed");
    assert.equal(completed.json().data.completionSummary,"Irrigation completed and checked.");
    assert.deepEqual(completed.json().data.completionChecklist,["instruction_followed","crop_or_land_inspected","result_verified"]);
    const completedTaskList=await app.inject({method:"GET",url:taskUrl,headers:headers(ownerToken)});
    assert.equal(completedTaskList.statusCode,200);
    assert.equal(completedTaskList.json().data.find((item:{id:string;completionSummary?:string})=>item.id===taskId).completionSummary,
      "Irrigation completed and checked.","field completion notes must remain visible on the task record");
    assert.deepEqual(completedTaskList.json().data.find((item:{id:string;completionChecklist?:string[]})=>item.id===taskId).completionChecklist,
      ["instruction_followed","crop_or_land_inspected","result_verified"],"structured field checklist must persist on the task record");
    // Force audit failure after task completion and activity writes are attempted.
    // The status transition, activity and audit event must roll back together.
    const completionRollbackMutationId="40000000-0000-4000-8000-000000000021";
    // Keep this additional probe on its own Fastify instance so it cannot
    // consume the primary integration test's shared rate-limit bucket.
    const completionRollbackApp=buildApp(pool);
    const completionRollbackTask=await completionRollbackApp.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:completionRollbackMutationId,taskType:"scouting",
        title:"Rollback completion atomicity probe",priority:"normal",
        assignedMembershipId:"10000000-0000-4000-8000-000000000116"}
    });
    assert.equal(completionRollbackTask.statusCode,201);
    const completionRollbackTaskId=completionRollbackTask.json().data.id as string;
    const completionRollbackAdminUrl=process.env.DATABASE_URL;
    assert.ok(completionRollbackAdminUrl,"disposable integration database URL is required for completion rollback injection");
    assert.equal(process.env.NODE_ENV,"test","completion rollback injection must run only in test mode");
    const completionRollbackDatabaseName=new URL(completionRollbackAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(completionRollbackDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "completion rollback injection is restricted to a disposable test or rehearsal database");
    const completionRollbackAdminPool=new Pool({connectionString:completionRollbackAdminUrl,max:1});
    const successfulCompletionEvent=await completionRollbackAdminPool.query(
      "SELECT event_type,aggregate_type,aggregate_id,payload FROM tsrfarm.maintenance_outbox_events WHERE idempotency_key=$1",
      [`care_task.completed:${tenantId}:${taskId}`]
    );
    assert.equal(successfulCompletionEvent.rows.length,1,"successful care completion must atomically create one outbox event");
    assert.equal(successfulCompletionEvent.rows[0].event_type,"care_task.completed");
    assert.equal(successfulCompletionEvent.rows[0].aggregate_type,"care_task");
    assert.equal(successfulCompletionEvent.rows[0].aggregate_id,taskId);
    assert.equal(successfulCompletionEvent.rows[0].payload.tenantId,tenantId);
    assert.equal(successfulCompletionEvent.rows[0].payload.careTaskId,taskId);

    // A pre-existing deterministic key with a different event identity must
    // fail closed instead of being silently treated as a successful replay.
    const producerCollisionTask=await completionRollbackAdminPool.query(
      "SELECT task.planting_cycle_id FROM tsrfarm.care_tasks task JOIN tsrfarm.planting_cycles cycle ON cycle.id=task.planting_cycle_id AND cycle.tenant_id=task.tenant_id WHERE task.tenant_id=$1 AND task.id=$2 AND task.status='completed'",
      [tenantId,taskId]
    );
    assert.equal(producerCollisionTask.rows.length,1,
      "collision probe must target the already completed task that owns the canonical event");
    const producerCollisionCycleId=producerCollisionTask.rows[0].planting_cycle_id as string;
    const producerCollisionClient=await completionRollbackAdminPool.connect();
    try{
      await producerCollisionClient.query("BEGIN");
      await producerCollisionClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await producerCollisionClient.query(
        "UPDATE tsrfarm.maintenance_outbox_events SET payload=jsonb_set(payload,'{plantingCycleId}',to_jsonb($2::text)) WHERE idempotency_key=$1",
        [`care_task.completed:${tenantId}:${taskId}`,"57000000-0000-4000-8000-000000000099"]
      );
      await assert.rejects(
        producerCollisionClient.query(
          "SELECT tsrfarm.cime_enqueue_care_task_completed($1,$2,$3,$4)",
          [tenantId,producerCollisionCycleId,taskId,"producer-collision-ci"]
        ),
        (error:unknown)=>{
          assert.equal((error as {code?:string}).code,"23505");
          return true;
        },
        "producer must reject a deterministic key that already belongs to a different event"
      );
    }finally{
      await producerCollisionClient.query("ROLLBACK").catch(()=>undefined);
      producerCollisionClient.release();
    }
    const producerCollisionRestored=await completionRollbackAdminPool.query(
      "SELECT event_type FROM tsrfarm.maintenance_outbox_events WHERE idempotency_key=$1",
      [`care_task.completed:${tenantId}:${taskId}`]
    );
    assert.equal(producerCollisionRestored.rows[0]?.event_type,"care_task.completed",
      "collision probe must not mutate the canonical event");
    const completionRollbackTrigger="ci_force_care_task_completion_audit_failure";
    const completionRollbackFunction="ci_force_care_task_completion_audit_failure_fn";
    const readCompletionRollbackEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT t.status,t.completion_summary,t.completion_checklist,t.completed_at,
            (SELECT count(*)::integer FROM care_task_activities a
              WHERE a.tenant_id=t.tenant_id AND a.care_task_id=t.id AND a.event_type='completed') AS activities,
            (SELECT count(*)::integer FROM audit_logs l
              WHERE l.tenant_id=t.tenant_id AND l.action='care_task.completed'
                AND l.resource_type='care_task' AND l.resource_id=t.id::text) AS audits
           FROM care_tasks t WHERE t.tenant_id=$1 AND t.id=$2`,
          [tenantId,completionRollbackTaskId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    try{
      const before=await readCompletionRollbackEvidence();
      assert.equal(before.status,"assigned");
      await completionRollbackAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${completionRollbackFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='care_task.completed' THEN
            RAISE EXCEPTION 'CI forced failure after care task completion writes';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await completionRollbackAdminPool.query(`
        CREATE TRIGGER ${completionRollbackTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${completionRollbackFunction}()
      `);
      const failedCompletion=await completionRollbackApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${completionRollbackTaskId}/complete`,
        headers:headers(fieldWorkerToken),
        payload:{completionSummary:"Uji penyelesaian yang harus dibatalkan",
          completionChecklist:["instruction_followed","result_verified"]}
      });
      assert.equal(failedCompletion.statusCode,500,
        `audit failure must abort care task completion; response=${failedCompletion.body}`);
      assert.deepEqual(await readCompletionRollbackEvidence(),before,
        "failed completion must leave task status, completion evidence, activity and audit unchanged");

      // Fail the outbox insert after the business state, activity and audit
      // statements have executed. The outer tenant transaction must roll all
      // of them back, proving the producer is atomic with the business write.
      await completionRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${completionRollbackTrigger} ON tsrfarm.audit_logs`);
      await completionRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${completionRollbackFunction}()`);
      const outboxRollbackTrigger="ci_force_care_task_outbox_failure";
      const outboxRollbackFunction="ci_force_care_task_outbox_failure_fn";
      await completionRollbackAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${outboxRollbackFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.event_type='care_task.completed' THEN
            RAISE EXCEPTION 'CI forced failure during transactional outbox insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await completionRollbackAdminPool.query(`
        CREATE TRIGGER ${outboxRollbackTrigger}
        BEFORE INSERT ON tsrfarm.maintenance_outbox_events
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${outboxRollbackFunction}()
      `);
      const failedOutboxCompletion=await completionRollbackApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/care-tasks/${completionRollbackTaskId}/complete`,
        headers:headers(fieldWorkerToken),
        payload:{completionSummary:"Uji kegagalan outbox harus membatalkan transaksi",
          completionChecklist:["instruction_followed","result_verified"]}
      });
      assert.equal(failedOutboxCompletion.statusCode,500,
        `outbox insert failure must abort care task completion; response=${failedOutboxCompletion.body}`);
      assert.deepEqual(await readCompletionRollbackEvidence(),before,
        "outbox insert failure must roll back task status, completion evidence, activity and audit");
      const outboxEventCount=await completionRollbackAdminPool.query(
        "SELECT count(*)::integer AS count FROM tsrfarm.maintenance_outbox_events WHERE idempotency_key=$1",
        [`care_task.completed:${tenantId}:${completionRollbackTaskId}`]
      );
      assert.equal(outboxEventCount.rows[0].count,0,"failed care task transaction must not leave an outbox event");
      await completionRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${outboxRollbackTrigger} ON tsrfarm.maintenance_outbox_events`);
      await completionRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${outboxRollbackFunction}()`);
    }finally{
      await completionRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${completionRollbackTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await completionRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${completionRollbackFunction}()`).catch(()=>undefined);
      await completionRollbackAdminPool.query("DROP TRIGGER IF EXISTS ci_force_care_task_outbox_failure ON tsrfarm.maintenance_outbox_events").catch(()=>undefined);
      await completionRollbackAdminPool.query("DROP FUNCTION IF EXISTS tsrfarm.ci_force_care_task_outbox_failure_fn()").catch(()=>undefined);
      await completionRollbackAdminPool.end();
      await completionRollbackApp.close();
    }


    // Complete role coverage for assignment, start and completion routes.
    const careLifecycleRoleApp=buildApp(pool);
    try{
      const assignmentRoleTask=await careLifecycleRoleApp.inject({
        method:"POST",url:taskUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000041",
          taskType:"scouting",title:"Care task assignment role matrix",priority:"normal"}
      });
      assert.equal(assignmentRoleTask.statusCode,201);
      const assignmentRoleTaskId=assignmentRoleTask.json().data.id as string;
      const assignmentAuditBeforeDenied=await readCareAuthorizationAuditEvidence();
      for(const [role,token] of [["field_worker",fieldWorkerToken],["viewer",viewerToken]] as const){
        const denied=await careLifecycleRoleApp.inject({
          method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${assignmentRoleTaskId}/assignment`,
          headers:headers(token),payload:{assignedMembershipId:"10000000-0000-4000-8000-000000000116"}
        });
        assert.equal(denied.statusCode,403,`care-task assignment must be denied for ${role}`);
      }
      const assignmentAfterDenials=await careLifecycleRoleApp.inject({
        method:"GET",url:taskUrl,headers:headers(ownerToken)
      });
      assert.equal(assignmentAfterDenials.statusCode,200);
      assert.equal(assignmentAfterDenials.json().data.find((item:{id:string})=>item.id===assignmentRoleTaskId).assignedMembershipId,null,
        "denied assignment attempts must leave the task unassigned");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),assignmentAuditBeforeDenied,
        "denied assignment attempts must not append audit events");

      const invalidAssigneeAssignment=await careLifecycleRoleApp.inject({
        method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${assignmentRoleTaskId}/assignment`,
        headers:headers(ownerToken),
        payload:{assignedMembershipId:"90000000-0000-4000-8000-000000000099"}
      });
      assert.equal(invalidAssigneeAssignment.statusCode,400);
      assert.equal(invalidAssigneeAssignment.json().error.code,"INVALID_ASSIGNEE");
      const unchangedAfterInvalidAssignee=await careLifecycleRoleApp.inject({
        method:"GET",url:taskUrl,headers:headers(ownerToken)
      });
      assert.equal(unchangedAfterInvalidAssignee.json().data.find((item:{id:string})=>
        item.id===assignmentRoleTaskId).assignedMembershipId,null,
        "an invalid assignment target must not change the task assignee");
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),assignmentAuditBeforeDenied,
        "an invalid assignment target must not append an audit event");

      for(const [role,token,assignedMembershipId] of [
        ["admin",adminToken,"10000000-0000-4000-8000-000000000116"],
        ["farm_manager",farmManagerToken,"10000000-0000-4000-8000-000000000115"],
        ["agronomist",agronomistToken,"10000000-0000-4000-8000-000000000111"]
      ] as const){
        const assigned=await careLifecycleRoleApp.inject({
          method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${assignmentRoleTaskId}/assignment`,
          headers:headers(token),payload:{assignedMembershipId}
        });
        assert.equal(assigned.statusCode,200,`care-task assignment must be allowed for ${role}`);
        assert.equal(assigned.json().data.assignedMembershipId,assignedMembershipId);
      }
      const clearedAssignment=await careLifecycleRoleApp.inject({
        method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${assignmentRoleTaskId}/assignment`,
        headers:headers(ownerToken),payload:{assignedMembershipId:null}
      });
      assert.equal(clearedAssignment.statusCode,200);
      assert.equal(clearedAssignment.json().data.status,"open");

      const lifecycleRoles=[
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],["agronomist",agronomistToken]
      ] as const;
      for(let index=0;index<lifecycleRoles.length;index++){
        const [role,token]=lifecycleRoles[index]!;
        const roleTask=await careLifecycleRoleApp.inject({
          method:"POST",url:taskUrl,headers:headers(ownerToken),
          payload:{clientMutationId:`40000000-0000-4000-8000-${String(42+index).padStart(12,"0")}`,
            taskType:"scouting",title:`Care task lifecycle role ${role}`,priority:"normal",
            assignedMembershipId:"10000000-0000-4000-8000-000000000116"}
        });
        assert.equal(roleTask.statusCode,201);
        const roleTaskId=roleTask.json().data.id as string;
        const start=await careLifecycleRoleApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${roleTaskId}/start`,
          headers:headers(token),payload:{}
        });
        assert.equal(start.statusCode,200,`care-task start must be allowed for ${role}`);
        const complete=await careLifecycleRoleApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${roleTaskId}/complete`,
          headers:headers(token),
          payload:{completionSummary:`Completed by ${role}`,
            completionChecklist:["instruction_followed","crop_or_land_inspected","result_verified"]}
        });
        assert.equal(complete.statusCode,200,`care-task completion must be allowed for ${role}`);
        assert.equal(complete.json().data.status,"completed");
      }
      const viewerTask=await careLifecycleRoleApp.inject({
        method:"POST",url:taskUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000046",
          taskType:"scouting",title:"Viewer completion denial",priority:"normal",
          assignedMembershipId:"10000000-0000-4000-8000-000000000116"}
      });
      assert.equal(viewerTask.statusCode,201);
      const viewerTaskId=viewerTask.json().data.id as string;
      const viewerCompletionDenied=await careLifecycleRoleApp.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${viewerTaskId}/complete`,
        headers:headers(viewerToken),
        payload:{completionChecklist:["instruction_followed"]}
      });
      assert.equal(viewerCompletionDenied.statusCode,403);
      const unchangedViewerTask=await careLifecycleRoleApp.inject({
        method:"GET",url:taskUrl,headers:headers(ownerToken)
      });
      assert.equal(unchangedViewerTask.json().data.find((item:{id:string})=>item.id===viewerTaskId).status,"assigned");
    }finally{await careLifecycleRoleApp.close();}

    const completedTaskActivities=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/activities`,
      headers:headers(ownerToken)
    });
    assert.deepEqual(completedTaskActivities.json().data.map((item:{eventType:string})=>item.eventType),
      ["created","started","completed"]);

    const unassignedAttempt=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/start`,
      headers:headers(viewerToken),payload:{}
    });
    assert.equal(unassignedAttempt.statusCode,403);

    const cancellationTaskResponse=await app.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000009",taskType:"weeding",
        title:"Cancel test task",assignedMembershipId:"10000000-0000-4000-8000-000000000116"}
    });
    assert.equal(cancellationTaskResponse.statusCode,201);
    const cancellationTaskId=cancellationTaskResponse.json().data.id as string;
    const cancelUrl=`/api/v1/tenants/${tenantId}/care-tasks/${cancellationTaskId}/cancel`;
    const deniedCancel=await app.inject({
      method:"POST",url:cancelUrl,headers:headers(viewerToken),payload:{reason:"Not authorized"}
    });
    assert.equal(deniedCancel.statusCode,403);
    const fieldWorkerDeniedCancel=await app.inject({
      method:"POST",url:cancelUrl,headers:headers(fieldWorkerToken),
      payload:{reason:"Field worker cannot cancel"}
    });
    assert.equal(fieldWorkerDeniedCancel.statusCode,403);
    const unchangedAfterDeniedCancel=await app.inject({
      method:"GET",url:taskUrl,headers:headers(ownerToken)
    });
    assert.equal(unchangedAfterDeniedCancel.json().data.find((item:{id:string})=>item.id===cancellationTaskId).status,"assigned");
    const deniedCancelAuditClient=await pool.connect();
    try {
      await deniedCancelAuditClient.query("BEGIN");
      await deniedCancelAuditClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const deniedAudit=await deniedCancelAuditClient.query(
        "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task' AND resource_id=$2 AND action='care_task.cancelled'",
        [tenantId,cancellationTaskId]
      );
      assert.equal(deniedAudit.rows[0].count,0,"denied cancellation must not create a success audit record");
      await deniedCancelAuditClient.query("COMMIT");
    } finally {
      deniedCancelAuditClient.release();
    }
    const cancelReadRoles=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of cancelReadRoles){
      const history=await app.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${cancellationTaskId}/activities`,
        headers:headers(token)
      });
      assert.equal(history.statusCode,200,`${role} must have care_task:read access`);
      assert.equal(history.json().data.length,1);
    }
    const cancelActivitiesBefore=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${cancellationTaskId}/activities`,
      headers:headers(ownerToken)
    });
    assert.equal(cancelActivitiesBefore.statusCode,200);
    assert.equal(cancelActivitiesBefore.json().data.length,1);
    assert.equal(cancelActivitiesBefore.json().data[0].eventType,"created");

    const cancellationWriters=[
      ["admin",adminToken,"40000000-0000-4000-8000-00000000000b"],
      ["farm_manager",farmManagerToken,"40000000-0000-4000-8000-00000000000c"],
      ["agronomist",agronomistToken,"40000000-0000-4000-8000-00000000000d"]
    ] as const;
    for(const [role,token,mutationId] of cancellationWriters){
      const createdForRole=await app.inject({
        method:"POST",url:taskUrl,headers:headers(ownerToken),
        payload:{clientMutationId:mutationId,taskType:"scouting",title:`Cancellation role probe ${role}`}
      });
      assert.equal(createdForRole.statusCode,201);
      const roleTaskId=createdForRole.json().data.id as string;
      const roleCancel=await app.inject({
        method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${roleTaskId}/cancel`,
        headers:headers(token),payload:{reason:`Authorized cancellation by ${role} role.`}
      });
      assert.equal(roleCancel.statusCode,200,`${role} must have care_task:write access`);
      assert.equal(roleCancel.json().data.status,"cancelled");
      const roleHistory=await app.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${roleTaskId}/activities`,
        headers:headers(ownerToken)
      });
      assert.deepEqual(roleHistory.json().data.map((event:{eventType:string})=>event.eventType),["created","cancelled"]);
      const roleAuditClient=await pool.connect();
      try{
        await roleAuditClient.query("BEGIN");
        await roleAuditClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const auditCount=await roleAuditClient.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task' AND resource_id=$2 AND action='care_task.cancelled'",
          [tenantId,roleTaskId]
        );
        assert.equal(auditCount.rows[0].count,1,`${role} cancellation must produce one audit event`);
        await roleAuditClient.query("COMMIT");
      }finally{
        roleAuditClient.release();
      }
    }

    const cancelled=await app.inject({
      method:"POST",url:cancelUrl,headers:headers(ownerToken),
      payload:{reason:"Weather conditions changed; work is no longer required."}
    });
    assert.equal(cancelled.statusCode,200);
    assert.equal(cancelled.json().data.status,"cancelled");
    assert.equal(cancelled.json().data.cancellationReason,"Weather conditions changed; work is no longer required.");
    const cancellationReplay=await app.inject({
      method:"POST",url:cancelUrl,headers:headers(ownerToken),
      payload:{reason:"Duplicate cancellation attempt"}
    });
    assert.equal(cancellationReplay.statusCode,409);
    const cancelActivities=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${cancellationTaskId}/activities`,
      headers:headers(ownerToken)
    });
    assert.equal(cancelActivities.statusCode,200);
    assert.equal(cancelActivities.json().data.length,2);
    assert.equal(cancelActivities.json().data[1].eventType,"cancelled");
    assert.equal(cancelActivities.json().data[1].fromStatus,"assigned");
    assert.equal(cancelActivities.json().data[1].toStatus,"cancelled");
    const successfulCancelAuditClient=await pool.connect();
    try {
      await successfulCancelAuditClient.query("BEGIN");
      await successfulCancelAuditClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const successAudit=await successfulCancelAuditClient.query(
        "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='care_task' AND resource_id=$2 AND action='care_task.cancelled'",
        [tenantId,cancellationTaskId]
      );
      assert.equal(successAudit.rows[0].count,1,"successful cancellation must create exactly one audit record");
      await successfulCancelAuditClient.query("COMMIT");
    } finally {
      successfulCancelAuditClient.release();
    }

    const betaTaskUrl=`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/care-tasks`;
    const betaTaskCreated=await app.inject({
      method:"POST",url:betaTaskUrl,headers:headers(betaOwnerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-00000000000a",taskType:"scouting",
        title:"Beta tenant task"}
    });
    assert.equal(betaTaskCreated.statusCode,201);
    const betaTaskId=betaTaskCreated.json().data.id as string;
    // Keep these focused authorization probes on a fresh app instance so
    // unrelated integration requests do not exhaust the per-process limiter.
    const lifecycleProbeApp=buildApp(pool);
    const crossTenantCancel=await lifecycleProbeApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/cancel`,
      headers:headers(ownerToken),payload:{reason:"Cross-tenant cancellation probe"}
    });
    assert.equal(crossTenantCancel.statusCode,404);

    // Probe every remaining lifecycle mutation with a real Beta-owned task.
    // Alpha must not assign, start, or complete the task by guessing its UUID.
    const crossTenantAssignment=await lifecycleProbeApp.inject({
      method:"PATCH",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/assignment`,
      headers:headers(ownerToken),payload:{assignedMembershipId:null}
    });
    assert.equal(crossTenantAssignment.statusCode,404);
    const crossTenantStart=await lifecycleProbeApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/start`,
      headers:headers(ownerToken)
    });
    assert.equal(crossTenantStart.statusCode,404);
    const crossTenantComplete=await lifecycleProbeApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/complete`,
      headers:headers(ownerToken),
      payload:{completionSummary:"Must not complete a foreign tenant task."}
    });
    assert.equal(crossTenantComplete.statusCode,404);

    const betaTaskState=await app.inject({
      method:"GET",url:betaTaskUrl,headers:headers(betaOwnerToken)
    });
    assert.equal(betaTaskState.json().data.find((item:{id:string})=>item.id===betaTaskId).status,"open");
    const betaTaskActivities=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-tasks/${betaTaskId}/activities`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(betaTaskActivities.statusCode,200);
    assert.equal(betaTaskActivities.json().data.length,1);
    assert.equal(betaTaskActivities.json().data[0].eventType,"created");
    assert.equal(betaTaskActivities.json().data.length,1,
      "denied cross-tenant lifecycle mutations must not append task activities");
    const crossTenantActivityRead=await lifecycleProbeApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/activities`,
      headers:headers(ownerToken)
    });
    assert.equal(crossTenantActivityRead.statusCode,404);
    const betaActivityAfterForeignRead=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-tasks/${betaTaskId}/activities`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(betaActivityAfterForeignRead.json().data.length,1);
    await lifecycleProbeApp.close();

    const healthApp=buildApp(pool);
    const healthCaseUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`;
    const healthCaseCreated=await healthApp.inject({
      method:"POST",url:healthCaseUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000011",severity:"high",
        affectedPlantPart:"leaf",symptomSummary:"Leaf yellowing with brown spots",
        firstObservedAt:"2026-12-04T07:00:00+07:00"}
    });
    assert.equal(healthCaseCreated.statusCode,201);
    const healthCaseId=healthCaseCreated.json().data.id as string;

    const treatmentUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/treatments`;

    // A real Beta-owned plant-health case must remain isolated across every
    // nested assessment, status, and follow-up endpoint.
    const betaHealthCaseCreated=await healthApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/plant-health-cases`,
      headers:headers(betaOwnerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000018",severity:"moderate",
        affectedPlantPart:"stem",symptomSummary:"Beta-only stem discoloration",
        firstObservedAt:"2026-12-04T08:00:00+07:00"}
    });
    assert.equal(betaHealthCaseCreated.statusCode,201,JSON.stringify(betaHealthCaseCreated.json()));
    const betaHealthCaseId=betaHealthCaseCreated.json().data.id as string;
    const alphaForeignCaseBase=`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/plant-health-cases/${betaHealthCaseId}`;
    const alphaForeignAssessments=await healthApp.inject({
      method:"GET",url:`${alphaForeignCaseBase}/assessments`,headers:headers(ownerToken)
    });
    assert.equal(alphaForeignAssessments.statusCode,404);
    const alphaForeignAssessmentWrite=await healthApp.inject({
      method:"POST",url:`${alphaForeignCaseBase}/assessments`,headers:headers(ownerToken),
      payload:{assessmentKind:"differential",diagnosisMethod:"manual",
        candidateCauses:[{category:"water",label:"Water stress"}],
        evidenceSummary:"Unauthorized cross-tenant assessment probe"}
    });
    assert.equal(alphaForeignAssessmentWrite.statusCode,404);
    const alphaForeignStatusWrite=await healthApp.inject({
      method:"PATCH",url:`${alphaForeignCaseBase}/status`,headers:headers(ownerToken),
      payload:{status:"monitoring"}
    });
    assert.equal(alphaForeignStatusWrite.statusCode,404);
    const alphaForeignFollowupRead=await healthApp.inject({
      method:"GET",url:`${alphaForeignCaseBase}/followups`,headers:headers(ownerToken)
    });
    assert.equal(alphaForeignFollowupRead.statusCode,404);
    const deniedFollowupMutationId="40000000-0000-4000-8000-000000000019";
    const deniedFollowupObservationMutationId="40000000-0000-4000-8000-000000000020";
    const alphaForeignFollowupWrite=await healthApp.inject({
      method:"POST",url:`${alphaForeignCaseBase}/followups`,headers:headers(ownerToken),
      payload:{clientMutationId:deniedFollowupMutationId,
        observation:{clientMutationId:deniedFollowupObservationMutationId,
          observedAt:"2026-12-07T08:00:00+07:00",summary:"Unauthorized follow-up probe"},
        outcome:"improved",severityAfter:"low",symptomSummary:"Unauthorized follow-up"}
    });
    assert.equal(alphaForeignFollowupWrite.statusCode,404);

    const betaCaseEvidence=await pool.connect();
    try {
      await betaCaseEvidence.query("BEGIN");
      await betaCaseEvidence.query("SELECT set_config('app.tenant_id',$1,true)",[betaTenantId]);
      const unchanged=await betaCaseEvidence.query(
        `SELECT c.case_status,
          (SELECT count(*)::integer FROM plant_health_assessments a WHERE a.tenant_id=c.tenant_id AND a.case_id=c.id) AS assessments,
          (SELECT count(*)::integer FROM plant_health_followups f WHERE f.tenant_id=c.tenant_id AND f.plant_health_case_id=c.id) AS followups,
          (SELECT count(*)::integer FROM observations o WHERE o.tenant_id=c.tenant_id
            AND o.client_mutation_id=$3) AS followup_observations,
          (SELECT count(*)::integer FROM audit_logs l WHERE l.tenant_id=c.tenant_id AND l.resource_id=c.id::text
            AND l.action IN ('plant_health_case.assessment_added','plant_health_case.status_changed')) AS case_audits,
          (SELECT count(*)::integer FROM audit_logs l WHERE l.tenant_id=c.tenant_id
            AND l.action='plant_health_followup.created') AS followup_audits
         FROM plant_health_cases c WHERE c.tenant_id=$1 AND c.id=$2`,
        [betaTenantId,betaHealthCaseId,deniedFollowupObservationMutationId]
      );
      assert.deepEqual(unchanged.rows[0],{case_status:"open",assessments:0,followups:0,followup_observations:0,case_audits:0,followup_audits:0},
        "denied Alpha probes must not mutate Beta case, add assessments/follow-ups, or write case audit events");
      await betaCaseEvidence.query("COMMIT");
    } finally {
      betaCaseEvidence.release();
    }

    const linkedTaskCreated=await healthApp.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000012",taskType:"disease_control",
        title:"Inspect and manage leaf symptoms",plantHealthCaseId:healthCaseId}
    });
    assert.equal(linkedTaskCreated.statusCode,201);
    const linkedTaskId=linkedTaskCreated.json().data.id as string;
    assert.equal(linkedTaskCreated.json().data.plantHealthCaseId,healthCaseId);
    const linkedTaskReplay=await healthApp.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000012",taskType:"disease_control",
        title:"Inspect and manage leaf symptoms",plantHealthCaseId:healthCaseId}
    });
    assert.equal(linkedTaskReplay.statusCode,200);
    assert.equal(linkedTaskReplay.json().data.plantHealthCaseId,healthCaseId);

    // A task already bound to one case cannot be recorded as treatment for
    // another case in the same tenant and planting cycle.
    const alternateHealthCase=await healthApp.inject({
      method:"POST",url:healthCaseUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000034",severity:"moderate",
        affectedPlantPart:"stem",symptomSummary:"Separate stem discoloration",
        firstObservedAt:"2026-12-04T09:00:00+07:00"}
    });
    assert.equal(alternateHealthCase.statusCode,201);
    const alternateHealthCaseId=alternateHealthCase.json().data.id as string;
    const mismatchedTreatmentMutationId="40000000-0000-4000-8000-000000000035";
    const mismatchProbeApp=buildApp(pool);
    try {
      const mismatch=await mismatchProbeApp.inject({
        method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
        payload:{clientMutationId:mismatchedTreatmentMutationId,careTaskId:linkedTaskId,
          plantHealthCaseId:alternateHealthCaseId,treatmentClass:"nutrient",
          materialName:"Compost",appliedAt:"2026-12-05T08:00:00+07:00"}
      });
      assert.equal(mismatch.statusCode,409);
      assert.equal(mismatch.json().error.code,"CARE_TASK_CASE_MISMATCH");
    } finally {
      await mismatchProbeApp.close();
    }
    const mismatchEvidence=await pool.connect();
    try {
      await mismatchEvidence.query("BEGIN");
      await mismatchEvidence.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await mismatchEvidence.query(
        "SELECT count(*)::integer AS count FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,mismatchedTreatmentMutationId]
      );
      assert.equal(absent.rows[0].count,0,
        "a care task cannot be rebound to a different same-cycle health case");
      await mismatchEvidence.query("COMMIT");
    } finally {
      mismatchEvidence.release();
    }

    const treatmentPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000002",
      careTaskId:linkedTaskId,plantHealthCaseId:healthCaseId,
      treatmentClass:"nutrient",materialName:"Compost",
      appliedAt:"2026-12-05T08:00:00+07:00",doseValue:2,doseUnit:"kg"
    };

    // Foreign-tenant cycle identifiers must be rejected before treatment writes.
    const foreignTreatmentMutationId="40000000-0000-4000-8000-000000000010";
    const foreignTreatmentAttempt=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/treatments`,
      headers:headers(agronomistToken),
      payload:{...treatmentPayload,clientMutationId:foreignTreatmentMutationId}
    });
    assert.equal(foreignTreatmentAttempt.statusCode,404);
    const foreignTreatmentCheck=await pool.connect();
    try {
      await foreignTreatmentCheck.query("BEGIN");
      await foreignTreatmentCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await foreignTreatmentCheck.query(
        "SELECT count(*)::integer AS count FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,foreignTreatmentMutationId]
      );
      assert.equal(absent.rows[0].count,0,"foreign-cycle treatment must not persist");
      await foreignTreatmentCheck.query("COMMIT");
    } finally {
      foreignTreatmentCheck.release();
    }

    // Same-tenant object IDs are not sufficient: a care task from one cycle
    // must not be attachable to a treatment recorded against another cycle.
    const secondPlotId="10000000-0000-4000-8000-000000000034";
    const plotFixtureClient=await pool.connect();
    try {
      await plotFixtureClient.query("BEGIN");
      await plotFixtureClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      await plotFixtureClient.query(
        "INSERT INTO plots (id,tenant_id,farm_id,name,status) VALUES ($1,$2,$3,$4,'active')",
        [secondPlotId,tenantId,"10000000-0000-4000-8000-000000000011","CI Alpha Secondary Plot"]
      );
      await plotFixtureClient.query("COMMIT");
    } finally {
      plotFixtureClient.release();
    }
    const secondCycleResponse=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/plots/${secondPlotId}/planting-cycles`,
      headers:headers(ownerToken),payload:{cropId,name:"CI Secondary Rice Cycle",plantedOn:"2026-12-03"}
    });
    assert.equal(secondCycleResponse.statusCode,201);
    const secondCycleId=secondCycleResponse.json().data.id as string;
    const secondCycleActivated=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/status`,
      headers:headers(ownerToken),payload:{status:"active"}
    });
    assert.equal(secondCycleActivated.statusCode,200);
    // A care task from another cycle in the same tenant cannot be used as
    // the source task for an observation under this cycle.
    const mismatchedObservationMutationId="80000000-0000-4000-8000-000000000001";
    const readMismatchedObservationEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT (SELECT count(*)::integer FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2) AS observations, (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND action='observation.created' AND resource_id IN (SELECT id::text FROM observations WHERE tenant_id=$1 AND client_mutation_id=$2)) AS audits",
          [tenantId,mismatchedObservationMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    const mismatchedObservationBefore=await readMismatchedObservationEvidence();
    const mismatchedSourceTaskObservation=await healthApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/observations`,
      headers:headers(ownerToken),
      payload:{clientMutationId:mismatchedObservationMutationId,observedAt:"2026-12-24T03:00:00.000Z",summary:"Cross-cycle source task probe",sourceCareTaskId:taskId}
    });
    assert.equal(mismatchedSourceTaskObservation.statusCode,404,
      "a care task from another planting cycle in the same tenant must not be linked to this observation");
    assert.deepEqual(await readMismatchedObservationEvidence(),mismatchedObservationBefore,
      "rejected cross-cycle observation must not persist an observation or success audit event");
    // A soil sample is owned by both its plot and optional planting cycle.
    // A same-tenant cycle from a different plot must be rejected before insert.
    const soilBoundaryApp=buildApp(pool);
    const mismatchedSoilMutationId="70000000-0000-4000-8000-000000000004";
    const readMismatchedSoilEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT (SELECT count(*)::integer FROM soil_samples WHERE tenant_id=$1 AND client_mutation_id=$2) AS samples, (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND action='soil_sample.created') AS audits",
          [tenantId,mismatchedSoilMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    try{
      const before=await readMismatchedSoilEvidence();
      const mismatchedSoilSample=await soilBoundaryApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/plots/${plotId}/soil-samples`,
        headers:headers(fieldWorkerToken),
        payload:{...soilSamplePayload,clientMutationId:mismatchedSoilMutationId,plantingCycleId:secondCycleId}
      });
      assert.equal(mismatchedSoilSample.statusCode,404,
        "a planting cycle belonging to another plot must not be attached to a soil sample");
      assert.deepEqual(await readMismatchedSoilEvidence(),before,
        "mismatched plot/cycle soil sample must not persist a sample or audit event");
    }finally{await soilBoundaryApp.close();}

    const wrongParentMutationId="40000000-0000-4000-8000-00000000000e";
    const auditCountForTreatment=async()=>{
      const client=await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='treatment_record' AND action='treatment_record.created'",
          [tenantId]
        );
        await client.query("COMMIT");
        return result.rows[0].count as number;
      } finally {
        client.release();
      }
    };
    const auditCountBeforeWrongParent=await auditCountForTreatment();
    const wrongParentTreatment=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/treatments`,
      headers:headers(agronomistToken),
      payload:{...treatmentPayload,clientMutationId:wrongParentMutationId}
    });
    assert.equal(wrongParentTreatment.statusCode,400);
    assert.equal(wrongParentTreatment.json().error.code,"INVALID_CARE_TASK");
    const wrongParentCheck=await pool.connect();
    try {
      await wrongParentCheck.query("BEGIN");
      await wrongParentCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const noTreatment=await wrongParentCheck.query(
        "SELECT count(*)::integer AS count FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,wrongParentMutationId]
      );
      assert.equal(noTreatment.rows[0].count,0,"wrong-parent treatment must not persist");
      await wrongParentCheck.query("COMMIT");
    } finally {
      wrongParentCheck.release();
    }
    assert.equal(await auditCountForTreatment(),auditCountBeforeWrongParent,
      "wrong-parent treatment must not emit a creation audit");

    // Treatment references must be independently tenant- and cycle-scoped.
    // A foreign task or health case UUID must not be attachable to Alpha's cycle.
    const foreignTaskTreatmentMutationId="40000000-0000-4000-8000-000000000031";
    const foreignCaseTreatmentMutationId="40000000-0000-4000-8000-000000000032";
    const treatmentReferenceProbeApp=buildApp(pool);
    try {
      const foreignTaskTreatment=await treatmentReferenceProbeApp.inject({
        method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
        payload:{...treatmentPayload,clientMutationId:foreignTaskTreatmentMutationId,
          careTaskId:betaTaskId,plantHealthCaseId:undefined}
      });
      assert.equal(foreignTaskTreatment.statusCode,400);
      assert.equal(foreignTaskTreatment.json().error.code,"INVALID_CARE_TASK");
      const foreignCaseTreatment=await treatmentReferenceProbeApp.inject({
        method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
        payload:{...treatmentPayload,clientMutationId:foreignCaseTreatmentMutationId,
          careTaskId:undefined,plantHealthCaseId:betaHealthCaseId}
      });
      assert.equal(foreignCaseTreatment.statusCode,400);
      assert.equal(foreignCaseTreatment.json().error.code,"INVALID_PLANT_HEALTH_CASE");
    } finally {
      await treatmentReferenceProbeApp.close();
    }
    const rejectedTreatmentEvidence=await pool.connect();
    try {
      await rejectedTreatmentEvidence.query("BEGIN");
      await rejectedTreatmentEvidence.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await rejectedTreatmentEvidence.query(
        "SELECT count(*)::integer AS count FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[])",
        [tenantId,[foreignTaskTreatmentMutationId,foreignCaseTreatmentMutationId]]
      );
      assert.equal(absent.rows[0].count,0,"foreign treatment references must not persist");
      await rejectedTreatmentEvidence.query("COMMIT");
    } finally {
      rejectedTreatmentEvidence.release();
    }

    // A same-tenant plant-health case from a different cycle is still an
    // invalid treatment parent. Tenant equality alone must not bypass cycle scope.
    const crossCycleCaseTreatmentMutationId="40000000-0000-4000-8000-000000000033";
    const crossCycleTreatmentProbeApp=buildApp(pool);
    try {
      const crossCycleCaseTreatment=await crossCycleTreatmentProbeApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/treatments`,
        headers:headers(agronomistToken),
        payload:{...treatmentPayload,clientMutationId:crossCycleCaseTreatmentMutationId,
          careTaskId:undefined,plantHealthCaseId:healthCaseId}
      });
      assert.equal(crossCycleCaseTreatment.statusCode,400);
      assert.equal(crossCycleCaseTreatment.json().error.code,"INVALID_PLANT_HEALTH_CASE");
    } finally {
      await crossCycleTreatmentProbeApp.close();
    }
    const crossCycleTreatmentEvidence=await pool.connect();
    try {
      await crossCycleTreatmentEvidence.query("BEGIN");
      await crossCycleTreatmentEvidence.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await crossCycleTreatmentEvidence.query(
        "SELECT count(*)::integer AS count FROM treatment_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,crossCycleCaseTreatmentMutationId]
      );
      assert.equal(absent.rows[0].count,0,
        "same-tenant cross-cycle case reference must not persist a treatment");
      await crossCycleTreatmentEvidence.query("COMMIT");
    } finally {
      crossCycleTreatmentEvidence.release();
    }

    const treatment=await healthApp.inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),payload:treatmentPayload});
    assert.equal(treatment.statusCode,201);
    const treatmentId=treatment.json().data.id as string;
    assert.equal(treatment.json().data.plantHealthCaseId,healthCaseId);

    // Exercise the treatment write permission against all six tenant roles.
    // Owner, admin, farm manager and agronomist may write; field worker and
    // viewer must be denied before any treatment or audit row is persisted.
    const treatmentRoleWriteCases=[
      {role:"owner",token:ownerToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000041"},
      {role:"admin",token:adminToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000042"},
      {role:"farm_manager",token:farmManagerToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000043"},
      {role:"field_worker",token:fieldWorkerToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000044"},
      {role:"viewer",token:viewerToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000045"}
    ] as const;
    const treatmentRoleEvidence=async(mutationIds:string[])=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT
            (SELECT count(*)::integer FROM treatment_records
              WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[])) AS treatments,
            (SELECT count(*)::integer FROM audit_logs
              WHERE tenant_id=$1 AND action='treatment_record.created'
                AND resource_id IN (SELECT id::text FROM treatment_records
                  WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[]))) AS audits`,
          [tenantId,mutationIds]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    const treatmentRoleMutationIds=treatmentRoleWriteCases.map(item=>item.mutationId);
    const treatmentRoleBefore=await treatmentRoleEvidence(treatmentRoleMutationIds);
    for(const item of treatmentRoleWriteCases){
      const response=await healthApp.inject({
        method:"POST",url:treatmentUrl,headers:headers(item.token),
        payload:{...treatmentPayload,clientMutationId:item.mutationId,materialName:`Compost ${item.role}`}
      });
      assert.equal(response.statusCode,item.allowed?201:403,
        `treatment:write role contract failed for ${item.role}; response=${response.body}`);
    }
    const treatmentRoleAfter=await treatmentRoleEvidence(treatmentRoleMutationIds);
    assert.deepEqual(treatmentRoleAfter,{treatments:3,audits:3},
      "only owner, admin and farm_manager may persist treatment rows and creation audits");
    assert.equal(treatmentRoleBefore.treatments,0);
    assert.equal(treatmentRoleBefore.audits,0);

    // treatment:read is available to all six roles. The route must scope
    // results by both tenant and planting-cycle parent.
    const treatmentReadCases=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of treatmentReadCases){
      const response=await healthApp.inject({
        method:"GET",url:treatmentUrl,headers:headers(token)
      });
      assert.equal(response.statusCode,200,`treatment:read must be allowed for ${role}`);
      assert.ok(response.json().data.some((row:{id:string})=>row.id===treatmentId),
        `treatment:read for ${role} must return the cycle-owned treatment`);
    }
    const wrongCycleTreatmentRead=await healthApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/treatments`,
      headers:headers(ownerToken)
    });
    assert.equal(wrongCycleTreatmentRead.statusCode,200);
    assert.deepEqual(wrongCycleTreatmentRead.json().data,[],
      "same-tenant different-cycle treatment read must not disclose records");
    const foreignTenantTreatmentRead=await healthApp.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/treatments`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(foreignTenantTreatmentRead.statusCode,200);
    assert.deepEqual(foreignTenantTreatmentRead.json().data,[],
      "a foreign tenant's own cycle must not expose Alpha treatment records");
    const deniedForeignTenantTreatmentRead=await healthApp.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/treatments`,
      headers:headers(ownerToken)
    });
    assert.equal(deniedForeignTenantTreatmentRead.statusCode,403,
      "a tenant member must not read treatments through another tenant's route");
    // Force the treatment audit write to fail after the treatment row is inserted.
    // The treatment record and its audit event must commit or roll back together.
    const treatmentRollbackMutationId="40000000-0000-4000-8000-000000000022";
    const treatmentRollbackApp=buildApp(pool);
    const treatmentRollbackAdminUrl=process.env.DATABASE_URL;
    assert.ok(treatmentRollbackAdminUrl,"disposable integration database URL is required for treatment rollback injection");
    assert.equal(process.env.NODE_ENV,"test","treatment rollback injection must run only in test mode");
    const treatmentRollbackDatabaseName=new URL(treatmentRollbackAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(treatmentRollbackDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "treatment rollback injection is restricted to a disposable test or rehearsal database");
    const treatmentRollbackAdminPool=new Pool({connectionString:treatmentRollbackAdminUrl,max:1});
    const treatmentRollbackTrigger="ci_force_treatment_audit_failure";
    const treatmentRollbackFunction="ci_force_treatment_audit_failure_fn";
    const readTreatmentRollbackEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT
            (SELECT count(*)::integer FROM treatment_records
              WHERE tenant_id=$1 AND client_mutation_id=$2) AS treatments,
            (SELECT count(*)::integer FROM audit_logs
              WHERE tenant_id=$1 AND action='treatment_record.created'
                AND resource_type='treatment_record'
                AND resource_id IN (SELECT id::text FROM treatment_records
                  WHERE tenant_id=$1 AND client_mutation_id=$2)) AS audits`,
          [tenantId,treatmentRollbackMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    try{
      const before=await readTreatmentRollbackEvidence();
      assert.deepEqual(before,{treatments:0,audits:0});
      await treatmentRollbackAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${treatmentRollbackFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='treatment_record.created' THEN
            RAISE EXCEPTION 'CI forced failure after treatment record insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await treatmentRollbackAdminPool.query(`
        CREATE TRIGGER ${treatmentRollbackTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${treatmentRollbackFunction}()
      `);
      const failedTreatment=await treatmentRollbackApp.inject({
        method:"POST",
        url:treatmentUrl,
        headers:headers(agronomistToken),
        payload:{...treatmentPayload,clientMutationId:treatmentRollbackMutationId}
      });
      assert.equal(failedTreatment.statusCode,500,
        `audit failure must abort treatment creation; response=${failedTreatment.body}`);
      assert.deepEqual(await readTreatmentRollbackEvidence(),before,
        "failed treatment creation must not leave a treatment row or success audit event");
    }finally{
      await treatmentRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${treatmentRollbackTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await treatmentRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${treatmentRollbackFunction}()`).catch(()=>undefined);
      await treatmentRollbackAdminPool.end();
      await treatmentRollbackApp.close();
    }

    const linkedTreatmentList=await healthApp.inject({method:"GET",url:treatmentUrl,headers:headers(ownerToken)});
    assert.equal(linkedTreatmentList.statusCode,200);
    assert.equal(linkedTreatmentList.json().data.find((item:{id:string})=>item.id===treatmentId).plantHealthCaseId,healthCaseId);

    const followupUrl=`${healthCaseUrl}/${healthCaseId}/followups`;
    const followupPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000016",
      observation:{clientMutationId:"40000000-0000-4000-8000-000000000015",
        observedAt:"2026-12-06T08:00:00+07:00",summary:"Leaf color improving after compost treatment",
        notes:"New growth is greener; brown spots have not spread."},
      treatmentRecordId:treatmentId,outcome:"improved",severityAfter:"moderate",
      symptomSummary:"Yellowing reduced and new leaves are greener",
      notes:"Recheck again in three days."
    };
    const followup=await healthApp.inject({method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),payload:followupPayload});
    assert.equal(followup.statusCode,201,JSON.stringify(followup.json()));
    const followupObservationId=followup.json().data.observationId as string;

    // Runtime acceptance probes for care-task outcome evaluation GET/POST.
    // Reuse a real, same-cycle observation as baseline; create a dedicated
    // completed task and a follow-up observation linked to that task.
    const outcomeTaskResponse=await healthApp.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"90000000-0000-4000-8000-000000000001",
        taskType:"scouting",title:"Outcome evaluation integration task",
        assignedMembershipId:"10000000-0000-4000-8000-000000000116",
        sourceObservationId:followupObservationId}
    });
    assert.equal(outcomeTaskResponse.statusCode,201,JSON.stringify(outcomeTaskResponse.json()));
    const outcomeTaskId=outcomeTaskResponse.json().data.id as string;
    const outcomeComplete=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${outcomeTaskId}/complete`,
      headers:headers(fieldWorkerToken),
      payload:{completionSummary:"Pemeriksaan selesai untuk uji evaluasi.",completionChecklist:["instruction_followed","result_verified"]}
    });
    assert.equal(outcomeComplete.statusCode,200,JSON.stringify(outcomeComplete.json()));
    const outcomeCompletedAt=new Date(outcomeComplete.json().data.completedAt as string);
    const outcomeFollowupAt=new Date(outcomeCompletedAt.getTime()+60_000);
    const outcomeFollowupResponse=await healthApp.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers:headers(fieldWorkerToken),
      payload:{clientMutationId:"90000000-0000-4000-8000-000000000002",
        observedAt:outcomeFollowupAt.toISOString(),summary:"Observasi tindak lanjut setelah tugas selesai.",
        sourceCareTaskId:outcomeTaskId}
    });
    assert.equal(outcomeFollowupResponse.statusCode,201,JSON.stringify(outcomeFollowupResponse.json()));
    const outcomeFollowupObservationId=outcomeFollowupResponse.json().data.id as string;
    const outcomeUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`;
    const outcomeReadApp=buildApp(pool);
    try{
      for(const [role,token] of [
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const){
        const read=await outcomeReadApp.inject({method:"GET",url:outcomeUrl,headers:headers(token)});
        assert.equal(read.statusCode,200,`outcome evaluation history must be readable by ${role}`);
        assert.deepEqual(read.json().data,[]);
      }
      const foreignTenantOutcomeRead=await outcomeReadApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(foreignTenantOutcomeRead.statusCode,404,
        "outcome evaluation history must not disclose a task from another tenant or cycle");
      const foreignCycleOutcomeRead=await outcomeReadApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/care-tasks/${outcomeTaskId}/outcome-evaluations`,
        headers:headers(ownerToken)
      });
      assert.equal(foreignCycleOutcomeRead.statusCode,404,
        "outcome evaluation history must be scoped to the task's exact planting cycle");
    }finally{await outcomeReadApp.close();}

    const outcomePayload={
      clientMutationId:"90000000-0000-4000-8000-000000000003",
      followupObservationId:outcomeFollowupObservationId,
      outcome:"favorable" as const,
      summary:"Perubahan kondisi dicatat; interpretasi manfaat tetap berdasarkan penilaian agronomis."
    };
    const outcomeDeniedAuditBefore=await readCareAuthorizationAuditEvidence();
    const outcomeWriteApp=buildApp(pool);
    for(const [role,token] of [
        ["farm_manager",farmManagerToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const){
        const denied=await outcomeWriteApp.inject({
          method:"POST",url:outcomeUrl,headers:headers(token),payload:{...outcomePayload,
            clientMutationId:role==="farm_manager"?"90000000-0000-4000-8000-000000000013":
              role==="field_worker"?"90000000-0000-4000-8000-000000000014":"90000000-0000-4000-8000-000000000015"}
        });
        assert.equal(denied.statusCode,403,`care-task outcome assessment must be denied for ${role}`);
      }
      assert.deepEqual(await readCareAuthorizationAuditEvidence(),outcomeDeniedAuditBefore,
        "denied outcome evaluation writes must not append audit events");
      const incompleteTask=await outcomeWriteApp.inject({
        method:"POST",url:taskUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"90000000-0000-4000-8000-000000000004",
          taskType:"scouting",title:"Incomplete outcome task"}
      });
      assert.equal(incompleteTask.statusCode,201);
      const incompleteOutcome=await outcomeWriteApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/${incompleteTask.json().data.id}/outcome-evaluations`,
        headers:headers(ownerToken),payload:{...outcomePayload,clientMutationId:"90000000-0000-4000-8000-000000000005"}
      });
      assert.equal(incompleteOutcome.statusCode,409);
      assert.equal(incompleteOutcome.json().error.code,"CARE_TASK_NOT_COMPLETED");

    const outcomeAdminUrl=process.env.DATABASE_URL;
    assert.ok(outcomeAdminUrl,"disposable integration database URL is required for outcome audit rollback injection");
    assert.equal(process.env.NODE_ENV,"test","outcome audit failure injection must run only in test mode");
    const outcomeDatabaseName=new URL(outcomeAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(outcomeDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "outcome audit rollback injection is restricted to a disposable test or rehearsal database");
    const outcomeAdminPool=new Pool({connectionString:outcomeAdminUrl,max:1});
    const outcomeFailureFunction="ci_force_care_task_outcome_audit_failure_fn";
    const outcomeFailureTrigger="ci_force_care_task_outcome_audit_failure";
    const readOutcomeEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT
            (SELECT count(*)::integer FROM care_task_outcome_evaluations
              WHERE tenant_id=$1 AND care_task_id=$2) AS evaluations,
            (SELECT count(*)::integer FROM audit_logs
              WHERE tenant_id=$1 AND action='care_task.outcome_evaluated'
                AND resource_type='care_task_outcome_evaluation'
                AND resource_id IN (SELECT id::text FROM care_task_outcome_evaluations
                  WHERE tenant_id=$1 AND care_task_id=$2)) AS audits`,
          [tenantId,outcomeTaskId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{
        await client.query("ROLLBACK").catch(()=>undefined);
        client.release();
      }
    };
    try{
      const beforeOutcomeRollback=await readOutcomeEvidence();
      assert.deepEqual(beforeOutcomeRollback,{evaluations:0,audits:0});
      await outcomeAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${outcomeFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='care_task.outcome_evaluated' THEN
            RAISE EXCEPTION 'CI forced failure after care task outcome evaluation insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await outcomeAdminPool.query(`
        CREATE TRIGGER ${outcomeFailureTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${outcomeFailureFunction}()
      `);
      const failedOutcome=await outcomeWriteApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(ownerToken),payload:outcomePayload
      });
      assert.equal(failedOutcome.statusCode,500,
        `audit failure must roll back the outcome evaluation; response=${failedOutcome.body}`);
      assert.deepEqual(await readOutcomeEvidence(),beforeOutcomeRollback,
        "outcome evaluation and audit record must roll back atomically");
    }finally{
      await outcomeAdminPool.query(`DROP TRIGGER IF EXISTS ${outcomeFailureTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await outcomeAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${outcomeFailureFunction}()`).catch(()=>undefined);
      await outcomeAdminPool.end();
      await outcomeWriteApp.close();
    }

    const outcomeOwnerApp=buildApp(pool);
    try{
      const evaluated=await outcomeOwnerApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(ownerToken),payload:outcomePayload
      });
      assert.equal(evaluated.statusCode,201,JSON.stringify(evaluated.json()));
      assert.equal(evaluated.json().data.followupObservationId,outcomeFollowupObservationId);
      assert.equal(evaluated.json().data.baselineObservationId,followupObservationId);
      assert.equal(evaluated.json().data.metricComparisons.length,0);
      const replayedOutcome=await outcomeOwnerApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(agronomistToken),payload:outcomePayload
      });
      assert.equal(replayedOutcome.statusCode,200);
      assert.equal(replayedOutcome.json().replayed,true);
      assert.equal(replayedOutcome.json().data.id,evaluated.json().data.id);
      const adminOutcomeReplay=await outcomeOwnerApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(adminToken),payload:outcomePayload
      });
      assert.equal(adminOutcomeReplay.statusCode,200,
        "admin must be authorized to assess care-task outcomes");
      assert.equal(adminOutcomeReplay.json().replayed,true,
        "admin assessment retry must replay the owner's committed evaluation");
      assert.equal(adminOutcomeReplay.json().data.id,evaluated.json().data.id);

      const changedOutcomeReplay=await outcomeOwnerApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(ownerToken),
        payload:{...outcomePayload,outcome:"mixed"}
      });
      assert.equal(changedOutcomeReplay.statusCode,409);
      assert.equal(changedOutcomeReplay.json().error.code,"IDEMPOTENCY_KEY_REUSED");
      const duplicateFollowup=await outcomeOwnerApp.inject({
        method:"POST",url:outcomeUrl,headers:headers(ownerToken),
        payload:{...outcomePayload,clientMutationId:"90000000-0000-4000-8000-000000000006"}
      });
      assert.equal(duplicateFollowup.statusCode,409);
      assert.equal(duplicateFollowup.json().error.code,"OUTCOME_ALREADY_EVALUATED");
      const finalHistory=await outcomeOwnerApp.inject({
        method:"GET",url:outcomeUrl,headers:headers(viewerToken)
      });
      assert.equal(finalHistory.statusCode,200);
      assert.equal(finalHistory.json().data.length,1);
      assert.equal(finalHistory.json().data[0].id,evaluated.json().data.id);
      const finalEvidence=await readOutcomeEvidence();
      assert.deepEqual(finalEvidence,{evaluations:1,audits:1},
        "one successful outcome evaluation must append exactly one audit event");
    }finally{await outcomeOwnerApp.close();}
    const followupReplay=await healthApp.inject({method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),payload:followupPayload});
    assert.equal(followupReplay.statusCode,200);
    const followupList=await healthApp.inject({method:"GET",url:followupUrl,headers:headers(ownerToken)});
    assert.equal(followupList.statusCode,200);
    assert.equal(followupList.json().data.length,1);
    assert.equal(followupList.json().data[0].outcome,"improved");
    assert.equal(followupList.json().data[0].treatmentMaterial,"Compost");
    const duplicateEvaluation=await healthApp.inject({
      method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),
      payload:{...followupPayload,clientMutationId:"40000000-0000-4000-8000-000000000017",
        observationId:followupObservationId,observation:undefined}
    });
    assert.equal(duplicateEvaluation.statusCode,409);
    assert.equal(duplicateEvaluation.json().error.code,"FOLLOWUP_ALREADY_RECORDED");

    const resolveCase=await healthApp.inject({
      method:"PATCH",url:`${healthCaseUrl}/${healthCaseId}/status`,
      headers:headers(ownerToken),payload:{status:"resolved",resolutionSummary:"Gejala membaik setelah tindak lanjut terverifikasi."}
    });
    assert.equal(resolveCase.statusCode,200);
    const closedCaseReplayApp=buildApp(pool);
    try{
      const closedCaseFollowupReplay=await closedCaseReplayApp.inject({
        method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),payload:followupPayload
      });
      assert.equal(closedCaseFollowupReplay.statusCode,200,
        "an exact follow-up retry must replay after its health case is resolved");
      assert.equal(closedCaseFollowupReplay.json().replayed,true);
      const newClosedCaseFollowup=await closedCaseReplayApp.inject({
        method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),
        payload:{...followupPayload,clientMutationId:"40000000-0000-4000-8000-000000000036",
          symptomSummary:"New follow-up after closure"}
      });
      assert.equal(newClosedCaseFollowup.statusCode,409);
      assert.equal(newClosedCaseFollowup.json().error.code,"CASE_CLOSED");
      const closedCaseFollowupList=await closedCaseReplayApp.inject({
        method:"GET",url:followupUrl,headers:headers(ownerToken)
      });
      assert.equal(closedCaseFollowupList.json().data.length,1,
        "a replay or rejected post-closure write must not append another follow-up");
    }finally{
      await closedCaseReplayApp.close();
    }
    await healthApp.close();

    const analyticsApp=buildApp(pool);
    const analyticsFrom=new Date(Date.now()-30*24*60*60*1000).toISOString();
    const analyticsTo=new Date().toISOString();
    const analyticsUrl=`/api/v1/tenants/${tenantId}/analytics/overview?from=${encodeURIComponent(analyticsFrom)}&to=${encodeURIComponent(analyticsTo)}`;
    const analyticsOverview=await analyticsApp.inject({method:"GET",url:analyticsUrl,headers:headers(viewerToken)});
    assert.equal(analyticsOverview.statusCode,200);
    assert.equal(analyticsOverview.json().data.tenantId,tenantId);
    assert.ok(Number(analyticsOverview.json().data.assets.farms)>=1);
    assert.equal(analyticsOverview.json().data.access.finance,true);
    for (const [role,token] of [
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken]
    ] as const) {
      const authorizedAnalytics=await analyticsApp.inject({
        method:"GET",url:analyticsUrl,headers:headers(token)
      });
      assert.equal(authorizedAnalytics.statusCode,200,`${role} must read tenant analytics`);
      assert.equal(authorizedAnalytics.json().data.access.finance,true,
        `${role} has ledger:read and may read financial analytics`);
    }
    const agronomistAnalytics=await analyticsApp.inject({
      method:"GET",url:analyticsUrl,headers:headers(agronomistToken)
    });
    assert.equal(agronomistAnalytics.statusCode,200);
    assert.equal(agronomistAnalytics.json().data.access.finance,true);
    assert.ok(Array.isArray(agronomistAnalytics.json().data.economicsByCurrency));
    const analyticsTrends=await analyticsApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/analytics/trends?bucket=week&from=${encodeURIComponent(analyticsFrom)}&to=${encodeURIComponent(analyticsTo)}`,
      headers:headers(viewerToken)
    });
    assert.equal(analyticsTrends.statusCode,200);
    assert.equal(analyticsTrends.json().bucket,"week");
    assert.ok(Array.isArray(analyticsTrends.json().data));
    const analyticsInvalidRange=await analyticsApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/analytics/trends?from=2024-01-01T00%3A00%3A00.000Z&to=${encodeURIComponent(analyticsTo)}`,
      headers:headers(viewerToken)
    });
    assert.equal(analyticsInvalidRange.statusCode,400);
    const analyticsForbidden=await analyticsApp.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/analytics/overview`,headers:headers(fieldWorkerToken)
    });
    assert.equal(analyticsForbidden.statusCode,403);
    const analyticsCrossTenant=await analyticsApp.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/analytics/overview`,headers:headers(viewerToken)
    });
    assert.equal(analyticsCrossTenant.statusCode,403);
    await analyticsApp.close();

    const treatmentReplay=await app.inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),payload:treatmentPayload});
    assert.equal(treatmentReplay.statusCode,200);
    const treatmentConflict=await app.inject({
      method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
      payload:{...treatmentPayload,materialName:"Different material"}
    });
    assert.equal(treatmentConflict.statusCode,409);

    const harvestPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000003",
      harvestedAt:"2026-12-10T09:00:00+07:00",quantityGross:12,quantityNet:10,
      rejectedQuantity:2,quantityUnit:"kg",grade:"A"
    };
    const harvestUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests`;

    // Force the audit append to fail after the harvest row is inserted. The
    // entire operation must roll back on the restricted runtime connection.
    const rollbackHarvestMutationId="40000000-0000-4000-8000-000000000019";
    const harvestRollbackAdminUrl=process.env.DATABASE_URL;
    assert.ok(harvestRollbackAdminUrl,"disposable integration database URL is required for harvest rollback injection");
    assert.equal(process.env.NODE_ENV,"test","harvest rollback injection must run only in test mode");
    const harvestRollbackDatabaseName=new URL(harvestRollbackAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(harvestRollbackDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "harvest rollback injection is restricted to a disposable test or rehearsal database");
    const harvestRollbackAdminPool=new Pool({connectionString:harvestRollbackAdminUrl,max:1});
    const harvestRollbackApp=buildApp(pool);
    const harvestRollbackTrigger="ci_force_harvest_audit_failure";
    const harvestRollbackFunction="ci_force_harvest_audit_failure_fn";
    const readHarvestRollbackEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT (SELECT count(*)::integer FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2) AS harvests, (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND action='harvest_record.created' AND resource_id IN (SELECT id::text FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2)) AS audits",
          [tenantId,rollbackHarvestMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    try{
      await harvestRollbackAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${harvestRollbackFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='harvest_record.created' THEN
            RAISE EXCEPTION 'CI forced failure after harvest record insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await harvestRollbackAdminPool.query(`
        CREATE TRIGGER ${harvestRollbackTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${harvestRollbackFunction}()
      `);
      const before=await readHarvestRollbackEvidence();
      const failedHarvest=await harvestRollbackApp.inject({
        method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),
        payload:{...harvestPayload,clientMutationId:rollbackHarvestMutationId}
      });
      assert.equal(failedHarvest.statusCode,500,
        `audit failure must abort harvest record creation; response=${failedHarvest.body}`);
      assert.deepEqual(await readHarvestRollbackEvidence(),before,
        "failed harvest must leave neither a harvest record nor a successful audit event");
    }finally{
      await harvestRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${harvestRollbackTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await harvestRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${harvestRollbackFunction}()`).catch(()=>undefined);
      await harvestRollbackAdminPool.end();
      await harvestRollbackApp.close();
    }

    // A cycle belonging to another tenant cannot receive harvest records.
    const foreignHarvestMutationId="40000000-0000-4000-8000-000000000011";
    const foreignHarvestAttempt=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/harvests`,
      headers:headers(fieldWorkerToken),
      payload:{...harvestPayload,clientMutationId:foreignHarvestMutationId}
    });
    assert.equal(foreignHarvestAttempt.statusCode,404);
    const foreignHarvestCheck=await pool.connect();
    try {
      await foreignHarvestCheck.query("BEGIN");
      await foreignHarvestCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await foreignHarvestCheck.query(
        "SELECT count(*)::integer AS count FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,foreignHarvestMutationId]
      );
      assert.equal(absent.rows[0].count,0,"foreign-cycle harvest must not persist");
      await foreignHarvestCheck.query("COMMIT");
    } finally {
      foreignHarvestCheck.release();
    }
    const harvest=await app.inject({method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),payload:harvestPayload});
    assert.equal(harvest.statusCode,201);
    const harvestId=harvest.json().data.id as string;
    const harvestRoleProbeApp=buildApp(pool);
    try{
      const harvestRoleWriteCases=[
        {role:"owner",token:ownerToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000051"},
        {role:"admin",token:adminToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000052"},
        {role:"farm_manager",token:farmManagerToken,allowed:true,mutationId:"40000000-0000-4000-8000-000000000053"},
        {role:"agronomist",token:agronomistToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000054"},
        {role:"viewer",token:viewerToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000055"}
      ] as const;
      const harvestRoleEvidence=async(mutationIds:string[])=>{
        const client=await pool.connect();
        try{
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
          const result=await client.query(
            `SELECT
              (SELECT count(*)::integer FROM harvest_records
                WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[])) AS harvests,
              (SELECT count(*)::integer FROM audit_logs
                WHERE tenant_id=$1 AND action='harvest_record.created'
                  AND resource_id IN (SELECT id::text FROM harvest_records
                    WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[]))) AS audits`,
            [tenantId,mutationIds]
          );
          await client.query("COMMIT");
          return result.rows[0];
        }finally{client.release();}
      };
      const harvestRoleMutationIds=harvestRoleWriteCases.map(item=>item.mutationId);
      const harvestRoleBefore=await harvestRoleEvidence(harvestRoleMutationIds);
      for(const item of harvestRoleWriteCases){
        const response=await harvestRoleProbeApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/harvests`,headers:headers(item.token),
          payload:{...harvestPayload,clientMutationId:item.mutationId,
            quantityGross:8,quantityNet:7,rejectedQuantity:1,grade:"B"}
        });
        assert.equal(response.statusCode,item.allowed?201:403,
          `harvest:write role contract failed for ${item.role}; response=${response.body}`);
      }
      assert.deepEqual(await harvestRoleEvidence(harvestRoleMutationIds),{harvests:3,audits:3},
        "only owner, admin and farm_manager may create harvest records beyond field_worker");
      assert.equal(harvestRoleBefore.harvests,0);
      assert.equal(harvestRoleBefore.audits,0);
  
      // Create a same-tenant harvest in another cycle so collection reads prove
      // parent-cycle isolation against a real record, not only an empty fixture.
      const secondCycleHarvestMutationId="40000000-0000-4000-8000-000000000056";
      const secondCycleHarvest=await harvestRoleProbeApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/harvests`,
        headers:headers(ownerToken),
        payload:{...harvestPayload,clientMutationId:secondCycleHarvestMutationId,
          quantityGross:5,quantityNet:5,rejectedQuantity:0}
      });
      assert.equal(secondCycleHarvest.statusCode,201);
      const secondCycleHarvestId=secondCycleHarvest.json().data.id as string;
  
      // harvest:read is available to all six roles; each response must remain
      // scoped to the requested tenant and planting-cycle parent.
      const harvestReadCases=[
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
      ] as const;
      for(const [role,token] of harvestReadCases){
        const response=await harvestRoleProbeApp.inject({method:"GET",url:harvestUrl,headers:headers(token)});
        assert.equal(response.statusCode,200,`harvest:read must be allowed for ${role}`);
        assert.ok(response.json().data.some((row:{id:string})=>row.id===harvestId),
          `harvest:read for ${role} must return the requested cycle's harvest`);
        assert.ok(!response.json().data.some((row:{id:string})=>row.id===secondCycleHarvestId),
          `harvest:read for ${role} must not disclose a harvest from another cycle`);
      }
      const secondCycleHarvestRead=await harvestRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/harvests`,
        headers:headers(ownerToken)
      });
      assert.equal(secondCycleHarvestRead.statusCode,200);
      assert.equal(secondCycleHarvestRead.json().data.length,4,
      "second-cycle harvest collection must include its three permitted role-probe writes and the owner-created record");
    assert.ok(secondCycleHarvestRead.json().data.some((row:{id:string})=>row.id===secondCycleHarvestId));
      const foreignTenantHarvestRead=await harvestRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/harvests`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(foreignTenantHarvestRead.statusCode,200);
      assert.deepEqual(foreignTenantHarvestRead.json().data,[]);
      const deniedForeignTenantHarvestRead=await harvestRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/harvests`,
        headers:headers(ownerToken)
      });
      assert.equal(deniedForeignTenantHarvestRead.statusCode,403);
  
  
    }finally{await harvestRoleProbeApp.close();}
    const harvestReplay=await app.inject({method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),payload:harvestPayload});
    assert.equal(harvestReplay.statusCode,200);

    const harvestConflict=await app.inject({
      method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),
      payload:{...harvestPayload,quantityGross:13}
    });
    assert.equal(harvestConflict.statusCode,409);
    const invalidHarvest=await app.inject({
      method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),
      payload:{...harvestPayload,clientMutationId:"40000000-0000-4000-8000-000000000004",quantityNet:99}
    });
    assert.equal(invalidHarvest.statusCode,400);
    const unreconciledHarvestMutationId="40000000-0000-4000-8000-000000000013";
    const unreconciledHarvest=await app.inject({
      method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),
      payload:{...harvestPayload,clientMutationId:unreconciledHarvestMutationId,quantityNet:10,rejectedQuantity:4}
    });
    assert.equal(unreconciledHarvest.statusCode,400);
    assert.equal(unreconciledHarvest.json().error.code,"HARVEST_QUANTITY_RECONCILIATION_FAILED");
    const unreconciledHarvestCheck=await pool.connect();
    try{
      await unreconciledHarvestCheck.query("BEGIN");
      await unreconciledHarvestCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await unreconciledHarvestCheck.query(
        "SELECT count(*)::integer AS count FROM harvest_records WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,unreconciledHarvestMutationId]
      );
      assert.equal(absent.rows[0].count,0,"unreconciled harvest quantities must not persist");
      await unreconciledHarvestCheck.query("COMMIT");
    }finally{
      unreconciledHarvestCheck.release();
    }

    stockApp=buildApp(pool);
    const stockLotUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests/${harvestId}/stock-lot`;
    const stockLotPayload={
      clientMutationId:"50000000-0000-4000-8000-000000000001",
      lotCode:"HARVEST-2026-001",notes:"Hasil panen diterima untuk persediaan"
    };
    // A harvest from this tenant but a different planting cycle must not
    // be receivable as stock under the wrong parent cycle.
    const wrongCycleStockReceiptMutationId="50000000-0000-4000-8000-000000000007";
    const readWrongCycleReceiptEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT (SELECT count(*)::integer FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2) AS lots, (SELECT count(*)::integer FROM harvest_stock_movements WHERE tenant_id=$1 AND source_harvest_record_id=$2) AS movements, (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND resource_type='harvest_stock_lot' AND resource_id IN (SELECT id::text FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2)) AS audits, (SELECT count(*)::integer FROM harvest_stock_lots WHERE tenant_id=$1 AND client_mutation_id=$3) AS receipts",
          [tenantId,harvestId,wrongCycleStockReceiptMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    const wrongCycleStockReceiptBefore=await readWrongCycleReceiptEvidence();
    const wrongCycleStockReceipt=await stockApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/harvests/${harvestId}/stock-lot`,
      headers:headers(fieldWorkerToken),
      payload:{...stockLotPayload,clientMutationId:wrongCycleStockReceiptMutationId}
    });
    assert.equal(wrongCycleStockReceipt.statusCode,404,
      "a harvest record must not be received as stock under another cycle in the same tenant");
    assert.deepEqual(await readWrongCycleReceiptEvidence(),wrongCycleStockReceiptBefore,
      "wrong-cycle harvest receipt must not create a lot, movement, audit event or idempotency receipt");

    const readStockReceiptEvidence=async(mutationId:string)=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          `SELECT
            (SELECT count(*)::integer FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2) AS lots,
            (SELECT count(*)::integer FROM harvest_stock_movements WHERE tenant_id=$1 AND source_harvest_record_id=$2) AS movements,
            (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND resource_type='harvest_stock_lot'
              AND resource_id IN (SELECT id::text FROM harvest_stock_lots WHERE tenant_id=$1 AND harvest_record_id=$2)) AS audits,
            (SELECT count(*)::integer FROM harvest_stock_lots WHERE tenant_id=$1 AND client_mutation_id=$3) AS receipts,
            (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND resource_type='harvest_stock_lot'
              AND action='harvest_stock_lot.received') AS auditEvents`,
          [tenantId,harvestId,mutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    const foreignTenantStockReceiptMutationId="50000000-0000-4000-8000-000000000008";
    const beforeForeignTenantStockReceipt=await readStockReceiptEvidence(foreignTenantStockReceiptMutationId);
    const foreignTenantStockReceipt=await stockApp.inject({
      method:"POST",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/harvests/${harvestId}/stock-lot`,
      headers:headers(betaOwnerToken),
      payload:{...stockLotPayload,clientMutationId:foreignTenantStockReceiptMutationId}
    });
    assert.equal(foreignTenantStockReceipt.statusCode,404,
      "a harvest UUID owned by another tenant must not be receivable into a foreign tenant's stock");
    assert.deepEqual(await readStockReceiptEvidence(foreignTenantStockReceiptMutationId),beforeForeignTenantStockReceipt,
      "foreign-tenant stock receipt must not create a lot, movement, audit event or idempotency receipt");

    for(const [role,token,mutationId] of [
      ["agronomist",agronomistToken,"50000000-0000-4000-8000-000000000009"],
      ["viewer",viewerToken,"50000000-0000-4000-8000-000000000010"]
    ] as const){
      const beforeDeniedStockReceipt=await readStockReceiptEvidence(mutationId);
      const deniedStockReceipt=await stockApp.inject({
        method:"POST",url:stockLotUrl,headers:headers(token),
        payload:{...stockLotPayload,clientMutationId:mutationId}
      });
      assert.equal(deniedStockReceipt.statusCode,403,`${role} must not create harvest stock receipts without harvest:write`);
      assert.deepEqual(await readStockReceiptEvidence(mutationId),beforeDeniedStockReceipt,
        `${role} denied stock receipt must not create a lot, movement, audit event or idempotency receipt`);
    }

    // Prove stock-lot receipt is atomic at both write boundaries:
    // after the lot insert (movement failure) and after lot+movement (audit failure).
    const stockLotRollbackDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(stockLotRollbackDatabaseUrl,"disposable integration database URL is required for stock-lot rollback injection");
    assert.equal(process.env.NODE_ENV,"test","stock-lot rollback injection must run only in test mode");
    const stockLotRollbackDatabaseName=new URL(stockLotRollbackDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(stockLotRollbackDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "stock-lot rollback injection is restricted to a disposable test or rehearsal database");
    for(const failure of [
      {
        label:"movement",
        table:"harvest_stock_movements",
        mutationId:"50000000-0000-4000-8000-000000000011",
        functionName:"ci_force_harvest_stock_lot_movement_failure_fn",
        triggerName:"ci_force_harvest_stock_lot_movement_failure"
      },
      {
        label:"audit",
        table:"audit_logs",
        mutationId:"50000000-0000-4000-8000-000000000012",
        functionName:"ci_force_harvest_stock_lot_audit_failure_fn",
        triggerName:"ci_force_harvest_stock_lot_audit_failure"
      }
    ] as const){
      const adminPool=new Pool({connectionString:stockLotRollbackDatabaseUrl,max:1});
      try{
        await adminPool.query(`
          CREATE OR REPLACE FUNCTION tsrfarm.${failure.functionName}()
          RETURNS trigger LANGUAGE plpgsql AS $ci$
          BEGIN
            ${failure.label==="movement"
              ? `IF NEW.movement_type='receipt' AND NEW.source_harvest_record_id='${harvestId}' THEN
                   RAISE EXCEPTION 'CI forced failure after harvest stock lot insert';
                 END IF;`
              : `IF NEW.action='harvest_stock_lot.received' AND NEW.resource_type='harvest_stock_lot' THEN
                   RAISE EXCEPTION 'CI forced failure after harvest stock movement insert';
                 END IF;`}
            RETURN NEW;
          END;
          $ci$;
        `);
        await adminPool.query(`
          CREATE TRIGGER ${failure.triggerName}
          BEFORE INSERT ON tsrfarm.${failure.table}
          FOR EACH ROW EXECUTE FUNCTION tsrfarm.${failure.functionName}()
        `);
        const before=await readStockReceiptEvidence(failure.mutationId);
        const failed=await stockApp.inject({
          method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),
          payload:{...stockLotPayload,clientMutationId:failure.mutationId}
        });
        assert.equal(failed.statusCode,500,
          `injected ${failure.label} failure must abort stock-lot receipt; response=${failed.body}`);
        assert.deepEqual(await readStockReceiptEvidence(failure.mutationId),before,
          `failed ${failure.label} write must roll back lot, movement, audit and idempotency evidence together`);
      }finally{
        await adminPool.query(`DROP TRIGGER IF EXISTS ${failure.triggerName} ON tsrfarm.${failure.table}`).catch(()=>undefined);
        await adminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${failure.functionName}()`).catch(()=>undefined);
        await adminPool.end();
      }
    }

    const stockLot=await stockApp.inject({
      method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),payload:stockLotPayload
    });
    assert.equal(stockLot.statusCode,201);
    const stockLotId=stockLot.json().data.id as string;
    assert.equal(Number(stockLot.json().data.quantityReceived),10);
    assert.equal(Number(stockLot.json().data.quantityAvailable),10);
    const stockLotReplay=await stockApp.inject({
      method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),payload:stockLotPayload
    });
    assert.equal(stockLotReplay.statusCode,200);
    assert.equal(stockLotReplay.json().replayed,true);
    const duplicateStockReceipt=await stockApp.inject({
      method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),
      payload:{...stockLotPayload,clientMutationId:"50000000-0000-4000-8000-000000000003"}
    });
    assert.equal(duplicateStockReceipt.statusCode,409);
    assert.equal(duplicateStockReceipt.json().error.code,"HARVEST_ALREADY_STOCKED");

    const stockLotsUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots`;
    const stockLotsBeforeSale=await stockApp.inject({method:"GET",url:stockLotsUrl,headers:headers(viewerToken)});
    assert.equal(stockLotsBeforeSale.statusCode,200);
    assert.equal(stockLotsBeforeSale.json().data.length,1);
    assert.equal(Number(stockLotsBeforeSale.json().data[0].quantityAvailable),10);

    // The stock-lot listing is a harvest:read surface. Verify the complete
    // reviewed tenant-role contract and that parent-cycle/tenant scoping is
    // applied to the collection endpoint, not only to individual sale routes.
    const stockLotReadRoleMatrix=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["field_worker",fieldWorkerToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of stockLotReadRoleMatrix){
      const response=await stockApp.inject({
        method:"GET",url:stockLotsUrl,headers:headers(token)
      });
      assert.equal(response.statusCode,200, `${role} stock-lot listing must match harvest:read policy`);
      assert.equal(response.json().data.length,1);
      assert.equal(response.json().data[0].id,stockLotId);
    }
    const foreignTenantStockLots=await stockApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/stock-lots`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(foreignTenantStockLots.statusCode,200);
    assert.deepEqual(foreignTenantStockLots.json().data,[],
      "a valid foreign tenant and cycle must not disclose another tenant's stock lot");
    const wrongCycleStockLots=await stockApp.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/stock-lots`,
      headers:headers(viewerToken)
    });
    assert.equal(wrongCycleStockLots.statusCode,200);
    assert.deepEqual(wrongCycleStockLots.json().data,[],
      "stock-lot collection must not include lots owned by another cycle in the same tenant");

    const salesUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots/${stockLotId}/sales`;
    const salePayload={
      clientMutationId:"50000000-0000-4000-8000-000000000002",
      quantity:3,unitPrice:15000,currency:"IDR",buyerName:"Pembeli Uji",
      soldAt:"2026-12-10T10:30:00+07:00"
    };
    // A different tenant cannot read or sell an Alpha stock lot by guessing
    // its UUID, even when it supplies a valid Beta cycle and owner identity.
    const foreignTenantSalesUrl=`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/stock-lots/${stockLotId}/sales`;
    const foreignStockLotRead=await stockApp.inject({
      method:"GET",url:foreignTenantSalesUrl,headers:headers(betaOwnerToken)
    });
    assert.equal(foreignStockLotRead.statusCode,404);
    const foreignSaleMutationId="50000000-0000-4000-8000-000000000005";
    const foreignStockSale=await stockApp.inject({
      method:"POST",url:foreignTenantSalesUrl,headers:headers(betaOwnerToken),
      payload:{...salePayload,clientMutationId:foreignSaleMutationId}
    });
    assert.equal(foreignStockSale.statusCode,404);
    const foreignStockSaleCheck=await pool.connect();
    try {
      await foreignStockSaleCheck.query("BEGIN");
      await foreignStockSaleCheck.query("SELECT set_config('app.tenant_id',$1,true)",[betaTenantId]);
      const absentSale=await foreignStockSaleCheck.query(
        "SELECT count(*)::integer AS count FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2",
        [betaTenantId,foreignSaleMutationId]
      );
      assert.equal(absentSale.rows[0].count,0,"foreign stock-lot sale must not persist");
      const absentLedger=await foreignStockSaleCheck.query(
        "SELECT count(*)::integer AS count FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",
        [betaTenantId,foreignSaleMutationId]
      );
      assert.equal(absentLedger.rows[0].count,0,"foreign stock-lot sale must not post a ledger entry");
      await foreignStockSaleCheck.query("COMMIT");
    } finally {
      foreignStockSaleCheck.release();
    }

    const readDeniedSaleEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const evidence=await client.query(
          `SELECT l.quantity_available,l.status,
            (SELECT count(*)::integer FROM harvest_stock_sales
             WHERE tenant_id=$1 AND stock_lot_id=$2) AS sales,
            (SELECT count(*)::integer FROM harvest_stock_movements
             WHERE tenant_id=$1 AND stock_lot_id=$2) AS movements,
            (SELECT count(*)::integer FROM farm_ledger_entries
             WHERE tenant_id=$1 AND planting_cycle_id=$3 AND category='harvest-sale') AS sale_ledger,
            (SELECT count(*)::integer FROM audit_logs
             WHERE tenant_id=$1 AND (
               (resource_type='harvest_stock_sale' AND action='harvest_stock_sale.created')
               OR (resource_type='farm_ledger_entry' AND action='farm_ledger_entry.created')
             )) AS sale_audits
           FROM harvest_stock_lots l
           WHERE l.tenant_id=$1 AND l.planting_cycle_id=$3 AND l.id=$2`,
          [tenantId,stockLotId,cycleId]
        );
        assert.equal(evidence.rows.length,1,"stock lot evidence must exist");
        await client.query("COMMIT");
        return evidence.rows[0];
      }finally{client.release();}
    };
    // A stock lot from one planting cycle must not be exposed through another
    // cycle in the same tenant. Tenant equality alone is not sufficient: the
    // parent/child cycle relationship is part of the object authorization boundary.
    const sameTenantWrongCycleSalesUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/stock-lots/${stockLotId}/sales`;
    const sameTenantWrongCycleEvidenceBefore=await readDeniedSaleEvidence();
    const sameTenantWrongCycleRead=await stockApp.inject({
      method:"GET",url:sameTenantWrongCycleSalesUrl,headers:headers(viewerToken)
    });
    assert.equal(sameTenantWrongCycleRead.statusCode,404,
      "a stock lot must not be readable through a different planting cycle in the same tenant");
    const sameTenantWrongCycleMutationId="50000000-0000-4000-8000-000000000006";
    const sameTenantWrongCycleSale=await stockApp.inject({
      method:"POST",url:sameTenantWrongCycleSalesUrl,headers:headers(ownerToken),
      payload:{...salePayload,clientMutationId:sameTenantWrongCycleMutationId}
    });
    assert.equal(sameTenantWrongCycleSale.statusCode,404,
      "a stock lot must not be sold through a different planting cycle in the same tenant");
    assert.deepEqual(await readDeniedSaleEvidence(),sameTenantWrongCycleEvidenceBefore,
      "same-tenant wrong-cycle stock-lot probes must not change stock, sales, movements, ledger or audit evidence");
    const wrongCycleSaleReceiptCheck=await pool.connect();
    try{
      await wrongCycleSaleReceiptCheck.query("BEGIN");
      await wrongCycleSaleReceiptCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await wrongCycleSaleReceiptCheck.query(
        "SELECT count(*)::integer AS count FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,sameTenantWrongCycleMutationId]
      );
      assert.equal(absent.rows[0].count,0,
        "same-tenant wrong-cycle sale must not persist an idempotency receipt");
      await wrongCycleSaleReceiptCheck.query("COMMIT");
    }finally{
      wrongCycleSaleReceiptCheck.release();
    }

    const deniedStockSaleRoles=[
      ["agronomist",agronomistToken],
      ["field_worker",fieldWorkerToken],
      ["viewer",viewerToken]
    ] as const;
    for(const [role,token] of deniedStockSaleRoles){
      const beforeDeniedStockSale=await readDeniedSaleEvidence();
      const deniedStockSale=await stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(token),payload:salePayload
      });
      assert.equal(deniedStockSale.statusCode,403, `${role} must not post harvest-sale ledger revenue`);
      assert.deepEqual(await readDeniedSaleEvidence(),beforeDeniedStockSale,
        `${role} denied stock sale must not decrement stock, create a sale or movement, post ledger revenue, or append success audit events`);
    }
    const sale=await stockApp.inject({
      method:"POST",url:salesUrl,headers:headers(ownerToken),payload:salePayload
    });
    assert.equal(sale.statusCode,201);
    assert.equal(Number(sale.json().data.amount),45000);
    assert.equal(sale.json().data.quantityUnit,"kg");
    assert.equal(Number(sale.json().data.remainingQuantity),7);
    const saleHistory=await stockApp!.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots/${stockLotId}/sales`,
      headers:headers(viewerToken)
    });
    assert.equal(saleHistory.statusCode,200);
    assert.equal(saleHistory.json().data.length,1);
    assert.equal(Number(saleHistory.json().data[0].amount),45000);
    const saleReplay=await stockApp.inject({
      method:"POST",url:salesUrl,headers:headers(ownerToken),payload:salePayload
    });
    assert.equal(saleReplay.statusCode,200);
    assert.equal(saleReplay.json().replayed,true);

    // Two simultaneous requests carrying the same idempotency key and payload
    // must produce one sale and one set of financial/stock side effects.
    const sameMutationId="50000000-0000-4000-8000-000000000012";
    const sameMutationPayload={...salePayload,clientMutationId:sameMutationId,
      quantity:1,unitPrice:12500,buyerName:"Pembeli Idempotent"};
    const sameMutationBefore=await readDeniedSaleEvidence();
    const sameMutationResults=await Promise.all([
      stockApp.inject({method:"POST",url:salesUrl,headers:headers(ownerToken),payload:sameMutationPayload}),
      stockApp.inject({method:"POST",url:salesUrl,headers:headers(ownerToken),payload:sameMutationPayload})
    ]);
    assert.deepEqual(sameMutationResults.map(result=>result.statusCode).sort((a,b)=>a-b),[200,201],
      "concurrent identical mutation requests must yield one creation and one replay");
    assert.equal(sameMutationResults.filter(result=>result.json().replayed===false).length,1);
    assert.equal(sameMutationResults.filter(result=>result.json().replayed===true).length,1);
    const sameMutationAfter=await readDeniedSaleEvidence();
    assert.equal(Number(sameMutationAfter.quantity_available),Number(sameMutationBefore.quantity_available)-1,
      "same idempotency key must decrement stock exactly once");
    assert.equal(Number(sameMutationAfter.sales)-Number(sameMutationBefore.sales),1,
      "same idempotency key must create one sale row");
    assert.equal(Number(sameMutationAfter.movements)-Number(sameMutationBefore.movements),1,
      "same idempotency key must create one stock movement");
    assert.equal(Number(sameMutationAfter.sale_ledger)-Number(sameMutationBefore.sale_ledger),1,
      "same idempotency key must post one revenue ledger entry");
    assert.equal(Number(sameMutationAfter.sale_audits)-Number(sameMutationBefore.sale_audits),2,
      "same idempotency key must append exactly the sale and ledger audit events");

    const saleConflict=await stockApp.inject({
      method:"POST",url:salesUrl,headers:headers(ownerToken),
      payload:{...salePayload,quantity:2}
    });
    assert.equal(saleConflict.statusCode,409);
    const oversell=await stockApp.inject({
      method:"POST",url:salesUrl,headers:headers(ownerToken),
      payload:{...salePayload,clientMutationId:"50000000-0000-4000-8000-000000000004",quantity:8}
    });
    assert.equal(oversell.statusCode,409);
    assert.equal(oversell.json().error.code,"INSUFFICIENT_HARVEST_STOCK");
    const stockLotsAfterSale=await stockApp.inject({method:"GET",url:stockLotsUrl,headers:headers(viewerToken)});
    assert.equal(stockLotsAfterSale.statusCode,200);
    assert.equal(Number(stockLotsAfterSale.json().data[0].quantityAvailable),6,
      "the initial sale and one idempotent replayed mutation must decrement stock exactly four units in total");

    const stockMovementCheck=await pool.connect();
    try{
      await stockMovementCheck.query("BEGIN");
      await stockMovementCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const movements=await stockMovementCheck.query(
        "SELECT movement_type,quantity_delta FROM harvest_stock_movements WHERE tenant_id=$1 AND stock_lot_id=$2 ORDER BY created_at",
        [tenantId,stockLotId]
      );
      assert.equal(movements.rows.length,3);
      assert.equal(movements.rows[0].movement_type,"receipt");
      assert.equal(Number(movements.rows[0].quantity_delta),10);
      assert.equal(movements.rows[1].movement_type,"sale");
      assert.equal(Number(movements.rows[1].quantity_delta),-3);
      assert.equal(movements.rows[2].movement_type,"sale");
      assert.equal(Number(movements.rows[2].quantity_delta),-1);
      const linkedRevenue=await stockMovementCheck.query(
        "SELECT count(*)::integer AS count,sum(amount)::numeric AS amount FROM farm_ledger_entries WHERE tenant_id=$1 AND harvest_record_id=$2 AND category='harvest-sale'",
        [tenantId,harvestId]
      );
      assert.equal(linkedRevenue.rows[0].count,2);
      assert.equal(Number(linkedRevenue.rows[0].amount),57500);
      await stockMovementCheck.query("COMMIT");
    }finally{
      stockMovementCheck.release();
    }

    const ledgerPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000005",
      entryType:"revenue",category:"harvest-sale",amount:250000,currency:"IDR",
      occurredAt:"2026-12-10T10:00:00+07:00",harvestRecordId:harvestId
    };
    const ledgerUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/ledger`;

    // A foreign tenant's cycle is not a valid ledger target, even with a
    // same-tenant harvest ID supplied as the source.
    const foreignLedgerMutationId="40000000-0000-4000-8000-000000000012";
    const foreignLedgerAttempt=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/ledger`,
      headers:headers(ownerToken),
      payload:{...ledgerPayload,clientMutationId:foreignLedgerMutationId}
    });
    assert.equal(foreignLedgerAttempt.statusCode,404);
    const foreignLedgerCheck=await pool.connect();
    try {
      await foreignLedgerCheck.query("BEGIN");
      await foreignLedgerCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await foreignLedgerCheck.query(
        "SELECT count(*)::integer AS count FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,foreignLedgerMutationId]
      );
      assert.equal(absent.rows[0].count,0,"foreign-cycle ledger entry must not persist");
      await foreignLedgerCheck.query("COMMIT");
    } finally {
      foreignLedgerCheck.release();
    }
    // Force audit failure after the ledger entry INSERT is attempted. A
    // failed accounting write must not leave an un-audited ledger row.
    const rollbackLedgerMutationId="40000000-0000-4000-8000-000000000020";
    const ledgerRollbackAdminUrl=process.env.DATABASE_URL;
    assert.ok(ledgerRollbackAdminUrl,"disposable integration database URL is required for ledger rollback injection");
    assert.equal(process.env.NODE_ENV,"test","ledger rollback injection must run only in test mode");
    const ledgerRollbackDatabaseName=new URL(ledgerRollbackAdminUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(ledgerRollbackDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "ledger rollback injection is restricted to a disposable test or rehearsal database");
    const ledgerRollbackAdminPool=new Pool({connectionString:ledgerRollbackAdminUrl,max:1});
    const ledgerRollbackApp=buildApp(pool);
    const ledgerRollbackTrigger="ci_force_ledger_entry_audit_failure";
    const ledgerRollbackFunction="ci_force_ledger_entry_audit_failure_fn";
    const readLedgerRollbackEvidence=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT (SELECT count(*)::integer FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2) AS entries, (SELECT count(*)::integer FROM audit_logs WHERE tenant_id=$1 AND action='farm_ledger_entry.created' AND resource_id IN (SELECT id::text FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2)) AS audits",
          [tenantId,rollbackLedgerMutationId]
        );
        await client.query("COMMIT");
        return result.rows[0];
      }finally{client.release();}
    };
    try{
      await ledgerRollbackAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${ledgerRollbackFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='farm_ledger_entry.created' THEN
            RAISE EXCEPTION 'CI forced failure after ledger entry insert';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await ledgerRollbackAdminPool.query(`
        CREATE TRIGGER ${ledgerRollbackTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${ledgerRollbackFunction}()
      `);
      const before=await readLedgerRollbackEvidence();
      const failedLedger=await ledgerRollbackApp.inject({
        method:"POST",url:ledgerUrl,headers:headers(ownerToken),
        payload:{...ledgerPayload,clientMutationId:rollbackLedgerMutationId,amount:12345,
          description:"Uji rollback ledger"}
      });
      assert.equal(failedLedger.statusCode,500,
        `audit failure must abort ledger entry creation; response=${failedLedger.body}`);
      assert.deepEqual(await readLedgerRollbackEvidence(),before,
        "failed ledger entry must leave neither accounting row nor successful audit event");
    }finally{
      await ledgerRollbackAdminPool.query(`DROP TRIGGER IF EXISTS ${ledgerRollbackTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await ledgerRollbackAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${ledgerRollbackFunction}()`).catch(()=>undefined);
      await ledgerRollbackAdminPool.end();
      await ledgerRollbackApp.close();
    }

    const ledger=await app.inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),payload:ledgerPayload});
    assert.equal(ledger.statusCode,201);

    const ledgerRoleProbeApp=buildApp(pool);
    try{
      // The primary owner write already created the canonical ledger row.
      // Admin and farm_manager must pass the write permission gate; replaying
      // the exact idempotency request proves access without changing totals.
      const ledgerRoleWriteCases=[
        {role:"admin",token:adminToken,allowed:true,mutationId:ledgerPayload.clientMutationId},
        {role:"farm_manager",token:farmManagerToken,allowed:true,mutationId:ledgerPayload.clientMutationId},
        {role:"agronomist",token:agronomistToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000063"},
        {role:"field_worker",token:fieldWorkerToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000064"},
        {role:"viewer",token:viewerToken,allowed:false,mutationId:"40000000-0000-4000-8000-000000000065"}
      ] as const;
      const deniedLedgerMutationIds=ledgerRoleWriteCases.filter(item=>!item.allowed).map(item=>item.mutationId);
      const ledgerRoleEvidence=async()=>{
        const client=await pool.connect();
        try{
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
          const result=await client.query(
            `SELECT
              (SELECT count(*)::integer FROM farm_ledger_entries
                WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[])) AS entries,
              (SELECT count(*)::integer FROM audit_logs
                WHERE tenant_id=$1 AND action='farm_ledger_entry.created'
                  AND resource_id IN (SELECT id::text FROM farm_ledger_entries
                    WHERE tenant_id=$1 AND client_mutation_id=ANY($2::uuid[]))) AS audits`,
            [tenantId,deniedLedgerMutationIds]
          );
          await client.query("COMMIT");
          return result.rows[0];
        }finally{client.release();}
      };
      const ledgerRoleBefore=await ledgerRoleEvidence();
      for(const item of ledgerRoleWriteCases){
        const response=await ledgerRoleProbeApp.inject({
          method:"POST",url:ledgerUrl,headers:headers(item.token),
          payload:item.allowed?ledgerPayload:{...ledgerPayload,clientMutationId:item.mutationId}
        });
        if(item.allowed){
          assert.equal(response.statusCode,200,
            `ledger:write must be allowed for ${item.role}; response=${response.body}`);
          assert.equal(response.json().replayed,true,
            `authorized ${item.role} exact retry must replay the committed ledger row`);
          assert.equal(response.json().data.id,ledger.json().data.id);
        }else{
          assert.equal(response.statusCode,403,
            `ledger:write must be denied for ${item.role}; response=${response.body}`);
        }
      }
      assert.deepEqual(await ledgerRoleEvidence(),{entries:0,audits:0},
        "denied ledger roles must not persist entries or successful audit events");
      assert.deepEqual(ledgerRoleBefore,{entries:0,audits:0});

      // ledger:read belongs to every role except field_worker.
      const ledgerReadCases=[
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["viewer",viewerToken]
      ] as const;
      for(const [role,token] of ledgerReadCases){
        const response=await ledgerRoleProbeApp.inject({
          method:"GET",url:ledgerUrl,headers:headers(token)
        });
        assert.equal(response.statusCode,200,`ledger:read must be allowed for ${role}`);
        assert.ok(response.json().data.some((row:{id:string})=>row.id===ledger.json().data.id),
          `ledger:read for ${role} must return the cycle-owned ledger entry`);
      }
      const deniedFieldWorkerLedgerRead=await ledgerRoleProbeApp.inject({
        method:"GET",url:ledgerUrl,headers:headers(fieldWorkerToken)
      });
      assert.equal(deniedFieldWorkerLedgerRead.statusCode,403,
        "field_worker must not read ledger entries");
      const secondaryCycleLedgerRead=await ledgerRoleProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/ledger`,
        headers:headers(ownerToken)
      });
      assert.equal(secondaryCycleLedgerRead.statusCode,200);
      assert.deepEqual(secondaryCycleLedgerRead.json().data,[],
        "secondary cycle ledger must not disclose entries from the primary cycle");
      const foreignTenantLedgerRead=await ledgerRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/ledger`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(foreignTenantLedgerRead.statusCode,200);
      assert.deepEqual(foreignTenantLedgerRead.json().data,[]);
      const deniedForeignTenantLedgerRead=await ledgerRoleProbeApp.inject({
        method:"GET",url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/ledger`,
        headers:headers(ownerToken)
      });
      assert.equal(deniedForeignTenantLedgerRead.statusCode,403);
    }finally{await ledgerRoleProbeApp.close();}


    // A harvest record from another cycle in the same tenant is not a valid
    // source for this cycle's ledger entry; reject before insert/audit.
    const wrongCycleLedgerMutationId="40000000-0000-4000-8000-00000000000f";
    const ledgerAuditCount=async()=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const result=await client.query(
          "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type='farm_ledger_entry' AND action='farm_ledger_entry.created'",
          [tenantId]
        );
        await client.query("COMMIT");
        return result.rows[0].count as number;
      }finally{
        client.release();
      }
    };
    const ledgerAuditBeforeWrongCycle=await ledgerAuditCount();
    const wrongCycleLedger=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/ledger`,
      headers:headers(ownerToken),
      payload:{...ledgerPayload,clientMutationId:wrongCycleLedgerMutationId}
    });
    assert.equal(wrongCycleLedger.statusCode,400);
    assert.equal(wrongCycleLedger.json().error.code,"INVALID_LEDGER_SOURCE");
    const wrongCycleLedgerCheck=await pool.connect();
    try{
      await wrongCycleLedgerCheck.query("BEGIN");
      await wrongCycleLedgerCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await wrongCycleLedgerCheck.query(
        "SELECT count(*)::integer AS count FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,wrongCycleLedgerMutationId]
      );
      assert.equal(absent.rows[0].count,0,"wrong-cycle ledger source must not persist");
      await wrongCycleLedgerCheck.query("COMMIT");
    }finally{
      wrongCycleLedgerCheck.release();
    }
    assert.equal(await ledgerAuditCount(),ledgerAuditBeforeWrongCycle,
      "wrong-cycle ledger source must not emit a creation audit");

    // A treatment record from another planting cycle in the same tenant
    // cannot be attached as a cost source to this cycle's ledger.
    const wrongCycleTreatmentLedgerMutationId="40000000-0000-4000-8000-000000000036";
    const treatmentLedgerProbeApp=buildApp(pool);
    try{
      const wrongCycleTreatmentLedger=await treatmentLedgerProbeApp.inject({
        method:"POST",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/ledger`,
        headers:headers(ownerToken),
        payload:{clientMutationId:wrongCycleTreatmentLedgerMutationId,entryType:"cost",
          category:"treatment",amount:15000,currency:"IDR",
          occurredAt:"2026-12-10T10:00:00+07:00",treatmentRecordId:treatmentId}
      });
      assert.equal(wrongCycleTreatmentLedger.statusCode,400);
      assert.equal(wrongCycleTreatmentLedger.json().error.code,"INVALID_LEDGER_SOURCE");
    }finally{
      await treatmentLedgerProbeApp.close();
    }
    const wrongCycleTreatmentLedgerCheck=await pool.connect();
    try{
      await wrongCycleTreatmentLedgerCheck.query("BEGIN");
      await wrongCycleTreatmentLedgerCheck.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const absent=await wrongCycleTreatmentLedgerCheck.query(
        "SELECT count(*)::integer AS count FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,wrongCycleTreatmentLedgerMutationId]
      );
      assert.equal(absent.rows[0].count,0,
        "wrong-cycle treatment source must not persist a ledger entry");
      await wrongCycleTreatmentLedgerCheck.query("COMMIT");
    }finally{
      wrongCycleTreatmentLedgerCheck.release();
    }
    assert.equal(await ledgerAuditCount(),ledgerAuditBeforeWrongCycle,
      "wrong-cycle treatment source must not emit a creation audit");

    const ledgerReplay=await app.inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),payload:ledgerPayload});
    assert.equal(ledgerReplay.statusCode,200);
    const ledgerConflict=await app.inject({
      method:"POST",url:ledgerUrl,headers:headers(ownerToken),
      payload:{...ledgerPayload,amount:260000}
    });
    assert.equal(ledgerConflict.statusCode,409);
    const economics=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/economics`,
      headers:headers(viewerToken)
    });
    assert.equal(economics.statusCode,200);
    assert.equal(economics.json().data[0].currency,"IDR");
    assert.equal(Number(economics.json().data[0].totalRevenue),307500,
      "economics revenue must include the original ledger entry and both distinct stock sales");

    const performance=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`,
      headers:headers(viewerToken)
    });
    assert.equal(performance.statusCode,200);
    assert.equal(performance.json().data.plantingCycleId,cycleId);
    assert.equal(performance.json().data.status,"active");
    assert.equal(typeof performance.json().data.observations,"number");
    assert.equal(typeof performance.json().data.careTasks.total,"number");
    assert.ok(Array.isArray(performance.json().data.harvestByUnit));
    assert.ok(Array.isArray(performance.json().data.harvestQualityByGrade));
    assert.deepEqual(performance.json().data.harvestQualityByGrade,[{
      grade:"A",unit:"kg",records:1,gross:12,netRecorded:10,rejected:2
    }]);
    assert.deepEqual(performance.json().data.harvestSalesByGrade,[{
      grade:"A",unit:"kg",currency:"IDR",saleCount:2,quantitySold:4,revenue:57500
    }]);
    assert.deepEqual(performance.json().data.harvestReconciliation,[{
      harvestRecordId:harvestId,grade:"A",unit:"kg",expectedStockQuantity:10,receivedQuantity:10,
      soldQuantity:4,availableQuantity:6,movementNetQuantity:6,movementSoldQuantity:4,
      receiptVariance:0,movementBalanceVariance:0,salesVariance:0,movementSalesVariance:0,
      saleCount:2,salesLedgerEntryCount:2,salesLedgerMismatchCount:0,salesMovementMismatchCount:0,orphanSalesLedgerEntryCount:0,orphanSalesMovementCount:0,receiptMovementCount:1,receiptMovementVariance:0,orphanReceiptMovementCount:0,status:"balanced"
    }]);
    assert.ok(Array.isArray(performance.json().data.economics));
    const profitability=performance.json().data.profitabilityByCurrency.find((row:{currency:string})=>row.currency==="IDR");
    assert.ok(profitability,"cycle profitability must be grouped by currency");
    assert.equal(Number(profitability.totalCost)>0,true);
    assert.equal(Number(profitability.realizedRevenue),307500);
    assert.equal(Number(profitability.harvestSalesRevenue),57500);
    assert.equal(Number(profitability.harvestSalesLedgerRevenue),57500);
    assert.equal(Number(profitability.salesLedgerVariance),0,
      "recorded stock sales and the immutable harvest-sale ledger posting must reconcile");
    assert.equal(Number(profitability.netProfit),
      Number(profitability.realizedRevenue)-Number(profitability.totalCost));
    assert.equal(Number(profitability.marginPct),
      Number(((Number(profitability.realizedRevenue)-Number(profitability.totalCost))/Number(profitability.realizedRevenue)*100).toFixed(2)));
    const portfolioResponse=await app.inject({method:"GET",url:`/api/v1/tenants/${tenantId}/command-center`,headers:headers(ownerToken)});
    assert.equal(portfolioResponse.statusCode,200);
    const portfolioCycle=portfolioResponse.json().data.cycleProfitability.find((row:{plantingCycleId:string;currency:string})=>
      row.plantingCycleId===cycleId&&row.currency==="IDR");
    assert.ok(portfolioCycle,"command center exposes profitability by planting cycle");
    assert.equal(Number(portfolioCycle.totalCost),Number(profitability.totalCost));
    assert.equal(Number(portfolioCycle.realizedRevenue),Number(profitability.realizedRevenue));
    assert.equal(Number(portfolioCycle.netProfit),Number(profitability.netProfit));
    assert.ok(portfolioCycle.linkedCostEntries>=1);
    assert.ok(Number(portfolioCycle.linkedCostAmount)>0);
    assert.equal(portfolioCycle.unlinkedCostEntries,0);
    assert.equal(Number(portfolioCycle.unlinkedCostAmount),0);
    assert.ok(Array.isArray(performance.json().data.costByCategory));
    assert.ok(performance.json().data.costByCategory.length>0);
    const inputCostTrace=performance.json().data.costAttribution.find((row:{sourceType:string;category:string})=>
      row.sourceType==="farm_input"&&row.category==="farm-input-consumption");
    assert.ok(inputCostTrace,"farm input consumption cost must link back to its input item");
    assert.equal(inputCostTrace.sourceName,"Pupuk uji integrasi");
    assert.equal(Number(inputCostTrace.totalCost),600);
    assert.equal(inputCostTrace.traceability,"linked");
    assert.ok(performance.json().data.costAttribution.every((row:{traceability:string})=>
      ["linked","unlinked"].includes(row.traceability)));
    assert.ok(Array.isArray(performance.json().data.stockByUnit));
    assert.equal(performance.json().data.stockByUnit[0].unit,"kg");
    assert.equal(performance.json().data.stockByUnit[0].orphanLots,0);
    assert.equal(Number(performance.json().data.stockByUnit[0].available),6);
    assert.equal(Number(performance.json().data.stockByUnit[0].sold),4);
    assert.equal(performance.json().data.access.finance,true);
    assert.equal(performance.json().data.access.inventory,true);

    // Operational cycle access must not disclose financial or stock aggregates
    // to a field worker who has cycle:read but does not have ledger:read.
    const fieldWorkerPerformance=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`,
      headers:headers(fieldWorkerToken)
    });
    assert.equal(fieldWorkerPerformance.statusCode,200);
    assert.equal(fieldWorkerPerformance.json().data.economics,null);
    assert.equal(fieldWorkerPerformance.json().data.profitabilityByCurrency,null);
    assert.equal(fieldWorkerPerformance.json().data.costByCategory,null);
    assert.equal(fieldWorkerPerformance.json().data.costAttribution,null);
    assert.equal(fieldWorkerPerformance.json().data.stockByUnit,null);
    assert.deepEqual(fieldWorkerPerformance.json().data.access,{finance:false,inventory:false});
    assert.ok(Array.isArray(fieldWorkerPerformance.json().data.harvestByUnit),
      "field workers retain access to operational harvest quantities");
    assert.deepEqual(fieldWorkerPerformance.json().data.harvestQualityByGrade,performance.json().data.harvestQualityByGrade,
      "harvest quality remains operational data and is available without financial permissions");
    assert.equal(fieldWorkerPerformance.json().data.harvestSalesByGrade,null,
      "grade-linked sales quantities and revenue remain behind ledger:read");
    assert.equal(fieldWorkerPerformance.json().data.harvestReconciliation,null,
      "stock reconciliation remains behind the inventory/finance permission boundary");


    const cycleReadProbeApp=buildApp(pool);
    try{
      const economicsUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/economics`;
      // Economics requires ledger:read; every role except field_worker has it.
      const economicsReadCases=[
        ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
        ["agronomist",agronomistToken],["viewer",viewerToken]
      ] as const;
      for(const [role,token] of economicsReadCases){
        const response=await cycleReadProbeApp.inject({
          method:"GET",url:economicsUrl,headers:headers(token)
        });
        assert.equal(response.statusCode,200,`economics read must be allowed for ${role}`);
        const idr=response.json().data.find((item:{currency:string})=>item.currency==="IDR");
        assert.ok(idr,`economics for ${role} must return the tenant's IDR aggregate`);
        assert.equal(Number(idr.totalRevenue),307500);
      }
      const fieldWorkerEconomics=await cycleReadProbeApp.inject({
        method:"GET",url:economicsUrl,headers:headers(fieldWorkerToken)
      });
      assert.equal(fieldWorkerEconomics.statusCode,403,
        "field_worker must not read financial economics");
      const secondaryEconomics=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/economics`,
        headers:headers(ownerToken)
      });
      assert.equal(secondaryEconomics.statusCode,200);
      assert.deepEqual(secondaryEconomics.json().data,[],
        "economics must not disclose ledger aggregates from another planting cycle");
      const betaEconomics=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/economics`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(betaEconomics.statusCode,200);
      assert.deepEqual(betaEconomics.json().data,[]);
      const deniedForeignEconomics=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/economics`,
        headers:headers(ownerToken)
      });
      assert.equal(deniedForeignEconomics.statusCode,403);

      const performanceUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`;
      // cycle:read is granted to all six roles. Finance and inventory fields
      // remain separately gated by ledger:read.
      const performanceReadCases=[
        ["owner",ownerToken,true],["admin",adminToken,true],["farm_manager",farmManagerToken,true],
        ["agronomist",agronomistToken,true],["field_worker",fieldWorkerToken,false],
        ["viewer",viewerToken,true]
      ] as const;
      for(const [role,token,hasFinance] of performanceReadCases){
        const response=await cycleReadProbeApp.inject({
          method:"GET",url:performanceUrl,headers:headers(token)
        });
        assert.equal(response.statusCode,200,`performance read must be allowed for ${role}`);
        assert.equal(response.json().data.plantingCycleId,cycleId);
        assert.equal(response.json().data.access.finance,hasFinance);
        assert.equal(response.json().data.access.inventory,hasFinance);
        if(hasFinance){
          assert.ok(Array.isArray(response.json().data.economics),
            `financial economics must be available to ${role}`);
        }else{
          assert.equal(response.json().data.economics,null,
            "field worker cycle access must not expose financial aggregates");
          assert.equal(response.json().data.profitabilityByCurrency,null);
          assert.equal(response.json().data.stockByUnit,null);
        }
      }
      const secondaryPerformance=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/performance`,
        headers:headers(ownerToken)
      });
      assert.equal(secondaryPerformance.statusCode,200);
      assert.equal(secondaryPerformance.json().data.plantingCycleId,secondCycleId);
      assert.equal(secondaryPerformance.json().data.harvestByUnit.reduce(
        (sum:number,row:{gross:number|string})=>sum+Number(row.gross),0),29,
        "secondary cycle performance must aggregate only its own four harvest records");
      const betaPerformance=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/performance`,
        headers:headers(betaOwnerToken)
      });
      assert.equal(betaPerformance.statusCode,200);
      assert.equal(betaPerformance.json().data.plantingCycleId,betaCycleId);
      assert.deepEqual(betaPerformance.json().data.harvestByUnit,[]);
      const deniedForeignPerformance=await cycleReadProbeApp.inject({
        method:"GET",
        url:`/api/v1/tenants/${betaTenantId}/planting-cycles/${betaCycleId}/performance`,
        headers:headers(ownerToken)
      });
      assert.equal(deniedForeignPerformance.statusCode,403);
    }finally{await cycleReadProbeApp.close();}

    const commandCenterUrl=`/api/v1/tenants/${tenantId}/command-center`;
    const commandCenter=await app.inject({
      method:"GET",url:commandCenterUrl,headers:headers(ownerToken)
    });
    assert.equal(commandCenter.statusCode,200);
    const commandData=commandCenter.json().data;
    assert.equal(typeof commandData.asOf,"string");
    assert.ok(commandData.cycleSummary.active>=1);
    assert.equal(commandData.inputInventory.activeItems,1);
    assert.equal(commandData.inputInventory.lowStockCount,0);
    assert.ok(Array.isArray(commandData.harvestStock));
    const commandFinance=commandData.financials.find((row:{currency:string})=>row.currency==="IDR");
    assert.ok(commandFinance);
    assert.equal(Number(commandFinance.totalRevenue),307500,
      "command center revenue must reconcile with all committed stock sales");
    assert.equal(Number(commandFinance.grossMargin),
      Number(commandFinance.totalRevenue)-Number(commandFinance.totalCost));
    assert.equal(commandData.access.finance,true);

    // A field worker can use the farm command center but must not receive
    // financial or input-inventory details without ledger:read.
    const fieldCommandCenter=await app.inject({
      method:"GET",url:commandCenterUrl,headers:headers(fieldWorkerToken)
    });
    assert.equal(fieldCommandCenter.statusCode,200);
    assert.equal(fieldCommandCenter.json().data.financials,null);
    assert.equal(fieldCommandCenter.json().data.cycleProfitability,null);
    assert.equal(fieldCommandCenter.json().data.inputInventory,null);
    assert.equal(fieldCommandCenter.json().data.access.finance,false);
    assert.ok(fieldCommandCenter.json().data.careAlerts);
    assert.equal(fieldCommandCenter.json().data.access.care,true);

    // Exercise the same registered command-center route under the remaining
    // tenant roles using isolated app instances to avoid shared rate-limit state.
    const commandCenterRoleCases=[
      ["admin",adminToken,true],["farm_manager",farmManagerToken,true],
      ["agronomist",agronomistToken,true],["viewer",viewerToken,true]
    ] as const;
    const commandCenterRoleApps=commandCenterRoleCases.map(()=>buildApp(pool));
    try{
      const roleResponses=await Promise.all(commandCenterRoleApps.map((probe,i)=>
        probe.inject({method:"GET",url:commandCenterUrl,headers:headers(commandCenterRoleCases[i][1])})
      ));
      for(let i=0;i<roleResponses.length;i++){
        const [role,_token,canReadLedger]=commandCenterRoleCases[i];
        const response=roleResponses[i];
        assert.equal(response.statusCode,200,`${role} must read the tenant command center`);
        assert.equal(response.json().data.access.finance,canReadLedger);
        assert.equal(response.json().data.financials===null,!canReadLedger);
        assert.equal(response.json().data.inputInventory===null,!canReadLedger);
        assert.ok(response.json().data.careAlerts,
          `${role} has care_task:read and must receive care alerts`);
      }
    }finally{
      await Promise.all(commandCenterRoleApps.map(probe=>probe.close()));
    }

    const crossTenantCommandCenterApp=buildApp(pool);
    try{
      const crossTenantCommandCenter=await crossTenantCommandCenterApp.inject({
        method:"GET",url:commandCenterUrl,headers:headers(betaOwnerToken)
      });
      assert.equal(crossTenantCommandCenter.statusCode,403,
        "a Beta owner cannot read Alpha command-center aggregates");
    }finally{
      await crossTenantCommandCenterApp.close();
    }

    // Analytics overview and trends are read-only tenant routes. Verify the
    // analytics capability matrix, foreign-tenant denial and bounded periods.
    const analyticsQuery="from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-25T23%3A59%3A59.000Z&bucket=day";
    const analyticsOverviewUrl=`/api/v1/tenants/${tenantId}/analytics/overview?${analyticsQuery}`;
    const analyticsTrendsUrl=`/api/v1/tenants/${tenantId}/analytics/trends?${analyticsQuery}`;
    const analyticsAllowedRoles=[
      ["owner",ownerToken],["admin",adminToken],["farm_manager",farmManagerToken],
      ["agronomist",agronomistToken],["viewer",viewerToken]
    ] as const;
    for(const [role,token] of analyticsAllowedRoles){
      const analyticsProbe=buildApp(pool);
      try{
        const overview=await analyticsProbe.inject({
          method:"GET",url:analyticsOverviewUrl,headers:headers(token)
        });
        assert.equal(overview.statusCode,200,`${role} must read tenant analytics overview`);
        assert.equal(overview.json().data.tenantId,tenantId);
        assert.equal(overview.json().data.access.finance,true);
        assert.ok(Array.isArray(overview.json().data.economicsByCurrency));
        const trends=await analyticsProbe.inject({
          method:"GET",url:analyticsTrendsUrl,headers:headers(token)
        });
        assert.equal(trends.statusCode,200,`${role} must read tenant analytics trends`);
        assert.ok(Array.isArray(trends.json().data));
        assert.equal(trends.json().metricVersion,"1.0.0");
      }finally{
        await analyticsProbe.close();
      }
    }

    const fieldWorkerAnalyticsApp=buildApp(pool);
    try{
      const [overview,trends]=await Promise.all([
        fieldWorkerAnalyticsApp.inject({method:"GET",url:analyticsOverviewUrl,headers:headers(fieldWorkerToken)}),
        fieldWorkerAnalyticsApp.inject({method:"GET",url:analyticsTrendsUrl,headers:headers(fieldWorkerToken)})
      ]);
      assert.equal(overview.statusCode,403,"field_worker must not read analytics overview");
      assert.equal(trends.statusCode,403,"field_worker must not read analytics trends");
    }finally{
      await fieldWorkerAnalyticsApp.close();
    }

    const betaAnalyticsApp=buildApp(pool);
    try{
      const [overview,trends]=await Promise.all([
        betaAnalyticsApp.inject({method:"GET",url:analyticsOverviewUrl,headers:headers(betaOwnerToken)}),
        betaAnalyticsApp.inject({method:"GET",url:analyticsTrendsUrl,headers:headers(betaOwnerToken)})
      ]);
      assert.equal(overview.statusCode,403,"Beta owner must not read Alpha analytics overview");
      assert.equal(trends.statusCode,403,"Beta owner must not read Alpha analytics trends");
    }finally{
      await betaAnalyticsApp.close();
    }

    const invalidAnalyticsPeriod=await app.inject({
      method:"GET",
      url:`/api/v1/tenants/${tenantId}/analytics/overview?from=2025-01-01T00%3A00%3A00.000Z&to=2026-12-25T23%3A59%3A59.000Z`,
      headers:headers(ownerToken)
    });
    assert.equal(invalidAnalyticsPeriod.statusCode,400);
    assert.equal(invalidAnalyticsPeriod.json().error.code,"INVALID_ANALYTICS_PERIOD");

    // Concurrent farm-input consumption must serialize on the inventory item:
    // only one 10-unit request can consume the remaining 16 units.
    const farmInputConcurrencyApp=buildApp(pool);
    const concurrentOverspendMutationIds=[
      "60000000-0000-4000-8000-000000000020",
      "60000000-0000-4000-8000-000000000021"
    ];
    const concurrentConflictMutationId="60000000-0000-4000-8000-000000000022";
    const readConcurrentInputEvidence=async(mutationIds:string[])=>{
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const movements=await client.query(
          `SELECT count(*)::integer AS count,
            count(DISTINCT ledger_entry_id)::integer AS ledger_count,
            COALESCE(sum(quantity_delta),0)::numeric AS delta,
            COALESCE(array_agg(id::text),ARRAY[]::text[]) AS ids
           FROM farm_input_movements
           WHERE tenant_id=$1 AND input_item_id=$2 AND client_mutation_id=ANY($3::uuid[])`,
          [tenantId,inputId,mutationIds]
        );
        const stock=await client.query(
          "SELECT COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
          [tenantId,inputId]
        );
        const audits=await client.query(
          `SELECT count(*)::integer AS count FROM audit_logs
           WHERE tenant_id=$1 AND action='farm_input.consumed'
             AND resource_type='farm_input_movement'
             AND resource_id=ANY($2::text[])`,
          [tenantId,movements.rows[0].ids]
        );
        await client.query("COMMIT");
        return {
          movementCount:movements.rows[0].count,
          ledgerCount:movements.rows[0].ledger_count,
          quantityDelta:Number(movements.rows[0].delta),
          stockBalance:Number(stock.rows[0].balance),
          auditCount:audits.rows[0].count
        };
      }finally{client.release();}
    };
    try{
      const competingConsumptions=await Promise.all(concurrentOverspendMutationIds.map(clientMutationId=>
        farmInputConcurrencyApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
          headers:headers(ownerToken),
          payload:{clientMutationId,quantity:10,occurredAt:"2026-12-16T03:00:00.000Z",notes:"Uji konsumsi bersamaan"}
        })
      ));
      assert.deepEqual(competingConsumptions.map(response=>response.statusCode).sort((a,b)=>a-b),[201,409],
        "two simultaneous 10-unit consumptions against 16 units must yield one commit and one insufficient-stock rejection");
      const rejectedOverspend=competingConsumptions.find(response=>response.statusCode===409);
      assert.equal(rejectedOverspend?.json().error.code,"INSUFFICIENT_FARM_INPUT_STOCK");
      const overspendEvidence=await readConcurrentInputEvidence(concurrentOverspendMutationIds);
      assert.deepEqual(overspendEvidence,{
        movementCount:1,ledgerCount:1,quantityDelta:-10,stockBalance:6,auditCount:1
      },"concurrent overdraw must persist exactly one movement, expense ledger and audit event");

      // Reusing one mutation key with different payloads must produce one
      // committed consumption and a deterministic idempotency conflict.
      const conflictingPayloads=await Promise.all([
        farmInputConcurrencyApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
          headers:headers(ownerToken),
          payload:{clientMutationId:concurrentConflictMutationId,quantity:1,occurredAt:"2026-12-17T03:00:00.000Z",notes:"Payload A"}
        }),
        farmInputConcurrencyApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
          headers:headers(ownerToken),
          payload:{clientMutationId:concurrentConflictMutationId,quantity:2,occurredAt:"2026-12-17T03:01:00.000Z",notes:"Payload B"}
        })
      ]);
      assert.deepEqual(conflictingPayloads.map(response=>response.statusCode).sort((a,b)=>a-b),[201,409],
        "concurrent reuse of one farm-input mutation key with different payloads must commit once and reject once");
      const idempotencyConflict=conflictingPayloads.find(response=>response.statusCode===409);
      assert.equal(idempotencyConflict?.json().error.code,"IDEMPOTENCY_KEY_REUSED");
      const conflictEvidence=await readConcurrentInputEvidence([concurrentConflictMutationId]);
      assert.equal(conflictEvidence.movementCount,1);
      assert.equal(conflictEvidence.ledgerCount,1);
      assert.equal(conflictEvidence.auditCount,1);
      assert.ok([ -1,-2 ].includes(conflictEvidence.quantityDelta));
      assert.equal(conflictEvidence.stockBalance,6+conflictEvidence.quantityDelta,
        "the conflicting replay must not decrement stock a second time");
      // Receipt replay must remain exactly-once under concurrent identical
      // requests, while a different payload using the same key is rejected.
      const readReceiptConcurrencyEvidence=async(mutationId:string)=>{
        const client=await pool.connect();
        try{
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
          const movement=await client.query(
            `SELECT count(*)::integer AS count,
              COALESCE(sum(quantity_delta),0)::numeric AS delta,
              COALESCE(array_agg(id::text),ARRAY[]::text[]) AS ids
             FROM farm_input_movements
             WHERE tenant_id=$1 AND input_item_id=$2 AND client_mutation_id=$3`,
            [tenantId,inputId,mutationId]
          );
          const audit=await client.query(
            `SELECT count(*)::integer AS count FROM audit_logs
             WHERE tenant_id=$1 AND action='farm_input.received'
               AND resource_type='farm_input_movement' AND resource_id=ANY($2::text[])`,
            [tenantId,movement.rows[0].ids]
          );
          const balance=await client.query(
            "SELECT COALESCE(sum(quantity_delta),0)::numeric AS balance FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2",
            [tenantId,inputId]
          );
          await client.query("COMMIT");
          return {count:movement.rows[0].count,delta:Number(movement.rows[0].delta),
            auditCount:audit.rows[0].count,balance:Number(balance.rows[0].balance)};
        }finally{client.release();}
      };
      const identicalReceiptMutationId="60000000-0000-4000-8000-000000000023";
      const identicalReceiptPayload={
        clientMutationId:identicalReceiptMutationId,quantity:2,unitCost:180,
        occurredAt:"2026-12-18T03:00:00.000Z",notes:"Receipt replay identik"
      };
      const identicalReceiptResults=await Promise.all([
        farmInputConcurrencyApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
          headers:headers(ownerToken),payload:identicalReceiptPayload
        }),
        farmInputConcurrencyApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
          headers:headers(ownerToken),payload:identicalReceiptPayload
        })
      ]);
      assert.deepEqual(identicalReceiptResults.map(response=>response.statusCode).sort((a,b)=>a-b),[200,201],
        "concurrent identical receipt retries must create once and replay once");
      assert.equal(identicalReceiptResults[0].json().data.id,identicalReceiptResults[1].json().data.id);
      const identicalReceiptEvidence=await readReceiptConcurrencyEvidence(identicalReceiptMutationId);
      assert.deepEqual(identicalReceiptEvidence,{
        count:1,delta:2,auditCount:1,balance:conflictEvidence.stockBalance+2
      },"identical receipt replay must append one movement and one audit only");
      const conflictingReceiptBalanceBefore=identicalReceiptEvidence.balance;

      const conflictingReceiptMutationId="60000000-0000-4000-8000-000000000024";
      const conflictingReceiptResults=await Promise.all([
        farmInputConcurrencyApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
          headers:headers(ownerToken),
          payload:{clientMutationId:conflictingReceiptMutationId,quantity:2,unitCost:190,
            occurredAt:"2026-12-19T03:00:00.000Z",notes:"Receipt payload A"}
        }),
        farmInputConcurrencyApp.inject({
          method:"POST",url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
          headers:headers(ownerToken),
          payload:{clientMutationId:conflictingReceiptMutationId,quantity:3,unitCost:200,
            occurredAt:"2026-12-19T03:01:00.000Z",notes:"Receipt payload B"}
        })
      ]);
      assert.deepEqual(conflictingReceiptResults.map(response=>response.statusCode).sort((a,b)=>a-b),[201,409],
        "concurrent receipt key reuse with different payloads must commit once and reject once");
      assert.equal(conflictingReceiptResults.find(response=>response.statusCode===409)?.json().error.code,
        "IDEMPOTENCY_KEY_REUSED");
      const conflictingReceiptEvidence=await readReceiptConcurrencyEvidence(conflictingReceiptMutationId);
      assert.equal(conflictingReceiptEvidence.count,1);
      assert.equal(conflictingReceiptEvidence.auditCount,1);
      assert.ok([2,3].includes(conflictingReceiptEvidence.delta));
      assert.equal(conflictingReceiptEvidence.balance,
        conflictingReceiptBalanceBefore+conflictingReceiptEvidence.delta,
        "a rejected conflicting receipt must not add a second stock movement");

      // Exact retries remain replayable after an item is deactivated. A replay
      // must not re-run mutable inventory eligibility checks or create effects.
      const winningConsumptionIndex=competingConsumptions.findIndex(response=>response.statusCode===201);
      assert.notEqual(winningConsumptionIndex,-1);
      const winningConsumptionPayload={
        clientMutationId:concurrentOverspendMutationIds[winningConsumptionIndex],
        quantity:10,occurredAt:"2026-12-16T03:00:00.000Z",notes:"Uji konsumsi bersamaan"
      };
      const lifecycleClient=await pool.connect();
      try{
        await lifecycleClient.query("BEGIN");
        await lifecycleClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        await lifecycleClient.query("UPDATE farm_input_items SET is_active=false WHERE tenant_id=$1 AND id=$2",[tenantId,inputId]);
        await lifecycleClient.query("COMMIT");
      }finally{lifecycleClient.release();}
      try{
        const consumptionReplay=await farmInputConcurrencyApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/farm-inputs/${inputId}/consumptions`,
          headers:headers(ownerToken),payload:winningConsumptionPayload
        });
        assert.equal(consumptionReplay.statusCode,200,
          "an exact consumption retry must replay even after the inventory item is deactivated");
        assert.equal(consumptionReplay.json().replayed,true);
        const receiptReplay=await farmInputConcurrencyApp.inject({
          method:"POST",
          url:`/api/v1/tenants/${tenantId}/farm-inputs/${inputId}/receipts`,
          headers:headers(ownerToken),payload:identicalReceiptPayload
        });
        assert.equal(receiptReplay.statusCode,200,
          "an exact receipt retry must replay even after the inventory item is deactivated");
        assert.equal(receiptReplay.json().replayed,true);
        assert.equal(receiptReplay.json().data.id,identicalReceiptResults[0].json().data.id);
      }finally{
        const restoreClient=await pool.connect();
        try{
          await restoreClient.query("BEGIN");
          await restoreClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
          await restoreClient.query("UPDATE farm_input_items SET is_active=true WHERE tenant_id=$1 AND id=$2",[tenantId,inputId]);
          await restoreClient.query("COMMIT");
        }finally{restoreClient.release();}
      }
    }finally{
      await farmInputConcurrencyApp.close();
    }

    const foreignTenantCommandCenter=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/command-center`,
      headers:headers(ownerToken)
    });
    assert.equal(foreignTenantCommandCenter.statusCode,403);

    // Economics is a tenant-scoped financial read model. Verify the complete
    // role boundary rather than relying on a single viewer-positive probe.
    const economicsRoleMatrix=[
      ["owner",ownerToken,200],["admin",adminToken,200],["farm_manager",farmManagerToken,200],
      ["agronomist",agronomistToken,200],["field_worker",fieldWorkerToken,403],["viewer",viewerToken,200]
    ] as const;
    for(const [role,token,expectedStatus] of economicsRoleMatrix){
      const response=await app.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/economics`,
        headers:headers(token)
      });
      assert.equal(response.statusCode,expectedStatus,`${role} economics access must match ledger:read policy`);
      if(expectedStatus===200){
        assert.equal(response.json().data[0].currency,"IDR");
        assert.equal(Number(response.json().data[0].totalRevenue),307500,
          `${role} economics revenue must reconcile with committed stock sales`);
      }else{
        assert.equal(response.json().error.code,"PERMISSION_DENIED");
      }
    }

    const foreignCycle=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/treatments`,
      headers:headers(ownerToken)
    });
    assert.equal(foreignCycle.statusCode,404);

    const deniedLedger=await app.inject({
      method:"POST",url:ledgerUrl,headers:headers(viewerToken),
      payload:{...ledgerPayload,clientMutationId:"40000000-0000-4000-8000-000000000006"}
    });
    assert.equal(deniedLedger.statusCode,403);

    const crossTenantCycleWrite=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/care-tasks`,
      headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000008",taskType:"watering",title:"Foreign cycle task"}
    });
    assert.equal(crossTenantCycleWrite.statusCode,404);

    // Concurrent sales must serialize on the stock-lot row lock. After the
    // initial three-unit sale and one idempotent one-unit sale, six units remain.
    // Two distinct four-unit mutations compete; only one may commit.
    // Later conflicting-key probes use fractional quantities to preserve a
    // positive balance for the rollback-injection probes.
    const concurrentSaleEvidenceBefore=await readDeniedSaleEvidence();
    const concurrentSalePayload=(clientMutationId:string)=>({
      ...salePayload,clientMutationId,quantity:4,unitPrice:10000,
      buyerName:"Pembeli Konkuren"
    });
    const concurrentSaleResults=await Promise.all([
      stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:concurrentSalePayload("50000000-0000-4000-8000-000000000008")
      }),
      stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:concurrentSalePayload("50000000-0000-4000-8000-000000000009")
      })
    ]);
    assert.deepEqual(
      concurrentSaleResults.map(result=>result.statusCode).sort((a,b)=>a-b),
      [201,409],
      "exactly one concurrent sale may consume four of the six remaining units"
    );
    const concurrentSaleEvidenceAfter=await readDeniedSaleEvidence();
    assert.equal(Number(concurrentSaleEvidenceAfter.quantity_available),2,
      "serialized concurrent sales must leave two units available after one four-unit sale");
    assert.equal(Number(concurrentSaleEvidenceAfter.sales)-Number(concurrentSaleEvidenceBefore.sales),1,
      "only the winning concurrent sale may create a sale row");
    assert.equal(Number(concurrentSaleEvidenceAfter.movements)-Number(concurrentSaleEvidenceBefore.movements),1,
      "only the winning concurrent sale may create a stock movement");
    assert.equal(Number(concurrentSaleEvidenceAfter.sale_ledger)-Number(concurrentSaleEvidenceBefore.sale_ledger),1,
      "only the winning concurrent sale may post harvest-sale ledger revenue");
    assert.equal(Number(concurrentSaleEvidenceAfter.sale_audits)-Number(concurrentSaleEvidenceBefore.sale_audits),2,
      "only the winning concurrent sale may append its sale and ledger audit events");

    // Concurrent reuse of one mutation key with different payloads must not
    // let both requests pass the initial replay lookup and create side effects.
    const conflictingMutationId="50000000-0000-4000-8000-000000000013";
    const conflictingMutationBefore=await readDeniedSaleEvidence();
    const conflictingMutationResults=await Promise.all([
      stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{...salePayload,clientMutationId:conflictingMutationId,quantity:0.5,
          unitPrice:11000,buyerName:"Payload concorrente A"}
      }),
      stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{...salePayload,clientMutationId:conflictingMutationId,quantity:0.75,
          unitPrice:9000,buyerName:"Payload concorrente B"}
      })
    ]);
    assert.deepEqual(conflictingMutationResults.map(result=>result.statusCode).sort((a,b)=>a-b),[201,409],
      "concurrent reuse of one idempotency key with different payloads must create one sale and reject the other");
    const conflictingMutationRejection=conflictingMutationResults.find(result=>result.statusCode===409);
    assert.equal(conflictingMutationRejection?.json().error.code,"IDEMPOTENCY_KEY_REUSED");
    const conflictingMutationAfter=await readDeniedSaleEvidence();
    const conflictingQuantityDelta=Number(conflictingMutationBefore.quantity_available)-
      Number(conflictingMutationAfter.quantity_available);
    assert.ok([0.5,0.75].includes(conflictingQuantityDelta),
      "only the winning conflicting payload may decrement its requested quantity");
    assert.equal(Number(conflictingMutationAfter.sales)-Number(conflictingMutationBefore.sales),1,
      "conflicting concurrent payloads must create exactly one sale row");
    assert.equal(Number(conflictingMutationAfter.movements)-Number(conflictingMutationBefore.movements),1,
      "conflicting concurrent payloads must create exactly one stock movement");
    assert.equal(Number(conflictingMutationAfter.sale_ledger)-Number(conflictingMutationBefore.sale_ledger),1,
      "conflicting concurrent payloads must create exactly one revenue ledger entry");
    assert.equal(Number(conflictingMutationAfter.sale_audits)-Number(conflictingMutationBefore.sale_audits),2,
      "conflicting concurrent payloads must append only the winning sale and ledger audit events");

    // Inject a failure after the sale row and stock balance update have run.
    // This test is restricted to the disposable CI database and uses an admin
    // connection only to install/remove the temporary failure trigger.
    const adminDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(adminDatabaseUrl,"disposable integration database URL is required for rollback injection");
    assert.equal(process.env.NODE_ENV,"test","failure injection must run only in test mode");
    const databaseName=new URL(adminDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(databaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,"failure injection is restricted to a disposable test or rehearsal database");
    const adminPool=new Pool({connectionString:adminDatabaseUrl,max:1});
    const failureTriggerName="ci_force_harvest_sale_movement_failure";
    const failureFunctionName="ci_force_harvest_sale_movement_failure_fn";
    try {
      await adminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${failureFunctionName}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.movement_type='sale' THEN
            RAISE EXCEPTION 'CI forced failure after sale and stock update';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await adminPool.query(`
        CREATE TRIGGER ${failureTriggerName}
        BEFORE INSERT ON tsrfarm.harvest_stock_movements
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${failureFunctionName}()
      `);

      const rollbackEvidenceBefore=await readDeniedSaleEvidence();
      const forcedRollback=await stockApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{
          ...salePayload,
          clientMutationId:"50000000-0000-4000-8000-000000000010",
          quantity:1,
          unitPrice:10000,
          buyerName:"Pembeli Rollback"
        }
      });
      assert.equal(forcedRollback.statusCode,500,
        `a failure while appending the stock movement must abort the sale transaction; response=${forcedRollback.body}`);
      const rollbackEvidenceAfter=await readDeniedSaleEvidence();
      assert.deepEqual(rollbackEvidenceAfter,rollbackEvidenceBefore,
        "sale row, stock balance, movement, revenue ledger and audit events must all roll back together");
    } finally {
      await adminPool.query(`DROP TRIGGER IF EXISTS ${failureTriggerName} ON tsrfarm.harvest_stock_movements`).catch(()=>undefined);
      await adminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${failureFunctionName}()`).catch(()=>undefined);
      await adminPool.end();
    }

    // Fail at the final audit boundary, after sale, stock movement and
    // revenue ledger inserts have executed. The complete operation must roll back.
    const auditFailureDatabaseUrl=process.env.DATABASE_URL;
    assert.ok(auditFailureDatabaseUrl,"disposable integration database URL is required for sale audit rollback injection");
    const auditFailureDatabaseName=new URL(auditFailureDatabaseUrl).pathname.split("/").filter(Boolean).at(-1)??"";
    assert.match(auditFailureDatabaseName,/(?:^|_)(?:test|rehearsal)(?:_|$)/i,
      "sale audit rollback injection is restricted to a disposable test or rehearsal database");
    const auditFailureAdminPool=new Pool({connectionString:auditFailureDatabaseUrl,max:1});
    const auditFailureApp=buildApp(pool);
    const saleAuditFailureTrigger="ci_force_harvest_sale_audit_failure";
    const saleAuditFailureFunction="ci_force_harvest_sale_audit_failure_fn";
    const auditFailureMutationId="50000000-0000-4000-8000-000000000011";
    try{
      await auditFailureAdminPool.query(`
        CREATE OR REPLACE FUNCTION tsrfarm.${saleAuditFailureFunction}()
        RETURNS trigger LANGUAGE plpgsql AS $ci$
        BEGIN
          IF NEW.action='harvest_stock_sale.created' THEN
            RAISE EXCEPTION 'CI forced failure at final harvest sale audit';
          END IF;
          RETURN NEW;
        END;
        $ci$;
      `);
      await auditFailureAdminPool.query(`
        CREATE TRIGGER ${saleAuditFailureTrigger}
        BEFORE INSERT ON tsrfarm.audit_logs
        FOR EACH ROW EXECUTE FUNCTION tsrfarm.${saleAuditFailureFunction}()
      `);
      const before=await readDeniedSaleEvidence();
      const failedAtAudit=await auditFailureApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{...salePayload,clientMutationId:auditFailureMutationId,quantity:1,
          unitPrice:12345,buyerName:"Pembeli Audit Rollback"}
      });
      assert.equal(failedAtAudit.statusCode,500,
        `a final audit failure must abort the complete harvest sale; response=${failedAtAudit.body}`);
      assert.deepEqual(await readDeniedSaleEvidence(),before,
        "sale, stock decrement, movement, revenue ledger and audit evidence must all roll back when final audit fails");
      const absent=await pool.connect();
      try{
        await absent.query("BEGIN");
        await absent.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        const rows=await absent.query(
          "SELECT (SELECT count(*)::integer FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2) AS sales, (SELECT count(*)::integer FROM farm_ledger_entries WHERE tenant_id=$1 AND evidence->>'sourceSaleId' IN (SELECT id::text FROM harvest_stock_sales WHERE tenant_id=$1 AND client_mutation_id=$2)) AS ledger",
          [tenantId,auditFailureMutationId]
        );
        assert.deepEqual(rows.rows[0],{sales:0,ledger:0},
          "failed sale audit must leave no sale idempotency receipt or linked ledger row");
        await absent.query("COMMIT");
      }finally{absent.release();}
    }finally{
      await auditFailureAdminPool.query(`DROP TRIGGER IF EXISTS ${saleAuditFailureTrigger} ON tsrfarm.audit_logs`).catch(()=>undefined);
      await auditFailureAdminPool.query(`DROP FUNCTION IF EXISTS tsrfarm.${saleAuditFailureFunction}()`).catch(()=>undefined);
      await auditFailureAdminPool.end();
      await auditFailureApp.close();
    }

    const auditClient=await pool.connect();
    let auditCount:number;
    try {
      await auditClient.query("BEGIN");
      await auditClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const result=await auditClient.query(
        "SELECT count(*)::integer AS count FROM audit_logs WHERE tenant_id=$1 AND resource_type IN ('care_task','treatment_record','farm_ledger_entry')",
        [tenantId]
      );
      auditCount=result.rows[0].count;
      const deniedMutation=await auditClient.query(
        "SELECT count(*)::integer AS count FROM farm_ledger_entries WHERE tenant_id=$1 AND client_mutation_id=$2",
        [tenantId,"40000000-0000-4000-8000-000000000006"]
      );
      assert.equal(deniedMutation.rows[0].count,0);
      await auditClient.query("COMMIT");
    } finally {
      auditClient.release();
    }
    // Close the cycle through the canonical lifecycle endpoint. Previously
    // committed operation keys must still replay; new writes must be rejected.
    const cancelledCycle=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,
      headers:headers(ownerToken),payload:{status:"cancelled"}
    });
    assert.equal(cancelledCycle.statusCode,200);
    // Isolate each route probe so the integration test exercises lifecycle
    // semantics rather than exhausting the in-memory write rate-limit bucket.
    const closedCycleProbeApps=[buildApp(pool),buildApp(pool),buildApp(pool),buildApp(pool),buildApp(pool),buildApp(pool)];
    try{
      const closedCycleReplays=await Promise.all([
        closedCycleProbeApps[0].inject({method:"POST",url:taskUrl,headers:headers(ownerToken),payload:taskPayload}),
        closedCycleProbeApps[1].inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),payload:treatmentPayload}),
        closedCycleProbeApps[2].inject({method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),payload:harvestPayload}),
        closedCycleProbeApps[3].inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),payload:ledgerPayload}),
        closedCycleProbeApps[4].inject({method:"POST",url:salesUrl,headers:headers(ownerToken),payload:salePayload}),
        closedCycleProbeApps[5].inject({method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),payload:stockLotPayload})
      ]);
      assert.deepEqual(closedCycleReplays.map(response=>response.statusCode),[200,200,200,200,200,200],
        "exact retries of committed operations must replay after the planting cycle is closed");
      assert.ok(closedCycleReplays.every(response=>response.json().replayed===true),
        "closed-cycle retries must be marked as replays");
      const closedCycleNewWrites=await Promise.all([
        closedCycleProbeApps[0].inject({method:"POST",url:taskUrl,headers:headers(ownerToken),
          payload:{...taskPayload,clientMutationId:"40000000-0000-4000-8000-000000000031",title:"New closed-cycle task"}}),
        closedCycleProbeApps[1].inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
          payload:{...treatmentPayload,clientMutationId:"40000000-0000-4000-8000-000000000032",materialName:"New closed-cycle treatment"}}),
        closedCycleProbeApps[2].inject({method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),
          payload:{...harvestPayload,clientMutationId:"40000000-0000-4000-8000-000000000033",quantityGross:13}}),
        closedCycleProbeApps[3].inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),
          payload:{...ledgerPayload,clientMutationId:"40000000-0000-4000-8000-000000000034",amount:260000}}),
        closedCycleProbeApps[4].inject({method:"POST",url:salesUrl,headers:headers(ownerToken),
          payload:{...salePayload,clientMutationId:"50000000-0000-4000-8000-000000000014",quantity:0.25}}),
        closedCycleProbeApps[5].inject({method:"POST",url:stockLotUrl,headers:headers(fieldWorkerToken),
          payload:{...stockLotPayload,clientMutationId:"50000000-0000-4000-8000-000000000015"}})
      ]);
      assert.deepEqual(closedCycleNewWrites.map(response=>response.statusCode),[409,409,409,409,409,409],
        "new writes must remain blocked after the cycle is cancelled");
      assert.deepEqual(closedCycleNewWrites.map(response=>response.json().error.code),
        ["CYCLE_CLOSED","CYCLE_NOT_ACTIVE","CYCLE_NOT_HARVESTABLE","CYCLE_NOT_ACCOUNTABLE","CYCLE_NOT_SELLABLE","CYCLE_NOT_STOCKABLE"]);
      const closedCycleCaseReplayApp=buildApp(pool);
      try{
        const closedCycleCaseReplay=await closedCycleCaseReplayApp.inject({
          method:"POST",url:healthCaseUrl,headers:headers(ownerToken),payload:{
            clientMutationId:"40000000-0000-4000-8000-000000000011",severity:"high",
            affectedPlantPart:"leaf",symptomSummary:"Leaf yellowing with brown spots",
            firstObservedAt:"2026-12-04T07:00:00+07:00"
          }
        });
        assert.equal(closedCycleCaseReplay.statusCode,200,
          "an exact plant-health case retry must replay after the planting cycle is cancelled");
        assert.equal(closedCycleCaseReplay.json().replayed,true);
        const newClosedCycleCase=await closedCycleCaseReplayApp.inject({
          method:"POST",url:healthCaseUrl,headers:headers(ownerToken),payload:{
            clientMutationId:"40000000-0000-4000-8000-000000000035",severity:"moderate",
            symptomSummary:"New case on cancelled cycle",firstObservedAt:"2026-12-20T07:00:00+07:00"
          }
        });
        assert.equal(newClosedCycleCase.statusCode,409);
        assert.equal(newClosedCycleCase.json().error.code,"CYCLE_CLOSED");
      }finally{
        await closedCycleCaseReplayApp.close();
      }
    }finally{
      await Promise.all(closedCycleProbeApps.map(probe=>probe.close()));
    }
    assert.ok(auditCount>=3);
    assert.ok(treatmentId);
  } finally {
    await stockApp?.close();
    await app.close();
    await pool.end();
    await new Promise<void>(resolve=>jwksServer.close(()=>resolve()));
    for(const [key,value] of Object.entries({AUTH_ISSUER:previous.issuer,AUTH_AUDIENCE:previous.audience,AUTH_JWKS_URL:previous.jwks})){
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});
