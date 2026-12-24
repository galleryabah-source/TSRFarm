import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, roleCan } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type AnalyticsQuery = { from?: string; to?: string; bucket?: "day" | "week" | "month" };
const uuid = { type: "string", format: "uuid" };
const paramsSchema = {
  type: "object", required: ["tenantId"], additionalProperties: false,
  properties: { tenantId: uuid }
};
const querySchema = {
  type: "object", additionalProperties: false,
  properties: {
    from: { type: "string", format: "date-time" },
    to: { type: "string", format: "date-time" },
    bucket: { type: "string", enum: ["day", "week", "month"] }
  }
};
const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 90;
const metricVersion = "1.0.0";

function resolvePeriod(query: AnalyticsQuery) {
  const now = Date.now();
  const to = query.to ? Date.parse(query.to) : now;
  const from = query.from ? Date.parse(query.from) : to - DEFAULT_RANGE_DAYS * DAY_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
  if (to > now + 5 * 60_000 || to - from > MAX_RANGE_DAYS * DAY_MS) return null;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), bucket: query.bucket ?? "day" };
}

const invalidPeriod = {
  statusCode: 400,
  body: { error: { code: "INVALID_ANALYTICS_PERIOD", message: "Periode harus valid, tidak lebih dari 366 hari, dan tidak boleh berada di masa depan." } }
};

export async function registerAnalyticsRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: TenantParams; Querystring: AnalyticsQuery }>(
    "/api/v1/tenants/:tenantId/analytics/overview",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "analytics:read", async (client, actor) => {
      const period = resolvePeriod(request.query);
      if (!period) return invalidPeriod;
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      const params = [actor.tenantId, period.from, period.to];

      // Asset inventory is a current-state snapshot; activity and cycle facts use the selected period.
      const assets = await client.query(
        `SELECT
          (SELECT count(*)::integer FROM farms WHERE tenant_id=$1) AS farms,
          (SELECT count(*)::integer FROM plots WHERE tenant_id=$1 AND status<>'archived') AS plots,
          (SELECT count(*)::integer FROM plots WHERE tenant_id=$1 AND status='active') AS active_plots,
          (SELECT COALESCE(sum(CASE area_unit
            WHEN 'm2' THEN area_value/10000.0
            WHEN 'ha' THEN area_value
            WHEN 'acre' THEN area_value*0.40468564224
            ELSE NULL END),0)::numeric(18,4)
           FROM plots WHERE tenant_id=$1 AND status='active' AND area_value IS NOT NULL) AS cultivated_area_ha,
          (SELECT count(*)::integer FROM plots
           WHERE tenant_id=$1 AND status='active' AND area_value IS NOT NULL
             AND area_unit IN ('m2','ha','acre')) AS plots_with_known_area`,
        [actor.tenantId]
      );
      const cycles = await client.query(
        `SELECT status,count(*)::integer AS count
         FROM planting_cycles
         WHERE tenant_id=$1 AND created_at >= $2 AND created_at < $3
         GROUP BY status ORDER BY status`, params
      );
      const activity = await client.query(
        `SELECT
          (SELECT count(*)::integer FROM observations
           WHERE tenant_id=$1 AND observed_at >= $2 AND observed_at < $3) AS observations,
          (SELECT count(*)::integer FROM care_tasks
           WHERE tenant_id=$1 AND created_at >= $2 AND created_at < $3) AS care_tasks,
          (SELECT count(*)::integer FROM care_tasks
           WHERE tenant_id=$1 AND status='completed' AND completed_at >= $2 AND completed_at < $3) AS completed_care_tasks,
          (SELECT count(*)::integer FROM treatment_records
           WHERE tenant_id=$1 AND applied_at >= $2 AND applied_at < $3) AS treatments,
          (SELECT count(*)::integer FROM harvest_records
           WHERE tenant_id=$1 AND harvested_at >= $2 AND harvested_at < $3) AS harvest_events`, params
      );
      const harvest = await client.query(
        `SELECT quantity_unit AS unit,count(*)::integer AS events,
          COALESCE(sum(quantity_gross),0)::numeric(18,4) AS gross_quantity,
          COALESCE(sum(COALESCE(quantity_net,quantity_gross-COALESCE(rejected_quantity,0))),0)::numeric(18,4) AS net_quantity
         FROM harvest_records
         WHERE tenant_id=$1 AND harvested_at >= $2 AND harvested_at < $3
         GROUP BY quantity_unit ORDER BY quantity_unit`, params
      );
      const canReadFinance = roleCan(actor.role, "ledger:read");
      const economics = canReadFinance ? await client.query(
        `SELECT currency,
          COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS costs,
          COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS revenues,
          count(*)::integer AS entries
         FROM farm_ledger_entries
         WHERE tenant_id=$1 AND occurred_at >= $2 AND occurred_at < $3
         GROUP BY currency ORDER BY currency`, params
      ) : { rows: [] };
      return {
        body: { data: {
          tenantId: actor.tenantId,
          period: { from: period.from, to: period.to, timezone: "Asia/Jakarta" },
          assets: assets.rows[0],
          plantingCycles: cycles.rows,
          activity: activity.rows[0],
          harvestByUnit: harvest.rows,
          economicsByCurrency: economics.rows,
          access: { finance: canReadFinance },
          metricVersion,
          generatedAt: new Date().toISOString()
        } }
      };
    })
  );

  app.get<{ Params: TenantParams; Querystring: AnalyticsQuery }>(
    "/api/v1/tenants/:tenantId/analytics/trends",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "analytics:read", async (client, actor) => {
      const period = resolvePeriod(request.query);
      if (!period) return invalidPeriod;
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      const result = await client.query(
        `SELECT
          (date_trunc($4, observed_at AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta') AS period,
          'observations'::text AS metric,count(*)::numeric AS value
         FROM observations
         WHERE tenant_id=$1 AND observed_at >= $2 AND observed_at < $3
         GROUP BY 1
         UNION ALL
         SELECT
          (date_trunc($4, applied_at AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta') AS period,
          'treatments'::text AS metric,count(*)::numeric AS value
         FROM treatment_records
         WHERE tenant_id=$1 AND applied_at >= $2 AND applied_at < $3
         GROUP BY 1
         UNION ALL
         SELECT
          (date_trunc($4, harvested_at AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta') AS period,
          'harvest_events'::text AS metric,count(*)::numeric AS value
         FROM harvest_records
         WHERE tenant_id=$1 AND harvested_at >= $2 AND harvested_at < $3
         GROUP BY 1
         ORDER BY period,metric`,
        [actor.tenantId, period.from, period.to, period.bucket]
      );
      return {
        body: { data: result.rows, bucket: period.bucket,
          period: { from: period.from, to: period.to, timezone: "Asia/Jakarta" }, metricVersion }
      };
    })
  );
}
