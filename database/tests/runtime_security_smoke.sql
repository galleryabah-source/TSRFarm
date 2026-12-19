-- Runtime security verification. Execute using the actual app_runtime_ci login,
-- not SET ROLE from a database-owner session.
\set ON_ERROR_STOP on

DO $runtime_identity$
DECLARE
  role_record record;
  resolved_tenants regclass;
  visible_farms integer;
BEGIN
  IF session_user <> 'app_runtime_ci' OR current_user <> 'app_runtime_ci' THEN
    RAISE EXCEPTION 'Expected real app_runtime_ci login; session_user %, current_user %',
      session_user, current_user;
  END IF;

  SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin
    INTO role_record
  FROM pg_roles
  WHERE rolname = current_user;

  IF role_record.rolsuper OR role_record.rolbypassrls
     OR role_record.rolcreatedb OR role_record.rolcreaterole
     OR NOT role_record.rolcanlogin THEN
    RAISE EXCEPTION 'Runtime login has unexpected role attributes';
  END IF;

  -- app_runtime is a non-login privilege bundle. The CI login may inherit
  -- exactly this role and no additional role memberships.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles r
    WHERE r.rolname = 'app_runtime'
      AND NOT r.rolcanlogin
      AND NOT r.rolinherit
      AND NOT r.rolsuper
      AND NOT r.rolbypassrls
      AND NOT r.rolcreatedb
      AND NOT r.rolcreaterole
      AND NOT r.rolreplication
  ) THEN
    RAISE EXCEPTION 'app_runtime must remain a non-login, non-inheriting, unprivileged role';
  END IF;

  IF NOT pg_has_role('app_runtime_ci', 'app_runtime', 'USAGE')
     OR EXISTS (
       SELECT 1
       FROM pg_auth_members m
       WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'app_runtime_ci')
         AND m.roleid <> (SELECT oid FROM pg_roles WHERE rolname = 'app_runtime')
     )
     OR EXISTS (
       SELECT 1
       FROM pg_auth_members m
       WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'app_runtime')
     ) THEN
    RAISE EXCEPTION 'app_runtime_ci must inherit only the isolated app_runtime role';
  END IF;

  IF NOT has_schema_privilege(current_user, 'tsrfarm', 'USAGE')
     OR has_schema_privilege(current_user, 'tsrfarm', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime schema privileges are not least-privilege';
  END IF;

  IF current_schemas(false) <> ARRAY['tsrfarm']::name[] THEN
    RAISE EXCEPTION 'Unexpected runtime search_path: %', current_schemas(false);
  END IF;

  resolved_tenants := to_regclass('tenants');
  IF resolved_tenants IS DISTINCT FROM to_regclass('tsrfarm.tenants') THEN
    RAISE EXCEPTION 'Unqualified tenants relation did not resolve to tsrfarm.tenants';
  END IF;

  IF has_schema_privilege(current_user, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime login must not create objects in public';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_namespace n
    JOIN pg_roles owner_role ON owner_role.oid = n.nspowner
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'Runtime login/role must not own any schema';
  END IF;

  -- Runtime is an application principal, never a schema owner or DDL principal.
  IF EXISTS (
    SELECT 1 FROM pg_namespace n
    WHERE has_schema_privilege(current_user, n.oid, 'CREATE')
  ) THEN
    RAISE EXCEPTION 'Runtime login has CREATE on at least one schema';
  END IF;

  BEGIN
    EXECUTE 'CREATE TABLE tsrfarm.runtime_security_forbidden (id integer)';
    RAISE EXCEPTION 'Runtime login unexpectedly created a table';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    EXECUTE 'SELECT count(*) FROM public.runtime_security_probe';
    RAISE EXCEPTION 'Runtime login unexpectedly read public.runtime_security_probe';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  -- All six bootstrap snapshot source tables are lifecycle/append-only data.
  -- Runtime must not hard-delete or truncate any source behind a bootstrap snapshot.
  IF has_table_privilege(current_user, 'tsrfarm.farms', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.plots', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.planting_cycles', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.planting_cycle_events', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.observations', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.observation_metrics', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.farms', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.plots', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.planting_cycles', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.planting_cycle_events', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.observations', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.observation_metrics', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Runtime login must not hard-delete or truncate any bootstrap snapshot source table';
  END IF;

  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.farms WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from farms';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.plots WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from plots';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.planting_cycles WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from planting_cycles';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.planting_cycle_events WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from planting_cycle_events';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.observations WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from observations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    EXECUTE 'DELETE FROM tsrfarm.observation_metrics WHERE false';
    RAISE EXCEPTION 'Runtime login unexpectedly deleted from observation_metrics';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- app_runtime must not receive direct UPDATE rights merely to obtain row locks.
  IF has_table_privilege(current_user, 'tsrfarm.app_users', 'UPDATE')
     OR has_column_privilege(current_user, 'tsrfarm.app_users', 'id', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime login must not update app_users directly';
  END IF;

  IF NOT has_function_privilege(current_user,
       'tsrfarm.lock_active_app_user(text,text)', 'EXECUTE')
     OR NOT has_function_privilege(current_user,
       'tsrfarm.lock_active_tenant_membership(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Runtime login must be able to execute the restricted identity and membership lock functions';
  END IF;

  IF (SELECT count(*) FROM tsrfarm.lock_active_tenant_membership(
        '10000000-0000-4000-8000-000000000001'::uuid,
        '10000000-0000-4000-8000-000000000101'::uuid
      )) <> 0 THEN
    RAISE EXCEPTION 'Unexpected membership fixture found during pre-seed security smoke';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'app_identity_lock'
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
  ) THEN
    RAISE EXCEPTION 'Identity lock function owner has unsafe role attributes';
  END IF;

  PERFORM set_config('app.auth_issuer', 'https://issuer-one.example.test', true);
  PERFORM set_config('app.auth_subject', 'ci|runtime-security-probe', true);
  IF tsrfarm.lock_active_app_user(
       'https://issuer-one.example.test', 'ci|runtime-security-probe'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected identity fixture found during pre-seed security smoke';
  END IF;

  BEGIN
    EXECUTE $sql$
      SELECT id FROM tsrfarm.app_users
      WHERE auth_issuer = 'https://issuer-one.example.test'
      FOR SHARE
    $sql$;
    RAISE EXCEPTION 'Runtime login unexpectedly acquired a direct app_users row lock';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;

  SELECT count(*) INTO visible_farms FROM tsrfarm.farms;
  IF visible_farms <> 0 THEN
    RAISE EXCEPTION 'RLS must fail closed without tenant context; visible farms %',
      visible_farms;
  END IF;
END;
$runtime_identity$;

DO $platform_privileges$
DECLARE
  table_name text;
BEGIN
  -- Runtime may consume the curated global catalog, but must not change it.
  FOREACH table_name IN ARRAY ARRAY[
    'crops', 'crop_varieties', 'growth_stages', 'crop_metrics'
  ] LOOP
    IF NOT has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'SELECT')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'INSERT')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'UPDATE')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'DELETE')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'TRUNCATE')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'REFERENCES')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'TRIGGER')
       OR EXISTS (
         SELECT 1
         FROM pg_attribute a
         WHERE a.attrelid = to_regclass(format('tsrfarm.%I', table_name))
           AND a.attnum > 0 AND NOT a.attisdropped
           AND (
             has_column_privilege(current_user, a.attrelid, a.attnum, 'INSERT')
             OR has_column_privilege(current_user, a.attrelid, a.attnum, 'UPDATE')
             OR has_column_privilege(current_user, a.attrelid, a.attnum, 'REFERENCES')
           )
       ) THEN
      RAISE EXCEPTION 'Runtime catalog privileges must be read-only: %', table_name;
    END IF;
  END LOOP;

  -- Knowledge curation, source ingestion, editorial reviews, and maintenance
  -- approvals are platform workflows; ordinary tenant API runtime gets no
  -- direct table access to their backing records.
  FOREACH table_name IN ARRAY ARRAY[
    'crop_profiles', 'crop_profile_sources',
    'knowledge_sources', 'knowledge_documents', 'knowledge_document_versions',
    'knowledge_topics', 'knowledge_claims', 'knowledge_claim_sources',
    'knowledge_revisions', 'knowledge_revision_claims', 'knowledge_reviews',
    'knowledge_ingestion_runs', 'knowledge_chunks',
    'maintenance_jobs', 'maintenance_findings', 'maintenance_approvals',
    'maintenance_audit_events', 'maintenance_outbox_events'
  ] LOOP
    IF has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'SELECT')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'INSERT')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'UPDATE')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'DELETE')
       OR has_table_privilege(current_user, format('tsrfarm.%I', table_name), 'TRUNCATE') THEN
      RAISE EXCEPTION 'Runtime must not access platform workflow table directly: %', table_name;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT allowed_table.relname
    FROM pg_class allowed_table
    JOIN pg_namespace table_ns ON table_ns.oid = allowed_table.relnamespace
    WHERE table_ns.nspname = 'tsrfarm'
      AND allowed_table.relname IN ('audit_logs', 'sync_changes', 'sync_bootstrap_items')
      AND EXISTS (
        SELECT 1
        FROM pg_class sequence_class
        JOIN pg_depend dependency
          ON dependency.classid = 'pg_class'::regclass
         AND dependency.objid = sequence_class.oid
         AND dependency.refclassid = 'pg_class'::regclass
         AND dependency.refobjid = allowed_table.oid
         AND dependency.deptype IN ('a', 'i')
        WHERE sequence_class.relkind = 'S'
          AND NOT has_sequence_privilege(current_user, sequence_class.oid, 'USAGE')
      )
  ) THEN
    RAISE EXCEPTION 'Runtime is missing USAGE on an append-only table sequence';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class sequence_class
    JOIN pg_namespace sequence_ns ON sequence_ns.oid = sequence_class.relnamespace
    WHERE sequence_ns.nspname = 'tsrfarm'
      AND sequence_class.relkind = 'S'
      AND (
        has_sequence_privilege(current_user, sequence_class.oid, 'USAGE')
        OR has_sequence_privilege(current_user, sequence_class.oid, 'SELECT')
        OR has_sequence_privilege(current_user, sequence_class.oid, 'UPDATE')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend dependency
        JOIN pg_class owning_table ON owning_table.oid = dependency.refobjid
        JOIN pg_namespace table_ns ON table_ns.oid = owning_table.relnamespace
        WHERE dependency.classid = 'pg_class'::regclass
          AND dependency.objid = sequence_class.oid
          AND dependency.refclassid = 'pg_class'::regclass
          AND dependency.deptype IN ('a', 'i')
          AND table_ns.nspname = 'tsrfarm'
          AND owning_table.relname IN ('audit_logs', 'sync_changes', 'sync_bootstrap_items')
      )
  ) THEN
    RAISE EXCEPTION 'Runtime has access to a sequence outside the append-only allowlist';
  END IF;

  IF NOT has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'SELECT') THEN
    RAISE EXCEPTION 'Runtime must retain read access to the published crop encyclopedia view';
  END IF;

  -- The published view is a read model, not a write interface. Keep its
  -- effective table- and column-level privileges strictly read-only.
  IF has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'INSERT')
     OR has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'UPDATE')
     OR has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'REFERENCES')
     OR has_table_privilege(current_user, 'tsrfarm.published_crop_encyclopedia', 'TRIGGER')
     OR EXISTS (
       SELECT 1
       FROM pg_attribute a
       WHERE a.attrelid = 'tsrfarm.published_crop_encyclopedia'::regclass
         AND a.attnum > 0 AND NOT a.attisdropped
         AND (
           has_column_privilege(current_user, a.attrelid, a.attnum, 'INSERT')
           OR has_column_privilege(current_user, a.attrelid, a.attnum, 'UPDATE')
           OR has_column_privilege(current_user, a.attrelid, a.attnum, 'REFERENCES')
         )
     ) THEN
    RAISE EXCEPTION 'Runtime published encyclopedia privileges must be read-only';
  END IF;
END;
$platform_privileges$;


DO $encyclopedia_view_boundary$
DECLARE
  reader_oid oid;
  relation_record record;
BEGIN
  SELECT oid INTO reader_oid
  FROM pg_roles
  WHERE rolname = 'app_encyclopedia_reader';

  IF reader_oid IS NULL THEN
    RAISE EXCEPTION 'Dedicated encyclopedia view owner role is missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE oid = reader_oid
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'Encyclopedia view owner must be isolated, NOLOGIN, NOINHERIT and unprivileged';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid = reader_oid OR member = reader_oid
  ) THEN
    RAISE EXCEPTION 'Encyclopedia view owner must not participate in role inheritance';
  END IF;

  IF NOT has_schema_privilege(reader_oid, 'tsrfarm', 'USAGE')
     OR has_schema_privilege(reader_oid, 'tsrfarm', 'CREATE') THEN
    RAISE EXCEPTION 'Encyclopedia view owner schema privileges are not least-privilege';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'tsrfarm'
      AND c.relname = 'published_crop_encyclopedia'
      AND c.relkind = 'v'
      AND c.relowner = reader_oid
      AND 'security_barrier=true' = ANY(COALESCE(c.reloptions, ARRAY[]::text[]))
      AND 'security_invoker=false' = ANY(COALESCE(c.reloptions, ARRAY[]::text[]))
  ) THEN
    RAISE EXCEPTION 'Published encyclopedia view must use the dedicated owner and explicit barrier/definer semantics';
  END IF;

  FOR relation_record IN
    SELECT c.oid, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'tsrfarm'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    IF relation_record.relname = ANY(ARRAY[
      'crops', 'crop_profiles', 'crop_profile_sources', 'knowledge_sources'
    ]) THEN
      IF NOT has_table_privilege(reader_oid, relation_record.oid, 'SELECT')
         OR has_table_privilege(reader_oid, relation_record.oid, 'INSERT')
         OR has_table_privilege(reader_oid, relation_record.oid, 'UPDATE')
         OR has_table_privilege(reader_oid, relation_record.oid, 'DELETE')
         OR has_table_privilege(reader_oid, relation_record.oid, 'TRUNCATE')
         OR has_table_privilege(reader_oid, relation_record.oid, 'REFERENCES')
         OR has_table_privilege(reader_oid, relation_record.oid, 'TRIGGER') THEN
        RAISE EXCEPTION 'Encyclopedia view owner must have SELECT only on source relation %', relation_record.relname;
      END IF;
    ELSIF relation_record.relname <> 'published_crop_encyclopedia'
      AND (
        has_table_privilege(reader_oid, relation_record.oid, 'SELECT')
        OR has_table_privilege(reader_oid, relation_record.oid, 'INSERT')
        OR has_table_privilege(reader_oid, relation_record.oid, 'UPDATE')
        OR has_table_privilege(reader_oid, relation_record.oid, 'DELETE')
        OR has_table_privilege(reader_oid, relation_record.oid, 'TRUNCATE')
        OR has_table_privilege(reader_oid, relation_record.oid, 'REFERENCES')
        OR has_table_privilege(reader_oid, relation_record.oid, 'TRIGGER')
      ) THEN
      RAISE EXCEPTION 'Encyclopedia view owner has unexpected access to relation %', relation_record.relname;
    END IF;
  END LOOP;

  IF has_table_privilege('app_runtime_ci', 'tsrfarm.crop_profiles', 'SELECT')
     OR has_table_privilege('app_runtime_ci', 'tsrfarm.crop_profile_sources', 'SELECT')
     OR has_table_privilege('app_runtime_ci', 'tsrfarm.knowledge_sources', 'SELECT')
     OR NOT has_table_privilege('app_runtime_ci', 'tsrfarm.published_crop_encyclopedia', 'SELECT') THEN
    RAISE EXCEPTION 'API runtime must read the published view without direct curation-table access';
  END IF;
END;
$encyclopedia_view_boundary$;


DO $schema_acl_inventory$
BEGIN
  -- Schema ACLs are independent of table grants. Runtime principals may use
  -- the private application schema but must never create objects in any schema.
  IF has_schema_privilege('app_runtime', 'tsrfarm', 'USAGE') IS NOT TRUE
     OR has_schema_privilege('app_runtime', 'tsrfarm', 'CREATE')
     OR has_schema_privilege('app_runtime_ci', 'tsrfarm', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime principals must have tsrfarm USAGE only';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_namespace n
    WHERE has_schema_privilege('app_runtime', n.oid, 'CREATE')
       OR has_schema_privilege('app_runtime_ci', n.oid, 'CREATE')
  ) THEN
    RAISE EXCEPTION 'A runtime principal has effective CREATE on a schema';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_namespace n
    JOIN pg_roles owner_role ON owner_role.oid = n.nspowner
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'Runtime principals must not own schemas';
  END IF;

  -- PUBLIC schema CREATE is especially dangerous because every role inherits
  -- it. The private tsrfarm schema must not expose CREATE to PUBLIC.
  IF EXISTS (
    SELECT 1
    FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(
      COALESCE(n.nspacl, acldefault('n', n.nspowner))
    ) acl
    WHERE n.nspname = 'tsrfarm'
      AND acl.grantee = 0
      AND acl.privilege_type = 'CREATE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC must not have CREATE on the private tsrfarm schema';
  END IF;
END;
$schema_acl_inventory$;


DO $object_ownership_inventory$
BEGIN
  -- Runtime identities are principals, never owners. Check the full database
  -- catalog rather than only the application schema: ownership conveys DDL
  -- and lifecycle powers that ordinary GRANT/REVOKE checks do not capture.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_roles owner_role ON owner_role.oid = c.relowner
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'i', 'I')
  ) THEN
    RAISE EXCEPTION 'A runtime principal owns a relation, sequence, foreign table or index in the database';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_roles owner_role ON owner_role.oid = p.proowner
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'A runtime principal owns a routine in the database';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_roles owner_role ON owner_role.oid = t.typowner
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'A runtime principal owns a type in the database';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_database d
    JOIN pg_roles owner_role ON owner_role.oid = d.datdba
    WHERE owner_role.rolname IN ('app_runtime', 'app_runtime_ci')
  ) THEN
    RAISE EXCEPTION 'A runtime principal owns a database';
  END IF;
END;
$object_ownership_inventory$;


DO $effective_acl_inventory$
DECLARE
  relation_record record;
  allowed_relations text[] := ARRAY[
    'tenants', 'tenant_memberships', 'farms', 'plots', 'planting_cycles',
    'observations', 'observation_metrics', 'audit_logs', 'app_users',
    'planting_cycle_events', 'sync_operations', 'sync_changes',
    'sync_bootstrap_sessions', 'sync_bootstrap_items', 'sync_devices',
    'sync_device_credentials', 'sync_device_enrollment_challenges',
    'crops', 'crop_varieties', 'growth_stages', 'crop_metrics',
    'published_crop_encyclopedia'
  ];
BEGIN
  -- Check effective privileges, including inherited grants and PUBLIC, rather
  -- than only direct grants recorded against app_runtime.
  FOR relation_record IN
    SELECT c.oid, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'tsrfarm'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    IF (
      has_table_privilege(current_user, relation_record.oid, 'SELECT')
      OR has_table_privilege(current_user, relation_record.oid, 'INSERT')
      OR has_table_privilege(current_user, relation_record.oid, 'UPDATE')
      OR has_table_privilege(current_user, relation_record.oid, 'DELETE')
      OR has_table_privilege(current_user, relation_record.oid, 'TRUNCATE')
      OR has_table_privilege(current_user, relation_record.oid, 'REFERENCES')
      OR has_table_privilege(current_user, relation_record.oid, 'TRIGGER')
      OR EXISTS (
        SELECT 1
        FROM pg_attribute a
        WHERE a.attrelid = relation_record.oid
          AND a.attnum > 0 AND NOT a.attisdropped
          AND (
            has_column_privilege(current_user, relation_record.oid, a.attnum, 'SELECT')
            OR has_column_privilege(current_user, relation_record.oid, a.attnum, 'INSERT')
            OR has_column_privilege(current_user, relation_record.oid, a.attnum, 'UPDATE')
            OR has_column_privilege(current_user, relation_record.oid, a.attnum, 'REFERENCES')
          )
      )
    ) AND NOT (relation_record.relname = ANY(allowed_relations)) THEN
      RAISE EXCEPTION 'Runtime has unexpected effective privileges on relation: %',
        relation_record.relname;
    END IF;
  END LOOP;

  -- Prevent future objects from silently inheriting grants to runtime or PUBLIC.
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE n.nspname = 'tsrfarm'
      AND (
        acl.grantee = 0
        OR pg_has_role('app_runtime', acl.grantee, 'USAGE')
        OR pg_has_role('app_runtime_ci', acl.grantee, 'USAGE')
      )
      AND acl.privilege_type IN (
        'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
        'REFERENCES', 'TRIGGER', 'USAGE', 'EXECUTE'
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected default privileges expose future tsrfarm objects to runtime or PUBLIC';
  END IF;
END;
$effective_acl_inventory$;


DO $effective_sequence_acl$
DECLARE
  sequence_record record;
  allowed_sequence boolean;
BEGIN
  -- Inventory effective privileges on every application sequence, including
  -- grants inherited through roles and PUBLIC. Only sequences owned by the
  -- three append-only runtime tables are permitted.
  FOR sequence_record IN
    SELECT sequence_class.oid, sequence_ns.nspname AS schema_name,
           sequence_class.relname AS sequence_name,
           has_sequence_privilege(current_user, sequence_class.oid, 'USAGE') AS can_use,
           has_sequence_privilege(current_user, sequence_class.oid, 'SELECT') AS can_select,
           has_sequence_privilege(current_user, sequence_class.oid, 'UPDATE') AS can_update,
           EXISTS (
             SELECT 1
             FROM pg_depend dependency
             JOIN pg_class owning_table ON owning_table.oid = dependency.refobjid
             JOIN pg_namespace table_ns ON table_ns.oid = owning_table.relnamespace
             WHERE dependency.classid = 'pg_class'::regclass
               AND dependency.objid = sequence_class.oid
               AND dependency.refclassid = 'pg_class'::regclass
               AND dependency.deptype IN ('a', 'i')
               AND table_ns.nspname = 'tsrfarm'
               AND owning_table.relname IN ('audit_logs', 'sync_changes', 'sync_bootstrap_items')
           ) AS is_allowed
    FROM pg_class sequence_class
    JOIN pg_namespace sequence_ns ON sequence_ns.oid = sequence_class.relnamespace
    WHERE sequence_class.relkind = 'S'
      AND sequence_ns.nspname NOT IN ('pg_catalog', 'information_schema')
  LOOP
    allowed_sequence := sequence_record.is_allowed;
    IF (sequence_record.can_use OR sequence_record.can_select OR sequence_record.can_update)
       AND NOT allowed_sequence THEN
      RAISE EXCEPTION 'Runtime has unexpected effective sequence privilege on %.%',
        sequence_record.schema_name, sequence_record.sequence_name;
    END IF;

    IF allowed_sequence AND (
      NOT sequence_record.can_use
      OR NOT sequence_record.can_select
      OR sequence_record.can_update
    ) THEN
      RAISE EXCEPTION 'Runtime sequence privileges are not exact on %.%',
        sequence_record.schema_name, sequence_record.sequence_name;
    END IF;
  END LOOP;
END;
$effective_sequence_acl$;

DO $function_security$
DECLARE
  function_record record;
  audited_count integer := 0;
BEGIN
  -- PostgreSQL implicitly searches pg_temp first when it is omitted from
  -- search_path. Pin trigger and SECURITY DEFINER functions to trusted schemas.
  FOR function_record IN
    SELECT p.oid::regprocedure AS function_signature,
           p.proname,
           p.proconfig,
           p.prosecdef,
           pg_get_userbyid(p.proowner) AS owner_name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'tsrfarm'
      AND p.proname IN (
        'enforce_knowledge_publication_guard',
        'refresh_crop_profile_search_document',
        'record_sync_change',
        'record_observation_metric_sync_change',
        'lock_active_tenant_membership',
        'lock_active_app_user',
        'claim_monitor_maintenance_job',
        'start_monitor_maintenance_job',
        'heartbeat_monitor_maintenance_job',
        'complete_monitor_maintenance_job',
        'fail_monitor_maintenance_job',
        'claim_cime_outbox_event',
        'ack_cime_outbox_event',
        'fail_cime_outbox_event',
        'heartbeat_cime_outbox_event',
        'enqueue_cime_maintenance_job',
        'request_cime_maintenance_job_cancellation',
        'finish_monitor_maintenance_job_cancellation',
        'consume_cime_maintenance_approval',
        'consume_cime_inbox_event'
      )
  LOOP
    audited_count := audited_count + 1;
    IF function_record.proconfig IS NULL
       OR NOT (function_record.proconfig @>
         ARRAY['search_path=pg_catalog, tsrfarm, pg_temp']) THEN
      RAISE EXCEPTION 'Function has no pinned trusted search_path: % (%)',
        function_record.function_signature, function_record.proconfig;
    END IF;

    -- The runtime login is never allowed to own executable code. Ownership
    -- implies control over function definition and can bypass ordinary ACL
    -- boundaries during future migrations or accidental ownership changes.
    IF function_record.owner_name IN ('app_runtime', 'app_runtime_ci') THEN
      RAISE EXCEPTION 'Runtime principal owns an application function: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname IN (
         'lock_active_tenant_membership',
         'lock_active_app_user'
       )
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_identity_lock') THEN
      RAISE EXCEPTION 'Identity SECURITY DEFINER function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname IN (
         'claim_monitor_maintenance_job',
         'start_monitor_maintenance_job',
         'heartbeat_monitor_maintenance_job',
         'complete_monitor_maintenance_job',
         'fail_monitor_maintenance_job',
         'finish_monitor_maintenance_job_cancellation'
       )
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_monitor_executor') THEN
      RAISE EXCEPTION 'CIME monitor SECURITY DEFINER function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname IN (
         'claim_cime_outbox_event', 'ack_cime_outbox_event', 'fail_cime_outbox_event',
         'heartbeat_cime_outbox_event'
       )
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_outbox_executor') THEN
      RAISE EXCEPTION 'CIME outbox SECURITY DEFINER function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname = 'enqueue_cime_maintenance_job'
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_scheduler_executor') THEN
      RAISE EXCEPTION 'CIME scheduler SECURITY DEFINER function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname = 'request_cime_maintenance_job_cancellation'
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_control_executor') THEN
      RAISE EXCEPTION 'CIME cancellation control function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname = 'consume_cime_maintenance_approval'
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_approval_executor') THEN
      RAISE EXCEPTION 'CIME approval consumer function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname = 'consume_cime_inbox_event'
       AND (NOT function_record.prosecdef
         OR function_record.owner_name <> 'app_cime_inbox_executor') THEN
      RAISE EXCEPTION 'CIME inbox consumer function has unsafe mode or owner: %',
        function_record.function_signature;
    END IF;

    IF function_record.proname NOT IN (
         'lock_active_tenant_membership',
         'lock_active_app_user',
         'claim_monitor_maintenance_job',
         'start_monitor_maintenance_job',
         'heartbeat_monitor_maintenance_job',
         'complete_monitor_maintenance_job',
         'fail_monitor_maintenance_job',
         'claim_cime_outbox_event',
         'ack_cime_outbox_event',
         'fail_cime_outbox_event',
         'heartbeat_cime_outbox_event',
         'enqueue_cime_maintenance_job',
         'request_cime_maintenance_job_cancellation',
         'finish_monitor_maintenance_job_cancellation',
         'consume_cime_maintenance_approval',
         'consume_cime_inbox_event'
       )
       AND function_record.prosecdef THEN
      RAISE EXCEPTION 'Trigger helper must not be SECURITY DEFINER: %',
        function_record.function_signature;
    END IF;
  END LOOP;

  IF audited_count <> 20 THEN
    RAISE EXCEPTION 'Expected twenty audited trigger/identity/CIME functions, found %', audited_count;
  END IF;

  -- Enumerate every SECURITY DEFINER function in the application schema.
  -- Approved entry points are the two issuer/subject-bound identity locks and
  -- five explicitly owned CIME monitor capabilities; all additions fail closed.
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'tsrfarm'
      AND p.prosecdef
      AND NOT (
        (p.proname = 'lock_active_app_user'
          AND p.oid = 'tsrfarm.lock_active_app_user(text,text)'::regprocedure)
        OR
        (p.proname = 'lock_active_tenant_membership'
          AND p.oid = 'tsrfarm.lock_active_tenant_membership(uuid,uuid)'::regprocedure)
        OR
        (p.proname = 'claim_monitor_maintenance_job'
          AND p.oid = 'tsrfarm.claim_monitor_maintenance_job(text,integer)'::regprocedure)
        OR
        (p.proname = 'start_monitor_maintenance_job'
          AND p.oid = 'tsrfarm.start_monitor_maintenance_job(uuid,text,uuid)'::regprocedure)
        OR
        (p.proname = 'heartbeat_monitor_maintenance_job'
          AND p.oid = 'tsrfarm.heartbeat_monitor_maintenance_job(uuid,text,uuid,integer)'::regprocedure)
        OR
        (p.proname = 'complete_monitor_maintenance_job'
          AND p.oid = 'tsrfarm.complete_monitor_maintenance_job(uuid,text,uuid,jsonb)'::regprocedure)
        OR
        (p.proname = 'fail_monitor_maintenance_job'
          AND p.oid = 'tsrfarm.fail_monitor_maintenance_job(uuid,text,uuid,text,text,boolean)'::regprocedure)
        OR
        (p.proname = 'claim_cime_outbox_event'
          AND p.oid = 'tsrfarm.claim_cime_outbox_event(text,integer)'::regprocedure)
        OR
        (p.proname = 'ack_cime_outbox_event'
          AND p.oid = 'tsrfarm.ack_cime_outbox_event(uuid,text,uuid)'::regprocedure)
        OR
        (p.proname = 'fail_cime_outbox_event'
          AND p.oid = 'tsrfarm.fail_cime_outbox_event(uuid,text,uuid,text,text,boolean)'::regprocedure)
        OR
        (p.proname = 'heartbeat_cime_outbox_event'
          AND p.oid = 'tsrfarm.heartbeat_cime_outbox_event(uuid,text,uuid,integer)'::regprocedure)
        OR
        (p.proname = 'enqueue_cime_maintenance_job'
          AND p.oid = 'tsrfarm.enqueue_cime_maintenance_job(text,jsonb,text,text,text,text,timestamptz,integer,text)'::regprocedure)
        OR
        (p.proname = 'request_cime_maintenance_job_cancellation'
          AND p.oid = 'tsrfarm.request_cime_maintenance_job_cancellation(uuid,text,text)'::regprocedure)
        OR
        (p.proname = 'finish_monitor_maintenance_job_cancellation'
          AND p.oid = 'tsrfarm.finish_monitor_maintenance_job_cancellation(uuid,text,uuid)'::regprocedure)
        OR
        (p.proname = 'consume_cime_maintenance_approval'
          AND p.oid = 'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)'::regprocedure)
        OR
        (p.proname = 'consume_cime_inbox_event'
          AND p.oid = 'tsrfarm.consume_cime_inbox_event(text,uuid)'::regprocedure)
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected SECURITY DEFINER function exists in tsrfarm';
  END IF;

  IF (
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'tsrfarm' AND p.prosecdef
  ) <> 16 THEN
    RAISE EXCEPTION 'Expected exactly sixteen SECURITY DEFINER functions in tsrfarm';
  END IF;

  -- SECURITY DEFINER entry points must not be callable by PUBLIC. Only the
  -- restricted runtime role receives EXECUTE; its CI login inherits that grant.
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) acl
    WHERE n.nspname = 'tsrfarm'
      AND p.proname IN ('lock_active_tenant_membership', 'lock_active_app_user')
      AND acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Identity SECURITY DEFINER functions must not grant EXECUTE to PUBLIC';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) acl
    WHERE n.nspname = 'tsrfarm'
      AND p.proname IN ('lock_active_tenant_membership', 'lock_active_app_user')
      AND acl.grantee NOT IN (
        p.proowner,
        (SELECT oid FROM pg_roles WHERE rolname = 'app_runtime'),
        (SELECT oid FROM pg_roles WHERE rolname = 'app_identity_lock')
      )
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Identity SECURITY DEFINER functions expose EXECUTE to an unexpected role';
  END IF;

  IF NOT has_function_privilege(
       'app_runtime', 'tsrfarm.lock_active_tenant_membership(uuid,uuid)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'app_runtime', 'tsrfarm.lock_active_app_user(text,text)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'app_runtime_ci', 'tsrfarm.lock_active_tenant_membership(uuid,uuid)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'app_runtime_ci', 'tsrfarm.lock_active_app_user(text,text)', 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Restricted runtime role and CI login must inherit required identity lock EXECUTE';
  END IF;

  -- The schema function inventory is exact and reviewed. PostgreSQL grants EXECUTE
  -- to PUBLIC by default; migration 0019 revokes that default for current and future
  -- functions. Runtime may execute only the two
  -- explicitly approved identity-lock entry points.
  IF (
    SELECT count(*)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'tsrfarm'
  ) <> 20 THEN
    RAISE EXCEPTION 'Unexpected application function inventory; review every new tsrfarm function';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) acl
    WHERE n.nspname = 'tsrfarm'
      AND acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC must not have EXECUTE on any tsrfarm application function';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'tsrfarm'
      AND (
        (
          p.oid IN (
            'tsrfarm.lock_active_tenant_membership(uuid,uuid)'::regprocedure,
            'tsrfarm.lock_active_app_user(text,text)'::regprocedure
          )
          AND NOT has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        )
        OR
        (
          p.oid NOT IN (
            'tsrfarm.lock_active_tenant_membership(uuid,uuid)'::regprocedure,
            'tsrfarm.lock_active_app_user(text,text)'::regprocedure
          )
          AND has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        )
      )
  ) THEN
    RAISE EXCEPTION 'Runtime login effective EXECUTE privileges do not match the exact function allowlist';
  END IF;

  -- CIME worker functions are separate capability boundaries: the API runtime
  -- cannot invoke monitor or outbox functions. Each capability role can invoke
  -- only its own function family; executor roles own the SECURITY DEFINER code.
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.oid IN (
      'tsrfarm.claim_monitor_maintenance_job(text,integer)'::regprocedure,
      'tsrfarm.start_monitor_maintenance_job(uuid,text,uuid)'::regprocedure,
      'tsrfarm.heartbeat_monitor_maintenance_job(uuid,text,uuid,integer)'::regprocedure,
      'tsrfarm.complete_monitor_maintenance_job(uuid,text,uuid,jsonb)'::regprocedure,
      'tsrfarm.fail_monitor_maintenance_job(uuid,text,uuid,text,text,boolean)'::regprocedure
    )
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME functions must be executable only by their dedicated worker capability and definer owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.oid IN (
      'tsrfarm.claim_cime_outbox_event(text,integer)'::regprocedure,
      'tsrfarm.ack_cime_outbox_event(uuid,text,uuid)'::regprocedure,
      'tsrfarm.fail_cime_outbox_event(uuid,text,uuid,text,text,boolean)'::regprocedure,
      'tsrfarm.heartbeat_cime_outbox_event(uuid,text,uuid,integer)'::regprocedure
    )
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_outbox_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'Outbox functions must be executable only by their dedicated dispatcher and definer owner';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'tsrfarm.enqueue_cime_maintenance_job(text,jsonb,text,text,text,text,timestamptz,integer,text)'::regprocedure
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_scheduler', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_scheduler_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_executor', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME scheduler function must be executable only by its dedicated scheduler capability and definer owner';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'tsrfarm.request_cime_maintenance_job_cancellation(uuid,text,text)'::regprocedure
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_control', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_control_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_scheduler', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME cancellation request must be executable only by its dedicated control capability and definer owner';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'tsrfarm.finish_monitor_maintenance_job_cancellation(uuid,text,uuid)'::regprocedure
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_control', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_scheduler', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME cancellation acknowledgement must be executable only by the monitor capability and definer owner';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'tsrfarm.consume_cime_maintenance_approval(uuid,uuid,text,uuid,text)'::regprocedure
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_approval_consumer', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_approval_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_control', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_scheduler', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME approval function must be executable only by its dedicated consumer capability and definer owner';
  END IF;

  IF NOT has_column_privilege('app_cime_approval_executor',
       'tsrfarm.maintenance_jobs', 'lease_heartbeat_at', 'UPDATE')
     OR has_column_privilege('app_cime_approval_executor',
       'tsrfarm.maintenance_jobs', 'scope', 'UPDATE') THEN
    RAISE EXCEPTION 'Approval executor must have only the narrow job row-lock update privilege';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'tsrfarm.consume_cime_inbox_event(text,uuid)'::regprocedure
      AND (
        has_function_privilege('app_runtime', p.oid, 'EXECUTE')
        OR has_function_privilege('app_runtime_ci', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_inbox_consumer', p.oid, 'EXECUTE')
        OR NOT has_function_privilege('app_cime_inbox_executor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_monitor', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_control', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_approval_consumer', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_scheduler', p.oid, 'EXECUTE')
        OR has_function_privilege('app_cime_outbox_dispatcher', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'CIME inbox function must be executable only by its dedicated consumer capability and definer owner';
  END IF;

  IF has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_inbox_receipts', 'SELECT')
     OR has_table_privilege('app_cime_inbox_consumer',
       'tsrfarm.maintenance_inbox_receipts', 'INSERT')
     OR has_table_privilege('app_runtime',
       'tsrfarm.maintenance_inbox_receipts', 'SELECT')
     OR has_table_privilege('app_runtime_ci',
       'tsrfarm.maintenance_inbox_receipts', 'INSERT') THEN
    RAISE EXCEPTION 'Inbox receipt table must remain unavailable to runtime and consumer direct SQL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('app_cime_monitor', 'app_cime_monitor_executor',
                      'app_cime_outbox_dispatcher', 'app_cime_outbox_executor',
                      'app_cime_scheduler', 'app_cime_scheduler_executor',
                      'app_cime_control', 'app_cime_control_executor',
                      'app_cime_approval_consumer', 'app_cime_approval_executor',
                      'app_cime_inbox_consumer', 'app_cime_inbox_executor')
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
           OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'CIME monitor roles must remain isolated NOLOGIN NOINHERIT roles';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE roleid IN (
      SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_monitor', 'app_cime_monitor_executor',
                        'app_cime_outbox_dispatcher', 'app_cime_outbox_executor',
                        'app_cime_scheduler', 'app_cime_scheduler_executor',
                        'app_cime_control', 'app_cime_control_executor',
                        'app_cime_approval_consumer', 'app_cime_approval_executor',
                        'app_cime_inbox_consumer', 'app_cime_inbox_executor')
    )
    OR member IN (
      SELECT oid FROM pg_roles
      WHERE rolname IN ('app_cime_monitor', 'app_cime_monitor_executor',
                        'app_cime_outbox_dispatcher', 'app_cime_outbox_executor',
                        'app_cime_scheduler', 'app_cime_scheduler_executor',
                        'app_cime_control', 'app_cime_control_executor',
                        'app_cime_approval_consumer', 'app_cime_approval_executor')
    )
  ) THEN
    RAISE EXCEPTION 'CIME monitor roles must not participate in role inheritance';
  END IF;
END;
$function_security$;

\echo 'Restricted runtime login security checks passed.'


-- Tenant lifecycle writes are intentionally outside the application runtime.
-- app_identity_lock has only UPDATE(id), which PostgreSQL requires for the
-- FOR SHARE lock; it cannot mutate tenant status or other tenant attributes.
DO $tenant_lifecycle_acl$
BEGIN
  IF has_table_privilege('app_runtime_ci', 'tsrfarm.tenants', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime login must not have table-level UPDATE on tenants';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_attribute a
    WHERE a.attrelid = 'tsrfarm.tenants'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND has_column_privilege('app_runtime_ci', a.attrelid, a.attnum, 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'Runtime login must not have column-level UPDATE on tenants';
  END IF;

  IF has_table_privilege('app_identity_lock', 'tsrfarm.tenants', 'UPDATE')
     OR NOT has_column_privilege('app_identity_lock', 'tsrfarm.tenants', 'id', 'UPDATE')
     OR EXISTS (
       SELECT 1
       FROM pg_attribute a
       WHERE a.attrelid = 'tsrfarm.tenants'::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped
         AND a.attname <> 'id'
         AND has_column_privilege('app_identity_lock', a.attrelid, a.attnum, 'UPDATE')
     ) THEN
    RAISE EXCEPTION 'Identity-lock role must have UPDATE on tenants.id only';
  END IF;
END;
$tenant_lifecycle_acl$;
