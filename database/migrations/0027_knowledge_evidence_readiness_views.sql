-- TSRFARM agronomy intelligence evidence readiness read models.
-- Migration: 0027_knowledge_evidence_readiness_views
-- Provides transparent editorial evidence status; it does not publish content.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE OR REPLACE VIEW knowledge_claim_evidence_status WITH (security_barrier=true, security_invoker=false) AS
SELECT
  kc.id AS claim_id,
  kc.topic_id,
  kc.crop_id,
  kc.claim_type,
  kc.risk_class,
  kc.workflow_status,
  kc.evidence_class,
  kc.confidence,
  COALESCE(source_stats.source_count,0)::integer AS source_count,
  COALESCE(review_stats.approved_review_level,0)::integer AS approved_review_level,
  COALESCE(review_stats.has_approved_r4_review,false) AS has_approved_r4_review,
  (
    kc.workflow_status='approved'
    AND COALESCE(source_stats.source_count,0)>0
    AND (kc.risk_class<>'high' OR COALESCE(review_stats.has_approved_r4_review,false))
  ) AS publication_ready
FROM knowledge_claims kc
LEFT JOIN LATERAL (
  SELECT count(*) AS source_count
  FROM knowledge_claim_sources kcs
  JOIN knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
  JOIN knowledge_documents kd ON kd.id=kdv.document_id
  JOIN knowledge_sources ks ON ks.id=kd.source_id
  WHERE kcs.claim_id=kc.id
    AND ks.status='active'
) source_stats ON true
LEFT JOIN LATERAL (
  SELECT
    max(substring(kr.review_level FROM 2)::integer)
      FILTER (WHERE kr.decision='approved') AS approved_review_level,
    bool_or(kr.decision='approved' AND kr.review_level='R4') AS has_approved_r4_review
  FROM knowledge_reviews kr
  WHERE kr.target_type='claim' AND kr.target_id=kc.id
) review_stats ON true;

COMMENT ON VIEW knowledge_claim_evidence_status IS
  'Editorial read model. A claim is publication-ready only when approved, backed by at least one active source document version, and (for high-risk claims) approved by an R4 review.';

CREATE OR REPLACE VIEW knowledge_revision_evidence_status WITH (security_barrier=true, security_invoker=false) AS
SELECT
  kr.id AS revision_id,
  kr.topic_id,
  kr.revision_no,
  kr.status,
  kr.required_review_level,
  COALESCE(claim_stats.claim_count,0)::integer AS claim_count,
  COALESCE(claim_stats.not_ready_count,0)::integer AS not_ready_count,
  COALESCE(claim_stats.high_risk_claim_count,0)::integer AS high_risk_claim_count,
  COALESCE(claim_stats.high_risk_without_r4_count,0)::integer AS high_risk_without_r4_count,
  COALESCE(review_stats.has_required_revision_review,false) AS has_required_revision_review,
  (
    COALESCE(claim_stats.claim_count,0)>0
    AND COALESCE(claim_stats.not_ready_count,0)=0
    AND COALESCE(review_stats.has_required_revision_review,false)
  ) AS publication_ready
FROM knowledge_revisions kr
LEFT JOIN LATERAL (
  SELECT
    count(*) AS claim_count,
    count(*) FILTER (WHERE NOT kces.publication_ready) AS not_ready_count,
    count(*) FILTER (WHERE kc.risk_class='high') AS high_risk_claim_count,
    count(*) FILTER (WHERE kc.risk_class='high' AND NOT kces.has_approved_r4_review) AS high_risk_without_r4_count
  FROM knowledge_revision_claims krc
  JOIN knowledge_claims kc ON kc.id=krc.claim_id
  JOIN knowledge_claim_evidence_status kces ON kces.claim_id=kc.id
  WHERE krc.revision_id=kr.id
) claim_stats ON true
LEFT JOIN LATERAL (
  SELECT bool_or(
    krw.decision='approved'
    AND substring(krw.review_level FROM 2)::integer >= substring(kr.required_review_level FROM 2)::integer
  ) AS has_required_revision_review
  FROM knowledge_reviews krw
  WHERE krw.target_type='revision' AND krw.target_id=kr.id
) review_stats ON true;

COMMENT ON VIEW knowledge_revision_evidence_status IS
  'Editorial read model for revision publication gates. It exposes claim evidence gaps, R4 gaps and required revision review state without changing publication status.';

COMMIT;
