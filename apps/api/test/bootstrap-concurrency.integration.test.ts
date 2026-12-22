import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";

const databaseUrl = process.env.DATABASE_URL;

async function waitForLock(observer: PoolClient, applicationName: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock' LIMIT 1",
      [applicationName]
    );
    if (result.rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for PostgreSQL lock: ${applicationName}`);
}

test("bootstrap write-fence preserves writes on either side of the snapshot watermark", {
  skip: !databaseUrl
}, async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const farmId = randomUUID();
  const beforeBootstrapSessionId = randomUUID();
  const afterBootstrapSessionId = randomUUID();
  const writerBeforeName = "CI writer committed before bootstrap";
  const writerAfterName = "CI writer committed after bootstrap";
  const bootstrapApp = `tsrfarm-bootstrap-${randomUUID()}`;
  const writerApp = `tsrfarm-writer-${randomUUID()}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const writer = await pool.connect();
  const bootstrap = await pool.connect();
  const observer = await pool.connect();
  const createdSessions: string[] = [];

  async function captureSnapshot(client: PoolClient, sessionId: string): Promise<string> {
    await client.query(
      "INSERT INTO tsrfarm.sync_bootstrap_sessions(id,tenant_id,cursor_watermark) VALUES($1,$2,(SELECT COALESCE(MAX(change_cursor),0) FROM tsrfarm.sync_changes WHERE tenant_id=$2))",
      [sessionId, tenantId]
    );
    createdSessions.push(sessionId);
    const watermark = await client.query(
      "SELECT cursor_watermark::text AS value FROM tsrfarm.sync_bootstrap_sessions WHERE id=$1",
      [sessionId]
    );
    await client.query(
      `INSERT INTO tsrfarm.sync_bootstrap_items(session_id,tenant_id,entity_type,entity_id,payload)
       SELECT $1,$2,'farm',id,to_jsonb(src) FROM tsrfarm.farms src
       WHERE tenant_id=$2 AND id=$3`,
      [sessionId, tenantId, farmId]
    );
    return watermark.rows[0].value as string;
  }

  try {
    const expectedFenceTables = [
      "farms", "plots", "planting_cycles",
      "planting_cycle_events", "observations", "observation_metrics"
    ];
    const triggerCatalog = await pool.query(
      `SELECT c.relname AS table_name, t.tgname AS trigger_name,
              pg_get_triggerdef(t.oid) AS definition
       FROM pg_trigger t
       JOIN pg_class c ON c.oid=t.tgrelid
       JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='tsrfarm' AND NOT t.tgisinternal
         AND t.tgname IN (
           'trg_sync_farms','trg_sync_plots','trg_sync_planting_cycles',
           'trg_sync_planting_cycle_events','trg_sync_observations',
           'trg_sync_observation_metrics'
         )
       ORDER BY c.relname`
    );
    assert.deepEqual(
      triggerCatalog.rows.map(row => row.table_name).sort(),
      [...expectedFenceTables].sort(),
      "all six bootstrap source tables must have a sync change-feed trigger"
    );
    const syncLockFunctions = await pool.query<{ name: string; definition: string }>(
      `SELECT p.proname AS name, pg_get_functiondef(p.oid) AS definition
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='tsrfarm'
         AND p.proname IN ('record_sync_change','record_observation_metric_sync_change')
       ORDER BY p.proname`
    );
    assert.equal(syncLockFunctions.rows.length, 2);
    for (const fn of syncLockFunctions.rows) {
      assert.match(fn.definition, /pg_advisory_xact_lock/);
      assert.doesNotMatch(fn.definition, /FOR UPDATE/i);
    }

    for (const row of triggerCatalog.rows) {
      assert.match(row.definition, /AFTER INSERT/, `${row.table_name} must emit changes on insert`);
      assert.match(
        row.definition,
        row.table_name === "observation_metrics"
          ? /record_observation_metric_sync_change/
          : /record_sync_change/,
        `${row.table_name} must invoke the tenant-serialized change-feed trigger function`
      );
      if (["farms", "plots", "planting_cycles"].includes(row.table_name)) {
        assert.match(row.definition, /UPDATE/, `${row.table_name} updates must participate in the write fence`);
      }
    }

    await pool.query(
      "INSERT INTO tsrfarm.farms(id,tenant_id,name) VALUES($1,$2,'CI bootstrap baseline')",
      [farmId, tenantId]
    );

    // Case A: a writer owns the tenant fence first. Bootstrap must wait and
    // include that committed write in both its snapshot and watermark.
    await writer.query("SELECT set_config('application_name',$1,false)", [writerApp]);
    await writer.query("BEGIN");
    await writer.query(
      "UPDATE tsrfarm.farms SET name=$1 WHERE id=$2 AND tenant_id=$3",
      [writerBeforeName, farmId, tenantId]
    );

    await bootstrap.query("SELECT set_config('application_name',$1,false)", [bootstrapApp]);
    const bootstrapAfterWriter = (async () => {
      await bootstrap.query("BEGIN");
      await bootstrap.query(
        "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text,0))",
        [tenantId]
      );
      return captureSnapshot(bootstrap, beforeBootstrapSessionId);
    })();
    await waitForLock(observer, bootstrapApp);
    await writer.query("COMMIT");
    const watermarkAfterWriter = await bootstrapAfterWriter;
    await bootstrap.query("COMMIT");

    const firstSnapshot = await pool.query(
      "SELECT payload->>'name' AS name FROM tsrfarm.sync_bootstrap_items WHERE session_id=$1 AND entity_id=$2",
      [beforeBootstrapSessionId, farmId]
    );
    assert.equal(firstSnapshot.rows[0]?.name, writerBeforeName);
    const firstChange = await pool.query(
      "SELECT MAX(change_cursor)::text AS cursor FROM tsrfarm.sync_changes WHERE tenant_id=$1 AND entity_id=$2",
      [tenantId, farmId]
    );
    assert.ok(BigInt(watermarkAfterWriter) >= BigInt(firstChange.rows[0].cursor));

    // Case B: bootstrap owns the tenant fence first. The later writer must
    // wait; its cursor must be greater than the captured watermark and its
    // updated payload must therefore be available through the delta feed.
    await bootstrap.query("SELECT set_config('application_name',$1,false)", [bootstrapApp]);
    await bootstrap.query("BEGIN");
    await bootstrap.query(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text,0))",
      [tenantId]
    );
    const watermarkBeforeWriter = await captureSnapshot(bootstrap, afterBootstrapSessionId);

    await writer.query("SELECT set_config('application_name',$1,false)", [writerApp]);
    await writer.query("BEGIN");
    const writerAfterBootstrap = writer.query(
      "UPDATE tsrfarm.farms SET name=$1 WHERE id=$2 AND tenant_id=$3",
      [writerAfterName, farmId, tenantId]
    );
    await waitForLock(observer, writerApp);
    await bootstrap.query("COMMIT");
    await writerAfterBootstrap;
    await writer.query("COMMIT");

    const secondSnapshot = await pool.query(
      "SELECT payload->>'name' AS name FROM tsrfarm.sync_bootstrap_items WHERE session_id=$1 AND entity_id=$2",
      [afterBootstrapSessionId, farmId]
    );
    assert.equal(secondSnapshot.rows[0]?.name, writerBeforeName);

    const laterChange = await pool.query(
      `SELECT change_cursor::text AS cursor,payload->>'name' AS name
       FROM tsrfarm.sync_changes
       WHERE tenant_id=$1 AND entity_id=$2 AND change_cursor>$3::bigint
       ORDER BY change_cursor DESC LIMIT 1`,
      [tenantId, farmId, watermarkBeforeWriter]
    );
    assert.equal(laterChange.rows[0]?.name, writerAfterName);
    assert.ok(BigInt(laterChange.rows[0].cursor) > BigInt(watermarkBeforeWriter));
  } finally {
    await writer.query("ROLLBACK").catch(() => undefined);
    await bootstrap.query("ROLLBACK").catch(() => undefined);
    if (createdSessions.length) {
      await pool.query(
        "DELETE FROM tsrfarm.sync_bootstrap_sessions WHERE id=ANY($1::uuid[])",
        [createdSessions]
      ).catch(() => undefined);
    }
    await pool.query(
      "DELETE FROM tsrfarm.sync_changes WHERE tenant_id=$1 AND entity_id=$2",
      [tenantId, farmId]
    ).catch(() => undefined);
    await pool.query(
      "DELETE FROM tsrfarm.farms WHERE id=$1 AND tenant_id=$2",
      [farmId, tenantId]
    ).catch(() => undefined);
    writer.release();
    bootstrap.release();
    observer.release();
    await pool.end();
  }
});
