-- Narrow read model for approved, current, source-backed agronomy claims.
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

CREATE VIEW approved_agronomy_evidence AS
WITH latest_claim_review AS (
  SELECT DISTINCT ON (target_id) target_id,review_level,decision,reviewed_at
  FROM knowledge_reviews WHERE target_type='claim'
  ORDER BY target_id,reviewed_at DESC,id DESC
), latest_revision_review AS (
  SELECT DISTINCT ON (target_id) target_id,review_level,decision,reviewed_at
  FROM knowledge_reviews WHERE target_type='revision'
  ORDER BY target_id,reviewed_at DESC,id DESC
), supporting_sources AS (
  SELECT kcs.claim_id,
    jsonb_agg(
      jsonb_build_object(
        'document',kd.title,'source',ks.title,'publisher',ks.publisher,
        'url',ks.canonical_url,'locator',kcs.locator,
        'trustTier',ks.trust_tier,'documentVersion',kdv.content_sha256
      ) ORDER BY ks.trust_tier,ks.title,kcs.locator
    ) AS sources
  FROM knowledge_claim_sources kcs
  JOIN knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
  JOIN knowledge_documents kd ON kd.id=kdv.document_id
  JOIN knowledge_sources ks ON ks.id=kd.source_id
  WHERE kcs.relationship='supports' AND ks.status='active'
  GROUP BY kcs.claim_id
)
SELECT
  kc.id AS claim_id,kc.crop_id,kc.crop_variety_id,kc.growth_stage_id,kc.applicability,kc.claim_type,kc.statement,
  kc.value_numeric,kc.range_min,kc.range_max,kc.value_text,kc.unit_code,
  kc.evidence_class,kc.risk_class,kc.confidence,kc.valid_from,kc.valid_until,
  kt.topic_code,kt.domain,kr.revision_no,kr.effective_from,kr.effective_until,
  lcr.review_level AS claim_review_level,lrr.review_level AS revision_review_level,
  ss.sources
FROM knowledge_claims kc
JOIN knowledge_topics kt ON kt.id=kc.topic_id
JOIN knowledge_revision_claims krc ON krc.claim_id=kc.id
JOIN knowledge_revisions kr ON kr.id=krc.revision_id
LEFT JOIN latest_claim_review lcr ON lcr.target_id=kc.id
LEFT JOIN latest_revision_review lrr ON lrr.target_id=kr.id
JOIN supporting_sources ss ON ss.claim_id=kc.id
WHERE kt.domain IN ('soil','nutrition')
  AND kc.workflow_status='approved'
  AND kr.status='published'
  AND (kc.valid_from IS NULL OR kc.valid_from<=CURRENT_DATE)
  AND (kc.valid_until IS NULL OR kc.valid_until>=CURRENT_DATE)
  AND (kr.effective_from IS NULL OR kr.effective_from<=CURRENT_DATE)
  AND (kr.effective_until IS NULL OR kr.effective_until>=CURRENT_DATE)
  AND (lcr.target_id IS NULL OR lcr.decision='approved')
  AND (lrr.target_id IS NULL OR lrr.decision='approved')
  AND (kc.risk_class<>'high' OR (lcr.review_level='R4' AND lcr.decision='approved'));

GRANT CREATE ON SCHEMA tsrfarm TO app_agronomy_evidence_reader;
ALTER VIEW approved_agronomy_evidence
  SET (security_barrier=true,security_invoker=false);
ALTER VIEW approved_agronomy_evidence OWNER TO app_agronomy_evidence_reader;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_agronomy_evidence_reader;
GRANT SELECT ON TABLE approved_agronomy_evidence TO app_runtime;

COMMIT;
