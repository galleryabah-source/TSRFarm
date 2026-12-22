-- TSRFARM agronomy intelligence evidence readiness read models.
-- Migration: 0027_knowledge_evidence_readiness_views
-- Evidence status is derived from supporting sources and the current review sequence.
-- This migration does not publish content or grant publication rights.

BEGIN;
SET LOCAL search_path TO pg_catalog, tsrfarm, pg_temp;

CREATE OR REPLACE VIEW tsrfarm.knowledge_claim_evidence_status
WITH (security_barrier=true, security_invoker=false) AS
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
    AND COALESCE(review_stats.has_current_approval,true)
    AND (kc.risk_class<>'high' OR COALESCE(review_stats.has_approved_r4_review,false))
    AND (kc.valid_from IS NULL OR kc.valid_from <= CURRENT_DATE)
    AND (kc.valid_until IS NULL OR kc.valid_until >= CURRENT_DATE)
  ) AS publication_ready
FROM tsrfarm.knowledge_claims kc
LEFT JOIN LATERAL (
  SELECT count(*) AS source_count
  FROM tsrfarm.knowledge_claim_sources kcs
  JOIN tsrfarm.knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
  JOIN tsrfarm.knowledge_documents kd ON kd.id=kdv.document_id
  JOIN tsrfarm.knowledge_sources ks ON ks.id=kd.source_id
  WHERE kcs.claim_id=kc.id
    AND kcs.relationship='supports'
    AND ks.status='active'
) source_stats ON true
LEFT JOIN LATERAL (
  SELECT
    max(substring(kr.review_level FROM 2)::integer)
      FILTER (
        WHERE kr.decision='approved'
          AND NOT EXISTS (
            SELECT 1
            FROM tsrfarm.knowledge_reviews adverse
            WHERE adverse.target_type='claim'
              AND adverse.target_id=kc.id
              AND adverse.decision IN ('changes_requested','rejected','withdrawn')
              AND (adverse.reviewed_at, adverse.id) > (kr.reviewed_at, kr.id)
          )
      ) AS approved_review_level,
    COALESCE(bool_or(
      kr.decision='approved'
      AND kr.review_level='R4'
      AND NOT EXISTS (
        SELECT 1
        FROM tsrfarm.knowledge_reviews adverse
        WHERE adverse.target_type='claim'
          AND adverse.target_id=kc.id
          AND adverse.decision IN ('changes_requested','rejected','withdrawn')
          AND (adverse.reviewed_at, adverse.id) > (kr.reviewed_at, kr.id)
      )
    ),false) AS has_approved_r4_review,
    NOT EXISTS (
      SELECT 1
      FROM tsrfarm.knowledge_reviews adverse
      WHERE adverse.target_type='claim'
        AND adverse.target_id=kc.id
        AND adverse.decision IN ('changes_requested','rejected','withdrawn')
        AND NOT EXISTS (
          SELECT 1
          FROM tsrfarm.knowledge_reviews later_approval
          WHERE later_approval.target_type='claim'
            AND later_approval.target_id=kc.id
            AND later_approval.decision='approved'
            AND (later_approval.reviewed_at, later_approval.id) >
                (adverse.reviewed_at, adverse.id)
        )
    ) AS has_current_approval
  FROM tsrfarm.knowledge_reviews kr
  WHERE kr.target_type='claim' AND kr.target_id=kc.id
) review_stats ON true;

COMMENT ON VIEW tsrfarm.knowledge_claim_evidence_status IS
  'Evidence read model: only active supporting sources count; claim validity windows apply; adverse reviews invalidate prior approvals until a later approval; high-risk claims require a current R4 approval.';

CREATE OR REPLACE VIEW tsrfarm.knowledge_revision_evidence_status
WITH (security_barrier=true, security_invoker=false) AS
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
    kr.status IN ('approved','published')
    AND COALESCE(claim_stats.claim_count,0)>0
    AND COALESCE(claim_stats.not_ready_count,0)=0
    AND COALESCE(review_stats.has_required_revision_review,false)
  ) AS publication_ready
FROM tsrfarm.knowledge_revisions kr
LEFT JOIN LATERAL (
  SELECT
    count(*) AS claim_count,
    count(*) FILTER (WHERE NOT kces.publication_ready) AS not_ready_count,
    count(*) FILTER (WHERE kc.risk_class='high') AS high_risk_claim_count,
    count(*) FILTER (WHERE kc.risk_class='high' AND NOT kces.has_approved_r4_review) AS high_risk_without_r4_count
  FROM tsrfarm.knowledge_revision_claims krc
  JOIN tsrfarm.knowledge_claims kc ON kc.id=krc.claim_id
  JOIN tsrfarm.knowledge_claim_evidence_status kces ON kces.claim_id=kc.id
  WHERE krc.revision_id=kr.id
) claim_stats ON true
LEFT JOIN LATERAL (
  SELECT EXISTS (
    SELECT 1
    FROM tsrfarm.knowledge_reviews approved
    WHERE approved.target_type='revision'
      AND approved.target_id=kr.id
      AND approved.decision='approved'
      AND substring(approved.review_level FROM 2)::integer >=
          substring(kr.required_review_level FROM 2)::integer
      AND NOT EXISTS (
        SELECT 1
        FROM tsrfarm.knowledge_reviews adverse
        WHERE adverse.target_type='revision'
          AND adverse.target_id=kr.id
          AND adverse.decision IN ('changes_requested','rejected','withdrawn')
          AND (adverse.reviewed_at, adverse.id) > (approved.reviewed_at, approved.id)
      )
  ) AS has_required_revision_review
) review_stats ON true;

COMMENT ON VIEW tsrfarm.knowledge_revision_evidence_status IS
  'Revision evidence read model. Only approved/published revisions with ready claims and a current qualifying revision approval are publication-ready.';

-- Keep the database publication boundary semantically identical to the read models.
CREATE OR REPLACE FUNCTION tsrfarm.enforce_knowledge_publication_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $function$
DECLARE
  required_level integer;
  approved_revision_review boolean;
  invalid_claim_count integer;
BEGIN
  IF NEW.status <> 'published' THEN
    RETURN NEW;
  END IF;

  IF TG_OP='UPDATE' AND OLD.status='published' THEN
    RETURN NEW;
  END IF;

  required_level := substring(NEW.required_review_level FROM 2)::integer;

  SELECT EXISTS (
    SELECT 1
    FROM tsrfarm.knowledge_reviews approved
    WHERE approved.target_type='revision'
      AND approved.target_id=NEW.id
      AND approved.decision='approved'
      AND substring(approved.review_level FROM 2)::integer >= required_level
      AND NOT EXISTS (
        SELECT 1
        FROM tsrfarm.knowledge_reviews adverse
        WHERE adverse.target_type='revision'
          AND adverse.target_id=NEW.id
          AND adverse.decision IN ('changes_requested','rejected','withdrawn')
          AND (adverse.reviewed_at, adverse.id) > (approved.reviewed_at, approved.id)
      )
  ) INTO approved_revision_review;

  IF NOT approved_revision_review THEN
    RAISE EXCEPTION 'Knowledge revision % lacks a current qualifying approved review level %',
      NEW.id, NEW.required_review_level USING ERRCODE='23514';
  END IF;

  SELECT count(*)
  INTO invalid_claim_count
  FROM tsrfarm.knowledge_revision_claims krc
  JOIN tsrfarm.knowledge_claims kc ON kc.id=krc.claim_id
  WHERE krc.revision_id=NEW.id
    AND (
      kc.workflow_status <> 'approved'
      OR (kc.valid_from IS NOT NULL AND kc.valid_from > CURRENT_DATE)
      OR (kc.valid_until IS NOT NULL AND kc.valid_until < CURRENT_DATE)
      OR NOT EXISTS (
        SELECT 1
        FROM tsrfarm.knowledge_claim_sources kcs
        JOIN tsrfarm.knowledge_document_versions kdv ON kdv.id=kcs.document_version_id
        JOIN tsrfarm.knowledge_documents kd ON kd.id=kdv.document_id
        JOIN tsrfarm.knowledge_sources ks ON ks.id=kd.source_id
        WHERE kcs.claim_id=kc.id
          AND kcs.relationship='supports'
          AND ks.status='active'
      )
      OR EXISTS (
        SELECT 1
        FROM tsrfarm.knowledge_reviews adverse
        WHERE adverse.target_type='claim'
          AND adverse.target_id=kc.id
          AND adverse.decision IN ('changes_requested','rejected','withdrawn')
          AND NOT EXISTS (
            SELECT 1
            FROM tsrfarm.knowledge_reviews later_approval
            WHERE later_approval.target_type='claim'
              AND later_approval.target_id=kc.id
              AND later_approval.decision='approved'
              AND (later_approval.reviewed_at, later_approval.id) >
                  (adverse.reviewed_at, adverse.id)
          )
      )
      OR (
        kc.risk_class='high'
        AND NOT EXISTS (
          SELECT 1
          FROM tsrfarm.knowledge_reviews high_approval
          WHERE high_approval.target_type='claim'
            AND high_approval.target_id=kc.id
            AND high_approval.decision='approved'
            AND high_approval.review_level='R4'
            AND NOT EXISTS (
              SELECT 1
              FROM tsrfarm.knowledge_reviews adverse
              WHERE adverse.target_type='claim'
                AND adverse.target_id=kc.id
                AND adverse.decision IN ('changes_requested','rejected','withdrawn')
                AND (adverse.reviewed_at, adverse.id) >
                    (high_approval.reviewed_at, high_approval.id)
            )
        )
      )
    );

  IF invalid_claim_count>0 THEN
    RAISE EXCEPTION 'Knowledge revision % contains % claims without current supporting evidence or approval',
      NEW.id, invalid_claim_count USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.knowledge_revision_claims WHERE revision_id=NEW.id
  ) THEN
    RAISE EXCEPTION 'Knowledge revision % must contain at least one approved claim', NEW.id
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;
