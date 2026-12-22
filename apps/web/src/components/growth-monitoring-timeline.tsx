"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type MetricValue={cropMetricId:string;numericValue?:number|string|null;textValue?:string|null;booleanValue?:boolean|null;unit?:string|null};
type Media={id:string;contentType:string;sizeBytes:number;caption?:string|null;uploadedAt?:string|null};
type Observation={id:string;observedAt:string;summary?:string|null;notes?:string|null;metrics:MetricValue[];media:Media[]};
type CycleEvent={id:string;eventType:string;fromValue?:unknown;toValue?:unknown;occurredAt:string};
type MetricDefinition={id:string;name:string;canonicalUnit?:string|null;valueType:string};
type Stage={id:string;name:string;sequenceNo:number};
type Envelope<T>={data:T;error?:{message?:string}};
type TimelineItem={id:string;kind:"observation"|"event";at:string;observation?:Observation;event?:CycleEvent};
const eventLabel:Record<string,string>={cycle_created:"Siklus dibuat",cycle_activated:"Siklus diaktifkan",stage_changed:"Fase pertumbuhan berubah",status_changed:"Status siklus berubah",cycle_harvested:"Siklus dipanen",cycle_failed:"Siklus gagal",cycle_cancelled:"Siklus dibatalkan"};
function stageId(value:unknown):string|null{if(!value||typeof value!=="object")return null;const v=value as Record<string,unknown>;const candidate=v.stageId??v.currentStageId??v.id;return typeof candidate==="string"?candidate:null;}
function formatDate(value:string){return new Date(value).toLocaleString("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"});}

export function GrowthMonitoringTimeline({tenantId,cycleId}:{tenantId:string;cycleId:string}){
 const [observations,setObservations]=useState<Observation[]>([]);
 const [events,setEvents]=useState<CycleEvent[]>([]);
 const [metrics,setMetrics]=useState<MetricDefinition[]>([]);
 const [stages,setStages]=useState<Stage[]>([]);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");
 const [revision,setRevision]=useState(0);
 const load=useCallback(async()=>{
  setLoading(true);setError("");
  try{
   const supabase=createSupabaseBrowserClient();
   const {data:auth,error:authError}=await supabase.auth.getSession();
   if(authError)throw authError;
   const token=auth.session?.access_token;
   if(!token)throw new Error("Sesi login tidak tersedia.");
   const headers={Authorization:`Bearer ${token}`};
   const base=`/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}`;
   const [observationResponse,eventResponse,guideResponse]=await Promise.all([
    fetch(`${base}/observations`,{headers}),fetch(`${base}/events`,{headers}),fetch(`${base}/field-guide`,{headers})
   ]);
   const [observationPayload,eventPayload,guidePayload]=await Promise.all([
    observationResponse.json() as Promise<Envelope<Observation[]>>,
    eventResponse.json() as Promise<Envelope<CycleEvent[]>>,
    guideResponse.json() as Promise<Envelope<{metrics:MetricDefinition[];growthStages:Stage[]}>>
   ]);
   for(const response of [observationResponse,eventResponse,guideResponse])if(!response.ok)throw new Error("Riwayat perkembangan tanaman gagal dimuat.");
   setObservations(observationPayload.data??[]);
   setEvents(eventPayload.data??[]);
   setMetrics(guidePayload.data.metrics??[]);
   setStages(guidePayload.data.growthStages??[]);
  }catch(e){setError(e instanceof Error?e.message:"Gagal memuat riwayat perkembangan.");}
  finally{setLoading(false);}
 },[tenantId,cycleId,revision]);
 useEffect(()=>{void load();},[load]);
 const timeline=useMemo<TimelineItem[]>(()=>[
  ...observations.map(observation=>({id:observation.id,kind:"observation" as const,at:observation.observedAt,observation})),
  ...events.map(event=>({id:event.id,kind:"event" as const,at:event.occurredAt,event}))
 ].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)),[observations,events]);
 const numericSeries=useMemo(()=>metrics.filter(metric=>metric.valueType==="number").map(metric=>{
  const points=observations.map(observation=>({at:observation.observedAt,value:observation.metrics.find(item=>item.cropMetricId===metric.id)?.numericValue}))
   .filter((point):point is {at:string;value:number|string}=>point.value!==undefined&&point.value!==null&&Number.isFinite(Number(point.value)))
   .map(point=>({...point,value:Number(point.value)})).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  return {metric,points};
 }).filter(series=>series.points.length>0),[metrics,observations]);
 const stageNames=new Map(stages.map(stage=>[stage.id,stage.name]));
 return <section className="farm-card growth-timeline" aria-labelledby="growth-timeline-heading">
  <div className="farm-section-heading"><div><p className="eyebrow">MONITORING BUDIDAYA</p><h3 id="growth-timeline-heading">Timeline perkembangan tanaman</h3><p className="muted">Gabungan observasi lapangan, pengukuran, dan perubahan fase pertumbuhan.</p></div>
   <button type="button" className="button-quiet" onClick={()=>setRevision(v=>v+1)} disabled={loading}>Perbarui</button>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}
  {loading?<p className="muted">Memuat riwayat perkembangan…</p>:<>
   <div className="farm-metrics growth-summary">
    <article><span>Observasi</span><strong>{observations.length}</strong></article>
    <article><span>Perubahan siklus</span><strong>{events.length}</strong></article>
    <article><span>Dokumentasi foto</span><strong>{observations.reduce((sum,item)=>sum+item.media.length,0)}</strong></article>
   </div>
   {numericSeries.length>0&&<section className="growth-charts"><h4>Tren pengukuran</h4>
    {numericSeries.map(({metric,points})=>{
     const values=points.map(point=>point.value),min=Math.min(...values),max=Math.max(...values),range=max-min||1;
     const coords=points.map((point,index)=>({x:points.length===1?300:20+index*560/(points.length-1),y:58-((point.value-min)/range)*46}));
     const line=coords.map(point=>`${point.x},${point.y}`).join(" ");
     return <article key={metric.id} className="growth-chart">
      <div className="growth-chart-heading"><strong>{metric.name}</strong><span>{points.length} titik data · {metric.canonicalUnit??"tanpa satuan"}</span></div>
      <svg viewBox="0 0 600 72" role="img" aria-label={`Grafik tren ${metric.name}`}>
       <line x1="20" y1="60" x2="580" y2="60" stroke="currentColor" opacity=".18"/>
       {points.length>1&&<polyline points={line} fill="none" stroke="#27834b" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>}
       {coords.map((point,index)=><circle key={index} cx={point.x} cy={point.y} r="4" fill="#27834b"/>)}
      </svg>
      <div className="growth-chart-range"><span>Min {min.toLocaleString("id-ID")}</span><strong>Terakhir {values[values.length-1].toLocaleString("id-ID")}</strong><span>Max {max.toLocaleString("id-ID")}</span></div>
     </article>;
    })}
   </section>}
   <section className="growth-events"><h4>Riwayat lapangan</h4>
    {timeline.length===0?<p className="muted">Belum ada observasi atau perubahan fase. Mulai catat kondisi tanaman untuk membangun riwayat pertumbuhan.</p>:
     <ol className="growth-timeline-list">{timeline.map(item=><li key={item.id} className={`growth-timeline-item growth-${item.kind}`}>
      <span className="growth-timeline-marker" aria-hidden="true"/>
      <div className="growth-timeline-content">
       <time>{formatDate(item.at)}</time>
       {item.kind==="observation"&&item.observation?<><strong>Observasi lapangan</strong><p>{item.observation.summary||item.observation.notes||"Observasi tanpa catatan teks."}</p>
        {item.observation.metrics.length>0&&<div className="growth-metric-values">{item.observation.metrics.map((value,index)=>{
         const definition=metrics.find(metric=>metric.id===value.cropMetricId);
         const display=value.numericValue!==null&&value.numericValue!==undefined?`${value.numericValue} ${value.unit??definition?.canonicalUnit??""}`:value.textValue??(value.booleanValue===undefined||value.booleanValue===null?"":value.booleanValue?"Ya":"Tidak");
         return <span key={value.cropMetricId??index}>{definition?.name??"Metrik"}: <b>{display}</b></span>;
        })}</div>}
        {item.observation.media.length>0&&<div className="growth-media-list"><span> <b>{item.observation.media.length} dokumentasi foto</b></span>{item.observation.media.map(media=><small key={media.id}>{media.caption||media.contentType} · {(media.sizeBytes/1024).toFixed(0)} KB</small>)}</div>}
       </>:item.event?<><strong>{eventLabel[item.event.eventType]??item.event.eventType.replaceAll("_"," ")}</strong>
        {item.event.eventType==="stage_changed"&&<p>{stageNames.get(stageId(item.event.fromValue)??"")??"Fase sebelumnya"} → {stageNames.get(stageId(item.event.toValue)??"")??"Fase baru"}</p>}
       </>:null}
      </div>
     </div></li>)}</ol>}
   </section>
  </>}
 </section>;
}
