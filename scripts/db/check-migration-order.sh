#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATIONS_DIR="$ROOT_DIR/database/migrations"
DB_WORKFLOW="$ROOT_DIR/.github/workflows/database-check.yml"
API_WORKFLOW="$ROOT_DIR/.github/workflows/api-check.yml"
STAGING_RUNNER="$ROOT_DIR/scripts/staging/rehearse-local-postgres.sh"

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

mapfile -t expected < <(
  find "$MIGRATIONS_DIR" -maxdepth 1 -type f -regextype posix-extended \
    -regex '.*/[0-9]{4}_[A-Za-z0-9_-]+\.sql' -printf '%f\n' | sort
)

(("${#expected[@]}" > 0)) || fail "No numbered SQL migrations found."

for index in "${!expected[@]}"; do
  expected_number=$((index + 1))
  actual_number="${expected[$index]:0:4}"
  printf -v expected_prefix '%04d' "$expected_number"
  [[ "$actual_number" == "$expected_prefix" ]] || fail \
    "Migration sequence must be contiguous: expected ${expected_prefix}_*.sql, found ${expected[$index]}."
done

extract_workflow_migrations() {
  local file="$1"
  grep -oE 'database/migrations/[0-9]{4}_[A-Za-z0-9_-]+\.sql' "$file" \
    | sed 's#^.*/##'
}

compare_runner() {
  local label="$1"
  shift
  local -a actual=("$@")

  if (("${#actual[@]}" != "${#expected[@]}")); then
    printf 'ERROR: %s references %d migrations; filesystem contains %d.\n' \
      "$label" "${#actual[@]}" "${#expected[@]}" >&2
    diff -u <(printf '%s\n' "${expected[@]}") <(printf '%s\n' "${actual[@]}") || true
    exit 1
  fi

  for index in "${!expected[@]}"; do
    [[ "${actual[$index]}" == "${expected[$index]}" ]] || {
      printf 'ERROR: %s migration order/content differs at position %d.\n' "$label" "$((index + 1))" >&2
      diff -u <(printf '%s\n' "${expected[@]}") <(printf '%s\n' "${actual[@]}") || true
      exit 1
    }
  done
  printf 'PASS: %s applies all %d migrations exactly once and in canonical order.\n' "$label" "${#expected[@]}"
}

mapfile -t db_refs < <(extract_workflow_migrations "$DB_WORKFLOW")
mapfile -t api_refs < <(extract_workflow_migrations "$API_WORKFLOW")
mapfile -t staging_refs < <(
  awk '
    /for migration in \\/ { capture=1 }
    capture { print }
    capture && /; do$/ { capture=0 }
  ' "$STAGING_RUNNER" \
    | grep -oE '[0-9]{4}_[A-Za-z0-9_-]+\.sql' || true
)

compare_runner "Database workflow" "${db_refs[@]}"
compare_runner "API integration workflow" "${api_refs[@]}"
compare_runner "Disposable staging runner" "${staging_refs[@]}"
