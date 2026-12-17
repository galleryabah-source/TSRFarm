-- Smart Tani AI
-- Migration: 0004_close_knowledge_publication_insert_bypass
-- Ensure publication guards apply to both INSERT and UPDATE paths.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

CREATE OR REPLACE FUNCTION enforce_knowledge_publication_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  required_level integer;
  approved_revision_review boolean;
  invalid_claim_count integer;
BEGIN
  IF NEW.status <> 'published' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'published' THEN
    RETURN NEW;
  END IF;

  required_level := substring(NEW.required_review_level FROM 2)::integer;

  SELECT EXISTS (
    SELECT 1
    FROM knowledge_reviews kr
    WHERE kr.target_type = 'revision'
      AND kr.target_id = NEW.id
      AND kr.decision = 'approved'
      AND substring(kr.review_level FROM 2)::integer >= required_level
  ) INTO approved_revision_review;

  IF NOT approved_revision_review THEN
    RAISE EXCEPTION 'Knowledge revision % lacks required approved revision review level %',
      NEW.id, NEW.required_review_level
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)
  INTO invalid_claim_count
  FROM knowledge_revision_claims krc
  JOIN knowledge_claims kc ON kc.id = krc.claim_id
  WHERE krc.revision_id = NEW.id
    AND (
      kc.workflow_status <> 'approved'
      OR NOT EXISTS (
        SELECT 1 FROM knowledge_claim_sources kcs
        WHERE kcs.claim_id = kc.id
      )
      OR (
        kc.risk_class = 'high'
        AND NOT EXISTS (
          SELECT 1
          FROM knowledge_reviews high_review
          WHERE high_review.target_type = 'claim'
            AND high_review.target_id = kc.id
            AND high_review.decision = 'approved'
            AND substring(high_review.review_level FROM 2)::integer >= 4
        )
      )
    );

  IF invalid_claim_count > 0 THEN
    RAISE EXCEPTION 'Knowledge revision % contains % claims without required approval or source evidence',
      NEW.id, invalid_claim_count
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM knowledge_revision_claims WHERE revision_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Knowledge revision % must contain at least one approved claim', NEW.id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_knowledge_revision_publication_guard ON knowledge_revisions;
CREATE TRIGGER trg_knowledge_revision_publication_guard
BEFORE INSERT OR UPDATE OF status ON knowledge_revisions
FOR EACH ROW
EXECUTE FUNCTION enforce_knowledge_publication_guard();

COMMIT;
