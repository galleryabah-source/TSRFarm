"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Device = {
  id: string; deviceCode: string; displayName: string;
  deviceType: "shared_mobile" | "shared_tablet" | "esp32" | "other";
  status: "pending" | "active" | "revoked";
  assignedMembershipId?: string | null;
  createdAt: string; activatedAt?: string | null; lastSeenAt?: string | null; revokedAt?: string | null;
};
type Envelope<T> = { data: T; error?: { code?: string; message?: string } };
type Enrollment = { deviceId: string; status: string; enrollmentCode: string; expiresAt: string; warning: string };
type Credential = { deviceId: string; credential: string; warning: string };

export function DeviceManagement({ tenantId, role }: { tenantId: string; role: string }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [oneTimeValue, setOneTimeValue] = useState<{ title: string; value: string; warning: string } | null>(null);
  const canManage = role === "owner" || role === "admin";

  const request = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const supabase = createSupabaseBrowserClient();
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw authError;
    if (!data.session?.access_token) throw new Error("Sesi login tidak tersedia.");
    const response = await fetch(path, {
      ...init,
      headers: {
        Authorization: `Bearer ${data.session.access_token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers
      }
    });
    const payload = await response.json().catch(() => ({})) as Envelope<T>;
    if (!response.ok) throw new Error(payload.error?.message ?? `Permintaan gagal (HTTP ${response.status}).`);
    return payload as T;
  }, []);

  const refresh = useCallback(async () => {
    const result = await request<Envelope<Device[]>>(`/api/v1/tenants/${tenantId}/sync/devices`);
    setDevices(result.data);
  }, [request, tenantId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    refresh().catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "Gagal memuat perangkat."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refresh]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Operasi perangkat gagal."); }
    finally { setBusy(false); }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await run(async () => {
      const result = await request<Envelope<Enrollment>>(`/api/v1/tenants/${tenantId}/sync/devices`, {
        method: "POST",
        body: JSON.stringify({
          deviceCode: String(data.get("deviceCode")).trim(),
          displayName: String(data.get("displayName")).trim(),
          deviceType: String(data.get("deviceType"))
        })
      });
      setOneTimeValue({ title: "Kode enrollment perangkat", value: result.data.enrollmentCode, warning: result.data.warning + " Berlaku sampai " + new Date(result.data.expiresAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) });
      setNotice("Perangkat dibuat. Salin kode enrollment dan aktivasi sebelum kedaluwarsa.");
      form.reset();
    });
  }

  async function activate(device: Device) {
    const code = window.prompt("Masukkan kode enrollment untuk " + device.displayName);
    if (!code) return;
    await run(async () => {
      const result = await request<Envelope<Credential>>(`/api/v1/tenants/${tenantId}/sync/devices/${device.id}/activate`, {
        method: "POST", body: JSON.stringify({ enrollmentCode: code.trim() })
      });
      setOneTimeValue({ title: "Kredensial perangkat", value: result.data.credential, warning: result.data.warning });
      setNotice("Perangkat berhasil diaktifkan. Simpan kredensial ini di secure storage perangkat.");
    });
  }

  async function reissue(device: Device) {
    await run(async () => {
      const result = await request<Envelope<Enrollment>>(`/api/v1/tenants/${tenantId}/sync/devices/${device.id}/enrollment/reissue`, { method: "POST" });
      setOneTimeValue({ title: "Kode enrollment baru", value: result.data.enrollmentCode, warning: result.data.warning + " Berlaku sampai " + new Date(result.data.expiresAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) });
    });
  }

  async function rotate(device: Device) {
    if (!window.confirm("Rotasi akan mencabut kredensial aktif perangkat ini. Lanjutkan?")) return;
    await run(async () => {
      const result = await request<Envelope<Credential>>(`/api/v1/tenants/${tenantId}/sync/devices/${device.id}/credentials/rotate`, { method: "POST" });
      setOneTimeValue({ title: "Kredensial baru", value: result.data.credential, warning: result.data.warning });
    });
  }

  async function revoke(device: Device) {
    const reason = window.prompt("Alasan pencabutan perangkat " + device.displayName);
    if (!reason || reason.trim().length < 3) return;
    await run(async () => {
      await request(`/api/v1/tenants/${tenantId}/sync/devices/${device.id}/revoke`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) });
      setNotice("Perangkat dan kredensial aktifnya telah dicabut.");
      setOneTimeValue(null);
    });
  }

  async function assign(device: Device, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const assignedMembershipId = String(data.get("assignedMembershipId") ?? "").trim();
    await run(async () => {
      await request(`/api/v1/tenants/${tenantId}/sync/devices/${device.id}/assignment`, {
        method: "PATCH",
        body: JSON.stringify({ assignedMembershipId: assignedMembershipId || null })
      });
      setNotice(assignedMembershipId ? "Perangkat berhasil ditugaskan ke anggota tenant." : "Penugasan perangkat berhasil dihapus.");
    });
  }

  return (
    <section className="device-management farm-card" aria-labelledby="device-management-heading">
      <div className="farm-section-heading">
        <div><p className="eyebrow">FIELD CONNECTIVITY · DEVICE REGISTRY</p><h3 id="device-management-heading">Perangkat sinkronisasi</h3>
          <p className="muted">Kelola enrollment, aktivasi, rotasi kredensial, dan pencabutan perangkat tenant.</p></div>
        <button type="button" className="button-quiet" disabled={busy} onClick={() => { setLoading(true); refresh().catch(e => setError(e instanceof Error ? e.message : "Gagal memuat perangkat.")).finally(() => setLoading(false)); }}>Muat ulang</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success-note" role="status">{notice}</p>}
      {oneTimeValue && <div className="device-one-time" role="alert">
        <strong>{oneTimeValue.title}</strong>
        <code>{oneTimeValue.value}</code>
        <p>{oneTimeValue.warning}</p>
        <button type="button" className="button-quiet" onClick={() => { void navigator.clipboard?.writeText(oneTimeValue.value); }}>Salin nilai rahasia</button>
        <button type="button" className="button-quiet" onClick={() => setOneTimeValue(null)}>Tutup</button>
      </div>}
      {canManage && <form className="device-create-form" onSubmit={create}>
        <label>Daftarkan perangkat baru</label>
        <input name="deviceCode" required minLength={2} maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9._-]*" placeholder="Kode unik perangkat" />
        <input name="displayName" required minLength={2} maxLength={120} placeholder="Nama perangkat, mis. Tablet Kebun A" />
        <select name="deviceType" defaultValue="shared_mobile"><option value="shared_mobile">Mobile bersama</option><option value="shared_tablet">Tablet bersama</option><option value="esp32">ESP32 (registry saja)</option><option value="other">Lainnya</option></select>
        <button type="submit" disabled={busy}>Daftarkan perangkat</button>
      </form>}
      {loading ? <p className="empty-state">Memuat daftar perangkat…</p> : devices.length === 0 ? <p className="empty-state">Belum ada perangkat terdaftar.</p> : (
        <div className="device-list">{devices.map(device => (
          <article className="device-row" key={device.id}>
            <div><strong>{device.displayName}</strong><small>{device.deviceCode} · {device.deviceType.replaceAll("_", " ")}</small>
              <small>Status: <b>{device.status}</b> · Terakhir terlihat: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "Belum pernah"}</small></div>
            {canManage && <div className="device-actions">
              {device.status === "pending" && <><button type="button" disabled={busy} onClick={() => void activate(device)}>Aktifkan</button><button type="button" className="button-quiet" disabled={busy} onClick={() => void reissue(device)}>Terbitkan ulang kode</button></>}
              {device.status === "active" && <><button type="button" className="button-quiet" disabled={busy} onClick={() => void rotate(device)}>Rotasi secret</button><button type="button" className="button-quiet" disabled={busy} onClick={() => void revoke(device)}>Cabut</button></>}
            </div>}
            {canManage && device.status !== "revoked" && <form className="device-assignment-form" onSubmit={event => void assign(device, event)}>
              <label htmlFor={`device-member-${device.id}`}>Membership ID penanggung jawab</label>
              <input id={`device-member-${device.id}`} name="assignedMembershipId" defaultValue={device.assignedMembershipId ?? ""} placeholder="UUID anggota tenant (kosongkan untuk melepas)" />
              <button type="submit" className="button-quiet" disabled={busy}>Simpan penugasan</button>
            </form>}
          </article>
        ))}</div>
      )}
      <p className="farm-footnote">Kode enrollment dan secret hanya ditampilkan sekali. Jangan menyimpan secret pada log, URL, atau penyimpanan browser yang tidak aman. Aktivasi ESP32 tetap menunggu autentikasi mesin terpisah.</p>
    </section>
  );
}
