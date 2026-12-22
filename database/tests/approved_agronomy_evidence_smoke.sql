BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE owner_name text; barrier text; invoker text; n integer;
BEGIN
 SELECT pg_get_userbyid(c.relowner),coalesce(c.reloptions::text,'')
 INTO owner_name,barrier FROM pg_class c WHERE c.oid='tsrfarm.approved_agronomy_evidence'::regclass;
 IF owner_name<>'app_agronomy_evidence_reader' THEN
  RAISE EXCEPTION 'Approved evidence view must use its isolated reader owner';
 END IF;
 IF position('security_barrier=true' in barrier)=0 OR position('security_invoker=true' in barrier)>0 THEN
  RAISE EXCEPTION 'Approved evidence view security options are invalid: %',barrier;
 END IF;
 IF NOT has_table_privilege('app_runtime','tsrfarm.approved_agronomy_evidence','SELECT') THEN
  RAISE EXCEPTION 'app_runtime must read approved evidence view';
 END IF;
 IF has_table_privilege('app_runtime','tsrfarm.knowledge_claims','SELECT')
 OR has_table_privilege('app_runtime','tsrfarm.knowledge_reviews','SELECT')
 OR has_table_privilege('app_runtime','tsrfarm.knowledge_sources','SELECT') THEN
  RAISE EXCEPTION 'app_runtime must not read knowledge curation tables directly';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_agronomy_evidence_reader' AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper) THEN
  RAISE EXCEPTION 'Evidence reader must be non-login and non-bypass';
 END IF;
 SELECT count(*) INTO n FROM information_schema.columns
 WHERE table_schema='tsrfarm' AND table_name='approved_agronomy_evidence'
 AND column_name IN ('crop_id','claim_id','statement','domain','risk_class','sources');
 IF n<>6 THEN RAISE EXCEPTION 'Approved evidence projection is missing required columns'; END IF;
END $$;
ROLLBACK;
