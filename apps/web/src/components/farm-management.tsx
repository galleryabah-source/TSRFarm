"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { IndexedDbDeviceIdentityStore } from "../../../sync-client/src/browser-controller";
import { IndexedDbOutbox } from "../../../sync-client/src/outbox";
import { IndexedDbBoundaryConflictStore } from "../../../sync-client/src/boundary-conflict-store";
import { FarmOperations } from "./farm-operations";
import { PlantHealthPanel } from "./plant-health-panel";
import { CropEncyclopedia } from "./crop-encyclopedia";
import { DeviceManagement } from "./device-management";
import { CareCalendar } from "./care-calendar";
import { GrowthMonitoringTimeline } from "./growth-monitoring-timeline";
import { FarmGisMap } from "./farm-gis-map";
import { BoundaryConflictReview } from "./boundary-conflict-review";

type Farm = { id:string; name:string; regency?:string|null; latitude?:number|string|null; longitude?:number|string|null; areaValue?:number|null; areaUnit?:string|null };
type PlotBoundary = { type:"MultiPolygon"; coordinates:number[][][][] };
type Plot = { id:string; farmId:string; name:string; status:string; areaValue?:number|null; areaUnit?:string|null; soilType?:string|null; boundary?:PlotBoundary|null; boundaryRevision?:number|string };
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
type DecisionSupportEvidence = {
  cycle:{id:string;cropName:string;varietyName?:string|null;growthStageName?:string|null};
  plantHealth:{cases:Array<{id:string;status:string;severity:string;affectedPlantPart:string;symptomSummary:string;firstObservedAt:string;latestAssessmentId?:string|null;assessmentKind?:string|null;evidenceSummary?:string|null;uncertaintyNotes?:string|null}>;openCaseCount:number;unresolvedCriticalOrHighCount:number};
  soil:{samples:Array<{id:string;sampleCode:string;sampledAt:string;status:string;sampleDepthCm?:number|null;samplingMethod:string;measurements:Array<{id:string;parameterCode:string;parameterLabel:string;value:number|string;unit:string;method:string;quality:string;reportedAt:string}>}>;analyzedSampleCount:number};
  approvedKnowledge:Array<{id:string;claimType:string;statement:string;valueNumeric?:number|null;rangeMin?:number|null;rangeMax?:number|null;valueText?:string|null;unitCode?:string|null;evidenceClass:string;riskClass:string;validFrom?:string|null;validUntil?:string|null;domain:string;revisionNo:number;sources:Array<{source?:string;publisher?:string;url?:string;locator?:string}>}>;
  weather:{
    status:"available"|"location_unavailable"|"provider_unavailable"|"invalid_response";
    provider:string;attribution:string;fetchedAt:string|null;timezone:string|null;
    current:{observedAt:string;temperatureC:number|null;relativeHumidityPct:number|null;precipitationMm:number|null;windSpeedKmh:number|null}|null;
    daily:Array<{date:string;temperatureMinC:number|null;temperatureMaxC:number|null;precipitationSumMm:number|null}>;
    reason:string|null;
  };
  decisionSupport:{status:string;recommendationStatus:string;humanReviewRequired:boolean;reasons:string[]};
  guardrails:{diagnosisIsNotInferred:boolean;fertilizerOrPesticideDoseIsNotGenerated:boolean;noAutomaticCareTaskCreation:boolean};
};
type CyclePerformance = {
  plantingCycleId:string;status:string;observations:number;
  careTasks:{total:number;open:number;inProgress:number;completed:number;cancelled:number};
  treatments:number;
  harvestByUnit:Array<{unit:string;records:number;gross:string|number;netRecorded:string|number;rejected:string|number}>;
  harvestQualityByGrade:Array<{grade:string;unit:string;records:number;gross:string|number;netRecorded:string|number;rejected:string|number}>;
  harvestSalesByGrade:Array<{grade:string;unit:string;currency:string;saleCount:number;quantitySold:string|number;revenue:string|number}>|null;
  harvestReconciliation:Array<{
    harvestRecordId:string;grade:string;unit:string;expectedStockQuantity:string|number;receivedQuantity:string|number;
    soldQuantity:string|number;availableQuantity:string|number;movementNetQuantity:string|number;movementSoldQuantity:string|number;
    receiptVariance:string|number;movementBalanceVariance:string|number;salesVariance:string|number;movementSalesVariance:string|number;
    status:"not_received"|"balanced"|"mismatch";
  }>|null;
  economics:Array<{currency:string;cost:string|number;revenue:string|number;net:string|number;entries:number}>|null;
  profitabilityByCurrency:Array<{
    currency:string;totalCost:string|number;realizedRevenue:string|number;netProfit:string|number;marginPct:string|number|null;
    ledgerEntries:number;harvestSalesRevenue:string|number;harvestSalesLedgerRevenue:string|number;
    salesLedgerVariance:string|number;otherLedgerRevenue:string|number;
  }>|null;
  costByCategory:Array<{currency:string;category:string;totalCost:string|number;entries:number}>|null;
  costAttribution:Array<{
    currency:string;category:string;sourceType:"farm_input"|"treatment"|"care_task"|"unlinked";
    sourceName:string;sourceId:string|null;treatmentRecordId:string|null;totalCost:string|number;entries:number;
    traceability:"linked"|"unlinked";
  }>|null;
  stockByUnit:Array<{unit:string;lots:number;received:string|number;available:string|number;sold:string|number}>|null;
  access:{finance:boolean;inventory:boolean};
};
type CommandCenterData = {
  asOf:string;
  cycleSummary:{total:number;planned:number;active:number;harvested:number;failed:number;cancelled:number};
  careAlerts:{overdue:number;dueNext7Days:number;urgentOpen:number;overdueItems:Array<{id:string;title:string;priority:string;dueAt:string;plantingCycleName:string}>}|null;
  inputInventory:{activeItems:number;lowStockCount:number;lowStockItems:Array<{id:string;name:string;sku:string;quantityUnit:string;quantityOnHand:string|number;reorderLevel:string|number}>}|null;
  harvestStock:Array<{unit:string;lots:number;received:string|number;available:string|number;sold:string|number}>|null;
  financials:Array<{currency:string;totalCost:string|number;totalRevenue:string|number;grossMargin:string;entryCount:number}>|null;
  cycleProfitability:Array<{
    plantingCycleId:string;plantingCycleName:string;status:string;currency:string;
    totalCost:string|number;realizedRevenue:string|number;netProfit:string|number;ledgerEntries:number;
    linkedCostEntries:number;unlinkedCostEntries:number;linkedCostAmount:string|number;unlinkedCostAmount:string|number;
  }>|null;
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
  const [boundaryQueueSummary,setBoundaryQueueSummary]=useState<{pending:number;conflicts:number;rejected:number}|null>(null);
  const [commandCenter,setCommandCenter]=useState<CommandCenterData|null>(null);
  const [cyclePerformance,setCyclePerformance]=useState<CyclePerformance|null>(null);
  const [cyclePerformanceLoading,setCyclePerformanceLoading]=useState(false);
  const [recoveryIntelligence,setRecoveryIntelligence]=useState<RecoveryIntelligenceData|null>(null);
  const [recoveryLoading,setRecoveryLoading]=useState(false);
  const [decisionEvidence,setDecisionEvidence]=useState<DecisionSupportEvidence|null>(null);
  const [decisionEvidenceLoading,setDecisionEvidenceLoading]=useState(false);
  const canReadDecisionEvidence=["owner","admin","agronomist"].includes(role);
  const canManageDevices=role==="owner"||role==="admin";

  const request = useCallback(async <T,>(path:string, init:RequestInit={}) : Promise<T> => {
    const supabase=createSupabaseBrowserClient();
    const {data,error:authError}=await supabase.auth.getSession();
    if(authError) throw authError;
    const token=data.session?.access_token;
    if(!token) throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const response=await fetch(path,{...init,headers:{Authorization:`Bearer ${token}`,...(init.body?{"Content-Type":"application/json"}:{}),...init.headers}});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok) {
      const apiError=(payload as ApiEnvelope<unknown>).error;
      const failure=Object.assign(new Error(apiError?.message ?? `Permintaan gagal (HTTP ${response.status}).`),apiError??{});
      throw failure;
    }
    return payload as T;
  },[]);

  const refreshPendingCount=useCallback(async()=>{
    const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();
    const outbox=new IndexedDbOutbox(deviceId,tenantId);
    const pending=await outbox.pending(Date.now(),50);
    setPendingCount(pending.length);
  },[tenantId]);

  const refreshBoundaryQueueSummary=useCallback(async()=>{
    const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();
    const queue=new IndexedDbBoundaryConflictStore(tenantId,deviceId);
    const rows=await queue.list();
    setBoundaryQueueSummary({
      pending:rows.filter(row=>row.status==="pending"||row.status==="inflight").length,
      conflicts:rows.filter(row=>row.status==="conflict_review").length,
      rejected:rows.filter(row=>row.status==="rejected").length
    });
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
  const loadDecisionEvidence=useCallback(async()=>{
    if(!cycleId||!canReadDecisionEvidence){setDecisionEvidence(null);setDecisionEvidenceLoading(false);return;}
    setDecisionEvidenceLoading(true);
    try{
      const path="/api/v1/tenants/"+tenantId+"/planting-cycles/"+cycleId+"/decision-support-evidence";
      const result=await request<ApiEnvelope<DecisionSupportEvidence>>(path);
      setDecisionEvidence(result.data);
    }finally{setDecisionEvidenceLoading(false);}
  },[canReadDecisionEvidence,cycleId,request,tenantId]);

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
  useEffect(()=>{
    let live=true;
    if(!cycleId){setCyclePerformance(null);setCyclePerformanceLoading(false);return()=>{live=false;};}
    setCyclePerformanceLoading(true);
    request<ApiEnvelope<CyclePerformance>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`)
      .then(result=>{if(live)setCyclePerformance(result.data);})
      .catch(e=>{if(live){setCyclePerformance(null);setError(e instanceof Error?e.message:"Gagal memuat kinerja siklus.");}})
      .finally(()=>{if(live)setCyclePerformanceLoading(false);});
    return()=>{live=false;};
  },[cycleId,request,tenantId]);
  useEffect(()=>{
    const refresh=()=>{if(cycleId)request<ApiEnvelope<CyclePerformance>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`).then(result=>setCyclePerformance(result.data)).catch(()=>{});};
    window.addEventListener("focus",refresh);
    window.addEventListener("tsrfarm:sync-complete",refresh);
    return()=>{window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};
  },[cycleId,request,tenantId]);
  useEffect(()=>{let live=true;loadCompletedCareTasks().catch(()=>{if(live)setCompletedCareTasks([]);});return()=>{live=false;};},[loadCompletedCareTasks]);
  useEffect(()=>{let live=true;if(!cycleId){setRecoveryIntelligence(null);setRecoveryLoading(false);return()=>{live=false;};}setRecoveryLoading(true);request<ApiEnvelope<RecoveryIntelligenceData>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/recovery-intelligence?limit=50`).then(result=>{if(live)setRecoveryIntelligence(result.data);}).catch(e=>{if(live){setRecoveryIntelligence(null);setError(e instanceof Error?e.message:"Gagal memuat Recovery Intelligence.");}}).finally(()=>{if(live)setRecoveryLoading(false);});return()=>{live=false;};},[cycleId,request,tenantId]);
  useEffect(()=>{let live=true;const refresh=()=>{refreshPendingCount().catch(()=>{if(live)setPendingCount(null);});refreshBoundaryQueueSummary().catch(()=>{if(live)setBoundaryQueueSummary(null);});};refresh();window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{live=false;window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[refreshPendingCount,refreshBoundaryQueueSummary]);
  useEffect(()=>{const refresh=()=>loadRecoveryIntelligence().catch(e=>setError(e instanceof Error?e.message:"Gagal memperbarui Recovery Intelligence."));window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[loadRecoveryIntelligence]);
  useEffect(()=>{let live=true;loadDecisionEvidence().catch(e=>{if(live){setDecisionEvidence(null);setError(e instanceof Error?e.message:"Gagal memuat bukti Decision Support.");}});const refresh=()=>loadDecisionEvidence().catch(e=>{if(live)setError(e instanceof Error?e.message:"Gagal memperbarui bukti Decision Support.");});window.addEventListener("focus",refresh);window.addEventListener("tsrfarm:sync-complete",refresh);return()=>{live=false;window.removeEventListener("focus",refresh);window.removeEventListener("tsrfarm:sync-complete",refresh);};},[loadDecisionEvidence]);

  const activePlots=useMemo(()=>plots.filter(p=>p.status==="active"),[plots]);
  const gisCenter=useMemo(()=>{
    const farm=farms.find(item=>item.id===farmId);
    if(farm?.latitude==null||farm?.longitude==null)return null;
    const latitude=Number(farm.latitude),longitude=Number(farm.longitude);
    return Number.isFinite(latitude)&&Number.isFinite(longitude)?{latitude,longitude}:null;
  },[farms,farmId]);
  const savePlotBoundary=useCallback(async(selectedPlotId:string,boundary:PlotBoundary,expectedRevision:number)=>{
    if(!farmId)throw new Error("Pilih kebun sebelum menyimpan batas lahan.");
    const selectedPlot=plots.find(plot=>plot.id===selectedPlotId);
    const clientMutationId=uid();
    try{
      await request<ApiEnvelope<Plot>>(`/api/v1/tenants/${tenantId}/farms/${farmId}/plots/${selectedPlotId}`,{
        method:"PATCH",
        body:JSON.stringify({boundary,expectedBoundaryRevision:expectedRevision,clientMutationId})
      });
    }catch(error){
      const failure=error as Error & {code?:string};
      if(failure.code==="PLOT_BOUNDARY_VERSION_CONFLICT"){await loadPlots();throw error;}
      const isOffline=typeof navigator!=="undefined"&&!navigator.onLine;
      const isNetworkFailure=failure.name==="TypeError";
      if(!isOffline&&!isNetworkFailure)throw error;
      const deviceId=await new IndexedDbDeviceIdentityStore().getOrCreate();
      const queue=new IndexedDbBoundaryConflictStore(tenantId,deviceId);
      const now=Date.now();
      await queue.save({
        operationId:clientMutationId,type:"plot.boundary.update",farmId,plotId:selectedPlotId,
        expectedBoundaryRevision:expectedRevision,boundary,
        baseGeometry:selectedPlot?.boundary??{type:"MultiPolygon",coordinates:[]},
        status:"pending",attempts:0,nextAttemptAt:now,createdAt:now
      });
      await refreshBoundaryQueueSummary().catch(()=>setBoundaryQueueSummary(null));
      setPlots(current=>current.map(plot=>plot.id===selectedPlotId?{...plot,boundary}:plot));
      setNotice("Batas lahan disimpan lokal dan menunggu sinkronisasi. Perubahan belum menjadi data server.");
      return;
    }
    await loadPlots();
  },[farmId,loadPlots,plots,request,tenantId]);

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

  return <section id="command-overview" className="farm-management" aria-labelledby="farm-heading">
    <div className="farm-heading"><div><p className="eyebrow">PHASE 6.1.11 · OPERASIONAL</p><h2 id="farm-heading">Manajemen kebun</h2><p className="muted">Data operasional dimuat dari API tenant yang telah diverifikasi.</p>{pendingCount!==null&&<p className="muted">{pendingCount} observasi menunggu sinkronisasi pada perangkat ini.</p>}
        {boundaryQueueSummary&&<p className="muted" role="status">Batas lahan offline: {boundaryQueueSummary.pending} menunggu sinkronisasi · {boundaryQueueSummary.conflicts} perlu ditinjau · {boundaryQueueSummary.rejected} ditolak.</p>}</div>
      <button className="button-quiet" type="button" onClick={()=>{setLoading(true);Promise.all([loadFarms(),loadPlots(),loadCycles(),loadObservations(),refreshPendingCount(),loadCommandCenter(),loadRecoveryIntelligence(),loadDecisionEvidence()]).catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ulang.")).finally(()=>setLoading(false));}}>Muat ulang</button>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="success-note" role="status">{notice}</p>}
    <nav className="command-nav" aria-label="Navigasi operasional">
      <a href="#command-overview">Ringkasan</a>
      <a href="#farm-structure">Kebun & Lahan</a>
      <a href="#planting-cycles">Siklus Tanam</a>
      <a href="#care-calendar">Kalender Perawatan</a>
      <a href="#plant-encyclopedia">Ensiklopedia</a>
      {canManageDevices&&<a href="#device-management">Perangkat</a>}
      {selectedCycle&&<>
        <a href="#cycle-monitoring">Monitoring</a>
        <a href="#cycle-performance">Kinerja Siklus</a>
        <a href="#growth-monitoring">Timeline Pertumbuhan</a>
        <a href="#farm-operations">Perawatan, Panen & Keuangan</a>
        <a href="#plant-health">Kesehatan Tanaman</a>
        <a href="#growth-intelligence">Recovery Intelligence</a>
        {canReadDecisionEvidence&&<a href="#decision-support">Decision Support</a>}
      </> }
    </nav>
    {commandCenter&&<section id="command-center" className="command-center" aria-labelledby="command-center-heading">
      <div className="command-center-heading"><div><p className="eyebrow">COMMAND CENTER · LIVE TENANT READ MODEL</p><h3 id="command-center-heading">Ringkasan operasional kebun</h3><p className="muted">Pembaruan data: {new Date(commandCenter.asOf).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</p></div><button type="button" className="button-quiet" onClick={()=>Promise.all([loadCommandCenter(),loadRecoveryIntelligence(),loadDecisionEvidence()]).catch(e=>setError(e instanceof Error?e.message:"Gagal memuat ringkasan operasional."))}>Perbarui ringkasan</button></div>
      <div className="command-center-metrics">
        <article><span>Total siklus</span><strong>{commandCenter.cycleSummary.total}</strong><small>{commandCenter.cycleSummary.active} aktif · {commandCenter.cycleSummary.planned} direncanakan</small></article>
        <article><span>Tugas terlambat</span><strong>{commandCenter.careAlerts?.overdue??"—"}</strong><small>{commandCenter.careAlerts?.urgentOpen??"—"} prioritas mendesak</small></article>
        <article><span>Stok input menipis</span><strong>{commandCenter.inputInventory?.lowStockCount??"—"}</strong><small>{commandCenter.inputInventory?.activeItems??"—"} item aktif</small></article>
        <article><span>Kelompok stok panen</span><strong>{commandCenter.harvestStock?.length??"—"}</strong><small>Saldo tersedia ditampilkan terpisah menurut satuan</small></article>
      </div>
      <div className="command-center-grid">
        {commandCenter.financials&&<section><h4>Ekonomi usaha tani</h4>{commandCenter.financials.length===0?<p className="muted">Belum ada transaksi.</p>:commandCenter.financials.map(item=><article key={item.currency}><strong>{item.currency} · {Number(item.grossMargin).toLocaleString("id-ID")}</strong><small>Margin kotor · Biaya {Number(item.totalCost).toLocaleString("id-ID")} · Pendapatan {Number(item.totalRevenue).toLocaleString("id-ID")}</small></article>)}</section>}
        {commandCenter.cycleProfitability&&<section><h4>Profitabilitas per siklus</h4>{commandCenter.cycleProfitability.length===0?<p className="muted">Belum ada transaksi pada siklus tanam.</p>:commandCenter.cycleProfitability.map(item=><article key={item.plantingCycleId+"-"+item.currency}><strong>{item.plantingCycleName} · {item.currency}</strong><small>Surplus/defisit {Number(item.netProfit).toLocaleString("id-ID")} · Pendapatan {Number(item.realizedRevenue).toLocaleString("id-ID")} · Biaya {Number(item.totalCost).toLocaleString("id-ID")}</small><small>{item.ledgerEntries} transaksi ledger · Biaya tertaut {item.linkedCostEntries} ({Number(item.linkedCostAmount).toLocaleString("id-ID")}) · Belum tertaut {item.unlinkedCostEntries} ({Number(item.unlinkedCostAmount).toLocaleString("id-ID")})</small></article>)}</section>}
        {commandCenter.careAlerts&&<section><h4>Perlu tindak lanjut</h4><p>{commandCenter.careAlerts.dueNext7Days} tugas jatuh tempo 7 hari ke depan</p>{commandCenter.careAlerts.overdueItems.length===0?<p className="muted">Tidak ada tugas terlambat.</p>:commandCenter.careAlerts.overdueItems.slice(0,5).map(task=><article key={task.id}><strong>{task.title}</strong><small>{task.plantingCycleName} · Tenggat {new Date(task.dueAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</small></article>)}</section>}
        {commandCenter.inputInventory&&<section><h4>Stok sarana produksi</h4>{commandCenter.inputInventory.lowStockItems.length===0?<p className="muted">Tidak ada stok di bawah batas minimum.</p>:commandCenter.inputInventory.lowStockItems.slice(0,6).map(item=><article key={item.id}><strong>{item.name}</strong><small>{Number(item.quantityOnHand).toLocaleString("id-ID")} {item.quantityUnit} · batas minimum {Number(item.reorderLevel).toLocaleString("id-ID")}</small></article>)}</section>}
        {commandCenter.harvestStock&&<section><h4>Persediaan hasil panen</h4>{commandCenter.harvestStock.length===0?<p className="muted">Belum ada panen diterima sebagai stok.</p>:commandCenter.harvestStock.map(item=><article key={item.unit}><strong>{Number(item.available).toLocaleString("id-ID")} {item.unit} tersedia</strong><small>{Number(item.received).toLocaleString("id-ID")} diterima · {Number(item.sold).toLocaleString("id-ID")} terjual</small></article>)}</section>}
        {commandCenter.recentSales&&<section><h4>Penjualan terbaru</h4>{commandCenter.recentSales.length===0?<p className="muted">Belum ada penjualan tercatat.</p>:commandCenter.recentSales.slice(0,5).map(sale=><article key={sale.id}><strong>{Number(sale.amount).toLocaleString("id-ID")} {sale.currency}</strong><small>{Number(sale.quantity).toLocaleString("id-ID")} · {sale.plantingCycleName} · {sale.buyerName||"Pembeli tidak dicantumkan"}</small><small>{new Date(sale.soldAt).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"})}</small></article>)}</section>}
      </div>
      {selectedCycle&&<section id="growth-intelligence" className="command-center-recovery" aria-label="Recovery Intelligence siklus terpilih">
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
      {selectedCycle&&canReadDecisionEvidence&&<section id="decision-support" className="decision-support-panel" aria-label="Agricultural Decision Support">
        <div className="command-center-recovery-heading">
          <div><p className="eyebrow">AGRICULTURAL INTELLIGENCE · EVIDENCE AGGREGATOR</p><h4>Decision Support · {selectedCycle.name}</h4><p className="muted">{selectedCycle.cropName} · {decisionEvidence?.cycle.growthStageName??selectedCycle.currentStageName??"Fase belum ditetapkan"}</p></div>
          <button type="button" className="button-quiet" disabled={decisionEvidenceLoading} onClick={()=>loadDecisionEvidence().catch(e=>setError(e instanceof Error?e.message:"Gagal memperbarui bukti."))}>Perbarui bukti</button>
        </div>
        {decisionEvidenceLoading?<p className="muted">Menggabungkan bukti agronomis…</p>:!decisionEvidence?<p className="muted">Bukti belum tersedia. Periksa koneksi dan kewenangan akun.</p>:<>
          <div className="decision-support-status">
            <strong>{decisionEvidence.decisionSupport.status==="evidence_available_review_required"?"Bukti tersedia · perlu tinjauan ahli":"Bukti belum mencukupi"}</strong>
            <span>{decisionEvidence.plantHealth.openCaseCount} kasus terbuka · {decisionEvidence.soil.analyzedSampleCount} sampel tanah dianalisis · {decisionEvidence.approvedKnowledge.length} klaim pengetahuan disetujui</span>
          </div>
          <div className="decision-support-grid">
            <article><h5>Kesehatan tanaman</h5>
              <p>{decisionEvidence.plantHealth.unresolvedCriticalOrHighCount} kasus berat/kritis belum terselesaikan</p>
              {decisionEvidence.plantHealth.cases.length===0?<small className="muted">Belum ada kasus kesehatan tanaman.</small>:decisionEvidence.plantHealth.cases.slice(0,4).map(item=><div className="decision-support-item" key={item.id}><strong>{item.symptomSummary}</strong><small>{item.severity} · {item.status} · {new Date(item.firstObservedAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})}</small>{item.evidenceSummary&&<small>{item.evidenceSummary}</small>}{item.uncertaintyNotes&&<small className="muted">Ketidakpastian: {item.uncertaintyNotes}</small>}</div>)}
            </article>
            <article><h5>Bukti tanah</h5>
              {decisionEvidence.soil.samples.length===0?<small className="muted">Belum ada sampel yang terhubung ke siklus ini.</small>:decisionEvidence.soil.samples.slice(0,3).map(sample=><div className="decision-support-item" key={sample.id}><strong>{sample.sampleCode} · {sample.status}</strong><small>{new Date(sample.sampledAt).toLocaleDateString("id-ID",{timeZone:"Asia/Jakarta"})} · {sample.samplingMethod}</small>{sample.measurements.slice(0,5).map(m=><small key={m.id}>{m.parameterLabel}: {m.value} {m.unit} · {m.quality}</small>)}</div>)}
            </article>
            <article><h5>Pengetahuan disetujui</h5>
              {decisionEvidence.approvedKnowledge.length===0?<small className="muted">Belum ada klaim pengetahuan aktif untuk tanaman ini.</small>:decisionEvidence.approvedKnowledge.slice(0,4).map(claim=><div className="decision-support-item" key={claim.id}><strong>{claim.domain} · {claim.riskClass}</strong><small>{claim.statement}</small><small>Revisi {claim.revisionNo} · {claim.evidenceClass}</small>{claim.sources?.[0]?.url&&<a href={claim.sources[0].url} target="_blank" rel="noreferrer">Lihat sumber</a>}</div>)}
            </article>
          </div>
          <div className="decision-support-gaps"><strong>Konteks yang belum tersedia / perlu diperiksa</strong>
            {decisionEvidence.decisionSupport.reasons.length===0?<p className="muted">Tidak ada kekurangan bukti yang ditandai oleh aggregator.</p>:<ul>{decisionEvidence.decisionSupport.reasons.map(reason=><li key={reason}>{reason.replaceAll("_"," ")}</li>)}</ul>}
            <div className="decision-weather">
              <strong>Cuaca · {decisionEvidence.weather.status==="available"?"Data tersedia":decisionEvidence.weather.status==="location_unavailable"?"Lokasi kebun belum lengkap": "Layanan cuaca belum tersedia"}</strong>
              {decisionEvidence.weather.current&&<div className="decision-weather-current">
                <span>{decisionEvidence.weather.current.temperatureC===null?"—":`${decisionEvidence.weather.current.temperatureC}°C`} suhu</span>
                <span>{decisionEvidence.weather.current.relativeHumidityPct===null?"—":`${decisionEvidence.weather.current.relativeHumidityPct}%`} kelembapan</span>
                <span>{decisionEvidence.weather.current.precipitationMm===null?"—":`${decisionEvidence.weather.current.precipitationMm} mm`} hujan</span>
                <span>{decisionEvidence.weather.current.windSpeedKmh===null?"—":`${decisionEvidence.weather.current.windSpeedKmh} km/j`} angin</span>
              </div>}
              {decisionEvidence.weather.daily.length>0&&<ul>{decisionEvidence.weather.daily.map(day=><li key={day.date}>{day.date}: {day.temperatureMinC??"—"}–{day.temperatureMaxC??"—"}°C · hujan {day.precipitationSumMm??"—"} mm</li>)}</ul>}
              {decisionEvidence.weather.reason&&<p className="muted">{decisionEvidence.weather.reason}</p>}
              <small className="muted">{decisionEvidence.weather.attribution}</small>
            </div>
          </div>
          <p className="recovery-guardrail">Status ini bukan diagnosis atau rekomendasi tindakan. Interpretasi dan keputusan budidaya tetap memerlukan bukti yang sesuai serta tinjauan agronomis. Tidak ada dosis input atau tugas perawatan otomatis yang dibuat.</p>
        </>}
      </section>}
    </section>}
    <CareCalendar tenantId={tenantId} />
    {loading?<div className="empty-state">Memuat data kebun…</div>:<>
      <section id="farm-gis-workspace" className="farm-card farm-gis-workspace" aria-labelledby="farm-gis-heading">
        <div className="farm-section-heading">
          <div><p className="eyebrow">GIS · RUANG SPASIAL KEBUN</p><h3 id="farm-gis-heading">Peta kebun & petak</h3>
            <p className="muted">Batas petak ditampilkan hanya jika geometri GeoJSON tervalidasi tersedia. Titik pusat kebun tetap menjadi data lokasi yang terpisah.</p>
          </div>
          <span className={farms.find(item=>item.id===farmId)?.latitude!=null&&farms.find(item=>item.id===farmId)?.longitude!=null?"state-pill state-active":"state-pill state-planned"}>
            {farms.find(item=>item.id===farmId)?.latitude!=null&&farms.find(item=>item.id===farmId)?.longitude!=null?"Titik kebun tersedia":"Titik kebun belum tersedia"}
          </span>
        </div>
        {farmId && farms.find(item=>item.id===farmId)?.latitude!=null && farms.find(item=>item.id===farmId)?.longitude!=null ? <div className="farm-gis-location">
          <span className="farm-gis-plot-symbol" aria-hidden="true">⌖</span>
          <span><strong>{farms.find(item=>item.id===farmId)?.name}</strong><small>Koordinat pusat kebun · {Number(farms.find(item=>item.id===farmId)?.latitude).toFixed(6)}, {Number(farms.find(item=>item.id===farmId)?.longitude).toFixed(6)}</small></span>
          <a href={`https://www.openstreetmap.org/?mlat=${farms.find(item=>item.id===farmId)?.latitude}&mlon=${farms.find(item=>item.id===farmId)?.longitude}#map=16/${farms.find(item=>item.id===farmId)?.latitude}/${farms.find(item=>item.id===farmId)?.longitude}`} target="_blank" rel="noreferrer">Buka peta</a>
        </div> : <p className="muted">Koordinat pusat kebun belum dicatat. Lengkapi lokasi farm sebelum menampilkan titik pada peta.</p>}
        {plots.length===0 ? <p className="muted">Belum ada petak untuk ditampilkan pada ruang GIS.</p> :
          <div className="farm-gis-plot-list">{plots.map(plot=><button key={plot.id} type="button" className={plotId===plot.id?"farm-gis-plot active":"farm-gis-plot"} onClick={()=>setPlotId(plot.id)}>
            <span className="farm-gis-plot-symbol" aria-hidden="true">⌖</span>
            <span><strong>{plot.name}</strong><small>{plot.areaValue!=null?`${plot.areaValue} ${plot.areaUnit??""}`:"Luas belum dicatat"} · {plot.soilType??"Jenis tanah belum dicatat"}</small></span>
            <span className="farm-gis-plot-status">{plot.status}</span>
          </button>)}</div>}
        <FarmGisMap
          plots={plots.filter(item=>item.farmId===farmId)}
          selectedPlotId={plotId}
          center={gisCenter}
          onSelectPlot={setPlotId}
          onSaveBoundary={savePlotBoundary}
        />
        <BoundaryConflictReview tenantId={tenantId} farmId={farmId} onResolved={() => { void refreshBoundaryQueueSummary(); }} />
      </section>
      <div className="farm-metrics">
        <article><span>Farm</span><strong>{farms.length}</strong></article>
        <article><span>Plot aktif</span><strong>{activePlots.length}</strong></article>
        <article><span>Siklus tanam</span><strong>{cycles.length}</strong></article>
        <article><span>Observasi</span><strong>{observations.length}</strong></article>
      </div>
      <div id="farm-structure" className="farm-grid">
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
      <section id="planting-cycles" className="farm-card farm-cycle-card"><div className="farm-section-heading"><div><h3>Siklus tanam</h3><p className="muted">Pilih plot untuk melihat siklus dan progres budidaya.</p></div>
        {plotId&&<form className="inline-form" onSubmit={e=>submit(e,async()=>{const form=e.currentTarget;const data=new FormData(form);await request(`/api/v1/tenants/${tenantId}/plots/${plotId}/planting-cycles`,{method:"POST",body:JSON.stringify({cropId:String(data.get("cropId")),name:String(data.get("name")).trim(),plantedOn:String(data.get("plantedOn"))||undefined})});form.reset();await loadCycles();})}>
          <select name="cropId" required defaultValue=""><option value="" disabled>Pilih tanaman</option>{crops.map(c=><option key={c.crop_id} value={c.crop_id}>{c.name}</option>)}</select><input name="name" placeholder="Nama siklus" required maxLength={160}/><input name="plantedOn" type="date" aria-label="Tanggal tanam"/><button disabled={saving||!activePlots.length}>Buat siklus</button>
        </form>}
      </div>
      {!plotId?<p className="muted">Pilih plot terlebih dahulu.</p>:cycles.length===0?<p className="muted">Belum ada siklus tanam pada plot ini.</p>:<div className="cycle-list">{cycles.map(c=><button key={c.id} type="button" className={cycleId===c.id?"cycle-item active":"cycle-item"} onClick={()=>setCycleId(c.id)}><span><strong>{c.name}</strong><small>{c.cropName} · {c.plantedOn??"Tanggal tanam belum diisi"}</small></span><span className={`state-pill state-${c.status}`}>{c.status}</span></button>)}</div>}
      {selectedCycle&&<div id="cycle-monitoring" className="cycle-detail"><div><h4>{selectedCycle.name}</h4><p className="muted">{selectedCycle.cropName} · {selectedCycle.currentStageName??"Tahap belum ditetapkan"}</p></div>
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
        <section id="cycle-performance" className="farm-card" aria-labelledby="cycle-performance-heading">
          <div className="farm-section-heading"><div><h4 id="cycle-performance-heading">Kinerja panen dan penjualan</h4><p className="muted">Ketertelusuran hasil panen berdasarkan grade dan satuan dari catatan panen hingga penjualan.</p></div><button type="button" className="button-quiet" onClick={()=>request<ApiEnvelope<CyclePerformance>>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/performance`).then(result=>setCyclePerformance(result.data)).catch(e=>setError(e instanceof Error?e.message:"Gagal memperbarui kinerja siklus."))}>Perbarui</button></div>
          {cyclePerformanceLoading?<p className="muted">Memuat kinerja siklus…</p>:!cyclePerformance?<p className="muted">Data kinerja siklus belum tersedia.</p>:<>
            <h5>Kualitas hasil panen</h5>
            {cyclePerformance.harvestQualityByGrade.length===0?<p className="muted">Belum ada catatan panen.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Grade</th><th>Satuan</th><th>Catatan</th><th>Bruto</th><th>Bersih tercatat</th><th>Ditolak</th></tr></thead><tbody>{cyclePerformance.harvestQualityByGrade.map((item,index)=><tr key={item.grade+"-"+item.unit+"-"+index}><td>{item.grade==="ungraded"?"Belum dinilai":item.grade}</td><td>{item.unit}</td><td>{item.records}</td><td>{Number(item.gross).toLocaleString("id-ID")}</td><td>{Number(item.netRecorded).toLocaleString("id-ID")}</td><td>{Number(item.rejected).toLocaleString("id-ID")}</td></tr>)}</tbody></table></div>}
            <h5>Profitabilitas siklus tanam</h5>
            {!cyclePerformance.access.finance?<p className="muted">Ringkasan profitabilitas memerlukan hak akses keuangan.</p>:!cyclePerformance.profitabilityByCurrency||cyclePerformance.profitabilityByCurrency.length===0?<p className="muted">Belum ada transaksi ledger untuk menghitung profitabilitas.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Mata uang</th><th>Total biaya</th><th>Pendapatan terealisasi</th><th>Laba bersih</th><th>Margin</th><th>Selisih ledger penjualan</th></tr></thead><tbody>{cyclePerformance.profitabilityByCurrency.map(item=><tr key={item.currency}><td>{item.currency}</td><td>{Number(item.totalCost).toLocaleString("id-ID")}</td><td>{Number(item.realizedRevenue).toLocaleString("id-ID")}</td><td>{Number(item.netProfit).toLocaleString("id-ID")}</td><td>{item.marginPct===null?"—":String(Number(item.marginPct).toLocaleString("id-ID",{maximumFractionDigits:2})+"%")}</td><td>{Number(item.salesLedgerVariance).toLocaleString("id-ID")}</td></tr>)}</tbody></table></div>}
            <h5>Komposisi biaya per kategori</h5>
            {!cyclePerformance.access.finance?<p className="muted">Rincian biaya memerlukan hak akses keuangan.</p>:!cyclePerformance.costByCategory||cyclePerformance.costByCategory.length===0?<p className="muted">Belum ada biaya yang tercatat.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Kategori</th><th>Mata uang</th><th>Jumlah transaksi</th><th>Total biaya</th></tr></thead><tbody>{cyclePerformance.costByCategory.map(item=><tr key={item.currency+"-"+item.category}><td>{item.category}</td><td>{item.currency}</td><td>{item.entries}</td><td>{Number(item.totalCost).toLocaleString("id-ID")}</td></tr>)}</tbody></table></div>}
            <h5>Ketertelusuran sumber biaya</h5>
            {!cyclePerformance.access.finance?<p className="muted">Rincian sumber biaya memerlukan hak akses keuangan.</p>:!cyclePerformance.costAttribution||cyclePerformance.costAttribution.length===0?<p className="muted">Belum ada transaksi biaya.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Sumber</th><th>Nama sumber</th><th>Kategori ledger</th><th>Mata uang</th><th>Transaksi</th><th>Total biaya</th><th>Ketertelusuran</th></tr></thead><tbody>{cyclePerformance.costAttribution.map((item,index)=><tr key={item.currency+"-"+item.category+"-"+item.sourceType+"-"+(item.sourceId??index)}><td>{item.sourceType==="farm_input"?"Input pertanian":item.sourceType==="treatment"?"Perlakuan":item.sourceType==="care_task"?"Tugas perawatan":"Tidak tertaut"}</td><td>{item.sourceName}</td><td>{item.category}</td><td>{item.currency}</td><td>{item.entries}</td><td>{Number(item.totalCost).toLocaleString("id-ID")}</td><td>{item.traceability==="linked"?"Tertaut":"Belum tertaut"}</td></tr>)}</tbody></table></div>}
            <h5>Hasil penjualan tertaut</h5>
            {!cyclePerformance.access.finance?<p className="muted">Rincian penjualan dan pendapatan memerlukan hak akses keuangan.</p>:!cyclePerformance.harvestSalesByGrade||cyclePerformance.harvestSalesByGrade.length===0?<p className="muted">Belum ada penjualan dari stok hasil panen.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Grade asal</th><th>Satuan</th><th>Terjual</th><th>Transaksi</th><th>Mata uang</th><th>Pendapatan</th></tr></thead><tbody>{cyclePerformance.harvestSalesByGrade.map((item,index)=><tr key={item.grade+"-"+item.unit+"-"+item.currency+"-"+index}><td>{item.grade==="ungraded"?"Belum dinilai":item.grade}</td><td>{item.unit}</td><td>{Number(item.quantitySold).toLocaleString("id-ID")}</td><td>{item.saleCount}</td><td>{item.currency}</td><td>{Number(item.revenue).toLocaleString("id-ID")}</td></tr>)}</tbody></table></div>}
            <h5>Rekonsiliasi kuantitas per catatan panen</h5>
            {!cyclePerformance.access.inventory?<p className="muted">Rekonsiliasi stok memerlukan hak akses inventaris.</p>:!cyclePerformance.harvestReconciliation||cyclePerformance.harvestReconciliation.length===0?<p className="muted">Belum ada catatan panen untuk direkonsiliasi.</p>:<div className="cycle-performance-table"><table><thead><tr><th>Grade</th><th>Panen bersih</th><th>Diterima</th><th>Terjual</th><th>Sisa stok</th><th>Selisih</th><th>Status</th></tr></thead><tbody>{cyclePerformance.harvestReconciliation.map(item=><tr key={item.harvestRecordId}><td>{item.grade==="ungraded"?"Belum dinilai":item.grade}</td><td>{Number(item.expectedStockQuantity).toLocaleString("id-ID")} {item.unit}</td><td>{Number(item.receivedQuantity).toLocaleString("id-ID")}</td><td>{Number(item.soldQuantity).toLocaleString("id-ID")}</td><td>{Number(item.availableQuantity).toLocaleString("id-ID")}</td><td>{Number(item.receiptVariance).toLocaleString("id-ID")} / {Number(item.salesVariance).toLocaleString("id-ID")}</td><td><span className={item.status==="balanced"?"state-pill state-active":item.status==="mismatch"?"state-pill state-failed":"state-pill"}>{item.status==="balanced"?"Seimbang":item.status==="mismatch"?"Perlu pemeriksaan":"Belum diterima"}</span></td></tr>)}</tbody></table></div>}
          </>}
        </section>
        <div id="growth-monitoring"><GrowthMonitoringTimeline tenantId={tenantId} cycleId={cycleId}/></div>
        <div id="farm-operations"><FarmOperations tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} cropId={selectedCycle.cropId} plantedOn={selectedCycle.plantedOn} growthStages={fieldGuide?.growthStages??[]}/></div>
        <div id="plant-health"><PlantHealthPanel tenantId={tenantId} cycleId={cycleId} cycleStatus={selectedCycle.status} role={role} observations={observations.map(item=>({id:item.id,observedAt:item.observedAt,summary:item.summary}))}/></div>
      </div>}
      </section>
      <div id="plant-encyclopedia"><CropEncyclopedia /></div>
      {canManageDevices&&<div id="device-management"><DeviceManagement tenantId={tenantId} role={role}/></div>}
    </>}
    <p className="farm-footnote">Observasi disimpan ke antrean IndexedDB yang dipisahkan berdasarkan tenant dan perangkat. Sinkronisasi ke server tetap manual. Penciptaan farm, plot, dan siklus serta pemuatan data masih memerlukan koneksi.</p>
  </section>;
}
