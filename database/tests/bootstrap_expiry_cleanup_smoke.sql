-- Bounded bootstrap cleanup capability and RLS boundary.
DO $$
DECLARE
  v_tenant_id uuid;
  v_expired_session_id uuid;
  v_active_session_id uuid;
  v_result record;
  v_owner_visible_count integer;
  v_owner_active_visible_count integer;
  v_owner_active_delete_count integer;
  v_invalid_batch_rejected boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='bootstrap_cleanup_owner'
      AND rolcanlogin=false AND rolsuper=false AND rolbypassrls=false
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='bootstrap_cleanup_worker'
      AND rolcanlogin=false AND rolsuper=false AND rolbypassrls=false
  ) THEN
    RAISE EXCEPTION 'bootstrap cleanup roles must be NOLOGIN, non-superuser and NOBYPASSRLS';
  END IF;

  IF NOT has_function_privilege(
       'bootstrap_cleanup_worker',
       'tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)', 'EXECUTE'
     )
     OR EXISTS (
       SELECT 1
       FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
       WHERE p.oid='tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)'::regprocedure
         AND acl.grantee=0
         AND acl.privilege_type='EXECUTE'
     )
     OR has_table_privilege('bootstrap_cleanup_worker','tsrfarm.sync_bootstrap_sessions','DELETE')
     OR has_table_privilege('bootstrap_cleanup_worker','tsrfarm.sync_bootstrap_sessions','SELECT')
     OR has_table_privilege('bootstrap_cleanup_worker','tsrfarm.sync_bootstrap_sessions','UPDATE')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','expires_at','UPDATE')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','tenant_id','SELECT')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','created_by','SELECT')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','cursor_watermark','SELECT')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','completed_at','SELECT')
     OR has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','invalidated_at','SELECT')
     OR NOT has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','id','SELECT')
     OR NOT has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','item_count','SELECT')
     OR NOT has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','payload_bytes','SELECT')
     OR NOT has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','expires_at','SELECT')
     OR NOT has_column_privilege('bootstrap_cleanup_owner','tsrfarm.sync_bootstrap_sessions','id','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.sync_bootstrap_sessions','DELETE') THEN
    RAISE EXCEPTION 'bootstrap cleanup worker or API runtime has excessive/missing privileges';
  END IF;

  IF has_schema_privilege('bootstrap_cleanup_owner','tsrfarm','CREATE') THEN
    RAISE EXCEPTION 'Cleanup function owner must not retain schema CREATE privilege';
  END IF;

  IF (SELECT r.rolname
      FROM pg_proc p
      JOIN pg_roles r ON r.oid=p.proowner
      WHERE p.oid='tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)'::regprocedure)
      <> 'bootstrap_cleanup_owner' THEN
    RAISE EXCEPTION 'bootstrap cleanup function owner is not the restricted capability owner';
  END IF;

  INSERT INTO tsrfarm.tenants(name,slug)
  VALUES ('Bootstrap cleanup smoke','bootstrap-cleanup-' || replace(gen_random_uuid()::text,'-',''))
  RETURNING id INTO v_tenant_id;

  INSERT INTO tsrfarm.sync_bootstrap_sessions(
    tenant_id,cursor_watermark,item_count,payload_bytes,created_at,expires_at
  ) VALUES (
    v_tenant_id,0,1,48,now()-interval '2 days',now()-interval '1 day'
  ) RETURNING id INTO v_expired_session_id;

  INSERT INTO tsrfarm.sync_bootstrap_items(
    session_id,tenant_id,entity_type,entity_id,payload
  ) VALUES (
    v_expired_session_id,v_tenant_id,'farm',gen_random_uuid(),'{"cleanup":"expired"}'::jsonb
  );

  INSERT INTO tsrfarm.sync_bootstrap_sessions(
    tenant_id,cursor_watermark,item_count,payload_bytes,created_at,expires_at
  ) VALUES (
    v_tenant_id,0,0,0,now(),now()+interval '1 day'
  ) RETURNING id INTO v_active_session_id;

  PERFORM set_config('role','bootstrap_cleanup_owner',true);
  SELECT count(*)::integer INTO v_owner_visible_count
  FROM tsrfarm.sync_bootstrap_sessions
  WHERE id=v_expired_session_id AND expires_at <= clock_timestamp();
  SELECT count(*)::integer INTO v_owner_active_visible_count
  FROM tsrfarm.sync_bootstrap_sessions
  WHERE id=v_active_session_id;
  DELETE FROM tsrfarm.sync_bootstrap_sessions WHERE id=v_active_session_id;
  GET DIAGNOSTICS v_owner_active_delete_count = ROW_COUNT;
  PERFORM set_config('role','none',true);
  IF v_owner_visible_count <> 1 THEN
    RAISE EXCEPTION 'cleanup function owner cannot see the expired fixture under RLS: %', v_owner_visible_count;
  END IF;
  IF v_owner_active_visible_count <> 0 OR v_owner_active_delete_count <> 0 THEN
    RAISE EXCEPTION 'cleanup owner could see or delete an unexpired snapshot under RLS';
  END IF;

  PERFORM set_config('role','bootstrap_cleanup_worker',true);
  SELECT * INTO v_result
  FROM tsrfarm.cleanup_expired_bootstrap_sessions(10,true);

  PERFORM set_config('role','none',true);
  IF NOT v_result.dry_run OR v_result.sessions_affected <> 1
     OR v_result.items_affected <> 1
     OR v_result.payload_bytes_affected <> 48
     OR v_result.oldest_expired_age_seconds <= 0 THEN
    RAISE EXCEPTION 'bootstrap cleanup dry-run returned unexpected eligibility metrics: %', row_to_json(v_result);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.sync_bootstrap_sessions
    WHERE id=v_expired_session_id AND tenant_id=v_tenant_id
  ) THEN
    RAISE EXCEPTION 'bootstrap cleanup dry-run deleted an expired session';
  END IF;

  PERFORM set_config('role','bootstrap_cleanup_worker',true);
  SELECT * INTO v_result
  FROM tsrfarm.cleanup_expired_bootstrap_sessions(10,false);

  BEGIN
    PERFORM * FROM tsrfarm.cleanup_expired_bootstrap_sessions(501,false);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_invalid_batch_rejected := true;
  END;
  PERFORM set_config('role','none',true);

  IF v_result.dry_run
     OR v_result.sessions_affected <> 1
     OR v_result.items_affected <> 1
     OR v_result.payload_bytes_affected <> 48
     OR v_result.oldest_expired_age_seconds <= 0 THEN
    RAISE EXCEPTION 'bootstrap cleanup returned unexpected accounting: %', row_to_json(v_result);
  END IF;

  IF EXISTS (
    SELECT 1 FROM tsrfarm.sync_bootstrap_sessions
    WHERE id=v_expired_session_id AND tenant_id=v_tenant_id
  ) OR EXISTS (
    SELECT 1 FROM tsrfarm.sync_bootstrap_items
    WHERE session_id=v_expired_session_id AND tenant_id=v_tenant_id
  ) THEN
    RAISE EXCEPTION 'expired bootstrap session or its items survived cleanup';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM tsrfarm.sync_bootstrap_sessions
    WHERE id=v_active_session_id AND tenant_id=v_tenant_id
  ) THEN
    RAISE EXCEPTION 'cleanup removed an unexpired bootstrap session';
  END IF;

  IF NOT v_invalid_batch_rejected THEN
    RAISE EXCEPTION 'cleanup accepted batch size above 500';
  END IF;

  DELETE FROM tsrfarm.sync_bootstrap_sessions
  WHERE tenant_id=v_tenant_id;
  DELETE FROM tsrfarm.tenants WHERE id=v_tenant_id;
END
$$;
