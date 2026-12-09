\set ON_ERROR_STOP on

DO $$
DECLARE
  profile_count integer;
  source_count integer;
  published_count integer;
BEGIN
  SELECT count(*) INTO profile_count FROM crop_profiles;
  SELECT count(DISTINCT source_id) INTO source_count FROM crop_profile_sources;
  SELECT count(*) INTO published_count FROM published_crop_encyclopedia;

  IF profile_count < 18 THEN
    RAISE EXCEPTION 'Expected at least 18 starter crop profiles, found %', profile_count;
  END IF;

  IF source_count < 3 THEN
    RAISE EXCEPTION 'Expected at least 3 registered authoritative source records, found %', source_count;
  END IF;

  IF published_count <> 0 THEN
    RAISE EXCEPTION 'Starter seed must not auto-publish unreviewed profiles; found % published', published_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM crop_profiles
    WHERE search_document @@ plainto_tsquery('simple', 'cabai')
  ) THEN
    RAISE EXCEPTION 'Deterministic full-text search did not find cabai';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM crop_profiles cp
    JOIN crops c ON c.id=cp.crop_id
    WHERE c.code='guava'
      AND 'jambu kristal'=ANY(cp.common_names)
      AND cp.accepted_scientific_name='Psidium guajava L.'
  ) THEN
    RAISE EXCEPTION 'Guava/jambu kristal taxonomy alias mapping is missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM crop_profiles cp
    WHERE cp.content_status='published' AND cp.reviewed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Unreviewed crop profile was published';
  END IF;
END;
$$;

SELECT
  (SELECT count(*) FROM crop_profiles) AS starter_profiles,
  (SELECT count(DISTINCT source_id) FROM crop_profile_sources) AS linked_sources,
  (SELECT count(*) FROM published_crop_encyclopedia) AS published_profiles,
  'offline_crop_encyclopedia_smoke_passed' AS result;
