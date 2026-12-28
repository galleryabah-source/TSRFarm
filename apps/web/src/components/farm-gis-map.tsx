"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap, GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import { formatWeatherTimestamp } from "@/lib/weather-time.mjs";
import { isValidMapCoordinate } from "@/lib/farm-gis-geometry.mjs";

type Boundary = { type: "MultiPolygon"; coordinates: number[][][][] };
type Plot = { id: string; name: string; boundary?: Boundary | null; boundaryRevision?: number | string };
type WeatherMapContext = {
  status: "available" | "stale" | "location_unavailable" | "provider_unavailable" | "invalid_response";
  provider: string;
  attribution: string;
  fetchedAt: string | null;
  timezone: string | null;
  current: {
    observedAt: string;
    temperatureC: number | null;
    relativeHumidityPct: number | null;
    precipitationMm: number | null;
    windSpeedKmh: number | null;
  } | null;
  reason: string | null;
};
type Props = {
  plots: Plot[];
  selectedPlotId: string;
  center?: { longitude: number; latitude: number } | null;
  weatherContext?: WeatherMapContext | null;
  onSelectPlot(id: string): void;
  onSaveBoundary(plotId: string, boundary: Boundary, expectedRevision: number): Promise<void>;
};

type DraftPoint = [number, number];

function weatherFeature(
  center: Props["center"],
  weather: WeatherMapContext | null | undefined
): GeoJSON.Feature<GeoJSON.Point> | GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!center || !isValidMapCoordinate(center.latitude, center.longitude) || !weather) return { type: "FeatureCollection", features: [] };
  return {
    type: "Feature",
    properties: {
      status: weather.status,
      temperatureC: weather.current?.temperatureC ?? null,
      fetchedAt: weather.fetchedAt,
      observedAt: weather.current?.observedAt ?? null,
      timezone: weather.timezone,
      provider: weather.provider,
      attribution: weather.attribution
    },
    geometry: { type: "Point", coordinates: [center.longitude, center.latitude] }
  };
}

function weatherStatusLabel(status: WeatherMapContext["status"]): string {
  if (status === "available") return "Terkini";
  if (status === "stale") return "Data terakhir · stale";
  if (status === "location_unavailable") return "Lokasi belum lengkap";
  if (status === "invalid_response") return "Respons provider tidak valid";
  return "Provider tidak tersedia";
}
const STYLE_URL = process.env.NEXT_PUBLIC_TSRFARM_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/liberty";

function collection(plots: Plot[]): GeoJSON.FeatureCollection<GeoJSON.MultiPolygon> {
  return {
    type: "FeatureCollection",
    features: plots.filter(plot => plot.boundary?.type === "MultiPolygon").map(plot => ({
      type: "Feature" as const,
      id: plot.id,
      properties: { id: plot.id, name: plot.name },
      geometry: plot.boundary as GeoJSON.MultiPolygon
    }))
  };
}

function boundsFor(plots: Plot[]): [[number, number], [number, number]] | null {
  const positions: number[][] = [];
  for (const plot of plots) {
    for (const polygon of plot.boundary?.coordinates ?? []) {
      for (const ring of polygon) {
        for (const point of ring) {
          if (Number.isFinite(point[0]) && Number.isFinite(point[1])) positions.push(point);
        }
      }
    }
  }
  if (!positions.length) return null;
  const xs = positions.map(point => point[0]);
  const ys = positions.map(point => point[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

export function FarmGisMap({ plots, selectedPlotId, center, weatherContext, onSelectPlot, onSaveBoundary }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const selectedRef = useRef(selectedPlotId);
  const plotsRef = useRef(plots);
  const saveRef = useRef(onSaveBoundary);
  const selectRef = useRef(onSelectPlot);
  const centerRef = useRef(center);
  const weatherRef = useRef(weatherContext);
  const drawingRef = useRef(false);
  const draftRef = useRef<DraftPoint[]>([]);
  const [ready, setReady] = useState(false);
  const [weatherLayerVisible, setWeatherLayerVisible] = useState(true);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<DraftPoint[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictRevision, setConflictRevision] = useState<number | string | null>(null);

  selectedRef.current = selectedPlotId;
  plotsRef.current = plots;
  saveRef.current = onSaveBoundary;
  selectRef.current = onSelectPlot;
  centerRef.current = center;
  weatherRef.current = weatherContext;

  const geojson = useMemo(() => collection(plots), [plots]);

  const updateDraftSource = useCallback((map: MapLibreMap, points: DraftPoint[]) => {
    const source = map.getSource("tsrfarm-boundary-draft") as GeoJSONSource | undefined;
    if (!source) return;
    const coordinates = points.length >= 3 ? [...points, points[0]!] : points;
    const geometry: GeoJSON.Geometry = points.length >= 3
      ? { type: "Polygon", coordinates: [coordinates] }
      : { type: "LineString", coordinates: points.length >= 2 ? points : [[...(points[0] ?? [0, 0])], [...(points[0] ?? [0, 0])]] };
    source.setData({ type: "Feature", properties: {}, geometry });
  }, []);

  useEffect(() => {
    let disposed = false;
    let map: MapLibreMap | null = null;
    void import("maplibre-gl").then(({ Map, NavigationControl, ScaleControl }) => {
      if (disposed || !containerRef.current) return;
      map = new Map({
        container: containerRef.current,
        style: STYLE_URL,
        center: centerRef.current && isValidMapCoordinate(centerRef.current.latitude, centerRef.current.longitude)
          ? [centerRef.current.longitude, centerRef.current.latitude] : [118, -2],
        zoom: centerRef.current && isValidMapCoordinate(centerRef.current.latitude, centerRef.current.longitude) ? 14 : 4.7,
        cooperativeGestures: true
      });
      mapRef.current = map;
      map.addControl(new NavigationControl({ visualizePitch: true }), "top-right");
      map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
      map.on("load", () => {
        if (!map || disposed) return;
        map.addSource("tsrfarm-plots", { type: "geojson", data: collection(plotsRef.current) });
        map.addLayer({
          id: "tsrfarm-plots-fill", type: "fill", source: "tsrfarm-plots",
          paint: { "fill-color": "#279765", "fill-opacity": 0.22 }
        });
        map.addLayer({
          id: "tsrfarm-plots-line", type: "line", source: "tsrfarm-plots",
          paint: { "line-color": "#16734a", "line-width": 2.5 }
        });
        map.addLayer({
          id: "tsrfarm-plots-selected", type: "line", source: "tsrfarm-plots",
          filter: ["==", ["get", "id"], selectedRef.current],
          paint: { "line-color": "#e58b28", "line-width": 4, "line-dasharray": [1.5, 1] }
        });
        map.addSource("tsrfarm-farm-center", {
          type: "geojson",
          data: centerRef.current && isValidMapCoordinate(centerRef.current.latitude, centerRef.current.longitude)
            ? { type: "Feature", properties: { label: "Pusat kebun" }, geometry: { type: "Point", coordinates: [centerRef.current.longitude, centerRef.current.latitude] } }
            : { type: "FeatureCollection", features: [] }
        });
        map.addLayer({
          id: "tsrfarm-farm-center-point", type: "circle", source: "tsrfarm-farm-center",
          paint: { "circle-radius": 7, "circle-color": "#1d5e9b", "circle-stroke-width": 3, "circle-stroke-color": "#ffffff" }
        });
        map.addSource("tsrfarm-weather-context", {
          type: "geojson",
          data: weatherFeature(centerRef.current, weatherRef.current)
        });
        map.addLayer({
          id: "tsrfarm-weather-context-ring",
          type: "circle",
          source: "tsrfarm-weather-context",
          paint: {
            "circle-radius": 14,
            "circle-color": ["match", ["get", "status"], "available", "#17824e", "stale", "#c17b1a", "#7b8794"],
            "circle-opacity": 0.16,
            "circle-stroke-color": ["match", ["get", "status"], "available", "#17824e", "stale", "#c17b1a", "#7b8794"],
            "circle-stroke-width": 2,
            "circle-translate": [14, -14]
          }
        });
        map.addLayer({
          id: "tsrfarm-weather-context-dot",
          type: "circle",
          source: "tsrfarm-weather-context",
          paint: {
            "circle-radius": 4,
            "circle-color": ["match", ["get", "status"], "available", "#17824e", "stale", "#c17b1a", "#7b8794"],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.5,
            "circle-translate": [14, -14]
          }
        });
        map.addSource("tsrfarm-boundary-draft", {
          type: "geojson",
          data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [] } }
        });
        map.addLayer({
          id: "tsrfarm-boundary-draft-fill", type: "fill", source: "tsrfarm-boundary-draft",
          paint: { "fill-color": "#e58b28", "fill-opacity": 0.2 }
        });
        map.addLayer({
          id: "tsrfarm-boundary-draft-line", type: "line", source: "tsrfarm-boundary-draft",
          paint: { "line-color": "#b96712", "line-width": 3, "line-dasharray": [2, 1] }
        });
        map.addLayer({
          id: "tsrfarm-boundary-draft-points", type: "circle", source: "tsrfarm-boundary-draft",
          paint: { "circle-radius": 5, "circle-color": "#b96712", "circle-stroke-width": 2, "circle-stroke-color": "#fff" }
        });
        map.on("click", (event: MapMouseEvent) => {
          if (drawingRef.current) {
            const next: DraftPoint[] = [...draftRef.current, [event.lngLat.lng, event.lngLat.lat]];
            draftRef.current = next;
            setDraft(next);
            updateDraftSource(map!, next);
            return;
          }
          const feature = map!.queryRenderedFeatures(event.point, { layers: ["tsrfarm-plots-fill"] })[0];
          const id = feature?.properties?.id;
          if (typeof id === "string") selectRef.current(id);
        });
        const bounds = boundsFor(plotsRef.current);
        if (bounds) map.fitBounds(bounds, { padding: 56, maxZoom: 17, duration: 0 });
        else if (centerRef.current && isValidMapCoordinate(centerRef.current.latitude, centerRef.current.longitude)) {
          map.flyTo({ center: [centerRef.current.longitude, centerRef.current.latitude], zoom: 14, duration: 0 });
        }
        map.on("mouseenter", "tsrfarm-plots-fill", () => { if (map) map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", "tsrfarm-plots-fill", () => { if (map) map.getCanvas().style.cursor = drawingRef.current ? "crosshair" : ""; });
        setReady(true);
      });
    }).catch(() => setError("Peta tidak dapat dimuat. Periksa koneksi atau konfigurasi layanan peta."));
    return () => {
      disposed = true;
      map?.remove();
      mapRef.current = null;
    };
  }, [updateDraftSource]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.isStyleLoaded()) return;
    const source = map.getSource("tsrfarm-plots") as GeoJSONSource | undefined;
    source?.setData(geojson);
    const centerSource = map.getSource("tsrfarm-farm-center") as GeoJSONSource | undefined;
    centerSource?.setData(center && isValidMapCoordinate(center.latitude, center.longitude)
      ? { type: "Feature", properties: { label: "Pusat kebun" }, geometry: { type: "Point", coordinates: [center.longitude, center.latitude] } }
      : { type: "FeatureCollection", features: [] });
    const weatherSource = map.getSource("tsrfarm-weather-context") as GeoJSONSource | undefined;
    weatherSource?.setData(weatherLayerVisible
      ? weatherFeature(center, weatherContext)
      : { type: "FeatureCollection", features: [] });
    for (const layerId of ["tsrfarm-weather-context-ring", "tsrfarm-weather-context-dot"]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", weatherLayerVisible ? "visible" : "none");
      }
    }
    const focusedBounds = boundsFor(plots.filter(plot => plot.id === selectedPlotId)) ?? boundsFor(plots);
    if (focusedBounds) map.fitBounds(focusedBounds, { padding: 56, maxZoom: 17, duration: 350 });
    if (map.getLayer("tsrfarm-plots-selected")) {
      map.setFilter("tsrfarm-plots-selected", ["==", ["get", "id"], selectedPlotId]);
    }
  }, [geojson, selectedPlotId, plots, ready, center, weatherContext, weatherLayerVisible]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && center && isValidMapCoordinate(center.latitude, center.longitude) && !boundsFor(plots)) {
      map.flyTo({ center: [center.longitude, center.latitude], zoom: 14, duration: 500 });
    }
  }, [center, plots]);

  const beginDrawing = () => {
    setError("");
    setConflictRevision(null);
    draftRef.current = [];
    setDraft([]);
    drawingRef.current = true;
    setDrawing(true);
    const map = mapRef.current;
    if (map) {
      map.doubleClickZoom.disable();
      map.getCanvas().style.cursor = "crosshair";
      updateDraftSource(map, []);
    }
  };

  const cancelDrawing = () => {
    drawingRef.current = false;
    setConflictRevision(null);
    draftRef.current = [];
    setDraft([]);
    setDrawing(false);
    const map = mapRef.current;
    if (map) {
      map.doubleClickZoom.enable();
      map.getCanvas().style.cursor = "";
      updateDraftSource(map, []);
    }
  };

  const saveDrawing = async () => {
    const selected = plots.find(plot => plot.id === selectedPlotId);
    if (!selected || draft.length < 3) return;
    const ring = [...draft, draft[0]!];
    const boundary: Boundary = { type: "MultiPolygon", coordinates: [[ring]] };
    setSaving(true);
    setError("");
    setConflictRevision(null);
    try {
      await saveRef.current(selected.id, boundary, Number(selected.boundaryRevision ?? 0));
      cancelDrawing();
    } catch (cause) {
      const failure = cause as Error & { code?: string; currentBoundaryRevision?: number | string };
      if (failure.code === "PLOT_BOUNDARY_VERSION_CONFLICT") setConflictRevision(failure.currentBoundaryRevision ?? null);
      setError(failure.message || "Batas lahan gagal disimpan.");
    } finally {
      setSaving(false);
    }
  };

  const selected = plots.find(plot => plot.id === selectedPlotId);
  const boundaryCount = plots.filter(plot => plot.boundary).length;

  return (
    <section className="farm-gis-map-shell" aria-label="Peta GIS interaktif">
      <div className="farm-gis-map-toolbar">
        <div>
          <strong>{selected ? selected.name : "Peta kebun"}</strong>
          <small>{boundaryCount} dari {plots.length} petak memiliki geometri batas · PostGIS WGS84</small>
        </div>
        <div className="farm-gis-map-toolbar-actions">
          {weatherContext && <button
            type="button"
            className="button-quiet"
            aria-pressed={weatherLayerVisible}
            onClick={() => setWeatherLayerVisible(value => !value)}
          >Cuaca: {weatherLayerVisible ? "aktif" : "nonaktif"}</button>}
          {!drawing ? (
            <button type="button" className="button-quiet" disabled={!selected} onClick={beginDrawing}>Gambar batas lahan</button>
          ) : (
            <div className="farm-gis-draw-actions">
              <span>{draft.length} titik ditambahkan</span>
              <button type="button" className="button-quiet" onClick={cancelDrawing} disabled={saving}>Batal</button>
              <button type="button" onClick={saveDrawing} disabled={saving || draft.length < 3}>
                {saving ? "Menyimpan…" : "Simpan batas"}
              </button>
            </div>
          )}
        </div>
      </div>
      {weatherContext && weatherLayerVisible && <div className={`farm-gis-weather-context state-${weatherContext.status}`} role="status" aria-live="polite">
        <span className="farm-gis-weather-symbol" aria-hidden="true">◉</span>
        <div className="farm-gis-weather-copy">
          <strong>Cuaca titik pusat kebun · {weatherStatusLabel(weatherContext.status)}</strong>
          <span>
            {weatherContext.current?.temperatureC == null
              ? "Suhu terkini tidak tersedia"
              : `${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(weatherContext.current.temperatureC)}°C`}
            {weatherContext.current?.relativeHumidityPct == null ? "" : ` · RH ${weatherContext.current.relativeHumidityPct}%`}
            {weatherContext.current?.precipitationMm == null ? "" : ` · Hujan ${weatherContext.current.precipitationMm} mm`}
          </span>
          {weatherContext.current?.observedAt && <small>Waktu data penyedia: {weatherContext.current.observedAt}{weatherContext.timezone ? ` (${weatherContext.timezone})` : ""}</small>}
          <small>{weatherContext.fetchedAt
            ? `Diambil ${formatWeatherTimestamp(weatherContext.fetchedAt, weatherContext.timezone) ?? "waktu tidak valid"}`
            : weatherContext.reason || "Waktu pengambilan belum tersedia"}</small>
          <small>{weatherContext.attribution}</small>
        </div>
        <span className="farm-gis-weather-legend">Titik cuaca ≠ raster petak</span>
      </div>}
      {drawing && <p className="farm-gis-draw-hint">Klik peta untuk menambahkan titik sudut secara berurutan. Minimal 3 titik; klik Simpan batas untuk menutup polygon. Geometri akan divalidasi server sebelum disimpan.</p>}
      {error && <p className="error" role="alert">{error}{conflictRevision !== null ? ` Versi server terbaru: ${conflictRevision}. Geometri lokal tetap dipertahankan pada peta untuk ditinjau; jangan kirim ulang sebelum rekonsiliasi.` : ""}</p>}
      <div ref={containerRef} className="farm-gis-map-canvas" />
      {!ready && <p className="farm-gis-map-loading">Memuat peta vektor…</p>}
      <p className="farm-gis-integrity-note">Peta dasar © OpenFreeMap · OpenMapTiles · OpenStreetMap. Batas petak berasal dari data tenant yang tersimpan; tidak ada geometri yang diperkirakan otomatis.</p>
    </section>
  );
}
