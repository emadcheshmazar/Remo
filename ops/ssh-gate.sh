#!/usr/bin/env bash
# Forced-command gate for the deploy SSH key.
# Install in authorized_keys as:
#   restrict,command="/opt/rwms/ops/ssh-gate.sh" ssh-ed25519 AAAA... gitlab-deploy-rwms
#
# Only allowlisted deploy operations are executed; everything else is denied.
set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-/opt/rwms}"
ORIGINAL="${SSH_ORIGINAL_COMMAND:-}"

deny() {
  printf 'ssh-gate: denied: %s\n' "${1:-unspecified}" >&2
  exit 1
}

[[ -n "$ORIGINAL" ]] || deny "empty command"

# Allow: extract tarball into DEPLOY_PATH
#   mkdir -p '/opt/rwms' && tar xzf - -C '/opt/rwms'
if [[ "$ORIGINAL" =~ ^mkdir\ -p\ \'([^\']+)\'\ \&\&\ tar\ xzf\ -\ -C\ \'([^\']+)\'$ ]]; then
  target1="${BASH_REMATCH[1]}"
  target2="${BASH_REMATCH[2]}"
  [[ "$target1" == "$DEPLOY_PATH" && "$target2" == "$DEPLOY_PATH" ]] \
    || deny "tar target outside deploy path"
  mkdir -p "$DEPLOY_PATH"
  exec tar xzf - -C "$DEPLOY_PATH"
fi

# Allow: cd PATH && [DEPLOY_TARGET=...] ./ops/deploy.sh <cmd> ...
# Also allows the CI wrapper: ... update 'TAG'; rc=$?; docker logout ...; exit $rc
if [[ "$ORIGINAL" =~ ^cd\ \'([^\']+)\'\ \&\&\ (DEPLOY_TARGET=(development|production)\ )?(\./ops/deploy\.sh)\ (env|update|rollback|status|verify|backup)(.*)$ ]]; then
  [[ "${BASH_REMATCH[1]}" == "$DEPLOY_PATH" ]] || deny "cd outside deploy path"
  exec bash -lc "$ORIGINAL"
fi

# Allow: docker login / logout (password via stdin for login)
if [[ "$ORIGINAL" =~ ^docker\ login(\ |$) ]]; then
  exec bash -lc "$ORIGINAL"
fi
if [[ "$ORIGINAL" =~ ^docker\ logout ]]; then
  exec bash -lc "$ORIGINAL"
fi

deny "$ORIGINAL"
