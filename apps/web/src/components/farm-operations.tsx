"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;replayed?:boolean;error?:{message?:string}};
type Task={id:string;title:string;taskType:string;status:string;priority:string;scheduledFor?:string|null;dueAt?:string|null;assignedMembershipId?:string|null};
type TaskActivity={id:string;eventType:string;fromStatus?:string|null;toStatus:string;reason?:string|null;actorMembershipId:string;createdAt:string};
type Treatment={id:string;materialName:string;treatmentClass:string;appliedAt:string;activeIngredient?:string|null;doseValue?:string|number|null;doseUnit?:string|null;applicationMethod?:string|null;safetyIntervalHours?:number|null;reentryIntervalHours?:number|null;withholdingUntil?:string|null;notes?:string|null;careTaskId?:string|null};
type Harvest={id:string;harvestedAt:string;quantityGross:string|number;quantityNet?:string|number|null;rejectedQuantity?:string|number|null;quantityUnit:string;grade?:string|null;qualityNotes?:string|null;destination?:string|null};
type Economy={currency:string;totalCost:string|number;totalRevenue:string|number;net:string;entryCount:number};
type LedgerEntry={id:string;entryType:"cost"|"revenue";category:string;description?:string|null;amount:string|number;currency:string;occurredAt:string;harvestRecordId?:string|null;careTaskId?:string|null;treatmentRecordId?:string|null};
const uid=()=>crypto.randomUUID();

function csvCell(value:unknown):string {
 const text=String(value??"");
 const first=text.charCodeAt(0);
 const safe=[61,43,45,64,9,13].includes(first)?"'"+text:text;
 return `"${safe.replaceAll('"','""')}"`;
}

function normalizedAreaHectares(value:number|undefined|null,unit:string|undefined|null):number|null {
 if(value===undefined||value===null||!Number.isFinite(value)||value<=0||!unit)return null;
 if(unit==="ha")return value;
 if(unit==="m2")return value/10000;
 if(unit==="acre")return value*0.40468564224;
 return null;
}
function normalizedMassKg(value:number,unit:string):number|null {
 const key=unit.trim().toLowerCase().replaceAll(".","").replaceAll(" ","").replaceAll("\t","");
 if(["kg","kilogram","kilograms"].includes(key))return value;
 if(["g","gram","grams"].includes(key))return value/1000;
 if(["t","ton","tonne","tonnes","metricton"].includes(key))return value*1000;
 return null;
}
export function FarmOperations({tenantId,cycleId,cycleStatus,role,plotAreaValue,plotAreaUnit}:{tenantId:string;cycleId:string;cycleStatus:string;role:string;plotAreaValue?:number|null;plotAreaUnit?:string|null}){
 const [tasks,setTasks]=useState<Task[]>([]);
 const [treatments,setTreatments]=useState<Treatment[]>([]);
 const [harvests,setHarvests]=useState<Harvest[]>([]);
 const [economics,setEconomics]=useState<Economy[]>([]);
 const [ledgerEntries,setLedgerEntries]=useState<LedgerEntry[]>([]);
 const [ledgerTypeFilter,setLedgerTypeFilter]=useState<"all"|"cost"|"revenue">("all");
 const [ledgerSearch,setLedgerSearch]=useState("");
 const [treatmentClassFilter,setTreatmentClassFilter]=useState("all");
 const [treatmentSearch,setTreatmentSearch]=useState("");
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
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [taskTemplate,setTaskTemplate]=useState("");
 const [taskTitle,setTaskTitle]=useState("");
 const [taskType,setTaskType]=useState("watering");
 const [taskDescription,setTaskDescription]=useState("");
 const [calendarWeekOffset,setCalendarWeekOffset]=useState(0);
 const [taskStatusFilter,setTaskStatusFilter]=useState<"all"|"open"|"assigned"|"in_progress"|"completed"|"cancelled">("all");
 const taskTemplates=[
  {id:"field-scouting",label:"Pengamatan kondisi tanaman",type:"scouting",title:"Pengamatan kondisi tanaman",description:"Catat kondisi daun, batang, pertumbuhan, kelembapan media, dan temuan lapangan. Lampirkan observasi aktual."},
  {id:"watering-check",label:"Pemeriksaan kebutuhan air",type:"watering",title:"Pemeriksaan kebutuhan air",description:"Periksa kondisi media dan kebutuhan air tanaman. Catat kondisi aktual sebelum melakukan penyiraman."},
  {id:"weed-control",label:"Pemeriksaan gulma",type:"weeding",title:"Pemeriksaan dan penyiangan gulma",description:"Identifikasi gulma di area tanam, catat lokasi dan tindakan penyiangan yang dilakukan."},
  {id:"pest-monitoring",label:"Pemantauan hama",type:"pest_control",title:"Pemantauan hama tanaman",description:"Amati keberadaan organisme pengganggu, catat gejala, lokasi, tingkat temuan, dan bukti foto bila tersedia."},
  {id:"disease-monitoring",label:"Pemantauan gejala penyakit",type:"disease_control",title:"Pemantauan gejala penyakit",description:"Catat gejala yang terlihat, bagian tanaman terdampak, sebaran, dan bukti lapangan. Diagnosis perlu verifikasi."},
  {id:"nutrition-review",label:"Evaluasi kebutuhan nutrisi",type:"fertilizing",title:"Evaluasi kebutuhan nutrisi tanaman",description:"Tinjau catatan pemupukan, kondisi tanaman, dan hasil pengamatan sebelum menetapkan perlakuan."},
  {id:"pruning",label:"Pemeriksaan pemangkasan",type:"pruning",title:"Pemeriksaan kebutuhan pemangkasan",description:"Periksa bagian tanaman yang perlu dirapikan dan catat tindakan yang benar-benar dilakukan."},
  {id:"harvest-readiness",label:"Pemeriksaan kesiapan panen",type:"harvest",title:"Pemeriksaan kesiapan panen",description:"Periksa indikator kematangan sesuai komoditas dan catat hasil pemeriksaan sebelum panen."}
 ];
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
   canLedgerRead?request<Envelope<LedgerEntry[]>>(`${base}/ledger`):Promise.resolve({data:[]} as Envelope<LedgerEntry[]>)
  ]);
  if(results[0].status==="fulfilled")setTasks(results[0].value.data);
  if(results[1].status==="fulfilled")setTreatments(results[1].value.data);
  if(results[2].status==="fulfilled")setHarvests(results[2].value.data);
  if(results[3].status==="fulfilled")setEconomics(results[3].value.data);
  if(results[4].status==="fulfilled")setLedgerEntries(results[4].value.data);
  if(results.some(result=>result.status==="rejected"))setError("Sebagian data operasional tidak dapat dimuat dengan hak akses peran ini.");
 },[tenantId,cycleId,request,canLedgerRead]);
 useEffect(()=>{let active=true;refresh().catch(e=>{if(active)setError(e instanceof Error?e.message:"Gagal memuat operasional siklus.");});return()=>{active=false;};},[refresh]);
 async function submit(event:FormEvent<HTMLFormElement>,action:(data:FormData)=>Promise<void>,message:string){
  event.preventDefault();const form=event.currentTarget;setBusy(true);setError("");setNotice("");
  try{await action(new FormData(form));form.reset();await refresh();setNotice(message);}
  catch(e){setError(e instanceof Error?e.message:"Operasi gagal.");}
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
 const scheduledTasks=[...tasks].filter(task=>task.scheduledFor||task.dueAt).sort((a,b)=>Date.parse(a.scheduledFor??a.dueAt??"")-Date.parse(b.scheduledFor??b.dueAt??""));
 const overdueTasks=scheduledTasks.filter(task=>!["completed","cancelled"].includes(task.status)&&Date.parse(task.dueAt??task.scheduledFor??"")<Date.now());
 const upcomingTasks=scheduledTasks.filter(task=>!["completed","cancelled"].includes(task.status)&&Date.parse(task.scheduledFor??task.dueAt??"")>=Date.now());
 const visibleTasks=tasks.filter(task=>taskStatusFilter==="all"||task.status===taskStatusFilter);
 const calendarWeekStart=(()=>{
  const date=new Date();date.setHours(0,0,0,0);
  date.setDate(date.getDate()-((date.getDay()+6)%7)+(calendarWeekOffset*7));
  return date;
 })();
 const calendarDays=Array.from({length:7},(_,index)=>{
  const date=new Date(calendarWeekStart);date.setDate(date.getDate()+index);
  const key=date.toLocaleDateString("en-CA");
  const dayTasks=tasks.filter(task=>{
   const value=task.scheduledFor??task.dueAt;
   return value&&new Date(value).toLocaleDateString("en-CA")===key;
  }).sort((a,b)=>Date.parse(a.scheduledFor??a.dueAt??"")-Date.parse(b.scheduledFor??b.dueAt??""));
  return {date,key,tasks:dayTasks};
 });
 const calendarWeekEnd=new Date(calendarWeekStart);calendarWeekEnd.setDate(calendarWeekEnd.getDate()+6);
 const calendarWeekLabel=calendarWeekStart.toLocaleDateString("id-ID",{day:"numeric",month:"short"})+" – "+calendarWeekEnd.toLocaleDateString("id-ID",{day:"numeric",month:"long",year:"numeric"});

 const areaHa=normalizedAreaHectares(plotAreaValue,plotAreaUnit);
 const harvestMassKg=(()=>{
  let total=0;
  for(const item of harvests){
   const gross=Number(item.quantityGross);
   const rejected=Number(item.rejectedQuantity??0);
   const net=item.quantityNet!==undefined&&item.quantityNet!==null?Number(item.quantityNet):Math.max(0,gross-rejected);
   if(!Number.isFinite(net)||net<0)return null;
   const kg=normalizedMassKg(net,item.quantityUnit);
   if(kg===null)return null;
   total+=kg;
  }
  return total;
 })();
 const productivityKgHa=areaHa&&harvestMassKg!==null?harvestMassKg/areaHa:null;
 const filteredLedgerEntries=ledgerEntries.filter(entry=>(ledgerTypeFilter==="all"||entry.entryType===ledgerTypeFilter)&&(!ledgerSearch.trim()||`${entry.category} ${entry.description??""}`.toLocaleLowerCase("id-ID").includes(ledgerSearch.trim().toLocaleLowerCase("id-ID"))));
 function exportLedgerCsv(){
  const columns=["Tanggal","Jenis","Kategori","Deskripsi","Nominal","Mata Uang","ID Panen","ID Tugas","ID Perlakuan"];
  const rows=filteredLedgerEntries.map(entry=>[
   new Date(entry.occurredAt).toISOString(),entry.entryType,entry.category,entry.description??"",
   entry.amount,entry.currency,entry.harvestRecordId??"",entry.careTaskId??"",entry.treatmentRecordId??""
  ]);
  const csv="\uFEFF"+[columns,...rows].map(row=>row.map(csvCell).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const anchor=document.createElement("a");
  anchor.href=url;
  anchor.download="tsrfarm-buku-kas-siklus.csv";
  anchor.click();
  URL.revokeObjectURL(url);
 }
 function exportCycleReportCsv(){
  const columns=["Bagian","Tanggal","Nama / Kategori","Status / Jenis","Kuantitas / Nominal","Satuan / Mata Uang","Keterangan"];
  const rows:Array<unknown[]>=[
   ["Ringkasan","","Siklus",cycleStatus,"","","ID siklus: "+cycleId],
   ["Produktivitas","","Luas plot","","",plotAreaUnit??"","Nilai: "+(plotAreaValue??"belum dicatat")],
   ["Produktivitas","","Hasil panen bersih ekuivalen","","",harvestMassKg===null?"tidak tersedia":"kg",harvestMassKg===null?"Periksa satuan panen":"Nilai ternormalisasi"],
   ["Produktivitas","","Produktivitas","","",productivityKgHa===null?"tidak tersedia":"kg/ha",productivityKgHa===null?"Luas atau satuan belum tervalidasi":"Perhitungan berdasarkan data tercatat"]
  ];
  for(const task of tasks)rows.push(["Tugas",task.dueAt??"",task.title,task.status,"","","Prioritas: "+task.priority]);
  for(const treatment of treatments)rows.push(["Perlakuan",treatment.appliedAt,treatment.materialName,treatment.treatmentClass,"","",""]);
  for(const harvest of harvests)rows.push(["Panen",harvest.harvestedAt,"Hasil panen",harvest.grade??"",harvest.quantityNet??harvest.quantityGross,harvest.quantityUnit,"Kotor: "+harvest.quantityGross+"; ditolak: "+(harvest.rejectedQuantity??0)+"; tujuan: "+(harvest.destination??"")]);
  for(const entry of ledgerEntries)rows.push(["Ekonomi",entry.occurredAt,entry.category,entry.entryType,entry.amount,entry.currency,entry.description??""]);
  const csv="\uFEFF"+[columns,...rows].map(row=>row.map(csvCell).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const anchor=document.createElement("a");
  anchor.href=url;
  anchor.download="tsrfarm-laporan-siklus.csv";
  anchor.click();
  URL.revokeObjectURL(url);
 }
 const harvestSummaryByUnit=Object.values(harvests.reduce<Record<string,{gross:number;net:number;rejected:number;unit:string}>>((summary,item)=>{
  const unit=item.quantityUnit.trim();
  const gross=Number(item.quantityGross)||0;
  const rejected=Number(item.rejectedQuantity)||0;
  const net=item.quantityNet!==undefined&&item.quantityNet!==null?Number(item.quantityNet):Math.max(0,gross-rejected);
  const bucket=summary[unit]??{gross:0,net:0,rejected:0,unit};
  bucket.gross+=gross;
  bucket.net+=Number.isFinite(net)?net:0;
  bucket.rejected+=rejected;
  summary[unit]=bucket;
  return summary;
 },{}));
 return <section className="operations-panel" aria-labelledby="operations-heading">
  <div className="operations-heading"><div><p className="eyebrow">SIKLUS OPERASIONAL</p><h3 id="operations-heading">Perawatan, perlakuan, panen & ekonomi</h3><p className="muted">Catat pekerjaan dan hasil aktual. Sistem tidak menerbitkan resep agronomi otomatis.</p></div>
   <div className="operation-task-actions"><button type="button" className="button-quiet" disabled={busy} onClick={exportCycleReportCsv}>Ekspor laporan siklus</button><button type="button" className="button-quiet" disabled={busy} onClick={()=>refresh().catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang."))}>Muat ulang</button></div>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
  <div className="farm-metrics operations-summary">
   <article><span>Total panen bersih per satuan</span><strong>{harvestSummaryByUnit.length?harvestSummaryByUnit.map(item=>item.net.toLocaleString("id-ID")+" "+item.unit).join(" · "):"—"}</strong></article>
   <article><span>Hasil ditolak per satuan</span><strong>{harvestSummaryByUnit.length?harvestSummaryByUnit.map(item=>item.rejected.toLocaleString("id-ID")+" "+item.unit).join(" · "):"—"}</strong></article>
   <article><span>Biaya tercatat</span><strong>{economics.map(item=>item.currency+" "+Number(item.totalCost).toLocaleString("id-ID")).join(" · ")||"—"}</strong></article>
   <article><span>Pendapatan tercatat</span><strong>{economics.map(item=>item.currency+" "+Number(item.totalRevenue).toLocaleString("id-ID")).join(" · ")||"—"}</strong></article>
  </div>
  <div className="operations-grid">
   <section className="operations-card productivity-summary">
    <h4>Produktivitas siklus</h4>
    <div className="operations-list">
     <article><strong>{plotAreaValue&&plotAreaUnit?String(plotAreaValue)+" "+plotAreaUnit:"Luas plot belum dicatat"}</strong><small>Luas petak terpilih</small></article>
     <article><strong>{harvestMassKg===null?"Satuan belum didukung":harvestMassKg.toLocaleString("id-ID",{maximumFractionDigits:2})+" kg"}</strong><small>Hasil panen bersih ekuivalen; unit gram, kilogram, dan ton metrik</small></article>
     <article><strong>{productivityKgHa===null?"Belum dapat dihitung":productivityKgHa.toLocaleString("id-ID",{maximumFractionDigits:2})+" kg/ha"}</strong><small>Produktivitas berdasarkan luas dan satuan yang tervalidasi</small></article>
    </div>
    {harvests.length>0&&(areaHa===null||harvestMassKg===null)&&<p className="muted">Produktivitas kg/ha tidak ditampilkan karena luas plot atau satuan salah satu catatan panen belum dapat dinormalisasi.</p>}
   </section>
   <section className="operations-card cultivation-calendar">
    <div className="farm-section-heading"><div><h4>Kalender aktivitas budidaya</h4><p className="muted">Jadwal kegiatan dan tenggat tugas dalam siklus tanam ini.</p></div><span className="state-pill">{upcomingTasks.length} mendatang</span></div>
    <div className="calendar-week-toolbar"><button type="button" className="button-quiet" onClick={()=>setCalendarWeekOffset(value=>value-1)}>‹ Minggu lalu</button><strong>{calendarWeekLabel}</strong><button type="button" className="button-quiet" onClick={()=>setCalendarWeekOffset(value=>value+1)}>Minggu berikutnya ›</button><button type="button" className="button-quiet" onClick={()=>setCalendarWeekOffset(0)}>Hari ini</button></div>
    <div className="calendar-week-grid">{calendarDays.map(day=><section key={day.key} className={day.date.toDateString()===new Date().toDateString()?"calendar-day calendar-day-today":"calendar-day"}><header><strong>{day.date.toLocaleDateString("id-ID",{weekday:"short"})}</strong><span>{day.date.toLocaleDateString("id-ID",{day:"2-digit",month:"short"})}</span></header>{day.tasks.length===0?<p className="calendar-empty">—</p>:day.tasks.map(task=><article key={task.id}><strong>{task.title}</strong><small>{task.taskType.replaceAll("_"," ")} · {task.status}</small></article>)}</section>)}</div>
    <div className="calendar-summary"><article><strong>{overdueTasks.length}</strong><small>Terlambat</small></article><article><strong>{upcomingTasks.length}</strong><small>Akan datang</small></article><article><strong>{tasks.filter(task=>task.status==="completed").length}</strong><small>Selesai</small></article></div>
    {overdueTasks.length>0&&<div className="calendar-group calendar-overdue"><h5>Perlu ditindaklanjuti</h5>{overdueTasks.map(task=><article key={task.id}><span className="calendar-date">{new Date(task.dueAt??task.scheduledFor!).toLocaleDateString("id-ID",{day:"2-digit",month:"short",timeZone:"Asia/Jakarta"})}</span><div><strong>{task.title}</strong><small>{task.taskType.replaceAll("_"," ")} · Tenggat terlewati</small></div><span className="state-pill state-cancelled">Terlambat</span></article>)}</div>}
    <div className="calendar-group"><h5>Agenda berikutnya</h5>{upcomingTasks.length===0?<p className="muted">Belum ada aktivitas terjadwal. Tambahkan tugas perawatan dengan tanggal pelaksanaan.</p>:upcomingTasks.slice(0,8).map(task=><article key={task.id}><span className="calendar-date">{new Date(task.scheduledFor??task.dueAt!).toLocaleDateString("id-ID",{day:"2-digit",month:"short",timeZone:"Asia/Jakarta"})}</span><div><strong>{task.title}</strong><small>{task.taskType.replaceAll("_"," ")} · {task.priority} · {task.status}</small></div>{task.dueAt&&<span className="calendar-deadline">Batas {new Date(task.dueAt).toLocaleDateString("id-ID",{day:"2-digit",month:"short",timeZone:"Asia/Jakarta"})}</span>}</article>)}</div>
   </section>
   <section className="operations-card">
    <h4>Tugas perawatan <span>{tasks.length}</span></h4>
    <div className="task-filter-bar" aria-label="Filter status tugas">{([{value:"all",label:"Semua"},{value:"open",label:"Terbuka"},{value:"assigned",label:"Ditugaskan"},{value:"in_progress",label:"Dikerjakan"},{value:"completed",label:"Selesai"},{value:"cancelled",label:"Dibatalkan"}] as const).map(option=><button key={option.value} type="button" className={taskStatusFilter===option.value?"task-filter-active":"button-quiet"} onClick={()=>setTaskStatusFilter(option.value)}>{option.label} ({option.value==="all"?tasks.length:tasks.filter(task=>task.status===option.value).length})</button>)}</div>
    {tasks.length===0?<p className="muted">Belum ada tugas pada siklus ini.</p>:visibleTasks.length===0?<p className="muted">Tidak ada tugas dengan status tersebut.</p>:<div className="operations-list">{visibleTasks.map(task=><article key={task.id} className="operation-row operation-task">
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
    {cycleOpen&&canTaskWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),taskType:String(d.get("taskType")),title:String(d.get("title")).trim(),description:String(d.get("description")||"").trim()||undefined,
       priority:String(d.get("priority")),scheduledFor:d.get("scheduledFor")?new Date(String(d.get("scheduledFor"))).toISOString():undefined,dueAt:d.get("dueAt")?new Date(String(d.get("dueAt"))).toISOString():undefined,
       assignedMembershipId:String(d.get("assignedMembershipId")||"")||undefined
      })});
    },"Tugas perawatan berhasil dibuat.")}>
      <label>Tambah tugas perawatan</label>
      <label>Gunakan template aktivitas</label><select value={taskTemplate} onChange={e=>{const value=e.target.value;setTaskTemplate(value);const selected=taskTemplates.find(item=>item.id===value);if(selected){setTaskTitle(selected.title);setTaskType(selected.type);setTaskDescription(selected.description);}}}><option value="">Buat tugas kosong</option>{taskTemplates.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select>
      <label>Nama aktivitas</label><input name="title" value={taskTitle} onChange={e=>setTaskTitle(e.target.value)} required minLength={2} maxLength={180} placeholder="Contoh: Pengamatan kondisi tanaman"/>
      <label>Jenis aktivitas</label><div className="operations-fields"><select name="taskType" value={taskType} onChange={e=>setTaskType(e.target.value)}><option value="watering">Penyiraman</option><option value="fertilizing">Pemupukan</option><option value="pruning">Pemangkasan</option><option value="weeding">Penyiangan</option><option value="scouting">Pengamatan</option><option value="pest_control">Pengendalian hama</option><option value="disease_control">Pengendalian penyakit</option><option value="harvest">Panen</option><option value="other">Lainnya</option></select><select name="priority"><option value="normal">Normal</option><option value="low">Rendah</option><option value="high">Tinggi</option><option value="urgent">Mendesak</option></select></div>
      <label>Petunjuk / catatan aktivitas</label><textarea name="description" value={taskDescription} onChange={e=>setTaskDescription(e.target.value)} rows={3} maxLength={4000} placeholder="Catatan pelaksanaan dan hal yang perlu diamati."/>
      <label>Ditugaskan ke membership ID (opsional)</label><input name="assignedMembershipId" placeholder="UUID keanggotaan tenant"/>
      <label>Jadwal pelaksanaan</label><input name="scheduledFor" type="datetime-local"/><label>Batas waktu (opsional)</label><input name="dueAt" type="datetime-local"/>
      <button disabled={busy}>Simpan tugas</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Perlakuan tercatat <span>{treatments.length}</span></h4>
    <div className="treatment-filter-bar"><input aria-label="Cari perlakuan" value={treatmentSearch} onChange={e=>setTreatmentSearch(e.target.value)} placeholder="Cari bahan atau bahan aktif…"/><select aria-label="Filter kelas perlakuan" value={treatmentClassFilter} onChange={e=>setTreatmentClassFilter(e.target.value)}><option value="all">Semua kelas</option><option value="nutrient">Nutrisi</option><option value="irrigation">Irigasi</option><option value="biological">Biologis</option><option value="mechanical">Mekanis</option><option value="chemical">Kimia</option><option value="cultural">Kultur teknis</option><option value="other">Lainnya</option></select></div>
    {treatments.length===0?<p className="muted">Belum ada perlakuan.</p>:<div className="operations-list">{treatments.filter(t=>(treatmentClassFilter==="all"||t.treatmentClass===treatmentClassFilter)&&(!treatmentSearch.trim()||`${t.materialName} ${t.activeIngredient??""} ${t.notes??""}`.toLocaleLowerCase("id-ID").includes(treatmentSearch.trim().toLocaleLowerCase("id-ID")))).map(t=><article key={t.id}><strong>{t.materialName}</strong><small>{t.treatmentClass} · {new Date(t.appliedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>{t.activeIngredient&&<small>Bahan aktif: {t.activeIngredient}</small>}{t.doseValue!==null&&t.doseValue!==undefined&&<small>Dosis: {t.doseValue} {t.doseUnit??""}</small>}{t.applicationMethod&&<small>Metode: {t.applicationMethod}</small>}{(t.safetyIntervalHours!==null&&t.safetyIntervalHours!==undefined)&&<small>Interval keamanan: {t.safetyIntervalHours} jam</small>}{(t.reentryIntervalHours!==null&&t.reentryIntervalHours!==undefined)&&<small>Interval masuk kembali: {t.reentryIntervalHours} jam</small>}{t.withholdingUntil&&<small>Masa tunggu sampai: {new Date(t.withholdingUntil).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>}{t.notes&&<p>{t.notes}</p>}</article>)}</div>}
    {cycleOpen&&canTreatmentWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/treatments`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),careTaskId:String(d.get("careTaskId")||"")||undefined,treatmentClass:String(d.get("treatmentClass")),materialName:String(d.get("materialName")).trim(),
       activeIngredient:String(d.get("activeIngredient")||"").trim()||undefined,
       appliedAt:new Date(String(d.get("appliedAt"))).toISOString(),doseValue:d.get("doseValue")?Number(d.get("doseValue")):undefined,
       doseUnit:String(d.get("doseUnit")||"")||undefined,applicationMethod:String(d.get("applicationMethod")||"").trim()||undefined,
       safetyIntervalHours:d.get("safetyIntervalHours")?Number(d.get("safetyIntervalHours")):undefined,
       reentryIntervalHours:d.get("reentryIntervalHours")?Number(d.get("reentryIntervalHours")):undefined,
       withholdingUntil:d.get("withholdingUntil")?new Date(String(d.get("withholdingUntil"))).toISOString():undefined,
       notes:String(d.get("notes")||"")||undefined
      })});
    },"Perlakuan berhasil dicatat.")}>
      <label>Catat perlakuan aktual</label><select name="treatmentClass"><option value="nutrient">Nutrisi</option><option value="irrigation">Irigasi</option><option value="biological">Biologis</option><option value="mechanical">Mekanis</option><option value="chemical">Kimia</option><option value="cultural">Kultur teknis</option><option value="other">Lainnya</option></select>
      <input name="materialName" required maxLength={180} placeholder="Nama bahan / produk"/>
      <input name="activeIngredient" maxLength={180} placeholder="Bahan aktif (opsional)"/>
      <label>Terkait tugas perawatan</label><select name="careTaskId" defaultValue=""><option value="">Tidak terkait tugas tertentu</option>{tasks.filter(task=>task.status!=="cancelled").map(task=><option key={task.id} value={task.id}>{task.title}</option>)}</select>
      <div className="operations-fields"><input name="doseValue" type="number" min="0.000001" step="any" placeholder="Dosis"/><input name="doseUnit" maxLength={40} placeholder="Satuan"/></div>
      <input name="applicationMethod" maxLength={120} placeholder="Metode aplikasi (opsional)"/>
      <label>Waktu aplikasi</label><input name="appliedAt" type="datetime-local" required/>
      <div className="operations-fields"><label>Interval keamanan (jam)<input name="safetyIntervalHours" type="number" min="0" max="8760" step="1"/></label><label>Interval masuk kembali (jam)<input name="reentryIntervalHours" type="number" min="0" max="8760" step="1"/></label></div>
      <label>Masa tunggu sampai (opsional)</label><input name="withholdingUntil" type="datetime-local"/>
      <textarea name="notes" rows={2} maxLength={4000} placeholder="Catatan pelaksanaan dan bukti pendukung"/>
      <button disabled={busy}>Simpan perlakuan</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Hasil panen <span>{harvests.length}</span></h4>
    {harvests.length===0?<p className="muted">Belum ada catatan panen.</p>:<div className="operations-list">{harvests.map(h=><article key={h.id}><strong>{h.quantityNet??h.quantityGross} {h.quantityUnit} · {h.grade??"Tanpa grade"}</strong><small>Kotor {h.quantityGross} {h.quantityUnit} · Ditolak {h.rejectedQuantity??0} {h.quantityUnit} · {new Date(h.harvestedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>{h.destination&&<small>Tujuan: {h.destination}</small>}{h.qualityNotes&&<small>Kualitas: {h.qualityNotes}</small>}</article>)}</div>}
    {["active","harvested"].includes(cycleStatus)&&canHarvestWrite&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/harvests`,{method:"POST",body:JSON.stringify({
       clientMutationId:uid(),harvestedAt:new Date(String(d.get("harvestedAt"))).toISOString(),
       quantityGross:Number(d.get("quantityGross")),quantityNet:d.get("quantityNet")?Number(d.get("quantityNet")):undefined,
       rejectedQuantity:d.get("rejectedQuantity")?Number(d.get("rejectedQuantity")):undefined,
       quantityUnit:String(d.get("quantityUnit")),grade:String(d.get("grade")||"")||undefined,
       qualityNotes:String(d.get("qualityNotes")||"")||undefined,destination:String(d.get("destination")||"")||undefined
      })});
    },"Hasil panen berhasil dicatat.")}>
      <label>Catat panen</label><label>Waktu panen</label><input name="harvestedAt" type="datetime-local" required/>
      <div className="operations-fields"><input name="quantityGross" type="number" min="0.000001" step="any" required placeholder="Berat kotor"/><input name="quantityNet" type="number" min="0" step="any" placeholder="Berat bersih"/></div>
      <div className="operations-fields"><input name="quantityUnit" defaultValue="kg" required maxLength={32}/><input name="grade" placeholder="Grade (opsional)" maxLength={80}/></div>
      <div className="operations-fields"><input name="rejectedQuantity" type="number" min="0" step="any" placeholder="Hasil ditolak"/><input name="destination" maxLength={160} placeholder="Tujuan hasil panen"/></div>
      <textarea name="qualityNotes" rows={2} maxLength={4000} placeholder="Catatan kualitas, sortasi, dan kondisi hasil panen"/>
      <button disabled={busy}>Simpan panen</button>
    </form>}
   </section>
   <section className="operations-card">
    <h4>Ekonomi budidaya</h4>
    {!canLedgerRead?<p className="muted">Data ekonomi tidak tersedia untuk peran ini.</p>:economics.length===0?<p className="muted">Belum ada biaya atau pendapatan.</p>:<div className="operations-list">{economics.map(e=><article key={e.currency}><strong>{e.currency} · {Number(e.net).toLocaleString("id-ID")}</strong><small>Biaya {Number(e.totalCost).toLocaleString("id-ID")} · Pendapatan {Number(e.totalRevenue).toLocaleString("id-ID")} · {e.entryCount} transaksi</small></article>)}</div>}
    {canLedgerRead&&<div className="operations-list ledger-entry-list"><div className="farm-section-heading"><h5>Rincian buku kas ({filteredLedgerEntries.length} dari {ledgerEntries.length})</h5><button type="button" className="button-quiet" onClick={exportLedgerCsv} disabled={filteredLedgerEntries.length===0}>Ekspor CSV</button></div><div className="operations-fields"><select aria-label="Filter jenis transaksi" value={ledgerTypeFilter} onChange={e=>setLedgerTypeFilter(e.target.value as "all"|"cost"|"revenue")}><option value="all">Semua transaksi</option><option value="cost">Biaya</option><option value="revenue">Pendapatan</option></select><input aria-label="Cari kategori transaksi" value={ledgerSearch} onChange={e=>setLedgerSearch(e.target.value)} placeholder="Cari kategori atau deskripsi"/></div>{ledgerEntries.length===0?<p className="muted">Belum ada transaksi rinci.</p>:filteredLedgerEntries.length===0?<p className="muted">Tidak ada transaksi yang sesuai filter.</p>:filteredLedgerEntries.map(entry=><article key={entry.id}><strong>{entry.entryType==="cost"?"Biaya":"Pendapatan"} · {entry.currency} {Number(entry.amount).toLocaleString("id-ID")}</strong><small>{entry.category} · {new Date(entry.occurredAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</small>{entry.description&&<small>{entry.description}</small>}{entry.harvestRecordId&&<small>Terhubung ke catatan panen</small>}{entry.careTaskId&&<small>Terhubung ke tugas perawatan</small>}{entry.treatmentRecordId&&<small>Terhubung ke perlakuan</small>}</article>)}</div>}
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
