-- Knowledge evidence readiness read-model contract.
\set ON_ERROR_STOP on

DO $knowledge_evidence_views$
DECLARE
  v_unready_published integer;
BEGIN
  IF to_regclass('tsrfarm.knowledge_claim_evidence_status') IS NULL THEN
    RAISE EXCEPTION 'knowledge_claim_evidence_status view is missing';
  END IF;
  IF to_regclass('tsrfarm.knowledge_revision_evidence_status') IS NULL THEN
    RAISE EXCEPTION 'knowledge_revision_evidence_status view is missing';
  END IF;

  SELECT count(*)::integer INTO v_unready_published
  FROM tsrfarm.knowledge_revision_evidence_status
  WHERE status='published' AND publication_ready=false;

  IF v_unready_published>0 THEN
    RAISE EXCEPTION 'Published knowledge revisions contain evidence gaps: %',v_unready_published;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='knowledge_claim_evidence_status'
      AND column_name='has_approved_r4_review'
  ) THEN
    RAISE EXCEPTION 'Claim evidence read model must expose R4 review status';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='knowledge_revision_evidence_status'
      AND column_name='high_risk_without_r4_count'
  ) THEN
    RAISE EXCEPTION 'Revision evidence read model must expose high-risk R4 gaps';
  END IF;
END;
$knowledge_evidence_views$;

SELECT 'knowledge_evidence_readiness_view_checks_passed' AS result;
