-- Plant Health schema contract: tenant isolation, append-only assessments and role grants.
BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE cases regclass:=to_regclass('tsrfarm.plant_health_cases');
DECLARE assessments regclass:=to_regclass('tsrfarm.plant_health_assessments');
DECLARE enabled boolean; forced boolean; n integer;
BEGIN
 IF cases IS NULL OR assessments IS NULL THEN RAISE EXCEPTION 'Plant Health relations are missing'; END IF;
 SELECT relrowsecurity,relforcerowsecurity INTO enabled,forced FROM pg_class WHERE oid=cases;
 IF NOT enabled OR NOT forced THEN RAISE EXCEPTION 'plant_health_cases must FORCE RLS'; END IF;
 SELECT relrowsecurity,relforcerowsecurity INTO enabled,forced FROM pg_class WHERE oid=assessments;
 IF NOT enabled OR NOT forced THEN RAISE EXCEPTION 'plant_health_assessments must FORCE RLS'; END IF;
 SELECT count(*) INTO n FROM pg_policies WHERE schemaname='tsrfarm'
  AND tablename IN ('plant_health_cases','plant_health_assessments')
  AND qual LIKE '%app.tenant_id%' AND with_check LIKE '%app.tenant_id%';
 IF n<>2 THEN RAISE EXCEPTION 'Both Plant Health tables require tenant-scoped RLS policies'; END IF;
 SELECT count(*) INTO n FROM information_schema.role_table_grants
  WHERE table_schema='tsrfarm' AND table_name='plant_health_assessments'
  AND grantee='app_runtime' AND privilege_type='UPDATE';
 IF n<>0 THEN RAISE EXCEPTION 'Plant Health assessments must remain append-only for app_runtime'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=cases AND contype='f' AND pg_get_constraintdef(oid) LIKE '%planting_cycles%')
 THEN RAISE EXCEPTION 'Plant Health cases must link to a planting cycle'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=cases AND contype='f' AND pg_get_constraintdef(oid) LIKE '%observations%')
 THEN RAISE EXCEPTION 'Plant Health cases must link source observations when supplied'; END IF;
END $$;
ROLLBACK;
