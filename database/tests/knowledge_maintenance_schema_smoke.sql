\set ON_ERROR_STOP on

DO $$
DECLARE
  required_tables text[] := ARRAY[
    'knowledge_sources', 'knowledge_documents', 'knowledge_document_versions',
    'knowledge_topics', 'knowledge_claims', 'knowledge_claim_sources',
    'knowledge_revisions', 'knowledge_revision_claims', 'knowledge_reviews',
    'knowledge_ingestion_runs', 'knowledge_chunks', 'maintenance_jobs',
    'maintenance_findings', 'maintenance_approvals', 'maintenance_audit_events'
  ];
  missing text[];
BEGIN
  SELECT array_agg(t)
  INTO missing
  FROM unnest(required_tables) AS t
  WHERE to_regclass('tsrfarm.' || t) IS NULL;

  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Missing knowledge/maintenance tables: %', missing;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_knowledge_revision_publication_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Knowledge publication guard trigger is missing';
  END IF;
END;
$$;

-- A revision cannot be published without a qualifying review record.
DO $$
DECLARE
  topic_id uuid;
  revision_id uuid;
  user_id uuid;
BEGIN
  INSERT INTO app_users(auth_subject, email, display_name)
  VALUES ('ci-knowledge-publication-guard', 'ci-knowledge@example.invalid', 'CI Knowledge Guard')
  RETURNING id INTO user_id;

  INSERT INTO knowledge_topics(topic_code, title, domain)
  VALUES ('ci.publication.guard', 'CI publication guard', 'other')
  RETURNING id INTO topic_id;

  INSERT INTO knowledge_revisions(topic_id, revision_no, status, required_review_level, summary)
  VALUES (topic_id, 1, 'draft', 'R2', 'CI test revision for publication gate')
  RETURNING id INTO revision_id;

  BEGIN
    UPDATE knowledge_revisions
    SET status = 'published',
        approved_by = user_id,
        approved_at = now(),
        published_at = now()
    WHERE id = revision_id;

    RAISE EXCEPTION 'Publication guard failed to reject an unreviewed revision';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
END;
$$;


-- A direct INSERT with published status must be rejected as well.
DO $guard$
DECLARE
  topic_id uuid;
  user_id uuid;
BEGIN
  INSERT INTO app_users(auth_subject, email, display_name)
  VALUES ('ci-knowledge-publication-insert', 'ci-insert@example.invalid', 'CI Knowledge Insert Guard')
  RETURNING id INTO user_id;

  INSERT INTO knowledge_topics(topic_code, title, domain)
  VALUES ('ci.publication.insert.guard', 'CI publication insert guard', 'other')
  RETURNING id INTO topic_id;

  BEGIN
    INSERT INTO knowledge_revisions(
      topic_id, revision_no, status, required_review_level, summary,
      approved_by, approved_at, published_at
    )
    VALUES (
      topic_id, 1, 'published', 'R2', 'CI direct insert publication test',
      user_id, now(), now()
    );

    RAISE EXCEPTION 'Publication guard failed to reject a direct published insert';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
END;
$guard$;

SELECT 'knowledge_and_maintenance_schema_checks_passed' AS result;
