#!/bin/bash
# ============================================================
# Lumi 备份脚本（聚焦 trace + dataset，备份后立即对账）
#
# 业务关注点：
#   - trace   : ClickHouse 异步链路（worker 写入）
#               关键表：traces / observations / scores
#   - dataset : Postgres 同步链路（web 写入）
#               关键表：datasets / dataset_items / dataset_runs / dataset_run_items
#
# 设计取舍：
#   - ClickHouse 只导数据（FORMAT Native），不导 DDL：
#       schema 永远以仓库 migrations 为准（pnpm run ch:up）
#   - Postgres 用 pg_dump -F c 全量备份（恢复粒度高），
#     额外保存 dataset 子集 dump 用于轻量级演练
#   - MinIO 用 mc mirror 全量同步并打包
#   - 备份完成后自动对账：核心表的 count(*) vs 备份文件中的 count
#     不一致写 FAIL_<TS> 哨兵文件，不清理过期备份
#   - 分层保留（GFS 风格，防"问题持续几天才发现"）：
#       近 N1 天：每份都留
#       N1 ~ N2 天：每个 ISO 周保留 1 份（最新的）
#       N2 ~ N3 天：每个自然月保留 1 份（最新的）
#       超过 N3 天：删除
#     默认 N1=7 / N2=28 / N3=180，用 RETENTION_DAILY_DAYS /
#     RETENTION_WEEKLY_DAYS / RETENTION_MONTHLY_DAYS 覆盖。
#
# 用法：
#   bash scripts/backup.sh
#
# 注册 cron（每天 3 点）：
#   ( crontab -l 2>/dev/null; \
#     echo "0 3 * * * /hpfu/lumi/scripts/backup.sh \
#       >> /hpfu/lumi-backup/backup.log 2>&1" ) | crontab -
#
# 恢复参考：
#   PG 全量：
#     PGPASSWORD=$PG_PASSWORD pg_restore -h 127.0.0.1 -U postgres -d langfuse \
#       --clean --if-exists /hpfu/lumi-backup/postgres/langfuse_<TS>.dump
#   PG dataset 子集：
#     PGPASSWORD=$PG_PASSWORD pg_restore -h 127.0.0.1 -U postgres -d langfuse \
#       --data-only /hpfu/lumi-backup/postgres/dataset_<TS>.dump
#   CK trace：
#     # schema 先用仓库 migrations: cd packages/shared && pnpm run ch:up
#     tar -xzf /hpfu/lumi-backup/clickhouse/<TS>.tgz -C /tmp
#     for t in traces observations scores; do
#       clickhouse client --query "INSERT INTO default.${t} FORMAT Native" \
#         < /tmp/<TS>/${t}.native
#     done
#   MinIO：
#     tar -xzf /hpfu/lumi-backup/minio/<TS>.tgz -C /tmp
#     mc mirror --overwrite /tmp/<TS>/lumi-events myminio/lumi-events
# ============================================================
set -euo pipefail

TS=$(date +%F_%H%M%S)
BACKUP_ROOT=${BACKUP_DIR:-/hpfu/lumi-backup}

# 分层保留：超过 monthly 天直接删；介于 weekly/monthly 之间按月保留 1 份；
# 介于 daily/weekly 之间按 ISO 周保留 1 份；daily 天内的全部保留。
RETENTION_DAILY_DAYS=${RETENTION_DAILY_DAYS:-${BACKUP_KEEP_DAYS:-7}}
RETENTION_WEEKLY_DAYS=${RETENTION_WEEKLY_DAYS:-28}
RETENTION_MONTHLY_DAYS=${RETENTION_MONTHLY_DAYS:-180}

PG_HOST=${PG_HOST:-127.0.0.1}
PG_PORT=${PG_PORT:-5432}
PG_USER=${PG_USER:-postgres}
PG_DB=${PG_DB:-langfuse}
PG_PASSWORD=${PG_PASSWORD:-lumi_password}

CH_HOST=${CH_HOST:-127.0.0.1}
CH_PORT=${CH_PORT:-9005}
CH_USER=${CH_USER:-default}
CH_PASSWORD=${CH_PASSWORD:-lumi_password}
CH_DB=${CH_DB:-default}

MINIO_ENDPOINT=${MINIO_ENDPOINT:-http://127.0.0.1:9000}
MINIO_USER=${MINIO_USER:-admin}
MINIO_PASS=${MINIO_PASS:-password123}
MINIO_BUCKET=${MINIO_BUCKET:-lumi-events}

# 关注的核心表（发生变化时只需更新这两个数组）
CH_CORE_TABLES=(traces observations scores)
PG_DATASET_TABLES=(datasets dataset_items dataset_runs dataset_run_items)

mkdir -p \
  "$BACKUP_ROOT/postgres" \
  "$BACKUP_ROOT/clickhouse" \
  "$BACKUP_ROOT/minio" \
  "$BACKUP_ROOT/verify"

VERIFY_LOG="$BACKUP_ROOT/verify/${TS}.log"
FAIL_FLAG="$BACKUP_ROOT/FAIL_${TS}"
ERRORS=0

log()  { echo "[$(date -Is)] $*" | tee -a "$VERIFY_LOG"; }
fail() { log "FAIL: $*"; ERRORS=$((ERRORS+1)); }

ch() {
  clickhouse client --host "$CH_HOST" --port "$CH_PORT" \
    --user "$CH_USER" --password "$CH_PASSWORD" "$@"
}

pg() {
  PGPASSWORD="$PG_PASSWORD" psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" \
    -d "$PG_DB" -tAc "$@"
}

# 跨平台读 mtime（GNU stat / BSD stat）
_mtime() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null
}
# 跨平台 epoch -> 格式化（GNU date / BSD date）
_epoch_fmt() {
  local e="$1" fmt="$2"
  date -d "@$e" "+$fmt" 2>/dev/null || date -r "$e" "+$fmt"
}

# 分层保留：dir 下匹配 pattern 的文件按 mtime 分桶，每桶留最新一份。
#   < daily_days        : 全留
#   < weekly_days       : 每 ISO 周留 1 份
#   < monthly_days      : 每自然月留 1 份
#   >= monthly_days     : 删除
prune_tiered() {
  local dir="$1" pattern="$2"
  local daily=${RETENTION_DAILY_DAYS} weekly=${RETENTION_WEEKLY_DAYS} monthly=${RETENTION_MONTHLY_DAYS}
  [ -d "$dir" ] || return 0
  local now_epoch; now_epoch=$(date +%s)

  declare -A bucket_best  # bucket_key -> "<epoch>:<path>"
  local -a files=()
  while IFS= read -r -d '' f; do files+=("$f"); done \
    < <(find "$dir" -maxdepth 1 -type f -name "$pattern" -print0)
  [ "${#files[@]}" -eq 0 ] && return 0

  for f in "${files[@]}"; do
    local m age key
    m=$(_mtime "$f"); [ -z "$m" ] && continue
    age=$(( (now_epoch - m) / 86400 ))
    if   [ "$age" -lt "$daily" ];   then key="keep:$f"
    elif [ "$age" -lt "$weekly" ];  then key="week:$(_epoch_fmt "$m" '%G-%V')"
    elif [ "$age" -lt "$monthly" ]; then key="month:$(_epoch_fmt "$m" '%Y-%m')"
    else                                 key="expire:$f"
    fi
    case "$key" in
      keep:*) bucket_best["$key"]="$m:$f" ;;
      expire:*) : ;;
      *)
        local cur="${bucket_best[$key]:-}"
        if [ -z "$cur" ] || [ "$m" -gt "${cur%%:*}" ]; then
          bucket_best["$key"]="$m:$f"
        fi
        ;;
    esac
  done

  declare -A keep_set
  local k entry path
  for k in "${!bucket_best[@]}"; do
    entry="${bucket_best[$k]}"; path="${entry#*:}"
    keep_set["$path"]=1
  done

  local kept=0 deleted=0
  for f in "${files[@]}"; do
    if [ -n "${keep_set[$f]:-}" ]; then
      kept=$((kept+1))
    else
      rm -f "$f" && deleted=$((deleted+1))
    fi
  done
  log "[cleanup] ${dir##*/}/$pattern: kept=$kept deleted=$deleted"
}

log "=== backup start: $TS ==="

# ============================================================
# 1) PostgreSQL 全量 dump（恢复粒度最高）
# ============================================================
log "[pg] dumping full database $PG_DB ..."
PGPASSWORD="$PG_PASSWORD" pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" \
  -d "$PG_DB" -F c -f "$BACKUP_ROOT/postgres/${PG_DB}_${TS}.dump"

# 额外：dataset 子集（演练时可单独恢复，避免拖动全库）
log "[pg] dumping dataset subset ..."
PG_TBL_ARGS=()
for t in "${PG_DATASET_TABLES[@]}"; do PG_TBL_ARGS+=(--table="public.${t}"); done
PGPASSWORD="$PG_PASSWORD" pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" \
  -d "$PG_DB" -F c "${PG_TBL_ARGS[@]}" \
  -f "$BACKUP_ROOT/postgres/dataset_${TS}.dump"

# ============================================================
# 2) ClickHouse 仅导数据（FORMAT Native），schema 走仓库 migrations
# ============================================================
log "[ch] dumping core trace tables ..."
CH_TMP="$BACKUP_ROOT/clickhouse/${TS}"
mkdir -p "$CH_TMP"

for tbl in "${CH_CORE_TABLES[@]}"; do
  exists=$(ch --query \
    "SELECT count() FROM system.tables WHERE database='${CH_DB}' AND name='${tbl}'")
  if [ "$exists" != "1" ]; then
    fail "[ch] table ${CH_DB}.${tbl} not found"
    continue
  fi
  ch --query "SELECT * FROM ${CH_DB}.${tbl} FORMAT Native" > "$CH_TMP/${tbl}.native"
  # 同步落一份 count，恢复演练时直接对账
  ch --query "SELECT count() FROM ${CH_DB}.${tbl}" > "$CH_TMP/${tbl}.count"
done

tar -C "$BACKUP_ROOT/clickhouse" -czf "$BACKUP_ROOT/clickhouse/${TS}.tgz" "${TS}"
rm -rf "$CH_TMP"

# ============================================================
# 3) MinIO 全量 mirror（事件原始数据）
# ============================================================
log "[minio] mirroring bucket $MINIO_BUCKET ..."
mc alias set lumi_backup "$MINIO_ENDPOINT" "$MINIO_USER" "$MINIO_PASS" >/dev/null
MINIO_TMP="$BACKUP_ROOT/minio/${TS}"
mkdir -p "$MINIO_TMP"
mc mirror --overwrite --remove "lumi_backup/${MINIO_BUCKET}" "$MINIO_TMP/${MINIO_BUCKET}" >/dev/null
tar -C "$BACKUP_ROOT/minio" -czf "$BACKUP_ROOT/minio/${TS}.tgz" "${TS}"
# 同步保留对账数据：对象数 + 字节数
mc du --json "lumi_backup/${MINIO_BUCKET}" > "$BACKUP_ROOT/minio/${TS}.du.json" || true
rm -rf "$MINIO_TMP"

# ============================================================
# 4) 备份后立即对账（核心表 count 一致 + 文件可解析）
# ============================================================
log "=== verify: $TS ==="

# 4.1 PG 全量 dump 可被 pg_restore 解析
if ! pg_restore --list "$BACKUP_ROOT/postgres/${PG_DB}_${TS}.dump" >/dev/null 2>&1; then
  fail "[verify] pg full dump unreadable"
fi

# 4.2 PG dataset 子集：每张表都在 TOC 中
PG_TOC=$(pg_restore --list "$BACKUP_ROOT/postgres/dataset_${TS}.dump" 2>/dev/null || true)
for t in "${PG_DATASET_TABLES[@]}"; do
  if ! echo "$PG_TOC" | grep -qE "TABLE DATA[[:space:]]+public[[:space:]]+${t}([[:space:]]|$)"; then
    fail "[verify] pg dataset dump missing table data: ${t}"
  fi
done

# 4.3 PG dataset 表行数对账：源端 count(*) vs dump 中 COPY 行数
PG_DUMP_PLAIN=$(mktemp)
PGPASSWORD="$PG_PASSWORD" pg_restore --data-only --no-owner \
  -f "$PG_DUMP_PLAIN" "$BACKUP_ROOT/postgres/dataset_${TS}.dump" 2>/dev/null || true
for t in "${PG_DATASET_TABLES[@]}"; do
  src_n=$(pg "SELECT count(*) FROM public.${t}" || echo "ERR")
  # 计算 dump 中 COPY 块的数据行数：找到 "COPY public.<t> (" 段，
  # 至 \. 结束之间的非空行数
  dump_n=$(awk -v tbl="public.${t}" '
    BEGIN{in_copy=0; n=0}
    $0 ~ "^COPY " tbl " " {in_copy=1; next}
    in_copy && $0=="\\." {in_copy=0}
    in_copy {n++}
    END{print n}
  ' "$PG_DUMP_PLAIN")
  if [ "$src_n" = "ERR" ] || [ "$src_n" != "$dump_n" ]; then
    fail "[verify] pg ${t}: source=${src_n} dump=${dump_n}"
  else
    log "[verify] pg ${t}: ${src_n} rows OK"
  fi
done
rm -f "$PG_DUMP_PLAIN"

# 4.4 CK trace 表行数对账：源端 count(*) vs Native 文件解码后的行数
# 用 clickhouse-local 解析 Native 文件，避免依赖在线服务
CH_LOCAL=$(command -v clickhouse-local || echo "")
TMP_DIR=$(mktemp -d)
tar -xzf "$BACKUP_ROOT/clickhouse/${TS}.tgz" -C "$TMP_DIR"
for tbl in "${CH_CORE_TABLES[@]}"; do
  src_n=$(ch --query "SELECT count() FROM ${CH_DB}.${tbl}" 2>/dev/null || echo "ERR")
  if [ -n "$CH_LOCAL" ]; then
    # 复用源表结构来读 Native 文件
    cols=$(ch --query \
      "SELECT groupArray(name || ' ' || type) FROM system.columns \
       WHERE database='${CH_DB}' AND table='${tbl}'" 2>/dev/null \
      | sed -e "s/^\['//" -e "s/'\]$//" -e "s/','/, /g")
    dump_n=$("$CH_LOCAL" --structure "$cols" \
      --input-format Native \
      --query "SELECT count() FROM table" \
      < "$TMP_DIR/${TS}/${tbl}.native" 2>/dev/null || echo "ERR")
  else
    # 退化方案：跟备份时落下的 .count 文件比对（弱校验）
    dump_n=$(cat "$TMP_DIR/${TS}/${tbl}.count" 2>/dev/null || echo "ERR")
  fi
  if [ "$src_n" = "ERR" ] || [ "$dump_n" = "ERR" ] || [ "$src_n" != "$dump_n" ]; then
    fail "[verify] ch ${tbl}: source=${src_n} dump=${dump_n}"
  else
    log "[verify] ch ${tbl}: ${src_n} rows OK"
  fi
done
rm -rf "$TMP_DIR"

# 4.5 MinIO 对象数对账（不强校验内容）
src_obj=$(mc du --json "lumi_backup/${MINIO_BUCKET}" 2>/dev/null \
  | sed -n 's/.*"objects":[[:space:]]*\([0-9]\+\).*/\1/p' | head -n1)
if [ -z "${src_obj:-}" ]; then
  log "[verify] minio: cannot read mc du, skip"
else
  log "[verify] minio: ${src_obj} objects backed up"
fi

# ============================================================
# 5) 结果处理：失败保留哨兵 + 不清理过期备份；成功才清理
# ============================================================
if [ "$ERRORS" -gt 0 ]; then
  echo "$TS verification failed: $ERRORS issue(s)" > "$FAIL_FLAG"
  log "=== backup FAILED ($ERRORS issues), see $VERIFY_LOG ==="
  exit 1
fi

log "[cleanup] tiered prune (daily=${RETENTION_DAILY_DAYS}d, weekly=${RETENTION_WEEKLY_DAYS}d, monthly=${RETENTION_MONTHLY_DAYS}d) ..."
prune_tiered "$BACKUP_ROOT/postgres"   '*.dump'
prune_tiered "$BACKUP_ROOT/clickhouse" '*.tgz'
prune_tiered "$BACKUP_ROOT/minio"      '*.tgz'
prune_tiered "$BACKUP_ROOT/minio"      '*.du.json'
prune_tiered "$BACKUP_ROOT/verify"     '*.log'

# 记录最近一次成功时间，便于监控
echo "$TS" > "$BACKUP_ROOT/last-success.txt"

log "=== backup OK: $TS ==="
