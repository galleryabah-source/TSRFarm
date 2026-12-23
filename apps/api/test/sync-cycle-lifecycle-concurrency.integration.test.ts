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
  const clientMutationId = randomUUID();
  let observationId: string | undefined;
  const closerName = `tsrfarm-cycle-closer-${randomUUID()}`;
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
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

    // Persist the accepted observation in the same transaction that owns FOR SHARE.
    await sync.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    await sync.query("SELECT set_config('app.auth_subject',$1,true)", ["ci|alpha-owner"]);
    const actor = await sync.query(
      "SELECT id FROM tsrfarm.app_users WHERE auth_issuer=$1 AND auth_subject=$2 AND status='active'",
      ["https://issuer-one.example.test", "ci|alpha-owner"]
    );
    assert.equal(actor.rowCount, 1, "CI alpha owner identity fixture must exist");
    const insertedObservation = await sync.query(
      `INSERT INTO tsrfarm.observations
        (tenant_id,planting_cycle_id,crop_id,growth_stage_id,observed_at,source,summary,observer_id,client_mutation_id,request_hash)
       VALUES ($1,$2,$3,NULL,now(),'manual','Accepted while cycle lock is held',$4,$5,$6)
       RETURNING id`,
      [tenantId, cycleId, active.rows[0].crop_id, actor.rows[0].id, clientMutationId, "a".repeat(64)]
    );
    observationId = insertedObservation.rows[0].id as string;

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

    const persisted = await pool.query(
      "SELECT id,planting_cycle_id FROM tsrfarm.observations WHERE tenant_id=$1 AND id=$2",
      [tenantId, observationId]
    );
    assert.equal(persisted.rowCount, 1, "accepted observation must commit before cycle closure");
    assert.equal(persisted.rows[0]?.planting_cycle_id, cycleId);

    // A subsequent sync attempt sees the closed state and must not create another observation.
    await sync.query("BEGIN");
    const afterClosure = await sync.query(
      "SELECT id,status FROM tsrfarm.planting_cycles WHERE id=$1 AND tenant_id=$2 FOR SHARE",
      [cycleId, tenantId]
    );
    assert.equal(afterClosure.rows[0]?.status, "harvested");
    await sync.query("ROLLBACK");
  } finally {
    await sync.query("ROLLBACK").catch(() => undefined);
    await closer.query("ROLLBACK").catch(() => undefined);
    if (observationId) {
      await pool.query(
        "DELETE FROM tsrfarm.observations WHERE tenant_id=$1 AND id=$2",
        [tenantId, observationId]
      ).catch(() => undefined);
    }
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
