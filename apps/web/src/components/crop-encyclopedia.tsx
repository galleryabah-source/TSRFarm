"use client";

import { FormEvent, useState } from "react";

type CropProfile = {
  crop_id: string;
  code: string;
  name: string;
  accepted_scientific_name?: string | null;
  family?: string | null;
  crop_group?: string | null;
  life_cycle?: string | null;
  growth_habit?: string | null;
  common_names?: string[] | null;
  profile_summary?: string | null;
  cultivation_overview?: string | null;
  offline_content?: Record<string, unknown> | null;
  content_version?: number | null;
  reviewed_at?: string | null;
  sources?: Array<{ title?: string; url?: string; publisher?: string }> | null;
};

type CropListResponse = {
  data: CropProfile[];
  pagination: { limit: number; offset: number; total: number; hasMore: boolean };
};

export function CropEncyclopedia() {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CropProfile[]>([]);
  const [selected, setSelected] = useState<CropProfile | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [searched, setSearched] = useState(false);

  async function search(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setLoading(true);
    setError("");
    setSelected(null);
    try {
      const params = new URLSearchParams({ limit: "20" });
      if (query.trim()) params.set("query", query.trim());
      const response = await fetch(`/api/v1/crops?${params.toString()}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message ?? "Pencarian ensiklopedia gagal.");
      const result = payload as CropListResponse;
      setItems(result.data);
      setTotal(result.pagination.total);
      setSearched(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pencarian ensiklopedia gagal.");
    } finally {
      setLoading(false);
    }
  }

  async function openProfile(code: string) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/crops/${encodeURIComponent(code)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message ?? "Profil tanaman tidak tersedia.");
      setSelected((payload as { data: CropProfile }).data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Profil tanaman tidak tersedia.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="crop-encyclopedia farm-card" aria-labelledby="crop-encyclopedia-heading">
      <div className="farm-section-heading">
        <div>
          <p className="eyebrow">AGRONOMY INTELLIGENCE · KNOWLEDGE BASE</p>
          <h3 id="crop-encyclopedia-heading">Ensiklopedia tanaman</h3>
          <p className="muted">Cari profil tanaman yang telah melalui proses publikasi dan peninjauan.</p>
        </div>
      </div>
      <form className="crop-search-form" onSubmit={search}>
        <label className="sr-only" htmlFor="crop-search">Cari nama, kode, atau nama lokal tanaman</label>
        <input id="crop-search" value={query} onChange={event => setQuery(event.target.value)} maxLength={120} placeholder="Cari padi, cabai, jagung, atau nama lokal…" />
        <button type="submit" disabled={loading}>{loading ? "Memuat…" : "Cari tanaman"}</button>
        <button type="button" className="button-quiet" disabled={loading} onClick={() => { setQuery(""); void search(); }}>Tampilkan semua</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {searched && !selected && <p className="muted crop-result-count">{total} profil tanaman ditemukan.</p>}
      {!selected && items.length > 0 && (
        <div className="crop-result-grid">
          {items.map(item => (
            <button className="crop-result" type="button" key={item.crop_id} onClick={() => void openProfile(item.code)}>
              <span><strong>{item.name}</strong><small>{item.accepted_scientific_name ?? item.code}</small></span>
              <span className="crop-result-action">Lihat profil →</span>
            </button>
          ))}
        </div>
      )}
      {searched && !loading && !selected && items.length === 0 && <p className="empty-state">Tidak ada profil tanaman terpublikasi yang cocok dengan pencarian.</p>}
      {selected && (
        <article className="crop-profile" aria-live="polite">
          <div className="crop-profile-heading">
            <div><p className="eyebrow">PROFIL TANAMAN · {selected.code}</p><h4>{selected.name}</h4>
              {selected.accepted_scientific_name && <p className="muted"><em>{selected.accepted_scientific_name}</em></p>}
            </div>
            <button type="button" className="button-quiet" onClick={() => setSelected(null)}>Kembali ke hasil</button>
          </div>
          <div className="crop-profile-facts">
            {selected.family && <div><small>Famili</small><strong>{selected.family}</strong></div>}
            {selected.crop_group && <div><small>Kelompok</small><strong>{selected.crop_group.replaceAll("_", " ")}</strong></div>}
            {selected.life_cycle && <div><small>Siklus hidup</small><strong>{selected.life_cycle}</strong></div>}
            {selected.growth_habit && <div><small>Pola tumbuh</small><strong>{selected.growth_habit}</strong></div>}
          </div>
          {selected.common_names?.length ? <p className="muted">Nama lain: {selected.common_names.join(", ")}</p> : null}
          {selected.profile_summary && <section><h5>Ringkasan</h5><p>{selected.profile_summary}</p></section>}
          {selected.cultivation_overview && <section><h5>Gambaran budidaya</h5><p>{selected.cultivation_overview}</p></section>}
          {selected.reviewed_at && <p className="crop-reviewed">Ditinjau: {new Date(selected.reviewed_at).toLocaleDateString("id-ID", { dateStyle: "long", timeZone: "Asia/Jakarta" })} · Versi konten {selected.content_version ?? 1}</p>}
          {selected.sources?.length ? <section><h5>Sumber referensi</h5><ul>{selected.sources.map((source, index) => <li key={index}>{source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title ?? source.publisher ?? source.url}</a> : source.title ?? source.publisher ?? "Referensi"}</li>)}</ul></section> : null}
        </article>
      )}
      {!searched && <p className="muted crop-initial-hint">Mulai pencarian untuk melihat profil tanaman yang tersedia.</p>}
      <p className="farm-footnote">Konten hanya berasal dari proyeksi ensiklopedia yang sudah dipublikasikan. Fitur ini tidak meminta AI untuk mengarang informasi ketika data belum tersedia.</p>
    </section>
  );
}
