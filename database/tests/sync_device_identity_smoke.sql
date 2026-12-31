-- Run after migrations, runtime role preparation and tenant_rls_smoke.sql.
\set ON_ERROR_STOP on

-- Tenant Alpha fixtures are created by tenant_rls_smoke.sql.
INSERT INTO sync_devices (
  id, tenant_id, device_code, display_name, device_type, status,
  assigned_membership_id, created_by_membership_id, activated_at
) VALUES (
  '10000000-0000-0000-0000-000000000301',
  '10000000-0000-0000-0000-000000000001',
  'ALPHA-TABLET-01',
  'Shared field tablet',
  'shared_tablet',
  'active',
  '10000000-0000-0000-0000-000000000111',
  '10000000-0000-0000-0000-000000000111',
  now()
);

INSERT INTO sync_device_credentials (
  id, tenant_id, device_id, secret_hash, created_by_membership_id
) VALUES (
  '10000000-0000-0000-0000-000000000401',
  '10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000301',
  decode(repeat('ab', 32), 'hex'),
  '10000000-0000-0000-0000-000000000111'
);
INSERT INTO sync_devices (
  id, tenant_id, device_code, display_name, device_type, created_by_membership_id
) VALUES (
  '20000000-0000-0000-0000-000000000302',
  '20000000-0000-0000-0000-000000000002',
  'BETA-TABLET-01',
  'Beta shared tablet',
  'shared_tablet',
  '20000000-0000-0000-0000-000000000222'
);

-- Beta credential plus tenant-scoped enrollment and sync receipt fixtures.
INSERT INTO sync_device_credentials (
  id, tenant_id, device_id, secret_hash, created_by_membership_id
) VALUES (
  '20000000-0000-0000-0000-000000000094',
  '20000000-0000-0000-0000-000000000002',
  '20000000-0000-0000-0000-000000000302',
  decode(repeat('bb', 32), 'hex'),
  '20000000-0000-0000-0000-000000000222'
);

INSERT INTO sync_device_enrollment_challenges (
  id, tenant_id, device_id, code_hash, created_by_membership_id, expires_at
) VALUES
 ('10000000-0000-0000-0000-000000000095','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000301',decode(repeat('cc',32),'hex'),'10000000-0000-0000-0000-000000000111',now()+interval '10 minutes'),
 ('20000000-0000-0000-0000-000000000096','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000302',decode(repeat('dd',32),'hex'),'20000000-0000-0000-0000-000000000222',now()+interval '10 minutes');

INSERT INTO sync_operations (
 id, tenant_id, device_id, operation_id, operation_type, payload_hash, status, result
) VALUES
 ('10000000-0000-0000-0000-000000000097','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000301','10000000-0000-0000-0000-000000000098','observation.create',repeat('a',64),'accepted','{}'::jsonb),
 ('20000000-0000-0000-0000-000000000099','20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000302','20000000-0000-0000-0000-000000000100','observation.create',repeat('b',64),'accepted','{}'::jsonb);


INSERT INTO sync_bootstrap_sessions (tenant_id,created_by,cursor_watermark,verified_device_id)
VALUES (
  '10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000101',
  0,
  '10000000-0000-0000-0000-000000000301'
);

DO $bootstrap_device_fk$
BEGIN
  BEGIN
    INSERT INTO sync_bootstrap_sessions (tenant_id,created_by,cursor_watermark,verified_device_id)
    VALUES (
      '10000000-0000-0000-0000-000000000001',
      '10000000-0000-0000-0000-000000000101',
      0,
      '20000000-0000-0000-0000-000000000302'
    );
    RAISE EXCEPTION 'Cross-tenant bootstrap device binding unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END;
$bootstrap_device_fk$;

-- The enrolled-device reference is tenant-composite and cannot cross tenants.
DO $tenant_consistent_device_fk$
BEGIN
  BEGIN
    INSERT INTO sync_device_credentials (
      tenant_id, device_id, secret_hash, created_by_membership_id
    ) VALUES (
      '10000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000301',
      decode(repeat('cd', 32), 'hex'),
      '10000000-0000-0000-0000-000000000111'
    );
    RAISE EXCEPTION 'Cross-tenant device credential unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO sync_devices (
      tenant_id, device_code, display_name, device_type,
      assigned_membership_id, created_by_membership_id
    ) VALUES (
      '10000000-0000-0000-0000-000000000001',
      'INVALID-CROSS-TENANT-ASSIGNMENT',
      'Invalid assignment',
      'shared_mobile',
      '20000000-0000-0000-0000-000000000222',
      '10000000-0000-0000-0000-000000000111'
    );
    RAISE EXCEPTION 'Cross-tenant membership assignment unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END;
$tenant_consistent_device_fk$;

-- A device may have at most one active credential.
DO $one_active_credential$
BEGIN
  BEGIN
    INSERT INTO sync_device_credentials (
      tenant_id, device_id, secret_hash, created_by_membership_id
    ) VALUES (
      '10000000-0000-0000-0000-000000000001',
      '10000000-0000-0000-0000-000000000301',
      decode(repeat('ef', 32), 'hex'),
      '10000000-0000-0000-0000-000000000111'
    );
    RAISE EXCEPTION 'Second active device credential unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END;
$one_active_credential$;

-- Verified receipts require a server-resolved device FK. Legacy rows may keep
-- their historical client-supplied device_id with verified_device_id NULL.
INSERT INTO sync_operations (
  tenant_id, device_id, verified_device_id, operation_id,
  operation_type, payload_hash, status, result
) VALUES (
  '10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000301',
  '10000000-0000-0000-0000-000000000301',
  '10000000-0000-0000-0000-000000000501',
  'observation.create',
  repeat('a', 64),
  'accepted',
  '{"status":"accepted"}'::jsonb
);

DO $verified_device_mirror$
BEGIN
  BEGIN
    INSERT INTO sync_operations (
      tenant_id, device_id, verified_device_id, operation_id,
      operation_type, payload_hash, status, result
    ) VALUES (
      '10000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000302',
      '10000000-0000-0000-0000-000000000301',
      '10000000-0000-0000-0000-000000000503',
      'observation.create',
      repeat('c', 64),
      'accepted',
      '{"status":"accepted"}'::jsonb
    );
    RAISE EXCEPTION 'Mismatched legacy/verified device mirror unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$verified_device_mirror$;

DO $verified_receipt_fk$
BEGIN
  BEGIN
    INSERT INTO sync_operations (
      tenant_id, device_id, verified_device_id, operation_id,
      operation_type, payload_hash, status, result
    ) VALUES (
      '10000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000301',
      '20000000-0000-0000-0000-000000000301',
      '10000000-0000-0000-0000-000000000502',
      'observation.create',
      repeat('b', 64),
      'accepted',
      '{"status":"accepted"}'::jsonb
    );
    RAISE EXCEPTION 'Cross-tenant verified receipt unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END;
$verified_receipt_fk$;

-- Runtime can read only its tenant's enrolled devices and credential verifier,
-- and may update only activity timestamps. It cannot enroll or issue credentials.
BEGIN;
SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id', '10000000-0000-0000-0000-000000000001', true);

DO $runtime_device_scope$
DECLARE device_count integer; credential_count integer;
BEGIN
  SELECT count(*) INTO device_count FROM sync_devices;
  SELECT count(id) INTO credential_count FROM sync_device_credentials;
  IF device_count <> 1 OR credential_count <> 1 THEN
    RAISE EXCEPTION 'Device RLS failed: devices %, credentials %',
      device_count, credential_count;
  END IF;
  IF has_table_privilege(current_user, 'tsrfarm.sync_devices', 'INSERT')
     OR has_table_privilege(current_user, 'tsrfarm.sync_device_credentials', 'INSERT')
     OR has_table_privilege(current_user, 'tsrfarm.sync_device_enrollment_challenges', 'INSERT')
     OR has_table_privilege(current_user, 'tsrfarm.sync_devices', 'UPDATE')
     OR has_table_privilege(current_user, 'tsrfarm.sync_device_credentials', 'UPDATE')
     OR has_table_privilege(current_user, 'tsrfarm.sync_devices', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.sync_device_credentials', 'DELETE')
     OR has_table_privilege(current_user, 'tsrfarm.sync_devices', 'TRUNCATE')
     OR has_table_privilege(current_user, 'tsrfarm.sync_device_credentials', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Runtime role must use column-scoped device lifecycle privileges';
  END IF;
  IF has_column_privilege(current_user, 'tsrfarm.sync_devices', 'status', 'INSERT')
     OR has_column_privilege(current_user, 'tsrfarm.sync_device_credentials', 'status', 'INSERT')
     OR has_column_privilege(current_user, 'tsrfarm.sync_device_enrollment_challenges', 'consumed_at', 'INSERT') THEN
    RAISE EXCEPTION 'Runtime role must not set lifecycle status or consume enrollment at insert time';
  END IF;
  IF NOT has_column_privilege(current_user, 'tsrfarm.sync_devices', 'status', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'tsrfarm.sync_device_credentials', 'status', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'tsrfarm.sync_device_enrollment_challenges', 'consumed_at', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime role is missing narrowly scoped lifecycle update privileges';
  END IF;
END;
$runtime_device_scope$;

UPDATE sync_devices
SET last_seen_at = now()
WHERE id = '10000000-0000-0000-0000-000000000301';

UPDATE sync_device_credentials
SET last_used_at = now()
WHERE id = '10000000-0000-0000-0000-000000000401';

ROLLBACK;

-- The credential table must never expose a plaintext credential column.
DO $credential_storage_shape$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'tsrfarm'
      AND table_name = 'sync_device_credentials'
      AND column_name IN ('secret', 'token', 'plaintext_secret')
  ) THEN
    RAISE EXCEPTION 'Plaintext device credential column must not exist';
  END IF;
END;
$credential_storage_shape$;

\echo 'Shared sync device identity schema smoke tests passed.'
