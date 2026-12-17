-- Smart Tani AI
-- Migration: 0005_offline_crop_encyclopedia
-- The curated crop catalog is first-party application data and does not require AI at runtime.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_sources_canonical_url
  ON knowledge_sources(canonical_url)
  WHERE canonical_url IS NOT NULL;

CREATE TABLE crop_profiles (
  crop_id uuid PRIMARY KEY REFERENCES crops(id) ON DELETE RESTRICT,
  family text,
  genus text,
  accepted_scientific_name text NOT NULL,
  taxonomic_authority text,
  taxonomic_status text NOT NULL DEFAULT 'needs_review'
    CHECK (taxonomic_status IN ('accepted', 'synonym', 'unresolved', 'needs_review')),
  crop_group text NOT NULL CHECK (crop_group IN (
    'cereal', 'pseudocereal', 'legume', 'vegetable', 'fruit', 'root_tuber',
    'oilseed', 'plantation', 'spice', 'medicinal_aromatic', 'ornamental',
    'forage', 'forestry', 'aquatic', 'mushroom', 'other'
  )),
  life_cycle text CHECK (life_cycle IN ('annual', 'biennial', 'perennial', 'variable', 'unknown')),
  growth_habit text,
  common_names text[] NOT NULL DEFAULT ARRAY[]::text[],
  edible_or_useful_parts text[] NOT NULL DEFAULT ARRAY[]::text[],
  use_categories text[] NOT NULL DEFAULT ARRAY[]::text[],
  profile_summary text NOT NULL,
  cultivation_overview text,
  offline_content jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_status text NOT NULL DEFAULT 'draft'
    CHECK (content_status IN ('draft', 'editorial_review', 'agronomy_review', 'published', 'withdrawn')),
  content_version integer NOT NULL DEFAULT 1 CHECK (content_version > 0),
  reviewed_at timestamptz,
  reviewed_by text,
  review_notes text,
  search_document tsvector NOT NULL DEFAULT ''::tsvector,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (content_status <> 'published' OR reviewed_at IS NOT NULL)
);

CREATE FUNCTION refresh_crop_profile_search_document()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_document :=
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW.accepted_scientific_name, '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW.family, '')), 'B') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(array_to_string(NEW.common_names, ' '), '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW.profile_summary, '')), 'C') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW.cultivation_overview, '')), 'D');
  RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_crop_profile_search_document
BEFORE INSERT OR UPDATE OF accepted_scientific_name, family, common_names, profile_summary, cultivation_overview
ON crop_profiles
FOR EACH ROW EXECUTE FUNCTION refresh_crop_profile_search_document();

CREATE INDEX idx_crop_profiles_search ON crop_profiles USING gin(search_document);
CREATE INDEX idx_crop_profiles_group_status ON crop_profiles(crop_group, content_status);
CREATE INDEX idx_crop_profiles_family ON crop_profiles(family);
CREATE INDEX idx_crop_profiles_common_names ON crop_profiles USING gin(common_names);

CREATE TABLE crop_profile_sources (
  crop_id uuid NOT NULL REFERENCES crop_profiles(crop_id) ON DELETE RESTRICT,
  source_id uuid NOT NULL REFERENCES knowledge_sources(id) ON DELETE RESTRICT,
  source_role text NOT NULL CHECK (source_role IN (
    'taxonomy_backbone', 'species_taxonomy', 'cultivation_guide',
    'ecological_reference', 'pest_disease_reference', 'other'
  )),
  locator text,
  evidence_note text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (crop_id, source_id, source_role)
);
CREATE INDEX idx_crop_profile_sources_source ON crop_profile_sources(source_id);

-- Read-only deterministic search endpoint can query this view without embeddings or AI.
CREATE VIEW published_crop_encyclopedia AS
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
  cp.search_document
FROM crops c
JOIN crop_profiles cp ON cp.crop_id = c.id
WHERE c.is_active = true
  AND cp.content_status = 'published'
  AND cp.taxonomic_status IN ('accepted', 'synonym');

COMMIT;
