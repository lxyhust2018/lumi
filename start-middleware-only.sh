#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# Langfuse/Lumi middleware-only startup script
#
# Starts ONLY the middleware: PostgreSQL / Redis / ClickHouse / MinIO.
# Use this on the dedicated middleware pod after web/worker have been
# split into their own pods. web/worker pods reach these services over
# the network (via a k8s Service / pod IP), so every service here is
# configured to listen on all interfaces and require authentication.
#
# This script DOES NOT start web or worker.
#
# Default deployment mode:
#   - Exposed ports: 5432 / 6379 / 8123 / 9005 / 9000 / 9001
#   - Data dirs live on /hpfu (persistent) so middleware survives restarts.
# ============================================================

APP_DIR="${APP_DIR:-/opt/lumi}"
LOG_DIR="${LOG_DIR:-$APP_DIR/logs}"
mkdir -p "$LOG_DIR"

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

# Source user-provided env first. Secrets and overrides are preserved.
if [ -f "$APP_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$APP_DIR/.env"
  set +a
fi

# ============================================================
# Authentication defaults. Middleware is exposed on the network, so
# every service MUST require auth. Override in .env if needed.
# ============================================================
export PG_PASSWORD="${PG_PASSWORD:-lumi_password}"
export CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD:-lumi_password}"
export CLICKHOUSE_USER="${CLICKHOUSE_USER:-default}"
export MINIO_ROOT_USER="${MINIO_ROOT_USER:-admin}"
export MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-password123}"
export TZ=UTC

# ============================================================
# PostgreSQL: symlink data dir to /hpfu, listen on all interfaces,
# allow remote authenticated connections.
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

resolve_pg_conf_dir() {
  # Debian: /etc/postgresql/<ver>/main ; RHEL: same as data dir
  local c
  c=$(ls -d /etc/postgresql/*/main 2>/dev/null | sort -V | tail -n1 || true)
  [ -z "$c" ] && c=$(resolve_pg_data_dir)
  echo "$c"
}

PG_DATA_DIR=$(resolve_pg_data_dir)
PG_CONF_DIR=$(resolve_pg_conf_dir)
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
      echo "[start-middleware-only.sh] WARN: refusing to swap unexpected PG_DATA_DIR=$PG_DATA_DIR"
      ;;
  esac
fi

# Listen on all interfaces + allow remote password auth.
if [ -n "$PG_CONF_DIR" ] && [ -f "$PG_CONF_DIR/postgresql.conf" ]; then
  sed -i "s/^#*listen_addresses.*/listen_addresses = '*'/" "$PG_CONF_DIR/postgresql.conf"
  grep -q "^listen_addresses" "$PG_CONF_DIR/postgresql.conf" || echo "listen_addresses = '*'" >> "$PG_CONF_DIR/postgresql.conf"
  if [ -f "$PG_CONF_DIR/pg_hba.conf" ]; then
    grep -Eq '^host[[:space:]]+all[[:space:]]+all[[:space:]]+0\.0\.0\.0/0' "$PG_CONF_DIR/pg_hba.conf" || echo "host all all 0.0.0.0/0 md5" >> "$PG_CONF_DIR/pg_hba.conf"
    grep -Eq '^host[[:space:]]+all[[:space:]]+all[[:space:]]+::/0' "$PG_CONF_DIR/pg_hba.conf" || echo "host all all ::/0 md5" >> "$PG_CONF_DIR/pg_hba.conf"
  fi
fi

service postgresql restart > /dev/null 2>&1 || service postgresql start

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
su - postgres -c "psql -c \"ALTER USER postgres WITH PASSWORD '${PG_PASSWORD}';\"" 2>/dev/null || true

# ============================================================
# Redis: data dir symlink to /hpfu, AOF enabled, bind all interfaces,
# require auth so remote web/worker pods can connect safely.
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
  # AOF
  grep -q '^appendonly yes' "$REDIS_CONF" || \
    (sed -i 's/^appendonly .*/appendonly yes/' "$REDIS_CONF"; \
     grep -q '^appendonly yes' "$REDIS_CONF" || echo 'appendonly yes' >> "$REDIS_CONF")
  # Bind all interfaces + disable protected mode so other pods can reach Redis.
  # No password (requirepass) during the web/worker split transition, to keep the
  # in-transition worker (still on lumi-0, connecting via 127.0.0.1) unaffected.
  # IMPORTANT: passwordless Redis on 0.0.0.0 is exposed to the whole pod network —
  # restrict with a NetworkPolicy that only allows web/worker pods to reach :6379.
  sed -i 's/^bind .*/bind 0.0.0.0/' "$REDIS_CONF"
  grep -q '^bind 0.0.0.0' "$REDIS_CONF" || echo 'bind 0.0.0.0' >> "$REDIS_CONF"
  sed -i 's/^protected-mode .*/protected-mode no/' "$REDIS_CONF"
  grep -q '^protected-mode no' "$REDIS_CONF" || echo 'protected-mode no' >> "$REDIS_CONF"
  # No requirepass — matches the original start.sh Redis config (passwordless).
fi

# Stop any existing Redis (service + explicit pkill). A stale 127.0.0.1-bound
# process from a previous start.sh run can survive `service restart` and keep
# the old bind, so we force-kill it and start fresh from the edited config.
service redis-server stop > /dev/null 2>&1 || service redis stop > /dev/null 2>&1 || true
pkill -x redis-server 2>/dev/null || true
sleep 1

# Start Redis directly with the config (daemonize yes overrides any supervised
# setting so it runs in the background without relying on the service manager).
if [ -n "$REDIS_CONF" ]; then
  redis-server "$REDIS_CONF" --daemonize yes --supervised no
else
  redis-server --daemonize yes --supervised no --bind 0.0.0.0 --protected-mode no
fi

# Wait for Redis.
echo "Waiting for Redis to be ready ..."
REDIS_READY=false
for i in $(seq 1 30); do
  if redis-cli ping 2>/dev/null | grep -q PONG; then
    echo "Redis ready in ${i}s"
    REDIS_READY=true
    break
  fi
  sleep 1
done
if [ "$REDIS_READY" != "true" ]; then
  echo "Redis not ready after 30s"
  exit 1
fi

# VERIFY the running process actually bound to 0.0.0.0, not the old 127.0.0.1.
REDIS_BIND=$(redis-cli CONFIG GET bind 2>/dev/null | tail -n1 | tr -d '[:space:]' || true)
echo "Redis bind = '${REDIS_BIND}'"
if [ "$REDIS_BIND" != "0.0.0.0" ]; then
  echo "ERROR: Redis bind is '${REDIS_BIND}', expected 0.0.0.0."
  echo "  A stale 127.0.0.1-bound process is likely still running. Remote pods cannot connect."
  echo "  Run: pkill -x redis-server ; redis-server ${REDIS_CONF:-/etc/redis/redis.conf} --daemonize yes --supervised no"
  exit 1
fi

# ============================================================
# ClickHouse
# ============================================================
echo "Starting ClickHouse..."
mkdir -p "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs"
chown -R clickhouse:clickhouse "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs" 2>/dev/null || true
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

    <!-- Listen on all interfaces so web/worker pods can reach CH over the network. -->
    <listen_host>0.0.0.0</listen_host>
    <listen_try>1</listen_try>

    <users>
        <default>
            <password>${CLICKHOUSE_PASSWORD}</password>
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
  if clickhouse client --port 9005 --user default --password "$CLICKHOUSE_PASSWORD" --query "SELECT 1" >/dev/null 2>&1; then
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

# ClickHouse migrations (builds the ClickHouse schema). Skipped by default:
# this script only splits/starts middleware — the schema was already created by
# the original start.sh on first deploy and data lives on /hpfu. Set
# RUN_CH_MIGRATIONS=true only after a schema change (requires golang-migrate).
export RUN_CH_MIGRATIONS="${RUN_CH_MIGRATIONS:-false}"
if [ "$RUN_CH_MIGRATIONS" = "true" ]; then
  cd "$APP_DIR/packages/shared"
  export CLICKHOUSE_CLUSTER_ENABLED="false"
  export CLICKHOUSE_MIGRATION_URL="clickhouse://default:${CLICKHOUSE_PASSWORD}@127.0.0.1:9005/default?x-multi-statement=true"
  if command -v pnpm >/dev/null 2>&1; then
    pnpm run ch:up
  else
    npm run ch:up
  fi
else
  echo "Skipping ClickHouse migrations (schema already exists on /hpfu). Set RUN_CH_MIGRATIONS=true after schema changes."
fi

# ============================================================
# MinIO
# ============================================================
echo "Starting MinIO..."
mkdir -p "$DATA_DIR/minio"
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
# Persist effective connection info to .env for reference and for
# tooling that may run on this pod. web/worker pods should configure
# their own env to point at this pod's Service DNS / IP, not 127.0.0.1.
# ============================================================
export DATABASE_URL="postgresql://postgres:${PG_PASSWORD}@127.0.0.1:5432/langfuse"
export DIRECT_URL="$DATABASE_URL"
export REDIS_HOST="127.0.0.1"
export CLICKHOUSE_URL="http://127.0.0.1:8123"

cat > "$APP_DIR/.env" <<EOF
DATABASE_URL="$DATABASE_URL"
DIRECT_URL="$DIRECT_URL"
REDIS_HOST="$REDIS_HOST"
CLICKHOUSE_URL="$CLICKHOUSE_URL"
CLICKHOUSE_USER="$CLICKHOUSE_USER"
CLICKHOUSE_PASSWORD="$CLICKHOUSE_PASSWORD"
LANGFUSE_S3_EVENT_UPLOAD_BUCKET="lumi-events"
LANGFUSE_S3_EVENT_UPLOAD_REGION="us-east-1"
LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="http://127.0.0.1:9000"
LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="$MINIO_ROOT_USER"
LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD"
LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="true"
PG_PASSWORD="$PG_PASSWORD"
MINIO_ROOT_USER="$MINIO_ROOT_USER"
MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD"
EOF
chmod 600 "$APP_DIR/.env"

cd "$APP_DIR"

# ============================================================
# Database migrations (Postgres schema). Run here so web/worker pods
# can start without migrating. Set RUN_MIGRATIONS=false to skip.
# ============================================================
# Database migrations (Postgres schema). Skipped by default: the schema was
# already created by the original start.sh and data lives on /hpfu. Set
# RUN_MIGRATIONS=true only after a schema change.
export RUN_MIGRATIONS="${RUN_MIGRATIONS:-false}"
if [ "$RUN_MIGRATIONS" = "true" ]; then
  echo "Running database migrations..."
  npx prisma migrate deploy --schema=packages/shared/prisma/schema.prisma
else
  echo "Skipping database migrations (schema already exists on /hpfu). Set RUN_MIGRATIONS=true after schema changes."
fi

echo ""
echo "============================================================"
echo "Middleware is up. Services listen on all interfaces:"
echo "  PostgreSQL : 5432  (user=postgres, db=langfuse, password=\$PG_PASSWORD)"
echo "  Redis      : 6379  (no password — bind 0.0.0.0, restrict with NetworkPolicy)"
echo "  ClickHouse : 8123 (http) / 9005 (tcp)  (user=default, password=\$CLICKHOUSE_PASSWORD)"
echo "  MinIO      : 9000 (api) / 9001 (console)  (user=\$MINIO_ROOT_USER)"
echo ""
echo "From web/worker pods, set (replace <mw-svc> with this pod's Service DNS):"
echo "  DATABASE_URL=postgresql://postgres:\$PG_PASSWORD@<mw-svc>:5432/langfuse"
echo "  REDIS_HOST=<mw-svc>   (no REDIS_AUTH — passwordless during migration)"
echo "  CLICKHOUSE_URL=http://<mw-svc>:8123  CLICKHOUSE_PASSWORD=\$CLICKHOUSE_PASSWORD"
echo "  LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT=http://<mw-svc>:9000"
echo "============================================================"

# Keep the container alive: middleware processes run as daemons/services,
# so the entrypoint must stay in the foreground. Replace with your platform's
# process supervisor if it manages these services itself.
exec tail -f /dev/null
