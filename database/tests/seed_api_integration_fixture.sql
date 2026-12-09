-- Test-only published crop fixture for the real API/PostgreSQL integration test.
-- Never use this fixture against production data.
BEGIN;

INSERT INTO knowledge_sources (
  source_type, title, publisher, canonical_url, trust_tier, status, metadata
) VALUES (
  'government', 'TSRFarm API integration fixture', 'TSRFarm CI',
  'https://example.invalid/ci-api-crop-source', 1, 'active',
  '{"test_fixture":true,"not_for_production":true}'::jsonb
);

UPDATE crop_profiles cp
SET content_status='published',
    taxonomic_status='accepted',
    reviewed_at=now(),
    reviewed_by='CI integration fixture'
FROM crops c
WHERE cp.crop_id=c.id AND c.code='rice';

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT cp.crop_id,ks.id,'species_taxonomy','CI API integration fixture',
       'Temporary CI-only citation fixture; not an agronomic source.',true
FROM crop_profiles cp
JOIN crops c ON c.id=cp.crop_id
JOIN knowledge_sources ks ON ks.canonical_url='https://example.invalid/ci-api-crop-source'
WHERE c.code='rice';

COMMIT;
