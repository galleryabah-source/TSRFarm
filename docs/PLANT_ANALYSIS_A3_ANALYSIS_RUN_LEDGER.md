# A3 Immutable Analysis Run Ledger Contract

**Status:** Draft implementation; exact-head CI and qualified agronomy review remain required.  
**Migration:** `0055_plant_analysis_immutable_run_ledger.sql`  
**Run contract:** `plant-analysis-run-v1`  
**A2 contract:** `a2-applicability-v1`  
**A3 engine:** `a3-engine-v1`

## 1. Purpose

An analysis run is an immutable, reproducible record of applying one A2/A3 contract to one exact persisted A1 evidence snapshot. It prevents a later change in observations, approved knowledge or published rule revisions from silently rewriting a previous result.

The ledger binds:
- Tenant, planting cycle and exact immutable evidence snapshot ID/hash.
- Snapshot schema and assembler versions.
- Explicit as-of date, A2 contract version and A3 engine version.
- Exact A2 matched/excluded claims and revisions, with applicability fingerprint per historical stage.
- Exact published rule-set revision IDs, revision numbers, content hashes and source manifests.
- Deterministic input, A2 result, rule-manifest and result SHA-256 hashes.
- Final analysis status, full per-stage differential result, creator membership and creation timestamp.

## 2. API

Create a run:

`POST /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs`

Permission: `plant_health:assess`. Body contains only a required UUID `clientMutationId`. The server loads the exact snapshot by tenant/cycle/ID and derives every other trusted input from that snapshot and the governed PostgreSQL read models.

List recent runs:

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs?limit=10`

Permission: `plant_health:read`. The bounded history returns at most 25 run metadata records and verifies that the cycle belongs to the active tenant.

Read a run:

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/evidence-snapshots/:snapshotId/runs/:runId`

Permission: `plant_health:read`. All four identities are constrained in the database query. Unknown or mismatched tenant/cycle/snapshot/run returns 404.

## 3. Deterministic composition

1. Load the immutable A1 snapshot and verify schema, assembler, tenant, cycle, as-of date and content hash shape.
2. Transform only the snapshot's typed canonical metric rows and structured plant-health-case attributes into evaluator evidence.
3. Load bounded approved A2 knowledge claims and published A3 rule revisions in one REPEATABLE READ tenant transaction.
4. Run exact A2 applicability separately for each historical observation stage.
5. Preserve A2 conflicts and exact claim/revision lineage. A rule is eligible only when every declared source claim resolves to the exact matched A2 revision and at least one matched source has a supporting relationship.
6. Adapt only the allowlisted published rule document format and run the pure deterministic evaluator.
7. Persist A2 result document, published rule-set manifest and final result document together with their hashes in one append-only ledger row.

No client-supplied evidence, A2 result, rule document, engine version or source manifest is accepted.

## 4. Fail-closed limits

- A2 claims: maximum 200.
- Published rule revisions: maximum 100.
- A2 provenance JSON: API cap 1.8 MB; database hard ceiling 2 MiB.
- Rule-set manifest JSON: API cap 450 KB; database hard ceiling 512 KiB.
- Result JSON: API cap 3.7 MB; database hard ceiling 4 MiB.

If knowledge inputs are truncated, the run is persisted only as `insufficient_evidence` with `KNOWLEDGE_INPUT_TRUNCATED`; no partial candidates are returned. If serialized provenance exceeds a storage bound, the request returns 422 and no run row is stored.

Malformed rule documents and A2 knowledge conflicts cause explicit abstention/conflict. No ranking, calibrated probability, confirmed diagnosis, treatment recommendation, AI inference or canonical plant-health mutation is performed.

## 5. Hash model

- `snapshot_sha256`: copied from the immutable A1 registry and independently checked by the database trigger against the referenced snapshot row.
- `a2_result_sha256`: hash of the canonical per-stage A2 match/exclusion result document.
- `rule_set_manifest_sha256`: hash of the canonical exact published revision/source manifest.
- `input_sha256`: hash of run contract, tenant/cycle, snapshot ID/hash and versions, as-of date, engine, A2 hash and rule-manifest hash.
- `result_sha256`: hash of canonical result content excluding its own hash field; the stored result document then includes that hash.

The database trigger verifies that all identity/version/hash fields embedded in the result document match the ledger columns. The database does not recalculate SHA-256; the server computes it using the canonical JSON serializer.

## 6. Idempotency, security and immutability

- `clientMutationId` is unique per tenant and cycle.
- Same key and same snapshot-derived input returns the original run ID/result with `replayed=true`.
- Same key and different snapshot/input returns 409.
- Composite foreign keys bind tenant/cycle, tenant/snapshot and tenant/creator membership.
- Forced RLS uses transaction-local `app.tenant_id`.
- Runtime role receives SELECT/INSERT only; UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER are revoked.
- Database trigger rejects UPDATE/DELETE and verifies the referenced snapshot hash plus run document identity.
- Capture/evaluation uses REPEATABLE READ to keep snapshot, knowledge and published rules consistent within one run.

## 7. Next integration gate

The A3 differential GET route remains a request-time preview and does not write a run. This ledger POST route is the persisted execution path. A future UI may invoke it after a human requests an analysis, then render the stored run. The product must not treat `no_rules_available` or an insufficient differential as a diagnosis.

Qualified agronomist review and owner approval of crop-specific published rule content remain separate release gates. No production migration, deployment, merge to main or diagnosis activation is authorized by this PR.
