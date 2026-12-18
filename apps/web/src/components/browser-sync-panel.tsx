"use client";

import { useEffect, useRef, useState } from "react";
import {
  BrowserSyncController,
  type BrowserSyncStatus
} from "../../../sync-client/src/browser-controller";
import type { SyncAcknowledgement } from "../../../sync-client/src/outbox";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type Props = {
  tenantId: string;
  tenantName: string;
};

function statusMessage(status: BrowserSyncStatus): string {
  switch (status.status) {
    case "idle": return "Sinkronisasi belum dijalankan.";
    case "offline": return "Tidak ada koneksi. Data lokal tetap tersedia.";
    case "session-required": return "Sesi login tidak tersedia. Silakan masuk kembali.";
    case "running": return "Sinkronisasi berjalan: bootstrap, antrean offline, lalu pembaruan.";
    case "busy": return "Tab lain sedang menyinkronkan tenant ini pada perangkat yang sama.";
    case "paused": return "Bootstrap belum selesai. Tekan sinkronkan lagi untuk melanjutkan.";
    case "complete": return "Sinkronisasi selesai.";
    case "session-changed": return "Akun atau tenant berubah. Proses dihentikan.";
    case "error": return "Sinkronisasi gagal: " + status.message;
  }
}

function parseAcknowledgements(value: unknown): SyncAcknowledgement[] {
  if (!Array.isArray(value)) throw new Error("Respons sinkronisasi tidak valid.");
  return value.map((item): SyncAcknowledgement => {
    if (!item || typeof item !== "object") throw new Error("Acknowledgement sinkronisasi tidak valid.");
    const row = item as Record<string, unknown>;
    if (typeof row.operationId !== "string") throw new Error("operationId acknowledgement tidak valid.");
    if (row.status !== "accepted" && row.status !== "rejected" && row.status !== "conflict") {
      throw new Error("Status acknowledgement tidak dikenal.");
    }
    return {
      operationId: row.operationId,
      status: row.status,
      ...(typeof row.code === "string" ? { code: row.code } : {}),
      ...(typeof row.message === "string" ? { message: row.message } : {}),
      ...(typeof row.resourceId === "string" ? { resourceId: row.resourceId } : {}),
      ...(typeof row.replayed === "boolean" ? { replayed: row.replayed } : {})
    };
  });
}

export function BrowserSyncPanel({ tenantId, tenantName }: Props) {
  const controllerRef = useRef<BrowserSyncController | null>(null);
  // Browser credentials remain memory-only. Refreshing the page requires re-entry.
  const deviceCredentialRef = useRef("");
  const [status, setStatus] = useState<BrowserSyncStatus>({ status: "idle" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    const apiBaseUrl = window.location.origin;
    let mounted = true;
    let observedSubjectId: string | null = null;

    const controller = new BrowserSyncController({
      baseUrl: apiBaseUrl,
      getActiveSession: async () => {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        const session = data.session;
        if (!session) return null;

        const subjectId = session.user.id;
        if (observedSubjectId && observedSubjectId !== subjectId) {
          controller.stop();
          return null;
        }
        observedSubjectId ??= subjectId;

        return {
          tenantId,
          subjectId,
          getAccessToken: async () => {
            const current = await supabase.auth.getSession();
            if (current.error) throw current.error;
            if (!current.data.session || current.data.session.user.id !== subjectId) {
              throw new Error("Sesi autentikasi berubah; sinkronisasi dihentikan.");
            }
            return current.data.session.access_token;
          },
          getDeviceCredential: async () => {
            const credential = deviceCredentialRef.current.trim();
            if (!credential) {
              throw new Error("Masukkan kredensial perangkat hasil aktivasi sebelum sinkronisasi.");
            }
            return credential;
          },
          sendBatch: async (operations, deviceCredential) => {
            const current = await supabase.auth.getSession();
            if (current.error) throw current.error;
            if (!current.data.session || current.data.session.user.id !== subjectId) {
              throw new Error("Sesi autentikasi berubah sebelum batch dikirim.");
            }
            const response = await fetch(
              new URL(`/api/v1/tenants/${encodeURIComponent(tenantId)}/sync/batches`, apiBaseUrl),
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${current.data.session.access_token}`,
                  "X-Device-Credential": deviceCredential,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({ operations })
              }
            );
            if (!response.ok) {
              throw new Error(`API sinkronisasi menolak permintaan (HTTP ${response.status}).`);
            }
            const payload = await response.json() as { data?: { results?: unknown } };
            return parseAcknowledgements(payload.data?.results);
          }
        };
      },
      onStatus: next => {
        if (mounted) {
          setStatus(next);
          if (next.status === "complete") window.dispatchEvent(new Event("tsrfarm:sync-complete"));
        }
      }
    });

    controllerRef.current = controller;
    const onSubmit = () => controller.stop();
    const onPageHide = () => controller.stop();
    document.addEventListener("submit", onSubmit, true);
    window.addEventListener("pagehide", onPageHide);

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        deviceCredentialRef.current = "";
        controller.stop();
      }
      if (event === "SIGNED_IN" && session && observedSubjectId && session.user.id !== observedSubjectId) {
        deviceCredentialRef.current = "";
        controller.stop();
      }
    });

    return () => {
      mounted = false;
      controller.stop();
      deviceCredentialRef.current = "";
      controllerRef.current = null;
      authListener.subscription.unsubscribe();
      document.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [tenantId]);

  async function runSync() {
    const controller = controllerRef.current;
    if (!controller || busy) return;
    setBusy(true);
    try {
      await controller.runOnce();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="sync-workspace" aria-labelledby="sync-heading">
      <div className="sync-workspace__copy">
        <p className="eyebrow">OFFLINE FIRST</p>
        <h2 id="sync-heading">Sinkronisasi data</h2>
        <p className="muted">Ruang kerja: <strong>{tenantName}</strong></p>
        <label htmlFor="sync-device-credential">Kredensial perangkat terdaftar</label>
        <input
          id="sync-device-credential"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="sync-device-credential-help"
          placeholder="Tempel kredensial hasil aktivasi perangkat"
          onChange={event => { deviceCredentialRef.current = event.target.value; }}
        />
        <p id="sync-device-credential-help" className="muted">
          Disimpan sementara di memori tab ini saja; tidak dikirim di URL/body dan akan hilang saat halaman ditutup atau keluar akun.
        </p>
        <p className="sync-status" role="status" aria-live="polite">{statusMessage(status)}</p>
      </div>
      <button type="button" onClick={runSync} disabled={busy || status.status === "running"}>
        {busy || status.status === "running" ? "Menyinkronkan…" : "Sinkronkan sekarang"}
      </button>
    </section>
  );
}
