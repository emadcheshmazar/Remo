#!/usr/bin/env bash
# Deploy controller for RWMS (development + production).
#
# Set DEPLOY_TARGET=development|production (default: production).
#
# Commands:
#   env                 Build/refresh .env (secrets via stdin as KEY=VALUE lines)
#   update <tag>        Backup → pull → up → health → auto-rollback on failure
#   rollback [tag]      Restore previous (or given) image tag
#   status              Compose ps + recent health
#   verify              Health check only
#   backup              Database dump only
#
# Usage examples:
#   DEPLOY_TARGET=development printf 'SECRET_KEY=...\n' | ./ops/deploy.sh env
#   DEPLOY_TARGET=production  ./ops/deploy.sh update 1.2.3
#   ./ops/deploy.sh rollback
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"

log "deploy target=${DEPLOY_TARGET} env_file=${DEPLOY_ENV_FILE}"

STATE_DIR="${ROOT_DIR}/ops/state"
PREV_TAG_FILE="${STATE_DIR}/previous_tag"
CUR_TAG_FILE="${STATE_DIR}/current_tag"

usage() {
  sed -n '2,16p' "$0" | sed 's/^# \?//'
  exit "${1:-0}"
}

cmd_env() {
  require_cmd awk
  [[ -f "$ENV_EXAMPLE" ]] || die "missing ${ENV_EXAMPLE}"
  [[ -f "$DEPLOY_ENV_FILE" ]] || die "missing ${DEPLOY_ENV_FILE}"

  mkdir -p "$(dirname "$ENV_FILE")" "$STATE_DIR"

  # Seed from example if .env does not exist yet
  if [[ ! -f "$ENV_FILE" ]]; then
    cp "$ENV_EXAMPLE" "$ENV_FILE"
    log "created ${ENV_FILE} from ${DEPLOY_ENV_FILE##*/} template (${ENV_EXAMPLE})"
  fi

  # Apply non-secret production defaults. Image coordinates are owned by
  # `update` / `rollback` — do not reset them from production.env placeholders
  # once a real deploy has written them.
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    key="${line%%=*}"
    value="${line#*=}"
    key="$(echo "$key" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [[ -n "$key" ]] || continue
    case "$key" in
      IMAGE_TAG|BACKEND_IMAGE|FRONTEND_IMAGE)
        if grep -qE "^${key}=" "$ENV_FILE"; then
          continue
        fi
        ;;
    esac
    upsert_env "$ENV_FILE" "$key" "$value"
  done < "$DEPLOY_ENV_FILE"

  # Secrets from stdin (KEY=VALUE). Empty values are ignored so we never wipe
  # an existing on-server secret when CI omits an optional var.
  if [[ ! -t 0 ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
      key="${line%%=*}"
      value="${line#*=}"
      key="$(echo "$key" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
      [[ -n "$key" ]] || continue
      [[ -n "$value" ]] || continue
      upsert_env "$ENV_FILE" "$key" "$value"
    done
  fi

  # First deploy: generate required secrets if still empty (do not overwrite existing)
  _env_val() {
    local k="$1" line
    line="$(grep -E "^${k}=" "$ENV_FILE" 2>/dev/null | tail -n1 || true)"
    printf '%s' "${line#*=}"
  }
  _gen_secret() {
    if command -v openssl >/dev/null 2>&1; then
      openssl rand -hex 32
    else
      tr -dc 'A-Za-z0-9' </dev/urandom | head -c 48
    fi
  }
  if [[ -z "$(_env_val SECRET_KEY)" ]]; then
    upsert_env "$ENV_FILE" "SECRET_KEY" "$(_gen_secret)"
    warn "SECRET_KEY was empty — generated on server (back up .env offline). Prefer GitLab Variable SECRET_KEY."
  fi
  if [[ -z "$(_env_val POSTGRES_PASSWORD)" ]]; then
    upsert_env "$ENV_FILE" "POSTGRES_PASSWORD" "$(_gen_secret)"
    warn "POSTGRES_PASSWORD was empty — generated on server (back up .env offline). Prefer GitLab Variable POSTGRES_PASSWORD."
  fi

  chmod 600 "$ENV_FILE"
  ok ".env ready at ${ENV_FILE}"
}

set_image_tag() {
  local tag="$1"
  [[ -n "$tag" ]] || die "image tag required"
  load_dotenv "$ENV_FILE"
  local ns registry project backend_image frontend_image
  registry="${CI_REGISTRY:-${REGISTRY_HOST:-}}"
  ns="${REGISTRY_NAMESPACE:-}"
  project="${PROJECT_NAME:-rwms}"

  if [[ -z "$registry" || -z "$ns" ]]; then
    die "CI_REGISTRY (or REGISTRY_HOST) and REGISTRY_NAMESPACE must be set in .env"
  fi

  backend_image="${registry}/${ns}/${project}-backend:${tag}"
  frontend_image="${registry}/${ns}/${project}-frontend:${tag}"

  upsert_env "$ENV_FILE" "IMAGE_TAG" "$tag"
  upsert_env "$ENV_FILE" "BACKEND_IMAGE" "$backend_image"
  upsert_env "$ENV_FILE" "FRONTEND_IMAGE" "$frontend_image"
  upsert_env "$ENV_FILE" "CI_REGISTRY" "$registry"
  upsert_env "$ENV_FILE" "REGISTRY_NAMESPACE" "$ns"
  upsert_env "$ENV_FILE" "PROJECT_NAME" "$project"

  # Keep shell in sync (compose otherwise keeps stale exported values)
  export IMAGE_TAG="$tag"
  export BACKEND_IMAGE="$backend_image"
  export FRONTEND_IMAGE="$frontend_image"
  export CI_REGISTRY="$registry"
  export REGISTRY_NAMESPACE="$ns"
  export PROJECT_NAME="$project"
  log "images → backend=$BACKEND_IMAGE frontend=$FRONTEND_IMAGE"
}

remember_tag() {
  local new_tag="$1"
  mkdir -p "$STATE_DIR"
  if [[ -f "$CUR_TAG_FILE" ]]; then
    cp "$CUR_TAG_FILE" "$PREV_TAG_FILE"
  fi
  printf '%s\n' "$new_tag" > "$CUR_TAG_FILE"
}

cmd_update() {
  local tag="${1:-}"
  [[ -n "$tag" ]] || die "usage: deploy.sh update <tag>"
  require_cmd docker curl
  [[ -f "$ENV_FILE" ]] || die "missing ${ENV_FILE} — run deploy.sh env first"
  [[ -f "$COMPOSE_FILE" ]] || die "missing ${COMPOSE_FILE}"

  local previous=""
  [[ -f "$CUR_TAG_FILE" ]] && previous="$(cat "$CUR_TAG_FILE")"

  log "update → tag=${tag} (previous=${previous:-none})"
  set_image_tag "$tag"

  if ! docker info >/dev/null 2>&1; then
    die "cannot access docker.sock as $(id -un). On the server run: sudo usermod -aG docker $(id -un) && then re-login / retry deploy"
  fi

  # Best-effort DB backup before pull/restart
  if compose ps --status running db >/dev/null 2>&1; then
    "${OPS_DIR}/scripts/backup-db.sh" >/dev/null || warn "pre-update backup failed; continuing"
  else
    warn "db not running yet — skipping pre-update backup"
  fi

  log "pulling images"
  compose pull backend frontend

  ensure_remo_ai_network

  log "starting stack"
  compose up -d --remove-orphans

  if "${OPS_DIR}/scripts/healthcheck.sh"; then
    remember_tag "$tag"
    ok "deployed ${tag}"
    return 0
  fi

  warn "health failed after update to ${tag}"
  if [[ -n "$previous" && "$previous" != "$tag" ]]; then
    warn "auto-rollback → ${previous}"
    cmd_rollback "$previous"
    die "update ${tag} failed; rolled back to ${previous}"
  fi
  die "update ${tag} failed; no previous tag to roll back to"
}

cmd_rollback() {
  local tag="${1:-}"
  if [[ -z "$tag" ]]; then
    [[ -f "$PREV_TAG_FILE" ]] || die "no previous tag recorded"
    tag="$(cat "$PREV_TAG_FILE")"
  fi
  [[ -n "$tag" ]] || die "rollback tag empty"
  require_cmd docker curl

  log "rollback → ${tag}"
  set_image_tag "$tag"
  compose pull backend frontend
  compose up -d --remove-orphans
  "${OPS_DIR}/scripts/healthcheck.sh"
  remember_tag "$tag"
  ok "rolled back to ${tag}"
}

cmd_status() {
  require_cmd docker
  [[ -f "$ENV_FILE" ]] || die "missing ${ENV_FILE}"
  compose ps
  echo
  if [[ -f "$CUR_TAG_FILE" ]]; then
    echo "current_tag=$(cat "$CUR_TAG_FILE")"
  fi
  if [[ -f "$PREV_TAG_FILE" ]]; then
    echo "previous_tag=$(cat "$PREV_TAG_FILE")"
  fi
  echo "health_url=$(resolve_health_url)"
  if curl -fsS --max-time 5 "$(resolve_health_url)"; then
    echo
  else
    warn "health endpoint not OK"
  fi
}

cmd_verify() {
  require_cmd curl
  "${OPS_DIR}/scripts/healthcheck.sh"
}

cmd_backup() {
  "${OPS_DIR}/scripts/backup-db.sh"
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    env)      cmd_env "$@" ;;
    update)   cmd_update "$@" ;;
    rollback) cmd_rollback "$@" ;;
    status)   cmd_status "$@" ;;
    verify)   cmd_verify "$@" ;;
    backup)   cmd_backup "$@" ;;
    -h|--help|help|"") usage 0 ;;
    *) die "unknown command: ${cmd}" ;;
  esac
}

main "$@"
