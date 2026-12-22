import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
type AnalyticsQuery = { from?: string; to?: string; bucket?: "day" | "week" | "month" };
const uuid = { type: "string", format: "uuid" };
const paramsSchema = { type: "object", required: ["tenantId"], additionalProperties: false, properties: { tenantId: uuid } };
const querySchema = { type: "object", additionalProperties: false, properties: {
  from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" },
  bucket: { type: "string", enum: ["day", "week", "month"] }
} };
const invalidRange = (from?: string, to?: string) => Boolean(from && to && Date.parse(from) >= Date.parse(to));

export async function registerAnalyticsRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: TenantParams; Querystring: AnalyticsQuery }>(
    "/api/v1/tenants/:tenantId/analytics/overview",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "analytics:read", async (client, actor) => {
      const { from, to } = request.query;
      if (invalidRange(from, to)) return { statusCode: 400, body: { error: { code: "INVALID_DATE_RANGE", message: "Tanggal mulai harus lebih awal dari tanggal akhir." } } };
      const params = [actor.tenantId, from ?? null, to ?? null];
      const [assets, cycles, activity, harvest, economics] = await Promise.all([
        client.query("SELECT " +
          "(SELECT count(*) FROM farms WHERE tenant_id=$1)::int AS farms, " +
          "(SELECT count(*) FROM plots WHERE tenant_id=$1 AND status <> 'archived')::int AS plots, " +
          "(SELECT count(*) FROM plots WHERE tenant_id=$1 AND status='active')::int AS active_plots, " +
          "(SELECT COALESCE(sum(CASE area_unit WHEN 'm2' THEN area_value/10000.0 WHEN 'ha' THEN area_value WHEN 'acre' THEN area_value*0.40468564224 END),0) FROM plots WHERE tenant_id=$1 AND status='active' AND area_value IS NOT NULL AND area_unit IS NOT NULL) AS cultivated_area_ha, " +
          "(SELECT count(*) FROM plots WHERE tenant_id=$1 AND status='active' AND area_value IS NOT NULL AND area_unit IS NOT NULL)::int AS plots_with_known_area", [actor.tenantId]),
        client.query("SELECT status,count(*)::int AS count FROM planting_cycles WHERE tenant_id=$1 " +
          "AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at < $3) GROUP BY status ORDER BY status", params),
        client.query("SELECT " +
          "(SELECT count(*) FROM observations WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR observed_at >= $2) AND ($3::timestamptz IS NULL OR observed_at < $3))::int AS observations, " +
          "(SELECT count(*) FROM care_tasks WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at < $3))::int AS care_tasks, " +
          "(SELECT count(*) FROM care_tasks WHERE tenant_id=$1 AND status='completed' AND ($2::timestamptz IS NULL OR completed_at >= $2) AND ($3::timestamptz IS NULL OR completed_at < $3))::int AS completed_care_tasks, " +
          "(SELECT count(*) FROM treatment_records WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR applied_at >= $2) AND ($3::timestamptz IS NULL OR applied_at < $3))::int AS treatments, " +
          "(SELECT count(*) FROM harvest_records WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR harvested_at >= $2) AND ($3::timestamptz IS NULL OR harvested_at < $3))::int AS harvest_events", params),
        client.query("SELECT quantity_unit AS unit,count(*)::int AS events,sum(quantity_gross) AS gross_quantity, " +
          "sum(COALESCE(quantity_net,quantity_gross-COALESCE(rejected_quantity,0))) AS net_quantity " +
          "FROM harvest_records WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR harvested_at >= $2) " +
          "AND ($3::timestamptz IS NULL OR harvested_at < $3) GROUP BY quantity_unit ORDER BY quantity_unit", params),
        client.query("SELECT currency,sum(amount) FILTER (WHERE entry_type='cost') AS costs, " +
          "sum(amount) FILTER (WHERE entry_type='revenue') AS revenues FROM farm_ledger_entries " +
          "WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR occurred_at >= $2) " +
          "AND ($3::timestamptz IS NULL OR occurred_at < $3) GROUP BY currency ORDER BY currency", params)
      ]);
      return { body: { data: {
        tenantId: actor.tenantId, period: { from: from ?? null, to: to ?? null, timezone: "Asia/Jakarta" },
        assets: assets.rows[0], plantingCycles: cycles.rows, activity: activity.rows[0],
        harvestByUnit: harvest.rows, economicsByCurrency: economics.rows,
        metricVersion: "1.0.0", generatedAt: new Date().toISOString()
      } } };
    })
  );

  app.get<{ Params: TenantParams; Querystring: AnalyticsQuery }>(
    "/api/v1/tenants/:tenantId/analytics/trends",
    { schema: { params: paramsSchema, querystring: querySchema } },
    (request, reply) => withTenantContext(request, reply, pool, request.params.tenantId, "analytics:read", async (client, actor) => {
      const { from, to, bucket = "day" } = request.query;
      if (invalidRange(from, to)) return { statusCode: 400, body: { error: { code: "INVALID_DATE_RANGE", message: "Tanggal mulai harus lebih awal dari tanggal akhir." } } };
      const sql = "SELECT period,metric,sum(value)::numeric AS value FROM (" +
        "SELECT date_trunc($4,observed_at AT TIME ZONE 'Asia/Jakarta') AS period,'observations'::text AS metric,count(*)::numeric AS value FROM observations " +
        "WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR observed_at >= $2) AND ($3::timestamptz IS NULL OR observed_at < $3) GROUP BY 1 " +
        "UNION ALL SELECT date_trunc($4,applied_at AT TIME ZONE 'Asia/Jakarta'),'treatments',count(*)::numeric FROM treatment_records " +
        "WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR applied_at >= $2) AND ($3::timestamptz IS NULL OR applied_at < $3) GROUP BY 1 " +
        "UNION ALL SELECT date_trunc($4,harvested_at AT TIME ZONE 'Asia/Jakarta'),'harvest_events',count(*)::numeric FROM harvest_records " +
        "WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR harvested_at >= $2) AND ($3::timestamptz IS NULL OR harvested_at < $3) GROUP BY 1" +
        ") events GROUP BY period,metric ORDER BY period,metric";
      const result = await client.query(sql, [actor.tenantId, from ?? null, to ?? null, bucket]);
      return { body: { data: result.rows, bucket, period: { from: from ?? null, to: to ?? null }, metricVersion: "1.0.0" } };
    })
  );
}
