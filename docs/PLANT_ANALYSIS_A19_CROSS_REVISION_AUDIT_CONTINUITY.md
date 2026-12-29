# A19 — Cross-Revision Verification Audit Continuity

**Status:** draft engineering gate.  
**Version:** a19-verification-revision-bridge-v1

## Objective

Connect the immutable A17 audit stream of an evaluation to the immutable audit stream of its A8 successor revision. A18 continues to validate each revision's internal event chain; A19 validates continuity between adjacent revisions.

## Bridge lifecycle

- Revision 1 has no predecessor bridge.
- A successor revision must already point to the exact latest evaluation it supersedes, as enforced by A8.
- Before the first A17 audit event for a successor revision can commit, the superseded revision must have at least one audit event.
- The database creates one bridge when the successor's first audit event (verification_no=1) is inserted.
- The bridge binds tenant, cycle, advisory, follow-up observation, both evaluation IDs/revision numbers, the predecessor's latest audit ID/hash and successor's first audit ID/hash.
- A separate SHA-256 bridge hash binds the complete bridge payload.
- Bridges are append-only. The API runtime can SELECT but cannot INSERT, UPDATE or DELETE bridge rows. A restricted SECURITY DEFINER trigger writes the bridge atomically with the first successor audit event.

## API

GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/advisories/:advisoryId/followup-evaluations/:evaluationId/verification-audits/revision-continuity

Requires tenant authorization and plant_health:read. The endpoint resolves the exact evaluation tuple, returns no-store, and reports:
- root and requested evaluation IDs;
- number of revisions and continuity bridges;
- single_revision, intact, incomplete, tampered, or empty;
- bounded per-revision findings.

## Verification semantics

For every revision from root to requested revision:
1. Confirm consecutive revision numbers and the exact A8 supersession relationship.
2. Require exactly the expected bridge for each revision after revision 1.
3. Confirm the bridge predecessor is the latest audit event of the immediately superseded revision.
4. Confirm the bridge successor is event 1 of the current revision.
5. Recompute the canonical bridge hash and compare both referenced audit hashes.
6. Re-run the A18 internal hash-chain checker for each revision.

Missing audit events are incomplete; any broken bridge, invalid revision sequence, or tampered internal audit chain is tampered. A single revision is single_revision, not a multi-revision continuity claim.

## Safety

A19 does not alter A8 evaluation rows or A17 audit rows. The bridge is additional immutable provenance. The first audit of a successor revision fails closed if its predecessor has no audit event. No diagnosis, treatment or automated agronomic action is implied.
