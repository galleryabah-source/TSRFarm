-- Catalog and privilege contract for durable farm weather snapshots.
DO $weather_registry$
DECLARE
  relation_oid oid;
  policy_count integer;
BEGIN
  relation_oid := to_regclass('tsrfarm.farm_weather_snapshots');
  IF relation_oid IS NULL THEN
    RAISE EXCEPTION 'farm_weather_snapshots table is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid=relation_oid AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'farm weather snapshots must ENABLE and FORCE RLS';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname='tsrfarm'
    AND tablename='farm_weather_snapshots'
    AND permissive='PERMISSIVE'
    AND qual LIKE '%tenant_id%'
    AND with_check LIKE '%tenant_id%';
  IF policy_count<>1 THEN
    RAISE EXCEPTION 'farm weather snapshots require exactly one tenant-scoped permissive policy';
  END IF;

  IF NOT has_table_privilege('app_runtime','tsrfarm.farm_weather_snapshots','SELECT')
     OR NOT has_table_privilege('app_runtime','tsrfarm.farm_weather_snapshots','INSERT')
     OR has_table_privilege('app_runtime','tsrfarm.farm_weather_snapshots','UPDATE')
     OR has_table_privilege('app_runtime','tsrfarm.farm_weather_snapshots','DELETE')
     OR has_table_privilege('app_runtime','tsrfarm.farm_weather_snapshots','TRUNCATE') THEN
    RAISE EXCEPTION 'weather runtime privileges must be SELECT/INSERT only';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid=relation_oid
      AND tgname='farm_weather_snapshot_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'farm weather snapshot immutability trigger is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=relation_oid
      AND contype='f'
      AND pg_get_constraintdef(oid) LIKE '%(tenant_id, farm_id)%'
  ) THEN
    RAISE EXCEPTION 'farm weather snapshots require a tenant-scoped farm foreign key';
  END IF;
END
$weather_registry$;
