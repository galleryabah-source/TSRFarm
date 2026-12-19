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
    WHERE table_schema='tsrfarm' AND table_name='published_crop_encyclopedia' AND column_name='sources'
  ) THEN
    RAISE EXCEPTION 'Published encyclopedia view does not expose source citation metadata';
  END IF;
END;
$$;

-- Exercise the published read view and verified citation payload in an isolated transaction.
BEGIN;
INSERT INTO knowledge_sources (
  source_type, title, publisher, canonical_url, trust_tier, status, metadata
) VALUES (
  'government', 'CI verified crop profile source', 'TSRFarm CI',
  'https://example.invalid/ci-verified-crop-profile', 1, 'active',
  '{"test_fixture":true}'::jsonb
);
UPDATE crop_profiles cp
SET content_status='published',
    taxonomic_status='accepted',
    reviewed_at=now(),
    reviewed_by='CI fixture'
FROM crops c
WHERE cp.crop_id=c.id AND c.code='rice';

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT cp.crop_id,ks.id,'species_taxonomy','CI fixture locator',
       'Temporary verified citation fixture for view validation.',true
FROM crop_profiles cp
JOIN crops c ON c.id=cp.crop_id
JOIN knowledge_sources ks ON ks.canonical_url='https://example.invalid/ci-verified-crop-profile'
WHERE c.code='rice';

CREATE TEMP TABLE citation_view_assertion (
  passed boolean NOT NULL CHECK (passed = true)
);
INSERT INTO citation_view_assertion
SELECT EXISTS (
  SELECT 1 FROM published_crop_encyclopedia
  WHERE code='rice' AND jsonb_array_length(sources)=1
    AND sources->0->>'title'='CI verified crop profile source'
);
DROP TABLE citation_view_assertion;

-- Prove the actual API runtime login can read the published view through its
-- isolated owner while direct access to the underlying curation tables fails.
SET LOCAL ROLE app_runtime_ci;
DO $runtime_view_access$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM published_crop_encyclopedia
    WHERE code = 'rice'
      AND jsonb_array_length(sources) = 1
      AND sources->0->>'title' = 'CI verified crop profile source'
  ) THEN
    RAISE EXCEPTION 'Restricted runtime cannot read the published encyclopedia view';
  END IF;

  BEGIN
    PERFORM 1 FROM crop_profiles LIMIT 1;
    RAISE EXCEPTION 'Restricted runtime unexpectedly read crop_profiles directly';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    PERFORM 1 FROM crop_profile_sources LIMIT 1;
    RAISE EXCEPTION 'Restricted runtime unexpectedly read crop_profile_sources directly';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    PERFORM 1 FROM knowledge_sources LIMIT 1;
    RAISE EXCEPTION 'Restricted runtime unexpectedly read knowledge_sources directly';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
END;
$runtime_view_access$;
RESET ROLE;
ROLLBACK;

SELECT
 (SELECT count(*) FROM crop_profiles) AS total_candidate_profiles,
 (SELECT count(DISTINCT source_id) FROM crop_profile_sources) AS linked_sources,
 (SELECT count(*) FROM published_crop_encyclopedia) AS published_profiles,
 'offline_crop_encyclopedia_smoke_passed' AS result;
