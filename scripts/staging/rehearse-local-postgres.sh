#!/usr/bin/env bash
set -Eeuo pipefail

# Disposable local PostgreSQL rehearsal. No remote database is contacted.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API_DIR="$ROOT_DIR/apps/api"
DB_NAME="tsrfarm_rehearsal"
CONTAINER_NAME="tsrfarm-rehearsal-$PPID-$$"
PG_IMAGE="${TSRFARM_PG_IMAGE:-postgis/postgis:16-3.4}"
POSTGRES_PASSWORD="$(openssl rand -hex 24)"
CONTAINER_STARTED=0

cleanup() {
  if [[ "$CONTAINER_STARTED" == "1" ]]; then
    docker stop "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

for cmd in docker node npm openssl; do
  command -v "$cmd" >/dev/null 2>&1 || fail "Required command not found: $cmd"
done
docker info >/dev/null 2>&1 || fail "Docker daemon is unavailable."
[[ -d "$API_DIR" ]] || fail "API directory not found: $API_DIR"

bash "$ROOT_DIR/scripts/db/check-migration-order.sh"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 22 )) || fail "Node.js 22 or newer is required; found $(node --version)."

printf '\n[1/8] Starting disposable PostgreSQL container (%s)\n' "$PG_IMAGE"
docker run --detach --rm \
  --name "$CONTAINER_NAME" \
  --env POSTGRES_USER=postgres \
  --env POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
  --env POSTGRES_DB="$DB_NAME" \
  --publish 127.0.0.1::5432 \
  "$PG_IMAGE" >/dev/null
CONTAINER_STARTED=1

# pg_isready can report the temporary init server as accepting connections.
# Wait for a real query against the target database to succeed instead.
for attempt in $(seq 1 60); do
  if docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$CONTAINER_NAME" psql -X -h 127.0.0.1 -U postgres -d "$DB_NAME" -Atqc 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  if [[ "$attempt" == "60" ]]; then
    docker logs "$CONTAINER_NAME" >&2 || true
    fail "PostgreSQL target database did not become query-ready."
  fi
  sleep 1
done

HOST_PORT="$(docker port "$CONTAINER_NAME" 5432/tcp | awk -F: 'NR==1 {print $NF}')"
[[ -n "$HOST_PORT" ]] || fail "Could not determine the ephemeral PostgreSQL host port."

psql_file() {
  local file="$1"
  docker exec -i -e PGOPTIONS="-c search_path=tsrfarm" "$CONTAINER_NAME" \
    psql -X -v ON_ERROR_STOP=1 -U postgres -d "$DB_NAME" < "$ROOT_DIR/$file"
}
psql_admin() {
  docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$CONTAINER_NAME" psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d "$DB_NAME" -c "$1"
}

printf '\n[2/8] Creating isolated schema and CI-compatible roles\n'
psql_admin "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN; CREATE SCHEMA tsrfarm AUTHORIZATION postgres; REVOKE ALL ON SCHEMA tsrfarm FROM PUBLIC;"

printf '\n[3/8] Applying migrations 0001–0006\n'
for migration in \
  0001_core_foundation.sql \
  0002_agricultural_knowledge_foundation.sql \
  0003_knowledge_publication_guard.sql \
  0004_close_knowledge_publication_insert_bypass.sql \
  0005_offline_crop_encyclopedia.sql \
  0006_published_encyclopedia_source_citations.sql; do
  psql_file "database/migrations/$migration"
done

printf '\n[4/8] Provisioning restricted runtime test identity and applying migrations 0007–0054\n'
psql_file "database/tests/prepare_runtime_role.sql"
for migration in \
  0007_tenant_identity_bootstrap_and_audit_hardening.sql \
  0008_cultivation_lifecycle_events_and_observation_idempotency.sql \
  0009_offline_sync_receipts_and_change_feed.sql \
  0010_offline_bootstrap_snapshots.sql \
  0011_oidc_issuer_aware_identity.sql \
  0012_bootstrap_quota_lifecycle.sql \
  0013_protect_core_cultivation_records.sql \
  0014_shared_sync_device_identity.sql \
  0015_sync_device_enrollment_and_verified_receipts.sql \
  0016_bind_bootstrap_sessions_to_verified_device.sql \
  0017_restricted_identity_row_lock.sql \
  0018_harden_function_search_paths.sql \
  0019_restrict_function_execute.sql \
  0020_serialize_tenant_lifecycle_authorization.sql \
  0021_use_transaction_advisory_locks_for_sync_order.sql \
  0022_isolate_published_encyclopedia_view_owner.sql \
  0023_cime_lease_metadata_and_transactional_outbox.sql \
  0024_cime_monitor_claim_and_lease_fencing.sql \
  0025_cime_cancellation_recovery.sql \
  0026_care_treatment_harvest_economics.sql \
  0028_care_task_cancellation_activity.sql \
  0029_observation_media_assets.sql \
  0030_plant_health_cases.sql \
  0031_soil_health_samples.sql \
  0032_approved_agronomy_evidence_read_model.sql \
  0033_versioned_care_templates.sql \
  0034_structured_care_completion_evidence.sql \
  0035_care_task_media_assets.sql \
  0036_care_task_media_upload_intents.sql \
  0037_harvest_quantity_reconciliation.sql \
  0038_harvest_stock_and_sales_ledger.sql \
  0039_farm_input_inventory.sql \
  0040_care_outcome_observation_linkage.sql \
  0041_care_task_outcome_evaluations.sql \
  0042_agronomic_metric_interpretations.sql \
  0043_observation_historical_growth_stage.sql \
  0044_production_costing_policy_registry.sql \
  0045_harden_production_costing_policy_rule_immutability.sql \
  0046_costing_method_denominator_contract.sql \
  0047_costing_decision_evidence_registry.sql \
  0048_costing_run_snapshot_registry.sql \
  0049_cime_outbox_dispatcher_fenced.sql \
  0050_plant_health_execution_links.sql \
  0051_plant_health_effectiveness_followups.sql \
  0052_plot_boundary_postgis.sql \
  0053_plot_boundary_revision.sql \
  0054_plot_boundary_mutation_receipts.sql \
  0055_revoke_runtime_hard_delete.sql \
  0056_cime_care_task_completion_producer.sql \
  0057_cime_consumer_inbox_and_care_completion_receipts.sql \
  0058_cime_producer_idempotency_collision_guard.sql \
  0059_cime_outbox_operational_metrics.sql \
  0060_cime_receipt_inbox_identity_binding.sql; do
  psql_file "database/migrations/$migration"
done

printf '\n[5/8] Running database, RLS, runtime-role and schema-isolation checks\n'
for test_file in \
  observation_media_assets_smoke.sql \
  plant_health_cases_smoke.sql \
  plant_health_effectiveness_followups_smoke.sql \
  soil_health_samples_smoke.sql \
  approved_agronomy_evidence_smoke.sql \
  care_treatment_harvest_economics_smoke.sql \
  harvest_stock_and_sales_smoke.sql \
  farm_input_inventory_smoke.sql \
  care_outcome_observation_link_smoke.sql \
  care_task_outcome_evaluations_smoke.sql \
  crop_metric_interpretations_smoke.sql \
  observation_historical_growth_stage_smoke.sql \
  versioned_care_templates_smoke.sql \
  cultivation_lifecycle_smoke.sql \
  offline_sync_schema_smoke.sql \
  bootstrap_quota_lifecycle_smoke.sql \
  tenant_rls_smoke.sql \
  sync_device_identity_smoke.sql \
  knowledge_maintenance_schema_smoke.sql \
  cime_monitor_worker_smoke.sql \
  cime_outbox_dispatcher_smoke.sql \
  cime_outbox_metrics_explain_benchmark.sql \
  cime_outbox_metrics_explain_benchmark_100k.sql \
  cime_consumer_inbox_smoke.sql \
  cime_event_reconciliation_smoke.sql \
  production_costing_policy_smoke.sql \
  costing_decision_evidence_smoke.sql \
  costing_run_snapshot_registry_smoke.sql; do
  psql_file "database/tests/$test_file"
done
PGPASSWORD=ci-only-not-for-production PGOPTIONS="-c search_path=tsrfarm" \
  docker exec -i \
    -e PGPASSWORD=ci-only-not-for-production \
    -e PGOPTIONS="-c search_path=tsrfarm" \
    "$CONTAINER_NAME" psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U app_runtime_ci -d "$DB_NAME" \
    < "$ROOT_DIR/database/tests/tenant_rls_runtime_login_smoke.sql"
psql_file "database/tests/issuer_aware_identity_smoke.sql"
psql_file "database/tests/tenant_rls_catalog_smoke.sql"
PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
  bash "$ROOT_DIR/scripts/staging/test-cime-worker-login-concurrency.sh"
PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
  bash "$ROOT_DIR/scripts/staging/test-cime-outbox-login-concurrency.sh"
PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
  bash "$ROOT_DIR/scripts/staging/test-cime-consumer-login-idempotency.sh"
printf '\n[5b/8] Rehearsing isolated API, CIME worker and consumer containers\n'
TSRFARM_API_DATABASE_URL="postgresql://app_runtime_ci:ci-only-not-for-production@host.docker.internal:$HOST_PORT/$DB_NAME" \
TSRFARM_CIME_WORKER_DATABASE_URL="postgresql://cime_outbox_worker_ci:ci-only-not-for-production@host.docker.internal:$HOST_PORT/$DB_NAME" \
TSRFARM_CIME_CONSUMER_DATABASE_URL="postgresql://cime_event_consumer_ci:ci-only-not-for-production@host.docker.internal:$HOST_PORT/$DB_NAME" \
DATABASE_SSL=false \
  bash "$ROOT_DIR/scripts/staging/rehearse-cime-compose-runtime.sh"
(
  cd "$API_DIR"
  npm ci --ignore-scripts --no-audit --no-fund
  API_DIR="$API_DIR" PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
    bash "$ROOT_DIR/scripts/staging/test-cime-consumer-http-contract.sh"
  PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
    bash "$ROOT_DIR/scripts/staging/test-cime-consumer-http-replay.sh"
  API_DIR="$API_DIR" PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
    bash "$ROOT_DIR/scripts/staging/test-cime-worker-crash-window-replay.sh"
  API_DIR="$API_DIR" PGHOST=127.0.0.1 PGPORT="$HOST_PORT" PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$DB_NAME" \
    bash "$ROOT_DIR/scripts/staging/test-cime-worker-restart-recovery.sh"
)
psql_admin "CREATE TABLE public.runtime_security_probe (id integer); REVOKE ALL ON public.runtime_security_probe FROM PUBLIC, app_runtime, app_runtime_ci;"
docker exec -i \
  -e PGPASSWORD=ci-only-not-for-production \
  -e PGOPTIONS="-c search_path=tsrfarm" \
  "$CONTAINER_NAME" psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U app_runtime_ci -d "$DB_NAME" \
  < "$ROOT_DIR/database/tests/runtime_security_smoke.sql"

printf '\n[6/8] Loading local-only encyclopedia and API integration fixtures\n'
for seed_file in \
  database/seeds/0001_indonesia_horticulture_starter.sql \
  database/seeds/0002_staple_crops_and_legumes.sql \
  database/tests/seed_tenant_api_integration_fixture.sql \
  database/tests/seed_cultivation_api_integration_fixture.sql; do
  psql_file "$seed_file"
done

# Verify starter content before loading the API fixture that intentionally
# publishes one reviewed test profile for endpoint integration coverage.
psql_file "database/tests/offline_crop_encyclopedia_smoke.sql"
psql_file "database/tests/seed_api_integration_fixture.sql"

printf '\n[6b/8] Asserting schema isolation and least-privilege grants\n'
psql_file "database/tests/staging_schema_isolation_smoke.sql"

printf '\n[7/8] Installing API dependencies and running API tests against the disposable database\n'
npm --prefix "$API_DIR" ci --ignore-scripts --no-audit --no-fund
(
  cd "$API_DIR"
  DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$HOST_PORT/$DB_NAME" \
  DATABASE_URL_RUNTIME="postgresql://app_runtime_ci:ci-only-not-for-production@127.0.0.1:$HOST_PORT/$DB_NAME" \
  PGOPTIONS="-c search_path=tsrfarm" \
  NODE_ENV=test \
  npm test
)

printf '\n[8/8] Rehearsal completed successfully\n'
printf 'Database: disposable %s container; host binding: 127.0.0.1:%s\n' "$PG_IMAGE" "$HOST_PORT"
printf 'No remote Supabase project or database was contacted. Container will now be removed.\n'
