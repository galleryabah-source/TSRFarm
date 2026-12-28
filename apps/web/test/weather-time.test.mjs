import test from "node:test";
import assert from "node:assert/strict";
import { formatWeatherTimestamp } from "../src/lib/weather-time.mjs";

const instant = "2026-12-28T00:00:00.000Z";

test("weather timestamp uses the farm IANA timezone", () => {
  const actual = formatWeatherTimestamp(instant, "Asia/Makassar");
  const expected = new Intl.DateTimeFormat("id-ID", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: "Asia/Makassar"
  }).format(new Date(instant));

  assert.equal(actual, expected);
  assert.notEqual(actual, formatWeatherTimestamp(instant, "Asia/Jakarta"));
});

test("weather timestamp safely falls back to UTC for an invalid farm timezone", () => {
  const actual = formatWeatherTimestamp(instant, "Not/A_Real_Zone");
  const expected = new Intl.DateTimeFormat("id-ID", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: "UTC"
  }).format(new Date(instant));

  assert.equal(actual, expected);
});

test("weather timestamp rejects absent and invalid instants", () => {
  assert.equal(formatWeatherTimestamp(null, "Asia/Jakarta"), null);
  assert.equal(formatWeatherTimestamp("", "Asia/Jakarta"), null);
  assert.equal(formatWeatherTimestamp("not-a-date", "Asia/Jakarta"), null);
});
