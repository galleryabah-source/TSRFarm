# Agricultural Knowledge Lifecycle

## 1. Pipeline
Discover → fetch → register source → checksum/archive permitted artifact → extract candidate claims → normalize taxonomy/units → deduplicate → compare with current version → assess evidence and risk → expert review → publish immutable revision → monitor freshness → supersede or withdraw.

## 2. Separation of records
- **Source:** bibliographic identity, publisher, URL/DOI, license, publication date and retrieval metadata.
- **Document:** logical work such as a paper, manual or extension guide.
- **Document version:** immutable retrieved/parsed edition and checksum.
- **Claim:** atomic statement with value/range, unit, subject, context and evidence links.
- **Knowledge revision:** coherent approved snapshot for a topic or crop.
- **Chunk/embedding:** derived search index, rebuildable from approved source content.
- **Review:** reviewer decision, rationale, scope and timestamp.
- **Ingestion run:** reproducible pipeline execution with input/output counts and errors.

## 3. Extraction requirements
AI extraction must return schema-validated structured data, exact supporting passages/page/section locators where permitted, source identifiers, uncertainty and risk classification. Reject claims without source anchors. Do not invent citations, units, local registration status or numerical rates.

## 4. Conflict resolution
Compare claims by crop taxonomy, cultivar, geography, cultivation system, growth stage, measurement method, unit, study design and publication date. Preserve multiple applicable claims if contexts differ. Route unresolved contradictions to agronomy review; never silently average incompatible results.

## 5. Publication transaction
Publication must atomically:
1. Confirm required review level and reviewer authority.
2. Confirm source and claim references are valid.
3. Create immutable revision and claim links.
4. Mark prior revision superseded where appropriate.
5. Write audit event and outbox event.
6. Commit before search indexes or caches are refreshed.

If index refresh fails, retry from the outbox; do not roll back an already published authoritative revision solely because a derived index is unavailable.

## 6. Freshness and re-review
Set review intervals by volatility and risk. Regulatory registrations and product labels require short, jurisdiction-aware revalidation; taxonomy and stable morphology can have longer intervals. A due date is a review trigger, not automatic invalidation. Withdraw or flag content when a source is retracted, a regulation changes, a product registration expires or a safety alert is issued.

## 7. Search and retrieval
Only approved content is eligible for production retrieval. Filter by crop, variety, location, stage, cultivation system, date and review status before semantic ranking. Keep source citations in the retrieved payload. Vector search is optional and must not replace structured filters or keyword retrieval.

## 8. Reproducibility
Persist pipeline version, model/provider/version, prompt/template version, parser version, source checksum, extraction timestamp and reviewer decisions. Reprocessing creates a new candidate run, not a rewrite of approved history.
