"use client";

import { useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Cycle = { id:string; name:string; cropId:string; cropName:string; cropCode:string; status:string; plantedOn?:string|null; plotAreaValueSnapshot?:number|string|null; plotAreaUnitSnapshot?:string|null };
type Harvest = { id:string; harvestedAt:string; quantityGross:string|number; quantityNet?:string|number|null; quantityUnit:string };
type Economy = { currency:string; totalCost:string|number; totalRevenue:string|number; net:string|number; entryCount:number };
type Envelope<T> = { data:T; error?:{message?:string} };
type CycleResult = { cycle:Cycle; harvests:Harvest[]; economics:Economy[]; harvestError:boolean; economyError:boolean };

const number = (value:string|number) => {
  const parsed=Number(value);
  return Number.isFinite(parsed)?parsed:0;
};
const quantity = (value:number) => value.toLocaleString("id-ID",{maximumFractionDigits:3});
const money = (value:number,currency:string) => {
  try { return new Intl.NumberFormat("id-ID",{style:"currency",currency,maximumFractionDigits:0}).format(value); }
  catch { return `${currency} ${value.toLocaleString("id-ID")}`; }
};
const hectares = (value:number|string|null|undefined,unit:string|null|undefined) => {
  const area=Number(value);
  if(!Number.isFinite(area)||area<=0)return null;
  if(unit==="ha")return area;
  if(unit==="m2")return area/10000;
  if(unit==="acre")return area*0.40468564224;
  return null;
};

export function PlantingCyclePerformanceComparison({tenantId,cycles,role}:{tenantId:string;cycles:Cycle[];role:string}) {
  const [results,setResults]=useState<CycleResult[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const canLedgerRead=["owner","admin","farm_manager","agronomist","viewer"].includes(role);
  const candidates=useMemo(()=>[...cycles]
    .filter(c=>["active","harvested","failed"].includes(c.status))
    .sort((a,b)=>String(b.plantedOn??"").localeCompare(String(a.plantedOn??"")))
    .slice(0,12),[cycles]);

  useEffect(()=>{
    let active=true;
    async function load(){
      if(!candidates.length){setResults([]);setError("");return;}
      setLoading(true);setError("");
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
        const loaded=await Promise.all(candidates.map(async cycle=>{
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
          } satisfies CycleResult;
        }));
        if(active){
          setResults(loaded);
          if(loaded.some(row=>row.harvestError))setError("Sebagian riwayat panen tidak dapat dimuat. Data yang gagal tidak ditampilkan sebagai nol.");
        }
      } catch(e) {
        if(active)setError(e instanceof Error?e.message:"Perbandingan siklus gagal dimuat.");
      } finally { if(active)setLoading(false); }
    }
    void load();
    return ()=>{active=false;};
  },[tenantId,candidates,canLedgerRead]);

  const cohorts=useMemo(()=>{
    const groups=new Map<string,{cropName:string;cropCode:string;unit:string;rows:Array<{result:CycleResult;gross:number;net:number;netComplete:boolean;count:number}>}>();
    for(const result of results){
      const harvestGroups=new Map<string,Harvest[]>();
      for(const harvest of result.harvests){
        const unit=harvest.quantityUnit.trim()||"unit";
        harvestGroups.set(unit,[...(harvestGroups.get(unit)??[]),harvest]);
      }
      for(const [unit,records] of harvestGroups){
        const gross=records.reduce((sum,item)=>sum+number(item.quantityGross),0);
        const netComplete=records.every(item=>item.quantityNet!==null&&item.quantityNet!==undefined&&item.quantityNet!=="");
        const net=netComplete?records.reduce((sum,item)=>sum+number(item.quantityNet!),0):0;
        const key=`${result.cycle.cropId}::${unit}`;
        const group=groups.get(key)??{cropName:result.cycle.cropName,cropCode:result.cycle.cropCode,unit,rows:[]};
        group.rows.push({result,gross,net,netComplete,count:records.length});
        groups.set(key,group);
      }
    }
    return [...groups.values()].filter(group=>group.rows.length>0);
  },[results]);

  return <section className="cycle-comparison-card" aria-labelledby="cycle-comparison-heading">
    <div className="farm-section-heading"><div><h4 id="cycle-comparison-heading">Perbandingan performa siklus</h4><p className="muted">Membandingkan maksimal 12 siklus terbaru pada plot terpilih. Komoditas dan satuan panen dipisahkan agar tidak terjadi perbandingan yang keliru.</p></div></div>
    {loading?<p className="muted">Mengambil riwayat panen dan ekonomi siklus…</p>:null}
    {error&&<p className="error" role="status">{error}</p>}
    {!loading&&cohorts.length===0?<p className="muted">Belum tersedia data panen yang dapat dibandingkan.</p>:null}
    {cohorts.some(group=>group.rows.some(row=>hectares(row.result.cycle.plotAreaValueSnapshot,row.result.cycle.plotAreaUnitSnapshot)===null))&&<p className="muted">Sebagian siklus tidak memiliki snapshot luas lahan saat penanaman. Produktivitas per hektare untuk siklus tersebut tidak ditampilkan; luas plot saat ini tidak digunakan sebagai pengganti data historis.</p>}
    {cohorts.map(group=><section className="cycle-comparison-cohort" key={group.cropCode+group.unit}>
      <h5>{group.cropName} · {group.unit}</h5>
      <div className="cycle-comparison-table-wrap"><table className="cycle-comparison-table">
        <thead><tr><th>Siklus</th><th>Panen bruto</th><th>Hasil bersih</th><th>Produktivitas</th><th>Ekonomi</th></tr></thead>
        <tbody>{group.rows.map(row=>{
          const economics=row.result.economics;
          const cycleAreaHa=hectares(row.result.cycle.plotAreaValueSnapshot,row.result.cycle.plotAreaUnitSnapshot);
          const grossYield=cycleAreaHa?row.gross/cycleAreaHa:null;
          return <tr key={row.result.cycle.id}>
            <td><strong>{row.result.cycle.name}</strong><small>{row.result.cycle.plantedOn??"Tanggal tanam tidak dicatat"} · {row.result.cycle.status}</small></td>
            <td>{quantity(row.gross)} {group.unit}<small>{row.count} catatan</small></td>
            <td>{row.netComplete?`${quantity(row.net)} ${group.unit}`:"Belum lengkap"}</td>
            <td>{grossYield===null?"—":`${quantity(grossYield)} ${group.unit}/ha`}</td>
            <td>{!canLedgerRead?"Tidak diizinkan":row.result.economyError?"Data ekonomi gagal dimuat":economics.length===0?"Belum ada transaksi":economics.map(item=><small key={item.currency}>Pendapatan {money(number(item.totalRevenue),item.currency)}<br/>Biaya {money(number(item.totalCost),item.currency)}<br/>Neto {money(number(item.net),item.currency)} · {item.entryCount} transaksi</small>)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>)}
    <p className="operations-footnote">Catatan: hasil per hektare menggunakan hasil bruto dan snapshot luas plot pada saat siklus dibuat. Siklus lama yang belum memiliki snapshot ditampilkan tanpa produktivitas per hektare; luas plot saat ini tidak digunakan untuk merekonstruksi data historis. Nilai ekonomi tetap per mata uang dan merupakan angka sementara dari ledger. Data bersih yang tidak lengkap tidak diperlakukan sebagai nol. Perbandingan ini tidak menyimpan hasil kalkulasi.</p>
  </section>;
}
