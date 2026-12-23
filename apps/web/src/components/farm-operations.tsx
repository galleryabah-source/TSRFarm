"use client";

// Care schedules are cycle-scoped; generated tasks remain ordinary operational records.

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;replayed?:boolean;error?:{message?:string}};
type Task={id:string;title:string;taskType:string;status:string;priority:string;dueAt?:string|null;assignedMembershipId?:string|null;sourceObservationId?:string|null;completionSummary?:string|null;completionChecklist?:string[]};
type OutcomeMetric={metricName:string;unit?:string|null;baselineValue:string;followupValue:string;delta:string;percentChange?:string|null;change:"increased"|"decreased"|"unchanged"};
type OutcomeEvaluation={id:string;outcome:string;summary:string;uncertaintyNotes?:string|null;evaluatedAt:string;metricComparisons:OutcomeMetric[]};
type FollowupObservation={id:string;observedAt:string;summary?:string|null;sourceCareTaskId?:string|null};
type TaskActivity={id:string;eventType:string;fromStatus?:string|null;toStatus:string;reason?:string|null;actorMembershipId:string;createdAt:string};
// Media view URLs are short-lived; reopening the task refreshes the signed URLs.
type TaskMedia={id:string;contentType:string;sizeBytes:number;caption?:string|null;uploadedAt:string;viewUrl:string;viewUrlExpiresInSeconds:number};
type Treatment={id:string;materialName:string;treatmentClass:string;appliedAt:string};
type Harvest={id:string;harvestedAt:string;quantityGross:string|number;quantityNet?:string|number|null;quantityUnit:string;grade?:string|null};
type Economy={currency:string;totalCost:string|number;totalRevenue:string|number;net:string;entryCount:number};
type StockLot={id:string;harvestRecordId:string;lotCode?:string|null;quantityUnit:string;quantityReceived:string|number;quantityAvailable:string|number;status:string;receivedAt:string;harvestedAt:string;grade?:string|null;saleCount:number};
type StockSale={id:string;quantity:string|number;unitPrice:string|number;amount:string|number;currency:string;buyerName?:string|null;soldAt:string;createdAt:string};
type FarmInputItem={id:string;sku:string;name:string;category:string;quantityUnit:string;defaultUnitCost:string|number;currency:string;reorderLevel:string|number;isActive:boolean;notes?:string|null;quantityOnHand:string|number;lowStock:boolean};
type FarmInputMovement={id:string;movementType:string;quantityDelta:string|number;unitCost:string|number;currency:string;plantingCycleId?:string|null;plantingCycleName?:string|null;treatmentRecordId?:string|null;ledgerEntryId?:string|null;occurredAt:string;notes?:string|null};
type CareTemplate={id:string;cropId:string;cropName:string;name:string;description?:string|null;versionId:string;versionNo:number;items:Array<{id:string;title:string;taskType:string;offsetDays:number;priority:string}>};
const uid=()=>crypto.randomUUID();
const completionChecks=[
 {value:"instruction_followed",label:"Pekerjaan dilaksanakan sesuai instruksi tugas"},
 {value:"crop_or_land_inspected",label:"Kondisi tanaman atau lahan telah diperiksa"},
 {value:"work_area_cleaned",label:"Area kerja dirapikan setelah pekerjaan"},
 {value:"result_verified",label:"Hasil pekerjaan telah diverifikasi"}
];

export function FarmOperations({tenantId,cycleId,cycleStatus,role,cropId,plantedOn,growthStages}:{tenantId:string;cycleId:string;cycleStatus:string;role:string;cropId:string;plantedOn?:string|null;growthStages:Array<{id:string;code:string;name:string;sequenceNo:number}>}){
 const [tasks,setTasks]=useState<Task[]>([]);
 const [treatments,setTreatments]=useState<Treatment[]>([]);
 const [harvests,setHarvests]=useState<Harvest[]>([]);
 const [economics,setEconomics]=useState<Economy[]>([]);
 const [stockLots,setStockLots]=useState<StockLot[]>([]);
 const [stockSales,setStockSales]=useState<Record<string,StockSale[]>>({});
 const [farmInputs,setFarmInputs]=useState<FarmInputItem[]>([]);
 const [expandedFarmInputId,setExpandedFarmInputId]=useState<string|null>(null);
 const [farmInputMovements,setFarmInputMovements]=useState<Record<string,FarmInputMovement[]>>({});
 const [expandedStockLotId,setExpandedStockLotId]=useState<string|null>(null);
 const [careTemplates,setCareTemplates]=useState<CareTemplate[]>([]);
 const [selectedTemplateVersionId,setSelectedTemplateVersionId]=useState("");
 const [expandedTaskId,setExpandedTaskId]=useState<string|null>(null);
 const [taskActivities,setTaskActivities]=useState<Record<string,TaskActivity[]>>({});
 const [taskMedia,setTaskMedia]=useState<Record<string,TaskMedia[]>>({});
 const [outcomeEvaluations,setOutcomeEvaluations]=useState<Record<string,OutcomeEvaluation[]>>({});
 const [followupObservations,setFollowupObservations]=useState<Record<string,FollowupObservation[]>>({});
 const [outcomeTargetId,setOutcomeTargetId]=useState<string|null>(null);
 const [cancelTargetId,setCancelTargetId]=useState<string|null>(null);
 const [cancelReason,setCancelReason]=useState("");
 const [completionTargetId,setCompletionTargetId]=useState<string|null>(null);
 const canTaskWrite=["owner","admin","farm_manager","agronomist"].includes(role);
 const canTaskComplete=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const canOutcomeAssess=["owner","admin","agronomist"].includes(role);
 const canTreatmentWrite=["owner","admin","farm_manager","agronomist"].includes(role);
 const canHarvestWrite=["owner","admin","farm_manager","field_worker"].includes(role);
 const canLedgerRead=["owner","admin","farm_manager","agronomist","viewer"].includes(role);
 const canLedgerWrite=["owner","admin","farm_manager"].includes(role);
 const canStockReceive=canHarvestWrite;
 const canStockSell=canLedgerWrite;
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
   request<Envelope<StockLot[]>>(`${base}/stock-lots`),
   request<Envelope<CareTemplate[]>>(`/api/v1/tenants/${tenantId}/care-templates`),
   canLedgerRead?request<Envelope<FarmInputItem[]>>(`/api/v1/tenants/${tenantId}/farm-inputs`):Promise.resolve({data:[]} as Envelope<FarmInputItem[]>)
  ]);
  if(results[0].status==="fulfilled")setTasks(results[0].value.data);
  if(results[1].status==="fulfilled")setTreatments(results[1].value.data);
  if(results[2].status==="fulfilled")setHarvests(results[2].value.data);
  if(results[3].status==="fulfilled")setEconomics(results[3].value.data);
  if(results[4].status==="fulfilled")setStockLots(results[4].value.data);
  if(results[6].status==="fulfilled")setFarmInputs(results[6].value.data);
  if(results[5].status==="fulfilled"){
   const matching=results[5].value.data.filter(template=>template.cropId===cropId);
   setCareTemplates(matching);
   setSelectedTemplateVersionId(current=>matching.some(t=>t.versionId===current)?current:(matching[0]?.versionId??""));
  }
  if(results.some(result=>result.status==="rejected"))setError("Sebagian data operasional tidak dapat dimuat dengan hak akses peran ini.");
 },[tenantId,cycleId,request,canLedgerRead,cropId]);
 useEffect(()=>{let active=true;const reload=()=>refresh().catch(e=>{if(active)setError(e instanceof Error?e.message:"Gagal memuat operasional siklus.");});reload();window.addEventListener("tsrfarm:care-task-created",reload);return()=>{active=false;window.removeEventListener("tsrfarm:care-task-created",reload);};},[refresh]);
 async function submit(event:FormEvent<HTMLFormElement>,action:(data:FormData)=>Promise<void>,message:string){
  event.preventDefault();const form=event.currentTarget;setBusy(true);setError("");setNotice("");
  try{await action(new FormData(form));form.reset();await refresh();setNotice(message);}
  catch(e){setError(e instanceof Error?e.message:"Operasi gagal.");}
  finally{setBusy(false);}
 }
 async function taskAction(task:Task,action:"start"){
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/care-tasks/${task.id}/start`,{method:"POST",body:JSON.stringify({})});
   await refresh();setNotice("Tugas mulai dikerjakan.");
  }catch(e){setError(e instanceof Error?e.message:"Perubahan tugas gagal.");}finally{setBusy(false);}
 }
 async function completeTask(task:Task,formData:FormData){
  const checks=formData.getAll("completionCheck").map(String);
  const notes=String(formData.get("completionNotes")??"").trim();
  if(checks.length===0){setError("Pilih minimal satu pemeriksaan lapangan sebelum menyelesaikan tugas.");return;}
  const summary=[
   "Pemeriksaan lapangan:",
   ...checks.map(item=>`- ${completionChecks.find(check=>check.value===item)?.label??item}`),
   notes?`Catatan petugas: ${notes}`:null
  ].filter(Boolean).join("\n");
  if(summary.length>4000){setError("Ringkasan penyelesaian melebihi 4.000 karakter.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   await request(`/api/v1/tenants/${tenantId}/care-tasks/${task.id}/complete`,{
    method:"POST",body:JSON.stringify({completionSummary:summary,completionChecklist:checks})
   });
   setCompletionTargetId(null);
   await refresh();setNotice("Tugas diselesaikan. Checklist dan catatan lapangan tersimpan pada riwayat tugas.");
  }catch(e){setError(e instanceof Error?e.message:"Penyelesaian tugas gagal.");}finally{setBusy(false);}
 }

 async function receiveHarvestAsStock(harvest:Harvest){
  setBusy(true);setError("");setNotice("");
  try{
   await request<Envelope<StockLot>>(
    `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests/${harvest.id}/stock-lot`,
    {method:"POST",body:JSON.stringify({clientMutationId:uid()})}
   );
   await refresh();
   setNotice("Hasil panen diterima sebagai lot persediaan. Kuantitas stok diambil dari catatan panen yang tervalidasi.");
  }catch(e){setError(e instanceof Error?e.message:"Penerimaan stok panen gagal.");}
  finally{setBusy(false);}
 }
 async function toggleFarmInputMovements(itemId:string){
  if(expandedFarmInputId===itemId){setExpandedFarmInputId(null);return;}
  setExpandedFarmInputId(itemId);
  try{
   const history=await request<Envelope<FarmInputMovement[]>>(
    `/api/v1/tenants/${tenantId}/farm-inputs/${itemId}/movements`
   );
   setFarmInputMovements(current=>({...current,[itemId]:history.data}));
  }catch(e){setError(e instanceof Error?e.message:"Riwayat pergerakan stok gagal dimuat.");}
 }
 async function toggleStockSales(lotId:string){
  if(expandedStockLotId===lotId){setExpandedStockLotId(null);return;}
  setExpandedStockLotId(lotId);
  try{
   const history=await request<Envelope<StockSale[]>>(
    `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots/${lotId}/sales`
   );
   setStockSales(current=>({...current,[lotId]:history.data}));
  }catch(e){setError(e instanceof Error?e.message:"Riwayat penjualan gagal dimuat.");}
 }
 async function toggleTaskActivities(taskId:string){
  if(expandedTaskId===taskId){setExpandedTaskId(null);return;}
  setExpandedTaskId(taskId);
  const [history,media]=await Promise.allSettled([
   request<Envelope<TaskActivity[]>>(`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/activities`),
   request<Envelope<TaskMedia[]>>(`/api/v1/tenants/${tenantId}/care-tasks/${taskId}/media`)
  ]);
  if(history.status==="fulfilled")setTaskActivities(current=>({...current,[taskId]:history.value.data}));
  else setError(history.reason instanceof Error?history.reason.message:"Riwayat tugas gagal dimuat.");
  if(media.status==="fulfilled")setTaskMedia(current=>({...current,[taskId]:media.value.data}));
  else setError(media.reason instanceof Error?media.reason.message:"Bukti foto gagal dimuat.");
  const selectedTask=tasks.find(item=>item.id===taskId);
  if(selectedTask?.status==="completed"&&selectedTask.sourceObservationId){
   const base="/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/care-tasks/"+taskId+"/outcome-evaluations";
   const [evaluations,observations]=await Promise.allSettled([
    request<Envelope<OutcomeEvaluation[]>>(base),
    request<Envelope<FollowupObservation[]>>("/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/observations")
   ]);
   if(evaluations.status==="fulfilled")setOutcomeEvaluations(current=>({...current,[taskId]:evaluations.value.data}));
   else setError(evaluations.reason instanceof Error?evaluations.reason.message:"Evaluasi hasil perawatan gagal dimuat.");
   if(observations.status==="fulfilled")setFollowupObservations(current=>({...current,[taskId]:observations.value.data.filter(item=>item.sourceCareTaskId===taskId)}));
   else setError(observations.reason instanceof Error?observations.reason.message:"Observasi tindak lanjut gagal dimuat.");
  }
 }
 async function submitOutcomeEvaluation(task:Task,data:FormData){
  const followupObservationId=String(data.get("followupObservationId")??"");
  const summary=String(data.get("outcomeSummary")??"").trim();
  const uncertaintyNotes=String(data.get("uncertaintyNotes")??"").trim();
  if(!followupObservationId)throw new Error("Pilih observasi tindak lanjut yang tertaut pada tugas ini.");
  if(summary.length<3)throw new Error("Ringkasan evaluasi minimal 3 karakter.");
  setBusy(true);setError("");setNotice("");
  try{
   const base="/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/care-tasks/"+task.id+"/outcome-evaluations";
   const result=await request<Envelope<OutcomeEvaluation>>(base,{
    method:"POST",body:JSON.stringify({clientMutationId:uid(),followupObservationId,
      outcome:String(data.get("outcome")),summary,uncertaintyNotes:uncertaintyNotes||undefined})
   });
   const history=await request<Envelope<OutcomeEvaluation[]>>(base);
   setOutcomeEvaluations(current=>({...current,[task.id]:history.data}));
   setOutcomeTargetId(null);
   setNotice(result.data.metricComparisons.length
    ? "Evaluasi agronomis tersimpan beserta perbandingan metrik kanonis."
    : "Evaluasi agronomis tersimpan. Belum ada metrik numerik sebanding; interpretasi tetap berbasis bukti kualitatif.");
  }catch(e){setError(e instanceof Error?e.message:"Evaluasi hasil perawatan gagal disimpan.");}
  finally{setBusy(false);}
 }

 async function uploadTaskEvidence(task:Task,file:File){
  const allowed=["image/jpeg","image/png","image/webp","image/avif"];
  if(!allowed.includes(file.type)){setError("Format foto harus JPEG, PNG, WebP, atau AVIF.");return;}
  if(file.size<1||file.size>5*1024*1024){setError("Ukuran foto maksimal 5 MiB.");return;}
  setBusy(true);setError("");setNotice("");
  try{
   const intent=await request<Envelope<{assetId:string;uploadUrl:string;uploadMethod:"PUT"}>>(
    `/api/v1/tenants/${tenantId}/care-tasks/${task.id}/media/upload-intents`,
    {method:"POST",body:JSON.stringify({contentType:file.type,sizeBytes:file.size,caption:file.name.slice(0,240)})}
   );
   const uploaded=await fetch(intent.data.uploadUrl,{
    method:intent.data.uploadMethod,
    headers:{"Content-Type":file.type,"x-upsert":"false"},
    body:file
   });
   if(!uploaded.ok)throw new Error(`Unggah foto gagal (HTTP ${uploaded.status}).`);
   await request<Envelope<TaskMedia>>(
    `/api/v1/tenants/${tenantId}/care-tasks/${task.id}/media/${intent.data.assetId}/confirm`,
    {method:"POST"}
   );
   const gallery=await request<Envelope<TaskMedia[]>>(
    `/api/v1/tenants/${tenantId}/care-tasks/${task.id}/media`
   );
   setTaskMedia(current=>({...current,[task.id]:gallery.data}));
   setExpandedTaskId(task.id);
   setNotice("Foto bukti berhasil diunggah dan diverifikasi.");
  }catch(e){setError(e instanceof Error?e.message:"Unggah bukti lapangan gagal.");}
  finally{setBusy(false);}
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
      <div className="operation-task-main"><strong>{task.title}</strong><small>{task.taskType.replaceAll("_"," ")} · {task.priority} · {task.status}</small>{task.dueAt&&<small>Batas: {new Date(task.dueAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>}{task.status==="completed"&&<>{(task.completionChecklist??[]).map(code=><small key={code} className="task-completion-summary">✓ {completionChecks.find(check=>check.value===code)?.label??code}</small>)}{task.completionSummary&&<small className="task-completion-summary">Catatan penyelesaian: {task.completionSummary}</small>}</>}
       <div className="operation-task-actions">
        {canTaskComplete&&task.status==="assigned"&&<button type="button" disabled={busy} onClick={()=>taskAction(task,"start")}>Mulai</button>}
        {canTaskComplete&&task.status==="in_progress"&&<button type="button" disabled={busy} onClick={()=>setCompletionTargetId(completionTargetId===task.id?null:task.id)}>Selesaikan</button>}
        {cycleOpen&&canTaskWrite&&["open","assigned","in_progress"].includes(task.status)&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>{setCancelTargetId(cancelTargetId===task.id?null:task.id);setCancelReason("");}}>Batalkan</button>}
        <button type="button" className="button-quiet" disabled={busy} onClick={()=>toggleTaskActivities(task.id)} >{expandedTaskId===task.id?"Tutup riwayat & bukti":"Riwayat & bukti"}</button>
       </div>
       {completionTargetId===task.id&&<form className="task-cancel-form" onSubmit={e=>{e.preventDefault();const form=e.currentTarget;void completeTask(task,new FormData(form));}}>
        <strong>Konfirmasi pekerjaan lapangan</strong>
        <small className="muted">Centang pemeriksaan yang benar-benar telah dilakukan. Catatan akan tersimpan pada ringkasan penyelesaian tugas.</small>
        {completionChecks.map(check=><label key={check.value}><input type="checkbox" name="completionCheck" value={check.value}/> {check.label}</label>)}
        <label htmlFor={`completion-notes-${task.id}`}>Catatan petugas (opsional)</label>
        <textarea id={`completion-notes-${task.id}`} name="completionNotes" maxLength={3500} placeholder="Contoh: volume air, jumlah tanaman, kondisi sebelum/sesudah, atau kendala lapangan."/>
        <div className="operation-task-actions"><button type="submit" disabled={busy}>Simpan penyelesaian</button><button type="button" className="button-quiet" disabled={busy} onClick={()=>setCompletionTargetId(null)}>Tutup</button></div>
       </form>}
       {cancelTargetId===task.id&&<form className="task-cancel-form" onSubmit={e=>{e.preventDefault();void cancelTask(task);}}>
        <label htmlFor={`cancel-reason-${task.id}`}>Alasan pembatalan (minimal 8 karakter)</label>
        <textarea id={`cancel-reason-${task.id}`} value={cancelReason} onChange={e=>setCancelReason(e.target.value)} minLength={8} maxLength={1000} required placeholder="Jelaskan alasan tugas dibatalkan."/>
        <div className="operation-task-actions"><button type="submit" disabled={busy||cancelReason.trim().length<8}>Konfirmasi pembatalan</button><button type="button" className="button-quiet" disabled={busy} onClick={()=>setCancelTargetId(null)}>Tutup</button></div>
       </form>}
       {expandedTaskId===task.id&&<div className="task-evidence-panel">
        <div className="task-evidence-heading"><strong>Bukti foto lapangan</strong><small className="muted">Foto disimpan secara privat dan hanya ditampilkan melalui tautan sementara.</small></div>
        {canTaskComplete&&<label className="task-evidence-upload">Tambah foto bukti
         <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" disabled={busy} onChange={e=>{const file=e.currentTarget.files?.[0];if(file)void uploadTaskEvidence(task,file);e.currentTarget.value="";}}/>
        </label>}
        {(taskMedia[task.id]??[]).length===0?<small className="muted">Belum ada foto bukti.</small>:<div className="task-evidence-grid">
         {(taskMedia[task.id]??[]).map(media=><figure key={media.id}>
          <a href={media.viewUrl} target="_blank" rel="noreferrer"><img src={media.viewUrl} alt={media.caption??"Bukti pekerjaan lapangan"}/></a>
          <figcaption>{media.caption??"Bukti pekerjaan"} · {new Date(media.uploadedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</figcaption>
         </figure>)}
        </div>}
       </div>}
       {expandedTaskId===task.id&&<div className="task-activity-timeline" aria-live="polite">
        {(taskActivities[task.id]??[]).length===0?<small>Belum ada riwayat aktivitas.</small>:(taskActivities[task.id]??[]).map(activity=><div key={activity.id} className="task-activity-item">
         <strong>{activity.eventType.replaceAll("_"," ")}</strong><small>{activity.fromStatus?activity.fromStatus+" → ":""}{activity.toStatus} · {new Date(activity.createdAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
         {activity.reason&&<small>Alasan: {activity.reason}</small>}
        </div>)}
       </div>}
       {expandedTaskId===task.id&&task.status==="completed"&&task.sourceObservationId&&<div className="care-outcome-panel">
        <div className="task-evidence-heading"><strong>Evaluasi hasil perawatan</strong><small className="muted">Perbandingan observasi awal dan tindak lanjut. Perubahan angka tidak otomatis berarti perbaikan agronomis.</small></div>
        {(outcomeEvaluations[task.id]??[]).length===0?<small className="muted">Belum ada evaluasi agronomis untuk tugas ini.</small>:(outcomeEvaluations[task.id]??[]).map(evaluation=><article key={evaluation.id} className="care-outcome-record">
         <strong>{({favorable:"Menguntungkan",no_material_change:"Tidak ada perubahan bermakna",unfavorable:"Tidak menguntungkan",mixed:"Hasil campuran",inconclusive:"Belum konklusif"} as Record<string,string>)[evaluation.outcome]??evaluation.outcome}</strong>
         <small>{new Date(evaluation.evaluatedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
         <p>{evaluation.summary}</p>
         {evaluation.metricComparisons.map(metric=><small key={metric.metricName}>{metric.metricName}: {metric.baselineValue} → {metric.followupValue} {metric.unit??""} ({metric.change}, Δ {metric.delta}{metric.unit?" "+metric.unit:""})</small>)}
         {evaluation.uncertaintyNotes&&<small className="muted">Batas interpretasi: {evaluation.uncertaintyNotes}</small>}
        </article>)}
        {canOutcomeAssess&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>setOutcomeTargetId(outcomeTargetId===task.id?null:task.id)}>{outcomeTargetId===task.id?"Tutup formulir evaluasi":"Catat evaluasi agronomis"}</button>}
        {outcomeTargetId===task.id&&canOutcomeAssess&&<form className="task-cancel-form" onSubmit={e=>{e.preventDefault();const form=e.currentTarget;void submitOutcomeEvaluation(task,new FormData(form));}}>
         <label htmlFor={"outcome-followup-"+task.id}>Observasi tindak lanjut</label>
         <select id={"outcome-followup-"+task.id} name="followupObservationId" required defaultValue="">
          <option value="">Pilih observasi yang tertaut pada tugas ini</option>
          {(followupObservations[task.id]??[]).map(item=><option key={item.id} value={item.id}>{new Date(item.observedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · {item.summary??"Tanpa catatan"}</option>)}
         </select>
         <label htmlFor={"outcome-result-"+task.id}>Interpretasi agronomis</label>
         <select id={"outcome-result-"+task.id} name="outcome" defaultValue="inconclusive">
          <option value="favorable">Menguntungkan</option><option value="no_material_change">Tidak ada perubahan bermakna</option>
          <option value="unfavorable">Tidak menguntungkan</option><option value="mixed">Hasil campuran</option><option value="inconclusive">Belum konklusif</option>
         </select>
         <label htmlFor={"outcome-summary-"+task.id}>Ringkasan evaluasi</label>
         <textarea id={"outcome-summary-"+task.id} name="outcomeSummary" minLength={3} maxLength={4000} required placeholder="Jelaskan bukti dan pertimbangan agronomis."/>
         <label htmlFor={"outcome-uncertainty-"+task.id}>Ketidakpastian / tindak lanjut (opsional)</label>
         <textarea id={"outcome-uncertainty-"+task.id} name="uncertaintyNotes" maxLength={2000} placeholder="Catat faktor lain, keterbatasan sampel, atau kebutuhan observasi berikutnya."/>
         <div className="operation-task-actions"><button type="submit" disabled={busy||(followupObservations[task.id]??[]).length===0}>Simpan evaluasi</button><small className="muted">{(followupObservations[task.id]??[]).length===0?"Belum ada observasi tindak lanjut yang tertaut.":"Evaluasi disimpan sebagai catatan append-only."}</small></div>
        </form>}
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
      const templateId=String(d.get("templateId")||"");
      await request(`/api/v1/tenants/${tenantId}/care-templates`,{method:"POST",body:JSON.stringify({
       cropId,templateId:templateId||undefined,name:String(d.get("templateName")).trim(),
       description:String(d.get("templateDescription")||"")||undefined,items
      })});
    },"Template jadwal berhasil disimpan dan diterbitkan.")}>
      <label>Terbitkan jadwal perawatan · {careTemplates.length} template tersedia</label>
      <label htmlFor="care-template-revision">Template yang diperbarui (opsional)</label>
      <select id="care-template-revision" name="templateId" defaultValue="">
       <option value="">Buat template baru</option>
       {careTemplates.map(template=><option key={template.id} value={template.id}>{template.name} · versi saat ini v{template.versionNo}</option>)}
      </select>
      <small className="muted">Memilih template akan menerbitkan versi baru. Versi lama dan tugas yang sudah dibuat tetap tersimpan.</small>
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
      <button disabled={busy}>Terbitkan template / versi baru</button>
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
    {harvests.length===0?<p className="muted">Belum ada catatan panen.</p>:<div className="operations-list">{harvests.map(h=><article key={h.id}><strong>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {h.grade??"Tanpa grade"}</strong><small>{new Date(h.harvestedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small></article>)}</div>}
    {harvests.length>0&&<div className="operations-list">{harvests.map(h=>{
      const stocked=stockLots.find(lot=>lot.harvestRecordId===h.id);
      return <article key={h.id} className="operation-row">
       <div><strong>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {h.grade??"Tanpa grade"}</strong>
        {stocked?<small>Stok: {Number(stocked.quantityAvailable).toLocaleString("id-ID")} {stocked.quantityUnit} tersedia · {stocked.status}</small>:<small>Belum diterima sebagai persediaan.</small>}
       </div>
       {["active","harvested"].includes(cycleStatus)&&canStockReceive&&!stocked&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>void receiveHarvestAsStock(h)}>Terima sebagai stok</button>}
      </article>;
    })}</div>}
    {["active","harvested"].includes(cycleStatus)&&canHarvestWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),harvestedAt:new Date(String(d.get("harvestedAt"))).toISOString(),
       quantityGross:Number(d.get("quantityGross")),quantityNet:d.get("quantityNet")?Number(d.get("quantityNet")):undefined,
       quantityUnit:String(d.get("quantityUnit")),grade:String(d.get("grade")||"")||undefined
      })});
    },"Hasil panen berhasil dicatat.")}>
      <label>Catat panen</label><label>Waktu panen</label><input name="harvestedAt" type="datetime-local" required/>
      <div className="operations-fields"><input name="quantityGross" type="number" min="0.000001" step="any" required placeholder="Berat kotor"/><input name="quantityNet" type="number" min="0" step="any" placeholder="Berat bersih"/></div>
      <div className="operations-fields"><input name="quantityUnit" defaultValue="kg" required maxLength={32}/><input name="grade" placeholder="Grade (opsional)" maxLength={80}/></div>
      <button disabled={busy}>Simpan panen</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Persediaan hasil panen <span>{stockLots.length}</span></h4>
    {stockLots.length===0?<p className="muted">Belum ada hasil panen yang diterima sebagai persediaan.</p>:<div className="operations-list">{stockLots.map(lot=><article key={lot.id} className="stock-lot-row">
      <div className="stock-lot-summary">
       <strong>{lot.lotCode??"Lot panen"} · {lot.grade??"Tanpa grade"}</strong>
       <small>{Number(lot.quantityAvailable).toLocaleString("id-ID")} / {Number(lot.quantityReceived).toLocaleString("id-ID")} {lot.quantityUnit} tersedia · {lot.status}</small>
       <small>{lot.saleCount} transaksi penjualan · diterima {new Date(lot.receivedAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
      </div>
      {canLedgerRead&&<button type="button" className="button-quiet" disabled={busy} onClick={()=>void toggleStockSales(lot.id)}>{expandedStockLotId===lot.id?"Tutup riwayat":"Riwayat penjualan"}</button>}
      {expandedStockLotId===lot.id&&<div className="stock-sales-history">
       {(stockSales[lot.id]??[]).length===0?<small className="muted">Belum ada transaksi penjualan.</small>:(stockSales[lot.id]??[]).map(sale=><div key={sale.id} className="stock-sale-row">
        <strong>{Number(sale.quantity).toLocaleString("id-ID")} {lot.quantityUnit} · {sale.currency} {Number(sale.amount).toLocaleString("id-ID")}</strong>
        <small>{sale.buyerName??"Pembeli tidak dicatat"} · {new Date(sale.soldAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
       </div>)}
      </div>}
      {["active","harvested"].includes(cycleStatus)&&canStockSell&&lot.status==="available"&&Number(lot.quantityAvailable)>0&&<form className="operations-form stock-sale-form" onSubmit={e=>submit(e,async d=>{
       const soldAt=new Date(String(d.get("soldAt"))).toISOString();
       await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots/${lot.id}/sales`,{
        method:"POST",body:JSON.stringify({
         clientMutationId:uid(),quantity:Number(d.get("quantity")),unitPrice:Number(d.get("unitPrice")),
         currency:String(d.get("currency")||"IDR"),buyerName:String(d.get("buyerName")||"").trim()||undefined,
         soldAt,notes:String(d.get("notes")||"").trim()||undefined
        })
       });
       if(expandedStockLotId===lot.id){
        const history=await request<Envelope<StockSale[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stock-lots/${lot.id}/sales`);
        setStockSales(current=>({...current,[lot.id]:history.data}));
       }
      },"Penjualan tersimpan. Stok dan pendapatan siklus telah diperbarui secara atomik.")}>
       <label>Catat penjualan stok</label>
       <div className="operations-fields">
        <input name="quantity" type="number" min="0.000001" max={Number(lot.quantityAvailable)} step="any" required placeholder={`Jumlah (${lot.quantityUnit})`}/>
        <input name="unitPrice" type="number" min="0.0001" step="0.0001" required placeholder="Harga per satuan"/>
       </div>
       <div className="operations-fields"><select name="currency" defaultValue="IDR"><option value="IDR">IDR</option><option value="USD">USD</option></select><input name="buyerName" maxLength={180} placeholder="Nama pembeli (opsional)"/></div>
       <label>Tanggal penjualan</label><input name="soldAt" type="datetime-local" required/>
       <textarea name="notes" rows={2} maxLength={2000} placeholder="Catatan penjualan (opsional)"/>
       <button disabled={busy}>Simpan penjualan</button>
      </form>}
     </article>)}</div>}
    {!canStockSell&&<p className="muted">Pencatatan penjualan memerlukan hak akses pembukuan.</p>}
   </section>
   <section className="operations-card farm-input-card">
    <h4>Persediaan sarana produksi <span>{farmInputs.length} jenis</span></h4>
    <p className="muted">Saldo dihitung dari riwayat penerimaan dan pemakaian. Biaya pemakaian masuk ke ekonomi siklus menggunakan harga pokok rata-rata tertimbang.</p>
    {!canLedgerRead?<p className="muted">Data persediaan tidak tersedia untuk peran ini.</p>:farmInputs.length===0?<p className="muted">Belum ada bahan pertanian. Tambahkan katalog bahan terlebih dahulu.</p>:<div className="farm-input-list">
     {farmInputs.map(item=><article key={item.id} className="farm-input-item">
      <div className="farm-input-item-heading">
       <div><strong>{item.name}</strong><small>{item.sku} · {item.category.replaceAll("_"," ")} · {item.currency} {Number(item.defaultUnitCost).toLocaleString("id-ID")}/{item.quantityUnit}</small></div>
       <span className={item.lowStock?"farm-input-low":"farm-input-ok"}>{item.lowStock?"Stok menipis":"Stok aman"}</span>
      </div>
      <div className="farm-input-balance"><strong>{Number(item.quantityOnHand).toLocaleString("id-ID")} {item.quantityUnit}</strong><small>Batas minimum {Number(item.reorderLevel).toLocaleString("id-ID")} {item.quantityUnit}</small></div>
      {canLedgerRead&&<button type="button" className="button-quiet farm-input-history-toggle" disabled={busy} onClick={()=>void toggleFarmInputMovements(item.id)}>{expandedFarmInputId===item.id?"Tutup riwayat stok":"Riwayat pergerakan stok"}</button>}
      {expandedFarmInputId===item.id&&<div className="farm-input-history">
       {(farmInputMovements[item.id]??[]).length===0?<small className="muted">Belum ada pergerakan stok.</small>:(farmInputMovements[item.id]??[]).map(movement=><div key={movement.id} className="farm-input-movement">
        <div><strong>{movement.movementType==="receipt"?"Penerimaan":movement.movementType==="consumption"?"Pemakaian":movement.movementType==="return"?"Pengembalian":"Penyesuaian"}</strong><small>{new Date(movement.occurredAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · {movement.plantingCycleName??"Persediaan umum"}</small></div>
        <strong>{Number(movement.quantityDelta)>0?"+":""}{Number(movement.quantityDelta).toLocaleString("id-ID")} {item.quantityUnit}</strong>
        <small>{movement.currency} {Number(movement.unitCost).toLocaleString("id-ID")}/{item.quantityUnit}{movement.notes?" · "+movement.notes:""}</small>
       </div>)}
      </div>}
      {canLedgerWrite&&<div className="farm-input-actions">
       <form className="operations-form" onSubmit={e=>submit(e,async d=>{
        await request("/api/v1/tenants/"+tenantId+"/farm-inputs/"+item.id+"/receipts",{method:"POST",body:JSON.stringify({
         clientMutationId:uid(),quantity:Number(d.get("quantity")),unitCost:Number(d.get("unitCost")),
         occurredAt:new Date(String(d.get("occurredAt"))).toISOString(),notes:String(d.get("notes")||"").trim()||undefined
        })});
       },"Penerimaan "+item.name+" berhasil dicatat.")}>
        <label>Terima stok</label>
        <div className="operations-fields"><input name="quantity" type="number" min="0.000001" step="any" required placeholder={"Jumlah ("+item.quantityUnit+")"}/><input name="unitCost" type="number" min="0.0001" step="0.0001" required defaultValue={Number(item.defaultUnitCost)} placeholder="Harga pokok per satuan"/></div>
        <input name="occurredAt" type="datetime-local" required aria-label="Tanggal penerimaan stok"/>
        <input name="notes" maxLength={2000} placeholder="Pemasok / nomor nota (opsional)"/>
        <button disabled={busy}>Simpan penerimaan</button>
       </form>
       {cycleOpen&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
        await request("/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/farm-inputs/"+item.id+"/consumptions",{method:"POST",body:JSON.stringify({
         clientMutationId:uid(),quantity:Number(d.get("quantity")),
         occurredAt:new Date(String(d.get("occurredAt"))).toISOString(),
         treatmentRecordId:String(d.get("treatmentRecordId")||"")||undefined,
         notes:String(d.get("notes")||"").trim()||undefined
        })});
       },"Pemakaian "+item.name+" dicatat dan biaya masuk ke ekonomi siklus.")}>
        <label>Pakai pada siklus ini</label>
        <input name="quantity" type="number" min="0.000001" max={Number(item.quantityOnHand)} step="any" required placeholder={"Jumlah ("+item.quantityUnit+")"}/>
        <label>Terkait perlakuan (opsional)</label>
        <select name="treatmentRecordId" defaultValue=""><option value="">Tidak terkait perlakuan tertentu</option>{treatments.map(t=><option key={t.id} value={t.id}>{t.materialName} · {new Date(t.appliedAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</option>)}</select>
        <input name="occurredAt" type="datetime-local" required aria-label="Tanggal pemakaian bahan"/>
        <input name="notes" maxLength={2000} placeholder="Lokasi / petak / catatan pemakaian (opsional)"/>
        <button disabled={busy||Number(item.quantityOnHand)<=0}>Catat pemakaian & biaya</button>
       </form>}
      </div>}
     </article>)}
    </div>}
    {canLedgerWrite&&<form className="operations-form farm-input-create" onSubmit={e=>submit(e,async d=>{
     await request("/api/v1/tenants/"+tenantId+"/farm-inputs",{method:"POST",body:JSON.stringify({
      sku:String(d.get("sku")).trim(),name:String(d.get("name")).trim(),category:String(d.get("category")),
      quantityUnit:String(d.get("quantityUnit")).trim(),defaultUnitCost:Number(d.get("defaultUnitCost")),
      currency:String(d.get("currency")||"IDR"),reorderLevel:Number(d.get("reorderLevel")||0),
      notes:String(d.get("notes")||"").trim()||undefined
     })});
    },"Jenis sarana produksi berhasil ditambahkan.")}>
     <label>Tambah jenis sarana produksi</label>
     <div className="operations-fields"><input name="sku" required minLength={1} maxLength={64} placeholder="Kode / SKU"/><input name="name" required minLength={2} maxLength={180} placeholder="Nama bahan"/></div>
     <div className="operations-fields"><select name="category" defaultValue="fertilizer"><option value="seed">Benih</option><option value="fertilizer">Pupuk</option><option value="soil_amendment">Pembenah tanah</option><option value="pesticide">Pestisida</option><option value="biological_control">Pengendali hayati</option><option value="growing_media">Media tanam</option><option value="irrigation_supply">Perlengkapan irigasi</option><option value="packaging">Kemasan</option><option value="other">Lainnya</option></select><input name="quantityUnit" required maxLength={32} placeholder="Satuan, mis. kg, liter, pack"/></div>
     <div className="operations-fields"><input name="defaultUnitCost" type="number" min="0" step="0.0001" defaultValue="0" required placeholder="Harga pokok awal per satuan"/><input name="reorderLevel" type="number" min="0" step="any" defaultValue="0" required placeholder="Batas stok minimum"/></div>
     <select name="currency" defaultValue="IDR"><option value="IDR">IDR</option><option value="USD">USD</option></select>
     <input name="notes" maxLength={2000} placeholder="Catatan (opsional)"/>
     <button disabled={busy}>Tambah ke katalog</button>
    </form>}
    {!canLedgerWrite&&<p className="muted">Pencatatan persediaan dan pemakaian memerlukan hak akses pembukuan.</p>}
   </section>
   <section className="operations-card">
    <h4>Ekonomi budidaya</h4>
    {!canLedgerRead?<p className="muted">Data ekonomi tidak tersedia untuk peran ini.</p>:economics.length===0?<p className="muted">Belum ada biaya atau pendapatan.</p>:<div className="operations-list">{economics.map(e=><article key={e.currency}><strong>{e.currency} · {Number(e.net).toLocaleString("id-ID")}</strong><small>Biaya {Number(e.totalCost).toLocaleString("id-ID")} · Pendapatan {Number(e.totalRevenue).toLocaleString("id-ID")} · {e.entryCount} transaksi</small></article>)}</div>}
    {cycleOpen&&canLedgerWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const harvestId=String(d.get("harvestRecordId")||"");
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/ledger`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),entryType:String(d.get("entryType")),category:String(d.get("category")).trim(),
       amount:Number(d.get("amount")),currency:String(d.get("currency")||"IDR"),
       occurredAt:new Date(String(d.get("occurredAt"))).toISOString(),
       harvestRecordId:harvestId||undefined
      })});
    },"Transaksi ekonomi berhasil dicatat.")}>
      <label>Catat biaya / pendapatan</label><div className="operations-fields"><select name="entryType"><option value="cost">Biaya</option><option value="revenue">Pendapatan</option></select><select name="currency"><option>IDR</option><option>USD</option></select></div>
      <input name="category" required minLength={2} maxLength={80} placeholder="Kategori transaksi"/>
      <input name="amount" type="number" min="0.01" step="0.01" required placeholder="Nominal"/>
      <label>Tanggal transaksi</label><input name="occurredAt" type="datetime-local" required/>
      <label>Panen sumber pendapatan (opsional)</label><select name="harvestRecordId"><option value="">Tidak terkait langsung</option>{harvests.map(h=><option key={h.id} value={h.id}>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {new Date(h.harvestedAt).toLocaleDateString("id-ID")}</option>)}</select>
      <button disabled={busy}>Simpan transaksi</button>
    </form>}
   </section>
  </div>
  <p className="operations-footnote">Catatan ini disimpan langsung ke server dengan idempotency key. Dukungan offline untuk transaksi operasional akan ditambahkan setelah kontrak outbox operasi dan rekonsiliasi konflik selesai diuji.</p>
 </section>;
}
