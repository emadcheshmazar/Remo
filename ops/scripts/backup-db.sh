#!/usr/bin/env bash
# Dump PostgreSQL from the production compose stack into ops/backups/.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCRIPT_DIR}/../lib/common.sh"

require_cmd docker
[[ -f "$ENV_FILE" ]] || die "missing ${ENV_FILE} — run ./ops/deploy.sh env first"
[[ -f "$COMPOSE_FILE" ]] || die "missing compose file: ${COMPOSE_FILE}"

load_dotenv "$ENV_FILE"
db_user="${POSTGRES_USER:-rwms}"
db_name="${POSTGRES_DB:-rwms}"
keep_last="${BACKUP_KEEP_LAST:-30}"

mkdir -p "$BACKUP_DIR"
ts="$(date -u +%Y%m%d_%H%M%S)"
container_path="/tmp/rwms_${ts}.dump"
host_path="${BACKUP_DIR}/rwms_${ts}.dump"

log "backing up database ${db_name} → ${host_path}"
compose exec -T db pg_dump -U "$db_user" -Fc -d "$db_name" -f "$container_path"
compose cp "db:${container_path}" "$host_path"
compose exec -T db rm -f "$container_path"

[[ -s "$host_path" ]] || die "backup file is empty: ${host_path}"
ok "backup saved: ${host_path} ($(wc -c < "$host_path") bytes)"

# Retention
mapfile -t old < <(ls -1t "$BACKUP_DIR"/rwms_*.dump 2>/dev/null | tail -n +"$((keep_last + 1))" || true)
if [[ "${#old[@]}" -gt 0 ]]; then
  rm -f "${old[@]}"
  log "pruned ${#old[@]} old backup(s); keeping last ${keep_last}"
fi

# Emit path for callers (deploy.sh stores previous tag alongside)
printf '%s\n' "$host_path"
