import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

test("weather worker leaves an in-flight lease for CIME recovery on graceful shutdown", async () => {
  const worker = await readFile(
    join(root, "..", "src", "workers", "weather-ingestion.ts"),
    "utf8"
  );

  const providerFetch = worker.indexOf("const weather = await getWeatherContext(");
  const shutdownBeforePersistence = worker.indexOf(
    "if (stopping) {\n      await client.query(\"ROLLBACK\")",
    providerFetch
  );
  const persistence = worker.indexOf("await persistWeatherContext(", providerFetch);
  const commit = worker.indexOf('await client.query("COMMIT")', providerFetch);
  const shutdownBeforeAck = worker.indexOf(
    "if (stopping) return;",
    commit
  );
  const acknowledgement = worker.indexOf(
    "tsrfarm.cime_ack_weather_location",
    commit
  );
  const shutdownCatch = worker.indexOf(
    "event: \"weather_ingestion_interrupted_for_shutdown\"",
    commit
  );

  assert.ok(providerFetch >= 0, "worker must fetch provider evidence");
  assert.ok(shutdownBeforePersistence > providerFetch,
    "shutdown after provider I/O must rollback before persistence");
  assert.ok(persistence > shutdownBeforePersistence,
    "persistence must occur only after the shutdown guard");
  assert.ok(commit > persistence, "evidence persistence must commit before queue acknowledgement");
  assert.ok(shutdownBeforeAck > commit,
    "shutdown during commit must be checked before acknowledgement");
  assert.ok(acknowledgement > shutdownBeforeAck,
    "queue acknowledgement must follow the post-commit shutdown guard");
  assert.ok(shutdownCatch > commit,
    "shutdown errors must not be recorded as retryable provider failures");
});
