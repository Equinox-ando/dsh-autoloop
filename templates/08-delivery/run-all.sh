#!/usr/bin/env bash
# 一条命令跑完全部门禁（G8 判它：交付必须有一条可跑的命令）
# 退出码 0 只在「没有 fail」时给出；N/A（条件门）不算 fail，但会打印出来留痕。
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
fail=0
run_one() {
  local g="$1"; shift
  local out rc
  out="$(bash gates/gate.sh "$g" "$@" 2>&1)"; rc=$?
  case "$rc" in
    0) echo "PASS $g  $out" ;;
    3) echo "N/A  $g  $out" ;;
    *) echo "FAIL $g  $out"; fail=1 ;;
  esac
}
for g in G0 G1 G2 G3 G5 G6 G7 G8 G9 G10 G11; do run_one "$g"; done
# G4 是逐节点判：一个节点一条记录，不能合并
nodes="$(sed -n 's/^  - id: *//p' 03-plan/plan.yaml 2>/dev/null)"
if [ -z "$nodes" ]; then
  echo "FAIL G4  03-plan/plan.yaml 里没有节点"
  fail=1
else
  for n in $nodes; do run_one G4 --node "$n"; done
fi
exit $fail
