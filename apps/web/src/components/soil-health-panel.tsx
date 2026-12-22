"use client";
import {useCallback,useEffect,useState} from "react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";
type Sample={id:string;sample_code:string;sampled_at:string;sample_status:string;sample_depth_cm:number|null;sampling_method:string;laboratory_name:string|null};
type Result={id:string;parameter_code:string;parameter_label:string;numeric_value:string|number;unit:string;analytical_method:string;reference_min:string|number|null;reference_max:string|number|null;result_quality:string;reported_at:string};
type EvidenceClaim={id:string;statement:string;topic_code:string;domain:string;risk_class:string;evidence_class:string;unit_code:string|null;sources:Array<{document:string;source:string;publisher:string|null;url:string|null;locator:string;trustTier:number}>};
type ClaimEvaluation={measurementId:string;claimId:string;parameterCode:string;status:"below_claimed_range"|"within_claimed_range"|"above_claimed_range";observedValue:number;unit:string;claimedMinimum:number|null;claimedMaximum:number|null;claimStatement:string;riskClass:string;comparisonBasis:"exact_parameter_and_unit_match"};
type EvidenceContext={sample:{crop_name:string|null;growth_stage_name:string|null;sample_code:string};measurements:Result[];approvedKnowledge:EvidenceClaim[];claimEvaluations:ClaimEvaluation[];ruleEngineVersion:string;interpretationStatus:string;decisionBoundary:string};
type Envelope<T>={data:T;error?:{message?:string}};
const date=(v:string)=>new Date(v).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"});
export function SoilHealthPanel({tenantId,plotId,cycleId,role}:{tenantId:string;plotId:string;cycleId:string;role:string}){
 const [samples,setSamples]=useState<Sample[]>([]);const [results,setResults]=useState<Record<string,Result[]>>({});
 const [selected,setSelected]=useState("");const [loading,setLoading]=useState(true);const [saving,setSaving]=useState(false);const [error,setError]=useState("");const [notice,setNotice]=useState("");const [evidence,setEvidence]=useState<Record<string,EvidenceContext>>({});const [evidenceLoading,setEvidenceLoading]=useState(false);
 const canWrite=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const canReport=["owner","admin","agronomist"].includes(role);
 const base="/api/v1/tenants/"+tenantId+"/plots/"+plotId+"/soil-samples";
 const request=useCallback(async<T,>(path:string,init?:RequestInit):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();const {data,error:authError}=await supabase.auth.getSession();if(authError)throw authError;
  const token=data.session?.access_token;if(!token)throw new Error("Sesi login tidak tersedia.");
  const response=await fetch(path,{...init,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token,...(init?.headers??{})},cache:"no-store"});
  const payload=await response.json().catch(()=>({}));if(!response.ok)throw new Error((payload as Envelope<unknown>).error?.message??"Permintaan gagal (HTTP "+response.status+").");
  return payload as T;
 },[]);
 const load=useCallback(async()=>{setLoading(true);setError("");try{const r=await request<Envelope<Sample[]>>(base);setSamples(r.data);setSelected(x=>r.data.some(s=>s.id===x)?x:r.data[0]?.id??"");}catch(e){setError(e instanceof Error?e.message:"Sampel tanah gagal dimuat.");}finally{setLoading(false);}},[base,request]);
 useEffect(()=>{void load();},[load]);
 const loadResults=useCallback(async(id:string)=>{try{const r=await request<Envelope<Result[]>>(base+"/"+id+"/results");setResults(x=>({...x,[id]:r.data}));}catch(e){setError(e instanceof Error?e.message:"Hasil uji tanah gagal dimuat.");}},[base,request]);
 useEffect(()=>{if(selected&&!results[selected])void loadResults(selected);},[selected,results,loadResults]);
 async function loadEvidence(){if(!selected)return;setEvidenceLoading(true);setError("");try{const result=await request<Envelope<EvidenceContext>>(base+"/"+selected+"/interpretation-context");setEvidence(x=>({...x,[selected]:result.data}));}catch(e){setError(e instanceof Error?e.message:"Konteks bukti agronomi gagal dimuat.");}finally{setEvidenceLoading(false);}}
 async function createSample(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget;const d=new FormData(form);setSaving(true);setError("");setNotice("");try{
  await request(base,{method:"POST",body:JSON.stringify({clientMutationId:crypto.randomUUID(),sampleCode:String(d.get("code")).trim(),plantingCycleId:cycleId||undefined,sampledAt:new Date(String(d.get("sampledAt"))).toISOString(),sampleDepthCm:Number(d.get("depth"))||undefined,samplingMethod:String(d.get("method")),sampleNotes:String(d.get("notes")??"").trim()||undefined})});
  form.reset();await load();setNotice("Sampel tanah berhasil dicatat.");
 }catch(x){setError(x instanceof Error?x.message:"Sampel gagal disimpan.");}finally{setSaving(false);}}
 async function addResult(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!selected)return;const form=e.currentTarget;const d=new FormData(form);setSaving(true);setError("");setNotice("");try{
  await request(base+"/"+selected+"/results",{method:"POST",body:JSON.stringify({parameterCode:String(d.get("parameter")),parameterLabel:String(d.get("label")).trim(),numericValue:Number(d.get("value")),unit:String(d.get("unit")).trim(),analyticalMethod:String(d.get("method")).trim(),referenceMin:String(d.get("min")??"")===""?undefined:Number(d.get("min")),referenceMax:String(d.get("max")??"")===""?undefined:Number(d.get("max")),resultQuality:"reported",provenance:{source:"manual_lab_entry"}})});
  form.reset();await loadResults(selected);await load();setNotice("Hasil uji ditambahkan dengan metode dan satuannya.");
 }catch(x){setError(x instanceof Error?x.message:"Hasil uji gagal disimpan.");}finally{setSaving(false);}}
 const current=samples.find(s=>s.id===selected);const history=selected?results[selected]??[]:[];
 return <section className="soil-health-panel" aria-labelledby="soil-health-title">
  <div className="soil-health-heading"><div><span className="eyebrow">SOIL HEALTH · LAB EVIDENCE</span><h3 id="soil-health-title">Kesehatan tanah</h3><p className="muted">Sampel, hasil pengujian, metode analisis, dan satuan.</p></div><button type="button" className="button-quiet" onClick={()=>void load()} disabled={loading}>Perbarui</button></div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="soil-health-notice" role="status">{notice}</p>}
  {canWrite&&<form className="soil-health-form" onSubmit={createSample}><strong>Catat sampel tanah</strong><div className="soil-health-form-grid">
   <label>Kode sampel<input name="code" required minLength={2} maxLength={80} placeholder="Contoh: SOIL-PLOT-A-001"/></label>
   <label>Waktu pengambilan<input name="sampledAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
   <label>Kedalaman (cm)<input name="depth" type="number" min="0" max="500" step="0.1" defaultValue="20"/></label>
   <label>Metode<select name="method" defaultValue="composite"><option value="composite">Komposit</option><option value="grid">Grid</option><option value="zone">Zona</option><option value="point">Titik</option><option value="laboratory_protocol">Protokol laboratorium</option><option value="other">Lainnya</option></select></label>
   <label className="soil-health-wide">Catatan<textarea name="notes" rows={2} maxLength={4000}/></label>
  </div><button disabled={saving}>{saving?"Menyimpan…":"Simpan sampel"}</button></form>}
  {loading?<p className="muted">Memuat sampel…</p>:samples.length===0?<p className="soil-health-empty">Belum ada sampel tanah pada plot ini.</p>:<div className="soil-health-layout">
   <div className="soil-health-list">{samples.map(s=><button type="button" key={s.id} className={selected===s.id?"soil-health-sample active":"soil-health-sample"} onClick={()=>setSelected(s.id)}><span><strong>{s.sample_code}</strong><small>{date(s.sampled_at)}</small></span><span className="soil-health-status">{s.sample_status}</span></button>)}</div>
   {current&&<div className="soil-health-detail"><strong>{current.sample_code}</strong><p className="muted">{current.sample_depth_cm??"—"} cm · {current.sampling_method} · {current.sample_status}</p>
    <h4>Hasil pengujian</h4>{history.length===0?<p className="soil-health-empty">Belum ada hasil laboratorium.</p>:<div className="soil-health-results">{history.map(r=><article key={r.id}><strong>{r.parameter_label}</strong><b>{r.numeric_value} {r.unit}</b><small>{r.analytical_method}</small>{(r.reference_min!==null||r.reference_max!==null)&&<small>Rentang referensi: {r.reference_min??"—"} – {r.reference_max??"—"} {r.unit}</small>}</article>)}</div>}
    {canReport&&<div className="soil-health-evidence">
     <div className="soil-health-evidence-heading"><div><strong>Evidence review agronomi</strong><p className="muted">Bandingkan hasil uji dengan klaim pengetahuan yang sudah disetujui dan masih berlaku.</p></div><button type="button" className="button-quiet" disabled={evidenceLoading} onClick={()=>void loadEvidence()}>{evidenceLoading?"Memuat…":"Tinjau bukti"}</button></div>
     {evidence[selected]&&<div className="soil-health-evidence-body">
      <p><strong>Status:</strong> {evidence[selected].interpretationStatus.replaceAll("_"," ")}</p>
      <p className="soil-health-disclaimer">{evidence[selected].decisionBoundary}</p>
      {evidence[selected].sample.crop_name&&<p><strong>Komoditas:</strong> {evidence[selected].sample.crop_name}{evidence[selected].sample.growth_stage_name?" · "+evidence[selected].sample.growth_stage_name:""}</p>}
      <section className="soil-health-evaluations">
       <strong>Perbandingan rentang berbasis bukti</strong>
       <small>Mesin aturan {evidence[selected].ruleEngineVersion}. Hanya parameter dan satuan yang cocok persis yang dibandingkan.</small>
       {evidence[selected].claimEvaluations.length===0?<p className="soil-health-empty">Belum ada aturan rentang yang dapat dibandingkan. Pastikan klaim memiliki applicability.soil_parameter_code dan satuan yang sama dengan hasil laboratorium.</p>:evidence[selected].claimEvaluations.map((evaluation,index)=><article className="soil-health-evaluation" key={evaluation.measurementId+"-"+evaluation.claimId+"-"+index}>
        <div><strong>{evaluation.parameterCode}</strong><span>{evaluation.status==="below_claimed_range"?"Di bawah rentang klaim":evaluation.status==="above_claimed_range"?"Di atas rentang klaim":"Dalam rentang klaim"}</span></div>
        <p>Hasil: {evaluation.observedValue} {evaluation.unit} · Rentang: {evaluation.claimedMinimum??"—"} sampai {evaluation.claimedMaximum??"—"} {evaluation.unit}</p>
        <small>{evaluation.claimStatement}</small>
       </article>)}
      </section>
      {evidence[selected].approvedKnowledge.length===0?<p className="soil-health-empty">Belum ditemukan klaim soil/nutrition yang memenuhi persyaratan publikasi, validitas, dan bukti aktif untuk komoditas ini.</p>:evidence[selected].approvedKnowledge.map(claim=><article className="soil-health-claim" key={claim.id}>
       <div><strong>{claim.topic_code}</strong><span>{claim.risk_class} · {claim.evidence_class}</span></div><p>{claim.statement}</p>
       {claim.sources.map((source,index)=><small key={index}>{source.source}{source.publisher?" · "+source.publisher:""} · {source.locator}{source.url?" · "+source.url:""}</small>)}
      </article>)}
     </div>}
    </div>}
    {canReport&&<form className="soil-health-result-form" onSubmit={addResult}><strong>Input hasil uji</strong><div className="soil-health-form-grid">
     <label>Parameter<select name="parameter" defaultValue="ph_water"><option value="ph_water">pH H₂O</option><option value="ph_kcl">pH KCl</option><option value="organic_matter">Bahan organik</option><option value="organic_carbon">Karbon organik</option><option value="nitrogen_total">Nitrogen total</option><option value="nitrogen_available">Nitrogen tersedia</option><option value="phosphorus_available">Fosfor tersedia</option><option value="potassium_available">Kalium tersedia</option><option value="cec">Kapasitas tukar kation</option><option value="electrical_conductivity">Konduktivitas listrik</option><option value="moisture">Kelembapan</option><option value="other">Lainnya</option></select></label>
     <label>Nama parameter<input name="label" required defaultValue="pH H2O"/></label>
     <label>Nilai<input name="value" type="number" step="any" required/></label><label>Satuan<input name="unit" required placeholder="pH, %, mg/kg"/></label>
     <label>Metode analisis<input name="method" required placeholder="Metode laboratorium"/></label>
     <label>Referensi minimum<input name="min" type="number" step="any"/></label><label>Referensi maksimum<input name="max" type="number" step="any"/></label>
    </div><p className="soil-health-disclaimer">Nilai dicatat bersama metode dan satuan. Rekomendasi pupuk belum diterbitkan otomatis dari satu parameter.</p><button disabled={saving}>{saving?"Menyimpan…":"Simpan hasil uji"}</button></form>}
   </div>}
  </div>}
 </section>;
}
