#!/bin/bash
fuser -k 3000/tcp > /dev/null 2>&1
fuser -k 3001/tcp > /dev/null 2>&1
mkdir -p /root/workspace/lumi/logs

service postgresql start
service redis-server start

echo "Starting ClickHouse..."
mkdir -p /var/lib/clickhouse
export TZ=UTC
cat << 'EOF' > /root/workspace/lumi/clickhouse-config.xml
<clickhouse>
    <logger>
        <level>information</level>
        <console>1</console>
        <log>/root/workspace/lumi/clickhouse-server.log</log>
    </logger>
    
    <http_port>8123</http_port>
    <tcp_port>9005</tcp_port>
    <path>/var/lib/clickhouse/</path>
    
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
sleep 5

# ck建表
cd /root/workspace/lumi/packages/shared
export CLICKHOUSE_CLUSTER_ENABLED="false"
export CLICKHOUSE_MIGRATION_URL="clickhouse://default:lumi_password@127.0.0.1:9005/default?x-multi-statement=true"
pnpm run ch:up

echo "Starting MinIO..."
mkdir -p /data/minio
export MINIO_ROOT_USER="admin"
export MINIO_ROOT_PASSWORD="password123"
pkill minio
nohup /usr/local/bin/minio server /data/minio \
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
  # 【关键修复 1】必须重新 build，把长前缀刻进静态资源里！
  # 根据你之前的日志，如果你的 web 目录在 /root/workspace/lumi/web，建议进目录执行 build，或者在当前目录跑。这里以 pnpm/npm 通用逻辑为例：
  npm run build || pnpm run build
  
  echo "🛡️ Creating and starting internal Bridge Proxy..."
  # 【关键修复 2】直接用 shell 脚本动态生成一个 bridge.js 补丁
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
  sleep 5
  nohup node bridge.js > /root/workspace/lumi/logs/bridge.log 2>&1 &
fi