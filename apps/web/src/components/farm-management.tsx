"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { IndexedDbDeviceIdentityStore } from "../../../sync-client/src/browser-controller";
import { IndexedDbOutbox } from "../../../sync-client/src/outbox";
import { FarmOperations } from "./farm-operations";
import { PlantHealthPanel } from "./plant-health-panel";

type Farm = { id:string; name:string; regency?:string|null; areaValue?:number|null; areaUnit?:string|null };
type Plot = { id:string; farmId:string; name:string; status:string; areaValue?:number|null; areaUnit?:string|null; soilType?:string|null };
type Cycle = { id:string; plotId:string; cropId:string; cropName:string; cropCode:string; name:string; status:string; plantedOn?:string|null; expectedHarvestOn?:string|null; currentStageId?:string|null; currentStageName?:string|null };
type Crop = { crop_id:string; code:string; name:string };
type ObservationMetric = { cropMetricId:string; numericValue?:number|string|null; textValue?:string|null; booleanValue?:boolean|null; unit?:string|null };
type Observation = { id:string; observedAt:string; summary?:string|null; notes?:string|null; growthStageId?:string|null; growthStageName?:string|null; sourceCareTaskId?:string|null; metrics?:ObservationMetric[] };
type CareTaskOption = { id:string; title:string; status:string; taskType:string; completedAt?:string|null };
type FieldGuide = { cycleId:string; growthStages:Array<{id:string;code:string;name:string;sequenceNo:number;description?:string|null}>; metrics:Array<{id:string;code:string;name:string;valueType:"number"|"text"|"boolean";canonicalUnit?:string|null;description?:string|null;measurementMethod?:string|null}>; };
type ApiEnvelope<T> = { data:T; error?:{code?:string;message?:string} };
type RecoveryIntelligenceData = {
  cycle:{id:string;cropName:string;varietyName?:string|null};
  metricTrends:Array<{
    cropMetricId:string;metricCode:string;metricName:string;unit:string;
    points:Array<{observationId:string;observedAt:string;value:string;unit?:string|null;growthStageId?:string|null;growthStageName?:string|null}>;
    assessment:{status:string;signal:string;reason?:string};
    interpretationEvidence?:{sourceReference?:string|null;reviewedBy?:string|null;reviewedAt?:string|null;growthStageName?:string|null}|null;
  }>;
  careEvaluations:Array<{evaluationId:string;careTaskTitle:string;outcome:string;summary:string;uncertaintyNotes?:string|null;evaluatedAt:string}>;
  guardrails:{numericDeltaIsNotDiagnosis:boolean;automatedTreatmentRecommendations:boolean;legacyObservationStageMayBeUnknown:boolean};
};
type CommandCenterData = {
  asOf:string;
  cycleSummary:{total:number;planned:number;active:number;harvested:number;failed:number;cancelled:number};
  careAlerts:{overdue:number;dueNext7Days:number;urgentOpen:number;overdueItems:Array<{id:string;title:string;priority:string;dueAt:string;plantingCycleName:string}>}|null;
  inputInventory:{activeItems:number;lowStockCount:number;lowStockItems:Array<{id:string;name:string;sku:string;quantityUnit:string;quantityOnHand:string|number;reorderLevel:string|number}>}|null;
  harvestStock:Array<{unit:string;lots:number;received:string|number;available:string|number;sold:string|number}>|null;
  financials:Array<{currency:string;totalCost:string|number;totalRevenue:string|number;grossMargin:string;entryCount:number}>|null;
  recentSales:Array<{id:string;quantity:string|number;amount:string|number;currency:string;buyerName?:string|null;soldAt:string;plantingCycleName:string}>|null;
  access:{care:boolean;finance:boolean};
};

function uid() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function FarmManagement({ tenantId, role }: { tenantId:string; role:string }) {
  const [farms,setFarms]=useState<Farm[]>([]);
  const [plots,setPlots]=useState<Plot[]>([]);
  const [cycles,setCycles]=useState<Cycle[]>([]);
  const [crops,setCrops]=useState<Crop[]>([]);
  const [observations,setObservations]=useState<Observation[]>([]);
  const [completedCareTasks,setCompletedCareTasks]=useState<CareTaskOption[]>([]);
  const [fieldGuide,setFieldGuide]=useState<FieldGuide|null>(null);
  const [farmId,setFarmId]=useState("");
  const [plotId,setPlotId]=useState("");
  const [cycleId,setCycleId]=useState("");
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pendingCount,setPendingCount]=useState<number|null>(null);
  const [commandCenter,setCommandCenter]=useState<CommandCenterData|null>(null);
  const [recoveryIntelligence,setRecoveryIntelligence]=useState<RecoveryIntelligenceData|null>(null);
  const [recoveryLoading,setRecoveryLoading]=useState(false);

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

  const loadCommandCenter=useCallback(async()=>{
    const result=await request<ApiEnvelope<CommandCenterData>>(`/api/v1/tenants/${tenantId}/command-center`);
    setCommandCenter(result.data);
  },[request,tenantId]);
  const loadRecoveryIntelligence=useCallback(async()=>{
    if(!cycleId){setRecoveryIntelligence(null);return;}
    setRecoveryLoading(true);
    try{
      const result=await request<ApiEnvelope<RecoveryIntelligenceData>>(
        `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=50`
      );
      setRecoveryIntelligence(result.data);
    }finally{setRecoveryLoading(false);}
  },[cycleId,request,tenantId]);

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
  const loadCompletedCareTasks=useCallback(async()=>{
    if(!cycleId){setCompletedCareTasks([]);return;}
    try{
      const result=await request<ApiEnvelope<CareTaskOption[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/care-tasks`);
      setCompletedCareTasks(result.data.filter(task=>task.status==="completed"));
    }catch{
      setCompletedCareTasks([]);
    }
  },[cycleId,request,tenantId]);


  useEffect(()=>{let live=true;setLoading(true);setError("");Promise.all([
    request<ApiEnvelope<Crop[]>>("/api/v1/crops?limit=50"),
    loadFarms(),
    loadCommandCenter()
  ]).then(([cropResult])=>{if(live)setCrops(cropResult.data);}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat data.");}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[request,loadFarms,loadCommandCenter]);
  useEffect(()=>{let live=true;loadPlots().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat plot.");});return()=>{live=false;};},[loadPlots]);
  useEffect(()=>{let live=true;loadCycles().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat siklus.");});return()=>{live=false;};},[loadCycles]);
  useEffect(()=>{let live=true;loadObservations().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat observasi.");});return()=>{live=false;};},[loadObservations]);
  useEffect(()=>{let live=true;loadFieldGuide().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat panduan tanaman.");});return()=>{live=false;};},[loadFieldGuide]);
  useEffect(()=>{let live=true;loadCompletedCareTasks().catch(()=>{if(live)setCompletedCareTasks([]);});return()=>{live=false;};},[loadCompletedCareTasks]);
  useEffect(()=>{let live=true;if(!cycleId){setRecoveryIntelligence(null);setRecoveryLoading(false);return()=>{live=false;};}setRecoveryLoading(true);request<ApiEnvelope<RecoveryIntelligenceData>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=50`).then(result=>{if(live)setRecoveryIntelligence(result.data);}).catch(e=>{if(live){setRecoveryIntelligence(null);setError(e instanceof Error?e.message:"Gagal memuat Recovery Intelligence.");}}).finally(()=>{if(live)setRecoveryLoading(false);});return()=>{live=false;};},[cycleId,request,tenantId]);
  useEffect(()=>{let live=true;const refresh=()=>refreshPendingCount().catch(()=>{if(live)setPendingCount(null);});refresh();window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{live=false;window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[refreshPendingCount]);
  useEffect(()=>{const refresh=()=>loadRecoveryIntelligence().catch(e=>setError(e instanceof Error?e.message:"Gagal memperbarui Recovery Intelligence."));window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[loadRecoveryIntelligence]);

  const activePlots=useMemo(()=>plots.filter(p=>p.status==="active"),[plots]);
  const selectedCycle=cycles.find(c=>c.id===cycleId)??null;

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
      <button className="button-quiet" type="button" onClick={()=>{setLoading(true);Promise.all([loadFarms(),loadPlots(),loadCycles(),loadObservations(),refreshPendingCount(),loadCommandCenter(),loadRecoveryIntelligence()]).catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang.")).finally(()=>setLoading(false));}}>Muat ulang</button>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
    {commandCenter&&<section className="command-center" aria-labelledby="command-center-heading">
      <div className="command-center-heading"><div><p className="eyebrow">COMMAND CENTER · LIVE TENANT READ MODEL</p><h3 id="command-center-heading">Ringkasan operasional kebun</h3><p className="muted">Pembaruan data: {new Date(commandCenter.asOf).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</p></div><button type="button" className="button-quiet" onClick={()=>Promise.all([loadCommandCenter(),loadRecoveryIntelligence()]).catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ringkasan operasional."))}>Perbarui ringkasan</button></div>
      <div className="command-center-metrics">
        <article><span>Total siklus</span><strong>{commandCenter.cycleSummary.total}</strong><small>{commandCenter.cycleSummary.active} aktif · {commandCenter.cycleSummary.planned} direncanakan</small></article>
        <article><span>Tugas terlambat</span><strong>{commandCenter.careAlerts?.overdue??"—"}</strong><small>{commandCenter.careAlerts?.urgentOpen??"—"} prioritas mendesak</small></article>
        <article><span>Stok input menipis</span><strong>{commandCenter.inputInventory?.lowStockCount??"—"}</strong><small>{commandCenter.inputInventory?.activeItems??"—"} item aktif</small></article>
        <article><span>Kelompok stok panen</span><strong>{commandCenter.harvestStock?.length??"—"}</strong><small>Saldo tersedia ditampilkan terpisah menurut satuan</small></article>
      </div>
      <div className="command-center-grid">
        {commandCenter.financials&&<section><h4>Ekonomi usaha tani</h4>{commandCenter.financials.length===0?<p className="muted">Belum ada transaksi.</p>:commandCenter.financials.map(item=><article key={item.currency}><strong>{item.currency} · {Number(item.grossMargin).toLocaleString("id-ID")}</strong><small>Margin kotor · Biaya {Number(item.totalCost).toLocaleString("id-ID")} · Pendapatan {Number(item.totalRevenue).toLocaleString("id-ID")}</small></article>)}</section>}
        {commandCenter.careAlerts&&<section><h4>Perlu tindak lanjut</h4><p>{commandCenter.careAlerts.dueNext7Days} tugas jatuh tempo 7 hari ke depan</p>{commandCenter.careAlerts.overdueItems.length===0?<p className="muted">Tidak ada tugas terlambat.</p>:commandCenter.careAlerts.overdueItems.slice(0,5).map(task=><article key={task.id}><strong>{task.title}</strong><small>{task.plantingCycleName} · Tenggat {new Date(task.dueAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</small></article>)}</section>}
        {commandCenter.inputInventory&&<section><h4>Stok sarana produksi</h4>{commandCenter.inputInventory.lowStockItems.length===0?<p className="muted">Tidak ada stok di bawah batas minimum.</p>:commandCenter.inputInventory.lowStockItems.slice(0,6).map(item=><article key={item.id}><strong>{item.name}</strong><small>{Number(item.quantityOnHand).toLocaleString("id-ID")} {item.quantityUnit} · batas minimum {Number(item.reorderLevel).toLocaleString("id-ID")}</small></article>)}</section>}
        {commandCenter.harvestStock&&<section><h4>Persediaan hasil panen</h4>{commandCenter.harvestStock.length===0?<p className="muted">Belum ada panen diterima sebagai stok.</p>:commandCenter.harvestStock.map(item=><article key={item.unit}><strong>{Number(item.available).toLocaleString("id-ID")} {item.unit} tersedia</strong><small>{Number(item.received).toLocaleString("id-ID")} diterima · {Number(item.sold).toLocaleString("id-ID")} terjual</small></article>)}</section>}
        {commandCenter.recentSales&&<section><h4>Penjualan terbaru</h4>{commandCenter.recentSales.length===0?<p className="muted">Belum ada penjualan tercatat.</p>:commandCenter.recentSales.slice(0,5).map(sale=><article key={sale.id}><strong>{Number(sale.amount).toLocaleString("id-ID")} {sale.currency}</strong><small>{Number(sale.quantity).toLocaleString("id-ID")} · {sale.plantingCycleName} · {sale.buyerName||"Pembeli tidak dicantumkan"}</small><small>{new Date(sale.soldAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</small></article>)}</section>}
      </div>
      {selectedCycle&&<section className="command-center-recovery" aria-label="Recovery Intelligence siklus terpilih">
        <div className="command-center-recovery-heading">
          <div><h4>Recovery Intelligence · {selectedCycle.name}</h4><p className="muted">Bukti observasi, fase historis, dan evaluasi perawatan pada siklus terpilih.</p></div>
          <button type="button" className="button-quiet" onClick={()=>loadRecoveryIntelligence().catch(e=>setError(e instanceof Error?e.message:"Gagal memperbarui Recovery Intelligence."))}>Perbarui</button>
        </div>
        {recoveryLoading?<p className="muted">Memuat bukti pemulihan tanaman…</p>:!recoveryIntelligence?<p className="muted">Data Recovery Intelligence belum tersedia.</p>:<>
          {recoveryIntelligence.metricTrends.length===0?<p className="muted">Belum ada observasi numerik kanonis untuk dianalisis.</p>:<div className="recovery-metric-list">
            {recoveryIntelligence.metricTrends.map(metric=>{
              const latest=metric.points[metric.points.length-1];
              const observeOnly=metric.assessment.status==="observe_only";
              return <article key={metric.cropMetricId}>
                <div><strong>{metric.metricName}</strong><small>{latest?new Date(latest.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}):"Belum ada titik observasi"}</small></div>
                <div className="recovery-metric-value"><strong>{latest?Number(latest.value).toLocaleString("id-ID"):"—"} {metric.unit}</strong><small>{latest?.growthStageName??"Fase historis belum tercatat"}</small></div>
                <p>{observeOnly?"Observe only · belum ada interpretasi agronomi disetujui yang cocok":metric.assessment.signal.replaceAll("_"," ")}</p>
                {metric.interpretationEvidence?.sourceReference&&<small className="muted">Sumber: {metric.interpretationEvidence.sourceReference} · Ditinjau {metric.interpretationEvidence.reviewedBy??"reviewer tidak dicantumkan"}</small>}
              </article>;
            })}
          </div>}
          <div className="recovery-evaluation-list"><strong>Evaluasi hasil perawatan</strong>
            {recoveryIntelligence.careEvaluations.length===0?<p className="muted">Belum ada evaluasi hasil perawatan oleh agronom.</p>:recoveryIntelligence.careEvaluations.slice(0,3).map(item=><article key={item.evaluationId}><strong>{item.careTaskTitle} · {item.outcome}</strong><small>{item.summary}</small>{item.uncertaintyNotes&&<small className="muted">Catatan ketidakpastian: {item.uncertaintyNotes}</small>}</article>)}
          </div>
          <p className="recovery-guardrail">Perubahan angka bukan diagnosis atau bukti keberhasilan. TSRFarm tidak membuat tindakan perawatan otomatis dari ringkasan ini.</p>
        </>}
      </section>}
    </section>}
    {loading?<div className="empty-state">Memuat data kebun…</div>:<>
      <div className="farm-metrics">
        <article><span>Farm</span><strong>{farms.length}</strong></article>
        <article><span>Plot aktif</span><strong>{activePlots.length}</strong></article>
        <article><span>Siklus tanam</span><strong>{cycles.length}</strong></article>
        <article><span>Observasi</span><strong>{observations.length}</strong></article>
      </div>
      <div className="farm-grid">
        <section className="farm-card"><h3>Farm / Kebun</h3>
          {farms.length===0?<p className="muted">Belum ada farm pada tenant ini.</p>:<div className="farm-list">{farms.map(f=><button key={f.id} type="button" className={farmId===f.id?"choice active":"choice"} onClick={()=>setFarmId(f.id)}><strong>{f.name}</strong><small>{f.regency||"Lokasi belum diisi"}{f.areaValue? ` · ${f.areaValue} ${f.areaUnit??""}`:""}</small></button>)}</div>}
          <form className="farm-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms`,{method:"POST",body:JSON.stringify({name:String(data.get("name")).trim(),timezone:"Asia/Jakarta"})});form.reset();await loadFarms();})}>
            <label>Tambah farm</label><input name="name" placeholder="Contoh: Kebun Percobaan TSRFARM" required maxLength={160}/><button disabled={saving}>Simpan farm</button>
          </form>
        </section>
        <section className="farm-card"><h3>Plot / Petak</h3>
          {!farmId?<p className="muted">Pilih atau buat farm terlebih dahulu.</p>:plots.length===0?<p className="muted">Belum ada plot pada farm ini.</p>:<div className="farm-list">{plots.map(p=><button key={p.id} type="button" className={plotId===p.id?"choice active":"choice"} onClick={()=>setPlotId(p.id)}><strong>{p.name}</strong><small>{p.status} · {p.soilType||"Jenis tanah belum dicatat"}</small></button>)}</div>}
          {farmId&&<form className="farm-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots`,{method:"POST",body:JSON.stringify({name:String(data.get("name")).trim()})});form.reset();await loadPlots();})}>
            <label>Tambah plot</label><input name="name" placeholder="Contoh: Bedeng Cabai 01" required maxLength={160}/><button disabled={saving}>Simpan plot</button>
          </form>}
        </section>
      </div>
      <section className="farm-card farm-cycle-card"><div className="farm-section-heading"><div><h3>Siklus tanam</h3><p className="muted">Pilih plot untuk melihat siklus dan progres budidaya.</p></div>
        {plotId&&<form className="inline-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,{method:"POST",body:JSON.stringify({cropId:String(data.get("cropId")),name:String(data.get("name")).trim(),plantedOn:String(data.get("plantedOn"))||undefined})});form.reset();await loadCycles();})}>
          <select name="cropId" required defaultValue=""><option value="" disabled>Pilih tanaman</option>{crops.map(c=><option key={c.crop_id} value={c.crop_id}>{c.name}</option>)}</select><input name="name" placeholder="Nama siklus" required maxLength={160}/><input name="plantedOn" type="date" aria-label="Tanggal tanam"/><button disabled={saving||!activePlots.length}>Buat siklus</button>
        </form>}
      </div>
      {!plotId?<p className="muted">Pilih plot terlebih dahulu.</p>:cycles.length===0?<p className="muted">Belum ada siklus tanam pada plot ini.</p>:<div className="cycle-list">{cycles.map(c=><button key={c.id} type="button" className={cycleId===c.id?"cycle-item active":"cycle-item"} onClick={()=>setCycleId(c.id)}><span><strong>{c.name}</strong><small>{c.cropName} · {c.plantedOn??"Tanggal tanam belum diisi"}</small></span><span className={`state-pill state-${c.status}`}>{c.status}</span></button>)}</div>}
      {selectedCycle&&<div className="cycle-detail"><div><h4>{selectedCycle.name}</h4><p className="muted">{selectedCycle.cropName} · {selectedCycle.currentStageName??"Tahap belum ditetapkan"}</p></div>
        {selectedCycle.status==="planned"&&<button type="button" disabled={saving} onClick={()=>runAction(async()=>{await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,{method:"POST",body:JSON.stringify({status:"active"})});await loadCycles();})}>Aktifkan siklus</button>}
        {fieldGuide&&fieldGuide.growthStages.length>0&&selectedCycle.status==="active"&&<form className="stage-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,{method:"POST",body:JSON.stringify({stageId:String(data.get("stageId"))})});await loadCycles();})}>
          <label htmlFor="cycle-stage">Tahapan pertumbuhan</label><div className="inline-form"><select id="cycle-stage" name="stageId" defaultValue={selectedCycle.currentStageId??""} required><option value="" disabled>Pilih tahapan</option>{fieldGuide.growthStages.map(stage=><option key={stage.id} value={stage.id}>{stage.sequenceNo}. {stage.name}</option>)}</select><button disabled={saving}>Simpan tahapan</button></div>
        </form>}
        {selectedCycle.status==="active"&&<form className="observation-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);const metrics:Array<{cropMetricId:string;numericValue?:number;textValue?:string;booleanValue?:boolean;unit?:string}>=[];for(const metric of fieldGuide?.metrics??[]){const raw=String(data.get(`metric_${metric.id}`)??"").trim();if(!raw)continue;if(metric.valueType==="number"){const numericValue=Number(raw);if(Number.isFinite(numericValue))metrics.push({cropMetricId:metric.id,numericValue,unit:metric.canonicalUnit??undefined});}else if(metric.valueType==="boolean"){metrics.push({cropMetricId:metric.id,booleanValue:raw==="true"});}else{metrics.push({cropMetricId:metric.id,textValue:raw});}}const sourceCareTaskId=String(data.get("sourceCareTaskId")??"").trim();const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();const outbox=new IndexedDbOutbox(deviceId,tenantId);const now=Date.now();await outbox.enqueue({operationId:uid(),type:"observation.create",payload:{cycleId,observedAt:new Date().toISOString(),summary:String(data.get("summary")).trim(),...(selectedCycle.currentStageId?{growthStageId:selectedCycle.currentStageId}:{}),...(sourceCareTaskId?{sourceCareTaskId}:{}),metrics},status:"pending",attempts:0,nextAttemptAt:now,createdAt:now});form.reset();await refreshPendingCount();}, "Observasi tersimpan di antrean lokal. Tekan Sinkronkan sekarang untuk mengirimnya ke server.")}>
          <label htmlFor="observation-summary">Catatan observasi</label><textarea id="observation-summary" name="summary" rows={3} maxLength={500} placeholder="Contoh: kondisi daun, hama, pertumbuhan, atau kebutuhan penyiraman…"/>
          {completedCareTasks.length>0&&<label htmlFor="observation-source-care-task">Tugas perawatan yang dievaluasi (opsional)<select id="observation-source-care-task" name="sourceCareTaskId" defaultValue=""><option value="">Observasi umum / tidak terkait tugas</option>{completedCareTasks.map(task=><option key={task.id} value={task.id}>{task.title}</option>)}</select><small>Hanya tugas yang telah selesai pada siklus ini yang dapat dipilih.</small></label>}
          {fieldGuide&&fieldGuide.metrics.length>0&&<div className="metric-entry"><h4>Metrik tanaman</h4>{fieldGuide.metrics.map(metric=><label className="metric-field" key={metric.id}>{metric.name}{metric.canonicalUnit? ` (${metric.canonicalUnit})`:""}{metric.description&&<small>{metric.description}</small>}{metric.valueType==="boolean"?<select name={`metric_${metric.id}`} defaultValue=""><option value="">Tidak dicatat</option><option value="true">Ya</option><option value="false">Tidak</option></select>:<input name={`metric_${metric.id}`} type={metric.valueType==="number"?"number":"text"} step={metric.valueType==="number"?"any":undefined} placeholder="Opsional"/>}</label>)}</div>}
          <button disabled={saving}>Simpan observasi</button>
        </form>}
        <div className="observation-list"><h4>Riwayat observasi</h4>{observations.length===0?<p className="muted">Belum ada observasi.</p>:observations.map(o=><article key={o.id}><time>{new Date(o.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</time><p>{o.summary||o.notes||"Observasi tanpa catatan"}</p>{o.growthStageName&&<small className="muted">Fase saat observasi: {o.growthStageName}</small>}{o.sourceCareTaskId&&<small className="muted">Evaluasi tugas: {completedCareTasks.find(task=>task.id===o.sourceCareTaskId)?.title??"Tugas perawatan tertaut"}</small>}{o.metrics&&o.metrics.length>0&&<ul className="observation-metrics">{o.metrics.map(metric=>{const definition=fieldGuide?.metrics.find(item=>item.id===metric.cropMetricId);const value=metric.numericValue??metric.textValue??(metric.booleanValue===null||metric.booleanValue===undefined?null:metric.booleanValue?"Ya":"Tidak");return <li key={metric.cropMetricId}><span>{definition?.name??"Metrik tanaman"}</span><strong>{value===null?"—":String(value)}{metric.unit?` ${metric.unit}`:definition?.canonicalUnit?` ${definition.canonicalUnit}`:""}</strong></li>;})}</ul>}</article>)}</div>
        <FarmOperations tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} cropId={selectedCycle.cropId} plantedOn={selectedCycle.plantedOn} growthStages={fieldGuide?.growthStages??[]}/>
        <PlantHealthPanel tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} observations={observations.map(item=>({id:item.id,observedAt:item.observedAt,summary:item.summary}))}/>
      </div>}
      </section>
    </>}
    <p className="farm-footnote">Observasi disimpan ke antrean IndexedDB yang dipisahkan berdasarkan tenant dan perangkat. Sinkronisasi ke server tetap manual. Penciptaan farm, plot, dan siklus serta pemuatan data masih memerlukan koneksi.</p>
  </section>;
}
