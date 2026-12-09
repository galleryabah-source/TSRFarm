-- Smart Tani AI
-- Migration: 0006_published_encyclopedia_source_citations
-- Extend the public read model with verified, active source metadata only.

BEGIN;

CREATE OR REPLACE VIEW published_crop_encyclopedia AS
SELECT
  c.id AS crop_id,
  c.code,
  c.name,
  cp.accepted_scientific_name,
  cp.family,
  cp.genus,
  cp.crop_group,
  cp.life_cycle,
  cp.growth_habit,
  cp.common_names,
  cp.edible_or_useful_parts,
  cp.use_categories,
  cp.profile_summary,
  cp.cultivation_overview,
  cp.offline_content,
  cp.content_version,
  cp.reviewed_at,
  cp.search_document,
  COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'title', ks.title,
        'publisher', ks.publisher,
        'url', ks.canonical_url,
        'doi', ks.doi,
        'license_code', ks.license_code,
        'license_url', ks.license_url,
        'source_role', cps.source_role,
        'locator', cps.locator
      )
      ORDER BY ks.trust_tier ASC, ks.title ASC
    )
    FROM crop_profile_sources cps
    JOIN knowledge_sources ks ON ks.id = cps.source_id
    WHERE cps.crop_id = cp.crop_id
      AND cps.verified = true
      AND ks.status = 'active'
  ), '[]'::jsonb) AS sources
FROM crops c
JOIN crop_profiles cp ON cp.crop_id = c.id
WHERE c.is_active = true
  AND cp.content_status = 'published'
  AND cp.taxonomic_status IN ('accepted', 'synonym');

GRANT SELECT ON published_crop_encyclopedia TO app_runtime;

COMMIT;
