#!/usr/bin/env bash
# G8 交付可复现（项目侧参考实现）
# 判定：一条命令能构建（run-all.sh 语法可解析）、版本与变更记录一致、依赖锁定、复现日志里有产物校验和。
# 为什么要求校验和：没有校验和的“构建成功”只是“命令没报错”。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT" || { echo "进不去仓库根: $ROOT" >&2; exit 2; }

bad=""
note() { bad="$bad$1
"; }

if [ ! -f 08-delivery/run-all.sh ]; then
  note "缺 08-delivery/run-all.sh（交付必须一条命令可跑）"
else
  bash -n 08-delivery/run-all.sh 2>/dev/null || note "08-delivery/run-all.sh 语法错误，跑不起来"
  [ -x 08-delivery/run-all.sh ] || note "08-delivery/run-all.sh 没有可执行位（chmod +x）"
fi

ver="$(tr -d '[:space:]' < 08-delivery/VERSION 2>/dev/null || true)"
if [ -z "$ver" ]; then
  note "缺 08-delivery/VERSION"
elif ! grep -qF "$ver" 08-delivery/CHANGELOG.md 2>/dev/null; then
  note "CHANGELOG.md 里找不到版本 $ver（版本号与变更记录不一致）"
fi

locked=""
for l in package-lock.json pnpm-lock.yaml yarn.lock poetry.lock go.sum Cargo.lock requirements.txt; do
  [ -f "$l" ] && locked="$locked $l"
done
[ -n "$locked" ] || note "没有任何依赖锁文件：依赖不锁定就不可复现"

shopt -s nullglob
logs=(06-evidence/REPRO/*.log)
if [ ${#logs[@]} -eq 0 ]; then
  note "06-evidence/REPRO/ 没有复现日志（干净环境跑一遍，把日志存这里）"
else
  found=0
  for f in "${logs[@]}"; do
    if grep -qi "sha256" "$f" && grep -qi "run_id" "$f"; then found=1; fi
  done
  [ $found -eq 1 ] || note "复现日志里没有 sha256 + run_id（无法证明这次构建和证据同源）"
fi

if [ -n "$bad" ]; then
  printf '%s' "$bad" >&2
  exit 1
fi
echo "交付可复现：run-all.sh 可解析 / 版本一致 / 依赖锁定 / 复现日志带校验和"
exit 0
