# Remo — مدارک بررسی قبل از طراحی دسترسی Docker

منبع: ریپوی محصول Remo  
هدف: مشخص شدن مسیرها، Compose و Environment قبل از طراحی دسترسی Docker روی سرور

---

## ۱) `ops/lib/common.sh` — مسیرها و قرارداد Environment

این فایل توسط `ops/deploy.sh` و اسکریپت‌های زیر `ops/scripts/` سورس می‌شود.

### مسیرهای محاسبه‌شده

| متغیر | مقدار پیش‌فرض | معنی |
|--------|----------------|------|
| `OPS_LIB_DIR` | `…/ops/lib` | پوشهٔ همین فایل |
| `OPS_DIR` | `…/ops` | ریشهٔ ops |
| `ROOT_DIR` | ریشهٔ deploy روی سرور (`DEPLOY_PATH`) | جایی که tar باز می‌شود |
| `COMPOSE_FILE` | `$ROOT_DIR/compose/app.yml` | تنها Compose استقرار |
| `ENV_EXAMPLE` | `$ROOT_DIR/.env.example` | الگوی اولیهٔ `.env` |
| `ENV_FILE` | `$ROOT_DIR/.env` | env واقعی سرور (شامل Secret؛ در git نیست) |
| `BACKUP_DIR` | `$ROOT_DIR/ops/backups` | dumpهای DB |
| `DEPLOY_TARGET` | `production` (قابل override) | `development` یا `production` |
| `DEPLOY_ENV_FILE` | `$ROOT_DIR/deploy/${DEPLOY_TARGET}.env` | تنظیمات غیرمحرمانهٔ همان محیط |

### قرارداد `DEPLOY_TARGET`

- `develop` / `development` → `development` → فایل `deploy/development.env`
- `production` / `prod` → `production` → فایل `deploy/production.env`
- مقدار دیگر → fail

### فراخوانی Docker Compose

```bash
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
```

یعنی روی سرور همیشه:

- Compose: `compose/app.yml`
- Env: `.env` در ریشهٔ `DEPLOY_PATH`
- Secretها داخل `.env` هستند، نه داخل فایل‌های `deploy/*.env`

### Health

اگر `HEALTH_URL` ست نباشد:

`http://${PUBLIC_HEALTH_HOST:-127.0.0.1}:${BACKEND_PORT:-8080}/health`

### متن کامل `ops/lib/common.sh`

```bash
#!/usr/bin/env bash
# Shared helpers for ops scripts. Source this file; do not execute it.
# shellcheck shell=bash

set -euo pipefail

OPS_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_DIR="$(cd "${OPS_LIB_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${OPS_DIR}/.." && pwd)"

COMPOSE_FILE="${COMPOSE_FILE:-${ROOT_DIR}/compose/app.yml}"
ENV_EXAMPLE="${ENV_EXAMPLE:-${ROOT_DIR}/.env.example}"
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
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

load_dotenv() {
  local file="$1"
  [[ -f "$file" ]] || return 0
  local line key value
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    key="${line%%=*}"
    value="${line#*=}"
    key="$(echo "$key" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    [[ -n "$key" ]] || continue
    value="${value%\"}"; value="${value#\"}"
    value="${value%\'}"; value="${value#\'}"
    export "$key=$value"
  done < "$file"
}

upsert_env() {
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
```

---

## ۲) `compose/` — فایل‌های Compose استقرار

داخل `compose/` فقط یک فایل است:

| فایل | نقش |
|------|-----|
| `compose/app.yml` | استک سرور برای **هر دو** محیط develop و production |
| `docker-compose.yml` (ریشه) | فقط لوکال/لپ‌تاپ؛ روی سرور ارسال و استفاده نمی‌شود |

جداسازی محیط‌ها با `COMPOSE_PROJECT_NAME` و پورت/دامنه در `deploy/*.env` است، نه با دو فایل Compose جدا.

### سرویس‌ها

| سرویس | ایمیج | پورت میزبان (از env) |
|--------|--------|----------------------|
| `db` | `postgres:16-alpine` | منتشر نمی‌شود (فقط شبکهٔ داخلی) |
| `backend` | `${BACKEND_IMAGE}` (اجباری) | `${BACKEND_PORT:-8080}:8000` |
| `frontend` | `${FRONTEND_IMAGE}` (اجباری) | `${FRONTEND_PORT:-3210}:3000` |

نکات برای طراحی دسترسی Docker:

- کاربر deploy باید بتواند `docker compose` و `docker login/logout/pull` بزند.
- Volume نام‌دار: `postgres_data`
- Network: `internal` (bridge)
- Health بک‌اند از داخل کانتینر روی `http://127.0.0.1:8000/health`
- Health استقرار از بیرون (از `common.sh`) روی پورت میزبان backend

### متن کامل `compose/app.yml`

```yaml
# Deployed stack (develop + production) — registry images, no bind mounts.
# Local laptop stack: ../docker-compose.yml
name: ${COMPOSE_PROJECT_NAME:-rwms}

services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-rwms}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB:-rwms}
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-rwms}"]
      interval: 5s
      timeout: 5s
      retries: 10
    networks:
      - internal

  backend:
    image: ${BACKEND_IMAGE:?BACKEND_IMAGE is required}
    restart: unless-stopped
    environment:
      APP_ENV: ${APP_ENV:-production}
      DATABASE_URL: postgresql+asyncpg://${POSTGRES_USER:-rwms}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-rwms}
      SECRET_KEY: ${SECRET_KEY:?SECRET_KEY is required}
      CORS_ORIGINS: ${CORS_ORIGINS}
      ADMIN_USERNAME: ${ADMIN_USERNAME:-admin}
      ADMIN_PASSWORD: ${ADMIN_PASSWORD:-}
      WEB_CONCURRENCY: ${WEB_CONCURRENCY:-2}
    ports:
      - "${BACKEND_PORT:-8080}:8000"
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "python -c \"import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')\""]
      interval: 10s
      timeout: 5s
      retries: 6
      start_period: 20s
    networks:
      - internal

  frontend:
    image: ${FRONTEND_IMAGE:?FRONTEND_IMAGE is required}
    restart: unless-stopped
    environment:
      NODE_ENV: production
      NEXT_PUBLIC_API_URL: ${NEXT_PUBLIC_API_URL}
    ports:
      - "${FRONTEND_PORT:-3210}:3000"
    depends_on:
      backend:
        condition: service_healthy
    networks:
      - internal

volumes:
  postgres_data:

networks:
  internal:
    driver: bridge
```

---

## ۳) `deploy/*.env` — فقط تنظیمات غیرمحرمانه

رمزها و Secretها اینجا نیستند. از GitLab CI Variables (با Environment scope) می‌آیند و داخل `.env` سرور نوشته می‌شوند:

`SECRET_KEY`, `POSTGRES_PASSWORD`, `ADMIN_PASSWORD`, `REGISTRY_PASS`, …

### `deploy/development.env` (شاخهٔ `develop`)

```env
PROJECT_NAME=rwms
APP_ENV=development
COMPOSE_PROJECT_NAME=rwms-dev

DOMAIN=dev.rwms.example.com
TLS_MODE=off
PUBLIC_HEALTH_HOST=127.0.0.1
BACKEND_PORT=8080
FRONTEND_PORT=3210

CORS_ORIGINS=https://dev.rwms.example.com
NEXT_PUBLIC_API_URL=https://api-dev.rwms.example.com
POSTGRES_USER=rwms
POSTGRES_DB=rwms
ADMIN_USERNAME=admin
WEB_CONCURRENCY=1
BACKUP_KEEP_LAST=10
HEALTH_RETRIES=30
HEALTH_INTERVAL=2

IMAGE_TAG=develop
BACKEND_IMAGE=registry.dariasystem.com/bi/rwms-backend:develop
FRONTEND_IMAGE=registry.dariasystem.com/bi/rwms-frontend:develop
CI_REGISTRY=registry.dariasystem.com
REGISTRY_NAMESPACE=bi
```

### `deploy/production.env` (شاخهٔ `master` / تگ نسخه)

```env
PROJECT_NAME=rwms
APP_ENV=production
COMPOSE_PROJECT_NAME=rwms

DOMAIN=rwms.example.com
TLS_MODE=off
PUBLIC_HEALTH_HOST=127.0.0.1
BACKEND_PORT=8080
FRONTEND_PORT=3210

CORS_ORIGINS=https://rwms.example.com
NEXT_PUBLIC_API_URL=https://api.rwms.example.com
POSTGRES_USER=rwms
POSTGRES_DB=rwms
ADMIN_USERNAME=admin
WEB_CONCURRENCY=2
BACKUP_KEEP_LAST=30
HEALTH_RETRIES=30
HEALTH_INTERVAL=2

IMAGE_TAG=latest
BACKEND_IMAGE=registry.dariasystem.com/bi/rwms-backend:latest
FRONTEND_IMAGE=registry.dariasystem.com/bi/rwms-frontend:latest
CI_REGISTRY=registry.dariasystem.com
REGISTRY_NAMESPACE=bi
```

> `DOMAIN` / `CORS_ORIGINS` / `NEXT_PUBLIC_API_URL` هنوز placeholder هستند و باید با دامنهٔ واقعی عوض شوند.  
> `NEXT_PUBLIC_API_URL` در **زمان build** داخل ایمیج فرانت می‌رود.

---

## جمع‌بندی برای طراحی دسترسی Docker

فرض مسیر روی سرور (نمونه):

```text
$DEPLOY_PATH/
├── .env                 # Secret + تنظیمات نهایی (مالک: کاربر deploy، chmod 600)
├── .env.example
├── compose/app.yml      # تنها Compose استقرار
├── deploy/
│   ├── development.env
│   └── production.env
└── ops/
    ├── deploy.sh
    ├── ssh-gate.sh
    ├── lib/common.sh
    └── scripts/
```

| محیط | `DEPLOY_TARGET` | Compose project | پورت‌های فعلی در env |
|------|-----------------|-----------------|----------------------|
| develop | `development` | `rwms-dev` | backend `8080`, frontend `3210` |
| production | `production` | `rwms` | backend `8080`, frontend `3210` |

اگر هر دو محیط روی **یک هاست** باشند، یا `DEPLOY_PATH` جدا لازم است یا حداقل پورت‌ها در یکی از envها باید فرق کند تا conflict نشود.

دستورهای ضروری کاربر deploy روی Docker:

1. `docker compose -f compose/app.yml --env-file .env …`
2. `docker login` / `docker logout`
3. `docker compose pull` / `up -d` / `ps` / `exec` (برای backup)

گروه `docker` عملاً نزدیک root است؛ برای کلید CI بهتر است در نهایت با `ops/ssh-gate.sh` محدود شود.
