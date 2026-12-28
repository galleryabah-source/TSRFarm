"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { PlantAnalysisAdvisoryFollowupPanel } from "./plant-analysis-advisory-followup-panel";

type Envelope<T>={data:T;error?:{code?:string;message?:string}};
type Review={
 id:string;
 reviewedResultSha256:string;
 decision:"differential_accepted"|"differential_rejected"|"more_evidence_required"|"escalated_for_expert";
 candidateCodes:string[];
 evidenceIds:string[];
 reviewSha256:string;
};
type Action="explain_evidence"|"request_observation"|"request_measurement"|"request_expert_or_lab_review"|"escalate_to_competent_authority";
type Advisory={
 id:string;
 reviewId:string;
 reviewedResultSha256:string;
 reviewSha256:string;
 riskClass:"R0"|"R1"|"R4";
 action:Action;
 candidateCodes:string[];
 evidenceIds:string[];
 status:"informational"|"awaiting_acknowledgement"|"acknowledged"|"completed"|"withdrawn"|"expired";
 advisorySha256:string;
 createdAt:string;
 events:Array<{eventType:string;occurredAt?:string;rationale?:string}>;
};

const actionLabels:Record<Action,string>={
 explain_evidence:"Jelaskan bukti dan batas interpretasi",
 request_observation:"Minta observasi tambahan",
 request_measurement:"Minta pengukuran tambahan",
 request_expert_or_lab_review:"Minta pemeriksaan ahli atau laboratorium",
 escalate_to_competent_authority:"Eskalasi ke otoritas berwenang"
};
const statusLabels:Record<Advisory["status"],string>={
 informational:"Informasi",
 awaiting_acknowledgement:"Menunggu acknowledgement",
 acknowledged:"Diakui pengelola",
 completed:"Selesai dicatat",
 withdrawn:"Ditarik",
 expired:"Kedaluwarsa"
};
const canManageRole=(role:string)=>["owner","admin","farm_manager","agronomist"].includes(role);
const uid=()=>crypto.randomUUID();

export function PlantAnalysisAdvisoryPanel({
 tenantId,cycleId,runId,snapshotId,role,review
}:{tenantId:string;cycleId:string;runId:string;snapshotId:string;role:string;review:Review|null}){
 const [items,setItems]=useState<Advisory[]>([]);
 const [action,setAction]=useState<Action>("request_expert_or_lab_review");
 const [rationale,setRationale]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const base=useMemo(()=>`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/plant-analysis/runs/${runId}/advisories`,[tenantId,cycleId,runId]);
 const canAuthor=role==="agronomist";
 const canManage=canManageRole(role);

 const request=useCallback(async<T,>(path:string,init:RequestInit={}):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();
  const {data,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const token=data.session?.access_token;
  if(!token)throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
  const response=await fetch(path,{
   ...init,
   headers:{Authorization:`Bearer ${token}`,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}
  });
  const payload=await response.json().catch(()=>({})) as Envelope<T>;
  if(!response.ok)throw new Error(payload.error?.message??`Permintaan gagal (HTTP ${response.status}).`);
  return payload as T;
 },[]);

 const load=useCallback(async()=>{
  const result=await request<Envelope<Advisory[]>>(base);
  setItems(result.data);
 },[base,request]);

 useEffect(()=>{
  let live=true;
  request<Envelope<Advisory[]>>(base).then(result=>{if(live)setItems(result.data);})
   .catch(e=>{if(live)setError(e instanceof Error?e.message:"Advisory gagal dimuat.");});
  return()=>{live=false;};
 },[base,request]);

 const availableActions=useMemo<Action[]>(()=>{
  if(!review)return[];
  if(review.decision==="differential_accepted")return["explain_evidence","request_observation","request_measurement"];
  if(review.decision==="more_evidence_required")return["request_observation","request_measurement","request_expert_or_lab_review"];
  if(review.decision==="escalated_for_expert")return["escalate_to_competent_authority"];
  return[];
 },[review]);

 useEffect(()=>{
  if(availableActions.length>0&&!availableActions.includes(action))setAction(availableActions[0]);
 },[availableActions,action]);

 async function createAdvisory(){
  if(!review)return;
  setBusy(true);setError("");setNotice("");
  try{
   const result=await request<Envelope<Advisory&{replayed:boolean}>>(base,{
    method:"POST",
    body:JSON.stringify({
     clientMutationId:uid(),reviewId:review.id,action,
     candidateCodes:review.candidateCodes,evidenceIds:review.evidenceIds
    })
   });
   await load();
   setNotice(result.data.replayed?"Advisory sebelumnya dipulihkan.":"Advisory berhasil dicatat secara immutable.");
  }catch(e){setError(e instanceof Error?e.message:"Advisory gagal disimpan.");}
  finally{setBusy(false);}
 }

 async function lifecycle(advisory:Advisory,event:"acknowledge"|"complete"|"withdraw"){
  setBusy(true);setError("");setNotice("");
  try{
   const body=event==="acknowledge"?{clientMutationId:uid()}:{clientMutationId:uid(),rationale};
   await request<Envelope<unknown>>(`${base}/${advisory.id}/${event}`,{
    method:"POST",body:JSON.stringify(body)
   });
   await load();
   setRationale("");
   setNotice(event==="acknowledge"?"Acknowledgement berhasil dicatat.":event==="complete"?"Penyelesaian advisory berhasil dicatat.":"Advisory berhasil ditarik.");
  }catch(e){setError(e instanceof Error?e.message:"Perubahan status advisory gagal.");}
  finally{setBusy(false);}
 }

 return <section className="plant-analysis-advisory-panel" aria-labelledby="plant-analysis-advisory-heading">
  <div className="plant-analysis-advisory-header">
   <div><h5 id="plant-analysis-advisory-heading">A6 · Advisory dan tindak lanjut aman</h5>
    <p>Advisory terpisah dari diagnosis dan treatment. Tidak ada instruksi dosis, produk input atau eksekusi otomatis.</p></div>
   <span className="state-pill">{items.length} advisory</span>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}
  {notice&&<p className="success-note" role="status">{notice}</p>}
  {canAuthor&&review&&availableActions.length>0&&<div className="plant-analysis-advisory-create">
   <label htmlFor="plant-analysis-advisory-action">Jenis tindak lanjut yang diizinkan oleh review A4</label>
   <select id="plant-analysis-advisory-action" value={action} disabled={busy}
    onChange={event=>setAction(event.target.value as Action)}>
    {availableActions.map(item=><option key={item} value={item}>{actionLabels[item]}</option>)}
   </select>
   <small>Review: {review.decision.replaceAll("_"," ")} · {review.candidateCodes.length} kandidat · {review.evidenceIds.length} referensi bukti</small>
   <button type="button" disabled={busy||!review.id} onClick={()=>void createAdvisory()}>
    {busy?"Menyimpan…":"Catat advisory terstruktur"}
   </button>
  </div>}
  {canAuthor&&review?.decision==="differential_rejected"&&
   <p className="muted">Review menolak differential. Advisory tindakan tidak dapat dibuat dari review ini.</p>}
  {!review&&<p className="muted">Advisory memerlukan review A4 yang terikat pada analysis run ini.</p>}
  {items.length===0?<p className="muted">Belum ada advisory pada analysis run ini.</p>:
   <div className="plant-analysis-advisory-list">
    {items.map(item=><article key={item.id} className="plant-analysis-advisory-item">
     <div className="plant-analysis-advisory-item-heading">
      <strong>{actionLabels[item.action]}</strong>
      <span className="state-pill">{statusLabels[item.status]}</span>
     </div>
     <small>Risiko {item.riskClass} · Review {item.reviewId} · SHA-256 <code>{item.advisorySha256}</code></small>
     {item.candidateCodes.length>0&&<p>Kandidat: {item.candidateCodes.join(", ")}</p>}
     {item.evidenceIds.length>0&&<p>Bukti: {item.evidenceIds.join(", ")}</p>}
     <small className="muted">{item.events.length} event audit · review hash {item.reviewSha256}</small>
     <PlantAnalysisAdvisoryFollowupPanel tenantId={tenantId} cycleId={cycleId} runId={runId}
      snapshotId={snapshotId} advisory={{id:item.id,createdAt:item.createdAt}} role={role}/>
     {canManage&&item.status==="awaiting_acknowledgement"&&
      <button type="button" disabled={busy} onClick={()=>void lifecycle(item,"acknowledge")}>Akui advisory</button>}
     {canManage&&item.status==="acknowledged"&&<div className="plant-analysis-advisory-lifecycle">
      <label>Alasan penyelesaian atau penarikan (minimal 30 karakter)</label>
      <textarea rows={2} minLength={30} maxLength={1000} value={rationale}
       onChange={event=>setRationale(event.target.value)} disabled={busy}
       placeholder="Catat tindak lanjut administratif, bukan klaim efektivitas treatment."/>
      <div>
       <button type="button" disabled={busy||rationale.trim().length<30}
        onClick={()=>void lifecycle(item,"complete")}>Catat selesai</button>
       <button type="button" className="button-quiet" disabled={busy||rationale.trim().length<30}
        onClick={()=>void lifecycle(item,"withdraw")}>Tarik advisory</button>
      </div>
     </div>}
    </article>)}
   </div>}
  <small className="muted">R0 hanya informasi; R1 memerlukan acknowledgement. R2/R3 tidak tersedia. R4 hanya untuk eskalasi. Penyelesaian tidak membuktikan efektivitas tindakan.</small>
 </section>;
}
