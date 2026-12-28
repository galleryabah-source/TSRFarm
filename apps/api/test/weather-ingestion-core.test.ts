import assert from "node:assert/strict";
import test from "node:test";
import { runWeatherIngestionBatch } from "../src/workers/weather-ingestion-core.js";

test("weather CIME batch rejects unbounded worker settings before claiming a lease", async () => {
  const invalid = [
    { batchSize: 0, leaseSeconds: 120, refreshSeconds: 600 },
    { batchSize: 21, leaseSeconds: 120, refreshSeconds: 600 },
    { batchSize: 1, leaseSeconds: 29, refreshSeconds: 600 },
    { batchSize: 1, leaseSeconds: 901, refreshSeconds: 600 },
    { batchSize: 1, leaseSeconds: 120, refreshSeconds: 59 },
    { batchSize: 1, leaseSeconds: 120, refreshSeconds: 86401 }
  ];

  for (const options of invalid) {
    await assert.rejects(
      runWeatherIngestionBatch({} as never, options),
      /WEATHER_WORKER_OPTIONS_OUT_OF_RANGE/
    );
  }
});

test("weather CIME batch validates integer bounds, not numeric strings", async () => {
  await assert.rejects(
    runWeatherIngestionBatch({} as never, {
      batchSize: Number("1.5"),
      leaseSeconds: 120,
      refreshSeconds: 600
    }),
    /WEATHER_WORKER_OPTIONS_OUT_OF_RANGE/
  );
});
