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

test("weather context rejects malformed provider payloads", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ current: {}, daily: {} }), { status: 200 });
  const result = await getWeatherContext(2.3456, 102.3456, "Asia/Jakarta", fetcher);
  assert.equal(result.status, "invalid_response");
  assert.equal(result.current, null);
});
