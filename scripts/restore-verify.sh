#!/bin/bash
# ============================================================
# Lumi 恢复演练脚本：在临时实例里把最新备份恢复一遍并对账
#
# 不挂 cron。建议在以下事件后手动跑一次：
#   1) 合入新的 ClickHouse migration 或 Prisma migration
#   2) 升级 PostgreSQL / ClickHouse 大版本
#   3) 改动 scripts/backup.sh 之后
#   4) 季度兜底（每 3 个月）
#
# 做了什么：
#   - 起一个独立的临时 PG（端口 5433，PGDATA=/tmp/lumi-verify-pg）
#   - 起一个独立的临时 CK（端口 8124/9006，path=/tmp/lumi-verify-ch）
#   - 临时 PG 直接 pg_restore 全量 dump
#   - 临时 CK 先跑仓库 migrations（pnpm run ch:up）建 schema，
#     再灌入 trace 三表的 Native 数据
#   - 跑健康检查 SQL：
#       PG dataset 四表行数 = 源端
#       CK trace 三表行数 = 源端
#       max(updated_at)/max(timestamp) 与源端一致
#   - 通过则写 last-verified.txt；失败留临时实例日志和数据，方便排查
#
# 用法：
#   bash scripts/restore-verify.sh [<TS>]
#     <TS> 不传则用 last-success.txt 中的最新备份
#
# 完成后清理：
#   bash scripts/restore-verify.sh --cleanup
# ============================================================
set -euo pipefail

REPO_ROOT=${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}
BACKUP_ROOT=${BACKUP_DIR:-/hpfu/lumi-backup}
WORK_DIR=${WORK_DIR:-/tmp/lumi-verify}

# 源端连接（用于读取 count、max 等指标做对账）
SRC_PG_HOST=${SRC_PG_HOST:-127.0.0.1}
SRC_PG_PORT=${SRC_PG_PORT:-5432}
SRC_PG_USER=${SRC_PG_USER:-postgres}
SRC_PG_DB=${SRC_PG_DB:-langfuse}
SRC_PG_PASSWORD=${SRC_PG_PASSWORD:-lumi_password}

SRC_CH_HOST=${SRC_CH_HOST:-127.0.0.1}
SRC_CH_PORT=${SRC_CH_PORT:-9005}
SRC_CH_USER=${SRC_CH_USER:-default}
SRC_CH_PASSWORD=${SRC_CH_PASSWORD:-lumi_password}
SRC_CH_DB=${SRC_CH_DB:-default}

# 临时实例端口
V_PG_PORT=${V_PG_PORT:-5433}
V_CH_HTTP=${V_CH_HTTP:-8124}
V_CH_TCP=${V_CH_TCP:-9006}
V_PG_DB=lumi_verify
V_PG_USER=postgres
V_PG_PASSWORD=verify_password
V_CH_USER=default
V_CH_PASSWORD=verify_password

CH_CORE_TABLES=(traces observations scores)
PG_DATASET_TABLES=(datasets dataset_items dataset_runs dataset_run_items)

ERRORS=0
log()  { echo "[$(date -Is)] $*"; }
fail() { log "FAIL: $*"; ERRORS=$((ERRORS+1)); }

src_pg() {
  PGPASSWORD="$SRC_PG_PASSWORD" psql -h "$SRC_PG_HOST" -p "$SRC_PG_PORT" \
    -U "$SRC_PG_USER" -d "$SRC_PG_DB" -tAc "$@"
}
src_ch() {
  clickhouse client --host "$SRC_CH_HOST" --port "$SRC_CH_PORT" \
    --user "$SRC_CH_USER" --password "$SRC_CH_PASSWORD" "$@"
}
v_pg() {
  PGPASSWORD="$V_PG_PASSWORD" psql -h 127.0.0.1 -p "$V_PG_PORT" \
    -U "$V_PG_USER" -d "$V_PG_DB" -tAc "$@"
}
v_ch() {
  clickhouse client --host 127.0.0.1 --port "$V_CH_TCP" \
    --user "$V_CH_USER" --password "$V_CH_PASSWORD" "$@"
}

# ============================================================
# cleanup 子命令：销毁临时实例
# ============================================================
cleanup() {
  log "cleaning up verify instances ..."
  [ -f "$WORK_DIR/pg.pid" ] && kill "$(cat "$WORK_DIR/pg.pid")" 2>/dev/null || true
  [ -f "$WORK_DIR/ch.pid" ] && kill "$(cat "$WORK_DIR/ch.pid")" 2>/dev/null || true
  sleep 2
  rm -rf "$WORK_DIR"
  log "cleanup done."
}
if [ "${1:-}" = "--cleanup" ]; then cleanup; exit 0; fi

# ============================================================
# 1) 选定要演练的备份时间戳
# ============================================================
TS=${1:-$(cat "$BACKUP_ROOT/last-success.txt" 2>/dev/null || true)}
if [ -z "${TS:-}" ]; then
  log "no <TS> provided and last-success.txt is empty; abort."
  exit 2
fi
PG_DUMP="$BACKUP_ROOT/postgres/${SRC_PG_DB}_${TS}.dump"
CH_TGZ="$BACKUP_ROOT/clickhouse/${TS}.tgz"
[ -f "$PG_DUMP" ] || { log "missing $PG_DUMP"; exit 2; }
[ -f "$CH_TGZ" ]  || { log "missing $CH_TGZ"; exit 2; }

log "=== restore-verify start: TS=$TS ==="
mkdir -p "$WORK_DIR"

# ============================================================
# 2) 启动临时 PostgreSQL（端口 5433）
# ============================================================
PGDATA="$WORK_DIR/pg-data"
if [ ! -d "$PGDATA" ]; then
  log "[pg] initdb at $PGDATA ..."
  rm -rf "$PGDATA"
  PGSETUP_INITDB_OPTIONS="--auth=trust" \
    su postgres -c "initdb -D $PGDATA -U $V_PG_USER --auth=trust" 2>/dev/null \
    || initdb -D "$PGDATA" -U "$V_PG_USER" --auth=trust
fi
# 写 listen 配置
echo "port = ${V_PG_PORT}" >> "$PGDATA/postgresql.conf"
echo "listen_addresses = '127.0.0.1'" >> "$PGDATA/postgresql.conf"
echo "unix_socket_directories = '$WORK_DIR'" >> "$PGDATA/postgresql.conf"
echo "host all all 127.0.0.1/32 trust" >> "$PGDATA/pg_hba.conf"

log "[pg] starting on port $V_PG_PORT ..."
pg_ctl -D "$PGDATA" -l "$WORK_DIR/pg.log" -o "-p $V_PG_PORT" start
echo $! > "$WORK_DIR/pg.pid"

# 等待就绪
for i in $(seq 1 30); do
  PGPASSWORD="$V_PG_PASSWORD" pg_isready -h 127.0.0.1 -p "$V_PG_PORT" -U "$V_PG_USER" \
    >/dev/null 2>&1 && break
  sleep 1
done

# 设置密码、建库
PGPASSWORD="" psql -h 127.0.0.1 -p "$V_PG_PORT" -U "$V_PG_USER" -d postgres \
  -c "ALTER USER $V_PG_USER PASSWORD '$V_PG_PASSWORD';" >/dev/null
PGPASSWORD="$V_PG_PASSWORD" psql -h 127.0.0.1 -p "$V_PG_PORT" -U "$V_PG_USER" -d postgres \
  -c "DROP DATABASE IF EXISTS $V_PG_DB; CREATE DATABASE $V_PG_DB;" >/dev/null

# ============================================================
# 3) PG: 先跑 prisma migrate（保证 schema 与当前代码一致），再恢复数据
# ============================================================
log "[pg] running prisma migrate deploy on verify db ..."
(
  cd "$REPO_ROOT"
  DATABASE_URL="postgresql://$V_PG_USER:$V_PG_PASSWORD@127.0.0.1:$V_PG_PORT/$V_PG_DB" \
  DIRECT_URL="postgresql://$V_PG_USER:$V_PG_PASSWORD@127.0.0.1:$V_PG_PORT/$V_PG_DB" \
    npx prisma migrate deploy --schema=packages/shared/prisma/schema.prisma >/dev/null
)

log "[pg] restoring full dump ..."
PGPASSWORD="$V_PG_PASSWORD" pg_restore -h 127.0.0.1 -p "$V_PG_PORT" \
  -U "$V_PG_USER" -d "$V_PG_DB" \
  --data-only --disable-triggers --no-owner \
  "$PG_DUMP" >"$WORK_DIR/pg-restore.log" 2>&1 \
  || fail "[pg] pg_restore reported errors, see $WORK_DIR/pg-restore.log"

# ============================================================
# 4) 启动临时 ClickHouse（端口 8124/9006）
# ============================================================
CH_DATA="$WORK_DIR/ch-data"
mkdir -p "$CH_DATA" "$WORK_DIR/ch-logs"
cat << EOF > "$WORK_DIR/ch-config.xml"
<clickhouse>
    <logger>
        <level>information</level>
        <log>$WORK_DIR/ch-logs/server.log</log>
    </logger>
    <http_port>${V_CH_HTTP}</http_port>
    <tcp_port>${V_CH_TCP}</tcp_port>
    <path>${CH_DATA}/</path>
    <users>
        <default>
            <password>${V_CH_PASSWORD}</password>
            <networks><ip>127.0.0.1</ip></networks>
            <profile>default</profile>
            <quota>default</quota>
        </default>
    </users>
    <profiles><default/></profiles>
    <quotas><default/></quotas>
</clickhouse>
EOF

log "[ch] starting on tcp $V_CH_TCP / http $V_CH_HTTP ..."
clickhouse server --config-file="$WORK_DIR/ch-config.xml" --pid-file "$WORK_DIR/ch.pid" --daemon
sleep 5

# ============================================================
# 5) CK: 先跑仓库 migrations 建 schema，再灌入 Native 数据
# ============================================================
log "[ch] running ch:up migrations on verify instance ..."
(
  cd "$REPO_ROOT/packages/shared"
  CLICKHOUSE_CLUSTER_ENABLED="false" \
  CLICKHOUSE_MIGRATION_URL="clickhouse://${V_CH_USER}:${V_CH_PASSWORD}@127.0.0.1:${V_CH_TCP}/${SRC_CH_DB}?x-multi-statement=true" \
    pnpm run ch:up >"$WORK_DIR/ch-migrate.log" 2>&1 \
    || { fail "[ch] ch:up failed, see $WORK_DIR/ch-migrate.log"; }
)

log "[ch] loading trace tables ..."
CH_TMP="$WORK_DIR/ch-extract"
rm -rf "$CH_TMP" && mkdir -p "$CH_TMP"
tar -xzf "$CH_TGZ" -C "$CH_TMP"
EXTRACTED="$CH_TMP/${TS}"
for tbl in "${CH_CORE_TABLES[@]}"; do
  if [ ! -s "$EXTRACTED/${tbl}.native" ]; then
    fail "[ch] native file empty: ${tbl}"
    continue
  fi
  v_ch --query "TRUNCATE TABLE IF EXISTS ${SRC_CH_DB}.${tbl}" >/dev/null 2>&1 || true
  v_ch --query "INSERT INTO ${SRC_CH_DB}.${tbl} FORMAT Native" \
    < "$EXTRACTED/${tbl}.native" \
    || fail "[ch] insert failed: ${tbl}"
done

# ============================================================
# 6) 对账：源端 vs 演练实例
# ============================================================
log "=== verify counts & timestamps ==="

# 6.1 PG dataset
for t in "${PG_DATASET_TABLES[@]}"; do
  src_n=$(src_pg "SELECT count(*) FROM public.${t}")
  v_n=$(v_pg   "SELECT count(*) FROM public.${t}")
  if [ "$src_n" = "$v_n" ]; then
    log "[ok] pg ${t}: ${src_n}"
  else
    fail "pg ${t}: src=${src_n} verify=${v_n}"
  fi

  # 如果有 updated_at 列，比较最大值
  has_col=$(src_pg "SELECT count(*) FROM information_schema.columns \
    WHERE table_schema='public' AND table_name='${t}' AND column_name='updated_at'")
  if [ "$has_col" = "1" ]; then
    src_m=$(src_pg "SELECT coalesce(max(updated_at)::text,'')  FROM public.${t}")
    v_m=$(v_pg   "SELECT coalesce(max(updated_at)::text,'')  FROM public.${t}")
    [ "$src_m" = "$v_m" ] || fail "pg ${t}.max(updated_at): src=${src_m} verify=${v_m}"
  fi
done

# 6.2 CK trace
for t in "${CH_CORE_TABLES[@]}"; do
  src_n=$(src_ch --query "SELECT count() FROM ${SRC_CH_DB}.${t}")
  v_n=$(v_ch    --query "SELECT count() FROM ${SRC_CH_DB}.${t}")
  if [ "$src_n" = "$v_n" ]; then
    log "[ok] ch ${t}: ${src_n}"
  else
    fail "ch ${t}: src=${src_n} verify=${v_n}"
  fi
  # max(timestamp)（traces/observations/scores 都有 timestamp 列）
  src_m=$(src_ch --query "SELECT toString(max(timestamp)) FROM ${SRC_CH_DB}.${t}" 2>/dev/null || echo "")
  v_m=$(v_ch    --query "SELECT toString(max(timestamp)) FROM ${SRC_CH_DB}.${t}" 2>/dev/null || echo "")
  if [ -n "$src_m" ] && [ "$src_m" != "$v_m" ]; then
    fail "ch ${t}.max(timestamp): src=${src_m} verify=${v_m}"
  fi
done

# ============================================================
# 7) 结果
# ============================================================
if [ "$ERRORS" -gt 0 ]; then
  log "=== restore-verify FAILED ($ERRORS issue(s)) ==="
  log "logs kept under $WORK_DIR for debugging."
  log "after fixing, run: bash scripts/restore-verify.sh --cleanup"
  exit 1
fi

echo "$TS" > "$BACKUP_ROOT/last-verified.txt"
log "=== restore-verify OK: $TS ==="
log "auto cleanup ..."
cleanup
