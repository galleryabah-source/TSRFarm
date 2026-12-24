"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Overview = {
  tenantId: string;
  period: { from: string | null; to: string | null; timezone: string };
  assets: { farms: number; plots: number; active_plots: number; cultivated_area_ha: string; plots_with_known_area: number };
  plantingCycles: Array<{ status: string; count: number }>;
  activity: { observations: number; care_tasks: number; completed_care_tasks: number; treatments: number; harvest_events: number };
  harvestByUnit: Array<{ unit: string; events: number; gross_quantity: string; net_quantity: string }>;
  economicsByCurrency: Array<{ currency: string; costs: string | null; revenues: string | null }>;
  access: { finance: boolean };
  metricVersion: string;
  generatedAt: string;
};
type Trend = { period: string; metric: "observations" | "treatments" | "harvest_events"; value: string };
type Envelope<T> = { data: T; error?: { message?: string } };

const number = (value: string | number | null | undefined) =>
  new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(Number(value ?? 0));
const money = (value: string | null, currency: string) =>
  new Intl.NumberFormat("id-ID", { style: "currency", currency, maximumFractionDigits: 0 }).format(Number(value ?? 0));

export function AnalyticsDashboard({ tenantId }: { tenantId: string }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [trends, setTrends] = useState<Trend[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [bucket, setBucket] = useState<"day" | "week" | "month">("day");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const request = useCallback(async <T,>(path: string): Promise<T> => {
    const supabase = createSupabaseBrowserClient();
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw authError;
    const token = data.session?.access_token;
    if (!token) throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((payload as Envelope<unknown>).error?.message ?? `Permintaan gagal (HTTP ${response.status}).`);
    return payload as T;
  }, []);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (from) params.set("from", new Date(`${from}T00:00:00+07:00`).toISOString());
    if (to) {
      const end = new Date(`${to}T00:00:00+07:00`);
      end.setDate(end.getDate() + 1);
      const now = new Date();
      params.set("to", (end > now ? now : end).toISOString());
    }
    params.set("bucket", bucket);
    return params.toString();
  }, [from, to, bucket]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [summary, series] = await Promise.all([
        request<Envelope<Overview>>(`/api/v1/tenants/${tenantId}/analytics/overview?${query}`),
        request<Envelope<Trend[]>>(`/api/v1/tenants/${tenantId}/analytics/trends?${query}`)
      ]);
      setOverview(summary.data);
      setTrends(series.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Data statistik tidak dapat dimuat.");
    } finally {
      setLoading(false);
    }
  }, [query, request, tenantId]);

  useEffect(() => { void load(); }, [load]);

  const maxTrend = Math.max(1, ...trends.map(item => Number(item.value)));
  const trendLabels = [
    ["observations", "Observasi"],
    ["treatments", "Perlakuan"],
    ["harvest_events", "Panen"]
  ] as const;

  return (
    <section className="analytics-panel" id="analytics-heading" aria-labelledby="analytics-title">
      <div className="analytics-heading">
        <div><span className="eyebrow">BI-1 · TENANT ANALYTICS</span><h2 id="analytics-title">Statistik &amp; analitik pertanian</h2>
          <p className="muted">Ringkasan operasional dihitung dari data tenant yang sedang aktif.</p></div>
        <button className="button-quiet" type="button" onClick={() => void load()} disabled={loading}>{loading ? "Memuat…" : "Perbarui data"}</button>
      </div>
      <div className="analytics-filters">
        <label>Dari tanggal<input type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} /></label>
        <label>Sampai tanggal<input type="date" value={to} min={from || undefined} max={new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Jakarta"})} onChange={event => setTo(event.target.value)} /></label>
        <label>Granularitas tren<select value={bucket} onChange={event => setBucket(event.target.value as typeof bucket)}>
          <option value="day">Harian</option><option value="week">Mingguan</option><option value="month">Bulanan</option>
        </select></label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {loading && !overview ? <div className="analytics-empty">Memuat statistik tenant…</div> : overview ? <>
        <div className="analytics-kpis">
          <article><span>Farm</span><strong>{number(overview.assets.farms)}</strong><small>Terdaftar</small></article>
          <article><span>Petak aktif</span><strong>{number(overview.assets.active_plots)}</strong><small>{number(overview.assets.plots_with_known_area)} petak memiliki luas valid</small></article>
          <article><span>Luas budidaya</span><strong>{number(overview.assets.cultivated_area_ha)} <small>ha</small></strong><small>Konversi m², ha, acre</small></article>
          <article><span>Observasi</span><strong>{number(overview.activity.observations)}</strong><small>Catatan lapangan</small></article>
          <article><span>Tugas selesai</span><strong>{number(overview.activity.completed_care_tasks)}</strong><small>Dari {number(overview.activity.care_tasks)} tugas</small></article>
          <article><span>Perlakuan</span><strong>{number(overview.activity.treatments)}</strong><small>Catatan aplikasi</small></article>
        </div>
        <div className="analytics-grid">
          <article className="analytics-card">
            <h3>Tren aktivitas</h3><p className="muted">Jumlah kejadian per periode · {bucket === "day" ? "harian" : bucket === "week" ? "mingguan" : "bulanan"}</p>
            {trends.length ? <div className="analytics-trend-list">{trendLabels.map(([key, label]) => {
              const items = trends.filter(item => item.metric === key);
              const total = items.reduce((sum, item) => sum + Number(item.value), 0);
              return <div className="analytics-trend" key={key}><div><span>{label}</span><strong>{number(total)}</strong></div>
                <div className="analytics-bar-track"><span style={{ width: `${Math.max(2, total / Math.max(1, ...trendLabels.map(([metric]) => trends.filter(item => item.metric === metric).reduce((sum, item) => sum + Number(item.value), 0))) * 100)}%` }} /></div>
                <small>{items.length} periode tercatat</small></div>;
            })}</div> : <div className="analytics-empty">Belum ada data tren pada periode ini.</div>}
            <div className="analytics-period-bars">{trends.slice(-18).map(item => <div key={`${item.metric}-${item.period}`} title={`${item.metric} · ${new Date(item.period).toLocaleDateString("id-ID")}: ${item.value}`}>
              <span style={{ height: `${Math.max(4, Number(item.value) / maxTrend * 100)}%` }} />
            </div>)}</div>
          </article>
          <article className="analytics-card">
            <h3>Status siklus tanam</h3><p className="muted">Jumlah siklus menurut status.</p>
            {overview.plantingCycles.length ? overview.plantingCycles.map(item => <div className="analytics-stat-row" key={item.status}><span>{item.status.replaceAll("_", " ")}</span><strong>{number(item.count)}</strong></div>) : <div className="analytics-empty">Belum ada siklus tanam.</div>}
            <div className="analytics-stat-total"><span>Total siklus</span><strong>{number(overview.plantingCycles.reduce((sum, item) => sum + item.count, 0))}</strong></div>
          </article>
          <article className="analytics-card">
            <h3>Produksi panen</h3><p className="muted">Satuan asli dipisahkan, tidak dicampur.</p>
            {overview.harvestByUnit.length ? overview.harvestByUnit.map(item => <div className="analytics-stat-row" key={item.unit}><span>{item.unit} · {number(item.events)} kejadian</span><strong>{number(item.net_quantity)}</strong></div>) : <div className="analytics-empty">Belum ada data panen.</div>}
          </article>
          <article className="analytics-card">
            <h3>Ekonomi per mata uang</h3><p className="muted">Biaya dan pendapatan tidak dijumlahkan lintas mata uang.</p>
            {!overview.access.finance ? <div className="analytics-empty">Akses ledger diperlukan untuk melihat data biaya dan pendapatan.</div> :
              overview.economicsByCurrency.length ? overview.economicsByCurrency.map(item => <div className="analytics-currency" key={item.currency}>
                <strong>{item.currency}</strong><div><span>Biaya</span><b>{money(item.costs, item.currency)}</b></div><div><span>Pendapatan</span><b>{money(item.revenues, item.currency)}</b></div>
              </div>) : <div className="analytics-empty">Belum ada transaksi ekonomi.</div>}
          </article>
        </div>
        <p className="analytics-footnote">Versi metrik {overview.metricVersion} · Diperbarui {new Date(overview.generatedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB · Data mengikuti hak akses tenant.</p>
      </> : <div className="analytics-empty">Statistik belum tersedia.</div>}
    </section>
  );
}
