#!/bin/bash
fuser -k 3000/tcp > /dev/null 2>&1
fuser -k 3001/tcp > /dev/null 2>&1
mkdir -p /root/workspace/lumi/logs

# ============================================================
# 持久化目录：所有运行时数据 & 备份都放在 /hpfu 挂载盘
# ============================================================
export DATA_DIR=/hpfu/lumi-data
export BACKUP_DIR=/hpfu/lumi-backup
mkdir -p \
  "$DATA_DIR/postgres" \
  "$DATA_DIR/clickhouse" \
  "$DATA_DIR/clickhouse-logs" \
  "$DATA_DIR/redis" \
  "$DATA_DIR/minio" \
  "$BACKUP_DIR/postgres" \
  "$BACKUP_DIR/clickhouse" \
  "$BACKUP_DIR/minio"

# ---- PostgreSQL: 把数据目录软链到 /hpfu ----
# 兼容 Debian (/var/lib/postgresql/<ver>/main) 与 RHEL (/var/lib/pgsql/<ver>/data)
resolve_pg_data_dir() {
  local d
  d=$(ls -d /var/lib/postgresql/*/main 2>/dev/null | sort -V | tail -n1)
  [ -z "$d" ] && d=$(ls -d /var/lib/pgsql/*/data 2>/dev/null | sort -V | tail -n1)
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
  # sanity: 只在确认路径形如 /var/lib/.../{main,data} 时才删，避免变量异常时误删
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

# ---- Redis: 数据目录软链到 /hpfu，并启用 AOF 持久化 ----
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
REDIS_CONF=$(ls /etc/redis/redis.conf /etc/redis.conf 2>/dev/null | head -n1)
if [ -n "$REDIS_CONF" ]; then
  grep -q '^appendonly yes' "$REDIS_CONF" || \
    (sed -i 's/^appendonly .*/appendonly yes/' "$REDIS_CONF"; \
     grep -q '^appendonly yes' "$REDIS_CONF" || echo 'appendonly yes' >> "$REDIS_CONF")
fi


# ---- PostgreSQL: 修复历史遗留的不安全 symlink ----
# 注意：如果 PG 正在运行，不要动 postmaster.pid。
postgres_live_process_exists() {
  ps -eo stat=,user=,comm= | awk '
    $1 !~ /^Z/ && $2 == "postgres" && $3 == "postgres" { found=1 }
    END { exit found ? 0 : 1 }
  '
}
if [ -L "$DATA_DIR/postgres/postmaster.pid" ]; then
  if postgres_live_process_exists; then
    echo "[start.sh] ERROR: PostgreSQL is running while postmaster.pid is still a symlink."
    echo "[start.sh] Please stop PostgreSQL first, then remove the unsafe symlink."
    exit 1
  else
    echo "[start.sh] Removing unsafe symlink: $DATA_DIR/postgres/postmaster.pid"
    rm -f "$DATA_DIR/postgres/postmaster.pid"
  fi
fi

if [ -L "$DATA_DIR/postgres/pg_stat_tmp" ]; then
  if postgres_live_process_exists; then
    echo "[start.sh] WARN: PostgreSQL is running; skip removing pg_stat_tmp symlink"
  else
    echo "[start.sh] Removing pg_stat_tmp symlink"
    rm -f "$DATA_DIR/postgres/pg_stat_tmp"
    mkdir -p "$DATA_DIR/postgres/pg_stat_tmp"
    chown postgres:postgres "$DATA_DIR/postgres/pg_stat_tmp" 2>/dev/null || true
  fi
fi

if ! postgres_live_process_exists; then
  chown -R postgres:postgres "$DATA_DIR/postgres" 2>/dev/null || true
else
  echo "[start.sh] PostgreSQL is running; skip recursive chown on PGDATA"
fi
wait_for_postgres() {
  local max_wait="${1:-120}"
  local i

  echo "Waiting for PostgreSQL to be ready ..."
  for i in $(seq 1 "$max_wait"); do
    if pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
      echo "PostgreSQL ready in ${i}s"
      return 0
    fi
    sleep 1
  done

  echo "[start.sh] ERROR: PostgreSQL not ready after ${max_wait}s"
  echo "[start.sh] Last PostgreSQL log lines:"
  tail -n 80 /var/log/postgresql/postgresql-*-main.log 2>/dev/null || true
  return 1
}

if pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
  echo "PostgreSQL already ready"
elif postgres_live_process_exists; then
  echo "PostgreSQL process exists but is not ready; waiting instead of starting another instance"
  wait_for_postgres 180 || exit 1
else
  echo "Starting PostgreSQL..."
  service postgresql start || true
  wait_for_postgres 180 || exit 1
fi

service redis-server start

echo "Starting ClickHouse..."
mkdir -p "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs"
chown -R clickhouse:clickhouse "$DATA_DIR/clickhouse" "$DATA_DIR/clickhouse-logs" 2>/dev/null || true
export TZ=UTC
cat << EOF > /root/workspace/lumi/clickhouse-config.xml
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
/usr/local/bin/clickhouse server --config-file=/root/workspace/lumi/clickhouse-config.xml --daemon

# 等 CK 真正可服务，最多 60s（冷启动/GPFS 加载需要时间）
echo "Waiting for ClickHouse to be ready ..."
for i in $(seq 1 60); do
  if clickhouse client --port 9005 --user default --password lumi_password \
       --query "SELECT 1" >/dev/null 2>&1; then
    echo "ClickHouse ready in ${i}s"
    break
  fi
  sleep 1
done

# ck建表
cd /root/workspace/lumi/packages/shared
export CLICKHOUSE_CLUSTER_ENABLED="false"
export CLICKHOUSE_MIGRATION_URL="clickhouse://default:lumi_password@127.0.0.1:9005/default?x-multi-statement=true"
pnpm run ch:up

echo "Starting MinIO..."
mkdir -p "$DATA_DIR/minio"
export MINIO_ROOT_USER="admin"
export MINIO_ROOT_PASSWORD="password123"
pkill minio
nohup /usr/local/bin/minio server "$DATA_DIR/minio" \
    --address ":9000" \
    --console-address ":9001" \
    > /root/workspace/lumi/logs/minio.log 2>&1 &

echo "MinIO started. API on 9000, Console on 9001."
sleep 3
echo "Creating MinIO Bucket..."
mc alias set myminio http://127.0.0.1:9000 admin password123 > /dev/null 2>&1
mc mb myminio/lumi-events > /dev/null 2>&1
mc anonymous set public myminio/lumi-events > /dev/null 2>&1
echo "MinIO started. API on 9000, Console on 9001. Bucket 'lumi-events' is ready."

cat << 'EOF' > /root/workspace/lumi/.env
DATABASE_URL="postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse"
DIRECT_URL="postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse"
REDIS_HOST="127.0.0.1"
CLICKHOUSE_URL="http://127.0.0.1:8123"
CLICKHOUSE_USER="default"
CLICKHOUSE_PASSWORD="lumi_password"
LANGFUSE_S3_EVENT_UPLOAD_BUCKET="lumi-events"
LANGFUSE_S3_EVENT_UPLOAD_REGION="us-east-1"
LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="http://127.0.0.1:9000"
LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="admin"
LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="password123"
LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="true"
NEXTAUTH_URL="https://console.siflow.cn/siflow/auriga/vscs/skyinfer/xyli05/lumi/proxy/3000/"
NEXTAUTH_SECRET="your-super-secret-key"
SALT="your-salt-key-1234567890123456"
HOSTNAME="0.0.0.0"
NEXT_PUBLIC_BASE_PATH="/siflow/auriga/vscs/skyinfer/xyli05/lumi/proxy/3000"
PORT=3001
EOF

sleep 5
cd /root/workspace/lumi
set -a
source .env
set +a

# 等 PG 真正可连，最多 60s
wait_for_postgres 60 || exit 1

export DATABASE_URL="postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse"
export DIRECT_URL="postgresql://postgres:lumi_password@127.0.0.1:5432/langfuse"
export REDIS_HOST="127.0.0.1"
export CLICKHOUSE_URL="http://127.0.0.1:8123"
export CLICKHOUSE_USER="default"
export CLICKHOUSE_PASSWORD="lumi_password"

export LANGFUSE_S3_EVENT_UPLOAD_BUCKET="lumi-events"
export LANGFUSE_S3_EVENT_UPLOAD_REGION="us-east-1"
export LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT="http://127.0.0.1:9000"
export LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID="admin"
export LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="password123"
export LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE="true"

export NEXTAUTH_URL="https://console.siflow.cn/siflow/auriga/vscs/skyinfer/xyli05/lumi/proxy/3000/"
export NEXTAUTH_SECRET="your-super-secret-key"
export SALT="your-salt-key-1234567890123456"
export HOSTNAME="0.0.0.0"

# 1. 核心前缀配置
export NEXT_PUBLIC_BASE_PATH="/siflow/auriga/vscs/skyinfer/xyli05/lumi/proxy/3000"

echo "Running Database Migrations..."
npx prisma migrate deploy --schema=packages/shared/prisma/schema.prisma

if [ "$ROLE" = "worker" ]; then
  echo "🚀 Starting Langfuse Worker..."
  nohup npm run worker > /root/workspace/lumi/logs/worker.log 2>&1 &
else
  echo "🚀 Rebuilding Langfuse Web to inject basePath (This may take a minute)..."

  npm run build || pnpm run build
  
  echo "🛡️ Creating and starting internal Bridge Proxy..."
  cat << 'EOF' > bridge.js
const http = require('http');
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH;
http.createServer((req, res) => {
  const targetPath = BASE_PATH + (req.url === '/' ? '' : req.url);
  const proxyReq = http.request({
    hostname: '127.0.0.1', port: 3001, path: targetPath, method: req.method, headers: req.headers
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });
  req.pipe(proxyReq, { end: true });
}).listen(3000, () => console.log('Bridge is listening on 3000 and forwarding to 3001'));
EOF

  # 将 Bridge 跑在后台，接管 3000 端口
  nohup node bridge.js > /root/workspace/lumi/logs/bridge.log 2>&1 &
  
  echo "🌐 Starting Langfuse Web on port 3001..."
  # 【关键修复 3】让出 3000 端口，把实际应用跑在 3001
  export PORT=3001 
  nohup npm run start > /root/workspace/lumi/logs/web.log 2>&1 &
fi

# ---- PostgreSQL watchdog: 保守模式 ----
# 原则：
# 1. pg_isready 失败不等于 PG 死亡；
# 2. 不删除 postmaster.pid；
# 3. 只在确认没有非僵尸 postgres 进程时才尝试启动；
# 4. 使用 flock 防止多个 watchdog 同时运行。
(
  flock -n 9 || {
    echo "[$(date)] Another PG watchdog is already running, exit" >> /root/workspace/lumi/logs/pg-watchdog.log
    exit 0
  }

  echo "[$(date)] PG watchdog started in conservative mode" >> /root/workspace/lumi/logs/pg-watchdog.log

  FAIL_COUNT=0

  while true; do
    sleep 30

    if pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
      FAIL_COUNT=0
      continue
    fi

    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "[$(date)] PG not ready (count=$FAIL_COUNT)" >> /root/workspace/lumi/logs/pg-watchdog.log

    # 连续 10 次失败，也就是约 5 分钟，才进一步判断。
    if [ "$FAIL_COUNT" -lt 10 ]; then
      continue
    fi

    if postgres_live_process_exists; then
      echo "[$(date)] PostgreSQL process exists but is not ready; do not restart" >> /root/workspace/lumi/logs/pg-watchdog.log
      FAIL_COUNT=0
      continue
    fi

    echo "[$(date)] No live PostgreSQL process found, starting service" >> /root/workspace/lumi/logs/pg-watchdog.log
    service postgresql start >> /root/workspace/lumi/logs/pg-watchdog.log 2>&1

    # 启动后给它恢复时间，不要马上进入下一轮重启。
    for i in $(seq 1 120); do
      if pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
        echo "[$(date)] PostgreSQL restarted and ready after ${i}s" >> /root/workspace/lumi/logs/pg-watchdog.log
        FAIL_COUNT=0
        break
      fi
      sleep 1
    done

    if ! pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
      echo "[$(date)] PostgreSQL still not ready after restart attempt; stop auto-restarting for 10 minutes" >> /root/workspace/lumi/logs/pg-watchdog.log
      sleep 600
      FAIL_COUNT=0
    fi
  done
) 9>/tmp/lumi-pg-watchdog.lock &