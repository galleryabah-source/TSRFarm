export type WeatherContext = {
  status: "available" | "stale" | "location_unavailable" | "provider_unavailable" | "invalid_response";
  provider: "open-meteo";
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
  daily: Array<{
    date: string;
    temperatureMinC: number | null;
    temperatureMaxC: number | null;
    precipitationSumMm: number | null;
  }>;
  reason: string | null;
};

type OpenMeteoResponse = {
  timezone?: unknown;
  current?: {
    time?: unknown;
    temperature_2m?: unknown;
    relative_humidity_2m?: unknown;
    precipitation?: unknown;
    wind_speed_10m?: unknown;
  };
  daily?: {
    time?: unknown;
    temperature_2m_min?: unknown;
    temperature_2m_max?: unknown;
    precipitation_sum?: unknown;
  };
};

const ATTRIBUTION = "Weather data by Open-Meteo (https://open-meteo.com/)";
// Revalidate every ten minutes; retain a last-known provider snapshot for at most one day.
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_STALE_AGE_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, { expiresAt: number; fetchedAtMs: number; value: WeatherContext }>();

export type WeatherFetchOptions = {
  forceRefresh?: boolean;
  now?: () => number;
};

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function validOptionalNumber(
  value: unknown,
  predicate: (number: number) => boolean
): boolean {
  return value === undefined || value === null ||
    (typeof value === "number" && Number.isFinite(value) && predicate(value));
}

function validProviderDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

function validProviderDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  if (!match) return false;
  return validProviderDate(`${match[1]}-${match[2]}-${match[3]}`);
}

function unavailable(
  status: WeatherContext["status"],
  reason: string
): WeatherContext {
  return {
    status,
    provider: "open-meteo",
    attribution: ATTRIBUTION,
    fetchedAt: null,
    timezone: null,
    current: null,
    daily: [],
    reason
  };
}

function staleOrUnavailable(
  cacheKey: string,
  now: number,
  unavailableStatus: "provider_unavailable" | "invalid_response",
  reason: string
): WeatherContext {
  const cached = cache.get(cacheKey);
  if (cached && now - cached.fetchedAtMs <= MAX_STALE_AGE_MS) {
    return { ...cached.value, status: "stale", reason };
  }
  return unavailable(unavailableStatus, reason);
}

export async function getWeatherContext(
  latitude: number | null,
  longitude: number | null,
  timezone?: string | null,
  fetcher: typeof fetch = fetch,
  options: WeatherFetchOptions = {}
): Promise<WeatherContext> {
  if (latitude === null || longitude === null ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return unavailable("location_unavailable", "Koordinat lokasi kebun belum tersedia atau tidak valid.");
  }

  // Keep full coordinate precision: rounding can reuse a previous farm point's cache
  // after a small but legitimate location edit and misattribute weather evidence.
  const cacheKey = `${latitude}:${longitude}:${timezone ?? "auto"}`;
  const now = (options.now ?? Date.now)();
  const cached = cache.get(cacheKey);
  if (!options.forceRefresh && cached && cached.expiresAt > now) return cached.value;

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current: "temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m",
    daily: "temperature_2m_min,temperature_2m_max,precipitation_sum",
    forecast_days: "3",
    timezone: timezone || "auto"
  }).toString();

  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4500)
    });
  } catch {
    return staleOrUnavailable(cacheKey, now, "provider_unavailable",
      "Layanan cuaca tidak dapat dihubungi; data terakhir ditampilkan jika masih dalam batas kesegaran.");
  }
  if (!response.ok) {
    return staleOrUnavailable(cacheKey, now, "provider_unavailable",
      "Penyedia cuaca gagal merespons; data terakhir ditampilkan jika masih dalam batas kesegaran.");
  }

  let payload: OpenMeteoResponse;
  try {
    payload = await response.json() as OpenMeteoResponse;
  } catch {
    return staleOrUnavailable(cacheKey, now, "invalid_response",
      "Format data cuaca tidak dapat dibaca; data terakhir ditampilkan jika masih dalam batas kesegaran.");
  }

  const currentTime = payload.current?.time;
  const dates = Array.isArray(payload.daily?.time) ? payload.daily.time : [];
  const minimums = Array.isArray(payload.daily?.temperature_2m_min) ? payload.daily.temperature_2m_min : [];
  const maximums = Array.isArray(payload.daily?.temperature_2m_max) ? payload.daily.temperature_2m_max : [];
  const rainfall = Array.isArray(payload.daily?.precipitation_sum) ? payload.daily.precipitation_sum : [];
  const dailyArraysAligned = dates.length > 0 && dates.length <= 32 &&
    minimums.length === dates.length &&
    maximums.length === dates.length &&
    rainfall.length === dates.length;
  const currentValuesValid =
    validOptionalNumber(payload.current?.temperature_2m, value => value >= -100 && value <= 70) &&
    validOptionalNumber(payload.current?.relative_humidity_2m, value => value >= 0 && value <= 100) &&
    validOptionalNumber(payload.current?.precipitation, value => value >= 0 && value <= 10000) &&
    validOptionalNumber(payload.current?.wind_speed_10m, value => value >= 0 && value <= 500);
  const dailyValuesValid = dates.every((date, index) =>
    validProviderDate(date) &&
    validOptionalNumber(minimums[index], value => value >= -100 && value <= 70) &&
    validOptionalNumber(maximums[index], value => value >= -100 && value <= 70) &&
    validOptionalNumber(rainfall[index], value => value >= 0 && value <= 10000) &&
    (minimums[index] == null || maximums[index] == null ||
      (typeof minimums[index] === "number" && typeof maximums[index] === "number" &&
       minimums[index] <= maximums[index]))
  );
  if (!validProviderDateTime(currentTime) || !dailyArraysAligned ||
      !currentValuesValid || !dailyValuesValid) {
    return staleOrUnavailable(cacheKey, now, "invalid_response",
      "Data cuaca penyedia tidak lengkap atau berada di luar batas validasi; data terakhir ditampilkan jika masih dalam batas kesegaran.");
  }

  const result: WeatherContext = {
    status: "available",
    provider: "open-meteo",
    attribution: ATTRIBUTION,
    fetchedAt: new Date(now).toISOString(),
    timezone: typeof payload.timezone === "string" ? payload.timezone : timezone ?? null,
    current: {
      observedAt: currentTime,
      temperatureC: numeric(payload.current?.temperature_2m),
      relativeHumidityPct: numeric(payload.current?.relative_humidity_2m),
      precipitationMm: numeric(payload.current?.precipitation),
      windSpeedKmh: numeric(payload.current?.wind_speed_10m)
    },
    daily: dates.slice(0, 3).flatMap((date, index) =>
      typeof date === "string" ? [{
        date,
        temperatureMinC: numeric(minimums[index]),
        temperatureMaxC: numeric(maximums[index]),
        precipitationSumMm: numeric(rainfall[index])
      }] : []
    ),
    reason: null
  };
  cache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, fetchedAtMs: now, value: result });
  if (cache.size > 500) {
    for (const [key, entry] of cache) {
      if (now - entry.fetchedAtMs > MAX_STALE_AGE_MS) cache.delete(key);
    }
    // Bound process memory even when many locations remain within the stale window.
    while (cache.size > 500) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  return result;
}
