#!/usr/bin/env bash
# Wait until Postgres accepts connections *and* finishes recovery.
set -euo pipefail

host="${1:-postgres}"
port="${2:-5432}"
user="${3:-rwms}"
retries="${4:-60}"

echo "waiting for postgres at ${host}:${port} (user=${user})"

i=1
while [[ "$i" -le "$retries" ]]; do
  if pg_isready -h "$host" -p "$port" -U "$user" >/dev/null 2>&1; then
    # Extra readiness: run a trivial query when psql is available
    if command -v psql >/dev/null 2>&1; then
      if PGPASSWORD="${POSTGRES_PASSWORD:-rwms}" psql -h "$host" -p "$port" -U "$user" -d postgres -c 'SELECT 1' >/dev/null 2>&1; then
        echo "postgres ready"
        exit 0
      fi
    else
      echo "postgres ready (pg_isready)"
      exit 0
    fi
  fi
  sleep 1
  i=$((i + 1))
done

echo "postgres not ready after ${retries}s" >&2
exit 1
