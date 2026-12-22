\set ON_ERROR_STOP on
BEGIN;

DO $evidence_semantics$
DECLARE
  suffix text := replace(gen_random_uuid()::text,'-','');
  v_user uuid;
  v_topic uuid;
  v_active_source uuid;
  v_inactive_source uuid;
  v_active_doc uuid;
  v_inactive_doc uuid;
  v_active_version uuid;
  v_inactive_version uuid;
  v_contradiction_claim uuid;
  v_mixed_claim uuid;
  v_adverse_claim uuid;
  v_high_claim uuid;
  v_expired_claim uuid;
  v_revision uuid;
  v_bad_revision uuid;
  v_count integer;
  v_ready boolean;
BEGIN
  INSERT INTO tsrfarm.app_users(auth_subject,email,display_name)
  VALUES ('ci-evidence-'||suffix,'ci-evidence-'||suffix||'@example.invalid','CI Evidence Semantics')
  RETURNING id INTO v_user;

  INSERT INTO tsrfarm.knowledge_topics(topic_code,title,domain)
  VALUES ('ci.evidence.'||suffix,'CI evidence semantics','cultivation')
  RETURNING id INTO v_topic;

  INSERT INTO tsrfarm.knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,status)
  VALUES ('government','CI active source '||suffix,'TSRFarm CI','https://example.invalid/active/'||suffix,1,'active')
  RETURNING id INTO v_active_source;

  INSERT INTO tsrfarm.knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,status)
  VALUES ('government','CI inactive source '||suffix,'TSRFarm CI','https://example.invalid/inactive/'||suffix,1,'withdrawn')
  RETURNING id INTO v_inactive_source;

  INSERT INTO tsrfarm.knowledge_documents(source_id,document_type,title)
  VALUES (v_active_source,'technical_guide','CI active doc '||suffix)
  RETURNING id INTO v_active_doc;

  INSERT INTO tsrfarm.knowledge_documents(source_id,document_type,title)
  VALUES (v_inactive_source,'technical_guide','CI inactive doc '||suffix)
  RETURNING id INTO v_inactive_doc;

  INSERT INTO tsrfarm.knowledge_document_versions(document_id,content_sha256,usage_permission)
  VALUES (v_active_doc,repeat('a',64),'derived_facts')
  RETURNING id INTO v_active_version;

  INSERT INTO tsrfarm.knowledge_document_versions(document_id,content_sha256,usage_permission)
  VALUES (v_inactive_doc,repeat('b',64),'derived_facts')
  RETURNING id INTO v_inactive_version;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status)
  VALUES (v_topic,'descriptive','Contradiction-only evidence must not count as support.','official_guidance','low','approved')
  RETURNING id INTO v_contradiction_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_contradiction_claim,v_active_version,'section:contradiction','contradicts');

  SELECT source_count,publication_ready INTO v_count,v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_contradiction_claim;
  IF v_count<>0 OR v_ready THEN
    RAISE EXCEPTION 'Contradiction-only source incorrectly counted as positive evidence';
  END IF;

  INSERT INTO tsrfarm.knowledge_revisions(
    topic_id,revision_no,status,required_review_level,summary
  )
  VALUES (v_topic,99,'draft','R2','CI contradiction-only publication guard fixture')
  RETURNING id INTO v_bad_revision;
  INSERT INTO tsrfarm.knowledge_revision_claims(revision_id,claim_id)
  VALUES (v_bad_revision,v_contradiction_claim);
  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale)
  VALUES ('revision',v_bad_revision,'R2','approved','CI Editorial Reviewer','Revision review alone cannot convert contradictory evidence into support.');

  BEGIN
    UPDATE tsrfarm.knowledge_revisions
    SET status='published',approved_by=v_user,approved_at=clock_timestamp(),published_at=clock_timestamp()
    WHERE id=v_bad_revision;
    RAISE EXCEPTION 'Publication guard accepted a contradiction-only claim';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status)
  VALUES (v_topic,'descriptive','Mixed evidence should count supporting sources only.','official_guidance','low','approved')
  RETURNING id INTO v_mixed_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES
    (v_mixed_claim,v_active_version,'section:support','supports'),
    (v_mixed_claim,v_active_version,'section:context','contextualizes');
  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_mixed_claim,v_active_version,'section:contradict','contradicts');

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES ('claim',v_mixed_claim,'R2','approved','CI Reviewer','Current approval for mixed evidence claim.',clock_timestamp()-interval '1 hour');

  SELECT source_count,publication_ready INTO v_count,v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_mixed_claim;
  IF v_count<>1 OR NOT v_ready THEN
    RAISE EXCEPTION 'Mixed evidence must count only its supporting source and remain ready';
  END IF;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status)
  VALUES (v_topic,'recommendation','A later adverse review must invalidate prior claim approval.','official_guidance','medium','approved')
  RETURNING id INTO v_adverse_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_adverse_claim,v_active_version,'section:adverse','supports');

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES
    ('claim',v_adverse_claim,'R2','approved','CI Reviewer','Initial approval before adverse review.',clock_timestamp()-interval '2 hours'),
    ('claim',v_adverse_claim,'R2','changes_requested','CI Reviewer','Later adverse review requires claim revision.',clock_timestamp()-interval '1 hour');

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_adverse_claim;
  IF v_ready THEN
    RAISE EXCEPTION 'Later adverse claim review did not invalidate earlier approval';
  END IF;

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES ('claim',v_adverse_claim,'R2','approved','CI Reviewer','Approval after requested changes were resolved.',clock_timestamp());

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_adverse_claim;
  IF NOT v_ready THEN
    RAISE EXCEPTION 'A later valid approval did not restore claim readiness';
  END IF;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status)
  VALUES (v_topic,'safety','High-risk claims require a current R4 approval.','regulatory','high','approved')
  RETURNING id INTO v_high_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_high_claim,v_active_version,'section:high-risk','supports');

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES
    ('claim',v_high_claim,'R4','approved','CI R4 Reviewer','Initial qualified R4 approval.',clock_timestamp()-interval '2 hours'),
    ('claim',v_high_claim,'R4','withdrawn','CI R4 Reviewer','R4 approval withdrawn after new evidence.',clock_timestamp()-interval '1 hour');

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_high_claim;
  IF v_ready THEN
    RAISE EXCEPTION 'Withdrawn R4 review did not invalidate high-risk claim readiness';
  END IF;

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES ('claim',v_high_claim,'R4','approved','CI R4 Reviewer','New qualified R4 approval after withdrawal.',clock_timestamp());

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_high_claim;
  IF NOT v_ready THEN
    RAISE EXCEPTION 'Current R4 approval did not restore high-risk claim readiness';
  END IF;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status,valid_until)
  VALUES (v_topic,'descriptive','Expired claim validity must not be publication-ready.','official_guidance','low','approved',CURRENT_DATE-1)
  RETURNING id INTO v_expired_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_expired_claim,v_active_version,'section:expired','supports');

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_expired_claim;
  IF v_ready THEN
    RAISE EXCEPTION 'Expired claim validity window was ignored';
  END IF;

  INSERT INTO tsrfarm.knowledge_claims(topic_id,claim_type,statement,evidence_class,risk_class,workflow_status)
  VALUES (v_topic,'descriptive','Withdrawn source must not count as active support.','official_guidance','low','approved')
  RETURNING id INTO v_contradiction_claim;

  INSERT INTO tsrfarm.knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES (v_contradiction_claim,v_inactive_version,'section:withdrawn-source','supports');

  SELECT source_count,publication_ready INTO v_count,v_ready
  FROM tsrfarm.knowledge_claim_evidence_status WHERE claim_id=v_contradiction_claim;
  IF v_count<>0 OR v_ready THEN
    RAISE EXCEPTION 'Withdrawn source incorrectly counted as active support';
  END IF;

  INSERT INTO tsrfarm.knowledge_revisions(
    topic_id,revision_no,status,required_review_level,summary,approved_by,approved_at
  )
  VALUES (v_topic,1,'approved','R2','CI revision review freshness fixture',v_user,clock_timestamp())
  RETURNING id INTO v_revision;

  INSERT INTO tsrfarm.knowledge_revision_claims(revision_id,claim_id)
  VALUES (v_revision,v_mixed_claim);

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES
    ('revision',v_revision,'R2','approved','CI Editorial Reviewer','Revision approval before later adverse review.',clock_timestamp()-interval '2 hours'),
    ('revision',v_revision,'R2','changes_requested','CI Editorial Reviewer','Later revision review requests changes.',clock_timestamp()-interval '1 hour');

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_revision_evidence_status WHERE revision_id=v_revision;
  IF v_ready THEN
    RAISE EXCEPTION 'Later adverse revision review did not invalidate readiness';
  END IF;

  INSERT INTO tsrfarm.knowledge_reviews(target_type,target_id,review_level,decision,reviewer_name,rationale,reviewed_at)
  VALUES ('revision',v_revision,'R2','approved','CI Editorial Reviewer','Revision approval after requested changes were resolved.',clock_timestamp());

  SELECT publication_ready INTO v_ready
  FROM tsrfarm.knowledge_revision_evidence_status WHERE revision_id=v_revision;
  IF NOT v_ready THEN
    RAISE EXCEPTION 'Current revision approval did not restore readiness';
  END IF;
END;
$evidence_semantics$;

ROLLBACK;
SELECT 'knowledge_evidence_semantics_checks_passed' AS result;
