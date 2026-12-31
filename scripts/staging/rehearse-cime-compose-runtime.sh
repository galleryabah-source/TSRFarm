#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/compose.cime.staging.yml"
PROJECT="tsrfarm-cime-rehearsal-${PPID}-$$"
API_URL="http://127.0.0.1:18080/healthz"
TOKEN="$(openssl rand -hex 32)"
export TSRFARM_API_DATABASE_URL="${TSRFARM_API_DATABASE_URL:?dedicated API runtime URL required}"
export TSRFARM_CIME_WORKER_DATABASE_URL="${TSRFARM_CIME_WORKER_DATABASE_URL:?dedicated CIME worker URL required}"
export TSRFARM_CIME_CONSUMER_DATABASE_URL="${TSRFARM_CIME_CONSUMER_DATABASE_URL:?dedicated CIME consumer URL required}"
export CIME_CONSUMER_BEARER_TOKEN="$TOKEN"
export DATABASE_SSL="${DATABASE_SSL:-false}"

cleanup() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --profile cime-staging down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

for command in docker curl openssl; do
  command -v "$command" >/dev/null 2>&1 || { echo "Missing required command: $command" >&2; exit 1; }
done
docker info >/dev/null

echo "[CIME Compose] Build one immutable image for API, worker and consumer"
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --profile cime-staging build

echo "[CIME Compose] Start isolated three-service topology"
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --profile cime-staging up -d

echo "[CIME Compose] Wait for API process health"
api_ready=0
for attempt in $(seq 1 45); do
  if curl --fail --silent "$API_URL" >/dev/null; then api_ready=1; break; fi
  sleep 1
done
[[ "$api_ready" == "1" ]] || { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" logs >&2; exit 1; }

echo "[CIME Compose] Wait for consumer PostgreSQL readiness"
consumer_ready=0
for attempt in $(seq 1 45); do
  if docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T cime-consumer node -e "fetch('http://127.0.0.1:8091/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    consumer_ready=1; break
  fi
  sleep 1
done
[[ "$consumer_ready" == "1" ]] || { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" logs >&2; exit 1; }

echo "[CIME Compose] Verify worker is alive and has connected to its database"
worker_ready=0
for attempt in $(seq 1 30); do
  worker_logs="$(docker compose -p "$PROJECT" -f "$COMPOSE_FILE" logs --no-color cime-worker)"
  if grep -q '"message":"Worker starting."' <<<"$worker_logs" &&
     grep -q '"message":"Outbox operational metrics."' <<<"$worker_logs"; then
    worker_ready=1
    break
  fi
  sleep 1
done
[[ "$worker_ready" == "1" ]] || { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" logs >&2; exit 1; }

echo "[CIME Compose] Verify consumer has no published host port"
consumer_ports="$(docker compose -p "$PROJECT" -f "$COMPOSE_FILE" port cime-consumer 8091 2>/dev/null || true)"
[[ -z "$consumer_ports" ]] || { echo "Consumer unexpectedly published: $consumer_ports" >&2; exit 1; }

echo "[CIME Compose] Verify all three service containers are running"
running="$(docker compose -p "$PROJECT" -f "$COMPOSE_FILE" ps --status running --services | sort)"
expected="$(printf 'api\ncime-consumer\ncime-worker' | sort)"
[[ "$running" == "$expected" ]] || { printf 'Unexpected running services:\n%s\n' "$running" >&2; docker compose -p "$PROJECT" -f "$COMPOSE_FILE" ps >&2; exit 1; }

echo "CIME three-service disposable Compose runtime rehearsal passed."
