-- Structured, machine-readable evidence captured when a care task is completed.
BEGIN;
SET LOCAL search_path TO tsrfarm;

ALTER TABLE care_tasks
  ADD COLUMN completion_checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT care_tasks_completion_checklist_array CHECK (
    jsonb_typeof(completion_checklist)='array'
    AND octet_length(completion_checklist::text) <= 4096
  );

COMMIT;
