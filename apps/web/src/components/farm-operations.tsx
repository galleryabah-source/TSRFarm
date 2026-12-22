"use client";

// Care schedules are cycle-scoped; generated tasks remain ordinary operational records.

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;replayed?:boolean;error?:{message?:string}};
type Task={id:string;title:string;taskType:string;status:string;priority:string;dueAt?:string|null;assignedMembershipId?:string|null};
type TaskActivity={id:string;eventType:string;fromStatus?:string|null;toStatus:string;reason?:string|null;actorMembershipId:string;createdAt:string};
type Treatment={id:string;materialName:string;treatmentClass:string;appliedAt:string};
type InventoryLot={id:string;harvestRecordId:string;receivedQuantity:string|number;quantityUnit:string;availableQuantity:string|number;receivedAt:string};
type InventoryMovement={id:string;movementType:"receipt"|"adjustment_in"|"adjustment_out"|"sale"|"waste";quantity:string|number;quantityUnit:string;occurredAt:string;referenceType?:string|null;notes?:string|null};
type InventoryStocktake={id:string;countedQuantity:string|number;expectedQuantity:string|number;varianceQuantity:string|number;quantityUnit:string;countedAt:string;notes:string;adjustmentMovementId?:string|null};
type SalesOrder={id:string;customerName?:string|null;currency:string;soldAt:string;status:string;totalAmount:string;paidAmount:string;outstandingAmount:string};
type SalesPayment={id:string;amount:string;currency:string;paidAt:string;paymentMethod:string;referenceNumber?:string|null;notes?:string|null};
type SaleTraceability={order:{id:string;customerName?:string|null;currency:string;soldAt:string;status:string;totalAmount:string};items:Array<{salesOrderItemId:string;inventoryLotId:string;quantity:string;quantityUnit:string;unitPrice:string;lineTotal:string;harvestRecordId:string;harvestedAt:string;harvestGross:string;harvestNet?:string|null;rejectedQuantity?:string|null;grade?:string|null;qualityNotes?:string|null;destination?:string|null;receivedQuantity:string;inventoryReceivedAt:string;saleMovementCount:number;saleMovementId?:string|null;stockDeductedAt?:string|null}>;payments:SalesPayment[];ledgerEntries:Array<{id:string;entryType:string;category:string;amount:string;currency:string;occurredAt:string;description?:string|null}>};
type SaleLineDraft={key:number;inventoryLotId:string};
type Harvest={id:string;harvestedAt:string;quantityGross:string|number;quantityNet?:string|number|null;rejectedQuantity?:string|number|null;quantityUnit:string;grade?:string|null;qualityNotes?:string|null;destination?:string|null};
type Economy={currency:string;totalCost:string|number;totalRevenue:string|number;net:string;netMarginPercent:number|null;costEntryCount:number;revenueEntryCount:number;entryCount:number;categoryBreakdown:{entryType:"cost"|"revenue";category:string;totalAmount:string|number;entryCount:number}[]};
type LedgerEntry={id:string;entryType:"cost"|"revenue";category:string;description?:string|null;amount:string|number;currency:string;occurredAt:string;careTaskId?:string|null;treatmentRecordId?:string|null;harvestRecordId?:string|null;salesOrderId?:string|null};
type CareTemplate={id:string;cropId:string;cropName:string;name:string;description?:string|null;versionId:string;versionNo:number;items:Array<{id:string;title:string;taskType:string;offsetDays:number;priority:string}>};
const uid=()=>crypto.randomUUID();

export function FarmOperations({tenantId,cycleId,cycleStatus,role,cropId,plantedOn,plotAreaValue,plotAreaUnit,growthStages}:{tenantId:string;cycleId:string;cycleStatus:string;role:string;cropId:string;plantedOn?:string|null;plotAreaValue?:number|null;plotAreaUnit?:string|null;growthStages:Array<{id:string;code:string;name:string;sequenceNo:number}>}){
 const [tasks,setTasks]=useState<Task[]>([]);
 const [treatments,setTreatments]=useState<Treatment[]>([]);
 const [harvests,setHarvests]=useState<Harvest[]>([]);
 const [inventoryLots,setInventoryLots]=useState<InventoryLot[]>([]);
 const [inventoryMovements,setInventoryMovements]=useState<Record<string,InventoryMovement[]>>({});
 const [inventoryStocktakes,setInventoryStocktakes]=useState<Record<string,InventoryStocktake[]>>({});
 const [expandedInventoryLotId,setExpandedInventoryLotId]=useState<string|null>(null);
 const [salesOrders,setSalesOrders]=useState<SalesOrder[]>([]);
 const [salesPayments,setSalesPayments]=useState<Record<string,SalesPayment[]>>({});
 const [saleTraceability,setSaleTraceability]=useState<Record<string,SaleTraceability>>({});
 const [expandedSaleId,setExpandedSaleId]=useState<string|null>(null);
 const [saleLines,setSaleLines]=useState<SaleLineDraft[]>([{key:0,inventoryLotId:""}]);
 const [nextSaleLineKey,setNextSaleLineKey]=useState(1);
 const [economics,setEconomics]=useState<Economy[]>([]);
 const [ledgerEntries,setLedgerEntries]=useState<LedgerEntry[]>([]);
 const [careTemplates,setCareTemplates]=useState<CareTemplate[]>([]);
 const [selectedTemplateVersionId,setSelectedTemplateVersionId]=useState("");
 const [expandedTaskId,setExpandedTaskId]=useState<string|null>(null);
 const [taskActivities,setTaskActivities]=useState<Record<string,TaskActivity[]>>({});
 const [cancelTargetId,setCancelTargetId]=useState<string|null>(null);
 const [cancelReason,setCancelReason]=useState("");
 const canTaskWrite=["owner","admin","farm_manager","agronomist"].includes(role);
 const canTaskComplete=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const canTreatmentWrite=["owner","admin","farm_manager","agronomist"].includes(role);
 const canHarvestWrite=["owner","admin","farm_manager","field_worker"].includes(role);
 const canLedgerRead=["owner","admin","farm_manager","agronomist","viewer"].includes(role);
 const canLedgerWrite=["owner","admin","farm_manager"].includes(role);
 const canInventoryRead=["owner","admin","farm_manager","agronomist","field_worker","viewer"].includes(role);
 const canInventoryWrite=["owner","admin","farm_manager"].includes(role);
 const canSalesRead=["owner","admin","farm_manager","agronomist","field_worker","viewer"].includes(role);
 const canSalesWrite=["owner","admin","farm_manager"].includes(role);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const request=useCallback(async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();
  const {data,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const token=data.session?.access_token;
  if(!token)throw new Error("Sesi login tidak tersedia.");
  const response=await fetch(path,{...init,headers:{Authorization:`Bearer ${token}`,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}});
  const payload=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok)throw new Error(payload.error?.message??`Permintaan gagal (HTTP ${response.status}).`);
  return payload as T;
 },[]);
 const refresh=useCallback(async()=>{
  const base=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}`;
  const results=await Promise.allSettled([
   request<Envelope<Task[]>>(`${base}/care-tasks`),
   request<Envelope<Treatment[]>>(`${base}/treatments`),
   request<Envelope<Harvest[]>>(`${base}/harvests`),
   canLedgerRead?request<Envelope<Economy[]>>(`${base}/economics`):Promise.resolve({data:[]} as Envelope<Economy[]>),
   canLedgerRead?request<Envelope<LedgerEntry[]>>(`${base}/ledger`):Promise.resolve({data:[]} as Envelope<LedgerEntry[]>),
   request<Envelope<CareTemplate[]>>(`/api/v1/tenants/${tenantId}/care-templates`),
   canInventoryRead?request<Envelope<InventoryLot[]>>(`${base}/inventory`):Promise.resolve({data:[]} as Envelope<InventoryLot[]>),
   canSalesRead?request<Envelope<SalesOrder[]>>(`${base}/sales`):Promise.resolve({data:[]} as Envelope<SalesOrder[]>)
  ]);
  if(results[0].status==="fulfilled")setTasks(results[0].value.data);
  if(results[1].status==="fulfilled")setTreatments(results[1].value.data);
  if(results[2].status==="fulfilled")setHarvests(results[2].value.data);
  if(results[3].status==="fulfilled")setEconomics(results[3].value.data);
  if(results[4].status==="fulfilled")setLedgerEntries(results[4].value.data);
  if(results[5].status==="fulfilled"){
   const matching=results[5].value.data.filter(template=>template.cropId===cropId);
   setCareTemplates(matching);
   setSelectedTemplateVersionId(current=>matching.some(t=>t.versionId===current)?current:(matching[0]?.versionId??""));
  }
  if(results[6].status==="fulfilled")setInventoryLots(results[6].value.data);
  if(results[7].status==="fulfilled")setSalesOrders(results[7].value.data);
  if(results.some(result=>result.status==="rejected"))setError("Sebagian data operasional tidak dapat dimuat dengan hak akses peran ini.");
 },[tenantId,cycleId,request,canLedgerRead,canInventoryRead,canSalesRead,cropId]);
 useEffect(()=>{let active=true;refresh().catch(e=>{if(active)setError(e instanceof Error?e.message:"Gagal memuat operasional siklus.");});return()=>{active=false;};},[refresh]);
 async function submit(event:FormEvent<HTMLFormElement>,action:(data:FormData)=>Promise<void>,message:string){
  event.preventDefault();const form=event.currentTarget;setBusy(true);setError("");setNotice("");
  try{await action(new FormData(form));form.reset();await refresh();setNotice(message);}
  catch(e){setError(e instanceof Error?e.message:"Operasi gagal.");}
  finally{setBusy(false);}
 }
 async function receiveHarvest(harvest:Harvest){
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests/${harvest.id}/inventory-receipt`,{
    method:"POST",body:JSON.stringify({clientMutationId:uid()})
   });
   await refresh();setNotice("Hasil panen berhasil diterima sebagai persediaan.");
  }catch(e){setError(e instanceof Error?e.message:"Penerimaan persediaan gagal.");}
  finally{setBusy(false);}
 }

 async function loadInventoryMovements(lotId:string){
  if(expandedInventoryLotId===lotId){setExpandedInventoryLotId(null);return;}
  setExpandedInventoryLotId(lotId);
  try{
   const [result,stocktakes]=await Promise.all([
    request<Envelope<InventoryMovement[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lotId}/movements`),
    request<Envelope<InventoryStocktake[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lotId}/stocktakes`)
   ]);
   setInventoryMovements(current=>({...current,[lotId]:result.data}));
   setInventoryStocktakes(current=>({...current,[lotId]:stocktakes.data}));
  }catch(e){setError(e instanceof Error?e.message:"Riwayat persediaan gagal dimuat.");}
 }
 async function recordInventoryStocktake(event:FormEvent<HTMLFormElement>,lot:InventoryLot){
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);
  setBusy(true);setError("");setNotice("");
  try{
   const result=await request<Envelope<InventoryStocktake>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lot.id}/stocktakes`,{method:"POST",body:JSON.stringify({
    clientMutationId:uid(),countedQuantity:String(data.get("countedQuantity")??"").trim(),
    countedAt:new Date(String(data.get("countedAt"))).toISOString(),
    notes:String(data.get("stocktakeNotes")??"").trim()
   })});
   form.reset();await refresh();
   const [history,movements]=await Promise.all([
    request<Envelope<InventoryStocktake[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lot.id}/stocktakes`),
    request<Envelope<InventoryMovement[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lot.id}/movements`)
   ]);
   setInventoryStocktakes(current=>({...current,[lot.id]:history.data}));
   setInventoryMovements(current=>({...current,[lot.id]:movements.data}));
   const variance=Number(result.data.varianceQuantity);
   setNotice(variance===0?"Stock opname selesai: jumlah fisik sesuai saldo buku.":`Stock opname selesai: selisih ${formatQuantity(Math.abs(variance))} ${lot.quantityUnit} telah dicatat sebagai mutasi stok.`);
  }catch(e){setError(e instanceof Error?e.message:"Stock opname gagal disimpan.");}
  finally{setBusy(false);}
 }

 async function recordInventoryMovement(event:FormEvent<HTMLFormElement>,lot:InventoryLot){
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lot.id}/movements`,{method:"POST",body:JSON.stringify({
    clientMutationId:uid(),movementType:String(data.get("movementType")),
    quantity:String(data.get("quantity")??"").trim(),
    occurredAt:new Date(String(data.get("occurredAt"))).toISOString(),
    notes:String(data.get("notes")??"").trim()
   })});
   form.reset();await refresh();
   const history=await request<Envelope<InventoryMovement[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/inventory/${lot.id}/movements`);
   setInventoryMovements(current=>({...current,[lot.id]:history.data}));
   setNotice("Mutasi persediaan tersimpan. Saldo dihitung ulang dari riwayat pergerakan stok.");
  }catch(e){setError(e instanceof Error?e.message:"Mutasi persediaan gagal dicatat.");}
  finally{setBusy(false);}
 }

 async function loadSalePayments(orderId:string){
  if(expandedSaleId===orderId){setExpandedSaleId(null);return;}
  setExpandedSaleId(orderId);
  try{
   const [result,trace]=await Promise.all([
    request<Envelope<SalesPayment[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales/${orderId}/payments`),
    request<Envelope<SaleTraceability>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales/${orderId}/traceability`)
   ]);
   setSalesPayments(current=>({...current,[orderId]:result.data}));
   setSaleTraceability(current=>({...current,[orderId]:trace.data}));
  }catch(e){setError(e instanceof Error?e.message:"Riwayat asal panen dan pembayaran gagal dimuat.");}
 }
 async function createSale(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);
  setBusy(true);setError("");setNotice("");
  try{
   const items=saleLines.map(line=>({
    inventoryLotId:line.inventoryLotId,
    quantity:String(data.get(`quantity_${line.key}`)??"").trim(),
    unitPrice:String(data.get(`unitPrice_${line.key}`)??"").trim()
   }));
   if(items.some(item=>!item.inventoryLotId||!item.quantity||!item.unitPrice))throw new Error("Lengkapi lot, kuantitas, dan harga setiap baris.");
   if(new Set(items.map(item=>item.inventoryLotId)).size!==items.length)throw new Error("Setiap lot hanya boleh dipilih satu kali dalam satu pesanan.");
   await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales`,{method:"POST",body:JSON.stringify({
    clientMutationId:uid(),soldAt:new Date(String(data.get("soldAt"))).toISOString(),
    currency:String(data.get("currency")||"IDR"),customerName:String(data.get("customerName")||"").trim()||undefined,items
   })});
   form.reset();setSaleLines([{key:0,inventoryLotId:""}]);setNextSaleLineKey(1);
   await refresh();setNotice("Pesanan tersimpan, stok terpotong, dan pendapatan masuk ke buku besar.");
  }catch(e){setError(e instanceof Error?e.message:"Penjualan gagal disimpan.");}
  finally{setBusy(false);}
 }
 async function recordSalePayment(event:FormEvent<HTMLFormElement>,order:SalesOrder){
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales/${order.id}/payments`,{method:"POST",body:JSON.stringify({
    clientMutationId:uid(),paidAt:new Date(String(data.get("paidAt"))).toISOString(),
    amount:String(data.get("amount")??"").trim(),paymentMethod:String(data.get("paymentMethod")),
    referenceNumber:String(data.get("referenceNumber")||"").trim()||undefined,
    notes:String(data.get("notes")||"").trim()||undefined
   })});
   form.reset();await refresh();
   const history=await request<Envelope<SalesPayment[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/sales/${order.id}/payments`);
   setSalesPayments(current=>({...current,[order.id]:history.data}));
   setNotice("Pembayaran tercatat dan saldo piutang diperbarui.");
  }catch(e){setError(e instanceof Error?e.message:"Pembayaran gagal dicatat.");}
  finally{setBusy(false);}
 }

 async function taskAction(task:Task,action:"start"|"complete"){
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/care-tasks/${task.id}/${action}`,{method:"POST",body:JSON.stringify(action==="complete"?{completionSummary:"Diselesaikan melalui TSRFarm Web"}:{})});
   await refresh();setNotice(action==="start"?"Tugas mulai dikerjakan.":"Tugas berhasil diselesaikan.");
  }catch(e){setError(e instanceof Error?e.message:"Perubahan tugas gagal.");}finally{setBusy(false);}
 }

 async function toggleTaskActivities(taskId:string){
  if(expandedTaskId===taskId){setExpandedTaskId(null);return;}
  setExpandedTaskId(taskId);
  try{
   const result=await request<Envelope<TaskActivity[]>>(`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/activities`);
   setTaskActivities(current=>({...current,[taskId]:result.data}));
  }catch(e){setError(e instanceof Error?e.message:"Riwayat tugas gagal dimuat.");}
 }
 async function cancelTask(task:Task){
  const reason=cancelReason.trim();
  if(reason.length<8){setError("Alasan pembatalan minimal 8 karakter.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/care-tasks/${task.id}/cancel`,{
    method:"POST",body:JSON.stringify({reason})
   });
   setCancelTargetId(null);setCancelReason("");
   await refresh();
   const history=await request<Envelope<TaskActivity[]>>(`/api/v1/tenants/${tenantId}/care-tasks/${task.id}/activities`);
   setTaskActivities(current=>({...current,[task.id]:history.data}));
   setExpandedTaskId(task.id);
   setNotice("Tugas dibatalkan dan alasan tersimpan dalam riwayat aktivitas.");
  }catch(e){setError(e instanceof Error?e.message:"Pembatalan tugas gagal.");}
  finally{setBusy(false);}
 }
 const cycleOpen=cycleStatus==="active";
 const harvestPerformance=harvests.reduce((groups,harvest)=>{
  const unit=harvest.quantityUnit.trim()||"unit";
  const current=groups[unit]??{unit,gross:0,netRecorded:0,netRecords:0,rejected:0,rejectedRecords:0,records:0};
  current.gross+=Number(harvest.quantityGross)||0;
  if(harvest.quantityNet!==null&&harvest.quantityNet!==undefined&&harvest.quantityNet!==""){
   current.netRecorded+=Number(harvest.quantityNet)||0;current.netRecords+=1;
  }
  if(harvest.rejectedQuantity!==null&&harvest.rejectedQuantity!==undefined){
   current.rejected+=Number(harvest.rejectedQuantity)||0;current.rejectedRecords+=1;
  }
  current.records+=1;groups[unit]=current;return groups;
 },{} as Record<string,{unit:string;gross:number;netRecorded:number;netRecords:number;rejected:number;rejectedRecords:number;records:number}>);
 const harvestGroups=Object.values(harvestPerformance);
 const formatQuantity=(value:number)=>value.toLocaleString("id-ID",{maximumFractionDigits:3});
 const formatMoney=(value:number,currency:string)=>new Intl.NumberFormat("id-ID",{style:"currency",currency,maximumFractionDigits:0}).format(value);
 const plotHectares=plotAreaValue&&plotAreaValue>0?plotAreaUnit==="ha"?plotAreaValue:plotAreaUnit==="acre"?plotAreaValue*0.40468564224:plotAreaUnit==="m2"?plotAreaValue/10000:null:null;
 const singleCompleteYield=harvestGroups.length===1&&harvestGroups[0].netRecords===harvestGroups[0].records&&harvestGroups[0].netRecorded>0?harvestGroups[0]:null;

 async function applyCareTemplate(){
  if(!selectedTemplateVersionId)return;
  setBusy(true);setError("");setNotice("");
  try{
   const result=await request<{data:{createdCount:number;alreadyApplied:boolean}}>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks/apply-template`,{
    method:"POST",body:JSON.stringify({templateVersionId:selectedTemplateVersionId})
   });
   await refresh();
   setNotice(result.data.createdCount>0?`${result.data.createdCount} tugas berhasil dibuat dari template.`:"Semua tugas template sudah pernah diterapkan pada siklus ini.");
  }catch(e){setError(e instanceof Error?e.message:"Template gagal diterapkan.");}
  finally{setBusy(false);}
 }
 return <section className="operations-panel" aria-labelledby="operations-heading">
  <div className="operations-heading"><div><p className="eyebrow">SIKLUS OPERASIONAL</p><h3 id="operations-heading">Perawatan, perlakuan, panen & ekonomi</h3><p className="muted">Catat pekerjaan dan hasil aktual. Sistem tidak menerbitkan resep agronomi otomatis.</p></div>
   <button type="button" className="button-quiet" disabled={busy} onClick={()=>refresh().catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang."))}>Muat ulang</button>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
  <div className="operations-grid">
   <section className="operations-card">
    <h4>Tugas perawatan <span>{tasks.length}</span></h4>
    {tasks.length===0?<p className="muted">Belum ada tugas pada siklus ini.</p>:<div className="operations-list">{tasks.map(task=><article key={task.id} className="operation-row operation-task">
      <div className="operation-task-main"><strong>{task.title}</strong><small>{task.taskType.replaceAll("_"," ")} · {task.priority} · {task.status}</small>{task.dueAt&&<small>Batas: {new Date(task.dueAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>}
       <div className="operation-task-actions">
        {canTaskComplete&&task.status==="assigned"&&<button type="button" disabled={busy} onClick={()=>taskAction(task,"start")}>Mulai</button>}
        {canTaskComplete&&task.status==="in_progress"&&<button type="button" disabled={busy} onClick={()=>taskAction(task,"complete")}>Selesaikan</button>}
        {cycleOpen&&canTaskWrite&&["open","assigned","in_progress"].includes(task.status)&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>{setCancelTargetId(cancelTargetId===task.id?null:task.id);setCancelReason("");}}>Batalkan</button>}
        <button type="button" className="button-quiet" disabled={busy} onClick={()=>toggleTaskActivities(task.id)}>{expandedTaskId===task.id?"Tutup riwayat":"Riwayat"}</button>
       </div>
       {cancelTargetId===task.id&&<form className="task-cancel-form" onSubmit={e=>{e.preventDefault();void cancelTask(task);}}>
        <label htmlFor={`cancel-reason-${task.id}`}>Alasan pembatalan (minimal 8 karakter)</label>
        <textarea id={`cancel-reason-${task.id}`} value={cancelReason} onChange={e=>setCancelReason(e.target.value)} minLength={8} maxLength={1000} required placeholder="Jelaskan alasan tugas dibatalkan."/>
        <div className="operation-task-actions"><button type="submit" disabled={busy||cancelReason.trim().length<8}>Konfirmasi pembatalan</button><button type="button" className="button-quiet" disabled={busy} onClick={()=>setCancelTargetId(null)}>Tutup</button></div>
       </form>}
       {expandedTaskId===task.id&&<div className="task-activity-timeline" aria-live="polite">
        {(taskActivities[task.id]??[]).length===0?<small>Belum ada riwayat aktivitas.</small>:(taskActivities[task.id]??[]).map(activity=><div key={activity.id} className="task-activity-item">
         <strong>{activity.eventType.replaceAll("_"," ")}</strong><small>{activity.fromStatus?activity.fromStatus+" → ":""}{activity.toStatus} · {new Date(activity.createdAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
         {activity.reason&&<small>Alasan: {activity.reason}</small>}
        </div>)}
       </div>}
      </div>
    </article>)}</div>}
    {cycleOpen&&canTaskWrite&&careTemplates.length>0&&<div className="operations-form">
      <label htmlFor="care-template-select">Gunakan jadwal perawatan tanaman</label>
      <select id="care-template-select" value={selectedTemplateVersionId} onChange={e=>setSelectedTemplateVersionId(e.target.value)}>
       {careTemplates.map(template=><option key={template.versionId} value={template.versionId}>{template.name} · v{template.versionNo} · {template.items.length} kegiatan</option>)}
      </select>
      <small className="muted">Tanggal tugas dihitung dari tanggal tanam dan disimpan sebagai tugas siklus. Penggunaan ulang tidak membuat duplikasi.</small>
      <button type="button" disabled={busy||!selectedTemplateVersionId||!plantedOn} onClick={()=>void applyCareTemplate()}>Terapkan jadwal ke siklus</button>
      {!plantedOn&&<small className="muted">Isi tanggal tanam untuk membuat jadwal otomatis.</small>}
    </div>}
    {cycleOpen&&canTaskWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const items=[1,2,3].flatMap(index=>{
       const title=String(d.get(`item${index}Title`)??"").trim();
       if(!title)return [];
       return [{sequenceNo:index,offsetDays:Number(d.get(`item${index}Offset`)||0),taskType:String(d.get(`item${index}Type`)),title,priority:String(d.get(`item${index}Priority`)||"normal"),growthStageId:String(d.get(`item${index}Stage`)||"")||undefined}];
      });
      if(items.length===0)throw new Error("Tambahkan minimal satu kegiatan pada template.");
      await request(`/api/v1/tenants/${tenantId}/care-templates`,{method:"POST",body:JSON.stringify({
       cropId,name:String(d.get("templateName")).trim(),description:String(d.get("templateDescription")||"")||undefined,items
      })});
    },"Template jadwal berhasil disimpan dan diterbitkan.")}>
      <label>Buat template jadwal perawatan · {careTemplates.length} tersedia</label>
      <input name="templateName" required minLength={3} maxLength={160} placeholder="Nama jadwal, mis. Perawatan cabai awal tanam"/>
      <input name="templateDescription" maxLength={2000} placeholder="Keterangan singkat (opsional)"/>
      {[1,2,3].map(index=><div key={index} className="template-item-fields">
       <strong>Kegiatan {index} (opsional)</strong>
       <div className="operations-fields">
        <select name={`item${index}Type`} defaultValue="watering"><option value="watering">Penyiraman</option><option value="fertilizing">Pemupukan</option><option value="pruning">Pemangkasan</option><option value="weeding">Penyiangan</option><option value="scouting">Pengamatan</option><option value="pest_control">Pengendalian hama</option><option value="disease_control">Pengendalian penyakit</option><option value="other">Lainnya</option></select>
        <input name={`item${index}Offset`} type="number" min="0" max="3650" defaultValue={index===1?0:index*7} aria-label={`Hari setelah tanam kegiatan ${index}`}/>
       </div>
       <input name={`item${index}Title`} maxLength={180} placeholder="Nama kegiatan"/>
       {growthStages.length>0&&<select name={`item${index}Stage`} defaultValue="">
        <option value="">Semua fase pertumbuhan</option>
        {growthStages.map(stage=><option key={stage.id} value={stage.id}>{stage.sequenceNo}. {stage.name}</option>)}
       </select>}
       <select name={`item${index}Priority`} defaultValue="normal"><option value="low">Rendah</option><option value="normal">Normal</option><option value="high">Tinggi</option><option value="urgent">Mendesak</option></select>
      </div>)}
      <button disabled={busy}>Simpan template</button>
    </form>}
    {cycleOpen&&canTaskWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),taskType:String(d.get("taskType")),title:String(d.get("title")).trim(),
       priority:String(d.get("priority")),dueAt:d.get("dueAt")?new Date(String(d.get("dueAt"))).toISOString():undefined,
       assignedMembershipId:String(d.get("assignedMembershipId")||"")||undefined
      })});
    },"Tugas perawatan berhasil dibuat.")}>
      <label>Tambah tugas</label><input name="title" required minLength={2} maxLength={180} placeholder="Contoh: Pemupukan susulan"/>
      <div className="operations-fields"><select name="taskType"><option value="watering">Penyiraman</option><option value="fertilizing">Pemupukan</option><option value="pruning">Pemangkasan</option><option value="weeding">Penyiangan</option><option value="scouting">Pengamatan</option><option value="pest_control">Pengendalian hama</option><option value="disease_control">Pengendalian penyakit</option><option value="harvest">Panen</option><option value="other">Lainnya</option></select><select name="priority"><option value="normal">Normal</option><option value="low">Rendah</option><option value="high">Tinggi</option><option value="urgent">Mendesak</option></select></div>
      <label>Ditugaskan ke membership ID (opsional)</label><input name="assignedMembershipId" placeholder="UUID keanggotaan tenant"/>
      <label>Batas waktu (opsional)</label><input name="dueAt" type="datetime-local"/>
      <button disabled={busy}>Simpan tugas</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Perlakuan tercatat <span>{treatments.length}</span></h4>
    {treatments.length===0?<p className="muted">Belum ada perlakuan.</p>:<div className="operations-list">{treatments.map(t=><article key={t.id}><strong>{t.materialName}</strong><small>{t.treatmentClass} · {new Date(t.appliedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small></article>)}</div>}
    {cycleOpen&&canTreatmentWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/treatments`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),treatmentClass:String(d.get("treatmentClass")),materialName:String(d.get("materialName")).trim(),
       appliedAt:new Date(String(d.get("appliedAt"))).toISOString(),doseValue:d.get("doseValue")?Number(d.get("doseValue")):undefined,
       doseUnit:String(d.get("doseUnit")||"")||undefined,notes:String(d.get("notes")||"")||undefined
      })});
    },"Perlakuan berhasil dicatat.")}>
      <label>Catat perlakuan aktual</label><select name="treatmentClass"><option value="nutrient">Nutrisi</option><option value="biological">Biologis</option><option value="mechanical">Mekanis</option><option value="chemical">Kimia</option><option value="cultural">Kultur teknis</option><option value="other">Lainnya</option></select>
      <input name="materialName" required maxLength={180} placeholder="Nama bahan / produk"/>
      <div className="operations-fields"><input name="doseValue" type="number" min="0.000001" step="any" placeholder="Dosis"/><input name="doseUnit" maxLength={40} placeholder="Satuan"/></div>
      <label>Waktu aplikasi</label><input name="appliedAt" type="datetime-local" required/>
      <textarea name="notes" rows={2} maxLength={4000} placeholder="Catatan pelaksanaan dan bukti pendukung"/>
      <button disabled={busy}>Simpan perlakuan</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Hasil panen <span>{harvests.length}</span></h4>
    {harvestGroups.length>0&&<p className="muted">Ringkasan dipisahkan menurut satuan. Berat bersih dan jumlah ditolak hanya dihitung dari catatan yang benar-benar diisi, bukan diasumsikan dari berat kotor.</p>}
    {harvestGroups.length>0&&<div className="harvest-performance-list" aria-label="Ringkasan produktivitas panen">
     {harvestGroups.map(group=><article key={group.unit} className="operation-performance-row">
      <strong>{group.unit}</strong>
      <small>Bruto {formatQuantity(group.gross)} · Bersih tercatat {group.netRecords?formatQuantity(group.netRecorded):"belum dicatat"}</small>
      <small>Ditolak {group.rejectedRecords?formatQuantity(group.rejected):"belum dicatat"} · {group.records} catatan panen</small>
      {group.rejectedRecords>0&&group.gross>0&&<small>Rasio penolakan tercatat: {((group.rejected/group.gross)*100).toLocaleString("id-ID",{maximumFractionDigits:1})}%</small>}
      {plotHectares&&plotHectares>0&&<small>Produktivitas bruto: {formatQuantity(group.gross/plotHectares)} {group.unit}/ha</small>}
     </article>)}
    </div>}
    {plotHectares===null&&<p className="muted">Isi luas plot untuk menghitung produktivitas per hektare. Perhitungan memakai luas plot, bukan luas seluruh farm.</p>}
    {harvestGroups.length>1&&<p className="muted">Biaya per satuan belum dihitung karena siklus ini mencatat lebih dari satu satuan hasil panen; sistem tidak membagi total biaya ke satuan yang tidak sebanding.</p>}
    {singleCompleteYield&&economics.length>0&&<div className="unit-economics-list"><strong>Biaya per satuan hasil bersih tercatat</strong>{economics.map(item=><article key={item.currency}><span>{formatMoney(Number(item.totalCost)/singleCompleteYield.netRecorded,item.currency)} / {singleCompleteYield.unit}</span><small>{formatMoney(Number(item.totalCost),item.currency)} biaya ÷ {formatQuantity(singleCompleteYield.netRecorded)} {singleCompleteYield.unit} hasil bersih tercatat</small></article>)}</div>}
    {harvests.length===0?<p className="muted">Belum ada catatan panen.</p>:<div className="operations-list">{harvests.map(h=>{
      const lot=inventoryLots.find(item=>item.harvestRecordId===h.id);
      return <article key={h.id}>
       <strong>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {h.grade??"Tanpa grade"}</strong>
       <small>Bruto {h.quantityGross} {h.quantityUnit}{h.rejectedQuantity!==null&&h.rejectedQuantity!==undefined?` · Ditolak ${h.rejectedQuantity} ${h.quantityUnit}`:""}</small>
       <small>{new Date(h.harvestedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}{h.destination?` · ${h.destination}`:""}</small>
       {h.qualityNotes&&<small>{h.qualityNotes}</small>}
       {lot?<small>Persediaan tersedia: {formatQuantity(Number(lot.availableQuantity))} {lot.quantityUnit}</small>:
        canInventoryWrite&&h.quantityNet!==null&&h.quantityNet!==undefined&&Number(h.quantityNet)>0&&
        <button type="button" disabled={busy} onClick={()=>void receiveHarvest(h)}>Terima ke persediaan</button>}
      </article>;
     })}</div>}
    {["active","harvested"].includes(cycleStatus)&&canHarvestWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const quantityGross=Number(d.get("quantityGross"));
      const quantityNet=d.get("quantityNet")?Number(d.get("quantityNet")):undefined;
      const rejectedQuantity=d.get("rejectedQuantity")?Number(d.get("rejectedQuantity")):undefined;
      if(quantityNet!==undefined&&quantityNet>quantityGross)throw new Error("Berat bersih tidak boleh melebihi berat kotor.");
      if(rejectedQuantity!==undefined&&rejectedQuantity>quantityGross)throw new Error("Jumlah ditolak tidak boleh melebihi berat kotor.");
      if(quantityNet!==undefined&&rejectedQuantity!==undefined&&quantityNet+rejectedQuantity>quantityGross)throw new Error("Berat bersih dan jumlah ditolak tidak boleh melebihi berat kotor.");
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),harvestedAt:new Date(String(d.get("harvestedAt"))).toISOString(),
       quantityGross,quantityNet,rejectedQuantity,quantityUnit:String(d.get("quantityUnit")),
       grade:String(d.get("grade")||"")||undefined,
       qualityNotes:String(d.get("qualityNotes")||"").trim()||undefined,
       destination:String(d.get("destination")||"").trim()||undefined
      })});
    },"Hasil panen berhasil dicatat.")}>
      <label>Catat panen</label><label>Waktu panen</label><input name="harvestedAt" type="datetime-local" required/>
      <div className="operations-fields"><input name="quantityGross" type="number" min="0.000001" step="any" required placeholder="Berat kotor"/><input name="quantityNet" type="number" min="0" step="any" placeholder="Berat bersih"/></div>
      <div className="operations-fields"><input name="rejectedQuantity" type="number" min="0" step="any" placeholder="Jumlah ditolak"/><input name="quantityUnit" defaultValue="kg" required maxLength={32}/></div>
      <div className="operations-fields"><input name="grade" placeholder="Grade (opsional)" maxLength={80}/><input name="destination" placeholder="Tujuan hasil panen" maxLength={180}/></div>
      <textarea name="qualityNotes" rows={2} maxLength={4000} placeholder="Catatan kualitas, sortasi, kondisi hasil panen (opsional)"/>
      <button disabled={busy}>Simpan panen</button>
    </form>}
   </section>
   <section className="operations-card sales-operations-card">
    <h4>Penjualan, persediaan & piutang <span>{salesOrders.length}</span></h4>
    <p className="muted">Penjualan mengurangi stok lot yang dipilih dan mencatat pendapatan satu kali ke buku besar. Pembayaran hanya mengurangi piutang.</p>
    {canInventoryRead&&<div className="operations-list">
     <strong>Persediaan tersedia</strong>
     {inventoryLots.length===0?<small>Belum ada lot persediaan. Catat panen dan terima hasil panen terlebih dahulu.</small>:inventoryLots.map(lot=><article key={lot.id}>
      <strong>{formatQuantity(Number(lot.availableQuantity))} {lot.quantityUnit}</strong>
      <small>Diterima {formatQuantity(Number(lot.receivedQuantity))} {lot.quantityUnit} · {new Date(lot.receivedAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
      <div className="operation-task-actions">
       <button type="button" className="button-quiet" disabled={busy} onClick={()=>void loadInventoryMovements(lot.id)}>{expandedInventoryLotId===lot.id?"Tutup riwayat stok":"Riwayat pergerakan stok"}</button>
      </div>
      {expandedInventoryLotId===lot.id&&<div className="operations-list">
       {(inventoryMovements[lot.id]??[]).length===0?<small>Belum ada riwayat pergerakan.</small>:(inventoryMovements[lot.id]??[]).map(movement=><article key={movement.id}>
        <strong>{({receipt:"Penerimaan panen",adjustment_in:"Koreksi masuk",adjustment_out:"Koreksi keluar",sale:"Penjualan",waste:"Susut / limbah"} as Record<string,string>)[movement.movementType]} · {formatQuantity(Number(movement.quantity))} {movement.quantityUnit}</strong>
        <small>{new Date(movement.occurredAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
        {movement.notes&&<small>{movement.notes}</small>}
       </article>)}
      </div>}
      {expandedInventoryLotId===lot.id&&<div className="operations-list">
       <strong>Riwayat stock opname</strong>
       {(inventoryStocktakes[lot.id]??[]).length===0?<small>Belum ada stock opname.</small>:(inventoryStocktakes[lot.id]??[]).map(count=><article key={count.id}>
        <strong>Fisik {formatQuantity(Number(count.countedQuantity))} {count.quantityUnit} · Selisih {formatQuantity(Number(count.varianceQuantity))}</strong>
        <small>Saldo buku {formatQuantity(Number(count.expectedQuantity))} {count.quantityUnit} · {new Date(count.countedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
        <small>{count.notes}</small>
       </article>)}
      </div>}
      {expandedInventoryLotId===lot.id&&["active","harvested"].includes(cycleStatus)&&canInventoryWrite&&<form className="operations-form" onSubmit={e=>void recordInventoryStocktake(e,lot)}>
       <label>Stock opname fisik</label>
       <input name="countedQuantity" type="number" min="0" step="0.000001" required placeholder={"Jumlah fisik ("+lot.quantityUnit+")"}/>
       <label>Waktu penghitungan</label><input name="countedAt" type="datetime-local" required/>
       <textarea name="stocktakeNotes" rows={2} minLength={5} maxLength={1000} required placeholder="Lokasi dan catatan penghitungan (minimal 5 karakter)"/>
       <button disabled={busy}>Hitung selisih dan simpan opname</button>
      </form>}
      {expandedInventoryLotId===lot.id&&["active","harvested"].includes(cycleStatus)&&canInventoryWrite&&<form className="operations-form" onSubmit={e=>void recordInventoryMovement(e,lot)}>
       <label>Penyesuaian stok / catat susut</label>
       <select name="movementType"><option value="adjustment_in">Koreksi stok masuk</option><option value="adjustment_out">Koreksi stok keluar</option><option value="waste">Susut / limbah</option></select>
       <input name="quantity" type="number" min="0.000001" step="0.000001" required placeholder={"Jumlah ("+lot.quantityUnit+")"}/>
       <label>Waktu kejadian</label><input name="occurredAt" type="datetime-local" required/>
       <textarea name="notes" rows={2} minLength={5} maxLength={1000} required placeholder="Alasan koreksi atau penyebab susut (minimal 5 karakter)"/>
       <button disabled={busy}>Simpan mutasi persediaan</button>
      </form>}
     </article>)}
    </div>}
    {salesOrders.length===0?<p className="muted">Belum ada transaksi penjualan pada siklus ini.</p>:<div className="operations-list">
     <strong>Riwayat penjualan</strong>
     {salesOrders.map(order=><article key={order.id} className="sale-order-row">
      <strong>{order.customerName||"Pelanggan umum"} · {formatMoney(Number(order.totalAmount),order.currency)}</strong>
      <small>{new Date(order.soldAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · {order.status}</small>
      <small>Dibayar {formatMoney(Number(order.paidAmount),order.currency)} · Sisa piutang <strong>{formatMoney(Number(order.outstandingAmount),order.currency)}</strong></small>
      <div className="operation-task-actions">
       <button type="button" className="button-quiet" disabled={busy} onClick={()=>void loadSalePayments(order.id)}>{expandedSaleId===order.id?"Tutup detail penjualan":"Asal panen & riwayat pembayaran"}</button>
      </div>
      {expandedSaleId===order.id&&<div className="operations-list">
       <strong>Ketertelusuran hasil panen</strong>
       {(saleTraceability[order.id]?.items??[]).map(item=><article key={item.salesOrderItemId}>
        <strong>Lot {item.inventoryLotId.slice(0,8)} · {formatQuantity(Number(item.quantity))} {item.quantityUnit} terjual</strong>
        <small>Panen {new Date(item.harvestedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · Bersih {item.harvestNet===null||item.harvestNet===undefined?"Belum dicatat":formatQuantity(Number(item.harvestNet))+" "+item.quantityUnit}</small>
        <small>Mutu {item.grade||"Belum dinilai"} · Tujuan {item.destination||"Tidak dicatat"}</small>
        <small>Persediaan diterima {formatQuantity(Number(item.receivedQuantity))} {item.quantityUnit} · {new Date(item.inventoryReceivedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
        <small>Pengurangan stok {item.saleMovementCount===1?"terverifikasi":"perlu pemeriksaan"} · {item.stockDeductedAt?new Date(item.stockDeductedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"}):"Waktu mutasi tidak tersedia"}</small>
        {item.qualityNotes&&<small>Catatan mutu: {item.qualityNotes}</small>}
       </article>)}
       <strong>Posting buku besar</strong>
       {(saleTraceability[order.id]?.ledgerEntries??[]).map(entry=><article key={entry.id}>
        <strong>{entry.category} · {formatMoney(Number(entry.amount),entry.currency)}</strong>
        <small>{new Date(entry.occurredAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · {entry.description||"Pendapatan penjualan"}</small>
       </article>)}
       <strong>Riwayat pembayaran</strong>
       {(salesPayments[order.id]??[]).length===0?<small>Belum ada pembayaran.</small>:(salesPayments[order.id]??[]).map(payment=><article key={payment.id}>
        <strong>{formatMoney(Number(payment.amount),payment.currency)} · {payment.paymentMethod.replaceAll("_"," ")}</strong>
        <small>{new Date(payment.paidAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}{payment.referenceNumber?" · Ref "+payment.referenceNumber:""}</small>
        {payment.notes&&<small>{payment.notes}</small>}
       </article>)}
      </div>}
      {canSalesWrite&&Number(order.outstandingAmount)>0&&<form className="operations-form" onSubmit={e=>void recordSalePayment(e,order)}>
       <label>Catat pembayaran · {order.currency}</label>
       <input name="amount" type="number" min="0.01" max={order.outstandingAmount} step="0.01" required placeholder="Nominal pembayaran"/>
       <div className="operations-fields">
        <select name="paymentMethod"><option value="cash">Tunai</option><option value="bank_transfer">Transfer bank</option><option value="e_wallet">Dompet digital</option><option value="other">Lainnya</option></select>
        <input name="referenceNumber" maxLength={180} placeholder="Nomor referensi (opsional)"/>
       </div>
       <label>Waktu pembayaran</label><input name="paidAt" type="datetime-local" required/>
       <textarea name="notes" rows={2} maxLength={1000} placeholder="Catatan pembayaran (opsional)"/>
       <button disabled={busy}>Simpan pembayaran</button>
      </form>}
     </article>)}
    </div>}
    {["active","harvested"].includes(cycleStatus)&&canSalesWrite&&<form className="operations-form sales-order-form" onSubmit={createSale}>
     <label>Buat pesanan penjualan</label>
     <input name="customerName" maxLength={180} placeholder="Nama pelanggan (opsional)"/>
     <div className="operations-fields">
      <select name="currency" defaultValue="IDR"><option value="IDR">IDR</option><option value="USD">USD</option></select>
      <input name="soldAt" type="datetime-local" required aria-label="Waktu penjualan"/>
     </div>
     <strong>Alokasi persediaan</strong>
     {saleLines.map(line=><div className="sale-line-fields" key={line.key}>
      <select aria-label="Lot persediaan" value={line.inventoryLotId} onChange={e=>setSaleLines(current=>current.map(item=>item.key===line.key?{...item,inventoryLotId:e.target.value}:item))} required>
       <option value="">Pilih lot persediaan</option>
       {inventoryLots.filter(lot=>Number(lot.availableQuantity)>0).map(lot=><option key={lot.id} value={lot.id}>{formatQuantity(Number(lot.availableQuantity))} {lot.quantityUnit} · {new Date(lot.receivedAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</option>)}
      </select>
      <input name={"quantity_"+line.key} type="number" min="0.000001" step="0.000001" required placeholder="Jumlah"/>
      <input name={"unitPrice_"+line.key} type="number" min="0.01" step="0.01" required placeholder="Harga satuan"/>
      {saleLines.length>1&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>setSaleLines(current=>current.filter(item=>item.key!==line.key))}>Hapus</button>}
     </div>)}
     <button type="button" className="button-quiet" disabled={busy||saleLines.length>=20} onClick={()=>{setSaleLines(current=>[...current,{key:nextSaleLineKey,inventoryLotId:""}]);setNextSaleLineKey(current=>current+1);}}>Tambah lot</button>
     <small className="muted">Satuan penjualan mengikuti satuan lot. Harga satuan menggunakan mata uang pesanan. Total dihitung secara presisi oleh PostgreSQL.</small>
     <button disabled={busy||inventoryLots.every(lot=>Number(lot.availableQuantity)<=0)}>Simpan penjualan dan kurangi stok</button>
    </form>}
    {!canSalesWrite&&<p className="muted">Peran ini hanya dapat membaca transaksi penjualan dan piutang.</p>}
   </section>
   <section className="operations-card">
    <h4>Ekonomi budidaya</h4>
    {!canLedgerRead?<p className="muted">Data ekonomi tidak tersedia untuk peran ini.</p>:economics.length===0?<p className="muted">Belum ada biaya atau pendapatan.</p>:<div className="operations-list">{economics.map(e=><article key={e.currency}>
     <strong>Hasil bersih tercatat {formatMoney(Number(e.net),e.currency)}</strong>
     <small>Biaya {formatMoney(Number(e.totalCost),e.currency)} ({e.costEntryCount} transaksi) · Pendapatan {formatMoney(Number(e.totalRevenue),e.currency)} ({e.revenueEntryCount} transaksi)</small>
     {e.netMarginPercent===null?<small>Margin belum dapat dihitung karena belum ada pendapatan tercatat.</small>:<small>Margin bersih tercatat {Number(e.netMarginPercent).toLocaleString("id-ID",{maximumFractionDigits:2})}% dari pendapatan.</small>}
     <small>{Number(e.net)>=0?"Surplus sementara":"Defisit sementara"} · belum termasuk transaksi yang belum dicatat</small>
     {e.categoryBreakdown.filter(item=>item.entryType==="cost").length>0&&<small>Komposisi biaya: {e.categoryBreakdown.filter(item=>item.entryType==="cost").map(item=>`${item.category} ${formatMoney(Number(item.totalAmount),e.currency)}`).join(" · ")}</small>}
     {e.categoryBreakdown.filter(item=>item.entryType==="revenue").length>0&&<small>Sumber pendapatan: {e.categoryBreakdown.filter(item=>item.entryType==="revenue").map(item=>`${item.category} ${formatMoney(Number(item.totalAmount),e.currency)}`).join(" · ")}</small>}
    </article>)}</div>}
    {canLedgerRead&&ledgerEntries.length>0&&<div className="operations-list ledger-history">
     <strong>Transaksi terakhir</strong>
     {ledgerEntries.slice(0,8).map(entry=><article key={entry.id}>
      <strong>{entry.entryType==="cost"?"Biaya":"Pendapatan"} · {entry.category}</strong>
      <small>{formatMoney(Number(entry.amount),entry.currency)} · {new Date(entry.occurredAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
      {entry.description&&<small>{entry.description}</small>}
      <small>{entry.salesOrderId?"Terkait pesanan penjualan":entry.harvestRecordId?"Terkait panen":entry.treatmentRecordId?"Terkait treatment":entry.careTaskId?"Terkait tugas perawatan":"Transaksi umum"}</small>
     </article>)}
    </div>}
    {cycleOpen&&canLedgerWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const harvestId=String(d.get("harvestRecordId")||"");
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/ledger`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),entryType:String(d.get("entryType")),category:String(d.get("category")).trim(),
       amount:Number(d.get("amount")),currency:String(d.get("currency")||"IDR"),
       description:String(d.get("description")||"").trim()||undefined,
       occurredAt:new Date(String(d.get("occurredAt"))).toISOString(),
       harvestRecordId:harvestId||undefined
      })});
    },"Transaksi ekonomi berhasil dicatat.")}>
      <label>Catat biaya / pendapatan</label><div className="operations-fields"><select name="entryType"><option value="cost">Biaya</option><option value="revenue">Pendapatan</option></select><select name="currency"><option>IDR</option><option>USD</option></select></div>
      <label>Kategori transaksi</label>
      <input name="category" list="farm-ledger-categories" required minLength={2} maxLength={80} placeholder="Pilih atau ketik kategori"/>
      <datalist id="farm-ledger-categories">
       <option value="seed_purchase"/><option value="growing_media"/><option value="fertilizer"/>
       <option value="pesticide"/><option value="labor"/><option value="irrigation_water"/>
       <option value="energy_fuel"/><option value="land_rent"/><option value="tools_equipment"/>
       <option value="transportation"/><option value="post_harvest"/><option value="packaging"/>
       <option value="harvest_sale"/><option value="processed_product_sale"/><option value="other"/>
      </datalist>
      <input name="description" maxLength={1000} placeholder="Keterangan transaksi (opsional)"/>
      <input name="amount" type="number" min="0.01" step="0.01" required placeholder="Nominal"/>
      <label>Tanggal transaksi</label><input name="occurredAt" type="datetime-local" required/>
      <label>Panen sumber pendapatan (opsional)</label><select name="harvestRecordId"><option value="">Tidak terkait langsung</option>{harvests.map(h=><option key={h.id} value={h.id}>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {new Date(h.harvestedAt).toLocaleDateString("id-ID")}</option>)}</select>
      <button disabled={busy}>Simpan transaksi</button>
    </form>}
   </section>
  </div>
  <p className="operations-footnote">Produktivitas per hektare dihitung dari hasil bruto dibagi luas plot yang tercatat. Biaya per satuan hanya ditampilkan jika semua catatan panen pada siklus memakai satu satuan dan seluruh berat bersih telah dicatat; biaya tetap dikelompokkan menurut mata uang. Angka turunan ini tidak disimpan sebagai transaksi baru.</p>
  <p className="operations-footnote">Catatan ini disimpan langsung ke server dengan idempotency key. Dukungan offline untuk transaksi operasional akan ditambahkan setelah kontrak outbox operasi dan rekonsiliasi konflik selesai diuji.</p>
 </section>;
}
