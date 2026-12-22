"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type CalendarTask={
 id:string;title:string;taskType:string;priority:string;status:string;
 scheduledFor?:string|null;dueAt?:string|null;calendarAt:string;
 farmName:string;plotName:string;cropName:string;cycleName:string;
 description?:string|null;
};
type Envelope={data:CalendarTask[];meta:{from:string;to:string;count:number};error?:{message?:string}};

function localDate(date:Date){const y=date.getFullYear();const m=String(date.getMonth()+1).padStart(2,"0");const d=String(date.getDate()).padStart(2,"0");return `${y}-${m}-${d}`;}
function plusDays(value:string,days:number){const date=new Date(`${value}T12:00:00`);date.setDate(date.getDate()+days);return localDate(date);}
const statusLabel:Record<string,string>={open:"Terbuka",assigned:"Ditugaskan",in_progress:"Dikerjakan",completed:"Selesai",cancelled:"Dibatalkan"};
const typeLabel:Record<string,string>={watering:"Penyiraman",fertilizing:"Pemupukan",pruning:"Pemangkasan",weeding:"Penyiangan",scouting:"Pengamatan",pest_control:"Pengendalian hama",disease_control:"Pengendalian penyakit",soil_preparation:"Persiapan tanah",transplanting:"Pindah tanam",harvest:"Panen",other:"Lainnya"};

export function CareCalendar({tenantId}:{tenantId:string}){
 const today=useMemo(()=>localDate(new Date()),[]);
 const [from,setFrom]=useState(today);
 const [to,setTo]=useState(plusDays(today,30));
 const [status,setStatus]=useState("active");
 const [tasks,setTasks]=useState<CalendarTask[]>([]);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState("");
 const [reload,setReload]=useState(0);
 const load=useCallback(async()=>{
  if(!from||!to)return;
  setLoading(true);setError("");
  try{
   const supabase=createSupabaseBrowserClient();
   const {data:sessionData,error:sessionError}=await supabase.auth.getSession();
   if(sessionError)throw sessionError;
   const token=sessionData.session?.access_token;
   if(!token)throw new Error("Sesi login tidak tersedia.");
   const query=new URLSearchParams({from,to});
   if(status!=="all")query.set("status",status);
   const response=await fetch(`/api/v1/tenants/${tenantId}/care-calendar?${query}`,{headers:{Authorization:`Bearer ${token}`}});
   const payload=await response.json() as Envelope;
   if(!response.ok)throw new Error(payload.error?.message??"Kalender perawatan gagal dimuat.");
   setTasks(payload.data);
  }catch(e){setError(e instanceof Error?e.message:"Gagal memuat kalender.");}
  finally{setLoading(false);}
 },[tenantId,from,to,status,reload]);
 useEffect(()=>{void load();},[load]);
 const grouped=useMemo(()=>{
  const groups=new Map<string,CalendarTask[]>();
  for(const task of tasks){const key=task.calendarAt.slice(0,10);groups.set(key,[...(groups.get(key)??[]),task]);}
  return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b));
 },[tasks]);
 const activeCount=tasks.filter(t=>["open","assigned","in_progress"].includes(t.status)).length;
 const overdueCount=tasks.filter(t=>["open","assigned","in_progress"].includes(t.status)&&t.calendarAt<new Date().toISOString()).length;
 return <section className="farm-card care-calendar" aria-labelledby="care-calendar-heading">
  <div className="farm-section-heading"><div><p className="eyebrow">OPERASIONAL LINTAS KEBUN</p><h3 id="care-calendar-heading">Kalender perawatan</h3><p className="muted">Seluruh tugas dari semua siklus tanam dalam tenant ini.</p></div>
   <button type="button" className="button-quiet" onClick={()=>setReload(v=>v+1)} disabled={loading}>Muat ulang</button>
  </div>
  <div className="operations-fields">
   <label>Dari<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
   <label>Sampai<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
   <label>Status<select value={status} onChange={e=>setStatus(e.target.value)}><option value="active">Belum selesai</option><option value="all">Semua status</option><option value="open">Terbuka</option><option value="assigned">Ditugaskan</option><option value="in_progress">Dikerjakan</option><option value="completed">Selesai</option><option value="cancelled">Dibatalkan</option></select></label>
  </div>
  <div className="farm-metrics">
   <article><span>Jumlah tugas</span><strong>{tasks.length}</strong></article>
   <article><span>Belum selesai</span><strong>{activeCount}</strong></article>
   <article><span>Lewat jadwal</span><strong>{overdueCount}</strong></article>
  </div>
  {error&&<p className="error" role="alert">{error}</p>}
  {loading?<p className="muted">Memuat kalender perawatan…</p>:tasks.length===0?<p className="muted">Tidak ada tugas terjadwal pada rentang tanggal ini. Perluas rentang atau pilih status lain.</p>:
   <div className="care-calendar-days">{grouped.map(([day,items])=><section key={day} className="care-calendar-day">
    <h4>{new Date(`${day}T12:00:00`).toLocaleDateString("id-ID",{weekday:"long",day:"numeric",month:"long",year:"numeric"})}<span>{items.length} tugas</span></h4>
    <div className="operations-list">{items.map(task=><article key={task.id} className="care-calendar-task">
     <div><strong>{task.title}</strong><small>{typeLabel[task.taskType]??task.taskType} · {task.farmName} / {task.plotName}</small><small>{task.cropName} · {task.cycleName}</small></div>
     <div><span className={`state-pill state-${task.status}`}>{statusLabel[task.status]??task.status}</span><small>Prioritas: {task.priority}</small><small>{new Date(task.calendarAt).toLocaleTimeString("id-ID",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Jakarta"})} WIB</small></div>
    </article>)}</div>
   </section>)}</div>}
  </section>;
}
