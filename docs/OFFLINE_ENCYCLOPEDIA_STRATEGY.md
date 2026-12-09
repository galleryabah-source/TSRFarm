# Offline-First Plant Encyclopedia Strategy

**Decision:** The TSRFarm encyclopedia is a first-party, database-backed product capability. AI is an optional authoring, enrichment and analysis tool; it is not a runtime dependency for browsing established crop knowledge.

## 1. Product guarantee

When an AI provider is unavailable, rate-limited, disconnected or disabled:
- crop directory and taxonomy lookup continue to work;
- search by Indonesian/common/scientific name continues to work;
- published crop profiles and source citations remain available;
- curated cultivation overview and approved reference facts remain readable;
- users can still access previously synchronized crop reference data in the client cache, where that cache has been implemented.

The guarantee assumes the application API and PostgreSQL remain available. Database outage is a separate resilience concern and requires client cache/backup/recovery controls.

## 2. Separation of responsibilities

| Capability | Primary source | Requires AI? |
|---|---|---:|
| Crop directory and accepted names | PostgreSQL crop catalog/profile | No |
| Synonyms and local names | PostgreSQL crop profile | No |
| Published profile content | PostgreSQL curated records | No |
| Search and filters | PostgreSQL full-text/relational indexes | No |
| Citations and review status | PostgreSQL source/review records | No |
| New source discovery | Curator workflow / ChatGPT research | Optional |
| Draft extraction and summarization | AI-assisted offline ingestion pipeline | Optional |
| Diagnosis from images | AI worker or separate deterministic rules | Yes for model-based inference |
| Contextual natural-language advice | AI provider | Yes |
| Crop reminders and deterministic care schedule | Application rules and stored templates | No |

## 3. Runtime architecture

Web/mobile client → authenticated TSRFarm API → PostgreSQL published crop catalog and profile → deterministic search/ranking → response with source citations.

The request path must not call an LLM to answer ordinary crop-directory or encyclopedia queries. No embeddings, vector database, API key or external AI provider is required for baseline search.

AI calls are isolated behind an optional adapter and asynchronous worker. Provider timeout or outage must not fail non-AI endpoints. Use circuit breakers, bounded retries and separate queues so AI failures cannot block crop lookup, planting-cycle records or farm operations.

## 4. Search contract

Initial search uses PostgreSQL full-text search (tsvector + GIN), exact code/name matching, common-name aliases and relational filters. Search must filter to published records for end users. Editorial and agronomy review queues are available only to authorized reviewers.

Recommended search inputs:
- Indonesian/local/common name;
- accepted scientific name and synonym;
- crop group/family;
- intended use;
- profile status and source freshness for reviewer interfaces.

Add trigram/fuzzy matching only after measuring recall and query performance. Add vector embeddings only if an evaluation demonstrates material improvement over deterministic search. Embeddings are derived and rebuildable; they are never the canonical knowledge store.

## 5. Content package and database deployment

Every encyclopedia release is a versioned, idempotent data package:
1. Research and identify authoritative sources.
2. Capture source metadata, usage rights and exact page/section/taxon locator.
3. Prepare structured crop records and atomic claims.
4. Validate taxonomy, names, units, duplicates and citations.
5. Classify evidence and agronomic risk.
6. Stage as draft/editorial review; never silently publish.
7. Obtain required editorial/agronomy/regulatory approval.
8. Deploy through reviewed SQL seed/data migration or an authenticated importer.
9. Verify counts, referential integrity, search behavior and published visibility.
10. Record release version, checksum, commit, source snapshot and reviewer.

Seed/import must be idempotent and must never overwrite a manually curated profile without an explicit revision. Use immutable revisions for published knowledge.

## 6. Source policy

Initial source candidates include:
- Kew Plants of the World Online / WCVP for botanical names, synonymy and taxonomic status.
- FAO ECOCROP for crop ecological requirements and uses.
- FAO AGROVOC for multilingual agricultural vocabulary and semantic concepts.
- Indonesian Ministry of Agriculture, BRMP/BRIN, universities and extension publications for local cultivation context.
- Peer-reviewed research for crop-, cultivar-, location- and method-specific claims.

Record source provenance and license. A landing page or database homepage is not species-level evidence. Before publishing a species claim, capture the exact source record and relevant page/section. Do not republish copyrighted full documents or images without permission.

## 7. All-crop scope and rollout

The taxonomy is open-ended and covers cereals, pseudocereals, legumes, vegetables, fruits, roots/tubers, oilseeds, plantation crops, spices, medicinal/aromatic plants, ornamentals, forage, forestry/agroforestry, aquatic crops and mushrooms.

Build coverage progressively:
- **Batch 1:** Indonesian horticulture starter directory.
- **Batch 2:** staple food crops and legumes (rice, maize, cassava, sweet potato, soybean, peanut, mung bean and other locally relevant staples).
- **Batch 3:** fruits and plantation crops.
- **Batch 4:** spices, medicinal/aromatic, ornamentals, forage and forestry/agroforestry.
- **Batch 5:** deeper crop profiles, cultivars, growth stages, ecology, nutrition, pests/diseases, harvest and post-harvest.

Do not claim full encyclopedia coverage based on a starter batch. Track coverage by crop group, profile completeness, source validation and review level.

## 8. Safety and publication

Taxonomy and non-prescriptive descriptions are lower risk but still need source validation. Fertilizer rates, pesticide doses, mixing, intervals, pre-harvest/re-entry intervals and regulatory permissions are high risk. AI extraction alone must never publish such advice. Require qualified review and current local label/regulatory verification.

## 9. Client cache

For mobile/offline field use, cache versioned published profiles and taxonomy snapshots. Cache metadata includes dataset version, generated timestamp and expiry/revalidation policy. The app must clearly label cached content and its last synchronization time. Sync updates incrementally; do not delete the last known-good snapshot until a new snapshot has passed validation.

## 10. Acceptance criteria

- Encyclopedia search succeeds with AI provider disabled and no AI credentials configured.
- API does not call an AI provider for published profile lookup.
- Search results are sourced from PostgreSQL and include citation metadata.
- Draft/unreviewed profiles are not visible in public retrieval.
- Seed/import can be run repeatedly without duplicate crop or source records.
- CI builds schema from an empty PostgreSQL database, loads starter seed and verifies search.
- AI outage tests show ordinary crop lookup and core farm workflows remain healthy.
