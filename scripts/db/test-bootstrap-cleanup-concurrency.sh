#!/usr/bin/env bash
set -Eeuo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"

PSQL=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE")
TENANT_ID=""
SESSION_ID=""
LOCK_BACKEND_PID=""
LOCK_PID=""
LOCK_LOG="$(mktemp)"

cleanup() {
  if [[ -n "$LOCK_BACKEND_PID" ]]; then
    "${PSQL[@]}" -q -c "SELECT pg_terminate_backend($LOCK_BACKEND_PID)" >/dev/null 2>&1 || true
  fi
  if [[ -n "$LOCK_PID" ]] && kill -0 "$LOCK_PID" 2>/dev/null; then
    kill -TERM "$LOCK_PID" 2>/dev/null || true
    wait "$LOCK_PID" 2>/dev/null || true
  fi
  if [[ -n "$TENANT_ID" ]]; then
    PGOPTIONS="-c search_path=tsrfarm" "${PSQL[@]}" -q -c "DELETE FROM tsrfarm.tenants WHERE id='$TENANT_ID'" >/dev/null 2>&1 || true
  fi
  rm -f "$LOCK_LOG"
}
trap cleanup EXIT INT TERM

TENANT_ID="$("${PSQL[@]}" -Atq -c "INSERT INTO tsrfarm.tenants(name,slug) VALUES ('Bootstrap cleanup concurrency smoke','bootstrap-cleanup-concurrency-' || replace(gen_random_uuid()::text,'-','')) RETURNING id")"
SESSION_ID="$("${PSQL[@]}" -Atq -c "INSERT INTO tsrfarm.sync_bootstrap_sessions(tenant_id,cursor_watermark,item_count,payload_bytes,created_at,expires_at) VALUES ('$TENANT_ID',0,0,0,now()-interval '2 days',now()-interval '1 day') RETURNING id")"
# Session A holds the candidate row lock. The marker is emitted only after
# SELECT FOR UPDATE has completed, so the second worker probe is deterministic.
PGOPTIONS="-c search_path=tsrfarm" "${PSQL[@]}" >"$LOCK_LOG" 2>&1 <<SQL &
BEGIN;
SELECT id FROM tsrfarm.sync_bootstrap_sessions WHERE id='$SESSION_ID' FOR UPDATE;
SELECT 'LOCK_HELD:' || pg_backend_pid();
SELECT pg_sleep(30);
COMMIT;
SQL
LOCK_PID=$!

for attempt in $(seq 1 100); do
  if grep -q 'LOCK_HELD:' "$LOCK_LOG"; then break; fi
  if ! kill -0 "$LOCK_PID" 2>/dev/null; then
    cat "$LOCK_LOG" >&2
    echo "Lock-holder transaction exited before acquiring the row lock." >&2
    exit 1
  fi
  sleep 0.1
done
grep -q 'LOCK_HELD:' "$LOCK_LOG" || { cat "$LOCK_LOG" >&2; echo "Timed out waiting for row lock." >&2; exit 1; }
LOCK_BACKEND_PID="$(grep -oE 'LOCK_HELD:[0-9]+' "$LOCK_LOG" | tail -n1 | cut -d: -f2)"
[[ "$LOCK_BACKEND_PID" =~ ^[0-9]+$ ]] || { echo "Could not parse PostgreSQL lock-holder PID." >&2; exit 1; }

# A concurrent cleanup worker must skip the locked row and report zero.
SKIPPED="$(PGOPTIONS="-c role=bootstrap_cleanup_worker -c search_path=tsrfarm" "${PSQL[@]}" -Atq -c "SELECT sessions_affected FROM tsrfarm.cleanup_expired_bootstrap_sessions(10,false)")"
[[ "$SKIPPED" == "0" ]] || { echo "Expected concurrent worker to skip locked row; got $SKIPPED." >&2; exit 1; }

# Simulate interruption at the PostgreSQL transaction boundary. Terminate
# the backend itself so the server rolls back immediately and releases its row lock.
TERMINATED="$("${PSQL[@]}" -Atq -c "SELECT pg_terminate_backend($LOCK_BACKEND_PID)")"
[[ "$TERMINATED" == "t" ]] || { echo "Expected PostgreSQL to terminate lock-holder PID $LOCK_BACKEND_PID; got $TERMINATED." >&2; exit 1; }
wait "$LOCK_PID" 2>/dev/null || true
LOCK_PID=""

RETRIED="$(PGOPTIONS="-c role=bootstrap_cleanup_worker -c search_path=tsrfarm" "${PSQL[@]}" -Atq -c "SELECT sessions_affected FROM tsrfarm.cleanup_expired_bootstrap_sessions(10,false)")"
[[ "$RETRIED" == "1" ]] || { echo "Expected retry after rollback to delete exactly one expired session; got $RETRIED." >&2; exit 1; }

REMAINING="$("${PSQL[@]}" -Atq -c "SELECT count(*) FROM tsrfarm.sync_bootstrap_sessions WHERE id='$SESSION_ID'")"
[[ "$REMAINING" == "0" ]] || { echo "Expired session remains after successful retry." >&2; exit 1; }

echo "Bootstrap cleanup concurrency and interruption-retry smoke passed (skip locked row, rollback, retry exactly once)."
