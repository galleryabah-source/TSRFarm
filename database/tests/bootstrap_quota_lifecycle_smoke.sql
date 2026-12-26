-- Bootstrap resource accounting and lifecycle schema contract.
DO $$
DECLARE
  v_tenant_id uuid;
  v_session_id uuid;
  v_payload_bytes bigint;
  v_other_tenant_id uuid;
  v_cross_tenant_rejected boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='sync_bootstrap_sessions'
      AND column_name='payload_bytes' AND data_type='bigint' AND is_nullable='NO'
  ) THEN
    RAISE EXCEPTION 'bootstrap payload_bytes accounting column is missing or nullable';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='sync_bootstrap_sessions'
      AND column_name='completed_at' AND data_type='timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='tsrfarm' AND table_name='sync_bootstrap_sessions'
      AND column_name='invalidated_at' AND data_type='timestamp with time zone'
  ) THEN
    RAISE EXCEPTION 'bootstrap terminal lifecycle columns are missing';
  END IF;

  IF NOT has_column_privilege('app_runtime','sync_bootstrap_sessions','payload_bytes','UPDATE')
     OR NOT has_column_privilege('app_runtime','sync_bootstrap_sessions','completed_at','UPDATE')
     OR NOT has_column_privilege('app_runtime','sync_bootstrap_sessions','invalidated_at','UPDATE')
     OR has_column_privilege('app_runtime','sync_bootstrap_sessions','created_at','UPDATE')
     OR has_column_privilege('app_runtime','sync_bootstrap_sessions','expires_at','UPDATE') THEN
    RAISE EXCEPTION 'runtime bootstrap update privileges are not column-scoped';
  END IF;

  IF has_table_privilege('app_runtime','sync_bootstrap_sessions','DELETE')
     OR has_table_privilege('app_runtime','sync_bootstrap_items','DELETE')
     OR has_table_privilege('app_runtime','sync_bootstrap_items','UPDATE') THEN
    RAISE EXCEPTION 'runtime role must not delete sessions/items or rewrite snapshot items';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='tsrfarm'
      AND indexname='idx_sync_bootstrap_sessions_active_expiry'
  ) THEN
    RAISE EXCEPTION 'active bootstrap expiry index is missing';
  END IF;

  -- Exercise logical JSON serialization byte accounting and the parent->items cascade contract.
  INSERT INTO tsrfarm.tenants(name,slug)
  VALUES ('Bootstrap lifecycle smoke','bootstrap-lifecycle-smoke')
  RETURNING id INTO v_tenant_id;

  INSERT INTO tsrfarm.sync_bootstrap_sessions(tenant_id,cursor_watermark)
  VALUES (v_tenant_id,0)
  RETURNING id INTO v_session_id;

  INSERT INTO tsrfarm.sync_bootstrap_items(
    session_id,tenant_id,entity_type,entity_id,payload
  ) VALUES (
    v_session_id,v_tenant_id,'farm',gen_random_uuid(),'{"probe":"payload-accounting"}'::jsonb
  );

  INSERT INTO tsrfarm.tenants(name,slug)
  VALUES ('Bootstrap foreign tenant smoke','bootstrap-foreign-tenant-smoke')
  RETURNING id INTO v_other_tenant_id;

  -- A valid session UUID must not allow an item to attach across tenants.
  BEGIN
    INSERT INTO tsrfarm.sync_bootstrap_items(
      session_id,tenant_id,entity_type,entity_id,payload
    ) VALUES (
      v_session_id,v_other_tenant_id,'farm',gen_random_uuid(),'{"probe":"cross-tenant-session"}'::jsonb
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_cross_tenant_rejected := true;
  END;

  IF NOT v_cross_tenant_rejected THEN
    RAISE EXCEPTION 'bootstrap item accepted a session owned by another tenant';
  END IF;

  UPDATE tsrfarm.sync_bootstrap_sessions AS s
  SET item_count = (
        SELECT count(*)::integer
        FROM tsrfarm.sync_bootstrap_items AS i
        WHERE i.session_id=s.id AND i.tenant_id=s.tenant_id
      ),
      payload_bytes = COALESCE((
        SELECT SUM(octet_length(i.payload::text)::bigint)
        FROM tsrfarm.sync_bootstrap_items AS i
        WHERE i.session_id=s.id AND i.tenant_id=s.tenant_id
      ),0)
  WHERE s.id=v_session_id AND s.tenant_id=v_tenant_id
  RETURNING payload_bytes INTO v_payload_bytes;

  IF v_payload_bytes <= 0 THEN
    RAISE EXCEPTION 'payload byte accounting did not record the logical JSON text size';
  END IF;

  -- Both terminal states at once must be rejected by the database.
  BEGIN
    UPDATE tsrfarm.sync_bootstrap_sessions
    SET completed_at=now(), invalidated_at=now()
    WHERE id=v_session_id AND tenant_id=v_tenant_id;
    RAISE EXCEPTION 'session accepted completed_at and invalidated_at simultaneously';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  DELETE FROM tsrfarm.sync_bootstrap_sessions
  WHERE id=v_session_id AND tenant_id=v_tenant_id;

  IF EXISTS (
    SELECT 1 FROM tsrfarm.sync_bootstrap_items
    WHERE session_id=v_session_id AND tenant_id=v_tenant_id
  ) THEN
    RAISE EXCEPTION 'deleting a bootstrap session did not cascade to its items';
  END IF;

  DELETE FROM tsrfarm.tenants WHERE id IN (v_tenant_id,v_other_tenant_id);
END
$$;
