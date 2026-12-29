#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATION_DIR="$ROOT_DIR/database/migrations"
API_WORKFLOW="$ROOT_DIR/.github/workflows/api-check.yml"
DB_WORKFLOW="$ROOT_DIR/.github/workflows/database-check.yml"
STAGING_RUNNER="$ROOT_DIR/scripts/staging/rehearse-local-postgres.sh"

fail() {
  printf 'MIGRATION ORDER CHECK FAILED: %s\n' "$*" >&2
  exit 1
}

for file in "$API_WORKFLOW" "$DB_WORKFLOW" "$STAGING_RUNNER"; do
  [[ -f "$file" ]] || fail "Required migration runner not found: $file"
done

mapfile -t canonical < <(
  find "$MIGRATION_DIR" -maxdepth 1 -type f -name '[0-9][0-9][0-9][0-9]_*.sql' -printf '%f\n' | sort
)
(("${#canonical[@]}" > 0)) || fail "No numbered migrations found."

numbers=()
for file in "${canonical[@]}"; do
  numbers+=("${file%%_*}")
done

duplicates="$(printf '%s\n' "${numbers[@]}" | sort | uniq -d)"
[[ -z "$duplicates" ]] || fail "Duplicate migration number(s): $(tr '\n' ' ' <<< "$duplicates")"

is_strictly_ordered() {
  local previous=-1 current
  for number in "${numbers[@]}"; do
    current=$((10#$number))
    (( current > previous )) || return 1
    previous=$current
  done
}

is_strictly_ordered || fail "Migration files are not in strictly increasing numeric order."

extract_workflow() {
  grep -oE 'database/migrations/[0-9]{4}_[A-Za-z0-9_]+\.sql' "$1" \
    | sed 's#database/migrations/##' || true
}

extract_staging() {
  grep -oE '^[[:space:]]+[0-9]{4}_[A-Za-z0-9_]+\.sql' "$1" \
    | sed 's/^[[:space:]]*//' || true
}

compare_runner() {
  local label="$1"
  shift
  local -a runner=("$@")
  if (("${#runner[@]}" != "${#canonical[@]}")); then
    fail "$label references ${#runner[@]} migrations; migration directory contains ${#canonical[@]}."
  fi
  local i
  for ((i=0; i<${#canonical[@]}; i++)); do
    [[ "${runner[$i]}" == "${canonical[$i]}" ]] || fail \
      "$label mismatch at position $((i+1)): expected ${canonical[$i]}, found ${runner[$i]}."
  done
}

mapfile -t api_migrations < <(extract_workflow "$API_WORKFLOW")
mapfile -t db_migrations < <(extract_workflow "$DB_WORKFLOW")
mapfile -t staging_migrations < <(extract_staging "$STAGING_RUNNER")

compare_runner "API PostgreSQL integration" "${api_migrations[@]}"
compare_runner "Database CI" "${db_migrations[@]}"
compare_runner "Disposable local staging" "${staging_migrations[@]}"

printf 'Migration runner parity includes the latest canonical migration: %s.\\n' "${canonical[$((${#canonical[@]}-1))]}"

printf 'Migration order and runner parity passed: %s migrations, exact sequence across API, Database CI and staging.\n' "${#canonical[@]}"
