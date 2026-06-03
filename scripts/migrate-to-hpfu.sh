#!/bin/bash
# ============================================================
# Lumi 数据迁移脚本：把已有数据软链到 /hpfu（带回退保险）
#
# 设计原则：
#   1) 一次只迁一个服务，互不影响
#   2) 迁移前先做一份逻辑备份到 /hpfu/lumi-backup（终极保险）
#   3) 原数据目录不删除，重命名为 *.original （第一道回退）
#   4) 用 cp -a 拷副本到 /hpfu/lumi-data，再建软链
#   5) 启动后立刻验证；任何一步失败可一键回退
#
# 用法（强烈建议按顺序、一步一步手动执行，不要一次性跑完）：
#   bash scripts/migrate-to-hpfu.sh status        # 查看当前迁移状态
#   bash scripts/migrate-to-hpfu.sh dump-all      # 先把全部服务做一份逻辑备份
#
#   bash scripts/migrate-to-hpfu.sh migrate redis     # 先拿 redis 练手（最不重要）
#   # 验证 OK，观察一会儿
#   bash scripts/migrate-to-hpfu.sh migrate minio
#   bash scripts/migrate-to-hpfu.sh migrate postgres
#   bash scripts/migrate-to-hpfu.sh migrate clickhouse
#
#   # 出问题随时回退
#   bash scripts/migrate-to-hpfu.sh rollback redis
#
#   # 全部观察 24h+ 没事，清理 .original 释放空间
#   bash scripts/migrate-to-hpfu.sh cleanup redis
#   bash scripts/migrate-to-hpfu.sh cleanup all
#
# 注：本脚本假定容器内 root 身份执行，systemd 不可用，用 service 命令。
# ============================================================
set -uo pipefail

# 强制 UTC，避免 shell 继承的 TZ=CST-8（POSIX 风格，CK/PG/各种工具不认）
# 干扰 clickhouse-client 把它当作 session_timezone 发给 server。
export TZ=UTC

DATA_DIR=${DATA_DIR:-/hpfu/lumi-data}
BACKUP_DIR=${BACKUP_DIR:-/hpfu/lumi-backup}
LOG_DIR=${LOG_DIR:-/root/workspace/lumi/logs}
TS=$(date +%F_%H%M%S)

# 服务连接（用于备份和验证）
PG_USER=${PG_USER:-postgres}
PG_DB=${PG_DB:-langfuse}
PG_PASSWORD=${PG_PASSWORD:-lumi_password}
PG_PORT=${PG_PORT:-5432}

CH_PORT=${CH_PORT:-9005}
CH_USER=${CH_USER:-default}
CH_PASSWORD=${CH_PASSWORD:-lumi_password}
CH_DB=${CH_DB:-default}

MINIO_ENDPOINT=${MINIO_ENDPOINT:-http://127.0.0.1:9000}
MINIO_USER=${MINIO_USER:-admin}
MINIO_PASS=${MINIO_PASS:-password123}
MINIO_BUCKET=${MINIO_BUCKET:-lumi-events}
MINIO_BIN=${MINIO_BIN:-/usr/local/bin/minio}

mkdir -p "$DATA_DIR" "$BACKUP_DIR" "$LOG_DIR"

C_RED=$'\e[31m'; C_GRN=$'\e[32m'; C_YLW=$'\e[33m'; C_RST=$'\e[0m'
log()  { echo "[$(date -Is)] $*"; }
info() { log "${C_GRN}$*${C_RST}"; }
warn() { log "${C_YLW}$*${C_RST}"; }
err()  { log "${C_RED}$*${C_RST}" >&2; }
die()  { err "$*"; exit 1; }

confirm() {
  echo
  echo "${C_YLW}>>> $* (y/N)${C_RST}"
  read -r ans
  [[ "$ans" =~ ^[Yy]$ ]] || die "aborted by user"
}

resolve_pg_data_dir() {
  local d
  # Debian / Ubuntu: /var/lib/postgresql/<ver>/main
  d=$(ls -d /var/lib/postgresql/*/main 2>/dev/null | sort -V | tail -n1)
  # RHEL / CentOS: /var/lib/pgsql/<ver>/data 或 /var/lib/pgsql/data
  [ -z "$d" ] && d=$(ls -d /var/lib/pgsql/*/data 2>/dev/null | sort -V | tail -n1)
  [ -z "$d" ] && [ -d /var/lib/pgsql/data ] && d=/var/lib/pgsql/data
  [ -z "$d" ] && [ -d /var/lib/postgresql/data ] && d=/var/lib/postgresql/data
  echo "$d"
}

# ------------------------------------------------------------
# status: 看一眼当前各服务是不是已经迁过去了
# ------------------------------------------------------------
cmd_status() {
  local pg_dir; pg_dir=$(resolve_pg_data_dir)
  echo "=== migration status ==="
  printf "%-12s %-8s %s\n" "service" "state" "path"
  for row in \
      "postgres|${pg_dir}|${DATA_DIR}/postgres" \
      "redis|/var/lib/redis|${DATA_DIR}/redis" \
      "clickhouse|N/A(config-based)|${DATA_DIR}/clickhouse" \
      "minio|N/A(arg-based)|${DATA_DIR}/minio"; do
    name=${row%%|*}; rest=${row#*|}
    src=${rest%%|*}; dst=${rest#*|}
    state="?"
    if [ "$src" != "N/A(config-based)" ] && [ "$src" != "N/A(arg-based)" ]; then
      if [ -L "$src" ]; then state="${C_GRN}MIGRATED${C_RST}";
      elif [ -d "$src" ]; then state="${C_YLW}original${C_RST}";
      else state="${C_RED}missing${C_RST}"; fi
    else
      [ -d "$dst" ] && state="data-on-hpfu"
    fi
    [ -d "${src}.original" ] && state="$state(+rollback)"
    printf "%-12s %-8b src=%s dst=%s\n" "$name" "$state" "$src" "$dst"
  done
  echo
  echo "Logical backups in $BACKUP_DIR:"
  ls -lh "$BACKUP_DIR"/postgres/pre-migration-*.dump 2>/dev/null | tail -3 || echo "  (none)"
  ls -lh "$BACKUP_DIR"/redis/pre-migration-*.tgz 2>/dev/null | tail -3 || true
  ls -lh "$BACKUP_DIR"/clickhouse/pre-migration-*.tgz 2>/dev/null | tail -3 || true
  ls -lh "$BACKUP_DIR"/minio/pre-migration-*.tgz 2>/dev/null | tail -3 || true
}

# ------------------------------------------------------------
# dump-all: 逻辑备份（不停服务，作为第三道保险）
# ------------------------------------------------------------
dump_pg() {
  mkdir -p "$BACKUP_DIR/postgres"
  local f="$BACKUP_DIR/postgres/pre-migration-${TS}.dump"
  info "[pg] pg_dump -> $f"
  PGPASSWORD="$PG_PASSWORD" pg_dump -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" \
    -d "$PG_DB" -F c -f "$f" \
    || die "pg_dump failed"
  ls -lh "$f"
}
dump_redis() {
  mkdir -p "$BACKUP_DIR/redis"
  info "[redis] BGSAVE + copy dump.rdb"
  redis-cli BGSAVE >/dev/null
  sleep 3
  for i in $(seq 1 20); do
    redis-cli LASTSAVE | grep -q . && break; sleep 1
  done
  local f="$BACKUP_DIR/redis/pre-migration-${TS}.tgz"
  tar -C /var/lib/redis -czf "$f" . \
    || die "redis dump tar failed"
  ls -lh "$f"
}
dump_ck() {
  mkdir -p "$BACKUP_DIR/clickhouse"
  local d="$BACKUP_DIR/clickhouse/pre-migration-${TS}"
  mkdir -p "$d"
  # NOTE: CK server 可能配了 POSIX 风格时区 (CST-8) 不被 CK 识别。
  # 用 session_timezone=UTC 绕开，对 Native 序列化无影响（DateTime 存的是 unix ts）。
  local ch_settings="SETTINGS session_timezone='UTC'"
  for tbl in traces observations scores; do
    info "[ch] dumping $tbl ..."
    clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
      --query "SELECT * FROM ${CH_DB}.${tbl} ${ch_settings} FORMAT Native" > "$d/${tbl}.native" \
      || die "ch dump $tbl failed"
    clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
      --query "SELECT count() FROM ${CH_DB}.${tbl} ${ch_settings}" > "$d/${tbl}.count"
  done
  tar -C "$BACKUP_DIR/clickhouse" -czf "$BACKUP_DIR/clickhouse/pre-migration-${TS}.tgz" \
    "pre-migration-${TS}"
  rm -rf "$d"
  ls -lh "$BACKUP_DIR/clickhouse/pre-migration-${TS}.tgz"
}
dump_minio() {
  mkdir -p "$BACKUP_DIR/minio"
  local f="$BACKUP_DIR/minio/pre-migration-${TS}.tgz"
  if command -v mc >/dev/null 2>&1; then
    info "[minio] mc mirror -> $BACKUP_DIR/minio/pre-migration-${TS}/"
    mc alias set lumi_pre "$MINIO_ENDPOINT" "$MINIO_USER" "$MINIO_PASS" >/dev/null
    local d="$BACKUP_DIR/minio/pre-migration-${TS}"
    mkdir -p "$d"
    mc mirror --overwrite "lumi_pre/$MINIO_BUCKET" "$d/$MINIO_BUCKET" >/dev/null \
      || die "minio mirror failed"
    tar -C "$BACKUP_DIR/minio" -czf "$f" "pre-migration-${TS}"
    rm -rf "$d"
  else
    warn "[minio] 'mc' not installed, falling back to raw tar of /data/minio"
    [ -d /data/minio ] || die "/data/minio not found"
    tar -C /data -czf "$f" minio || die "minio tar failed"
  fi
  ls -lh "$f"
}
cmd_dump_all() {
  info "=== logical backup of all services to $BACKUP_DIR ==="
  dump_pg
  dump_redis
  dump_ck
  dump_minio
  info "=== logical backup done ==="
}

# ------------------------------------------------------------
# 通用：拷贝 + 重命名原目录 + 软链
# ------------------------------------------------------------
do_swap_to_symlink() {
  local src="$1" dst="$2"  # src: 原目录(将变软链)，dst: /hpfu 上副本目录
  [ -d "$dst" ] && [ -n "$(ls -A "$dst" 2>/dev/null)" ] \
    && die "$dst is not empty, refuse to overwrite. Move/remove it first."
  mkdir -p "$dst"
  info "copying $src -> $dst (this may take a while) ..."
  cp -a "$src"/. "$dst"/
  local src_size dst_size
  src_size=$(du -sb "$src" 2>/dev/null | awk '{print $1}')
  dst_size=$(du -sb "$dst" 2>/dev/null | awk '{print $1}')
  info "size: src=$src_size dst=$dst_size"
  [ "$src_size" = "$dst_size" ] || warn "size mismatch (may be ok if active fs)"

  info "renaming $src -> ${src}.original (rollback safety net)"
  mv "$src" "${src}.original"
  ln -s "$dst" "$src"
}

# ------------------------------------------------------------
# migrate redis
# ------------------------------------------------------------
migrate_redis() {
  [ -L /var/lib/redis ] && { info "[redis] already a symlink, skip"; return; }
  confirm "[redis] will: BGSAVE -> stop -> cp /var/lib/redis -> $DATA_DIR/redis -> symlink -> start"
  dump_redis

  info "[redis] BGSAVE + flush AOF ..."
  redis-cli BGREWRITEAOF >/dev/null 2>&1 || true
  redis-cli BGSAVE >/dev/null
  sleep 3

  info "[redis] stopping ..."
  service redis-server stop 2>/dev/null || service redis stop 2>/dev/null || true

  do_swap_to_symlink /var/lib/redis "$DATA_DIR/redis"
  chown -h redis:redis /var/lib/redis 2>/dev/null || true
  chown -R redis:redis "$DATA_DIR/redis" 2>/dev/null || true

  # 启用 AOF
  local conf
  conf=$(ls /etc/redis/redis.conf /etc/redis.conf 2>/dev/null | head -n1)
  if [ -n "$conf" ]; then
    grep -q '^appendonly yes' "$conf" || \
      sed -i 's/^appendonly .*/appendonly yes/' "$conf" || \
      echo 'appendonly yes' >> "$conf"
  fi

  info "[redis] starting ..."
  service redis-server start 2>/dev/null || service redis start

  sleep 2
  if ! redis-cli ping 2>/dev/null | grep -q PONG; then
    err "[redis] FAILED to start (no PONG), run: bash $0 rollback redis"
    return 1
  fi

  # ---- verify: 这是这次踩坑后补的 ----
  # 历史教训：老 redis 进程可能没带 conf 启动，运行时配置和 conf 不一致，
  # BGSAVE 会因为 dir="" 失败，但 ping 仍然返回 PONG，会让人误以为没事。
  # 这里强制断言 4 项关键运行时配置，并主动触发一次 BGSAVE 确认能落盘。
  local v_dir v_aof v_dbf v_rdb v_aofst
  v_dir=$(redis-cli config get dir 2>/dev/null | sed -n '2p')
  v_aof=$(redis-cli config get appendonly 2>/dev/null | sed -n '2p')
  v_dbf=$(redis-cli config get dbfilename 2>/dev/null | sed -n '2p')

  info "[redis] runtime config: dir=$v_dir appendonly=$v_aof dbfilename=$v_dbf"

  # dir 必须是非空，且解析后落在 $DATA_DIR 下（通过 /var/lib/redis 软链）
  if [ -z "$v_dir" ]; then
    err "[redis] config get dir is EMPTY — redis didn't load /etc/redis/redis.conf"
    err "       check: ps -ef | grep redis-server  (must include conf path or use init.d)"
    return 1
  fi
  case "$v_dir" in
    /var/lib/redis|/var/lib/redis/) : ;;
    "$DATA_DIR/redis"|"$DATA_DIR/redis/") : ;;
    *) warn "[redis] dir=$v_dir is unexpected (want /var/lib/redis or $DATA_DIR/redis)" ;;
  esac

  [ "$v_aof" = "yes" ] || warn "[redis] appendonly=$v_aof (expected: yes)"

  # 主动 BGSAVE 验证落盘
  info "[redis] BGSAVE to verify persistence ..."
  redis-cli BGSAVE >/dev/null 2>&1 || true
  sleep 3
  v_rdb=$(redis-cli info persistence 2>/dev/null | awk -F: '/rdb_last_bgsave_status/{gsub(/\r/,"");print $2}')
  v_aofst=$(redis-cli info persistence 2>/dev/null | awk -F: '/aof_last_write_status/{gsub(/\r/,"");print $2}')
  info "[redis] rdb_last_bgsave_status=$v_rdb  aof_last_write_status=$v_aofst"

  if [ "$v_rdb" != "ok" ]; then
    err "[redis] RDB save FAILED ($v_rdb) — likely MISCONF, worker writes will be rejected"
    err "       check: redis-cli config get dir; ls -ld \$dir; chown redis:redis on data dir"
    err "       rollback: bash $0 rollback redis"
    return 1
  fi
  if [ "$v_aof" = "yes" ] && [ -n "$v_aofst" ] && [ "$v_aofst" != "ok" ]; then
    err "[redis] AOF write FAILED ($v_aofst)"
    err "       rollback: bash $0 rollback redis"
    return 1
  fi

  info "[redis] OK  dbsize=$(redis-cli dbsize 2>/dev/null)"
}

# ------------------------------------------------------------
# migrate postgres
# ------------------------------------------------------------
migrate_postgres() {
  local pg_dir; pg_dir=$(resolve_pg_data_dir)
  [ -L "$pg_dir" ] && { info "[pg] $pg_dir already a symlink, skip"; return; }
  [ -d "$pg_dir" ] || die "[pg] data dir $pg_dir not found"
  confirm "[pg] will: pg_dump -> stop -> cp $pg_dir -> $DATA_DIR/postgres -> symlink -> start"
  dump_pg

  info "[pg] stopping ..."
  service postgresql stop || die "service postgresql stop failed"
  sleep 2

  do_swap_to_symlink "$pg_dir" "$DATA_DIR/postgres"
  chown -h postgres:postgres "$pg_dir" 2>/dev/null || true
  chown -R postgres:postgres "$DATA_DIR/postgres" 2>/dev/null || true

  info "[pg] starting ..."
  service postgresql start || { err "pg start failed"; return 1; }
  sleep 3

  # ---- verify ----
  # 1) Debian cluster status（如果有 pg_lsclusters）
  if command -v pg_lsclusters >/dev/null 2>&1; then
    info "[pg] cluster status:"
    pg_lsclusters
    if ! pg_lsclusters | awk 'NR>1 && $4=="online"{found=1} END{exit !found}'; then
      err "[pg] no cluster reports 'online', run: bash $0 rollback postgres"
      return 1
    fi
  fi

  # 2) pg_isready 探针
  if ! pg_isready -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" >/dev/null 2>&1; then
    err "[pg] pg_isready failed, run: bash $0 rollback postgres"
    return 1
  fi

  # 3) 多表对账（SELECT 1 路径 OK 才进来）
  info "[pg] verifying read path ..."
  if ! PGPASSWORD="$PG_PASSWORD" psql -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" \
       -d "$PG_DB" -c "SELECT 1" >/dev/null 2>&1; then
    err "[pg] cannot connect/select, run: bash $0 rollback postgres"
    return 1
  fi
  PGPASSWORD="$PG_PASSWORD" psql -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" -c "
    SELECT 'datasets'         AS tbl, count(*) FROM datasets         UNION ALL
    SELECT 'dataset_items'    AS tbl, count(*) FROM dataset_items    UNION ALL
    SELECT 'dataset_runs'     AS tbl, count(*) FROM dataset_runs     UNION ALL
    SELECT 'dataset_run_items' AS tbl, count(*) FROM dataset_run_items UNION ALL
    SELECT 'projects'         AS tbl, count(*) FROM projects         UNION ALL
    SELECT 'users'            AS tbl, count(*) FROM users            UNION ALL
    SELECT 'api_keys'         AS tbl, count(*) FROM api_keys;"

  # 4) 写入探针：临时建表插一行再删，确认 wal/data 真的落到新 dir
  info "[pg] verifying write path ..."
  local probe_tbl="_lumi_migration_probe_${TS//[-_:]/}"
  PGPASSWORD="$PG_PASSWORD" psql -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" \
    -v ON_ERROR_STOP=1 -q -c "
      CREATE TABLE ${probe_tbl}(id int, ts timestamptz default now());
      INSERT INTO ${probe_tbl} VALUES (1);
      SELECT count(*) FROM ${probe_tbl};
      DROP TABLE ${probe_tbl};
    " >/dev/null 2>&1 || { err "[pg] write probe FAILED"; return 1; }

  info "[pg] OK"
}

# ------------------------------------------------------------
# migrate clickhouse
#   注：CK 不用软链方式，直接改 config 里的 <path>
#   原目录 /var/lib/clickhouse 仍然保留作为回退
#
#   设计要点（这次踩 redis/PG 坑总结的）：
#   - sed 替换用 [^<]* 而不是 .*，避免跨标签贪婪
#   - 启动后用 SELECT 1 轮询最多 60 秒（CK 启动比 PG 慢得多）
#   - 多层校验：disk path / row count / MergeTree 写探针
#   - 失败时打印日志最后 30 行，方便定位
# ------------------------------------------------------------
migrate_clickhouse() {
  local cfg=/root/workspace/lumi/clickhouse-config.xml
  [ -f "$cfg" ] || die "[ch] config $cfg not found"
  if grep -q "<path>${DATA_DIR}/clickhouse/</path>" "$cfg" 2>/dev/null; then
    info "[ch] config already points to $DATA_DIR, skip"; return
  fi

  # 预先记录 baseline row count（用于迁移后对账）
  # 加 session_timezone='UTC' 兜底 server 可能配了非 IANA 时区
  local pre_traces pre_obs pre_scores tz="SETTINGS session_timezone='UTC'"
  pre_traces=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.traces ${tz}" 2>/dev/null || echo "?")
  pre_obs=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.observations ${tz}" 2>/dev/null || echo "?")
  pre_scores=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.scores ${tz}" 2>/dev/null || echo "?")
  info "[ch] baseline: traces=$pre_traces  observations=$pre_obs  scores=$pre_scores"

  confirm "[ch] will: dump -> stop -> cp /var/lib/clickhouse -> $DATA_DIR/clickhouse -> rewrite config -> start"
  dump_ck

  info "[ch] stopping ..."
  clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SYSTEM SHUTDOWN" 2>/dev/null || true
  # 等 CK 干净退出（最多 30s）
  for i in $(seq 1 30); do
    pgrep -f '[c]lickhouse server' >/dev/null || break
    sleep 1
  done
  if pgrep -f '[c]lickhouse server' >/dev/null; then
    warn "[ch] still running after 30s, sending SIGTERM"
    pkill -TERM -f 'clickhouse server' 2>/dev/null || true
    sleep 5
    pkill -KILL -f 'clickhouse server' 2>/dev/null || true
    sleep 2
  fi

  do_swap_to_symlink /var/lib/clickhouse "$DATA_DIR/clickhouse"
  chown -h clickhouse:clickhouse /var/lib/clickhouse 2>/dev/null || true
  chown -R clickhouse:clickhouse "$DATA_DIR/clickhouse" 2>/dev/null || true

  info "[ch] rewriting config $cfg ..."
  cp -a "$cfg" "${cfg}.bak-${TS}"
  # [^<]* 防止跨标签贪婪匹配
  sed -i "s|<path>[^<]*</path>|<path>${DATA_DIR}/clickhouse/</path>|" "$cfg"
  sed -i "s|<log>[^<]*clickhouse-server.log</log>|<log>${DATA_DIR}/clickhouse-logs/clickhouse-server.log</log>|" "$cfg"
  mkdir -p "$DATA_DIR/clickhouse-logs"
  chown -R clickhouse:clickhouse "$DATA_DIR/clickhouse-logs" 2>/dev/null || true

  # 校验 sed 真的改成功了
  if ! grep -q "<path>${DATA_DIR}/clickhouse/</path>" "$cfg"; then
    err "[ch] config rewrite FAILED — <path> not updated. Check $cfg manually"
    err "       config restored from ${cfg}.bak-${TS}"
    cp -a "${cfg}.bak-${TS}" "$cfg"
    return 1
  fi
  info "[ch] config now contains:"
  grep -nE '<(path|log)>' "$cfg"

  info "[ch] starting ..."
  /usr/local/bin/clickhouse server --config-file="$cfg" --daemon

  # 轮询 SELECT 1，最多 60s
  info "[ch] waiting for ready ..."
  local ready=0
  for i in $(seq 1 60); do
    if clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
         --query "SELECT 1" >/dev/null 2>&1; then
      ready=1; break
    fi
    sleep 1
  done
  if [ "$ready" = "0" ]; then
    err "[ch] CK didn't become ready in 60s"
    err "       last 30 lines of $DATA_DIR/clickhouse-logs/clickhouse-server.log:"
    tail -30 "$DATA_DIR/clickhouse-logs/clickhouse-server.log" 2>/dev/null || \
      tail -30 /root/workspace/lumi/clickhouse-server.log 2>/dev/null
    err "       rollback: bash $0 rollback clickhouse"
    return 1
  fi
  info "[ch] ready"

  # ---- verify ----
  # 1) disk path 真的指向新 dir
  local cur_path
  cur_path=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT path FROM system.disks WHERE name='default'" 2>/dev/null)
  info "[ch] system.disks default.path = $cur_path"
  case "$cur_path" in
    "$DATA_DIR/clickhouse/"|"$DATA_DIR/clickhouse") : ;;
    *) err "[ch] disk path is $cur_path, expected $DATA_DIR/clickhouse/"
       err "       rollback: bash $0 rollback clickhouse"
       return 1 ;;
  esac

  # 2) row count 对账
  local post_traces post_obs post_scores
  post_traces=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.traces ${tz}" 2>/dev/null || echo "?")
  post_obs=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.observations ${tz}" 2>/dev/null || echo "?")
  post_scores=$(clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT count() FROM ${CH_DB}.scores ${tz}" 2>/dev/null || echo "?")
  info "[ch] post-migration: traces=$post_traces  observations=$post_obs  scores=$post_scores"
  if [ "$pre_traces" != "?" ] && [ "$post_traces" != "$pre_traces" ]; then
    warn "[ch] traces count mismatch: pre=$pre_traces post=$post_traces (may be ok if writes happened)"
  fi
  if [ "$pre_obs" != "?" ] && [ "$post_obs" != "$pre_obs" ]; then
    warn "[ch] observations count mismatch: pre=$pre_obs post=$post_obs"
  fi

  # 3) MergeTree 写探针：会真的落盘到新 path
  info "[ch] write probe (MergeTree on new path) ..."
  local probe_tbl="_lumi_migration_probe_${TS//[-_:]/}"
  if ! clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
       --multiquery --query "
         CREATE TABLE ${CH_DB}.${probe_tbl} (id Int32, t DateTime) ENGINE=MergeTree ORDER BY id;
         INSERT INTO ${CH_DB}.${probe_tbl} VALUES (1, now());
         SELECT count() FROM ${CH_DB}.${probe_tbl};
         DROP TABLE ${CH_DB}.${probe_tbl};
       " >/dev/null 2>&1; then
    err "[ch] write probe FAILED — disk path may be wrong / readonly"
    err "       rollback: bash $0 rollback clickhouse"
    return 1
  fi
  # 探针 part 应该出现在新 path 下（drop 后会进 trash，但目录会出现）
  if [ -d "$DATA_DIR/clickhouse/store" ]; then
    info "[ch] new path has store/ dir: $(du -sh "$DATA_DIR/clickhouse/store" 2>/dev/null | awk '{print $1}')"
  else
    warn "[ch] $DATA_DIR/clickhouse/store/ not found (unexpected)"
  fi

  info "[ch] OK"
}

# ------------------------------------------------------------
# migrate minio
# ------------------------------------------------------------
migrate_minio() {
  if [ -L /data/minio ]; then info "[minio] already a symlink, skip"; return; fi
  [ -d /data/minio ] || die "[minio] /data/minio not found"
  confirm "[minio] will: mc mirror -> stop -> cp /data/minio -> $DATA_DIR/minio -> symlink -> start"
  dump_minio

  info "[minio] stopping ..."
  pkill minio 2>/dev/null || true
  sleep 3

  do_swap_to_symlink /data/minio "$DATA_DIR/minio"

  info "[minio] starting from new path ..."
  export MINIO_ROOT_USER="$MINIO_USER"
  export MINIO_ROOT_PASSWORD="$MINIO_PASS"
  nohup "$MINIO_BIN" server "$DATA_DIR/minio" \
      --address ":9000" --console-address ":9001" \
      > "$LOG_DIR/minio.log" 2>&1 &
  sleep 4

  info "[minio] verifying ..."
  # 进程在 + 监听 9000 + 数据目录里有 bucket 子目录
  if ! pgrep -f '[m]inio server' >/dev/null; then
    err "[minio] process not running after start, run: bash $0 rollback minio"
    return 1
  fi
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE ':9000$' \
      || warn "[minio] port 9000 not listening yet (may still be starting)"
  fi
  if [ -d "$DATA_DIR/minio/$MINIO_BUCKET" ]; then
    info "[minio] OK  bucket dir exists: $DATA_DIR/minio/$MINIO_BUCKET"
    du -sh "$DATA_DIR/minio/$MINIO_BUCKET" 2>/dev/null
  else
    warn "[minio] bucket dir $DATA_DIR/minio/$MINIO_BUCKET not found (check bucket name)"
  fi
  if command -v mc >/dev/null 2>&1; then
    mc alias set lumi_post "$MINIO_ENDPOINT" "$MINIO_USER" "$MINIO_PASS" >/dev/null 2>&1 || true
    mc ls "lumi_post/$MINIO_BUCKET" >/dev/null 2>&1 \
      && mc du "lumi_post/$MINIO_BUCKET" \
      || warn "[minio] mc verify failed (api may not be ready yet)"
  else
    info "[minio] (skipped mc-based verify; 'mc' not installed)"
  fi
}

cmd_migrate() {
  case "${1:-}" in
    redis)      migrate_redis ;;
    postgres|pg) migrate_postgres ;;
    clickhouse|ch) migrate_clickhouse ;;
    minio)      migrate_minio ;;
    *) die "usage: $0 migrate {redis|postgres|clickhouse|minio}" ;;
  esac
}

# ------------------------------------------------------------
# rollback：把原目录从 *.original 改回来
# ------------------------------------------------------------
do_rollback_path() {
  local p="$1"
  if [ ! -d "${p}.original" ]; then
    err "no ${p}.original found, cannot rollback automatically"
    return 1
  fi
  if [ -L "$p" ]; then rm "$p"; fi
  if [ -d "$p" ] && [ ! -L "$p" ]; then
    warn "$p is a real dir, renaming to ${p}.failed-${TS}"
    mv "$p" "${p}.failed-${TS}"
  fi
  mv "${p}.original" "$p"
  info "rolled back: $p restored from .original"
}

rollback_redis() {
  service redis-server stop 2>/dev/null || service redis stop 2>/dev/null || true
  do_rollback_path /var/lib/redis
  service redis-server start 2>/dev/null || service redis start
  sleep 2
  redis-cli ping
}
rollback_postgres() {
  local pg_dir; pg_dir=$(resolve_pg_data_dir)
  service postgresql stop 2>/dev/null || true
  do_rollback_path "$pg_dir"
  service postgresql start
  sleep 3
  PGPASSWORD="$PG_PASSWORD" psql -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" \
    -c "SELECT 'rollback ok', count(*) FROM datasets;"
}
rollback_clickhouse() {
  local cfg=/root/workspace/lumi/clickhouse-config.xml
  pkill -f 'clickhouse server' 2>/dev/null || true
  sleep 3
  do_rollback_path /var/lib/clickhouse
  # 恢复最近的 config 备份
  local last_bak
  last_bak=$(ls -t "${cfg}.bak-"* 2>/dev/null | head -n1)
  [ -n "$last_bak" ] && cp -a "$last_bak" "$cfg" && info "config restored from $last_bak"
  /usr/local/bin/clickhouse server --config-file="$cfg" --daemon
  sleep 5
  clickhouse client --port "$CH_PORT" --user "$CH_USER" --password "$CH_PASSWORD" \
    --query "SELECT 'rollback ok'"
}
rollback_minio() {
  pkill minio 2>/dev/null || true
  sleep 3
  do_rollback_path /data/minio
  export MINIO_ROOT_USER="$MINIO_USER"
  export MINIO_ROOT_PASSWORD="$MINIO_PASS"
  nohup "$MINIO_BIN" server /data/minio \
      --address ":9000" --console-address ":9001" \
      > "$LOG_DIR/minio.log" 2>&1 &
  sleep 4
  mc alias set lumi_rb "$MINIO_ENDPOINT" "$MINIO_USER" "$MINIO_PASS" >/dev/null 2>&1 || true
  if command -v mc >/dev/null 2>&1; then
    mc ls "lumi_rb/$MINIO_BUCKET" | head
  else
    pgrep -f '[m]inio server' >/dev/null && info "[minio] rollback: process up" \
      || err "[minio] rollback: process NOT up"
    ls -lh /data/minio/ 2>/dev/null | head
  fi
}

cmd_rollback() {
  case "${1:-}" in
    redis)        rollback_redis ;;
    postgres|pg)  rollback_postgres ;;
    clickhouse|ch) rollback_clickhouse ;;
    minio)        rollback_minio ;;
    *) die "usage: $0 rollback {redis|postgres|clickhouse|minio}" ;;
  esac
}

# ------------------------------------------------------------
# cleanup：观察一段时间没问题后，删除 .original 释放空间
# ------------------------------------------------------------
cmd_cleanup() {
  local what=${1:-}
  local paths=()
  case "$what" in
    redis)        paths=(/var/lib/redis.original) ;;
    postgres|pg)  paths=("$(resolve_pg_data_dir).original") ;;
    clickhouse|ch) paths=(/var/lib/clickhouse.original) ;;
    minio)        paths=(/data/minio.original) ;;
    all) paths=(/var/lib/redis.original "$(resolve_pg_data_dir).original" \
                /var/lib/clickhouse.original /data/minio.original) ;;
    *) die "usage: $0 cleanup {redis|postgres|clickhouse|minio|all}" ;;
  esac
  for p in "${paths[@]}"; do
    [ -d "$p" ] || { info "[skip] $p not found"; continue; }
    confirm "delete $p ($(du -sh "$p" 2>/dev/null | awk '{print $1}'))?"
    rm -rf "$p"
    info "removed $p"
  done
}

# ============================================================
# main
# ============================================================
case "${1:-}" in
  status)   cmd_status ;;
  dump-all) cmd_dump_all ;;
  migrate)  shift; cmd_migrate "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  cleanup)  shift; cmd_cleanup "$@" ;;
  ""|help|-h|--help)
    sed -n '2,40p' "$0"
    ;;
  *) die "unknown command: $1 (see: $0 help)" ;;
esac
