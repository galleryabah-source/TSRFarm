# A18 — Verification Audit Chain Integrity & Tamper Detection

**Status:** draft engineering gate.  
**Version:** `a18-verification-chain-integrity-v1`

## Objective

Independently recompute every A17 verification event hash and verify sequence continuity and previous-hash linkage. A17 remains append-only; A18 is read-only and reports anomalies without repairing or rewriting records.

## API

`GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits/integrity`

- Requires active tenant context and `plant_health:read`.
- Resolves the exact evaluation tuple before checking the chain; wrong tenant/object returns 404.
- Returns `intact`, `tampered`, or `empty`, total and valid event counts, anomaly count, bounded anomaly details (first 25), and latest stored hash.
- Response is `no-store`; it is a point-in-time integrity report, not a lock against concurrent future writes.

## Verification algorithm

For every audit event ordered by `verification_no`:
1. Rebuild the exact A17 JSONB payload from persisted columns.
2. Recompute SHA-256 using the same database helper and canonical JSONB representation as the A17 insert trigger.
3. Compare stored sequence with row number starting at one.
4. Compare `previous_audit_hash` with the immediately preceding stored event hash; the first event must have no predecessor.
5. Count each event with any mismatch as anomalous. A hash mismatch, sequence gap/reordering, or broken predecessor link makes the chain `tampered`.

No event rows means `empty`, not `intact`. All events must match for `intact`.

## Database controls

Migration `0065_plant_analysis_verification_audit_chain_integrity.sql` adds a SECURITY INVOKER, STABLE, read-only SQL function. It relies on the caller's RLS context and existing SELECT permission; it does not use SECURITY DEFINER or bypass RLS. EXECUTE is granted only to `app_runtime`; PUBLIC and Data API roles are excluded.

## Acceptance

- Valid A17 chain returns `intact`.
- Modified payload without recomputed hash returns `tampered`.
- Broken previous-hash link returns `tampered`.
- Missing sequence number returns `tampered`.
- Empty tenant/evaluation scope returns `empty` without leaking other tenants.
- API exact-object and cross-tenant 404 checks.
- API build/unit, PostgreSQL integration, Browser E2E, Web Application Checks, database/RLS, runtime security allowlist and disposable PostgreSQL staging all pass at exact PR head.
