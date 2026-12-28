"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;error?:{code?:string;message?:string}};
type AdvisoryRef={id:string;createdAt:string};
type Metric={metricId?:string;cropMetricId?:string;metricCode?:string;metricName?:string;numericValue?:number|string|null;textValue?:string|null;booleanValue?:boolean|null;unit?:string|null;canonicalUnit?:string|null;baselineMetricRecordId?:string|null;followupMetricRecordId?:string|null;baselineValue?:string|null;followupValue?:string|null;delta?:string|null;change?:string;comparisonStatus?:string};
type Observation={id:string;observedAt:string;summary?:string|null;source:string;metrics:Metric[]};
type Followup={id:string;observationId:string;observedAt:string;contextNote?:string|null;metrics:Metric[]};
type Evaluation={
 id:string;followupLinkId:string;baselineObservationId:string;followupObservationId:string;
 outcome:"improved"|"unchanged"|"worsened"|"mixed"|"inconclusive";summary:string;
 uncertaintyNotes?:string|null;metricComparisons:Metric[];evaluatedAt:string;revisionNo:number;
 supersedesEvaluationId?:string|null;revisionReason?:string|null;
 baselineObservedAt:string;followupObservedAt:string;evidenceSchemaVersion:string;evidenceHash:string|null;
};
type SnapshotDocument={observations:Array<{id:string;observedAt:string|null;metrics:Metric[]}>};
const uid=()=>crypto.randomUUID();
const outcomeLabels:Record<Evaluation["outcome"],string>={
 improved:"Kondisi teramati membaik",
 unchanged:"Tidak ada perubahan material",
 worsened:"Kondisi teramati memburuk",
 mixed:"Hasil campuran",
 inconclusive:"Belum dapat disimpulkan"
};

export function PlantAnalysisAdvisoryFollowupPanel({
 tenantId,cycleId,runId,snapshotId,advisory,role
}:{tenantId:string;cycleId:string;runId:string;snapshotId:string;advisory:AdvisoryRef;role:string}){
 const [observations,setObservations]=useState<Observation[]>([]);
 const [baselines,setBaselines]=useState<SnapshotDocument["observations"]>([]);
 const [followups,setFollowups]=useState<Followup[]>([]);
 const [evaluations,setEvaluations]=useState<Evaluation[]>([]);
 const [observationId,setObservationId]=useState("");
 const [baselineId,setBaselineId]=useState("");
 const [contextNote,setContextNote]=useState("");
 const [outcome,setOutcome]=useState<Evaluation["outcome"]>("inconclusive");
 const [summary,setSummary]=useState("");
 const [uncertainty,setUncertainty]=useState("");
 const [revisionReason,setRevisionReason]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const base=useMemo(()=>`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${runId}/advisories/${advisory.id}`,[tenantId,cycleId,runId,advisory.id]);
 const canLink=["owner","admin","farm_manager","agronomist"].includes(role);
 const canEvaluate=role==="agronomist";

 const request=useCallback(async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();
  const {data,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const token=data.session?.access_token;
  if(!token)throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
  const response=await fetch(path,{...init,headers:{Authorization:`Bearer ${token}`,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}});
  const payload=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok)throw new Error(payload.error?.message??`Permintaan gagal (HTTP ${response.status}).`);
  return payload as T;
 },[]);

 const load=useCallback(async()=>{
  const [observationResult,snapshotResult,followupResult,evaluationResult]=await Promise.all([
   request<Envelope<Observation[]>>(`${base}/followup-candidates`),
   request<Envelope<{document:SnapshotDocument}>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/evidence-snapshots/${snapshotId}`),
   request<Envelope<Followup[]>>(`${base}/followups`),
   request<Envelope<Evaluation[]>>(`${base}/followup-evaluations`)
  ]);
  setObservations(observationResult.data);
  setBaselines(snapshotResult.data.document.observations??[]);
  setFollowups(followupResult.data);
  setEvaluations(evaluationResult.data);
 },[tenantId,cycleId,snapshotId,base,request]);

 useEffect(()=>{
  let live=true;
  load().catch(e=>{if(live)setError(e instanceof Error?e.message:"Data follow-up gagal dimuat.");});
  return()=>{live=false;};
 },[load]);

 const availableObservations=useMemo(()=>{
  const linked=new Set(followups.map(item=>item.observationId));
  return observations.filter(item=>new Date(item.observedAt).getTime()>new Date(advisory.createdAt).getTime()&&!linked.has(item.id));
 },[observations,followups,advisory.createdAt]);

 async function linkObservation(){
  if(!observationId)return;
  setBusy(true);setError("");setNotice("");
  try{
   await request<Envelope<{id:string}>>(`${base}/followups`,{
    method:"POST",body:JSON.stringify({clientMutationId:uid(),observationId,contextNote:contextNote.trim()||undefined})
   });
   await load();setObservationId("");setContextNote("");
   setNotice("Observasi berhasil ditautkan ke advisory.");
  }catch(e){setError(e instanceof Error?e.message:"Tautan observasi gagal disimpan.");}
  finally{setBusy(false);}
 }

 async function recordEvaluation(followup:Followup){
  const latest=evaluations.filter(entry=>entry.followupObservationId===followup.observationId)
   .sort((a,b)=>b.revisionNo-a.revisionNo)[0];
  const selectedBaseline=baselineId||latest?.baselineObservationId||"";
  if(!selectedBaseline||summary.trim().length<3||(latest&&revisionReason.trim().length<10))return;
  setBusy(true);setError("");setNotice("");
  try{
   await request<Envelope<Evaluation>>(`${base}/followup-evaluations`,{
    method:"POST",body:JSON.stringify({
     clientMutationId:uid(),followupLinkId:followup.id,baselineObservationId:selectedBaseline,
     outcome,summary:summary.trim(),uncertaintyNotes:uncertainty.trim()||undefined,
     supersedesEvaluationId:latest?.id,revisionReason:latest?revisionReason.trim():undefined
    })
   });
   await load();setSummary("");setUncertainty("");setRevisionReason("");
   setNotice(latest?"Revisi evaluasi berhasil dicatat; histori sebelumnya tetap tersimpan.":"Evaluasi deskriptif berhasil dicatat oleh agronomist.");
  }catch(e){setError(e instanceof Error?e.message:"Evaluasi follow-up gagal disimpan.");}
  finally{setBusy(false);}
 }

 return <section className="plant-analysis-a7-followup" aria-label="A7 follow-up evidence and evaluation">
  <div className="plant-analysis-a7-heading">
   <strong>A7 · Observasi lanjutan dan evaluasi</strong>
   <span className="state-pill">{followups.length} observasi</span>
  </div>
  <p className="muted">Perbandingan hanya menggambarkan perubahan terukur. Kenaikan atau penurunan bukan bukti keberhasilan treatment atau hubungan sebab-akibat.</p>
  {error&&<p className="error" role="alert">{error}</p>}
  {notice&&<p className="success-note" role="status">{notice}</p>}
  {canLink&&availableObservations.length>0&&<div className="plant-analysis-a7-form">
   <label htmlFor={`a7-observation-${advisory.id}`}>Tautkan observasi setelah advisory</label>
   <select id={`a7-observation-${advisory.id}`} value={observationId} disabled={busy}
    onChange={event=>setObservationId(event.target.value)}>
    <option value="">Pilih observasi lapangan</option>
    {availableObservations.map(item=><option key={item.id} value={item.id}>
     {new Date(item.observedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · {item.summary||item.source}
    </option>)}
   </select>
   <label htmlFor={`a7-context-${advisory.id}`}>Konteks tambahan (opsional)</label>
   <textarea id={`a7-context-${advisory.id}`} rows={2} maxLength={1000} value={contextNote}
    onChange={event=>setContextNote(event.target.value)} disabled={busy}
    placeholder="Catatan konteks observasi, bukan klaim efektivitas."/>
   <button type="button" disabled={busy||!observationId} onClick={()=>void linkObservation()}>Tautkan observasi</button>
  </div>}
  {followups.length===0?<p className="muted">Belum ada observasi lanjutan yang ditautkan.</p>:
   <div className="plant-analysis-a7-list">
    {followups.map(item=>{
     const history=evaluations.filter(entry=>entry.followupObservationId===item.observationId)
      .sort((a,b)=>a.revisionNo-b.revisionNo);
     const existing=history[history.length-1];
     return <article key={item.id} className="plant-analysis-a7-item">
      <div className="plant-analysis-a7-heading">
       <strong>{new Date(item.observedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</strong>
       <span className="state-pill">{existing?outcomeLabels[existing.outcome]:"Belum dievaluasi"}</span>
      </div>
      {item.contextNote&&<p>{item.contextNote}</p>}
      <div className="plant-analysis-a7-metrics">
       {item.metrics.map((metric,index)=><span key={metric.metricId??metric.cropMetricId??index}>
        {metric.metricName??metric.metricCode??"Metrik"}: {metric.numericValue??metric.textValue??String(metric.booleanValue??"—")} {metric.unit??metric.canonicalUnit??""}
       </span>)}
      </div>
      {existing&&<div className="plant-analysis-a7-evaluation">
       <strong>{outcomeLabels[existing.outcome]} · revisi {existing.revisionNo}</strong>
       <p>{existing.summary}</p>
       {existing.uncertaintyNotes&&<small>Ketidakpastian: {existing.uncertaintyNotes}</small>}
       <small>{existing.metricComparisons.length} perbandingan metrik · evaluasi {new Date(existing.evaluatedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
       <div className="plant-analysis-a7-metrics">
        {existing.metricComparisons.map((metric,index)=><span key={metric.metricId??index}>
         {metric.metricName??metric.metricCode??"Metrik"}: {metric.comparisonStatus==="comparable"
          ? `${metric.baselineValue} → ${metric.followupValue} ${metric.unit??""} (Δ ${metric.delta})`
          : `Tidak dapat dibandingkan: ${metric.comparisonStatus??"unknown"}`}
         · observe-only
        </span>)}
       </div>
       {history.length>1&&<small>Riwayat: {history.map(entry=>`v${entry.revisionNo}`).join(" → ")}</small>}
       {existing.revisionReason&&<small>Alasan revisi: {existing.revisionReason}</small>}
       <small>Baseline: {new Date(existing.baselineObservedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})} · Tindak lanjut: {new Date(existing.followupObservedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"})}</small>
       <small>Evidence fingerprint: {existing.evidenceHash?existing.evidenceHash.slice(0,16)+"…":"legacy record"} · {existing.evidenceSchemaVersion}</small>
      </div>}
      {canEvaluate&&baselines.length>0&&<div className="plant-analysis-a7-form">
       <strong>{existing?"Koreksi evaluasi":"Evaluasi awal"}</strong>
       <label>Observasi baseline dari snapshot A1</label>
       <select value={baselineId||existing?.baselineObservationId||""} disabled={busy||Boolean(existing)}
        onChange={event=>setBaselineId(event.target.value)}>
        <option value="">Pilih baseline A1</option>
        {baselines.map(item=><option key={item.id} value={item.id}>
         {item.observedAt?new Date(item.observedAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"}):item.id}
        </option>)}
       </select>
       <label>Hasil observasi</label>
       <select value={outcome} disabled={busy} onChange={event=>setOutcome(event.target.value as Evaluation["outcome"])}>
        {Object.entries(outcomeLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
       </select>
       <label>Ringkasan penilaian agronomist</label>
       <textarea rows={3} minLength={3} maxLength={4000} value={summary} disabled={busy}
        onChange={event=>setSummary(event.target.value)} placeholder="Uraikan perubahan yang benar-benar teramati."/>
       <label>Catatan ketidakpastian</label>
       <textarea rows={2} maxLength={2000} value={uncertainty} disabled={busy}
        onChange={event=>setUncertainty(event.target.value)} placeholder="Faktor lain, bukti terbatas, atau kondisi yang belum terukur."/>
       {existing&&<>
        <label>Alasan koreksi (wajib, minimal 10 karakter)</label>
        <textarea rows={2} minLength={10} maxLength={1000} value={revisionReason} disabled={busy}
         onChange={event=>setRevisionReason(event.target.value)} placeholder="Mengapa evaluasi sebelumnya perlu direvisi?"/>
       </>}
       <button type="button" disabled={busy||!(baselineId||existing?.baselineObservationId)||summary.trim().length<3||(Boolean(existing)&&revisionReason.trim().length<10)}
        onClick={()=>void recordEvaluation(item)}>{existing?"Simpan revisi evaluasi":"Simpan evaluasi deskriptif"}</button>
      </div>}
     </article>;
    })}
   </div>}
  <small className="muted">Metric comparisons remain observe-only unless a separately governed agronomic interpretation is introduced and approved.</small>
 </section>;
}
