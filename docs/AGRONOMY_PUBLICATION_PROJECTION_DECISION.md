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

## Verified schema trace — 2026-12-22

The following facts were verified against the current migrations and crop API implementation:

| Concern | Verified implementation | Consequence |
|---|---|---|
| Crop delivery identity | `crop_profiles.crop_id` is the primary key and references `crops(id)`. | The existing encyclopedia is one profile per crop. |
| Legacy editorial publication | `crop_profiles.content_status` controls membership in `published_crop_encyclopedia`; publication also requires `reviewed_at` and accepted/synonym taxonomy status. | This is the current API delivery gate, but it is not claim/revision lineage. |
| Legacy source provenance | `crop_profile_sources` links a crop profile to a knowledge source, source role, locator and verification flag. | Provenance is profile-level and source-level, not claim-level. |
| Knowledge topic identity | `knowledge_topics` has a unique `topic_code` and domain, but no crop foreign key. | A topic cannot currently be resolved to a crop profile by a declared relational key. |
| Knowledge claim identity | `knowledge_claims` has a required `topic_id` and nullable `crop_id`; it may also reference variety and growth stage. | Crop linkage exists at claim level, but it is optional and does not define one canonical topic-to-profile mapping. |
| Revision identity | `knowledge_revisions` belongs to a topic; `knowledge_revision_claims` connects revisions to claims. | Revision lineage is topic-scoped; there is no direct revision-to-crop-profile FK. |
| Publication guard | Migrations 0003/0004 guard revision publication; migration 0027 strengthens the guard with current supporting evidence, validity windows, adverse-review freshness and R4 requirements. | The knowledge workflow has its own guarded publication state, but the crop API projection does not currently consume it. |
| Runtime crop API | `GET /api/v1/crops` and `GET /api/v1/crops/:code` select from `published_crop_encyclopedia`. | The API remains coupled to the legacy profile projection. |

### Confirmed architectural gap

There is currently no declared relational bridge that establishes:
- which knowledge topic is the canonical agronomy topic for a crop profile;
- which approved revision is the current revision for a crop profile;
- how multiple topics and crop-specific claims combine into one offline crop payload;
- how a withdrawn, superseded or newly adverse-reviewed revision invalidates the legacy crop profile projection.

The optional `knowledge_claims.crop_id` is insufficient to infer these rules safely. Do not infer a topic-to-crop mapping from topic titles, claim text, or seed ordering.

### Implementation consequence

Do not replace the crop API view or add an automatic backfill yet. The next implementation decision must first approve a stable mapping contract (including one-to-many topic semantics, variety/stage applicability, locale and revision precedence). A future bridge should be explicit and constrained by foreign keys/uniqueness rules, and must project only revisions whose evidence-readiness view and database publication guard agree.

This trace is based on migrations 0002–0006 and 0027, plus `apps/api/src/routes/crops.ts`. It does not claim that an editorial route or mapping table exists elsewhere in the repository.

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


## Product-owner decision matrix — required before migration

The following choices are intentionally left open. They are not implementation defaults. The product owner/agronomy authority must approve the rules before a schema bridge or backfill is authored.

| Decision | Option A | Option B | Recommended control / consequence |
|---|---|---|---|
| Topic-to-crop cardinality | One canonical topic per crop profile | Multiple topics may contribute to one crop profile | Prefer explicit mapping rows with uniqueness constraints; if multiple topics are allowed, define deterministic aggregation and conflict handling. |
| Crop-specific applicability | Only claims with exact `crop_id` | General topic claims may also apply to a crop | Never infer applicability from title/text. Require an explicit applicability mapping and retain the original claim scope. |
| Variety and growth-stage scope | Separate payload variants | One profile with scoped claim subsets | Preserve variety/stage qualifiers in the projection; do not flatten scoped claims into universal advice. |
| Locale | One canonical locale per profile | Multiple localized payloads | Include locale in projection identity and digest; define fallback explicitly or disable fallback. |
| Current revision selection | Latest approved revision by publication sequence | Explicitly designated current revision | Prefer explicit current designation with a single-current constraint; timestamps alone are not a reliable precedence rule. |
| Claim aggregation | All eligible claims from the current revision | Only claims explicitly selected for the delivery payload | Require an explicit revision-to-delivery selection so editorial context does not automatically become public advice. |
| Adverse review / withdrawal | Immediately invalidate the entire crop payload | Invalidate only affected claims and rebuild the payload | At minimum, affected claims must disappear transactionally; whole-profile invalidation is safer where dependency lineage is incomplete. |
| Offline payload | Full crop profile snapshot | Separate catalog summary and detailed payload | Both must be versioned and self-contained; no runtime AI dependency or network-only enrichment. |
| Publication actor | Editorial reviewer | Agronomy authority plus editorial reviewer | Define role separation and audit identity; high-risk/R4 claims retain the stronger review gate. |

### Minimum approval record

Before implementation, record:
- decision owner and approval timestamp;
- selected option for each row, including any exceptions;
- whether the rule applies globally or to a crop/domain subset;
- migration/backfill compatibility implications;
- who may publish, withdraw, supersede and restore;
- acceptance evidence required for offline and API parity.

Until that record is approved, PR #34 remains documentation/schema-governance work. No migration, inferred mapping, bulk backfill or crop API projection replacement is authorized.
