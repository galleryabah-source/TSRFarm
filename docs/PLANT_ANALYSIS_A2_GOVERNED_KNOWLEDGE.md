# Plant Analysis Engine — A2 Governed Plant-Health Knowledge Contract

**Status:** Design contract only; no migration, database view, API behavior or knowledge publication is changed by this document.  
**Depends on:** A0/A1 evidence inventory and the A1 runtime snapshot in draft PR #230.  
**Canonical knowledge foundation:** migrations 0002–0004 and approved agronomy read model migration 0032.

## 1. Objective and boundary

A2 provides a governed, source-backed plant-health knowledge projection for the deterministic Plant Analysis Engine. It makes existing curated knowledge usable for differential analysis without broadening the existing `approved_agronomy_evidence` view, weakening publication controls, or treating unreviewed material as canonical truth.

A2 is a read-only projection over platform-managed knowledge. It does not:
- ingest, edit, approve, publish or withdraw knowledge;
- create diagnoses, rank causes, calculate probabilities or recommend treatment;
- call an LLM, embedding service, external provider or vector database;
- turn a claim into a universal rule outside its recorded applicability;
- expose tenant data or private source content beyond its permitted usage terms.

The engine must remain useful when AI, weather, GIS, IoT and all external adapters are disabled.

## 2. Verified existing knowledge schema

The canonical knowledge foundation already provides:

- `knowledge_sources`: source type, publisher, canonical URL/DOI, license/access terms, publication date, trust tier and source status.
- `knowledge_documents` and `knowledge_document_versions`: document identity, language, publication date, immutable content hash, retrieval timestamp and usage permission.
- `knowledge_topics`: controlled topic code and domain. Supported domains include `pest`, `disease`, `disorder`, `treatment`, `safety`, `cultivation` and others.
- `knowledge_claims`: claim type, crop, optional variety/stage, country/region, cultivation/soil/climate context, structured applicability JSON, evidence class, risk class, workflow status and validity dates.
- `knowledge_claim_sources`: source-version locator and relationship (`supports`, `contradicts`, `contextualizes`).
- `knowledge_revisions` and `knowledge_revision_claims`: versioned topic release, applicability, effective dates and publication lifecycle.
- `knowledge_reviews`: target-specific review level, decision, reviewer, rationale and timestamp.

Migration 0032 deliberately limits `approved_agronomy_evidence` to `soil` and `nutrition`. A2 must create a separate read model; it must not expand or weaken that existing view.

## 3. Projection contract

**Proposed read model:** `approved_plant_health_evidence`

It should expose one row per published claim/revision pair, with:
- claim ID, topic code/domain and claim type;
- statement and structured value fields;
- crop, variety and growth-stage applicability;
- country and region applicability;
- cultivation, soil and climate context;
- applicability JSON in its original structured form;
- evidence class and risk class;
- claim validity and revision effective dates;
- revision ID/number and publication metadata;
- claim and revision review levels, decisions and timestamps;
- all active source citations, retaining each citation relationship;
- source trust tier, document version hash, usage permission, locator and public canonical URL/DOI where permitted.

The projection must retain both supporting and contradicting citations. A contradictory citation must never be discarded merely because another source supports the claim. Contextual citations remain separately labelled.

## 4. Eligibility and review gates

A row is eligible only when all of these conditions hold:

1. The claim is attached to a published revision and the revision is not withdrawn or superseded for the selected effective date.
2. Claim workflow status is `approved`.
3. Claim domain is one of `pest`, `disease` or `disorder`; other domains remain outside the first plant-health projection unless separately approved.
4. Claim type is `diagnostic` or `descriptive`. Recommendation, regulatory, safety and economic claim types are excluded from A2's diagnostic evidence projection.
5. A claim has a non-null crop identity. A global claim without a crop identity cannot be used to diagnose a crop.
6. The latest claim review is explicitly `approved` at level R3 or R4.
7. The latest revision review is explicitly `approved` at a level equal to or above the revision's `required_review_level`, and at least R3 for this projection.
8. High-risk claims require an explicitly approved R4 claim review and R4-or-higher revision review.
9. At least one active source with an eligible citation relationship is present. Source status, document version hash, locator and usage permission must be retained.
10. Claim and revision effective dates are evaluated against the A1 snapshot's explicit `asOfDate`, not an implicit database `CURRENT_DATE`.

A missing review is not an approval. A newer `changes_requested`, `rejected` or `withdrawn` review supersedes an older approval for eligibility purposes. Source trust tier is displayed as provenance metadata; it is not silently converted into a probability or an undocumented universal cutoff.

## 5. Applicability matching

Applicability is evaluated by the deterministic API layer against the A1 snapshot. The SQL projection publishes reviewed candidate claims; it does not assert that every returned claim applies to every farm.

| Dimension | Matching rule |
|---|---|
| Crop | Required exact crop ID match |
| Variety | Exact variety match when specified; crop-wide claims remain labelled as broader scope |
| Growth stage | Exact historical observation stage when specified; a missing historical stage cannot match a stage-specific claim |
| Country | Exact country-code match when specified; unknown farm country cannot match a country-scoped claim |
| Region | Exact canonical region-code match when specified; no fuzzy locality inference |
| Cultivation system | Exact match when specified; unknown system cannot match a system-scoped claim |
| Soil/climate context | Match only from recorded, provenance-bearing context; missing context remains unknown |
| Effective dates | Both claim validity and revision effective interval must contain the A1 snapshot date |

Null applicability means the source does not specify that dimension; it must be represented as a broader or unspecified scope, not rewritten as verified crop/variety/stage-specific evidence. The engine must expose the specificity level used for every match.

### Applicability JSON contract

Before publication, the editorial pipeline must validate a versioned JSON shape. Initial supported keys should be limited to:
- `schemaVersion`;
- `symptomCodes`;
- `affectedPlantParts`;
- `hostScope`;
- `environmentalConditions`;
- `requiredEvidence`;
- `exclusionCriteria`;
- `diagnosticTests`;
- `geographicScopes`;
- `seasonality`.

Unknown keys are preserved for editorial review but are not executable matching conditions. No free-form natural-language field is treated as a deterministic rule.

## 6. Proposed database security design

The implementation should follow the security pattern used by migration 0032:

- Create a dedicated `app_plant_health_evidence_reader` role with `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION` and `NOINHERIT`.
- Grant this role SELECT only on the required platform-curated knowledge tables.
- Own the security-barrier view with the dedicated reader role.
- Grant `app_runtime` SELECT on the view only; do not grant runtime writes to knowledge tables or the projection.
- Preserve the existing publication trigger and all current approval requirements.
- Add a migration smoke test proving the runtime can SELECT the projection but cannot write knowledge claims, reviews, revisions or sources.
- Add a forced-RLS and privilege audit to ensure no tenant-owned data is introduced into this global projection.

The view must not become a tenant-specific cache or a path to privileged knowledge writes.

## 7. API matching response

The A2 API adapter should accept only the trusted A1 snapshot context and return:

- `matchedClaims[]` with claim/revision identity, statement, domain, risk, evidence class, review levels, effective interval, applicability specificity and citations;
- `excludedClaims[]` only as bounded reason codes/counts when operationally useful, without leaking restricted source content;
- `matchingContext` showing which crop, variety, historical stage, geography and cultivation fields were actually known;
- `coverage` indicating missing dimensions, no eligible claims, conflicting citations or incomplete source lineage.

Every claim match must be explainable by a deterministic list of matched dimensions. No fuzzy matching, hidden defaults or model-generated applicability are allowed.

## 8. Conflict and abstention rules

- Supporting and contradicting source relationships are both returned.
- Conflicting claims are not collapsed into one statement. They remain separate with revision, date, scope and source provenance.
- If two eligible claims conflict for the same scope, the engine marks a knowledge conflict and abstains from using that proposition as a deterministic rule until editorial resolution.
- A narrower, more specific claim may take precedence only when its applicability is explicitly narrower and all required dimensions are known. This precedence rule must be versioned and tested.
- Absence of a matching claim means `no_eligible_knowledge`, not proof that a cause is absent.
- Unreviewed, expired, withdrawn, source-inactive or under-sourced material is never used as a diagnostic rule.

## 9. A2 acceptance tests

A2 is not accepted until automated tests prove:

1. Only published revisions and approved claims enter the projection.
2. Missing or insufficient R3/R4 reviews exclude claims.
3. A high-risk claim without R4 approval is excluded.
4. Latest review decisions supersede older approvals.
5. Withdrawn/inactive sources and claims without source locators are excluded.
6. Both `supports` and `contradicts` citations are retained and correctly labelled.
7. Crop, variety, historical stage, country, region and cultivation-system matching is exact and explainable.
8. Missing stage/geography/system never matches a claim requiring that dimension.
9. Effective-date boundaries are evaluated against a supplied snapshot date and are repeatable.
10. The runtime role can read the projection but cannot mutate any knowledge object.
11. The existing soil/nutrition view remains unchanged.
12. No AI, network provider or embedding service is required.

## 10. Implementation sequence

1. Review and approve this contract.
2. Build migration for the dedicated reader role and separate plant-health projection.
3. Add migration and privilege tests, including publication/review gate tests.
4. Add a deterministic applicability matcher with explicit reason codes.
5. Integrate the matcher into the A1 snapshot as a separately versioned A2 section.
6. Add conflict and no-eligible-knowledge coverage tests.
7. Keep the feature behind a controlled rollout until agronomy review and API acceptance are complete.

**Non-goal:** This A2 contract does not authorize a diagnosis, treatment recommendation, automatic care task, knowledge publication, production migration or deployment.
