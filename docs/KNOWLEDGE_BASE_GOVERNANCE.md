# Agricultural Knowledge Base Governance

**Scope:** All crop groups and cultivation systems  
**Canonical principle:** sourced, applicable, versioned, reviewable knowledge

## 1. Coverage
The catalog is designed for food crops, horticulture, fruit, plantation crops, spices, medicinal/aromatic crops, ornamentals, forestry/agroforestry and other locally relevant cultivated plants. Taxonomy is extensible; do not assume one fixed crop list is complete.

## 2. Knowledge domains
- Taxonomy, accepted scientific name, synonyms and local names.
- Species, cultivar/variety, breeding and seed characteristics.
- Growth stages, phenology and crop-cycle duration.
- Climate, soil, water, light and cultivation-system requirements.
- Land preparation, propagation, planting and spacing.
- Nutrient requirements, fertilizer materials and application context.
- Irrigation, pruning, training, pollination and crop care.
- Pests, diseases, disorders, symptoms and differential diagnosis.
- Integrated pest management and legally registered treatment options.
- Harvest maturity, yield, quality, post-harvest and storage.
- Toxicity, worker safety, environmental impacts and residue/PHI/REI constraints.
- Economics and regional production practices where evidence exists.

## 3. Source hierarchy
Prefer primary and authoritative sources:
1. Peer-reviewed research and systematic reviews.
2. Government agricultural agencies, official technical guidance and regulatory registries.
3. Universities, agricultural research institutes and extension publications.
4. Recognized international organizations and standards bodies.
5. Reputable technical publishers and documented field trials.
6. Expert-reviewed local knowledge with location, method and date.
7. Community/user submissions as leads, never authoritative evidence by themselves.

Record the actual source and license/usage conditions. Accessibility does not imply permission to republish full text or images. Store bibliographic metadata, permitted excerpts, derived structured facts and citations; respect copyright and source access terms.

## 4. Evidence and confidence
Each claim must carry evidence class, source links, publication date, retrieval date, geography, crop/variety, production system, growth stage, method and limitations. Distinguish research findings, official recommendations, field observations, expert opinion and model-generated hypotheses.

Do not collapse conflicting studies into one universal number. Store ranges and applicability; represent uncertainty and disagreement explicitly.

## 5. Review levels
- **R0 — Captured:** source metadata only.
- **R1 — Extracted:** machine-extracted draft; not user-facing advice.
- **R2 — Editorially checked:** taxonomy, citations, units and applicability checked.
- **R3 — Agronomy approved:** expert validates agronomic interpretation.
- **R4 — Regulatory/safety approved:** required for regulated products, pesticide use, safety-critical rates and legal restrictions.

Only approved levels may be surfaced, and only at the level appropriate to their risk. High-impact treatment advice requires qualified review, local applicability and current regulatory verification.

## 6. Risk classes
- **Low:** taxonomy, general morphology, non-prescriptive descriptions.
- **Medium:** stage durations, environmental ranges, nutrient interpretation and general cultivation methods.
- **High:** fertilizer rates, pesticide/biocontrol dose, application interval, mixing, withdrawal/pre-harvest interval, re-entry interval, toxicity, legal use and emergency response.

High-risk content must never be published from model extraction alone. Require qualified review, local applicability and current authoritative label/regulatory evidence.

## 7. Version and lifecycle
Knowledge is versioned and append-oriented. New evidence creates a candidate revision. Approved revisions supersede but do not overwrite prior published versions. Preserve reviewer, approval timestamp, effective date, supersession reason and source lineage. Allow withdrawal when evidence is unsafe, obsolete or invalid.

## 8. Regional applicability
A recommendation must declare applicable country/region, climate/altitude if relevant, soil, irrigation, cultivar, protected/open field and growth stage when these factors affect validity. Indonesia is a priority deployment context, but do not generalize one province's practice to all regions.

## 9. User-facing presentation
Display source citations, review status, applicability, last-reviewed date and uncertainty. Distinguish general educational content from a recommendation tailored to a particular farm. A diagnosis is not proof; provide differential possibilities and request missing observations where needed.

## 10. Governance metrics
Track source coverage, percentage of claims with citations, review backlog, overdue reviews, conflicting claims, withdrawn revisions, reviewer turnaround, high-risk claims lacking approval and broken source links.


## 11. Database-enforced publication gate

The PostgreSQL publication guard is the final enforcement boundary, not a replacement for the reviewer workflow:

- A revision must have an approved revision review at or above its declared `required_review_level`.
- Every claim attached to a published revision must be in `approved` workflow state and have at least one source locator.
- A claim marked `high` risk must additionally have an approved claim-level R4 review.
- Empty revisions and direct INSERTs with `published` status are rejected.
- Publication and the related evidence must be tested against the database trigger in disposable PostgreSQL CI.

The regression contract is maintained in `database/tests/knowledge_maintenance_schema_smoke.sql`. Its high-risk test proves that an R2 revision review cannot publish a high-risk claim without claim-level R4 approval, and that publication succeeds after the R4 evidence is recorded.

This database gate does not certify the substantive correctness of an agronomy recommendation. Qualified review, current jurisdiction-specific source validation, applicability and ongoing freshness checks remain mandatory.
