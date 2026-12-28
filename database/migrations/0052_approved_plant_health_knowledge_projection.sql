-- Smart Tani AI
-- Migration: 0052_approved_plant_health_knowledge_projection
-- Separate governed diagnostic knowledge projection. Does not widen the
-- existing soil/nutrition-only approved_agronomy_evidence view.

BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_agronomy_evidence_reader') THEN
    CREATE ROLE app_agronomy_evidence_reader NOLOGIN;
  END IF;
END;
$role$;

ALTER ROLE app_agronomy_evidence_reader
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

REVOKE ALL ON SCHEMA tsrfarm FROM app_agronomy_evidence_reader;
GRANT USAGE ON SCHEMA tsrfarm TO app_agronomy_evidence_reader;
GRANT SELECT ON TABLE
  knowledge_claims,knowledge_topics,knowledge_revision_claims,knowledge_revisions,
  knowledge_reviews,knowledge_claim_sources,knowledge_document_versions,
  knowledge_documents,knowledge_sources
TO app_agronomy_evidence_reader;

CREATE VIEW approved_plant_health_knowledge_evidence AS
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
source_evidence AS (
  SELECT
    kcs.claim_id,
    jsonb_agg(
      jsonb_build_object(
        'document',kd.title,
        'source',ks.title,
        'publisher',ks.publisher,
        'sourceType',ks.source_type,
        'url',ks.canonical_url,
        'doi',ks.doi,
        'locator',kcs.locator,
        'trustTier',ks.trust_tier,
        'documentVersionSha256',kdv.content_sha256,
        'usagePermission',kdv.usage_permission,
        'publicationDate',kd.publication_date
      ) ORDER BY ks.trust_tier,ks.title,kcs.locator
    ) FILTER (WHERE kcs.relationship='supports') AS supporting_sources,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'document',kd.title,
          'source',ks.title,
          'publisher',ks.publisher,
          'url',ks.canonical_url,
          'doi',ks.doi,
          'locator',kcs.locator,
          'trustTier',ks.trust_tier,
          'documentVersionSha256',kdv.content_sha256
        ) ORDER BY ks.trust_tier,ks.title,kcs.locator
      ) FILTER (WHERE kcs.relationship='contradicts'),
      '[]'::jsonb
    ) AS contradicting_sources,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'document',kd.title,
          'source',ks.title,
          'publisher',ks.publisher,
          'url',ks.canonical_url,
          'locator',kcs.locator,
          'trustTier',ks.trust_tier
        ) ORDER BY ks.trust_tier,ks.title,kcs.locator
      ) FILTER (WHERE kcs.relationship='contextualizes'),
      '[]'::jsonb
    ) AS contextual_sources
  FROM knowledge_claim_sources kcs
  JOIN knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
  JOIN knowledge_documents kd ON kd.id=kdv.document_id
  JOIN knowledge_sources ks ON ks.id=kd.source_id
  WHERE ks.status='active'
    AND kdv.usage_permission IN ('derived_facts','licensed_excerpt','licensed_fulltext')
  GROUP BY kcs.claim_id
)
SELECT
  kc.id AS claim_id,
  kc.crop_id,
  kc.crop_variety_id,
  kc.growth_stage_id,
  kc.claim_type,
  kc.statement,
  kc.value_numeric,
  kc.range_min,
  kc.range_max,
  kc.value_text,
  kc.unit_code,
  kc.country_code,
  kc.region_code,
  kc.cultivation_system,
  kc.soil_context,
  kc.climate_context,
  kc.applicability,
  kc.evidence_class,
  kc.risk_class,
  kc.valid_from,
  kc.valid_until,
  kt.topic_code,
  kt.domain,
  kr.id AS revision_id,
  kr.revision_no,
  kr.required_review_level,
  kr.effective_from,
  kr.effective_until,
  lcr.review_level AS claim_review_level,
  lcr.reviewed_at AS claim_reviewed_at,
  lrr.review_level AS revision_review_level,
  lrr.reviewed_at AS revision_reviewed_at,
  se.supporting_sources,
  se.contradicting_sources,
  se.contextual_sources
FROM knowledge_claims kc
JOIN knowledge_topics kt ON kt.id=kc.topic_id
JOIN knowledge_revision_claims krc ON krc.claim_id=kc.id
JOIN knowledge_revisions kr ON kr.id=krc.revision_id
JOIN latest_claim_review lcr ON lcr.target_id=kc.id
JOIN latest_revision_review lrr ON lrr.target_id=kr.id
JOIN source_evidence se ON se.claim_id=kc.id
WHERE kt.domain IN ('pest','disease','disorder')
  AND kc.claim_type IN ('descriptive','diagnostic')
  AND kc.workflow_status='approved'
  AND kr.status='published'
  AND lcr.decision='approved'
  AND lrr.decision='approved'
  AND substring(lcr.review_level FROM 2)::integer >=
      GREATEST(
        substring(kr.required_review_level FROM 2)::integer,
        CASE kc.risk_class WHEN 'high' THEN 4 WHEN 'medium' THEN 3 ELSE 2 END
      )
  AND substring(lrr.review_level FROM 2)::integer >=
      substring(kr.required_review_level FROM 2)::integer
  AND (kc.valid_from IS NULL OR kc.valid_from<=CURRENT_DATE)
  AND (kc.valid_until IS NULL OR kc.valid_until>=CURRENT_DATE)
  AND (kr.effective_from IS NULL OR kr.effective_from<=CURRENT_DATE)
  AND (kr.effective_until IS NULL OR kr.effective_until>=CURRENT_DATE)
  AND jsonb_array_length(se.supporting_sources)>0;

GRANT CREATE ON SCHEMA tsrfarm TO app_agronomy_evidence_reader;
ALTER VIEW approved_plant_health_knowledge_evidence
  SET (security_barrier=true,security_invoker=false);
ALTER VIEW approved_plant_health_knowledge_evidence
  OWNER TO app_agronomy_evidence_reader;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_agronomy_evidence_reader;
GRANT SELECT ON TABLE approved_plant_health_knowledge_evidence TO app_runtime;

COMMENT ON VIEW approved_plant_health_knowledge_evidence IS
  'Governed, source-backed plant-health diagnostic knowledge. Excludes treatment recommendations, unreviewed claims, inactive sources, metadata-only documents and expired applicability.';

COMMIT;
