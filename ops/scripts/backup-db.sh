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

# Retention — keep newest $keep_last dumps
mapfile -t all_dumps < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'rwms_*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -nr | awk '{print $2}')
if [[ "${#all_dumps[@]}" -gt "$keep_last" ]]; then
  old=("${all_dumps[@]:$keep_last}")
  rm -f "${old[@]}"
  log "pruned ${#old[@]} old backup(s); keeping last ${keep_last}"
fi

# Emit path for callers (deploy.sh stores previous tag alongside)
printf '%s\n' "$host_path"
