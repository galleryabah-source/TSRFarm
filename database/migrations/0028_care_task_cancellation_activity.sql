-- TSRFARM care-task cancellation and immutable activity history.
-- Migration: 0028_care_task_cancellation_activity
-- Cancellation is an auditable terminal transition; reopening is deliberately not exposed.

BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE care_tasks
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by_membership_id uuid,
  ADD COLUMN cancellation_reason text
    CHECK (cancellation_reason IS NULL OR length(trim(cancellation_reason)) BETWEEN 8 AND 1000),
  ADD CONSTRAINT care_tasks_cancelled_by_membership_fk
    FOREIGN KEY (tenant_id,cancelled_by_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT care_tasks_cancellation_state_check CHECK (
    (status='cancelled' AND cancelled_at IS NOT NULL
      AND cancelled_by_membership_id IS NOT NULL AND cancellation_reason IS NOT NULL)
    OR
    (status<>'cancelled' AND cancelled_at IS NULL
      AND cancelled_by_membership_id IS NULL AND cancellation_reason IS NULL)
  );

CREATE TABLE care_task_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  planting_cycle_id uuid NOT NULL,
  care_task_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created','assigned','assignment_cleared','started','completed','cancelled'
  )),
  from_status text CHECK (from_status IS NULL OR from_status IN (
    'open','assigned','in_progress','completed','cancelled'
  )),
  to_status text NOT NULL CHECK (to_status IN (
    'open','assigned','in_progress','completed','cancelled'
  )),
  reason text CHECK (reason IS NULL OR length(reason) <= 1000),
  actor_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,planting_cycle_id,care_task_id)
    REFERENCES care_tasks(tenant_id,planting_cycle_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,actor_membership_id)
    REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT,
  CHECK (
    (event_type='cancelled' AND to_status='cancelled' AND from_status IN ('open','assigned','in_progress')
      AND reason IS NOT NULL AND length(trim(reason)) BETWEEN 8 AND 1000)
    OR
    (event_type<>'cancelled' AND reason IS NULL)
  ),
  UNIQUE (tenant_id,id)
);

ALTER TABLE care_task_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_task_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY care_task_activities_tenant_scope ON care_task_activities
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

CREATE INDEX idx_care_task_activities_task_created
  ON care_task_activities(tenant_id,care_task_id,created_at,id);

GRANT SELECT, INSERT ON care_task_activities TO app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON care_task_activities FROM app_runtime;

COMMIT;
