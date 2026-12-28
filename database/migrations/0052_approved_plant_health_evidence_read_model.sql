-- Separate governed read model for published plant-health knowledge.
-- A2: diagnostic/descriptive claims only; existing soil/nutrition view remains unchanged.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_plant_health_evidence_reader') THEN
    CREATE ROLE app_plant_health_evidence_reader NOLOGIN;
  END IF;
END;
$role$;

ALTER ROLE app_plant_health_evidence_reader
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
REVOKE ALL ON SCHEMA tsrfarm FROM app_plant_health_evidence_reader;
GRANT USAGE ON SCHEMA tsrfarm TO app_plant_health_evidence_reader;

GRANT SELECT ON TABLE
  knowledge_claims,knowledge_topics,knowledge_revision_claims,knowledge_revisions,
  knowledge_reviews,knowledge_claim_sources,knowledge_document_versions,
  knowledge_documents,knowledge_sources
TO app_plant_health_evidence_reader;

CREATE VIEW approved_plant_health_evidence AS
WITH latest_claim_review AS (
  SELECT DISTINCT ON (target_id)
    target_id,review_level,decision,reviewed_at
  FROM knowledge_reviews
  WHERE target_type='claim'
  ORDER BY target_id,reviewed_at DESC,id DESC
),
latest_revision_review AS (
  SELECT DISTINCT ON (target_id)
    target_id,review_level,decision,reviewed_at
  FROM knowledge_reviews
  WHERE target_type='revision'
  ORDER BY target_id,reviewed_at DESC,id DESC
),
citation_set AS (
  SELECT kcs.claim_id,
    bool_or(kcs.relationship='supports') AS has_supporting_source,
    jsonb_agg(
      jsonb_build_object(
        'relationship',kcs.relationship,
        'document',kd.title,
        'documentType',kd.document_type,
        'documentLanguage',kd.language_code,
        'source',ks.title,
        'publisher',ks.publisher,
        'sourceType',ks.source_type,
        'url',ks.canonical_url,
        'doi',ks.doi,
        'locator',kcs.locator,
        'trustTier',ks.trust_tier,
        'documentVersionId',kdv.id,
        'documentVersionSha256',kdv.content_sha256,
        'usagePermission',kdv.usage_permission,
        'publicationDate',kd.publication_date,
        'sourceLastCheckedAt',ks.last_checked_at
      ) ORDER BY ks.trust_tier,ks.title,kcs.relationship,kcs.locator
    ) AS citations
  FROM knowledge_claim_sources kcs
  JOIN knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
  JOIN knowledge_documents kd ON kd.id=kdv.document_id
  JOIN knowledge_sources ks ON ks.id=kd.source_id
  WHERE kcs.relationship IN ('supports','contradicts','contextualizes')
    AND ks.status='active'
  GROUP BY kcs.claim_id
)
SELECT
  kc.id AS claim_id,
  kc.topic_id,
  kt.topic_code,
  kt.title AS topic_title,
  kt.domain,
  kc.claim_type,
  kc.statement,
  kc.value_numeric,
  kc.range_min,
  kc.range_max,
  kc.value_text,
  kc.unit_code,
  kc.crop_id,
  kc.crop_variety_id,
  kc.growth_stage_id,
  kc.country_code,
  kc.region_code,
  kc.cultivation_system,
  kc.soil_context,
  kc.climate_context,
  kc.applicability AS claim_applicability,
  kc.evidence_class,
  kc.risk_class,
  kc.confidence AS source_asserted_confidence,
  kc.valid_from AS claim_valid_from,
  kc.valid_until AS claim_valid_until,
  kr.id AS revision_id,
  kr.revision_no,
  kr.required_review_level,
  kr.applicability AS revision_applicability,
  kr.effective_from,
  kr.effective_until,
  lcr.review_level AS claim_review_level,
  lcr.decision AS claim_review_decision,
  lcr.reviewed_at AS claim_reviewed_at,
  lrr.review_level AS revision_review_level,
  lrr.decision AS revision_review_decision,
  lrr.reviewed_at AS revision_reviewed_at,
  cs.citations
FROM knowledge_claims kc
JOIN knowledge_topics kt ON kt.id=kc.topic_id
JOIN knowledge_revision_claims krc ON krc.claim_id=kc.id
JOIN knowledge_revisions kr ON kr.id=krc.revision_id AND kr.topic_id=kc.topic_id
JOIN latest_claim_review lcr ON lcr.target_id=kc.id
JOIN latest_revision_review lrr ON lrr.target_id=kr.id
JOIN citation_set cs ON cs.claim_id=kc.id
WHERE kt.domain IN ('pest','disease','disorder')
  AND kc.claim_type IN ('diagnostic','descriptive')
  AND kc.crop_id IS NOT NULL
  AND kc.workflow_status='approved'
  AND kr.status='published'
  AND lcr.decision='approved'
  AND substring(lcr.review_level FROM 2)::integer >= 3
  AND lrr.decision='approved'
  AND substring(lrr.review_level FROM 2)::integer >= 3
  AND substring(lrr.review_level FROM 2)::integer >= substring(kr.required_review_level FROM 2)::integer
  AND (kc.risk_class<>'high' OR substring(lcr.review_level FROM 2)::integer >= 4)
  AND (kc.risk_class<>'high' OR substring(lrr.review_level FROM 2)::integer >= 4)
  AND cs.has_supporting_source;

GRANT CREATE ON SCHEMA tsrfarm TO app_plant_health_evidence_reader;
ALTER VIEW approved_plant_health_evidence
  SET (security_barrier=true,security_invoker=false);
ALTER VIEW approved_plant_health_evidence OWNER TO app_plant_health_evidence_reader;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_plant_health_evidence_reader;

GRANT SELECT ON TABLE approved_plant_health_evidence TO app_runtime;

COMMIT;
