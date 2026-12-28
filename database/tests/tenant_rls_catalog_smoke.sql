-- Catalog-level proof that every tenant-owned relation enforces forced RLS.
-- Run as migration owner after all migrations; runtime role behavior is tested separately.
\set ON_ERROR_STOP on

DO $tenant_rls_catalog$
DECLARE
  table_record record;
  missing_count integer;
  permissive_policy_count integer;
  unscoped_permissive_count integer;
BEGIN
  FOR table_record IN
    SELECT expected.table_name
    FROM (VALUES
      ('tenants'),
      ('tenant_memberships'),
      ('farms'),
      ('plots'),
      ('planting_cycles'),
      ('observations'),
      ('observation_metrics'),
      ('audit_logs'),
      ('planting_cycle_events'),
      ('care_tasks'),
      ('care_templates'),
      ('care_template_versions'),
      ('care_template_items'),
      ('care_task_activities'),
      ('treatment_records'),
      ('harvest_records'),
      ('farm_ledger_entries'),
      ('sync_operations'),
      ('sync_changes'),
      ('sync_bootstrap_sessions'),
      ('sync_bootstrap_items'),
      ('sync_devices'),
      ('sync_device_credentials'),
      ('sync_device_enrollment_challenges'),
      ('plot_boundary_mutation_receipts'),
      ('observation_media_assets'),
      ('plant_health_cases'),
      ('plant_health_assessments'),
      ('plant_health_followups'),
      ('soil_samples'),
      ('soil_test_results'),
      ('care_task_media_assets'),
      ('care_task_media_upload_intents'),
      ('farm_input_items'),
      ('farm_input_movements'),
      ('care_task_outcome_evaluations'),
      ('harvest_stock_lots'),
      ('harvest_stock_sales'),
      ('harvest_stock_movements'),
      ('production_costing_policies'),
      ('production_costing_policy_rules'),
      ('costing_decision_evidence'),
      ('costing_run_snapshots'),
      ('costing_run_source_manifest'),
      ('costing_run_denominator_snapshots')
    ) AS expected(table_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'tsrfarm'
        AND c.relname = table_record.table_name
        AND c.relkind IN ('r','p')
    ) THEN
      RAISE EXCEPTION 'Expected tenant-owned table is missing: %', table_record.table_name;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'tsrfarm'
        AND c.relname = table_record.table_name
        AND c.relrowsecurity
        AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION 'Tenant-owned table must have ENABLE and FORCE RLS: %', table_record.table_name;
    END IF;

    -- PostgreSQL combines permissive policies with OR. A broad permissive
    -- policy can bypass tenant isolation; restrictive policies instead AND
    -- with the permissive result and need not repeat the tenant predicate.
    SELECT count(*) FILTER (WHERE p.permissive = 'PERMISSIVE'),
           count(*) FILTER (
             WHERE p.permissive = 'PERMISSIVE'
               AND position(
                 'app.tenant_id' IN concat_ws(' ', p.qual, p.with_check)
               ) = 0
               -- Membership discovery must lock an active membership before
               -- app.tenant_id exists. Permit only its dedicated policy when
               -- restricted to app_identity_lock and bound to both verified
               -- OIDC transaction claims.
               AND NOT (
                 p.tablename = 'tenant_memberships'
                 AND p.policyname = 'memberships_identity_lock'
                 AND p.roles = ARRAY['app_identity_lock']::name[]
                 AND position('app.auth_issuer' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('app.auth_subject' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
               -- Tenant authorization locks the active tenant before membership
               -- selection; only the non-login identity-lock role may use this
               -- issuer/subject-scoped pre-tenant policy.
               AND NOT (
                 p.tablename = 'tenants'
                 AND p.policyname = 'tenants_identity_lock'
                 AND p.roles = ARRAY['app_identity_lock']::name[]
                 AND position('app.auth_issuer' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('app.auth_subject' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
               AND NOT (
                 p.tablename = 'sync_bootstrap_sessions'
                 AND p.policyname IN (
                   'sync_bootstrap_cleanup_owner_select',
                   'sync_bootstrap_cleanup_owner_lock',
                   'sync_bootstrap_cleanup_owner_delete'
                 )
                 AND p.roles = ARRAY['bootstrap_cleanup_owner']::name[]
                 AND position('expires_at' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('clock_timestamp' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
           )
      INTO permissive_policy_count, unscoped_permissive_count
    FROM pg_policies p
    WHERE p.schemaname = 'tsrfarm'
      AND p.tablename = table_record.table_name;

    IF permissive_policy_count = 0 OR unscoped_permissive_count > 0 THEN
      RAISE EXCEPTION
        'Every permissive tenant RLS policy must be tenant-scoped: table %, permissive %, unscoped %',
        table_record.table_name, permissive_policy_count, unscoped_permissive_count;
    END IF;
  END LOOP;

  SELECT count(*) INTO missing_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'tsrfarm'
    AND c.relname = 'app_users'
    AND c.relkind IN ('r','p')
    AND c.relrowsecurity
    AND c.relforcerowsecurity;

  IF missing_count <> 1 THEN
    RAISE EXCEPTION 'app_users must have ENABLE and FORCE RLS';
  END IF;

  -- Every permissive app_users policy must bind both verified OIDC
  -- dimensions; one safe policy cannot neutralize a broad OR peer.
  SELECT count(*) FILTER (WHERE p.permissive = 'PERMISSIVE'),
         count(*) FILTER (
           WHERE p.permissive = 'PERMISSIVE'
             AND (
               position('app.auth_issuer' IN concat_ws(' ', p.qual, p.with_check)) = 0
               OR position('app.auth_subject' IN concat_ws(' ', p.qual, p.with_check)) = 0
             )
         )
    INTO permissive_policy_count, unscoped_permissive_count
  FROM pg_policies p
  WHERE p.schemaname = 'tsrfarm'
    AND p.tablename = 'app_users';

  IF permissive_policy_count = 0 OR unscoped_permissive_count > 0 THEN
    RAISE EXCEPTION
      'Every permissive app_users policy must bind verified issuer and subject: permissive %, unscoped %',
      permissive_policy_count, unscoped_permissive_count;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN (
      'app_runtime','app_runtime_ci','app_identity_lock',
      'weather_ingestion_runtime','weather_location_lock_owner','cime_monitor_worker','cime_control_owner',
      'bootstrap_cleanup_owner','bootstrap_cleanup_worker'
    )
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'Runtime or identity-lock roles must not bypass RLS';
  END IF;

  IF EXISTS (
    WITH RECURSIVE inherited_roles(role_oid) AS (
      SELECT m.roleid
      FROM pg_auth_members m
      WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'app_runtime_ci')
      UNION
      SELECT m.roleid
      FROM pg_auth_members m
      JOIN inherited_roles ir ON m.member = ir.role_oid
    )
    SELECT 1
    FROM inherited_roles ir
    JOIN pg_roles r ON r.oid = ir.role_oid
    WHERE r.rolsuper OR r.rolbypassrls
  ) THEN
    RAISE EXCEPTION 'app_runtime_ci inherits a role that bypasses RLS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles owner_role ON owner_role.oid = c.relowner
    WHERE n.nspname = 'tsrfarm'
      AND c.relkind IN ('r','p','v','m','S','f','i','I','t','c')
      AND owner_role.rolname IN ('app_runtime','app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'Runtime login/role must not own application relations';
  END IF;
END;
$tenant_rls_catalog$;

-- Future-proof guard: any new table that introduces tenant_id is tenant-owned
-- by default and must join the forced-RLS inventory. This prevents a migration
-- from adding a tenant-bearing table while forgetting to extend the static list.
DO $tenant_id_column_inventory$
DECLARE
  table_record record;
  permissive_policy_count integer;
  unscoped_permissive_count integer;
BEGIN
  FOR table_record IN
    SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'tsrfarm'
      AND c.relkind IN ('r', 'p')
      AND a.attname = 'tenant_id'
      AND a.attnum > 0
      AND NOT a.attisdropped
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'tsrfarm'
        AND c.relname = table_record.table_name
        AND c.relrowsecurity
        AND c.relforcerowsecurity
    ) THEN
      RAISE EXCEPTION
        'Table with tenant_id must have ENABLE and FORCE RLS: %',
        table_record.table_name;
    END IF;

    -- Tenant ownership is mandatory, not nullable metadata. A nullable
    -- tenant_id can create rows outside the tenant boundary even when RLS is
    -- enabled and every policy is correctly scoped.
    IF EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'tsrfarm'
        AND c.relname = table_record.table_name
        AND a.attname = 'tenant_id'
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND NOT a.attnotnull
    ) THEN
      RAISE EXCEPTION
        'Tenant-owned table must declare tenant_id NOT NULL: %',
        table_record.table_name;
    END IF;

    SELECT count(*) FILTER (WHERE p.permissive = 'PERMISSIVE'),
           count(*) FILTER (
             WHERE p.permissive = 'PERMISSIVE'
               AND position(
                 'app.tenant_id' IN concat_ws(' ', p.qual, p.with_check)
               ) = 0
               AND NOT (
                 p.tablename = 'tenant_memberships'
                 AND p.policyname = 'memberships_identity_lock'
                 AND p.roles = ARRAY['app_identity_lock']::name[]
                 AND position('app.auth_issuer' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('app.auth_subject' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
               AND NOT (
                 p.tablename = 'tenants'
                 AND p.policyname = 'tenants_identity_lock'
                 AND p.roles = ARRAY['app_identity_lock']::name[]
                 AND position('app.auth_issuer' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('app.auth_subject' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
               AND NOT (
                 p.tablename = 'sync_bootstrap_sessions'
                 AND p.policyname IN (
                   'sync_bootstrap_cleanup_owner_select',
                   'sync_bootstrap_cleanup_owner_lock',
                   'sync_bootstrap_cleanup_owner_delete'
                 )
                 AND p.roles = ARRAY['bootstrap_cleanup_owner']::name[]
                 AND position('expires_at' IN concat_ws(' ', p.qual, p.with_check)) > 0
                 AND position('clock_timestamp' IN concat_ws(' ', p.qual, p.with_check)) > 0
               )
           )
      INTO permissive_policy_count, unscoped_permissive_count
    FROM pg_policies p
    WHERE p.schemaname = 'tsrfarm'
      AND p.tablename = table_record.table_name;

    IF permissive_policy_count = 0 OR unscoped_permissive_count > 0 THEN
      RAISE EXCEPTION
        'Every permissive policy on a tenant_id table must be tenant-scoped: table %, permissive %, unscoped %',
        table_record.table_name, permissive_policy_count, unscoped_permissive_count;
    END IF;
  END LOOP;
END;
$tenant_id_column_inventory$;

-- Tenant-owned relations may only reference another tenant-owned relation
-- through a composite FK that carries tenant_id on both sides. This makes
-- cross-tenant parent/child mismatches impossible at the database boundary,
-- even when application authorization is accidentally bypassed.
DO $tenant_composite_fk_inventory$
DECLARE
  foreign_key_record record;
BEGIN
  FOR foreign_key_record IN
    SELECT
      constraint_record.conname AS constraint_name,
      source_relation.relname AS source_table,
      target_relation.relname AS target_table,
      pg_get_constraintdef(constraint_record.oid) AS constraint_definition
    FROM pg_constraint constraint_record
    JOIN pg_class source_relation
      ON source_relation.oid = constraint_record.conrelid
    JOIN pg_namespace source_schema
      ON source_schema.oid = source_relation.relnamespace
    JOIN pg_attribute source_tenant
      ON source_tenant.attrelid = source_relation.oid
     AND source_tenant.attname = 'tenant_id'
     AND source_tenant.attnum > 0
     AND NOT source_tenant.attisdropped
    JOIN pg_class target_relation
      ON target_relation.oid = constraint_record.confrelid
    JOIN pg_namespace target_schema
      ON target_schema.oid = target_relation.relnamespace
    JOIN pg_attribute target_tenant
      ON target_tenant.attrelid = target_relation.oid
     AND target_tenant.attname = 'tenant_id'
     AND target_tenant.attnum > 0
     AND NOT target_tenant.attisdropped
    WHERE constraint_record.contype = 'f'
      AND source_schema.nspname = 'tsrfarm'
      AND target_schema.nspname = 'tsrfarm'
      AND NOT EXISTS (
        SELECT 1
        FROM generate_subscripts(constraint_record.conkey, 1) AS key_position(position)
        WHERE constraint_record.conkey[key_position.position] = source_tenant.attnum
          AND constraint_record.confkey[key_position.position] = target_tenant.attnum
      )
  LOOP
    RAISE EXCEPTION
      'Tenant-owned FK %.% -> % must pair tenant_id on both sides: %',
      foreign_key_record.source_table,
      foreign_key_record.constraint_name,
      foreign_key_record.target_table,
      foreign_key_record.constraint_definition;
  END LOOP;
END;
$tenant_composite_fk_inventory$;

\echo 'Tenant RLS catalog coverage checks passed.'


-- Published encyclopedia view lineage and materialized-view drift guard.
-- This is catalog-level verification, independent of migration source text.
DO $published_view_catalog$
DECLARE
  view_oid oid := to_regclass('tsrfarm.published_crop_encyclopedia');
  owner_name name;
  view_options text[];
  actual_dependencies text[];
  expected_dependencies text[] := ARRAY[
    'crop_profile_sources',
    'crop_profiles',
    'crops',
    'knowledge_sources'
  ]::text[];
BEGIN
  IF view_oid IS NULL THEN
    RAISE EXCEPTION 'Published crop encyclopedia view is missing';
  END IF;

  SELECT owner_role.rolname, relation.reloptions
    INTO owner_name, view_options
  FROM pg_class relation
  JOIN pg_roles owner_role ON owner_role.oid = relation.relowner
  WHERE relation.oid = view_oid
    AND relation.relkind = 'v';

  IF owner_name IS DISTINCT FROM 'app_encyclopedia_reader'::name THEN
    RAISE EXCEPTION 'Published encyclopedia view has unexpected owner: %', owner_name;
  END IF;

  IF NOT ('security_barrier=true' = ANY(coalesce(view_options, ARRAY[]::text[])))
     OR NOT ('security_invoker=false' = ANY(coalesce(view_options, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'Published encyclopedia view security options differ from reviewed contract: %', view_options;
  END IF;

  SELECT array_agg(DISTINCT dependency_relation.relname::text ORDER BY dependency_relation.relname::text)
    INTO actual_dependencies
  FROM pg_rewrite rewrite_rule
  JOIN pg_depend dependency
    ON dependency.classid = 'pg_rewrite'::regclass
   AND dependency.objid = rewrite_rule.oid
   AND dependency.refclassid = 'pg_class'::regclass
  JOIN pg_class dependency_relation
    ON dependency_relation.oid = dependency.refobjid
  JOIN pg_namespace dependency_schema
    ON dependency_schema.oid = dependency_relation.relnamespace
  WHERE rewrite_rule.ev_class = view_oid
    AND dependency_schema.nspname = 'tsrfarm'
    AND dependency.refobjid <> view_oid
    AND dependency_relation.relkind IN ('r', 'p', 'v', 'm', 'f');

  IF actual_dependencies IS DISTINCT FROM expected_dependencies THEN
    RAISE EXCEPTION
      'Published encyclopedia dependency drift: expected %, observed %',
      expected_dependencies, actual_dependencies;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class relation
    JOIN pg_namespace relation_schema ON relation_schema.oid = relation.relnamespace
    WHERE relation_schema.nspname = 'tsrfarm'
      AND relation.relkind = 'm'
  ) THEN
    RAISE EXCEPTION 'Unreviewed materialized view detected in tsrfarm';
  END IF;
END;
$published_view_catalog$;

-- Fail closed on every view-like object in the application schema.
-- Each reviewed read model has an explicit owner, security options, dependencies and ACL contract.
DO $view_inventory$
DECLARE
  actual_view_count integer;
BEGIN
  SELECT count(*)::integer
    INTO actual_view_count
  FROM pg_class relation
  JOIN pg_namespace relation_schema ON relation_schema.oid = relation.relnamespace
  WHERE relation_schema.nspname = 'tsrfarm'
    AND relation.relkind = 'v';

  IF actual_view_count <> 2 THEN
    RAISE EXCEPTION
      'Expected exactly two reviewed tsrfarm views, found %; review every new view before allowing it',
      actual_view_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class relation
    JOIN pg_namespace relation_schema ON relation_schema.oid = relation.relnamespace
    JOIN pg_roles owner_role ON owner_role.oid = relation.relowner
    WHERE relation_schema.nspname = 'tsrfarm'
      AND relation.relkind = 'v'
      AND (
        NOT (
          (relation.relname = 'published_crop_encyclopedia' AND owner_role.rolname = 'app_encyclopedia_reader')
          OR (relation.relname = 'approved_agronomy_evidence' AND owner_role.rolname = 'app_agronomy_evidence_reader')
        )
        OR NOT ('security_barrier=true' = ANY(coalesce(relation.reloptions, ARRAY[]::text[])))
        OR NOT ('security_invoker=false' = ANY(coalesce(relation.reloptions, ARRAY[]::text[])))
      )
  ) THEN
    RAISE EXCEPTION
      'Unexpected tsrfarm view name, owner or security options; update the reviewed view allowlist explicitly';
  END IF;
END;
$view_inventory$;
