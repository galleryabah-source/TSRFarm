# TSRFARM Tenant Analytics — Metric Dictionary

**Contract version:** 1.0.0  
**Data plane:** tenant-scoped PostgreSQL operational tables  
**Timezone:** Asia/Jakarta  
**Access permission:** `analytics:read`

## Scope and interpretation

This dictionary defines the BI-1 tenant dashboard. The API is a read-only projection over canonical operational tables; it does not create a second transaction ledger, rewrite operational facts, or infer missing events.

The default reporting period is the most recent 90 days. Explicit periods are half-open intervals `[from, to)` and may not exceed 366 days. Asset inventory counts are current-state snapshots; activity, planting-cycle, harvest and ledger metrics are period-filtered.

## Metrics

| Metric | Definition | Canonical source | Unit / aggregation |
|---|---|---|---|
| Farms | Count of tenant farms | `farms` | Count; current state |
| Plots | Non-archived tenant plots | `plots` | Count; current state |
| Active plots | Plots with active status | `plots` | Count; current state |
| Cultivated area | Sum of active plot areas converted to hectares where unit is supported | `plots.area_value`, `plots.area_unit` | ha; m², ha and acre only |
| Planting cycles | Cycles created in the selected period, grouped by current status | `planting_cycles` | Count by status |
| Observations | Field observations recorded in the period | `observations` | Count by observed timestamp |
| Care tasks | Care tasks created in the period | `care_tasks` | Count by creation timestamp |
| Completed care tasks | Tasks completed in the period | `care_tasks` | Count by completed timestamp |
| Treatments | Treatment records applied in the period | `treatment_records` | Count by applied timestamp |
| Harvest events | Harvest records in the period | `harvest_records` | Count by harvested timestamp |
| Harvest quantity | Gross and net quantities grouped by original quantity unit | `harvest_records` | Sum per unit; never combine unlike units |
| Costs and revenues | Ledger amounts grouped by currency and entry type | `farm_ledger_entries` | Sum per currency; no cross-currency arithmetic |
| Activity trends | Daily, weekly or monthly counts of observations, treatments and harvest events | `observations`, `treatment_records`, `harvest_records` | Count per Asia/Jakarta bucket |

## Data quality and exclusions

- A missing or unsupported plot-area unit is excluded from cultivated-area conversion and from the known-area count.
- Harvest quantity is never aggregated across different units.
- Costs and revenues are never netted across different currencies. FX conversion is out of scope until an approved rate source and effective timestamp exist.
- Current planting-cycle status is not a historical status snapshot. Period-filtered cycle counts therefore mean cycles created during the period, grouped by their current status.
- A completed care task is counted by `completed_at`, not its creation date.
- Trends count recorded events only. Missing periods are not interpreted as zero activity unless a later visualization layer explicitly fills calendar buckets.
- Analytics are descriptive, not causal. They do not claim that treatment caused a yield or plant-health outcome.

## Security and performance

- Both endpoints require a verified active tenant membership and `analytics:read`.
- Only owner, admin, farm_manager, agronomist and viewer roles receive this permission; field_worker does not.
- Financial totals are returned only when the authenticated role also has `ledger:read`; analytics permission does not widen ledger access.
- Tenant identity is derived from the authenticated membership context. The client cannot choose a different tenant's data.
- Queries execute with transaction-local tenant context and a five-second statement timeout.
- Periods are bounded to 366 days; responses are aggregate summaries without personal contact details or raw tenant records.
- Responses are non-cacheable and versioned with `metricVersion=1.0.0`.
