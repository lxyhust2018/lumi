#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# Langfuse/Lumi process-only startup script
#
# Use this when PostgreSQL / Redis / ClickHouse / MinIO are already
# managed by another process/pod and their data dirs live on shared mounts.
# This script DOES NOT start or mutate middleware services.
#
# Default deployment mode:
#   - Siflow base url: ON
#   - Exposed port: 3000
#   - Public URL: https://siflow-auriga.siflow.cn/siflow/auriga/skyinfer/xyli05/lumi/v1/3000
# ============================================================

APP_DIR="${APP_DIR:-/opt/lumi}"
LOG_DIR="${LOG_DIR:-$APP_DIR/logs}"
DATA_DIR="${DATA_DIR:-/hpfu/lumi-data}"
mkdir -p "$LOG_DIR" "$DATA_DIR"

# Source existing env first. Deployment-specific values below may override URL/basePath,
# but secrets and middleware connection overrides are preserved.
if [ -f "$APP_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$APP_DIR/.env"
  set +a
fi

# Stable generated secrets from the full startup script, if present.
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

# Role: web or worker.
export ROLE="${ROLE:-web}"

# Whether to kill any stale local web process on the target ports before starting.
export KILL_STALE_PORTS="${KILL_STALE_PORTS:-true}"

# Whether to run DB migrations before starting the process.
# Keep false for a pure process restart; set RUN_MIGRATIONS=true after schema changes.
export RUN_MIGRATIONS="${RUN_MIGRATIONS:-false}"

# Whether to rebuild Next.js before starting.
# Keep false for normal restarts; set true after frontend/basePath changes.
export REBUILD_ON_START="${REBUILD_ON_START:-false}"

# Optional compatibility bridge. Default false for Siflow base-url deployments.
export USE_BRIDGE="${USE_BRIDGE:-false}"

# Research deployment public URL/base path.
export PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH:-/siflow/auriga/skyinfer/xyli05/lumi/v1/3000}"
PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH%/}"
export PUBLIC_BASE_PATH

export PUBLIC_URL="${PUBLIC_URL:-https://siflow-auriga.siflow.cn${PUBLIC_BASE_PATH}}"
PUBLIC_URL="${PUBLIC_URL%/}"
export PUBLIC_URL

export NEXTAUTH_URL="${NEXTAUTH_URL:-${PUBLIC_URL}/}"
export NEXT_PUBLIC_BASE_PATH="${NEXT_PUBLIC_BASE_PATH:-$PUBLIC_BASE_PATH}"
export HOSTNAME="${HOSTNAME:-0.0.0.0}"

# Middleware connection defaults. Override these in .env or deployment env if middleware
# runs in another pod/host instead of localhost.
export DATABASE_URL="${DATABASE_URL:-postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse}"
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
export REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
export CLICKHOUSE_URL="${CLICKHOUSE_URL:-http://127.0.0.1:8123}"
export CLICKHOUSE_USER="${CLICKHOUSE_USER:-default}"
export CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD:-lumi_password}"

export LANGFUSE_S3_EVENT_UPLOAD_BUCKET="${LANGFUSE_S3_EVENT_UPLOAD_BUCKET:-lumi-events}"
export LANGFUSE_S3_EVENT_UPLOAD_REGION="${LANGFUSE_S3_EVENT_UPLOAD_REGION:-us-east-1}"
export LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="${LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT:-http://127.0.0.1:9000}"
export LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="${LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID:-admin}"
export LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="${LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY:-password123}"
export LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="${LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE:-true}"

# Generate stable secrets only if absent/placeholder.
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

cd "$APP_DIR"

if [ "$KILL_STALE_PORTS" = "true" ] && command -v fuser >/dev/null 2>&1; then
  if [ "$USE_BRIDGE" = "true" ]; then
    fuser -k 3000/tcp > /dev/null 2>&1 || true
    fuser -k 3001/tcp > /dev/null 2>&1 || true
  else
    fuser -k "${PORT:-3000}/tcp" > /dev/null 2>&1 || true
  fi
fi

if [ "$RUN_MIGRATIONS" = "true" ]; then
  echo "Running database migrations..."
  npx prisma migrate deploy --schema=packages/shared/prisma/schema.prisma
else
  echo "Skipping database migrations. Set RUN_MIGRATIONS=true after schema changes."
fi

if [ "$ROLE" = "worker" ]; then
  echo "🚀 Starting Langfuse Worker only..."
  exec npm run worker
fi

if [ "$REBUILD_ON_START" = "true" ] || [ ! -d "$APP_DIR/web/.next" ]; then
  echo "🔧 Building Langfuse Web for basePath=${NEXT_PUBLIC_BASE_PATH} ..."
  npm run build || pnpm run build
else
  echo "🔧 Skipping build. Set REBUILD_ON_START=true after code/basePath changes."
fi

if [ "$USE_BRIDGE" = "true" ]; then
  echo "🛡️ Starting optional bridge proxy on 3000 -> 3001..."
  cat << 'EOF' > "$APP_DIR/bridge.js"
const http = require('http');
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/$/, '');

function withBasePath(url) {
  if (!BASE_PATH) return url;
  if (url === BASE_PATH || url.startsWith(BASE_PATH + '/')) return url;
  return BASE_PATH + (url === '/' ? '' : url);
}

http.createServer((req, res) => {
  const targetPath = withBasePath(req.url || '/');
  const proxyReq = http.request({
    hostname: '127.0.0.1',
    port: 3001,
    path: targetPath,
    method: req.method,
    headers: req.headers,
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });
  proxyReq.on('error', err => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`Bridge proxy error: ${err.message}`);
  });
  req.pipe(proxyReq, { end: true });
}).listen(3000, () => {
  console.log(`Bridge is listening on 3000 and forwarding to 3001 with basePath=${BASE_PATH}`);
});
EOF
  nohup node "$APP_DIR/bridge.js" > "$LOG_DIR/bridge.log" 2>&1 &
  export PORT=3001
  echo "🌐 Starting Langfuse Web on port 3001 behind bridge..."
  exec npm run start
fi

export PORT="${PORT:-3000}"
echo "🌐 Starting Langfuse Web only on port ${PORT}. Use Siflow base url ON."
#exec npm run start
exec npx turbo run start --filter=web
