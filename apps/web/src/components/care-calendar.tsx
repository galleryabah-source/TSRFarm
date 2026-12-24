"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type CalendarTask = {
  id: string;
  title: string;
  taskType: string;
  priority: string;
  status: string;
  scheduledFor?: string | null;
  dueAt?: string | null;
  calendarAt: string;
  farmName: string;
  plotName: string;
  cropName: string;
  cycleName: string;
  description?: string | null;
};
type Envelope = {
  data: CalendarTask[];
  meta: { from: string; to: string; count: number; limit: number };
  error?: { message?: string };
};

function jakartaDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function plusDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

const statusLabel: Record<string, string> = {
  open: "Terbuka",
  assigned: "Ditugaskan",
  in_progress: "Dikerjakan",
  completed: "Selesai",
  cancelled: "Dibatalkan"
};
const typeLabel: Record<string, string> = {
  watering: "Penyiraman",
  fertilizing: "Pemupukan",
  pruning: "Pemangkasan",
  weeding: "Penyiangan",
  scouting: "Pengamatan",
  pest_control: "Pengendalian hama",
  disease_control: "Pengendalian penyakit",
  soil_preparation: "Persiapan tanah",
  transplanting: "Pindah tanam",
  harvest: "Panen",
  other: "Lainnya"
};
const priorityLabel: Record<string, string> = {
  low: "Rendah",
  normal: "Normal",
  high: "Tinggi",
  urgent: "Mendesak"
};

export function CareCalendar({ tenantId }: { tenantId: string }) {
  const today = useMemo(() => jakartaDate(new Date()), []);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(plusDays(today, 30));
  const [status, setStatus] = useState("active");
  const [tasks, setTasks] = useState<CalendarTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const load = useCallback(async () => {
    if (!from || !to) return;
    setLoading(true);
    setError("");
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Sesi login tidak tersedia.");
      const query = new URLSearchParams({ from, to });
      if (status !== "all") query.set("status", status);
      const response = await fetch(
        `/api/v1/tenants/${tenantId}/care-calendar?${query.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const payload = await response.json() as Envelope;
      if (!response.ok) throw new Error(payload.error?.message ?? "Kalender perawatan gagal dimuat.");
      setTasks(payload.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal memuat kalender.");
    } finally {
      setLoading(false);
    }
  }, [tenantId, from, to, status, reload]);

  useEffect(() => { void load(); }, [load]);

  const grouped = useMemo(() => {
    const groups = new Map<string, CalendarTask[]>();
    for (const task of tasks) {
      const day = task.calendarAt.slice(0, 10);
      groups.set(day, [...(groups.get(day) ?? []), task]);
    }
    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
  }, [tasks]);

  const activeCount = tasks.filter(task => ["open", "assigned", "in_progress"].includes(task.status)).length;
  const overdueCount = tasks.filter(task =>
    ["open", "assigned", "in_progress"].includes(task.status) &&
    (task.dueAt ?? task.scheduledFor ?? task.calendarAt) < new Date().toISOString()
  ).length;

  return (
    <section id="care-calendar" className="farm-card care-calendar" aria-labelledby="care-calendar-heading">
      <div className="farm-section-heading">
        <div>
          <p className="eyebrow">OPERASIONAL LINTAS KEBUN</p>
          <h3 id="care-calendar-heading">Kalender perawatan</h3>
          <p className="muted">Seluruh tugas dari semua siklus tanam dalam tenant ini.</p>
        </div>
        <button type="button" className="button-quiet" onClick={() => setReload(value => value + 1)} disabled={loading}>
          Muat ulang
        </button>
      </div>

      <div className="operations-fields">
        <label>Dari<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>Sampai<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        <label>Status<select value={status} onChange={event => setStatus(event.target.value)}>
          <option value="active">Belum selesai</option>
          <option value="all">Semua status</option>
          <option value="open">Terbuka</option>
          <option value="assigned">Ditugaskan</option>
          <option value="in_progress">Dikerjakan</option>
          <option value="completed">Selesai</option>
          <option value="cancelled">Dibatalkan</option>
        </select></label>
      </div>

      <div className="farm-metrics">
        <article><span>Jumlah tugas</span><strong>{tasks.length}</strong></article>
        <article><span>Belum selesai</span><strong>{activeCount}</strong></article>
        <article><span>Lewat jadwal</span><strong>{overdueCount}</strong></article>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {loading ? <p className="muted" role="status">Memuat kalender perawatan…</p> :
        tasks.length === 0 ? <p className="muted">Tidak ada tugas pada rentang tanggal ini. Perluas rentang atau pilih status lain.</p> :
          <div className="care-calendar-days">
            {grouped.map(([day, items]) => (
              <section key={day} className="care-calendar-day">
                <h4>
                  {new Date(`${day}T12:00:00+07:00`).toLocaleDateString("id-ID", {
                    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta"
                  })}
                  <span>{items.length} tugas</span>
                </h4>
                <div className="operations-list">
                  {items.map(task => (
                    <article key={task.id} className="care-calendar-task">
                      <div>
                        <strong>{task.title}</strong>
                        <small>{typeLabel[task.taskType] ?? task.taskType} · {task.farmName} / {task.plotName}</small>
                        <small>{task.cropName} · {task.cycleName}</small>
                      </div>
                      <div>
                        <span className={`state-pill state-${task.status}`}>{statusLabel[task.status] ?? task.status}</span>
                        <small>Prioritas: {priorityLabel[task.priority] ?? task.priority}</small>
                        <small>{new Date(task.calendarAt).toLocaleTimeString("id-ID", {
                          hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta"
                        })} WIB</small>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
      }
      <p className="care-calendar-note">Rentang kalender dibatasi maksimal 90 hari dan data dibatasi 500 tugas per permintaan.</p>
    </section>
  );
}
