import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { getWeatherContext, type WeatherContext } from "../integrations/weather/open-meteo.js";

export type FarmWeatherRecord = {
  id: string;
  farmId: string;
  provider: "open-meteo" | "manual";
  snapshotStatus: "available" | "manual";
  fetchedAt: string;
  observedAt: string | null;
  forecastGeneratedAt: string | null;
  latitude: string;
  longitude: string;
  timezone: string;
  resolutionM: number | null;
  currentConditions: Record<string, unknown>;
  forecastDaily: Array<Record<string, unknown>>;
  payloadSha256: string;
  sourceUri: string | null;
};

export type FarmWeatherResult = {
  status: "fresh" | "stale" | "unavailable";
  snapshot: FarmWeatherRecord | null;
  reason: string | null;
};

type FarmLocation = {
  id: string;
  latitude: number | null;
  longitude: number | null;
  timezone: string;
};

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function toRecord(row: Record<string, unknown>): FarmWeatherRecord {
  return {
    id: String(row.id),
    farmId: String(row.farm_id),
    provider: row.provider as FarmWeatherRecord["provider"],
    snapshotStatus: row.snapshot_status as FarmWeatherRecord["snapshotStatus"],
    fetchedAt: new Date(String(row.fetched_at)).toISOString(),
    observedAt: row.observed_at ? new Date(String(row.observed_at)).toISOString() : null,
    forecastGeneratedAt: row.forecast_generated_at ? new Date(String(row.forecast_generated_at)).toISOString() : null,
    latitude: String(row.latitude),
    longitude: String(row.longitude),
    timezone: String(row.timezone),
    resolutionM: row.resolution_m === null ? null : Number(row.resolution_m),
    currentConditions: row.current_conditions as Record<string, unknown>,
    forecastDaily: row.forecast_daily as Array<Record<string, unknown>>,
    payloadSha256: String(row.payload_sha256),
    sourceUri: row.source_uri === null ? null : String(row.source_uri)
  };
}

const SNAPSHOT_COLUMNS = `
  id, farm_id, provider, snapshot_status, fetched_at, observed_at,
  forecast_generated_at, latitude, longitude, timezone, resolution_m,
  current_conditions, forecast_daily, payload_sha256, source_uri
`;

async function latestSnapshot(client: PoolClient, farmId: string): Promise<FarmWeatherRecord | null> {
  const result = await client.query(
    `SELECT ${SNAPSHOT_COLUMNS}
     FROM tsrfarm.farm_weather_snapshots
     WHERE farm_id=$1
     ORDER BY fetched_at DESC,id DESC
     LIMIT 1`,
    [farmId]
  );
  return result.rows[0] ? toRecord(result.rows[0]) : null;
}

async function loadFarm(client: PoolClient, farmId: string): Promise<FarmLocation | null> {
  const result = await client.query<FarmLocation>(
    `SELECT id,latitude,longitude,timezone
     FROM tsrfarm.farms WHERE id=$1 LIMIT 1`,
    [farmId]
  );
  return result.rows[0] ?? null;
}

async function persistProviderSnapshot(
  client: PoolClient,
  farm: FarmLocation,
  weather: WeatherContext
): Promise<FarmWeatherRecord | null> {
  if (weather.status !== "available" || !weather.current || !weather.rawPayload) return null;

  const currentConditions = {
    temperatureC: weather.current.temperatureC,
    relativeHumidityPct: weather.current.relativeHumidityPct,
    precipitationMm: weather.current.precipitationMm,
    windSpeedKmh: weather.current.windSpeedKmh
  };
  const forecastDaily = weather.daily.map(day => ({
    date: day.date,
    temperatureMinC: day.temperatureMinC,
    temperatureMaxC: day.temperatureMaxC,
    precipitationSumMm: day.precipitationSumMm
  }));
  const payloadSha256 = sha256(weather.rawPayload);
  const ingestionKey = sha256({
    farmId: farm.id,
    provider: "open-meteo",
    observedAt: weather.current.observedAt,
    payloadSha256
  });

  const inserted = await client.query(
    `INSERT INTO tsrfarm.farm_weather_snapshots (
       tenant_id,farm_id,provider,provider_request_id,ingestion_key,snapshot_status,
       fetched_at,observed_at,forecast_generated_at,latitude,longitude,timezone,
       resolution_m,current_conditions,forecast_daily,raw_payload,payload_sha256,source_uri
     )
     SELECT f.tenant_id,$1,'open-meteo',NULL,$2,'available',$3,$4,NULL,
       $5,$6,$7,NULL,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12
     FROM tsrfarm.farms f
     WHERE f.id=$1
     ON CONFLICT (tenant_id,farm_id,provider,ingestion_key) DO NOTHING
     RETURNING ${SNAPSHOT_COLUMNS}`,
    [
      farm.id, ingestionKey, weather.fetchedAt, weather.current.observedAt,
      farm.latitude, farm.longitude, weather.timezone ?? farm.timezone,
      JSON.stringify(currentConditions), JSON.stringify(forecastDaily),
      JSON.stringify(weather.rawPayload), payloadSha256, weather.sourceUri
    ]
  );
  if (inserted.rows[0]) return toRecord(inserted.rows[0]);
  return latestSnapshot(client, farm.id);
}

/**
 * Must be called inside withTenantContext: RLS obtains tenant identity from the
 * transaction-local app.tenant_id setting. Provider failures never erase history.
 */
export async function refreshFarmWeather(
  client: PoolClient,
  farmId: string,
  fetcher: typeof fetch = fetch
): Promise<FarmWeatherResult> {
  const farm = await loadFarm(client, farmId);
  if (!farm) return { status: "unavailable", snapshot: null, reason: "Farm tidak ditemukan." };

  const weather = await getWeatherContext(farm.latitude, farm.longitude, farm.timezone, fetcher);
  if (weather.status === "available") {
    const snapshot = await persistProviderSnapshot(client, farm, weather);
    if (snapshot) return { status: "fresh", snapshot, reason: null };
  }

  const previous = await latestSnapshot(client, farm.id);
  return {
    status: previous ? "stale" : "unavailable",
    snapshot: previous,
    reason: weather.reason ?? (previous ? "Data cuaca terbaru belum dapat disimpan." : "Data cuaca belum tersedia.")
  };
}

export async function getLatestFarmWeather(
  client: PoolClient,
  farmId: string
): Promise<FarmWeatherResult> {
  const snapshot = await latestSnapshot(client, farmId);
  return {
    status: snapshot ? "stale" : "unavailable",
    snapshot,
    reason: snapshot ? "Menggunakan snapshot terakhir yang tersimpan." : "Belum ada snapshot cuaca untuk farm ini."
  };
}
