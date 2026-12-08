#!/usr/bin/env bash
# Shared helpers for ops scripts. Source this file; do not execute it.
# shellcheck shell=bash

set -euo pipefail

OPS_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_DIR="$(cd "${OPS_LIB_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${OPS_DIR}/.." && pwd)"

COMPOSE_FILE="${COMPOSE_FILE:-${ROOT_DIR}/compose/app.yml}"
# Server template lives under deploy/ — app root `.env.example` is local-only
ENV_EXAMPLE="${ENV_EXAMPLE:-${ROOT_DIR}/deploy/.env.example}"
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"
BACKUP_DIR="${BACKUP_DIR:-${ROOT_DIR}/ops/backups}"
HEALTH_URL="${HEALTH_URL:-}"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-2}"

log()  { printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
ok()   { log "OK: $*"; }
warn() { log "WARN: $*" >&2; }
die()  { log "ERROR: $*" >&2; exit 1; }

# develop | production — selects deploy/<target>.env
DEPLOY_TARGET="${DEPLOY_TARGET:-production}"
case "$DEPLOY_TARGET" in
  develop|development) DEPLOY_TARGET="development" ;;
  production|prod)     DEPLOY_TARGET="production" ;;
  *) die "DEPLOY_TARGET must be development|production (got: ${DEPLOY_TARGET})" ;;
esac
DEPLOY_ENV_FILE="${DEPLOY_ENV_FILE:-${ROOT_DIR}/deploy/${DEPLOY_TARGET}.env}"

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "missing required command: $cmd"
  done
}

compose() {
  # Compose prefers shell env over --env-file. Clear image keys so .env wins
  # after set_image_tag updates the file (avoids stale BACKEND_IMAGE from load_dotenv).
  env -u BACKEND_IMAGE -u FRONTEND_IMAGE -u IMAGE_TAG \
    docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

load_dotenv() {
  # Export KEY=VALUE lines; skip comments/blank. Values may be quoted.
  local file="$1"
  [[ -f "$file" ]] || return 0
  local line key value
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    key="${line%%=*}"
    value="${line#*=}"
    key="$(echo "$key" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [[ -n "$key" ]] || continue
    value="${value%\"}"
    value="${value#\"}"
    value="${value%\'}"
    value="${value#\'}"
    export "$key=$value"
  done < "$file"
}

upsert_env() {
  # upsert_env FILE KEY VALUE — rewrite or append KEY=VALUE
  local file="$1" key="$2" value="$3"
  local tmp
  tmp="$(mktemp)"
  if [[ -f "$file" ]] && grep -qE "^${key}=" "$file"; then
    awk -v k="$key" -v v="$value" '
      BEGIN { done=0 }
      $0 ~ ("^" k "=") { print k "=" v; done=1; next }
      { print }
      END { if (!done) print k "=" v }
    ' "$file" > "$tmp"
  else
    [[ -f "$file" ]] && cat "$file" > "$tmp"
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  fi
  mv "$tmp" "$file"
}

resolve_health_url() {
  if [[ -n "${HEALTH_URL}" ]]; then
    printf '%s\n' "$HEALTH_URL"
    return
  fi
  load_dotenv "$ENV_FILE"
  local host port
  host="${PUBLIC_HEALTH_HOST:-127.0.0.1}"
  port="${BACKEND_PORT:-8080}"
  printf 'http://%s:%s/health\n' "$host" "$port"
}

ensure_remo_ai_network() {
  # Shared bridge for Remo backend ↔ Side AI (TaskMaker). Both compose files mark it external.
  if docker network inspect remo-ai >/dev/null 2>&1; then
    return 0
  fi
  log "creating docker network remo-ai"
  docker network create remo-ai >/dev/null
}
