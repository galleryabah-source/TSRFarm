# TSRFARM Analytics Metric Dictionary — Initial Contract

Status: Initial definition for BI-0; metric owners and business definitions require product approval before production reporting.

| Metric key | Grain | Definition | Unit / rule | Required dimensions | Caveat |
|---|---|---|---|---|---|
| `tenant_registered_count` | As-of date | Distinct tenant accounts created by the as-of timestamp | Accounts | date, status | Separate registered from active |
| `tenant_active_count` | Period | Distinct tenants with at least one qualifying authenticated business action in period | Accounts | date range | Define qualifying actions; exclude background polling |
| `farm_count` | As-of date | Farms visible in canonical tenant scope and not soft-deleted | Farms | tenant, location | Tenant dashboard only unless aggregated |
| `plot_count` | As-of date | Non-deleted plots | Plots | farm, location | Keep status breakdown |
| `cultivated_area_ha` | Plot / cycle | Valid plot area normalized to hectares | ha | crop, cycle, location, date | Unknown units excluded and reported as coverage gap |
| `active_cycle_count` | As-of date | Planting cycles in active status | Cycles | crop, stage, farm, date | Use one consistent as-of timestamp |
| `observation_count` | Event date | Distinct accepted observation records | Observations | category, severity, crop, cycle, location | Exclude retries and rejected writes |
| `suspected_pest_observation_count` | Event date | Accepted observations classified as suspected pest | Observations | crop, location, date | Not a confirmed pest diagnosis |
| `suspected_disease_observation_count` | Event date | Accepted observations classified as suspected disease | Observations | crop, location, date | Not a confirmed disease diagnosis |
| `treatment_applied_count` | Event date | Treatment records with applied/completed state per approved lifecycle contract | Treatments | treatment type, crop, cycle | Do not count planned/cancelled as applied |
| `harvest_gross_quantity` | Harvest event | Original gross harvest quantity | Original unit | crop, cycle, date | Never sum incompatible units |
| `harvest_net_quantity` | Harvest event | Net quantity, using canonical net value or gross minus rejected according to API contract | Original unit | crop, cycle, date | Preserve original unit and derivation |
| `harvest_mass_kg` | Harvest event | Harvest quantity normalized to kg only for approved mass units | kg | crop, cycle, date | Unknown/non-mass units excluded |
| `productivity_kg_per_ha` | Cycle / plot | Valid net harvest mass divided by normalized plot area | kg/ha | crop, season, location | Publish numerator coverage and denominator coverage |
| `farm_cost_amount` | Ledger entry | Sum of valid cost entries | Currency-specific | category, crop, cycle, date | Never combine currencies |
| `farm_revenue_amount` | Ledger entry | Sum of valid revenue entries | Currency-specific | crop, cycle, date | Never combine currencies |
| `farm_margin_amount` | Cycle / period | Revenue minus cost in the same currency and defined accounting period | Currency-specific | crop, cycle, date | No cross-currency arithmetic |
| `media_sync_success_rate` | Device / period | Successfully registered media items divided by eligible media attempts | Percent | device, tenant, date | Define attempts and terminal states |
| `outbox_lag_seconds` | Event / sample | Time from source transaction commit to analytics consumption | Seconds | event type, date | Report percentile and maximum, not only average |
| `analytics_reconciliation_delta` | Dataset / period | Source accepted count/total minus curated analytics count/total | Dataset-specific | dataset, date | Must be zero or explained by a recorded exclusion |
| `analytics_freshness_seconds` | Dataset / sample | Current time minus latest successfully ingested source event | Seconds | dataset | Show last successful refresh |

## Shared calculation rules

1. Every metric has a version, owner, SQL / transformation definition, source tables, event-time policy, timezone, null behavior, and tests.
2. Store timestamps as UTC; present date boundaries in the tenant's configured timezone (default application timezone: Asia/Jakarta).
3. Use half-open time windows `[from, to)` to prevent boundary double counting.
4. Keep event time and ingestion time separate.
5. Preserve source identifiers and lineage through every projection.
6. Use explicit unit conversion tables; do not assume all quantities are mass or all areas are hectares.
7. Group all money by ISO currency code. FX conversion requires a separately approved source, rate timestamp, and reporting policy.
8. Mark insufficient samples and missing data. Do not render zero when the value is unknown.
9. Every chart and export must include metric version, date range, filters, unit, denominator / sample size, and data freshness.
10. Changes to metric semantics require versioning and regression tests; historical values must not silently change meaning.

## Initial dashboard groups

- Platform overview: registered / active tenants, farms, active cycles, observations, data freshness and quality.
- Farm operations: cycle status, care tasks, treatments, harvest and unresolved observations.
- Crop performance: cultivated area, cycle duration, harvest and validated productivity.
- Field health: suspected pest/disease trends, severity, affected crop stages and follow-up status.
- Economics: cost, revenue and margin by currency.
- Data operations: media sync, outbox lag, ingestion rejects, reconciliation delta and analytics freshness.

## Approval required before BI-1 production
- Definition of an active tenant.
- Whether farm / plot counts include inactive or archived records.
- Accounting treatment for refunds, reversals, and opening balances.
- Crop season boundaries and regional calendar.
- Minimum cohort size and geographic disclosure precision for platform aggregates.
- Retention, consent / lawful basis, correction and deletion policy for analytics facts.
