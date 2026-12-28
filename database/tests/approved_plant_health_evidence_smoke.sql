BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
DECLARE
  owner_name text;
  opts text;
  required_columns text[] := ARRAY[
    'claim_id','topic_code','domain','claim_type','crop_id','crop_variety_id',
    'growth_stage_id','country_code','region_code','cultivation_system',
    'claim_applicability','revision_id','revision_no','claim_review_level',
    'revision_review_level','citations'
  ];
  missing_columns text[];
BEGIN
  SELECT pg_get_userbyid(relowner),coalesce(reloptions::text,'')
  INTO owner_name,opts
  FROM pg_class WHERE oid='tsrfarm.approved_plant_health_evidence'::regclass;

  IF owner_name<>'app_plant_health_evidence_reader'
    OR position('security_barrier=true' in opts)=0 THEN
    RAISE EXCEPTION 'Plant-health evidence view owner or security barrier is invalid';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.approved_plant_health_evidence','SELECT') THEN
    RAISE EXCEPTION 'app_runtime cannot read plant-health evidence projection';
  END IF;

  IF has_table_privilege('app_runtime','tsrfarm.knowledge_claims','SELECT')
    OR has_table_privilege('app_runtime','tsrfarm.knowledge_reviews','SELECT')
    OR has_table_privilege('app_runtime','tsrfarm.knowledge_sources','SELECT') THEN
    RAISE EXCEPTION 'app_runtime has direct access to knowledge curation tables';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='app_plant_health_evidence_reader'
      AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper
      AND NOT rolcreatedb AND NOT rolcreaterole
  ) THEN
    RAISE EXCEPTION 'Plant-health evidence reader role is not isolated';
  END IF;

  SELECT array_agg(required_column)
  INTO missing_columns
  FROM unnest(required_columns) AS required_column
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema='tsrfarm'
      AND c.table_name='approved_plant_health_evidence'
      AND c.column_name=required_column
  );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'Plant-health evidence projection columns missing: %',missing_columns;
  END IF;
END $$;

-- Exercise the projection with a fully reviewed diagnostic claim and ensure
-- supporting and contradicting source relationships both remain visible.
DO $$
DECLARE
  user_id uuid;
  crop_id uuid;
  topic_id uuid;
  v_claim_id uuid;
  revision_id uuid;
  source_support_id uuid;
  source_contra_id uuid;
  document_support_id uuid;
  document_contra_id uuid;
  version_support_id uuid;
  version_contra_id uuid;
  citation_relationships text[];
  visible_count integer;
BEGIN
  INSERT INTO app_users(auth_subject,display_name)
  VALUES ('ci-a2-knowledge-'||gen_random_uuid()::text,'CI A2 Knowledge Reviewer')
  RETURNING id INTO user_id;

  INSERT INTO crops(code,name)
  VALUES ('ci_a2_'||substr(gen_random_uuid()::text,1,8),'CI A2 Crop')
  RETURNING id INTO crop_id;

  INSERT INTO knowledge_topics(topic_code,title,domain)
  VALUES ('ci.a2.'||substr(gen_random_uuid()::text,1,12),'CI A2 Disease Topic','disease')
  RETURNING id INTO topic_id;

  INSERT INTO knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,status)
  VALUES ('government','CI A2 Supporting Source','TSRFarm CI',
    'https://example.invalid/ci/a2-support-'||gen_random_uuid()::text,1,'active')
  RETURNING id INTO source_support_id;

  INSERT INTO knowledge_documents(source_id,document_type,title,language_code)
  VALUES (source_support_id,'technical_guide','CI A2 Supporting Document','id')
  RETURNING id INTO document_support_id;

  INSERT INTO knowledge_document_versions(document_id,content_sha256,usage_permission)
  VALUES (document_support_id,repeat('b',64),'derived_facts')
  RETURNING id INTO version_support_id;

  INSERT INTO knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,status)
  VALUES ('university','CI A2 Contradicting Source','TSRFarm CI',
    'https://example.invalid/ci/a2-contradict-'||gen_random_uuid()::text,2,'active')
  RETURNING id INTO source_contra_id;

  INSERT INTO knowledge_documents(source_id,document_type,title,language_code)
  VALUES (source_contra_id,'research_article','CI A2 Contradicting Document','id')
  RETURNING id INTO document_contra_id;

  INSERT INTO knowledge_document_versions(document_id,content_sha256,usage_permission)
  VALUES (document_contra_id,repeat('c',64),'metadata_only')
  RETURNING id INTO version_contra_id;

  INSERT INTO knowledge_claims(
    topic_id,crop_id,claim_type,statement,evidence_class,risk_class,workflow_status,
    country_code,applicability
  )
  VALUES (
    topic_id,crop_id,'diagnostic',
    'CI A2 disease diagnostic claim with reviewed source provenance.',
    'official_guidance','medium','approved','ID',
    '{"schemaVersion":"1","symptomCodes":["ci.test.symptom"]}'::jsonb
  )
  RETURNING id INTO v_claim_id;

  INSERT INTO knowledge_claim_sources(claim_id,document_version_id,locator,relationship)
  VALUES
    (v_claim_id,version_support_id,'section:support','supports'),
    (v_claim_id,version_contra_id,'section:contradiction','contradicts');

  INSERT INTO knowledge_revisions(
    topic_id,revision_no,status,required_review_level,summary
  )
  VALUES (topic_id,1,'draft','R3','CI A2 published knowledge projection test')
  RETURNING id INTO revision_id;

  INSERT INTO knowledge_revision_claims(revision_id,claim_id)
  VALUES (revision_id,v_claim_id);

  INSERT INTO knowledge_reviews(
    target_type,target_id,review_level,decision,reviewer_user_id,rationale,reviewed_at
  )
  VALUES
    ('claim',v_claim_id,'R3','approved',user_id,
      'R3 review approves this scoped diagnostic claim and its evidence lineage.',now()),
    ('revision',revision_id,'R3','approved',user_id,
      'R3 review approves this revision for controlled publication.',now());

  UPDATE knowledge_revisions
  SET status='published',approved_by=user_id,approved_at=now(),published_at=now()
  WHERE id=revision_id;

  SELECT count(*),array_agg(DISTINCT citation->>'relationship')
  INTO visible_count,citation_relationships
  FROM approved_plant_health_evidence e
  CROSS JOIN LATERAL jsonb_array_elements(e.citations) citation
  WHERE e.claim_id=v_claim_id;

  IF visible_count<>2 THEN
    RAISE EXCEPTION 'Expected one eligible plant-health claim with two citations; got % rows',visible_count;
  END IF;

  IF NOT ('supports'=ANY(citation_relationships))
    OR NOT ('contradicts'=ANY(citation_relationships)) THEN
    RAISE EXCEPTION 'Supporting and contradicting citations were not both preserved: %',citation_relationships;
  END IF;
END $$;

ROLLBACK;
