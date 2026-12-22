BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE n integer; r regclass;
BEGIN
 FOREACH r IN ARRAY ARRAY['tsrfarm.soil_samples'::regclass,'tsrfarm.soil_test_results'::regclass] LOOP
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid=r) THEN
   RAISE EXCEPTION 'Soil health relation % must FORCE RLS',r;
  END IF;
 END LOOP;
 SELECT count(*) INTO n FROM pg_policies WHERE schemaname='tsrfarm'
  AND tablename IN ('soil_samples','soil_test_results')
  AND qual LIKE '%app.tenant_id%' AND with_check LIKE '%app.tenant_id%';
 IF n<>2 THEN RAISE EXCEPTION 'Soil health tenant RLS policies are incomplete'; END IF;
 SELECT count(*) INTO n FROM information_schema.role_table_grants
  WHERE table_schema='tsrfarm' AND table_name='soil_test_results'
  AND grantee='app_runtime' AND privilege_type IN ('UPDATE','DELETE','TRUNCATE');
 IF n<>0 THEN RAISE EXCEPTION 'Soil test results must be append-only for app_runtime'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='tsrfarm.soil_samples'::regclass AND contype='f' AND pg_get_constraintdef(oid) LIKE '%planting_cycles%') THEN
  RAISE EXCEPTION 'Soil sample optional cycle link must be plot-consistent';
 END IF;
END $$;
ROLLBACK;
