"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { IndexedDbDeviceIdentityStore } from "../../../sync-client/src/browser-controller";
import { IndexedDbOutbox } from "../../../sync-client/src/outbox";
import { FarmOperations } from "./farm-operations";
import { PlantHealthPanel } from "./plant-health-panel";
import { SoilHealthPanel } from "./soil-health-panel";

type LocalFieldPhoto={id:string;tenantId:string;cycleId:string;observationOperationId:string;createdAt:string;caption:string;blob:Blob;storagePath?:string;metadataRegisteredAt?:string;uploadError?:string};
function fieldPhotoDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const request=indexedDB.open("tsrfarm-field-evidence",1);request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains("photos")){const store=db.createObjectStore("photos",{keyPath:"id"});store.createIndex("tenantCycle","tenantId_cycleId",{unique:false});}};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
async function saveFieldPhotos(photos:LocalFieldPhoto[]){if(!photos.length)return;const db=await fieldPhotoDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction("photos","readwrite");for(const photo of photos)tx.objectStore("photos").put(photo);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();}
async function updateFieldPhoto(photo:LocalFieldPhoto){const db=await fieldPhotoDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction("photos","readwrite");tx.objectStore("photos").put(photo);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();}
async function loadFieldPhotos(tenantId:string,cycleId:string):Promise<LocalFieldPhoto[]>{const db=await fieldPhotoDb();const rows=await new Promise<LocalFieldPhoto[]>((resolve,reject)=>{const req=db.transaction("photos","readonly").objectStore("photos").getAll();req.onsuccess=()=>resolve((req.result as LocalFieldPhoto[]).filter(item=>item.tenantId===tenantId&&item.cycleId===cycleId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)));req.onerror=()=>reject(req.error);});db.close();return rows;}
type Farm = { id:string; name:string; regency?:string|null; areaValue?:number|null; areaUnit?:string|null };
type Plot = { id:string; farmId:string; name:string; status:string; areaValue?:number|null; areaUnit?:string|null; soilType?:string|null };
type Cycle = { id:string; plotId:string; cropId:string; cropName:string; cropCode:string; name:string; status:string; plantedOn?:string|null; expectedHarvestOn?:string|null; currentStageId?:string|null; currentStageName?:string|null };
type Crop = { crop_id:string; code:string; name:string };
type ObservationMetric = {cropMetricId:string;numericValue?:string|number|null;textValue?:string|null;booleanValue?:boolean|null;unit?:string|null};
type ObservationMedia = {id:string;storageBucket:string;storagePath:string;contentType:string;sizeBytes:number;caption?:string|null;uploadedAt:string};
type Observation = { id:string; clientMutationId:string; observedAt:string; summary?:string|null; notes?:string|null; metrics?:ObservationMetric[]; media?:ObservationMedia[] };
type CycleEvent = { id:string; eventType:string; fromValue?:string|null; toValue?:string|null; actorUserId?:string|null; occurredAt:string };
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
  const [cycleEvents,setCycleEvents]=useState<CycleEvent[]>([]);
  const [farmId,setFarmId]=useState("");
  const [plotId,setPlotId]=useState("");
  const [editingPlot,setEditingPlot]=useState(false);
  const [cycleId,setCycleId]=useState("");
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pendingCount,setPendingCount]=useState<number|null>(null);
  const [healthFilter,setHealthFilter]=useState<"all"|"pest_suspected"|"disease_suspected"|"severe"|"moderate"|"mild">("all");
  const [fieldPhotos,setFieldPhotos]=useState<LocalFieldPhoto[]>([]);
  const [photoUrls,setPhotoUrls]=useState<Record<string,string>>({});
  const [photoSyncing,setPhotoSyncing]=useState(false);
  const [photoSyncMessage,setPhotoSyncMessage]=useState("");
  const [remotePhotoUrls,setRemotePhotoUrls]=useState<Record<string,string>>({});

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
  const loadCycleEvents=useCallback(async()=>{
    if(!cycleId){setCycleEvents([]);return;}
    const result=await request<ApiEnvelope<CycleEvent[]>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/events`);
    setCycleEvents(result.data);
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
  useEffect(()=>{let live=true;loadCycleEvents().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat riwayat siklus.");});return()=>{live=false;};},[loadCycleEvents]);
  useEffect(()=>{let live=true;if(!cycleId){setFieldPhotos([]);return()=>{live=false;};}loadFieldPhotos(tenantId,cycleId).then(rows=>{if(live)setFieldPhotos(rows);}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat dokumentasi foto.");});return()=>{live=false;};},[tenantId,cycleId]);
  useEffect(()=>{const next:Record<string,string>={};for(const photo of fieldPhotos)next[photo.id]=URL.createObjectURL(photo.blob);setPhotoUrls(next);return()=>Object.values(next).forEach(url=>URL.revokeObjectURL(url));},[fieldPhotos]);
  useEffect(()=>{
    let active=true;
    const bucket=process.env.NEXT_PUBLIC_TSRFARM_MEDIA_BUCKET;
    if(!bucket){setRemotePhotoUrls({});return()=>{active=false;};}
    const media=observations.flatMap(observation=>observation.media??[]);
    if(!media.length){setRemotePhotoUrls({});return()=>{active=false;};}
    const supabase=createSupabaseBrowserClient();
    Promise.all(media.map(async item=>{
      const {data,error}=await supabase.storage.from(bucket).createSignedUrl(item.storagePath,3600);
      return error||!data?.signedUrl?null:[item.id,data.signedUrl] as const;
    })).then(results=>{
      if(!active)return;
      setRemotePhotoUrls(Object.fromEntries(results.filter((item):item is readonly [string,string]=>item!==null)));
    }).catch(()=>{if(active)setRemotePhotoUrls({});});
    return()=>{active=false;};
  },[observations]);
  useEffect(()=>{let live=true;loadFieldGuide().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memuat panduan tanaman.");});return()=>{live=false;};},[loadFieldGuide]);
  useEffect(()=>{let live=true;const refresh=()=>{refreshPendingCount().catch(()=>{if(live)setPendingCount(null);});loadObservations().catch(()=>undefined);};refresh();window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{live=false;window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[refreshPendingCount,loadObservations]);

  const syncFieldPhotos=useCallback(async()=>{
    if(!fieldPhotos.some(photo=>!photo.metadataRegisteredAt&&observations.some(observation=>observation.clientMutationId===photo.observationOperationId)))return;
    const bucket=process.env.NEXT_PUBLIC_TSRFARM_MEDIA_BUCKET;
    if(!bucket){setPhotoSyncMessage("Bucket media belum dikonfigurasi. Atur NEXT_PUBLIC_TSRFARM_MEDIA_BUCKET dan policy Storage tenant.");return;}
    setPhotoSyncing(true);setPhotoSyncMessage("");
    try{
      const supabase=createSupabaseBrowserClient();
      const pending=fieldPhotos.filter(photo=>!photo.metadataRegisteredAt&&observations.some(observation=>observation.clientMutationId===photo.observationOperationId));
      let registered=0;
      for(const photo of pending){
        let current=photo;
        if(!current.storagePath){
          const path=`tenants/${photo.tenantId}/cycles/${photo.cycleId}/observations/${photo.observationOperationId}/${photo.id}`;
          const {error:uploadError}=await supabase.storage.from(bucket).upload(path,photo.blob,{contentType:photo.blob.type,upsert:false});
          if(uploadError){
            const failed={...current,uploadError:uploadError.message};
            await updateFieldPhoto(failed);setFieldPhotos(items=>items.map(item=>item.id===photo.id?failed:item));continue;
          }
          current={...current,storagePath:path,uploadError:undefined};
          await updateFieldPhoto(current);setFieldPhotos(items=>items.map(item=>item.id===photo.id?current:item));
        }
        try{
          await request<ApiEnvelope<unknown>>(`/api/v1/tenants/${photo.tenantId}/planting-cycles/${photo.cycleId}/observations/${photo.observationOperationId}/media`,{
            method:"POST",
            body:JSON.stringify({mediaId:photo.id,contentType:photo.blob.type,sizeBytes:photo.blob.size,caption:photo.caption||undefined})
          });
          const saved={...current,metadataRegisteredAt:new Date().toISOString(),uploadError:undefined};
          await updateFieldPhoto(saved);setFieldPhotos(items=>items.map(item=>item.id===photo.id?saved:item));
          registered++;
        }catch(error){
          const failed={...current,uploadError:error instanceof Error?error.message:"Metadata media gagal didaftarkan."};
          await updateFieldPhoto(failed);setFieldPhotos(items=>items.map(item=>item.id===photo.id?failed:item));
        }
      }
      const remaining=pending.length-registered;
      setPhotoSyncMessage(remaining===0?`${registered} foto berhasil diunggah dan tercatat di PostgreSQL.`:`${registered} foto selesai, ${remaining} menunggu retry upload atau pencatatan metadata.`);
      if(registered>0) await loadObservations();
    }catch(error){setPhotoSyncMessage(error instanceof Error?error.message:"Sinkronisasi foto gagal.");}
    finally{setPhotoSyncing(false);}
  },[fieldPhotos,loadObservations,observations,request]);

  useEffect(()=>{
    if(!fieldPhotos.some(photo=>!photo.metadataRegisteredAt))return;
    let running=false;
    const retry=()=>{
      if(running||document.visibilityState==="hidden"||!navigator.onLine)return;
      running=true;
      syncFieldPhotos().catch(()=>undefined).finally(()=>{running=false;});
    };
    window.addEventListener("online",retry);
    window.addEventListener("focus",retry);
    window.addEventListener("tsrfarm:sync-complete",retry);
    return()=>{window.removeEventListener("online",retry);window.removeEventListener("focus",retry);window.removeEventListener("tsrfarm:sync-complete",retry);};
  },[fieldPhotos,syncFieldPhotos]);

  const activePlots=useMemo(()=>plots.filter(p=>p.status==="active"),[plots]);
  const selectedCycle=cycles.find(c=>c.id===cycleId)??null;
  const selectedPlot=plots.find(p=>p.id===selectedCycle?.plotId)??null;
  const observationHealth=(observation:Observation)=>{
    const parts=(observation.summary??"").split(" | ");
    const get=(label:string)=>parts.find(part=>part.startsWith(label+":"))?.slice(label.length+1).trim()??"";
    return {category:get("Kategori"),severity:get("Tingkat"),plantPart:get("Bagian"),distribution:get("Sebaran")};
  };
  const healthCounts={
    pest:observations.filter(item=>observationHealth(item).category==="pest_suspected").length,
    disease:observations.filter(item=>observationHealth(item).category==="disease_suspected").length,
    severe:observations.filter(item=>observationHealth(item).severity==="severe").length,
    moderate:observations.filter(item=>observationHealth(item).severity==="moderate").length
  };
  const visibleObservations=observations.filter(item=>{
    const health=observationHealth(item);
    if(healthFilter==="all")return true;
    if(healthFilter==="severe"||healthFilter==="moderate"||healthFilter==="mild")return health.severity===healthFilter;
    return health.category===healthFilter;
  });

  const metricTrends=(fieldGuide?.metrics??[]).filter(metric=>metric.valueType==="number").map(metric=>{
    const points=observations.flatMap(observation=>(observation.metrics??[]).filter(value=>value.cropMetricId===metric.id&&value.numericValue!==null&&value.numericValue!==undefined&&Number.isFinite(Number(value.numericValue))).map(value=>({observedAt:observation.observedAt,value:Number(value.numericValue),unit:value.unit??metric.canonicalUnit??""}))).sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt)).slice(-8);
    return {metric,points,max:Math.max(0,...points.map(point=>Math.abs(point.value)))};
  }).filter(item=>item.points.length>0);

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
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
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
          {!farmId?<p className="muted">Pilih atau buat farm terlebih dahulu.</p>:plots.length===0?<p className="muted">Belum ada plot pada farm ini.</p>:<div className="farm-list">{plots.map(p=><button key={p.id} type="button" className={plotId===p.id?"choice active":"choice"} onClick={()=>setPlotId(p.id)}><strong>{p.name}</strong><small>{p.status} · {p.soilType||"Jenis tanah belum dicatat"}{p.areaValue&&p.areaUnit?` · ${p.areaValue} ${p.areaUnit}`:" · Luas belum dicatat"}</small></button>)}</div>}
          {plots.some(plot=>plot.id===plotId)&&<div className="plot-edit-actions"><button type="button" className="button-quiet" onClick={()=>setEditingPlot(value=>!value)}>{editingPlot?"Tutup edit":"Edit plot terpilih"}</button></div>}
          {editingPlot&&plots.find(plot=>plot.id===plotId)&&<form className="farm-form plot-edit-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);const payload={name:String(data.get("name")).trim(),...(String(data.get("areaValue")??"").trim()?{areaValue:Number(data.get("areaValue")),areaUnit:String(data.get("areaUnit"))}:{}) ,soilType:String(data.get("soilType")??"").trim()||undefined};await request(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots/${plotId}`,{method:"PATCH",body:JSON.stringify(payload)});setEditingPlot(false);await loadPlots();},"Data plot berhasil diperbarui.")}>
            <label>Edit data plot terpilih</label>
            <input name="name" defaultValue={plots.find(plot=>plot.id===plotId)?.name??""} required maxLength={160}/>
            <label>Luas petak</label><div className="farm-form-row"><input name="areaValue" type="number" min="0.0001" step="any" defaultValue={plots.find(plot=>plot.id===plotId)?.areaValue??""} placeholder="Luas petak"/><select name="areaUnit" defaultValue={plots.find(plot=>plot.id===plotId)?.areaUnit??"m2"}><option value="m2">m²</option><option value="ha">Hektare (ha)</option><option value="acre">Acre</option></select></div>
            <label>Jenis tanah</label><input name="soilType" defaultValue={plots.find(plot=>plot.id===plotId)?.soilType??""} maxLength={120} placeholder="Contoh: lempung berpasir"/>
            <button disabled={saving}>Simpan perubahan plot</button>
          </form>}
          {farmId&&<form className="farm-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots`,{method:"POST",body:JSON.stringify({name:String(data.get("name")).trim(),...(String(data.get("areaValue")??"").trim()?{areaValue:Number(data.get("areaValue")),areaUnit:String(data.get("areaUnit"))}:{})})});form.reset();await loadPlots();})}>
            <label>Tambah plot</label><input name="name" placeholder="Contoh: Bedeng Cabai 01" required maxLength={160}/><label>Luas petak (opsional)</label><div className="farm-form-row"><input name="areaValue" type="number" min="0.0001" step="any" placeholder="Contoh: 250"/><select name="areaUnit" defaultValue="m2" aria-label="Satuan luas petak"><option value="m2">m²</option><option value="ha">Hektare (ha)</option><option value="acre">Acre</option></select></div><button disabled={saving}>Simpan plot</button>
          </form>}
        </section>
      </div>
      <section id="farm-cycle" className="farm-card farm-cycle-card"><div className="farm-section-heading"><div><h3>Siklus tanam</h3><p className="muted">Pilih plot untuk melihat siklus dan progres budidaya.</p></div>
        {plotId&&<form className="inline-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,{method:"POST",body:JSON.stringify({cropId:String(data.get("cropId")),name:String(data.get("name")).trim(),plantedOn:String(data.get("plantedOn"))||undefined})});form.reset();await loadCycles();})}>
          <select name="cropId" required defaultValue=""><option value="" disabled>Pilih tanaman</option>{crops.map(c=><option key={c.crop_id} value={c.crop_id}>{c.name}</option>)}</select><input name="name" placeholder="Nama siklus" required maxLength={160}/><input name="plantedOn" type="date" aria-label="Tanggal tanam"/><button disabled={saving||!activePlots.length}>Buat siklus</button>
        </form>}
      </div>
      {!plotId?<p className="muted">Pilih plot terlebih dahulu.</p>:cycles.length===0?<p className="muted">Belum ada siklus tanam pada plot ini.</p>:<div className="cycle-list">{cycles.map(c=><button key={c.id} type="button" className={cycleId===c.id?"cycle-item active":"cycle-item"} onClick={()=>setCycleId(c.id)}><span><strong>{c.name}</strong><small>{c.cropName} · {c.plantedOn??"Tanggal tanam belum diisi"}</small></span><span className={`state-pill state-${c.status}`}>{c.status}</span></button>)}</div>}
      {selectedCycle&&<div className="cycle-detail"><div><h4>{selectedCycle.name}</h4><p className="muted">{selectedCycle.cropName} · {selectedCycle.currentStageName??"Tahap belum ditetapkan"}</p></div>
        {selectedCycle.status==="planned"&&<button type="button" disabled={saving} onClick={()=>runAction(async()=>{await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,{method:"POST",body:JSON.stringify({status:"active"})});await loadCycles();})}>Aktifkan siklus</button>}
        {selectedCycle.status==="active"&&["owner","admin","farm_manager","agronomist"].includes(role)&&<button type="button" className="button-quiet" disabled={saving} onClick={()=>{if(window.confirm("Tandai siklus ini selesai dipanen? Pastikan pencatatan panen dan transaksi terkait sudah diperiksa.")){void runAction(async()=>{await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/status`,{method:"POST",body:JSON.stringify({status:"harvested"})});await Promise.all([loadCycles(),loadCycleEvents()]);},"Siklus berhasil ditandai selesai dipanen.");}}}>Tandai selesai panen</button>}
        {fieldGuide&&fieldGuide.growthStages.length>0&&<section className="growth-stage-guide" aria-labelledby="growth-stage-guide-heading">
          <div className="farm-section-heading"><div><h4 id="growth-stage-guide-heading">Panduan tahapan pertumbuhan</h4><p className="muted">Urutan fase budidaya berdasarkan master data tanaman.</p></div><span className="state-pill">{fieldGuide.growthStages.length} tahapan</span></div>
          <ol className="growth-stage-list">{fieldGuide.growthStages.map(stage=><li key={stage.id} className={selectedCycle.currentStageId===stage.id?"growth-stage-current":""}>
            <span className="growth-stage-number">{stage.sequenceNo}</span>
            <div><strong>{stage.name}</strong><small>{stage.code}</small>{stage.description&&<p>{stage.description}</p>}</div>
            {selectedCycle.currentStageId===stage.id&&<span className="state-pill state-active">Tahap saat ini</span>}
          </li>)}</ol>
        </section>}
        {fieldGuide&&fieldGuide.growthStages.length>0&&selectedCycle.status==="active"&&<form className="stage-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/stage`,{method:"POST",body:JSON.stringify({stageId:String(data.get("stageId"))})});await loadCycles();})}>
          <label htmlFor="cycle-stage">Tahapan pertumbuhan</label><div className="inline-form"><select id="cycle-stage" name="stageId" defaultValue={selectedCycle.currentStageId??""} required><option value="" disabled>Pilih tahapan</option>{fieldGuide.growthStages.map(stage=><option key={stage.id} value={stage.id}>{stage.sequenceNo}. {stage.name}</option>)}</select><button disabled={saving}>Simpan tahapan</button></div>
        </form>}
        {selectedCycle.status==="active"&&<form className="observation-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);const metrics:Array<{cropMetricId:string;numericValue?:number;textValue?:string;booleanValue?:boolean;unit?:string}>=[];for(const metric of fieldGuide?.metrics??[]){const raw=String(data.get(`metric_${metric.id}`)??"").trim();if(!raw)continue;if(metric.valueType==="number"){const numericValue=Number(raw);if(Number.isFinite(numericValue))metrics.push({cropMetricId:metric.id,numericValue,unit:metric.canonicalUnit??undefined});}else if(metric.valueType==="boolean"){metrics.push({cropMetricId:metric.id,booleanValue:raw==="true"});}else{metrics.push({cropMetricId:metric.id,textValue:raw});}}const category=String(data.get("healthCategory")??"general");const severity=String(data.get("severity")??"unrated");const plantPart=String(data.get("plantPart")??"unspecified");const distribution=String(data.get("distribution")??"unspecified");const details=String(data.get("summary")??"").trim();const summary=[`Kategori: ${category}`,`Tingkat: ${severity}`,`Bagian: ${plantPart}`,`Sebaran: ${distribution}`,details].filter(Boolean).join(" | ").slice(0,500);const selectedPhotos=Array.from(data.getAll("fieldPhotos")).filter((value):value is File=>value instanceof File&&value.size>0);if(selectedPhotos.length>4)throw new Error("Maksimal empat foto untuk satu observasi.");if(selectedPhotos.some(file=>!["image/jpeg","image/png","image/webp","image/avif"].includes(file.type)||file.size>5*1024*1024))throw new Error("Foto harus berupa gambar dengan ukuran maksimal 5 MB per file.");const photoCaption=String(data.get("photoCaption")??"").trim();const operationId=uid();const stored=selectedPhotos.map(file=>({id:uid(),tenantId,cycleId,observationOperationId:operationId,createdAt:new Date().toISOString(),caption:photoCaption,blob:file.slice(0,file.size,file.type)}));await saveFieldPhotos(stored);const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();const outbox=new IndexedDbOutbox(deviceId,tenantId);const now=Date.now();await outbox.enqueue({operationId,type:"observation.create",payload:{cycleId,observedAt:new Date().toISOString(),summary,metrics},status:"pending",attempts:0,nextAttemptAt:now,createdAt:now});setFieldPhotos(current=>[...stored,...current]);form.reset();await refreshPendingCount();}, "Observasi tersimpan di antrean lokal. Tekan Sinkronkan sekarang untuk mengirimnya ke server.")}>
          <div className="health-observation-fields"><label>Kategori temuan<select name="healthCategory" defaultValue="general"><option value="general">Pengamatan umum</option><option value="pest_suspected">Dugaan hama</option><option value="disease_suspected">Dugaan penyakit</option><option value="nutrient_symptom">Gejala kekurangan / kelebihan nutrisi</option><option value="water_stress">Stres air</option><option value="physical_damage">Kerusakan fisik</option><option value="growth_deviation">Penyimpangan pertumbuhan</option></select></label><label>Tingkat keparahan<select name="severity" defaultValue="unrated"><option value="unrated">Belum dinilai</option><option value="mild">Ringan</option><option value="moderate">Sedang</option><option value="severe">Berat</option></select></label><label>Bagian tanaman<select name="plantPart" defaultValue="unspecified"><option value="unspecified">Belum ditentukan</option><option value="leaf">Daun</option><option value="stem">Batang</option><option value="root">Akar</option><option value="flower">Bunga</option><option value="fruit">Buah</option><option value="whole_plant">Seluruh tanaman</option></select></label><label>Sebaran temuan<select name="distribution" defaultValue="unspecified"><option value="unspecified">Belum ditentukan</option><option value="single_plant">Satu tanaman</option><option value="few_plants">Beberapa tanaman</option><option value="localized">Area terbatas</option><option value="widespread">Menyebar luas</option></select></label></div>
          <section className="field-photo-capture"><h4>Dokumentasi foto lapangan</h4><p>Foto disimpan lebih dahulu pada perangkat, lalu diunggah dan dicatat ke server setelah observasi tersinkron. Jika koneksi terputus, antrean foto tetap tersimpan dan akan dicoba kembali saat koneksi pulih.</p><label htmlFor="field-photos">Pilih foto (maksimal 4, 5 MB per foto)</label><input id="field-photos" name="fieldPhotos" type="file" accept="image/jpeg,image/png,image/webp,image/avif" capture="environment" multiple/><label htmlFor="photo-caption">Keterangan foto (opsional)</label><input id="photo-caption" name="photoCaption" maxLength={240} placeholder="Contoh: bercak pada daun bagian bawah"/></section>
          <label htmlFor="observation-summary">Deskripsi gejala / kondisi lapangan</label><textarea id="observation-summary" name="summary" rows={3} maxLength={350} placeholder="Jelaskan gejala yang terlihat, waktu muncul, kondisi cuaca/media, dan temuan aktual…"/>
          {fieldGuide&&fieldGuide.metrics.length>0&&<div className="metric-entry"><h4>Metrik tanaman</h4>{fieldGuide.metrics.map(metric=><label className="metric-field" key={metric.id}>{metric.name}{metric.canonicalUnit? ` (${metric.canonicalUnit})`:""}{metric.description&&<small>{metric.description}</small>}{metric.measurementMethod&&<small className="metric-method">Metode: {metric.measurementMethod}</small>}{metric.valueType==="boolean"?<select name={`metric_${metric.id}`} defaultValue=""><option value="">Tidak dicatat</option><option value="true">Ya</option><option value="false">Tidak</option></select>:<input name={`metric_${metric.id}`} type={metric.valueType==="number"?"number":"text"} step={metric.valueType==="number"?"any":undefined} placeholder="Opsional"/>}</label>)}</div>}
          <button disabled={saving}>Simpan observasi</button>
        </form>}
        {metricTrends.length>0&&<section className="observation-trends" aria-labelledby="observation-trends-heading"><div className="farm-section-heading"><div><h4 id="observation-trends-heading">Tren metrik pertumbuhan</h4><p className="muted">Maksimal delapan pengukuran numerik terakhir per metrik.</p></div></div><div className="observation-trend-grid">{metricTrends.map(item=><article key={item.metric.id}><header><strong>{item.metric.name}</strong><span>{item.points.length} data</span></header><div className="observation-trend-bars">{item.points.map((point,index)=><div key={point.observedAt+"-"+index} title={new Date(point.observedAt).toLocaleDateString("id-ID")+": "+point.value+" "+point.unit}><span style={{height:(item.max===0?4:Math.max(4,Math.round(Math.abs(point.value)/item.max*100)))+"%"}}/><small>{point.value}</small></div>)}</div><footer>{item.points[item.points.length-1]?.unit||item.metric.canonicalUnit||"Nilai terakhir"}</footer></article>)}</div></section>}{fieldPhotos.length>0&&<section className="field-photo-gallery"><div className="field-photo-gallery-heading"><h4>Dokumentasi foto <span>{fieldPhotos.length}</span></h4><button type="button" className="button-quiet" disabled={photoSyncing||fieldPhotos.every(photo=>!!photo.metadataRegisteredAt)} onClick={syncFieldPhotos}>{photoSyncing?"Mengunggah…":"Sinkronkan foto"}</button></div>{photoSyncMessage&&<p className="field-photo-sync-message" role="status">{photoSyncMessage}</p>}<div>{fieldPhotos.map(photo=><article key={photo.id}>{photoUrls[photo.id]&&<img src={photoUrls[photo.id]} alt={photo.caption||"Dokumentasi kondisi tanaman"}/>}<small>{new Date(photo.createdAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</small>{photo.caption&&<p>{photo.caption}</p>}<small>{photo.metadataRegisteredAt?"Tersimpan dan tercatat di server":photo.storagePath?(photo.uploadError?"Metadata belum tercatat — dapat dicoba ulang":"Berkas terunggah; menunggu metadata"):photo.uploadError?"Upload gagal — dapat dicoba ulang":"Menunggu sinkronisasi"}</small></article>)}</div></section>}<section className="plant-health-overview" aria-label="Ringkasan kesehatan tanaman"><div><strong>{observations.length}</strong><span>Total observasi</span></div><div><strong>{healthCounts.pest}</strong><span>Dugaan hama</span></div><div><strong>{healthCounts.disease}</strong><span>Dugaan penyakit</span></div><div><strong>{healthCounts.severe}</strong><span>Temuan berat</span></div></section><div className="observation-list"><div className="observation-list-heading"><h4>Riwayat observasi</h4><select aria-label="Filter riwayat observasi" value={healthFilter} onChange={event=>setHealthFilter(event.target.value as typeof healthFilter)}><option value="all">Semua temuan</option><option value="pest_suspected">Dugaan hama</option><option value="disease_suspected">Dugaan penyakit</option><option value="severe">Keparahan berat</option><option value="moderate">Keparahan sedang</option><option value="mild">Keparahan ringan</option></select></div>{observations.length===0?<p className="muted">Belum ada observasi.</p>:visibleObservations.length===0?<p className="muted">Tidak ada observasi untuk filter ini.</p>:visibleObservations.map(o=><article key={o.id}><time>{new Date(o.observedAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</time>{o.summary?.startsWith("Kategori:")?<><div className="observation-health-tags">{o.summary.split(" | ").filter(part=>part.includes(":")).map((part,index)=>{const [label,...value]=part.split(":");return <span key={index}><small>{label}</small><strong>{value.join(":").trim()}</strong></span>;})}</div></>:<p>{o.summary||o.notes||"Observasi tanpa catatan"}</p>}{o.metrics&&o.metrics.length>0&&<dl className="observation-metric-values">{o.metrics.map(value=>{const definition=fieldGuide?.metrics.find(metric=>metric.id===value.cropMetricId);const shown=value.numericValue??value.textValue??(value.booleanValue===null||value.booleanValue===undefined?null:value.booleanValue?"Ya":"Tidak");return <div key={value.cropMetricId}><dt>{definition?.name??"Metrik tanaman"}</dt><dd>{shown===null?"—":String(shown)} {value.unit??definition?.canonicalUnit??""}</dd></div>;})}</dl>}{o.media&&o.media.length>0&&<div className="observation-cloud-media">{o.media.map(media=><figure key={media.id}>{remotePhotoUrls[media.id]?<img src={remotePhotoUrls[media.id]} alt={media.caption||"Foto bukti observasi tanaman"}/>:<div className="observation-media-placeholder">Memuat foto…</div>}{media.caption&&<figcaption>{media.caption}</figcaption>}</figure>)}</div>}</article>)}</div>
        <section className="cycle-timeline" aria-labelledby="cycle-timeline-heading">
          <div><h4 id="cycle-timeline-heading">Riwayat siklus</h4><p className="muted">Perubahan status dan tahapan yang tercatat pada server.</p></div>
          {cycleEvents.length===0?<p className="muted">Belum ada peristiwa siklus.</p>:<ol>{cycleEvents.map(event=><li key={event.id}><time>{new Date(event.occurredAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</time><strong>{event.eventType.replaceAll("_"," ")}</strong>{(event.fromValue||event.toValue)&&<small>{event.fromValue??"—"} → {event.toValue??"—"}</small>}</li>)}</ol>}
        </section>
        <FarmOperations tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} plotAreaValue={selectedPlot?.areaValue} plotAreaUnit={selectedPlot?.areaUnit}/>
        <PlantHealthPanel tenantId={tenantId} cycleId={cycleId} role={role} cycleStatus={selectedCycle.status}/>
        {selectedPlot&&<SoilHealthPanel tenantId={tenantId} plotId={selectedPlot.id} cycleId={cycleId} role={role}/>}
      </div>}
      </section>
    </>}
    <p className="farm-footnote">Observasi disimpan ke antrean IndexedDB yang dipisahkan berdasarkan tenant dan perangkat. Sinkronisasi ke server tetap manual. Penciptaan farm, plot, dan siklus serta pemuatan data masih memerlukan koneksi.</p>
  </section>;
}
