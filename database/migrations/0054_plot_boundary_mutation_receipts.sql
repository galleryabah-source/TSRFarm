-- Durable idempotency receipts for plot boundary mutations.
-- Receipts are tenant-owned, append-only and scoped to a plot.
BEGIN;
SET LOCAL search_path TO tsrfarm, public;

CREATE TABLE plot_boundary_mutation_receipts (
  tenant_id uuid NOT NULL,
  plot_id uuid NOT NULL,
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  resulting_revision bigint NOT NULL CHECK (resulting_revision >= 1),
  response_payload jsonb NOT NULL CHECK (jsonb_typeof(response_payload) = 'object'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, plot_id, client_mutation_id),
  FOREIGN KEY (tenant_id, plot_id)
    REFERENCES plots(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE plot_boundary_mutation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE plot_boundary_mutation_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY plot_boundary_mutation_receipts_tenant_scope
  ON plot_boundary_mutation_receipts
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_plot_boundary_mutation_receipts_created
  ON plot_boundary_mutation_receipts(tenant_id, plot_id, created_at DESC);

GRANT SELECT, INSERT ON plot_boundary_mutation_receipts TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON plot_boundary_mutation_receipts FROM app_runtime;

COMMENT ON TABLE plot_boundary_mutation_receipts IS
  'Append-only tenant-scoped idempotency receipts for plot boundary writes; exact retries replay the original response without changing current geometry.';

COMMIT;
