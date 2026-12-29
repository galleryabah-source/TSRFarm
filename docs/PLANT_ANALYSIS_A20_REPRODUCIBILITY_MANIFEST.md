# A20 — Plant Analysis Reproducibility Manifest

**Status:** draft engineering gate  
**Manifest version:** a20-plant-analysis-reproducibility-v1

## Purpose

Provide a deterministic, tenant-scoped export index for the immutable artifacts that explain how an analysis run was assembled and reviewed. A20 does not rerun diagnosis, mutate source records, or imply that an agronomic conclusion is confirmed.

## Manifest contents

- A1 evidence snapshot identity, schema/assembler versions, as-of date and SHA-256.
- Immutable analysis run identity, run contract, A2 contract, engine version and stored input/A2/rule-manifest/result hashes.
- Governed rule revision manifest already pinned by the run.
- Bounded references to A4 reviews, A6 advisories, A7 follow-up evaluation revisions, A17 verification events and A19 revision bridges.
- Per-artifact integrity results and a SHA-256 digest of the complete manifest.
- Explicit truncation indicators; the manifest never silently presents a partial list as complete.

The manifest is an index of canonical immutable records. Existing snapshot/run/review/advisory/follow-up/audit endpoints remain the source for full artifact documents.

## Integrity verification

On every request the API recomputes:
1. A1 snapshot document digest and registry identity.
2. A2 applicability result digest.
3. Governed rule-set manifest digest.
4. Run input digest from its canonical component identities.
5. Analysis result digest excluding its embedded result digest field.
6. Run document identity against canonical ledger columns.

The manifest digest is calculated over the complete deterministic manifest payload excluding the digest field itself. No generated-at timestamp is included, so identical immutable source records produce the same manifest digest.

## Replayability boundary

The current immutable run ledger pins engine version but does not persist an immutable source commit SHA or build-artifact digest. A20 therefore reports blocked_missing_engine_artifact_identity. It verifies evidence and provenance integrity but does not claim exact historical engine re-execution. This limitation must remain visible until a separate approved build-attestation contract is implemented and wired into run creation.

## API

GET /api/v1/tenants/:tenantId/planting-cycles/:cycleId/plant-analysis/runs/:runId/reproducibility-manifest

Requires active tenant membership and plant_health:read. Exact tenant/cycle/run scope is enforced. Response uses Cache-Control: no-store. No database writes occur.

## Limits and safety

- Reviews: maximum 100 entries.
- Advisories: maximum 100 entries.
- Follow-up evaluation revisions: maximum 200 entries.
- Verification audit events: maximum 500 entries.
- Revision bridges: maximum 200 entries.
- Any overflow is explicitly marked in completeness.truncated and completeness.complete becomes false.
- No private media paths, credentials, or cross-tenant records are included.
- A20 is read-only. It does not repair integrity mismatches, publish rules, activate diagnosis, recommend treatment, or execute farm actions.
