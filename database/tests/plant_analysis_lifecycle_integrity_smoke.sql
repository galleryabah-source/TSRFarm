-- A10: schema-level cross-lifecycle integrity and authorization invariants.
-- Read-only catalog assertions; no application rows are created or changed.
DO $plant_analysis_a10_lifecycle_integrity$
DECLARE
  relation_name text;
  expected_relations text[] := ARRAY[
    'plant_analysis_runs',
    'plant_analysis_reviews',
    'plant_analysis_advisories',
    'plant_analysis_advisory_events',
    'plant_analysis_advisory_followup_links',
    'plant_analysis_advisory_followup_evaluations',
    'plant_analysis_verification_audits'
  ];
  required_fk record;
  required_trigger record;
BEGIN
  FOREACH relation_name IN ARRAY expected_relations LOOP
    IF to_regclass('tsrfarm.'||relation_name) IS NULL THEN
      RAISE EXCEPTION 'A10 lifecycle relation is missing: %',relation_name;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid=to_regclass('tsrfarm.'||relation_name)
        AND c.relrowsecurity AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'A10 lifecycle relation must have ENABLE and FORCE RLS: %',relation_name;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies p
      WHERE p.schemaname='tsrfarm' AND p.tablename=relation_name
        AND p.cmd='ALL'
    ) THEN
      RAISE EXCEPTION 'A10 tenant isolation policy is missing: %',relation_name;
    END IF;
    IF NOT has_table_privilege('app_runtime','tsrfarm.'||relation_name,'SELECT')
       OR NOT has_table_privilege('app_runtime','tsrfarm.'||relation_name,'INSERT')
       OR has_table_privilege('app_runtime','tsrfarm.'||relation_name,'UPDATE')
       OR has_table_privilege('app_runtime','tsrfarm.'||relation_name,'DELETE')
       OR has_table_privilege('app_runtime','tsrfarm.'||relation_name,'TRUNCATE')
       OR has_table_privilege('app_runtime','tsrfarm.'||relation_name,'REFERENCES')
       OR has_table_privilege('app_runtime','tsrfarm.'||relation_name,'TRIGGER') THEN
      RAISE EXCEPTION 'A10 lifecycle runtime grants are not SELECT/INSERT-only: %',relation_name;
    END IF;
  END LOOP;

  -- Exact tenant-scoped relationship chain across immutable ledgers.
  FOR required_fk IN
    SELECT * FROM (VALUES
      ('plant_analysis_runs','plant_analysis_evidence_snapshots'),
      ('plant_analysis_reviews','plant_analysis_runs'),
      ('plant_analysis_advisories','plant_analysis_runs'),
      ('plant_analysis_advisories','plant_analysis_reviews'),
      ('plant_analysis_advisory_events','plant_analysis_advisories'),
      ('plant_analysis_advisory_followup_links','plant_analysis_advisories'),
      ('plant_analysis_advisory_followup_links','observations'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisories'),
      ('plant_analysis_advisory_followup_evaluations','observations'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisory_followup_links'),
      ('plant_analysis_advisory_followup_evaluations','tenant_memberships'),
      ('plant_analysis_verification_audits','plant_analysis_advisory_followup_evaluations'),
      ('plant_analysis_verification_audits','tenant_memberships')
    ) AS expected(source_table,target_table)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.contype='f'
        AND c.conrelid=to_regclass('tsrfarm.'||required_fk.source_table)
        AND c.confrelid=to_regclass('tsrfarm.'||required_fk.target_table)
        AND c.convalidated
    ) THEN
      RAISE EXCEPTION 'A10 lifecycle FK missing or not validated: %.% -> %',
        'tsrfarm',required_fk.source_table,required_fk.target_table;
    END IF;
  END LOOP;

  -- Each ledger has an immutable guard. Follow-up evaluations additionally
  -- require a revision guard and canonical timestamp provenance guard.
  FOR required_trigger IN
    SELECT * FROM (VALUES
      ('plant_analysis_runs','plant_analysis_run_immutable'),
      ('plant_analysis_reviews','plant_analysis_review_immutable'),
      ('plant_analysis_advisories','plant_analysis_advisory_immutable'),
      ('plant_analysis_advisory_events','plant_analysis_advisory_event_immutable'),
      ('plant_analysis_advisory_followup_links','plant_analysis_advisory_followup_link_immutable'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisory_followup_evaluation_immutable'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisory_followup_evaluation_revision_guard'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisory_followup_evidence_provenance_guard'),
      ('plant_analysis_advisory_followup_evaluations','plant_analysis_advisory_followup_evaluation_link_guard'),
      ('plant_analysis_verification_audits','plant_analysis_verification_audit_immutable')
    ) AS expected(table_name,trigger_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid=to_regclass('tsrfarm.'||required_trigger.table_name)
        AND t.tgname=required_trigger.trigger_name
        AND NOT t.tgisinternal AND t.tgenabled<>'D'
    ) THEN
      RAISE EXCEPTION 'A10 lifecycle guard trigger missing or disabled: %.%',
        required_trigger.table_name,required_trigger.trigger_name;
    END IF;
  END LOOP;

  -- Cross-lifecycle hash/identity columns remain present and constrained.
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_runs'::regclass
      AND attname='result_sha256' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_reviews'::regclass
      AND attname='reviewed_result_sha256' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_reviews'::regclass
      AND attname='review_sha256' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND attname='reviewed_result_sha256' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisories'::regclass
      AND attname='review_sha256' AND attnotnull AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid='tsrfarm.plant_analysis_advisory_followup_evaluations'::regclass
      AND attname='evidence_hash' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'A10 required lifecycle hash identity columns are missing';
  END IF;
END;
$plant_analysis_a10_lifecycle_integrity$;

-- With no tenant context, the runtime role must see no tenant-owned lifecycle rows.
DO $plant_analysis_a10_rls_fail_closed$
DECLARE
  relation_name text;
BEGIN
  PERFORM set_config('app.tenant_id','',true);
  FOREACH relation_name IN ARRAY ARRAY[
    'plant_analysis_runs',
    'plant_analysis_reviews',
    'plant_analysis_advisories',
    'plant_analysis_advisory_events',
    'plant_analysis_advisory_followup_links',
    'plant_analysis_advisory_followup_evaluations',
    'plant_analysis_verification_audits'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM tsrfarm.%I',relation_name);
    -- The catalog and grant checks above prove the role has SELECT; FORCE RLS
    -- with an empty tenant context must return zero rows for every ledger.
    IF (CASE relation_name
      WHEN 'plant_analysis_runs' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_runs)
      WHEN 'plant_analysis_reviews' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_reviews)
      WHEN 'plant_analysis_advisories' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_advisories)
      WHEN 'plant_analysis_advisory_events' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_advisory_events)
      WHEN 'plant_analysis_advisory_followup_links' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_advisory_followup_links)
      WHEN 'plant_analysis_advisory_followup_evaluations' THEN (SELECT count(*) FROM tsrfarm.plant_analysis_advisory_followup_evaluations)
      ELSE (SELECT count(*) FROM tsrfarm.plant_analysis_verification_audits)
    END) <> 0 THEN
      RAISE EXCEPTION 'A10 RLS did not fail closed without tenant context: %',relation_name;
    END IF;
  END LOOP;
END;
$plant_analysis_a10_rls_fail_closed$;
