import {createHash,randomUUID} from "node:crypto";
import type {FastifyInstance} from "fastify";
import type {Pool,PoolClient} from "pg";
import {withTenantContext,type TenantResult} from "../auth/tenant-context.js";
import {evaluateSoilClaims} from "../agronomy/soil-claim-evaluator.js";

type PlotParams={tenantId:string;plotId:string};
type SampleParams=PlotParams&{sampleId:string};
type SampleBody={clientMutationId:string;sampleCode:string;plantingCycleId?:string;sampledAt:string;sampleDepthCm?:number;samplingMethod:"composite"|"grid"|"zone"|"point"|"laboratory_protocol"|"other";sampleNotes?:string};
type ResultBody={parameterCode:string;parameterLabel:string;numericValue:number;unit:string;analyticalMethod:string;referenceMin?:number;referenceMax?:number;resultQuality?:"reported"|"estimated"|"below_detection"|"above_range"|"invalid";provenance?:Record<string,unknown>};
const uuid={type:"string",format:"uuid"};
const plotParams={type:"object",required:["tenantId","plotId"],additionalProperties:false,properties:{tenantId:uuid,plotId:uuid}};
const sampleParams={type:"object",required:["tenantId","plotId","sampleId"],additionalProperties:false,properties:{tenantId:uuid,plotId:uuid,sampleId:uuid}};
const sampleSchema={body:{type:"object",required:["clientMutationId","sampleCode","sampledAt","samplingMethod"],additionalProperties:false,properties:{
 clientMutationId:uuid,sampleCode:{type:"string",minLength:2,maxLength:80},plantingCycleId:uuid,
 sampledAt:{type:"string",format:"date-time"},sampleDepthCm:{type:"number",minimum:0,maximum:500},
 samplingMethod:{type:"string",enum:["composite","grid","zone","point","laboratory_protocol","other"]},sampleNotes:{type:"string",maxLength:4000}
}}};
const resultSchema={body:{type:"object",required:["parameterCode","parameterLabel","numericValue","unit","analyticalMethod"],additionalProperties:false,properties:{
 parameterCode:{type:"string",enum:["ph_water","ph_kcl","organic_matter","organic_carbon","nitrogen_total","nitrogen_available","phosphorus_available","potassium_available","calcium","magnesium","sulfur","cec","electrical_conductivity","moisture","texture_sand","texture_silt","texture_clay","bulk_density","other"]},
 parameterLabel:{type:"string",minLength:2,maxLength:120},numericValue:{type:"number"},unit:{type:"string",minLength:1,maxLength:32},
 analyticalMethod:{type:"string",minLength:2,maxLength:180},referenceMin:{type:"number"},referenceMax:{type:"number"},
 resultQuality:{type:"string",enum:["reported","estimated","below_detection","above_range","invalid"]},provenance:{type:"object",maxProperties:30}
}}};
const fail=(code:string,message:string,statusCode=400):TenantResult=>({statusCode,body:{error:{code,message}}});
const missing=(name:string):TenantResult=>({statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:name+" tidak ditemukan."}}});
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function audit(client:PoolClient,tenantId:string,userId:string,action:string,id:string,requestId:string){
 await client.query("INSERT INTO audit_logs (tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES ($1,$2,$3,'soil_sample',$4,$5)",[tenantId,userId,action,id,requestId]);
}
export async function registerSoilHealthRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
 app.get<{Params:PlotParams}>("/api/v1/tenants/:tenantId/plots/:plotId/soil-samples",{schema:{params:plotParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"soil_health:read",async(client,actor)=>{
  const plot=await client.query("SELECT id FROM plots WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.plotId]);
  if(!plot.rows[0])return missing("Plot");
  const rows=await client.query("SELECT id,plot_id AS plot_id,planting_cycle_id AS planting_cycle_id,sample_code AS sample_code,sampled_at AS sampled_at,sample_depth_cm AS sample_depth_cm,sampling_method AS sampling_method,sample_status AS sample_status,laboratory_name AS laboratory_name,laboratory_report_ref AS laboratory_report_ref,sample_notes AS sample_notes,created_at AS created_at FROM soil_samples WHERE tenant_id=$1 AND plot_id=$2 ORDER BY sampled_at DESC LIMIT 100",[actor.tenantId,req.params.plotId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:PlotParams;Body:SampleBody}>("/api/v1/tenants/:tenantId/plots/:plotId/soil-samples",{schema:{params:plotParams,...sampleSchema}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"soil_health:write",async(client,actor)=>{
  const plot=await client.query("SELECT id FROM plots WHERE tenant_id=$1 AND id=$2 AND status='active'",[actor.tenantId,req.params.plotId]);
  if(!plot.rows[0])return missing("Plot aktif");
  const hash=digest({plotId:req.params.plotId,...req.body});
  const result=await client.query("INSERT INTO soil_samples (id,tenant_id,plot_id,planting_cycle_id,sample_code,sampled_at,sample_depth_cm,sampling_method,sample_notes,created_by_membership_id,client_mutation_id,request_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id,client_mutation_id) DO NOTHING RETURNING id,plot_id,sample_code,sampled_at,sample_status,created_at",
   [randomUUID(),actor.tenantId,req.params.plotId,req.body.plantingCycleId??null,req.body.sampleCode.trim(),req.body.sampledAt,req.body.sampleDepthCm??null,req.body.samplingMethod,req.body.sampleNotes??null,actor.membershipId,req.body.clientMutationId,hash]);
  if(!result.rows[0]){
   const existing=await client.query("SELECT id,request_hash FROM soil_samples WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,req.body.clientMutationId]);
   if(existing.rows[0]?.request_hash!==hash)return fail("IDEMPOTENCY_CONFLICT","ID mutasi telah digunakan untuk sampel yang berbeda.",409);
   return {body:{data:{id:existing.rows[0].id},replayed:true}};
  }
  await audit(client,actor.tenantId,actor.userId,"soil_sample.created",result.rows[0].id,req.id);
  return {statusCode:201,body:{data:result.rows[0]}};
 }));
 app.get<{Params:SampleParams}>("/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results",{schema:{params:sampleParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"soil_health:read",async(client,actor)=>{
  const sample=await client.query("SELECT id FROM soil_samples WHERE tenant_id=$1 AND plot_id=$2 AND id=$3",[actor.tenantId,req.params.plotId,req.params.sampleId]);
  if(!sample.rows[0])return missing("Sampel tanah");
  const rows=await client.query("SELECT id,sample_id,parameter_code,parameter_label,numeric_value,unit,analytical_method,reference_min,reference_max,result_quality,provenance,reported_at FROM soil_test_results WHERE tenant_id=$1 AND sample_id=$2 ORDER BY parameter_code,reported_at DESC",[actor.tenantId,req.params.sampleId]);
  return {body:{data:rows.rows}};
 }));
 app.post<{Params:SampleParams;Body:ResultBody}>("/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/results",{schema:{params:sampleParams,...resultSchema}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"soil_health:interpret",async(client,actor)=>{
  const sample=await client.query("SELECT id,sample_status FROM soil_samples WHERE tenant_id=$1 AND plot_id=$2 AND id=$3 FOR UPDATE",[actor.tenantId,req.params.plotId,req.params.sampleId]);
  if(!sample.rows[0])return missing("Sampel tanah");
  if(sample.rows[0].sample_status==="invalid")return fail("SAMPLE_INVALID","Hasil tidak dapat ditambahkan pada sampel yang ditandai tidak valid.",409);
  const b=req.body;
  if(b.referenceMin!==undefined&&b.referenceMax!==undefined&&b.referenceMin>b.referenceMax)return fail("INVALID_REFERENCE_RANGE","Batas referensi minimum tidak boleh melebihi maksimum.");
  const result=await client.query("INSERT INTO soil_test_results (tenant_id,sample_id,parameter_code,parameter_label,numeric_value,unit,analytical_method,reference_min,reference_max,result_quality,reported_by_membership_id,provenance) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING id,parameter_code,parameter_label,numeric_value,unit,analytical_method,reference_min,reference_max,result_quality,provenance,reported_at",
   [actor.tenantId,req.params.sampleId,b.parameterCode,b.parameterLabel.trim(),b.numericValue,b.unit.trim(),b.analyticalMethod.trim(),b.referenceMin??null,b.referenceMax??null,b.resultQuality??"reported",actor.membershipId,JSON.stringify(b.provenance??{})]);
  await client.query("UPDATE soil_samples SET sample_status='analyzed',updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.sampleId]);
  await audit(client,actor.tenantId,actor.userId,"soil_sample.result_added",req.params.sampleId,req.id);
  return {statusCode:201,body:{data:result.rows[0]}};
 }));
 app.get<{Params:SampleParams}>("/api/v1/tenants/:tenantId/plots/:plotId/soil-samples/:sampleId/interpretation-context",{schema:{params:sampleParams}},
 (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"soil_health:interpret",async(client,actor)=>{
  const sample=await client.query(
   "SELECT s.id,s.plot_id,s.planting_cycle_id,s.sample_code,s.sampled_at,s.sample_status,pc.crop_id,pc.variety_id,pc.current_stage_id,c.code AS crop_code,c.name AS crop_name,gs.code AS growth_stage_code,gs.name AS growth_stage_name FROM soil_samples s JOIN plots p ON p.tenant_id=s.tenant_id AND p.id=s.plot_id LEFT JOIN planting_cycles pc ON pc.tenant_id=s.tenant_id AND pc.plot_id=s.plot_id AND pc.id=s.planting_cycle_id LEFT JOIN crops c ON c.id=pc.crop_id LEFT JOIN growth_stages gs ON gs.id=pc.current_stage_id AND gs.crop_id=pc.crop_id WHERE s.tenant_id=$1 AND s.plot_id=$2 AND s.id=$3",
   [actor.tenantId,req.params.plotId,req.params.sampleId]);
  if(!sample.rows[0])return missing("Sampel tanah");
  const measurements=await client.query(
   "SELECT id,parameter_code,parameter_label,numeric_value,unit,analytical_method,reference_min,reference_max,result_quality,provenance,reported_at FROM soil_test_results WHERE tenant_id=$1 AND sample_id=$2 ORDER BY parameter_code,reported_at DESC",
   [actor.tenantId,req.params.sampleId]);
  const claims=sample.rows[0].crop_id?await client.query(
   "SELECT claim_id AS id,crop_variety_id,growth_stage_id,applicability,claim_type,statement,value_numeric,range_min,range_max,value_text,unit_code,evidence_class,risk_class,confidence,valid_from,valid_until,topic_code,domain,revision_no,effective_from,effective_until,claim_review_level,revision_review_level,sources FROM approved_agronomy_evidence WHERE crop_id=$1 AND (crop_variety_id IS NULL OR crop_variety_id=$2) AND (growth_stage_id IS NULL OR growth_stage_id=$3) ORDER BY domain,risk_class,claim_id",
   [sample.rows[0].crop_id,sample.rows[0].variety_id,sample.rows[0].current_stage_id]
  ): {rows:[]};
  return {body:{data:{
   sample:sample.rows[0],
   measurements:measurements.rows,
   approvedKnowledge:claims.rows,
   claimEvaluations:evaluateSoilClaims(measurements.rows,claims.rows),
   ruleEngineVersion:"soil-claim-evaluator/1.0.0",
   interpretationStatus:!sample.rows[0].crop_id?"crop_not_linked":measurements.rows.length===0?"soil_results_missing":claims.rows.length===0?"no_current_approved_evidence":"evidence_available",
   decisionBoundary:"Exact-match evidence comparison only. Evaluations are not a diagnosis, nutrient deficiency finding, fertilizer dose, pesticide action, or treatment instruction."
  }}};
 }));

}
