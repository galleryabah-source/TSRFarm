"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T>={data:T;error?:{code?:string;message?:string}};
type Item={
 evaluationId:string;cycleId:string;cycleName:string;cropName:string;
 advisoryId:string;runId:string;followupObservationId:string;
 outcome:string;summary:string;evaluatedAt:string;revisionNo:number;
 evidenceSchemaVersion:string;evidenceHash:string|null;
};
type AuditRecord={
 id:string;evaluationId:string;verificationNo:number;verificationStatus:string;verifierVersion:string;
 checks:Array<{code:string;status:"pass"|"fail"|"not_applicable"|"unknown"}>;
 evidenceSchemaVersion:string;evidenceHash:string|null;verifiedAt:string;
 verifiedByMembershipId:string;previousAuditHash:string|null;auditHash:string;clientMutationId:string;
};
type RevisionContinuity={
 evaluationId:string;rootEvaluationId:string|null;revisionCount:number|string;bridgeCount:number|string;
 anomalyCount:number|string;continuityStatus:"single_revision"|"intact"|"incomplete"|"tampered"|"empty";
 anomalies:Array<{evaluationId:string;revisionNo:number;bridgePresent:boolean;bridgeMatches:boolean;internalAuditChainStatus:string}>;
};
type ChainIntegrity={
 evaluationId:string;eventCount:number|string;validEventCount:number|string;anomalyCount:number|string;
 chainStatus:"intact"|"tampered"|"empty";latestAuditHash:string|null;
 anomalies:Array<{auditId:string;verificationNo:number;sequenceMatches:boolean;previousHashMatches:boolean;auditHashMatches:boolean}>;
};
type Integrity={
 evaluationId:string;status:"verified"|"integrity_mismatch"|"incomplete_provenance"|
  "legacy_unverifiable"|"unsupported_schema";
 checks:Array<{code:string;status:"pass"|"fail"|"not_applicable"|"unknown"}>;
 verifiedAt?:string;evidenceSchemaVersion:string;storedEvidenceHash?:string|null;
 message?:string;
};
const statusLabels:Record<string,string>={
 verified:"Terverifikasi",
 integrity_mismatch:"Ketidaksesuaian integritas",
 incomplete_provenance:"Provenance belum lengkap",
 legacy_unverifiable:"Legacy · tidak dapat diverifikasi",
 unsupported_schema:"Schema belum didukung"
};
const outcomeLabels:Record<string,string>={
 improved:"Membaik",unchanged:"Tidak berubah",worsened:"Memburuk",mixed:"Campuran",inconclusive:"Belum konklusif"
};
const dateLabel=(value:string)=>new Date(value).toLocaleString("id-ID",{
 dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"
});

export function PlantAnalysisIntegrityMonitoring({tenantId,role}:{tenantId:string;role:string}){
 const [items,setItems]=useState<Item[]>([]);
 const [results,setResults]=useState<Record<string,Integrity>>({});
 const [auditHistory,setAuditHistory]=useState<Record<string,AuditRecord[]>>({});
 const [auditChains,setAuditChains]=useState<Record<string,ChainIntegrity>>({});
 const [revisionContinuity,setRevisionContinuity]=useState<Record<string,RevisionContinuity>>({});
 const [busyId,setBusyId]=useState<string|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const canRead=["owner","admin","farm_manager","agronomist","field_worker","viewer"].includes(role);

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
  setLoading(true);setError("");setNotice("");
  try{
   const response=await request<Envelope<{items:Item[];limit:number;scope:string;verificationMode:string}>>(
    `/api/v1/tenants/${tenantId}/plant-analysis/integrity-monitoring?limit=25`
   );
   setItems(response.data.items);
   setResults(current=>Object.fromEntries(Object.entries(current).filter(([id])=>
    response.data.items.some(item=>item.evaluationId===id)
   )));
  }catch(e){setError(e instanceof Error?e.message:"Indeks integritas gagal dimuat.");}
  finally{setLoading(false);}
 },[request,tenantId]);

 useEffect(()=>{void load();},[load]);

 async function verify(item:Item){
  setBusyId(item.evaluationId);setError("");setNotice("");
  try{
   const path=`/api/v1/tenants/${tenantId}/planting-cycles/${item.cycleId}/plant-analysis/runs/${item.runId}/advisories/${item.advisoryId}/followup-evaluations/${item.evaluationId}/verification-audits`;
   const result=await request<Envelope<AuditRecord>>(path,{
    method:"POST",body:JSON.stringify({clientMutationId:crypto.randomUUID()})
   });
   const audit=result.data;
   const integrity:Integrity={
    evaluationId:item.evaluationId,status:audit.verificationStatus as Integrity["status"],
    checks:audit.checks,verifiedAt:audit.verifiedAt,evidenceSchemaVersion:audit.evidenceSchemaVersion,
    storedEvidenceHash:audit.evidenceHash
   };
   setResults(current=>({...current,[item.evaluationId]:integrity}));
   const history=await request<Envelope<AuditRecord[]>>(path+"?limit=10");
   setAuditHistory(current=>({...current,[item.evaluationId]:history.data}));
   const chain=await request<Envelope<ChainIntegrity>>(path+"/integrity");
   setAuditChains(current=>({...current,[item.evaluationId]:chain.data}));
   setNotice(`Audit #${audit.verificationNo} tersimpan; rantai audit: ${chain.data.chainStatus}.`);
  }catch(e){setError(e instanceof Error?e.message:"Verifikasi bukti gagal dijalankan.");}
  finally{setBusyId(null);}
 }

 async function verifyRevisionContinuity(item:Item){
  setBusyId(item.evaluationId);setError("");setNotice("");
  try{
   const path=`/api/v1/tenants/${tenantId}/planting-cycles/${item.cycleId}/plant-analysis/runs/${item.runId}/advisories/${item.advisoryId}/followup-evaluations/${item.evaluationId}/verification-audits/revision-continuity`;
   const result=await request<Envelope<RevisionContinuity>>(path);
   setRevisionContinuity(current=>({...current,[item.evaluationId]:result.data}));
   setNotice(result.data.continuityStatus==="intact"
    ?`Riwayat ${result.data.revisionCount} revisi terhubung dan tervalidasi.`
    :`Kontinuitas revisi: ${result.data.continuityStatus}; anomali ${result.data.anomalyCount}.`);
  }catch(e){setError(e instanceof Error?e.message:"Pemeriksaan kontinuitas revisi gagal.");}
  finally{setBusyId(null);}
 }

 async function verifyChain(item:Item){
  setBusyId(item.evaluationId);setError("");setNotice("");
  try{
   const path=`/api/v1/tenants/${tenantId}/planting-cycles/${item.cycleId}/plant-analysis/runs/${item.runId}/advisories/${item.advisoryId}/followup-evaluations/${item.evaluationId}/verification-audits/integrity`;
   const result=await request<Envelope<ChainIntegrity>>(path);
   setAuditChains(current=>({...current,[item.evaluationId]:result.data}));
   setNotice(result.data.chainStatus==="intact"
    ?`Rantai audit utuh: ${result.data.validEventCount} event tervalidasi.`
    :`PERINGATAN: rantai audit berstatus ${result.data.chainStatus}; anomali ${result.data.anomalyCount}.`);
  }catch(e){setError(e instanceof Error?e.message:"Pemeriksaan rantai audit gagal.");}
  finally{setBusyId(null);}
 }

 const summary=useMemo(()=>{
  const values=Object.values(results);
  return{
   total:items.length,checked:values.length,
   verified:values.filter(item=>item.status==="verified").length,
   flagged:values.filter(item=>item.status==="integrity_mismatch"||item.status==="incomplete_provenance"||item.status==="unsupported_schema").length,
   legacy:values.filter(item=>item.status==="legacy_unverifiable").length
  };
 },[items,results]);

 if(!canRead)return null;
 return <section className="plant-integrity-monitor" aria-labelledby="plant-integrity-heading">
  <div className="plant-integrity-heading">
   <div><p className="eyebrow">PLANT ANALYSIS · A18</p><h3 id="plant-integrity-heading">Monitoring integritas dan jejak audit</h3>
    <p className="muted">Indeks evaluasi tindak lanjut lintas siklus pada tenant aktif. Setiap verifikasi dijalankan ulang oleh A14 dan disimpan sebagai event audit immutable.</p></div>
   <button type="button" className="button-quiet" onClick={()=>void load()} disabled={loading||busyId!==null}>Muat ulang</button>
  </div>
  <div className="plant-integrity-metrics">
   <article><span>Evaluasi terbaru</span><strong>{summary.total}</strong></article>
   <article><span>Sudah diperiksa</span><strong>{summary.checked}</strong></article>
   <article><span>Terverifikasi</span><strong>{summary.verified}</strong></article>
   <article><span>Perlu perhatian</span><strong>{summary.flagged}</strong></article>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}
  {notice&&<p className="success-note" role="status">{notice}</p>}
  {loading?<p className="muted">Memuat indeks integritas…</p>:items.length===0?
   <div className="empty-state"><strong>Belum ada evaluasi tindak lanjut.</strong><p>Evaluasi agronomist yang sudah dicatat akan muncul di sini.</p></div>:
   <div className="plant-integrity-list">
    {items.map(item=>{
     const result=results[item.evaluationId];
     return <article key={item.evaluationId} className="plant-integrity-item">
      <div className="plant-integrity-item-main">
       <div><strong>{item.cropName} · {item.cycleName}</strong>
        <small>{dateLabel(item.evaluatedAt)} · Revisi {item.revisionNo} · {outcomeLabels[item.outcome]??item.outcome}</small></div>
       <span className={result?.status==="verified"?"state-pill state-active":"state-pill"}>
        {result?statusLabels[result.status]:"Belum diverifikasi"}
       </span>
      </div>
      <p>{item.summary}</p>
      <small className="muted">Evaluasi {item.evaluationId.slice(0,8)} · Schema {item.evidenceSchemaVersion}</small>
      {auditChains[item.evaluationId]&&<div className="plant-integrity-checks">
       <strong>Integritas rantai audit</strong>
       <span className={auditChains[item.evaluationId].chainStatus==="intact"?"state-pill state-active":"state-pill"}>
        {auditChains[item.evaluationId].chainStatus==="intact"?"Rantai utuh":
         auditChains[item.evaluationId].chainStatus==="tampered"?"Terdeteksi anomali":"Belum ada audit"}
       </span>
       <small>{auditChains[item.evaluationId].validEventCount} / {auditChains[item.evaluationId].eventCount} event valid · {auditChains[item.evaluationId].anomalyCount} anomali</small>
       {auditChains[item.evaluationId].anomalies.map(anomaly=><small key={anomaly.auditId}>
        Event #{anomaly.verificationNo}: {[
         !anomaly.sequenceMatches?"urutan":null,
         !anomaly.previousHashMatches?"hash sebelumnya":null,
         !anomaly.auditHashMatches?"hash event":null
        ].filter(Boolean).join(", ")}
       </small>)}
      </div>}
      {revisionContinuity[item.evaluationId]&&<div className="plant-integrity-checks">
       <strong>Kontinuitas revisi evaluasi</strong>
       <span className={revisionContinuity[item.evaluationId].continuityStatus==="intact"||revisionContinuity[item.evaluationId].continuityStatus==="single_revision"?"state-pill state-active":"state-pill"}>
        {revisionContinuity[item.evaluationId].continuityStatus}
       </span>
       <small>{revisionContinuity[item.evaluationId].revisionCount} revisi · {revisionContinuity[item.evaluationId].bridgeCount} bridge · {revisionContinuity[item.evaluationId].anomalyCount} anomali</small>
       {revisionContinuity[item.evaluationId].anomalies.map(finding=><small key={finding.evaluationId}>
        Revisi #{finding.revisionNo}: bridge {finding.bridgePresent?(finding.bridgeMatches?"valid":"tidak valid"):"hilang"} · audit {finding.internalAuditChainStatus}
       </small>)}
      </div>}
      {(auditHistory[item.evaluationId]??[]).length>0&&<div className="plant-integrity-checks">
       <strong>Riwayat verifikasi · {(auditHistory[item.evaluationId]??[]).length} event</strong>
       <ul>{(auditHistory[item.evaluationId]??[]).map(audit=><li key={audit.id}>
        <span>#{audit.verificationNo} · {dateLabel(audit.verifiedAt)}</span>
        <span>{statusLabels[audit.verificationStatus]??audit.verificationStatus}</span>
       </li>)}</ul>
       {(auditHistory[item.evaluationId]??[]).slice(0,3).map(audit=><div key={audit.id} className="plant-integrity-audit-hash">
        <small>SHA-256 #{audit.verificationNo}: <code>{audit.auditHash}</code></small>
        {audit.previousAuditHash&&<small>Prev: <code>{audit.previousAuditHash}</code></small>}
       </div>)}
      </div>}
      {result&&<div className="plant-integrity-checks">
       <strong>{result.checks.filter(check=>check.status==="pass").length} pemeriksaan lolos dari {result.checks.length}</strong>
       <ul>{result.checks.map(check=><li key={check.code}>
        <span>{check.code.replaceAll("_"," ")}</span><span>{check.status}</span>
       </li>)}</ul>
       {result.verifiedAt&&<small className="muted">Diperiksa {dateLabel(result.verifiedAt)}</small>}
       {result.message&&<small className="muted">{result.message}</small>}
      </div>}
      <div className="plant-integrity-actions">
       <button type="button" disabled={busyId!==null} onClick={()=>void verify(item)}>
        {busyId===item.evaluationId?"Menyimpan…":result?"Verifikasi ulang & catat audit":"Verifikasi & catat audit"}
       </button>
       {(auditHistory[item.evaluationId]??[]).length>0&&<button type="button" className="button-quiet"
        disabled={busyId!==null} onClick={()=>void verifyChain(item)}>
        Periksa rantai audit
       </button>}
       {(auditHistory[item.evaluationId]??[]).length>0&&<button type="button" className="button-quiet"
        disabled={busyId!==null} onClick={()=>void verifyRevisionContinuity(item)}>
        Periksa kontinuitas revisi
       </button>}
      </div>
     </article>;
    })}
   </div>}
  <small className="muted">Cakupan indeks: maksimal 25 evaluasi terbaru. Status yang belum diperiksa bukan berarti valid maupun rusak. Pemeriksaan ulang tidak mengubah data asli.</small>
 </section>;
}
