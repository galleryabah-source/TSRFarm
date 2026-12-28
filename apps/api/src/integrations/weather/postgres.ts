import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { WeatherContext } from "./open-meteo.js";

const PROVIDER = "open-meteo" as const;
const MAX_STALE_AGE_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION = "Weather data by Open-Meteo (https://open-meteo.com/)";

export type WeatherLocationInput = {
  tenantId: string;
  farmId: string;
  membershipId: string;
  latitude: number;
  longitude: number;
  timezone: string | null;
};

export type WeatherLocationRecord = {
  id: string;
  locationRevision: number;
  latitude: number;
  longitude: number;
};

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function ensureWeatherLocation(
  client: PoolClient,
  input: WeatherLocationInput
): Promise<WeatherLocationRecord> {
  const result = await client.query<{
    id: string;
    location_revision: number | string;
    latitude: number | string;
    longitude: number | string;
  }>(
    `INSERT INTO weather_locations(
       tenant_id, farm_id, location_code, latitude, longitude, timezone,
       coordinate_source, created_by_membership_id
     )
     VALUES ($1,$2,$3,$4,$5,$6,'farm_point',$7)
     ON CONFLICT (tenant_id, farm_id) WHERE plot_id IS NULL
     DO UPDATE SET
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       timezone = EXCLUDED.timezone,
       location_revision = weather_locations.location_revision +
         CASE WHEN weather_locations.latitude IS DISTINCT FROM EXCLUDED.latitude
                   OR weather_locations.longitude IS DISTINCT FROM EXCLUDED.longitude
                   OR weather_locations.timezone IS DISTINCT FROM EXCLUDED.timezone
              THEN 1 ELSE 0 END,
       updated_at = clock_timestamp()
     RETURNING id, location_revision, latitude, longitude`,
    [
      input.tenantId,
      input.farmId,
      `farm-${input.farmId}`,
      input.latitude,
      input.longitude,
      input.timezone || "Asia/Jakarta",
      input.membershipId
    ]
  );
  const row = result.rows[0];
  if (!row) throw new Error("WEATHER_LOCATION_UPSERT_FAILED");
  return {
    id: row.id,
    locationRevision: Number(row.location_revision),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude)
  };
}

async function assertCurrentWeatherLocation(
  client: PoolClient,
  tenantId: string,
  location: WeatherLocationRecord
): Promise<void> {
  // Lock the active location revision while evidence/status is persisted. This
  // prevents an in-flight provider response from overwriting state after a
  // concurrent farm-coordinate edit has already created a newer revision.
  const current = await client.query<{
    location_revision: number | string;
    latitude: number | string;
    longitude: number | string;
    is_active: boolean;
  }>(
    `SELECT location_revision, latitude, longitude, is_active
     FROM weather_locations
     WHERE tenant_id=$1 AND id=$2
     FOR SHARE`,
    [tenantId, location.id]
  );
  const row = current.rows[0];
  if (!row || !row.is_active ||
      Number(row.location_revision) !== location.locationRevision ||
      Number(row.latitude) !== location.latitude ||
      Number(row.longitude) !== location.longitude) {
    throw new Error("WEATHER_LOCATION_REVISION_SUPERSEDED");
  }
}

export async function persistWeatherContext(
  client: PoolClient,
  tenantId: string,
  location: WeatherLocationRecord,
  membershipId: string,
  weather: WeatherContext,
  attemptCount = 1
): Promise<void> {
  if (weather.status !== "available" || !weather.fetchedAt ||
      (!weather.current && weather.daily.length === 0)) return;
  if (!Number.isInteger(attemptCount) || attemptCount < 1 || attemptCount > 20) {
    throw new Error("WEATHER_ATTEMPT_COUNT_OUT_OF_RANGE");
  }

  await assertCurrentWeatherLocation(client, tenantId, location);
  const locationId = location.id;
  const timezone = weather.timezone || "Asia/Jakarta";
  const fetchedAt = weather.fetchedAt;
  const currentHash = weather.current ? sha256(weather.current) : null;
  let observationSnapshotId: string | null = null;
  let forecastRunId: string | null = null;

  if (weather.current && currentHash) {
    await client.query(
      `INSERT INTO weather_observation_snapshots(
         tenant_id, location_id, location_revision, latitude, longitude,
         provider_code, provider_product, provider_observed_at, fetched_at,
         provider_timezone, temperature_c, relative_humidity_pct,
         precipitation_mm, wind_speed_kmh, payload_sha256, attribution
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,'current',
         ($7::timestamp AT TIME ZONE $8),$9::timestamptz,$8,
         $10,$11,$12,$13,$14,$15
       )
       ON CONFLICT DO NOTHING`,
      [
        tenantId, locationId, location.locationRevision, location.latitude,
        location.longitude, PROVIDER, weather.current.observedAt, timezone,
        fetchedAt, weather.current.temperatureC, weather.current.relativeHumidityPct,
        weather.current.precipitationMm, weather.current.windSpeedKmh,
        currentHash, weather.attribution || ATTRIBUTION
      ]
    );
    const stored = await client.query<{ id: string }>(
      `SELECT id FROM weather_observation_snapshots
       WHERE tenant_id=$1 AND location_id=$2 AND location_revision=$3
         AND provider_code=$4 AND provider_product='current'
         AND provider_observed_at=($5::timestamp AT TIME ZONE $6)
         AND payload_sha256=$7
       LIMIT 1`,
      [
        tenantId, locationId, location.locationRevision, PROVIDER,
        weather.current.observedAt, timezone, currentHash
      ]
    );
    observationSnapshotId = stored.rows[0]?.id ?? null;
  }

  let forecastHash: string | null = null;
  if (weather.daily.length > 0) {
    forecastHash = sha256(weather.daily);
    const firstDate = weather.daily[0]!.date;
    const lastDate = weather.daily[weather.daily.length - 1]!.date;
    await client.query(
      `INSERT INTO weather_forecast_runs(
         tenant_id, location_id, location_revision, latitude, longitude,
         provider_code, provider_model, provider_run_at, fetched_at,
         forecast_timezone, forecast_horizon_start, forecast_horizon_end,
         payload_sha256, attribution
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,NULL,$7::timestamptz,$7::timestamptz,$8,
         ($9::date::timestamp AT TIME ZONE $8),
         (($10::date + 1)::timestamp AT TIME ZONE $8),
         $11,$12
       )
       ON CONFLICT DO NOTHING`,
      [
        tenantId, locationId, location.locationRevision, location.latitude,
        location.longitude, PROVIDER, fetchedAt, timezone, firstDate, lastDate,
        forecastHash, weather.attribution || ATTRIBUTION
      ]
    );
    const stored = await client.query<{ id: string }>(
      `SELECT id FROM weather_forecast_runs
       WHERE tenant_id=$1 AND location_id=$2 AND location_revision=$3
         AND provider_code=$4 AND provider_run_at=$5::timestamptz
         AND payload_sha256=$6
       LIMIT 1`,
      [tenantId, locationId, location.locationRevision, PROVIDER, fetchedAt, forecastHash]
    );
    forecastRunId = stored.rows[0]?.id ?? null;

    if (forecastRunId) {
      for (const period of weather.daily) {
        await client.query(
          `INSERT INTO weather_forecast_periods(
             tenant_id, forecast_run_id, period_kind, valid_from, valid_until,
             temperature_min_c, temperature_max_c, precipitation_mm
           )
           VALUES (
             $1,$2,'daily',
             ($3::date::timestamp AT TIME ZONE $4),
             (($3::date + 1)::timestamp AT TIME ZONE $4),
             $5,$6,$7
           )
           ON CONFLICT DO NOTHING`,
          [
            tenantId, forecastRunId, period.date, timezone,
            period.temperatureMinC, period.temperatureMaxC, period.precipitationSumMm
          ]
        );
      }
    }
  }

  const requestHash = sha256({
    tenantId, locationId, locationRevision: location.locationRevision,
    latitude: location.latitude, longitude: location.longitude,
    provider: PROVIDER, fetchedAt, currentHash, forecastHash
  });
  const idempotencyKey = `open-meteo:${location.locationRevision}:${fetchedAt}:${requestHash}`;
  if (observationSnapshotId || forecastRunId) {
    await client.query(
      `INSERT INTO weather_ingestion_runs(
         tenant_id, location_id, location_revision, latitude, longitude,
         provider_code, requested_product, status, attempt_count, idempotency_key,
         request_hash, started_at, completed_at, observation_snapshot_id,
         forecast_run_id, created_by_membership_id
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7,'succeeded',$14,$8,$9,
         $10::timestamptz,$10::timestamptz,$11,$12,$13
       )
       ON CONFLICT DO NOTHING`,
      [
        tenantId, locationId, location.locationRevision, location.latitude,
        location.longitude, PROVIDER,
        observationSnapshotId && forecastRunId ? "all" : observationSnapshotId ? "current" : "forecast",
        idempotencyKey, requestHash, fetchedAt,
        observationSnapshotId, forecastRunId, membershipId, attemptCount
      ]
    );
  }

  await client.query(
    `INSERT INTO weather_provider_status(
       tenant_id, location_id, provider_code, location_revision, latitude, longitude,
       state, last_attempt_at, last_success_at, consecutive_failures,
       next_attempt_at, last_error_code, last_error_summary, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,'healthy',$7::timestamptz,$7::timestamptz,0,NULL,NULL,NULL,clock_timestamp())
     ON CONFLICT (tenant_id, location_id, provider_code)
     DO UPDATE SET location_revision=EXCLUDED.location_revision,
       latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude,
       state='healthy', last_attempt_at=EXCLUDED.last_attempt_at,
       last_success_at=EXCLUDED.last_success_at, consecutive_failures=0,
       next_attempt_at=NULL, last_error_code=NULL, last_error_summary=NULL,
       updated_at=clock_timestamp()`,
    [
      tenantId, locationId, PROVIDER, location.locationRevision,
      location.latitude, location.longitude, fetchedAt
    ]
  );
}

export async function recordWeatherProviderFailure(
  client: PoolClient,
  tenantId: string,
  location: WeatherLocationRecord,
  membershipId: string,
  status: WeatherContext["status"],
  reason: string | null,
  retryAfterSeconds = 600,
  attemptCount = 1
): Promise<void> {
  if (status !== "provider_unavailable" && status !== "invalid_response" && status !== "stale") return;
  if (!Number.isInteger(retryAfterSeconds) || retryAfterSeconds < 60 || retryAfterSeconds > 21600) {
    throw new Error("WEATHER_RETRY_INTERVAL_OUT_OF_RANGE");
  }
  if (!Number.isInteger(attemptCount) || attemptCount < 1 || attemptCount > 20) {
    throw new Error("WEATHER_ATTEMPT_COUNT_OUT_OF_RANGE");
  }
  await assertCurrentWeatherLocation(client, tenantId, location);
  const attemptedAt = new Date().toISOString();
  const failureSummary = (reason || "Weather provider unavailable").slice(0, 1000);
  const failureHash = sha256({
    tenantId, locationId: location.id, locationRevision: location.locationRevision,
    latitude: location.latitude, longitude: location.longitude,
    status, attemptedAt, failureSummary
  });
  await client.query(
    `INSERT INTO weather_ingestion_runs(
       tenant_id, location_id, location_revision, latitude, longitude,
       provider_code, requested_product, status, attempt_count, idempotency_key,
       request_hash, started_at, completed_at, next_attempt_at,
       last_error_code, last_error_summary, created_by_membership_id
     )
     VALUES (
       $1,$2,$3,$4,$5,$6,'all','failed',$14,$7,$8,
       $9::timestamptz,$9::timestamptz,
       $9::timestamptz + make_interval(secs=>$13),
       $10,$11,$12
     )
     ON CONFLICT DO NOTHING`,
    [
      tenantId, location.id, location.locationRevision, location.latitude,
      location.longitude, PROVIDER,
      `open-meteo:failed:${location.locationRevision}:${attemptedAt}:${failureHash}`,
      failureHash, attemptedAt, status, failureSummary, membershipId, retryAfterSeconds, attemptCount
    ]
  );
  await client.query(
    `INSERT INTO weather_provider_status(
       tenant_id, location_id, provider_code, location_revision, latitude, longitude,
       state, last_attempt_at, last_success_at, consecutive_failures,
       next_attempt_at, last_error_code, last_error_summary, updated_at
     )
     VALUES (
       $1,$2,$3,$4,$5,$6,'unavailable',clock_timestamp(),NULL,1,
       clock_timestamp() + make_interval(secs=>$9),$7,$8,clock_timestamp()
     )
     ON CONFLICT (tenant_id, location_id, provider_code)
     DO UPDATE SET
       state=CASE
         WHEN weather_provider_status.last_success_at IS NULL
           OR weather_provider_status.location_revision <> EXCLUDED.location_revision
         THEN 'unavailable' ELSE 'degraded' END,
       last_success_at=CASE
         WHEN weather_provider_status.location_revision <> EXCLUDED.location_revision
         THEN NULL ELSE weather_provider_status.last_success_at END,
       location_revision=EXCLUDED.location_revision,
       latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude,
       last_attempt_at=clock_timestamp(),
       consecutive_failures=CASE
         WHEN weather_provider_status.location_revision <> EXCLUDED.location_revision
         THEN 1 ELSE weather_provider_status.consecutive_failures + 1 END,
       next_attempt_at=clock_timestamp() + make_interval(secs=>$9),
       last_error_code=EXCLUDED.last_error_code,
       last_error_summary=EXCLUDED.last_error_summary,
       updated_at=clock_timestamp()`,
    [
      tenantId, location.id, PROVIDER, location.locationRevision,
      location.latitude, location.longitude, status,
      failureSummary, retryAfterSeconds
    ]
  );
}

export async function readLastWeatherContext(
  client: PoolClient,
  tenantId: string,
  locationId: string,
  now = Date.now()
): Promise<WeatherContext | null> {
  const latest = await client.query<{
    provider_observed_at: Date | string;
    fetched_at: Date | string;
    provider_timezone: string;
    temperature_c: string | number | null;
    relative_humidity_pct: string | number | null;
    precipitation_mm: string | number | null;
    wind_speed_kmh: string | number | null;
    attribution: string;
  }>(
    `SELECT provider_observed_at, fetched_at, provider_timezone,
       temperature_c, relative_humidity_pct, precipitation_mm,
       wind_speed_kmh, attribution
     FROM weather_observation_snapshots
     WHERE tenant_id=$1 AND location_id=$2 AND provider_code=$3
       AND provider_product='current'
       AND location_revision = (
         SELECT location_revision FROM weather_locations
         WHERE tenant_id=$1 AND id=$2
       )
     ORDER BY provider_observed_at DESC, fetched_at DESC
     LIMIT 1`,
    [tenantId, locationId, PROVIDER]
  );
  const row = latest.rows[0];
  if (!row) return null;
  const fetchedAt = iso(row.fetched_at);
  if (now - Date.parse(fetchedAt) > MAX_STALE_AGE_MS) return null;

  const forecast = await client.query<{
    date: string;
    temperature_min_c: string | number | null;
    temperature_max_c: string | number | null;
    precipitation_mm: string | number | null;
    forecast_timezone: string;
  }>(
    `SELECT to_char(p.valid_from AT TIME ZONE r.forecast_timezone, 'YYYY-MM-DD') AS date,
       p.temperature_min_c, p.temperature_max_c, p.precipitation_mm,
       r.forecast_timezone
     FROM weather_forecast_runs r
     JOIN weather_forecast_periods p
       ON p.tenant_id=r.tenant_id AND p.forecast_run_id=r.id
     WHERE r.tenant_id=$1 AND r.location_id=$2 AND r.provider_code=$3
       AND r.location_revision = (
         SELECT location_revision FROM weather_locations
         WHERE tenant_id=$1 AND id=$2
       )
       AND p.valid_until > clock_timestamp()
       AND r.id = (
         SELECT latest_run.id FROM weather_forecast_runs latest_run
         WHERE latest_run.tenant_id=$1 AND latest_run.location_id=$2
           AND latest_run.provider_code=$3
           AND latest_run.location_revision = (
             SELECT location_revision FROM weather_locations
             WHERE tenant_id=$1 AND id=$2
           )
         ORDER BY latest_run.provider_run_at DESC, latest_run.id DESC
         LIMIT 1
       )
     ORDER BY p.valid_from
     LIMIT 3`,
    [tenantId, locationId, PROVIDER]
  );

  return {
    status: "stale",
    provider: PROVIDER,
    attribution: row.attribution || ATTRIBUTION,
    fetchedAt,
    timezone: row.provider_timezone,
    current: {
      observedAt: iso(row.provider_observed_at),
      temperatureC: row.temperature_c === null ? null : Number(row.temperature_c),
      relativeHumidityPct: row.relative_humidity_pct === null ? null : Number(row.relative_humidity_pct),
      precipitationMm: row.precipitation_mm === null ? null : Number(row.precipitation_mm),
      windSpeedKmh: row.wind_speed_kmh === null ? null : Number(row.wind_speed_kmh)
    },
    daily: forecast.rows.map(period => ({
      date: period.date,
      temperatureMinC: period.temperature_min_c === null ? null : Number(period.temperature_min_c),
      temperatureMaxC: period.temperature_max_c === null ? null : Number(period.temperature_max_c),
      precipitationSumMm: period.precipitation_mm === null ? null : Number(period.precipitation_mm)
    })),
    reason: "Penyedia cuaca belum dapat diperbarui; snapshot PostgreSQL terakhir ditampilkan sebagai data stale."
  };
}
