#!/bin/sh
# Normalize GitLab File variables for OpenSSH (Alpine).
# Fixes common "Load key: error in libcrypto" causes: CRLF, missing newline, BOM.
set -eu

: "${DEPLOY_SSH_KEY:?DEPLOY_SSH_KEY is required (GitLab File variable)}"
: "${DEPLOY_KNOWN_HOSTS:?DEPLOY_KNOWN_HOSTS is required (GitLab File variable)}"
: "${DEPLOY_HOST:?}"
: "${DEPLOY_USER:?}"

install -m 700 -d "$HOME/.ssh"

# Strip CR + UTF-8 BOM; ensure trailing newline
tr -d '\r' < "$DEPLOY_SSH_KEY" | sed '1s/^\xEF\xBB\xBF//' > "$HOME/.ssh/id_deploy"
# Ensure file ends with a newline (OpenSSH is picky)
[ -n "$(tail -c1 "$HOME/.ssh/id_deploy" 2>/dev/null || true)" ] && echo >> "$HOME/.ssh/id_deploy"
chmod 600 "$HOME/.ssh/id_deploy"

tr -d '\r' < "$DEPLOY_KNOWN_HOSTS" | sed '1s/^\xEF\xBB\xBF//' > "$HOME/.ssh/known_hosts"
chmod 644 "$HOME/.ssh/known_hosts"

if ! grep -q "BEGIN .*PRIVATE KEY" "$HOME/.ssh/id_deploy"; then
  echo "ERROR: DEPLOY_SSH_KEY does not look like a PEM private key." >&2
  echo "Use GitLab Variable type=File, paste the full key including BEGIN/END lines." >&2
  echo "First line now: $(head -n1 "$HOME/.ssh/id_deploy" | tr -cd '[:print:]')" >&2
  exit 1
fi

if ! ssh-keygen -y -f "$HOME/.ssh/id_deploy" >/dev/null 2>&1; then
  echo "ERROR: OpenSSH cannot read DEPLOY_SSH_KEY (libcrypto)." >&2
  echo "Recreate the key (ed25519 recommended) and re-upload as a File variable:" >&2
  echo "  ssh-keygen -t ed25519 -f deploy_key -N '' -C gitlab-deploy-remo" >&2
  echo "  # public key → server authorized_keys for gitlab-deploy" >&2
  echo "  # private key → GitLab DEPLOY_SSH_KEY (type File, environment scope)" >&2
  exit 1
fi

echo "SSH key OK: $(ssh-keygen -lf "$HOME/.ssh/id_deploy" | awk '{print $1,$2,$4}')"

export SSH="ssh -i $HOME/.ssh/id_deploy -p ${DEPLOY_PORT:-22} -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts $DEPLOY_USER@$DEPLOY_HOST"
