"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;error?:{message?:string}};
type ObservationRef={id:string;observedAt:string;summary?:string|null};
type HealthCase={id:string;status:string;severity:string;affected_plant_part?:string;symptom_summary:string;symptom_details?:string|null;first_observed_at:string;source_observation_id?:string|null;created_at:string};
type Cause={category:string;label:string;confidence?:number;evidence?:string};
type Assessment={id:string;assessment_kind:string;diagnosis_method:string;candidate_causes:Cause[];evidence_summary:string;confidence?:number|null;uncertainty_notes?:string|null;reviewed_at?:string|null;created_at:string};
type Treatment={id:string;plantHealthCaseId?:string|null;materialName:string;appliedAt:string};
type Followup={id:string;plantHealthCaseId:string;observationId:string;observedAt:string;observationSummary?:string|null;treatmentRecordId?:string|null;treatmentMaterial?:string|null;outcome:string;severityAfter:string;symptomSummary:string;notes?:string|null;createdAt:string};
const uid=()=>crypto.randomUUID();
const dateLabel=(value:string)=>new Date(value).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"});

export function PlantHealthPanel({tenantId,cycleId,cycleStatus,role,observations}:{tenantId:string;cycleId:string;cycleStatus:string;role:string;observations:ObservationRef[]}){
 const [cases,setCases]=useState<HealthCase[]>([]);
 const [assessments,setAssessments]=useState<Record<string,Assessment[]>>({});
 const [followups,setFollowups]=useState<Record<string,Followup[]>>({});
 const [treatments,setTreatments]=useState<Treatment[]>([]);
 const [expandedId,setExpandedId]=useState<string|null>(null);
 const [followUpTargetId,setFollowUpTargetId]=useState<string|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const canCreate=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const canAssess=["owner","admin","agronomist"].includes(role);
 const canWriteAssessment=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const request=useCallback(async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();
  const {data,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const token=data.session?.access_token;
  if(!token)throw new Error("Sesi login tidak tersedia.");
  const response=await fetch(path,{...init,headers:{Authorization:"Bearer "+token,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}});
  const payload=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok)throw new Error(payload.error?.message??"Permintaan gagal (HTTP "+response.status+").");
  return payload as T;
 },[]);
 const base="/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/plant-health-cases";
 const refresh=useCallback(async()=>{
  const result=await request<Envelope<HealthCase[]>>(base);
  setCases(result.data);
 },[base,request]);
 useEffect(()=>{let live=true;refresh().catch(e=>{if(live)setError(e instanceof Error?e.message:"Kasus kesehatan tanaman gagal dimuat.");});return()=>{live=false;};},[refresh]);
 async function loadAssessments(caseId:string){
  const result=await request<Envelope<Assessment[]>>(base+"/"+caseId+"/assessments");
  setAssessments(current=>({...current,[caseId]:result.data}));
 }
 async function loadFollowups(caseId:string){
  const result=await request<Envelope<Followup[]>>(base+"/"+caseId+"/followups");
  setFollowups(current=>({...current,[caseId]:result.data}));
 }
 async function loadTreatments(){
  const result=await request<Envelope<Treatment[]>>("/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/treatments");
  setTreatments(result.data);
 }
 async function toggleCase(item:HealthCase){
  if(expandedId===item.id){setExpandedId(null);return;}
  setExpandedId(item.id);setError("");
  try{await Promise.all([loadAssessments(item.id),loadFollowups(item.id),loadTreatments()]);}
  catch(e){setError(e instanceof Error?e.message:"Riwayat kasus atau tindak lanjut gagal dimuat.");}
 }
 async function submit(event:FormEvent<HTMLFormElement>,action:(data:FormData)=>Promise<void>,message:string){
  event.preventDefault();const form=event.currentTarget;setBusy(true);setError("");setNotice("");
  try{await action(new FormData(form));form.reset();await refresh();setNotice(message);}
  catch(e){setError(e instanceof Error?e.message:"Operasi kesehatan tanaman gagal.");}
  finally{setBusy(false);}
 }
 return <section className="plant-health-panel" aria-labelledby="plant-health-heading">
  <div className="operations-heading"><div><p className="eyebrow">CORE AGRICULTURE ENGINE · HEALTH</p><h3 id="plant-health-heading">Pemantauan kesehatan tanaman</h3><p className="muted">Catat gejala, hubungkan dengan observasi, lalu dokumentasikan penilaian dan bukti. Sistem membedakan dugaan dari diagnosis terkonfirmasi.</p></div>
   <button type="button" className="button-quiet" disabled={busy} onClick={()=>refresh().catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang."))}>Muat ulang</button>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
  {canCreate&&cycleStatus==="active"&&<form className="operations-form plant-health-create" onSubmit={e=>submit(e,async d=>{
   const source=String(d.get("sourceObservationId")??"");
   await request(base,{method:"POST",body:JSON.stringify({clientMutationId:uid(),sourceObservationId:source||undefined,severity:String(d.get("severity")),affectedPlantPart:String(d.get("affectedPlantPart")),symptomSummary:String(d.get("symptomSummary")).trim(),symptomDetails:String(d.get("symptomDetails")??"").trim()||undefined,firstObservedAt:new Date(String(d.get("firstObservedAt"))).toISOString()})});
  },"Kasus kesehatan tanaman tercatat.")}>
   <h4>Catat temuan kesehatan tanaman</h4>
   <div className="operations-form-grid">
    <label>Gejala utama<input name="symptomSummary" required minLength={3} maxLength={1000} placeholder="Contoh: bercak cokelat pada daun bawah"/></label>
    <label>Waktu pertama terlihat<input name="firstObservedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
    <label>Tingkat keparahan<select name="severity" defaultValue="unknown"><option value="unknown">Belum dinilai</option><option value="low">Ringan</option><option value="moderate">Sedang</option><option value="high">Berat</option><option value="critical">Kritis</option></select></label>
    <label>Bagian tanaman<select name="affectedPlantPart" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="leaf">Daun</option><option value="stem">Batang</option><option value="root">Akar</option><option value="fruit">Buah</option><option value="flower">Bunga</option><option value="whole_plant">Seluruh tanaman</option><option value="soil">Tanah/media</option></select></label>
    <label>Hubungkan observasi sumber<select name="sourceObservationId" defaultValue=""><option value="">Tanpa tautan observasi</option>{observations.map(o=><option key={o.id} value={o.id}>{dateLabel(o.observedAt)} · {(o.summary||"Observasi").slice(0,80)}</option>)}</select></label>
    <label className="plant-health-details">Detail gejala<textarea name="symptomDetails" rows={3} maxLength={8000} placeholder="Sebaran gejala, jumlah tanaman terdampak, kondisi cuaca, perubahan sejak observasi sebelumnya…"/></label>
   </div>
   <button type="submit" disabled={busy}>Simpan kasus kesehatan</button>
  </form>}
  <div className="plant-health-list"><h4>Riwayat kasus <span>{cases.length}</span></h4>
   {cases.length===0?<p className="muted">Belum ada kasus kesehatan pada siklus ini.</p>:cases.map(item=><article className="plant-health-case" key={item.id}>
    <button type="button" className="plant-health-case-toggle" aria-expanded={expandedId===item.id} onClick={()=>void toggleCase(item)}>
     <span><strong>{item.symptom_summary}</strong><small>{dateLabel(item.first_observed_at)} · {item.affected_plant_part??"unknown"} · {item.severity}</small></span>
     <span className={"state-pill state-"+item.status}>{item.status}</span>
    </button>
    {item.symptom_details&&<p>{item.symptom_details}</p>}
    {item.source_observation_id&&<small className="muted">Tertaut ke observasi: {item.source_observation_id}</small>}
    {canCreate&&cycleStatus==="active"&&item.status!=="resolved"&&item.status!=="dismissed"&&<div className="plant-health-followup">
     <button type="button" className="button-quiet" disabled={busy} onClick={()=>setFollowUpTargetId(followUpTargetId===item.id?null:item.id)}>{followUpTargetId===item.id?"Tutup formulir":"Buat tugas tindak lanjut"}</button>
     {followUpTargetId===item.id&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const taskType=String(d.get("taskType"));
      const title=String(d.get("title")).trim();
      const priority=String(d.get("priority"));
      const dueAt=String(d.get("dueAt")??"");
      const description=["Tindak lanjut kasus kesehatan tanaman "+item.id+".",item.symptom_summary,item.symptom_details||"", "Catatan: tugas ini merupakan tindak lanjut pemeriksaan, bukan konfirmasi diagnosis."].filter(Boolean).join("\n");
      await request("/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/care-tasks",{method:"POST",body:JSON.stringify({clientMutationId:uid(),taskType,title,description,priority,dueAt:dueAt?new Date(dueAt).toISOString():undefined,sourceObservationId:item.source_observation_id||undefined,plantHealthCaseId:item.id})});
      setFollowUpTargetId(null);
      window.dispatchEvent(new CustomEvent("tsrfarm:care-task-created"));
     },"Tugas tindak lanjut berhasil dibuat dan ditautkan ke observasi sumber bila tersedia.")}>
      <label>Nama tugas<input name="title" required maxLength={180} defaultValue={"Tindak lanjut: "+item.symptom_summary.slice(0,150)}/></label>
      <label>Jenis tugas<select name="taskType" defaultValue="scouting"><option value="scouting">Pemeriksaan / scouting</option><option value="disease_control">Pengendalian penyakit</option><option value="pest_control">Pengendalian hama</option><option value="other">Lainnya</option></select></label>
      <label>Prioritas<select name="priority" defaultValue={item.severity==="critical"?"urgent":item.severity==="high"?"high":item.severity==="low"?"low":"normal"}><option value="low">Rendah</option><option value="normal">Normal</option><option value="high">Tinggi</option><option value="urgent">Mendesak</option></select></label>
      <label>Batas waktu (opsional)<input name="dueAt" type="datetime-local"/></label>
      <small className="muted">Tugas akan masuk ke daftar perawatan siklus. Kasus kesehatan tetap menjadi catatan sumber.</small>
      <button type="submit" disabled={busy}>Simpan tugas tindak lanjut</button>
     </form>}
    </div>}
    {expandedId===item.id&&<div className="plant-health-assessments">
     <h5>Penilaian dan diagnosis</h5>
     {(assessments[item.id]??[]).length===0?<p className="muted">Belum ada penilaian. Temuan belum dapat dianggap sebagai diagnosis.</p>:(assessments[item.id]??[]).map(a=><div className="plant-health-assessment" key={a.id}>
      <div><strong>{a.assessment_kind==="confirmed"?"Terkonfirmasi":a.assessment_kind==="differential"?"Diagnosis banding":"Belum konklusif"}</strong><small>{a.diagnosis_method.replaceAll("_"," ")} · {dateLabel(a.created_at)}{a.reviewed_at?" · ditinjau ahli":""}</small></div>
      <ul>{a.candidate_causes.map((cause,index)=><li key={index}><strong>{cause.label}</strong> · {cause.category}{cause.confidence!==undefined?" · keyakinan "+Math.round(cause.confidence*100)+"%":""}{cause.evidence?" — "+cause.evidence:""}</li>)}</ul>
      <p>{a.evidence_summary}</p>{a.uncertainty_notes&&<small className="muted">Ketidakpastian: {a.uncertainty_notes}</small>}
     </div>)}
     <div className="plant-health-effectiveness">
      <h5>Evaluasi efektivitas dan observasi lanjutan</h5>
      {(followups[item.id]??[]).length===0?<p className="muted">Belum ada evaluasi lanjutan untuk kasus ini.</p>:(followups[item.id]??[]).map(f=><article className="plant-health-assessment" key={f.id}>
       <div><strong>{f.outcome==="improved"?"Membaik":f.outcome==="unchanged"?"Tidak berubah":f.outcome==="worsened"?"Memburuk":"Gejala berulang"}</strong><small>{dateLabel(f.observedAt)} · Keparahan: {f.severityAfter}{f.treatmentMaterial?" · Treatment: "+f.treatmentMaterial:""}</small></div>
       <p>{f.symptomSummary}</p>{f.observationSummary&&<small className="muted">Observasi: {f.observationSummary}</small>}{f.notes&&<p>{f.notes}</p>}
      </article>)}
      {canCreate&&cycleStatus==="active"&&item.status!=="resolved"&&item.status!=="dismissed"&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
       const observedAt=new Date(String(d.get("observedAt"))).toISOString();
       await request(base+"/"+item.id+"/followups",{method:"POST",body:JSON.stringify({
        clientMutationId:uid(),
        observation:{clientMutationId:uid(),observedAt,summary:String(d.get("observationSummary")).trim(),
         notes:String(d.get("observationNotes")??"").trim()||undefined},
        treatmentRecordId:String(d.get("treatmentRecordId")??"")||undefined,
        outcome:String(d.get("outcome")),severityAfter:String(d.get("severityAfter")),
        symptomSummary:String(d.get("symptomSummary")).trim(),notes:String(d.get("notes")??"").trim()||undefined
       })});
       await loadFollowups(item.id);
      },"Observasi lanjutan dan evaluasi efektivitas berhasil disimpan.")}>
       <label>Waktu observasi lanjutan<input name="observedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
       <label>Ringkasan observasi<input name="observationSummary" required minLength={3} maxLength={500} placeholder="Kondisi tanaman yang diamati saat pemeriksaan ulang"/></label>
       <label>Treatment yang dievaluasi (opsional)<select name="treatmentRecordId" defaultValue=""><option value="">Tanpa tautan treatment</option>{treatments.filter(t=>t.plantHealthCaseId===item.id).map(t=><option key={t.id} value={t.id}>{t.materialName} · {dateLabel(t.appliedAt)}</option>)}</select></label>
       <div className="operations-form-grid">
        <label>Hasil evaluasi<select name="outcome" defaultValue="unchanged"><option value="improved">Membaik</option><option value="unchanged">Tidak berubah</option><option value="worsened">Memburuk</option><option value="recurred">Gejala berulang</option></select></label>
        <label>Keparahan saat ini<select name="severityAfter" defaultValue={item.severity}><option value="unknown">Belum diketahui</option><option value="low">Ringan</option><option value="moderate">Sedang</option><option value="high">Berat</option><option value="critical">Kritis</option></select></label>
       </div>
       <label>Ringkasan gejala saat ini<textarea name="symptomSummary" required minLength={3} maxLength={1000}/></label>
       <label>Catatan observasi<textarea name="observationNotes" rows={2} maxLength={4000}/></label>
       <label>Catatan evaluasi<textarea name="notes" rows={2} maxLength={4000}/></label>
       <small className="muted">Evaluasi ini mencatat kondisi lapangan setelah tindakan; hasil membaik tidak otomatis membuktikan treatment sebagai penyebab.</small>
       <button type="submit" disabled={busy}>Simpan observasi dan evaluasi</button>
      </form>}
     </div>
     {canWriteAssessment&&item.status!=="resolved"&&item.status!=="dismissed"&&<form className="operations-form" onSubmit={e=>submit(e,async d=>{
      const method=String(d.get("diagnosisMethod"));
      await request(base+"/"+item.id+"/assessments",{method:"POST",body:JSON.stringify({assessmentKind:String(d.get("assessmentKind")),diagnosisMethod:method,candidateCauses:[{category:String(d.get("category")),label:String(d.get("causeLabel")).trim(),confidence:d.get("confidence")===""?undefined:Number(d.get("confidence")),evidence:String(d.get("causeEvidence")??"").trim()||undefined}],evidenceSummary:String(d.get("evidenceSummary")).trim(),confidence:d.get("confidence")===""?undefined:Number(d.get("confidence")),uncertaintyNotes:String(d.get("uncertaintyNotes")??"").trim()||undefined})});
      await loadAssessments(item.id);
     },"Penilaian kasus tersimpan.")}>
      <h5>Tambah penilaian</h5>
      <label>Jenis penilaian<select name="assessmentKind" defaultValue="differential"><option value="differential">Diagnosis banding</option><option value="inconclusive">Belum konklusif</option><option value="confirmed" disabled={!canAssess}>Terkonfirmasi (perlu agronom/hasil laboratorium)</option></select></label>
      <label>Metode<select name="diagnosisMethod" defaultValue="manual"><option value="manual">Pemeriksaan manual</option><option value="ai_assisted">Bantuan AI (belum terkonfirmasi)</option><option value="expert_review" disabled={!canAssess}>Tinjauan agronom</option><option value="laboratory">Hasil laboratorium</option></select></label>
      <label>Kategori dugaan<select name="category" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="pest">Hama</option><option value="pathogen">Patogen/penyakit</option><option value="nutrient">Nutrisi</option><option value="water">Air/irigasi</option><option value="weather">Cuaca</option><option value="mechanical">Kerusakan mekanis</option><option value="other">Lainnya</option></select></label>
      <label>Dugaan penyebab<input name="causeLabel" required minLength={2} maxLength={180} placeholder="Contoh: kemungkinan defisiensi unsur hara"/></label>
      <label>Keyakinan 0–1 (opsional)<input name="confidence" type="number" min="0" max="1" step="0.01"/></label>
      <label>Bukti pendukung<textarea name="causeEvidence" rows={2} maxLength={1000}/></label>
      <label>Ringkasan bukti wajib<textarea name="evidenceSummary" rows={3} required minLength={3} maxLength={4000} placeholder="Catat ciri visual, pola sebaran, hasil pemeriksaan atau uji laboratorium."/></label>
      <label>Catatan ketidakpastian<textarea name="uncertaintyNotes" rows={2} maxLength={2000} placeholder="Apa yang belum diketahui atau perlu diverifikasi?"/></label>
      <button type="submit" disabled={busy}>Simpan penilaian</button>
     </form>}
    </div>}
   </article>)}
  </div>
 </section>;
}
