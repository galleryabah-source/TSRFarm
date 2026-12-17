-- Smart Tani AI
-- Migration: 0002_agricultural_knowledge_foundation
-- PostgreSQL 16+. Global curated knowledge is platform-managed, not tenant-owned.
-- Imports remain quarantined until editorial/agronomy/regulatory review permits publication.

BEGIN;

SET LOCAL search_path TO tsrfarm, pg_catalog;

CREATE TABLE knowledge_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type text NOT NULL CHECK (source_type IN (
    'journal', 'research_institute', 'government', 'university',
    'international_organization', 'extension', 'book', 'technical_publisher',
    'field_trial', 'expert_submission', 'community_lead', 'other'
  )),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 500),
  publisher text,
  canonical_url text,
  doi text,
  license_code text,
  license_url text,
  access_terms text,
  publication_date date,
  first_retrieved_at timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz,
  trust_tier smallint NOT NULL DEFAULT 5 CHECK (trust_tier BETWEEN 1 AND 7),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'restricted', 'withdrawn', 'unavailable')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (canonical_url IS NOT NULL OR doi IS NOT NULL)
);
CREATE UNIQUE INDEX uq_knowledge_sources_doi ON knowledge_sources(doi) WHERE doi IS NOT NULL;
CREATE INDEX idx_knowledge_sources_status_tier ON knowledge_sources(status, trust_tier);

CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES knowledge_sources(id) ON DELETE RESTRICT,
  external_identifier text,
  document_type text NOT NULL CHECK (document_type IN (
    'research_article', 'systematic_review', 'manual', 'technical_guide',
    'regulation', 'product_label', 'dataset', 'field_report', 'book_chapter', 'other'
  )),
  title text NOT NULL,
  language_code text NOT NULL DEFAULT 'und',
  publication_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, external_identifier)
);
CREATE INDEX idx_knowledge_documents_source ON knowledge_documents(source_id);

CREATE TABLE knowledge_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE RESTRICT,
  version_label text,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  published_at date,
  content_uri text,
  parser_version text,
  extraction_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage_permission text NOT NULL DEFAULT 'metadata_only'
    CHECK (usage_permission IN ('metadata_only', 'derived_facts', 'licensed_excerpt', 'licensed_fulltext')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, content_sha256),
  UNIQUE (id, document_id)
);
CREATE INDEX idx_knowledge_document_versions_retrieved ON knowledge_document_versions(document_id, retrieved_at DESC);

CREATE TABLE knowledge_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic_code text NOT NULL UNIQUE CHECK (topic_code ~ '^[a-z0-9][a-z0-9._-]{1,95}$'),
  title text NOT NULL,
  domain text NOT NULL CHECK (domain IN (
    'taxonomy', 'variety', 'growth', 'climate', 'soil', 'water', 'cultivation',
    'nutrition', 'irrigation', 'pest', 'disease', 'disorder', 'treatment',
    'harvest', 'postharvest', 'safety', 'regulation', 'economics', 'other'
  )),
  description text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic_id uuid NOT NULL REFERENCES knowledge_topics(id) ON DELETE RESTRICT,
  crop_id uuid REFERENCES crops(id) ON DELETE RESTRICT,
  crop_variety_id uuid,
  growth_stage_id uuid,
  claim_type text NOT NULL CHECK (claim_type IN (
    'descriptive', 'range', 'recommendation', 'diagnostic', 'regulatory', 'safety', 'economic'
  )),
  statement text NOT NULL CHECK (length(trim(statement)) >= 10),
  value_numeric numeric(20,8),
  range_min numeric(20,8),
  range_max numeric(20,8),
  value_text text,
  unit_code text,
  country_code char(2),
  region_code text,
  cultivation_system text,
  soil_context text,
  climate_context text,
  applicability jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_class text NOT NULL CHECK (evidence_class IN (
    'peer_reviewed', 'systematic_review', 'official_guidance', 'regulatory',
    'institutional', 'field_trial', 'expert_observation', 'community_report', 'model_hypothesis'
  )),
  risk_class text NOT NULL DEFAULT 'low' CHECK (risk_class IN ('low', 'medium', 'high')),
  workflow_status text NOT NULL DEFAULT 'candidate'
    CHECK (workflow_status IN ('candidate', 'editorial_review', 'agronomy_review', 'approved', 'rejected', 'withdrawn')),
  confidence numeric(4,3) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  valid_from date,
  valid_until date,
  created_by uuid REFERENCES app_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (range_min IS NULL OR range_max IS NULL OR range_min <= range_max),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until >= valid_from),
  CHECK (crop_variety_id IS NULL OR crop_id IS NOT NULL),
  CHECK (
    (claim_type = 'range' AND (range_min IS NOT NULL OR range_max IS NOT NULL))
    OR claim_type <> 'range'
  ),
  FOREIGN KEY (crop_variety_id, crop_id)
    REFERENCES crop_varieties(id, crop_id) ON DELETE RESTRICT,
  FOREIGN KEY (growth_stage_id, crop_id)
    REFERENCES growth_stages(id, crop_id) ON DELETE RESTRICT
);
CREATE INDEX idx_knowledge_claims_topic_status ON knowledge_claims(topic_id, workflow_status);
CREATE INDEX idx_knowledge_claims_crop_stage ON knowledge_claims(crop_id, growth_stage_id);
CREATE INDEX idx_knowledge_claims_risk_status ON knowledge_claims(risk_class, workflow_status);

CREATE TABLE knowledge_claim_sources (
  claim_id uuid NOT NULL REFERENCES knowledge_claims(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES knowledge_document_versions(id) ON DELETE RESTRICT,
  locator text NOT NULL,
  supporting_excerpt_sha256 char(64),
  relationship text NOT NULL DEFAULT 'supports'
    CHECK (relationship IN ('supports', 'contradicts', 'contextualizes')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (claim_id, document_version_id, locator)
);

CREATE TABLE knowledge_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic_id uuid NOT NULL REFERENCES knowledge_topics(id) ON DELETE RESTRICT,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'superseded', 'withdrawn')),
  required_review_level text NOT NULL DEFAULT 'R2'
    CHECK (required_review_level IN ('R1', 'R2', 'R3', 'R4')),
  summary text NOT NULL,
  applicability jsonb NOT NULL DEFAULT '{}'::jsonb,
  effective_from date,
  effective_until date,
  supersedes_revision_id uuid REFERENCES knowledge_revisions(id) ON DELETE RESTRICT,
  created_by uuid REFERENCES app_users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  published_at timestamptz,
  withdrawn_at timestamptz,
  withdrawal_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (topic_id, revision_no),
  UNIQUE (id, topic_id),
  CHECK (effective_until IS NULL OR effective_from IS NULL OR effective_until >= effective_from),
  CHECK (
    (status IN ('approved', 'published', 'superseded') AND approved_at IS NOT NULL AND approved_by IS NOT NULL)
    OR status IN ('draft', 'in_review', 'withdrawn')
  ),
  CHECK (status <> 'published' OR published_at IS NOT NULL),
  CHECK (status <> 'withdrawn' OR (withdrawn_at IS NOT NULL AND withdrawal_reason IS NOT NULL))
);
CREATE INDEX idx_knowledge_revisions_topic_status ON knowledge_revisions(topic_id, status, revision_no DESC);

CREATE TABLE knowledge_revision_claims (
  revision_id uuid NOT NULL REFERENCES knowledge_revisions(id) ON DELETE RESTRICT,
  claim_id uuid NOT NULL REFERENCES knowledge_claims(id) ON DELETE RESTRICT,
  display_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (revision_id, claim_id)
);

CREATE TABLE knowledge_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type text NOT NULL CHECK (target_type IN ('claim', 'revision', 'source')),
  target_id uuid NOT NULL,
  review_level text NOT NULL CHECK (review_level IN ('R1', 'R2', 'R3', 'R4')),
  decision text NOT NULL CHECK (decision IN ('approved', 'changes_requested', 'rejected', 'withdrawn')),
  reviewer_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  reviewer_name text,
  rationale text NOT NULL CHECK (length(trim(rationale)) >= 10),
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reviewer_user_id IS NOT NULL OR reviewer_name IS NOT NULL)
);
CREATE INDEX idx_knowledge_reviews_target ON knowledge_reviews(target_type, target_id, reviewed_at DESC);

CREATE TABLE knowledge_ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid REFERENCES knowledge_sources(id) ON DELETE RESTRICT,
  document_version_id uuid REFERENCES knowledge_document_versions(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
  pipeline_version text NOT NULL,
  model_provider text,
  model_name text,
  prompt_version text,
  started_at timestamptz,
  completed_at timestamptz,
  input_count integer NOT NULL DEFAULT 0 CHECK (input_count >= 0),
  output_count integer NOT NULL DEFAULT 0 CHECK (output_count >= 0),
  error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  result_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at)
);
CREATE INDEX idx_knowledge_ingestion_status_created ON knowledge_ingestion_runs(status, created_at DESC);

-- Search chunks are derived data. Only approved/published material may be indexed
-- for production retrieval; embeddings can be added later via a separate migration.
CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_version_id uuid NOT NULL REFERENCES knowledge_document_versions(id) ON DELETE RESTRICT,
  revision_id uuid REFERENCES knowledge_revisions(id) ON DELETE RESTRICT,
  chunk_no integer NOT NULL CHECK (chunk_no >= 0),
  content_text text NOT NULL,
  locator text,
  token_count integer CHECK (token_count IS NULL OR token_count >= 0),
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  index_status text NOT NULL DEFAULT 'quarantined'
    CHECK (index_status IN ('quarantined', 'eligible', 'indexed', 'withdrawn')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_version_id, chunk_no)
);
CREATE INDEX idx_knowledge_chunks_index_status ON knowledge_chunks(index_status, created_at);

-- Durable maintenance control-plane records. These are platform-managed.
CREATE TABLE maintenance_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL CHECK (job_type IN (
    'health_check', 'database_integrity', 'backup_verify', 'restore_rehearsal',
    'dependency_audit', 'security_audit', 'knowledge_discovery', 'knowledge_ingestion',
    'knowledge_review_reminder', 'performance_review', 'repair_proposal', 'maintenance_report'
  )),
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'running', 'succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')),
  autonomy_level text NOT NULL DEFAULT 'automatic'
    CHECK (autonomy_level IN ('automatic', 'controlled', 'approval_required')),
  idempotency_key text NOT NULL UNIQUE,
  policy_version text NOT NULL,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  correlation_id text,
  result_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at)
);
CREATE INDEX idx_maintenance_jobs_queue ON maintenance_jobs(status, scheduled_at)
  WHERE status IN ('queued', 'leased');
CREATE INDEX idx_maintenance_jobs_type_created ON maintenance_jobs(job_type, created_at DESC);

CREATE TABLE maintenance_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid REFERENCES maintenance_jobs(id) ON DELETE RESTRICT,
  domain text NOT NULL CHECK (domain IN ('application', 'database', 'security', 'knowledge', 'performance', 'infrastructure')),
  severity text NOT NULL CHECK (severity IN ('P0', 'P1', 'P2', 'P3')),
  title text NOT NULL,
  description text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'triaged', 'in_progress', 'resolved', 'accepted_risk', 'false_positive')),
  owner text,
  due_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_maintenance_findings_open ON maintenance_findings(severity, created_at DESC)
  WHERE status IN ('open', 'triaged', 'in_progress');

CREATE TABLE maintenance_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid REFERENCES maintenance_jobs(id) ON DELETE RESTRICT,
  finding_id uuid REFERENCES maintenance_findings(id) ON DELETE RESTRICT,
  action_type text NOT NULL CHECK (action_type IN (
    'production_deploy', 'production_migration', 'data_repair', 'data_deletion',
    'security_change', 'knowledge_publish', 'high_risk_agronomy_publish',
    'retention_change', 'backup_policy_change'
  )),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'revoked')),
  requested_by text NOT NULL,
  decided_by uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  rationale text,
  expires_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (status = 'pending' AND decided_at IS NULL)
    OR (status <> 'pending' AND decided_at IS NOT NULL)
  )
);
CREATE INDEX idx_maintenance_approvals_pending ON maintenance_approvals(created_at)
  WHERE status = 'pending';

CREATE TABLE maintenance_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_type text NOT NULL CHECK (actor_type IN ('human', 'service', 'ai_agent', 'system')),
  actor_id text,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  policy_version text,
  correlation_id text,
  before_state jsonb,
  after_state jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_maintenance_audit_target_time ON maintenance_audit_events(target_type, target_id, occurred_at DESC);

COMMIT;
