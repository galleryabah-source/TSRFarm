-- Issuer-aware identity schema and RLS policy checks.
-- This test runs as the migration owner in an isolated CI database.
BEGIN;

DO $$
DECLARE
  policy_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'tsrfarm'
      AND indexname = 'app_users_issuer_subject_unique'
  ) THEN
    RAISE EXCEPTION 'issuer + subject unique index is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'tsrfarm'
      AND indexname = 'app_users_legacy_subject_unique'
  ) THEN
    RAISE EXCEPTION 'legacy subject uniqueness index is missing';
  END IF;

  SELECT pg_get_expr(polqual, polrelid)
    INTO policy_definition
  FROM pg_policy
  WHERE polrelid = 'tsrfarm.app_users'::regclass
    AND polname = 'app_users_self_read';

  IF policy_definition IS NULL
    OR position('app.auth_issuer' IN policy_definition) = 0
    OR position('app.auth_subject' IN policy_definition) = 0 THEN
    RAISE EXCEPTION 'app_users_self_read must bind both issuer and subject';
  END IF;
END
$$;

INSERT INTO app_users (id, auth_issuer, auth_subject, display_name) VALUES
 ('90000000-0000-4000-8000-000000000001', 'https://issuer-one.example.test', 'same-subject-ci', 'Issuer One'),
 ('90000000-0000-4000-8000-000000000002', 'https://issuer-two.example.test', 'same-subject-ci', 'Issuer Two');

DO $$
BEGIN
  BEGIN
    INSERT INTO app_users (auth_issuer, auth_subject, display_name)
    VALUES ('https://issuer-one.example.test', 'same-subject-ci', 'Duplicate pair must fail');
    RAISE EXCEPTION 'duplicate issuer + subject pair was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END
$$;

ROLLBACK;
