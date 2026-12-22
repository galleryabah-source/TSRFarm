-- Smart Tani AI
-- Migration: 0011_oidc_issuer_aware_identity
-- OIDC external identity is the pair (issuer, subject), not subject alone.
-- Legacy rows remain NULL-issuer and require explicit, reviewed account relinking.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE app_users
  ADD COLUMN auth_issuer text;

ALTER TABLE app_users
  DROP CONSTRAINT IF EXISTS app_users_auth_subject_key;

-- Preserve uniqueness for legacy identities that have not yet been relinked.
-- New identities are unique by issuer + subject and may share a subject across issuers.
CREATE UNIQUE INDEX app_users_legacy_subject_unique
  ON app_users(auth_subject)
  WHERE auth_issuer IS NULL;

CREATE UNIQUE INDEX app_users_issuer_subject_unique
  ON app_users(auth_issuer, auth_subject)
  WHERE auth_issuer IS NOT NULL;

ALTER TABLE app_users
  ADD CONSTRAINT app_users_auth_issuer_valid
  CHECK (
    auth_issuer IS NULL
    OR (length(trim(auth_issuer)) BETWEEN 8 AND 2048)
  );

COMMENT ON COLUMN app_users.auth_issuer IS
  'OIDC issuer URL paired with auth_subject. NULL marks a legacy identity requiring controlled relinking; runtime authentication must never match NULL issuer.';

DROP POLICY IF EXISTS app_users_self_read ON app_users;
CREATE POLICY app_users_self_read ON app_users
  FOR SELECT
  USING (
    auth_issuer = NULLIF(current_setting('app.auth_issuer', true), '')
    AND auth_subject = NULLIF(current_setting('app.auth_subject', true), '')
  );

COMMIT;
