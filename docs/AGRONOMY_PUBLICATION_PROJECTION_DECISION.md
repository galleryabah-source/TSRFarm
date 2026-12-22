# Agronomy publication projection — architecture decision record

- Status: **Proposed; implementation blocked pending schema and workflow verification**
- Scope: TSRFarm plant encyclopedia and agronomy knowledge publication
- Related work: PR #34, migration 0027, `docs/AGRONOMY_EVIDENCE_GOVERNANCE.md`

## Context

The current runtime crop API reads `published_crop_encyclopedia` for both catalog search and crop detail. The view is the delivery boundary consumed by the application.

Migration 0027 introduces `knowledge_claim_evidence_status` and `knowledge_revision_evidence_status`. These are evidence-governance read models over claims, source versions and review records. They improve readiness evaluation, but they are not currently the crop API's publication projection.

The repository therefore has two related but distinct concepts:

1. **Delivery projection:** `published_crop_encyclopedia`, consumed by `GET /api/v1/crops` and `GET /api/v1/crops/:code`.
2. **Editorial evidence readiness:** claim/revision evidence-status views, consumed by governance checks and editorial workflows.

Treating these as interchangeable would be unsafe. A revision can be evidence-ready without having been projected into the crop catalog; a legacy crop profile can be published without a demonstrated claim-by-claim lineage to the new knowledge model.

## Decision required

The platform needs one canonical publication authority and one deterministic delivery projection. This ADR does **not** authorize a migration or a publication workflow change. The exact bridge must be selected only after inspecting the existing crop-profile schema, publication guards, source-link constraints, review routes and seeded content.

## Required target contract

1. **Single authority:** a crop profile is publicly deliverable only when its current approved knowledge revision is published through the canonical database guard.
2. **Deterministic projection:** the crop API reads one PostgreSQL projection derived from that approved revision and its approved claims. No API-side fallback may expose candidate or stale content.
3. **Claim-level provenance:** each material cultivation claim retains source document/version, exact locator, applicability, risk class, reviewer decision and validity window. Profile-level source arrays alone are insufficient.
4. **Offline independence:** the projection contains the complete approved offline payload. Search and detail remain functional with AI providers disabled.
5. **No stale publication:** withdrawn, expired, superseded or adversely reviewed claims cannot remain in the active projection. Projection refresh and invalidation must be transactional or safely replayable.
6. **No bypass:** application roles cannot write directly to the public projection or mark content published outside the approved database lifecycle.
7. **Compatibility:** existing crop codes, catalog search, API response fields and offline clients must remain compatible or be versioned explicitly.
8. **Auditable transition:** each projected version records source revision, projection version, publication actor/time and a reproducible content digest.

## Verification required before implementation

- Inspect the canonical DDL for `crop_profiles`, `crop_profile_sources`, `published_crop_encyclopedia`, `knowledge_topics`, `knowledge_claims`, `knowledge_revisions` and their linking tables.
- Trace every trigger/function that changes `content_status`, revision `status`, approval fields or published-view membership.
- Inspect editorial/API write paths and seed/import scripts to identify the actual publication actor and lifecycle.
- Determine whether one knowledge topic maps to one crop profile, and how synonyms, varieties, localized content and multiple revisions map to the crop catalog.
- Verify ownership, `security_barrier`, `security_invoker`, grants and RLS/ACL behavior for the proposed projection.
- Add regression cases for draft exclusion, adverse-review invalidation, expiry, withdrawal, supersession, projection rebuild, offline payload completeness and API compatibility.

## Safe implementation sequence

1. Complete the schema and workflow trace above; attach exact file/function references to this ADR.
2. Approve the mapping rules for crop, topic, revision, claim and taxonomy.
3. Implement the projection in an isolated migration with least-privilege ownership and explicit grants.
4. Add database-level publication and projection consistency tests.
5. Update the crop API only after the new projection is populated and parity-tested against the current response contract.
6. Rehearse from an empty database and with existing seeded data; compare row counts, codes, payload hashes and source lineage.
7. Keep rollout behind a compatibility gate until offline clients and web UI pass acceptance.

## Explicit non-goals

- No speculative migration or data backfill in this PR.
- No automatic publication of the existing 26 candidate profiles.
- No AI-generated content promotion.
- No change to crop API response shape.
- No bypass of editorial, agronomic or R4 review requirements.

## Acceptance gate

This ADR can move from Proposed to Accepted only when the existing schema and publication workflow are traced, the mapping is approved, and a migration/test plan demonstrates a single source of truth without losing current crop catalog behavior.
