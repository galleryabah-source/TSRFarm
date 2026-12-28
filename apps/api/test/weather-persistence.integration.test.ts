import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  ensureWeatherLocation,
  persistWeatherContext,
  readLastWeatherContext,
  recordWeatherProviderFailure
} from "../src/integrations/weather/postgres.js";
import type { WeatherContext } from "../src/integrations/weather/open-meteo.js";

const runtimeUrl = process.env.DATABASE_URL_RUNTIME;
const adminUrl = process.env.DATABASE_URL;

test("weather PostgreSQL persistence is idempotent, tenant-scoped and bound to immutable coordinate revisions", {
  skip: !runtimeUrl || !adminUrl
}, async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const farmId = randomUUID();
  const issuer = "https://issuer.weather-persistence.test";
  const subject = `weather-persistence-${randomUUID()}`;
  const slug = `weather-${tenantId.replaceAll("-", "").slice(0, 20)}`;
  const adminPool = new Pool({ connectionString: adminUrl, max: 1, application_name: "tsrfarm-weather-persistence-admin-ci" });
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1, application_name: "tsrfarm-weather-persistence-runtime-ci" });
  let client: Awaited<ReturnType<Pool["connect"]>> | null = null;
  let fixtureCreated = false;

  const context = (fetchedAt: string, temperatureC: number): WeatherContext => ({
    status: "available",
    provider: "open-meteo",
    attribution: "Weather data by Open-Meteo (https://open-meteo.com/)",
    fetchedAt,
    timezone: "Asia/Jakarta",
    current: {
      observedAt: "2026-12-28T07:00",
      temperatureC,
      relativeHumidityPct: 81,
      precipitationMm: 0,
      windSpeedKmh: 4.2
    },
    daily: [
      { date: "2026-12-28", temperatureMinC: 23, temperatureMaxC: 30, precipitationSumMm: 1 },
      { date: "2026-12-29", temperatureMinC: 23, temperatureMaxC: 31, precipitationSumMm: 2 },
      { date: "2026-12-30", temperatureMinC: 24, temperatureMaxC: 30, precipitationSumMm: 0 }
    ],
    reason: null
  });

  try {
    await adminPool.query(
      "INSERT INTO tsrfarm.tenants(id,name,slug) VALUES ($1,$2,$3)",
      [tenantId, "Weather Persistence CI", slug]
    );
    fixtureCreated = true;
    await adminPool.query(
      "INSERT INTO tsrfarm.app_users(id,auth_issuer,auth_subject,email) VALUES ($1,$2,$3,$4)",
      [userId, issuer, subject, `${subject}@example.test`]
    );
    await adminPool.query(
      "INSERT INTO tsrfarm.tenant_memberships(id,tenant_id,user_id,role,status) VALUES ($1,$2,$3,'owner','active')",
      [membershipId, tenantId, userId]
    );
    await adminPool.query(
      "INSERT INTO tsrfarm.farms(id,tenant_id,name,latitude,longitude,timezone) VALUES ($1,$2,$3,-6.712345,107.112345,'Asia/Jakarta')",
      [farmId, tenantId, "Weather Persistence CI Farm"]
    );
    client = await runtimePool.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);

    const input = {
      tenantId, farmId, membershipId,
      latitude: -6.712345, longitude: 107.112345, timezone: "Asia/Jakarta"
    };
    const location = await ensureWeatherLocation(client, input);
    const repeatedLocation = await ensureWeatherLocation(client, input);
    assert.equal(repeatedLocation.id, location.id);
    assert.equal(repeatedLocation.locationRevision, 1);

    const first = context("2026-12-28T00:02:00.000Z", 27.5);
    await persistWeatherContext(client, tenantId, location, membershipId, first);
    await persistWeatherContext(client, tenantId, location, membershipId, first);

    const firstCounts = await client.query<{
      observations: number; runs: number; periods: number; ingestions: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM weather_observation_snapshots WHERE tenant_id=$1) AS observations,
         (SELECT count(*)::int FROM weather_forecast_runs WHERE tenant_id=$1) AS runs,
         (SELECT count(*)::int FROM weather_forecast_periods WHERE tenant_id=$1) AS periods,
         (SELECT count(*)::int FROM weather_ingestion_runs WHERE tenant_id=$1) AS ingestions`,
      [tenantId]
    );
    assert.deepEqual(firstCounts.rows[0], { observations: 1, runs: 1, periods: 3, ingestions: 1 });

    await recordWeatherProviderFailure(
      client, tenantId, location, membershipId, "provider_unavailable",
      "CI simulates a temporary provider outage", 180, 3
    );
    const failedAttempt = await client.query<{
      status: string; attempt_count: number; last_error_code: string | null;
      created_by_membership_id: string; next_attempt_at: Date | null;
    }>(
      `SELECT status,attempt_count,last_error_code,created_by_membership_id,next_attempt_at
       FROM weather_ingestion_runs
       WHERE tenant_id=$1 AND location_id=$2 AND status='failed'
       ORDER BY created_at DESC LIMIT 1`,
      [tenantId, location.id]
    );
    assert.equal(failedAttempt.rows[0]?.status, "failed");
    assert.equal(failedAttempt.rows[0]?.attempt_count, 3);
    assert.equal(failedAttempt.rows[0]?.last_error_code, "provider_unavailable");
    assert.equal(failedAttempt.rows[0]?.created_by_membership_id, membershipId);
    assert.ok(failedAttempt.rows[0]?.next_attempt_at);

    const stale = await readLastWeatherContext(
      client, tenantId, location.id, Date.parse("2026-12-28T00:05:00.000Z")
    );
    assert.equal(stale?.status, "stale");
    assert.equal(stale?.current?.temperatureC, 27.5);
    assert.equal(stale?.daily.length, 3);
    assert.equal(stale?.fetchedAt, first.fetchedAt);

    const movedLocation = await ensureWeatherLocation(client, {
      ...input, latitude: -6.722345, longitude: 107.122345
    });
    assert.equal(movedLocation.id, location.id);
    assert.equal(movedLocation.locationRevision, 2);
    assert.equal(await readLastWeatherContext(
      client, tenantId, movedLocation.id, Date.parse("2026-12-28T00:06:00.000Z")
    ), null, "old-coordinate evidence must not be presented for a new location revision");
    await assert.rejects(
      persistWeatherContext(
        client, tenantId, location, membershipId,
        context("2026-12-28T00:06:30.000Z", 26.9)
      ),
      /WEATHER_LOCATION_REVISION_SUPERSEDED/,
      "an in-flight response from the old coordinate revision must not be persisted"
    );
    await assert.rejects(
      recordWeatherProviderFailure(
        client, tenantId, location, membershipId, "provider_unavailable",
        "late failure from superseded coordinate revision"
      ),
      /WEATHER_LOCATION_REVISION_SUPERSEDED/,
      "a stale worker must not overwrite provider health for the current revision"
    );
    await recordWeatherProviderFailure(
      client, tenantId, movedLocation, membershipId, "provider_unavailable",
      "CI simulates provider outage after farm coordinates change"
    );
    const movedStatus = await client.query(
      `SELECT state,last_success_at,location_revision,next_attempt_at
       FROM weather_provider_status
       WHERE tenant_id=$1 AND location_id=$2 AND provider_code='open-meteo'`,
      [tenantId, location.id]
    );
    assert.equal(movedStatus.rows[0]?.state, "unavailable");
    assert.equal(movedStatus.rows[0]?.last_success_at, null);
    assert.equal(Number(movedStatus.rows[0]?.location_revision), 2);
    assert.ok(movedStatus.rows[0]?.next_attempt_at);

    const second = context("2026-12-28T00:07:00.000Z", 28.1);
    await persistWeatherContext(client, tenantId, movedLocation, membershipId, second);
    await recordWeatherProviderFailure(
      client, tenantId, movedLocation, membershipId, "provider_unavailable",
      "CI simulates an outage after the coordinate revision"
    );
    const secondStale = await readLastWeatherContext(
      client, tenantId, movedLocation.id, Date.parse("2026-12-28T00:08:00.000Z")
    );
    assert.equal(secondStale?.status, "stale");
    assert.equal(secondStale?.current?.temperatureC, 28.1);

    const provenance = await client.query(
      `SELECT location_revision, latitude, longitude
       FROM weather_observation_snapshots
       WHERE tenant_id=$1 AND location_id=$2
       ORDER BY location_revision`,
      [tenantId, location.id]
    );
    assert.deepEqual(provenance.rows.map(row => ({
      revision: Number(row.location_revision),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude)
    })), [
      { revision: 1, latitude: -6.712345, longitude: 107.112345 },
      { revision: 2, latitude: -6.722345, longitude: 107.122345 }
    ]);

    await client.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
    assert.equal(await readLastWeatherContext(
      client, tenantId, location.id, Date.parse("2026-12-28T00:08:00.000Z")
    ), null, "foreign tenant context must not read weather evidence");
    await client.query("ROLLBACK");
  } finally {
    if (client) {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    if (fixtureCreated) {
      // Tenant bootstrap writes a canonical sync change; remove that dependent
      // row explicitly before deleting the disposable tenant fixture.
      await adminPool.query("DELETE FROM tsrfarm.sync_changes WHERE tenant_id=$1", [tenantId]);
      await adminPool.query("DELETE FROM tsrfarm.farms WHERE tenant_id=$1", [tenantId]);
      await adminPool.query("DELETE FROM tsrfarm.tenant_memberships WHERE tenant_id=$1", [tenantId]);
      await adminPool.query("DELETE FROM tsrfarm.app_users WHERE id=$1", [userId]);
      await adminPool.query("DELETE FROM tsrfarm.tenants WHERE id=$1", [tenantId]);
    }
    await runtimePool.end();
    await adminPool.end();
  }
});
