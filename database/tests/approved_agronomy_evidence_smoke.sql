BEGIN;
SET LOCAL search_path TO tsrfarm;
DO $$
DECLARE owner_name text; opts text; n integer;
BEGIN
 SELECT pg_get_userbyid(relowner),coalesce(reloptions::text,'')
 INTO owner_name,opts FROM pg_class WHERE oid='tsrfarm.approved_agronomy_evidence'::regclass;
 IF owner_name<>'app_agronomy_evidence_reader' OR position('security_barrier=true' in opts)=0 THEN
  RAISE EXCEPTION 'Approved evidence view owner or security barrier is invalid';
 END IF;
 IF NOT has_table_privilege('app_runtime','tsrfarm.approved_agronomy_evidence','SELECT') THEN
  RAISE EXCEPTION 'app_runtime cannot read approved evidence projection';
 END IF;
 IF has_table_privilege('app_runtime','tsrfarm.knowledge_claims','SELECT')
 OR has_table_privilege('app_runtime','tsrfarm.knowledge_reviews','SELECT')
 OR has_table_privilege('app_runtime','tsrfarm.knowledge_sources','SELECT') THEN
  RAISE EXCEPTION 'app_runtime has direct access to knowledge curation tables';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_agronomy_evidence_reader' AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper) THEN
  RAISE EXCEPTION 'Evidence reader role is not isolated';
 END IF;
 SELECT count(*) INTO n FROM information_schema.columns WHERE table_schema='tsrfarm' AND table_name='approved_agronomy_evidence' AND column_name IN ('crop_id','crop_variety_id','growth_stage_id','applicability','claim_id','statement','domain','risk_class','sources');
 IF n<>9 THEN RAISE EXCEPTION 'Approved evidence projection columns are incomplete'; END IF;
END $$;
ROLLBACK;
