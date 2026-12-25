import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, type TenantResult } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type CycleParams = { tenantId: string; cycleId: string };
type ItemParams = { tenantId: string; itemId: string };
type ItemBody = {
  sku: string; name: string; category: string; quantityUnit: string;
  defaultUnitCost?: number; currency?: string; reorderLevel?: number; notes?: string;
};
type MovementBody = {
  clientMutationId: string; quantity: number; occurredAt: string; unitCost?: number; notes?: string;
};
type ConsumptionBody = MovementBody & { treatmentRecordId?: string };
const uuid = { type: "string", format: "uuid" };
const tenantParams = { type:"object",required:["tenantId"],additionalProperties:false,properties:{tenantId:uuid} };
const cycleParams = { type:"object",required:["tenantId","cycleId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid} };
const itemParams = { type:"object",required:["tenantId","itemId"],additionalProperties:false,properties:{tenantId:uuid,itemId:uuid} };
const invalid = (code:string,message:string,statusCode=400):TenantResult => ({statusCode,body:{error:{code,message}}});
const missing = ():TenantResult => ({statusCode:404,body:{error:{code:"RESOURCE_NOT_FOUND",message:"Barang persediaan tidak ditemukan."}}});
const canonical = (value:unknown):string => {
  if(Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if(value!==null&&typeof value==="object") return `{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value)??"null";
};
const digest = (value:unknown) => createHash("sha256").update(canonical(value)).digest("hex");

export async function registerFarmInputRoutes(app:FastifyInstance,pool:Pool):Promise<void>{
  app.get<{Params:TenantParams}>("/api/v1/tenants/:tenantId/farm-inputs",
    {schema:{params:tenantParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const rows=await client.query(`
        SELECT i.id,i.sku,i.name,i.category,i.quantity_unit AS "quantityUnit",
          i.default_unit_cost AS "defaultUnitCost",i.currency,i.reorder_level AS "reorderLevel",
          i.is_active AS "isActive",i.notes,
          COALESCE(sum(m.quantity_delta),0)::numeric(18,6) AS "quantityOnHand",
          COALESCE(sum(m.quantity_delta),0)<=i.reorder_level AS "lowStock"
        FROM farm_input_items i
        LEFT JOIN farm_input_movements m ON m.tenant_id=i.tenant_id AND m.input_item_id=i.id
        WHERE i.tenant_id=$1
        GROUP BY i.id ORDER BY i.is_active DESC,i.name LIMIT 500`,[actor.tenantId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:TenantParams;Body:ItemBody}>("/api/v1/tenants/:tenantId/farm-inputs",
    {schema:{params:tenantParams,body:{type:"object",required:["sku","name","category","quantityUnit"],additionalProperties:false,properties:{
      sku:{type:"string",minLength:1,maxLength:64},name:{type:"string",minLength:2,maxLength:180},
      category:{type:"string",enum:["seed","fertilizer","soil_amendment","pesticide","biological_control","growing_media","irrigation_supply","packaging","other"]},
      quantityUnit:{type:"string",minLength:1,maxLength:32},defaultUnitCost:{type:"number",minimum:0},
      currency:{type:"string",pattern:"^[A-Z]{3}$"},reorderLevel:{type:"number",minimum:0},notes:{type:"string",maxLength:2000}
    }}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const b=req.body;
      const result=await client.query(`
        INSERT INTO farm_input_items(tenant_id,sku,name,category,quantity_unit,default_unit_cost,currency,reorder_level,notes,created_by_membership_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT(tenant_id,sku) DO NOTHING
        RETURNING id,sku,name,category,quantity_unit AS "quantityUnit",default_unit_cost AS "defaultUnitCost",currency,reorder_level AS "reorderLevel",is_active AS "isActive"`,
        [actor.tenantId,b.sku.trim(),b.name.trim(),b.category,b.quantityUnit.trim(),b.defaultUnitCost??0,b.currency??"IDR",b.reorderLevel??0,b.notes??null,actor.membershipId]);
      if(!result.rows[0]) return invalid("DUPLICATE_INPUT_SKU","SKU sudah digunakan pada tenant ini.",409);
      await client.query("INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES($1,$2,'farm_input_item.created','farm_input_item',$3,$4)",
        [actor.tenantId,actor.userId,result.rows[0].id,req.id]);
      return {statusCode:201,body:{data:result.rows[0]}};
    }));

  app.get<{Params:ItemParams}>("/api/v1/tenants/:tenantId/farm-inputs/:itemId/movements",
    {schema:{params:itemParams}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:read",async(client,actor)=>{
      const item=await client.query("SELECT id FROM farm_input_items WHERE tenant_id=$1 AND id=$2",[actor.tenantId,req.params.itemId]);
      if(!item.rows[0]) return missing();
      const rows=await client.query(`
        SELECT m.id,m.movement_type AS "movementType",m.quantity_delta AS "quantityDelta",
          m.unit_cost AS "unitCost",m.currency,m.planting_cycle_id AS "plantingCycleId",
          c.name AS "plantingCycleName",m.treatment_record_id AS "treatmentRecordId",
          m.ledger_entry_id AS "ledgerEntryId",m.occurred_at AS "occurredAt",
          m.notes,m.created_at AS "createdAt"
        FROM farm_input_movements m
        LEFT JOIN planting_cycles c
          ON c.tenant_id=m.tenant_id AND c.id=m.planting_cycle_id
        WHERE m.tenant_id=$1 AND m.input_item_id=$2
        ORDER BY m.occurred_at DESC,m.created_at DESC
        LIMIT 100`,[actor.tenantId,req.params.itemId]);
      return {body:{data:rows.rows}};
    }));

  app.post<{Params:ItemParams;Body:MovementBody}>("/api/v1/tenants/:tenantId/farm-inputs/:itemId/receipts",
    {schema:{params:itemParams,body:{type:"object",required:["clientMutationId","quantity","occurredAt"],additionalProperties:false,properties:{
      clientMutationId:uuid,quantity:{type:"number",exclusiveMinimum:0},unitCost:{type:"number",minimum:0.0001},occurredAt:{type:"string",format:"date-time"},notes:{type:"string",maxLength:2000}
    }}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const item=await client.query("SELECT id,default_unit_cost,currency,is_active FROM farm_input_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.itemId]);
      if(!item.rows[0]) return missing();
      const b=req.body, hash=digest({itemId:req.params.itemId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[actor.tenantId+":"+b.clientMutationId]);
      const existing=await client.query("SELECT id,request_hash FROM farm_input_movements WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(existing.rows[0]) return existing.rows[0].request_hash===hash
        ? {body:{data:{id:existing.rows[0].id},replayed:true}}
        : invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah dipakai untuk mutasi berbeda.",409);
      if(!item.rows[0].is_active) return missing();
      const inserted=await client.query(`
        INSERT INTO farm_input_movements(tenant_id,input_item_id,movement_type,quantity_delta,unit_cost,currency,occurred_at,notes,client_mutation_id,request_hash,created_by_membership_id)
        VALUES($1,$2,'receipt',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,quantity_delta AS quantity,unit_cost AS "unitCost",occurred_at AS "occurredAt",created_at AS "createdAt"`,
        [actor.tenantId,req.params.itemId,b.quantity,b.unitCost??item.rows[0].default_unit_cost,item.rows[0].currency,b.occurredAt,b.notes??null,b.clientMutationId,hash,actor.membershipId]);
      await client.query("INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES($1,$2,'farm_input.received','farm_input_movement',$3,$4)",
        [actor.tenantId,actor.userId,inserted.rows[0].id,req.id]);
      return {statusCode:201,body:{data:inserted.rows[0],replayed:false}};
    }));

  app.post<{Params:CycleParams & {itemId:string};Body:ConsumptionBody}>("/api/v1/tenants/:tenantId/planting-cycles/:cycleId/farm-inputs/:itemId/consumptions",
    {schema:{params:{type:"object",required:["tenantId","cycleId","itemId"],additionalProperties:false,properties:{tenantId:uuid,cycleId:uuid,itemId:uuid}},
      body:{type:"object",required:["clientMutationId","quantity","occurredAt"],additionalProperties:false,properties:{
        clientMutationId:uuid,quantity:{type:"number",exclusiveMinimum:0},occurredAt:{type:"string",format:"date-time"},
        treatmentRecordId:uuid,notes:{type:"string",maxLength:2000}
      }}}},
    (req,reply)=>withTenantContext(req,reply,pool,req.params.tenantId,"ledger:write",async(client,actor)=>{
      const cycle=await client.query("SELECT id,status FROM planting_cycles WHERE tenant_id=$1 AND id=$2 FOR SHARE",[actor.tenantId,req.params.cycleId]);
      if(!cycle.rows[0]) return invalid("CYCLE_NOT_FOUND","Siklus tanam tidak ditemukan.",404);
      const item=await client.query("SELECT id,name,quantity_unit,default_unit_cost,currency,is_active FROM farm_input_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,req.params.itemId]);
      if(!item.rows[0]) return missing();
      const b=req.body, hash=digest({cycleId:req.params.cycleId,itemId:req.params.itemId,...b});
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[actor.tenantId+":"+b.clientMutationId]);
      const replay=await client.query("SELECT id,request_hash FROM farm_input_movements WHERE tenant_id=$1 AND client_mutation_id=$2",[actor.tenantId,b.clientMutationId]);
      if(replay.rows[0]) return replay.rows[0].request_hash===hash
        ? {body:{data:{id:replay.rows[0].id},replayed:true}}
        : invalid("IDEMPOTENCY_KEY_REUSED","clientMutationId telah dipakai untuk mutasi berbeda.",409);
      if(cycle.rows[0].status!=="active") return invalid("CYCLE_NOT_ACTIVE","Pemakaian input hanya dapat dicatat pada siklus aktif.",409);
      if(!item.rows[0].is_active) return missing();
      if(b.treatmentRecordId){
        const treatment=await client.query("SELECT id FROM treatment_records WHERE tenant_id=$1 AND planting_cycle_id=$2 AND id=$3",[actor.tenantId,req.params.cycleId,b.treatmentRecordId]);
        if(!treatment.rows[0]) return invalid("INVALID_TREATMENT_SOURCE","Catatan perlakuan tidak ditemukan pada siklus ini.");
      }
      const balance=await client.query(`SELECT COALESCE(sum(quantity_delta),0)::numeric(18,6) AS available,
        CASE WHEN COALESCE(sum(quantity_delta),0)>0 THEN (sum(quantity_delta*unit_cost)/sum(quantity_delta))::numeric(18,4) ELSE 0 END AS average_unit_cost
        FROM farm_input_movements WHERE tenant_id=$1 AND input_item_id=$2`,[actor.tenantId,req.params.itemId]);
      if(Number(b.quantity)>Number(balance.rows[0].available)) return invalid("INSUFFICIENT_FARM_INPUT_STOCK","Pemakaian melebihi persediaan input yang tersedia.",409);
      const unitCost=Number(balance.rows[0].average_unit_cost);
      const amount=Number((b.quantity*unitCost).toFixed(2));
      if(amount<=0) return invalid("INPUT_COST_REQUIRED","Tetapkan harga pokok satuan lebih besar dari nol sebelum mencatat pemakaian.");
      const ledger=await client.query(`
        INSERT INTO farm_ledger_entries(tenant_id,planting_cycle_id,entry_type,category,description,amount,currency,occurred_at,treatment_record_id,recorded_by_membership_id,evidence,client_mutation_id,request_hash)
        VALUES($1,$2,'cost','farm-input-consumption',$3,$4,$5,$6,$7,$8,$9::jsonb,md5($10::text || ':input-ledger')::uuid,$11)
        RETURNING id`,
        [actor.tenantId,req.params.cycleId,"Pemakaian "+item.rows[0].name,amount,item.rows[0].currency,b.occurredAt,b.treatmentRecordId??null,actor.membershipId,JSON.stringify({inputItemId:req.params.itemId,quantity:b.quantity,unit:item.rows[0].quantity_unit}),b.clientMutationId,hash]);
      const movement=await client.query(`
        INSERT INTO farm_input_movements(tenant_id,input_item_id,movement_type,quantity_delta,unit_cost,currency,planting_cycle_id,treatment_record_id,ledger_entry_id,occurred_at,notes,client_mutation_id,request_hash,created_by_membership_id)
        VALUES($1,$2,'consumption',-($3::numeric),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        RETURNING id,quantity_delta AS "quantityDelta",unit_cost AS "unitCost",ledger_entry_id AS "ledgerEntryId"`,
        [actor.tenantId,req.params.itemId,b.quantity,unitCost,item.rows[0].currency,req.params.cycleId,b.treatmentRecordId??null,ledger.rows[0].id,b.occurredAt,b.notes??null,b.clientMutationId,hash,actor.membershipId]);
      await client.query("INSERT INTO audit_logs(tenant_id,actor_user_id,action,resource_type,resource_id,request_id) VALUES($1,$2,'farm_input.consumed','farm_input_movement',$3,$4)",
        [actor.tenantId,actor.userId,movement.rows[0].id,req.id]);
      return {statusCode:201,body:{data:{...movement.rows[0],ledgerEntryId:ledger.rows[0].id,amount,quantityUnit:item.rows[0].quantity_unit},replayed:false}};
    }));
}
