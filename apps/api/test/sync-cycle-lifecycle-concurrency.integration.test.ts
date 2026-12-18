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

test("offline observation shared lock serializes cycle closure", {
  skip: !databaseUrl
}, async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const plotId = "10000000-0000-4000-8000-000000000033";
  const cycleId = randomUUID();
  const closerName = `tsrfarm-cycle-closer-${randomUUID()}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const sync = await pool.connect();
  const closer = await pool.connect();
  const observer = await pool.connect();

  try {
    const inserted = await pool.query(
      `INSERT INTO tsrfarm.planting_cycles
        (id,tenant_id,plot_id,crop_id,name,status)
       SELECT $1,$2,$3,id,'CI lifecycle lock test','active'
       FROM tsrfarm.crops WHERE code='rice' AND is_active=true
       RETURNING id`,
      [cycleId, tenantId, plotId]
    );
    assert.equal(inserted.rowCount, 1, "CI tenant plot and active rice crop fixtures must exist");

    // Mirrors the sync handler: the lock remains held by its enclosing transaction
    // while observation and metric writes are performed.
    await sync.query("BEGIN");
    const active = await sync.query(
      "SELECT id,crop_id,status FROM tsrfarm.planting_cycles WHERE id=$1 AND tenant_id=$2 FOR SHARE",
      [cycleId, tenantId]
    );
    assert.equal(active.rows[0]?.status, "active");

    await closer.query("SELECT set_config('application_name',$1,false)", [closerName]);
    await closer.query("BEGIN");
    const closeTransition = closer.query(
      "UPDATE tsrfarm.planting_cycles SET status='harvested',closed_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2",
      [cycleId, tenantId]
    );
    await waitForLock(observer, closerName);

    // The cycle cannot close while the accepted offline operation still owns FOR SHARE.
    const stillActive = await observer.query(
      "SELECT status FROM tsrfarm.planting_cycles WHERE id=$1 AND tenant_id=$2",
      [cycleId, tenantId]
    );
    assert.equal(stillActive.rows[0]?.status, "active");

    await sync.query("COMMIT");
    await closeTransition;
    await closer.query("COMMIT");

    const closed = await pool.query(
      "SELECT status,closed_at FROM tsrfarm.planting_cycles WHERE id=$1 AND tenant_id=$2",
      [cycleId, tenantId]
    );
    assert.equal(closed.rows[0]?.status, "harvested");
    assert.ok(closed.rows[0]?.closed_at);
  } finally {
    await sync.query("ROLLBACK").catch(() => undefined);
    await closer.query("ROLLBACK").catch(() => undefined);
    await pool.query(
      "DELETE FROM tsrfarm.planting_cycles WHERE id=$1 AND tenant_id=$2",
      [cycleId, tenantId]
    ).catch(() => undefined);
    sync.release();
    closer.release();
    observer.release();
    await pool.end();
  }
});
