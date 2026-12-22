"use client";

import { useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Cycle = {
  id:string; plotId:string; plotName:string; farmId:string; farmName:string;
  cropId:string; cropName:string; cropCode:string; name:string; status:string;
  plantedOn?:string|null; plotAreaValueSnapshot?:number|string|null; plotAreaUnitSnapshot?:string|null;
};
type Harvest = { id:string; quantityGross:string|number; quantityNet?:string|number|null; quantityUnit:string; harvestedAt:string };
type Economy = { currency:string; totalCost:string|number; totalRevenue:string|number; net:string|number; entryCount:number };
type Envelope<T> = { data:T; error?:{message?:string} };
type Result = { cycle:Cycle; harvests:Harvest[]; economics:Economy[]; harvestError:boolean; economyError:boolean };
type Row = { result:Result; unit:string; gross:number; net:number|null; records:number; areaHa:number|null; yieldPerHa:number|null };

const numeric = (value:string|number) => {
  const parsed=Number(value);
  return Number.isFinite(parsed)?parsed:0;
};
const hectares = (value:number|string|null|undefined,unit:string|null|undefined) => {
  const area=Number(value);
  if(!Number.isFinite(area)||area<=0)return null;
  if(unit==="ha")return area;
  if(unit==="m2")return area/10000;
  if(unit==="acre")return area*0.40468564224;
  return null;
};
const quantity = (value:number) => value.toLocaleString("id-ID",{maximumFractionDigits:3});
const money = (value:number,currency:string) => {
  try { return new Intl.NumberFormat("id-ID",{style:"currency",currency,maximumFractionDigits:0}).format(value); }
  catch { return `${currency} ${value.toLocaleString("id-ID")}`; }
};

export function FarmProductivityComparison({tenantId,farmId,role}:{tenantId:string;farmId:string;role:string}) {
  const [cycles,setCycles]=useState<Cycle[]>([]);
  const [results,setResults]=useState<Result[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const canLedgerRead=["owner","admin","farm_manager","agronomist","viewer"].includes(role);

  useEffect(()=>{
    let live=true;
    async function load(){
      setLoading(true);setError("");setCycles([]);setResults([]);
      try {
        const supabase=createSupabaseBrowserClient();
        const {data,error:authError}=await supabase.auth.getSession();
        if(authError)throw authError;
        const token=data.session?.access_token;
        if(!token)throw new Error("Sesi login tidak tersedia.");
        const request=async<T,>(path:string):Promise<T>=>{
          const response=await fetch(path,{headers:{Authorization:`Bearer ${token}`}});
          const payload=await response.json().catch(()=>({})) as Envelope<T>;
          if(!response.ok)throw new Error(payload.error?.message??`Permintaan gagal (HTTP ${response.status}).`);
          return payload.data;
        };
        const list=await request<Cycle[]>(`/api/v1/tenants/${tenantId}/farms/${farmId}/planting-cycles/performance`);
        if(!live)return;
        setCycles(list);
        const selected=list.slice(0,12);
        const loaded=await Promise.all(selected.map(async cycle=>{
          const [harvestResult,economyResult]=await Promise.allSettled([
            request<Harvest[]>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycle.id}/harvests`),
            canLedgerRead?request<Economy[]>(`/api/v1/tenants/${tenantId}/planting-cycles/${cycle.id}/economics`):Promise.resolve([] as Economy[])
          ]);
          return {
            cycle,
            harvests:harvestResult.status==="fulfilled"?harvestResult.value:[],
            economics:economyResult.status==="fulfilled"?economyResult.value:[],
            harvestError:harvestResult.status==="rejected",
            economyError:economyResult.status==="rejected"
          } satisfies Result;
        }));
        if(live){
          setResults(loaded);
          if(loaded.some(row=>row.harvestError))setError("Sebagian catatan panen gagal dimuat. Data yang gagal tidak diperlakukan sebagai nol.");
          else if(loaded.some(row=>row.economyError))setError("Sebagian data ekonomi gagal dimuat; informasi ekonomi yang tidak tersedia tidak ditampilkan.");
        }
      } catch(e) {
        if(live)setError(e instanceof Error?e.message:"Perbandingan produktivitas gagal dimuat.");
      } finally { if(live)setLoading(false); }
    }
    void load();
    return ()=>{live=false;};
  },[tenantId,farmId,canLedgerRead]);

  const groups=useMemo(()=>{
    const map=new Map<string,{cropId:string;cropName:string;unit:string;rows:Row[]}>();
    for(const result of results){
      const units=new Map<string,Harvest[]>();
      for(const harvest of result.harvests){
        const unit=harvest.quantityUnit.trim()||"unit";
        units.set(unit,[...(units.get(unit)??[]),harvest]);
      }
      for(const [unit,records] of units){
        const gross=records.reduce((sum,item)=>sum+numeric(item.quantityGross),0);
        const netComplete=records.every(item=>item.quantityNet!==null&&item.quantityNet!==undefined&&item.quantityNet!=="");
        const net=netComplete?records.reduce((sum,item)=>sum+numeric(item.quantityNet!),0):null;
        const areaHa=hectares(result.cycle.plotAreaValueSnapshot,result.cycle.plotAreaUnitSnapshot);
        const key=`${result.cycle.cropId}::${unit}`;
        const group=map.get(key)??{cropId:result.cycle.cropId,cropName:result.cycle.cropName,unit,rows:[]};
        group.rows.push({result,unit,gross,net,records:records.length,areaHa,yieldPerHa:areaHa?gross/areaHa:null});
        map.set(key,group);
      }
    }
    return [...map.values()].map(group=>({...group,rows:[...group.rows].sort((a,b)=>(b.yieldPerHa??-1)-(a.yieldPerHa??-1))}));
  },[results]);

  return <section className="farm-productivity-card" aria-labelledby="farm-productivity-heading">
    <div className="farm-section-heading"><div><h3 id="farm-productivity-heading">Analitik produktivitas lintas plot</h3><p className="muted">Perbandingan maksimal 12 siklus terbaru pada farm terpilih. Hanya komoditas dan satuan panen yang sama yang dibandingkan.</p></div></div>
    {loading&&<p className="muted">Mengambil data siklus, panen, dan ekonomi…</p>}
    {error&&<p className="error" role="status">{error}</p>}
    {!loading&&cycles.length===0&&<p className="muted">Belum ada siklus aktif atau selesai yang dapat dibandingkan pada farm ini.</p>}
    {!loading&&cycles.length>12&&<p className="muted">Menampilkan 12 dari {cycles.length} siklus terbaru. Filter periode dan komoditas akan ditambahkan pada tahap analitik berikutnya.</p>}
    {!loading&&cycles.length>0&&groups.length===0&&<p className="muted">Siklus tersedia, tetapi belum memiliki catatan panen.</p>}
    {groups.map(group=><section className="farm-productivity-group" key={group.cropId+group.unit}>
      <h5>{group.cropName} · {group.unit}</h5>
      <div className="farm-productivity-table-wrap"><table className="farm-productivity-table">
        <thead><tr><th>Urutan</th><th>Plot / Siklus</th><th>Panen bruto</th><th>Produktivitas</th><th>Ekonomi tercatat</th></tr></thead>
        <tbody>{group.rows.map((row,index)=>{
          const economics=row.result.economics;
          return <tr key={row.result.cycle.id}>
            <td>{row.yieldPerHa===null?"—":<span className="farm-productivity-rank">#{index+1}</span>}</td>
            <td><strong>{row.result.cycle.plotName}</strong><small>{row.result.cycle.name} · {row.result.cycle.plantedOn??"Tanggal tanam tidak dicatat"} · {row.result.cycle.status}</small></td>
            <td>{quantity(row.gross)} {group.unit}<small>{row.records} catatan panen</small></td>
            <td>{row.yieldPerHa===null?"Luas historis tidak tersedia":`${quantity(row.yieldPerHa)} ${group.unit}/ha`}</td>
            <td>{!canLedgerRead?"Tidak diizinkan":row.result.economyError?"Gagal dimuat":economics.length===0?"Belum ada transaksi":economics.map(item=><small key={item.currency}>Pendapatan {money(numeric(item.totalRevenue),item.currency)} · Biaya {money(numeric(item.totalCost),item.currency)} · Neto {money(numeric(item.net),item.currency)}</small>)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>)}
    <p className="operations-footnote">Produktivitas menggunakan panen bruto dibagi snapshot luas lahan saat siklus dibuat. Data lintas komoditas dan satuan panen tidak digabung. Peringkat hanya berlaku di kelompok komoditas dan satuan yang sama. Perbandingan ini belum dinormalisasi menurut durasi siklus, musim, varietas, atau kondisi tanah; angka ekonomi hanya mencakup transaksi ledger yang tercatat dan dipisahkan menurut mata uang.</p>
  </section>;
}
