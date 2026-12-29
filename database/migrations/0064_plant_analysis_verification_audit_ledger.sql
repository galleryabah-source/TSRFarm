-- TSRFARM migration 0064: immutable, hash-chained A14 verification audit ledger.
-- Verification events record what the verifier observed at a point in time.
-- They never mutate the source evaluation or assert agronomic causality.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_verification_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  analysis_run_id uuid NOT NULL,
  evaluation_id uuid NOT NULL,
  followup_observation_id uuid NOT NULL,
  evaluation_revision_no integer NOT NULL CHECK (evaluation_revision_no > 0),
  evidence_schema_version text NOT NULL,
  evidence_hash char(64) CHECK (evidence_hash IS NULL OR evidence_hash ~ '^[0-9a-f]{64}$'),
  verifier_version text NOT NULL CHECK (length(trim(verifier_version)) BETWEEN 1 AND 100),
  verification_status text NOT NULL CHECK (verification_status IN (
    'verified','integrity_mismatch','incomplete_provenance','legacy_unverifiable','unsupported_schema'
  )),
  checks jsonb NOT NULL CHECK (
    jsonb_typeof(checks)='array'
    AND jsonb_array_length(checks) BETWEEN 1 AND 40
    AND octet_length(checks::text)<=32768
  ),
  verified_by_membership_id uuid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  client_mutation_id uuid NOT NULL,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  verification_no integer NOT NULL DEFAULT 1 CHECK (verification_no > 0),
  previous_audit_hash char(64) CHECK (previous_audit_hash IS NULL OR previous_audit_hash ~ '^[0-9a-f]{64}$'),
  audit_hash char(64) NOT NULL CHECK (audit_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,client_mutation_id),
  UNIQUE (tenant_id,evaluation_id,verification_no),
  FOREIGN KEY (tenant_id,evaluation_id)
    REFERENCES plant_analysis_advisory_followup_evaluations(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,verified_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_verification_audits_history
  ON plant_analysis_verification_audits(
    tenant_id,evaluation_id,verification_no DESC,verified_at DESC,id DESC
  );

ALTER TABLE plant_analysis_verification_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_verification_audits FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_verification_audits_tenant_scope
  ON plant_analysis_verification_audits
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION plant_analysis_verification_audit_sha256(p_payload jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  crypto_schema name;
  result text;
BEGIN
  SELECT n.nspname INTO crypto_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
  WHERE e.extname='pgcrypto';
  IF crypto_schema IS NULL THEN
    RAISE EXCEPTION 'pgcrypto extension is required for verification audit integrity'
      USING ERRCODE='55000';
  END IF;
  EXECUTE format('SELECT encode(%I.digest($1, %L), %L)',crypto_schema,'sha256','hex')
    INTO result USING convert_to(p_payload::text,'UTF8');
  RETURN result;
END;
$$;

CREATE FUNCTION guard_plant_analysis_verification_audit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  evaluation_record record;
  reviewer_record record;
  latest_record record;
  expected_hash text;
  payload jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A17 verification audit events are append-only'
      USING ERRCODE='55000';
  END IF;

  IF jsonb_typeof(NEW.checks)<>'array' OR jsonb_array_length(NEW.checks)<1
     OR jsonb_array_length(NEW.checks)>40 THEN
    RAISE EXCEPTION 'A17 verification checks must be a bounded non-empty array'
      USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.checks) AS entries(value)
    WHERE jsonb_typeof(value)<>'object'
      OR NOT (value ? 'code')
      OR NOT (value ? 'status')
      OR COALESCE(value->>'status','') NOT IN ('pass','fail','unknown','not_applicable')
      OR length(COALESCE(value->>'code','')) NOT BETWEEN 1 AND 100
  ) THEN
    RAISE EXCEPTION 'A17 verification check entries are malformed'
      USING ERRCODE='23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    NEW.tenant_id::text||':verification-audit:'||NEW.evaluation_id::text,0
  ));

  SELECT e.planting_cycle_id,e.advisory_id,e.analysis_run_id,e.followup_observation_id,
         e.revision_no,e.evidence_schema_version,e.evidence_hash
    INTO evaluation_record
  FROM plant_analysis_advisory_followup_evaluations e
  WHERE e.tenant_id=NEW.tenant_id AND e.id=NEW.evaluation_id;

  IF evaluation_record.planting_cycle_id IS NULL
     OR evaluation_record.planting_cycle_id IS DISTINCT FROM NEW.planting_cycle_id
     OR evaluation_record.advisory_id IS DISTINCT FROM NEW.advisory_id
     OR evaluation_record.analysis_run_id IS DISTINCT FROM NEW.analysis_run_id
     OR evaluation_record.followup_observation_id IS DISTINCT FROM NEW.followup_observation_id
     OR evaluation_record.revision_no IS DISTINCT FROM NEW.evaluation_revision_no
     OR evaluation_record.evidence_schema_version IS DISTINCT FROM NEW.evidence_schema_version
     OR btrim(COALESCE(evaluation_record.evidence_hash,'')) IS DISTINCT FROM btrim(COALESCE(NEW.evidence_hash,'')) THEN
    RAISE EXCEPTION 'A17 audit identity must match the exact immutable evaluation revision'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO reviewer_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.verified_by_membership_id;
  IF reviewer_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'A17 verifier must be an active tenant member'
      USING ERRCODE='23514';
  END IF;

  SELECT verification_no,audit_hash INTO latest_record
  FROM plant_analysis_verification_audits
  WHERE tenant_id=NEW.tenant_id AND evaluation_id=NEW.evaluation_id
  ORDER BY verification_no DESC LIMIT 1;

  IF latest_record.verification_no IS NULL THEN
    NEW.verification_no:=1;
    NEW.previous_audit_hash:=NULL;
  ELSE
    NEW.verification_no:=latest_record.verification_no+1;
    NEW.previous_audit_hash:=latest_record.audit_hash;
  END IF;

  -- The database owns verification time; callers cannot backdate audit events.
  NEW.verified_at:=clock_timestamp();

  payload:=jsonb_build_object(
    'auditVersion','a17-verification-audit-v1',
    'tenantId',NEW.tenant_id::text,
    'plantingCycleId',NEW.planting_cycle_id::text,
    'advisoryId',NEW.advisory_id::text,
    'analysisRunId',NEW.analysis_run_id::text,
    'evaluationId',NEW.evaluation_id::text,
    'followupObservationId',NEW.followup_observation_id::text,
    'evaluationRevisionNo',NEW.evaluation_revision_no,
    'evidenceSchemaVersion',NEW.evidence_schema_version,
    'evidenceHash',btrim(COALESCE(NEW.evidence_hash,'')),
    'verifierVersion',NEW.verifier_version,
    'verificationStatus',NEW.verification_status,
    'checks',NEW.checks,
    'verifiedByMembershipId',NEW.verified_by_membership_id::text,
    'verifiedAt',to_char(NEW.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'clientMutationId',NEW.client_mutation_id::text,
    'requestHash',btrim(NEW.request_hash),
    'verificationNo',NEW.verification_no,
    'previousAuditHash',btrim(COALESCE(NEW.previous_audit_hash,''))
  );
  expected_hash:=plant_analysis_verification_audit_sha256(payload);
  NEW.audit_hash:=expected_hash;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_verification_audit_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_verification_audits
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_verification_audit();

REVOKE ALL ON FUNCTION plant_analysis_verification_audit_sha256(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_verification_audit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plant_analysis_verification_audit_sha256(jsonb) TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_verification_audits TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON plant_analysis_verification_audits FROM app_runtime;
REVOKE ALL ON plant_analysis_verification_audits FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
