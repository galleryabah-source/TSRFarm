# Plant Analysis A2 — Governed Plant-Health Knowledge Projection

**Status:** implementation candidate; review and CI required.  
**Migration:** `0052_approved_plant_health_knowledge_projection.sql`  
**Read model:** `tsrfarm.approved_plant_health_knowledge_evidence`

## Purpose

Expose only reviewed, current, source-backed diagnostic knowledge to the Plant Analysis Engine. This is a platform-curated knowledge projection, not tenant data and not a diagnosis engine.

The existing `approved_agronomy_evidence` projection remains limited to soil and nutrition. A2 creates a separate plant-health view; it does not broaden or alter the existing projection.

## Included scope

- Knowledge domains: `pest`, `disease`, `disorder`.
- Claim types: `descriptive`, `diagnostic`.
- Applicability dimensions preserved: crop, variety, historical growth stage, country, region, cultivation system, soil context, climate context and structured applicability metadata.
- Temporal eligibility: claim validity and revision effective dates must include the database current date.
- Provenance: source title/type/publisher, canonical URL or DOI, locator, trust tier, document-version SHA-256 and usage permission.
- Evidence relationships: supporting, contradicting and contextual sources remain distinct.
- Source eligibility: source must be active; document-version usage permission must allow derived facts or licensed excerpts/full text. Metadata-only material is excluded from claim evidence.

## Review and risk gates

- Claim workflow status must be `approved`; revision status must be `published`.
- The latest review for both claim and revision must be an approval. A later change-request/rejection therefore removes the record from the projection.
- Claim review level must satisfy the greater of the revision's required level and the risk floor: low = R2, medium = R3, high = R4.
- Revision review level must satisfy its declared required review level.
- At least one eligible supporting source is mandatory. Contradictory sources are retained, not discarded or silently reconciled.

## Explicit exclusions

- No treatment or pesticide/fertilizer prescription claims.
- No model-hypothesis or community-report claims in the production diagnostic projection.
- No unreviewed claims, inactive/withdrawn sources, expired claims/revisions or metadata-only citations.
- No probability interpretation of the legacy `confidence` field; it is intentionally not projected.
- No automatic diagnosis, recommendation, care-task creation, or mutation of canonical farm records.
- No tenant-specific data in this global knowledge projection.

## Consumption contract

The API must match projection rows against the planting-cycle context using explicit applicability. A null applicability dimension is a broader claim only when the claim/revision review explicitly approves that scope; consumers must not invent variety, stage, region or cultivation matches. Conflicts and contradicting sources must be surfaced to the deterministic engine and reviewer. A missing match is an explicit `no_eligible_knowledge` state, not a fallback to a loosely related claim.

The projection is an input to a later matching/rule stage. It is not itself a cause ranking or diagnostic conclusion.

## Verification gates

1. Migration from an empty disposable PostgreSQL database and from the latest supported schema.
2. Role/ownership checks: view owner is a non-login, non-superuser, non-BYPASSRLS role; `app_runtime` receives SELECT only on the view.
3. Positive fixtures: current approved claim with eligible supporting source and required review levels.
4. Negative fixtures: unreviewed claim/revision, latest rejected review, insufficient risk review, expired validity, withdrawn/inactive source, metadata-only document version, no supporting source, and wrong knowledge domain/claim type.
5. Evidence preservation: contradicting and contextual sources remain separately visible.
6. Existing soil/nutrition projection remains unchanged.
7. No tenant records, audit writes, diagnosis records or care tasks are created by reading the projection.

No production migration or deployment is authorized by this implementation candidate.


## A2 API context matching — implementation candidate

The A1 evidence snapshot now consumes the approved projection and returns `knowledgeMatches` keyed to the observation that supplied the historical stage context. Matching is fail-closed and limited to dimensions with canonical values already present on the tenant-owned cycle:

- Crop must match exactly.
- Variety and growth stage may match exactly, or be null on the claim to represent crop-wide/stage-agnostic scope.
- Country must match exactly when the claim specifies it.
- Cultivation system and soil context use normalized exact text equality only.
- Claims specifying a region code, climate context or non-empty structured applicability are withheld until canonical context registries and mapping rules exist.
- Only claims with eligible review/source evidence in the approved projection can be returned.

A claim match is an evidence candidate, not a diagnosis. A stage-specific claim never matches an observation whose historical stage snapshot is NULL. The current mutable cycle stage is not used to backfill history. The API response labels the matching policy as `exact_known_dimensions_only` and surfaces the dimensions that remain unsupported.

Verification includes a PostgreSQL integration fixture proving that a published, reviewed rice claim matches an observation with the corresponding historical stage and does not match a backdated observation with no recorded stage.
