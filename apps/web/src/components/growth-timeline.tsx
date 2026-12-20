"use client";

import { useCallback, useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type TimelineItem = {
  id: string;
  source: "cycle_event" | "observation";
  eventType: string;
  occurredAt: string;
  summary?: string | null;
  notes?: string | null;
  fromValue?: unknown;
  toValue?: unknown;
};
type TimelinePage = { data: TimelineItem[]; nextCursor: string | null };
type TimelineResponse = { data: TimelineItem[]; nextCursor: string | null; error?: { message?: string } };

const eventLabels: Record<string, string> = {
  cycle_created: "Siklus tanam dibuat",
  status_changed: "Status siklus berubah",
  stage_changed: "Tahap pertumbuhan diperbarui",
  "observation.created": "Observasi dicatat"
};

function describeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(describeValue).filter(Boolean).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => `${key.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`)}: ${describeValue(item)}`)
      .join(" · ");
  }
  return "";
}

function eventDescription(item: TimelineItem): string {
  if (item.source === "observation") return item.summary || item.notes || "Observasi tanpa catatan tambahan.";
  const before = item.fromValue && typeof item.fromValue === "object" ? item.fromValue as Record<string, unknown> : {};
  const after = item.toValue && typeof item.toValue === "object" ? item.toValue as Record<string, unknown> : {};
  if (item.eventType === "cycle_created") return "Siklus budidaya baru dicatat.";
  if (item.eventType === "status_changed") {
    const labels: Record<string, string> = {
      planned: "Direncanakan", active: "Aktif", harvested: "Dipanen",
      failed: "Gagal", cancelled: "Dibatalkan"
    };
    const previous = typeof before.status === "string" ? labels[before.status] ?? before.status : "";
    const current = typeof after.status === "string" ? labels[after.status] ?? after.status : "";
    return previous && current ? `Status berubah: ${previous} → ${current}.` : "Status siklus diperbarui.";
  }
  if (item.eventType === "stage_changed") {
    const stageName = typeof after.name === "string" ? after.name : typeof after.code === "string" ? after.code : "";
    return stageName ? `Tahap pertumbuhan diperbarui menjadi ${stageName}.` : "Tahap pertumbuhan diperbarui.";
  }
  return "Peristiwa siklus tanam tercatat.";
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Waktu tidak tersedia";
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta"
  }).format(date);
}

export function GrowthTimeline({ tenantId, cycleId }: { tenantId: string; cycleId: string }) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const fetchPage = useCallback(async (cursor?: string, append = false) => {
    const supabase = createSupabaseBrowserClient();
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw authError;
    const token = data.session?.access_token;
    if (!token) throw new Error("Sesi login tidak tersedia. Silakan masuk kembali.");
    const query = new URLSearchParams({ limit: "30" });
    if (cursor) query.set("cursor", cursor);
    const response = await fetch(
      `/api/v1/tenants/${tenantId}/planting-cycles/${cycleId}/timeline?${query.toString()}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
    );
    const payload = await response.json().catch(() => ({})) as TimelineResponse;
    if (!response.ok) throw new Error(payload.error?.message ?? `Gagal memuat timeline (HTTP ${response.status}).`);
    const page: TimelinePage = { data: payload.data, nextCursor: payload.nextCursor };
    setItems(current => append ? [...current, ...page.data] : page.data);
    setNextCursor(page.nextCursor);
  }, [cycleId, tenantId]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await fetchPage();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Timeline gagal dimuat.");
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => { void reload(); }, [reload]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      await fetchPage(nextCursor, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Halaman berikutnya gagal dimuat.");
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="growth-timeline" aria-labelledby="growth-timeline-heading">
      <div className="growth-timeline-heading">
        <div>
          <p className="eyebrow">RIWAYAT SIKLUS</p>
          <h4 id="growth-timeline-heading">Growth timeline</h4>
          <p className="muted">Catatan perubahan siklus dan observasi dalam satu urutan waktu.</p>
        </div>
        <button className="button-quiet" type="button" onClick={() => void reload()} disabled={loading || loadingMore}>Muat ulang</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {loading ? <p className="muted" aria-live="polite">Memuat riwayat siklus…</p> :
        items.length === 0 ? <div className="timeline-empty">Belum ada peristiwa atau observasi pada siklus ini.</div> :
          <ol className="timeline-list">
            {items.map(item => (
              <li className={item.source === "observation" ? "timeline-item observation" : "timeline-item event"} key={`${item.source}:${item.id}`}>
                <span className="timeline-marker" aria-hidden="true" />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <strong>{eventLabels[item.eventType] ?? item.eventType.replace(/[._]/g, " ")}</strong>
                    <time dateTime={item.occurredAt}>{formatDate(item.occurredAt)}</time>
                  </div>
                  <p>{eventDescription(item)}</p>
                  <span className="timeline-source">{item.source === "observation" ? "Observasi lapangan" : "Aktivitas siklus"}</span>
                </div>
              </li>
            ))}
          </ol>}
      {!loading && nextCursor && (
        <button className="timeline-more" type="button" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? "Memuat…" : "Muat aktivitas berikutnya"}
        </button>
      )}
      <p className="timeline-footnote">Riwayat bersifat baca-saja. Perubahan data tetap dilakukan melalui alur operasional yang memiliki otorisasi tersendiri.</p>
    </section>
  );
}
