DO $plant_analysis_a15_evidence_concurrency_smoke$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_functiondef(
    'tsrfarm.guard_observation_metrics_after_plant_analysis_evaluation()'::regprocedure
  ) INTO definition;

  IF definition IS NULL
     OR position('FOR UPDATE' IN upper(definition))=0
     OR position('ORDER BY candidates.tenant_id,candidates.observation_id' IN definition)=0 THEN
    RAISE EXCEPTION 'A15 metric evidence trigger must lock observation parents in deterministic order';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='tsrfarm.observation_metrics'::regclass
      AND tgname='observation_metrics_plant_analysis_evidence_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A15 evidence mutation trigger is missing';
  END IF;
END;
$plant_analysis_a15_evidence_concurrency_smoke$;
