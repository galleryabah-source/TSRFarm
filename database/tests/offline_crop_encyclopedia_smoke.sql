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

  IF profile_count < 26 THEN
    RAISE EXCEPTION 'Expected at least 26 E1+E2 crop profiles, found %', profile_count;
  END IF;
  IF source_count < 5 THEN
    RAISE EXCEPTION 'Expected at least 5 registered source records, found %', source_count;
  END IF;
  IF published_count <> 0 THEN
    RAISE EXCEPTION 'Starter seeds must not auto-publish unreviewed profiles; found % published', published_count;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crop_profiles WHERE search_document @@ plainto_tsquery('simple','cabai')) THEN
    RAISE EXCEPTION 'Deterministic full-text search did not find cabai';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM crop_profiles WHERE search_document @@ plainto_tsquery('simple','padi')) THEN
    RAISE EXCEPTION 'Deterministic full-text search did not find padi';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crop_profiles cp JOIN crops c ON c.id=cp.crop_id
    WHERE c.code='guava' AND 'jambu kristal'=ANY(cp.common_names)
      AND cp.accepted_scientific_name='Psidium guajava L.'
  ) THEN
    RAISE EXCEPTION 'Guava/jambu kristal taxonomy alias mapping is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM crop_profiles cp JOIN crops c ON c.id=cp.crop_id
    WHERE c.code='rice' AND cp.accepted_scientific_name='Oryza sativa L.'
      AND cp.content_status='editorial_review'
  ) THEN
    RAISE EXCEPTION 'Rice E2 identity profile is missing or has unsafe publication status';
  END IF;
  IF EXISTS (SELECT 1 FROM crop_profiles WHERE content_status='published' AND reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'Unreviewed crop profile was published';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='published_crop_encyclopedia' AND column_name='sources'
  ) THEN
    RAISE EXCEPTION 'Published encyclopedia view does not expose source citation metadata';
  END IF;
END;
$$;

SELECT
 (SELECT count(*) FROM crop_profiles) AS total_candidate_profiles,
 (SELECT count(DISTINCT source_id) FROM crop_profile_sources) AS linked_sources,
 (SELECT count(*) FROM published_crop_encyclopedia) AS published_profiles,
 'offline_crop_encyclopedia_smoke_passed' AS result;
