#!/usr/bin/env bash
# Probe the public health endpoint until it succeeds or retries are exhausted.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCRIPT_DIR}/../lib/common.sh"

url="$(resolve_health_url)"
retries="${1:-$HEALTH_RETRIES}"
interval="${2:-$HEALTH_INTERVAL}"

log "health check → ${url} (retries=${retries}, interval=${interval}s)"

i=1
while [[ "$i" -le "$retries" ]]; do
  if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
    ok "health check passed (${url})"
    exit 0
  fi
  warn "attempt ${i}/${retries} failed"
  sleep "$interval"
  i=$((i + 1))
done

die "health check failed after ${retries} attempts: ${url}"
