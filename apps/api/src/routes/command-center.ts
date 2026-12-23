import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { withTenantContext, roleCan } from "../auth/tenant-context.js";

type TenantParams = { tenantId: string };
const tenantParams = {
  type: "object",
  required: ["tenantId"],
  additionalProperties: false,
  properties: { tenantId: { type: "string", format: "uuid" } }
};

export async function registerCommandCenterRoutes(app: FastifyInstance, pool: Pool): Promise<void> {
  app.get<{ Params: TenantParams }>(
    "/api/v1/tenants/:tenantId/command-center",
    { schema: { params: tenantParams } },
    (req, reply) => withTenantContext(req, reply, pool, req.params.tenantId, "farm:read", async (client, actor) => {
      const canReadLedger = roleCan(actor.role, "ledger:read");
      const canReadCare = roleCan(actor.role, "care_task:read");

      const [clock, cycles, care, inventory, stock, finance, cycleProfitability, recentSales] = await Promise.all([
        client.query("SELECT now() AS as_of"),
        client.query(`SELECT
          count(*)::integer AS total,
          count(*) FILTER (WHERE status='planned')::integer AS planned,
          count(*) FILTER (WHERE status='active')::integer AS active,
          count(*) FILTER (WHERE status='harvested')::integer AS harvested,
          count(*) FILTER (WHERE status='failed')::integer AS failed,
          count(*) FILTER (WHERE status='cancelled')::integer AS cancelled
          FROM planting_cycles WHERE tenant_id=$1`, [actor.tenantId]),
        canReadCare ? client.query(`WITH task_rollup AS (
            SELECT
              count(*) FILTER (WHERE status IN ('open','assigned','in_progress') AND due_at < now())::integer AS overdue,
              count(*) FILTER (WHERE status IN ('open','assigned','in_progress')
                AND due_at >= now() AND due_at < now() + interval '7 days')::integer AS due_next_7_days,
              count(*) FILTER (WHERE status IN ('open','assigned','in_progress') AND priority='urgent')::integer AS urgent_open
            FROM care_tasks WHERE tenant_id=$1
          ), overdue_items AS (
            SELECT t.id,t.title,t.status,t.priority,t.due_at,t.planting_cycle_id,c.name AS cycle_name
            FROM care_tasks t
            JOIN planting_cycles c ON c.tenant_id=t.tenant_id AND c.id=t.planting_cycle_id
            WHERE t.tenant_id=$1 AND t.status IN ('open','assigned','in_progress') AND t.due_at < now()
            ORDER BY t.due_at ASC LIMIT 20
          )
          SELECT r.overdue,r.due_next_7_days,r.urgent_open,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'id',id,'title',title,'status',status,'priority',priority,'dueAt',due_at,
              'plantingCycleId',planting_cycle_id,'plantingCycleName',cycle_name
            ) ORDER BY due_at ASC) FROM overdue_items), '[]'::jsonb) AS overdue_items
          FROM task_rollup r`, [actor.tenantId]) : Promise.resolve({ rows: [{ overdue: null, due_next_7_days: null, urgent_open: null, overdue_items: null }] }),
        canReadLedger ? client.query(`SELECT
          count(*)::integer AS active_items,
          count(*) FILTER (WHERE quantity_on_hand <= reorder_level)::integer AS low_stock_count,
          COALESCE(jsonb_agg(jsonb_build_object(
            'id',id,'sku',sku,'name',name,'category',category,'quantityUnit',quantity_unit,
            'quantityOnHand',quantity_on_hand,'reorderLevel',reorder_level,'currency',currency
          ) ORDER BY quantity_on_hand ASC,name ASC) FILTER (WHERE quantity_on_hand <= reorder_level), '[]'::jsonb) AS low_stock_items
          FROM (
            SELECT i.id,i.sku,i.name,i.category,i.quantity_unit,i.reorder_level,i.currency,
              COALESCE(sum(m.quantity_delta),0)::numeric(18,6) AS quantity_on_hand
            FROM farm_input_items i
            LEFT JOIN farm_input_movements m ON m.tenant_id=i.tenant_id AND m.input_item_id=i.id
            WHERE i.tenant_id=$1 AND i.is_active=true
            GROUP BY i.id,i.sku,i.name,i.category,i.quantity_unit,i.reorder_level,i.currency
          ) items`, [actor.tenantId]) : Promise.resolve({ rows: [{ active_items: null, low_stock_count: null, low_stock_items: null }] }),
        canReadLedger ? client.query(`WITH lot_totals AS (
            SELECT quantity_unit,count(*)::integer AS lots,
              COALESCE(sum(quantity_received),0)::numeric(18,6) AS received,
              COALESCE(sum(quantity_available) FILTER (WHERE status='available'),0)::numeric(18,6) AS available
            FROM harvest_stock_lots WHERE tenant_id=$1 GROUP BY quantity_unit
          ), sold_totals AS (
            SELECT l.quantity_unit,COALESCE(sum(s.quantity),0)::numeric(18,6) AS sold
            FROM harvest_stock_sales s
            JOIN harvest_stock_lots l ON l.tenant_id=s.tenant_id AND l.id=s.stock_lot_id
            WHERE s.tenant_id=$1 GROUP BY l.quantity_unit
          )
          SELECT lt.quantity_unit,lt.lots,lt.received,lt.available,COALESCE(st.sold,0)::numeric(18,6) AS sold
          FROM lot_totals lt LEFT JOIN sold_totals st ON st.quantity_unit=lt.quantity_unit
          ORDER BY lt.quantity_unit`, [actor.tenantId]) : Promise.resolve({ rows: [] }),
        canReadLedger ? client.query(`SELECT currency,
          COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS total_cost,
          COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS total_revenue,
          count(*)::integer AS entry_count
          FROM farm_ledger_entries WHERE tenant_id=$1 GROUP BY currency ORDER BY currency`, [actor.tenantId]) : Promise.resolve({ rows: [] }),
        canReadLedger ? client.query(`WITH ledger_totals AS (
            SELECT planting_cycle_id,currency,
              COALESCE(sum(amount) FILTER (WHERE entry_type='cost'),0)::numeric(18,2) AS total_cost,
              COALESCE(sum(amount) FILTER (WHERE entry_type='revenue'),0)::numeric(18,2) AS total_revenue,
              count(*)::integer AS entry_count
            FROM farm_ledger_entries WHERE tenant_id=$1 GROUP BY planting_cycle_id,currency
          ), cost_trace AS (
            SELECT e.planting_cycle_id,e.currency,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM farm_input_movements fim
                WHERE fim.tenant_id=e.tenant_id AND fim.planting_cycle_id=e.planting_cycle_id
                  AND fim.ledger_entry_id=e.id AND fim.movement_type='consumption'
              ) OR e.treatment_record_id IS NOT NULL OR e.care_task_id IS NOT NULL)::integer AS linked_cost_entries,
              count(*) FILTER (WHERE NOT EXISTS (
                SELECT 1 FROM farm_input_movements fim
                WHERE fim.tenant_id=e.tenant_id AND fim.planting_cycle_id=e.planting_cycle_id
                  AND fim.ledger_entry_id=e.id AND fim.movement_type='consumption'
              ) AND e.treatment_record_id IS NULL AND e.care_task_id IS NULL)::integer AS unlinked_cost_entries,
              COALESCE(sum(e.amount) FILTER (WHERE EXISTS (
                SELECT 1 FROM farm_input_movements fim
                WHERE fim.tenant_id=e.tenant_id AND fim.planting_cycle_id=e.planting_cycle_id
                  AND fim.ledger_entry_id=e.id AND fim.movement_type='consumption'
              ) OR e.treatment_record_id IS NOT NULL OR e.care_task_id IS NOT NULL),0)::numeric(18,2) AS linked_cost_amount,
              COALESCE(sum(e.amount) FILTER (WHERE NOT EXISTS (
                SELECT 1 FROM farm_input_movements fim
                WHERE fim.tenant_id=e.tenant_id AND fim.planting_cycle_id=e.planting_cycle_id
                  AND fim.ledger_entry_id=e.id AND fim.movement_type='consumption'
              ) AND e.treatment_record_id IS NULL AND e.care_task_id IS NULL),0)::numeric(18,2) AS unlinked_cost_amount
            FROM farm_ledger_entries e
            WHERE e.tenant_id=$1 AND e.entry_type='cost'
            GROUP BY e.planting_cycle_id,e.currency
          )
          SELECT c.id AS planting_cycle_id,c.name AS planting_cycle_name,c.status,
            l.currency,l.total_cost,l.total_revenue,(l.total_revenue-l.total_cost)::numeric(18,2) AS net_profit,
            l.entry_count,COALESCE(t.linked_cost_entries,0)::integer AS linked_cost_entries,
            COALESCE(t.unlinked_cost_entries,0)::integer AS unlinked_cost_entries,
            COALESCE(t.linked_cost_amount,0)::numeric(18,2) AS linked_cost_amount,
            COALESCE(t.unlinked_cost_amount,0)::numeric(18,2) AS unlinked_cost_amount
          FROM ledger_totals l
          JOIN planting_cycles c ON c.tenant_id=$1 AND c.id=l.planting_cycle_id
          LEFT JOIN cost_trace t ON t.planting_cycle_id=l.planting_cycle_id AND t.currency=l.currency
          ORDER BY c.name,l.currency`, [actor.tenantId]) : Promise.resolve({ rows: [] }),
        canReadLedger ? client.query(`SELECT s.id,s.quantity,s.unit_price AS unit_price,
          s.total_amount AS amount,s.currency,s.buyer_name AS buyer_name,s.sold_at AS sold_at,
          c.id AS planting_cycle_id,c.name AS planting_cycle_name
          FROM harvest_stock_sales s
          JOIN planting_cycles c ON c.tenant_id=s.tenant_id AND c.id=s.planting_cycle_id
          WHERE s.tenant_id=$1
          ORDER BY s.sold_at DESC,s.created_at DESC LIMIT 10`, [actor.tenantId]) : Promise.resolve({ rows: [] })
      ]);

      const cycle = cycles.rows[0];
      const careRow = care.rows[0];
      const inventoryRow = inventory.rows[0];
      return {
        body: {
          data: {
            asOf: clock.rows[0].as_of,
            cycleSummary: cycle,
            careAlerts: canReadCare ? {
              overdue: careRow.overdue,
              dueNext7Days: careRow.due_next_7_days,
              urgentOpen: careRow.urgent_open,
              overdueItems: careRow.overdue_items
            } : null,
            inputInventory: canReadLedger ? {
              activeItems: inventoryRow.active_items,
              lowStockCount: inventoryRow.low_stock_count,
              lowStockItems: inventoryRow.low_stock_items
            } : null,
            harvestStock: canReadLedger ? stock.rows.map(row => ({
              unit: row.quantity_unit, lots: row.lots, received: row.received,
              available: row.available, sold: row.sold
            })) : null,
            financials: canReadLedger ? finance.rows.map(row => ({
              currency: row.currency, totalCost: row.total_cost, totalRevenue: row.total_revenue,
              grossMargin: (Number(row.total_revenue) - Number(row.total_cost)).toFixed(2),
              entryCount: row.entry_count
            })) : null,
            cycleProfitability: canReadLedger ? cycleProfitability.rows.map(row => ({
              plantingCycleId: row.planting_cycle_id, plantingCycleName: row.planting_cycle_name,
              status: row.status, currency: row.currency, totalCost: row.total_cost,
              realizedRevenue: row.total_revenue, netProfit: row.net_profit, ledgerEntries: row.entry_count,
              linkedCostEntries: row.linked_cost_entries, unlinkedCostEntries: row.unlinked_cost_entries,
              linkedCostAmount: row.linked_cost_amount, unlinkedCostAmount: row.unlinked_cost_amount
            })) : null,
            recentSales: canReadLedger ? recentSales.rows.map(row => ({
              id: row.id, quantity: row.quantity, unitPrice: row.unit_price, amount: row.amount,
              currency: row.currency, buyerName: row.buyer_name, soldAt: row.sold_at,
              plantingCycleId: row.planting_cycle_id, plantingCycleName: row.planting_cycle_name
            })) : null,
            access: { care: canReadCare, finance: canReadLedger }
          }
        }
      };
    })
  );
}
