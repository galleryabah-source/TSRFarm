-- TSRFARM migration 0057: immutable A6 advisory ledger and append-only event history.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_advisories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  analysis_run_id uuid NOT NULL,
  review_id uuid NOT NULL,
  reviewed_result_sha256 char(64) NOT NULL
    CHECK (reviewed_result_sha256 ~ '^[0-9a-f]{64} text NOT NULL
    CHECK (policy_version='plant-analysis-a6-advisory-safety-v1'),
  risk_class text NOT NULL
    CHECK (risk_class IN ('R0','R1','R4')),
  action text NOT NULL
    CHECK (action IN (
      'explain_evidence',
      'request_observation',
      'request_measurement',
      'request_expert_or_lab_review',
      'escalate_to_competent_authority'
    )),
  candidate_codes text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(candidate_codes)<=25),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(evidence_ids)<=100),
  advisory_document jsonb NOT NULL
    CHECK (jsonb_typeof(advisory_document)='object'
      AND octet_length(advisory_document::text)<=65536),
  advisory_sha256 char(64) NOT NULL
    CHECK (advisory_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN (
    'informational','awaiting_acknowledgement','acknowledged',
    'completed','withdrawn','expired'
  )),
  client_mutation_id uuid NOT NULL,
  created_by_membership_id uuid NOT NULL,
  created_by_role text NOT NULL CHECK (created_by_role='agronomist'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,analysis_run_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,analysis_run_id)
    REFERENCES plant_analysis_runs(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,review_id)
    REFERENCES plant_analysis_reviews(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (risk_class='R0' AND action='explain_evidence' AND status='informational'
      AND cardinality(candidate_codes)>0)
    OR
    (risk_class='R1' AND action IN (
      'request_observation','request_measurement','request_expert_or_lab_review'
    ) AND status='awaiting_acknowledgement'
      AND (cardinality(candidate_codes)>0 OR action='request_expert_or_lab_review'))
    OR
    (risk_class='R4' AND action='escalate_to_competent_authority'
      AND status='awaiting_acknowledgement')
  )
);

CREATE INDEX idx_plant_analysis_advisories_run_time
  ON plant_analysis_advisories(tenant_id,analysis_run_id,created_at DESC,id DESC);
CREATE INDEX idx_plant_analysis_advisories_cycle_status
  ON plant_analysis_advisories(tenant_id,planting_cycle_id,status,created_at DESC);

ALTER TABLE plant_analysis_advisories ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisories FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisories_tenant_scope
  ON plant_analysis_advisories
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  run_record record;
  review_record record;
  author_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory records are immutable; append an event or new revision'
      USING ERRCODE='55000';
  END IF;

  SELECT id,planting_cycle_id,result_sha256,result_document,created_by_membership_id
    INTO run_record
  FROM plant_analysis_runs
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.analysis_run_id;

  IF run_record.id IS NULL OR run_record.result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'advisory must bind exact analysis run hash'
      USING ERRCODE='23514';
  END IF;

  IF run_record.result_document->'evidenceValidation'->>'contractVersion'
       IS DISTINCT FROM 'a5-evidence-validation-v1'
     OR run_record.result_document->'evidenceValidation'->>'valid'
       IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'advisory requires valid A5 evidence validation'
      USING ERRCODE='23514';
  END IF;

  SELECT id,analysis_run_id,reviewed_result_sha256,review_sha256,decision,candidate_codes,evidence_ids
    INTO review_record
  FROM plant_analysis_reviews
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.review_id;

  IF review_record.id IS NULL
     OR review_record.analysis_run_id<>NEW.analysis_run_id
     OR review_record.reviewed_result_sha256<>NEW.reviewed_result_sha256
     OR review_record.review_sha256<>NEW.review_sha256 THEN
    RAISE EXCEPTION 'advisory must bind a review of the exact analysis run result'
      USING ERRCODE='23514';
  END IF;

  IF NOT (NEW.candidate_codes <@ review_record.candidate_codes)
     OR NOT (NEW.evidence_ids <@ review_record.evidence_ids) THEN
    RAISE EXCEPTION 'advisory candidate/evidence references must be within human-reviewed references'
      USING ERRCODE='23514';
  END IF;

  IF (NEW.risk_class IN ('R0','R1') AND review_record.decision NOT IN (
      'differential_accepted','more_evidence_required'
    ))
    OR (NEW.risk_class='R4' AND review_record.decision<>'escalated_for_expert') THEN
    RAISE EXCEPTION 'A4 review decision does not authorize this advisory risk class'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO author_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.created_by_membership_id;
  IF author_record.role IS DISTINCT FROM 'agronomist'
     OR author_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'advisory author must be an active agronomist membership'
      USING ERRCODE='23514';
  END IF;

  IF NEW.advisory_document->>'schemaVersion' IS DISTINCT FROM NEW.policy_version
     OR NEW.advisory_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.advisory_document->>'plantingCycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.advisory_document->>'analysisRunId' IS DISTINCT FROM NEW.analysis_run_id::text
     OR NEW.advisory_document->>'reviewId' IS DISTINCT FROM NEW.review_id::text
     OR NEW.advisory_document->>'reviewedResultSha256' IS DISTINCT FROM NEW.reviewed_result_sha256
     OR NEW.advisory_document->>'reviewSha256' IS DISTINCT FROM NEW.review_sha256
     OR NEW.advisory_document->>'riskClass' IS DISTINCT FROM NEW.risk_class
     OR NEW.advisory_document->>'action' IS DISTINCT FROM NEW.action
     OR NEW.advisory_document->>'advisorySha256' IS DISTINCT FROM NEW.advisory_sha256
     OR NEW.advisory_document->>'authorMembershipId' IS DISTINCT FROM NEW.created_by_membership_id::text
     OR NEW.advisory_document->>'authorRole' IS DISTINCT FROM NEW.created_by_role
     OR NEW.advisory_document->>'status' IS DISTINCT FROM NEW.status
     OR NEW.advisory_document->'candidateCodes' IS DISTINCT FROM to_jsonb(NEW.candidate_codes)
     OR NEW.advisory_document->'evidenceIds' IS DISTINCT FROM to_jsonb(NEW.evidence_ids) THEN
    RAISE EXCEPTION 'advisory document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisories
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_immutability();

CREATE TABLE plant_analysis_advisory_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created','acknowledged','completed','withdrawn','expired'
  )),
  event_document jsonb NOT NULL
    CHECK (jsonb_typeof(event_document)='object'
      AND octet_length(event_document::text)<=16384),
  event_sha256 char(64) NOT NULL CHECK (event_sha256 ~ '^[0-9a-f]{64}$'),
  actor_membership_id uuid NOT NULL,
  actor_role text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,advisory_id,event_type),
  FOREIGN KEY (tenant_id,advisory_id)
    REFERENCES plant_analysis_advisories(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,actor_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_advisory_events_history
  ON plant_analysis_advisory_events(tenant_id,advisory_id,occurred_at,id);

ALTER TABLE plant_analysis_advisory_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisory_events FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisory_events_tenant_scope
  ON plant_analysis_advisory_events
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  actor_record record;
  advisory_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory events are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT role,status INTO actor_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.actor_membership_id;
  IF actor_record.status IS DISTINCT FROM 'active'
     OR actor_record.role IS DISTINCT FROM NEW.actor_role THEN
    RAISE EXCEPTION 'advisory event actor must be an active tenant membership'
      USING ERRCODE='23514';
  END IF;

  SELECT status,created_by_membership_id INTO advisory_record
  FROM plant_analysis_advisories
  WHERE tenant_id=NEW.tenant_id AND id=NEW.advisory_id;
  IF advisory_record.status IS NULL THEN
    RAISE EXCEPTION 'advisory event requires an existing tenant-scoped advisory'
      USING ERRCODE='23503';
  END IF;

  IF NEW.event_type='created' THEN
    IF NEW.actor_membership_id<>advisory_record.created_by_membership_id
       OR EXISTS (
         SELECT 1 FROM plant_analysis_advisory_events
         WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
       ) THEN
      RAISE EXCEPTION 'created event must be the first event and match the advisory author'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM plant_analysis_advisory_events
      WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
        AND event_type='created'
    ) THEN
      RAISE EXCEPTION 'advisory lifecycle must begin with a created event'
        USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.event_type='acknowledged' AND (
      advisory_record.status<>'awaiting_acknowledgement'
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only a non-terminal advisory awaiting acknowledgement may be acknowledged'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type='completed' AND (
      NOT EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type='acknowledged'
      )
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only an acknowledged advisory may be completed'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('withdrawn','expired')
     AND EXISTS (
       SELECT 1 FROM plant_analysis_advisory_events
       WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
         AND event_type IN ('completed','withdrawn','expired')
     ) THEN
    RAISE EXCEPTION 'terminal advisory cannot transition again'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_document->>'eventType' IS DISTINCT FROM NEW.event_type
     OR NEW.event_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.event_document->>'advisoryId' IS DISTINCT FROM NEW.advisory_id::text
     OR NEW.event_document->>'actorMembershipId' IS DISTINCT FROM NEW.actor_membership_id::text
     OR NEW.event_document->>'actorRole' IS DISTINCT FROM NEW.actor_role
     OR NEW.event_document->>'eventSha256' IS DISTINCT FROM NEW.event_sha256 THEN
    RAISE EXCEPTION 'advisory event document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_type='acknowledged' AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory acknowledgement requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('completed','withdrawn','expired')
     AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory lifecycle event requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_event_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisory_events
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_event();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_immutability() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_event() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_advisories TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_advisory_events TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisories FROM app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisory_events FROM app_runtime;
REVOKE ALL ON plant_analysis_advisories,plant_analysis_advisory_events FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
),
  review_sha256 char(64) NOT NULL
    CHECK (review_sha256 ~ '^[0-9a-f]{64} text NOT NULL
    CHECK (policy_version='plant-analysis-a6-advisory-safety-v1'),
  risk_class text NOT NULL
    CHECK (risk_class IN ('R0','R1','R4')),
  action text NOT NULL
    CHECK (action IN (
      'explain_evidence',
      'request_observation',
      'request_measurement',
      'request_expert_or_lab_review',
      'escalate_to_competent_authority'
    )),
  candidate_codes text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(candidate_codes)<=25),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(evidence_ids)<=100),
  advisory_document jsonb NOT NULL
    CHECK (jsonb_typeof(advisory_document)='object'
      AND octet_length(advisory_document::text)<=65536),
  advisory_sha256 char(64) NOT NULL
    CHECK (advisory_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN (
    'informational','awaiting_acknowledgement','acknowledged',
    'completed','withdrawn','expired'
  )),
  client_mutation_id uuid NOT NULL,
  created_by_membership_id uuid NOT NULL,
  created_by_role text NOT NULL CHECK (created_by_role='agronomist'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,analysis_run_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,analysis_run_id)
    REFERENCES plant_analysis_runs(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,review_id)
    REFERENCES plant_analysis_reviews(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (risk_class='R0' AND action='explain_evidence' AND status='informational'
      AND cardinality(candidate_codes)>0)
    OR
    (risk_class='R1' AND action IN (
      'request_observation','request_measurement','request_expert_or_lab_review'
    ) AND status='awaiting_acknowledgement'
      AND (cardinality(candidate_codes)>0 OR action='request_expert_or_lab_review'))
    OR
    (risk_class='R4' AND action='escalate_to_competent_authority'
      AND status='awaiting_acknowledgement')
  )
);

CREATE INDEX idx_plant_analysis_advisories_run_time
  ON plant_analysis_advisories(tenant_id,analysis_run_id,created_at DESC,id DESC);
CREATE INDEX idx_plant_analysis_advisories_cycle_status
  ON plant_analysis_advisories(tenant_id,planting_cycle_id,status,created_at DESC);

ALTER TABLE plant_analysis_advisories ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisories FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisories_tenant_scope
  ON plant_analysis_advisories
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  run_record record;
  review_record record;
  author_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory records are immutable; append an event or new revision'
      USING ERRCODE='55000';
  END IF;

  SELECT id,planting_cycle_id,result_sha256,result_document,created_by_membership_id
    INTO run_record
  FROM plant_analysis_runs
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.analysis_run_id;

  IF run_record.id IS NULL OR run_record.result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'advisory must bind exact analysis run hash'
      USING ERRCODE='23514';
  END IF;

  IF run_record.result_document->'evidenceValidation'->>'contractVersion'
       IS DISTINCT FROM 'a5-evidence-validation-v1'
     OR run_record.result_document->'evidenceValidation'->>'valid'
       IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'advisory requires valid A5 evidence validation'
      USING ERRCODE='23514';
  END IF;

  SELECT id,analysis_run_id,reviewed_result_sha256,decision,candidate_codes,evidence_ids
    INTO review_record
  FROM plant_analysis_reviews
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.review_id;

  IF review_record.id IS NULL
     OR review_record.analysis_run_id<>NEW.analysis_run_id
     OR review_record.reviewed_result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'advisory must bind a review of the exact analysis run result'
      USING ERRCODE='23514';
  END IF;

  IF NOT (NEW.candidate_codes <@ review_record.candidate_codes)
     OR NOT (NEW.evidence_ids <@ review_record.evidence_ids) THEN
    RAISE EXCEPTION 'advisory candidate/evidence references must be within human-reviewed references'
      USING ERRCODE='23514';
  END IF;

  IF (NEW.risk_class IN ('R0','R1') AND review_record.decision NOT IN (
      'differential_accepted','more_evidence_required'
    ))
    OR (NEW.risk_class='R4' AND review_record.decision<>'escalated_for_expert') THEN
    RAISE EXCEPTION 'A4 review decision does not authorize this advisory risk class'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO author_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.created_by_membership_id;
  IF author_record.role IS DISTINCT FROM 'agronomist'
     OR author_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'advisory author must be an active agronomist membership'
      USING ERRCODE='23514';
  END IF;

  IF NEW.advisory_document->>'schemaVersion' IS DISTINCT FROM NEW.policy_version
     OR NEW.advisory_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.advisory_document->>'plantingCycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.advisory_document->>'analysisRunId' IS DISTINCT FROM NEW.analysis_run_id::text
     OR NEW.advisory_document->>'reviewId' IS DISTINCT FROM NEW.review_id::text
     OR NEW.advisory_document->>'reviewedResultSha256' IS DISTINCT FROM NEW.reviewed_result_sha256
     OR NEW.advisory_document->>'riskClass' IS DISTINCT FROM NEW.risk_class
     OR NEW.advisory_document->>'action' IS DISTINCT FROM NEW.action
     OR NEW.advisory_document->>'advisorySha256' IS DISTINCT FROM NEW.advisory_sha256
     OR NEW.advisory_document->>'status' IS DISTINCT FROM NEW.status
     OR NEW.advisory_document->'candidateCodes' IS DISTINCT FROM to_jsonb(NEW.candidate_codes)
     OR NEW.advisory_document->'evidenceIds' IS DISTINCT FROM to_jsonb(NEW.evidence_ids) THEN
    RAISE EXCEPTION 'advisory document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisories
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_immutability();

CREATE TABLE plant_analysis_advisory_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created','acknowledged','completed','withdrawn','expired'
  )),
  event_document jsonb NOT NULL
    CHECK (jsonb_typeof(event_document)='object'
      AND octet_length(event_document::text)<=16384),
  event_sha256 char(64) NOT NULL CHECK (event_sha256 ~ '^[0-9a-f]{64}$'),
  actor_membership_id uuid NOT NULL,
  actor_role text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,advisory_id,event_type),
  FOREIGN KEY (tenant_id,advisory_id)
    REFERENCES plant_analysis_advisories(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,actor_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_advisory_events_history
  ON plant_analysis_advisory_events(tenant_id,advisory_id,occurred_at,id);

ALTER TABLE plant_analysis_advisory_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisory_events FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisory_events_tenant_scope
  ON plant_analysis_advisory_events
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  actor_record record;
  advisory_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory events are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT role,status INTO actor_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.actor_membership_id;
  IF actor_record.status IS DISTINCT FROM 'active'
     OR actor_record.role IS DISTINCT FROM NEW.actor_role THEN
    RAISE EXCEPTION 'advisory event actor must be an active tenant membership'
      USING ERRCODE='23514';
  END IF;

  SELECT status,created_by_membership_id INTO advisory_record
  FROM plant_analysis_advisories
  WHERE tenant_id=NEW.tenant_id AND id=NEW.advisory_id;
  IF advisory_record.status IS NULL THEN
    RAISE EXCEPTION 'advisory event requires an existing tenant-scoped advisory'
      USING ERRCODE='23503';
  END IF;

  IF NEW.event_type='created' THEN
    IF NEW.actor_membership_id<>advisory_record.created_by_membership_id
       OR EXISTS (
         SELECT 1 FROM plant_analysis_advisory_events
         WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
       ) THEN
      RAISE EXCEPTION 'created event must be the first event and match the advisory author'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM plant_analysis_advisory_events
      WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
        AND event_type='created'
    ) THEN
      RAISE EXCEPTION 'advisory lifecycle must begin with a created event'
        USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.event_type='acknowledged' AND (
      advisory_record.status<>'awaiting_acknowledgement'
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only a non-terminal advisory awaiting acknowledgement may be acknowledged'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type='completed' AND (
      NOT EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type='acknowledged'
      )
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only an acknowledged advisory may be completed'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('withdrawn','expired')
     AND EXISTS (
       SELECT 1 FROM plant_analysis_advisory_events
       WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
         AND event_type IN ('completed','withdrawn','expired')
     ) THEN
    RAISE EXCEPTION 'terminal advisory cannot transition again'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_document->>'eventType' IS DISTINCT FROM NEW.event_type
     OR NEW.event_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.event_document->>'advisoryId' IS DISTINCT FROM NEW.advisory_id::text
     OR NEW.event_document->>'actorMembershipId' IS DISTINCT FROM NEW.actor_membership_id::text
     OR NEW.event_document->>'actorRole' IS DISTINCT FROM NEW.actor_role
     OR NEW.event_document->>'eventSha256' IS DISTINCT FROM NEW.event_sha256 THEN
    RAISE EXCEPTION 'advisory event document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_type='acknowledged' AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory acknowledgement requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('completed','withdrawn','expired')
     AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory lifecycle event requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_event_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisory_events
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_event();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_immutability() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_event() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_advisories TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_advisory_events TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisories FROM app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisory_events FROM app_runtime;
REVOKE ALL ON plant_analysis_advisories,plant_analysis_advisory_events FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
),
  policy_version text NOT NULL
    CHECK (policy_version='plant-analysis-a6-advisory-safety-v1'),
  risk_class text NOT NULL
    CHECK (risk_class IN ('R0','R1','R4')),
  action text NOT NULL
    CHECK (action IN (
      'explain_evidence',
      'request_observation',
      'request_measurement',
      'request_expert_or_lab_review',
      'escalate_to_competent_authority'
    )),
  candidate_codes text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(candidate_codes)<=25),
  evidence_ids text[] NOT NULL DEFAULT ARRAY[]::text[]
    CHECK (cardinality(evidence_ids)<=100),
  advisory_document jsonb NOT NULL
    CHECK (jsonb_typeof(advisory_document)='object'
      AND octet_length(advisory_document::text)<=65536),
  advisory_sha256 char(64) NOT NULL
    CHECK (advisory_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN (
    'informational','awaiting_acknowledgement','acknowledged',
    'completed','withdrawn','expired'
  )),
  client_mutation_id uuid NOT NULL,
  created_by_membership_id uuid NOT NULL,
  created_by_role text NOT NULL CHECK (created_by_role='agronomist'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,analysis_run_id,client_mutation_id),
  FOREIGN KEY (tenant_id,planting_cycle_id)
    REFERENCES planting_cycles(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,analysis_run_id)
    REFERENCES plant_analysis_runs(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,review_id)
    REFERENCES plant_analysis_reviews(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,created_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (risk_class='R0' AND action='explain_evidence' AND status='informational'
      AND cardinality(candidate_codes)>0)
    OR
    (risk_class='R1' AND action IN (
      'request_observation','request_measurement','request_expert_or_lab_review'
    ) AND status='awaiting_acknowledgement'
      AND (cardinality(candidate_codes)>0 OR action='request_expert_or_lab_review'))
    OR
    (risk_class='R4' AND action='escalate_to_competent_authority'
      AND status='awaiting_acknowledgement')
  )
);

CREATE INDEX idx_plant_analysis_advisories_run_time
  ON plant_analysis_advisories(tenant_id,analysis_run_id,created_at DESC,id DESC);
CREATE INDEX idx_plant_analysis_advisories_cycle_status
  ON plant_analysis_advisories(tenant_id,planting_cycle_id,status,created_at DESC);

ALTER TABLE plant_analysis_advisories ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisories FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisories_tenant_scope
  ON plant_analysis_advisories
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  run_record record;
  review_record record;
  author_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory records are immutable; append an event or new revision'
      USING ERRCODE='55000';
  END IF;

  SELECT id,planting_cycle_id,result_sha256,result_document,created_by_membership_id
    INTO run_record
  FROM plant_analysis_runs
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.analysis_run_id;

  IF run_record.id IS NULL OR run_record.result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'advisory must bind exact analysis run hash'
      USING ERRCODE='23514';
  END IF;

  IF run_record.result_document->'evidenceValidation'->>'contractVersion'
       IS DISTINCT FROM 'a5-evidence-validation-v1'
     OR run_record.result_document->'evidenceValidation'->>'valid'
       IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'advisory requires valid A5 evidence validation'
      USING ERRCODE='23514';
  END IF;

  SELECT id,analysis_run_id,reviewed_result_sha256,decision,candidate_codes,evidence_ids
    INTO review_record
  FROM plant_analysis_reviews
  WHERE tenant_id=NEW.tenant_id
    AND planting_cycle_id=NEW.planting_cycle_id
    AND id=NEW.review_id;

  IF review_record.id IS NULL
     OR review_record.analysis_run_id<>NEW.analysis_run_id
     OR review_record.reviewed_result_sha256<>NEW.reviewed_result_sha256 THEN
    RAISE EXCEPTION 'advisory must bind a review of the exact analysis run result'
      USING ERRCODE='23514';
  END IF;

  IF NOT (NEW.candidate_codes <@ review_record.candidate_codes)
     OR NOT (NEW.evidence_ids <@ review_record.evidence_ids) THEN
    RAISE EXCEPTION 'advisory candidate/evidence references must be within human-reviewed references'
      USING ERRCODE='23514';
  END IF;

  IF (NEW.risk_class IN ('R0','R1') AND review_record.decision NOT IN (
      'differential_accepted','more_evidence_required'
    ))
    OR (NEW.risk_class='R4' AND review_record.decision<>'escalated_for_expert') THEN
    RAISE EXCEPTION 'A4 review decision does not authorize this advisory risk class'
      USING ERRCODE='23514';
  END IF;

  SELECT role,status INTO author_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.created_by_membership_id;
  IF author_record.role IS DISTINCT FROM 'agronomist'
     OR author_record.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'advisory author must be an active agronomist membership'
      USING ERRCODE='23514';
  END IF;

  IF NEW.advisory_document->>'schemaVersion' IS DISTINCT FROM NEW.policy_version
     OR NEW.advisory_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.advisory_document->>'plantingCycleId' IS DISTINCT FROM NEW.planting_cycle_id::text
     OR NEW.advisory_document->>'analysisRunId' IS DISTINCT FROM NEW.analysis_run_id::text
     OR NEW.advisory_document->>'reviewId' IS DISTINCT FROM NEW.review_id::text
     OR NEW.advisory_document->>'reviewedResultSha256' IS DISTINCT FROM NEW.reviewed_result_sha256
     OR NEW.advisory_document->>'riskClass' IS DISTINCT FROM NEW.risk_class
     OR NEW.advisory_document->>'action' IS DISTINCT FROM NEW.action
     OR NEW.advisory_document->>'advisorySha256' IS DISTINCT FROM NEW.advisory_sha256
     OR NEW.advisory_document->>'status' IS DISTINCT FROM NEW.status
     OR NEW.advisory_document->'candidateCodes' IS DISTINCT FROM to_jsonb(NEW.candidate_codes)
     OR NEW.advisory_document->'evidenceIds' IS DISTINCT FROM to_jsonb(NEW.evidence_ids) THEN
    RAISE EXCEPTION 'advisory document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisories
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_immutability();

CREATE TABLE plant_analysis_advisory_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created','acknowledged','completed','withdrawn','expired'
  )),
  event_document jsonb NOT NULL
    CHECK (jsonb_typeof(event_document)='object'
      AND octet_length(event_document::text)<=16384),
  event_sha256 char(64) NOT NULL CHECK (event_sha256 ~ '^[0-9a-f]{64}$'),
  actor_membership_id uuid NOT NULL,
  actor_role text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,advisory_id,event_type),
  FOREIGN KEY (tenant_id,advisory_id)
    REFERENCES plant_analysis_advisories(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,actor_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_advisory_events_history
  ON plant_analysis_advisory_events(tenant_id,advisory_id,occurred_at,id);

ALTER TABLE plant_analysis_advisory_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_advisory_events FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_advisory_events_tenant_scope
  ON plant_analysis_advisory_events
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_advisory_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  actor_record record;
  advisory_record record;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'plant-analysis advisory events are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT role,status INTO actor_record
  FROM tenant_memberships
  WHERE tenant_id=NEW.tenant_id AND id=NEW.actor_membership_id;
  IF actor_record.status IS DISTINCT FROM 'active'
     OR actor_record.role IS DISTINCT FROM NEW.actor_role THEN
    RAISE EXCEPTION 'advisory event actor must be an active tenant membership'
      USING ERRCODE='23514';
  END IF;

  SELECT status,created_by_membership_id INTO advisory_record
  FROM plant_analysis_advisories
  WHERE tenant_id=NEW.tenant_id AND id=NEW.advisory_id;
  IF advisory_record.status IS NULL THEN
    RAISE EXCEPTION 'advisory event requires an existing tenant-scoped advisory'
      USING ERRCODE='23503';
  END IF;

  IF NEW.event_type='created' THEN
    IF NEW.actor_membership_id<>advisory_record.created_by_membership_id
       OR EXISTS (
         SELECT 1 FROM plant_analysis_advisory_events
         WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
       ) THEN
      RAISE EXCEPTION 'created event must be the first event and match the advisory author'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM plant_analysis_advisory_events
      WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
        AND event_type='created'
    ) THEN
      RAISE EXCEPTION 'advisory lifecycle must begin with a created event'
        USING ERRCODE='23514';
    END IF;
  END IF;

  IF NEW.event_type='acknowledged' AND (
      advisory_record.status<>'awaiting_acknowledgement'
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only a non-terminal advisory awaiting acknowledgement may be acknowledged'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type='completed' AND (
      NOT EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type='acknowledged'
      )
      OR EXISTS (
        SELECT 1 FROM plant_analysis_advisory_events
        WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
          AND event_type IN ('completed','withdrawn','expired')
      )
    ) THEN
    RAISE EXCEPTION 'only an acknowledged advisory may be completed'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('withdrawn','expired')
     AND EXISTS (
       SELECT 1 FROM plant_analysis_advisory_events
       WHERE tenant_id=NEW.tenant_id AND advisory_id=NEW.advisory_id
         AND event_type IN ('completed','withdrawn','expired')
     ) THEN
    RAISE EXCEPTION 'terminal advisory cannot transition again'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_document->>'eventType' IS DISTINCT FROM NEW.event_type
     OR NEW.event_document->>'tenantId' IS DISTINCT FROM NEW.tenant_id::text
     OR NEW.event_document->>'advisoryId' IS DISTINCT FROM NEW.advisory_id::text
     OR NEW.event_document->>'actorMembershipId' IS DISTINCT FROM NEW.actor_membership_id::text
     OR NEW.event_document->>'actorRole' IS DISTINCT FROM NEW.actor_role
     OR NEW.event_document->>'eventSha256' IS DISTINCT FROM NEW.event_sha256 THEN
    RAISE EXCEPTION 'advisory event document identity does not match ledger columns'
      USING ERRCODE='23514';
  END IF;

  IF NEW.event_type='acknowledged' AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory acknowledgement requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;
  IF NEW.event_type IN ('completed','withdrawn','expired')
     AND NEW.actor_role NOT IN ('owner','admin','farm_manager','agronomist') THEN
    RAISE EXCEPTION 'advisory lifecycle event requires an authorized tenant manager or agronomist'
      USING ERRCODE='23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_advisory_event_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_advisory_events
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_advisory_event();

REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_immutability() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_advisory_event() FROM PUBLIC;
GRANT SELECT,INSERT ON plant_analysis_advisories TO app_runtime;
GRANT SELECT,INSERT ON plant_analysis_advisory_events TO app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisories FROM app_runtime;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON plant_analysis_advisory_events FROM app_runtime;
REVOKE ALL ON plant_analysis_advisories,plant_analysis_advisory_events FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
