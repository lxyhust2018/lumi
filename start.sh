#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# Langfuse/Lumi startup script for Siflow research deployment
#
# Default deployment mode:
#   - Siflow base url: ON
#   - Exposed port: 3000
#   - Public URL: https://siflow-auriga.siflow.cn/siflow/auriga/skyinfer/xyli05/lumi/v1/3000
#   - Bridge proxy: OFF by default. Enable only for legacy proxy/root-path mode.
# ============================================================

APP_DIR="${APP_DIR:-/opt/lumi}"
LOG_DIR="${LOG_DIR:-$APP_DIR/logs}"
mkdir -p "$LOG_DIR"

# Kill stale processes on both possible web ports.
if command -v fuser >/dev/null 2>&1; then
  fuser -k 3000/tcp > /dev/null 2>&1 || true
  fuser -k 3001/tcp > /dev/null 2>&1 || true
fi

# ============================================================
# Persistent dirs: all runtime data and backups live on /hpfu.
# ============================================================
export DATA_DIR="${DATA_DIR:-/hpfu/lumi-data}"
export BACKUP_DIR="${BACKUP_DIR:-/hpfu/lumi-backup}"
mkdir -p \
  "$DATA_DIR/postgres" \
  "$DATA_DIR/clickhouse" \
  "$DATA_DIR/clickhouse-logs" \
  "$DATA_DIR/redis" \
  "$DATA_DIR/minio" \
  "$BACKUP_DIR/postgres" \
  "$BACKUP_DIR/clickhouse" \
  "$BACKUP_DIR/minio"

# Source user-provided env first. Values below may intentionally override
# deployment-specific URL/base-path settings, but secrets and optional knobs are preserved.
if [ -f "$APP_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$APP_DIR/.env"
  set +a
fi

export ROLE="${ROLE:-web}"
export REBUILD_ON_START="${REBUILD_ON_START:-false}"
export USE_BRIDGE="${USE_BRIDGE:-false}"

# ============================================================
# Public URL / base path for research deployment.
# ============================================================
export PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH:-/siflow/auriga/skyinfer/xyli05/lumi/v1/3000}"
PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH%/}"
export PUBLIC_BASE_PATH

export PUBLIC_URL="${PUBLIC_URL:-https://siflow-auriga.siflow.cn${PUBLIC_BASE_PATH}}"
PUBLIC_URL="${PUBLIC_URL%/}"
export PUBLIC_URL

# Langfuse/Next.js public URL settings.
export NEXTAUTH_URL="${PUBLIC_URL}/"
export NEXT_PUBLIC_BASE_PATH="${PUBLIC_BASE_PATH}"
export HOSTNAME="0.0.0.0"

# ============================================================
# Stable secrets. Preserve existing .env values unless missing/placeholder.
# ============================================================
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

# ============================================================
# PostgreSQL: symlink data dir to /hpfu.
# Compatible with Debian (/var/lib/postgresql/<ver>/main)
# and RHEL (/var/lib/pgsql/<ver>/data).
# ============================================================
resolve_pg_data_dir() {
  local d
  d=$(ls -d /var/lib/postgresql/*/main 2>/dev/null | sort -V | tail -n1 || true)
  [ -z "$d" ] && d=$(ls -d /var/lib/pgsql/*/data 2>/dev/null | sort -V | tail -n1 || true)
  [ -z "$d" ] && [ -d /var/lib/pgsql/data ] && d=/var/lib/pgsql/data
  [ -z "$d" ] && [ -d /var/lib/postgresql/data ] && d=/var/lib/postgresql/data
  echo "$d"
}

PG_DATA_DIR=$(resolve_pg_data_dir)
if [ -n "$PG_DATA_DIR" ] && [ ! -L "$PG_DATA_DIR" ]; then
  service postgresql stop > /dev/null 2>&1 || true
  if [ -d "$PG_DATA_DIR" ] && [ -z "$(ls -A "$DATA_DIR/postgres" 2>/dev/null)" ]; then
    cp -a "$PG_DATA_DIR"/. "$DATA_DIR/postgres"/
  fi
  case "$PG_DATA_DIR" in
    /var/lib/postgresql/*/main|/var/lib/pgsql/*/data|/var/lib/postgresql/data|/var/lib/pgsql/data)
      rm -rf "$PG_DATA_DIR"
      ln -s "$DATA_DIR/postgres" "$PG_DATA_DIR"
      chown -h postgres:postgres "$PG_DATA_DIR" 2>/dev/null || true
      chown -R postgres:postgres "$DATA_DIR/postgres" 2>/dev/null || true
      ;;
    *)
      echo "[start.sh] WARN: refusing to swap unexpected PG_DATA_DIR=$PG_DATA_DIR"
      ;;
  esac
fi

# ============================================================
# Redis: data dir symlink to /hpfu, AOF enabled.
# ============================================================
if [ ! -L /var/lib/redis ]; then
  service redis-server stop > /dev/null 2>&1 || service redis stop > /dev/null 2>&1 || true
  if [ -d /var/lib/redis ] && [ -z "$(ls -A "$DATA_DIR/redis" 2>/dev/null)" ]; then
    cp -a /var/lib/redis/. "$DATA_DIR/redis"/ 2>/dev/null || true
  fi
  rm -rf /var/lib/redis
  ln -s "$DATA_DIR/redis" /var/lib/redis
  chown -h redis:redis /var/lib/redis 2>/dev/null || true
  chown -R redis:redis "$DATA_DIR/redis" 2>/dev/null || true
fi
REDIS_CONF=$(ls /etc/redis/redis.conf /etc/redis.conf 2>/dev/null | head -n1 || true)
if [ -n "$REDIS_CONF" ]; then
  grep -q '^appendonly yes' "$REDIS_CONF" || \
    (sed -i 's/^appendonly .*/appendonly yes/' "$REDIS_CONF"; \
     grep -q '^appendonly yes' "$REDIS_CONF" || echo 'appendonly yes' >> "$REDIS_CONF")
fi

service postgresql start
service redis-server start || service redis start

# Wait for PostgreSQL.
echo "Waiting for PostgreSQL to be ready ..."
PG_READY=false
for i in $(seq 1 30); do
  if pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
    echo "PostgreSQL ready in ${i}s"
    PG_READY=true
    break
  fi
  sleep 1
done
if [ "$PG_READY" != "true" ]; then
  echo "PostgreSQL not ready after 30s"
  exit 1
fi

# Ensure database/password exist for clean environments.
su - postgres -c "psql -tc \"SELECT 1 FROM pg_database WHERE datname='langfuse'\" | grep -q 1 || createdb langfuse" 2>/dev/null || true
su - postgres -c "psql -c \"ALTER USER postgres WITH PASSWORD 'lumi_password';\"" 2>/dev/null || true

# ============================================================
# ClickHouse
# ============================================================
echo "Starting ClickHouse..."
mkdir -p "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs"
chown -R clickhouse:clickhouse "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs" 2>/dev/null || true
export TZ=UTC
cat << EOF > "$APP_DIR/clickhouse-config.xml"
<clickhouse>
    <logger>
        <level>information</level>
        <console>1</console>
        <log>${DATA_DIR}/clickhouse-logs/clickhouse-server.log</log>
    </logger>

    <http_port>8123</http_port>
    <tcp_port>9005</tcp_port>
    <path>${DATA_DIR}/clickhouse/</path>

    <users>
        <default>
            <password>lumi_password</password>
            <networks>
                <ip>0.0.0.0</ip>
                <ip>::/0</ip>
            </networks>
            <profile>default</profile>
            <quota>default</quota>
        </default>
    </users>

    <profiles>
        <default/>
    </profiles>

    <quotas>
        <default/>
    </quotas>
</clickhouse>
EOF

pkill -f "clickhouse server" >/dev/null 2>&1 || true
/usr/local/bin/clickhouse server --config-file="$APP_DIR/clickhouse-config.xml" --daemon

echo "Waiting for ClickHouse to be ready ..."
CK_READY=false
for i in $(seq 1 60); do
  if clickhouse client --port 9005 --user default --password lumi_password --query "SELECT 1" >/dev/null 2>&1; then
    echo "ClickHouse ready in ${i}s"
    CK_READY=true
    break
  fi
  sleep 1
done
if [ "$CK_READY" != "true" ]; then
  echo "ClickHouse not ready after 60s"
  exit 1
fi

# ClickHouse migrations.
cd "$APP_DIR/packages/shared"
export CLICKHOUSE_CLUSTER_ENABLED="false"
export CLICKHOUSE_MIGRATION_URL="clickhouse://default:lumi_password@127.0.0.1:9005/default?x-multi-statement=true"
if command -v pnpm >/dev/null 2>&1; then
  pnpm run ch:up
else
  npm run ch:up
fi

# ============================================================
# MinIO
# ============================================================
echo "Starting MinIO..."
mkdir -p "$DATA_DIR/minio"
export MINIO_ROOT_USER="${MINIO_ROOT_USER:-admin}"
export MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-password123}"
pkill minio >/dev/null 2>&1 || true
nohup /usr/local/bin/minio server "$DATA_DIR/minio" \
  --address ":9000" \
  --console-address ":9001" \
  > "$LOG_DIR/minio.log" 2>&1 &

echo "MinIO started. API on 9000, Console on 9001."
sleep 3
echo "Creating MinIO bucket..."
mc alias set myminio http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" > /dev/null 2>&1 || true
mc mb myminio/lumi-events > /dev/null 2>&1 || true
mc anonymous set public myminio/lumi-events > /dev/null 2>&1 || true
echo "MinIO bucket 'lumi-events' is ready."

# ============================================================
# Langfuse env
# ============================================================
export DATABASE_URL="${DATABASE_URL:-postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse}"
export DIRECT_URL="${DIRECT_URL:-postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse}"
export REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
export CLICKHOUSE_URL="${CLICKHOUSE_URL:-http://127.0.0.1:8123}"
export CLICKHOUSE_USER="${CLICKHOUSE_USER:-default}"
export CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD:-lumi_password}"

export LANGFUSE_S3_EVENT_UPLOAD_BUCKET="${LANGFUSE_S3_EVENT_UPLOAD_BUCKET:-lumi-events}"
export LANGFUSE_S3_EVENT_UPLOAD_REGION="${LANGFUSE_S3_EVENT_UPLOAD_REGION:-us-east-1}"
export LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="${LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT:-http://127.0.0.1:9000}"
export LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="${LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID:-$MINIO_ROOT_USER}"
export LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="${LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY:-$MINIO_ROOT_PASSWORD}"
export LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="${LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE:-true}"

cd "$APP_DIR"

# Persist/update .env for tooling and future manual runs. Existing .env is sourced above;
# this file records the effective research-deployment runtime values.
cat > "$APP_DIR/.env" <<EOF
DATABASE_URL="$DATABASE_URL"
DIRECT_URL="$DIRECT_URL"
REDIS_HOST="$REDIS_HOST"
CLICKHOUSE_URL="$CLICKHOUSE_URL"
CLICKHOUSE_USER="$CLICKHOUSE_USER"
CLICKHOUSE_PASSWORD="$CLICKHOUSE_PASSWORD"
LANGFUSE_S3_EVENT_UPLOAD_BUCKET="$LANGFUSE_S3_EVENT_UPLOAD_BUCKET"
LANGFUSE_S3_EVENT_UPLOAD_REGION="$LANGFUSE_S3_EVENT_UPLOAD_REGION"
LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="$LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT"
LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="$LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID"
LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="$LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY"
LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="$LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE"
NEXTAUTH_URL="$NEXTAUTH_URL"
NEXTAUTH_SECRET="$NEXTAUTH_SECRET"
SALT="$SALT"
HOSTNAME="$HOSTNAME"
NEXT_PUBLIC_BASE_PATH="$NEXT_PUBLIC_BASE_PATH"
EOF
chmod 600 "$APP_DIR/.env"

set -a
# shellcheck disable=SC1090
source "$APP_DIR/.env"
set +a

# Database migrations.
echo "Running database migrations..."
npx prisma migrate deploy --schema=packages/shared/prisma/schema.prisma

if [ "$ROLE" = "worker" ]; then
  echo "🚀 Starting Langfuse Worker..."
  exec npm run worker
fi

echo "🚀 Starting Langfuse Web..."

# Build only when requested or when .next is missing. Rebuilding on every start is slow.
if [ "$REBUILD_ON_START" = "true" ] || [ ! -d "$APP_DIR/.next" ]; then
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
  exec npm run start
else
  echo "🌐 Running Langfuse Web directly on port 3000. Use Siflow base url ON."
  export PORT=3000
  exec npm run start
fi
