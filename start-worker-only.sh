#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# Langfuse/Lumi worker-only startup script
#
# Starts ONLY the Langfuse worker process.
# Use this when web and middleware have been split into separate pods.
#
# This script DOES NOT:
#   - start web
#   - listen on an HTTP port
#   - start PostgreSQL / Redis / ClickHouse / MinIO
#   - run database or ClickHouse migrations by default
#   - build Next.js
#
# Typical usage:
#   bash /opt/lumi/start-worker-only.sh
#
# If sharing an existing middleware pod:
#   MIDDLEWARE_HOST=172.16.217.133 bash /opt/lumi/start-worker-only.sh
# ============================================================

APP_DIR="${APP_DIR:-/opt/lumi}"
DATA_DIR="${DATA_DIR:-/hpfu/lumi-data}"
LOG_DIR="${LOG_DIR:-$APP_DIR/logs}"
mkdir -p "$LOG_DIR" "$DATA_DIR"

# Load runtime env first. Values below only fill missing defaults unless
# MIDDLEWARE_HOST is explicitly supplied.
if [ -f "$APP_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$APP_DIR/.env"
  set +a
fi

# Stable generated secrets from web/full startup, if present. Source this after
# .env so placeholder secrets in .env do not override the stable ones.
SECRETS_FILE="$DATA_DIR/langfuse-secrets.env"
if [ -f "$SECRETS_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$SECRETS_FILE"
  set +a
fi

rand_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

# Keep secrets stable if this worker pod is the first process that starts.
if [ -z "${NEXTAUTH_SECRET:-}" ] || [ "${NEXTAUTH_SECRET:-}" = "your-super-secret-key" ]; then
  export NEXTAUTH_SECRET="$(rand_hex)"
fi
if [ -z "${SALT:-}" ] || [ "${SALT:-}" = "your-salt-key-1234567890123456" ]; then
  export SALT="$(rand_hex)"
fi
cat > "$SECRETS_FILE" <<EOF
NEXTAUTH_SECRET="$NEXTAUTH_SECRET"
SALT="$SALT"
EOF
chmod 600 "$SECRETS_FILE"

# If MIDDLEWARE_HOST is supplied, intentionally point every middleware client at
# that shared middleware pod/service. This is useful for test/staging pods that
# share one middleware stack.
if [ -n "${MIDDLEWARE_HOST:-}" ]; then
  export DATABASE_URL="postgresql://postgres:${PG_PASSWORD:-lumi_password}@${MIDDLEWARE_HOST}:5432/langfuse"
  export DIRECT_URL="$DATABASE_URL"
  export REDIS_HOST="$MIDDLEWARE_HOST"
  export CLICKHOUSE_URL="http://${MIDDLEWARE_HOST}:8123"
  export LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="http://${MIDDLEWARE_HOST}:9000"
fi

# Defaults for local/all-in-one or pre-populated .env deployments.
export DATABASE_URL="${DATABASE_URL:-postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse}"
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
export REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
export REDIS_PORT="${REDIS_PORT:-6379}"
export CLICKHOUSE_URL="${CLICKHOUSE_URL:-http://127.0.0.1:8123}"
export CLICKHOUSE_USER="${CLICKHOUSE_USER:-default}"
export CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD:-lumi_password}"

export LANGFUSE_S3_EVENT_UPLOAD_BUCKET="${LANGFUSE_S3_EVENT_UPLOAD_BUCKET:-lumi-events}"
export LANGFUSE_S3_EVENT_UPLOAD_REGION="${LANGFUSE_S3_EVENT_UPLOAD_REGION:-us-east-1}"
export LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="${LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT:-http://127.0.0.1:9000}"
export LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="${LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID:-admin}"
export LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="${LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY:-password123}"
export LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="${LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE:-true}"

# Worker does not expose a web port, but some shared code expects these URL vars.
export PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH:-/siflow/auriga/skyinfer/xyli05/lumi/v1/3000}"
PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH%/}"
export PUBLIC_BASE_PATH
export PUBLIC_URL="${PUBLIC_URL:-https://siflow-auriga.siflow.cn${PUBLIC_BASE_PATH}}"
PUBLIC_URL="${PUBLIC_URL%/}"
export PUBLIC_URL
export NEXTAUTH_URL="${NEXTAUTH_URL:-${PUBLIC_URL}/}"
export NEXT_PUBLIC_BASE_PATH="${NEXT_PUBLIC_BASE_PATH:-$PUBLIC_BASE_PATH}"

# Optional fast-fail connectivity checks. Set CHECK_MIDDLEWARE=false to skip.
check_tcp() {
  local name="$1" host="$2" port="$3"
  if command -v nc >/dev/null 2>&1; then
    if ! nc -z "$host" "$port" >/dev/null 2>&1; then
      echo "ERROR: cannot connect to ${name} at ${host}:${port}"
      exit 1
    fi
    echo "${name} reachable at ${host}:${port}"
  fi
}

if [ "${CHECK_MIDDLEWARE:-true}" = "true" ]; then
  check_tcp "Redis" "$REDIS_HOST" "$REDIS_PORT"
  # PostgreSQL and MinIO hosts may be embedded in URLs. Keep checks lightweight
  # and explicit only when MIDDLEWARE_HOST is supplied.
  if [ -n "${MIDDLEWARE_HOST:-}" ]; then
    check_tcp "PostgreSQL" "$MIDDLEWARE_HOST" "5432"
    check_tcp "ClickHouse" "$MIDDLEWARE_HOST" "8123"
    check_tcp "MinIO" "$MIDDLEWARE_HOST" "9000"
  fi
fi

cd "$APP_DIR"

echo "🚀 Starting Langfuse Worker only..."
echo "  DATABASE_URL=$DATABASE_URL"
echo "  REDIS_HOST=$REDIS_HOST"
echo "  CLICKHOUSE_URL=$CLICKHOUSE_URL"
echo "  S3_ENDPOINT=$LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT"

exec npx turbo run start --filter=worker
