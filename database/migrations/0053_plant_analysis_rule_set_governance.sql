-- TSRFARM
-- Migration: 0053_plant_analysis_rule_set_governance
-- Global A3 rule governance foundation. No rules are seeded or activated.
-- Content hashes are produced by the canonical API serializer; reviews bind to
-- the exact hash and submitted content is immutable at the database boundary.

BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_plant_analysis_rule_reader') THEN
    CREATE ROLE app_plant_analysis_rule_reader NOLOGIN;
  END IF;
END;
$role$;

ALTER ROLE app_plant_analysis_rule_reader
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

CREATE TABLE plant_analysis_rule_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_code text NOT NULL UNIQUE
    CHECK (rule_set_code ~ '^[A-Z0-9][A-Z0-9._-]{2,95}$'),
  crop_id uuid NOT NULL REFERENCES crops(id) ON DELETE RESTRICT,
  diagnostic_domain text NOT NULL
    CHECK (diagnostic_domain IN ('pest','disease','disorder')),
  country_code char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  region_code text,
  cultivation_system text,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 180),
  description text,
  created_by_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, crop_id, diagnostic_domain)
);

CREATE UNIQUE INDEX uq_plant_analysis_rule_set_scope
  ON plant_analysis_rule_sets(crop_id,diagnostic_domain,country_code,
    coalesce(region_code,''),coalesce(cultivation_system,''));

CREATE TABLE plant_analysis_rule_set_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id uuid NOT NULL REFERENCES plant_analysis_rule_sets(id) ON DELETE RESTRICT,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','approved','published','withdrawn','superseded')),
  schema_version text NOT NULL CHECK (length(trim(schema_version)) BETWEEN 1 AND 40),
  engine_version text NOT NULL CHECK (length(trim(engine_version)) BETWEEN 1 AND 40),
  rules_document jsonb NOT NULL CHECK (
    jsonb_typeof(rules_document)='object'
    AND CASE WHEN jsonb_typeof(rules_document->'rules')='array'
      THEN jsonb_array_length(rules_document->'rules') > 0 ELSE false END
  ),
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  risk_class text NOT NULL CHECK (risk_class IN ('low','medium','high')),
  effective_from date NOT NULL,
  effective_until date,
  created_by_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  submitted_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  approved_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  published_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  withdrawn_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  superseded_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  superseded_by_revision_id uuid REFERENCES plant_analysis_rule_set_revisions(id) ON DELETE RESTRICT,
  submitted_at timestamptz,
  approved_at timestamptz,
  published_at timestamptz,
  withdrawn_at timestamptz,
  superseded_at timestamptz,
  lifecycle_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_set_id, revision_no),
  UNIQUE (id, rule_set_id),
  CHECK (effective_until IS NULL OR effective_until >= effective_from),
  CHECK ((status='draft' AND submitted_at IS NULL AND approved_at IS NULL AND published_at IS NULL)
    OR status<>'draft'),
  CHECK (status NOT IN ('submitted','approved','published','withdrawn','superseded')
    OR (submitted_at IS NOT NULL AND submitted_by_user_id IS NOT NULL)),
  CHECK (status NOT IN ('approved','published','withdrawn','superseded')
    OR (approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL)),
  CHECK (status NOT IN ('published','withdrawn','superseded')
    OR (published_at IS NOT NULL AND published_by_user_id IS NOT NULL)),
  CHECK (status<>'withdrawn' OR (withdrawn_at IS NOT NULL AND withdrawn_by_user_id IS NOT NULL
    AND length(trim(coalesce(lifecycle_reason,''))) >= 10)),
  CHECK (status<>'superseded' OR (superseded_at IS NOT NULL AND superseded_by_user_id IS NOT NULL
    AND superseded_by_revision_id IS NOT NULL AND length(trim(coalesce(lifecycle_reason,''))) >= 10))
);
CREATE INDEX idx_plant_analysis_rule_revision_status
  ON plant_analysis_rule_set_revisions(rule_set_id,status,effective_from,effective_until);

CREATE TABLE plant_analysis_rule_revision_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL,
  rule_set_id uuid NOT NULL,
  rule_code text NOT NULL CHECK (length(trim(rule_code)) BETWEEN 2 AND 96),
  knowledge_claim_id uuid NOT NULL,
  knowledge_revision_id uuid NOT NULL,
  relationship text NOT NULL CHECK (relationship IN ('supports','contradicts','contextualizes')),
  rationale text NOT NULL CHECK (length(trim(rationale)) BETWEEN 10 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (revision_id,rule_set_id)
    REFERENCES plant_analysis_rule_set_revisions(id,rule_set_id) ON DELETE RESTRICT,
  FOREIGN KEY (knowledge_revision_id,knowledge_claim_id)
    REFERENCES knowledge_revision_claims(revision_id,claim_id) ON DELETE RESTRICT,
  UNIQUE (revision_id,rule_code,knowledge_claim_id,knowledge_revision_id,relationship)
);
CREATE INDEX idx_plant_analysis_rule_sources_revision
  ON plant_analysis_rule_revision_sources(revision_id,rule_code);

CREATE TABLE plant_analysis_rule_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES plant_analysis_rule_set_revisions(id) ON DELETE RESTRICT,
  reviewer_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  reviewer_role text NOT NULL CHECK (reviewer_role IN ('agronomist','product_owner','security')),
  review_level smallint NOT NULL CHECK (review_level BETWEEN 1 AND 4),
  decision text NOT NULL CHECK (decision IN ('approved','changes_requested','rejected')),
  reviewed_content_sha256 char(64) NOT NULL CHECK (reviewed_content_sha256 ~ '^[0-9a-f]{64}$'),
  rationale text NOT NULL CHECK (length(trim(rationale)) BETWEEN 10 AND 4000),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (revision_id,reviewer_user_id,reviewer_role,reviewed_content_sha256,reviewed_at)
);
CREATE INDEX idx_plant_analysis_rule_reviews_revision
  ON plant_analysis_rule_reviews(revision_id,reviewer_role,reviewed_at DESC);

CREATE TABLE plant_analysis_rule_fixtures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES plant_analysis_rule_set_revisions(id) ON DELETE RESTRICT,
  fixture_code text NOT NULL CHECK (length(trim(fixture_code)) BETWEEN 2 AND 96),
  fixture_kind text NOT NULL CHECK (fixture_kind IN ('synthetic','expert_reviewed')),
  input_document jsonb NOT NULL CHECK (jsonb_typeof(input_document)='object'),
  expected_output jsonb NOT NULL CHECK (jsonb_typeof(expected_output)='object'),
  expected_output_sha256 char(64) NOT NULL CHECK (expected_output_sha256 ~ '^[0-9a-f]{64}$'),
  validated_content_sha256 char(64) CHECK (
    validated_content_sha256 IS NULL OR validated_content_sha256 ~ '^[0-9a-f]{64}$'
  ),
  validation_status text NOT NULL DEFAULT 'pending'
    CHECK (validation_status IN ('pending','passed','failed')),
  validated_by_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  validated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (revision_id,fixture_code),
  CHECK ((validation_status='passed' AND validated_content_sha256 IS NOT NULL
    AND validated_by_user_id IS NOT NULL AND validated_at IS NOT NULL)
    OR validation_status<>'passed')
);
CREATE INDEX idx_plant_analysis_rule_fixtures_revision
  ON plant_analysis_rule_fixtures(revision_id,validation_status,fixture_kind);

CREATE TABLE plant_analysis_rule_lifecycle_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  revision_id uuid NOT NULL REFERENCES plant_analysis_rule_set_revisions(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('submitted','approved','published','withdrawn','superseded')),
  actor_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  reason text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_plant_analysis_rule_lifecycle_revision
  ON plant_analysis_rule_lifecycle_events(revision_id,occurred_at DESC);

CREATE FUNCTION guard_plant_analysis_rule_set_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS (SELECT 1 FROM tsrfarm.plant_analysis_rule_set_revisions r WHERE r.rule_set_id=OLD.id) THEN
      RAISE EXCEPTION 'rule-set identity cannot be deleted after revisions exist' USING ERRCODE='55000';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.rule_set_code,NEW.crop_id,NEW.diagnostic_domain,NEW.country_code,
      NEW.region_code,NEW.cultivation_system)
     IS DISTINCT FROM
     (OLD.rule_set_code,OLD.crop_id,OLD.diagnostic_domain,OLD.country_code,
      OLD.region_code,OLD.cultivation_system)
     AND EXISTS (SELECT 1 FROM tsrfarm.plant_analysis_rule_set_revisions r WHERE r.rule_set_id=OLD.id) THEN
    RAISE EXCEPTION 'rule-set identity and applicability scope are immutable after revisions exist'
      USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER plant_analysis_rule_set_identity_guard
  BEFORE UPDATE OR DELETE ON plant_analysis_rule_sets
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_rule_set_identity();

CREATE FUNCTION guard_plant_analysis_rule_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  parent_rule_set tsrfarm.plant_analysis_rule_sets%ROWTYPE;
  missing_source_count integer;
  invalid_source_count integer;
  latest_agronomist_level integer;
  agronomist_user_id uuid;
  product_owner_user_id uuid;
  has_product_owner boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'draft' THEN
      RAISE EXCEPTION 'rule-set revisions must begin as draft' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP='DELETE' THEN
    IF OLD.status<>'draft' THEN
      RAISE EXCEPTION 'submitted or reviewed rule-set revisions are immutable and cannot be deleted'
        USING ERRCODE='55000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status<>'draft' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'non-draft rule-set revisions are immutable except for an approved lifecycle transition'
      USING ERRCODE='55000';
  END IF;

  IF OLD.status<>'draft' AND (
    NEW.rule_set_id IS DISTINCT FROM OLD.rule_set_id
    OR NEW.revision_no IS DISTINCT FROM OLD.revision_no
    OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.engine_version IS DISTINCT FROM OLD.engine_version
    OR NEW.rules_document IS DISTINCT FROM OLD.rules_document
    OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
    OR NEW.risk_class IS DISTINCT FROM OLD.risk_class
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.effective_until IS DISTINCT FROM OLD.effective_until
    OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
  ) THEN
    RAISE EXCEPTION 'submitted rule-set revision content and scope are immutable; create a new revision'
      USING ERRCODE='55000';
  END IF;

  IF OLD.status='submitted' AND NEW.status='approved' AND (
    NEW.submitted_by_user_id IS DISTINCT FROM OLD.submitted_by_user_id
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
  ) THEN
    RAISE EXCEPTION 'submission metadata is immutable after submission' USING ERRCODE='55000';
  END IF;
  IF OLD.status='approved' AND NEW.status='published' AND (
    NEW.submitted_by_user_id IS DISTINCT FROM OLD.submitted_by_user_id
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    OR NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id
    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
  ) THEN
    RAISE EXCEPTION 'submission and approval metadata are immutable after approval' USING ERRCODE='55000';
  END IF;
  IF OLD.status='published' AND NEW.status IN ('withdrawn','superseded') AND (
    NEW.submitted_by_user_id IS DISTINCT FROM OLD.submitted_by_user_id
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    OR NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id
    OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
    OR NEW.published_by_user_id IS DISTINCT FROM OLD.published_by_user_id
    OR NEW.published_at IS DISTINCT FROM OLD.published_at
  ) THEN
    RAISE EXCEPTION 'published revision metadata is immutable' USING ERRCODE='55000';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status='draft' AND NEW.status='submitted')
    OR (OLD.status='submitted' AND NEW.status='approved')
    OR (OLD.status='approved' AND NEW.status='published')
    OR (OLD.status='published' AND NEW.status IN ('withdrawn','superseded'))
  ) THEN
    RAISE EXCEPTION 'invalid rule-set revision lifecycle transition: % -> %',OLD.status,NEW.status
      USING ERRCODE='23514';
  END IF;

  IF OLD.status='draft' AND NEW.status='submitted' THEN
    IF NEW.submitted_by_user_id IS NULL THEN
      RAISE EXCEPTION 'submission actor is required' USING ERRCODE='23514';
    END IF;
    NEW.submitted_at := coalesce(NEW.submitted_at,now());
    IF jsonb_typeof(NEW.rules_document->'rules') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'submitted rule set must contain a rules array' USING ERRCODE='23514';
    END IF;
    IF jsonb_array_length(NEW.rules_document->'rules')=0 THEN
      RAISE EXCEPTION 'submitted rule set must contain at least one rule' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.rules_document->'rules') rule
      WHERE jsonb_typeof(rule)<>'object'
        OR nullif(trim(rule->>'ruleCode'),'') IS NULL
        OR (CASE WHEN jsonb_typeof(rule->'requiredConditions')='array'
          THEN jsonb_array_length(rule->'requiredConditions')=0 ELSE true END)
        OR (CASE WHEN jsonb_typeof(rule->'sourceClaimIds')='array'
          THEN jsonb_array_length(rule->'sourceClaimIds')=0 ELSE true END)
    ) THEN
      RAISE EXCEPTION 'each submitted rule requires a unique ruleCode and non-empty requiredConditions'
        USING ERRCODE='23514';
    END IF;
    IF (
      SELECT count(*) FROM jsonb_array_elements(NEW.rules_document->'rules')
    ) <> (
      SELECT count(DISTINCT rule->>'ruleCode')
      FROM jsonb_array_elements(NEW.rules_document->'rules') rule
    ) THEN
      RAISE EXCEPTION 'ruleCode values must be unique within a revision' USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.rules_document->'rules') rule
      WHERE NOT EXISTS (
        SELECT 1 FROM tsrfarm.plant_analysis_rule_revision_sources source
        WHERE source.revision_id=NEW.id AND source.rule_code=rule->>'ruleCode'
      )
    ) THEN
      RAISE EXCEPTION 'every rule must have at least one exact A2 source reference before submission'
        USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(NEW.rules_document->'rules') rule
      CROSS JOIN LATERAL jsonb_array_elements_text(rule->'sourceClaimIds') source_claim_id
      WHERE NOT EXISTS (
        SELECT 1 FROM tsrfarm.plant_analysis_rule_revision_sources source
        WHERE source.revision_id=NEW.id
          AND source.rule_code=rule->>'ruleCode'
          AND source.knowledge_claim_id::text=source_claim_id
      )
    ) THEN
      RAISE EXCEPTION 'every sourceClaimId in the rule document must have an exact relational A2 revision reference'
        USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM tsrfarm.plant_analysis_rule_revision_sources source
      WHERE source.revision_id=NEW.id
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(NEW.rules_document->'rules') rule
          WHERE rule->>'ruleCode'=source.rule_code
            AND rule->'sourceClaimIds' ? source.knowledge_claim_id::text
        )
    ) THEN
      RAISE EXCEPTION 'relational A2 source reference is absent from the rule document sourceClaimIds'
        USING ERRCODE='23514';
    END IF;
  END IF;

  IF OLD.status='submitted' AND NEW.status='approved' THEN
    IF NEW.approved_by_user_id IS NULL THEN
      RAISE EXCEPTION 'approval actor is required' USING ERRCODE='23514';
    END IF;
    SELECT reviewer_user_id,review_level
      INTO agronomist_user_id,latest_agronomist_level
    FROM (
      SELECT DISTINCT ON (reviewer_user_id) reviewer_user_id,review_level,decision
      FROM tsrfarm.plant_analysis_rule_reviews
      WHERE revision_id=NEW.id AND reviewer_role='agronomist'
        AND reviewed_content_sha256=NEW.content_sha256
      ORDER BY reviewer_user_id,reviewed_at DESC,id DESC
    ) latest
    WHERE decision='approved'
    ORDER BY review_level DESC,reviewer_user_id
    LIMIT 1;
    SELECT reviewer_user_id INTO product_owner_user_id
    FROM (
      SELECT DISTINCT ON (reviewer_user_id) reviewer_user_id,decision
      FROM tsrfarm.plant_analysis_rule_reviews
      WHERE revision_id=NEW.id AND reviewer_role='product_owner'
        AND reviewed_content_sha256=NEW.content_sha256
      ORDER BY reviewer_user_id,reviewed_at DESC,id DESC
    ) latest
    WHERE decision='approved'
    ORDER BY reviewer_user_id
    LIMIT 1;
    has_product_owner := product_owner_user_id IS NOT NULL;
    IF (NEW.risk_class='high' AND coalesce(latest_agronomist_level,0)<4)
       OR (NEW.risk_class<>'high' AND coalesce(latest_agronomist_level,0)<3)
       OR NOT has_product_owner
       OR NEW.approved_by_user_id IS DISTINCT FROM product_owner_user_id
       OR product_owner_user_id=NEW.created_by_user_id
       OR agronomist_user_id=product_owner_user_id THEN
      RAISE EXCEPTION 'revision requires approved agronomist review (R3/R4) and product-owner review bound to the exact content hash'
        USING ERRCODE='23514';
    END IF;
    NEW.approved_at := coalesce(NEW.approved_at,now());
  END IF;

  IF OLD.status='approved' AND NEW.status='published' THEN
    IF NEW.published_by_user_id IS NULL THEN
      RAISE EXCEPTION 'publisher actor is required' USING ERRCODE='23514';
    END IF;
    SELECT * INTO parent_rule_set
    FROM tsrfarm.plant_analysis_rule_sets
    WHERE id=NEW.rule_set_id
    FOR UPDATE;

    SELECT count(*) INTO missing_source_count
    FROM jsonb_array_elements(NEW.rules_document->'rules') rule
    WHERE NOT EXISTS (
      SELECT 1
      FROM tsrfarm.plant_analysis_rule_revision_sources source
      JOIN tsrfarm.approved_plant_health_evidence approved
        ON approved.claim_id=source.knowledge_claim_id
       AND approved.revision_id=source.knowledge_revision_id
      WHERE source.revision_id=NEW.id
        AND source.rule_code=rule->>'ruleCode'
        AND source.relationship='supports'
        AND approved.crop_id=parent_rule_set.crop_id
        AND approved.domain=parent_rule_set.diagnostic_domain
        AND approved.country_code=parent_rule_set.country_code
        AND (parent_rule_set.region_code IS NULL OR approved.region_code IS NULL
          OR approved.region_code=parent_rule_set.region_code)
        AND (parent_rule_set.cultivation_system IS NULL
          OR approved.cultivation_system IS NULL
          OR approved.cultivation_system=parent_rule_set.cultivation_system)
        AND (approved.claim_valid_from IS NULL OR approved.claim_valid_from<=NEW.effective_from)
        AND (approved.effective_from IS NULL OR approved.effective_from<=NEW.effective_from)
        AND (approved.claim_valid_until IS NULL OR
          (NEW.effective_until IS NOT NULL AND approved.claim_valid_until>=NEW.effective_until))
        AND (approved.effective_until IS NULL OR
          (NEW.effective_until IS NOT NULL AND approved.effective_until>=NEW.effective_until))
    );
    IF missing_source_count>0 THEN
      RAISE EXCEPTION 'publication blocked: % rule(s) lack currently eligible A2 evidence',missing_source_count
        USING ERRCODE='23514';
    END IF;

    SELECT count(*) INTO invalid_source_count
    FROM tsrfarm.plant_analysis_rule_revision_sources source
    WHERE source.revision_id=NEW.id
      AND NOT EXISTS (
        SELECT 1 FROM tsrfarm.approved_plant_health_evidence approved
        WHERE approved.claim_id=source.knowledge_claim_id
          AND approved.revision_id=source.knowledge_revision_id
          AND approved.crop_id=parent_rule_set.crop_id
          AND approved.domain=parent_rule_set.diagnostic_domain
          AND approved.country_code=parent_rule_set.country_code
          AND (parent_rule_set.region_code IS NULL OR approved.region_code IS NULL
            OR approved.region_code=parent_rule_set.region_code)
          AND (parent_rule_set.cultivation_system IS NULL
            OR approved.cultivation_system IS NULL
            OR approved.cultivation_system=parent_rule_set.cultivation_system)
          AND (approved.claim_valid_from IS NULL OR approved.claim_valid_from<=NEW.effective_from)
          AND (approved.effective_from IS NULL OR approved.effective_from<=NEW.effective_from)
          AND (approved.claim_valid_until IS NULL OR
            (NEW.effective_until IS NOT NULL AND approved.claim_valid_until>=NEW.effective_until))
          AND (approved.effective_until IS NULL OR
            (NEW.effective_until IS NOT NULL AND approved.effective_until>=NEW.effective_until))
      );
    IF invalid_source_count>0 THEN
      RAISE EXCEPTION 'publication blocked: one or more exact A2 source revisions are no longer eligible'
        USING ERRCODE='23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM tsrfarm.plant_analysis_rule_fixtures fixture
      WHERE fixture.revision_id=NEW.id
        AND fixture.fixture_kind='expert_reviewed'
        AND fixture.validation_status='passed'
        AND fixture.validated_content_sha256=NEW.content_sha256
        AND fixture.validated_by_user_id<>NEW.created_by_user_id
        AND EXISTS (
          SELECT 1 FROM (
            SELECT DISTINCT ON (reviewer_user_id) reviewer_user_id,review_level,decision
            FROM tsrfarm.plant_analysis_rule_reviews
            WHERE revision_id=NEW.id AND reviewer_role='agronomist'
              AND reviewed_content_sha256=NEW.content_sha256
            ORDER BY reviewer_user_id,reviewed_at DESC,id DESC
          ) latest_fixture_reviewer
          WHERE latest_fixture_reviewer.reviewer_user_id=fixture.validated_by_user_id
            AND latest_fixture_reviewer.decision='approved'
            AND latest_fixture_reviewer.review_level>=3
        )
    ) THEN
      RAISE EXCEPTION 'publication requires at least one passed expert-reviewed fixture bound to the exact content hash'
        USING ERRCODE='23514';
    END IF;

    IF EXISTS (
      SELECT 1 FROM tsrfarm.plant_analysis_rule_set_revisions other
      WHERE other.rule_set_id=NEW.rule_set_id
        AND other.id<>NEW.id
        AND other.status='published'
        AND daterange(other.effective_from,other.effective_until,'[]')
            && daterange(NEW.effective_from,NEW.effective_until,'[]')
    ) THEN
      RAISE EXCEPTION 'publication blocked: another published revision has an overlapping effective interval'
        USING ERRCODE='23514';
    END IF;
    NEW.published_at := coalesce(NEW.published_at,now());
  END IF;

  IF OLD.status='published' AND NEW.status='withdrawn' THEN
    IF NEW.withdrawn_by_user_id IS NULL OR length(trim(coalesce(NEW.lifecycle_reason,'')))<10 THEN
      RAISE EXCEPTION 'withdrawal actor and reason are required' USING ERRCODE='23514';
    END IF;
    NEW.withdrawn_at := coalesce(NEW.withdrawn_at,now());
  END IF;

  IF OLD.status='published' AND NEW.status='superseded' THEN
    IF NEW.superseded_by_revision_id IS NULL OR NEW.superseded_by_revision_id=NEW.id
       OR NEW.superseded_by_user_id IS NULL
       OR length(trim(coalesce(NEW.lifecycle_reason,'')))<10 THEN
      RAISE EXCEPTION 'superseding revision and reason are required' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM tsrfarm.plant_analysis_rule_set_revisions replacement
      WHERE replacement.id=NEW.superseded_by_revision_id
        AND replacement.rule_set_id=NEW.rule_set_id
        AND replacement.status IN ('approved','published')
    ) THEN
      RAISE EXCEPTION 'replacement revision must belong to the same rule set and be approved or published'
        USING ERRCODE='23514';
    END IF;
    NEW.superseded_at := coalesce(NEW.superseded_at,now());
  END IF;

  RETURN NEW;
END;
$$;
CREATE TRIGGER plant_analysis_rule_revision_guard
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_rule_set_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_rule_revision();

CREATE FUNCTION guard_plant_analysis_rule_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  revision_record tsrfarm.plant_analysis_rule_set_revisions%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'rule review decisions are append-only' USING ERRCODE='55000';
  END IF;
  SELECT * INTO revision_record
  FROM tsrfarm.plant_analysis_rule_set_revisions
  WHERE id=NEW.revision_id;
  IF revision_record.status<>'submitted'
     OR revision_record.content_sha256<>NEW.reviewed_content_sha256
     OR revision_record.created_by_user_id=NEW.reviewer_user_id THEN
    RAISE EXCEPTION 'review must target the submitted exact revision hash and cannot be authored by the revision author'
      USING ERRCODE='23514';
  END IF;
  IF NEW.reviewer_role='agronomist' AND NEW.review_level<3 THEN
    RAISE EXCEPTION 'agronomy review requires level R3 or higher' USING ERRCODE='23514';
  END IF;
  IF NEW.reviewer_role='product_owner' AND NEW.review_level<3 THEN
    RAISE EXCEPTION 'product-owner review requires level R3 or higher' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER plant_analysis_rule_review_append_only
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_rule_reviews
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_rule_review();

CREATE FUNCTION guard_plant_analysis_rule_child_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  target_revision_id uuid;
  target_status text;
BEGIN
  target_revision_id := CASE WHEN TG_OP='DELETE' THEN OLD.revision_id ELSE NEW.revision_id END;
  SELECT status INTO target_status
  FROM tsrfarm.plant_analysis_rule_set_revisions
  WHERE id=target_revision_id;
  IF target_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'source references and fixtures are immutable after rule-set submission'
      USING ERRCODE='55000';
  END IF;
  IF TG_OP='UPDATE' THEN
    SELECT status INTO target_status
    FROM tsrfarm.plant_analysis_rule_set_revisions
    WHERE id=OLD.revision_id;
    IF target_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'cannot move source references or fixtures out of a submitted revision'
        USING ERRCODE='55000';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER plant_analysis_rule_sources_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_rule_revision_sources
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_rule_child_mutation();
CREATE TRIGGER plant_analysis_rule_fixtures_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON plant_analysis_rule_fixtures
  FOR EACH ROW EXECUTE FUNCTION guard_plant_analysis_rule_child_mutation();

CREATE FUNCTION prevent_plant_analysis_rule_lifecycle_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $lifecycle_guard$
BEGIN
  RAISE EXCEPTION 'plant-analysis rule lifecycle events are append-only'
    USING ERRCODE='55000';
END;
$lifecycle_guard$;
CREATE TRIGGER plant_analysis_rule_lifecycle_events_append_only
  BEFORE UPDATE OR DELETE ON plant_analysis_rule_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION prevent_plant_analysis_rule_lifecycle_event_mutation();

CREATE FUNCTION record_plant_analysis_rule_lifecycle_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  action_name text;
  actor_id uuid;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  action_name := NEW.status;
  actor_id := CASE NEW.status
    WHEN 'submitted' THEN NEW.submitted_by_user_id
    WHEN 'approved' THEN NEW.approved_by_user_id
    WHEN 'published' THEN NEW.published_by_user_id
    WHEN 'withdrawn' THEN NEW.withdrawn_by_user_id
    WHEN 'superseded' THEN NEW.superseded_by_user_id
    ELSE NULL END;
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'lifecycle event actor is required' USING ERRCODE='23514';
  END IF;
  INSERT INTO tsrfarm.plant_analysis_rule_lifecycle_events
    (revision_id,action,actor_user_id,content_sha256,reason)
  VALUES (NEW.id,action_name,actor_id,NEW.content_sha256,NEW.lifecycle_reason);
  INSERT INTO tsrfarm.maintenance_audit_events
    (actor_type,actor_id,action,target_type,target_id,after_state)
  VALUES ('human',actor_id::text,'plant_analysis_rule_revision_'||action_name,
    'plant_analysis_rule_set_revision',NEW.id::text,
    jsonb_build_object('status',NEW.status,'contentSha256',NEW.content_sha256,
      'ruleSetId',NEW.rule_set_id,'revisionNo',NEW.revision_no));
  RETURN NEW;
END;
$$;
CREATE TRIGGER plant_analysis_rule_lifecycle_audit
  AFTER UPDATE OF status ON plant_analysis_rule_set_revisions
  FOR EACH ROW EXECUTE FUNCTION record_plant_analysis_rule_lifecycle_event();

-- The reader role owns only the security-barrier projection and has read access
-- to the exact governance tables plus the approved A2 source projection.
GRANT SELECT ON plant_analysis_rule_sets,plant_analysis_rule_set_revisions,
  plant_analysis_rule_revision_sources,plant_analysis_rule_fixtures,
  approved_plant_health_evidence
TO app_plant_analysis_rule_reader;

CREATE VIEW published_plant_analysis_rule_sets AS
WITH source_manifest AS (
  SELECT source.revision_id,
    jsonb_agg(jsonb_build_object(
      'ruleCode',source.rule_code,
      'claimId',source.knowledge_claim_id,
      'knowledgeRevisionId',source.knowledge_revision_id,
      'relationship',source.relationship,
      'rationale',source.rationale,
      'cropVarietyId',approved.crop_variety_id,
      'growthStageId',approved.growth_stage_id,
      'countryCode',approved.country_code,
      'regionCode',approved.region_code,
      'cultivationSystem',approved.cultivation_system,
      'claimApplicability',approved.claim_applicability,
      'revisionApplicability',approved.revision_applicability,
      'claimValidFrom',approved.claim_valid_from,
      'claimValidUntil',approved.claim_valid_until,
      'effectiveFrom',approved.effective_from,
      'effectiveUntil',approved.effective_until,
      'citations',approved.citations
    ) ORDER BY source.rule_code,source.knowledge_claim_id,source.knowledge_revision_id) AS sources
  FROM plant_analysis_rule_revision_sources source
  JOIN approved_plant_health_evidence approved
    ON approved.claim_id=source.knowledge_claim_id
   AND approved.revision_id=source.knowledge_revision_id
  GROUP BY source.revision_id
)
SELECT
  rule_set.id AS rule_set_id,
  rule_set.rule_set_code,
  rule_set.crop_id,
  rule_set.diagnostic_domain,
  rule_set.country_code,
  rule_set.region_code,
  rule_set.cultivation_system,
  rule_set.title,
  revision.id AS revision_id,
  revision.revision_no,
  revision.schema_version,
  revision.engine_version,
  revision.rules_document,
  revision.content_sha256,
  revision.risk_class,
  revision.effective_from,
  revision.effective_until,
  revision.published_at,
  coalesce(source_manifest.sources,'[]'::jsonb) AS source_manifest
FROM plant_analysis_rule_sets rule_set
JOIN plant_analysis_rule_set_revisions revision ON revision.rule_set_id=rule_set.id
LEFT JOIN source_manifest ON source_manifest.revision_id=revision.id
WHERE revision.status='published';

GRANT CREATE ON SCHEMA tsrfarm TO app_plant_analysis_rule_reader;
ALTER VIEW published_plant_analysis_rule_sets
  SET (security_barrier=true,security_invoker=false);
ALTER VIEW published_plant_analysis_rule_sets OWNER TO app_plant_analysis_rule_reader;
REVOKE CREATE ON SCHEMA tsrfarm FROM app_plant_analysis_rule_reader;

REVOKE ALL ON plant_analysis_rule_sets,plant_analysis_rule_set_revisions,
  plant_analysis_rule_revision_sources,plant_analysis_rule_reviews,
  plant_analysis_rule_fixtures,plant_analysis_rule_lifecycle_events
FROM PUBLIC,anon,authenticated,app_runtime,service_role;
GRANT USAGE ON SCHEMA tsrfarm TO app_plant_analysis_rule_reader;
REVOKE ALL ON FUNCTION prevent_plant_analysis_rule_lifecycle_event_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_rule_set_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_rule_revision() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_rule_review() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_plant_analysis_rule_child_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION record_plant_analysis_rule_lifecycle_event() FROM PUBLIC;
GRANT SELECT ON published_plant_analysis_rule_sets TO app_runtime;

COMMIT;
