-- Test-only tenant fixtures. Apply to an empty CI database as its owner.
INSERT INTO tenants (id, name, slug) VALUES
 ('10000000-0000-4000-8000-000000000001', 'CI Tenant Alpha', 'ci-tenant-alpha'),
 ('20000000-0000-4000-8000-000000000002', 'CI Tenant Beta', 'ci-tenant-beta');

INSERT INTO app_users (id, auth_issuer, auth_subject, email, display_name) VALUES
 ('10000000-0000-4000-8000-000000000101', 'https://issuer-one.example.test', 'ci|alpha-owner', 'alpha-owner@example.test', 'Alpha Owner'),
 ('10000000-0000-4000-8000-000000000102', 'https://issuer-one.example.test', 'ci|alpha-viewer', 'alpha-viewer@example.test', 'Alpha Viewer'),
 ('20000000-0000-4000-8000-000000000202', 'https://issuer-one.example.test', 'ci|beta-owner', 'beta-owner@example.test', 'Beta Owner');

INSERT INTO app_users (id, auth_issuer, auth_subject, email, display_name) VALUES
 ('10000000-0000-4000-8000-000000000103', 'https://issuer-one.example.test', 'ci|alpha-admin', 'alpha-admin@example.test', 'Alpha Admin'),
 ('10000000-0000-4000-8000-000000000104', 'https://issuer-one.example.test', 'ci|alpha-farm-manager', 'alpha-farm-manager@example.test', 'Alpha Farm Manager'),
 ('10000000-0000-4000-8000-000000000105', 'https://issuer-one.example.test', 'ci|alpha-agronomist', 'alpha-agronomist@example.test', 'Alpha Agronomist'),
 ('10000000-0000-4000-8000-000000000106', 'https://issuer-one.example.test', 'ci|alpha-field-worker', 'alpha-field-worker@example.test', 'Alpha Field Worker'),
 ('10000000-0000-4000-8000-000000000107', 'https://issuer-one.example.test', 'ci|alpha-field-worker-unassigned', 'alpha-field-worker-unassigned@example.test', 'Alpha Field Worker Unassigned');

-- Same subject under two distinct issuers must remain two distinct principals.
INSERT INTO app_users (id, auth_issuer, auth_subject, email, display_name) VALUES
 ('30000000-0000-4000-8000-000000000301', 'https://issuer-one.example.test', 'ci|shared-subject', 'shared-one@example.test', 'Issuer One Shared Subject'),
 ('30000000-0000-4000-8000-000000000302', 'https://issuer-two.example.test', 'ci|shared-subject', 'shared-two@example.test', 'Issuer Two Shared Subject');

INSERT INTO tenant_memberships (id, tenant_id, user_id, role, status) VALUES
 ('10000000-0000-4000-8000-000000000111', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000101', 'owner', 'active'),
 ('10000000-0000-4000-8000-000000000112', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000102', 'viewer', 'active'),
 ('20000000-0000-4000-8000-000000000222', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000202', 'owner', 'active'),
 ('30000000-0000-4000-8000-000000000311', '10000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000301', 'owner', 'active'),
 ('30000000-0000-4000-8000-000000000312', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000302', 'owner', 'active');

INSERT INTO tenant_memberships (id, tenant_id, user_id, role, status) VALUES
 ('10000000-0000-4000-8000-000000000113', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000103', 'admin', 'active'),
 ('10000000-0000-4000-8000-000000000114', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000104', 'farm_manager', 'active'),
 ('10000000-0000-4000-8000-000000000115', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000105', 'agronomist', 'active'),
 ('10000000-0000-4000-8000-000000000116', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000106', 'field_worker', 'active'),
 ('10000000-0000-4000-8000-000000000117', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000107', 'field_worker', 'active');

INSERT INTO farms (id, tenant_id, name) VALUES
 ('10000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001', 'CI Alpha Farm'),
 ('20000000-0000-4000-8000-000000000022', '20000000-0000-4000-8000-000000000002', 'CI Beta Farm');

INSERT INTO plots (id, tenant_id, farm_id, name, status) VALUES
 ('10000000-0000-4000-8000-000000000033', '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000011', 'CI Alpha Plot', 'active');

INSERT INTO plots (id, tenant_id, farm_id, name, status) VALUES
 ('20000000-0000-4000-8000-000000000033', '20000000-0000-4000-8000-000000000002',
  '20000000-0000-4000-8000-000000000022', 'CI Beta Plot', 'active');
