-- TSRFARM migration 0066: immutable continuity bridges between A8 evaluation revisions.
-- A19 connects the terminal A17 audit of a superseded revision to the first audit of its successor.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE TABLE plant_analysis_verification_revision_bridges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  advisory_id uuid NOT NULL,
  followup_observation_id uuid NOT NULL,
  previous_evaluation_id uuid NOT NULL,
  current_evaluation_id uuid NOT NULL,
  previous_revision_no integer NOT NULL CHECK (previous_revision_no > 0),
  current_revision_no integer NOT NULL CHECK (current_revision_no = previous_revision_no + 1),
  previous_audit_id uuid NOT NULL,
  current_audit_id uuid NOT NULL,
  previous_audit_hash char(64) NOT NULL CHECK (previous_audit_hash ~ '^[0-9a-f]{64}$'),
  current_audit_hash char(64) NOT NULL CHECK (current_audit_hash ~ '^[0-9a-f]{64}$'),
  bridge_hash char(64) NOT NULL CHECK (bridge_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,current_evaluation_id),
  UNIQUE (tenant_id,previous_evaluation_id,current_evaluation_id),
  FOREIGN KEY (tenant_id,previous_evaluation_id,advisory_id,followup_observation_id)
    REFERENCES plant_analysis_advisory_followup_evaluations(tenant_id,id,advisory_id,followup_observation_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,current_evaluation_id,advisory_id,followup_observation_id)
    REFERENCES plant_analysis_advisory_followup_evaluations(tenant_id,id,advisory_id,followup_observation_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,previous_audit_id)
    REFERENCES plant_analysis_verification_audits(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,current_audit_id)
    REFERENCES plant_analysis_verification_audits(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_analysis_verification_revision_bridges_history
  ON plant_analysis_verification_revision_bridges(
    tenant_id,advisory_id,followup_observation_id,current_revision_no
  );

ALTER TABLE plant_analysis_verification_revision_bridges ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_analysis_verification_revision_bridges FORCE ROW LEVEL SECURITY;
CREATE POLICY plant_analysis_verification_revision_bridges_tenant_scope
  ON plant_analysis_verification_revision_bridges
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE FUNCTION guard_plant_analysis_verification_revision_bridge()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  current_record record;
  previous_record record;
  current_audit record;
  previous_audit record;
  expected_hash text;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'A19 revision continuity bridges are append-only'
      USING ERRCODE='55000';
  END IF;

  SELECT id,tenant_id,planting_cycle_id,advisory_id,followup_observation_id,
         revision_no,supersedes_evaluation_id
    INTO current_record
  FROM plant_analysis_advisory_followup_evaluations
  WHERE tenant_id=NEW.tenant_id AND id=NEW.current_evaluation_id;

  SELECT id,tenant_id,planting_cycle_id,advisory_id,followup_observation_id,revision_no
    INTO previous_record
  FROM plant_analysis_advisory_followup_evaluations
  WHERE tenant_id=NEW.tenant_id AND id=NEW.previous_evaluation_id;

  SELECT id,tenant_id,evaluation_id,verification_no,audit_hash
    INTO current_audit
  FROM plant_analysis_verification_audits
  WHERE tenant_id=NEW.tenant_id AND id=NEW.current_audit_id;

  SELECT id,tenant_id,evaluation_id,verification_no,audit_hash
    INTO previous_audit
  FROM plant_analysis_verification_audits
  WHERE tenant_id=NEW.tenant_id AND id=NEW.previous_audit_id;

  IF current_record.id IS NULL OR previous_record.id IS NULL
     OR current_record.supersedes_evaluation_id IS DISTINCT FROM previous_record.id
     OR current_record.revision_no<>NEW.current_revision_no
     OR previous_record.revision_no<>NEW.previous_revision_no
     OR current_record.revision_no<>previous_record.revision_no+1
     OR current_record.planting_cycle_id IS DISTINCT FROM NEW.planting_cycle_id
     OR previous_record.planting_cycle_id IS DISTINCT FROM NEW.planting_cycle_id
     OR current_record.advisory_id IS DISTINCT FROM NEW.advisory_id
     OR previous_record.advisory_id IS DISTINCT FROM NEW.advisory_id
     OR current_record.followup_observation_id IS DISTINCT FROM NEW.followup_observation_id
     OR previous_record.followup_observation_id IS DISTINCT FROM NEW.followup_observation_id THEN
    RAISE EXCEPTION 'A19 bridge must connect adjacent revisions of the same advisory and follow-up observation'
      USING ERRCODE='23514';
  END IF;

  IF current_audit.id IS NULL OR current_audit.evaluation_id IS DISTINCT FROM current_record.id
     OR current_audit.verification_no<>1
     OR previous_audit.id IS NULL OR previous_audit.evaluation_id IS DISTINCT FROM previous_record.id THEN
    RAISE EXCEPTION 'A19 bridge must reference the first current audit and an audit from the immediately superseded revision'
      USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM plant_analysis_verification_audits a
    WHERE a.tenant_id=NEW.tenant_id AND a.evaluation_id=previous_record.id
      AND a.verification_no>previous_audit.verification_no
  ) THEN
    RAISE EXCEPTION 'A19 predecessor audit must be the latest event of the superseded revision'
      USING ERRCODE='23514';
  END IF;

  IF btrim(current_audit.audit_hash) IS DISTINCT FROM btrim(NEW.current_audit_hash)
     OR btrim(previous_audit.audit_hash) IS DISTINCT FROM btrim(NEW.previous_audit_hash) THEN
    RAISE EXCEPTION 'A19 bridge hashes must match the referenced immutable audit events'
      USING ERRCODE='23514';
  END IF;

  expected_hash:=plant_analysis_verification_audit_sha256(jsonb_build_object(
    'bridgeVersion','a19-verification-revision-bridge-v1',
    'tenantId',NEW.tenant_id::text,
    'plantingCycleId',NEW.planting_cycle_id::text,
    'advisoryId',NEW.advisory_id::text,
    'followupObservationId',NEW.followup_observation_id::text,
    'previousEvaluationId',NEW.previous_evaluation_id::text,
    'currentEvaluationId',NEW.current_evaluation_id::text,
    'previousRevisionNo',NEW.previous_revision_no,
    'currentRevisionNo',NEW.current_revision_no,
    'previousAuditId',NEW.previous_audit_id::text,
    'currentAuditId',NEW.current_audit_id::text,
    'previousAuditHash',btrim(NEW.previous_audit_hash),
    'currentAuditHash',btrim(NEW.current_audit_hash)
  ));
  IF expected_hash IS DISTINCT FROM btrim(NEW.bridge_hash) THEN
    RAISE EXCEPTION 'A19 bridge hash does not match its canonical payload'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_verification_revision_bridge_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_verification_revision_bridges
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_verification_revision_bridge();

CREATE FUNCTION link_plant_analysis_verification_revision_bridge_after_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  evaluation_record record;
  predecessor_audit record;
  bridge_payload jsonb;
BEGIN
  IF NEW.verification_no<>1 THEN
    RETURN NEW;
  END IF;

  SELECT revision_no,supersedes_evaluation_id,planting_cycle_id,advisory_id,followup_observation_id
    INTO evaluation_record
  FROM plant_analysis_advisory_followup_evaluations
  WHERE tenant_id=NEW.tenant_id AND id=NEW.evaluation_id;

  IF evaluation_record.revision_no IS NULL OR evaluation_record.revision_no=1 THEN
    RETURN NEW;
  END IF;

  IF evaluation_record.supersedes_evaluation_id IS NULL THEN
    RAISE EXCEPTION 'A19 revised evaluation requires an explicit predecessor'
      USING ERRCODE='23514';
  END IF;

  SELECT id,verification_no,audit_hash INTO predecessor_audit
  FROM plant_analysis_verification_audits
  WHERE tenant_id=NEW.tenant_id
    AND evaluation_id=evaluation_record.supersedes_evaluation_id
  ORDER BY verification_no DESC
  LIMIT 1;

  IF predecessor_audit.id IS NULL THEN
    RAISE EXCEPTION 'A19 predecessor revision must have an audit event before successor verification'
      USING ERRCODE='23514';
  END IF;

  bridge_payload:=jsonb_build_object(
    'bridgeVersion','a19-verification-revision-bridge-v1',
    'tenantId',NEW.tenant_id::text,
    'plantingCycleId',evaluation_record.planting_cycle_id::text,
    'advisoryId',evaluation_record.advisory_id::text,
    'followupObservationId',evaluation_record.followup_observation_id::text,
    'previousEvaluationId',evaluation_record.supersedes_evaluation_id::text,
    'currentEvaluationId',NEW.evaluation_id::text,
    'previousRevisionNo',evaluation_record.revision_no-1,
    'currentRevisionNo',evaluation_record.revision_no,
    'previousAuditId',predecessor_audit.id::text,
    'currentAuditId',NEW.id::text,
    'previousAuditHash',btrim(predecessor_audit.audit_hash),
    'currentAuditHash',btrim(NEW.audit_hash)
  );

  INSERT INTO plant_analysis_verification_revision_bridges(
    tenant_id,planting_cycle_id,advisory_id,followup_observation_id,
    previous_evaluation_id,current_evaluation_id,previous_revision_no,current_revision_no,
    previous_audit_id,current_audit_id,previous_audit_hash,current_audit_hash,bridge_hash
  ) VALUES(
    NEW.tenant_id,evaluation_record.planting_cycle_id,evaluation_record.advisory_id,
    evaluation_record.followup_observation_id,evaluation_record.supersedes_evaluation_id,
    NEW.evaluation_id,evaluation_record.revision_no-1,evaluation_record.revision_no,
    predecessor_audit.id,NEW.id,btrim(predecessor_audit.audit_hash),btrim(NEW.audit_hash),
    plant_analysis_verification_audit_sha256(bridge_payload)
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER plant_analysis_verification_revision_bridge_after_audit
  AFTER INSERT ON plant_analysis_verification_audits
  FOR EACH ROW EXECUTE FUNCTION link_plant_analysis_verification_revision_bridge_after_audit();

-- Backfill bridges for existing audited revisions where both adjacent audit
-- streams already exist. Missing predecessor audit history remains incomplete,
-- rather than being fabricated or silently treated as an intact bridge.
INSERT INTO plant_analysis_verification_revision_bridges(
  tenant_id,planting_cycle_id,advisory_id,followup_observation_id,
  previous_evaluation_id,current_evaluation_id,previous_revision_no,current_revision_no,
  previous_audit_id,current_audit_id,previous_audit_hash,current_audit_hash,bridge_hash
)
SELECT
  current_eval.tenant_id,current_eval.planting_cycle_id,current_eval.advisory_id,
  current_eval.followup_observation_id,previous_eval.id,current_eval.id,
  previous_eval.revision_no,current_eval.revision_no,previous_audit.id,current_audit.id,
  btrim(previous_audit.audit_hash),btrim(current_audit.audit_hash),
  plant_analysis_verification_audit_sha256(jsonb_build_object(
    'bridgeVersion','a19-verification-revision-bridge-v1',
    'tenantId',current_eval.tenant_id::text,
    'plantingCycleId',current_eval.planting_cycle_id::text,
    'advisoryId',current_eval.advisory_id::text,
    'followupObservationId',current_eval.followup_observation_id::text,
    'previousEvaluationId',previous_eval.id::text,
    'currentEvaluationId',current_eval.id::text,
    'previousRevisionNo',previous_eval.revision_no,
    'currentRevisionNo',current_eval.revision_no,
    'previousAuditId',previous_audit.id::text,
    'currentAuditId',current_audit.id::text,
    'previousAuditHash',btrim(previous_audit.audit_hash),
    'currentAuditHash',btrim(current_audit.audit_hash)
  ))
FROM plant_analysis_advisory_followup_evaluations current_eval
JOIN plant_analysis_advisory_followup_evaluations previous_eval
  ON previous_eval.tenant_id=current_eval.tenant_id
 AND previous_eval.id=current_eval.supersedes_evaluation_id
JOIN plant_analysis_verification_audits current_audit
  ON current_audit.tenant_id=current_eval.tenant_id
 AND current_audit.evaluation_id=current_eval.id
 AND current_audit.verification_no=1
JOIN LATERAL (
  SELECT a.id,a.audit_hash
  FROM plant_analysis_verification_audits a
  WHERE a.tenant_id=previous_eval.tenant_id
    AND a.evaluation_id=previous_eval.id
  ORDER BY a.verification_no DESC
  LIMIT 1
) previous_audit ON true
WHERE current_eval.revision_no>1
ON CONFLICT (tenant_id,current_evaluation_id) DO NOTHING;

CREATE FUNCTION plant_analysis_verification_revision_continuity(
  p_tenant_id uuid,
  p_evaluation_id uuid
)
RETURNS TABLE (
  evaluation_id uuid,
  root_evaluation_id uuid,
  revision_count bigint,
  bridge_count bigint,
  anomaly_count bigint,
  continuity_status text,
  anomalies jsonb
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
  WITH RECURSIVE lineage AS (
    SELECT e.id,e.tenant_id,e.planting_cycle_id,e.advisory_id,e.followup_observation_id,
      e.revision_no,e.supersedes_evaluation_id
    FROM plant_analysis_advisory_followup_evaluations e
    WHERE e.tenant_id=p_tenant_id AND e.id=p_evaluation_id
    UNION ALL
    SELECT parent.id,parent.tenant_id,parent.planting_cycle_id,parent.advisory_id,
      parent.followup_observation_id,parent.revision_no,parent.supersedes_evaluation_id
    FROM lineage child
    JOIN plant_analysis_advisory_followup_evaluations parent
      ON parent.tenant_id=child.tenant_id AND parent.id=child.supersedes_evaluation_id
  ),
  checked AS (
    SELECT l.*,
      b.id AS bridge_id,b.previous_evaluation_id,b.current_evaluation_id,
      b.previous_revision_no,b.current_revision_no,b.previous_audit_id,b.current_audit_id,
      b.previous_audit_hash,b.current_audit_hash,b.bridge_hash,
      prev_a.evaluation_id AS actual_previous_audit_evaluation,
      prev_a.verification_no AS actual_previous_audit_no,
      prev_a.audit_hash AS actual_previous_audit_hash,
      curr_a.evaluation_id AS actual_current_audit_evaluation,
      curr_a.verification_no AS actual_current_audit_no,
      curr_a.audit_hash AS actual_current_audit_hash,
      plant_analysis_verification_audit_sha256(jsonb_build_object(
        'bridgeVersion','a19-verification-revision-bridge-v1',
        'tenantId',b.tenant_id::text,
        'plantingCycleId',b.planting_cycle_id::text,
        'advisoryId',b.advisory_id::text,
        'followupObservationId',b.followup_observation_id::text,
        'previousEvaluationId',b.previous_evaluation_id::text,
        'currentEvaluationId',b.current_evaluation_id::text,
        'previousRevisionNo',b.previous_revision_no,
        'currentRevisionNo',b.current_revision_no,
        'previousAuditId',b.previous_audit_id::text,
        'currentAuditId',b.current_audit_id::text,
        'previousAuditHash',btrim(b.previous_audit_hash),
        'currentAuditHash',btrim(b.current_audit_hash)
      )) AS expected_bridge_hash,
      internal_chain.chain_status AS internal_chain_status
    FROM lineage l
    LEFT JOIN plant_analysis_verification_revision_bridges b
      ON b.tenant_id=l.tenant_id AND b.current_evaluation_id=l.id
    LEFT JOIN plant_analysis_verification_audits prev_a
      ON prev_a.tenant_id=b.tenant_id AND prev_a.id=b.previous_audit_id
    LEFT JOIN plant_analysis_verification_audits curr_a
      ON curr_a.tenant_id=b.tenant_id AND curr_a.id=b.current_audit_id
    LEFT JOIN LATERAL plant_analysis_verification_audit_chain_integrity(p_tenant_id,l.id) internal_chain
      ON true
  ),
  findings AS (
    SELECT c.*,
      CASE
        WHEN c.revision_no=1 THEN
          (c.supersedes_evaluation_id IS NULL AND c.bridge_id IS NULL)
        ELSE
          CASE WHEN c.bridge_id IS NULL THEN
            NOT EXISTS (
              SELECT 1 FROM plant_analysis_verification_audits current_events
              WHERE current_events.tenant_id=c.tenant_id AND current_events.evaluation_id=c.id
            ) OR NOT EXISTS (
              SELECT 1 FROM plant_analysis_verification_audits previous_events
              WHERE previous_events.tenant_id=c.tenant_id
                AND previous_events.evaluation_id=c.supersedes_evaluation_id
            )
          ELSE
          c.previous_evaluation_id IS NOT DISTINCT FROM c.supersedes_evaluation_id
          AND c.current_evaluation_id IS NOT DISTINCT FROM c.id
          AND c.previous_revision_no=c.revision_no-1
          AND c.current_revision_no=c.revision_no
          AND c.actual_previous_audit_evaluation IS NOT DISTINCT FROM c.supersedes_evaluation_id
          AND c.actual_current_audit_evaluation IS NOT DISTINCT FROM c.id
          AND c.actual_current_audit_no=1
          AND c.previous_audit_hash IS NOT DISTINCT FROM c.actual_previous_audit_hash
          AND c.current_audit_hash IS NOT DISTINCT FROM c.actual_current_audit_hash
          AND c.bridge_hash IS NOT DISTINCT FROM c.expected_bridge_hash
          AND NOT EXISTS (
            SELECT 1 FROM plant_analysis_verification_audits later
            WHERE later.tenant_id=c.tenant_id
              AND later.evaluation_id=c.supersedes_evaluation_id
              AND later.verification_no>c.actual_previous_audit_no
          )
          END
      END AS bridge_matches
    FROM checked c
  ),
  summary AS (
    SELECT count(*)::bigint AS revisions,
      count(bridge_id)::bigint AS bridges,
      count(*) FILTER (WHERE NOT bridge_matches OR internal_chain_status='tampered')::bigint AS anomalies,
      count(*) FILTER (WHERE internal_chain_status='empty')::bigint AS missing_audit_chains,
      min(revision_no) AS minimum_revision,
      max(revision_no) AS maximum_revision,
      (array_agg(id ORDER BY revision_no ASC))[1] AS root_id
    FROM findings
  )
  SELECT
    p_evaluation_id,s.root_id,s.revisions,s.bridges,
    (s.anomalies+s.missing_audit_chains)::bigint,
    CASE
      WHEN s.revisions=0 THEN 'empty'
      WHEN s.minimum_revision<>1 OR s.maximum_revision<>s.revisions THEN 'tampered'
      WHEN s.anomalies>0 THEN 'tampered'
      WHEN s.missing_audit_chains>0 THEN 'incomplete'
      WHEN s.revisions=1 THEN 'single_revision'
      ELSE 'intact'
    END,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'evaluationId',f.id,'revisionNo',f.revision_no,
        'bridgePresent',f.bridge_id IS NOT NULL,
        'bridgeMatches',f.bridge_matches,
        'internalAuditChainStatus',f.internal_chain_status
      ) ORDER BY f.revision_no)
      FROM findings f
      WHERE NOT f.bridge_matches OR f.internal_chain_status<>'intact'
    ),'[]'::jsonb)
  FROM summary s;
$$;

REVOKE ALL ON FUNCTION guard_plant_analysis_verification_revision_bridge() FROM PUBLIC;
REVOKE ALL ON FUNCTION link_plant_analysis_verification_revision_bridge_after_audit() FROM PUBLIC;
REVOKE ALL ON FUNCTION plant_analysis_verification_revision_continuity(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plant_analysis_verification_revision_continuity(uuid,uuid) TO app_runtime;
GRANT SELECT ON plant_analysis_verification_revision_bridges TO app_runtime;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
  ON plant_analysis_verification_revision_bridges FROM app_runtime;
REVOKE ALL ON plant_analysis_verification_revision_bridges FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
