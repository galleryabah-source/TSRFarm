import test from "node:test";
import assert from "node:assert/strict";
import { getWeatherContext } from "../src/integrations/weather/open-meteo.js";

test("weather context fails closed when farm coordinates are missing", async () => {
  const result = await getWeatherContext(null, null);
  assert.equal(result.status, "location_unavailable");
  assert.equal(result.current, null);
  assert.deepEqual(result.daily, []);
});

test("weather context normalizes provider observations and a bounded forecast", async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.open-meteo.com");
    assert.equal(url.searchParams.get("forecast_days"), "3");
    return new Response(JSON.stringify({
      timezone: "Asia/Jakarta",
      current: {
        time: "2026-12-23T14:00",
        temperature_2m: 29.4,
        relative_humidity_2m: 78,
        precipitation: 0.2,
        wind_speed_10m: 8.1
      },
      daily: {
        time: ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"],
        temperature_2m_min: [23, 22, 23, 24],
        temperature_2m_max: [30, 29, 31, 32],
        precipitation_sum: [2.1, 4.2, 0, 1]
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await getWeatherContext(-6.8123, 107.1456, "Asia/Jakarta", fetcher);
  assert.equal(result.status, "available");
  assert.equal(result.provider, "open-meteo");
  assert.equal(result.timezone, "Asia/Jakarta");
  assert.equal(result.current?.temperatureC, 29.4);
  assert.equal(result.current?.relativeHumidityPct, 78);
  assert.equal(result.daily.length, 3);
  assert.equal(result.daily[1]?.precipitationSumMm, 4.2);
  assert.match(result.attribution, /open-meteo.com/);
});

test("weather context reports provider failures without fabricating measurements", async () => {
  const fetcher: typeof fetch = async () => new Response("unavailable", { status: 503 });
  const result = await getWeatherContext(1.2345, 101.2345, "Asia/Jakarta", fetcher);
  assert.equal(result.status, "provider_unavailable");
  assert.equal(result.current, null);
  assert.deepEqual(result.daily, []);
});

test("weather context serves the last successful snapshot as stale during a provider outage", async () => {
  const firstFetchAt = Date.parse("2026-12-28T00:00:00.000Z");
  const fetchSuccess: typeof fetch = async () => new Response(JSON.stringify({
    timezone: "Asia/Jakarta",
    current: {
      time: "2026-12-28T07:00",
      temperature_2m: 27.5,
      relative_humidity_2m: 81,
      precipitation: 0,
      wind_speed_10m: 4.2
    },
    daily: {
      time: ["2026-12-28", "2026-12-29", "2026-12-30"],
      temperature_2m_min: [23, 23, 24],
      temperature_2m_max: [30, 31, 30],
      precipitation_sum: [1, 2, 0]
    }
  }), { status: 200, headers: { "content-type": "application/json" } });
  const initial = await getWeatherContext(
    -6.712345, 107.112345, "Asia/Jakarta", fetchSuccess,
    { now: () => firstFetchAt }
  );
  assert.equal(initial.status, "available");
  assert.equal(initial.current?.temperatureC, 27.5);

  const fetchFailure: typeof fetch = async () => new Response("provider unavailable", { status: 503 });
  const stale = await getWeatherContext(
    -6.712345, 107.112345, "Asia/Jakarta", fetchFailure,
    { forceRefresh: true, now: () => firstFetchAt + 11 * 60 * 1000 }
  );
  assert.equal(stale.status, "stale");
  assert.equal(stale.current?.temperatureC, 27.5);
  assert.equal(stale.fetchedAt, initial.fetchedAt);
  assert.match(stale.reason ?? "", /data terakhir/i);

  const expired = await getWeatherContext(
    -6.712345, 107.112345, "Asia/Jakarta", fetchFailure,
    { forceRefresh: true, now: () => firstFetchAt + 25 * 60 * 60 * 1000 }
  );
  assert.equal(expired.status, "provider_unavailable");
  assert.equal(expired.current, null);
});

test("weather context rejects malformed provider payloads", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ current: {}, daily: {} }), { status: 200 });
  const result = await getWeatherContext(2.3456, 102.3456, "Asia/Jakarta", fetcher);
  assert.equal(result.status, "invalid_response");
  assert.equal(result.current, null);
});

test("weather context rejects out-of-range provider measurements instead of normalizing them", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    timezone: "Asia/Jakarta",
    current: {
      time: "2026-12-28T07:00",
      temperature_2m: 28,
      relative_humidity_2m: 145,
      precipitation: 0,
      wind_speed_10m: 4
    },
    daily: {
      time: ["2026-12-28"],
      temperature_2m_min: [23],
      temperature_2m_max: [30],
      precipitation_sum: [1]
    }
  }), { status: 200, headers: { "content-type": "application/json" } });

  const result = await getWeatherContext(
    -7.123456, 108.123456, "Asia/Jakarta", fetcher,
    { forceRefresh: true, now: () => Date.parse("2026-12-28T00:00:00.000Z") }
  );
  assert.equal(result.status, "invalid_response");
  assert.equal(result.current, null);
  assert.deepEqual(result.daily, []);
});

test("weather context rejects invalid observation dates and misaligned forecast arrays", async () => {
  const invalidObservation: typeof fetch = async () => new Response(JSON.stringify({
    timezone: "Asia/Jakarta",
    current: { time: "2026-02-30T07:00", temperature_2m: 28 },
    daily: {
      time: ["2026-02-28"],
      temperature_2m_min: [23],
      temperature_2m_max: [30],
      precipitation_sum: [1]
    }
  }), { status: 200 });
  const invalidDate = await getWeatherContext(
    -7.223456, 108.223456, "Asia/Jakarta", invalidObservation,
    { forceRefresh: true, now: () => Date.parse("2026-12-28T00:00:00.000Z") }
  );
  assert.equal(invalidDate.status, "invalid_response");

  const misalignedForecast: typeof fetch = async () => new Response(JSON.stringify({
    timezone: "Asia/Jakarta",
    current: { time: "2026-12-28T07:00", temperature_2m: 28 },
    daily: {
      time: ["2026-12-28", "2026-12-29"],
      temperature_2m_min: [23],
      temperature_2m_max: [30, 31],
      precipitation_sum: [1, 2]
    }
  }), { status: 200 });
  const misaligned = await getWeatherContext(
    -7.323456, 108.323456, "Asia/Jakarta", misalignedForecast,
    { forceRefresh: true, now: () => Date.parse("2026-12-28T00:00:00.000Z") }
  );
  assert.equal(misaligned.status, "invalid_response");
});

test("weather cache does not alias distinct farm coordinates within the same four-decimal cell", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (input) => {
    calls += 1;
    const url = new URL(String(input));
    const temperature = Number(url.searchParams.get("latitude")) > -6.81232 ? 28 : 31;
    return new Response(JSON.stringify({
      timezone: "Asia/Jakarta",
      current: {
        time: "2026-12-28T07:00",
        temperature_2m: temperature,
        relative_humidity_2m: 75,
        precipitation: 0,
        wind_speed_10m: 3
      },
      daily: {
        time: ["2026-12-28"],
        temperature_2m_min: [22],
        temperature_2m_max: [30],
        precipitation_sum: [0]
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const first = await getWeatherContext(-6.81231, 107.14561, "Asia/Jakarta", fetcher);
  const second = await getWeatherContext(-6.81234, 107.14564, "Asia/Jakarta", fetcher);

  assert.equal(first.status, "available");
  assert.equal(second.status, "available");
  assert.equal(first.current?.temperatureC, 28);
  assert.equal(second.current?.temperatureC, 31);
  assert.equal(calls, 2);
});
