-- TSRFARM soil sampling and laboratory evidence foundation.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE planting_cycles
  ADD CONSTRAINT planting_cycles_tenant_plot_id_unique UNIQUE (tenant_id,plot_id,id);

CREATE TABLE soil_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  plot_id uuid NOT NULL,
  planting_cycle_id uuid,
  sample_code text NOT NULL CHECK (length(trim(sample_code)) BETWEEN 2 AND 80),
  sampled_at timestamptz NOT NULL,
  sample_depth_cm numeric(8,2) CHECK (sample_depth_cm IS NULL OR sample_depth_cm BETWEEN 0 AND 500),
  sampling_method text NOT NULL CHECK (sampling_method IN ('composite','grid','zone','point','laboratory_protocol','other')),
  sample_notes text CHECK (sample_notes IS NULL OR length(sample_notes)<=4000),
  sample_status text NOT NULL DEFAULT 'collected' CHECK (sample_status IN ('collected','submitted','analyzed','invalid')),
  laboratory_name text CHECK (laboratory_name IS NULL OR length(laboratory_name)<=180),
  laboratory_report_ref text CHECK (laboratory_report_ref IS NULL OR length(laboratory_report_ref)<=240),
  created_by_membership_id uuid NOT NULL,
  client_mutation_id uuid,
  request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,sample_code),
  UNIQUE (tenant_id,client_mutation_id),
  FOREIGN KEY (tenant_id,plot_id) REFERENCES plots(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,plot_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,plot_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE TABLE soil_test_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  parameter_code text NOT NULL CHECK (parameter_code IN (
    'ph_water','ph_kcl','organic_matter','organic_carbon','nitrogen_total','nitrogen_available',
    'phosphorus_available','potassium_available','calcium','magnesium','sulfur','cec',
    'electrical_conductivity','moisture','texture_sand','texture_silt','texture_clay','bulk_density','other'
  )),
  parameter_label text NOT NULL CHECK (length(trim(parameter_label)) BETWEEN 2 AND 120),
  numeric_value numeric(20,8) NOT NULL,
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 32),
  analytical_method text NOT NULL CHECK (length(trim(analytical_method)) BETWEEN 2 AND 180),
  reference_min numeric(20,8),
  reference_max numeric(20,8),
  result_quality text NOT NULL DEFAULT 'reported' CHECK (result_quality IN ('reported','estimated','below_detection','above_range','invalid')),
  reported_by_membership_id uuid NOT NULL,
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(provenance::text)<=8000),
  reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,sample_id) REFERENCES soil_samples(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,reported_by_membership_id) REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (reference_min IS NULL OR reference_max IS NULL OR reference_min<=reference_max)
);

ALTER TABLE soil_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE soil_samples FORCE ROW LEVEL SECURITY;
CREATE POLICY soil_samples_tenant_scope ON soil_samples
 USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE soil_test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE soil_test_results FORCE ROW LEVEL SECURITY;
CREATE POLICY soil_test_results_tenant_scope ON soil_test_results
 USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_soil_samples_plot_date ON soil_samples(tenant_id,plot_id,sampled_at DESC);
CREATE INDEX idx_soil_results_sample ON soil_test_results(tenant_id,sample_id,parameter_code,reported_at DESC);

GRANT SELECT,INSERT,UPDATE ON soil_samples TO app_runtime;
GRANT SELECT,INSERT ON soil_test_results TO app_runtime;
REVOKE DELETE,TRUNCATE,REFERENCES,TRIGGER ON soil_samples FROM app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON soil_test_results FROM app_runtime;

COMMIT;
