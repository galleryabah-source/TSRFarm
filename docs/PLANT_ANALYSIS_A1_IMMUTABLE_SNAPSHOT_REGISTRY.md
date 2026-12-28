# A1 Immutable Evidence Snapshot Registry Contract

**Status:** Draft implementation; exact-head CI, security review and API integration acceptance required.  
**Migration:** `0054_plant_analysis_immutable_evidence_snapshots.sql`  
**Assembler:** `a1-differential-input-v1`  
**Schema:** `plant-analysis-evidence-snapshot-v1`

## 1. Purpose and scope

This registry persists the exact bounded input projection intended for deterministic A3 differential evaluation. It is deliberately narrower than the broader A1 evidence-snapshot read endpoint.

Captured fields:
- Tenant and planting-cycle identity, crop, variety, country and cultivation system.
- Observation ID, observation timestamp and the growth stage recorded at observation time.
- Typed observation metric values, canonical metric code, recorded unit and catalog canonical unit.
- Structured plant-health-case ID, severity, affected plant part and first-observed timestamp.
- Explicit as-of date, quality counters, schema/assembler version and content SHA-256.

Not captured in this first slice:
- Free-text symptom summaries, notes or assessment prose.
- Private media paths, buckets, object keys or binary media.
- Soil laboratory reports, weather, GIS, IoT telemetry or external AI output.
- Mutable current growth stage as a substitute for historical stage.

The payload is server assembled. The client supplies only an idempotency UUID and explicit as-of calendar date.

## 2. Capture API

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots`

Permission: `plant_health:assess` through the canonical OIDC tenant context.

Request:
- `clientMutationId`: UUID, unique per tenant and planting cycle.
- `asOfDate`: required valid ISO calendar date.

The route reads the cycle, bounded observations/metrics and structured health-case attributes through the checked-out tenant transaction client under REPEATABLE READ, so all source queries observe one PostgreSQL transaction snapshot. It canonicalizes object-key order and calculates SHA-256 over the complete document excluding server capture time. A successful first capture returns 201. A retry with the same idempotency key and identical content returns the original ID with `replayed=true`. Reusing the key for a different content hash or as-of date returns 409.

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId`

Permission: `plant_health:read`. Lookup is constrained by tenant, cycle and snapshot ID. A mismatch or unknown ID returns 404.

## 3. Completeness and bounds

| Input | Maximum |
|---|---:|
| Observations | 250 |
| Structured plant-health cases | 100 |
| Observation metric rows | 2,000 |
| Distinct historical stages | 50 |
| Serialized snapshot document (API capture limit) | 800 KB |
| Database JSONB hard ceiling | 1 MiB |

If any source exceeds its limit, capture returns 422 and stores no row. The API byte limit is intentionally lower than the database JSONB hard ceiling to leave room for PostgreSQL JSONB text expansion. A partial snapshot must never be mistaken for a complete evidence basis. The API returns observed counts and configured limits for remediation.

## 4. Database integrity and security

- Composite foreign key `(tenant_id, planting_cycle_id)` binds the snapshot to a cycle in the same tenant.
- Composite foreign key `(tenant_id, captured_by_membership_id)` binds capture provenance to a membership in the same tenant.
- Forced row-level security uses transaction-local `app.tenant_id`; missing context fails closed. Capture uses REPEATABLE READ to prevent cycle, observation, metric and case rows from being assembled across different committed database states.
- Runtime role receives SELECT and INSERT only. UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.
- Database trigger rejects every UPDATE and DELETE and validates tenant/cycle/as-of/schema identity inside the JSON document.
- Per-cycle idempotency uniqueness prevents duplicate snapshots from retries.
- No API route exists to mutate or delete a snapshot.

## 5. Provenance and immutability

The registry stores:
- `content_sha256`: deterministic digest of canonical serialized document.
- `schema_version` and `assembler_version`: explicit interpretation contract.
- `as_of_date`: temporal context used by the A2/A3 analysis.
- `captured_at` and `captured_by_membership_id`: server capture provenance.
- Source counts: observations, metric rows, structured cases, evidence rows and historical stages.

The content hash is calculated by the API canonical serializer. The database independently validates identity bindings and immutability; it does not silently recalculate or rewrite the hash. A future Analysis Run Ledger must store the exact snapshot ID and hash it consumed, plus A2 result hash, engine version, published rule-set revision IDs/hashes, evaluator output hash and status.

## 6. Acceptance gates

- Migration order parity across API integration, Database CI and disposable staging.
- Forced RLS catalog inventory and real runtime-login privilege checks.
- Database smoke for tenant isolation, cross-tenant FK rejection, idempotency uniqueness and update/delete immutability.
- API integration for capture, retrieval, replay, idempotency conflict, cross-tenant 404 and role authorization.
- Exact-head API build/unit, PostgreSQL integration, Browser sync E2E, database migration/RLS and disposable PostgreSQL rehearsal.

No diagnosis is run or confirmed by snapshot capture. The A3 differential GET route does not yet consume this persisted snapshot; that is intentionally deferred to the Analysis Run Ledger gate.
