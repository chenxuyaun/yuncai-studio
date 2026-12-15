#!/usr/bin/env bash
# 服务器磁盘清理（A 档：零风险项）。
#
# 默认 **只打印将删除什么、能省多少**（dry-run）；加 --apply 才真的删。
# 只碰这四类东西，绝不碰：当前 dist、数据库、服务配置、用户项目目录。
#
#   bash scripts/server-cleanup-124.sh              # 试运行
#   bash scripts/server-cleanup-124.sh --apply      # 真删
#
# 在服务器上跑：ssh <DEPLOY_HOST> 'bash -s' < scripts/server-cleanup-124.sh
set -uo pipefail

APPLY=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "未知参数：$arg（只支持 --apply）" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
human() { du -sh "$1" 2>/dev/null | cut -f1; }

BEFORE=$(df -BM / | awk 'NR==2 {print $4}' | tr -d 'M')
say "== 清理前可用空间：${BEFORE} MB =="
say "(模式：$([[ $APPLY -eq 1 ]] && echo '真删 --apply' || echo '试运行 dry-run'))"
say ""

# ── 1. systemd journal 收敛到 50M ────────────────────────────────────────────
say "-- 1) journal 收敛到 50M --"
say "   当前占用：$(journalctl --disk-usage 2>/dev/null | tail -1)"
if [[ $APPLY -eq 1 ]]; then
  sudo -n journalctl --vacuum-size=50M >/dev/null && say "   已执行 vacuum"
else
  say "   [dry-run] 将执行：sudo journalctl --vacuum-size=50M"
fi
say ""

# ── 2. apt 包缓存 ───────────────────────────────────────────────────────────
say "-- 2) apt 缓存 --"
say "   当前占用：$(human /var/lib/apt)（其中 /var/cache/apt 为包缓存）"
if [[ $APPLY -eq 1 ]]; then
  sudo -n apt-get clean >/dev/null 2>&1 && say "   已执行 apt-get clean"
else
  say "   [dry-run] 将执行：sudo apt-get clean"
fi
say ""

# ── 3. openmuse 每日数据备份：只留最近 3 份 ──────────────────────────────────
say "-- 3) openmuse 每日备份（只留最近 3 份） --"
BACKUP_DIR="$HOME/openmuse-backups"
if [[ -d $BACKUP_DIR ]]; then
  mapfile -t OLD < <(ls -1t "$BACKUP_DIR"/openmuse-data-*.tar.gz 2>/dev/null | tail -n +4)
  if [[ ${#OLD[@]} -eq 0 ]]; then
    say "   没有可删的旧备份（当前 $(ls -1 "$BACKUP_DIR"/openmuse-data-*.tar.gz 2>/dev/null | wc -l) 份）"
  else
    total=0
    for f in "${OLD[@]}"; do
      size=$(stat -c%s "$f" 2>/dev/null || echo 0)
      total=$((total + size))
      say "   $(basename "$f")  $((size / 1024 / 1024)) MB"
      if [[ $APPLY -eq 1 ]]; then rm -f -- "$f"; fi
    done
    say "   合计可省：$((total / 1024 / 1024)) MB"
    [[ $APPLY -eq 0 ]] && say "   [dry-run] 未删除"
  fi
else
  say "   目录不存在，跳过"
fi
say ""

# ── 4. vnext 旧构建产物（保留当前 dist） ─────────────────────────────────────
say "-- 4) /var/www/vnext 旧产物（保留当前 dist） --"
VNEXT=/var/www/vnext
if [[ -d $VNEXT ]]; then
  mapfile -t OLDDIRS < <(find "$VNEXT" -maxdepth 1 -type d \( -name 'dist.bak-*' -o -name 'dist.old-*' -o -name 'dist.prevswap' \) 2>/dev/null)
  if [[ ${#OLDDIRS[@]} -eq 0 ]]; then
    say "   没有 dist.bak-* / dist.old-* / dist.prevswap"
  else
    total=0
    for d in "${OLDDIRS[@]}"; do
      size=$(sudo -n du -sb "$d" 2>/dev/null | cut -f1)
      size=${size:-0}
      total=$((total + size))
      say "   $(basename "$d")  $((size / 1024 / 1024)) MB"
      if [[ $APPLY -eq 1 ]]; then sudo -n rm -rf -- "$d"; fi
    done
    say "   合计可省：$((total / 1024 / 1024)) MB"
    [[ $APPLY -eq 0 ]] && say "   [dry-run] 未删除"
  fi
  say "   当前 dist：$(sudo -n du -sh "$VNEXT/dist" 2>/dev/null | cut -f1)（不动）"
else
  say "   目录不存在，跳过"
fi
say ""

AFTER=$(df -BM / | awk 'NR==2 {print $4}' | tr -d 'M')
say "== 清理后可用空间：${AFTER} MB（变化 $((AFTER - BEFORE)) MB） =="
if [[ $APPLY -eq 0 ]]; then
  say "（试运行结束；确认无误后加 --apply 执行）"
fi
