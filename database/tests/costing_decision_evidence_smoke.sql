-- Behavioral checks for migration 0047; run as migration owner on disposable DB.
BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
BEGIN
  IF to_regclass('tsrfarm.costing_decision_evidence') IS NULL THEN
    RAISE EXCEPTION 'costing decision evidence table is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm' AND c.relname='costing_decision_evidence'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'costing decision evidence must enforce forced RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='costing_decision_evidence_append_only' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'append-only evidence trigger is missing';
  END IF;
  IF NOT has_table_privilege('app_runtime','tsrfarm.costing_decision_evidence','INSERT')
    OR NOT has_table_privilege('app_runtime','tsrfarm.costing_decision_evidence','SELECT')
    OR has_table_privilege('app_runtime','tsrfarm.costing_decision_evidence','UPDATE')
    OR has_table_privilege('app_runtime','tsrfarm.costing_decision_evidence','DELETE') THEN
    RAISE EXCEPTION 'evidence runtime grants are not least-privilege';
  END IF;
END;
$$;

INSERT INTO tenants (id,name,slug) VALUES
 ('a1000000-0000-4000-8000-000000000001','Evidence Tenant A','evidence-tenant-a'),
 ('b1000000-0000-4000-8000-000000000001','Evidence Tenant B','evidence-tenant-b');
INSERT INTO app_users (id,auth_subject,email) VALUES
 ('a2000000-0000-4000-8000-000000000001','evidence-user-a','evidence-a@example.invalid'),
 ('b2000000-0000-4000-8000-000000000001','evidence-user-b','evidence-b@example.invalid');
INSERT INTO tenant_memberships (id,tenant_id,user_id,role,status) VALUES
 ('a3000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','owner','active'),
 ('b3000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','owner','active');
INSERT INTO production_costing_policies
 (id,tenant_id,policy_code,version,name,currency,effective_from,created_by_membership_id)
VALUES
 ('a4000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','EVIDENCE',1,'Evidence policy','IDR',DATE '2026-01-01','a3000000-0000-4000-8000-000000000001');

INSERT INTO costing_decision_evidence
 (tenant_id,policy_id,evidence_kind,decision,matrix_revision,evidence_reference,decision_note,
  approver_membership_id,registered_by_membership_id,decided_at)
VALUES
 ('a1000000-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000001',
  'owner_decision','approved','matrix-v1','document:owner-decision-001','Formal owner approval',
  'a3000000-0000-4000-8000-000000000001','a3000000-0000-4000-8000-000000000001',now());

DO $$
BEGIN
  BEGIN
    UPDATE costing_decision_evidence SET decision_note='tampered'
    WHERE evidence_reference='document:owner-decision-001';
    RAISE EXCEPTION 'evidence update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM costing_decision_evidence
    WHERE evidence_reference='document:owner-decision-001';
    RAISE EXCEPTION 'evidence delete unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
END;
$$;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.tenant_id','a1000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM costing_decision_evidence;
  IF n<>1 THEN RAISE EXCEPTION 'tenant A evidence visibility mismatch: %',n; END IF;
END;
$$;
SELECT set_config('app.tenant_id','b1000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM costing_decision_evidence;
  IF n<>0 THEN RAISE EXCEPTION 'tenant B must not see tenant A evidence'; END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
