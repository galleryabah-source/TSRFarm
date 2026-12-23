-- TSRFarm
-- Migration: 0045_harden_production_costing_policy_rule_immutability
-- Close the UPDATE path that could move a rule out of an approved policy.
-- Serialize rule writes against policy approval by locking parent policy rows.

BEGIN;
SET LOCAL search_path TO tsrfarm;

CREATE OR REPLACE FUNCTION prevent_approved_costing_rule_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, tsrfarm, pg_temp
AS $$
DECLARE
  parent_policy record;
  target_tenant uuid;
  target_policy uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT id, status INTO parent_policy
    FROM production_costing_policies
    WHERE tenant_id = NEW.tenant_id AND id = NEW.policy_id
    FOR UPDATE;

    IF parent_policy.status = 'approved' THEN
      RAISE EXCEPTION 'rules of approved production costing policies are immutable'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    SELECT id, status INTO parent_policy
    FROM production_costing_policies
    WHERE tenant_id = OLD.tenant_id AND id = OLD.policy_id
    FOR UPDATE;

    IF parent_policy.status = 'approved' THEN
      RAISE EXCEPTION 'rules of approved production costing policies are immutable'
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE must protect both the source and destination policy. Lock in a
  -- deterministic order so concurrent rule moves cannot bypass immutability.
  FOR parent_policy IN
    SELECT id, status
    FROM production_costing_policies
    WHERE (tenant_id, id) IN (
      (OLD.tenant_id, OLD.policy_id),
      (NEW.tenant_id, NEW.policy_id)
    )
    ORDER BY tenant_id, id
    FOR UPDATE
  LOOP
    IF parent_policy.status = 'approved' THEN
      RAISE EXCEPTION 'rules of approved production costing policies are immutable'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

COMMIT;
