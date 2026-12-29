import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type Params={tenantId:string;cycleId:string;runId:string;advisoryId:string;evaluationId:string};
type VerifyBody={clientMutationId:string};
type Check={code:string;status:"pass"|"fail"|"not_applicable"|"unknown"};
const uuid={type:"string",format:"uuid"};
const paramsSchema={type:"object",required:["tenantId","cycleId","runId","advisoryId","evaluationId"],additionalProperties:false,
 properties:{tenantId:uuid,cycleId:uuid,runId:uuid,advisoryId:uuid,evaluationId:uuid}};
const bodySchema={type:"object",required:["clientMutationId"],additionalProperties:false,
 properties:{clientMutationId:uuid}};
const base="/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits";
const verifierVersion="a14-canonical-verifier-v1";
const fail=(statusCode:number,code:string,message:string)=>({statusCode,body:{error:{code,message}}});
const canonicalize=(value:unknown):unknown=>Array.isArray(value)?value.map(canonicalize):
 value!==null&&typeof value==="object"?Object.fromEntries(Object.entries(value as Record<string,unknown>)
 .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,canonicalize(item)])):value;
const canonicalJson=(value:unknown)=>JSON.stringify(canonicalize(value));
const sha256=(value:string)=>createHash("sha256").update(value).digest("hex");

type AuditRow={
 id:string;evaluationId:string;verificationNo:number;verificationStatus:string;
 verifierVersion:string;checks:Check[];evidenceSchemaVersion:string;evidenceHash:string|null;
 verifiedAt:string;verifiedByMembershipId:string;previousAuditHash:string|null;auditHash:string;
 clientMutationId:string;requestHash:string;cycleId?:string;advisoryId?:string;runId?:string;
};
type EvaluationRow={
 id:string;cycleId:string;advisoryId:string;runId:string;baselineObservationId:string;
 followupObservationId:string;followupLinkId:string;evidenceSchemaVersion:string;
 storedEvidenceHash:string|null;metricComparisons:unknown;
 baselineObservedAt:string;followupObservedAt:string;
 currentBaselineObservedAt:string|null;currentFollowupObservedAt:string|null;
 linkObservationId:string|null;linkAdvisoryId:string|null;linkCycleId:string|null;
 advisoryRunId:string|null;snapshotDocument:unknown|null;revisionNo:number;
};

async function evaluate(client:PoolClient,tenantId:string,params:Params){
 const result=await client.query<EvaluationRow>(
  `SELECT e.id,e.planting_cycle_id AS "cycleId",e.advisory_id AS "advisoryId",
    e.analysis_run_id AS "runId",e.baseline_observation_id AS "baselineObservationId",
    e.followup_observation_id AS "followupObservationId",e.followup_link_id AS "followupLinkId",
    e.revision_no AS "revisionNo",e.evidence_schema_version AS "evidenceSchemaVersion",
    btrim(e.evidence_hash) AS "storedEvidenceHash",e.metric_comparisons AS "metricComparisons",
    plant_analysis_timestamp_utc_text(e.baseline_observed_at) AS "baselineObservedAt",
    plant_analysis_timestamp_utc_text(e.followup_observed_at) AS "followupObservedAt",
    plant_analysis_timestamp_utc_text(b.observed_at) AS "currentBaselineObservedAt",
    plant_analysis_timestamp_utc_text(f.observed_at) AS "currentFollowupObservedAt",
    l.observation_id AS "linkObservationId",l.advisory_id AS "linkAdvisoryId",
    l.planting_cycle_id AS "linkCycleId",a.analysis_run_id AS "advisoryRunId",
    s.snapshot_document AS "snapshotDocument"
   FROM plant_analysis_advisory_followup_evaluations e
   LEFT JOIN observations b ON b.tenant_id=e.tenant_id
     AND b.planting_cycle_id=e.planting_cycle_id AND b.id=e.baseline_observation_id
   LEFT JOIN observations f ON f.tenant_id=e.tenant_id
     AND f.planting_cycle_id=e.planting_cycle_id AND f.id=e.followup_observation_id
   LEFT JOIN plant_analysis_advisory_followup_links l ON l.tenant_id=e.tenant_id
     AND l.planting_cycle_id=e.planting_cycle_id AND l.id=e.followup_link_id
   LEFT JOIN plant_analysis_advisories a ON a.tenant_id=e.tenant_id
     AND a.planting_cycle_id=e.planting_cycle_id AND a.id=e.advisory_id
   LEFT JOIN plant_analysis_runs r ON r.tenant_id=e.tenant_id
     AND r.planting_cycle_id=e.planting_cycle_id AND r.id=e.analysis_run_id
   LEFT JOIN plant_analysis_evidence_snapshots s ON s.tenant_id=r.tenant_id
     AND s.planting_cycle_id=r.planting_cycle_id AND s.id=r.evidence_snapshot_id
   WHERE e.tenant_id=$1 AND e.planting_cycle_id=$2 AND e.advisory_id=$3
     AND e.analysis_run_id=$4 AND e.id=$5`,
  [tenantId,params.cycleId,params.advisoryId,params.runId,params.evaluationId]
 );
 const row=result.rows[0];
 if(!row)return null;
 const checks:Check[]=[];
 const add=(code:string,status:Check["status"])=>checks.push({code,status});
 const snapshot=row.snapshotDocument as {observations?:Array<{id?:string}>}|null;
 const baselineInSnapshot=Array.isArray(snapshot?.observations)
  &&snapshot.observations.some(item=>item.id===row.baselineObservationId);
 add("baseline_observation_exists",row.currentBaselineObservedAt?"pass":"fail");
 add("followup_observation_exists",row.currentFollowupObservedAt?"pass":"fail");
 add("followup_link_consistency",row.linkObservationId===row.followupObservationId
  &&row.linkAdvisoryId===row.advisoryId&&row.linkCycleId===row.cycleId?"pass":"fail");
 add("advisory_run_consistency",row.advisoryRunId===row.runId?"pass":"fail");
 add("a1_snapshot_baseline_membership",baselineInSnapshot?"pass":"fail");
 add("baseline_timestamp_consistency",row.currentBaselineObservedAt===row.baselineObservedAt?"pass":"fail");
 add("followup_timestamp_consistency",row.currentFollowupObservedAt===row.followupObservedAt?"pass":"fail");
 if(row.currentBaselineObservedAt&&row.currentFollowupObservedAt){
  add("observation_chronology",Date.parse(row.currentFollowupObservedAt)>Date.parse(row.currentBaselineObservedAt)?"pass":"fail");
 }else add("observation_chronology","unknown");

 if(row.evidenceSchemaVersion==="a7-legacy-v1"){
  add("evidence_hash","not_applicable");add("metric_payload_recomputation","not_applicable");
  return{row,checks,status:"legacy_unverifiable" as const};
 }
 if(row.evidenceSchemaVersion!=="a9-evidence-provenance-v1"){
  add("evidence_hash","unknown");add("metric_payload_recomputation","unknown");
  return{row,checks,status:"unsupported_schema" as const};
 }
 if(!row.currentBaselineObservedAt||!row.currentFollowupObservedAt){
  add("metric_payload_recomputation","unknown");add("evidence_hash","unknown");
 }else{
  const recomputed=await client.query<{metricComparisons:unknown}>(
   `SELECT plant_analysis_followup_metric_comparisons($1,$2,$3,$4,$5) AS "metricComparisons"`,
   [tenantId,row.baselineObservationId,row.followupObservationId,row.currentBaselineObservedAt,row.currentFollowupObservedAt]
  );
  const expectedMetrics=recomputed.rows[0]?.metricComparisons;
  const metricsMatch=expectedMetrics!==undefined&&canonicalJson(expectedMetrics)===canonicalJson(row.metricComparisons);
  add("metric_payload_recomputation",metricsMatch?"pass":"fail");
  if(expectedMetrics===undefined)add("evidence_hash","unknown");
  else{
   const hash=await client.query<{evidenceHash:string}>(
    `SELECT plant_analysis_followup_evidence_sha256($1,$2,$3,$4,$5,$6::jsonb) AS "evidenceHash"`,
    [row.evidenceSchemaVersion,row.baselineObservationId,row.currentBaselineObservedAt,
     row.followupObservationId,row.currentFollowupObservedAt,JSON.stringify(expectedMetrics)]
   );
   const expectedHash=hash.rows[0]?.evidenceHash;
   add("evidence_hash",expectedHash&&row.storedEvidenceHash===expectedHash?"pass":"fail");
  }
 }
 const failed=checks.some(check=>check.status==="fail");
 const unknown=checks.some(check=>check.status==="unknown");
 return{row,checks,status:failed?"integrity_mismatch" as const:unknown?"incomplete_provenance" as const:"verified" as const};
}

export async function registerPlantAnalysisVerificationAuditRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 app.post<{Params:Params;Body:VerifyBody}>(base,
  {schema:{params:paramsSchema,body:bodySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const requestHash=sha256(canonicalJson({tenantId:actor.tenantId,cycleId:req.params.cycleId,runId:req.params.runId,advisoryId:req.params.advisoryId,evaluationId:req.params.evaluationId,verifierVersion}));
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [`${actor.tenantId}:verification-audit-mutation:${req.body.clientMutationId}`]);
   const prior=await client.query<AuditRow>(
    `SELECT id,"evaluation_id" AS "evaluationId",planting_cycle_id AS "cycleId",
      advisory_id AS "advisoryId",analysis_run_id AS "runId",verification_no AS "verificationNo",
      verification_status AS "verificationStatus",verifier_version AS "verifierVersion",
      checks,evidence_schema_version AS "evidenceSchemaVersion",btrim(evidence_hash) AS "evidenceHash",
      verified_at AS "verifiedAt",verified_by_membership_id AS "verifiedByMembershipId",
      btrim(previous_audit_hash) AS "previousAuditHash",btrim(audit_hash) AS "auditHash",
      client_mutation_id AS "clientMutationId",btrim(request_hash) AS "requestHash"
     FROM plant_analysis_verification_audits
     WHERE tenant_id=$1 AND client_mutation_id=$2`,
    [actor.tenantId,req.body.clientMutationId]
   );
   if(prior.rows[0]){
    if(prior.rows[0].evaluationId!==req.params.evaluationId||prior.rows[0].cycleId!==req.params.cycleId
      ||prior.rows[0].advisoryId!==req.params.advisoryId||prior.rows[0].runId!==req.params.runId
      ||prior.rows[0].verifierVersion!==verifierVersion||prior.rows[0].requestHash!==requestHash)
     return fail(409,"A17_IDEMPOTENCY_CONFLICT","clientMutationId telah digunakan untuk audit verifikasi yang berbeda.");
    return{body:{data:{...prior.rows[0],replayed:true}}};
   }
   const verified=await evaluate(client,actor.tenantId,req.params);
   if(!verified)return fail(404,"RESOURCE_NOT_FOUND","Evaluasi tindak lanjut tidak ditemukan.");
   const {row,checks,status}=verified;
   const inserted=await client.query<AuditRow>(
    `INSERT INTO plant_analysis_verification_audits(
      tenant_id,planting_cycle_id,advisory_id,analysis_run_id,evaluation_id,
      followup_observation_id,evaluation_revision_no,evidence_schema_version,evidence_hash,
      verifier_version,verification_status,checks,verified_by_membership_id,
      client_mutation_id,request_hash
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)
     RETURNING id,evaluation_id AS "evaluationId",verification_no AS "verificationNo",
      verification_status AS "verificationStatus",verifier_version AS "verifierVersion",
      checks,evidence_schema_version AS "evidenceSchemaVersion",btrim(evidence_hash) AS "evidenceHash",
      verified_at AS "verifiedAt",verified_by_membership_id AS "verifiedByMembershipId",
      btrim(previous_audit_hash) AS "previousAuditHash",btrim(audit_hash) AS "auditHash",
      client_mutation_id AS "clientMutationId",btrim(request_hash) AS "requestHash"`,
    [actor.tenantId,row.cycleId,row.advisoryId,row.runId,row.id,row.followupObservationId,
     row.revisionNo,row.evidenceSchemaVersion,row.storedEvidenceHash,verifierVersion,status,
     JSON.stringify(checks),actor.membershipId,req.body.clientMutationId,requestHash]
   );
   return{statusCode:201,body:{data:{...inserted.rows[0],replayed:false}}};
  })
 );

 app.get<{Params:Params;Querystring:{limit?:string}}>(base,
  {schema:{params:paramsSchema,querystring:{type:"object",additionalProperties:false,
   properties:{limit:{type:"string",pattern:"^(?:[1-9]|[1-4][0-9]|50)$"}}}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const limit=Math.min(50,Math.max(1,Number(req.query.limit??"25")));
   const rows=await client.query<AuditRow>(
    `SELECT id,evaluation_id AS "evaluationId",verification_no AS "verificationNo",
      verification_status AS "verificationStatus",verifier_version AS "verifierVersion",
      checks,evidence_schema_version AS "evidenceSchemaVersion",btrim(evidence_hash) AS "evidenceHash",
      verified_at AS "verifiedAt",verified_by_membership_id AS "verifiedByMembershipId",
      btrim(previous_audit_hash) AS "previousAuditHash",btrim(audit_hash) AS "auditHash",
      client_mutation_id AS "clientMutationId"
     FROM plant_analysis_verification_audits
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND advisory_id=$3
       AND analysis_run_id=$4 AND evaluation_id=$5
     ORDER BY verification_no DESC LIMIT $6`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,req.params.runId,req.params.evaluationId,limit]
   );
   return{body:{data:rows.rows}};
  })
 );

 app.get<{Params:Params}>(base+"/revision-continuity",
  {schema:{params:paramsSchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const evaluation=await client.query(
    `SELECT 1 FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND advisory_id=$3
       AND analysis_run_id=$4 AND id=$5`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,req.params.runId,req.params.evaluationId]
   );
   if(!evaluation.rowCount)return fail(404,"RESOURCE_NOT_FOUND","Evaluasi tindak lanjut tidak ditemukan.");
   const result=await client.query(
    `SELECT evaluation_id AS "evaluationId",root_evaluation_id AS "rootEvaluationId",
      revision_count AS "revisionCount",bridge_count AS "bridgeCount",
      anomaly_count AS "anomalyCount",continuity_status AS "continuityStatus",anomalies
     FROM plant_analysis_verification_revision_continuity($1,$2)`,
    [actor.tenantId,req.params.evaluationId]
   );
   reply.header("cache-control","no-store");
   return{body:{data:result.rows[0]}};
  })
 );

 app.get<{Params:Params}>(base+"/integrity",
  {schema:{params:paramsSchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const evaluation=await client.query(
    `SELECT 1 FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND advisory_id=$3
       AND analysis_run_id=$4 AND id=$5`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,req.params.runId,req.params.evaluationId]
   );
   if(!evaluation.rowCount)return fail(404,"RESOURCE_NOT_FOUND","Evaluasi tindak lanjut tidak ditemukan.");
   const result=await client.query(
    `SELECT evaluation_id AS "evaluationId",event_count AS "eventCount",
      valid_event_count AS "validEventCount",anomaly_count AS "anomalyCount",
      chain_status AS "chainStatus",anomalies,latest_audit_hash AS "latestAuditHash"
     FROM plant_analysis_verification_audit_chain_integrity($1,$2)`,
    [actor.tenantId,req.params.evaluationId]
   );
   reply.header("cache-control","no-store");
   return{body:{data:result.rows[0]}};
  })
 );

}
