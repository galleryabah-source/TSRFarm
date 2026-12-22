"use client";
import {useCallback,useEffect,useState} from "react";
import {createSupabaseBrowserClient} from "@/lib/supabase/client";

type CaseRow={id:string;status:string;severity:string;symptom_summary:string;affected_plant_part:string;first_observed_at:string};
type Assessment={id:string;assessment_kind:string;diagnosis_method:string;candidate_causes:Array<{category:string;label:string;confidence?:number}>;evidence_summary:string;confidence:number|null;uncertainty_notes:string|null;reviewed_at:string|null};
type Envelope<T>={data:T;error?:{message?:string}};
const pretty=(v:string)=>v.replaceAll("_"," ");
const stamp=(v:string)=>new Date(v).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"});

export function PlantHealthPanel({tenantId,cycleId,role,cycleStatus}:{tenantId:string;cycleId:string;role:string;cycleStatus:string}){
 const [cases,setCases]=useState<CaseRow[]>([]);
 const [assessments,setAssessments]=useState<Record<string,Assessment[]>>({});
 const [selected,setSelected]=useState("");
 const [loading,setLoading]=useState(true);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState("");
 const [notice,setNotice]=useState("");
 const canWrite=["owner","admin","farm_manager","agronomist","field_worker"].includes(role);
 const canAssess=["owner","admin","agronomist"].includes(role);
 const base="/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/plant-health-cases";
 const request=useCallback(async<T,>(path:string,init?:RequestInit):Promise<T>=>{
  const supabase=createSupabaseBrowserClient();const {data,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;const token=data.session?.access_token;
  if(!token)throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
  const response=await fetch(path,{...init,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token,...(init?.headers??{})},cache:"no-store"});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error((payload as Envelope<unknown>).error?.message??"Permintaan gagal (HTTP "+response.status+").");
  return payload as T;
 },[]);
 const load=useCallback(async()=>{
  setLoading(true);setError("");
  try{const result=await request<Envelope<CaseRow[]>>(base);setCases(result.data);setSelected(current=>result.data.some(x=>x.id===current)?current:result.data[0]?.id??"");}
  catch(e){setError(e instanceof Error?e.message:"Kasus kesehatan tanaman gagal dimuat.");}finally{setLoading(false);}
 },[base,request]);
 useEffect(()=>{void load();},[load]);
 const loadAssessments=useCallback(async(id:string)=>{
  try{const result=await request<Envelope<Assessment[]>>(base+"/"+id+"/assessments");setAssessments(current=>({...current,[id]:result.data}));}
  catch(e){setError(e instanceof Error?e.message:"Riwayat penilaian gagal dimuat.");}
 },[base,request]);
 useEffect(()=>{if(selected&&!assessments[selected])void loadAssessments(selected);},[selected,assessments,loadAssessments]);
 async function createCase(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);setSaving(true);setError("");setNotice("");
  try{
   await request(base,{method:"POST",body:JSON.stringify({clientMutationId:crypto.randomUUID(),severity:String(data.get("severity")),affectedPlantPart:String(data.get("part")),symptomSummary:String(data.get("summary")).trim(),symptomDetails:String(data.get("details")??"").trim()||undefined,firstObservedAt:new Date(String(data.get("observedAt"))).toISOString()})});
   form.reset();await load();setNotice("Kasus berhasil dicatat.");
  }catch(e){setError(e instanceof Error?e.message:"Kasus gagal disimpan.");}finally{setSaving(false);}
 }
 async function addAssessment(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();if(!selected)return;const form=event.currentTarget;const data=new FormData(form);setSaving(true);setError("");setNotice("");
  try{
   await request(base+"/"+selected+"/assessments",{method:"POST",body:JSON.stringify({assessmentKind:String(data.get("kind")),diagnosisMethod:String(data.get("method")),candidateCauses:[{category:String(data.get("category")),label:String(data.get("cause")).trim(),confidence:Number(data.get("candidateConfidence"))/100}],evidenceSummary:String(data.get("evidence")).trim(),confidence:Number(data.get("confidence"))/100,uncertaintyNotes:String(data.get("uncertainty")??"").trim()||undefined})});
   form.reset();await loadAssessments(selected);await load();setNotice("Penilaian tersimpan. Tindakan lapangan tetap dicatat terpisah.");
  }catch(e){setError(e instanceof Error?e.message:"Penilaian gagal disimpan.");}finally{setSaving(false);}
 }
 const active=cases.find(x=>x.id===selected);const history=selected?(assessments[selected]??[]):[];
 return <section className="plant-health-panel" aria-labelledby="plant-health-title">
  <div className="plant-health-heading"><div><span className="eyebrow">PLANT HEALTH · EVIDENCE WORKFLOW</span><h3 id="plant-health-title">Kasus kesehatan tanaman</h3><p className="muted">Catat gejala, penilaian, dan bukti tindak lanjut.</p></div><button type="button" className="button-quiet" disabled={loading} onClick={()=>void load()}>Perbarui</button></div>
  {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="plant-health-notice" role="status">{notice}</p>}
  {canWrite&&cycleStatus==="active"&&<form className="plant-health-form" onSubmit={createCase}>
   <strong>Catat kasus baru</strong><div className="plant-health-form-grid">
    <label>Keparahan<select name="severity" defaultValue="moderate"><option value="unknown">Belum diketahui</option><option value="low">Rendah</option><option value="moderate">Sedang</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></label>
    <label>Bagian tanaman<select name="part" defaultValue="leaf"><option value="leaf">Daun</option><option value="stem">Batang</option><option value="root">Akar</option><option value="fruit">Buah</option><option value="flower">Bunga</option><option value="whole_plant">Seluruh tanaman</option><option value="soil">Tanah</option><option value="unknown">Belum diketahui</option></select></label>
    <label>Waktu diamati<input name="observedAt" type="datetime-local" required defaultValue={new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}/></label>
    <label className="plant-health-wide">Ringkasan gejala<input name="summary" minLength={3} maxLength={1000} required placeholder="Contoh: bercak cokelat pada daun bawah"/></label>
    <label className="plant-health-wide">Detail tambahan<textarea name="details" maxLength={8000} rows={2} placeholder="Pola sebaran, kondisi sekitar, umur tanaman, dan gejala lain."/></label>
   </div><button disabled={saving}>{saving?"Menyimpan…":"Simpan kasus"}</button>
  </form>}
  {loading?<p className="muted">Memuat kasus…</p>:cases.length===0?<p className="plant-health-empty">Belum ada kasus pada siklus ini.</p>:<div className="plant-health-layout">
   <div className="plant-health-case-list">{cases.map(item=><button type="button" key={item.id} className={selected===item.id?"plant-health-case active":"plant-health-case"} onClick={()=>setSelected(item.id)}>
    <span><strong>{item.symptom_summary}</strong><small>{stamp(item.first_observed_at)}</small></span><span className={"plant-health-severity severity-"+item.severity}>{pretty(item.severity)}</span>
   </button>)}</div>
   {active&&<div className="plant-health-detail"><strong>{active.symptom_summary}</strong><p className="muted">{pretty(active.affected_plant_part)} · {pretty(active.status)} · {stamp(active.first_observed_at)}</p>
    <h4>Riwayat penilaian</h4>{history.length===0?<p className="plant-health-empty">Belum ada penilaian. Diagnosis tidak dibuat otomatis.</p>:history.map(item=><article className="plant-health-assessment" key={item.id}>
     <div className="plant-health-assessment-top"><strong>{pretty(item.assessment_kind)}</strong><span>{pretty(item.diagnosis_method)}</span></div>
     <ul>{item.candidate_causes.map((cause,index)=><li key={index}>{cause.label} · {pretty(cause.category)}{cause.confidence!==undefined?" · "+Math.round(cause.confidence*100)+"%":""}</li>)}</ul>
     <p>{item.evidence_summary}</p>{item.uncertainty_notes&&<small>Ketidakpastian: {item.uncertainty_notes}</small>}
     {item.reviewed_at&&<small className="plant-health-reviewed">Ditinjau ahli · {stamp(item.reviewed_at)}</small>}
    </article>)}
    {canWrite&&<form className="plant-health-assessment-form" onSubmit={addAssessment}><strong>Tambah penilaian</strong><div className="plant-health-form-grid">
     <label>Jenis<select name="kind" defaultValue="differential"><option value="differential">Diagnosis banding</option><option value="inconclusive">Belum dapat disimpulkan</option>{canAssess&&<option value="confirmed">Terkonfirmasi</option>}</select></label>
     <label>Metode<select name="method" defaultValue="manual"><option value="manual">Manual</option><option value="ai_assisted">Berbantuan AI (catatan)</option>{canAssess&&<option value="expert_review">Tinjauan ahli</option>}</select></label>
     <label>Kategori<select name="category" defaultValue="unknown"><option value="unknown">Belum diketahui</option><option value="pest">Hama</option><option value="pathogen">Patogen / penyakit</option><option value="nutrient">Nutrisi</option><option value="water">Air / irigasi</option><option value="weather">Cuaca</option><option value="mechanical">Kerusakan mekanis</option><option value="other">Lainnya</option></select></label>
     <label>Nama dugaan<input name="cause" minLength={2} maxLength={180} required/></label>
     <label>Keyakinan kandidat (%)<input name="candidateConfidence" type="number" min="0" max="100" defaultValue="50"/></label>
     <label>Keyakinan penilaian (%)<input name="confidence" type="number" min="0" max="100" defaultValue="50"/></label>
     <label className="plant-health-wide">Dasar bukti<textarea name="evidence" required minLength={3} maxLength={4000} rows={2}/></label>
     <label className="plant-health-wide">Ketidakpastian / bukti lanjutan<textarea name="uncertainty" maxLength={2000} rows={2}/></label>
    </div><p className="plant-health-disclaimer">Hasil berbantuan AI adalah kandidat, bukan diagnosis terkonfirmasi. Tindakan pengendalian dicatat pada modul perlakuan.</p><button disabled={saving}>{saving?"Menyimpan…":"Simpan penilaian"}</button></form>}
   </div>}
  </div>}
 </section>;
}
