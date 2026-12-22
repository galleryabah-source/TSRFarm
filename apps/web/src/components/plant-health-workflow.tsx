"use client";

import { useCallback,useEffect,useState,type FormEvent } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Observation={id:string;observedAt:string;summary?:string|null};
type HealthCase={id:string;status:string;severity:string;symptom_summary:string;symptom_details?:string|null;first_observed_at:string;resolution_summary?:string|null;source_observation_id?:string|null};
type Assessment={id:string;assessment_kind:string;diagnosis_method:string;candidate_causes:Array<{category:string;label:string;confidence?:number;evidence?:string}>;evidence_summary:string;confidence?:number|null;created_at:string};
type Envelope<T>={data:T;error?:{message?:string}};
const labels:Record<string,string>={open:"Baru",triaged:"Ditinjau",awaiting_evidence:"Menunggu bukti",monitoring:"Dipantau",resolved:"Selesai",dismissed:"Ditutup"};
const severityLabels:Record<string,string>={low:"Rendah",moderate:"Sedang",high:"Tinggi",critical:"Kritis",unknown:"Belum diketahui"};

export function PlantHealthWorkflow({tenantId,cycleId,role}:{tenantId:string;cycleId:string;role:string}){
 const [cases,setCases]=useState<HealthCase[]>([]);
 const [observations,setObservations]=useState<Observation[]>([]);
 const [assessments,setAssessments]=useState<Record<string,Assessment[]>>({});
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
   const [caseResponse,observationResponse]=await Promise.all([
    fetch(`${base}/plant-health-cases`,{headers}),
    fetch(`${base}/observations`,{headers})
   ]);
   const [casePayload,observationPayload]=await Promise.all([
    caseResponse.json() as Promise<Envelope<HealthCase[]>>,
    observationResponse.json() as Promise<Envelope<Observation[]>>
   ]);
   if(!caseResponse.ok||!observationResponse.ok)throw new Error("Data kesehatan tanaman gagal dimuat.");
   const loadedCases=casePayload.data??[];
   const assessmentEntries=await Promise.all(loadedCases.map(async item=>{
    const response=await fetch(`${base}/plant-health-cases/${item.id}/assessments`,{headers});
    const payload=await response.json() as Envelope<Assessment[]>;
    if(!response.ok)throw new Error("Riwayat penilaian kasus gagal dimuat.");
    return [item.id,payload.data??[]] as const;
   }));
   setCases(loadedCases);setObservations(observationPayload.data??[]);setAssessments(Object.fromEntries(assessmentEntries));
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
  {loading?<p className="muted">Memuat kasus kesehatan tanaman…</p>:<div className="health-case-list">
   {cases.length===0?<p className="muted">Belum ada kasus. Catat gejala tanaman untuk memulai alur pemeriksaan.</p>:cases.map(item=><article className="health-case-item" key={item.id}>
    <div className="health-case-heading"><div><strong>{item.symptom_summary}</strong><p className="muted">{severityLabels[item.severity]??item.severity} · {new Date(item.first_observed_at).toLocaleString("id-ID",{dateStyle:"medium",timeZone:"Asia/Jakarta"})}</p></div><span className={`state-pill state-${item.status}`}>{labels[item.status]??item.status}</span></div>
    {item.symptom_details&&<p>{item.symptom_details}</p>}
    {item.resolution_summary&&<p className="muted">Penyelesaian: {item.resolution_summary}</p>}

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
