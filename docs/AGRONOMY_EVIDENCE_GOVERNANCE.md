# Agronomy Intelligence — Evidence and Governance Contract

## Objective

Build an offline-capable plant knowledge foundation that remains useful without an AI provider. AI is an optional reasoning layer over reviewed, versioned agronomy knowledge—not the source of truth.

## Knowledge lifecycle

`source registry → source version → candidate claim → evidence link → editorial review → agronomic review → approved revision → published read model`

Candidate data remains non-public until all required review gates pass. The published encyclopedia is served from PostgreSQL and can be searched without AI.

## Claim-level evidence

Each claim should retain:
- crop/taxon and variety applicability;
- growth stage and production context;
- geographic/climate applicability;
- claim text, units and measurable thresholds where applicable;
- source identifier, exact locator, publication/version date and retrieval date;
- evidence quality and confidence rationale;
- reviewer identity, review outcome and review timestamp;
- supersession/withdrawal lineage.

A source link alone is not proof that every claim in a profile is supported. Each material agronomic claim must be traceable to a specific source locator.

## Risk tiers

- **R1 — Informational:** taxonomy, general plant description.
- **R2 — Routine cultivation:** non-hazardous general care guidance.
- **R3 — Material operational impact:** nutrient, irrigation or pest-management guidance with meaningful cost/crop impact.
- **R4 — High risk:** pesticide/chemical use, food safety, worker safety, legal restrictions, withholding intervals or irreversible intervention.

R3/R4 require qualified human review. R4 publication requires claim-level evidence and explicit approval. AI-generated claims remain quarantined until reviewed. No autonomous publication or field actuation.

## Runtime behavior

- Retrieval selects only published, non-withdrawn revisions.
- If evidence is absent, stale or geographically inapplicable, return an explicit uncertainty state rather than inventing a recommendation.
- AI output must include claim references, source locators, applicability, confidence and limitations.
- Advice must be separated from recorded observations and actual treatment records.
- User feedback and field outcomes are evidence candidates, not automatic truth; they require validation before knowledge promotion.

## Current content baseline

The current starter catalog contains 26 E1/E2 candidate profiles. They are intentionally marked `editorial_review` / `needs_review`; do not present them as approved public recommendations. Expand the catalog only when source provenance and claim-level review capacity are available.

## Acceptance gates

- All candidate records are unpublished by default.
- Published view excludes draft, withdrawn and unreviewed revisions.
- Direct insert/update publication bypasses are blocked by database guards.
- Claim-level R4 evidence and approval are mandatory.
- Search works with AI provider disabled.
- Every AI-assisted answer can be traced to a published revision and source locator.


## Evidence readiness read models — migration 0027

Two database views provide an auditable editorial work queue without changing publication state:

- `knowledge_claim_evidence_status`: exposes active source count, approved review level, R4 approval and a computed `publication_ready` flag for each claim.
- `knowledge_revision_evidence_status`: exposes claim count, evidence gaps, high-risk claims without R4, required revision review and a computed publication readiness flag.

These views are derived from canonical claims, source document versions and review records. They do not grant publication rights and do not replace the INSERT/UPDATE publication guard. Candidate claims remain unpublished until the canonical review workflow changes their status through an authorized path.
