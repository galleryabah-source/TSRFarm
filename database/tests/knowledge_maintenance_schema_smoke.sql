\set ON_ERROR_STOP on

DO $$
DECLARE
  required_tables text[] := ARRAY[
    'knowledge_sources', 'knowledge_documents', 'knowledge_document_versions',
    'knowledge_topics', 'knowledge_claims', 'knowledge_claim_sources',
    'knowledge_revisions', 'knowledge_revision_claims', 'knowledge_reviews',
    'knowledge_ingestion_runs', 'knowledge_chunks', 'maintenance_jobs',
    'maintenance_findings', 'maintenance_approvals', 'maintenance_audit_events',
    'maintenance_outbox_events'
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


-- High-risk agronomy claims require claim-level R4 approval, even when the
-- containing revision has its own lower-level editorial approval.
DO $high_risk_gate$
DECLARE
  user_id uuid;
  source_id uuid;
  document_id uuid;
  document_version_id uuid;
  topic_id uuid;
  claim_id uuid;
  revision_id uuid;
BEGIN
  INSERT INTO app_users(auth_subject, email, display_name)
  VALUES ('ci-knowledge-high-risk-gate', 'ci-high-risk@example.invalid', 'CI High Risk Gate')
  RETURNING id INTO user_id;

  INSERT INTO knowledge_sources(source_type, title, publisher, canonical_url, trust_tier)
  VALUES (
    'government',
    'CI high-risk agronomy source',
    'TSRFarm CI',
    'https://example.invalid/ci/high-risk-agronomy-source',
    1
  )
  RETURNING id INTO source_id;

  INSERT INTO knowledge_documents(source_id, document_type, title, language_code)
  VALUES (source_id, 'technical_guide', 'CI high-risk technical guide', 'id')
  RETURNING id INTO document_id;

  INSERT INTO knowledge_document_versions(document_id, content_sha256, usage_permission)
  VALUES (document_id, repeat('a', 64), 'derived_facts')
  RETURNING id INTO document_version_id;

  INSERT INTO knowledge_topics(topic_code, title, domain)
  VALUES ('ci.high-risk.agronomy.gate', 'CI high-risk agronomy gate', 'treatment')
  RETURNING id INTO topic_id;

  INSERT INTO knowledge_claims(
    topic_id, claim_type, statement, evidence_class, risk_class, workflow_status
  )
  VALUES (
    topic_id,
    'recommendation',
    'High-risk treatment claim requiring qualified regulatory review.',
    'official_guidance',
    'high',
    'approved'
  )
  RETURNING id INTO claim_id;

  INSERT INTO knowledge_claim_sources(claim_id, document_version_id, locator)
  VALUES (claim_id, document_version_id, 'section:ci-high-risk');

  INSERT INTO knowledge_revisions(
    topic_id, revision_no, status, required_review_level, summary
  )
  VALUES (
    topic_id, 1, 'draft', 'R2', 'CI high-risk publication gate revision'
  )
  RETURNING id INTO revision_id;

  INSERT INTO knowledge_revision_claims(revision_id, claim_id)
  VALUES (revision_id, claim_id);

  INSERT INTO knowledge_reviews(
    target_type, target_id, review_level, decision, reviewer_name, rationale
  )
  VALUES (
    'revision', revision_id, 'R2', 'approved', 'CI Editorial Reviewer',
    'Editorial review confirms revision structure and citations.'
  );

  BEGIN
    UPDATE knowledge_revisions
    SET status = 'published',
        approved_by = user_id,
        approved_at = now(),
        published_at = now()
    WHERE id = revision_id;

    RAISE EXCEPTION 'High-risk claim was published without R4 claim approval';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  INSERT INTO knowledge_reviews(
    target_type, target_id, review_level, decision, reviewer_name, rationale
  )
  VALUES (
    'claim', claim_id, 'R4', 'approved', 'CI Qualified Agronomy Reviewer',
    'Qualified agronomy and regulatory review approves this scoped claim.'
  );

  UPDATE knowledge_revisions
  SET status = 'published',
      approved_by = user_id,
      approved_at = now(),
      published_at = now()
  WHERE id = revision_id;
END;
$high_risk_gate$;


-- CIME schema foundation: the durable outbox is separate from offline sync.
DO $cime_schema$
DECLARE
  required_columns text[] := ARRAY[
    'lease_owner', 'lease_generation', 'lease_heartbeat_at', 'available_at',
    'input_hash', 'last_error_code', 'last_error_summary',
    'cancel_requested_at', 'replay_of_job_id'
  ];
  missing_columns text[];
BEGIN
  SELECT array_agg(required_column)
  INTO missing_columns
  FROM unnest(required_columns) AS required_column
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'tsrfarm'
      AND c.table_name = 'maintenance_jobs'
      AND c.column_name = required_column
  );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'CIME maintenance_jobs metadata missing: %', missing_columns;
  END IF;

  IF to_regclass('tsrfarm.maintenance_outbox_events') IS NULL THEN
    RAISE EXCEPTION 'Dedicated CIME transactional outbox table is missing';
  END IF;

  IF to_regclass('tsrfarm.idx_maintenance_jobs_available') IS NULL
     OR to_regclass('tsrfarm.idx_maintenance_jobs_expired_lease') IS NULL
     OR to_regclass('tsrfarm.idx_maintenance_outbox_claimable') IS NULL
     OR to_regclass('tsrfarm.idx_maintenance_outbox_expired_lease') IS NULL THEN
    RAISE EXCEPTION 'CIME claim/recovery indexes are incomplete';
  END IF;
END;
$cime_schema$;

-- Outbox payloads are bounded and delivery lifecycle constraints reject
-- impossible lease/delivery combinations.
DO $cime_constraints$
BEGIN
  BEGIN
    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, aggregate_type, aggregate_id, idempotency_key,
      status, lease_owner, lease_until
    )
    VALUES (
      'ci.invalid.lease', 'test', 'test-aggregate',
      'ci-invalid-outbox-lease', 'leased', NULL, now() + interval '1 minute'
    );
    RAISE EXCEPTION 'Outbox accepted a lease without an owner';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO tsrfarm.maintenance_outbox_events(
      event_type, aggregate_type, aggregate_id, idempotency_key,
      status, delivered_at
    )
    VALUES (
      'ci.invalid.delivery', 'test', 'test-aggregate',
      'ci-invalid-outbox-delivery', 'queued', now()
    );
    RAISE EXCEPTION 'Outbox accepted delivered_at for a queued event';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END;
$cime_constraints$;
