import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type Params={tenantId:string;cycleId:string;runId:string;advisoryId:string};
type LinkBody={clientMutationId:string;observationId:string;contextNote?:string};
type EvaluationBody={
 clientMutationId:string;followupLinkId:string;baselineObservationId:string;
 outcome:"improved"|"unchanged"|"worsened"|"mixed"|"inconclusive";
 summary:string;uncertaintyNotes?:string;supersedesEvaluationId?:string;revisionReason?:string;
};
const uuid={type:"string",format:"uuid"};
const paramsSchema={type:"object",required:["tenantId","cycleId","runId","advisoryId"],additionalProperties:false,
 properties:{tenantId:uuid,cycleId:uuid,runId:uuid,advisoryId:uuid}};
const linkBodySchema={type:"object",required:["clientMutationId","observationId"],additionalProperties:false,
 properties:{clientMutationId:uuid,observationId:uuid,contextNote:{type:"string",maxLength:1000}}};
const evaluationBodySchema={type:"object",required:["clientMutationId","followupLinkId","baselineObservationId","outcome","summary"],additionalProperties:false,
 properties:{clientMutationId:uuid,followupLinkId:uuid,baselineObservationId:uuid,
 outcome:{type:"string",enum:["improved","unchanged","worsened","mixed","inconclusive"]},
 summary:{type:"string",minLength:3,maxLength:4000},uncertaintyNotes:{type:"string",maxLength:2000},
 supersedesEvaluationId:uuid,revisionReason:{type:"string",minLength:10,maxLength:1000}}};
const fail=(statusCode:number,code:string,message:string)=>({statusCode,body:{error:{code,message}}});
function canonicalize(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonicalize);
 if(value!==null&&typeof value==="object")return Object.fromEntries(Object.entries(value as Record<string,unknown>)
  .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,canonicalize(item)]));
 return value;
}
const canonicalJson=(value:unknown)=>JSON.stringify(canonicalize(value));
const sha256=(value:string)=>createHash("sha256").update(value).digest("hex");
const roleAllowed=(role:string)=>["owner","admin","farm_manager","agronomist"].includes(role);

export async function registerPlantAnalysisAdvisoryFollowupRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 const base="/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId";

 app.get<{Params:Params}>(base+"/followup-candidates",
  {schema:{params:paramsSchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const advisory=await client.query<{createdAt:Date|string}>(
    `SELECT created_at AS "createdAt" FROM plant_analysis_advisories
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3 AND id=$4`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.params.advisoryId]);
   if(!advisory.rows[0])return fail(404,"RESOURCE_NOT_FOUND","Advisory tidak ditemukan.");
   const rows=await client.query(
    `SELECT o.id,o.observed_at AS "observedAt",o.source,o.summary,
      COALESCE(jsonb_agg(jsonb_build_object(
       'cropMetricId',om.crop_metric_id,'metricCode',cm.code,'metricName',cm.name,
       'numericValue',om.numeric_value,'textValue',om.text_value,'booleanValue',om.boolean_value,
       'unit',om.unit,'canonicalUnit',cm.canonical_unit
      ) ORDER BY cm.code) FILTER(WHERE om.id IS NOT NULL),'[]'::jsonb) AS metrics
     FROM observations o
     LEFT JOIN observation_metrics om ON om.tenant_id=o.tenant_id AND om.observation_id=o.id
     LEFT JOIN crop_metrics cm ON cm.id=om.crop_metric_id
     WHERE o.tenant_id=$1 AND o.planting_cycle_id=$2
       AND o.observed_at>$3 AND o.source_plant_analysis_advisory_id IS NULL
     GROUP BY o.id ORDER BY o.observed_at DESC,o.id DESC LIMIT 100`,
    [actor.tenantId,req.params.cycleId,advisory.rows[0].createdAt]);
   return{body:{data:rows.rows}};
  })
 );

 app.post<{Params:Params;Body:LinkBody}>(base+"/followups",
  {schema:{params:paramsSchema,body:linkBodySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:write",async(client,actor)=>{
   if(!roleAllowed(actor.role))return fail(403,"A7_FOLLOWUP_ROLE_REQUIRED","Peran tenant tidak berwenang menautkan observasi tindak lanjut.");
   const payload={tenantId:actor.tenantId,cycleId:req.params.cycleId,runId:req.params.runId,
    advisoryId:req.params.advisoryId,observationId:req.body.observationId,
    contextNote:req.body.contextNote?.trim()||null};
   const requestHash=sha256(canonicalJson(payload));
   // Serialize the tenant-scoped link mutation key before lookup so the same
   // key cannot race across different observations or advisory pairs.
   await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
    [`idempotency:followup-link:${actor.tenantId}:${req.body.clientMutationId}`]
   );
   const advisory=await client.query<{id:string;createdAt:Date|string}>(
    `SELECT id,created_at AS "createdAt" FROM plant_analysis_advisories
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3 AND id=$4`,
    [actor.tenantId,req.params.cycleId,req.params.runId,req.params.advisoryId]);
   if(!advisory.rows[0])return fail(404,"RESOURCE_NOT_FOUND","Advisory tidak ditemukan.");
   const prior=await client.query<{id:string;requestHash:string;observationId:string}>(
    `SELECT id,request_hash AS "requestHash",observation_id AS "observationId"
     FROM plant_analysis_advisory_followup_links
     WHERE tenant_id=$1 AND client_mutation_id=$2`,
    [actor.tenantId,req.body.clientMutationId]);
   if(prior.rows[0]){
    if(prior.rows[0].requestHash!==requestHash)return fail(409,"A7_IDEMPOTENCY_CONFLICT","clientMutationId telah digunakan untuk tautan tindak lanjut yang berbeda.");
    return{body:{data:{id:prior.rows[0].id,observationId:prior.rows[0].observationId,replayed:true}}};
   }
   const observation=await client.query<{id:string;observedAt:Date|string;sourceAdvisoryId:string|null}>(
    `SELECT id,observed_at AS "observedAt",source_plant_analysis_advisory_id AS "sourceAdvisoryId"
     FROM observations WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 FOR UPDATE`,
    [actor.tenantId,req.params.cycleId,req.body.observationId]);
   const row=observation.rows[0];
   if(!row)return fail(404,"RESOURCE_NOT_FOUND","Observasi tidak ditemukan.");
   if(new Date(row.observedAt).getTime()<=new Date(advisory.rows[0].createdAt).getTime())
    return fail(409,"A7_FOLLOWUP_CHRONOLOGY_INVALID","Observasi tindak lanjut harus terjadi setelah advisory dibuat.");
   if(new Date(row.observedAt).getTime()>Date.now()+5*60*1000)
    return fail(409,"A7_FOLLOWUP_FUTURE_DATED","Observasi tindak lanjut tidak boleh bertanggal masa depan.");
   if(row.sourceAdvisoryId!==null){
    const existingLink=await client.query<{id:string;requestHash:string}>(
     `SELECT id,request_hash AS "requestHash" FROM plant_analysis_advisory_followup_links
      WHERE tenant_id=$1 AND advisory_id=$2 AND observation_id=$3`,
     [actor.tenantId,req.params.advisoryId,req.body.observationId]);
    if(existingLink.rows[0]?.requestHash===requestHash)
     return{body:{data:{id:existingLink.rows[0].id,observationId:row.id,replayed:true}}};
    return fail(409,"A7_OBSERVATION_ALREADY_LINKED","Observasi sudah tertaut pada advisory lain atau payload tautannya berbeda.");
   }
   await client.query(
    `UPDATE observations SET source_plant_analysis_advisory_id=$4
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3 AND source_plant_analysis_advisory_id IS NULL`,
    [actor.tenantId,req.params.cycleId,row.id,req.params.advisoryId]);
   const inserted=await client.query<{id:string}>(
    `INSERT INTO plant_analysis_advisory_followup_links(
      tenant_id,planting_cycle_id,advisory_id,observation_id,client_mutation_id,request_hash,
      context_note,linked_by_membership_id
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,row.id,req.body.clientMutationId,
     requestHash,payload.contextNote,actor.membershipId]);
   const created=inserted.rows[0];
   if(!created)return fail(500,"A7_FOLLOWUP_INSERT_FAILED","Tautan observasi tindak lanjut tidak berhasil disimpan.");
   return{statusCode:201,body:{data:{id:created.id,observationId:row.id,replayed:false}}};
  })
 );

 app.get<{Params:Params;Querystring:{limit?:string}}>(base+"/followups",
  {schema:{params:paramsSchema,querystring:{type:"object",additionalProperties:false,properties:{limit:{type:"string",pattern:"^[1-9][0-9]?$"}}}}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const limit=Math.min(50,Math.max(1,Number(req.query.limit??"25")));
   const rows=await client.query(
    `SELECT l.id,l.observation_id AS "observationId",l.context_note AS "contextNote",
      l.linked_at AS "linkedAt",l.linked_by_membership_id AS "linkedByMembershipId",
      o.observed_at AS "observedAt",o.source,o.summary,
      COALESCE(jsonb_agg(jsonb_build_object(
       'id',om.id,'metricId',cm.id,'metricCode',cm.code,'metricName',cm.name,
       'numericValue',om.numeric_value,'textValue',om.text_value,'booleanValue',om.boolean_value,
       'unit',om.unit,'canonicalUnit',cm.canonical_unit
      ) ORDER BY cm.code) FILTER(WHERE om.id IS NOT NULL),'[]'::jsonb) AS metrics
     FROM plant_analysis_advisory_followup_links l
     JOIN observations o ON o.tenant_id=l.tenant_id AND o.planting_cycle_id=l.planting_cycle_id AND o.id=l.observation_id
     LEFT JOIN observation_metrics om ON om.tenant_id=o.tenant_id AND om.observation_id=o.id
     LEFT JOIN crop_metrics cm ON cm.id=om.crop_metric_id
     WHERE l.tenant_id=$1 AND l.planting_cycle_id=$2 AND l.advisory_id=$3
     GROUP BY l.id,o.id
     ORDER BY o.observed_at DESC,o.id DESC LIMIT $4`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,limit]);
   return{body:{data:rows.rows}};
  })
 );

 app.post<{Params:Params;Body:EvaluationBody}>(base+"/followup-evaluations",
  {schema:{params:paramsSchema,body:evaluationBodySchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:review",async(client,actor)=>{
   if(actor.role!=="agronomist")return fail(403,"A7_REVIEWER_ROLE_REQUIRED","Evaluasi tindak lanjut hanya dapat dicatat oleh agronomist aktif.");
   const link=await client.query<{id:string;observationId:string;observedAt:Date|string;advisoryCreatedAt:Date|string;runId:string;snapshotDocument:unknown}>(
    `SELECT l.id,l.observation_id AS "observationId",o.observed_at AS "observedAt",
      a.created_at AS "advisoryCreatedAt",a.analysis_run_id AS "runId",s.snapshot_document AS "snapshotDocument"
     FROM plant_analysis_advisory_followup_links l
     JOIN observations o ON o.tenant_id=l.tenant_id AND o.planting_cycle_id=l.planting_cycle_id AND o.id=l.observation_id
     JOIN plant_analysis_advisories a ON a.tenant_id=l.tenant_id AND a.planting_cycle_id=l.planting_cycle_id AND a.id=l.advisory_id
     JOIN plant_analysis_runs r ON r.tenant_id=a.tenant_id AND r.planting_cycle_id=a.planting_cycle_id AND r.id=a.analysis_run_id
     JOIN plant_analysis_evidence_snapshots s ON s.tenant_id=r.tenant_id AND s.planting_cycle_id=r.planting_cycle_id AND s.id=r.evidence_snapshot_id
     WHERE l.tenant_id=$1 AND l.planting_cycle_id=$2 AND l.advisory_id=$3
       AND l.id=$4 AND a.analysis_run_id=$5`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,req.body.followupLinkId,req.params.runId]);
   const linkRow=link.rows[0];
   if(!linkRow)return fail(404,"RESOURCE_NOT_FOUND","Tautan observasi tindak lanjut tidak ditemukan.");
   const baseline=await client.query<{observedAt:Date|string}>(
    `SELECT observed_at AS "observedAt" FROM observations
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3`,
    [actor.tenantId,req.params.cycleId,req.body.baselineObservationId]);
   if(!baseline.rows[0])return fail(404,"RESOURCE_NOT_FOUND","Observasi baseline tidak ditemukan.");
   const snapshot=linkRow.snapshotDocument as {observations?:Array<{id?:string}>};
   if(!Array.isArray(snapshot?.observations)||!snapshot.observations.some(item=>item.id===req.body.baselineObservationId))
    return fail(422,"A7_BASELINE_NOT_IN_A1_SNAPSHOT","Observasi baseline harus termasuk immutable A1 snapshot pada analysis run ini.");
   if(new Date(linkRow.observedAt).getTime()<=new Date(baseline.rows[0].observedAt).getTime())
    return fail(409,"A7_FOLLOWUP_CHRONOLOGY_INVALID","Observasi tindak lanjut harus lebih baru daripada baseline.");
   const payload={advisoryId:req.params.advisoryId,followupLinkId:req.body.followupLinkId,
    baselineObservationId:req.body.baselineObservationId,outcome:req.body.outcome,
    summary:req.body.summary.trim(),uncertaintyNotes:req.body.uncertaintyNotes?.trim()||null,
    supersedesEvaluationId:req.body.supersedesEvaluationId??null,
    revisionReason:req.body.revisionReason?.trim()||null};
   const requestHash=sha256(canonicalJson(payload));
   // Serialize the tenant-scoped evaluation idempotency key before its first
   // lookup, including when the same key races across different follow-up pairs.
   await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
    [`idempotency:${actor.tenantId}:${req.body.clientMutationId}`]
   );
   const prior=await client.query<{id:string;requestHash:string}>(
    `SELECT id,request_hash AS "requestHash" FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND client_mutation_id=$2`,
    [actor.tenantId,req.body.clientMutationId]);
   if(prior.rows[0]){
    if(prior.rows[0].requestHash!==requestHash)return fail(409,"A7_IDEMPOTENCY_CONFLICT","clientMutationId telah digunakan untuk evaluasi yang berbeda.");
    const replay=await client.query(
     `SELECT id,advisory_id AS "advisoryId",followup_observation_id AS "followupObservationId",
       baseline_observation_id AS "baselineObservationId",outcome,summary,uncertainty_notes AS "uncertaintyNotes",
       metric_comparisons AS "metricComparisons",evaluated_at AS "evaluatedAt",
       revision_no AS "revisionNo",supersedes_evaluation_id AS "supersedesEvaluationId",
       revision_reason AS "revisionReason",
       baseline_observed_at AS "baselineObservedAt",followup_observed_at AS "followupObservedAt",
       evidence_schema_version AS "evidenceSchemaVersion",evidence_hash AS "evidenceHash"
      FROM plant_analysis_advisory_followup_evaluations WHERE tenant_id=$1 AND id=$2`,
     [actor.tenantId,prior.rows[0].id]);
    return{body:{data:replay.rows[0],replayed:true}};
   }
   // Serialize competing revisions for this tenant/advisory/follow-up pair
   // before reading the latest revision. The database trigger takes the same
   // transaction-scoped advisory lock as a final integrity backstop.
   await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
    [`${actor.tenantId}:${req.params.advisoryId}:${linkRow.observationId}`]
   );
   // Recheck idempotency after acquiring the lifecycle lock. Two identical
   // requests can both miss the pre-lock lookup; the second must replay the
   // first committed row instead of reporting a stale-revision conflict.
   const serializedPrior=await client.query<{id:string;requestHash:string}>(
    `SELECT id,request_hash AS "requestHash"
     FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND client_mutation_id=$2`,
    [actor.tenantId,req.body.clientMutationId]
   );
   if(serializedPrior.rows[0]){
    if(serializedPrior.rows[0].requestHash!==requestHash)
     return fail(409,"A7_IDEMPOTENCY_CONFLICT","clientMutationId telah digunakan untuk evaluasi yang berbeda.");
    const replay=await client.query(
     `SELECT id,advisory_id AS "advisoryId",followup_observation_id AS "followupObservationId",
       baseline_observation_id AS "baselineObservationId",outcome,summary,uncertainty_notes AS "uncertaintyNotes",
       metric_comparisons AS "metricComparisons",evaluated_at AS "evaluatedAt",
       revision_no AS "revisionNo",supersedes_evaluation_id AS "supersedesEvaluationId",
       revision_reason AS "revisionReason",
       baseline_observed_at AS "baselineObservedAt",followup_observed_at AS "followupObservedAt",
       evidence_schema_version AS "evidenceSchemaVersion",evidence_hash AS "evidenceHash"
      FROM plant_analysis_advisory_followup_evaluations WHERE tenant_id=$1 AND id=$2`,
     [actor.tenantId,serializedPrior.rows[0].id]
    );
    return{body:{data:replay.rows[0],replayed:true}};
   }
   const latest=await client.query<{id:string;revisionNo:number}>(
    `SELECT id,revision_no AS "revisionNo"
     FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND advisory_id=$2 AND followup_observation_id=$3
     ORDER BY revision_no DESC LIMIT 1`,
    [actor.tenantId,req.params.advisoryId,linkRow.observationId]);
   const latestRevision=latest.rows[0];
   let revisionNo=1;
   if(!latestRevision){
    if(payload.supersedesEvaluationId!==null||payload.revisionReason!==null)
     return fail(409,"A8_INITIAL_REVISION_INVALID","Evaluasi awal tidak boleh menyupersesi revisi lain.");
   }else{
    if(payload.supersedesEvaluationId!==latestRevision.id||!payload.revisionReason)
     return fail(409,"A8_REVISION_CHAIN_CONFLICT","Koreksi harus menyupersesi revisi terakhir dan menyertakan alasan.");
    revisionNo=latestRevision.revisionNo+1;
   }
   const evidenceSchemaVersion="a9-evidence-provenance-v1";
   const baselineObservedAt=new Date(baseline.rows[0].observedAt).toISOString();
   const followupObservedAt=new Date(linkRow.observedAt).toISOString();
   const metrics=await client.query(
    `WITH metric_ids AS (
       SELECT crop_metric_id FROM observation_metrics
       WHERE tenant_id=$1 AND observation_id=$2
       UNION
       SELECT crop_metric_id FROM observation_metrics
       WHERE tenant_id=$1 AND observation_id=$3
     )
     SELECT cm.id AS "metricId",cm.code AS "metricCode",cm.name AS "metricName",
       cm.canonical_unit AS "canonicalUnit",
       bm.id AS "baselineMetricRecordId",fm.id AS "followupMetricRecordId",
       bm.numeric_value::text AS "baselineValue",fm.numeric_value::text AS "followupValue",
       CASE
         WHEN bm.id IS NULL THEN 'missing_baseline'
         WHEN fm.id IS NULL THEN 'missing_followup'
         WHEN COALESCE(bm.unit,cm.canonical_unit) IS DISTINCT FROM COALESCE(fm.unit,cm.canonical_unit)
           THEN 'unit_mismatch'
         WHEN cm.canonical_unit IS NOT NULL AND (
           COALESCE(bm.unit,cm.canonical_unit)<>cm.canonical_unit
           OR COALESCE(fm.unit,cm.canonical_unit)<>cm.canonical_unit
         ) THEN 'non_canonical_unit'
         WHEN bm.numeric_value IS NULL OR fm.numeric_value IS NULL THEN 'non_numeric'
         ELSE 'comparable'
       END AS "comparisonStatus",
       CASE WHEN bm.id IS NOT NULL AND fm.id IS NOT NULL
         AND COALESCE(bm.unit,cm.canonical_unit)=COALESCE(fm.unit,cm.canonical_unit)
         AND (cm.canonical_unit IS NULL OR (
           COALESCE(bm.unit,cm.canonical_unit)=cm.canonical_unit
           AND COALESCE(fm.unit,cm.canonical_unit)=cm.canonical_unit
         ))
         AND bm.numeric_value IS NOT NULL AND fm.numeric_value IS NOT NULL
         THEN (fm.numeric_value-bm.numeric_value)::text ELSE NULL END AS delta,
       CASE WHEN bm.id IS NULL OR fm.id IS NULL
         OR COALESCE(bm.unit,cm.canonical_unit) IS DISTINCT FROM COALESCE(fm.unit,cm.canonical_unit)
         OR (cm.canonical_unit IS NOT NULL AND (
           COALESCE(bm.unit,cm.canonical_unit)<>cm.canonical_unit
           OR COALESCE(fm.unit,cm.canonical_unit)<>cm.canonical_unit
         ))
         OR bm.numeric_value IS NULL OR fm.numeric_value IS NULL THEN 'unknown'
         WHEN fm.numeric_value>bm.numeric_value THEN 'increased'
         WHEN fm.numeric_value<bm.numeric_value THEN 'decreased'
         ELSE 'unchanged'
       END AS change,
       COALESCE(bm.unit,fm.unit,cm.canonical_unit) AS unit,
       $4::text AS "baselineObservedAt",
       $5::text AS "followupObservedAt",
       'observe_only'::text AS interpretation
     FROM metric_ids ids
     JOIN crop_metrics cm ON cm.id=ids.crop_metric_id
     LEFT JOIN observation_metrics bm
       ON bm.tenant_id=$1 AND bm.observation_id=$2 AND bm.crop_metric_id=cm.id
     LEFT JOIN observation_metrics fm
       ON fm.tenant_id=$1 AND fm.observation_id=$3 AND fm.crop_metric_id=cm.id
     ORDER BY cm.code,cm.id`,
    [actor.tenantId,req.body.baselineObservationId,linkRow.observationId,
     baseline.rows[0].observedAt,linkRow.observedAt]);
   const evidenceHash=sha256(canonicalJson({
    schemaVersion:evidenceSchemaVersion,
    baselineObservationId:req.body.baselineObservationId,
    baselineObservedAt,
    followupObservationId:linkRow.observationId,
    followupObservedAt,
    metricComparisons:metrics.rows
   }));
   const inserted=await client.query(
    `INSERT INTO plant_analysis_advisory_followup_evaluations(
      tenant_id,planting_cycle_id,advisory_id,analysis_run_id,baseline_observation_id,followup_observation_id,
      outcome,summary,uncertainty_notes,metric_comparisons,evaluated_by_membership_id,client_mutation_id,request_hash,followup_link_id,
      revision_no,supersedes_evaluation_id,revision_reason,
      baseline_observed_at,followup_observed_at,evidence_schema_version,evidence_hash
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     RETURNING id,advisory_id AS "advisoryId",followup_observation_id AS "followupObservationId",
       revision_no AS "revisionNo",supersedes_evaluation_id AS "supersedesEvaluationId",revision_reason AS "revisionReason",
       baseline_observation_id AS "baselineObservationId",outcome,summary,uncertainty_notes AS "uncertaintyNotes",
       metric_comparisons AS "metricComparisons",evaluated_at AS "evaluatedAt",
       baseline_observed_at AS "baselineObservedAt",followup_observed_at AS "followupObservedAt",
       evidence_schema_version AS "evidenceSchemaVersion",evidence_hash AS "evidenceHash"`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,linkRow.runId,req.body.baselineObservationId,
     linkRow.observationId,payload.outcome,payload.summary,payload.uncertaintyNotes,JSON.stringify(metrics.rows),
     actor.membershipId,req.body.clientMutationId,requestHash,linkRow.id,revisionNo,
     payload.supersedesEvaluationId,payload.revisionReason,baselineObservedAt,followupObservedAt,
     evidenceSchemaVersion,evidenceHash]);
   return{statusCode:201,body:{data:inserted.rows[0],replayed:false}};
  })
 );

 app.get<{Params:Params}>(base+"/followup-evaluations",
  {schema:{params:paramsSchema}},
  (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"plant_health:read",async(client,actor)=>{
   const rows=await client.query(
    `SELECT id,followup_link_id AS "followupLinkId",baseline_observation_id AS "baselineObservationId",
      followup_observation_id AS "followupObservationId",outcome,summary,
      uncertainty_notes AS "uncertaintyNotes",metric_comparisons AS "metricComparisons",
      evaluated_by_membership_id AS "evaluatedByMembershipId",evaluated_at AS "evaluatedAt",
      revision_no AS "revisionNo",supersedes_evaluation_id AS "supersedesEvaluationId",
      revision_reason AS "revisionReason",
      baseline_observed_at AS "baselineObservedAt",followup_observed_at AS "followupObservedAt",
      evidence_schema_version AS "evidenceSchemaVersion",evidence_hash AS "evidenceHash"
     FROM plant_analysis_advisory_followup_evaluations
     WHERE tenant_id=$1 AND planting_cycle_id=$2 AND advisory_id=$3 AND analysis_run_id=$4
     ORDER BY followup_observation_id,revision_no ASC,id ASC LIMIT 100`,
    [actor.tenantId,req.params.cycleId,req.params.advisoryId,req.params.runId]);
   return{body:{data:rows.rows}};
  })
 );
}
