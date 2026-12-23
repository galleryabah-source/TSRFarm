# Farm Input Inventory Contract

## Purpose

Provide a tenant-owned inventory ledger for cultivation inputs (seed, fertilizer, soil amendment, crop protection, biological control, growing media, irrigation supplies, packaging and other consumables). Inventory balances are derived from append-only movements; the API does not store a mutable on-hand counter.

## Lifecycle integration

`Farm Input Item → Receipt → Available Balance → Crop-cycle Consumption → Treatment Link (optional) → Cost Ledger → Cycle Economics`

- Receipts and returns increase stock.
- Consumption decreases stock and posts a cost ledger entry in the same PostgreSQL transaction.
- Each consumption movement references the planting cycle and its cost ledger entry. It can optionally reference a treatment record from the same cycle.
- Each receipt stores its actual unit-cost snapshot. Consumption values the issue using the weighted-average cost of the remaining movement ledger; later catalog price changes do not rewrite historical costs.
- The item row is locked during receipt/consumption so concurrent requests cannot overspend stock. An advisory transaction lock serializes tenant-scoped idempotency keys.
- Movement history is append-only. Balances are computed as `SUM(quantity_delta)`.

## API

| Method | Route | Permission | Purpose |
|---|---|---|---|
| GET | `/api/v1/tenants/:tenantId/farm-inputs` | `ledger:read` | List catalog and computed stock balance |
| POST | `/api/v1/tenants/:tenantId/farm-inputs` | `ledger:write` | Create an input item |
| GET | `/api/v1/tenants/:tenantId/farm-inputs/:itemId/movements` | `ledger:read` | Read bounded append-only movement history |\n| POST | `/api/v1/tenants/:tenantId/farm-inputs/:itemId/receipts` | `ledger:write` | Receive stock |
| POST | `/api/v1/tenants/:tenantId/planting-cycles/:cycleId/farm-inputs/:itemId/consumptions` | `ledger:write` | Consume stock and post cycle cost atomically |

All endpoints run inside `withTenantContext`; both tables use ENABLE and FORCE RLS. The browser never writes directly to either table.

## Invariants

1. Tenant identity is enforced by API context, RLS and composite foreign keys.
2. Item SKU is unique per tenant.
3. Stock movements are append-only and idempotent per tenant mutation ID.
4. A consumption cannot exceed the computed available balance.
5. Consumption requires an active planting cycle and a positive unit cost so the expense ledger remains reconcilable.
6. Consumption, ledger posting and audit event share one transaction: any failure rolls back all three.
7. Quantities are never summed across unlike units; economics are grouped by currency. Receipt costs are recorded per movement and issues use weighted-average costing.
8. No AI, IoT, network call or external storage is required for core inventory operations.

## Current scope boundary

This delivery includes the database contract, API endpoints, and a cycle workspace for catalog creation, stock receipt, stock balance and treatment-linked consumption. Receipt costs are captured per delivery; consumption uses weighted-average costing. Offline-sync payload integration, supplier/purchase-order workflows, stock adjustments with reason codes and advanced stock adjustments with reason codes remain follow-up work. Production migration and deployment are not authorized by this Draft PR.
