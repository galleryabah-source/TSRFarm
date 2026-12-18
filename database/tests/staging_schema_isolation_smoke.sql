-- Assert TSRFarm objects stay inside the private application schema.
DO $$
BEGIN
  IF to_regclass('tsrfarm.tenants') IS NULL
    OR to_regclass('tsrfarm.farms') IS NULL
    OR to_regclass('tsrfarm.published_crop_encyclopedia') IS NULL THEN
    RAISE EXCEPTION 'Required TSRFarm objects are missing from tsrfarm schema';
  END IF;

  IF to_regclass('public.tenants') IS NOT NULL
    OR to_regclass('public.farms') IS NOT NULL
    OR to_regclass('public.published_crop_encyclopedia') IS NOT NULL THEN
    RAISE EXCEPTION 'TSRFarm objects leaked into public schema';
  END IF;

  IF NOT has_schema_privilege('app_runtime', 'tsrfarm', 'USAGE')
    OR has_schema_privilege('app_runtime', 'tsrfarm', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime schema privileges are not least-privilege';
  END IF;

  IF has_schema_privilege('anon', 'tsrfarm', 'USAGE')
    OR has_schema_privilege('authenticated', 'tsrfarm', 'USAGE')
    OR has_schema_privilege('service_role', 'tsrfarm', 'USAGE') THEN
    RAISE EXCEPTION 'Supabase Data API roles must not access private schema';
  END IF;
END
$$;
