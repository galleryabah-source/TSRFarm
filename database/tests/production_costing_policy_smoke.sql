-- Smoke tests for migration 0044_production_costing_policy_registry.
-- Run after all migrations on a disposable PostgreSQL database as migration owner.

BEGIN;
SET LOCAL search_path TO tsrfarm;

DO $$
BEGIN
  IF to_regclass('tsrfarm.production_costing_policies') IS NULL
     OR to_regclass('tsrfarm.production_costing_policy_rules') IS NULL THEN
    RAISE EXCEPTION 'production costing policy registry tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm'
      AND c.relname='production_costing_policies'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'production_costing_policies must enforce RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='tsrfarm'
      AND c.relname='production_costing_policy_rules'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'production_costing_policy_rules must enforce RLS';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='production_costing_policy_immutable'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='production_costing_rule_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'approved policy immutability triggers are missing';
  END IF;
END;
$$;

ROLLBACK;
