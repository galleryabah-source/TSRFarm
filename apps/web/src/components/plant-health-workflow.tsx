"use client";

import { useCallback,useEffect,useState,type FormEvent } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Observation={id:string;observedAt:string;summary?:string|null};
type HealthCase={id:string;status:string;severity:string;symptom_summary:string;symptom_details?:string|null;first_observed_at:string;resolution_summary?:string|null;source_observation_id?:string|null};
type Assessment={id:string;assessment_kind:string;diagnosis_method:string;candidate_causes:Array<{category:string;label:string;confidence?:number;evidence?:string}>;evidence_summary:string;confidence?:number|null;created_at:string};
type CareTask={id:string;title:string;description?:string|null;taskType:string;status:string;priority:string;scheduledFor?:string|null;dueAt?:string|null;sourceObservationId?:string|null;plantHealthCaseId?:string|null};
type Treatment={id:string;treatmentClass:string;materialName:string;activeIngredient?:string|null;appliedAt:string;careTaskId?:string|null;plantHealthCaseId?:string|null;withholdingUntil?:string|null;notes?:string|null;evidence?:Record<string,unknown>};
type Followup={id:string;plantHealthCaseId:string;observationId:string;observedAt:string;observationSummary?:string|null;treatmentRecordId?:string|null;treatmentMaterial?:string|null;treatmentAppliedAt?:string|null;outcome:string;severityAfter:string;symptomSummary:string;notes?:string|null;createdAt:string};
type Envelope<T>={data:T;error?:{message?:string}};
const labels:Record<string,string>={open:"Baru",triaged:"Ditinjau",awaiting_evidence:"Menunggu bukti",monitoring:"Dipantau",resolved:"Selesai",dismissed:"Ditutup"};
const severityLabels:Record<string,string>={low:"Rendah",moderate:"Sedang",high:"Tinggi",critical:"Kritis",unknown:"Belum diketahui"};

export function PlantHealthWorkflow({tenantId,cycleId,role}:{tenantId:string;cycleId:string;role:string}){
 const [cases,setCases]=useState<HealthCase[]>([]);
 const [observations,setObservations]=useState<Observation[]>([]);
 const [assessments,setAssessments]=useState<Record<string,Assessment[]>>({});
 const [careTasks,setCareTasks]=useState<CareTask[]>([]);
 const [treatments,setTreatments]=useState<Treatment[]>([]);
 const [followups,setFollowups]=useState<Record<string,Followup[]>>({});
 const [loading,setLoading]=useState(true);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const [revision,setRevision]=useState(0);
 const load=useCallback(async()=>{
  setLoading(true);setError("");
  try{
   const supabase=createSupabaseBrowserClient();
   const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;
   const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const base=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}`;
   const headers={Authorization:`Bearer ${token}`};
   const [caseResponse,observationResponse,taskResponse,treatmentResponse]=await Promise.all([
    fetch(`${base}/plant-health-cases`,{headers}),
    fetch(`${base}/observations`,{headers}),
    fetch(`${base}/care-tasks`,{headers}),
    fetch(`${base}/treatments`,{headers})
   ]);
   const [casePayload,observationPayload,taskPayload,treatmentPayload]=await Promise.all([
    caseResponse.json() as Promise<Envelope<HealthCase[]>>,
    observationResponse.json() as Promise<Envelope<Observation[]>>,
    taskResponse.json() as Promise<Envelope<CareTask[]>>,
    treatmentResponse.json() as Promise<Envelope<Treatment[]>>
   ]);
   if(!caseResponse.ok||!observationResponse.ok||!taskResponse.ok||!treatmentResponse.ok)throw new Error("Data kesehatan dan tindak lanjut tanaman gagal dimuat.");
   const loadedCases=casePayload.data??[];
   const assessmentEntries=await Promise.all(loadedCases.map(async item=>{
    const response=await fetch(`${base}/plant-health-cases/${item.id}/assessments`,{headers});
    const payload=await response.json() as Envelope<Assessment[]>;
    if(!response.ok)throw new Error("Riwayat penilaian kasus gagal dimuat.");
    return [item.id,payload.data??[]] as const;
   }));
   const followupEntries=await Promise.all(loadedCases.map(async item=>{
    const response=await fetch(`${base}/plant-health-cases/${item.id}/followups`,{headers});
    const payload=await response.json() as Envelope<Followup[]>;
    if(!response.ok)throw new Error("Riwayat efektivitas treatment gagal dimuat.");
    return [item.id,payload.data??[]] as const;
   }));
   setCases(loadedCases);setObservations(observationPayload.data??[]);setAssessments(Object.fromEntries(assessmentEntries));
   setFollowups(Object.fromEntries(followupEntries));setCareTasks(taskPayload.data??[]);setTreatments(treatmentPayload.data??[]);
  }catch(e){setError(e instanceof Error?e.message:"Gagal memuat kasus kesehatan tanaman.");}
  finally{setLoading(false);}
 },[tenantId,cycleId,revision]);
 useEffect(()=>{void load();},[load]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();const formElement=event.currentTarget;setSaving(true);setError("");setNotice("");
  try{
   const form=new FormData(event.currentTarget);
   const supabase=createSupabaseBrowserClient();
   const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;
   const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases`,{
    method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({clientMutationId:crypto.randomUUID(),sourceObservationId:String(form.get("sourceObservationId")||"")||undefined,
     severity:String(form.get("severity")),affectedPlantPart:String(form.get("affectedPlantPart")),
     symptomSummary:String(form.get("symptomSummary")).trim(),symptomDetails:String(form.get("symptomDetails")||"").trim()||undefined,
     firstObservedAt:new Date(String(form.get("firstObservedAt"))).toISOString()})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Kasus gagal disimpan.");
   formElement.reset();setNotice("Kasus kesehatan tanaman berhasil dicatat.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Kasus gagal disimpan.");}
  finally{setSaving(false);}
 }

 async function submitAssessment(event:FormEvent<HTMLFormElement>,item:HealthCase){
  event.preventDefault();const formElement=event.currentTarget;setSaving(true);setError("");setNotice("");
  try{
   const form=new FormData(formElement);
   const supabase=createSupabaseBrowserClient();const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${item.id}/assessments`,{
    method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({assessmentKind:String(form.get("assessmentKind")),diagnosisMethod:String(form.get("diagnosisMethod")),
     candidateCauses:[{category:String(form.get("category")),label:String(form.get("label")).trim(),evidence:String(form.get("causeEvidence")||"").trim()||undefined}],
     evidenceSummary:String(form.get("evidenceSummary")).trim()})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Penilaian gagal disimpan.");
   formElement.reset();setNotice("Penilaian diagnosis berhasil dicatat.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Penilaian gagal disimpan.");}
  finally{setSaving(false);}
 }

 async function submitCareTask(event:FormEvent<HTMLFormElement>,item:HealthCase){
  event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement);setSaving(true);setError("");setNotice("");
  try{
   const supabase=createSupabaseBrowserClient();const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const scheduledValue=String(form.get("scheduledFor")||"");
   const dueValue=String(form.get("dueAt")||"");
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`,{
    method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({clientMutationId:crypto.randomUUID(),taskType:String(form.get("taskType")),
     title:String(form.get("title")).trim(),description:String(form.get("description")).trim(),plantHealthCaseId:item.id,
     priority:String(form.get("priority")),scheduledFor:scheduledValue?new Date(scheduledValue).toISOString():undefined,
     dueAt:dueValue?new Date(dueValue).toISOString():undefined,
     sourceObservationId:item.source_observation_id??undefined})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Tugas tindak lanjut gagal dibuat.");
   formElement.reset();setNotice("Tugas tindak lanjut berhasil dibuat.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Tugas tindak lanjut gagal dibuat.");}
  finally{setSaving(false);}
 }
 async function submitTreatment(event:FormEvent<HTMLFormElement>,item:HealthCase){
  event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement);setSaving(true);setError("");setNotice("");
  try{
   const supabase=createSupabaseBrowserClient();const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const appliedAt=new Date(String(form.get("appliedAt"))).toISOString();
   const withholding=String(form.get("withholdingUntil")||"");
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/treatments`,{
    method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({clientMutationId:crypto.randomUUID(),careTaskId:String(form.get("careTaskId")||"")||undefined,plantHealthCaseId:item.id,
     treatmentClass:String(form.get("treatmentClass")),materialName:String(form.get("materialName")).trim(),
     activeIngredient:String(form.get("activeIngredient")||"").trim()||undefined,
     applicationMethod:String(form.get("applicationMethod")||"").trim()||undefined,
     appliedAt,withholdingUntil:withholding?new Date(withholding).toISOString():undefined,
     notes:String(form.get("notes")||"").trim()||undefined,evidence:{plantHealthCaseId:item.id}})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Catatan treatment gagal disimpan.");
   formElement.reset();setNotice("Catatan treatment berhasil disimpan.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Catatan treatment gagal disimpan.");}
  finally{setSaving(false);}
 }
 async function submitFollowup(event:FormEvent<HTMLFormElement>,item:HealthCase){
  event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement);setSaving(true);setError("");setNotice("");
  try{
   const supabase=createSupabaseBrowserClient();const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const observedAt=new Date(String(form.get("observedAt"))).toISOString();
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${item.id}/followups`,{
    method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({clientMutationId:crypto.randomUUID(),
     observation:{clientMutationId:crypto.randomUUID(),observedAt,
      summary:String(form.get("observationSummary")).trim(),
      notes:String(form.get("observationNotes")||"").trim()||undefined},
     treatmentRecordId:String(form.get("treatmentRecordId")||"")||undefined,
     outcome:String(form.get("outcome")),severityAfter:String(form.get("severityAfter")),
     symptomSummary:String(form.get("symptomSummary")).trim(),
     notes:String(form.get("notes")||"").trim()||undefined})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Pemantauan efektivitas gagal disimpan.");
   formElement.reset();setNotice("Observasi tindak lanjut dan hasil efektivitas berhasil disimpan secara bersamaan.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Pemantauan efektivitas gagal disimpan.");}
  finally{setSaving(false);}
 }
 async function transition(item:HealthCase,status:string){
  setSaving(true);setError("");setNotice("");
  try{
   const resolutionSummary=status==="resolved"?window.prompt("Ringkasan penyelesaian kasus:")?.trim():undefined;
   if(status==="resolved"&&!resolutionSummary)return;
   const supabase=createSupabaseBrowserClient();const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;const token=auth.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
   const response=await fetch(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-health-cases/${item.id}/status`,{
    method:"PATCH",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({status,resolutionSummary})
   });
   const payload=await response.json();if(!response.ok)throw new Error(payload.error?.message??"Status kasus gagal diperbarui.");
   setNotice("Status kasus diperbarui.");setRevision(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:"Status kasus gagal diperbarui.");}
  finally{setSaving(false);}
 }
 return <section className="farm-card plant-health-workflow" aria-labelledby="plant-health-heading">
  <div className="farm-section-heading"><div><p className="eyebrow">DIAGNOSIS DAN PENANGANAN</p><h3 id="plant-health-heading">Kesehatan tanaman</h3><p className="muted">Catat gejala dari observasi, tindak lanjuti pemeriksaan, dan pantau status kasus.</p></div>
   <button type="button" className="button-quiet" disabled={loading} onClick={()=>setRevision(v=>v+1)}>Perbarui</button>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
  <div className="farm-metrics growth-summary">
   <article><span>Kasus terbuka</span><strong>{cases.filter(item=>!["resolved","dismissed"].includes(item.status)).length}</strong></article>
   <article><span>Kasus kritis/tinggi</span><strong>{cases.filter(item=>["critical","high"].includes(item.severity)&&!["resolved","dismissed"].includes(item.status)).length}</strong></article>
   <article><span>Selesai</span><strong>{cases.filter(item=>item.status==="resolved").length}</strong></article>
  </div>
  <div className="farm-metrics growth-summary health-effectiveness-summary">
   <article><span>Observasi tindak lanjut</span><strong>{Object.values(followups).reduce((total,items)=>total+items.length,0)}</strong></article>
   <article><span>Kondisi membaik</span><strong>{Object.values(followups).flat().filter(item=>item.outcome==="improved").length}</strong></article>
   <article><span>Perlu evaluasi ulang</span><strong>{Object.values(followups).flat().filter(item=>["worsened","recurred"].includes(item.outcome)).length}</strong></article>
  </div>
  {loading?<p className="muted">Memuat kasus kesehatan tanaman…</p>:<div className="health-case-list">
   {cases.length===0?<p className="muted">Belum ada kasus. Catat gejala tanaman untuk memulai alur pemeriksaan.</p>:cases.map(item=><article className="health-case-item" key={item.id}>
    <div className="health-case-heading"><div><strong>{item.symptom_summary}</strong><p className="muted">{severityLabels[item.severity]??item.severity} · {new Date(item.first_observed_at).toLocaleString("id-ID",{dateStyle:"medium",timeZone:"Asia/Jakarta"})}</p></div><span className={`state-pill state-${item.status}`}>{labels[item.status]??item.status}</span></div>
    {item.symptom_details&&<p>{item.symptom_details}</p>}
    {item.resolution_summary&&<p className="muted">Penyelesaian: {item.resolution_summary}</p>}

    <div className="health-follow-up">
     <strong>Tindak lanjut lapangan</strong>
     {careTasks.filter(task=>task.plantHealthCaseId===item.id).map(task=><p key={task.id}>{task.title} · {task.status} · {task.priority}</p>)}
     {treatments.filter(treatment=>treatment.plantHealthCaseId===item.id).map(treatment=><p key={treatment.id}>Treatment: {treatment.materialName} · {new Date(treatment.appliedAt).toLocaleString("id-ID",{dateStyle:"medium"})}</p>)}
     {!["resolved","dismissed"].includes(item.status)&&<details><summary>Buat tugas perawatan dari kasus ini</summary>
      <form className="farm-form health-follow-up-form" onSubmit={event=>submitCareTask(event,item)}>
       <label>Jenis tindakan<select name="taskType" defaultValue={item.severity==="critical"||item.severity==="high"?"disease_control":"scouting"}><option value="scouting">Pemeriksaan lanjutan</option><option value="pest_control">Pengendalian hama</option><option value="disease_control">Pengendalian penyakit</option><option value="fertilizing">Pemupukan</option><option value="watering">Pengaturan penyiraman</option><option value="pruning">Pemangkasan</option><option value="weeding">Penyiangan</option><option value="other">Lainnya</option></select></label>
       <label>Nama tugas<input name="title" required minLength={2} maxLength={180} defaultValue={`Tindak lanjut: ${item.symptom_summary.slice(0,130)}`}/></label>
       <label>Instruksi lapangan<textarea name="description" rows={2} maxLength={4000} placeholder="Langkah pemeriksaan atau tindakan yang perlu dilakukan…"/></label>
       <div className="inline-form"><label>Prioritas<select name="priority" defaultValue={item.severity==="critical"?"urgent":item.severity==="high"?"high":"normal"}><option value="low">Rendah</option><option value="normal">Normal</option><option value="high">Tinggi</option><option value="urgent">Mendesak</option></select></label>
       <label>Jadwal<input name="scheduledFor" type="datetime-local"/></label></div>
       <label>Batas waktu<input name="dueAt" type="datetime-local"/></label>
       <button type="submit" disabled={saving}>Buat tugas perawatan</button>
      </form>
     </details>}
     <details><summary>Catat treatment yang telah dilakukan</summary>
      <form className="farm-form health-follow-up-form" onSubmit={event=>submitTreatment(event,item)}>
       <label>Tugas terkait<select name="careTaskId" defaultValue=""><option value="">Tanpa tugas terkait</option>{careTasks.filter(task=>task.plantHealthCaseId===item.id&&!["cancelled"].includes(task.status)).map(task=><option key={task.id} value={task.id}>{task.title} · {task.status}</option>)}</select></label>
       <div className="inline-form"><label>Kelas treatment<select name="treatmentClass" defaultValue="cultural"><option value="cultural">Kultur teknis</option><option value="biological">Biologis</option><option value="mechanical">Mekanis</option><option value="nutrient">Nutrisi</option><option value="irrigation">Irigasi</option><option value="chemical">Kimia</option><option value="other">Lainnya</option></select></label>
       <label>Nama bahan/tindakan<input name="materialName" required maxLength={180} placeholder="Nama bahan atau tindakan"/></label></div>
       <label>Bahan aktif (opsional)<input name="activeIngredient" maxLength={180}/></label>
       <label>Metode aplikasi<input name="applicationMethod" maxLength={120}/></label>
       <label>Waktu pelaksanaan<input name="appliedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
       <label>Akhir masa tunggu (opsional)<input name="withholdingUntil" type="datetime-local"/></label>
       <label>Catatan hasil pelaksanaan<textarea name="notes" rows={2} maxLength={4000}/></label>
       <button type="submit" disabled={saving}>Simpan treatment</button>
      </form>
     </details>
    </div>
    <div className="health-effectiveness">
     <strong>Pemantauan efektivitas treatment</strong>
     {(followups[item.id]??[]).length===0?<p className="muted">Belum ada hasil pemantauan setelah tindakan.</p>:(followups[item.id]??[]).map(followup=><article key={followup.id}>
      <div className="health-case-heading"><strong>{followup.outcome==="improved"?"Membaik":followup.outcome==="unchanged"?"Belum berubah":followup.outcome==="worsened"?"Memburuk":"Gejala berulang"}</strong>
       <small>{new Date(followup.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</small></div>
      <p>{followup.symptomSummary} · Keparahan: {severityLabels[followup.severityAfter]??followup.severityAfter}</p>
      {followup.observationSummary&&<p className="muted">Observasi: {followup.observationSummary}</p>}
      {followup.treatmentMaterial&&<p className="muted">Setelah treatment: {followup.treatmentMaterial}</p>}
      {followup.notes&&<p className="muted">{followup.notes}</p>}
     </article>)}
     {!["resolved","dismissed"].includes(item.status)&&<details><summary>Catat hasil pemantauan berikutnya</summary>
      <form className="farm-form health-follow-up-form" onSubmit={event=>submitFollowup(event,item)}>
       <label>Waktu observasi lanjutan<input name="observedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
       <label>Ringkasan observasi lapangan<input name="observationSummary" required minLength={3} maxLength={500} placeholder="Contoh: daun baru lebih hijau, bercak tidak bertambah"/></label>
       <label>Catatan observasi<textarea name="observationNotes" rows={2} maxLength={4000}/></label>
       <label>Treatment yang dievaluasi<select name="treatmentRecordId" defaultValue=""><option value="">Tanpa mengaitkan treatment tertentu</option>{treatments.filter(treatment=>treatment.plantHealthCaseId===item.id).map(treatment=><option key={treatment.id} value={treatment.id}>{treatment.materialName} · {new Date(treatment.appliedAt).toLocaleDateString("id-ID")}</option>)}</select></label>
       <div className="inline-form"><label>Hasil efektivitas<select name="outcome" defaultValue="unchanged"><option value="improved">Membaik</option><option value="unchanged">Belum berubah</option><option value="worsened">Memburuk</option><option value="recurred">Gejala berulang</option></select></label>
        <label>Keparahan saat ini<select name="severityAfter" defaultValue={item.severity}><option value="unknown">Belum diketahui</option><option value="low">Rendah</option><option value="moderate">Sedang</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></label></div>
       <label>Ringkasan kondisi terbaru<input name="symptomSummary" required minLength={3} maxLength={1000} placeholder="Jelaskan kondisi tanaman saat diperiksa"/></label>
       <label>Catatan dan rencana pemantauan<textarea name="notes" rows={2} maxLength={4000}/></label>
       <button type="submit" disabled={saving}>Simpan hasil pemantauan</button>
      </form>
     </details>}
    </div>
    <div className="health-assessments"><strong>Riwayat pemeriksaan</strong>
     {(assessments[item.id]??[]).length===0?<p className="muted">Belum ada penilaian diagnosis.</p>:(assessments[item.id]??[]).map(assessment=><article key={assessment.id}>
      <small>{assessment.assessment_kind==="differential"?"Diagnosis banding":assessment.assessment_kind==="confirmed"?"Diagnosis terkonfirmasi":"Belum konklusif"} · {assessment.diagnosis_method.replaceAll("_"," ")} · {new Date(assessment.created_at).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short"})}</small>
      <p>{assessment.candidate_causes.map(cause=>cause.label).join(", ")}</p><p className="muted">{assessment.evidence_summary}</p>
     </article>)}
    </div>
    {!["resolved","dismissed"].includes(item.status)&&<form className="farm-form health-assessment-form" onSubmit={event=>submitAssessment(event,item)}>
     <strong>Tambah penilaian</strong>
     <div className="inline-form"><label>Jenis penilaian<select name="assessmentKind" defaultValue="differential"><option value="differential">Diagnosis banding</option><option value="inconclusive">Belum konklusif</option></select></label>
     <label>Metode<select name="diagnosisMethod" defaultValue="manual"><option value="manual">Pemeriksaan manual</option><option value="ai_assisted">Bantuan AI</option><option value="expert_review">Tinjauan ahli</option><option value="laboratory">Laboratorium</option></select></label></div>
     <div className="inline-form"><label>Kategori penyebab<select name="category" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="pest">Hama</option><option value="pathogen">Patogen/penyakit</option><option value="nutrient">Nutrisi</option><option value="water">Air/irigasi</option><option value="weather">Cuaca</option><option value="mechanical">Mekanis</option><option value="other">Lainnya</option></select></label>
     <label>Temuan/dugaan<input name="label" required minLength={2} maxLength={180} placeholder="Contoh: dugaan defisiensi nitrogen"/></label></div>
     <label>Bukti dan dasar penilaian<textarea name="evidenceSummary" required minLength={3} maxLength={4000} rows={2} placeholder="Jelaskan bukti lapangan yang mendukung penilaian…"/></label>
     <label>Bukti spesifik penyebab (opsional)<input name="causeEvidence" maxLength={1000}/></label>
     <button type="submit" disabled={saving}>Simpan penilaian</button>
    </form>}
    {!["resolved","dismissed"].includes(item.status)&&<div className="health-case-actions">
     {item.status==="open"&&<button type="button" disabled={saving} onClick={()=>transition(item,"triaged")}>Mulai pemeriksaan</button>}
     {["open","triaged"].includes(item.status)&&<button type="button" className="button-quiet" disabled={saving} onClick={()=>transition(item,"awaiting_evidence")}>Minta bukti tambahan</button>}
     {["triaged","awaiting_evidence"].includes(item.status)&&<button type="button" className="button-quiet" disabled={saving} onClick={()=>transition(item,"monitoring")}>Pantau kondisi</button>}
     {["owner","admin","agronomist"].includes(role)&&<button type="button" disabled={saving} onClick={()=>transition(item,"resolved")}>Tandai selesai</button>}
     <button type="button" className="button-quiet" disabled={saving} onClick={()=>transition(item,"dismissed")}>Tutup kasus</button>
    </div>}
   </article>)}
  </div>}
  <form className="farm-form health-case-form" onSubmit={submit}>
   <h4>Catat kasus kesehatan tanaman</h4>
   <label>Observasi sumber (opsional)</label><select name="sourceObservationId" defaultValue=""><option value="">Tidak ditautkan</option>{observations.map(item=><option key={item.id} value={item.id}>{new Date(item.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short"})} · {(item.summary??"Observasi").slice(0,90)}</option>)}</select>
   <div className="inline-form"><label>Tingkat keparahan<select name="severity" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="low">Rendah</option><option value="moderate">Sedang</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></label>
   <label>Bagian tanaman<select name="affectedPlantPart" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="leaf">Daun</option><option value="stem">Batang</option><option value="root">Akar</option><option value="fruit">Buah</option><option value="flower">Bunga</option><option value="whole_plant">Seluruh tanaman</option><option value="soil">Tanah</option></select></label></div>
   <label>Gejala utama<input name="symptomSummary" minLength={3} maxLength={1000} required placeholder="Contoh: daun menguning dan bercak cokelat"/></label>
   <label>Catatan pemeriksaan awal<textarea name="symptomDetails" rows={3} maxLength={8000} placeholder="Sebaran gejala, kondisi cuaca, pola penyiraman, dan temuan lapangan…"/></label>
   <label>Waktu pertama terlihat<input name="firstObservedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
   <button type="submit" disabled={saving}>{saving?"Menyimpan…":"Simpan kasus"}</button>
  </form>
 </section>;
}
