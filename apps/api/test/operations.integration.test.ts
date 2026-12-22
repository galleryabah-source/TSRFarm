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

    const stageId="30000000-0000-4000-8000-000000000001";
    const stageChanged=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,
      headers:headers(ownerToken),payload:{stageId}
    });
    assert.equal(stageChanged.statusCode,200);
    const numericMetric=(await pool.query(
      "SELECT id FROM crop_metrics WHERE crop_id=$1 AND value_type='number' AND is_active=true ORDER BY name LIMIT 1",[cropId]
    )).rows[0]?.id as string|undefined;
    const observationPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000021",
      observedAt:"2026-12-03T03:00:00.000Z",
      summary:"CI crop growth observation",
      metrics:numericMetric?[{cropMetricId:numericMetric,numericValue:18.5}]:[]
    };
    const observationCreated=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers:headers(ownerToken),payload:observationPayload
    });
    assert.equal(observationCreated.statusCode,201);
    const observationHistory=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`,
      headers:headers(ownerToken)
    });
    assert.equal(observationHistory.statusCode,200);
    const savedObservation=observationHistory.json().data.find((item:{summary:string})=>item.summary==="CI crop growth observation");
    assert.ok(savedObservation);
    if(numericMetric)assert.equal(savedObservation.metrics.length,1);
    const cycleEvents=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/events`,
      headers:headers(ownerToken)
    });
    assert.equal(cycleEvents.statusCode,200);
    assert.ok(cycleEvents.json().data.some((event:{eventType:string})=>event.eventType==="stage_changed"));
    const fieldGuide=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/field-guide`,
      headers:headers(ownerToken)
    });
    assert.equal(fieldGuide.statusCode,200);
    assert.ok(Array.isArray(fieldGuide.json().data.metrics));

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

    const calendar=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-calendar?from=2026-12-01&to=2026-12-31&status=active`,
      headers:headers(ownerToken)
    });
    assert.equal(calendar.statusCode,200);
    assert.ok(calendar.json().data.some((item:{title:string;cycleName:string;farmName:string})=>
      item.title==="Water after planting"&&item.cycleName==="CI Operations Rice Cycle"&&Boolean(item.farmName)
    ));
    const calendarRangeRejected=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-calendar?from=2026-01-01&to=2026-04-01`,
      headers:headers(ownerToken)
    });
    assert.equal(calendarRangeRejected.statusCode,400);
    const betaCalendar=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-calendar?from=2026-12-01&to=2026-12-31`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(betaCalendar.statusCode,200);
    assert.equal(betaCalendar.json().data.length,0);

    const betaCycleResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${betaTenantId}/plots/${betaPlotId}/planting-cycles`,
      headers:headers(betaOwnerToken),payload:{cropId,name:"CI Operations Beta Cycle",plantedOn:"2026-12-02"}
    });
    assert.equal(betaCycleResponse.statusCode,201);
    const betaCycleId=betaCycleResponse.json().data.id as string;

    const taskPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000001",
      taskType:"watering",title:"Water rice seedlings",priority:"high",
      assignedMembershipId:"10000000-0000-4000-8000-000000000116"
    };
    const taskUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`;
    const taskCreated=await app.inject({method:"POST",url:taskUrl,headers:headers(ownerToken),payload:taskPayload});
    assert.equal(taskCreated.statusCode,201);
    const taskId=taskCreated.json().data.id as string;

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

    const completed=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/complete`,
      headers:headers(fieldWorkerToken),payload:{completionSummary:"Irrigation completed and checked."}
    });
    assert.equal(completed.statusCode,200);
    assert.equal(completed.json().data.status,"completed");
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
    const crossTenantCancel=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/cancel`,
      headers:headers(ownerToken),payload:{reason:"Cross-tenant cancellation probe"}
    });
    assert.equal(crossTenantCancel.statusCode,404);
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
    const crossTenantActivityRead=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/care-tasks/${betaTaskId}/activities`,
      headers:headers(ownerToken)
    });
    assert.equal(crossTenantActivityRead.statusCode,404);
    const betaActivityAfterForeignRead=await app.inject({
      method:"GET",url:`/api/v1/tenants/${betaTenantId}/care-tasks/${betaTaskId}/activities`,
      headers:headers(betaOwnerToken)
    });
    assert.equal(betaActivityAfterForeignRead.json().data.length,1);

    const healthCaseUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`;
    const healthCaseCreated=await app.inject({
      method:"POST",url:healthCaseUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000011",severity:"high",
        affectedPlantPart:"leaf",symptomSummary:"Leaf yellowing with brown spots",
        firstObservedAt:"2026-12-04T07:00:00+07:00"}
    });
    assert.equal(healthCaseCreated.statusCode,201);
    const healthCaseId=healthCaseCreated.json().data.id as string;

    const linkedTaskCreated=await app.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000012",taskType:"disease_control",
        title:"Inspect and manage leaf symptoms",plantHealthCaseId:healthCaseId}
    });
    assert.equal(linkedTaskCreated.statusCode,201);
    const linkedTaskId=linkedTaskCreated.json().data.id as string;
    assert.equal(linkedTaskCreated.json().data.plantHealthCaseId,healthCaseId);
    const linkedTaskReplay=await app.inject({
      method:"POST",url:taskUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000012",taskType:"disease_control",
        title:"Inspect and manage leaf symptoms",plantHealthCaseId:healthCaseId}
    });
    assert.equal(linkedTaskReplay.statusCode,200);
    assert.equal(linkedTaskReplay.json().data.plantHealthCaseId,healthCaseId);
    const linkedTaskList=await app.inject({method:"GET",url:taskUrl,headers:headers(ownerToken)});
    assert.equal(linkedTaskList.statusCode,200);
    assert.equal(linkedTaskList.json().data.find((item:{id:string})=>item.id===linkedTaskId).plantHealthCaseId,healthCaseId);

    const secondHealthCase=await app.inject({
      method:"POST",url:healthCaseUrl,headers:headers(ownerToken),
      payload:{clientMutationId:"40000000-0000-4000-8000-000000000013",severity:"moderate",
        symptomSummary:"Wilting on lower leaves",firstObservedAt:"2026-12-04T08:00:00+07:00"}
    });
    assert.equal(secondHealthCase.statusCode,201);
    const secondHealthCaseId=secondHealthCase.json().data.id as string;

    const treatmentPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000002",
      careTaskId:linkedTaskId,plantHealthCaseId:healthCaseId,treatmentClass:"nutrient",materialName:"Compost",
      appliedAt:"2026-12-05T08:00:00+07:00",doseValue:2,doseUnit:"kg"
    };
    const treatmentUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/treatments`;

    // Foreign-tenant cycle identifiers must be rejected before treatment writes.
    const foreignTreatmentMutationId="40000000-0000-4000-8000-000000000010";
    const foreignTreatmentAttempt=await app.inject({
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
    const secondCycleResponse=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/plots/${secondPlotId}/planting-cycles`,
      headers:headers(ownerToken),payload:{cropId,name:"CI Secondary Rice Cycle",plantedOn:"2026-12-03"}
    });
    assert.equal(secondCycleResponse.statusCode,201);
    const secondCycleId=secondCycleResponse.json().data.id as string;
    const secondCycleActivated=await app.inject({
      method:"POST",url:`/api/v1/tenants/${tenantId}/planting-cycles/${secondCycleId}/status`,
      headers:headers(ownerToken),payload:{status:"active"}
    });
    assert.equal(secondCycleActivated.statusCode,200);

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
    const wrongParentTreatment=await app.inject({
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

    const mismatchedCaseTreatment=await app.inject({
      method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
      payload:{...treatmentPayload,clientMutationId:"40000000-0000-4000-8000-000000000014",plantHealthCaseId:secondHealthCaseId}
    });
    assert.equal(mismatchedCaseTreatment.statusCode,409);
    assert.equal(mismatchedCaseTreatment.json().error.code,"CARE_TASK_CASE_MISMATCH");

    const treatment=await app.inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),payload:treatmentPayload});
    assert.equal(treatment.statusCode,201);
    const treatmentId=treatment.json().data.id as string;
    assert.equal(treatment.json().data.plantHealthCaseId,healthCaseId);
    const linkedTreatments=await app.inject({method:"GET",url:treatmentUrl,headers:headers(ownerToken)});
    assert.equal(linkedTreatments.statusCode,200);
    assert.equal(linkedTreatments.json().data.find((item:{id:string})=>item.id===treatmentId).plantHealthCaseId,healthCaseId);
    const treatmentReplay=await app.inject({method:"POST",url:treatmentUrl,headers:headers(agronomistToken),payload:treatmentPayload});
    assert.equal(treatmentReplay.statusCode,200);
    const treatmentConflict=await app.inject({
      method:"POST",url:treatmentUrl,headers:headers(agronomistToken),
      payload:{...treatmentPayload,materialName:"Different material"}
    });
    assert.equal(treatmentConflict.statusCode,409);

    // A follow-up is a structured outcome anchored to a canonical observation
    // recorded after the treatment, not a duplicate free-text observation.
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
    const followup=await app.inject({
      method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),payload:followupPayload
    });
    assert.equal(followup.statusCode,201);
    const followupObservationId=followup.json().data.observationId as string;
    assert.equal(followup.json().data.plantHealthCaseId,healthCaseId);
    assert.equal(followup.json().data.observationId,followupObservationId);
    assert.equal(followup.json().data.treatmentRecordId,treatmentId);
    const followupReplay=await app.inject({
      method:"POST",url:followupUrl,headers:headers(fieldWorkerToken),payload:followupPayload
    });
    assert.equal(followupReplay.statusCode,200);
    const followupList=await app.inject({method:"GET",url:followupUrl,headers:headers(ownerToken)});
    assert.equal(followupList.statusCode,200);
    assert.equal(followupList.json().data.length,1);
    assert.equal(followupList.json().data[0].outcome,"improved");
    assert.equal(followupList.json().data[0].treatmentMaterial,"Compost");
    assert.equal(followupList.json().data[0].observationSummary,"Leaf color improving after compost treatment");
    const mismatchedFollowupTreatment=await app.inject({
      method:"POST",url:`${healthCaseUrl}/${secondHealthCaseId}/followups`,
      headers:headers(fieldWorkerToken),
      payload:{...followupPayload,clientMutationId:"40000000-0000-4000-8000-000000000017"}
    });
    assert.equal(mismatchedFollowupTreatment.statusCode,400);
    assert.equal(mismatchedFollowupTreatment.json().error.code,"INVALID_FOLLOWUP_TREATMENT");

    const harvestPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000003",
      harvestedAt:"2026-12-10T09:00:00+07:00",quantityGross:12,quantityNet:10,
      rejectedQuantity:2,quantityUnit:"kg",grade:"A"
    };
    const harvestUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests`;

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
    const harvestReplay=await app.inject({method:"POST",url:harvestUrl,headers:headers(fieldWorkerToken),payload:harvestPayload});
    assert.equal(harvestReplay.statusCode,200);

    const inventoryUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory`;
    const inventoryReceiptUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests/${harvestId}/inventory-receipt`;
    // Run the inventory route matrix in its own Fastify instance. The
    // operations lifecycle test intentionally exercises many endpoints and
    // should not consume the inventory authorization checks' rate-limit budget.
    const inventoryAuthorizationApp=buildApp(pool);
    await inventoryAuthorizationApp.ready();
    let inventoryLotId:string;
    try {
      const deniedInventoryReceipt=await inventoryAuthorizationApp.inject({
        method:"POST",url:inventoryReceiptUrl,headers:headers(fieldWorkerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000018"}
      });
      assert.equal(deniedInventoryReceipt.statusCode,403,"field worker must not create inventory receipts");

      const inventoryReceiptPayload={clientMutationId:"40000000-0000-4000-8000-000000000019"};
      const inventoryReceipt=await inventoryAuthorizationApp.inject({
        method:"POST",url:inventoryReceiptUrl,headers:headers(ownerToken),payload:inventoryReceiptPayload
      });
      assert.equal(inventoryReceipt.statusCode,201);
      assert.equal(Number(inventoryReceipt.json().data.availableQuantity),10);
      inventoryLotId=inventoryReceipt.json().data.id as string;

      const inventoryReceiptReplay=await inventoryAuthorizationApp.inject({
        method:"POST",url:inventoryReceiptUrl,headers:headers(ownerToken),payload:inventoryReceiptPayload
      });
      assert.equal(inventoryReceiptReplay.statusCode,200);
      assert.equal(inventoryReceiptReplay.json().data.id,inventoryLotId);

      const inventoryList=await inventoryAuthorizationApp.inject({
        method:"GET",url:inventoryUrl,headers:headers(fieldWorkerToken)
      });
      assert.equal(inventoryList.statusCode,200);
      assert.equal(inventoryList.json().data.length,1);
      assert.equal(Number(inventoryList.json().data[0].availableQuantity),10);

      const movementUrl=`${inventoryUrl}/${inventoryLotId}/movements`;
      const movementHistory=await inventoryAuthorizationApp.inject({
        method:"GET",url:movementUrl,headers:headers(viewerToken)
      });
      assert.equal(movementHistory.statusCode,200);
      assert.equal(movementHistory.json().data.length,1,"new lot starts with one receipt movement");

      const deniedAdjustment=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(fieldWorkerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000023",movementType:"adjustment_in",quantity:"1",occurredAt:"2026-12-10T10:00:00+07:00",notes:"Koreksi stok masuk"}
      });
      assert.equal(deniedAdjustment.statusCode,403,"field worker cannot adjust stock");

      const adjustmentInPayload={
        clientMutationId:"40000000-0000-4000-8000-000000000024",movementType:"adjustment_in",
        quantity:"2.000000",occurredAt:"2026-12-10T10:10:00+07:00",notes:"Koreksi hasil hitung fisik"
      };
      const adjustmentIn=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),payload:adjustmentInPayload
      });
      assert.equal(adjustmentIn.statusCode,201,adjustmentIn.body);
      assert.equal(adjustmentIn.json().data.availableQuantity,"12.000000");
      const adjustmentReplay=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),payload:adjustmentInPayload
      });
      assert.equal(adjustmentReplay.statusCode,200);
      const adjustmentConflict=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),
        payload:{...adjustmentInPayload,quantity:"3.000000"}
      });
      assert.equal(adjustmentConflict.statusCode,409);

      const adjustmentOut=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000025",movementType:"adjustment_out",
          quantity:"1.000000",occurredAt:"2026-12-10T10:20:00+07:00",notes:"Koreksi stok fisik berlebih"}
      });
      assert.equal(adjustmentOut.statusCode,201,adjustmentOut.body);
      assert.equal(adjustmentOut.json().data.availableQuantity,"11.000000");

      const waste=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000026",movementType:"waste",
          quantity:"1.000000",occurredAt:"2026-12-10T10:30:00+07:00",notes:"Susut karena hasil rusak"}
      });
      assert.equal(waste.statusCode,201,waste.body);
      assert.equal(waste.json().data.availableQuantity,"10.000000");

      const negativeStock=await inventoryAuthorizationApp.inject({
        method:"POST",url:movementUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000027",movementType:"waste",
          quantity:"11.000000",occurredAt:"2026-12-10T10:40:00+07:00",notes:"Percobaan susut berlebih"}
      });
      assert.equal(negativeStock.statusCode,409,"database must reject negative available stock");
      const finalMovementHistory=await inventoryAuthorizationApp.inject({
        method:"GET",url:movementUrl,headers:headers(viewerToken)
      });
      assert.equal(finalMovementHistory.statusCode,200);
      assert.equal(finalMovementHistory.json().data.length,4,"receipt, adjustment-in, adjustment-out and waste are immutable history");

      const stocktakeUrl=`${inventoryUrl}/${inventoryLotId}/stocktakes`;
      const deniedStocktake=await inventoryAuthorizationApp.inject({
        method:"POST",url:stocktakeUrl,headers:headers(fieldWorkerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000030",
          countedQuantity:"8.5",countedAt:"2026-12-10T10:45:00+07:00",notes:"Stock opname ditolak"}
      });
      assert.equal(deniedStocktake.statusCode,403,"field worker cannot write stocktakes");
      const stocktakePayload={
        clientMutationId:"40000000-0000-4000-8000-000000000028",
        countedQuantity:"8.500000",countedAt:"2026-12-10T10:50:00+07:00",
        notes:"Hasil hitung fisik gudang"
      };
      const stocktake=await inventoryAuthorizationApp.inject({
        method:"POST",url:stocktakeUrl,headers:headers(ownerToken),payload:stocktakePayload
      });
      assert.equal(stocktake.statusCode,201,stocktake.body);
      assert.equal(stocktake.json().data.expectedQuantity,"10.000000");
      assert.equal(stocktake.json().data.varianceQuantity,"-1.500000");
      assert.ok(stocktake.json().data.adjustmentMovementId);
      const stocktakeReplay=await inventoryAuthorizationApp.inject({
        method:"POST",url:stocktakeUrl,headers:headers(ownerToken),payload:stocktakePayload
      });
      assert.equal(stocktakeReplay.statusCode,200);
      assert.equal(stocktakeReplay.json().data.id,stocktake.json().data.id);
      const stocktakeConflict=await inventoryAuthorizationApp.inject({
        method:"POST",url:stocktakeUrl,headers:headers(ownerToken),
        payload:{...stocktakePayload,countedQuantity:"8.000000"}
      });
      assert.equal(stocktakeConflict.statusCode,409);
      const afterStocktake=await inventoryAuthorizationApp.inject({
        method:"GET",url:inventoryUrl,headers:headers(ownerToken)
      });
      assert.equal(afterStocktake.json().data[0].availableQuantity,"8.500000");
      const stocktakeHistory=await inventoryAuthorizationApp.inject({
        method:"GET",url:stocktakeUrl,headers:headers(viewerToken)
      });
      assert.equal(stocktakeHistory.statusCode,200);
      assert.equal(stocktakeHistory.json().data.length,1);
      assert.equal(stocktakeHistory.json().data[0].varianceQuantity,"-1.500000");

      const zeroVariance=await inventoryAuthorizationApp.inject({
        method:"POST",url:stocktakeUrl,headers:headers(ownerToken),
        payload:{clientMutationId:"40000000-0000-4000-8000-000000000029",
          countedQuantity:"8.500000",countedAt:"2026-12-10T11:00:00+07:00",notes:"Hasil hitung ulang sesuai"}
      });
      assert.equal(zeroVariance.statusCode,201,zeroVariance.body);
      assert.equal(zeroVariance.json().data.varianceQuantity,"0.000000");
      assert.equal(zeroVariance.json().data.adjustmentMovementId,null);
    } finally {
      await inventoryAuthorizationApp.close();
    }

    // Sales consume the received harvest lot and create one canonical ledger
    // revenue entry. Payments reduce receivables without posting revenue again.
    const salesApp=buildApp(pool);
    await salesApp.ready();
    const salesUrl=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales`;
    const salesPayload={
      clientMutationId:"40000000-0000-4000-8000-000000000031",
      soldAt:"2026-12-10T11:00:00+07:00",currency:"IDR",customerName:"Pelanggan TSRFarm",
      items:[{inventoryLotId,quantity:"4.000000",unitPrice:"20000.00"}]
    };
    let salesOrderId:string;
    try{
      const deniedSalesWrite=await salesApp.inject({
        method:"POST",url:salesUrl,headers:headers(fieldWorkerToken),
        payload:{...salesPayload,clientMutationId:"40000000-0000-4000-8000-000000000032"}
      });
      assert.equal(deniedSalesWrite.statusCode,403,"field worker must not create sales orders");
      const createdSale=await salesApp.inject({method:"POST",url:salesUrl,headers:headers(ownerToken),payload:salesPayload});
      assert.equal(createdSale.statusCode,201,createdSale.body);
      assert.equal(createdSale.json().data.totalAmount,"80000.00");
      salesOrderId=createdSale.json().data.id as string;
      const replayedSale=await salesApp.inject({method:"POST",url:salesUrl,headers:headers(ownerToken),payload:salesPayload});
      assert.equal(replayedSale.statusCode,200);
      assert.equal(replayedSale.json().data.id,salesOrderId);
      const saleConflict=await salesApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{...salesPayload,items:[{inventoryLotId,quantity:"3.000000",unitPrice:"20000.00"}]}
      });
      assert.equal(saleConflict.statusCode,409);
      const salesList=await salesApp.inject({method:"GET",url:salesUrl,headers:headers(fieldWorkerToken)});
      assert.equal(salesList.statusCode,200);
      assert.equal(salesList.json().data[0].totalAmount,"80000.00");
      assert.equal(salesList.json().data[0].paidAmount,"0.00");
      assert.equal(salesList.json().data[0].outstandingAmount,"80000.00");

      const overStock=await salesApp.inject({
        method:"POST",url:salesUrl,headers:headers(ownerToken),
        payload:{...salesPayload,clientMutationId:"40000000-0000-4000-8000-000000000035",
          items:[{inventoryLotId,quantity:"7.000000",unitPrice:"20000.00"}]}
      });
      assert.equal(overStock.statusCode,409,"sales API must reject allocations above current lot balance");
      const paymentUrl=`${salesUrl}/${salesOrderId}/payments`;
      const paymentPayload={
        clientMutationId:"40000000-0000-4000-8000-000000000033",
        paidAt:"2026-12-10T12:00:00+07:00",amount:"30000.00",paymentMethod:"cash"
      };
      const payment=await salesApp.inject({method:"POST",url:paymentUrl,headers:headers(ownerToken),payload:paymentPayload});
      assert.equal(payment.statusCode,201,payment.body);
      const paymentReplay=await salesApp.inject({method:"POST",url:paymentUrl,headers:headers(ownerToken),payload:paymentPayload});
      assert.equal(paymentReplay.statusCode,200);
      const overpayment=await salesApp.inject({
        method:"POST",url:paymentUrl,headers:headers(ownerToken),
        payload:{...paymentPayload,clientMutationId:"40000000-0000-4000-8000-000000000034",amount:"50000.01"}
      });
      assert.equal(overpayment.statusCode,409);
      assert.equal(overpayment.json().error.code,"PAYMENT_EXCEEDS_RECEIVABLE");
      const payments=await salesApp.inject({method:"GET",url:paymentUrl,headers:headers(viewerToken)});
      assert.equal(payments.statusCode,200);
      assert.equal(payments.json().data.length,1);
      const afterPayment=await salesApp.inject({method:"GET",url:salesUrl,headers:headers(ownerToken)});
      assert.equal(afterPayment.json().data[0].paidAmount,"30000.00");
      assert.equal(afterPayment.json().data[0].outstandingAmount,"50000.00");
      const inventoryAfterSale=await salesApp.inject({method:"GET",url:inventoryUrl,headers:headers(ownerToken)});
      assert.equal(inventoryAfterSale.statusCode,200);
      assert.equal(inventoryAfterSale.json().data[0].availableQuantity,"4.500000");
      const ledgerSale=await salesApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/ledger`,headers:headers(viewerToken)
      });
      assert.equal(ledgerSale.statusCode,200);
      const saleEntries=ledgerSale.json().data.filter((entry:{salesOrderId:string|null})=>entry.salesOrderId===salesOrderId);
      assert.equal(saleEntries.length,1,"each sales order posts exactly one ledger revenue entry");
      assert.equal(saleEntries[0].amount,"80000.00");
      const saleTrace=await salesApp.inject({
        method:"GET",url:`${salesUrl}/${salesOrderId}/traceability`,headers:headers(viewerToken)
      });
      assert.equal(saleTrace.statusCode,200,saleTrace.body);
      assert.equal(saleTrace.json().data.order.id,salesOrderId);
      assert.equal(saleTrace.json().data.items.length,1);
      assert.equal(saleTrace.json().data.items[0].harvestRecordId,harvestId);
      assert.equal(saleTrace.json().data.items[0].inventoryLotId,inventoryLotId);
      assert.equal(saleTrace.json().data.items[0].saleMovementCount,1);
      assert.ok(saleTrace.json().data.items[0].saleMovementId);
      assert.equal(saleTrace.json().data.items[0].harvestNet,"10.000000");
      assert.equal(saleTrace.json().data.payments.length,1);
      assert.equal(saleTrace.json().data.ledgerEntries.length,1);
      const foreignSaleTrace=await salesApp.inject({
        method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${betaCycleId}/sales/${salesOrderId}/traceability`,
        headers:headers(ownerToken)
      });
      assert.equal(foreignSaleTrace.statusCode,404,"traceability cannot cross planting cycles");

    }finally{
      await salesApp.close();
    }

    // A runtime SQL caller cannot manufacture inventory beyond the canonical
    // net harvest quantity, even though INSERT on inventory_lots is granted.
    const provenanceClient=await pool.connect();
    try{
      await provenanceClient.query("BEGIN");
      await provenanceClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const member=(await provenanceClient.query(
        "SELECT id FROM tenant_memberships WHERE tenant_id=$1 ORDER BY created_at LIMIT 1",[tenantId]
      )).rows[0];
      await assert.rejects(provenanceClient.query(`INSERT INTO inventory_lots
        (tenant_id,planting_cycle_id,harvest_record_id,received_quantity,quantity_unit,received_at,
         created_by_membership_id,client_mutation_id,request_hash)
        VALUES ($1,$2,$3,11,'kg','2026-12-10T02:00:00Z',$4,$5,$6)`,
        [tenantId,cycleId,harvestId,member.id,"40000000-0000-4000-8000-000000000022","a".repeat(64)]));
      await provenanceClient.query("ROLLBACK");
    } finally {
      provenanceClient.release();
    }

    // The database trigger serializes outbound stock movements and rejects
    // an overdraw even when the caller bypasses the HTTP route.
    const stockGuardClient=await pool.connect();
    try{
      await stockGuardClient.query("BEGIN");
      await stockGuardClient.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
      const member=(await stockGuardClient.query(
        "SELECT id FROM tenant_memberships WHERE tenant_id=$1 ORDER BY created_at LIMIT 1",[tenantId]
      )).rows[0];
      await assert.rejects(stockGuardClient.query(`INSERT INTO inventory_movements
        (tenant_id,planting_cycle_id,inventory_lot_id,movement_type,quantity,quantity_unit,occurred_at,
         reference_type,reference_id,recorded_by_membership_id,client_mutation_id)
        VALUES ($1,$2,$3,'sale',11,'kg',now(),'sale',$4,$5,$6)`,
        [tenantId,cycleId,inventoryLotId,"40000000-0000-4000-8000-000000000020",member.id,
         "40000000-0000-4000-8000-000000000021"]));
      await stockGuardClient.query("ROLLBACK");
    } finally {
      stockGuardClient.release();
    }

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
    const ledger=await app.inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),payload:ledgerPayload});
    assert.equal(ledger.statusCode,201);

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

    const ledgerReplay=await app.inject({method:"POST",url:ledgerUrl,headers:headers(ownerToken),payload:ledgerPayload});
    assert.equal(ledgerReplay.statusCode,200);
    const ledgerConflict=await app.inject({
      method:"POST",url:ledgerUrl,headers:headers(ownerToken),
      payload:{...ledgerPayload,amount:260000}
    });
    assert.equal(ledgerConflict.statusCode,409);
    const costLedger=await app.inject({
      method:"POST",url:ledgerUrl,headers:headers(ownerToken),
      payload:{
        clientMutationId:"40000000-0000-4000-8000-000000000013",
        entryType:"cost",category:"seed-purchase",amount:100000,currency:"IDR",
        occurredAt:"2026-12-09T08:00:00+07:00"
      }
    });
    assert.equal(costLedger.statusCode,201);
    const foreignCurrencyCost=await app.inject({
      method:"POST",url:ledgerUrl,headers:headers(ownerToken),
      payload:{
        clientMutationId:"40000000-0000-4000-8000-000000000017",
        entryType:"cost",category:"packaging",amount:10,currency:"USD",
        occurredAt:"2026-12-09T09:00:00+07:00"
      }
    });
    assert.equal(foreignCurrencyCost.statusCode,201);

    const economics=await app.inject({
      method:"GET",url:`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/economics`,
      headers:headers(viewerToken)
    });
    assert.equal(economics.statusCode,200);
    assert.equal(economics.json().data.length,2,"economics must return independent totals per currency");
    const idrEconomics=economics.json().data.find((item:{currency:string})=>item.currency==="IDR");
    const usdEconomics=economics.json().data.find((item:{currency:string})=>item.currency==="USD");
    assert.ok(idrEconomics);
    assert.ok(usdEconomics);
    assert.equal(Number(usdEconomics.totalCost),10);
    assert.equal(Number(usdEconomics.totalRevenue),0);
    assert.equal(usdEconomics.netMarginPercent,null);
    assert.equal(Number(idrEconomics.totalCost),100000);
    assert.equal(Number(idrEconomics.totalRevenue),330000);
    assert.equal(Number(idrEconomics.net),230000);
    assert.equal(Number(idrEconomics.netMarginPercent),69.7);
    assert.equal(idrEconomics.costEntryCount,1);
    assert.equal(idrEconomics.revenueEntryCount,2);
    assert.deepEqual(
      idrEconomics.categoryBreakdown.map((item:{entryType:string;category:string;totalAmount:string|number;entryCount:number})=>({
        entryType:item.entryType,category:item.category,totalAmount:Number(item.totalAmount),entryCount:item.entryCount
      })),
      [
        {entryType:"cost",category:"seed-purchase",totalAmount:100000,entryCount:1},
        {entryType:"revenue",category:"harvest-sale",totalAmount:250000,entryCount:1},
        {entryType:"revenue",category:"sales",totalAmount:80000,entryCount:1}
      ]
    );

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
        assert.equal(Number(response.json().data[0].totalCost),100000);
        assert.equal(Number(response.json().data[0].totalRevenue),330000);
        assert.equal(Number(response.json().data[0].netMarginPercent),69.7);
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
    assert.ok(auditCount>=3);
    assert.ok(treatmentId);
  } finally {
    await app.close();
    await pool.end();
    await new Promise<void>(resolve=>jwksServer.close(()=>resolve()));
    for(const [key,value] of Object.entries({AUTH_ISSUER:previous.issuer,AUTH_AUDIENCE:previous.audience,AUTH_JWKS_URL:previous.jwks})){
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});
