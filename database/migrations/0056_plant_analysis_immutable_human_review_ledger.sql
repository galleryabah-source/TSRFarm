-- TSRFARM migration 0056: immutable, agronomist-only human review ledger for A3 runs.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  analysis_run_id uuid NOT NULL,
  review_contract_version text NOT NULL
    CHECK (review_contract_version='plant-analysis-review-v1'),
  reviewed_result_sha256 char(64) NOT NULL
    CHECK (reviewed_result_sha256 ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN (
    'differential_accepted',
    'differential_rejected',
    'more_evidence_required',
    'escalated_for_expert'
  )),
  rationale text NOT NULL CHECK (length(btrim(rationale)) BETWEEN 30 AND 4000),
  candidate_codes text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(candidate_codes)<=25),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(evidence_ids)<=100),
  review_document jsonb NOT NULL
    CHECK (jsonb_typeof(review_document)='object'
      AND octet_length(review_document::text)<=65536),
  review_sha256 char(64) NOT NULL
    CHECK (review_sha256 ~ '^[0-9a-f]{64}$'),
  client_mutation_id uuid NOT NULL,
  reviewer_membership_id uuid NOT NULL,
  reviewer_role text NOT NULL CHECK (reviewer_role='agronomist'),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,analysis_run_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,analysis_run_id)
    REFERENCES plant_analysis_runs(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,reviewer_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    decision <> 'differential_accepted'
    OR cardinality(candidate_codes)>0
  )
);

CREATE INDEX idx_plant_analysis_reviews_run_time
  ON plant_analysis_reviews(tenant_id,analysis_run_id,reviewed_at DESC,id DESC);

ALTER TABLE plant_analysis_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_reviews_tenant_scope
  ON plant_analysis_reviews
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_review_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  run_record record;
  reviewer_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis reviews are immutable'
      USING ERRCODE='55000';
  END IF;

  SELECT id,planting_cycle_id,result_sha256,created_by_membership_id
    INTO run_record
  FROM plant_analysis_runs
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.analysis_run_id;

  IF run_record.id IS NULL
     OR run_record.result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'review must bind the exact immutable analysis run result'
      USING ERRCODE='23514';
  END IF;

  IF run_record.created_by_membership_id=NEW.reviewer_membership_id THEN
    RAISE EXCEPTION 'analysis run creator cannot review their own run'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO reviewer_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.reviewer_membership_id;
  IF reviewer_record.role IS DISTINCT FROM 'agronomist'
     OR reviewer_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'reviewer must be an active agronomist membership'
      USING ERRCODE='23514';
  END IF;

  IF NEW.review_document->>'schemaVersion' IS DISTINCT FROM NEW.review_contract_version
     OR NEW.review_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.review_document->>'cycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.review_document->>'analysisRunId' IS DISTINCT FROM NEW.analysis_run_id::text
     OR NEW.review_document->>'reviewedResultSha256' IS DISTINCT FROM NEW.reviewed_result_sha256
     OR NEW.review_document->>'decision' IS DISTINCT FROM NEW.decision
     OR NEW.review_document->>'rationale' IS DISTINCT FROM NEW.rationale
     OR NEW.review_document->'candidateCodes' IS DISTINCT FROM to_jsonb(NEW.candidate_codes)
     OR NEW.review_document->'evidenceIds' IS DISTINCT FROM to_jsonb(NEW.evidence_ids)
     OR NEW.review_document->>'reviewSha256' IS DISTINCT FROM NEW.review_sha256
     OR NEW.review_document->>'reviewerMembershipId' IS DISTINCT FROM NEW.reviewer_membership_id::text
     OR NEW.review_document->>'reviewerRole' IS DISTINCT FROM NEW.reviewer_role THEN
    RAISE EXCEPTION 'review document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_review_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_reviews
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_review_immutability();

REVOKE ALL ON FUNCTION guard_plant_analysis_review_immutability() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_reviews TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_reviews FROM app_runtime;
REVOKE ALL ON plant_analysis_reviews FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
