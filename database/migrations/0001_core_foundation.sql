-- Smart Tani AI
-- Migration: 0001_core_foundation
-- PostgreSQL 16+
-- Apply with a dedicated migration-owner role. Runtime connections must use a
-- separate non-owner role with no BYPASSRLS privilege.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject text NOT NULL UNIQUE,
  email text,
  display_name text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (
    role IN ('owner', 'admin', 'farm_manager', 'agronomist', 'field_worker', 'viewer')
  ),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('invited', 'active', 'suspended', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE farms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  country_code char(2) NOT NULL DEFAULT 'ID',
  province text,
  regency text,
  district text,
  village text,
  address text,
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  area_value numeric(14,4) CHECK (area_value IS NULL OR area_value > 0),
  area_unit text CHECK (area_unit IS NULL OR area_unit IN ('m2', 'ha', 'acre')),
  notes text,
  created_by uuid REFERENCES app_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE plots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  farm_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  area_value numeric(14,4) CHECK (area_value IS NULL OR area_value > 0),
  area_unit text CHECK (area_unit IS NULL OR area_unit IN ('m2', 'ha', 'acre')),
  soil_type text,
  cultivation_system text,
  irrigation_type text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive', 'archived')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, farm_id)
    REFERENCES farms(tenant_id, id) ON DELETE RESTRICT
);

-- Platform-managed catalog. These records are not tenant-owned.
CREATE TABLE crops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name text NOT NULL,
  scientific_name text,
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crop_varieties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  breeder text,
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (crop_id, code),
  UNIQUE (id, crop_id)
);

CREATE TABLE growth_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no > 0),
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (crop_id, code),
  UNIQUE (crop_id, sequence_no),
  UNIQUE (id, crop_id)
);

CREATE TABLE crop_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('number', 'text', 'boolean')),
  canonical_unit text,
  description text,
  measurement_method text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (crop_id, code),
  UNIQUE (id, crop_id)
);

CREATE TABLE planting_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  plot_id uuid NOT NULL,
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  variety_id uuid,
  current_stage_id uuid,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'active', 'harvested', 'failed', 'cancelled')),
  planted_on date,
  expected_harvest_on date,
  closed_at timestamptz,
  population_count integer CHECK (population_count IS NULL OR population_count >= 0),
  cultivation_method text,
  notes text,
  created_by uuid REFERENCES app_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, plot_id)
    REFERENCES plots(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (variety_id, crop_id)
    REFERENCES crop_varieties(id, crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (current_stage_id, crop_id)
    REFERENCES growth_stages(id, crop_id) ON DELETE RESTRICT,
  CHECK (
    expected_harvest_on IS NULL OR planted_on IS NULL
    OR expected_harvest_on >= planted_on
  ),
  CHECK (
    (status IN ('harvested', 'failed', 'cancelled') AND closed_at IS NOT NULL)
    OR (status IN ('planned', 'active') AND closed_at IS NULL)
  )
);

CREATE TABLE observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'sensor', 'import', 'ai_assisted')),
  summary text,
  notes text,
  observer_id uuid REFERENCES app_users(id) ON DELETE SET NULL,
  client_mutation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, planting_cycle_id)
    REFERENCES planting_cycles(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, client_mutation_id)
);

CREATE TABLE observation_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  observation_id uuid NOT NULL,
  crop_metric_id uuid NOT NULL REFERENCES crop_metrics(id) ON DELETE RESTRICT,
  numeric_value numeric(20,6),
  text_value text,
  boolean_value boolean,
  unit text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, observation_id)
    REFERENCES observations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(numeric_value, text_value, boolean_value) = 1),
  UNIQUE (tenant_id, id)
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES app_users(id) ON DELETE SET NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

-- Tenant context must be set by trusted server code inside each transaction.
-- RLS is defense in depth; it does not replace application authorization.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_tenant_scope ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_tenant_scope ON tenant_memberships
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE farms ENABLE ROW LEVEL SECURITY;
ALTER TABLE farms FORCE ROW LEVEL SECURITY;
CREATE POLICY farms_tenant_scope ON farms
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE plots ENABLE ROW LEVEL SECURITY;
ALTER TABLE plots FORCE ROW LEVEL SECURITY;
CREATE POLICY plots_tenant_scope ON plots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE planting_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE planting_cycles FORCE ROW LEVEL SECURITY;
CREATE POLICY planting_cycles_tenant_scope ON planting_cycles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE observations FORCE ROW LEVEL SECURITY;
CREATE POLICY observations_tenant_scope ON observations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE observation_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY observation_metrics_tenant_scope ON observation_metrics
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant_scope ON audit_logs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX idx_memberships_user_status ON tenant_memberships(user_id, status);
CREATE INDEX idx_farms_tenant_name ON farms(tenant_id, name);
CREATE INDEX idx_plots_tenant_farm ON plots(tenant_id, farm_id);
CREATE INDEX idx_cycles_tenant_plot_status ON planting_cycles(tenant_id, plot_id, status);
CREATE INDEX idx_cycles_tenant_created ON planting_cycles(tenant_id, created_at DESC);
CREATE INDEX idx_observations_cycle_time ON observations(tenant_id, planting_cycle_id, observed_at DESC);
CREATE INDEX idx_observation_metrics_observation ON observation_metrics(tenant_id, observation_id);
CREATE INDEX idx_audit_tenant_time ON audit_logs(tenant_id, occurred_at DESC);

COMMIT;
