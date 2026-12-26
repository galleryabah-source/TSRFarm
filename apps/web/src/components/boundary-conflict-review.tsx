"use client";

import { useCallback, useEffect, useState } from "react";
import { IndexedDbDeviceIdentityStore } from "../../../sync-client/src/browser-controller";
import { IndexedDbBoundaryConflictStore } from "../../../sync-client/src/boundary-conflict-store";
import { createBoundaryResolution, type BoundaryGeometry, type BoundaryMutation } from "../../../sync-client/src/boundary-conflicts";

type Props = {
  tenantId: string;
  farmId: string;
  onResolved?: () => void;
};

function geometrySummary(geometry: BoundaryGeometry | undefined): string {
  if (!geometry) return "Geometri tidak tersedia";
  const polygons = geometry.coordinates.length;
  const rings = geometry.coordinates.reduce((sum, polygon) => sum + polygon.length, 0);
  const points = geometry.coordinates.reduce(
    (sum, polygon) => sum + polygon.reduce((ringSum, ring) => ringSum + ring.length, 0),
    0
  );
  return `${polygons} poligon · ${rings} ring · ${points} titik`;
}

/**
 * Human-reviewed conflict resolution. The original conflicted mutation is kept;
 * choosing a geometry creates a new operation against the latest known revision.
 */
export function BoundaryConflictReview({ tenantId, farmId, onResolved }: Props) {
  const [items, setItems] = useState<BoundaryMutation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (!farmId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const deviceId = await new IndexedDbDeviceIdentityStore().getOrCreate();
      const store = new IndexedDbBoundaryConflictStore(tenantId, deviceId);
      const rows = await store.list("conflict_review");
      setItems(rows.filter(row => row.farmId === farmId));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal membaca antrean konflik batas lahan.");
    } finally {
      setLoading(false);
    }
  }, [tenantId, farmId]);

  useEffect(() => {
    let live = true;
    void refresh();
    const onFocus = () => { if (live) void refresh(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("tsrfarm:sync-complete", onFocus);
    return () => {
      live = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("tsrfarm:sync-complete", onFocus);
    };
  }, [refresh]);

  const resolve = async (item: BoundaryMutation, choice: "local" | "server") => {
    if (!item.serverGeometry || item.serverRevision === undefined) {
      setError("Geometri server terbaru belum tersedia. Muat ulang data petak sebelum menyelesaikan konflik.");
      return;
    }
    setBusyId(item.operationId);
    setError("");
    setNotice("");
    try {
      const deviceId = await new IndexedDbDeviceIdentityStore().getOrCreate();
      const store = new IndexedDbBoundaryConflictStore(tenantId, deviceId);
      if (choice === "server") {
        // Retaining the already-authoritative server geometry is a local resolution,
        // not a new mutation; avoid incrementing boundary_revision for a no-op PATCH.
        await store.save({
          ...item,
          status: "superseded",
          lastError: "Konflik diselesaikan dengan mempertahankan geometri server."
        });
        setNotice("Geometri server dipertahankan. Usulan lokal ditandai superseded; tidak ada mutasi server baru.");
      } else {
        const resolution = createBoundaryResolution(
          item,
          { revision: item.serverRevision, geometry: item.serverGeometry },
          item.boundary,
          globalThis.crypto.randomUUID()
        );
        await store.resolveWithReplacement(item.operationId, resolution);
        setNotice("Usulan lokal dibuat sebagai operasi baru. Konflik asli ditandai superseded secara atomik dan resolusi menunggu sinkronisasi.");
      }
      await refresh();
      onResolved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal membuat resolusi konflik.");
    } finally {
      setBusyId(null);
    }
  };

  if (!farmId) return null;

  return (
    <section className="farm-card" aria-labelledby="boundary-conflict-heading">
      <div className="farm-section-heading">
        <div>
          <h3 id="boundary-conflict-heading">Peninjauan konflik batas lahan</h3>
          <p className="muted">Pilih secara sadar geometri yang akan dikirim sebagai operasi baru. Operasi konflik asli tetap disimpan untuk audit.</p>
        </div>
        <button type="button" className="button-quiet" onClick={() => void refresh()} disabled={loading}>Perbarui</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success-note" role="status">{notice}</p>}
      {loading ? <p className="muted">Memuat konflik...</p> : items.length === 0 ? (
        <p className="muted">Tidak ada konflik batas lahan untuk farm ini pada perangkat ini.</p>
      ) : (
        <div className="farm-list">
          {items.map(item => (
            <article key={item.operationId} className="farm-card" style={{ gap: 10 }}>
              <div>
                <strong>Petak {item.plotId}</strong>
                <p className="muted">Revisi dasar {item.expectedBoundaryRevision} · revisi server {item.serverRevision ?? "tidak diketahui"}</p>
                <p className="muted">Usulan lokal: {geometrySummary(item.boundary)}</p>
                <p className="muted">Server terbaru: {geometrySummary(item.serverGeometry)}</p>
                <p className="muted">ID operasi asli: <code>{item.operationId}</code></p>
              </div>
              {!item.serverGeometry || item.serverRevision === undefined ? (
                <p className="error">Resolusi ditahan karena geometri server belum lengkap.</p>
              ) : (
                <div className="farm-section-heading">
                  <button type="button" disabled={busyId !== null} onClick={() => void resolve(item, "local")}>
                    {busyId === item.operationId ? "Menyimpan..." : "Gunakan usulan lokal"}
                  </button>
                  <button type="button" className="button-quiet" disabled={busyId !== null} onClick={() => void resolve(item, "server")}>
                    Gunakan geometri server
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
