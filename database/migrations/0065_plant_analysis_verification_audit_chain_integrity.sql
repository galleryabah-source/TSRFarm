-- TSRFARM migration 0065: independently recompute A17 audit chain integrity.
-- Read-only verifier. It reports tampering; it never repairs or rewrites audit events.
BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE FUNCTION plant_analysis_verification_audit_chain_integrity(
  p_tenant_id uuid,
  p_evaluation_id uuid
)
RETURNS TABLE (
  evaluation_id uuid,
  event_count bigint,
  valid_event_count bigint,
  anomaly_count bigint,
  chain_status text,
  anomalies jsonb,
  latest_audit_hash text
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
  WITH ordered AS (
    SELECT
      a.*,
      row_number() OVER (ORDER BY a.verification_no ASC) AS expected_verification_no,
      lag(a.audit_hash) OVER (ORDER BY a.verification_no ASC) AS expected_previous_hash
    FROM plant_analysis_verification_audits a
    WHERE a.tenant_id=p_tenant_id
      AND a.evaluation_id=p_evaluation_id
  ),
  recomputed AS (
    SELECT
      o.*,
      plant_analysis_verification_audit_sha256(jsonb_build_object(
        'auditVersion','a17-verification-audit-v1',
        'tenantId',o.tenant_id::text,
        'plantingCycleId',o.planting_cycle_id::text,
        'advisoryId',o.advisory_id::text,
        'analysisRunId',o.analysis_run_id::text,
        'evaluationId',o.evaluation_id::text,
        'followupObservationId',o.followup_observation_id::text,
        'evaluationRevisionNo',o.evaluation_revision_no,
        'evidenceSchemaVersion',o.evidence_schema_version,
        'evidenceHash',btrim(COALESCE(o.evidence_hash,'')),
        'verifierVersion',o.verifier_version,
        'verificationStatus',o.verification_status,
        'checks',o.checks,
        'verifiedByMembershipId',o.verified_by_membership_id::text,
        'verifiedAt',to_char(o.verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'clientMutationId',o.client_mutation_id::text,
        'requestHash',btrim(o.request_hash),
        'verificationNo',o.verification_no,
        'previousAuditHash',btrim(COALESCE(o.previous_audit_hash,''))
      )) AS expected_audit_hash
    FROM ordered o
  ),
  evaluated AS (
    SELECT
      r.*,
      r.verification_no=r.expected_verification_no AS sequence_matches,
      r.previous_audit_hash IS NOT DISTINCT FROM r.expected_previous_hash AS previous_hash_matches,
      btrim(r.audit_hash)=r.expected_audit_hash AS audit_hash_matches
    FROM recomputed r
  ),
  summary AS (
    SELECT
      count(*)::bigint AS total_events,
      count(*) FILTER (
        WHERE sequence_matches AND previous_hash_matches AND audit_hash_matches
      )::bigint AS valid_events,
      count(*) FILTER (
        WHERE NOT sequence_matches OR NOT previous_hash_matches OR NOT audit_hash_matches
      )::bigint AS anomalies
    FROM evaluated
  )
  SELECT
    p_evaluation_id,
    s.total_events,
    s.valid_events,
    s.anomalies,
    CASE
      WHEN s.total_events=0 THEN 'empty'
      WHEN s.anomalies=0 THEN 'intact'
      ELSE 'tampered'
    END,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'auditId',x.id,
        'verificationNo',x.verification_no,
        'sequenceMatches',x.sequence_matches,
        'previousHashMatches',x.previous_hash_matches,
        'expectedPreviousHash',btrim(COALESCE(x.expected_previous_hash,'')),
        'auditHashMatches',x.audit_hash_matches,
        'expectedAuditHash',x.expected_audit_hash
      ) ORDER BY x.verification_no)
      FROM (
        SELECT *
        FROM evaluated
        WHERE NOT sequence_matches OR NOT previous_hash_matches OR NOT audit_hash_matches
        ORDER BY verification_no
        LIMIT 25
      ) x
    ),'[]'::jsonb),
    (
      SELECT btrim(a.audit_hash)
      FROM plant_analysis_verification_audits a
      WHERE a.tenant_id=p_tenant_id AND a.evaluation_id=p_evaluation_id
      ORDER BY a.verification_no DESC
      LIMIT 1
    )
  FROM summary s;
$$;

REVOKE ALL ON FUNCTION plant_analysis_verification_audit_chain_integrity(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plant_analysis_verification_audit_chain_integrity(uuid,uuid) TO app_runtime;

COMMIT;
