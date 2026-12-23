"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Envelope<T> = { data: T; error?: { code?: string; message?: string } };
type Policy = {
  id: string; policyCode: string; version: number; name: string; status: "draft" | "approved";
  currency: string; effectiveFrom: string; effectiveTo?: string | null; approvedAt?: string | null;
  createdAt?: string; ruleCount: number;
};
type Rule = {
  id: string; costCategory: string; allocationMethod: string;
  denominatorSource: string; denominatorUnit?: string | null; ruleConfig?: Record<string, unknown>;
};
type Detail = Omit<Policy, "ruleCount"> & { approvedByMembershipId?: string | null; rules: Rule[] };
type Readiness = { status: "blocked" | "ready"; hppEnabled: false; blockers: string[]; policyMetadata: { approved: boolean; rulesPresent: boolean; ruleCount: number }; approvals: { ownerDecisionEvidenceRegistered: boolean; accountingReviewEvidenceRegistered: boolean } };
type Method = "direct_source" | "cultivated_area" | "labor_time" | "machine_time" | "accepted_output_quantity" | "joint_output";
type Denominator = "plot_area_snapshot" | "recorded_labor_entries" | "recorded_machine_usage" | "accepted_harvest_quantity";

const methodLabels: Record<Method, string> = {
  direct_source: "Biaya langsung berdasarkan sumber",
  cultivated_area: "Luas lahan budidaya",
  labor_time: "Waktu tenaga kerja",
  machine_time: "Waktu penggunaan mesin",
  accepted_output_quantity: "Jumlah hasil panen diterima",
  joint_output: "Alokasi produk gabungan"
};
const denominatorByMethod: Partial<Record<Method, Denominator[]>> = {
  cultivated_area: ["plot_area_snapshot"],
  labor_time: ["recorded_labor_entries"],
  machine_time: ["recorded_machine_usage"],
  accepted_output_quantity: ["accepted_harvest_quantity"],
  joint_output: ["accepted_harvest_quantity"]
};
function localDateInputValue() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const denominatorLabels: Record<Denominator, string> = {
  plot_area_snapshot: "Snapshot luas plot",
  recorded_labor_entries: "Catatan waktu tenaga kerja",
  recorded_machine_usage: "Catatan penggunaan mesin",
  accepted_harvest_quantity: "Kuantitas panen diterima"
};

export function CostingManagementPanel({ tenantId, role }: { tenantId: string; role: string }) {
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showPolicyForm, setShowPolicyForm] = useState(false);
  const [policyCode, setPolicyCode] = useState("HPP-UMUM");
  const [version, setVersion] = useState("1");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("IDR");
  const [effectiveFrom, setEffectiveFrom] = useState(localDateInputValue());
  const [effectiveTo, setEffectiveTo] = useState("");
  const [costCategory, setCostCategory] = useState("");
  const [method, setMethod] = useState<Method>("direct_source");
  const [denominator, setDenominator] = useState<Denominator>("plot_area_snapshot");
  const [denominatorUnit, setDenominatorUnit] = useState("m2");

  const canManage = role === "owner" || role === "admin";
  const allowedDenominators = denominatorByMethod[method] ?? [];
  const request = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const supabase = createSupabaseBrowserClient();
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw authError;
    const token = data.session?.access_token;
    if (!token) throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const response = await fetch(path, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers
      }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const failure = payload as { error?: { message?: string } };
      throw new Error(failure.error?.message ?? `Permintaan gagal (HTTP ${response.status}).`);
    }
    return payload as T;
  }, []);

  const loadPolicies = useCallback(async (preferredId?: string) => {
    setLoading(true);
    setError("");
    try {
      const result = await request<Envelope<Policy[]>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies`
      );
      setPolicies(result.data);
      setSelectedId(current => preferredId && result.data.some(item => item.id === preferredId)
        ? preferredId
        : result.data.some(item => item.id === current) ? current : result.data[0]?.id ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal memuat kebijakan costing.");
    } finally {
      setLoading(false);
    }
  }, [request, tenantId]);

  const loadDetail = useCallback(async (policyId: string) => {
    if (!policyId) { setDetail(null); return; }
    try {
      const result = await request<Envelope<Detail>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}`
      );
      setDetail(result.data);
    } catch (cause) {
      setDetail(null);
      setError(cause instanceof Error ? cause.message : "Gagal memuat detail kebijakan.");
    }
  }, [request, tenantId]);

  const loadReadiness = useCallback(async (policyId: string) => {
    if (!policyId) { setReadiness(null); return; }
    try {
      const result = await request<Envelope<Readiness>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies/${policyId}/readiness`
      );
      setReadiness(result.data);
    } catch {
      // A failed readiness request must never be interpreted as ready.
      setReadiness({
        status: "blocked", hppEnabled: false, blockers: ["READINESS_CHECK_UNAVAILABLE"],
        policyMetadata: { approved: false, rulesPresent: false, ruleCount: 0 },
        approvals: { ownerDecisionEvidenceRegistered: false, accountingReviewEvidenceRegistered: false }
      });
    }
  }, [request, tenantId]);

  useEffect(() => { void loadPolicies(); }, [loadPolicies]);
  useEffect(() => { void loadDetail(selectedId); }, [loadDetail, selectedId]);
  useEffect(() => { void loadReadiness(selectedId); }, [loadReadiness, selectedId]);

  const selected = useMemo(() => policies.find(item => item.id === selectedId) ?? null, [policies, selectedId]);

  async function submitPolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await request<Envelope<Policy>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies`,
        { method: "POST", body: JSON.stringify({
          policyCode: policyCode.trim(), version: Number(version), name: name.trim(),
          currency, effectiveFrom, ...(effectiveTo ? { effectiveTo } : {})
        }) }
      );
      setNotice("Versi kebijakan draft berhasil dibuat.");
      setShowPolicyForm(false);
      setName("");
      await loadPolicies(result.data.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal membuat versi kebijakan.");
    } finally { setSaving(false); }
  }

  async function submitRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !detail) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await request<Envelope<Rule>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies/${selected.id}/rules`,
        { method: "POST", body: JSON.stringify({
          costCategory: costCategory.trim(), allocationMethod: method,
          ...(method === "direct_source" ? { denominatorSource: "none" } : {
            denominatorSource: denominator, denominatorUnit: denominatorUnit.trim()
          }),
          ruleConfig: {}
        }) }
      );
      setCostCategory("");
      setNotice("Aturan alokasi berhasil ditambahkan.");
      await loadPolicies(selected.id);
      await loadDetail(selected.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menambahkan aturan.");
    } finally { setSaving(false); }
  }

  async function approvePolicy() {
    if (!selected || !detail || !canManage || detail.rules.length === 0) return;
    if (!window.confirm("Kunci metadata registri kebijakan ini? Ini bukan persetujuan akuntansi dan tidak mengaktifkan perhitungan HPP.")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      await request<Envelope<Detail>>(
        `/api/v1/tenants/${tenantId}/production-costing-policies/${selected.id}/approve`,
        { method: "POST" }
      );
      setNotice("Metadata registri berhasil dikunci. Mesin HPP tetap nonaktif sampai seluruh gate akuntansi dan teknis disetujui.");
      await loadPolicies(selected.id);
      await loadDetail(selected.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyetujui kebijakan.");
    } finally { setSaving(false); }
  }

  return (
    <section className="costing-panel" aria-labelledby="costing-heading">
      <div className="costing-heading">
        <div>
          <p className="eyebrow">KEUANGAN & TATA KELOLA</p>
          <h2 id="costing-heading">Kebijakan biaya produksi</h2>
          <p className="muted">Kelola versi registri kebijakan dan dasar alokasi biaya. Persetujuan registri tidak sama dengan persetujuan akuntansi dan tidak mengaktifkan mesin HPP.</p>
        </div>
        <div className="costing-heading-actions">
          <button type="button" className="button-quiet" onClick={() => void loadPolicies(selectedId)} disabled={loading || saving}>Muat ulang</button>
          {canManage && <button type="button" onClick={() => setShowPolicyForm(value => !value)} disabled={saving}>{showPolicyForm ? "Tutup formulir" : "Buat versi draft"}</button>}
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success-note" role="status">{notice}</p>}
      <aside className="costing-note" role="note" aria-label="Status aktivasi HPP">
        <strong>Mesin HPP: NONAKTIF</strong>
        <p>Fitur ini saat ini hanya menyimpan versi kebijakan dan aturan denominator. Status “Disetujui” di bawah hanya mengunci metadata registri; status tersebut bukan bukti persetujuan akuntansi, bukan persetujuan matriks keputusan, dan tidak memberi izin untuk menghitung atau menerbitkan HPP.</p>
        <p>Aktivasi memerlukan persetujuan tertulis pemilik produk dan reviewer akuntansi, bukti keputusan untuk seluruh kategori biaya, serta kelulusan gate integritas, rekonsiliasi, otorisasi dan pengujian.</p>
      </aside>

      {showPolicyForm && canManage && <form className="costing-form" onSubmit={submitPolicy}>
        <h3>Versi kebijakan baru</h3>
        <div className="costing-fields">
          <label>Kode kebijakan<input value={policyCode} onChange={event => setPolicyCode(event.target.value)} minLength={2} maxLength={64} required /></label>
          <label>Versi<input type="number" min="1" step="1" value={version} onChange={event => setVersion(event.target.value)} required /></label>
          <label className="costing-field-wide">Nama kebijakan<input value={name} onChange={event => setName(event.target.value)} minLength={3} maxLength={180} required placeholder="Contoh: Kebijakan biaya produksi musim tanam 2027" /></label>
          <label>Mata uang (kode ISO 4217)<input value={currency} onChange={event => setCurrency(event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3))} pattern="[A-Z]{3}" minLength={3} maxLength={3} required placeholder="IDR" /></label>
          <label>Berlaku mulai<input type="date" value={effectiveFrom} onChange={event => setEffectiveFrom(event.target.value)} required /></label>
          <label>Berlaku sampai (opsional)<input type="date" value={effectiveTo} min={effectiveFrom} onChange={event => setEffectiveTo(event.target.value)} /></label>
        </div>
        <p className="costing-note">Versi baru selalu dimulai sebagai draft. Kode dan nomor versi harus unik dalam tenant ini.</p>
        <div className="costing-actions"><button type="submit" disabled={saving}>{saving ? "Menyimpan…" : "Simpan draft"}</button><button type="button" className="button-quiet" onClick={() => setShowPolicyForm(false)} disabled={saving}>Batal</button></div>
      </form>}

      <div className="costing-layout">
        <aside className="costing-list" aria-label="Daftar versi kebijakan">
          <div className="costing-list-heading"><strong>Daftar versi</strong><span>{policies.length}</span></div>
          {loading ? <p className="muted">Memuat kebijakan…</p> : policies.length === 0 ? <p className="muted">Belum ada kebijakan costing untuk tenant ini.</p> :
            policies.map(policy => <button type="button" key={policy.id} className={`costing-policy-choice ${selectedId === policy.id ? "active" : ""}`} onClick={() => setSelectedId(policy.id)}>
              <span><strong>{policy.name}</strong><small>{policy.policyCode} · v{policy.version} · {policy.currency}</small></span>
              <span className={`state-pill ${policy.status === "approved" ? "state-active" : ""}`}>{policy.status === "approved" ? "Disetujui" : "Draft"}</span>
            </button>)
          }
        </aside>

        <div className="costing-detail">
          {!selected ? <div className="empty-state"><h3>Pilih kebijakan</h3><p>Pilih versi kebijakan dari daftar atau buat draft baru.</p></div> :
            !detail || detail.id !== selected.id ? <p className="muted">Memuat detail kebijakan…</p> : <>
              <div className="costing-detail-heading">
                <div><span className={`state-pill ${detail.status === "approved" ? "state-active" : ""}`}>{detail.status === "approved" ? "Disetujui · Terkunci" : "Draft · Dapat dikonfigurasi"}</span>
                  <h3>{detail.name}</h3><p className="muted">{detail.policyCode} · Versi {detail.version} · {detail.currency}</p>
                </div>
                <div className="costing-effective"><small>Masa berlaku</small><strong>{detail.effectiveFrom} – {detail.effectiveTo ?? "Tidak ditentukan"}</strong></div>
              </div>

              <aside className="costing-note" role="status" aria-label="Hasil evaluasi kesiapan HPP">
                <strong>Evaluasi server: {readiness?.status === "ready" ? "SIAP DITINJAU" : "TERBLOKIR"}</strong>
                <p>HPP aktif: tidak. Evaluasi ini tidak mengaktifkan kalkulasi atau publikasi.</p>
                {readiness ? <ul>{readiness.blockers.map(code => <li key={code}>{code}</li>)}</ul> : <p>Memeriksa kesiapan kebijakan…</p>}
              </aside>

              <div className="costing-rule-heading"><h4>Aturan alokasi biaya</h4><span>{detail.rules.length} aturan</span></div>
              {detail.rules.length === 0 ? <p className="muted">Belum ada aturan. Tambahkan minimal satu aturan sebelum kebijakan dapat disetujui.</p> :
                <div className="costing-rule-list">{detail.rules.map(rule => <article key={rule.id}>
                  <div><strong>{rule.costCategory}</strong><small>{methodLabels[rule.allocationMethod as Method] ?? rule.allocationMethod}</small></div>
                  <div className="costing-rule-denominator"><small>Dasar pembagi</small><strong>{rule.denominatorSource === "none" ? "Sumber biaya langsung" : denominatorLabels[rule.denominatorSource as Denominator] ?? rule.denominatorSource} {rule.denominatorUnit ? `· ${rule.denominatorUnit}` : ""}</strong></div>
                </article>)}</div>
              }

              {canManage && detail.status === "draft" && <>
                <form className="costing-form costing-rule-form" onSubmit={submitRule}>
                  <h4>Tambah aturan</h4>
                  <div className="costing-fields">
                    <label>Kategori biaya<input value={costCategory} onChange={event => setCostCategory(event.target.value)} required minLength={2} maxLength={64} placeholder="Contoh: pupuk, tenaga_kerja" /></label>
                    <label>Metode alokasi<select value={method} onChange={event => { const next = event.target.value as Method; setMethod(next); const source = denominatorByMethod[next]?.[0]; if (source) setDenominator(source); setDenominatorUnit(next === "cultivated_area" ? "m2" : next === "labor_time" || next === "machine_time" ? "jam" : "kg"); }}>{Object.entries(methodLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                    {method !== "direct_source" && <>
                      <label>Sumber denominator<select value={denominator} onChange={event => setDenominator(event.target.value as Denominator)}>{allowedDenominators.map(value => <option key={value} value={value}>{denominatorLabels[value]}</option>)}</select></label>
                      <label>Satuan denominator<input value={denominatorUnit} onChange={event => setDenominatorUnit(event.target.value)} required minLength={1} maxLength={32} placeholder="mis. m2, jam, kg" /></label>
                    </>}
                  </div>
                  <p className="costing-note">Aturan disimpan sebagai kontrak kebijakan. Sistem belum melakukan alokasi biaya atau perhitungan HPP.</p>
                  <button type="submit" disabled={saving}>{saving ? "Menyimpan…" : "Tambahkan aturan"}</button>
                </form>
                <div className="costing-approval">
                  <div><strong>Penguncian metadata registri</strong><p className="muted">{detail.rules.length === 0 ? "Tambahkan aturan sebelum metadata dapat dikunci." : "Aksi ini hanya mengunci header dan aturan versi registri. Persetujuan akuntansi formal tetap merupakan gate terpisah."}</p></div>
                  <button type="button" onClick={() => void approvePolicy()} disabled={saving || detail.rules.length === 0}>{saving ? "Memproses…" : "Kunci metadata versi"}</button>
                </div>
              </>}
              {detail.status === "approved" && <p className="costing-note">Versi ini telah dikunci. Untuk perubahan, buat versi baru dengan nomor versi berikutnya.</p>}
            </>}
        </div>
      </div>
      <p className="costing-footnote"><strong>HPP NONAKTIF.</strong> Tidak ada kalkulasi biaya per unit, alokasi biaya, atau publikasi HPP pada tahap ini. Status kebijakan “Disetujui” hanya menunjukkan metadata registri telah dikunci; jangan menafsirkannya sebagai persetujuan akuntansi atau kesiapan produksi.</p>
    </section>
  );
}
