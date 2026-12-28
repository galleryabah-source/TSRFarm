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


-- Plant Analysis A2: governed diagnostic projection, provenance preservation,
-- risk/review gates, and strict separation from the soil/nutrition projection.
DO $plant_analysis_a2$
<<plant_analysis_a2>>
DECLARE
  reviewer_id uuid;
  source_support_id uuid;
  source_contra_id uuid;
  doc_support_id uuid;
  doc_contra_id uuid;
  version_support_id uuid;
  version_contra_id uuid;
  topic_id uuid;
  claim_id uuid;
  revision_id uuid;
  supporting_count integer;
  contradicting_count integer;
  projection_owner text;
BEGIN
  INSERT INTO app_users(auth_subject, email, display_name)
  VALUES ('ci-plant-analysis-a2', 'ci-plant-analysis-a2@example.invalid', 'CI Plant Analysis A2')
  RETURNING id INTO reviewer_id;

  INSERT INTO knowledge_sources(source_type, title, publisher, canonical_url, trust_tier)
  VALUES ('government', 'A2 supporting plant health source', 'TSRFarm CI',
          'https://example.invalid/a2/support', 1)
  RETURNING id INTO source_support_id;

  INSERT INTO knowledge_sources(source_type, title, publisher, canonical_url, trust_tier)
  VALUES ('university', 'A2 contradicting plant health source', 'TSRFarm CI',
          'https://example.invalid/a2/contradiction', 2)
  RETURNING id INTO source_contra_id;

  INSERT INTO knowledge_documents(source_id, document_type, title, language_code)
  VALUES (source_support_id, 'technical_guide', 'A2 supporting guide', 'id')
  RETURNING id INTO doc_support_id;

  INSERT INTO knowledge_documents(source_id, document_type, title, language_code)
  VALUES (source_contra_id, 'research_article', 'A2 contrasting research', 'en')
  RETURNING id INTO doc_contra_id;

  INSERT INTO knowledge_document_versions(document_id, content_sha256, usage_permission)
  VALUES (doc_support_id, repeat('b', 64), 'derived_facts')
  RETURNING id INTO version_support_id;

  INSERT INTO knowledge_document_versions(document_id, content_sha256, usage_permission)
  VALUES (doc_contra_id, repeat('c', 64), 'licensed_excerpt')
  RETURNING id INTO version_contra_id;

  INSERT INTO knowledge_topics(topic_code, title, domain)
  VALUES ('ci.plant-analysis.a2.disease', 'A2 disease diagnostic evidence', 'disease')
  RETURNING id INTO topic_id;

  INSERT INTO knowledge_claims(
    topic_id, claim_type, statement, evidence_class, risk_class,
    workflow_status, country_code, region_code, cultivation_system, applicability
  )
  VALUES (
    topic_id, 'diagnostic',
    'A2 diagnostic claim with reviewed and source-backed evidence.',
    'official_guidance', 'low', 'approved',
    'ID', 'ID-JB', 'open_field', '{"scope":"regional"}'::jsonb
  )
  RETURNING id INTO claim_id;

  INSERT INTO knowledge_claim_sources(claim_id, document_version_id, locator, relationship)
  VALUES
    (claim_id, version_support_id, 'section:supporting', 'supports'),
    (claim_id, version_contra_id, 'section:contradictory', 'contradicts');

  INSERT INTO knowledge_revisions(
    topic_id, revision_no, status, required_review_level, summary
  )
  VALUES (topic_id, 1, 'draft', 'R2', 'A2 diagnostic evidence projection test')
  RETURNING id INTO revision_id;

  INSERT INTO knowledge_revision_claims(revision_id, claim_id)
  VALUES (revision_id, claim_id);

  INSERT INTO knowledge_reviews(
    target_type, target_id, review_level, decision, reviewer_user_id, rationale
  )
  VALUES
    ('claim', claim_id, 'R2', 'approved', reviewer_id,
     'Claim review approves the scoped descriptive diagnostic evidence.'),
    ('revision', revision_id, 'R2', 'approved', reviewer_id,
     'Revision review approves this version and its declared applicability.');

  UPDATE knowledge_revisions
  SET status='published', approved_by=reviewer_id,
      approved_at=now(), published_at=now()
  WHERE id=revision_id;

  IF NOT EXISTS (
    SELECT 1 FROM approved_plant_health_knowledge_evidence evidence
    WHERE evidence.claim_id=plant_analysis_a2.claim_id
      AND country_code='ID'
      AND region_code='ID-JB'
      AND cultivation_system='open_field'
      AND applicability->>'scope'='regional'
  ) THEN
    RAISE EXCEPTION 'A2 failed to project a current, reviewed, source-backed diagnostic claim';
  END IF;

  SELECT jsonb_array_length(supporting_sources),
         jsonb_array_length(contradicting_sources)
  INTO supporting_count, contradicting_count
  FROM approved_plant_health_knowledge_evidence evidence
  WHERE evidence.claim_id=plant_analysis_a2.claim_id;

  IF supporting_count <> 1 OR contradicting_count <> 1 THEN
    RAISE EXCEPTION 'A2 did not preserve distinct supporting and contradicting sources';
  END IF;

  IF EXISTS (
    SELECT 1 FROM approved_agronomy_evidence evidence
    WHERE evidence.claim_id=plant_analysis_a2.claim_id
  ) THEN
    RAISE EXCEPTION 'A2 diagnostic claim leaked into the existing soil/nutrition projection';
  END IF;

  -- A newer non-approval decision must immediately remove the claim.
  INSERT INTO knowledge_reviews(
    target_type, target_id, review_level, decision, reviewer_user_id, rationale, reviewed_at
  )
  VALUES (
    'claim', claim_id, 'R2', 'changes_requested', reviewer_id,
    'Newer review requests changes and suspends this claim from retrieval.',
    clock_timestamp() + interval '1 second'
  );

  IF EXISTS (
    SELECT 1 FROM approved_plant_health_knowledge_evidence evidence
    WHERE evidence.claim_id=plant_analysis_a2.claim_id
  ) THEN
    RAISE EXCEPTION 'A2 retained a claim after its latest review stopped approving it';
  END IF;

  SELECT owner_role.rolname
  INTO projection_owner
  FROM pg_class c
  JOIN pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_roles owner_role ON owner_role.oid=c.relowner
  WHERE n.nspname='tsrfarm'
    AND c.relname='approved_plant_health_knowledge_evidence'
    AND c.relkind='v';

  IF projection_owner <> 'app_agronomy_evidence_reader' THEN
    RAISE EXCEPTION 'A2 projection has unexpected owner: %', projection_owner;
  END IF;

  IF NOT has_table_privilege('app_runtime',
      'tsrfarm.approved_plant_health_knowledge_evidence', 'SELECT')
     OR has_table_privilege('app_runtime',
      'tsrfarm.approved_plant_health_knowledge_evidence', 'INSERT') THEN
    RAISE EXCEPTION 'A2 runtime privilege must be SELECT-only';
  END IF;
END;
$plant_analysis_a2$;
