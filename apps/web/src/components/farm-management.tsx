"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { IndexedDbDeviceIdentityStore } from "../../../sync-client/src/browser-controller";
import { IndexedDbOutbox } from "../../../sync-client/src/outbox";
import { FarmOperations } from "./farm-operations";
import { PlantingCyclePerformanceComparison } from "./planting-cycle-performance-comparison";
import { FarmProductivityComparison } from "./farm-productivity-comparison";
import { CareCalendar } from "./care-calendar";
import { GrowthMonitoringTimeline } from "./growth-monitoring-timeline";
import { PlantHealthWorkflow } from "./plant-health-workflow";

type Farm = { id:string; name:string; regency?:string|null; areaValue?:number|null; areaUnit?:string|null };
type Plot = { id:string; farmId:string; name:string; status:string; areaValue?:number|null; areaUnit?:string|null; soilType?:string|null };
type Cycle = { id:string; plotId:string; cropId:string; cropName:string; cropCode:string; name:string; status:string; plantedOn?:string|null; expectedHarvestOn?:string|null; plotAreaValueSnapshot?:number|null; plotAreaUnitSnapshot?:string|null; currentStageId?:string|null; currentStageName?:string|null };
type Crop = { crop_id:string; code:string; name:string };
type Observation = { id:string; observedAt:string; summary?:string|null; notes?:string|null };
type FieldGuide = { cycleId:string; growthStages:Array<{id:string;code:string;name:string;sequenceNo:number;description?:string|null}>; metrics:Array<{id:string;code:string;name:string;valueType:"number"|"text"|"boolean";canonicalUnit?:string|null;description?:string|null;measurementMethod?:string|null}>; };
type ApiEnvelope<T> = { data:T; error?:{code?:string;message?:string} };

function uid() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function FarmManagement({ tenantId, role }: { tenantId:string; role:string }) {
  const [farms,setFarms]=useState<Farm[]>([]);
  const [plots,setPlots]=useState<Plot[]>([]);
  const [cycles,setCycles]=useState<Cycle[]>([]);
  const [crops,setCrops]=useState<Crop[]>([]);
  const [observations,setObservations]=useState<Observation[]>([]);
  const [fieldGuide,setFieldGuide]=useState<FieldGuide|null>(null);
  const [farmId,setFarmId]=useState("");
  const [plotId,setPlotId]=useState("");
  const [cycleId,setCycleId]=useState("");
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pendingCount,setPendingCount]=useState<number|null>(null);

  const request = useCallback(async <T,>(path:string, init:RequestInit={}) : Promise<T> => {
    const supabase=createSupabaseBrowserClient();
    const {data,error:authError}=await supabase.auth.getSession();
    if(authError) throw authError;
    const token=data.session?.access_token;
    if(!token) throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const response=await fetch(path,{...init,headers:{Authorization:`Bearer ${token}`,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error((payload as ApiEnvelope<unknown>).error?.message ?? `Permintaan gagal (HTTP ${response.status}).`);
    return payload as T;
  },[]);

  const refreshPendingCount=useCallback(async()=>{
    const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();
    const outbox=new IndexedDbOutbox(deviceId,tenantId);
    const pending=await outbox.pending(Date.now(),50);
    setPendingCount(pending.length);
  },[tenantId]);

  const loadFarms=useCallback(async()=>{
    const result=await request<ApiEnvelope<Farm[]>>(`/api/v1/tenants/${tenantId}/farms`);
    setFarms(result.data);
    setFarmId(current=>result.data.some(item=>item.id===current)?current:(result.data[0]?.id??""));
  },[request,tenantId]);

  const loadPlots=useCallback(async()=>{
    if(!farmId){setPlots([]);setPlotId("");return;}
    const result=await request<ApiEnvelope<Plot[]>>(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots`);
    setPlots(result.data);
    setPlotId(current=>result.data.some(item=>item.id===current)?current:(result.data[0]?.id??""));
  },[farmId,request,tenantId]);

  const loadCycles=useCallback(async()=>{
    if(!plotId){setCycles([]);setCycleId("");return;}
    const result=await request<ApiEnvelope<Cycle[]>>(`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`);
    setCycles(result.data);
    setCycleId(current=>result.data.some(item=>item.id===current)?current:(result.data[0]?.id??""));
  },[plotId,request,tenantId]);

  const loadObservations=useCallback(async()=>{
    if(!cycleId){setObservations([]);return;}
    const result=await request<ApiEnvelope<Observation[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/observations`);
    setObservations(result.data);
  },[cycleId,request,tenantId]);
  const loadFieldGuide=useCallback(async()=>{
    if(!cycleId){setFieldGuide(null);return;}
    const result=await request<ApiEnvelope<FieldGuide>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/field-guide`);
    setFieldGuide(result.data);
  },[cycleId,request,tenantId]);


  useEffect(()=>{let live=true;setLoading(true);setError("");Promise.all([
    request<ApiEnvelope<Crop[]>>("/api/v1/crops?limit=50"),
    loadFarms()
  ]).then(([cropResult])=>{if(live)setCrops(cropResult.data);}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat data.");}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[request,loadFarms]);
  useEffect(()=>{let live=true;loadPlots().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat plot.");});return()=>{live=false;};},[loadPlots]);
  useEffect(()=>{let live=true;loadCycles().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat siklus.");});return()=>{live=false;};},[loadCycles]);
  useEffect(()=>{let live=true;loadObservations().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat observasi.");});return()=>{live=false;};},[loadObservations]);
  useEffect(()=>{let live=true;loadFieldGuide().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat panduan tanaman.");});return()=>{live=false;};},[loadFieldGuide]);
  useEffect(()=>{let live=true;const refresh=()=>refreshPendingCount().catch(()=>{if(live)setPendingCount(null);});refresh();window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{live=false;window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[refreshPendingCount]);

  const activePlots=useMemo(()=>plots.filter(p=>p.status==="active"),[plots]);
  const selectedCycle=cycles.find(c=>c.id===cycleId)??null;
  const selectedPlot=plots.find(p=>p.id===plotId)??null;

  async function runAction(action:()=>Promise<void>, successMessage="Perubahan berhasil disimpan.") {
    setSaving(true);setError("");setNotice("");
    try{await action();setNotice(successMessage);}
    catch(e){setError(e instanceof Error?e.message:"Permintaan gagal.");}
    finally{setSaving(false);}
  }

  async function submit(event:FormEvent<HTMLFormElement>, action:()=>Promise<void>, successMessage?:string) {
    event.preventDefault();
    await runAction(action,successMessage);
  }

  return <section className="farm-management" aria-labelledby="farm-heading">
    <div className="farm-heading"><div><p className="eyebrow">PHASE 6.1.11 · OPERASIONAL</p><h2 id="farm-heading">Manajemen kebun</h2><p className="muted">Data operasional dimuat dari API tenant yang telah diverifikasi.</p>{pendingCount!==null&&<p className="muted">{pendingCount} observasi menunggu sinkronisasi pada perangkat ini.</p>}</div>
      <button className="button-quiet" type="button" onClick={()=>{setLoading(true);Promise.all([loadFarms(),loadPlots(),loadCycles(),loadObservations(),refreshPendingCount()]).catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang.")).finally(()=>setLoading(false));}}>Muat ulang</button>
    </div>
    <nav className="command-nav" aria-label="Navigasi operasional"><a href="#command-overview">Ringkasan</a><a href="#farm-structure">Kebun & Lahan</a><a href="#planting-cycles">Siklus Tanam</a><a href="#care-calendar">Kalender</a>{selectedCycle&&<><a href="#cycle-operations">Monitoring</a><a href="#growth-monitoring">Pertumbuhan</a><a href="#plant-health">Kesehatan</a><a href="#farm-operations">Panen & Keuangan</a></>}{farmId&&<a href="#farm-productivity">Produktivitas</a>}</nav>
{error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
    {loading?<div className="empty-state">Memuat data kebun…</div>:<>
      <section id="command-overview" className="command-overview" aria-labelledby="command-overview-title" aria-live="polite" aria-atomic="true">
        <div className="command-overview-heading"><div><p className="eyebrow">COMMAND CENTER · OPERASIONAL</p><h3 id="command-overview-title">Ringkasan aktivitas kebun</h3><p className="muted">{farms.length} kebun terdaftar · {selectedPlot?.name??"Belum ada petak terpilih"} · {selectedCycle?.name??"Belum ada siklus terpilih"}</p></div><span className="command-live-state"><i aria-hidden="true"/> Data tenant aktif</span></div>
        <div className="command-kpis"><article><span>Total kebun</span><strong>{farms.length}</strong><small>Organisasi terpilih</small></article><article><span>Petak aktif</span><strong>{activePlots.length}</strong><small>Dari {plots.length} petak pada kebun terpilih</small></article><article><span>Siklus pada petak</span><strong>{cycles.length}</strong><small>{cycles.filter(item=>item.status==="active").length} sedang berjalan pada petak terpilih</small></article><article><span>Observasi siklus</span><strong>{observations.length}</strong><small>{pendingCount===null?"Status antrean belum tersedia":`${pendingCount} menunggu sinkronisasi`}</small></article></div>
        <div className="command-focus"><div><span className="command-focus-label">FOKUS BUDIDAYA</span><strong>{selectedCycle?selectedCycle.cropName+" · "+selectedCycle.name:"Pilih siklus tanam"}</strong><small>{selectedCycle?`${selectedCycle.currentStageName??"Tahap belum ditentukan"} · Status ${selectedCycle.status}`:"Pilih kebun dan petak untuk melihat aktivitas budidaya."}</small></div><a href="#planting-cycles">Buka siklus tanam <span aria-hidden="true">→</span></a></div>
      </section>
      <div id="care-calendar"><CareCalendar tenantId={tenantId} /></div>
      <div id="farm-structure" className="farm-grid">
        <section className="farm-card"><h3>Farm / Kebun</h3>
          {farms.length===0?<p className="muted">Belum ada farm pada tenant ini.</p>:<div className="farm-list">{farms.map(f=><button key={f.id} type="button" className={farmId===f.id?"choice active":"choice"} onClick={()=>setFarmId(f.id)}><strong>{f.name}</strong><small>{f.regency||"Lokasi belum diisi"}{f.areaValue? ` · ${f.areaValue} ${f.areaUnit??""}`:""}</small></button>)}</div>}
          <form className="farm-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms`,{method:"POST",body:JSON.stringify({name:String(data.get("name")).trim(),timezone:"Asia/Jakarta"})});form.reset();await loadFarms();})}>
            <label>Tambah farm</label><input name="name" placeholder="Contoh: Kebun Percobaan TSRFARM" required maxLength={160}/><button disabled={saving}>Simpan farm</button>
          </form>
        </section>
        <section className="farm-card"><h3>Plot / Petak</h3>
          {!farmId?<p className="muted">Pilih atau buat farm terlebih dahulu.</p>:plots.length===0?<p className="muted">Belum ada plot pada farm ini.</p>:<div className="farm-list">{plots.map(p=><button key={p.id} type="button" className={plotId===p.id?"choice active":"choice"} onClick={()=>setPlotId(p.id)}><strong>{p.name}</strong><small>{p.status} · {p.areaValue&&p.areaUnit?`${p.areaValue} ${p.areaUnit}`:"Luas belum dicatat"} · {p.soilType||"Jenis tanah belum dicatat"}</small></button>)}</div>}
          {selectedPlot&&<form className="farm-form plot-area-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots/${selectedPlot.id}`,{method:"PATCH",body:JSON.stringify({areaValue:Number(data.get("areaValue")),areaUnit:String(data.get("areaUnit"))})});await loadPlots();},"Luas plot berhasil diperbarui.")}>
            <label>Luas plot terpilih · {selectedPlot.name}</label><div className="operations-fields"><input name="areaValue" type="number" min="0.0001" step="any" required defaultValue={selectedPlot.areaValue??""} placeholder="Luas"/><select name="areaUnit" defaultValue={selectedPlot.areaUnit??"m2"}><option value="m2">m²</option><option value="ha">Hektare</option><option value="acre">Acre</option></select></div><button disabled={saving}>Simpan luas plot</button>
          </form>}
          {farmId&&<form className="farm-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots`,{method:"POST",body:JSON.stringify({name:String(data.get("name")).trim(),areaValue:data.get("areaValue")?Number(data.get("areaValue")):undefined,areaUnit:data.get("areaValue")?String(data.get("areaUnit")):undefined})});form.reset();await loadPlots();})}>
            <label>Tambah plot</label><input name="name" placeholder="Contoh: Bedeng Cabai 01" required maxLength={160}/><div className="operations-fields"><input name="areaValue" type="number" min="0.0001" step="any" placeholder="Luas (opsional)"/><select name="areaUnit" defaultValue="m2"><option value="m2">m²</option><option value="ha">Hektare</option><option value="acre">Acre</option></select></div><button disabled={saving}>Simpan plot</button>
          </form>}
        </section>
      </div>
      {farmId&&<div id="farm-productivity"><FarmProductivityComparison tenantId={tenantId} farmId={farmId} role={role}/></div>}
      <section id="planting-cycles" className="farm-card farm-cycle-card"><div className="farm-section-heading"><div><h3>Siklus tanam</h3><p className="muted">Pilih plot untuk melihat siklus dan progres budidaya.</p></div>
        {plotId&&<form className="inline-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,{method:"POST",body:JSON.stringify({cropId:String(data.get("cropId")),name:String(data.get("name")).trim(),plantedOn:String(data.get("plantedOn"))||undefined})});form.reset();await loadCycles();})}>
          <select name="cropId" required defaultValue=""><option value="" disabled>Pilih tanaman</option>{crops.map(c=><option key={c.crop_id} value={c.crop_id}>{c.name}</option>)}</select><input name="name" placeholder="Nama siklus" required maxLength={160}/><input name="plantedOn" type="date" aria-label="Tanggal tanam"/><button disabled={saving||!activePlots.length}>Buat siklus</button>
        </form>}
      </div>
      {!plotId?<p className="muted">Pilih plot terlebih dahulu.</p>:cycles.length===0?<p className="muted">Belum ada siklus tanam pada plot ini.</p>:<div className="cycle-list">{cycles.map(c=><button key={c.id} type="button" className={cycleId===c.id?"cycle-item active":"cycle-item"} onClick={()=>setCycleId(c.id)}><span><strong>{c.name}</strong><small>{c.cropName} · {c.plantedOn??"Tanggal tanam belum diisi"}</small></span><span className={`state-pill state-${c.status}`}>{c.status}</span></button>)}</div>}
      {cycles.length>0&&<PlantingCyclePerformanceComparison tenantId={tenantId} cycles={cycles} role={role}/>}
      {selectedCycle&&<div id="cycle-operations" className="cycle-detail"><div><h4>{selectedCycle.name}</h4><p className="muted">{selectedCycle.cropName} · {selectedCycle.currentStageName??"Tahap belum ditetapkan"}</p></div>
        {selectedCycle.status==="planned"&&<button type="button" disabled={saving} onClick={()=>runAction(async()=>{await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,{method:"POST",body:JSON.stringify({status:"active"})});await loadCycles();})}>Aktifkan siklus</button>}
        {fieldGuide&&fieldGuide.growthStages.length>0&&selectedCycle.status==="active"&&<form className="stage-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,{method:"POST",body:JSON.stringify({stageId:String(data.get("stageId"))})});await loadCycles();})}>
          <label htmlFor="cycle-stage">Tahapan pertumbuhan</label><div className="inline-form"><select id="cycle-stage" name="stageId" defaultValue={selectedCycle.currentStageId??""} required><option value="" disabled>Pilih tahapan</option>{fieldGuide.growthStages.map(stage=><option key={stage.id} value={stage.id}>{stage.sequenceNo}. {stage.name}</option>)}</select><button disabled={saving}>Simpan tahapan</button></div>
        </form>}
        {selectedCycle.status==="active"&&<form className="observation-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);const metrics:Array<{cropMetricId:string;numericValue?:number;textValue?:string;booleanValue?:boolean;unit?:string}>=[];for(const metric of fieldGuide?.metrics??[]){const raw=String(data.get(`metric_${metric.id}`)??"").trim();if(!raw)continue;if(metric.valueType==="number"){const numericValue=Number(raw);if(Number.isFinite(numericValue))metrics.push({cropMetricId:metric.id,numericValue,unit:metric.canonicalUnit??undefined});}else if(metric.valueType==="boolean"){metrics.push({cropMetricId:metric.id,booleanValue:raw==="true"});}else{metrics.push({cropMetricId:metric.id,textValue:raw});}}const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();const outbox=new IndexedDbOutbox(deviceId,tenantId);const now=Date.now();await outbox.enqueue({operationId:uid(),type:"observation.create",payload:{cycleId,observedAt:new Date().toISOString(),summary:String(data.get("summary")).trim(),metrics},status:"pending",attempts:0,nextAttemptAt:now,createdAt:now});form.reset();await refreshPendingCount();}, "Observasi tersimpan di antrean lokal. Tekan Sinkronkan sekarang untuk mengirimnya ke server.")}>
          <label htmlFor="observation-summary">Catatan observasi</label><textarea id="observation-summary" name="summary" rows={3} maxLength={500} placeholder="Contoh: kondisi daun, hama, pertumbuhan, atau kebutuhan penyiraman…"/>
          {fieldGuide&&fieldGuide.metrics.length>0&&<div className="metric-entry"><h4>Metrik tanaman</h4>{fieldGuide.metrics.map(metric=><label className="metric-field" key={metric.id}>{metric.name}{metric.canonicalUnit? ` (${metric.canonicalUnit})`:""}{metric.description&&<small>{metric.description}</small>}{metric.valueType==="boolean"?<select name={`metric_${metric.id}`} defaultValue=""><option value="">Tidak dicatat</option><option value="true">Ya</option><option value="false">Tidak</option></select>:<input name={`metric_${metric.id}`} type={metric.valueType==="number"?"number":"text"} step={metric.valueType==="number"?"any":undefined} placeholder="Opsional"/>}</label>)}</div>}
          <button disabled={saving}>Simpan observasi</button>
        </form>}
        <div className="observation-list"><h4>Riwayat observasi</h4>{observations.length===0?<p className="muted">Belum ada observasi.</p>:observations.map(o=><article key={o.id}><time>{new Date(o.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</time><p>{o.summary||o.notes||"Observasi tanpa catatan"}</p></article>)}</div>
        <div id="growth-monitoring"><GrowthMonitoringTimeline tenantId={tenantId} cycleId={cycleId} /></div>
        <div id="plant-health"><PlantHealthWorkflow tenantId={tenantId} cycleId={cycleId} role={role} /></div>
        <div id="farm-operations"><FarmOperations tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} cropId={selectedCycle.cropId} plantedOn={selectedCycle.plantedOn} plotAreaValue={selectedPlot?.areaValue??null} plotAreaUnit={selectedPlot?.areaUnit??null} growthStages={fieldGuide?.growthStages??[]}/></div>
      </div>}
      </section>
    </>}
    <p className="farm-footnote">Observasi disimpan ke antrean IndexedDB yang dipisahkan berdasarkan tenant dan perangkat. Sinkronisasi ke server tetap manual. Penciptaan farm, plot, dan siklus serta pemuatan data masih memerlukan koneksi.</p>
  </section>;
}
