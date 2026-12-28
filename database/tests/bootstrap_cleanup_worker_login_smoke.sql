-- Verify the real LOGIN principal uses only the scheduled cleanup capability.
DO $$
DECLARE
  v_result record;
BEGIN
  IF session_user <> 'bootstrap_cleanup_ci'
     OR current_user <> 'bootstrap_cleanup_worker' THEN
    RAISE EXCEPTION 'Expected cleanup CI login + explicit SET ROLE; session_user %, current_user %',
      session_user, current_user;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='bootstrap_cleanup_ci'
      AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR NOT rolcanlogin OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'Cleanup CI login has unsafe role attributes';
  END IF;

  IF NOT has_function_privilege(
       current_user,
       'tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)', 'EXECUTE'
     )
     OR has_table_privilege(current_user,'tsrfarm.sync_bootstrap_sessions','SELECT')
     OR has_table_privilege(current_user,'tsrfarm.sync_bootstrap_sessions','DELETE')
     OR has_table_privilege(current_user,'tsrfarm.sync_bootstrap_sessions','UPDATE')
     OR has_table_privilege(current_user,'tsrfarm.sync_bootstrap_items','SELECT')
     OR has_table_privilege(current_user,'tsrfarm.sync_bootstrap_items','DELETE')
     OR has_function_privilege(
       'app_runtime',
       'tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)', 'EXECUTE'
     )
     OR has_function_privilege(
       'app_runtime_ci',
       'tsrfarm.cleanup_expired_bootstrap_sessions(integer,boolean)', 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Cleanup login has direct table access or the API runtime can execute cleanup';
  END IF;

  SELECT * INTO v_result
  FROM tsrfarm.cleanup_expired_bootstrap_sessions(10,true);

  IF NOT v_result.dry_run THEN
    RAISE EXCEPTION 'Cleanup login did not default to non-destructive dry-run';
  END IF;
END
$$;
