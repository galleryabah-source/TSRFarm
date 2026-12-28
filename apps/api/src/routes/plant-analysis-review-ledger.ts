import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type Params={tenantId:string;cycleId:string;runId:string};
type ReviewBody={
  clientMutationId:string;
  decision:"differential_accepted"|"differential_rejected"|"more_evidence_required"|"escalated_for_expert";
  rationale:string;
  candidateCodes:string[];
  evidenceIds:string[];
};
const uuid={type:"string",format:"uuid"};
const paramsSchema={
  type:"object",required:["tenantId","cycleId","runId"],additionalProperties:false,
  properties:{tenantId:uuid,cycleId:uuid,runId:uuid}
};
const bodySchema={
  type:"object",required:["clientMutationId","decision","rationale","candidateCodes","evidenceIds"],
  additionalProperties:false,
  properties:{
    clientMutationId:uuid,
    decision:{type:"string",enum:["differential_accepted","differential_rejected","more_evidence_required","escalated_for_expert"]},
    rationale:{type:"string",minLength:30,maxLength:4000},
    candidateCodes:{type:"array",maxItems:25,uniqueItems:true,items:{type:"string",minLength:1,maxLength:120}},
    evidenceIds:{type:"array",maxItems:100,uniqueItems:true,items:{type:"string",minLength:1,maxLength:160}}
  }
};
function canonicalize(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonicalize);
  if(value!==null&&typeof value==="object")return Object.fromEntries(
    Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a<b?-1:a>b?1:0)
      .map(([key,item])=>[key,canonicalize(item)])
  );
  return value;
}
function canonicalJson(value:unknown):string{return JSON.stringify(canonicalize(value));}
function hash(value:string):string{return createHash("sha256").update(value).digest("hex");}
function isRecord(value:unknown):value is Record<string,unknown>{
  return value!==null&&typeof value==="object"&&!Array.isArray(value);
}

export function registerPlantAnalysisReviewRoutes(app:FastifyInstance,pool:Pool):void{
  app.post<{Params:Params;Body:ReviewBody}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews",
    {schema:{params:paramsSchema,body:bodySchema}},
    (req,reply)=>withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:review",
      async(client,actor)=>{
        const rationale=req.body.rationale.trim();
        if(rationale.length<30||rationale.length>4000)return{
          statusCode:400,
          body:{error:{code:"REVIEW_RATIONALE_INVALID",message:"Alasan review harus 30 sampai 4.000 karakter."}}
        };
        const runResult=await client.query<{
          id:string;cycleId:string;resultSha256:string;createdByMembershipId:string;result:unknown;
        }>(`
          SELECT id,planting_cycle_id AS "cycleId",result_sha256 AS "resultSha256",
            created_by_membership_id AS "createdByMembershipId",result_document AS result
          FROM plant_analysis_runs
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3
        `,[actor.tenantId,req.params.cycleId,req.params.runId]);
        const run=runResult.rows[0];
        if(!run)return{
          statusCode:404,
          body:{error:{code:"RESOURCE_NOT_FOUND",message:"Analysis run tidak ditemukan."}}
        };
        if(run.createdByMembershipId===actor.membershipId)return{
          statusCode:403,
          body:{error:{code:"REVIEWER_CANNOT_REVIEW_OWN_RUN",message:"Agronomist yang membuat analysis run tidak dapat meninjau run miliknya sendiri."}}
        };
        const resultDocument=isRecord(run.result)?run.result:null;
        const stages=Array.isArray(resultDocument?.stageEvaluations)?resultDocument.stageEvaluations:[];
        const candidateMap=new Map<string,Set<string>>();
        for(const stage of stages){
          if(!isRecord(stage)||!isRecord(stage.result)||!Array.isArray(stage.result.candidates))continue;
          for(const candidate of stage.result.candidates){
            if(!isRecord(candidate)||typeof candidate.causeCode!=="string")continue;
            const evidence=new Set<string>();
            for(const field of ["evidenceFor","evidenceAgainst"]){
              const values=candidate[field];
              if(Array.isArray(values))for(const value of values)if(typeof value==="string")evidence.add(value);
            }
            const current=candidateMap.get(candidate.causeCode)??new Set<string>();
            for(const id of evidence)current.add(id);
            candidateMap.set(candidate.causeCode,current);
          }
        }
        const codes=[...new Set(req.body.candidateCodes)].sort();
        const evidenceIds=[...new Set(req.body.evidenceIds)].sort();
        if(req.body.decision==="differential_accepted"&&codes.length===0)return{
          statusCode:400,
          body:{error:{code:"REVIEW_CANDIDATE_REQUIRED",message:"Keputusan menerima differential harus menyebut minimal satu kode kandidat."}}
        };
        if(codes.some(code=>!candidateMap.has(code)))return{
          statusCode:422,
          body:{error:{code:"REVIEW_CANDIDATE_NOT_IN_RUN",message:"Kode kandidat harus berasal dari hasil analysis run yang ditinjau."}}
        };
        const allowedEvidence=new Set(codes.flatMap(code=>[...(candidateMap.get(code)??new Set<string>())]));
        if(evidenceIds.some(id=>!allowedEvidence.has(id)))return{
          statusCode:422,
          body:{error:{code:"REVIEW_EVIDENCE_NOT_IN_CANDIDATE",message:"Evidence ID harus berasal dari bukti kandidat yang dipilih pada analysis run."}}
        };
        const reviewBase={
          schemaVersion:"plant-analysis-review-v1",
          tenantId:actor.tenantId,
          cycleId:run.cycleId,
          analysisRunId:run.id,
          reviewedResultSha256:run.resultSha256,
          decision:req.body.decision,
          rationale,
          candidateCodes:codes,
          evidenceIds,
          reviewerMembershipId:actor.membershipId,
          reviewerRole:"agronomist"
        };
        const reviewSha256=hash(canonicalJson(reviewBase));
        const reviewDocument={...reviewBase,reviewSha256};
        const inserted=await client.query<{
          id:string;decision:string;rationale:string;candidateCodes:string[];
          evidenceIds:string[];reviewSha256:string;reviewedAt:Date|string;
        }>(`
          INSERT INTO plant_analysis_reviews(
            tenant_id,planting_cycle_id,analysis_run_id,review_contract_version,
            reviewed_result_sha256,decision,rationale,candidate_codes,evidence_ids,
            review_document,review_sha256,client_mutation_id,reviewer_membership_id,reviewer_role
          ) VALUES($1,$2,$3,'plant-analysis-review-v1',$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,'agronomist')
          ON CONFLICT(tenant_id,analysis_run_id,client_mutation_id) DO NOTHING
          RETURNING id,decision,rationale,candidate_codes AS "candidateCodes",
            evidence_ids AS "evidenceIds",review_sha256 AS "reviewSha256",reviewed_at AS "reviewedAt"
        `,[
          actor.tenantId,run.cycleId,run.id,run.resultSha256,req.body.decision,rationale,
          codes,evidenceIds,canonicalJson(reviewDocument),reviewSha256,
          req.body.clientMutationId,actor.membershipId
        ]);
        if(inserted.rows[0])return{statusCode:201,body:{data:{...inserted.rows[0],analysisRunId:run.id,replayed:false}}};
        const existing=await client.query<{
          id:string;reviewSha256:string;reviewedResultSha256:string;reviewerMembershipId:string;
        }>(`
          SELECT id,review_sha256 AS "reviewSha256",reviewed_result_sha256 AS "reviewedResultSha256",
            reviewer_membership_id AS "reviewerMembershipId"
          FROM plant_analysis_reviews
          WHERE tenant_id=$1 AND analysis_run_id=$2 AND client_mutation_id=$3
        `,[actor.tenantId,run.id,req.body.clientMutationId]);
        const previous=existing.rows[0];
        if(!previous||previous.reviewSha256!==reviewSha256||
          previous.reviewedResultSha256!==run.resultSha256||
          previous.reviewerMembershipId!==actor.membershipId)return{
          statusCode:409,
          body:{error:{code:"REVIEW_IDEMPOTENCY_CONFLICT",message:"clientMutationId telah digunakan untuk review berbeda."}}
        };
        return{body:{data:{...previous,analysisRunId:run.id,replayed:true}}};
      }
    )
  );

  app.get<{Params:Params}>(
    "/api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reviews",
    {schema:{params:paramsSchema}},
    (req,reply)=>withTenantContext(
      req,reply,pool,req.params.tenantId,"plant_health:read",
      async(client,actor)=>{
        const run=await client.query(
          "SELECT id FROM plant_analysis_runs WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",
          [actor.tenantId,req.params.cycleId,req.params.runId]
        );
        if(!run.rows[0])return{
          statusCode:404,
          body:{error:{code:"RESOURCE_NOT_FOUND",message:"Analysis run tidak ditemukan."}}
        };
        const reviews=await client.query(`
          SELECT id,analysis_run_id AS "analysisRunId",reviewed_result_sha256 AS "reviewedResultSha256",
            decision,rationale,candidate_codes AS "candidateCodes",evidence_ids AS "evidenceIds",
            review_sha256 AS "reviewSha256",reviewer_role AS "reviewerRole",reviewed_at AS "reviewedAt"
          FROM plant_analysis_reviews
          WHERE tenant_id=$1 AND planting_cycle_id=$2 AND analysis_run_id=$3
          ORDER BY reviewed_at DESC,id DESC
          LIMIT 25
        `,[actor.tenantId,req.params.cycleId,req.params.runId]);
        return{body:{data:reviews.rows}};
      }
    )
  );
}
