#!/usr/bin/env bash
# =============================================================================
# 上海市 POI 可视化项目 · 流程控制脚本
#
#   ./scripts/pipeline.sh <命令> [参数]
#
#   clean     原始 CSV → 清洗 → data/processed/poi_clean.csv
#   build     干净 CSV → 聚合 → data/processed/viz_data.json（前端数据包）
#   verify    一致性自检：计数守恒、区县匹配、包围盒、下标、聚集簇
#   all       clean + build + verify（幂等，可重复执行）
#   serve     起本地静态服务 http://127.0.0.1:8766/frontend/
#   stop      停掉 serve --bg 起的服务
#   status    看当前产物与数据规模
#   clean-out 删掉 data/processed 与 logs，回到"只有原始数据"的状态
#
#   环境变量：PYTHON（默认 python3）、PORT（默认 8766）
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PYTHON="${PYTHON:-python3}"
PORT="${PORT:-8766}"
LOG_DIR="$ROOT/logs"
PID_FILE="$LOG_DIR/server.pid"
RUN_STAMP="$(date '+%Y%m%d_%H%M%S')"

RAW_JSON="../amap_poi_project/data/poi_backup.json"
CLEAN_CSV="data/processed/poi_clean.csv"
VIZ_JSON="data/processed/viz_data.json"

# ---------- 输出样式 ----------
if [ -t 1 ]; then
  C_DIM=$'\033[2m'; C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
  C_HEAD=$'\033[1;36m'; C_OFF=$'\033[0m'
else
  C_DIM=''; C_OK=''; C_WARN=''; C_ERR=''; C_HEAD=''; C_OFF=''
fi

step()  { printf '\n%s▶ %s%s\n' "$C_HEAD" "$1" "$C_OFF"; }
info()  { printf '  %s%s%s\n' "$C_DIM" "$1" "$C_OFF"; }
ok()    { printf '  %s✔ %s%s\n' "$C_OK" "$1" "$C_OFF"; }
warn()  { printf '  %s! %s%s\n' "$C_WARN" "$1" "$C_OFF"; }
die()   { printf '  %s✘ %s%s\n' "$C_ERR" "$1" "$C_OFF" >&2; exit 1; }

usage() {
  cat <<'TXT'

  上海市 POI 可视化 · 流程控制

  ./scripts/pipeline.sh <命令> [参数]

    clean      原始 CSV → 清洗 → data/processed/poi_clean.csv
    build      干净 CSV → 聚合 → data/processed/viz_data.json（前端数据包）
    verify     一致性自检：计数守恒、区县匹配、包围盒、下标、聚集簇
    all        clean + build + verify（幂等，可重复执行）
    start      清洗、聚合、自检并启动服务
    serve      前台起本地静态服务 http://127.0.0.1:8766/frontend/
    serve --bg 后台起服务（停止：stop）
    stop       停掉服务
    status     查看产物、数据规模与服务状态
    clean-out  删除 data/processed 与 logs，回到"只有原始数据"的状态

  环境变量：PYTHON（默认 python3）、PORT（默认 8766）

TXT
}

# ---------- 前置检查 ----------
preflight() {
  command -v "$PYTHON" >/dev/null 2>&1 || die "找不到 $PYTHON，请先安装 Python 3.8+"
  "$PYTHON" - <<'PY' || die "Python 版本过低，需要 3.8+"
import sys
sys.exit(0 if sys.version_info >= (3, 8) else 1)
PY
  [ -f "$RAW_JSON" ] || die "缺少原始数据 $RAW_JSON"
  [ -f assets/shanghai.json ] || die "缺少区界文件 assets/shanghai.json"
  [ -f assets/vendor/d3.v7.min.js ] || die "缺少本地 d3 库 assets/vendor/d3.v7.min.js"
}

ensure_dirs() { mkdir -p "$LOG_DIR" data/processed; }

# 统一执行 python 脚本：计时 + 落日志 + 失败即停
run_py() {
  local name="$1" script="$2"
  local log="$LOG_DIR/${name}_${RUN_STAMP}.log"
  local t0
  t0=$(date +%s)
  ensure_dirs
  if ! "$PYTHON" "$script" 2>&1 | tee "$log"; then
    die "$name 失败，日志：$log"
  fi
  local cost=$(( $(date +%s) - t0 ))
  ok "$name 完成（${cost}s，日志 logs/$(basename "$log")）"
}

# ---------- 各阶段 ----------
cmd_clean() {
  step "1/3 清洗原始 POI（字段标准化 / 坐标校验 / 区县归属 / 类别合并 / 去重）"
  info "输入 $RAW_JSON"
  run_py clean src/clean_poi.py
  [ -s "$CLEAN_CSV" ] || die "清洗未产出 $CLEAN_CSV"
}

cmd_build() {
  step "2/3 聚合出前端数据包（区县 × 类别矩阵 / 500m 格网 / 聚集簇）"
  [ -s "$CLEAN_CSV" ] || die "缺少 $CLEAN_CSV，请先运行 clean"
  run_py build src/build_dataset.py
  [ -s "$VIZ_JSON" ] || die "聚合未产出 $VIZ_JSON"
}

cmd_verify() {
  step "3/3 数据自检（守恒 / 区县 / 包围盒 / 下标 / 簇）"
  [ -s "$VIZ_JSON" ] || die "缺少 $VIZ_JSON，请先运行 build"
  run_py verify src/verify_dataset.py
}

cmd_all() {
  printf '%s上海市 POI 可视化 · 全流程%s  %s\n' "$C_HEAD" "$C_OFF" "$(date '+%Y-%m-%d %H:%M:%S')"
  preflight
  ensure_dirs
  cmd_clean
  cmd_build
  cmd_verify
  cmd_status
  printf '\n%s流程完成%s  下一步：./scripts/pipeline.sh serve\n' "$C_OK" "$C_OFF"
}

cmd_serve() {
  local mode="${1:-fg}"
  [ -s "$VIZ_JSON" ] || die "缺少 $VIZ_JSON，请先运行 ./scripts/pipeline.sh all"
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    die "端口 $PORT 已被占用，请通过 PORT 指定其他端口"
    return 0
  fi
  ensure_dirs
  step "启动本地静态服务"
  info "根目录 $ROOT"
  info "入口   http://127.0.0.1:$PORT/frontend/"
  if [ "$mode" = "--bg" ]; then
    nohup "$PYTHON" -m http.server "$PORT" --bind 127.0.0.1 >"$LOG_DIR/server.log" 2>&1 &
    echo $! > "$PID_FILE"
    sleep 1
    ok "后台运行（pid $(cat "$PID_FILE")），日志 logs/server.log；停止：./scripts/pipeline.sh stop"
  else
    info "Ctrl+C 结束"
    exec "$PYTHON" -m http.server "$PORT" --bind 127.0.0.1
  fi
}

cmd_stop() {
  step "停止本地服务"
  if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    kill "$(cat "$PID_FILE")" && rm -f "$PID_FILE"
    ok "已停止"
  else
    local pids
    pids="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true)"
    if [ -n "$pids" ]; then
      # shellcheck disable=SC2086
      kill $pids && ok "已停止占用 $PORT 的进程：$pids"
    else
      warn "没有正在运行的服务"
    fi
    rm -f "$PID_FILE"
  fi
}

cmd_status() {
  step "当前状态"
  local f
  for f in "$RAW_JSON" "$CLEAN_CSV" "$VIZ_JSON" \
           data/processed/shanghai_bounds.json data/processed/district_summary.csv \
           data/processed/cluster_summary.csv data/processed/cleaning_report.json; do
    if [ -s "$f" ]; then
      printf '  %s✔%s %-46s %8s\n' "$C_OK" "$C_OFF" "$f" "$(du -h "$f" | cut -f1 | tr -d ' ')"
    else
      printf '  %s·%s %-46s %8s\n' "$C_DIM" "$C_OFF" "$f" "-"
    fi
  done
  if [ -s "$VIZ_JSON" ]; then
    "$PYTHON" - "$VIZ_JSON" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding='utf-8'))
m = d['meta']
print(f"\n  记录 {m['records']:,} 条（原始 {m['inputRows']:,}）"
      f" · 类别 {len(d['categories'])} · 子类 {len(d['subs'])}"
      f" · 区县 {len(d['districts'])} · 格网 {len(d['grid'])} · 聚集簇 {len(d['clusters'])}")
print(f"  坐标系 {m['crs']} · 格网 {m['gridMeters']} m · 生成于 {m['generatedAt']}")
PY
  fi
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    ok "服务运行中：http://127.0.0.1:$PORT/frontend/"
  else
    info "服务未启动（./scripts/pipeline.sh serve）"
  fi
}

cmd_clean_out() {
  step "清理中间产物"
  rm -rf data/processed logs
  ok "已删除 data/processed 与 logs（原始数据 data/raw 未动）"
}

# ---------- 入口 ----------
case "${1:-}" in
  clean)     preflight; ensure_dirs; cmd_clean; cmd_status ;;
  build)     preflight; ensure_dirs; cmd_build; cmd_status ;;
  verify)    preflight; cmd_verify ;;
  start)     cmd_all; cmd_serve ;;
  all)       cmd_all ;;
  serve)     shift; cmd_serve "${1:-fg}" ;;
  stop)      cmd_stop ;;
  status)    preflight; cmd_status ;;
  clean-out) cmd_clean_out ;;
  ''|-h|--help|help) usage ;;
  *)         die "未知命令：$1（可用：clean / build / verify / all / start / serve / stop / status / clean-out）" ;;
esac
